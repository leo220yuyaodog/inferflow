package main

import (
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

//go:embed site
var site embed.FS

type Plan struct {
	PHosts, DHosts, LoadHost                                               string
	Name, Mode, Image, Model, Revision, Transfer, Prompt                   string
	P, D, PT, DT, Memory, Length, Count, Tokens, Repeat, Rate              int
	Levels                                                                 []int
	Project, Hypothesis, Base, Profile                                     string
	First, Step, PQ, DQ                                                    float64
	Fixed                                                                  bool
	Region, Node, Chip, Devices, Runtime, Dataset, Source, Decision, Owner string
	Slots, Batch, Seqs, Warmup                                             int
	Hourly                                                                 float64
	Cache, Unique                                                          bool
}
type Job struct {
	ID, Note, Action, Status, Start, End string
	Plan                                 Plan
	Logs                                 []string
	Results                              []Result
	Conclusion, Next, Verdict            string
}
type State struct {
	Deployment string
	Plans      []Plan
	Jobs       []*Job
	Service    *Plan
}

var state State
var mu sync.Mutex
var cancel context.CancelFunc
var env = os.Getenv
var endpoint = "http://127.0.0.1:18980"

func save() {
	b, e := json.Marshal(state)
	if e == nil {
		e = os.WriteFile("state.tmp", b, 0600)
	}
	if e == nil {
		e = os.Rename("state.tmp", "state.json")
	}
	if e != nil {
		log.Fatal(e)
	}
}
func stamp() string { return time.Now().Format("2006-01-02 15:04:05") }
func redact(s string) string {
	for _, k := range []string{"FLOW_KEY", "FLOW_TOKEN", "HF_TOKEN"} {
		if v := env(k); v != "" {
			s = strings.ReplaceAll(s, v, "[redacted]")
		}
	}
	return s
}
func (j *Job) note(s string) {
	mu.Lock()
	defer mu.Unlock()
	j.Logs = append(j.Logs, time.Now().Format("15:04:05")+"  "+redact(s))
	if len(j.Logs) > 100 {
		j.Logs = j.Logs[1:]
	}
	if !nodeMode {
		save()
	}
}
func (p Plan) valid() bool {
	if strings.TrimSpace(p.Name) == "" || len(p.Name) > 150 || len(p.Prompt) > 8192 || p.Prompt == "" || len(p.Levels) < 1 || len(p.Levels) > 12 {
		return false
	}
	for _, v := range p.Levels {
		if v < 1 || v > 4096 || v > p.Count {
			return false
		}
	}
	if p.Count < 1 || p.Count > 100000 || p.Rate < 0 || p.Rate > 10000 || p.Repeat < 1 || p.Repeat > 4096 || p.Tokens < 1 || p.Tokens > 65536 || len(p.Prompt)*p.Repeat > 1048576 {
		return false
	}
	if p.Warmup < 0 || p.Warmup > 100 || p.First < 0 || p.Step < 0 || p.Hourly < 0 {
		return false
	}
	if p.Mode == "ssh" {
		if _, e := targets(p); e != nil {
			return false
		}
		if p.Transfer != "mooncake" || (p.Source != "hf" && p.Source != "modelscope") || p.Seqs < 1 || p.Seqs > 65536 || p.Batch < p.Seqs || p.Batch > 1048576 || p.Tokens >= p.Length {
			return false
		}
	} else if p.Mode != "docker" && p.Mode != "demo" && p.Mode != "api" && p.Mode != "adapter" && p.Mode != "ascend" {
		return false
	}
	if p.Mode == "ascend" {
		if _, e := placement(p); e != nil {
			return false
		}
		if p.Transfer != "mooncake" || (p.Source != "hf" && p.Source != "modelscope") {
			return false
		}
	}
	if p.Mode == "adapter" {
		return regexp.MustCompile(`^[A-Za-z0-9_-]+$`).MatchString(p.Profile) && p.Model != "" && p.P >= 0 && p.D >= 0 && p.P+p.D > 0
	}
	if p.Mode == "api" {
		return p.Model != ""
	}
	return regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]*/[a-zA-Z0-9_][a-zA-Z0-9._-]*$`).MatchString(p.Model) && regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]*$`).MatchString(p.Revision) && p.Image != "" && p.P >= 0 && p.P <= 16 && p.D >= 1 && p.D <= 16 && (p.P > 0 || p.D == 1) && p.PT >= 1 && p.PT <= 8 && p.DT >= 1 && p.DT <= 8 && p.Memory >= 10 && p.Memory <= 98 && p.Length >= 256 && p.Length <= 1048576 && (p.Transfer == "mooncake_tcp" || p.Transfer == "mooncake" || p.Transfer == "nixl")
}
func api(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if r.Method == "GET" {
		json.NewEncoder(w).Encode(map[string]any{"State": state, "Busy": cancel != nil, "Image": env("FLOW_IMAGE"), "Ascend": env("FLOW_ASCEND_IMAGE"), "Adapter": env("FLOW_ADAPTER") != "", "API": env("FLOW_API") != "", "Cloud": env("FLOW_REGION") != "", "SSH": allowedNodes()})
		return
	}
	var req struct {
		Action, ID, Note, Conclusion, Next, Verdict string
		Plan                                        Plan
	}
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(&req) != nil {
		http.Error(w, "请求格式错误", 400)
		return
	}
	a, p := req.Action, req.Plan
	fail := func(s string) { http.Error(w, s, 409) }
	if a == "note" {
		for _, j := range state.Jobs {
			if j.ID == req.ID {
				j.Note = req.Note
				j.Conclusion, j.Next, j.Verdict = req.Conclusion, req.Next, req.Verdict
				save()
				return
			}
		}
		http.Error(w, "未找到记录", 404)
		return
	}
	if a == "cancel" {
		if cancel != nil {
			cancel()
		}
		return
	}
	if a == "stop" && state.Service != nil {
		p = *state.Service
	}
	if a != "stop" && p.Mode == "ascend" {
		if _, e := placement(p); e != nil {
			fail(e.Error())
			return
		}
	}
	connect := a == "connect" && p.Mode == "ssh"
	if a != "stop" && !connect && !p.valid() {
		fail("检查方案参数、模型仓库、提示词与并发数（不能超过请求数）")
		return
	}
	if p.Mode == "ssh" && a != "save" && a != "delete" {
		if _, e := approved(p); e != nil {
			fail(e.Error())
			return
		}
	}
	if a == "save" || a == "delete" {
		for i, q := range state.Plans {
			if q.Name == p.Name && q.Project == p.Project {
				state.Plans = append(state.Plans[:i], state.Plans[i+1:]...)
				break
			}
		}
		if a == "save" {
			state.Plans = append([]Plan{p}, state.Plans...)
		}
		save()
		return
	}
	if cancel != nil {
		fail("执行器忙，请等待或取消当前任务")
		return
	}
	if !connect && a != "stop" && a != "prepare" && a != "deploy" && a != "bench" && a != "all" && a != "check" {
		fail("未知操作")
		return
	}
	if p.Mode == "adapter" && (env("FLOW_ADAPTER") == "" || env("FLOW_API") == "") {
		fail("请配置 FLOW_ADAPTER 和 FLOW_API")
		return
	}
	if a == "stop" && state.Service == nil {
		fail("没有托管服务")
		return
	}
	if a == "check" && p.Mode != "ascend" && p.Mode != "ssh" {
		fail("环境巡检仅用于昇腾执行端")
		return
	}
	if p.Mode == "ascend" && a != "stop" && a != "check" && (env("FLOW_ASCEND_IMAGE") == "" || p.Image != env("FLOW_ASCEND_IMAGE")) {
		fail("管理员需先设置 FLOW_ASCEND_IMAGE，方案镜像须与之匹配")
		return
	}
	if p.Mode == "docker" && a != "stop" && p.Image != env("FLOW_IMAGE") {
		fail("请在 Linux 主机设置 FLOW_IMAGE 并选择相同镜像")
		return
	}
	if p.Mode == "api" && (env("FLOW_API") == "" || a != "bench") {
		fail("外部接口仅支持压测，请预设 FLOW_API")
		return
	}
	if (a == "deploy" || a == "all") && state.Service != nil {
		fail("请先停止当前托管服务")
		return
	}
	if a == "bench" && p.Mode != "api" && (state.Service == nil || !matches(*state.Service, p)) {
		fail("请先启动匹配此配置的服务")
		return
	}
	ctx, c := context.WithCancel(context.Background())
	cancel = c
	j := &Job{ID: fmt.Sprint(time.Now().UnixNano()), Plan: p, Action: a, Start: stamp(), Status: "运行中"}
	state.Jobs = append([]*Job{j}, state.Jobs...)
	save()
	go func() {
		e := run(ctx, j)
		mu.Lock()
		defer mu.Unlock()
		j.Status = "完成"
		if e != nil {
			j.Status = "失败"
			j.Logs = append(j.Logs, redact(e.Error()))
		}
		if ctx.Err() != nil {
			j.Status = "已取消"
		}
		j.End = stamp()
		c()
		cancel = nil
		save()
	}()
}
func matches(a, b Plan) bool {
	if a.Mode == "ssh" && (a.PHosts != b.PHosts || a.DHosts != b.DHosts || a.LoadHost != b.LoadHost) {
		return false
	}
	if (a.Mode == "ascend" || a.Mode == "ssh") && (a.Source != b.Source || a.Devices != b.Devices || a.Cache != b.Cache || a.Seqs != b.Seqs || a.Batch != b.Batch || a.Node != b.Node) {
		return false
	}
	return a.Profile == b.Profile && a.Mode == b.Mode && a.Image == b.Image && a.Model == b.Model && a.Revision == b.Revision && a.P == b.P && a.D == b.D && a.PT == b.PT && a.DT == b.DT && a.Memory == b.Memory && a.Length == b.Length && a.Transfer == b.Transfer
}
func main() {
	if len(os.Args) > 1 && os.Args[1] == "node" {
		nodeMain()
		return
	}
	bind := env("FLOW_BIND")
	if bind == "" {
		bind = "127.0.0.1:8787"
	}
	host, _, _ := net.SplitHostPort(bind)
	key := env("FLOW_KEY")
	if !net.ParseIP(host).IsLoopback() && len(key) < 16 {
		log.Fatal("远程监听需要 FLOW_KEY ≥ 16 字节")
	}
	ln, e := net.Listen("tcp", bind)
	if e != nil {
		log.Fatal(e)
	}
	if b, e := os.ReadFile("state.json"); e == nil {
		if e = json.Unmarshal(b, &state); e != nil {
			log.Fatal(e)
		}
		for _, j := range state.Jobs {
			if j.Status == "运行中" {
				j.Status = "中断"
				j.End = stamp()
			}
		}
		if state.Service != nil && state.Service.Mode == "demo" {
			state.Service = nil
		}
		save()
	} else if !os.IsNotExist(e) {
		log.Fatal(e)
	}
	log.Print("http://", bind)
	srv := http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Frame-Options", "DENY")
		if net.ParseIP(host).IsLoopback() && r.Host != bind && r.Host != "localhost:"+fmt.Sprint(ln.Addr().(*net.TCPAddr).Port) {
			http.Error(w, "host", 403)
			return
		}
		if key != "" {
			_, pass, ok := r.BasicAuth()
			if !ok || subtle.ConstantTimeCompare([]byte(pass), []byte(key)) != 1 {
				w.Header().Set("WWW-Authenticate", `Basic realm="InferFlow"`)
				http.Error(w, "login", 401)
				return
			}
		}
		if r.URL.Path == "/api" {
			api(w, r)
			return
		}
		if r.URL.Path == "/cloud" {
			cloud(w, r)
			return
		}
		mime, ok := map[string]string{"/": "text/html", "/app.js": "text/javascript", "/catalog.js": "text/javascript", "/core.js": "text/javascript", "/style.css": "text/css"}[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		path := "site" + r.URL.Path
		if path == "site/" {
			path += "index.html"
		}
		b, e := site.ReadFile(path)
		if e != nil {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == "/" {
			b = []byte(strings.Replace(string(b), `data-mode="static"`, `data-mode="server"`, 1))
		}
		w.Header().Set("Content-Type", mime+"; charset=utf-8")
		w.Write(b)
	})}
	log.Fatal(srv.Serve(ln))
}

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type worker struct {
	Role, IDs    string
	TP, Port, KV int
}

// Logical device IDs, not physical board counts. The Ascend runtime scopes each worker.
func placement(p Plan) ([]worker, error) {
	if p.P < 0 || p.D < 1 || p.D > 16 || p.P > 16 || (p.P == 0 && p.D != 1) || p.PT < 1 || p.PT > 16 || p.DT < 1 || p.DT > 16 {
		return nil, fmt.Errorf("检查 P/D 实例数和 TP，混部只允许一个实例")
	}
	if p.Seqs < 1 || p.Seqs > 65536 || p.Batch < p.Seqs || p.Batch > 1048576 || p.Slots < 1 || p.Slots > 256 {
		return nil, fmt.Errorf("逻辑设备数 1–256，批次 token 预算应不小于并发序列数")
	}
	ids := strings.Split(p.Devices, ",")
	seen := map[int]bool{}
	for _, s := range ids {
		n, e := strconv.Atoi(s)
		if e != nil || num(n) != s || n < 0 || n > 4095 || seen[n] {
			return nil, fmt.Errorf("设备 ID 需为不重复的非负整数，用英文逗号分隔")
		}
		seen[n] = true
	}
	need := p.P*p.PT + p.D*p.DT
	if need > len(ids) || len(ids) > p.Slots {
		return nil, fmt.Errorf("需 %d 个逻辑设备，已列出 %d 个，配额 %d", need, len(ids), p.Slots)
	}
	var out []worker
	for i := 0; i < p.P+p.D; i++ {
		role, tp, port := "decode", p.DT, 19000+i
		if i < p.P {
			role, tp = "prefill", p.PT
		}
		if p.P == 0 {
			role, port = "mixed", 18980
		}
		out = append(out, worker{role, strings.Join(ids[:tp], ","), tp, port, 30000 + 100*i})
		ids = ids[tp:]
	}
	return out, nil
}

func preflight(ctx context.Context, j *Job) error {
	p := j.Plan
	j.note("执行端 " + runtime.GOOS + "/" + runtime.GOARCH + " · 本机检查，云资源标签仅作记录")
	if runtime.GOOS != "linux" {
		return fmt.Errorf("请将执行端放到已分配昇腾设备的 Linux 节点")
	}
	workers, e := placement(p)
	if e != nil {
		return e
	}
	return checkWorkers(ctx, j, workers, true)
}
func checkWorkers(ctx context.Context, j *Job, workers []worker, router bool) error {
	p := j.Plan
	ctx, c := context.WithTimeout(ctx, 45*time.Second)
	defer c()
	out, e := exec.CommandContext(ctx, "npu-smi", "info").Output()
	if e != nil {
		return fmt.Errorf("npu-smi info 失败，请先检查驱动和权限 %w", e)
	}
	if len(out) > 3200 {
		out = out[:3200]
	}
	j.note(string(out))
	for _, w := range workers {
		for _, id := range strings.Split(w.IDs, ",") {
			if _, e := os.Stat("/dev/davinci" + id); e != nil {
				return e
			}
		}
		j.note(fmt.Sprintf("%s · 设备 %s · TP %d · 端口 %d", w.Role, w.IDs, w.TP, w.Port))
	}
	rt, e := docker(ctx, "info", "--format", "{{json .Runtimes}}")
	if e != nil {
		return e
	}
	if !strings.Contains(rt, `"ascend"`) {
		return fmt.Errorf("未发现 Ascend Docker Runtime，请核对安装与 Docker 配置")
	}
	if p.P > 0 {
		ip := net.ParseIP(env("FLOW_HCCL_IP"))
		nic, e := net.InterfaceByName(env("FLOW_IFACE"))
		if e != nil || ip.To4() == nil || ip.IsLoopback() {
			return fmt.Errorf("PD 需要本机 FLOW_IFACE 和对应的 FLOW_HCCL_IP")
		}
		addrs, _ := nic.Addrs()
		found := false
		for _, v := range addrs {
			a, _, _ := net.ParseCIDR(v.String())
			if ip.Equal(a) {
				found = true
			}
		}
		if !found {
			return fmt.Errorf("HCCL 地址与本机网卡不符")
		}
		if !router {
			return nil
		}
		path := env("FLOW_PROXY")
		if f, e := os.Stat(path); e != nil || !filepath.IsAbs(path) || !f.Mode().IsRegular() {
			return fmt.Errorf("FLOW_PROXY 需指向已审查且与镜像匹配的本机代理脚本")
		}
	}
	j.note("本机驱动命令、设备节点与容器运行时已检查。仍需核对驱动与 CANN 版本、HCCN 连通性和设备空闲状态。")
	return nil
}
func download(ctx context.Context, j *Job, src, path string) error {
	p := j.Plan
	name := "inferflow-fetch-" + j.ID
	args := []string{"run", "--rm", "--name", name, "-v", "inferflow-models:/weights", "--entrypoint", "python"}
	if p.Source != "modelscope" {
		args = append(args, "-e", "HF_TOKEN")
	}
	code := src + "; import sys; snapshot_download(sys.argv[1],revision=sys.argv[2],local_dir=sys.argv[3])"
	_, e := docker(ctx, append(args, p.Image, "-c", code, p.Model, p.Revision, path)...)
	if ctx.Err() != nil {
		cleanup, c := context.WithTimeout(context.Background(), 20*time.Second)
		defer c()
		docker(cleanup, "rm", "-f", name)
	}
	return e
}
func ascendArgs(p Plan, w worker, i int, path string) []string {
	args := []string{"run", "-d", "--name", "inferflow-" + num(i), "--label", "inferflow.owner=local8787", "--network", "host", "--shm-size", "8g", "--runtime", "ascend", "-e", "ASCEND_VISIBLE_DEVICES=" + w.IDs, "-v", "inferflow-models:/weights:ro"}
	if p.P > 0 {
		args = append(args, "-e", "HCCL_IF_IP="+env("FLOW_HCCL_IP"), "-e", "GLOO_SOCKET_IFNAME="+env("FLOW_IFACE"), "-e", "TP_SOCKET_IFNAME="+env("FLOW_IFACE"))
	}
	args = append(args, "--entrypoint", "vllm", p.Image, "serve", path, "--served-model-name", p.Model, "--host", "127.0.0.1", "--port", num(w.Port), "--tensor-parallel-size", num(w.TP), "--max-model-len", num(p.Length), "--gpu-memory-utilization", fmt.Sprintf("%.2f", float64(p.Memory)/100), "--max-num-batched-tokens", num(p.Batch), "--max-num-seqs", num(p.Seqs))
	if p.Cache {
		args = append(args, "--enable-prefix-caching")
	} else {
		args = append(args, "--no-enable-prefix-caching")
	}
	if p.P > 0 {
		role := "kv_consumer"
		if w.Role == "prefill" {
			role = "kv_producer"
		}
		cfg, _ := json.Marshal(map[string]any{"kv_connector": "MooncakeConnectorV1", "kv_role": role, "kv_port": num(w.KV), "kv_connector_extra_config": map[string]any{"prefill": map[string]int{"tp_size": p.PT, "dp_size": 1}, "decode": map[string]int{"tp_size": p.DT, "dp_size": 1}}})
		args = append(args, "--kv-transfer-config", string(cfg))
	}
	return args
}
func deployAscend(ctx context.Context, j *Job, path string) error {
	p := j.Plan
	ws, e := placement(p)
	if e != nil {
		return e
	}
	ctx, c := context.WithTimeout(ctx, 35*time.Minute)
	defer c()
	for i, w := range ws {
		j.note("启动 " + w.Role + " · " + w.IDs)
		if _, e = docker(ctx, ascendArgs(p, w, i, path)...); e != nil {
			return e
		}
	}
	for i, w := range ws {
		if e = wait(ctx, "http://127.0.0.1:"+num(w.Port)+"/health", "inferflow-"+num(i)); e != nil {
			return e
		}
	}
	if p.P == 0 {
		return nil
	}
	return launchRouter(ctx, j, ws, nil, "inferflow-router", "local8787")
}
func launchRouter(ctx context.Context, j *Job, ws []worker, ips []string, name, owner string) error {
	p := j.Plan
	args := []string{"run", "-d", "--name", "inferflow-router", "--label", "inferflow.owner=local8787", "--network", "host", "-v", env("FLOW_PROXY") + ":/router.py:ro", "--entrypoint", "python", p.Image, "/router.py", "--host", "127.0.0.1", "--port", "18980"}
	args[3] = name
	args[5] = "inferflow.owner=" + owner
	for _, role := range []string{"prefiller", "decoder"} {
		var hosts, ports []string
		for i, w := range ws {
			if strings.HasPrefix(role, w.Role) {
				ip := "127.0.0.1"
				if ips != nil {
					ip = ips[i]
				}
				hosts = append(hosts, ip)
				ports = append(ports, num(w.Port))
			}
		}
		args = append(args, "--"+role+"-hosts")
		args = append(args, hosts...)
		args = append(args, "--"+role+"-ports")
		args = append(args, ports...)
	}
	var e error
	if _, e = docker(ctx, args...); e != nil {
		return e
	}
	j.note("验证 PD 路由 · 发送单 token 探测")
	probe := p
	probe.Tokens = 1
	probe.Fixed = false
	probe.Prompt = "Hi"
	probe.Repeat = 1
	client := &http.Client{Timeout: 30 * time.Second}
	for i := 0; i < 10; i++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
		s := request(ctx, client, endpoint+"/v1/chat/completions", payloadFor(probe, 0), probe)
		if s.err == nil {
			return nil
		}
		e = s.err
	}
	tail, _ := docker(ctx, "logs", "--tail", "10", name)
	return fmt.Errorf("路由探测失败 %w %s", e, tail)
}

// Only a server-configured region can be queried. Never return credentials, IPs or metadata.
func cloud(w http.ResponseWriter, r *http.Request) {
	region := env("FLOW_REGION")
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || region == "" {
		http.Error(w, "请在执行端配置 FLOW_REGION 和已登录的 hcloud", 400)
		return
	}
	ctx, c := context.WithTimeout(r.Context(), 30*time.Second)
	defer c()
	out, e := exec.CommandContext(ctx, "hcloud", "ECS", "ListServersDetails", "--cli-region="+region, "--limit=100").Output()
	if e != nil {
		http.Error(w, "查询 ECS 失败，请检查 hcloud 默认配置、区域和只读权限", 502)
		return
	}
	var list struct {
		Servers []struct {
			Name, Status string
			Flavor       struct{ ID string }
		}
	}
	if json.Unmarshal(out, &list) != nil || list.Servers == nil {
		http.Error(w, "需要 hcloud 默认 JSON 输出", 502)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"Region": region, "Servers": list.Servers})
}

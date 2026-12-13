package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// IPs are data-plane addresses. OpenSSH config maps them to the management plane.
type target struct {
	IP, Role string
	Index    int
}
type task struct {
	Action, Deployment string
	Target             target
	Plan               Plan
}
type response struct {
	Logs    []string
	Results []Result
	Error   string
}
type dispatch func(context.Context, task) (response, error)

func splitIPs(s string) []string {
	return strings.FieldsFunc(s, func(c rune) bool { return strings.ContainsRune(",， \t\r\n", c) })
}
func targets(p Plan) ([]target, error) {
	ps, ds := splitIPs(p.PHosts), splitIPs(p.DHosts)
	if len(ps) != p.P || len(ds) != p.D || p.P < 0 || p.D < 1 || p.P > 16 || p.D > 16 || p.P == 0 && p.D != 1 {
		return nil, fmt.Errorf("P/D IP 数量须匹配实例数，混部只填一个 D 地址")
	}
	seen := map[string]bool{}
	var out []target
	for i, s := range append(append(ps, ds...), p.LoadHost) {
		ip := net.ParseIP(s)
		if ip.To4() == nil || !ip.IsPrivate() || ip.String() != s {
			return nil, fmt.Errorf("请填写明确的内网 IPv4 地址，包括压测机")
		}
		role := "decode"
		if i < p.P {
			role = "prefill"
		} else if p.P == 0 {
			role = "mixed"
		}
		if i == p.P+p.D {
			role = "load"
			if p.P == 0 && s != ds[0] {
				return nil, fmt.Errorf("混部时压测机需选混部节点")
			}
		} else if seen[s] {
			return nil, fmt.Errorf("同一 IP 不能重复分配 P/D 实例")
		}
		seen[s] = true
		out = append(out, target{s, role, i})
	}
	// Every node uses the same ordered list of local device IDs, not a cluster-wide index.
	q := p
	q.P = 0
	q.D = 1
	if p.P > 0 && p.PT > p.DT {
		q.DT = p.PT
	}
	if _, e := placement(q); e != nil {
		return nil, e
	}
	return out, nil
}
func allowedNodes() []string { return splitIPs(env("FLOW_SSH_NODES")) }
func approved(p Plan) ([]target, error) {
	nodes, e := targets(p)
	if e != nil {
		return nil, e
	}
	allowed := map[string]bool{}
	for _, s := range allowedNodes() {
		allowed[s] = true
	}
	for _, n := range nodes {
		if !allowed[n.IP] {
			return nil, fmt.Errorf("%s 未列入控制机 FLOW_SSH_NODES", n.IP)
		}
	}
	return nodes, nil
}
func callSSH(ctx context.Context, t task) (response, error) {
	var r response
	data, e := json.Marshal(t)
	if e != nil {
		return r, e
	}
	cmd := exec.CommandContext(ctx, "ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=12", "-o", "ServerAliveInterval=30", t.Target.IP, "/usr/local/bin/inferflow", "node")
	cmd.Stdin = bytes.NewReader(data)
	if t.Action == "connect" {
		cmd.Stdin = nil
		cmd.Args = append(cmd.Args[:len(cmd.Args)-2], "test -x /usr/local/bin/inferflow && test -r /etc/inferflow-node.json")
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, e := cmd.Output()
	if t.Action == "connect" {
		if e == nil {
			return response{Logs: []string{"SSH 已登录，节点程序和配置已就位"}}, nil
		}
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 1 {
			return r, fmt.Errorf("SSH 已登录，需安装节点程序或配置文件")
		}
	}
	if e != nil {
		return r, fmt.Errorf("SSH %v %s", e, stderr.String())
	}
	if json.Unmarshal(out, &r) != nil || len(r.Logs) == 0 {
		return r, fmt.Errorf("节点响应无效，请检查 inferflow node 版本及登录脚本")
	}
	if r.Error != "" {
		return r, fmt.Errorf("%s", r.Error)
	}
	return r, nil
}

func cluster(ctx context.Context, j *Job, send dispatch) error {
	p := j.Plan
	nodes, e := approved(p)
	if e != nil {
		return e
	}
	load := nodes[len(nodes)-1:]
	workers := nodes[:len(nodes)-1]
	mu.Lock()
	id := state.Deployment
	mu.Unlock()
	if j.Action != "bench" && j.Action != "stop" {
		id = j.ID
	}
	if id == "" {
		return fmt.Errorf("缺少部署编号")
	}
	// One barrier per phase. Drain all in-flight operations even if one host fails.
	phase := func(ctx context.Context, a string, group []target) error {
		var wg sync.WaitGroup
		errs := make([]error, len(group))
		for i, n := range group {
			wg.Add(1)
			go func() {
				defer wg.Done()
				prefix := n.Role + " " + n.IP + " · " + a
				j.note(prefix + " 开始")
				r, err := send(ctx, task{a, id, n, p})
				for _, s := range r.Logs {
					j.note(prefix + " · " + s)
				}
				if a == "bench" {
					mu.Lock()
					j.Results = append(j.Results, r.Results...)
					save()
					mu.Unlock()
					if err == nil && len(r.Results) != len(p.Levels) {
						err = fmt.Errorf("未返回全部并发档位")
					}
				}
				if err != nil {
					errs[i] = fmt.Errorf("%s %w", prefix, err)
					j.note(errs[i].Error())
				} else {
					j.note(prefix + " 完成")
				}
			}()
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				return err
			}
		}
		return ctx.Err()
	}
	cleanup := func() error {
		c, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		var first error
		if p.P > 0 {
			first = phase(c, "stop", load)
		}
		err := phase(c, "stop", workers)
		if first != nil {
			return first
		}
		if err != nil {
			return err
		}
		mu.Lock()
		state.Service = nil
		state.Deployment = ""
		save()
		mu.Unlock()
		return nil
	}
	if j.Action == "connect" {
		return phase(ctx, "connect", nodes)
	}
	if j.Action == "stop" {
		return cleanup()
	}
	if j.Action == "bench" {
		return phase(ctx, "bench", load)
	}
	if e = phase(ctx, "check", nodes); e != nil || j.Action == "check" {
		return e
	}
	if e = phase(ctx, "prepare", workers); e != nil || j.Action == "prepare" {
		return e
	}
	mu.Lock()
	state.Service = &p
	state.Deployment = id
	save()
	mu.Unlock()
	e = phase(ctx, "deploy", workers)
	if e == nil && p.P > 0 {
		e = phase(ctx, "route", load)
	}
	if e != nil {
		if err := cleanup(); err != nil {
			j.note("清理未完成，请核对远端并重试停止 " + err.Error())
		}
		return e
	}
	if j.Action == "all" {
		return phase(ctx, "bench", load)
	}
	return nil
}

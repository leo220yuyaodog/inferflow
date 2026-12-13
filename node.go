package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// node is an SSH subsystem, not a persistent daemon. No inbound management port.
var nodeMode bool

type nodeConfig struct {
	IP, Image, Interface, Proxy, Driver string
}

func nodeMain() {
	nodeMode = true
	var t task
	reply := response{Logs: []string{"InferFlow SSH v1"}}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGHUP, syscall.SIGTERM)
	defer cancel()
	e := json.NewDecoder(io.LimitReader(os.Stdin, 1<<20)).Decode(&t)
	j := &Job{ID: t.Deployment, Action: t.Action, Plan: t.Plan}
	if e == nil {
		var config nodeConfig
		var b []byte
		b, e = os.ReadFile("/etc/inferflow-node.json")
		if e == nil {
			e = json.Unmarshal(b, &config)
		}
		if e == nil {
			e = executeTask(ctx, t, config, j)
		}
	}
	if e != nil {
		reply.Error = redact(e.Error())
	}
	reply.Logs = append(reply.Logs, j.Logs...)
	reply.Results = j.Results
	json.NewEncoder(os.Stdout).Encode(reply)
}
func nodeWorkers(p Plan, nodes []target) ([]worker, []string) {
	var ws []worker
	var ips []string
	for _, n := range nodes {
		if n.Role == "load" {
			continue
		}
		tp := p.DT
		if n.Role == "prefill" {
			tp = p.PT
		}
		port := 19000 + n.Index
		if p.P == 0 {
			port = 18980
		}
		ws = append(ws, worker{n.Role, strings.Join(strings.Split(p.Devices, ",")[:tp], ","), tp, port, 30000 + n.Index*100})
		ips = append(ips, n.IP)
	}
	return ws, ips
}
func executeTask(ctx context.Context, t task, cfg nodeConfig, j *Job) error {
	p, n, a := t.Plan, t.Target, t.Action
	nodes, e := targets(p)
	if e != nil || p.Mode != "ssh" || !p.valid() || !regexp.MustCompile(`^[0-9]{1,24}$`).MatchString(t.Deployment) {
		return fmt.Errorf("节点方案无效")
	}
	if n.Index < 0 || n.Index >= len(nodes) || n != nodes[n.Index] || n.IP != cfg.IP {
		return fmt.Errorf("目标与节点配置不匹配")
	}
	load := n.Role == "load"
	switch a {
	case "check", "stop":
	case "deploy", "prepare":
		if load {
			return fmt.Errorf("仅工作节点可部署")
		}
	case "route", "bench":
		if !load || a == "route" && p.P == 0 {
			return fmt.Errorf("仅压测节点可执行此步骤")
		}
	default:
		return fmt.Errorf("未知操作")
	}
	if a == "bench" {
		return bench(ctx, j, endpoint+"/v1/chat/completions")
	}
	if a != "stop" && (!load || p.P > 0) && p.Image != cfg.Image {
		return fmt.Errorf("方案镜像与远端批准的 Image 不一致")
	}
	if cfg.Driver != "" {
		if !filepath.IsAbs(cfg.Driver) {
			return fmt.Errorf("Driver 需为管理员预设绝对路径")
		}
		// A site may supply its own tested EP/DP layout. No shell command comes from a plan.
		data, _ := json.Marshal(t)
		cmd := exec.CommandContext(ctx, cfg.Driver, a)
		cmd.Stdin = bytes.NewReader(data)
		out, e := cmd.CombinedOutput()
		if len(out) > 3000 {
			out = out[len(out)-3000:]
		}
		j.note(string(out))
		return e
	}
	owner := "ssh-" + t.Deployment + "-" + n.Role
	name := "inferflow-" + owner
	if a == "stop" {
		ids, e := docker(ctx, "ps", "-aq", "--filter", "label=inferflow.owner="+owner)
		if e != nil || ids == "" {
			return e
		}
		_, e = docker(ctx, append([]string{"rm", "-f"}, strings.Fields(ids)...)...)
		return e
	}
	ws, ips := nodeWorkers(p, nodes)
	if load {
		if p.P == 0 {
			return nil
		}
		if !filepath.IsAbs(cfg.Proxy) {
			return fmt.Errorf("请配置绝对路径 Proxy")
		}
		if f, e := os.Stat(cfg.Proxy); e != nil || !f.Mode().IsRegular() {
			return fmt.Errorf("缺少代理脚本")
		}
		if a == "check" {
			_, e = docker(ctx, "version")
			return e
		}
		if _, e = docker(ctx, "pull", p.Image); e != nil {
			return e
		}
		os.Setenv("FLOW_PROXY", cfg.Proxy)
		return launchRouter(ctx, j, ws, ips, name, owner)
	}
	w := ws[n.Index]
	os.Setenv("FLOW_IFACE", cfg.Interface)
	os.Setenv("FLOW_HCCL_IP", cfg.IP)
	if a == "check" {
		return checkWorkers(ctx, j, []worker{w}, false)
	}
	path := "/weights/" + p.Source + "/" + p.Model + "/" + p.Revision
	if a == "prepare" {
		if _, e = docker(ctx, "pull", p.Image); e != nil {
			return e
		}
		src := "from huggingface_hub import snapshot_download"
		if p.Source == "modelscope" {
			src = "from modelscope import snapshot_download"
		}
		return download(ctx, j, src, path)
	}
	host := "127.0.0.1"
	if p.P > 0 {
		host = cfg.IP
	}
	args := ascendArgs(p, w, n.Index, path)
	args[3] = name
	args[5] = "inferflow.owner=" + owner
	for i, v := range args {
		if v == "--host" {
			args[i+1] = host
		}
	}
	if p.P > 0 {
		args = append(args[:6], append([]string{"-e", "VLLM_HOST_IP=" + host}, args[6:]...)...)
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Minute)
	defer cancel()
	if _, e = docker(ctx, args...); e != nil {
		return e
	}
	return wait(ctx, "http://"+net.JoinHostPort(host, num(w.Port))+"/health", name)
}

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var num = strconv.Itoa
var demo *http.Server

func docker(ctx context.Context, args ...string) (string, error) {
	out, e := exec.CommandContext(ctx, "docker", args...).CombinedOutput()
	if len(out) > 3000 {
		out = out[len(out)-3000:]
	}
	if e != nil {
		return "", fmt.Errorf("Docker %s %v %s", args[0], e, out)
	}
	return strings.TrimSpace(string(out)), nil
}
func stop(p Plan) error {
	if p.Mode == "demo" {
		if demo != nil {
			return demo.Close()
		}
		return nil
	}
	ctx, c := context.WithTimeout(context.Background(), time.Minute)
	defer c()
	ids, e := docker(ctx, "ps", "-aq", "--filter", "label=inferflow.owner=local8787")
	if e != nil {
		return e
	}
	if ids != "" {
		_, e = docker(ctx, append([]string{"rm", "-f"}, strings.Fields(ids)...)...)
	}
	return e
}
func service(p *Plan) { mu.Lock(); defer mu.Unlock(); state.Service = p; save() }
func adapter(ctx context.Context, j *Job, action string) error {
	b, _ := json.Marshal(j.Plan)
	cmd := exec.CommandContext(ctx, env("FLOW_ADAPTER"), action)
	cmd.Stdin = bytes.NewReader(b)
	j.note("调用集群适配器 · " + action + " / " + j.Plan.Profile)
	out, e := cmd.CombinedOutput()
	if len(out) > 4000 {
		out = out[len(out)-4000:]
	}
	j.note(string(out))
	return e
}
func run(ctx context.Context, j *Job) error {
	p, a := j.Plan, j.Action
	if p.Mode == "ssh" {
		return cluster(ctx, j, callSSH)
	}
	if p.Mode == "ascend" && a != "stop" && a != "bench" {
		if e := preflight(ctx, j); e != nil || a == "check" {
			return e
		}
	}
	if p.Mode == "adapter" {
		if a == "stop" {
			if e := adapter(ctx, j, a); e != nil {
				return e
			}
			service(nil)
			return nil
		}
		if a != "bench" {
			if e := adapter(ctx, j, "prepare"); e != nil || a == "prepare" {
				return e
			}
			service(&p)
			if e := adapter(ctx, j, "deploy"); e != nil {
				j.note("请检查集群并执行停止清理")
				return e
			}
			if a == "deploy" {
				return nil
			}
		}
		return bench(ctx, j, strings.TrimRight(env("FLOW_API"), "/")+"/chat/completions")
	}
	if a == "stop" {
		if e := stop(p); e != nil {
			return e
		}
		service(nil)
		j.note("服务已释放")
		return nil
	}
	path := "/weights/" + p.Model + "/" + p.Revision
	if a != "bench" {
		if p.Mode == "docker" || p.Mode == "ascend" {
			if runtime.GOOS != "linux" {
				return fmt.Errorf("Docker 执行端需要 Linux GPU 主机")
			}
			j.note("拉取镜像 " + p.Image)
			if _, e := docker(ctx, "pull", p.Image); e != nil {
				return e
			}
			if id, e := docker(ctx, "image", "inspect", "--format", "{{.Id}}", p.Image); e == nil {
				j.note("镜像 ID " + id)
			}
			j.note("同步权重 " + p.Model + " @ " + p.Revision)
			src := "from huggingface_hub import snapshot_download"
			if p.Mode == "ascend" {
				path = "/weights/" + p.Source + "/" + p.Model + "/" + p.Revision
				if p.Source == "modelscope" {
					src = "from modelscope import snapshot_download"
				}
			}
			if e := download(ctx, j, src, path); e != nil {
				return e
			}
		} else {
			j.note("本地演练 · 跳过实际镜像与权重下载")
		}
		if a == "prepare" {
			j.note("准备完成")
			return nil
		}
		service(&p)
		var e error
		if p.Mode == "demo" {
			var ln net.Listener
			ln, e = net.Listen("tcp", "127.0.0.1:18980")
			if e == nil {
				demo = &http.Server{Handler: http.HandlerFunc(simulate)}
				go demo.Serve(ln)
			}
		} else if p.Mode == "ascend" {
			e = deployAscend(ctx, j, path)
		} else {
			e = deploy(ctx, j, path)
		}
		if e != nil {
			if err := stop(p); err == nil {
				service(nil)
			} else {
				j.note(err.Error())
			}
			return e
		}
		j.note("服务就绪 " + endpoint + "/v1")
		if a == "deploy" {
			return nil
		}
	}
	url := endpoint + "/v1"
	if p.Mode == "api" {
		url = strings.TrimRight(env("FLOW_API"), "/")
	}
	return bench(ctx, j, url+"/chat/completions")
}
func deploy(ctx context.Context, j *Job, path string) error {
	p := j.Plan
	base := []string{"run", "-d", "--label", "inferflow.owner=local8787", "--network", "host", "--shm-size", "8g", "-v", "inferflow-models:/weights:ro"}
	var urls []string
	gpu := 0
	for i := 0; i < p.P+p.D; i++ {
		role, tp := "decode", p.DT
		if i < p.P {
			role, tp = "prefill", p.PT
		}
		port := num(19000 + i)
		if p.P == 0 {
			role = "mixed"
			port = "18980"
		}
		devices := []string{}
		for k := 0; k < tp; k++ {
			devices = append(devices, num(gpu))
			gpu++
		}
		j.note(role + " · GPU " + strings.Join(devices, ",") + " · 端口 " + port)
		args := append(base, "--name", "inferflow-"+num(i), "--gpus", "\"device="+strings.Join(devices, ",")+"\"", "--entrypoint", "python", p.Image, "-m", "sglang.launch_server", "--model-path", path, "--served-model-name", p.Model, "--host", "127.0.0.1", "--port", port, "--tp-size", num(tp), "--mem-fraction-static", fmt.Sprintf("%.2f", float64(p.Memory)/100), "--context-length", num(p.Length))
		if p.P > 0 {
			args = append(args, "--disaggregation-mode", role, "--disaggregation-transfer-backend", p.Transfer, "--disaggregation-bootstrap-port", num(20000+i))
		}
		if _, e := docker(ctx, args...); e != nil {
			return e
		}
		urls = append(urls, "http://127.0.0.1:"+port)
	}
	ctx, c := context.WithTimeout(ctx, 30*time.Minute)
	defer c()
	for i, url := range urls {
		if e := wait(ctx, url+"/health", "inferflow-"+num(i)); e != nil {
			return e
		}
	}
	if p.P > 0 {
		j.note("启动 PD 路由")
		args := append(base, "--name", "inferflow-router", "--entrypoint", "sgl-router", p.Image, "--model-id", p.Model, "--no-tokenizer", "--host", "127.0.0.1", "--port", "18980", "--worker-urls")
		if _, e := docker(ctx, append(args, urls...)...); e != nil {
			return e
		}
		return wait(ctx, endpoint+"/readiness", "inferflow-router")
	}
	return nil
}
func wait(ctx context.Context, url, name string) error {
	client := http.Client{Timeout: 4 * time.Second}
	for ctx.Err() == nil {
		req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
		resp, e := client.Do(req)
		if e == nil {
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return nil
			}
		}
		if v, _ := docker(ctx, "inspect", "-f", "{{.State.Running}}", name); v == "false" {
			tail, _ := docker(ctx, "logs", "--tail", "20", name)
			return fmt.Errorf("%s 已退出 %s", name, tail)
		}
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
		}
	}
	return ctx.Err()
}

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
)

func sshPlan() Plan {
	p := ascendPlan()
	p.Mode = "ssh"
	p.PHosts = "10.42.1.1,10.42.1.2"
	p.DHosts = "10.42.1.3"
	p.LoadHost = "10.42.1.4"
	return p
}
func TestNodeChecks(t *testing.T) {
	p := sshPlan()
	if !p.valid() {
		t.Fatal("invalid ssh plan")
	}
	t.Setenv("FLOW_SSH_NODES", p.PHosts)
	if _, e := approved(p); e == nil {
		t.Fatal("unapproved")
	}
	nodes, _ := targets(p)
	ws, ips := nodeWorkers(p, nodes)
	if len(ips) != 3 || ws[1].IDs != "1" || ws[2].IDs != "1,3" {
		t.Fatal(ws, ips)
	}
	task1 := task{"deploy", "45", nodes[0], p}
	if executeTask(context.Background(), task1, nodeConfig{IP: nodes[0].IP}, &Job{}) == nil {
		t.Fatal("image")
	}
	if executeTask(context.Background(), task1, nodeConfig{IP: nodes[1].IP, Image: p.Image}, &Job{}) == nil {
		t.Fatal("IP mismatch")
	}
	p.DHosts = "10.42.1.1"
	if p.valid() {
		t.Fatal("duplicate")
	}
	p.DHosts = "10.42.1.1;id"
	if p.valid() {
		t.Fatal("invalid address")
	}
}
func TestClusterPhases(t *testing.T) {
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	defer func() { state = State{} }()
	if e := os.Chdir(t.TempDir()); e != nil {
		t.Fatal(e)
	}
	p := sshPlan()
	t.Setenv("FLOW_SSH_NODES", p.PHosts+","+p.DHosts+","+p.LoadHost)
	for _, fail := range []bool{false, true} {
		counts := map[string]int{}
		var lock sync.Mutex
		send := func(_ context.Context, req task) (response, error) {
			lock.Lock()
			defer lock.Unlock()
			counts[req.Action]++
			switch req.Action {
			case "prepare":
				if counts["check"] != 4 {
					t.Error("premature prepare")
				}
			case "deploy":
				if counts["prepare"] != 3 {
					t.Error("premature deploy")
				}
				if fail && req.Target.Index == 1 {
					return response{}, fmt.Errorf("simulated failure")
				}
			case "route":
				if counts["deploy"] != 3 || req.Target.IP != p.LoadHost {
					t.Error("wrong router")
				}
			case "bench":
				if counts["route"] != 1 || req.Target.Role != "load" {
					t.Error("wrong load host")
				}
				return response{Results: []Result{{Concurrency: 1, OK: 2}}}, nil
			}
			return response{}, nil
		}
		j := &Job{ID: "55", Action: "all", Plan: p}
		err := cluster(context.Background(), j, send)
		if fail {
			if err == nil || state.Service != nil || counts["stop"] != 4 || counts["bench"] != 0 || counts["route"] != 0 {
				t.Fatal(counts, err)
			}
		} else {
			if err != nil || state.Service == nil || len(j.Results) != 1 || j.Results[0].OK != 2 {
				t.Fatal(err, j)
			}
			j.Action = "stop"
			if e := cluster(context.Background(), j, send); e != nil || state.Service != nil {
				t.Fatal(e)
			}
		}
	}
}
func TestAgentBenchmark(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(simulate))
	defer s.Close()
	prev := endpoint
	endpoint = s.URL
	nodeMode = true
	defer func() { endpoint = prev; nodeMode = false }()
	p := sshPlan()
	p.Tokens = 2
	ns, _ := targets(p)
	j := &Job{Plan: p}
	if e := executeTask(context.Background(), task{"bench", "44", ns[3], p}, nodeConfig{IP: p.LoadHost}, j); e != nil || len(j.Results) != 1 || !strings.Contains(j.Logs[0], "压测") {
		t.Fatal(e, j)
	}
}

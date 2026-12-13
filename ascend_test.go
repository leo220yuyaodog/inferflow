package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func ascendPlan() Plan {
	return Plan{Name: "lab", Mode: "ascend", Devices: "1,3,4,5", Slots: 4, PT: 1, DT: 2, P: 2, D: 1, Seqs: 64, Batch: 512, Image: "approved", Model: "org/model", Revision: "main", Memory: 85, Length: 4096, Transfer: "mooncake", Source: "hf", Prompt: "hi", Levels: []int{1}, Count: 2, Repeat: 1, Tokens: 32}
}
func TestPlacement(t *testing.T) {
	p := ascendPlan()
	if !p.valid() {
		t.Fatal("plan rejected")
	}
	ws, e := placement(p)
	if e != nil || len(ws) != 3 || ws[2].IDs != "4,5" || ws[0].KV == ws[1].KV {
		t.Fatal(ws, e)
	}
	for i, w := range ws {
		args := ascendArgs(p, w, i, "/weights/fixture")
		v := strings.Join(args, " ")
		role := "kv_producer"
		if i == 2 {
			role = "kv_consumer"
		}
		if !strings.Contains(v, role) || !strings.Contains(v, "ASCEND_VISIBLE_DEVICES="+w.IDs) || strings.Contains(v, "--privileged") {
			t.Fatal(v)
		}
	}
	p.Devices = "1,3,3,5"
	if p.valid() {
		t.Fatal("duplicate device accepted")
	}
	p.Devices = "0,1"
	if p.valid() {
		t.Fatal("oversubscription")
	}
	p.P = 0
	ws, e = placement(p)
	if e != nil || ws[0].Port != 18980 || strings.Contains(strings.Join(ascendArgs(p, ws[0], 0, "/model"), " "), "--kv-transfer-config") {
		t.Fatal(ws, e)
	}
}
func TestExternalBench(t *testing.T) {
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	if e := os.Chdir(t.TempDir()); e != nil {
		t.Fatal(e)
	}
	p := ascendPlan()
	p.Mode = "api"
	p.Unique = true
	p.Warmup = 1
	if string(payloadFor(p, 0)) == string(payloadFor(p, 1)) {
		t.Fatal("shared prefix")
	}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n")
	}))
	defer s.Close()
	j := &Job{Plan: p}
	if e := bench(context.Background(), j, s.URL); e != nil || j.Results[0].TPS != 0 || j.Results[0].Step != 0 {
		t.Fatal(e, j.Results)
	}
	j.Plan.Fixed = true
	if e := bench(context.Background(), j, s.URL); e == nil {
		t.Fatal("missing usage accepted")
	}
}
func TestPlanAndNotes(t *testing.T) {
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	defer func() { state = State{} }()
	if e := os.Chdir(t.TempDir()); e != nil {
		t.Fatal(e)
	}
	send := func(msg map[string]any) int {
		b, _ := json.Marshal(msg)
		r := httptest.NewRequest("POST", "/api", strings.NewReader(string(b)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		api(w, r)
		return w.Code
	}
	p := ascendPlan()
	for _, project := range []string{"A", "B"} {
		p.Project = project
		if send(map[string]any{"Action": "save", "Plan": p}) != 200 {
			t.Fatal(project)
		}
	}
	if len(state.Plans) != 2 {
		t.Fatal("project isolation")
	}
	t.Setenv("FLOW_ASCEND_IMAGE", "other")
	if send(map[string]any{"Action": "deploy", "Plan": p}) != 409 {
		t.Fatal("image gate")
	}
	state.Jobs = []*Job{{ID: "42", Plan: p}}
	send(map[string]any{"Action": "note", "ID": "42", "Conclusion": "one", "Next": "two"})
	b, e := os.ReadFile("state.json")
	if e != nil || !strings.Contains(string(b), "two") {
		t.Fatal("note missing")
	}
}

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestFlow(t *testing.T) {
	defer func() { state = State{} }()
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	if e := os.Chdir(t.TempDir()); e != nil {
		t.Fatal(e)
	}
	p := Plan{Name: "test", Mode: "demo", Model: "org/model", Revision: "main", Image: "test", P: 1, D: 1, PT: 1, DT: 1, Length: 512, Memory: 80, Transfer: "mooncake_tcp", Prompt: "hello", Repeat: 1, Levels: []int{1, 2}, Count: 3, Tokens: 4, Fixed: true}
	if !p.valid() {
		t.Fatal("invalid")
	}
	j := &Job{Action: "all", Plan: p}
	state.Jobs = []*Job{j}
	if e := run(context.Background(), j); e != nil {
		t.Fatal(e)
	}
	defer stop(p)
	if len(j.Results) != 2 || j.Results[1].OK != 3 || j.Results[1].Step <= 0 || j.Results[1].TPS == 0 {
		t.Fatal(j.Results)
	}
	p.Count = 1
	if p.valid() {
		t.Fatal("invalid concurrency accepted")
	}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "data: [DONE]\n\n") }))
	defer s.Close()
	if request(context.Background(), s.Client(), s.URL, nil, p).err == nil {
		t.Fatal("empty stream")
	}
}

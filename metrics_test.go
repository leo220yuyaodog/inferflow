package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestUsage(t *testing.T) {
	wd, _ := os.Getwd()
	defer os.Chdir(wd)
	if err := os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"hello"}}]}

data: {"usage":{"prompt_tokens":120,"completion_tokens":10,"prompt_tokens_details":{"cached_tokens":90}}}

data: [DONE]

`)
	}))
	defer server.Close()
	j := &Job{Plan: ascendPlan()}
	if e := bench(context.Background(), j, server.URL); e != nil {
		t.Fatal(e)
	}
	row := j.Results[0]
	if row.MeanInput != 120 || row.MeanOutput != 10 || row.CachedPct == nil || *row.CachedPct != 75 || row.InputTPS <= 0 {
		t.Fatal(row)
	}
}

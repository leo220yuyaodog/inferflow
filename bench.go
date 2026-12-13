package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"
)

type Result struct {
	MeanInput, MeanOutput, InputTPS, Step95             float64
	CachedPct                                           *float64
	Concurrency, OK, Failed                             int
	RPS, P50, P95, P99, TTFT, First, Step, TPS, Seconds float64
	Error                                               string
}
type sample struct {
	input      int
	cached     *int
	lat, first float64
	tokens     int
	err        error
}

func simulate(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Tokens int `json:"max_tokens"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&q) != nil || q.Tokens > 65536 {
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	time.Sleep(45 * time.Millisecond)
	for i := 0; i < q.Tokens; i++ {
		if r.Context().Err() != nil {
			return
		}
		time.Sleep(time.Millisecond * 5)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n")
		w.(http.Flusher).Flush()
	}
	fmt.Fprintf(w, "data: {\"usage\":{\"completion_tokens\":%d}}\n\ndata: [DONE]\n\n", q.Tokens)
}
func request(ctx context.Context, client *http.Client, url string, b []byte, p Plan) (s sample) {
	start := time.Now()
	req, e := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(b))
	if e != nil {
		s.err = e
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if (p.Mode == "api" || p.Mode == "adapter") && env("FLOW_TOKEN") != "" {
		req.Header.Set("Authorization", "Bearer "+env("FLOW_TOKEN"))
	}
	res, e := client.Do(req)
	if e != nil {
		s.err = e
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		s.err = fmt.Errorf("HTTP %d", res.StatusCode)
		return
	}
	scan := bufio.NewScanner(res.Body)
	hasContent := false
	scan.Buffer(nil, 4<<20)
	for scan.Scan() {
		line := scan.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		x := strings.TrimSpace(line[5:])
		if x == "[DONE]" && hasContent {
			s.lat = float64(time.Since(start).Microseconds()) / 1000
			return
		}
		var v struct {
			Choices []struct {
				Delta struct {
					Content string
					Reason  string `json:"reasoning_content"`
				}
			}
			Usage struct {
				N       int `json:"completion_tokens"`
				Input   int `json:"prompt_tokens"`
				Details struct {
					Cached *int `json:"cached_tokens"`
				} `json:"prompt_tokens_details"`
			}
		}
		if json.Unmarshal([]byte(x), &v) != nil {
			break
		}
		if v.Usage.N > 0 {
			s.tokens = v.Usage.N
		}
		if v.Usage.Input > 0 {
			s.input = v.Usage.Input
			s.cached = v.Usage.Details.Cached
		}
		if !hasContent && len(v.Choices) > 0 && (v.Choices[0].Delta.Content != "" || v.Choices[0].Delta.Reason != "") {
			hasContent = true
			s.first = float64(time.Since(start).Nanoseconds()) / 1e6
		}
	}
	s.err = fmt.Errorf("流缺少内容或 [DONE]")
	if scan.Err() != nil {
		s.err = scan.Err()
	}
	return
}
func round(v float64) float64 { return math.Round(v*100) / 100 }
func percentile(v []float64, p float64) float64 {
	if len(v) == 0 {
		return 0
	}
	sort.Float64s(v)
	return round(v[int(math.Ceil(float64(len(v))*p))-1])
}
func payloadFor(p Plan, id int) []byte {
	prompt := strings.Repeat(p.Prompt, p.Repeat)
	if p.Unique {
		prompt = fmt.Sprintf("%016x\n", uint64(id+101)*11400714819323198485) + prompt
	}
	payload := map[string]any{"model": p.Model, "messages": []map[string]string{{"role": "user", "content": prompt}}, "max_tokens": p.Tokens, "stream": true, "stream_options": map[string]bool{"include_usage": true}}
	if p.Fixed {
		payload["ignore_eos"] = true
	}
	body, _ := json.Marshal(payload)
	return body
}
func bench(ctx context.Context, j *Job, url string) error {
	p := j.Plan
	body := payloadFor(p, 0)
	tr := &http.Transport{MaxIdleConnsPerHost: 512}
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, Timeout: 5 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	failed := false
	if p.Warmup > 0 {
		j.note(fmt.Sprintf("预热 %d 次，不计入统计", p.Warmup))
	}
	for n := 0; n < p.Warmup; n++ {
		if s := request(ctx, client, url, payloadFor(p, -n-1), p); s.err != nil {
			return fmt.Errorf("预热失败 %w", s.err)
		}
	}
	for stage, level := range p.Levels {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		j.note(fmt.Sprintf("压测 · 并发 %d · %d 次请求", level, p.Count))
		r := Result{Concurrency: level}
		start := time.Now()
		out := make(chan sample, level)
		slots := make(chan struct{}, level)
		go func() {
			for i := 0; i < p.Count; i++ {
				if p.Rate > 0 {
					select {
					case <-ctx.Done():
						return
					case <-time.After(time.Until(start.Add(time.Duration(i) * time.Second / time.Duration(p.Rate)))):
					}
				}
				select {
				case <-ctx.Done():
					return
				case slots <- struct{}{}:
				}
				go func(id int) {
					b := body
					if p.Unique {
						b = payloadFor(p, id)
					}
					s := request(ctx, client, url, b, p)
					select {
					case out <- s:
					case <-ctx.Done():
					}
					<-slots
				}(stage*p.Count + i)
			}
		}()
		var lat, steps, first []float64
		tokens := 0
		input, cached := 0, 0
		hasInput, hasCache := true, true
		usage := true
		for i := 0; i < p.Count; i++ {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case s := <-out:
				if p.Fixed && s.err == nil && s.tokens != p.Tokens {
					s.err = fmt.Errorf("固定输出长度校验失败")
				}
				if s.err != nil {
					r.Failed++
					r.Error = s.err.Error()
					failed = true
				} else {
					if s.tokens > 1 {
						steps = append(steps, (s.lat-s.first)/float64(s.tokens-1))
					}
					r.OK++
					tokens += s.tokens
					input += s.input
					hasInput = hasInput && s.input > 0
					if s.cached != nil && *s.cached >= 0 && *s.cached <= s.input {
						cached += *s.cached
					} else {
						hasCache = false
					}
					usage = usage && s.tokens > 0
					lat = append(lat, s.lat)
					first = append(first, s.first)
				}
			}
		}
		sec := math.Max(time.Since(start).Seconds(), 1e-6)
		r.Seconds = round(sec)
		r.RPS = round(float64(r.OK) / sec)
		if hasInput && input > 0 {
			r.MeanInput = round(float64(input) / float64(r.OK))
			r.InputTPS = round(float64(input) / sec)
			if hasCache {
				pct := round(100 * float64(cached) / float64(input))
				r.CachedPct = &pct
			}
		}
		if usage && r.OK > 0 {
			r.TPS = round(float64(tokens) / sec)
			r.MeanOutput = round(float64(tokens) / float64(r.OK))
		}
		r.First = percentile(first, .5)
		if usage {
			r.Step = percentile(steps, .5)
			r.Step95 = percentile(steps, .95)
		}
		r.P50 = percentile(lat, .5)
		r.P95 = percentile(lat, .95)
		r.P99 = percentile(lat, .99)
		r.TTFT = percentile(first, .95)
		mu.Lock()
		j.Results = append(j.Results, r)
		if !nodeMode {
			save()
		}
		mu.Unlock()
		j.note(fmt.Sprintf("成功 %d · 失败 %d · %.2f req/s %s", r.OK, r.Failed, r.RPS, r.Error))
	}
	if failed {
		return fmt.Errorf("存在失败请求，已保留结果")
	}
	return nil
}

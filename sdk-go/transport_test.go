package errtap

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestResolve(t *testing.T) {
	for _, o := range []Options{
		{}, {DSN: "et_test"}, {DSN: "https://et_key:password@test/1"},
		{DSN: "ftp://et_test@test/1"}, {DSN: "https://etu_token@test/3"},
		{DSN: "https://et_key@host:99999/1"}, {DSN: "https://et_key@/1"},
		{DSN: "et_test", Endpoint: "http://user@test/ingest/error"},
	} {
		c := New(o)
		if c.Enabled() {
			t.Error("enabled invalid config", o)
		}
		c.CaptureMessage(context.Background(), "disabled")
		flush(t, c)
	}
	k, e, l := resolve("https://et_test@[::1]:4000/1", "")
	if k != "et_test" || e != "https://[::1]:4000/ingest/error" || l != "https://[::1]:4000/ingest/log" {
		t.Fatal(k, e, l)
	}
}

func TestRetry(t *testing.T) {
	var tries atomic.Int32
	keys := make(chan string, 4)
	c := New(Options{DSN: "et_test", Endpoint: "https://example.test/ingest/error", Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		if _, ok := r.Context().Deadline(); !ok {
			t.Error("missing timeout")
		}
		keys <- r.Header.Get("Idempotency-Key")
		status := 202
		switch tries.Add(1) {
		case 1:
			return nil, errors.New("offline")
		case 2:
			status = 408
		}
		return &http.Response{StatusCode: status, Body: http.NoBody}, nil
	})})
	c.CaptureMessage(context.Background(), "retry")
	flush(t, c)
	if len(keys) != 3 || c.Stats().Sent != 1 {
		t.Fatal(c.Stats())
	}
	first := <-keys
	if first == "" || <-keys != first || <-keys != first {
		t.Fatal("key changed on retry")
	}
	c.CaptureMessage(context.Background(), "retry")
	flush(t, c)
	if len(keys) != 1 || <-keys == first {
		t.Fatal("reused event key")
	}
}

func TestFailureAndRedirect(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/ingest/error":
			w.WriteHeader(503)
		case "/ingest/log":
			http.Redirect(w, r, "/elsewhere", 307)
		default:
			t.Error("unexpected redirect")
		}
	}))
	defer server.Close()
	c := New(Options{DSN: "et_test", Endpoint: server.URL + "/ingest/error"})
	c.CaptureMessage(context.Background(), "failure")
	c.Log(context.Background(), slog.LevelDebug, "redirect", nil)
	flush(t, c)
	if hits.Load() != 4 || c.Stats().Failed != 2 {
		t.Fatal(hits.Load(), c.Stats())
	}
}

func TestRateLimit(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	h := http.Header{}
	h.Set("Retry-After", now.Add(2*time.Hour).Format(http.TimeFormat))
	if retryAt(h, now).Sub(now) != 2*time.Hour {
		t.Fatal("ordinary pause capped")
	}
	for _, reason := range []string{"monthly_quota", "priority_reserve"} {
		h.Set("X-ErrTap-Intake-Reason", reason)
		if retryAt(h, now).Sub(now) != time.Hour {
			t.Error(reason)
		}
	}
	var logs atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ingest/log" {
			logs.Add(1)
			w.Header().Set("Retry-After", "120")
			w.WriteHeader(429)
		}
	}))
	defer server.Close()
	c := New(Options{DSN: "et_test", Endpoint: server.URL + "/ingest/error"})
	for range 2 {
		c.Log(context.Background(), slog.LevelInfo, "test", nil)
		flush(t, c)
	}
	c.CaptureMessage(context.Background(), "still reporting")
	flush(t, c)
	if logs.Load() != 1 || c.Stats().RateLimited != 2 || c.Stats().Sent != 1 {
		t.Fatal(c.Stats())
	}
}

func TestPendingLimitAndFlushCancellation(t *testing.T) {
	resume := make(chan struct{})
	c := New(Options{DSN: "https://et_test@host/1", Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		<-resume
		return &http.Response{StatusCode: 202, Body: http.NoBody}, nil
	})})
	ctx, cancel := context.WithCancel(context.Background())
	for range maxPending + 1 {
		c.Log(ctx, slog.LevelInfo, "test", nil)
	}
	c.CaptureMessage(ctx, "still reporting")
	cancel()
	err := c.Flush(ctx)
	close(resume)
	flush(t, c)
	if err != context.Canceled || c.Stats().Busy != 1 || c.Stats().Sent != maxPending+1 {
		t.Fatal(err, c.Stats())
	}
}

func TestHeartbeat(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var fields Fields
		if r.Header.Get("Authorization") != "" || r.URL.Path != "/ingest/heartbeat/token" || json.Unmarshal(b, &fields) != nil ||
			fields["status"] != "failure" || fields["runId"] != "run" || fields["durationMs"] != float64(400) || fields["error"] != "failed" || strings.Contains(string(b), "et_test") {
			t.Error(string(b))
		}
	}))
	defer server.Close()
	c := New(Options{DSN: "https://et_test@host/1"})
	if !c.CheckIn(context.Background(), server.URL+"/ingest/heartbeat/token", Heartbeat{Status: "failure", RunID: "run", Duration: 400 * time.Millisecond, Error: "failed"}) {
		t.Fatal("check-in failed")
	}
}

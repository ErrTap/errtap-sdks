package errtap

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

const (
	incomingTraceID = "4bf92f3577b34da6a3ce929d0e0e4736"
	incomingSpanID  = "00f067aa0ba902b7"
	incomingHeader  = "00-" + incomingTraceID + "-" + incomingSpanID + "-01"
)

// drain returns span logs by name and every other event by message.
func drain(t *testing.T, c *Client, events <-chan Event) map[string]Event {
	t.Helper()
	flush(t, c)
	out := map[string]Event{}
	for len(events) > 0 {
		e := <-events
		key := e.Message
		if key == "errtap.span" {
			key = e.Context["name"].(string)
		}
		if _, exists := out[key]; exists {
			t.Fatalf("%q was sent twice", key)
		}
		out[key] = e
	}
	return out
}

func TestNestedSpans(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, IncludeErrorMessages: true})
	ctx, outer := c.StartSpan(context.Background(), "custom", "import")
	inner, query := c.StartSpan(ctx, "db.query", "load rows")
	c.CaptureError(inner, errors.New("query failed"))
	query.End(errors.New("SECRET"))
	query.End(nil)
	outer.End(nil)
	got := drain(t, c, events)
	a, b, e := got["import"].Context, got["load rows"].Context, got["query failed"].Context
	if len(got) != 3 || a["traceId"] == nil || a["traceId"] != b["traceId"] || a["traceId"] != e["traceId"] {
		t.Fatalf("spans and errors must share one trace: %v", got)
	}
	if _, exists := a["parentSpanId"]; exists || b["parentSpanId"] != a["spanId"] || e["spanId"] != b["spanId"] {
		t.Fatalf("wrong parents: %v %v %v", a, b, e)
	}
	if a["status"] != "ok" || b["status"] != "error" || b["operation"] != "db.query" {
		t.Fatal(a, b)
	}
	if raw, _ := json.Marshal(got["load rows"]); strings.Contains(string(raw), "SECRET") {
		t.Fatal("End sent the error text")
	}
}

func TestIncomingTrace(t *testing.T) {
	for _, tc := range []struct {
		header string
		joined bool
	}{
		{incomingHeader, true},
		{"", false},
		{"00-" + strings.Repeat("0", 32) + "-" + incomingSpanID + "-01", false},
		{"00-" + incomingTraceID + "-" + strings.Repeat("0", 16) + "-01", false},
		{strings.ToUpper(incomingHeader), false},
		{incomingHeader + "\n", false},
		{"<script>", false},
	} {
		for _, traceHTTP := range []bool{false, true} {
			dsn, events := receiver(t)
			c := New(Options{DSN: dsn, TraceHTTP: traceHTTP})
			r := httptest.NewRequest("GET", "/", nil)
			r.Header.Set("traceparent", tc.header)
			c.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, span := c.StartSpan(r.Context(), "custom", "work")
				span.End(nil)
			})).ServeHTTP(httptest.NewRecorder(), r)
			got := drain(t, c, events)
			first := got["work"].Context // The span that the caller's span must own.
			if traceHTTP {
				if got["work"].Context["parentSpanId"] != got["GET request"].Context["spanId"] {
					t.Fatal("work is not nested in the request", got)
				}
				first = got["GET request"].Context
			} else if len(got) != 1 {
				t.Fatal("request spans must be opt-in", got)
			}
			if joined := first["traceId"] == incomingTraceID && first["parentSpanId"] == incomingSpanID; joined != tc.joined {
				t.Errorf("%q traceHTTP=%v joined=%v", tc.header, traceHTTP, joined)
			}
			if !tc.joined && (!traceIDPattern.MatchString(first["traceId"].(string)) || first["parentSpanId"] != nil) {
				t.Error("expected a new root trace", first)
			}
		}
	}
}

func TestRequestSpans(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, TraceHTTP: true})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ok/{id}", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusEarlyHints)
		io.WriteString(w, "ok")
	})
	mux.HandleFunc("GET /fail/{id}", func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", 503) })
	mux.HandleFunc("GET /panic/{id}", func(http.ResponseWriter, *http.Request) { panic("boom") })
	mux.HandleFunc("/router/", func(w http.ResponseWriter, r *http.Request) {
		WithRoute(r.Context(), r.Method, "/router/{id}", "show")
	})
	h := c.Middleware(mux)
	for _, path := range []string{"/ok/private", "/fail/private", "/panic/private", "/router/private", "/missing/private"} {
		func() {
			defer func() {
				if v := recover(); (v != nil) != strings.HasPrefix(path, "/panic") {
					t.Errorf("%s recovered %v", path, v)
				}
			}()
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path+"?key=private", nil))
		}()
	}
	got := drain(t, c, events)
	for name, want := range map[string]struct {
		status string
		code   any
	}{
		"GET /ok/{id}":     {"ok", 200.0},
		"GET /fail/{id}":   {"error", 503.0},
		"GET /panic/{id}":  {"error", nil},
		"GET /router/{id}": {"ok", nil},
		"GET request":      {"error", 404.0},
	} {
		s := got[name].Context
		if s["operation"] != "http.server" || s["status"] != want.status || s["statusCode"] != want.code {
			t.Errorf("%s: %v", name, s)
		}
	}
	if got["GET /router/{id}"].Context["route"] != "/router/{id}" {
		t.Error("route does not match the span name")
	}
	if p := got["panic"]; p.Level != "fatal" || p.Context["spanId"] != got["GET /panic/{id}"].Context["spanId"] {
		t.Error("panic is not linked to its request", p)
	}
	if raw, _ := json.Marshal(got); len(got) != 6 || strings.Contains(string(raw), "private") {
		t.Errorf("unexpected events %s", raw)
	}
}

// Handlers check for these interfaces directly, so tracing must neither hide nor invent them.
func TestResponseWriterInterfaces(t *testing.T) {
	c := New(Options{DSN: "http://et_test@127.0.0.1:1/1", TraceHTTP: true})
	server := httptest.NewServer(c.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.(http.Flusher).Flush()
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Error(err)
		}
		if _, ok := w.(io.ReaderFrom); !ok {
			t.Error("lost ReaderFrom")
		}
		conn, buf, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		buf.WriteString("raw")
		buf.Flush()
	})))
	defer server.Close()
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET / HTTP/1.1\r\nHost: test\r\n\r\n")
	if body, _ := io.ReadAll(bufio.NewReader(conn)); !strings.HasSuffix(string(body), "raw") {
		t.Errorf("hijack failed: %q", body)
	}

	plain := (&statusWriter{ResponseWriter: struct{ http.ResponseWriter }{httptest.NewRecorder()}}).wrap()
	if _, ok := plain.(http.Flusher); ok {
		t.Error("invented Flusher")
	}
	if _, ok := plain.(http.Hijacker); ok {
		t.Error("invented Hijacker")
	}
}

func TestTraceTransport(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn})
	var mu sync.Mutex
	headers := map[string]string{}
	record := func(name string, status int, location string) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			headers[name] = r.Header.Get("traceparent")
			mu.Unlock()
			if location != "" {
				w.Header().Set("Location", location)
			}
			w.WriteHeader(status)
		}))
		t.Cleanup(s.Close)
		return s
	}
	other := record("other", 500, "")
	trusted := record("trusted", 302, other.URL+"/private")
	client := &http.Client{Transport: c.TraceTransport(nil, strings.ToUpper(trusted.URL[:4])+trusted.URL[4:]+"/", "not a url")}

	ctx, parent := c.StartSpan(context.Background(), "custom", "checkout")
	req, _ := http.NewRequestWithContext(ctx, "GET", trusted.URL+"/private?key=private", nil)
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	parent.End(nil)
	if req.Header.Get("traceparent") != "" {
		t.Error("changed the caller's request")
	}
	failed, _ := http.NewRequest("GET", "http://127.0.0.1:1/", nil)
	if _, err := client.Do(failed); err == nil {
		t.Error("expected a connection error")
	}

	got := drain(t, c, events)
	host := func(s *httptest.Server) string { return "GET " + s.Listener.Addr().String() }
	first, second, root := got[host(trusted)].Context, got[host(other)].Context, got["checkout"].Context
	if want := "00-" + root["traceId"].(string) + "-" + first["spanId"].(string) + "-01"; headers["trusted"] != want {
		t.Errorf("trusted got %q, want %q", headers["trusted"], want)
	}
	if headers["other"] != "" {
		t.Error("trace ID leaked to an unlisted origin through a redirect")
	}
	if first["parentSpanId"] != root["spanId"] || first["status"] != "ok" || first["statusCode"] != 302.0 ||
		second["status"] != "error" || second["statusCode"] != 500.0 || got["GET 127.0.0.1:1"].Context["status"] != "error" {
		t.Error(first, second)
	}
	if raw, _ := json.Marshal(got); len(got) != 4 || strings.Contains(string(raw), "private") {
		t.Errorf("unexpected events %s", raw)
	}
}

func TestTraceTransportKeepsExistingHeader(t *testing.T) {
	c := New(Options{DSN: "http://et_test@127.0.0.1:1/1"})
	var sent string
	rt := c.TraceTransport(roundTrip(func(r *http.Request) (*http.Response, error) {
		sent = r.Header.Get("traceparent")
		return &http.Response{StatusCode: 200, Body: http.NoBody}, nil
	}), "https://api.example.com:443")
	req, _ := http.NewRequest("GET", "https://api.example.com/", nil)
	if rt.RoundTrip(req); !traceparentPattern.MatchString(sent) {
		t.Errorf("default port did not match: %q", sent)
	}
	req.Header.Set("traceparent", incomingHeader)
	if rt.RoundTrip(req); sent != incomingHeader {
		t.Errorf("replaced another tracer's header with %q", sent)
	}
	flush(t, c)
}

// Installing the wrapper globally must not time the SDK's own delivery.
func TestGlobalTransportDoesNotRecurse(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn})
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	http.DefaultTransport = c.TraceTransport(original)
	_, span := c.StartSpan(context.Background(), "custom", "once")
	span.End(nil)
	if got := drain(t, c, events); len(got) != 1 {
		t.Fatal(got)
	}
}

func TestDisabledTracing(t *testing.T) {
	var none *Client
	for _, c := range []*Client{none, New(Options{TraceHTTP: true})} {
		ctx, span := c.StartSpan(context.Background(), "custom", "off")
		if span != nil || ctx != context.Background() {
			t.Error("disabled client started a span")
		}
		span.End(nil)
		if c.TraceTransport(nil) != http.DefaultTransport {
			t.Error("disabled client wrapped the transport")
		}
	}
}

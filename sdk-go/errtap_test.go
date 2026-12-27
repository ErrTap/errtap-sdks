package errtap

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

func flush(t *testing.T, c *Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.Flush(ctx); err != nil {
		t.Fatal(err)
	}
}

func receiver(t *testing.T) (string, <-chan Event) {
	t.Helper()
	events := make(chan Event, 100)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Authorization") != "DSN et_test" || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Idempotency-Key") == "" {
			t.Error("missing or invalid ingest headers")
		}
		var e Event
		if err := json.NewDecoder(r.Body).Decode(&e); err != nil {
			t.Error(err)
		}
		e.Kind = strings.TrimPrefix(r.URL.Path, "/ingest/")
		events <- e
		w.WriteHeader(202)
	}))
	t.Cleanup(server.Close)
	return strings.Replace(server.URL, "://", "://et_test@", 1) + "/42", events
}

func TestCapture(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, IncludeErrorMessages: true, Tags: Fields{"app": "store", "flow": "initial"}, Environment: "staging", Release: "1.2.3",
		BeforeSend: func(e *Event) bool {
			if e.Context["apiKey"] != "[redacted]" {
				t.Error("hook saw credential")
			}
			e.Context["sdkName"] = "spoof"
			e.Context["extra"] = []map[string]string{{"Token": "hidden", "href": "https://example.test/?hidden"}}
			return true
		}})
	ctx := WithScope(context.Background(), Scope{
		URL: "/orders?hidden", Tags: Fields{"flow": "checkout"}, User: Fields{"id": "42"},
		Context: Fields{"requestId": "req", "apiKey": "hidden"}, Fingerprint: "payment-failed",
	})
	c.CaptureError(ctx, nil)
	c.CaptureError(ctx, errors.New("payment failed"))
	fields := Fields{"attempt": 2}
	c.Log(ctx, slog.LevelWarn, "retrying", fields)
	fields["attempt"] = 3
	flush(t, c)
	if len(events) != 2 {
		t.Fatal(c.Stats())
	}
	for range 2 {
		e := <-events
		raw, _ := json.Marshal(e)
		if strings.Contains(string(raw), "hidden") || e.Context["sdkName"] != sdkName || e.Context["sdkVersion"] != Version ||
			e.URL != "/orders" || e.Tags["app"] != "store" || e.Tags["flow"] != "checkout" || e.Context["requestId"] != "req" || e.Environment != "staging" || e.Release != "1.2.3" {
			t.Errorf("unexpected payload %s", raw)
		}
		switch e.Kind {
		case "error":
			if e.Message != "payment failed" || e.User["id"] != "42" || e.Fingerprint != "payment-failed" || !strings.HasPrefix(e.Stacktrace, "at "+sdkName+".TestCapture (") {
				t.Errorf("unexpected error %+v", e)
			}
		case "log":
			if e.Level != "warning" || e.Context["attempt"] != float64(2) || e.User != nil || e.Fingerprint != "" || e.Type != "" {
				t.Errorf("unexpected log %+v", e)
			}
		default:
			t.Fatal(e.Kind)
		}
	}
}

func TestMiddleware(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn})
	original := errors.New("panic in handler")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		c.RecordSpan(r.Context(), "db.query", "load items", 1500*time.Microsecond, true)
		panic(original)
	})
	h := c.Middleware(mux)
	func() {
		defer func() {
			if recover() != original {
				t.Fatal("panic changed")
			}
		}()
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/items/private?secret=1", nil))
	}()
	flush(t, c)
	if len(events) != 2 {
		t.Fatal(c.Stats())
	}
	a, b := <-events, <-events
	if a.Kind == "log" {
		a, b = b, a
	}
	if a.Level != "fatal" || a.URL != "" || a.Context["route"] != "/items/{id}" || b.Context["route"] != "/items/{id}" || a.Tags["method"] != "GET" || a.Message != "panic" ||
		!strings.HasPrefix(a.Stacktrace, "at "+sdkName+".TestMiddleware.func1") {
		t.Errorf("unexpected panic %+v", a)
	}
	if b.Message != "errtap.span" || b.Context["durationMs"] != 1.5 || b.Context["status"] != "error" || b.Context["spanId"] == nil {
		t.Error(b)
	}
	for _, k := range []string{"requestId", "traceId"} {
		if a.Context[k] == nil || a.Context[k] != b.Context[k] {
			t.Error(k)
		}
	}
}

func TestConcurrentScopes(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn})
	parent := WithScope(context.Background(), Scope{Context: Fields{"traceId": "root"}})
	var wg sync.WaitGroup
	for i := range 32 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id := fmt.Sprint(i)
			ctx := WithScope(parent, Scope{User: Fields{"id": id}, Context: Fields{"requestId": id}})
			c.CaptureMessage(ctx, id)
		}()
	}
	wg.Wait()
	flush(t, c)
	if len(events) != 32 {
		t.Fatal(c.Stats())
	}
	for range 32 {
		e := <-events
		if e.User["id"] != e.Message || e.Context["requestId"] != e.Message || e.Context["traceId"] != "root" {
			t.Error(e)
		}
	}
}

func TestLimitsAndFiltering(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, BeforeSend: func(e *Event) bool {
		switch e.Message {
		case "panic":
			panic("broken hook")
		case "drop":
			return false
		}
		return true
	}})
	ctx := WithScope(context.Background(), Scope{Context: Fields{"large": strings.Repeat("x", 32768)}, User: Fields{"bad": make(chan int)}})
	for _, msg := range []string{"panic", "drop", "", strings.Repeat("🎸", 2001)} {
		c.CaptureMessage(ctx, msg)
	}
	flush(t, c)
	if len(events) != 1 || c.Stats().Filtered != 3 {
		t.Fatal(c.Stats())
	}
	e := <-events
	if utf8.RuneCountInString(e.Message) != 2000 || e.Context["sdkName"] != sdkName || e.Context["large"] != nil || e.User != nil || e.Environment != "production" {
		t.Error(e)
	}
}

func TestLocation(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, IncludeErrorMessages: true, Repository: "example/store", SourcePrefix: "services/api"})
	h := c.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.CaptureError(r.Context(), errors.New("unmatched"))
		ctx := WithRoute(r.Context(), "POST", "/orders/{id}", "submitOrder")
		c.CaptureError(ctx, errors.New("matched"))
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/orders/private?key=hidden", nil))
	c.CaptureError(WithJob(context.Background(), "SendReceipt", "emails"), errors.New("worker"))
	flush(t, c)
	if len(events) != 3 {
		t.Fatal(c.Stats())
	}
	for range 3 {
		e := <-events
		raw, _ := json.Marshal(e)
		if strings.Contains(string(raw), "private?") || strings.Contains(string(raw), "/orders/private") || strings.Contains(string(raw), "hidden") || e.Context["repository"] != "example/store" || e.Context["sourcePrefix"] != "services/api" {
			t.Fatal(string(raw))
		}
		switch e.Message {
		case "unmatched":
			if e.Context["route"] != nil || e.URL != "" {
				t.Fatal(e)
			}
		case "matched":
			if e.Context["route"] != "/orders/{id}" || e.Context["handler"] != "submitOrder" || e.Tags["method"] != "POST" {
				t.Fatal(e)
			}
		case "worker":
			if e.Context["job"] != "SendReceipt" || e.Context["queue"] != "emails" || e.Context["route"] != nil {
				t.Fatal(e)
			}
		}
	}
}

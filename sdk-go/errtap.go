// Package errtap reports errors, panics, structured logs and operation timings
// to ErrTap. Sends are asynchronous. Call Client.Flush before exiting.
package errtap

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"runtime"
	"strings"
	"time"
)

// Version is the SDK version included in each event.
const Version = "0.1.0"
const sdkName = "github.com/ErrTap/errtap-sdks/sdk-go"

// Fields is a set of JSON-compatible values.
type Fields map[string]any

// Options configures a Client. Treat configuration maps as immutable after New.
type Options struct {
	DSN         string
	Endpoint    string // Optional full error endpoint. Required for bare keys.
	Environment string // Defaults to production.
	Release     string
	Tags        Fields
	Transport   http.RoundTripper
	// BeforeSend runs synchronously and may edit or discard an event.
	// Return true to send. It must be concurrency-safe and must not call Client methods.
	BeforeSend func(*Event) bool
}

// Scope carries request-local data. User and Fingerprint apply only to issues.
type Scope struct {
	Tags        Fields `json:"tags,omitempty"`
	Context     Fields `json:"context,omitempty"`
	User        Fields `json:"user,omitempty"`
	URL         string `json:"url,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

type scopeKey struct{}

func merge(a, b Fields) Fields {
	out := Fields{}
	maps.Copy(out, a)
	maps.Copy(out, b)
	return out
}

// WithScope returns a derived context. Tags and Context merge with the parent.
// A supplied User replaces the previous one. Treat nested values as immutable.
func WithScope(ctx context.Context, s Scope) context.Context {
	parent, _ := ctx.Value(scopeKey{}).(Scope)
	s.Tags = merge(parent.Tags, s.Tags)
	s.Context = merge(parent.Context, s.Context)
	if s.User == nil {
		s.User = parent.User
	}
	if s.URL == "" {
		s.URL = parent.URL
	}
	if s.Fingerprint == "" {
		s.Fingerprint = parent.Fingerprint
	}
	return context.WithValue(ctx, scopeKey{}, s)
}

// Event is the payload exposed to BeforeSend. Kind is "error" or "log".
type Event struct {
	Scope
	Kind        string `json:"-"`
	Message     string `json:"message"`
	Type        string `json:"type,omitempty"`
	Stacktrace  string `json:"stacktrace,omitempty"`
	Level       string `json:"level"`
	Environment string `json:"environment,omitempty"`
	Release     string `json:"release,omitempty"`
}

// CaptureError records err with the stack at the capture site. Nil errors are ignored.
func (c *Client) CaptureError(ctx context.Context, err error) {
	if err == nil || !c.Enabled() {
		return
	}
	kind := fmt.Sprintf("%T", err)
	message := fmt.Sprint(err)
	if message == "" {
		message = kind
	}
	c.submit(ctx, &c.errors, Event{Type: kind, Message: message, Level: "error", Stacktrace: stack()})
}

// CaptureMessage creates an issue without a stack trace.
func (c *Client) CaptureMessage(ctx context.Context, message string) {
	c.submit(ctx, &c.errors, Event{Type: "Message", Message: message, Level: "error"})
}

// Recover reports and re-panics with the original value. Defer it directly
// in the goroutine being monitored, inside any existing recovery handler.
func (c *Client) Recover(ctx context.Context) {
	if v := recover(); v != nil {
		if c.Enabled() && v != http.ErrAbortHandler {
			message := fmt.Sprint(v)
			if message == "" {
				message = "panic"
			}
			c.submit(ctx, &c.errors, Event{Type: "panic", Message: message, Level: "fatal", Stacktrace: stack()})
		}
		panic(v)
	}
}

// Middleware reports escaping panics and adds method, path and correlation
// IDs to reports sent with r.Context(). It does not read headers or bodies.
func (c *Client) Middleware(next http.Handler) http.Handler {
	if !c.Enabled() {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := WithScope(r.Context(), Scope{URL: r.URL.EscapedPath(), Tags: Fields{"method": r.Method}})
		s := ctx.Value(scopeKey{}).(Scope)
		for _, key := range []string{"requestId", "traceId"} {
			if s.Context[key] == nil {
				s.Context[key] = randomID(16)
			}
		}
		defer c.Recover(ctx)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// Log records a structured log. Fields override the request's context values.
func (c *Client) Log(ctx context.Context, level slog.Level, message string, fields Fields) {
	name := "debug"
	switch {
	case level >= slog.LevelError:
		name = "error"
	case level >= slog.LevelWarn:
		name = "warning"
	case level >= slog.LevelInfo:
		name = "info"
	}
	c.submit(ctx, &c.logs, Event{Message: message, Level: name, Scope: Scope{Context: fields}})
}

// RecordSpan sends one timing log. Use stable labels without query text or IDs.
func (c *Client) RecordSpan(ctx context.Context, operation, name string, elapsed time.Duration, failed bool) {
	if !c.Enabled() {
		return
	}
	s, _ := ctx.Value(scopeKey{}).(Scope)
	fields := Fields{
		"operation":  clip(operation, 64),
		"name":       clip(name, 200),
		"durationMs": float64(max(elapsed.Microseconds(), 0)) / 1000,
		"status":     "ok",
		"spanId":     randomID(8),
	}
	if s.Context["traceId"] == nil {
		fields["traceId"] = randomID(16)
	}
	if parent := s.Context["spanId"]; parent != nil {
		fields["parentSpanId"] = parent
	}
	if failed {
		fields["status"] = "error"
	}
	c.Log(ctx, slog.LevelInfo, "errtap.span", fields)
}

func stack() string {
	var pcs [64]uintptr
	n := runtime.Callers(3, pcs[:])
	frames := runtime.CallersFrames(pcs[:n])
	var b strings.Builder
	for {
		f, more := frames.Next()
		if f.Function != "runtime.gopanic" {
			// The backend groups the first five "at" frames without line numbers.
			fmt.Fprintf(&b, "at %s (%s:%d)\n", f.Function, f.File, f.Line)
		}
		if !more {
			break
		}
	}
	return b.String()
}

// Package errtap reports errors, panics, logs and timings to ErrTap.
//
// Create one [Client] with [New] and share it between goroutines. Events are
// sent in the background, so call [Client.Flush] before your program exits.
//
// Repository: https://github.com/ErrTap/errtap-sdks
//
// For more information, see https://docs.errtap.com/platforms/go.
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
const Version = "0.4.0"
const sdkName = "github.com/ErrTap/errtap-sdks/sdk-go"

// Fields is a set of JSON-compatible values.
type Fields map[string]any

// Options configures a Client. Treat configuration maps as immutable after New.
type Options struct {
	// DSN identifies your project. A missing or invalid DSN disables the client.
	DSN string
	// Endpoint is the full URL for errors. It defaults to the DSN's host and is
	// required when DSN is a bare key.
	Endpoint string
	// Environment is added to every event. It defaults to "production".
	Environment string
	// Release is your version or commit SHA.
	Release string
	// Repository is the owner/repository on GitHub, used to link source lines.
	// Set Release to a full commit SHA as well.
	Repository string
	// SourceRoot is the build directory or module prefix to strip from source paths.
	SourceRoot string
	// SourcePrefix is the service's subdirectory in a monorepo.
	SourcePrefix string
	// Tags are added to every error and log.
	Tags Fields
	// Transport sends events. It defaults to http.DefaultTransport.
	Transport http.RoundTripper
	// TraceHTTP makes Middleware time every request. Each request then uses one log event.
	TraceHTTP bool
	// IncludeErrorMessages opts in to sending potentially sensitive error and panic text.
	IncludeErrorMessages bool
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
	c.submit(ctx, &c.errors, c.failure(kind, err, "error", c.stack()))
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
			c.submit(ctx, &c.errors, c.failure("panic", v, "fatal", c.stack()))
		}
		panic(v)
	}
}

// WithRoute attaches a registered path template for a custom router. Never
// pass request URLs, interpolated paths or user-supplied handler names.
func WithRoute(ctx context.Context, method, template, handler string) context.Context {
	fields := Fields{}
	if strings.HasPrefix(template, "/") && !strings.ContainsAny(template, "?#\r\n") {
		fields["route"] = clip(template, 512)
		// Name the request's span too. Middleware cannot see a custom router's match.
		if span, ok := ctx.Value(requestSpanKey{}).(*Span); ok {
			span.setRoute(clip(method, 16), clip(template, 512))
		}
	}
	if handler != "" {
		fields["handler"] = clip(handler, 256)
	}
	return WithScope(ctx, Scope{Tags: Fields{"method": clip(method, 16)}, Context: fields})
}

// WithJob attaches static worker labels, never job arguments or payloads.
func WithJob(ctx context.Context, job, queue string) context.Context {
	return WithScope(ctx, Scope{Context: Fields{"job": clip(job, 256), "queue": clip(queue, 128)}})
}

// Middleware records registered ServeMux patterns, never concrete paths.
// For other routers call WithRoute after matching the request. It continues the
// trace in an incoming traceparent header and starts a new one otherwise.
func (c *Client) Middleware(next http.Handler) http.Handler {
	if !c.Enabled() {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var pattern string
		if mux, ok := next.(*http.ServeMux); ok && r.Method != http.MethodConnect {
			_, pattern = mux.Handler(r)
			// Patterns can include a method and host. Drop those. Skip
			// CONNECT above because redirect targets can contain path values.
			if i := strings.IndexByte(pattern, '/'); i >= 0 {
				pattern = pattern[i:]
			}
		}
		ctx := WithRoute(r.Context(), r.Method, pattern, "")
		s := ctx.Value(scopeKey{}).(Scope)
		if s.Context["requestId"] == nil {
			s.Context["requestId"] = randomID(16)
		}
		if s.Context["traceId"] == nil {
			if trace, parent := incomingTrace(r.Header); trace != "" {
				s.Context["traceId"], s.Context["parentSpanId"] = trace, parent
			} else {
				s.Context["traceId"] = randomID(16)
			}
		}
		if c.opts.TraceHTTP {
			route, _ := s.Context["route"].(string)
			c.serve(next, w, r.WithContext(ctx), route)
			return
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

// RecordSpan sends one timing log for work that has already finished. To nest other
// spans inside it, use StartSpan. Use stable labels without query text or IDs.
func (c *Client) RecordSpan(ctx context.Context, operation, name string, elapsed time.Duration, failed bool) {
	if !c.Enabled() {
		return
	}
	s, _ := ctx.Value(scopeKey{}).(Scope)
	fields := Fields{"spanId": randomID(8)}
	if s.Context["traceId"] == nil {
		fields["traceId"] = randomID(16)
	}
	if parent := s.Context["spanId"]; parent != nil {
		fields["parentSpanId"] = parent
	}
	c.logSpan(ctx, operation, name, elapsed, failed, fields)
}

func (c *Client) stack() string {
	var pcs [64]uintptr
	n := runtime.Callers(3, pcs[:])
	frames := runtime.CallersFrames(pcs[:n])
	root := strings.TrimRight(strings.ReplaceAll(c.opts.SourceRoot, "\\", "/"), "/")
	var b strings.Builder
	for {
		f, more := frames.Next()
		if f.Function != "runtime.gopanic" {
			// The backend groups the first five "at" frames without line numbers.
			file := strings.ReplaceAll(f.File, "\\", "/")
			if root != "" {
				file = strings.TrimPrefix(file, root+"/")
			}
			fmt.Fprintf(&b, "at %s (%s:%d)\n", f.Function, file, f.Line)
		}
		if !more {
			break
		}
	}
	return b.String()
}

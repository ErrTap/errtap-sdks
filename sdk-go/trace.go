package errtap

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	traceparentPattern = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$`)
	traceIDPattern     = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

type requestSpanKey struct{}

// Span is one running operation. A nil Span is valid and does nothing.
type Span struct {
	client    *Client
	ctx       context.Context // The parent's context. Explicit IDs below override it.
	operation string
	start     time.Time
	traceID   string
	spanID    string
	parentID  any

	mu    sync.Mutex
	name  string
	route string
	ended bool
}

// StartSpan starts timing an operation. Pass the returned context to nested work
// so that its spans, logs and errors join this trace. Each ended span sends one log.
// Use stable labels without query text or IDs. End the span exactly once.
func (c *Client) StartSpan(ctx context.Context, operation, name string) (context.Context, *Span) {
	if !c.Enabled() {
		return ctx, nil
	}
	scope, _ := ctx.Value(scopeKey{}).(Scope)
	s := &Span{client: c, ctx: ctx, operation: operation, name: name, start: time.Now(), spanID: randomID(8)}
	s.parentID = scope.Context["spanId"]
	if s.parentID == nil {
		s.parentID = scope.Context["parentSpanId"] // The calling service's span.
	}
	s.traceID, _ = scope.Context["traceId"].(string)
	if !traceIDPattern.MatchString(s.traceID) || strings.Trim(s.traceID, "0") == "" {
		s.traceID = randomID(16)
	}
	return WithScope(ctx, Scope{Context: s.ids()}), s
}

func (s *Span) ids() Fields {
	ids := Fields{"traceId": s.traceID, "spanId": s.spanID}
	if s.parentID != nil {
		ids["parentSpanId"] = s.parentID
	}
	return ids
}

// End records the duration. A non-nil err marks the span as failed. The error
// itself is not sent. Use CaptureError for that. Later calls do nothing.
func (s *Span) End(err error) { s.end(err != nil, 0) }

func (s *Span) end(failed bool, statusCode int) {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return
	}
	s.ended = true
	fields, name := s.ids(), s.name
	if s.route != "" {
		fields["route"] = s.route
	}
	s.mu.Unlock()
	if statusCode != 0 {
		fields["statusCode"] = statusCode
	}
	s.client.logSpan(s.ctx, s.operation, name, time.Since(s.start), failed, fields)
}

func (s *Span) setRoute(method, route string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.name, s.route = method+" "+route, route
}

func (c *Client) logSpan(ctx context.Context, operation, name string, elapsed time.Duration, failed bool, fields Fields) {
	fields["operation"] = clip(operation, 64)
	fields["name"] = clip(name, 200)
	fields["durationMs"] = float64(max(elapsed.Microseconds(), 0)) / 1000
	fields["status"] = "ok"
	if failed {
		fields["status"] = "error"
	}
	c.Log(ctx, slog.LevelInfo, "errtap.span", fields)
}

// incomingTrace reads a W3C traceparent header. Malformed values are ignored.
func incomingTrace(h http.Header) (traceID, parentID string) {
	m := traceparentPattern.FindStringSubmatch(h.Get("Traceparent"))
	if m == nil || strings.Trim(m[1], "0") == "" || strings.Trim(m[2], "0") == "" {
		return "", ""
	}
	return m[1], m[2]
}

// serve times one request. A panic keeps unwinding and marks the span as failed.
func (c *Client) serve(next http.Handler, w http.ResponseWriter, r *http.Request, route string) {
	name := "request"
	if route != "" {
		name = route
	}
	ctx, span := c.StartSpan(r.Context(), "http.server", clip(r.Method, 16)+" "+name)
	status := &statusWriter{ResponseWriter: w}
	completed := false
	defer func() { span.end(!completed || status.code >= 400, status.code) }()
	defer c.Recover(ctx)
	next.ServeHTTP(status.wrap(), r.WithContext(context.WithValue(ctx, requestSpanKey{}, span)))
	completed = true
}

// statusWriter remembers the response status. The code stays 0 when the handler
// writes nothing or takes over the connection.
type statusWriter struct {
	http.ResponseWriter
	code int
}

// Unwrap supports http.ResponseController.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *statusWriter) WriteHeader(code int) {
	if w.code < 200 { // 1xx responses can precede the final one.
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.code < 200 {
		w.code = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// ReadFrom keeps the server's sendfile path for file downloads.
func (w *statusWriter) ReadFrom(r io.Reader) (int64, error) {
	if w.code < 200 {
		w.code = http.StatusOK
	}
	return io.Copy(w.ResponseWriter, r)
}

// wrap exposes streaming and WebSocket support only when the server has it,
// because handlers and libraries test for these interfaces directly.
// ponytail: http.Pusher is not forwarded, since browsers dropped HTTP/2 push.
func (w *statusWriter) wrap() http.ResponseWriter {
	f, canFlush := w.ResponseWriter.(http.Flusher)
	h, canHijack := w.ResponseWriter.(http.Hijacker)
	switch {
	case canFlush && canHijack:
		return struct {
			*statusWriter
			http.Flusher
			http.Hijacker
		}{w, f, h}
	case canFlush:
		return struct {
			*statusWriter
			http.Flusher
		}{w, f}
	case canHijack:
		return struct {
			*statusWriter
			http.Hijacker
		}{w, h}
	}
	return w
}

// TraceTransport times outgoing requests made with their caller's context. A nil
// base uses http.DefaultTransport. The trace ID is sent only to the origins in
// propagateTo, such as "https://api.example.com". List only services you trust.
// Spans record the method, host and status, never the path, headers or body.
func (c *Client) TraceTransport(base http.RoundTripper, propagateTo ...string) http.RoundTripper {
	if base == nil {
		base = http.DefaultTransport
	}
	if !c.Enabled() {
		return base
	}
	t := &traceTransport{client: c, base: base, origins: map[string]bool{}}
	for _, raw := range propagateTo {
		if u := httpURL(raw); u != nil {
			t.origins[origin(u)] = true
		}
	}
	return t
}

type traceTransport struct {
	client  *Client
	base    http.RoundTripper
	origins map[string]bool
}

func (t *traceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	// If an app installs this as http.DefaultTransport, the SDK's own delivery
	// passes through here. Timing it would send a span for every span, forever.
	if strings.HasPrefix(r.Header.Get("Authorization"), "DSN ") {
		return t.base.RoundTrip(r)
	}
	method := r.Method
	if method == "" {
		method = http.MethodGet
	}
	_, span := t.client.StartSpan(r.Context(), "http.client", clip(method, 16)+" "+r.URL.Host)
	// Redirects arrive here one hop at a time, so each origin is checked.
	if t.origins[origin(r.URL)] && r.Header.Get("Traceparent") == "" {
		r = r.Clone(r.Context()) // A RoundTripper must not change the caller's request.
		if r.Header == nil {
			r.Header = http.Header{}
		}
		r.Header.Set("Traceparent", "00-"+span.traceID+"-"+span.spanID+"-01")
	}
	res, err := t.base.RoundTrip(r)
	if err != nil || res == nil {
		span.end(true, 0)
		return res, err
	}
	span.end(res.StatusCode >= 400, res.StatusCode)
	return res, nil
}

func origin(u *url.URL) string {
	scheme, port := strings.ToLower(u.Scheme), u.Port()
	if port == "" {
		port = "80"
		if scheme == "https" {
			port = "443"
		}
	}
	return scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

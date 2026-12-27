package errtap

import (
	"bytes"
	"context"
	"encoding/json"
	"runtime"
	"strings"
)

func clip(s string, n int) string {
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}

func scrub(v any) {
	switch obj := v.(type) {
	case []any:
		for _, item := range obj {
			scrub(item)
		}
	case map[string]any:
		for k, value := range obj {
			key := strings.ToLower(k)
			switch key {
			case "url", "uri", "href", "referrer":
				if raw, ok := value.(string); ok {
					obj[k] = stripQuery(raw)
					continue
				}
			}
			for _, secret := range []string{"password", "passphrase", "secret", "authorization", "cookie", "token", "api-key", "api_key", "apikey"} {
				if strings.Contains(key, secret) {
					obj[k] = "[redacted]"
					break
				}
			}
			scrub(value)
		}
	}
}

func stripQuery(s string) string {
	if i := strings.IndexAny(s, "?#"); i >= 0 {
		return s[:i]
	}
	return s
}

// Normalize nested structs and typed maps without modifying caller data.
// A single invalid or oversized bag must not cost the whole report.
func clean(fields Fields) (out Fields) {
	defer func() {
		if recover() != nil {
			out = nil
		}
	}()
	if len(fields) == 0 {
		return nil
	}
	b, err := json.Marshal(fields)
	if err != nil || len(b) > 32*1024 {
		return nil
	}
	var obj map[string]any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if dec.Decode(&obj) != nil {
		return nil
	}
	scrub(obj)
	if b, err = json.Marshal(obj); err != nil || len(b) > 32*1024 {
		return nil
	}
	return obj
}

func (e *Event) normalize(log bool) {
	e.URL = clip(stripQuery(e.URL), 2000)
	e.Tags = clean(e.Tags)
	identity := Fields{"sdk": "go", "sdkName": sdkName, "sdkVersion": Version, "go": runtime.Version()}
	e.Context = clean(merge(e.Context, identity))
	if e.Context == nil {
		e.Context = identity
	}
	if log {
		e.Kind = "log"
		e.User, e.Fingerprint, e.Type, e.Stacktrace = nil, "", "", ""
		e.Message = clip(e.Message, 8192)
	} else {
		e.Kind = "error"
		e.User = clean(e.User)
		e.Message = clip(e.Message, 2000)
		e.Type = clip(e.Type, 200)
		e.Stacktrace = clip(e.Stacktrace, 50000)
		e.Fingerprint = clip(e.Fingerprint, 200)
	}
	e.Environment = clip(e.Environment, 100)
	e.Release = clip(e.Release, 100)
	e.Level = clip(e.Level, 50)
}

func (c *Client) prepare(ctx context.Context, e *Event, log bool) []byte {
	defer func() { _ = recover() }() // A failing filter must never leak unfiltered data.
	s, _ := ctx.Value(scopeKey{}).(Scope)
	s.Tags = merge(c.opts.Tags, s.Tags)
	cause, _ := e.Context["errtapCause"].(string)
	s.Context = merge(s.Context, e.Context)
	if !log && cause == "" {
		delete(s.Context, "errtapCause")
	}
	if !log {
		if c.opts.Repository != "" {
			s.Context["repository"] = c.opts.Repository
		}
		if c.opts.SourcePrefix != "" {
			s.Context["sourcePrefix"] = c.opts.SourcePrefix
		}
	}
	e.Scope = s
	e.Environment, e.Release = c.opts.Environment, c.opts.Release
	e.normalize(log)
	if c.opts.BeforeSend != nil {
		if !c.opts.BeforeSend(e) {
			return nil
		}
		e.normalize(log)
	}
	if token, ok := e.Context["errtapCause"].(string); !log && (!ok || token != cause) {
		delete(e.Context, "errtapCause")
	}
	if e.Message == "" {
		return nil
	}
	body, _ := json.Marshal(e)
	return body
}

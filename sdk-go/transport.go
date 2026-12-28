package errtap

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxPending = 100

var keyPattern = regexp.MustCompile(`^et_[A-Za-z0-9_-]+$`)

func httpURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.HasSuffix(u.Host, ":") {
		return nil
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return nil
		}
	}
	return u
}

func resolve(dsn, endpoint string) (key, errors, logs string) {
	key = strings.TrimSpace(dsn)
	if u := httpURL(key); u != nil && u.User != nil {
		if _, hasPassword := u.User.Password(); hasPassword {
			return "", "", ""
		}
		key = u.User.Username()
		if endpoint == "" {
			endpoint = u.Scheme + "://" + u.Host + "/ingest/error"
		}
	}
	u := httpURL(endpoint)
	if !keyPattern.MatchString(key) || u == nil || u.User != nil {
		return "", "", ""
	}
	return key, u.String(), u.Scheme + "://" + u.Host + "/ingest/log"
}

func randomID(size int) string {
	b := make([]byte, size)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Each endpoint has its own capacity and cooldown. A flood of logs must
// never prevent an error from being submitted.
type destination struct {
	url     string
	pending int
	until   time.Time
}

// DeliveryStats contains cumulative local counters. Sent counts HTTP acceptance.
type DeliveryStats struct {
	Sent, Failed, RateLimited, Busy, Filtered uint64
}

// Client can be shared across goroutines. Create one per project with New.
type Client struct {
	opts         Options
	key          string
	http         http.Client
	errors, logs destination

	mu    sync.Mutex
	idle  chan struct{}
	stats DeliveryStats
}

// New returns a disabled client for a missing or invalid DSN.
func New(opts Options) *Client {
	if opts.Environment == "" {
		opts.Environment = "production"
	}
	c := &Client{opts: opts}
	c.key, c.errors.url, c.logs.url = resolve(opts.DSN, opts.Endpoint)
	c.http = http.Client{
		Transport: opts.Transport, Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return c
}

// Enabled reports whether the client has a valid DSN and can send events.
func (c *Client) Enabled() bool { return c != nil && c.key != "" }

// Stats returns a snapshot without sending telemetry.
func (c *Client) Stats() DeliveryStats {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stats
}

// Flush waits for pending sends and retries to finish. A timeout stops
// waiting without canceling the requests. Check Stats for delivery outcomes.
func (c *Client) Flush(ctx context.Context) error {
	c.mu.Lock()
	idle := c.idle
	c.mu.Unlock()
	if idle == nil {
		return nil
	}
	select {
	case <-idle:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) submit(ctx context.Context, d *destination, e Event) {
	if !c.Enabled() {
		return
	}
	c.mu.Lock()
	if time.Now().Before(d.until) {
		c.stats.RateLimited++
		c.mu.Unlock()
		return
	}
	if d.pending >= maxPending {
		c.stats.Busy++
		c.mu.Unlock()
		return
	}
	if c.idle == nil {
		c.idle = make(chan struct{})
	}
	d.pending++
	c.mu.Unlock()

	// Snapshot caller data before handing it to a background goroutine.
	body := c.prepare(ctx, &e, d == &c.logs)
	if body == nil {
		c.finish(d, &c.stats.Filtered)
		return
	}
	go c.deliver(d, body)
}

func (c *Client) finish(d *destination, counter *uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	*counter++
	d.pending--
	if c.errors.pending+c.logs.pending == 0 {
		close(c.idle)
		c.idle = nil
	}
}

func (c *Client) deliver(d *destination, body []byte) {
	outcome := &c.stats.Failed
	defer func() {
		_ = recover() // A custom RoundTripper can panic.
		c.finish(d, outcome)
	}()
	id := randomID(16)
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * 200 * time.Millisecond)
			c.mu.Lock()
			paused := time.Now().Before(d.until)
			c.mu.Unlock()
			if paused {
				outcome = &c.stats.RateLimited
				return
			}
		}
		req, err := http.NewRequest(http.MethodPost, d.url, bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Authorization", "DSN "+c.key)
		req.Header.Set("Idempotency-Key", id)
		req.Header.Set("Content-Type", "application/json")
		res, err := c.http.Do(req)
		if err != nil {
			continue
		}
		io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		res.Body.Close()
		switch status := res.StatusCode; {
		case status >= 200 && status < 300:
			outcome = &c.stats.Sent
			return
		case status == http.StatusTooManyRequests:
			until := retryAt(res.Header, time.Now())
			c.mu.Lock()
			if until.After(d.until) {
				d.until = until
			}
			c.mu.Unlock()
			outcome = &c.stats.RateLimited
			return
		case status != http.StatusRequestTimeout && status < 500:
			return
		}
	}
}

func retryAt(h http.Header, now time.Time) time.Time {
	raw := h.Get("Retry-After")
	delay := time.Minute
	if seconds, err := strconv.ParseUint(raw, 10, 33); err == nil {
		delay = time.Duration(seconds) * time.Second
	} else if at, err := http.ParseTime(raw); err == nil {
		delay = at.Sub(now)
	}
	switch h.Get("X-ErrTap-Intake-Reason") {
	case "monthly_quota", "priority_reserve":
		delay = min(delay, time.Hour)
	}
	return now.Add(delay)
}

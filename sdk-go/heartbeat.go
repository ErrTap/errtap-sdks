package errtap

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// Heartbeat describes a cron run. Use the same unique RunID for both check-ins.
type Heartbeat struct {
	Status   string        `json:"status"` // start, success or failure
	RunID    string        `json:"runId,omitempty"`
	Duration time.Duration `json:"-"`
	Error    string        `json:"error,omitempty"` // Sanitized failure summary
}

// CheckIn posts synchronously to a trusted monitor URL. The URL contains
// its own credential. No project DSN is required or sent.
func (c *Client) CheckIn(ctx context.Context, endpoint string, run Heartbeat) bool {
	defer func() { _ = recover() }()
	u := httpURL(endpoint)
	if u == nil || u.User != nil || len(run.RunID) > 100 || run.Duration < 0 {
		return false
	}
	switch run.Status {
	case "start", "success", "failure":
	default:
		return false
	}
	run.Error = clip(run.Error, 1000)
	body, _ := json.Marshal(struct {
		Heartbeat
		DurationMS int64 `json:"durationMs,omitempty"`
	}{run, min(run.Duration.Milliseconds(), 2147483647)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode >= 200 && res.StatusCode < 300
}

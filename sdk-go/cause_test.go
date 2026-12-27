package errtap

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"syscall"
	"testing"
)

type statusFailure int

func (s statusFailure) Error() string       { return "SECRET: body" }
func (s statusFailure) HTTPStatusCode() int { return int(s) }

type brokenFailure struct{}

func (brokenFailure) Error() string { panic("SECRET") }
func (brokenFailure) Unwrap() error { return brokenFailure{} }

type queryFailure string

func (q queryFailure) Error() string    { return "SECRET: SELECT" }
func (q queryFailure) SQLState() string { return string(q) }

func TestCause(t *testing.T) {
	cycle := &url.Error{}
	cycle.Err = cycle
	if ErrorCause(cycle) != "" {
		t.Fatal("cyclic wrapper reported a cause")
	}
	for _, pair := range []struct {
		err  error
		want string
	}{
		{brokenFailure{}, ""},
		{errors.Join(errors.New("SECRET"), fmt.Errorf("SECRET: %w", context.Canceled)), "canceled"},
		{&url.Error{URL: "https://SECRET", Err: syscall.ECONNREFUSED}, "connection_refused"},
		{sql.ErrNoRows, "no_rows"}, {queryFailure("23505"), "duplicate_key"},
		{queryFailure("SECRET"), ""}, {statusFailure(599), "http_599"}, {statusFailure(600), ""},
		{errors.New("duplicate key SECRET"), ""},
	} {
		if got := ErrorCause(pair.err); got != pair.want {
			t.Fatalf("%T: %q != %q", pair.err, got, pair.want)
		}
	}
}

func TestSafeFailures(t *testing.T) {
	dsn, events := receiver(t)
	client := New(Options{DSN: dsn})
	ctx := WithScope(context.Background(), Scope{Context: Fields{"errtapCause": "SECRET"}})
	client.CaptureError(ctx, fmt.Errorf("SECRET: %w", statusFailure(429)))
	client.CaptureError(ctx, errors.New("SECRET"))
	for _, original := range []any{"SECRET", context.DeadlineExceeded} {
		func() {
			defer func() {
				if recover() != original {
					t.Fatal("panic changed")
				}
			}()
			defer client.Recover(ctx)
			panic(original)
		}()
	}
	flush(t, client)
	if len(events) != 4 {
		t.Fatal(len(events))
	}
	codes := map[any]int{}
	for i := 0; i < 4; i++ {
		e := <-events
		raw, _ := json.Marshal(e)
		if strings.Contains(string(raw), "SECRET") {
			t.Fatal("private data leaked")
		}
		codes[e.Context["errtapCause"]]++
	}
	if codes["http_429"] != 1 || codes["deadline"] != 1 || codes[nil] != 2 {
		t.Fatal(codes)
	}
}

func TestCauseFilter(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn, BeforeSend: func(e *Event) bool {
		if e.Context["errtapCause"] != "deadline" {
			t.Error("missing cause")
		}
		e.Context["errtapCause"] = Fields{"raw": "SECRET"}
		return true
	}})
	c.CaptureError(context.Background(), context.DeadlineExceeded)
	flush(t, c)
	if len(events) != 1 || (<-events).Context["errtapCause"] != nil {
		t.Fatal("accepted invalid cause")
	}
}

func TestRuntimeCause(t *testing.T) {
	dsn, events := receiver(t)
	c := New(Options{DSN: dsn})
	func() {
		defer func() { _ = recover() }()
		defer c.Recover(context.Background())
		var items []int
		_ = items[0]
	}()
	flush(t, c)
	if len(events) != 1 || (<-events).Context["errtapCause"] != "out_of_bounds" {
		t.Fatal("missing runtime bounds cause")
	}
}

package errtap

import (
	"context"
	"crypto/x509"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

// ErrorCause returns the first recognized cause code, or an empty string.
// It never serializes a wrapped error, URL, or response.
// Bound both depth and total work for cycles and errors.Join trees.
func ErrorCause(err error) (code string) {
	defer func() { _ = recover() }()
	remaining := 16
	var visit func(error) string
	visit = func(e error) string {
		if e == nil || remaining == 0 {
			return ""
		}
		remaining--
		switch w := e.(type) {
		case interface{ Unwrap() error }:
			if inner := visit(w.Unwrap()); inner != "" {
				return inner
			}
		case interface{ Unwrap() []error }:
			for _, child := range w.Unwrap() {
				if remaining == 0 {
					break
				}
				if inner := visit(child); inner != "" {
					return inner
				}
			}
		}
		return classify(e)
	}
	return visit(err)
}

func classify(e error) string {
	switch e {
	case context.Canceled:
		return "canceled"
	case context.DeadlineExceeded:
		return "deadline"
	case sql.ErrNoRows:
		return "no_rows"
	case driver.ErrBadConn, sql.ErrConnDone:
		return "db_connection"
	case syscall.ECONNREFUSED:
		return "connection_refused"
	case syscall.ECONNRESET:
		return "connection_reset"
	case syscall.EPIPE:
		return "broken_pipe"
	case io.ErrUnexpectedEOF:
		return "unexpected_eof"
	case fs.ErrNotExist, syscall.ENOENT:
		return "file_missing"
	case fs.ErrPermission, syscall.EACCES:
		return "file_permission"
	}
	switch v := e.(type) {
	case *json.SyntaxError:
		return "json_syntax"
	case *json.UnmarshalTypeError:
		return "json_type"
	case *net.DNSError:
		return "dns"
	case x509.UnknownAuthorityError, x509.HostnameError, x509.CertificateInvalidError:
		return "tls_certificate"
	case *exec.ExitError:
		if n := v.ExitCode(); n > 0 && n <= 255 {
			return "process_exit_" + strconv.Itoa(n)
		}
		return "process_failed"
	case interface{ SQLState() string }:
		switch v.SQLState() {
		case "23505":
			return "duplicate_key"
		case "23503":
			return "foreign_key"
		case "23502":
			return "not_null"
		case "40P01":
			return "deadlock"
		case "40001":
			return "serialization_failure"
		case "42P01":
			return "missing_table"
		case "42703":
			return "missing_column"
		case "28P01":
			return "db_auth"
		case "23000":
			return "constraint"
		}
	case *runtime.TypeAssertionError:
		return "type_mismatch"
	case runtime.Error:
		// Only inspect runtime panics, never arbitrary application error text.
		switch msg := v.Error(); {
		case strings.HasPrefix(msg, "runtime error: invalid memory address or nil pointer dereference"):
			return "nil_pointer"
		case strings.HasPrefix(msg, "runtime error: index out of range"), strings.HasPrefix(msg, "runtime error: slice bounds out of range"):
			return "out_of_bounds"
		case msg == "runtime error: integer divide by zero":
			return "division_by_zero"
		}
	}
	var status int
	switch h := e.(type) {
	case interface{ HTTPStatusCode() int }:
		status = h.HTTPStatusCode()
	case interface{ StatusCode() int }:
		status = h.StatusCode()
	}
	if status >= 400 && status <= 599 {
		return "http_" + strconv.Itoa(status)
	}
	// Some wrappers delegate Timeout to the wrapped error recursively.
	// Never start another walk after hitting the traversal limit.
	if _, wrapper := e.(interface{ Unwrap() error }); wrapper {
		return ""
	}
	if t, ok := e.(interface{ Timeout() bool }); ok && t.Timeout() {
		return "timeout"
	}
	return ""
}

func (c *Client) failure(kind string, value any, level, stack string) Event {
	err, _ := value.(error)
	event := Event{Type: kind, Message: kind, Level: level, Stacktrace: stack}
	if cause := ErrorCause(err); cause != "" {
		event.Context = Fields{"errtapCause": cause}
		event.Message += ": " + strings.ReplaceAll(cause, "_", " ")
	}
	if c.opts.IncludeErrorMessages {
		if message := fmt.Sprint(value); message != "" {
			event.Message = message
		}
	}
	return event
}

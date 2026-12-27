# ErrTap for Go

Report errors, panics, structured logs and operation timings from Go 1.22+ services and workers. The SDK uses only the standard library.

- Package: [`github.com/ErrTap/errtap-sdks/sdk-go` v0.3.0](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go@v0.3.0)
- [Go integration guide](https://docs.errtap.com/platforms/go)

## Install

```bash
go get github.com/ErrTap/errtap-sdks/sdk-go@v0.3.0
```

The import path uses the public SDK mirror and the package name is `errtap`.

## Upgrading from v0.1.0

If a filter checks `event.URL`, switch it to `event.Context["route"]` for HTTP middleware reports. Starting with v0.2.0, the middleware captures the registered route template when available and omits the raw path. For example, to skip a registered health endpoint, set this option before calling `errtap.New`.

```go
options.BeforeSend = func(event *errtap.Event) bool {
    return event.Context["route"] != "/health"
}
```

## Quick start

Set `ERRTAP_DSN` to a DSN from **Project settings → Client keys**. Use a development or staging project for the example.

```go
package main

import (
    "context"
    "fmt"
    "log"
    "log/slog"
    "os"
    "time"

    "github.com/ErrTap/errtap-sdks/sdk-go"
)

func main() {
    client := errtap.New(errtap.Options{
        DSN:         os.Getenv("ERRTAP_DSN"),
        Environment: "staging",
        Release:     os.Getenv("GIT_SHA"),
        Tags:        errtap.Fields{"service": "checkout"},
    })
    if !client.Enabled() {
        log.Print("ErrTap disabled. Check ERRTAP_DSN.")
        return
    }

    ctx := errtap.WithScope(context.Background(), errtap.Scope{
        User:    errtap.Fields{"id": "test-user"},
        Context: errtap.Fields{"requestId": "local-checkout"},
    })
    client.Log(ctx, slog.LevelInfo, "checkout started", errtap.Fields{"items": 2})
    client.CaptureError(ctx, fmt.Errorf("checkout: %w", context.DeadlineExceeded))

    shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
    defer cancel()
    if err := client.Flush(shutdown); err != nil {
        log.Print(err)
    }
    log.Printf("ErrTap delivery %+v", client.Stats())
}
```

Open the newest event in **Issues**. **Where this happened** should show the `CaptureError` call and **Why this happened** should say “The operation exceeded its context deadline.” Check **Logs** for the checkout message. Remove the example calls before deployment.

`CaptureError` ignores nil and records the stack at the point of capture. `CaptureMessage(ctx, message)` creates an issue without a stack. Use `Log` with a `log/slog` level for messages that should only appear in Logs.

## HTTP and panic reporting

Share one client per project. Wrap a `net/http` handler and pass the request context to capture calls.

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
    start := time.Now()
    order, err := loadOrder(r.Context(), r.PathValue("id"))
    client.RecordSpan(r.Context(), "db.query", "load order", time.Since(start), err != nil)
    if err != nil {
        client.CaptureError(r.Context(), err)
        http.Error(w, "Unable to load order", http.StatusInternalServerError)
        return
    }
    json.NewEncoder(w).Encode(order)
})
server := &http.Server{Addr: ":8080", Handler: client.Middleware(mux)}
```

Starting in v0.2.0, wrap a `*http.ServeMux` directly to capture a registered template such as `GET /orders/{id}`. Middleware no longer copies request paths. It adds the method, request ID and trace ID even if there is no match. It skips query strings, headers and bodies. A span uses one log and inherits the trace ID. Use stable operation names without SQL, personal data or record IDs.

Escaping panics are reported and rethrown with their original value. Place existing recovery middleware outside ErrTap. The SDK ignores `http.ErrAbortHandler`. In a separate goroutine, use `defer client.Recover(ctx)` directly inside that goroutine. To drain a short-lived process during panic unwinding, register a deferred flush **before** the deferred recovery. An immediate process exit can lose pending events.

## Why this happened

From v0.3.0, `CaptureError` and `Recover` inspect up to 16 errors, following wrapped and joined errors. ErrTap reports the first recognized cause. Pass the error itself or wrap it with `fmt.Errorf("load order: %w", err)`. Converting it to a string loses the connection to the underlying error.

| Error | `context.errtapCause` | Meaning |
| --- | --- | --- |
| `context.DeadlineExceeded` | `deadline` | The operation exceeded its deadline. |
| `context.Canceled` | `canceled` | The context was canceled. The cause code alone cannot identify the caller. |
| `sql.ErrNoRows` | `no_rows` | The query expected a row and found none. |
| `syscall.ECONNREFUSED` | `connection_refused` | The destination refused the connection. |

For a custom reporter, `errtap.ErrorCause(err)` returns the code or an empty string. A plain `errors.New` value generally has no recognized cause. [Read the evidence on an issue](https://docs.errtap.com/concepts/errors#laravel-and-go-error-details).

**Upgrading from v0.2.0 or earlier** · Error and panic text stays local by default. Update `BeforeSend` filters to check `event.Type` or `event.Context["errtapCause"]`. Rebuild and redeploy every service and worker. Setting `IncludeErrorMessages: true` in `errtap.Options` can expose credentials or personal data. Review explicit messages, logs and scope separately.

## Where this happened

For other routers, pass the matched template and a stable handler name in the context you use to capture the error. Use static class or task names for jobs.

```go
ctx := errtap.WithRoute(r.Context(), r.Method, "/orders/{id}", "loadOrder")
client.CaptureError(ctx, err)

jobCtx := errtap.WithJob(context.Background(), "SendReceipt", "emails")
client.CaptureError(jobCtx, jobErr)
```

For a custom router panic, defer `client.Recover(ctx)` with that scoped context inside the handler and use only one reporting recovery layer. Capture returned errors close to the failed call. Go errors generally lack their own stack.

For GitHub links set `Options.Repository` to `owner/repository` and `Release` to the full commit SHA. Set `SourceRoot` to the build directory (or module path for a trimmed build) so frames are repository-relative. If the module is in a subdirectory, set `SourcePrefix` to that directory, for example `services/api`.

## Context and privacy

- `WithScope` merges tags and context with the parent. The inner value wins. A supplied user replaces the parent user. Only errors and messages include `User` and `Fingerprint`. A fingerprint overrides default issue grouping.
- Treat options and scoped data as immutable. Captures serialize fields before returning, so a canceled request does not cancel delivery.
- Common credential fields in nested metadata are redacted. Query strings and fragments are removed from the event URL and metadata fields named `url`, `uri`, `href` or `referrer`. Review free text, paths and user data for sensitive information.
- Set `Options.BeforeSend` to a concurrency-safe `func(*errtap.Event) bool` to edit or filter reports. The callback runs synchronously after redaction. Returning false or panicking drops the report. The SDK checks edited fields again before sending. Avoid calling the client from the callback.
- Each metadata object has a 32 KiB limit. An invalid or oversized object is discarded and SDK identity is retained. Error and log messages are truncated to 2,000 and 8,192 characters respectively.

## Cron monitors

Keep the full heartbeat URL server-side. Use a unique run ID for each execution and reuse it for the completion. Check-ins are synchronous, use the caller's context and return whether the monitor accepted the request. They work independently of the project DSN.

```go
url := os.Getenv("ERRTAP_HEARTBEAT_URL")
client.CheckIn(ctx, url, errtap.Heartbeat{Status: "start", RunID: runID})
start := time.Now()
err := runJob(ctx)
result := errtap.Heartbeat{Status: "success", RunID: runID, Duration: time.Since(start)}
if err != nil {
    result.Status, result.Error = "failure", "import failed"
}
client.CheckIn(ctx, url, result)
```

## Delivery

Use a URL DSN such as `https://et_<key>@<host>/<project>` or a bare key with `Options.Endpoint` set to the full error URL. Logs go to `/ingest/log` on the same origin. Set `Options.Transport` for a custom HTTP transport. The client refuses redirects.

Errors and logs each allow 100 pending sends. Each request has a five-second timeout. Network failures, 408 and 5xx responses get up to two retries with the same idempotency key. A 429 pauses that endpoint for `Retry-After`, defaulting to one minute. Monthly quota and priority reserve pauses are capped at one hour. Reports submitted during a pause or when full are dropped.

After stopping incoming work, call `Flush` with a fresh shutdown context. It waits for sends and retries. A timeout stops waiting. `Stats` counts HTTP acceptances, failures, rate limits, capacity drops and filtered reports locally. An accepted event appears after the worker processes it. Check-ins are excluded from these counters.

## Development and release

Run `go vet ./...` and `go test -race ./...` here. Tests use local HTTP servers and in-memory transports.

The Go module lives in a subdirectory of [ErrTap/errtap-sdks](https://github.com/ErrTap/errtap-sdks). After CI and source sync, verify the mirror commit, then tag that commit as `sdk-go/vX.Y.Z`. Match the tag to `Version` in `errtap.go`. Verify installation in a clean module without a replacement before adding the release to the published SDK catalog.

[MIT license](./LICENSE)

<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Go

[![Go Reference](https://pkg.go.dev/badge/github.com/ErrTap/errtap-sdks/sdk-go.svg)](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your Go service, worker or cron job fails, where it happened and why. Uses only the standard library.

- Package: [`github.com/ErrTap/errtap-sdks/sdk-go`](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go) (source v0.4.0)
- Docs: [docs.errtap.com/platforms/go](https://docs.errtap.com/platforms/go)

## What it reports

- Panics in HTTP handlers and goroutines
- Errors you pass to it, with a plain explanation when the cause is known
- How long requests, queries and API calls take, across your services
- Logs and messages you send yourself
- Scheduled jobs that fail or never run

## Requirements

Go 1.22 or later.

## Install

```bash
go get github.com/ErrTap/errtap-sdks/sdk-go
```

The package is called `errtap`.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Create one client when your service starts, and wrap your router with it:

```go
package main

import (
    "encoding/json"
    "log"
    "net/http"
    "os"

    "github.com/ErrTap/errtap-sdks/sdk-go"
)

func main() {
    client := errtap.New(errtap.Options{
        DSN:         os.Getenv("ERRTAP_DSN"),
        Environment: "production",
        Release:     os.Getenv("GIT_SHA"), // your version or commit SHA
    })

    mux := http.NewServeMux()
    mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
        order, err := loadOrder(r.Context(), r.PathValue("id")) // your code
        if err != nil {
            client.CaptureError(r.Context(), err)
            http.Error(w, "Unable to load order", http.StatusInternalServerError)
            return
        }
        json.NewEncoder(w).Encode(order)
    })

    log.Fatal(http.ListenAndServe(":8080", client.Middleware(mux)))
}
```

- **Panics** are reported for you and then continue. Put your own recovery handler *outside* ErrTap's middleware.
- **Returned errors** need `CaptureError`. Go has no way to notice them for you.
- **Pass `r.Context()`.** It carries the request ID, trace ID and route.

## Check that it works

Send one error and look under **Issues**. [Copy the small test program](https://docs.errtap.com/platforms/go#verify-the-connection)

```go
client.CaptureError(ctx, fmt.Errorf("load order: %w", context.DeadlineExceeded))
```

## Workers and background jobs

Add `Recover` to each goroutine that you want to watch:

```go
go func() {
    ctx := errtap.WithJob(context.Background(), "SendReceipt", "emails")
    defer client.Recover(ctx)
    sendReceipt(ctx)
}()
```

## Tracing

See where the time went in one request. Needs v0.4.0 or later.

```go
client := errtap.New(errtap.Options{
    DSN:       os.Getenv("ERRTAP_DSN"),
    TraceHTTP: true, // time every request that goes through client.Middleware
})

// Time calls to other services, and send the trace ID to the ones you list.
api := &http.Client{Transport: client.TraceTransport(nil, "https://payments.example.com")}

func checkout(ctx context.Context, id string) (err error) {
    ctx, span := client.StartSpan(ctx, "custom", "checkout")
    defer func() { span.End(err) }()
    return saveOrder(ctx, id) // pass ctx on, so that work inside is nested
}
```

- **The middleware continues a trace** that arrives in a `traceparent` header, even without `TraceHTTP`.
- **Each timing uses one log event** and shares the limit of 300 logs per minute. [Keep only some traces](https://docs.errtap.com/platforms/go#keep-only-some-traces) in a busy service.
- **For routers other than `http.ServeMux`,** call `errtap.WithRoute` to name each request.

## Shut down cleanly

Events are sent in the background. Give them a few seconds before your program exits:

```go
ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
defer cancel()
client.Flush(ctx)
```

## Why this happened

ErrTap follows wrapped and joined errors and explains the first cause it recognizes:

| Error | Meaning |
| --- | --- |
| `context.DeadlineExceeded` | The operation took too long |
| `context.Canceled` | Something canceled the operation |
| `sql.ErrNoRows` | A query expected a row and found none |
| `syscall.ECONNREFUSED` | The other server refused the connection |

Wrap errors with `%w`. With `%v`, the cause is lost.

Error text can contain customer data, so the SDK sends the type and cause instead. To send the original text, set `IncludeErrorMessages: true` after checking what your errors contain. [Causes and error locations](https://docs.errtap.com/platforms/go#why-this-happened)

## Logs, messages and context

```go
ctx = errtap.WithScope(ctx, errtap.Scope{
    User: errtap.Fields{"id": "u_193"},
    Tags: errtap.Fields{"flow": "checkout"},
})

client.Log(ctx, slog.LevelInfo, "Loading order", errtap.Fields{"attempt": 1})
client.CaptureMessage(ctx, "Used the backup payment provider")
```

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `DSN` | required | Where to send events. A missing or invalid DSN turns the SDK off |
| `Environment` | `production` | The environment on every event |
| `Release` | none | Your version or commit SHA |
| `Tags` | none | Tags on every error and log |
| `BeforeSend` | none | Edit an event, or return `false` to drop it. It can run in several goroutines at once |
| `TraceHTTP` | `false` | Time every request. Each one sends a log |
| `IncludeErrorMessages` | `false` | Send original error and panic text |
| `Repository`, `SourceRoot`, `SourcePrefix` | none | [Link each line to GitHub](https://docs.errtap.com/platforms/go#reading-an-error-location) |
| `Endpoint` | from the DSN | Send errors to another address |

Common secret fields are always masked. Request paths, query strings, headers and bodies are never sent.

## Learn more

- [Watch cron jobs](https://docs.errtap.com/platforms/go#workers-and-cron-jobs)
- [Tracing](https://docs.errtap.com/platforms/go#tracing)
- [Other routers](https://docs.errtap.com/platforms/go#http-services)
- [API reference](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go)

## Upgrading

Rebuild and redeploy every service after you update.

- **From 0.3 or earlier:** the middleware now continues a trace from the `traceparent` header. Before, it always started a new one.
- **From 0.2 or earlier:** error text is no longer sent. If your filter checks the message, check `event.Type` or `event.Context["errtapCause"]` instead.
- **From 0.1:** request paths are no longer sent. If your filter checks `event.URL`, check `event.Context["route"]` instead.

## Contributing

Run `go vet ./...` and `go test -race ./...` in this folder. Tests use only local servers.

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

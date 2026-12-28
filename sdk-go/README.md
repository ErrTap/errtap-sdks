<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# Official ErrTap SDK for Go

[![Go Reference](https://pkg.go.dev/badge/github.com/ErrTap/errtap-sdks/sdk-go.svg)](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

`errtap` reports errors, panics, logs and request timings from Go programs to [ErrTap](https://www.errtap.com). It also reports cron jobs that fail or never run.

> **Upgrading from 0.3 or earlier?** Read the [upgrade notes](https://docs.errtap.com/platforms/go#upgrading) first. Some releases changed which fields are sent.

## Requirements

Go 1.22 or later. The SDK uses only the standard library.

## Install

```bash
go get github.com/ErrTap/errtap-sdks/sdk-go@v0.4.0
```

The import path ends in `sdk-go`, and the package is called `errtap`.

## Configuration

Create one client when your program starts, and share it between goroutines:

```go
client := errtap.New(errtap.Options{
    DSN:     os.Getenv("ERRTAP_DSN"),
    Release: os.Getenv("GIT_SHA"), // your version or commit SHA
})
```

To get your DSN, [sign in to ErrTap](https://app.errtap.com/login), open your project and go to **Project settings → Client keys**. If the DSN is missing or invalid, the client does nothing.

The SDK never sends request paths, query strings, headers or bodies. It sends the type and cause of an error, but not its text unless you set `IncludeErrorMessages`.

All settings are listed under [`Options`](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#Options).

## Usage

Start with one of these examples:

- [Report an error](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-package)
- [Report panics and errors from an HTTP server](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-Client.Middleware)
- [Report a panic in a background job](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-Client.Recover)
- [Time an operation](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-Client.StartSpan)
- [Trace calls to other services](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-Client.TraceTransport)
- [Watch a cron job](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go#example-Client.CheckIn)

The documentation explains each part in more detail:

- [Check that it works](https://docs.errtap.com/platforms/go#verify-the-connection)
- [`net/http`, Gin, Echo, Chi, Fiber and gRPC](https://docs.errtap.com/platforms/go#http-services)
- [Tracing](https://docs.errtap.com/platforms/go#tracing)
- [Error locations and GitHub links](https://docs.errtap.com/platforms/go#reading-an-error-location)
- [Error causes](https://docs.errtap.com/platforms/go#why-this-happened)
- [Cron jobs](https://docs.errtap.com/platforms/go#workers-and-cron-jobs)

## Resources

- Package: [`github.com/ErrTap/errtap-sdks/sdk-go` v0.4.0](https://pkg.go.dev/github.com/ErrTap/errtap-sdks/sdk-go@v0.4.0)
- [Documentation](https://docs.errtap.com/platforms/go)
- [Troubleshooting](https://docs.errtap.com/troubleshooting)
- [Bug reports and feature requests](https://github.com/ErrTap/errtap-sdks/issues)
- Security problems: email [security@errtap.com](mailto:security@errtap.com) privately

## License

Released under the [MIT license](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE).

# ErrTap.OpenTelemetry

ErrTap for OpenTelemetry. Sends your OpenTelemetry traces to the Performance page.

## Install

```bash
dotnet add package ErrTap.OpenTelemetry
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddOpenTelemetry().WithTracing(t => t
    .SetSampler(new ParentBasedSampler(new TraceIdRatioBasedSampler(0.1))) // 1 in 10
    .AddAspNetCoreInstrumentation()
    .AddHttpClientInstrumentation()
    .AddErrTap());
```

Each span uses a log event, and spans share the limit of 300 logs per minute for each project. Keep a sampler in a busy app. Leave `TraceHttp` off, or requests are timed twice.

Spans use route templates and operation names. URLs, query strings and SQL aren't sent.

[Documentation](https://docs.errtap.com/platforms/dotnet/opentelemetry) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

Version 0.5.1 requires OpenTelemetry 1.15.3 or newer.

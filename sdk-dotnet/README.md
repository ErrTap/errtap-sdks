![ErrTap](https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png)

# ErrTap for .NET

[![NuGet version](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your ASP.NET Core app, worker or console app fails, and why. The package needs nothing beyond ASP.NET Core.

- Package: [`ErrTap` v0.3.2](https://www.nuget.org/packages/ErrTap/0.3.2)
- Docs: [docs.errtap.com/platforms/dotnet](https://docs.errtap.com/platforms/dotnet)

## What it reports

- Exceptions that escape your request pipeline
- Exceptions, messages and logs you send yourself
- Scheduled jobs that fail or never run
- How long each request takes, if you turn it on

## Requirements

.NET 8 or later. On the older .NET Framework, [use this snippet](https://docs.errtap.com/platforms/dotnet#classic-aspnet-framework).

## Install

```bash
dotnet add package ErrTap --version 0.3.2
```

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

**1. Add your DSN** to `appsettings.json`, or set `ErrTap__Dsn` in the environment:

```json
{
  "ErrTap": {
    "Dsn": "https://et_<key>@api.errtap.com/<project>"
  }
}
```

**2. Add ErrTap to your app:**

```csharp
// Program.cs
using ErrTap;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddErrTap(o =>
{
    o.Dsn = builder.Configuration["ErrTap:Dsn"] ?? "";
    o.Environment = builder.Environment.EnvironmentName;
    o.Release = builder.Configuration["ErrTap:Release"]; // your version or commit SHA
});

var app = builder.Build();

app.UseExceptionHandler("/error"); // if you use one, put it first
app.UseErrTap();

app.Run();
```

`UseErrTap` reports the exception and throws it again, so your error pages work as before. Put it *after* `UseExceptionHandler` or the developer exception page. Otherwise they handle the exception before ErrTap sees it.

## Check that it works

Add this line before `app.Run()`, open `/errtap-test` and look under **Issues**.

```csharp
app.MapGet("/errtap-test", () => { throw new Exception("Testing ErrTap"); });
```

## Capturing errors

Inject `ErrTapClient`, or use the static class:

```csharp
try
{
    await payments.ChargeAsync(order);
}
catch (Exception ex)
{
    ErrTap.ErrTap.CaptureException(ex, new Dictionary<string, object?>
    {
        ["tags"] = new Dictionary<string, object?> { ["flow"] = "checkout" },
        ["context"] = new Dictionary<string, object?> { ["orderId"] = order.Id },
    });
    throw;
}

ErrTap.ErrTap.Info("Checkout started", new Dictionary<string, object?> { ["orderId"] = order.Id });
```

The class and its namespace have the same name, so write `ErrTap.ErrTap`. A single `ErrTap.CaptureException` won't compile.

## Console apps and workers

Start the client yourself, and wait for events to be sent before the process exits:

```csharp
ErrTap.ErrTap.Init(new ErrTapOptions
{
    Dsn = Environment.GetEnvironmentVariable("ERRTAP_DSN") ?? "",
});

// your work

await ErrTap.ErrTap.FlushAsync();
```

Apps that use `AddErrTap` do this on a normal shutdown.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `Dsn` | required | Where to send events. A missing or invalid DSN turns the SDK off |
| `Environment` | `production` | The environment on every event |
| `Release` | none | Your version or commit SHA |
| `Tags` | none | Tags on every error and log |
| `TraceHttp` | `false` | Time every request. Each one sends a log |
| `ScrubSensitive` | `false` | Mask common secret fields |
| `BeforeSend` | none | Edit an event, or return `false` to drop it |
| `GetContext` | none | Add details to every event |
| `OnDiagnostic` | none | See what happened to each event |
| `Endpoint` | from the DSN | Send errors to another address |

Reports from `UseErrTap` include the request path, method and request ID. They leave out the query string, headers and body.

## Learn more

- [Watch scheduled jobs](https://docs.errtap.com/platforms/dotnet#cron-runs)
- [Add context to errors](https://docs.errtap.com/guides/add-context#net)
- [Time operations](https://docs.errtap.com/guides/time-operations)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

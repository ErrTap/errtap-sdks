# ErrTap.Serilog

ErrTap for Serilog. Creates an issue for each Serilog error and can send log lines to ErrTap Logs.

## Install

```bash
dotnet add package ErrTap.Serilog
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddErrTap(o => o.Dsn = builder.Configuration["ErrTap:Dsn"] ?? "");
builder.Services.AddSerilog(c => c
    .Enrich.FromLogContext()
    .WriteTo.Console()
    .WriteTo.ErrTap());
```

This covers `ILogger` and the static `Log` class.

| Setting | Default | What it does |
| --- | --- | --- |
| `minimumIssueLevel` | `Error` | Events from this level up create issues |
| `minimumLogLevel` | none | Events from this level up also go to Logs. Each one uses your log quota |

`appsettings.json` works too: add `ErrTap.Serilog` to `Using` and `ErrTap` to `WriteTo`.

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#serilog) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

# ErrTap.NLog

ErrTap for NLog. Creates an issue for each NLog error and can send log lines to ErrTap Logs.

## Install

```bash
dotnet add package ErrTap.NLog
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```xml
<nlog>
  <extensions><add assembly="ErrTap.NLog" /></extensions>
  <targets><target type="ErrTap" name="errtap" /></targets>
  <rules><logger name="*" minlevel="Info" writeTo="errtap" /></rules>
</nlog>
```

| Setting | Default | What it does |
| --- | --- | --- |
| `minimumIssueLevel` | `Error` | Events from this level up create issues |
| `minimumLogLevel` | `Off` | Events from this level up also go to Logs. Each one uses your log quota |

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#nlog) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

# ErrTap.Log4Net

ErrTap for log4net. Creates an issue for each log4net error and can send log lines to ErrTap Logs. Needs log4net 3.7 or later.

## Install

```bash
dotnet add package ErrTap.Log4Net
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```xml
<log4net>
  <appender name="ErrTap" type="ErrTap.ErrTapAppender, ErrTap.Log4Net" />
  <root><level value="INFO" /><appender-ref ref="ErrTap" /></root>
</log4net>
```

| Setting | Default | What it does |
| --- | --- | --- |
| `minimumIssueLevel` | `ERROR` | Events from this level up create issues |
| `minimumLogLevel` | `OFF` | Events from this level up also go to Logs. Each one uses your log quota |

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#log4net) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

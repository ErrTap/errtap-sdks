# ErrTap .NET demo shop

A small shop that uses every ErrTap .NET package. Each button causes one error, slow query or job, and the page lists what was sent to ErrTap.

You need the .NET 10 SDK, and a DSN from **Project settings → Client keys**. Run these in this folder:

```bash
dotnet user-secrets set "ErrTap:Dsn" "http://et_<key>@localhost:4000/<project>"
```

```bash
dotnet run
```

Open <http://localhost:5080>. Errors appear in **Issues**, timings in **Performance** and log lines in **Logs**, all under the environment `demo`.

## See the cron monitors change

Create two cron monitors in ErrTap, then store their heartbeat URLs and restart the app:

```bash
dotnet user-secrets set "Monitors:Hangfire" "<heartbeat URL>"
```

```bash
dotnet user-secrets set "Monitors:Quartz" "<heartbeat URL>"
```

## Where to look in the code

- `Program.cs` sets up each package, with a comment above each one.
- `appsettings.json` holds the Serilog setup, `NLog.config` and `log4net.config` the other two loggers.
- `Shop.cs` holds the gRPC service and the jobs that fail.

Quartz.NET 3 isn't in the demo, because an app can only load one Quartz version. `ErrTap.Quartz3` is set up the same way.

The app listens on this computer only. Don't deploy it: anyone who opens it can start its jobs.

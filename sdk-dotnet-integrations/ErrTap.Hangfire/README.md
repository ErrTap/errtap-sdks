# ErrTap.Hangfire

ErrTap for Hangfire. Creates an issue for each failed Hangfire job, and tells your cron monitors when recurring jobs start and end.

## Install

```bash
dotnet add package ErrTap.Hangfire
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddHangfire(c => c
    .UseSqlServerStorage(connectionString)
    .UseErrTap(new Dictionary<string, string>
    {
        // recurring job ID → heartbeat URL
        ["nightly-import"] = builder.Configuration["Monitors:NightlyImport"] ?? "",
    }));
```

Leave out the dictionary if you only want errors. Every failed attempt is reported, including those Hangfire retries. Job arguments aren't sent.

[Documentation](https://docs.errtap.com/platforms/dotnet/hangfire) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

Version 0.5.1 requires Newtonsoft.Json 13.0.4 or newer.

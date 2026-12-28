# ErrTap.Quartz3

ErrTap for Quartz.NET 3. Creates an issue for each failed job, and tells your cron monitors when jobs start and end. For Quartz.NET 4, use [`ErrTap.Quartz`](https://www.nuget.org/packages/ErrTap.Quartz).

## Install

```bash
dotnet add package ErrTap.Quartz3
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddQuartz(q =>
{
    q.AddErrTap(new Dictionary<string, string>
    {
        // job name → heartbeat URL
        ["nightly-import"] = builder.Configuration["Monitors:NightlyImport"] ?? "",
    });
});
```

Leave out the dictionary if you only want errors. For a job in a group, use `group.name`. The job data map isn't sent.

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#quartz) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

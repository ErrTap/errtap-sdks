_Software breaks, usually while you're looking at something else. ErrTap tells you what failed, where and in which release, so you can fix it before your users report it._

# ErrTap SDK for .NET

[![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap)
[![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Start with `ErrTap`. Add the others for the libraries your app already uses:

| Package | Use it for | NuGet | Documentation |
| --- | --- | :---: | :---: |
| **ErrTap** | ASP.NET Core, workers, console apps and `ILogger` | [![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet) |
| **ErrTap.Serilog** | Serilog | [![NuGet](https://img.shields.io/nuget/v/ErrTap.Serilog.svg)](https://www.nuget.org/packages/ErrTap.Serilog) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/serilog) |
| **ErrTap.NLog** | NLog | [![NuGet](https://img.shields.io/nuget/v/ErrTap.NLog.svg)](https://www.nuget.org/packages/ErrTap.NLog) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/nlog) |
| **ErrTap.Log4Net** | log4net | [![NuGet](https://img.shields.io/nuget/v/ErrTap.Log4Net.svg)](https://www.nuget.org/packages/ErrTap.Log4Net) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/log4net) |
| **ErrTap.EntityFrameworkCore** | Entity Framework Core | [![NuGet](https://img.shields.io/nuget/v/ErrTap.EntityFrameworkCore.svg)](https://www.nuget.org/packages/ErrTap.EntityFrameworkCore) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/entity-framework-core) |
| **ErrTap.OpenTelemetry** | OpenTelemetry | [![NuGet](https://img.shields.io/nuget/v/ErrTap.OpenTelemetry.svg)](https://www.nuget.org/packages/ErrTap.OpenTelemetry) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/opentelemetry) |
| **ErrTap.AspNetCore.Grpc** | gRPC services on ASP.NET Core | [![NuGet](https://img.shields.io/nuget/v/ErrTap.AspNetCore.Grpc.svg)](https://www.nuget.org/packages/ErrTap.AspNetCore.Grpc) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/grpc) |
| **ErrTap.Hangfire** | Hangfire | [![NuGet](https://img.shields.io/nuget/v/ErrTap.Hangfire.svg)](https://www.nuget.org/packages/ErrTap.Hangfire) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/hangfire) |
| **ErrTap.Quartz** | Quartz.NET 4 | [![NuGet](https://img.shields.io/nuget/v/ErrTap.Quartz.svg)](https://www.nuget.org/packages/ErrTap.Quartz) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/quartz) |
| **ErrTap.Quartz3** | Quartz.NET 3 | [![NuGet](https://img.shields.io/nuget/v/ErrTap.Quartz3.svg)](https://www.nuget.org/packages/ErrTap.Quartz3) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet/quartz) |

`ErrTap` needs .NET 8 or later and the ASP.NET Core runtime. `ErrTap.Quartz` needs .NET 10, like Quartz.NET 4 itself. On the older .NET Framework, [use a snippet](https://docs.errtap.com/platforms/dotnet#classic-aspnet-framework) instead.

## Install

```bash
dotnet add package ErrTap --version 0.5.1
```

Then add two lines to `Program.cs`:

```csharp
using ErrTap;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddErrTap(o => o.Dsn = builder.Configuration["ErrTap:Dsn"] ?? "");

var app = builder.Build();
app.UseErrTap();
app.Run();
```

To get your DSN, [sign in to ErrTap](https://app.errtap.com/login), open your project and go to **Project settings → Client keys**.

ErrTap now reports unhandled exceptions, crashes and anything you log with `LogError` or `LogCritical`. Errors during a request include its path and request ID, and the signed-in user's ID. Set `SendUserId` to `false` to leave the user out. ErrTap doesn't collect query strings, headers or request bodies.

## Documentation

Click a badge in the table above for the guide to each package. These cover the rest:

- [Workers and console apps](https://docs.errtap.com/platforms/dotnet#console-apps-and-workers)
- [Cron jobs](https://docs.errtap.com/platforms/dotnet#cron-runs)
- [Check that it works](https://docs.errtap.com/platforms/dotnet#check-that-it-works)
- [Report errors and logs yourself](https://docs.errtap.com/platforms/dotnet#report-errors-and-logs-yourself)
- [All options](https://docs.errtap.com/platforms/dotnet#options)
- [Add context to errors](https://docs.errtap.com/guides/add-context#net)
- [Time operations](https://docs.errtap.com/guides/time-operations)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)
- [Demo app that uses every package](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo)

Using something else? ErrTap also has [SDKs for JavaScript, Laravel and Go](https://github.com/ErrTap/errtap-sdks).

## Resources

- Package: [`ErrTap` v0.5.1](https://www.nuget.org/packages/ErrTap/0.5.1)
- [Documentation](https://docs.errtap.com/platforms/dotnet)
- [Troubleshooting](https://docs.errtap.com/troubleshooting)
- [Changelog](https://www.errtap.com/changelog)
- [Bug reports and feature requests](https://github.com/ErrTap/errtap-sdks/issues)
- Security problems: email [security@errtap.com](mailto:security@errtap.com) privately

This release defaults `ScrubSensitive` to true. Common secret fields are masked before and after callbacks. Keep private data out of free-form messages.

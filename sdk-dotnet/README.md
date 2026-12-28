_Software breaks, usually while you're looking at something else. ErrTap tells you what failed, where and in which release, so you can fix it before your users report it._

# ErrTap SDK for .NET

[![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap)
[![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

One package covers modern .NET. Find your type of app:

| Your app | Package | Documentation |
| --- | :---: | :---: |
| **ASP.NET Core** | [![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet#set-it-up) |
| **Workers and console apps** | [![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet#console-apps-and-workers) |
| **Cron jobs** | [![NuGet](https://img.shields.io/nuget/v/ErrTap.svg)](https://www.nuget.org/packages/ErrTap) | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet#cron-runs) |
| **ASP.NET on .NET Framework** | No package, use a snippet | [![Documentation](https://img.shields.io/badge/documentation-errtap.com-green.svg)](https://docs.errtap.com/platforms/dotnet#classic-aspnet-framework) |

The package needs .NET 8 or later and the ASP.NET Core runtime. It has no other dependencies.

## Install

```bash
dotnet add package ErrTap --version 0.4.0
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

Click a badge in the table above for the guide to your type of app. These cover the rest:

- [Check that it works](https://docs.errtap.com/platforms/dotnet#check-that-it-works)
- [Report errors and logs yourself](https://docs.errtap.com/platforms/dotnet#report-errors-and-logs-yourself)
- [All options](https://docs.errtap.com/platforms/dotnet#options)
- [Add context to errors](https://docs.errtap.com/guides/add-context#net)
- [Time operations](https://docs.errtap.com/guides/time-operations)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

Using something else? ErrTap also has [SDKs for JavaScript, Laravel and Go](https://github.com/ErrTap/errtap-sdks).

## Resources

- Package: [`ErrTap` v0.4.0](https://www.nuget.org/packages/ErrTap/0.4.0)
- [Documentation](https://docs.errtap.com/platforms/dotnet)
- [Troubleshooting](https://docs.errtap.com/troubleshooting)
- [Changelog](https://www.errtap.com/changelog)
- [Bug reports and feature requests](https://github.com/ErrTap/errtap-sdks/issues)
- Security problems: email [security@errtap.com](mailto:security@errtap.com) privately

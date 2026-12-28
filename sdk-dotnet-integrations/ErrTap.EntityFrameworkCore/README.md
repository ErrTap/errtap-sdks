# ErrTap.EntityFrameworkCore

ErrTap for Entity Framework Core. Shows slow and failed database commands on the Performance page. Needs EF Core 8 or later.

## Install

```bash
dotnet add package ErrTap.EntityFrameworkCore
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddDbContext<ShopContext>(o => o
    .UseSqlServer(connectionString)
    .AddErrTap());
```

It records commands that take 100 ms or longer, and all failed ones. To change that, use `AddErrTap(slowerThan: TimeSpan.FromMilliseconds(500))`. Each one uses a log event.

Timings are named after the command and table, such as `SELECT Orders`. This package never sends SQL or parameters.

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#entity-framework-core) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

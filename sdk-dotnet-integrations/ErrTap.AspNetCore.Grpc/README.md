# ErrTap.AspNetCore.Grpc

ErrTap for gRPC. Reports exceptions from your gRPC services, with the method and status. ASP.NET Core hides these from other error handlers.

## Install

```bash
dotnet add package ErrTap.AspNetCore.Grpc
```

Start ErrTap first, with `AddErrTap` or `ErrTap.Init`. The [.NET guide](https://docs.errtap.com/platforms/dotnet) shows both.

## Set up

```csharp
builder.Services.AddGrpc(o => o.AddErrTap());
```

It reports exceptions, and an `RpcException` with the status `Unknown`, `Internal` or `DataLoss`. Other statuses, such as `NotFound`, are treated as answers.

[Documentation](https://docs.errtap.com/platforms/dotnet-packages#grpc) · [Demo app](https://github.com/ErrTap/errtap-sdks/tree/main/sdk-dotnet-demo) · [Report a bug](https://github.com/ErrTap/errtap-sdks/issues)

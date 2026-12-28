// A small shop that uses every ErrTap .NET package. Open http://localhost:5080 and press the buttons.
using System.Diagnostics;
using ErrTap;
using ErrTap.Demo;
using Grpc.Net.Client;
using Hangfire;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.EntityFrameworkCore;
using OpenTelemetry.Trace;
using Quartz;
using Serilog;
using Serilog.Context;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(k =>
{
    k.ListenLocalhost(5080);
    k.ListenLocalhost(5081, l => l.Protocols = HttpProtocols.Http2); // gRPC without TLS needs its own port
});
var dsn = builder.Configuration["ErrTap:Dsn"] ?? "";

// ErrTap: unhandled exceptions, crashes and ILogger
builder.Services.AddErrTap(o =>
{
    o.Dsn = dsn;
    o.Environment = "demo";
    o.Release = "shop@1.0.0";
    o.ScrubSensitive = true;
    o.BeforeSend = (data, kind) =>
    {
        var span = data["message"]?.ToString() == "errtap.span" ? data["context"] : null;
        Feed.Add(span != null ? "span" : kind,
            span != null ? $"{span["operation"]}  {span["name"]}" : data["message"]?.ToString(),
            span != null ? $"{span["durationMs"]?.GetValue<double>():0.0} ms" : data["level"]?.ToString() ?? "error");
        return true;
    };
    // "duplicate" means the same exception was seen again, for example by the logger, and sent only once.
    o.OnDiagnostic = (result, status) => { if (result is not ("accepted" or "duplicate")) Feed.Add("delivery", $"Not delivered: {result}", status?.ToString()); };
});

// ErrTap.Serilog: set up in appsettings.json. It replaces ILogger's own route, so each line is sent once.
builder.Services.AddSerilog((_, c) => c.ReadFrom.Configuration(builder.Configuration));

// ErrTap.NLog and ErrTap.Log4Net: for older code that logs without ILogger
NLog.LogManager.Configuration = new NLog.Config.XmlLoggingConfiguration(Path.Combine(AppContext.BaseDirectory, "NLog.config"));
log4net.Config.XmlConfigurator.Configure(log4net.LogManager.GetRepository(typeof(Program).Assembly), new FileInfo(Path.Combine(AppContext.BaseDirectory, "log4net.config")));

// ErrTap.EntityFrameworkCore: records every query here. Leave out the argument to record only the slow ones.
var database = Path.Combine(Path.GetTempPath(), "errtap-demo-shop.db");
builder.Services.AddDbContext<ShopContext>(o => o.UseSqlite($"Data Source={database}").AddErrTap(slowerThan: TimeSpan.Zero));

// ErrTap.OpenTelemetry: request traces. The page's own polling is left out.
builder.Services.AddOpenTelemetry().WithTracing(t => t
    .AddSource("Shop")
    .AddAspNetCoreInstrumentation(o => o.Filter = c => c.Request.Path.StartsWithSegments("/try"))
    .AddHttpClientInstrumentation()
    .AddErrTap());

// ErrTap.AspNetCore.Grpc
builder.Services.AddGrpc(o => o.AddErrTap());

// ErrTap.Hangfire and ErrTap.Quartz: paste heartbeat URLs in the settings to see the cron monitors change
builder.Services.AddHangfire(c => c.UseInMemoryStorage().UseErrTap(new Dictionary<string, string> { ["clean-up-carts"] = builder.Configuration["Monitors:Hangfire"] ?? "" }));
builder.Services.AddHangfireServer(o => o.SchedulePollingInterval = TimeSpan.FromSeconds(1));
builder.Services.AddQuartz(q =>
{
    q.AddErrTap(new Dictionary<string, string> { ["sales-report"] = builder.Configuration["Monitors:Quartz"] ?? "" });
    q.AddJob<ReportJob>(j => j.WithIdentity("sales-report").StoreDurably());
});
builder.Services.AddQuartzHostedService();
builder.Services.AddHttpClient();

var app = builder.Build();
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<ShopContext>();
    if (db.Database.EnsureCreated())
    {
        db.Orders.AddRange(new Order { Item = "Desk lamp", Total = 42 }, new Order { Item = "Notebook", Total = 9 }, new Order { Item = "Chair", Total = 180 });
        db.SaveChanges();
    }
}
app.Services.GetRequiredService<IRecurringJobManager>().AddOrUpdate("clean-up-carts", () => HangfireJobs.CleanUpCarts(), Cron.Never());

app.UseSerilogRequestLogging(o => o.GetLevel = (c, _, ex) =>
    ex != null || c.Response.StatusCode >= 500 ? Serilog.Events.LogEventLevel.Error : Serilog.Events.LogEventLevel.Debug);
app.UseExceptionHandler(e => e.Run(c => c.Response.WriteAsync("The request failed, as it should.")));
app.UseErrTap();
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapGrpcService<StockService>();
app.MapGet("/feed", () => new { connected = app.Services.GetRequiredService<ErrTapClient>().Enabled, items = Feed.Latest() });

var shop = new ActivitySource("Shop");
var tryIt = app.MapGroup("/try");

tryIt.MapPost("/exception", IResult () => throw new InvalidOperationException("Checkout has no payment provider"));
tryIt.MapPost("/captured", (ErrTapClient errtap) =>
{
    try { throw new FormatException("Coupon SPRING-?? is not valid"); }
    catch (FormatException ex)
    {
        errtap.CaptureException(ex, new Dictionary<string, object?> { ["tags"] = new Dictionary<string, object?> { ["flow"] = "coupon" } });
        return "The shop carried on without the coupon.";
    }
});

tryIt.MapPost("/serilog", (ILogger<Order> logger) =>
{
    using (LogContext.PushProperty("Tenant", "acme"))
    {
        logger.LogInformation("Order {OrderId} is being shipped", 1);
        logger.LogError("Order {OrderId} could not be shipped", Random.Shared.Next(1000));
    }
    return "One log line and one issue. Press again: the order changes, the issue stays the same.";
});
tryIt.MapPost("/nlog", () =>
{
    NLog.LogManager.GetLogger("Shop.Refunds").Error("Refund {RefundId} was rejected", Random.Shared.Next(1000));
    return "Logged with NLog.";
});
tryIt.MapPost("/log4net", () =>
{
    log4net.LogManager.GetLogger(typeof(Program).Assembly, "Shop.Exports").Error("Export failed", new IOException("Disk is full"));
    return "Logged with log4net.";
});

tryIt.MapPost("/checkout", async (ShopContext db, IHttpClientFactory http) =>
{
    using (shop.StartActivity("price basket")) await Task.Delay(40);
    db.Orders.Add(new Order { Item = "Desk lamp", Total = 42 });
    await db.SaveChangesAsync();
    var count = await db.Orders.CountAsync();
    await http.CreateClient().GetAsync("http://localhost:5080/feed"); // stands in for a payment API
    return $"Order {count} placed. Its steps share one trace.";
});
tryIt.MapPost("/slow-query", async (ShopContext db) =>
{
    var rows = await db.Database.SqlQueryRaw<long>("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000000) SELECT count(*) AS Value FROM n").ToListAsync();
    return $"Counted {rows[0]:N0} rows the slow way.";
});
tryIt.MapPost("/failed-query", async (ShopContext db) =>
{
    await db.Database.ExecuteSqlRawAsync("UPDATE Baskets SET Total = 0");
    return "";
});

tryIt.MapPost("/grpc", async () =>
{
    using var channel = GrpcChannel.ForAddress("http://localhost:5081");
    try { await new Stock.StockClient(channel).ReserveAsync(new ReserveRequest { OrderId = 1 }); }
    catch (Grpc.Core.RpcException ex) { return $"The caller only sees \"{ex.StatusCode}\". ErrTap has the real exception."; }
    return "";
});

tryIt.MapPost("/hangfire-fail", (IBackgroundJobClient jobs) => { jobs.Enqueue(() => HangfireJobs.SendInvoice(1)); return "Job queued. It fails in a moment."; });
tryIt.MapPost("/hangfire-cron", (IRecurringJobManager jobs) => { jobs.Trigger("clean-up-carts"); return "Recurring job started. Its monitor gets a start and a success."; });
tryIt.MapPost("/quartz-fail", async (ISchedulerFactory quartz) =>
{
    await (await quartz.GetScheduler()).TriggerJob(new JobKey("sales-report"), new JobDataMap { ["fail"] = "yes" });
    return "Job started. It fails in a moment.";
});
tryIt.MapPost("/quartz-ok", async (ISchedulerFactory quartz) =>
{
    await (await quartz.GetScheduler()).TriggerJob(new JobKey("sales-report"));
    return "Job started. Its monitor gets a start and a success.";
});

if (dsn == "") app.Logger.LogWarning("No DSN set, so nothing is sent. See README.md.");
app.Run();

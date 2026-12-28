using System.Diagnostics;
using Demo;
using ErrTap;
using Grpc.Core;
using Grpc.Net.Client;
using Hangfire;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using OpenTelemetry;
using OpenTelemetry.Trace;
using Status = Grpc.Core.Status;
using StatusCode = Grpc.Core.StatusCode;

static class AppTests
{
    public static async Task EntityFramework(Collector collector)
    {
        collector.Clear();
        ErrTap.ErrTap.Init(new ErrTapOptions { Dsn = collector.Dsn });
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        ShopContext Open(TimeSpan? slowerThan) => new(new DbContextOptionsBuilder<ShopContext>().UseSqlite(connection).AddErrTap(slowerThan).Options);

        await using (var db = Open(null)) await db.Database.EnsureCreatedAsync();
        await ErrTap.ErrTap.FlushAsync();
        collector.Clear();
        await using (var db = Open(TimeSpan.Zero))
        {
            db.Orders.Add(new Order { Email = "ada@example.test" });
            await db.SaveChangesAsync();
            _ = db.Orders.Where(o => o.Email == "ada@example.test").ToList();
            _ = await db.Orders.TagWith("SELECT secret FROM tag").CountAsync();
            await db.Orders.Where(o => o.Id == 1).ExecuteDeleteAsync();
            try { await db.Database.ExecuteSqlRawAsync("DELETE FROM Missing"); } catch (SqliteException) { }
        }
        await using (var db = Open(TimeSpan.FromMinutes(1))) _ = await db.Orders.ToListAsync(); // too fast to record
        await ErrTap.ErrTap.FlushAsync();
        var spans = collector.Logs.Select(l => $"{l.Text("context", "operation")} {l.Text("context", "name")} {l.Text("context", "status")}").Order().ToList();
        Check.That(string.Join("; ", spans) == "db.query DELETE Missing error; db.query DELETE Orders ok; db.query INSERT Orders ok; db.query SELECT Orders ok; db.query SELECT Orders ok", "ef: " + string.Join("; ", spans));
        Check.That(!string.Concat(collector.Logs).Contains("ada@") && !string.Concat(collector.Logs).Contains("secret"), "ef: SQL and values stay private");
    }

    public static async Task OpenTelemetry(Collector collector)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
        builder.Services.AddHttpClient();
        builder.Services.AddOpenTelemetry().WithTracing(t => t.AddSource("Shop")
            .AddAspNetCoreInstrumentation(o => o.Filter = c => !c.Request.Path.StartsWithSegments("/ingest")) // the collector runs in this process too
            .AddHttpClientInstrumentation().AddErrTap());
        await using var app = builder.Build();
        using var source = new ActivitySource("Shop");
        app.MapGet("/orders/{id}", async (string id, IHttpClientFactory http) =>
        {
            if (id == "inner") return "ok";
            using (var work = source.StartActivity("price order")) work!.SetStatus(ActivityStatusCode.Error);
            return await http.CreateClient().GetStringAsync(app.Urls.Single() + "/orders/inner?token=private");
        });
        await app.StartAsync();
        collector.Clear();
        using var client = new HttpClient(new SocketsHttpHandler { ActivityHeadersPropagator = null });
        await client.GetStringAsync(app.Urls.Single() + "/orders/42?token=private");
        var provider = app.Services.GetRequiredService<TracerProvider>();
        await Task.Delay(200);
        provider.ForceFlush();
        await ErrTap.ErrTap.FlushAsync();
        await Task.Delay(300);
        provider.ForceFlush(); // would now carry spans for ErrTap's own requests
        await ErrTap.ErrTap.FlushAsync();

        var spans = collector.Logs.Select(l => l.GetProperty("context")).ToList();
        var names = string.Join("; ", spans.Select(s => $"{s.Text("operation")} {s.Text("name")} {s.Text("status")}").Order());
        Check.That(names == "custom price order error; http.client GET 127.0.0.1 ok; http.server GET /orders/{id} ok; http.server GET /orders/{id} ok", "otel: " + names);
        Check.That(spans.Select(s => s.Text("traceId")).Distinct().Count() == 1, "otel: one trace");
        var root = spans.Single(s => s.Text("parentSpanId") == null);
        Check.That(spans.Count(s => s.Text("parentSpanId") == root.Text("spanId")) == 2, "otel: parents");
        Check.That(!string.Concat(collector.Logs).Contains("private") && !names.Contains("42"), "otel: URLs stay private");

        collector.Clear(); // more than the client accepts at once
        for (var i = 0; i < 260; i++) source.StartActivity("burst")?.Dispose();
        provider.ForceFlush();
        await ErrTap.ErrTap.FlushAsync();
        Check.That(collector.Logs.Count == 260, "otel: a full batch arrives, got " + collector.Logs.Count);
        await app.StopAsync();
    }

    public static async Task GrpcServices(Collector collector)
    {
        foreach (var logged in new[] { true, false })
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.ConfigureKestrel(k => k.Listen(System.Net.IPAddress.Loopback, 0, l => l.Protocols = HttpProtocols.Http2));
            builder.Logging.ClearProviders();
            if (!logged) builder.Logging.SetMinimumLevel(LogLevel.None);
            builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
            builder.Services.AddGrpc(o => o.AddErrTap());
            await using var app = builder.Build();
            app.UseErrTap();
            app.MapGrpcService<GreeterService>();
            await app.StartAsync();
            using var channel = GrpcChannel.ForAddress(app.Urls.Single());
            var client = new Greeter.GreeterClient(channel);

            async Task<List<System.Text.Json.JsonElement>> Say(string text, bool stream = false)
            {
                collector.Clear();
                try
                {
                    if (stream) await client.Stream(new Hello { Text = text }).ResponseStream.MoveNext(default);
                    else await client.SayAsync(new Hello { Text = text });
                }
                catch (RpcException) { }
                await Task.Delay(100);
                await ErrTap.ErrTap.FlushAsync();
                return collector.Errors;
            }
            foreach (var stream in new[] { false, true })
            {
                var error = Check.One(await Say("throw", stream), "grpc");
                Check.That(error.Text("message") == "grpc failed" && error.Text("tags", "grpc.method") == (stream ? "/Greeter/Stream" : "/Greeter/Say") && error.Text("url") != null, "grpc: details, got " + error);
            }
            Check.One(await Say("internal"), "grpc: internal status");
            Check.That((await Say("missing")).Count == 0 && (await Say("fine")).Count == 0, "grpc: NotFound is an answer");
            await app.StopAsync();
        }
    }

    public static async Task HangfireJobs(Collector collector)
    {
        collector.Clear();
        var builder = Host.CreateApplicationBuilder();
        builder.Logging.ClearProviders();
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
        builder.Services.AddHangfire(c => c.UseInMemoryStorage().UseErrTap(new Dictionary<string, string> { ["nightly"] = collector.HeartbeatUrl }));
        builder.Services.AddHangfireServer(o => o.SchedulePollingInterval = TimeSpan.FromMilliseconds(100));
        using var host = builder.Build();
        await host.StartAsync();
        host.Services.GetRequiredService<IBackgroundJobClient>().Enqueue(() => Jobs.Charge("ada@example.test"));
        await Check.Until(() => collector.Errors.Count == 1, "hangfire error");
        var error = Check.One(collector.Errors, "hangfire");
        Check.That(error.Text("message") == "card declined" && error.Text("type") == "InvalidOperationException" && error.Text("tags", "job") == "Jobs.Charge", "hangfire: details, got " + error);
        Check.That(!error.ToString().Contains("ada@"), "hangfire: arguments stay private");
        Check.That(collector.Heartbeats.Count == 0, "hangfire: only monitored jobs check in");

        foreach (var fails in new[] { false, true })
        {
            collector.Clear();
            var recurring = host.Services.GetRequiredService<IRecurringJobManager>();
            if (fails) recurring.AddOrUpdate("nightly", () => Jobs.Charge("x"), Cron.Never()); else recurring.AddOrUpdate("nightly", () => Jobs.Clean(), Cron.Never());
            recurring.Trigger("nightly");
            await Check.Until(() => collector.Heartbeats.Count == 2, "hangfire check-ins");
            var beats = collector.Heartbeats;
            Check.That(beats[0].Text("status") == "start" && beats[1].Text("status") == (fails ? "failure" : "success") && beats[0].Text("runId") == beats[1].Text("runId"), "hangfire: " + string.Join(" | ", beats));
        }
        await host.StopAsync();
    }

    public sealed class GreeterService : Greeter.GreeterBase
    {
        public override Task<Hello> Say(Hello request, ServerCallContext context) => request.Text switch
        {
            "throw" => throw new InvalidOperationException("grpc failed"),
            "internal" => throw new RpcException(new Status(StatusCode.Internal, "broken")),
            "missing" => throw new RpcException(new Status(StatusCode.NotFound, "no such order")),
            _ => Task.FromResult(request),
        };

        public override async Task Stream(Hello request, IServerStreamWriter<Hello> responseStream, ServerCallContext context)
        {
            await Task.Yield();
            throw new InvalidOperationException("grpc failed");
        }
    }

    public sealed class Order { public int Id { get; set; } public string Email { get; set; } = ""; }
    public sealed class ShopContext(DbContextOptions<ShopContext> options) : DbContext(options) { public DbSet<Order> Orders => Set<Order>(); }
}

public static class Jobs
{
    [AutomaticRetry(Attempts = 0)]
    public static void Charge(string email) => throw new InvalidOperationException("card declined");
    public static void Clean() { }
}

using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Claims;
using System.Text.Json;
using ErrTap;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

/// <summary>Runs real hosts and processes against a local collector, because what these hooks see depends on the framework.</summary>
static class HostTests
{
    public static async Task Run()
    {
        await using var collector = await Collector.Start();
        await ReportsRequestsOnce(collector, handlerFirst: true);
        await ReportsRequestsOnce(collector, handlerFirst: false);
        await LoggerTurnsErrorsIntoIssues(collector);
        await BackgroundServiceFailureIsReported(collector);
        await ProcessHooks(collector);
    }

    /// <summary>Child process entry points: these end or outlive the process, so they can't run in the test itself.</summary>
    public static async Task Child(string scenario, string dsn)
    {
        ErrTap.ErrTap.Init(new ErrTapOptions { Dsn = dsn, CaptureUnhandled = scenario != "crash-off" });
        if (scenario == "unobserved")
        {
            Forget();
            for (var i = 0; i < 20; i++) { GC.Collect(); GC.WaitForPendingFinalizers(); await Task.Delay(50); }
            await ErrTap.ErrTap.FlushAsync();
            return;
        }
        var failure = new InvalidOperationException("crashed");
        if (scenario == "crash-captured") ErrTap.ErrTap.CaptureException(failure);
        var thread = new Thread(() => throw failure);
        thread.Start();
        thread.Join();
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    private static void Forget() => _ = Task.Run(() => throw new TimeoutException("forgotten"));

    private static async Task ReportsRequestsOnce(Collector collector, bool handlerFirst)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Production" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
        await using var app = builder.Build();
        // stands in for authentication
        app.Use((c, next) =>
        {
            if (c.Request.Headers["X-User"].ToString() is { Length: > 0 } id)
                c.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, id), new Claim(ClaimTypes.Email, "ada@example.test")], "test"));
            return next(c);
        });
        void Handler() => app.UseExceptionHandler(e => e.Run(c =>
        {
            if (c.Request.Headers.ContainsKey("X-Not-Found")) c.Response.StatusCode = 404;
            return c.Response.WriteAsync("sorry");
        }));
        if (handlerFirst) { Handler(); app.UseErrTap(); } else { app.UseErrTap(); Handler(); }
        app.UseRouting();
        app.MapGet("/boom", () => { throw new InvalidOperationException("boom"); });
        app.MapGet("/captured", () =>
        {
            try { throw new InvalidOperationException("captured"); }
            catch (Exception ex)
            {
                ErrTap.ErrTap.CaptureException(ex, new Dictionary<string, object?> { ["tags"] = new Dictionary<string, object?> { ["flow"] = "checkout" } });
                throw;
            }
        });
        app.MapGet("/later", (HttpContext c) =>
        {
            _ = Task.Run(async () => { await Task.Delay(300); ErrTap.ErrTap.CaptureMessage("after the request"); });
            return "ok";
        });
        app.MapGet("/slow", async () => { await Task.Delay(600); return "ok"; });
        await app.StartAsync();
        using var http = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        async Task<List<JsonElement>> Get(string path, string? user = null, bool notFound = false, int wait = 0)
        {
            collector.Clear();
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            if (user != null) request.Headers.Add("X-User", user);
            if (notFound) request.Headers.Add("X-Not-Found", "1");
            using var response = await http.SendAsync(request);
            await Task.Delay(100 + wait); // the handler logs around the response
            await ErrTap.ErrTap.FlushAsync();
            return collector.Errors;
        }

        var order = handlerFirst ? "handler first" : "ErrTap first";
        var error = Single(await Get("/boom?token=private", "user-7"), order);
        Assert(error.GetProperty("message").GetString() == "boom" && error.GetProperty("url").GetString() == "/boom", order + ": path without the query");
        Assert(error.GetProperty("user").GetRawText() == """{"id":"user-7"}""", order + ": user ID alone, got " + error.GetProperty("user").GetRawText());
        Assert(error.GetProperty("tags").GetProperty("handled").GetString() == "no" && error.GetProperty("tags").GetProperty("status").GetInt32() == 500, order + ": tags");
        Assert(error.GetProperty("context").GetProperty("requestId").GetString() is { Length: > 0 }, order + ": request ID");

        Assert(!Single(await Get("/boom", "ada@example.test"), order).TryGetProperty("user", out _), "an email used as an ID is not sent");
        Assert(!Single(await Get("/boom"), order).TryGetProperty("user", out _), "anonymous request");
        Assert(Single(await Get("/captured"), order).GetProperty("tags").GetProperty("flow").GetString() == "checkout", "captured then rethrown: the first report wins");
        if (!handlerFirst) Assert((await Get("/boom", notFound: true)).Count == 0, "an error the app answers with 404 is not a failure");
        // The next request on the connection reuses the same HttpContext object.
        using (await http.GetAsync("/later")) { }
        var late = Single(await Get("/slow", "user-8"), order);
        Assert(late.GetProperty("message").GetString() == "after the request", order + ": late report");
        Assert(!late.TryGetProperty("user", out _) && !late.TryGetProperty("url", out _), "work that outlives a request must not borrow another one's details");
        await app.StopAsync();
    }

    private static async Task LoggerTurnsErrorsIntoIssues(Collector collector)
    {
        collector.Clear();
        var services = new ServiceCollection().AddLogging(b => b.SetMinimumLevel(LogLevel.Trace));
        services.AddErrTap(o => { o.Dsn = collector.Dsn; o.MinimumLogLevel = LogLevel.Warning; });
        await using var provider = services.BuildServiceProvider();
        var logs = provider.GetRequiredService<ILoggerFactory>();
        var logger = logs.CreateLogger("Shop.Orders");
        var cycle = new List<object>(); cycle.Add(cycle);
        logger.LogInformation("quiet");
        logger.LogWarning("slow {Ms}", 12);
        logger.LogError("Order {Id} failed {Cycle}", "a", cycle);
        logger.LogError("Order {Id} failed {Cycle}", "b", cycle);
        logger.LogError($"Interpolated {Guid.NewGuid()}");
        logger.LogCritical(new TimeoutException("query timed out"), "Gave up on {Id}", 5);
        logs.CreateLogger("Microsoft.EntityFrameworkCore.Database.Command").LogError("Failed executing DbCommand");
        await ErrTap.ErrTap.FlushAsync();
        JsonElement Find(string text) => collector.Errors.Single(e => e.GetProperty("message").GetString()!.Contains(text));
        Assert(collector.Errors.Count == 4, "four issues, got " + collector.Errors.Count);
        var a = Find("Order a failed");
        Assert(a.GetProperty("fingerprint").GetString() == Find("Order b failed").GetProperty("fingerprint").GetString(), "one template is one issue");
        Assert(a.GetProperty("tags").GetProperty("logger").GetString() == "Shop.Orders" &&
            a.GetProperty("context").GetProperty("properties").GetProperty("Id").GetString() == "a", "logger details");
        Assert(!Find("Interpolated").TryGetProperty("fingerprint", out _), "no template to group by");
        var fatal = Find("query timed out");
        Assert(fatal.GetProperty("level").GetString() == "fatal" && fatal.GetProperty("type").GetString() == "TimeoutException" &&
            fatal.GetProperty("context").GetProperty("logMessage").GetString() == "Gave up on 5", "logged exception");
        Assert(collector.Logs.Count == 6 && collector.Logs.All(l => l.GetProperty("level").GetString() is "warning" or "error"), "forwards from the chosen level up, got " + collector.Logs.Count);
    }

    private static async Task BackgroundServiceFailureIsReported(Collector collector)
    {
        collector.Clear();
        var builder = Host.CreateApplicationBuilder();
        builder.Logging.ClearProviders();
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
        builder.Services.AddHostedService<FailingWorker>();
        await builder.Build().RunAsync(); // returns because the failure stops the host
        Assert(Single(collector.Errors, "worker").GetProperty("message").GetString() == "worker died", "worker failure");
    }

    private static async Task ProcessHooks(Collector collector)
    {
        foreach (var (scenario, message, mechanism) in new[]
        {
            ("crash", "crashed", "AppDomain.UnhandledException"),
            ("crash-captured", "crashed", null),
            ("crash-off", null, null),
            ("unobserved", "forgotten", "TaskScheduler.UnobservedTaskException"),
        })
        {
            collector.Clear();
            var start = new ProcessStartInfo(Environment.ProcessPath!) { RedirectStandardError = true };
            foreach (var arg in new[] { "child", scenario, collector.Dsn }) start.ArgumentList.Add(arg);
            using var child = Process.Start(start)!;
            _ = child.StandardError.ReadToEndAsync();
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60));
            Assert((child.ExitCode != 0) == scenario.StartsWith("crash"), scenario + ": the hook must not change how the process ends");
            if (message == null) { Assert(collector.Errors.Count == 0, scenario + ": turned off"); continue; }
            var error = Single(collector.Errors, scenario);
            Assert(error.GetProperty("message").GetString() == message, scenario);
            if (mechanism != null) Assert(error.GetProperty("tags").GetProperty("mechanism").GetString() == mechanism, scenario + " mechanism");
        }
    }

    private static JsonElement Single(List<JsonElement> errors, string label)
    {
        Assert(errors.Count == 1, $"{label}: expected one report, got {errors.Count}: {string.Join(" | ", errors)}");
        return errors[0];
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private sealed class FailingWorker : BackgroundService
    {
        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            await Task.Delay(50, stoppingToken);
            throw new InvalidOperationException("worker died");
        }
    }

    private sealed class Collector(WebApplication app) : IAsyncDisposable
    {
        private readonly ConcurrentQueue<(string Kind, JsonElement Body)> _received = new();
        public string Dsn => app.Urls.Single().Replace("://", "://et_test@") + "/1";
        public List<JsonElement> Errors => [.. _received.Where(r => r.Kind == "error").Select(r => r.Body)];
        public List<JsonElement> Logs => [.. _received.Where(r => r.Kind == "log").Select(r => r.Body)];
        public void Clear() => _received.Clear();

        public static async Task<Collector> Start()
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Logging.ClearProviders();
            var app = builder.Build();
            var collector = new Collector(app);
            app.MapPost("/ingest/{kind}", (string kind, JsonElement body) => { collector._received.Enqueue((kind, body)); return Results.Accepted(); });
            await app.StartAsync();
            return collector;
        }

        public ValueTask DisposeAsync() => app.DisposeAsync();
    }
}

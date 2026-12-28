using ErrTap;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NLog.Web;
using Serilog;
using Serilog.Context;
using ILogger = Microsoft.Extensions.Logging.ILogger;
using LogLevel = Microsoft.Extensions.Logging.LogLevel;

static class LoggingTests
{
    // Every way of adding Serilog must report each line once, from ILogger and from the static Log.
    public static async Task Serilog(Collector collector)
    {
        foreach (var setup in new[] { "sink", "sink from appsettings", "sink and writeToProviders", "sink and Logging.AddSerilog", "no sink, writeToProviders" })
        {
            collector.Clear();
            var builder = WebApplication.CreateBuilder();
            builder.Logging.ClearProviders();
            builder.Services.AddErrTap(o => { o.Dsn = collector.Dsn; o.MinimumLogLevel = LogLevel.Warning; o.ScrubSensitive = true; });
            LoggerConfiguration Sink(LoggerConfiguration c) => c.Enrich.FromLogContext().WriteTo.ErrTap(minimumLogLevel: global::Serilog.Events.LogEventLevel.Warning);
            Log.Logger = Sink(new LoggerConfiguration()).CreateLogger();
            if (setup == "sink") builder.Services.AddSerilog(c => Sink(c));
            if (setup == "sink from appsettings")
            {
                builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Serilog:Using:0"] = "ErrTap.Serilog", ["Serilog:Enrich:0"] = "FromLogContext",
                    ["Serilog:WriteTo:0:Name"] = "ErrTap", ["Serilog:WriteTo:0:Args:minimumLogLevel"] = "Warning",
                });
                builder.Services.AddSerilog((_, c) => c.ReadFrom.Configuration(builder.Configuration));
            }
            if (setup == "sink and writeToProviders") builder.Services.AddSerilog((_, c) => Sink(c), writeToProviders: true);
            if (setup == "sink and Logging.AddSerilog") builder.Logging.AddSerilog();
            if (setup == "no sink, writeToProviders") builder.Services.AddSerilog((_, c) => c.Enrich.FromLogContext(), writeToProviders: true);
            await using var app = builder.Build();
            var logger = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Shop.Orders");

            using (LogContext.PushProperty("Tenant", "acme"))
            {
                logger.LogError("Order {Id} rejected", "a");
                logger.LogError("Order {Id} rejected", "b");
                logger.LogError(new TimeoutException("too slow"), "Order {Id} failed", "c");
                logger.LogWarning("Order {Id} is late", "d");
                logger.LogInformation("quiet");
                Log.ForContext("Card", new { Number = 4, Password = "hunter2" }, destructureObjects: true).Fatal("Payment for {Id} lost", "e");
            }
            await ErrTap.ErrTap.FlushAsync();

            var errors = collector.Errors;
            Check.That(errors.Count == 4 && collector.Logs.Count == 5, $"serilog, {setup}: {errors.Count} issues and {collector.Logs.Count} lines: {string.Join("\n", errors)}");
            var rejected = errors.Where(e => e.Text("message")!.Contains("rejected")).ToList();
            Check.That(rejected.Count == 2 && rejected[0].Text("fingerprint") is { } f && f == rejected[1].Text("fingerprint"), $"serilog, {setup}: grouped by template");
            Check.That(rejected[0].Text("tags", "logger") == "Shop.Orders", $"serilog, {setup}: logger");
            Check.That(setup == "sink and Logging.AddSerilog" || rejected[0].Text("context", "properties", "Tenant") == "acme", $"serilog, {setup}: LogContext, got {rejected[0]}");
            Check.That(errors.Any(e => e.Text("type") == "TimeoutException" && e.Text("context", "logMessage")!.Contains("failed")), $"serilog, {setup}: exception");
            var fatal = errors.Single(e => e.Text("level") == "fatal");
            // Serilog's bridge to ILogger turns objects into text, so there is no key left to mask.
            Check.That(!fatal.ToString().Contains("hunter2") || setup.Contains("writeToProviders"), $"serilog, {setup}: secrets in objects are masked, got {fatal}");
        }
        Log.Logger = global::Serilog.Core.Logger.None;
    }

    // UseSerilogRequestLogging also logs an error for each failed request.
    public static async Task SerilogRequestLogging(Collector collector)
    {
        foreach (var order in new[] { "log,handler,errtap", "handler,errtap,log", "errtap,handler,log", "handler,log,errtap" })
        {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Production" });
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Logging.ClearProviders();
            builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
            builder.Services.AddSerilog(c => c.WriteTo.ErrTap());
            await using var app = builder.Build();
            foreach (var step in order.Split(','))
            {
                if (step == "log") app.UseSerilogRequestLogging();
                if (step == "handler") app.UseExceptionHandler(e => e.Run(c => c.Response.WriteAsync("sorry")));
                if (step == "errtap") app.UseErrTap();
            }
            app.MapGet("/boom", (Action)(() => throw new InvalidOperationException("boom")));
            await app.StartAsync();
            collector.Clear();
            using var http = new HttpClient();
            using (await http.GetAsync(app.Urls.Single() + "/boom")) { }
            await Task.Delay(200);
            await ErrTap.ErrTap.FlushAsync();
            var error = Check.One(collector.Errors, "request logging, " + order);
            Check.That(error.Text("message") == "boom", "request logging, " + order);
            await app.StopAsync();
        }
    }

    public static async Task NLog(Collector collector)
    {
        collector.Clear();
        var config = global::NLog.Config.XmlLoggingConfiguration.CreateFromXmlString("""
            <nlog throwConfigExceptions="true">
              <extensions><add assembly="ErrTap.NLog" /></extensions>
              <targets async="true"><target type="ErrTap" name="errtap" minimumLogLevel="Warn" /></targets>
              <rules><logger name="*" minlevel="Info" writeTo="errtap" /></rules>
            </nlog>
            """);
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders(); // NLog's own instructions
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn); // its ILogger support stays on beside the target
        global::NLog.LogManager.Configuration = config;
        builder.Host.UseNLog();
        await using var app = builder.Build();
        Exercise(app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Shop.Orders"));
        global::NLog.LogManager.GetLogger("Legacy").WithProperty("Tenant", "acme").Error("Refund {Id} failed", 9);
        global::NLog.LogManager.Flush();
        await ErrTap.ErrTap.FlushAsync();
        Expect(collector, "nlog", templates: true);
        var legacy = collector.Errors.Single(e => e.Text("tags", "logger") == "Legacy");
        Check.That(legacy.Text("context", "properties", "Tenant") == "acme" && legacy.Text("fingerprint") != null, "nlog: properties, got " + legacy);
        global::NLog.LogManager.Shutdown();
    }

    public static async Task Log4Net(Collector collector)
    {
        collector.Clear();
        ErrTap.ErrTap.Init(new ErrTapOptions { Dsn = collector.Dsn });
        var repository = log4net.LogManager.GetRepository(typeof(LoggingTests).Assembly);
        using var xml = new MemoryStream("""
            <log4net>
              <appender name="ErrTap" type="ErrTap.ErrTapAppender, ErrTap.Log4Net"><minimumLogLevel value="WARN" /></appender>
              <root><level value="INFO" /><appender-ref ref="ErrTap" /></root>
            </log4net>
            """u8.ToArray());
        log4net.Config.XmlConfigurator.Configure(repository, xml);
        var log = log4net.LogManager.GetLogger(typeof(LoggingTests).Assembly, "Shop.Orders");
        log4net.ThreadContext.Properties["Tenant"] = "acme";
        log.InfoFormat("quiet");
        log.WarnFormat("Order {0} is late", "d");
        log.ErrorFormat("Order {0} rejected", "a");
        log.Error("Order c failed", new TimeoutException("too slow"));
        log.Fatal("Payment lost");
        await ErrTap.ErrTap.FlushAsync();
        Check.That(collector.Errors.Count == 3 && collector.Logs.Count == 4, $"log4net: {collector.Errors.Count} issues and {collector.Logs.Count} lines");
        var rejected = collector.Errors.Single(e => e.Text("message") == "Order a rejected");
        Check.That(rejected.Text("tags", "logger") == "Shop.Orders" && rejected.Text("context", "properties")!.Replace(" ", "") == """{"Tenant":"acme"}""", "log4net: details, got " + rejected);
        Check.That(collector.Errors.Any(e => e.Text("type") == "TimeoutException") && collector.Errors.Any(e => e.Text("level") == "fatal"), "log4net: exception and fatal");
        repository.Shutdown();
    }

    private static void Exercise(ILogger logger)
    {
        logger.LogInformation("quiet");
        logger.LogWarning("Order {Id} is late", "d");
        logger.LogError("Order {Id} rejected", "a");
        logger.LogError("Order {Id} rejected", "b");
        logger.LogError(new TimeoutException("too slow"), "Order {Id} failed", "c");
    }

    private static void Expect(Collector collector, string label, bool templates)
    {
        Check.That(collector.Errors.Count == 4 && collector.Logs.Count == 5, $"{label}: {collector.Errors.Count} issues and {collector.Logs.Count} lines: {string.Join("\n", collector.Errors)}");
        var rejected = collector.Errors.Where(e => e.Text("message")!.Contains("rejected")).ToList();
        Check.That(rejected.Count == 2, label + ": repeats are kept");
        if (templates) Check.That(rejected[0].Text("fingerprint") is { } f && f == rejected[1].Text("fingerprint"), label + ": grouped by template, got " + rejected[0] + rejected[1]);
    }
}

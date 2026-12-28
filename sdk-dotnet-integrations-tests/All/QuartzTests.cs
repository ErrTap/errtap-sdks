using ErrTap;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Quartz;

static class QuartzTests
{
    public static async Task Run(Collector collector)
    {
        // One host for both jobs, because Quartz 3 keeps the first host's logger factory for the whole process.
        collector.Clear();
        var builder = Host.CreateApplicationBuilder();
        builder.Logging.ClearProviders();
        builder.Services.AddErrTap(o => o.Dsn = collector.Dsn);
        builder.Services.AddQuartz(q =>
        {
            q.AddErrTap(new Dictionary<string, string> { ["nightly"] = collector.HeartbeatUrl, ["reports.hourly"] = collector.HeartbeatUrl });
            q.ScheduleJob<Failing>(t => t.StartNow(), j => j.WithIdentity("nightly").UsingJobData("email", "ada@example.test"));
            q.ScheduleJob<Working>(t => t.StartNow(), j => j.WithIdentity("hourly", "reports"));
            q.ScheduleJob<Working>(t => t.StartNow(), j => j.WithIdentity("not monitored"));
        });
        builder.Services.AddQuartzHostedService(o => o.WaitForJobsToComplete = true);
        using var host = builder.Build();
        await host.StartAsync();
        await Check.Until(() => collector.Heartbeats.Count == 4, "quartz check-ins");
        await host.StopAsync();

        var runs = collector.Heartbeats.GroupBy(b => b.Text("runId")).Select(g => string.Join(" ", g.Select(b => b.Text("status")))).Order();
        Check.That(string.Join("; ", runs) == "start failure; start success", "quartz: " + string.Join("; ", runs));
        var error = Check.One(collector.Errors, "quartz");
        Check.That(error.Text("message") == "nightly failed" && error.Text("type") == "InvalidOperationException", "quartz: the job's own exception, got " + error);
        Check.That(error.Text("tags", "job") == "DEFAULT.nightly", "quartz: job tag, got " + error);
        Check.That(!error.ToString().Contains("ada@"), "quartz: job data stays private");
    }

    public sealed class Failing : IJob
    {
#if QUARTZ3
        public Task Execute(IJobExecutionContext context) => throw new InvalidOperationException("nightly failed");
#else
        public ValueTask Execute(IJobExecutionContext context, CancellationToken cancellationToken) => throw new InvalidOperationException("nightly failed");
#endif
    }

    public sealed class Working : IJob
    {
#if QUARTZ3
        public Task Execute(IJobExecutionContext context) => Task.CompletedTask;
#else
        public ValueTask Execute(IJobExecutionContext context, CancellationToken cancellationToken) => default;
#endif
    }
}

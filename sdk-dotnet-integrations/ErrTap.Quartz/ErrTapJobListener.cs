using ErrTap;
using Quartz;
#if QUARTZ3
using Result = System.Threading.Tasks.Task;
#else
using Result = System.Threading.Tasks.ValueTask;
#endif

namespace Quartz
{
    public static class ErrTapQuartzExtensions
    {
        /// <summary>Report failed jobs to ErrTap, and check in with cron monitors.</summary>
        /// <param name="monitors">Heartbeat URLs by job name. For a job in a group, use <c>group.name</c>. Keep them in your secrets.</param>
#if QUARTZ3
        public static IServiceCollectionQuartzConfigurator AddErrTap(this IServiceCollectionQuartzConfigurator quartz, IReadOnlyDictionary<string, string>? monitors = null)
#else
        public static IQuartzBuilder AddErrTap(this IQuartzBuilder quartz, IReadOnlyDictionary<string, string>? monitors = null)
#endif
        {
            quartz.AddJobListener(new ErrTapJobListener(monitors));
            return quartz;
        }
    }
}

namespace ErrTap
{
    /// <summary>For a scheduler built without dependency injection, add this to its <c>ListenerManager</c>.</summary>
    public sealed class ErrTapJobListener(IReadOnlyDictionary<string, string>? monitors = null) : IJobListener
    {
        private readonly System.Runtime.CompilerServices.ConditionalWeakTable<IJobExecutionContext, ErrTapCheckIn> _running = new();

        private ErrTapClient? _client;

        public string Name => "ErrTap";

        public Result JobToBeExecuted(IJobExecutionContext context, CancellationToken cancellationToken = default)
        {
            try
            {
                if (ErrTap.Client is not { } client) return Result.CompletedTask;
                // Quartz logs the failure just before JobWasExecuted, without the job's name.
                if (Interlocked.Exchange(ref _client, client) != client)
                    client.SkipIssuesWhen(e => e.Logger == "Quartz.Core.JobRunShell" && e.Exception != null && e.Message.Contains("threw an unhandled"));
                var key = context.JobDetail.Key;
                if (monitors != null && (monitors.TryGetValue(key.ToString(), out var url) || monitors.TryGetValue(key.Name, out url))
                    && !string.IsNullOrWhiteSpace(url))
                    _running.AddOrUpdate(context, client.BeginCheckIn(url));
            }
            catch { /* Reporting must never stop a job. */ }
            return Result.CompletedTask;
        }

        public Result JobExecutionVetoed(IJobExecutionContext context, CancellationToken cancellationToken = default) => Result.CompletedTask;

        public Result JobWasExecuted(IJobExecutionContext context, JobExecutionException? jobException, CancellationToken cancellationToken = default)
        {
            try
            {
                // Quartz wraps what the job threw, sometimes twice.
                Exception? error = jobException;
                while (error is SchedulerException { InnerException: { } inner }) error = inner;
                if (_running.TryGetValue(context, out var checkIn)) checkIn.Finish(error);
                // Cancelled by a shutdown or an interrupt, which isn't a failure.
                if (error == null || (error is OperationCanceledException && context.CancellationToken.IsCancellationRequested)) return Result.CompletedTask;
                ErrTap.CaptureException(error, new Dictionary<string, object?>
                {
                    ["tags"] = new Dictionary<string, object?> { ["job"] = context.JobDetail.Key.ToString(), ["mechanism"] = "quartz" },
                    // The job data map can hold personal data, so it isn't sent.
                    ["context"] = new Dictionary<string, object?> { ["fireId"] = context.FireInstanceId, ["trigger"] = context.Trigger.Key.ToString() },
                });
            }
            catch { /* Reporting must never change a job's result. */ }
            return Result.CompletedTask;
        }
    }
}

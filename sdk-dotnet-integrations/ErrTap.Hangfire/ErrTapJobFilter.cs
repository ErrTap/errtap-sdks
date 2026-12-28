using ErrTap;
using Hangfire.Common;
using Hangfire.Server;

namespace Hangfire
{
    public static class ErrTapHangfireExtensions
    {
        /// <summary>Report failed jobs to ErrTap, and check in with cron monitors.</summary>
        /// <param name="monitors">Heartbeat URLs by recurring job ID. Keep them in your secrets.</param>
        public static IGlobalConfiguration UseErrTap(this IGlobalConfiguration configuration, IReadOnlyDictionary<string, string>? monitors = null) =>
            configuration.UseFilter(new ErrTapJobFilter(monitors));
    }
}

namespace ErrTap
{
    internal sealed class ErrTapJobFilter(IReadOnlyDictionary<string, string>? monitors) : JobFilterAttribute, IServerFilter
    {
        private const string Key = "ErrTap.CheckIn";

        public void OnPerforming(PerformingContext context)
        {
            try
            {
                if (monitors is { Count: > 0 } && context.GetJobParameter<string>("RecurringJobId") is { } id && monitors.TryGetValue(id, out var url)
                    && !string.IsNullOrWhiteSpace(url))
                    context.Items[Key] = ErrTap.Client?.BeginCheckIn(url);
            }
            catch { /* Reporting must never stop a job. */ }
        }

        public void OnPerformed(PerformedContext context)
        {
            try
            {
                // Hangfire wraps what the job threw.
                var error = context.Exception is JobPerformanceException { InnerException: { } inner } ? inner : context.Exception;
                // A server that is shutting down puts the job back in the queue. A retry finishes the run.
                if (error is JobAbortedException || (error is OperationCanceledException && context.CancellationToken.ShutdownToken.IsCancellationRequested)) return;
                (context.Items.TryGetValue(Key, out var item) ? item as ErrTapCheckIn : null)?.Finish(error);
                if (error == null) return;
                var job = context.BackgroundJob;
                ErrTap.CaptureException(error, new Dictionary<string, object?>
                {
                    ["tags"] = new Dictionary<string, object?>
                    {
                        ["job"] = $"{job.Job.Type.Name}.{job.Job.Method.Name}", ["mechanism"] = "hangfire",
                    },
                    // Arguments can hold personal data, so they aren't sent.
                    ["context"] = new Dictionary<string, object?>
                    {
                        ["jobId"] = job.Id,
                        ["recurringJobId"] = context.GetJobParameter<string>("RecurringJobId"),
                        ["retry"] = context.GetJobParameter<int>("RetryCount"),
                    },
                });
            }
            catch { /* Reporting must never change a job's result. */ }
        }
    }
}

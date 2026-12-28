using System.Diagnostics;
using ErrTap;
using OpenTelemetry;

namespace OpenTelemetry.Trace
{
    public static class ErrTapTracerProviderBuilderExtensions
    {
        /// <summary>
        /// Send finished spans to ErrTap. Each one uses a log event, so set a sampler for a busy app.
        /// Start ErrTap first, with <c>AddErrTap</c> or <c>ErrTap.Init</c>.
        /// </summary>
        public static TracerProviderBuilder AddErrTap(this TracerProviderBuilder builder) =>
            builder.AddProcessor(new BatchActivityExportProcessor(new ErrTapSpanExporter()));
    }
}

namespace ErrTap
{
    internal sealed class ErrTapSpanExporter : BaseExporter<Activity>
    {
        // The client drops events past 100 unfinished sends, so a full batch goes out in parts.
        private const int PartSize = 25;

        public override ExportResult Export(in Batch<Activity> batch)
        {
            if (ErrTap.Client is not { Enabled: true } client) return ExportResult.Failure;
            var count = 0;
            foreach (var activity in batch)
            {
                var (operation, name) = Describe(activity);
                client.RecordSpan(activity, operation, name);
                // Runs on OpenTelemetry's own thread, so waiting here holds nothing else up.
                if (++count % PartSize == 0) client.FlushAsync().Wait(TimeSpan.FromSeconds(10));
            }
            return ExportResult.Success;
        }

        protected override bool OnShutdown(int timeoutMilliseconds) =>
            ErrTap.Client?.FlushAsync().Wait(timeoutMilliseconds) ?? true;

        /// <summary>Uses route templates and operation names. Never a URL, a query string or SQL.</summary>
        internal static (string Operation, string Name) Describe(Activity activity)
        {
            string? Tag(string current, string old) => (activity.GetTagItem(current) ?? activity.GetTagItem(old))?.ToString();
            if (Tag("db.system.name", "db.system") is { } database)
                return ("db.query", Join(Tag("db.operation.name", "db.operation") ?? database, Tag("db.collection.name", "db.sql.table")));
            if (Tag("http.request.method", "http.method") is { } method)
                return activity.Kind == ActivityKind.Server
                    ? ("http.server", Join(method, Tag("http.route", "http.route") ?? "(unmatched)"))
                    : ("http.client", Join(method, Tag("server.address", "net.peer.name")));
            return ("custom", activity.DisplayName);
        }

        private static string Join(string first, string? second) => second == null ? first : $"{first} {second}";
    }
}

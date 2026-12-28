using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace ErrTap;

/// <summary>One log line from any logging library, before ErrTap decides what to do with it.</summary>
public sealed class ErrTapLogEvent
{
    public required LogLevel Level { get; init; }

    /// <summary>The logger or category name, when the library has one.</summary>
    public string? Logger { get; init; }

    public required string Message { get; init; }

    /// <summary>The text before values were filled in. Errors with the same template share an issue.</summary>
    public string? Template { get; init; }

    /// <summary>Values are sent as short text. A <see cref="JsonNode"/> keeps its structure.</summary>
    public IReadOnlyDictionary<string, object?>? Properties { get; init; }

    public string? EventId { get; init; }
    public Exception? Exception { get; init; }
}

/// <summary>What every logging integration does with a line: send it to Logs, turn it into an issue, or neither.</summary>
internal sealed class LogEventWriter(ErrTapClient client)
{
    private const int MaxValueLength = 500;
    private const int MaxStructureLength = 2000;

    public void Write(ErrTapLogEvent e, LogLevel minimumLogLevel, LogLevel minimumIssueLevel, string source)
    {
        var log = e.Level >= minimumLogLevel;
        var issue = e.Level >= minimumIssueLevel && !LeaveToOthers(e) && _skip?.Invoke(e) != true;
        if (!client.Enabled || e.Level == LogLevel.None || (!log && !issue)) return;

        var details = new Dictionary<string, object?>();
        if (e.Logger != null) details["logger"] = e.Logger;
        if (e.EventId != null) details["eventId"] = e.EventId;
        if (e.Properties is { Count: > 0 }) details["properties"] = e.Properties.ToDictionary(p => p.Key, p => Simple(p.Value));

        if (log && !AlreadySent(e, source, isIssue: false))
        {
            var data = new Dictionary<string, object?>(details);
            if (e.Exception != null) data["error"] = e.Exception;
            client.Log(e.Level == LogLevel.Trace ? "debug" : e.Level == LogLevel.Information ? "info" : e.Level.ToString(), e.Message, data);
        }
        if (issue && !AlreadySent(e, source, isIssue: true)) Capture(e, details);
    }

    private volatile Func<ErrTapLogEvent, bool>? _skip;

    public void SkipIssuesWhen(Func<ErrTapLogEvent, bool> handledElsewhere)
    {
        lock (_recent) _skip = _skip is { } previous ? e => previous(e) || handledElsewhere(e) : handledElsewhere;
    }

    private static bool LeaveToOthers(ErrTapLogEvent e)
    {
        // EF Core logs a failure and then throws it, so the application decides whether it matters.
        if (e.Logger?.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) == true) return true;
        var request = ErrTapRequest.Current;
        if (e.Exception != null && request?.Disconnected(e.Exception) == true) return true;
        return e.Logger switch
        {
            // ErrTapMiddleware reports what these handle, with the response status.
            "Microsoft.AspNetCore.Diagnostics.ExceptionHandlerMiddleware" or
            "Microsoft.AspNetCore.Diagnostics.DeveloperExceptionPageMiddleware" => request != null,
            // Writes "HTTP GET / responded 500" as an error for a failure that was already reported.
            "Serilog.AspNetCore.RequestLoggingMiddleware" => request != null || e.Exception == null,
            // Quartz logs a failed job twice. This is the wrapped copy.
            "Quartz.Core.ErrorLogger" => e.Exception?.GetType().Name == "JobExecutionProcessException",
            _ => false,
        };
    }

    private void Capture(ErrTapLogEvent e, Dictionary<string, object?> details)
    {
        var extra = new Dictionary<string, object?>
        {
            ["level"] = e.Level switch
            {
                LogLevel.Critical => "fatal", LogLevel.Error => "error", LogLevel.Warning => "warning",
                LogLevel.Information => "info", _ => "debug",
            },
            ["context"] = details,
        };
        if (e.Logger != null) extra["tags"] = new Dictionary<string, object?> { ["logger"] = e.Logger };
        if (e.Exception != null)
        {
            details["logMessage"] = e.Message;
            client.CaptureException(e.Exception, extra);
            return;
        }
        // "Order {Id} failed" is one issue whatever the ID. An interpolated string has no
        // template to rely on, so leave those to the server's own grouping.
        if (e.Template != null && e.Template.Contains('{') && e.Properties?.Keys.Any(e.Template.Contains) == true)
            extra["fingerprint"] = "log:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(e.Logger + "\n" + e.Template)))[..32];
        client.CaptureMessage(string.IsNullOrWhiteSpace(e.Message) ? e.Logger ?? "Logged error" : e.Message, extra);
    }

    // An app can send one line down two paths, such as ILogger and a Serilog sink. Each line from
    // one path cancels one matching line from another; repeats on the same path are all kept.
    // ponytail: linear scan of a short list, index it if anyone forwards thousands of lines a second
    private const int PairWindowMs = 2000;
    private const int MaxRecent = 256;
    private readonly List<(ErrTapLogEvent Event, string Source, bool IsIssue, long At)> _recent = [];

    private bool AlreadySent(ErrTapLogEvent e, string source, bool isIssue)
    {
        lock (_recent)
        {
            var now = Environment.TickCount64;
            _recent.RemoveAll(r => now - r.At > PairWindowMs);
            var match = _recent.FindIndex(r => r.Source != source && r.IsIssue == isIssue && r.Event.Level == e.Level &&
                Name(r.Event) == Name(e) && (r.Event.Message == e.Message || (e.Template != null && r.Event.Template == e.Template)));
            if (match >= 0) { _recent.RemoveAt(match); return true; }
            if (_recent.Count == MaxRecent) _recent.RemoveAt(0);
            _recent.Add((e, source, isIssue, now));
            return false;
        }
        // Serilog's bridge to ILogger calls a missing name "None".
        static string Name(ErrTapLogEvent x) => x.Logger ?? "None";
    }

    // Logged objects can be cyclic, huge or backed by a disposed database context. Never walk them.
    private static object? Simple(object? value)
    {
        if (value is null or bool or int or long or double or decimal) return value;
        try
        {
            // Kept whole, so key masking still works, or not at all.
            if (value is JsonNode node) return node.ToJsonString().Length <= MaxStructureLength ? node : "(too large)";
            var text = Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";
            return text.Length <= MaxValueLength ? text : text[..MaxValueLength];
        }
        catch { return value.GetType().Name; }
    }
}

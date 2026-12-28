using Microsoft.Extensions.Logging;
using NLog;
using NLog.Common;
using NLog.Targets;
using NLogLevel = NLog.LogLevel;
using LogLevel = Microsoft.Extensions.Logging.LogLevel;

namespace ErrTap;

/// <summary>
/// Sends NLog events to ErrTap. Start ErrTap first, with <c>AddErrTap</c> or <c>ErrTap.Init</c>.
/// In <c>NLog.config</c>, use <c>&lt;target xsi:type="ErrTap" /&gt;</c>.
/// </summary>
[Target("ErrTap")]
public sealed class ErrTapTarget : TargetWithContext
{
    private int _warned;

    public ErrTapTarget()
    {
        Name = "errtap";
        Layout = "${message}";
        // ErrTap receives the exception separately, and ScopeContext is where MDLC-style values live.
        IncludeEventProperties = true;
        IncludeScopeProperties = true;
    }

    /// <summary>Events from this level up create issues.</summary>
    public NLogLevel MinimumIssueLevel { get; set; } = NLogLevel.Error;

    /// <summary>Events from this level up are also sent to Logs. Off by default because each one uses log quota.</summary>
    public NLogLevel MinimumLogLevel { get; set; } = NLogLevel.Off;

    protected override void Write(LogEventInfo logEvent)
    {
        if (ErrTap.Client is not { } client)
        {
            if (Interlocked.Exchange(ref _warned, 1) == 0)
                InternalLogger.Warn("ErrTap isn't started, so events are dropped. Call AddErrTap or ErrTap.Init first.");
            return;
        }
        client.CaptureLogEvent(new ErrTapLogEvent
        {
            Level = Level(logEvent.Level),
            Logger = string.IsNullOrEmpty(logEvent.LoggerName) ? null : logEvent.LoggerName,
            Message = RenderLogEvent(Layout, logEvent) ?? "",
            Template = logEvent.Message,
            Properties = new Dictionary<string, object?>(GetAllProperties(logEvent)!),
            Exception = logEvent.Exception,
        }, Level(MinimumLogLevel), Level(MinimumIssueLevel), source: "NLog");
    }

    // Trace to Fatal and Off are the same steps as Trace to Critical and None.
    private static LogLevel Level(NLogLevel level) => (LogLevel)level.Ordinal;
}

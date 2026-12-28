using log4net.Appender;
using log4net.Core;
using log4net.Util;
using Microsoft.Extensions.Logging;

namespace ErrTap;

/// <summary>
/// Sends log4net events to ErrTap. Start ErrTap first, with <c>AddErrTap</c> or <c>ErrTap.Init</c>.
/// In XML, use <c>&lt;appender name="ErrTap" type="ErrTap.ErrTapAppender, ErrTap.Log4Net" /&gt;</c>.
/// </summary>
public sealed class ErrTapAppender : AppenderSkeleton
{
    private int _warned;

    /// <summary>Events from this level up create issues.</summary>
    public Level MinimumIssueLevel { get; set; } = Level.Error;

    /// <summary>Events from this level up are also sent to Logs. Off by default because each one uses log quota.</summary>
    public Level MinimumLogLevel { get; set; } = Level.Off;

    protected override void Append(LoggingEvent loggingEvent)
    {
        if (ErrTap.Client is not { } client)
        {
            if (Interlocked.Exchange(ref _warned, 1) == 0)
                LogLog.Warn(typeof(ErrTapAppender), "ErrTap isn't started, so events are dropped. Call AddErrTap or ErrTap.Init first.");
            return;
        }
        var properties = new Dictionary<string, object?>();
        foreach (var (key, value) in loggingEvent.GetProperties())
            // log4net adds its own, such as log4net:HostName. The host name was never logged by the app.
            if (!key.StartsWith("log4net:", StringComparison.Ordinal)) properties[key] = value;
        client.CaptureLogEvent(new ErrTapLogEvent
        {
            Level = Map(loggingEvent.Level ?? Level.Info),
            Logger = loggingEvent.LoggerName,
            // log4net keeps its format strings private, so similar messages are grouped by the server.
            Message = loggingEvent.RenderedMessage ?? "",
            Properties = properties,
            Exception = loggingEvent.ExceptionObject,
        }, Map(MinimumLogLevel), Map(MinimumIssueLevel), source: "log4net");
    }

    // log4net has more levels than ErrTap, and apps can add their own between them.
    private static LogLevel Map(Level level) =>
        level >= Level.Off ? LogLevel.None :
        level >= Level.Critical ? LogLevel.Critical :
        level >= Level.Error ? LogLevel.Error :
        level >= Level.Warn ? LogLevel.Warning :
        level >= Level.Info ? LogLevel.Information :
        level >= Level.Debug ? LogLevel.Debug : LogLevel.Trace;
}

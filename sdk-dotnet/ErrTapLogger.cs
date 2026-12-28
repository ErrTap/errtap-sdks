using System.Globalization;
using Microsoft.Extensions.Logging;

namespace ErrTap;

/// <summary>
/// Turns <c>LogError</c> and <c>LogCritical</c> into issues, and forwards log lines from
/// <see cref="ErrTapOptions.MinimumLogLevel"/> up. Filter it like any provider with
/// <c>Logging:ErrTap:LogLevel</c>.
/// </summary>
[ProviderAlias("ErrTap")]
internal sealed class ErrTapLoggerProvider(ErrTapClient client, LogLevel minimumLogLevel) : ILoggerProvider
{
    public ILogger CreateLogger(string categoryName) => new ErrTapLogger(client, minimumLogLevel, categoryName);
    public void Dispose() { /* the client belongs to the container */ }
}

internal sealed class ErrTapLogger(ErrTapClient client, LogLevel minimumLogLevel, string category) : ILogger
{
    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

    public bool IsEnabled(LogLevel level) => client.Enabled && level != LogLevel.None &&
        (level >= LogLevel.Error || level >= minimumLogLevel);

    public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        if (!IsEnabled(level)) return;
        try
        {
            var (template, properties) = Read(state);
            client.CaptureLogEvent(new ErrTapLogEvent
            {
                Level = level,
                Logger = category,
                Message = formatter(state, exception),
                Template = template,
                Properties = properties,
                EventId = eventId.Id != 0 || eventId.Name != null ? eventId.Name ?? eventId.Id.ToString(CultureInfo.InvariantCulture) : null,
                Exception = exception,
            }, minimumLogLevel, source: "ILogger");
        }
        catch { /* A log call must never throw into the application. */ }
    }

    private static (string? Template, Dictionary<string, object?> Properties) Read<TState>(TState state)
    {
        var properties = new Dictionary<string, object?>();
        string? template = null;
        if (state is IEnumerable<KeyValuePair<string, object?>> pairs)
        {
            foreach (var (key, value) in pairs)
            {
                if (key == "{OriginalFormat}") template = value as string;
                else properties[key] = value;
            }
        }
        return (template, properties);
    }
}

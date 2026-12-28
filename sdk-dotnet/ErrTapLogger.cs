using System.Globalization;
using System.Security.Cryptography;
using System.Text;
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
    private const int MaxValueLength = 500;

    // EF Core logs a failure and then throws it, so the application decides whether it matters.
    private readonly bool _rethrows = category.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal);
    // ErrTapMiddleware reports what these handle, with the response status.
    private readonly bool _handlesRequests = category is
        "Microsoft.AspNetCore.Diagnostics.ExceptionHandlerMiddleware" or
        "Microsoft.AspNetCore.Diagnostics.DeveloperExceptionPageMiddleware";

    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

    public bool IsEnabled(LogLevel level) => client.Enabled && level != LogLevel.None &&
        (level >= LogLevel.Error || level >= minimumLogLevel);

    public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        if (!IsEnabled(level)) return;
        try
        {
            var message = formatter(state, exception);
            var (template, properties) = Read(state);
            var details = new Dictionary<string, object?> { ["logger"] = category };
            if (eventId.Id != 0 || eventId.Name != null) details["eventId"] = eventId.Name ?? eventId.Id.ToString(CultureInfo.InvariantCulture);
            if (properties.Count > 0) details["properties"] = properties;

            if (level >= minimumLogLevel)
            {
                var data = new Dictionary<string, object?>(details);
                if (exception != null) data["error"] = exception;
                client.Log(level == LogLevel.Trace ? "debug" : level == LogLevel.Information ? "info" : level.ToString(), message, data);
            }
            if (level >= LogLevel.Error) Capture(level, message, template, properties.Count > 0, exception, details);
        }
        catch { /* A log call must never throw into the application. */ }
    }

    private void Capture(LogLevel level, string message, string? template, bool hasProperties, Exception? exception, Dictionary<string, object?> details)
    {
        var request = ErrTapRequest.Current;
        if (_rethrows || (_handlesRequests && request != null)) return;
        if (exception != null && request?.Disconnected(exception) == true) return;
        var extra = new Dictionary<string, object?>
        {
            ["level"] = level == LogLevel.Critical ? "fatal" : "error",
            ["tags"] = new Dictionary<string, object?> { ["logger"] = category },
            ["context"] = details,
        };
        if (exception != null)
        {
            details["logMessage"] = message;
            client.CaptureException(exception, extra);
            return;
        }
        // "Order {Id} failed" is one issue whatever the ID. An interpolated string has no
        // template to rely on, so leave those to the server's own grouping.
        if (template != null && hasProperties) extra["fingerprint"] = "log:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(category + "\n" + template)))[..32];
        client.CaptureMessage(string.IsNullOrWhiteSpace(message) ? category : message, extra);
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
                else properties[key] = Simple(value);
            }
        }
        return (template, properties);
    }

    // Logged objects can be cyclic, huge or backed by a disposed database context. Never walk them.
    private static object? Simple(object? value)
    {
        if (value is null or bool or int or long or double or decimal) return value;
        try
        {
            var text = Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";
            return text.Length <= MaxValueLength ? text : text[..MaxValueLength];
        }
        catch { return value.GetType().Name; }
    }
}

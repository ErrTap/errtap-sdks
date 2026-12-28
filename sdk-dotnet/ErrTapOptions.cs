using Microsoft.Extensions.Logging;

namespace ErrTap;

/// <summary>
/// Configuration for the ErrTap client.
/// DSN may be a URL (<c>https://et_key@host</c>) or a bare key (requires <see cref="Endpoint"/>).
/// </summary>
public sealed class ErrTapOptions
{
    /// <summary>DSN URL or bare project key.</summary>
    public string Dsn { get; set; } = "";

    /// <summary>Override for <c>/ingest/error</c>. Required when DSN is a bare key.</summary>
    public string? Endpoint { get; set; }

    public bool TraceHttp { get; set; }
    public bool ScrubSensitive { get; set; } = true;
    public Func<IDictionary<string, object?>>? GetContext { get; set; }
    public Func<System.Text.Json.Nodes.JsonObject, string, bool>? BeforeSend { get; set; }
    public Action<string, int?>? OnDiagnostic { get; set; }

    /// <summary>Report exceptions that crash the process, and failed tasks nobody awaited.</summary>
    public bool CaptureUnhandled { get; set; } = true;

    /// <summary>
    /// Also send <c>ILogger</c> lines from this level up to Logs. Off by default because each one
    /// uses log quota. <c>LogError</c> and <c>LogCritical</c> become issues either way.
    /// </summary>
    public LogLevel MinimumLogLevel { get; set; } = LogLevel.None;

    /// <summary>
    /// Add the signed-in user's ID to errors reported during a request. Never sends a name or
    /// email, and skips an ID that is an email address.
    /// </summary>
    public bool SendUserId { get; set; } = true;

    public string Environment { get; set; } = "production";
    public string? Release { get; set; }
    public IDictionary<string, object?>? Tags { get; set; }
}

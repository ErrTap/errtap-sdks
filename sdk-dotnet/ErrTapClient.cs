using Microsoft.Extensions.Logging;
using System.Diagnostics;
using System.Text.Json.Nodes;
using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Runtime.CompilerServices;

namespace ErrTap;

/// <summary>
/// Zero-friction ErrTap client. Posts JSON to <c>/ingest/error</c> and <c>/ingest/log</c>
/// with <c>Authorization: DSN &lt;key&gt;</c>. Telemetry never throws into the host app.
/// </summary>
public sealed class ErrTapClient : IDisposable
{
    // Exception.TargetSite and other runtime objects are not JSON serializable.
    private sealed class ExceptionConverter : JsonConverter<Exception>
    {
        public override bool CanConvert(Type type) => typeof(Exception).IsAssignableFrom(type);
        public override Exception Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options)
            => throw new NotSupportedException();
        public override void Write(Utf8JsonWriter writer, Exception exception, JsonSerializerOptions options)
        {
            string text;
            try { text = exception.ToString(); }
            catch { text = exception.GetType().Name; }
            writer.WriteStringValue(Truncate(text, 8192));
        }
    }

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals,
        Converters = { new ExceptionConverter() },
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly ErrTapOptions _options;
    internal bool TraceHttp => _options.TraceHttp;
    internal bool CaptureUnhandled => _options.CaptureUnhandled;
    private static readonly string SdkVersion = typeof(ErrTapClient).Assembly.GetName().Version!.ToString(3);
    [ThreadStatic] private static bool _reporting;
    [ThreadStatic] private static bool _preparing;

    private void Diagnostic(string outcome, int? status = null)
    {
        if (_reporting || _options.OnDiagnostic == null) return;
        _reporting = true;
        try { _options.OnDiagnostic(outcome, status); }
        catch { /* user hook */ }
        finally { _reporting = false; }
    }

    private static void Scrub(JsonNode? node)
    {
        if (node is JsonArray array)
        {
            foreach (var item in array) Scrub(item);
        }
        if (node is not JsonObject obj) return;
        foreach (var (key, value) in obj.ToArray())
        {
            var lower = key.ToLowerInvariant();
            if (SensitiveKeys.Any(lower.Contains)) obj[key] = "[redacted]";
            else if (lower is "url" or "uri" or "href" or "referrer" && value is JsonValue text && text.TryGetValue<string>(out var url))
                obj[key] = url.Split('?', '#')[0];
            else Scrub(value);
        }
    }

    private static readonly string[] SensitiveKeys = ["password", "passphrase", "secret", "authorization", "cookie", "token", "api-key", "apikey", "api_key"];

    private static readonly Dictionary<string, int> FieldLimits = new()
    {
        ["url"] = 2000, ["environment"] = 100, ["release"] = 100,
        ["type"] = 200, ["level"] = 50, ["stacktrace"] = 50000, ["fingerprint"] = 200,
    };

    private static void Stamp(JsonObject context)
    {
        context["sdkName"] = "ErrTap";
        context["sdkVersion"] = SdkVersion;
    }

    private string? Prepare(object payload, bool log)
    {
        var data = JsonSerializer.SerializeToNode(payload, JsonOpts)!.AsObject();
        var context = data["context"] as JsonObject ?? new JsonObject();
        if (context.Parent == null) data["context"] = context;
        try
        {
            if (_options.GetContext?.Invoke() is { } scope)
            {
                foreach (var (key, value) in scope)
                {
                    if (key == "user")
                    {
                        if (!log) data["user"] ??= JsonSerializer.SerializeToNode(FitBag(value), JsonOpts);
                    }
                    else context[key] ??= JsonSerializer.SerializeToNode(value, JsonOpts);
                }
            }
        }
        catch { /* user hook: missing context must not cost the error report */ }
        if (ErrTapRequest.Current is { } request)
        {
            try
            {
                context["requestId"] ??= request.Id;
                if (!log)
                {
                    data["url"] ??= request.Path;
                    if (_options.SendUserId && data["user"] == null && request.UserId is { } id) data["user"] = new JsonObject { ["id"] = id };
                }
            }
            catch { /* the request ended meanwhile */ }
        }
        // An event that names its own trace must not borrow a parent from the current one.
        if (context["traceId"] == null && Activity.Current is { IdFormat: ActivityIdFormat.W3C } activity)
        {
            context["traceId"] = activity.TraceId.ToString();
            context["spanId"] ??= activity.SpanId.ToString();
            if (activity.ParentSpanId != default) context["parentSpanId"] ??= activity.ParentSpanId.ToString();
        }
        Stamp(context);
        if (_options.ScrubSensitive) Scrub(data);
        if (_options.BeforeSend?.Invoke(data, log ? "log" : "error") == false) return null;
        if (_options.BeforeSend != null && _options.ScrubSensitive) Scrub(data);
        if (data["message"] is JsonValue message && message.TryGetValue<string>(out var content))
            data["message"] = Truncate(content, log ? 8192 : 2000);
        foreach (var (field, max) in FieldLimits)
            if (data[field] is JsonValue value && value.TryGetValue<string>(out var text) && text.Length > max)
                data[field] = Truncate(text, max);
        foreach (var field in new[] { "tags", "user" })
            if (data[field] != null && FitBag(data[field]) == null) data.Remove(field);
        context = data["context"] as JsonObject ?? new JsonObject();
        Stamp(context);
        if (FitBag(context) is null)
        {
            context = new JsonObject { ["sdk"] = "dotnet", ["dotnet"] = Environment.Version.ToString() };
            Stamp(context);
        }
        if (context.Parent == null) data["context"] = context;
        return data.ToJsonString(JsonOpts);
    }

    /// <summary>Record a span with a low-cardinality name, never raw SQL or a request body.</summary>
    public void RecordSpan(string operation, string name, TimeSpan elapsed, bool failed = false, int? statusCode = null, string? requestId = null)
    {
        var context = new Dictionary<string, object?>
        {
            ["operation"] = operation, ["name"] = Truncate(name, 200), ["durationMs"] = Math.Max(0, elapsed.TotalMilliseconds),
            ["status"] = failed ? "error" : "ok", ["statusCode"] = statusCode, ["requestId"] = requestId,
        };
        if (operation != "http.server" && Activity.Current != null)
        {
            context["spanId"] = ActivitySpanId.CreateRandom().ToString();
            context["parentSpanId"] = Activity.Current.SpanId.ToString();
        }
        if (Activity.Current == null)
        {
            context["traceId"] = ActivityTraceId.CreateRandom().ToString();
            context["spanId"] = ActivitySpanId.CreateRandom().ToString();
        }
        Info("errtap.span", context);
    }

    /// <summary>Record a finished <see cref="Activity"/> as a span, with its own IDs, duration and status.</summary>
    public void RecordSpan(Activity activity, string operation, string name)
    {
        var context = new Dictionary<string, object?>
        {
            ["operation"] = operation, ["name"] = Truncate(name, 200), ["durationMs"] = Math.Max(0, activity.Duration.TotalMilliseconds),
            ["status"] = activity.Status == ActivityStatusCode.Error ? "error" : "ok",
            ["traceId"] = activity.TraceId.ToString(), ["spanId"] = activity.SpanId.ToString(),
        };
        if (activity.ParentSpanId != default) context["parentSpanId"] = activity.ParentSpanId.ToString();
        Info("errtap.span", context);
    }

    /// <summary>
    /// Handle a line from a logging library: an issue from <paramref name="minimumIssueLevel"/> up, and a
    /// line in Logs from <paramref name="minimumLogLevel"/> up. <paramref name="source"/> names the library,
    /// so a line that arrives through two of them is reported once.
    /// </summary>
    public void CaptureLogEvent(ErrTapLogEvent logEvent, LogLevel minimumLogLevel = LogLevel.None, LogLevel minimumIssueLevel = LogLevel.Error, string source = "")
    {
        try { _logEvents.Write(logEvent, minimumLogLevel, minimumIssueLevel, source); }
        catch { /* A log call must never throw into the application. */ }
    }

    /// <summary>
    /// For integrations that report a library's failures themselves, with more detail than its log lines have.
    /// Matching lines create no issue. They still go to Logs.
    /// </summary>
    public void SkipIssuesWhen(Func<ErrTapLogEvent, bool> handledElsewhere) => _logEvents.SkipIssuesWhen(handledElsewhere);

    /// <summary>Tell a cron monitor that a job started. Call <see cref="ErrTapCheckIn.Finish"/> when it ends.</summary>
    public ErrTapCheckIn BeginCheckIn(string url) => new(this, url);

    /// <summary>Post a heartbeat to a configured token URL without attaching an ErrTap DSN.</summary>
    public Task<bool> CheckInAsync(string url, string status = "success", string? runId = null, int? durationMs = null, string? error = null)
    {
        var send = SendCheckInAsync(url, status, runId, durationMs, error);
        Track(send); // so a shutdown flush waits for it
        return send;
    }

    private async Task<bool> SendCheckInAsync(string url, string status, string? runId, int? durationMs, string? error)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, url);
            var payload = new { status, runId = runId == null ? null : Truncate(runId, 100), durationMs, error = error == null ? null : Truncate(error, 1000) };
            request.Content = new StringContent(JsonSerializer.Serialize(payload, JsonOpts), Encoding.UTF8, "application/json");
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            using var response = await _http.SendAsync(request, timeout.Token).ConfigureAwait(false);
            return response.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    private const int TransportRetries = 2;
    // When the host is failing, every request throws. Past this many unfinished sends,
    // drop new telemetry rather than pile up connections in the struggling host.
    private const int MaxInFlight = 100;
    private static readonly TimeSpan FatalFlush = TimeSpan.FromSeconds(2);

    private readonly LogEventWriter _logEvents;
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;
    // null when the DSN didn't resolve — the client becomes a no-op, matching every
    // other ErrTap SDK: a misconfigured env var must never crash the host app.
    private readonly string? _dsnKey;
    private readonly string? _endpoint;
    private readonly string? _logEndpoint;
    private readonly string _environment;
    private readonly string? _release;
    private readonly IDictionary<string, object?>? _tags;
    private readonly ConcurrentDictionary<int, Task> _pending = new();
    private int _nextPendingId;
    // Errors and logs are paused and capped per endpoint, like the backend's separate
    // ingest windows: a chatty logger must never starve error delivery.
    // Set by a 429: that endpoint's sends are dropped until then.
    private readonly ConcurrentDictionary<string, long> _pausedUntilTicks = new();
    private readonly ConcurrentDictionary<string, int> _inFlight = new();

    /// <summary>True when the DSN resolved and events will actually be sent.</summary>
    public bool Enabled => _dsnKey is not null;

    public ErrTapClient(ErrTapOptions options, HttpClient? httpClient = null)
    {
        _options = options;
        _logEvents = new LogEventWriter(this);
        var resolved = DsnResolver.Resolve(options.Dsn, options.Endpoint);

        _dsnKey = resolved?.Key;
        _endpoint = resolved?.Endpoint;
        _logEndpoint = resolved?.LogEndpoint;
        _environment = options.Environment;
        _release = options.Release;
        _tags = options.Tags;

        if (httpClient is not null)
        {
            _http = httpClient;
            _ownsHttp = false;
        }
        else
        {
            // Without a propagator, .NET doesn't trace these requests. Otherwise a tracing library would
            // turn each report into a span, and reporting that span into another.
            _http = new HttpClient(new SocketsHttpHandler { ActivityHeadersPropagator = null }) { Timeout = TimeSpan.FromSeconds(5) };
            _ownsHttp = true;
        }
    }

    // One failure is often seen several times: captured by the app, logged by the framework,
    // then caught by the middleware. The first report wins.
    // ponytail: a time window rather than once ever, because a cached exception (a faulted
    // Lazy<Task>, a static instance) is thrown again by later, separate failures.
    private const long RepeatWindowMs = 30_000;
    private readonly ConditionalWeakTable<Exception, StrongBox<long>> _seen = new();

    private bool Seen(Exception exception)
    {
        var last = _seen.GetValue(exception, _ => new StrongBox<long>(long.MinValue));
        var now = Environment.TickCount64;
        var previous = Volatile.Read(ref last.Value);
        return (previous != long.MinValue && now - previous < RepeatWindowMs)
            || Interlocked.CompareExchange(ref last.Value, now, previous) != previous;
    }

    /// <summary>Treat the exception as already reported.</summary>
    internal void Ignore(Exception exception) => Seen(exception);

    public void CaptureException(Exception exception, IDictionary<string, object?>? extra = null) =>
        CaptureException(exception, extra, fatal: false);

    /// <summary>Report the exception that is ending the process, and give it a moment to leave.</summary>
    internal void CaptureFatal(Exception exception)
    {
        CaptureException(exception, Unhandled("AppDomain.UnhandledException", "fatal"), fatal: true);
        // Also covers an earlier report of the same exception that is still being sent.
        FlushAsync().Wait(FatalFlush);
    }

    /// <summary>A task failed and nobody awaited it. The process carries on.</summary>
    internal void CaptureUnobserved(AggregateException exception)
    {
        var inner = exception.Flatten().InnerExceptions;
        // .NET's own HTTP/3 client leaves these behind: github.com/dotnet/runtime/issues/80111
        if (inner.All(e => e.GetType().FullName == "System.Net.Quic.QuicException")) return;
        CaptureException(inner.Count == 1 ? inner[0] : exception, Unhandled("TaskScheduler.UnobservedTaskException", "error"));
    }

    private static Dictionary<string, object?> Unhandled(string mechanism, string level) => new()
    {
        ["level"] = level,
        ["tags"] = new Dictionary<string, object?> { ["handled"] = "no", ["mechanism"] = mechanism },
    };

    private void CaptureException(Exception exception, IDictionary<string, object?>? extra, bool fatal)
    {
        if (!Enabled) return;
        if (Seen(exception)) { Diagnostic("duplicate"); return; }
        var type = exception.GetType().Name;
        string message;
        string trace;
        // Both accessors can run user code on custom exception types.
        try { message = exception.Message; } catch { message = type; }
        try { trace = exception.ToString() ?? type; } catch { trace = type; }
        var payload = new Dictionary<string, object?>
        {
            ["message"] = string.IsNullOrEmpty(message) ? type : Truncate(message, 2000),
            ["type"] = type,
            ["stacktrace"] = Truncate(trace, 50000),
        };
        Merge(payload, extra);
        SendError(payload, fatal);
    }

    public void CaptureMessage(string message, IDictionary<string, object?>? extra = null)
    {
        var payload = new Dictionary<string, object?>
        {
            ["message"] = Truncate(message, 2000),
            ["type"] = "Message",
        };
        Merge(payload, extra);
        SendError(payload);
    }

    public void Log(string level, string message, IDictionary<string, object?>? data = null)
    {
        if (_logEndpoint is null) return;
        PostJson(_logEndpoint!, new Dictionary<string, object?>
        {
            ["level"] = level.ToLowerInvariant() switch { "critical" => "error", "warn" => "warning", var other => other },
            ["message"] = Truncate(message, 8192),
            ["environment"] = _environment,
            ["release"] = _release,
            ["tags"] = _tags,
            ["context"] = MergeDict(
                new Dictionary<string, object?>
                {
                    ["dotnet"] = Environment.Version.ToString(),
                    ["sdk"] = "dotnet",
                },
                data),
        });
    }

    public void Debug(string message, IDictionary<string, object?>? data = null) => Log("debug", message, data);
    public void Info(string message, IDictionary<string, object?>? data = null) => Log("info", message, data);
    public void Warning(string message, IDictionary<string, object?>? data = null) => Log("warning", message, data);
    public void Error(string message, IDictionary<string, object?>? data = null) => Log("error", message, data);

    private void SendError(Dictionary<string, object?> payload, bool fatal = false)
    {
        if (_endpoint is null) return;
        var markers = new Dictionary<string, object?>
        {
            ["dotnet"] = Environment.Version.ToString(),
            ["sdk"] = "dotnet",
        };
        var context = MergeDict(
            new Dictionary<string, object?>(markers),
            payload.TryGetValue("context", out var existing) && existing is IDictionary<string, object?> d ? d : null);

        payload.TryAdd("environment", _environment);
        payload.TryAdd("release", _release);
        // one bag over the backend's metadata cap gets the whole event a 400, so drop just that bag
        payload["tags"] = FitBag(MergeTags(_tags, payload.GetValueOrDefault("tags")));
        payload["context"] = FitBag(context) ?? markers;
        if (payload.TryGetValue("user", out var user)) payload["user"] = FitBag(user);

        PostJson(_endpoint!, payload, fatal);
    }

    private void PostJson(string url, object payload, bool fatal = false)
    {
        if (_preparing || _reporting) return;
        if (_pausedUntilTicks.TryGetValue(url, out var until) && DateTime.UtcNow.Ticks < until) { Diagnostic("paused"); return; }
        if (!fatal && _inFlight.GetValueOrDefault(url) >= MaxInFlight) { Diagnostic("busy"); return; }
        string body;
        try
        {
            _preparing = true;
            var prepared = Prepare(payload, url == _logEndpoint);
            if (prepared == null) { Diagnostic("filtered"); return; }
            body = prepared;
        }
        catch
        {
            Diagnostic("preparation_failed");
            return;
        }
        finally
        {
            _preparing = false;
        }

        var id = Interlocked.Increment(ref _nextPendingId);
        if (_inFlight.AddOrUpdate(url, 1, (_, n) => n + 1) > MaxInFlight && !fatal)
        {
            _inFlight.AddOrUpdate(url, 0, (_, n) => n - 1);
            Diagnostic("busy");
            return;
        }
        var task = SendWithRetryAsync(url, body, Guid.NewGuid().ToString("N"));
        _pending[id] = task;
        _ = task.ContinueWith(
            completedTask =>
            {
                _pending.TryRemove(id, out _);
                _inFlight.AddOrUpdate(url, 0, (_, n) => n - 1);
            },
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    private async Task SendWithRetryAsync(string url, string body, string idempotencyKey)
    {
        for (var attempt = 0; attempt <= TransportRetries; attempt++)
        {
            if (_pausedUntilTicks.TryGetValue(url, out var until) && DateTime.UtcNow.Ticks < until)
            {
                Diagnostic("paused");
                return;
            }
            var shouldRetry = true;
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, url);
                req.Headers.TryAddWithoutValidation("Authorization", $"DSN {_dsnKey}");
                req.Headers.TryAddWithoutValidation("Idempotency-Key", idempotencyKey);
                req.Content = new StringContent(body, Encoding.UTF8, "application/json");
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                using var res = await _http.SendAsync(req, timeout.Token).ConfigureAwait(false);
                if (res.IsSuccessStatusCode) { Diagnostic("accepted", (int)res.StatusCode); return; }
                var status = (int) res.StatusCode;
                if (status == 429)
                {
                    Diagnostic("rate_limited", status);
                    var retryAfter = res.Headers.RetryAfter;
                    var wait = retryAfter?.Delta
                        ?? (retryAfter?.Date is { } at ? at - DateTimeOffset.UtcNow : (TimeSpan?)null)
                        ?? TimeSpan.FromMinutes(1);
                    if (wait > TimeSpan.FromHours(1) &&
                        res.Headers.TryGetValues("X-ErrTap-Intake-Reason", out var reasons) &&
                        reasons.Any(reason => reason is "monthly_quota" or "priority_reserve"))
                        wait = TimeSpan.FromHours(1);
                    var now = DateTime.UtcNow;
                    var resumeAt = now.Ticks + Math.Clamp(wait.Ticks, 0, DateTime.MaxValue.Ticks - now.Ticks);
                    _pausedUntilTicks.AddOrUpdate(url, resumeAt, (_, previous) => Math.Max(resumeAt, previous));
                    return;
                }
                // other 4xx (bad DSN, too large) fail identically on retry
                shouldRetry = status == 408 || status >= 500;
            }
            catch
            {
                // Transient transport failures are retried below. Telemetry never
                // throws into the host application.
            }

            if (!shouldRetry || attempt >= TransportRetries)
            {
                Diagnostic(shouldRetry ? "unavailable" : "rejected");
                return;
            }
            await Task.Delay(200 * (attempt + 1)).ConfigureAwait(false);
        }
    }

    internal void Track(Task task)
    {
        var id = Interlocked.Increment(ref _nextPendingId);
        _pending[id] = task;
        _ = task.ContinueWith(_ => _pending.TryRemove(id, out Task? _), CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
    }

    /// <summary>Wait for all telemetry already queued by this client.</summary>
    public async Task FlushAsync()
    {
        while (!_pending.IsEmpty)
        {
            var snapshot = _pending.Values.ToArray();
            if (snapshot.Length == 0) return;
            await Task.WhenAll(snapshot).ConfigureAwait(false);
        }
    }

    private static void Merge(Dictionary<string, object?> target, IDictionary<string, object?>? extra)
    {
        if (extra is null) return;
        foreach (var (k, v) in extra)
            target[k] = v;
    }

    private static Dictionary<string, object?> MergeDict(
        Dictionary<string, object?> a,
        IDictionary<string, object?>? b)
    {
        if (b is null) return a;
        foreach (var (k, v) in b)
            a[k] = v;
        return a;
    }

    /// <summary>
    /// Configured tags plus per-event tags, per-event winning on the same key. Builds a fresh
    /// dictionary so one event's tags never leak into the configured set or later events.
    /// Any dictionary shape merges (<c>Dictionary&lt;string, string&gt;</c> included); a non-dictionary
    /// value, such as an anonymous object, can't be merged and is sent as the caller gave it.
    /// </summary>
    private static object? MergeTags(IDictionary<string, object?>? configured, object? eventTags)
    {
        if (eventTags is not null and not System.Collections.IDictionary) return eventTags;
        if (configured is null && eventTags is null) return null;
        var merged = configured is null ? new Dictionary<string, object?>() : new Dictionary<string, object?>(configured);
        if (eventTags is System.Collections.IDictionary d)
            foreach (System.Collections.DictionaryEntry e in d)
                if (e.Key?.ToString() is { } key) merged[key] = e.Value;
        return merged;
    }

    // MAX_INGEST_METADATA_BYTES in backend/src/ingestion/limits.ts: UTF-8 bytes of the JSON, per bag
    private const int MetadataMaxBytes = 32 * 1024;

    /// <summary>The bag, or null when its JSON would exceed the backend's metadata cap.</summary>
    private static object? FitBag(object? bag)
    {
        if (bag is null) return null;
        try
        {
            return System.Text.Encoding.UTF8.GetByteCount(JsonSerializer.Serialize(bag, JsonOpts)) <= MetadataMaxBytes ? bag : null;
        }
        catch
        {
            return null; // unserializable: PostJson would drop the whole event anyway
        }
    }

    private static string Truncate(string s, int max) =>
        s.Length <= max ? s : s[..max];

    public void Dispose()
    {
        try
        {
            FlushAsync().GetAwaiter().GetResult();
        }
        catch
        {
            // telemetry shutdown must not break host shutdown
        }
        if (_ownsHttp) _http.Dispose();
    }
}

/// <summary>Static facade matching the JS / Laravel SDK surface.</summary>
public static class ErrTap
{
    private static ErrTapClient? _client;

    // Registered once, for whichever client is current, so repeated setup never reports twice.
    static ErrTap()
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
        {
            if (_client is not { CaptureUnhandled: true } client || e.ExceptionObject is not Exception exception) return;
            try { client.CaptureFatal(exception); }
            catch { /* the process is already ending with its own error */ }
        };
        TaskScheduler.UnobservedTaskException += (_, e) =>
        {
            if (_client is not { CaptureUnhandled: true } client) return;
            try { client.CaptureUnobserved(e.Exception); }
            catch { /* never throw on the finalizer thread */ }
        };
    }

    /// <summary>The client in use, or null before <see cref="Init"/> or <c>AddErrTap</c>.</summary>
    public static ErrTapClient? Client => _client;

    public static void Init(ErrTapOptions options) => UseClient(new ErrTapClient(options));

    /// <summary>Use an existing client instance (preferred with DI via <c>AddErrTap</c>).</summary>
    public static void UseClient(ErrTapClient client) => _client = client;

    public static void CaptureException(Exception exception, IDictionary<string, object?>? extra = null) =>
        _client?.CaptureException(exception, extra);

    public static void CaptureMessage(string message, IDictionary<string, object?>? extra = null) =>
        _client?.CaptureMessage(message, extra);

    public static void Debug(string message, IDictionary<string, object?>? data = null) =>
        _client?.Debug(message, data);

    public static void Info(string message, IDictionary<string, object?>? data = null) =>
        _client?.Info(message, data);

    public static void Warning(string message, IDictionary<string, object?>? data = null) =>
        _client?.Warning(message, data);

    public static void Error(string message, IDictionary<string, object?>? data = null) =>
        _client?.Error(message, data);

    public static Task FlushAsync() => _client?.FlushAsync() ?? Task.CompletedTask;
}

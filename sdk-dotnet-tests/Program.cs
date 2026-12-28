using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using System.Net.Sockets;
using System.Net;
using System.Text.Json;
using ErrTap;

if (args is ["child", var scenario, var dsn])
{
    await HostTests.Child(scenario, dsn);
    return;
}

await RetriesTransientResponsesAndFlushes();
await DoesNotRetryClientErrors();
await SerializationFailuresStayInsideTheSdk();
await PausesAfterRateLimit();
await QuotaAndProviderWindows();
await CapsSendsInFlight();
await LogRateLimitDoesNotPauseErrors();
await EventTagsMergeWithConfiguredTags();
await OversizedMetadataIsDroppedNotTheEvent();
await DiagnosticsAndSpans();
await PreservesOriginalException();
await HandlesTelemetryEdgeCases();
await DrainsOnDisposal();
await SuppressesRepeatsAndStillSendsACrash();
await HostTests.Run();

static async Task HandlesTelemetryEdgeCases()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var client = new ErrTapClient(new ErrTapOptions { Dsn = "https://et_example@example.test/1", Endpoint = "" }, http);
    client.CaptureMessage("control");
    try { throw new InvalidOperationException("caught"); }
    catch (Exception ex) {
        client.Log("critical", "log", new Dictionary<string, object?> { ["error"] = ex, ["value"] = double.NaN });
    }
    client.Log("warn", "notice");
    var context = new DefaultHttpContext { RequestAborted = new CancellationToken(true) };
    var middleware = new ErrTapMiddleware(c => Task.FromCanceled(c.RequestAborted), client);
    try { await middleware.InvokeAsync(context); throw new Exception("suppressed cancellation"); }
    catch (OperationCanceledException) { }
    await client.FlushAsync();
    Assert(handler.Bodies.Count == 3, "missing event or unexpected disconnect report");
    using var log = JsonDocument.Parse(handler.Bodies[1]);
    var data = log.RootElement.GetProperty("context");
    Assert(data.GetProperty("error").GetString()!.Contains("caught") && data.GetProperty("value").GetString() == "NaN", "log context");
    Assert(log.RootElement.GetProperty("level").GetString() == "error" && handler.Bodies[2].Contains("warning"), "level aliases");
}

static async Task PreservesOriginalException()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var disabled = new ErrTapClient(new ErrTapOptions());
    using var enabled = NewClient(http);
    foreach (var client in new[] { disabled, enabled })
    {
        var original = new BrokenFormatting();
        var middleware = new ErrTapMiddleware(_ => throw original, client);
        try { await middleware.InvokeAsync(new DefaultHttpContext()); }
        catch (Exception ex) when (ReferenceEquals(ex, original)) { continue; }
        throw new Exception("middleware swallowed application exception");
    }
    await enabled.FlushAsync();
    using var payload = JsonDocument.Parse(handler.Bodies.Single());
    Assert(payload.RootElement.GetProperty("message").GetString() == nameof(BrokenFormatting), "safe fallback");
}

static async Task DrainsOnDisposal()
{
    using var server = new TcpListener(IPAddress.Loopback, 0);
    server.Start();
    var accepted = false;
    var host = new ServiceCollection().AddErrTap(o =>
    {
        o.Dsn = $"http://et_test@127.0.0.1:{((IPEndPoint)server.LocalEndpoint).Port}/1";
        o.OnDiagnostic = (result, _) => accepted = result == "accepted";
    }).BuildServiceProvider();
    host.GetRequiredService<ErrTapClient>();
    ErrTap.ErrTap.CaptureMessage("shutdown");
    using var connection = await server.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(5));
    var stream = connection.GetStream();
    await stream.ReadAsync(new byte[4096]).AsTask().WaitAsync(TimeSpan.FromSeconds(5));
    var respond = Task.Run(async () =>
    {
        await Task.Delay(150);
        await stream.WriteAsync("HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"u8.ToArray());
    });
    host.Dispose();
    Assert(accepted, "disposal must wait for outstanding request");
    await respond;
}

Console.WriteLine("ErrTap .NET transport tests passed");

static async Task RetriesTransientResponsesAndFlushes()
{
    var handler = new RecordingHandler(attempt =>
        new HttpResponseMessage(attempt == 1 ? HttpStatusCode.InternalServerError : HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    client.CaptureMessage("retry me");
    await client.FlushAsync();

    Assert(handler.Attempts == 2, "a 500 response should be retried once before a 202 succeeds");
    Assert(handler.Authorization == "DSN et_test", "the DSN authorization header should be sent");
    Assert(handler.IdempotencyKeys.Count == 2, "every retry should send an idempotency key");
    Assert(
        handler.IdempotencyKeys[0] == handler.IdempotencyKeys[1],
        "transport retries should reuse one idempotency key");
    using var payload = JsonDocument.Parse(handler.Bodies[0]);
    Assert(payload.RootElement.GetProperty("message").GetString() == "retry me", "the payload should remain valid JSON");
}

static async Task DoesNotRetryClientErrors()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.BadRequest));
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    client.CaptureMessage("bad request");
    await client.FlushAsync();

    Assert(handler.Attempts == 1, "a routine 4xx response must not be retried");
}

static async Task SerializationFailuresStayInsideTheSdk()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var client = NewClient(http);
    var circular = new Dictionary<string, object?>();
    circular["self"] = circular;

    client.CaptureMessage("circular", circular);
    await client.FlushAsync();

    Assert(handler.Attempts == 0, "an unserializable payload must not reach transport or throw into the host");
}

static async Task PausesAfterRateLimit()
{
    var handler = new RecordingHandler(_ =>
    {
        var res = new HttpResponseMessage((HttpStatusCode)429);
        res.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromSeconds(30));
        return res;
    });
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    client.CaptureMessage("over quota");
    await client.FlushAsync();
    client.CaptureMessage("still inside the Retry-After window");
    await client.FlushAsync();

    Assert(handler.Attempts == 1, "a 429 must not be retried, and later sends to that endpoint wait out Retry-After");
}

static async Task QuotaAndProviderWindows()
{
    foreach (var reason in new[] { "monthly_quota", "priority_reserve", "rate_limit" })
    {
        var handler = new RecordingHandler(_ =>
        {
            var res = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            res.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromHours(2));
            res.Headers.Add("X-ErrTap-Intake-Reason", reason);
            return res;
        });
        using var http = new HttpClient(handler);
        using var client = NewClient(http);
        client.CaptureMessage("limited");
        await client.FlushAsync();
        var field = typeof(ErrTapClient).GetField("_pausedUntilTicks", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
        var pauses = (IDictionary<string, long>)field.GetValue(client)!;
        var wait = new DateTime(pauses.Values.Single(), DateTimeKind.Utc) - DateTime.UtcNow;
        var expected = TimeSpan.FromHours(reason == "rate_limit" ? 2 : 1);
        Assert(Math.Abs((wait - expected).TotalSeconds) < 2, $"wrong window for {reason}");
    }
}

static async Task CapsSendsInFlight()
{
    var gate = new TaskCompletionSource();
    var handler = new GatedHandler(gate.Task);
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    for (var i = 0; i < 150; i++) client.CaptureMessage($"storm {i}");
    await Task.Delay(200);
    var started = handler.Started;
    gate.SetResult();
    await client.FlushAsync();

    Assert(started == 100, $"an error storm must not open unbounded requests (started {started})");
}

static async Task LogRateLimitDoesNotPauseErrors()
{
    var handler = new RecordingHandler(_ =>
    {
        var res = new HttpResponseMessage((HttpStatusCode)429);
        res.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromSeconds(60));
        return res;
    });
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    client.Info("chatty log hits a 429");
    await client.FlushAsync();
    client.CaptureMessage("an error must still be sent");
    await client.FlushAsync();

    Assert(handler.Attempts == 2, "a 429 on the log endpoint must not pause error delivery");
}

static async Task EventTagsMergeWithConfiguredTags()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var client = new ErrTapClient(
        new ErrTapOptions
        {
            Dsn = "et_test",
            Endpoint = "https://example.invalid/ingest/error",
            Tags = new Dictionary<string, object?> { ["team"] = "payments", ["region"] = "eu" },
        },
        http);

    // what ErrTapMiddleware sends: its own tags on every captured request exception
    client.CaptureException(new InvalidOperationException("boom"), new Dictionary<string, object?>
    {
        ["tags"] = new Dictionary<string, object?> { ["method"] = "GET", ["region"] = "us" },
    });
    client.CaptureMessage("no event tags");
    await client.FlushAsync();

    var first = JsonDocument.Parse(handler.Bodies[0]).RootElement.GetProperty("tags");
    Assert(first.GetProperty("team").GetString() == "payments", "configured tags must survive per-event tags");
    Assert(first.GetProperty("method").GetString() == "GET", "per-event tags must be sent");
    Assert(first.GetProperty("region").GetString() == "us", "a per-event tag overrides a configured tag with the same key");
    var second = JsonDocument.Parse(handler.Bodies[1]).RootElement.GetProperty("tags");
    Assert(!second.TryGetProperty("method", out _), "one event's tags must not leak into later events");
    Assert(second.GetProperty("region").GetString() == "eu", "configured tags must stay unchanged after a capture");

    // callers commonly pass string-typed dictionaries; they must merge, not be dropped
    client.CaptureMessage("typed tags", new Dictionary<string, object?>
    {
        ["tags"] = new Dictionary<string, string> { ["tenant"] = "acme" },
    });
    await client.FlushAsync();
    var third = JsonDocument.Parse(handler.Bodies[2]).RootElement.GetProperty("tags");
    Assert(third.GetProperty("tenant").GetString() == "acme", "Dictionary<string, string> tags must be sent");
    Assert(third.GetProperty("team").GetString() == "payments", "configured tags must merge with typed tags");
}

static async Task OversizedMetadataIsDroppedNotTheEvent()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    using var client = NewClient(http);

    // 12,000 CJK characters are 36,000 UTF-8 bytes: over the backend's 32KB per-bag cap
    client.CaptureMessage("big context", new Dictionary<string, object?>
    {
        ["context"] = new Dictionary<string, object?> { ["notes"] = new string('中', 12_000) },
        ["tags"] = new Dictionary<string, object?> { ["route"] = "/checkout" },
    });
    await client.FlushAsync();

    var body = JsonDocument.Parse(handler.Bodies[0]).RootElement;
    Assert(body.GetProperty("message").GetString() == "big context", "the event must still be sent");
    var context = body.GetProperty("context");
    Assert(!context.TryGetProperty("notes", out _), "an over-cap context must be dropped");
    Assert(context.GetProperty("sdk").GetString() == "dotnet", "SDK markers remain when the caller context is dropped");
    Assert(body.GetProperty("tags").GetProperty("route").GetString() == "/checkout", "bags under the cap are untouched");
}

static async Task DiagnosticsAndSpans()
{
    var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var http = new HttpClient(handler);
    var outcomes = new List<string>();
    using var client = new ErrTapClient(new ErrTapOptions
    {
        Dsn = "https://et_key@example.invalid/1",
        ScrubSensitive = true,
        GetContext = () => new Dictionary<string, object?> { ["requestId"] = "req-id", ["user"] = new { id = 5 } },
        BeforeSend = (data, kind) => {
            data["context"]!["sdkVersion"] = "fake";
            data["context"]!["apiKey"] = "private";
            return data["message"]?.GetValue<string>() != "drop";
        },
        OnDiagnostic = (outcome, _) => outcomes.Add(outcome),
    }, http);
    using var activity = new System.Diagnostics.Activity("checkout").Start();
    client.CaptureMessage("drop");
    client.Info("event", new Dictionary<string, object?> { ["authorization"] = "private" });
    client.RecordSpan("db.query", "products", TimeSpan.FromMilliseconds(13));
    client.CaptureMessage("boom");
    await client.FlushAsync();
    var hook = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.Accepted));
    using var hookHttp = new HttpClient(hook);
    using var broken = new ErrTapClient(new ErrTapOptions
    {
        Dsn = "https://et_key@example.invalid/1",
        GetContext = () => throw new InvalidOperationException("no request scope"),
    }, hookHttp);
    broken.CaptureMessage("original");
    await broken.FlushAsync();
    Assert(hook.Attempts == 1 && hook.Bodies[0].Contains("original"), "a throwing GetContext keeps the report");
    using var unsafeFilter = new ErrTapClient(new ErrTapOptions
    {
        Dsn = "https://et_key@example.invalid/1",
        BeforeSend = (_, _) => throw new InvalidOperationException("privacy filter failed"),
    }, hookHttp);
    unsafeFilter.CaptureMessage("must drop");
    await unsafeFilter.FlushAsync();
    Assert(hook.Attempts == 1, "a throwing privacy hook must suppress the event");
    Assert(outcomes.Contains("filtered") && handler.Attempts == 3, "filtered events are never sent");
    var log = JsonDocument.Parse(handler.Bodies[0]).RootElement;
    var ctx = log.GetProperty("context");
    Assert(ctx.GetProperty("sdkVersion").GetString() == "0.5.0", "version protected");
    Assert(ctx.GetProperty("apiKey").GetString() == "[redacted]", "scrubs additions by BeforeSend");
    Assert(ctx.GetProperty("authorization").GetString() == "[redacted]" && !log.TryGetProperty("user", out _), "scrubs log");
    var span = JsonDocument.Parse(handler.Bodies[1]).RootElement.GetProperty("context");
    Assert(span.GetProperty("traceId").GetString() == activity.TraceId.ToString(), "activity trace");
    Assert(span.GetProperty("durationMs").GetDouble() == 13, "span duration");
    var error = JsonDocument.Parse(handler.Bodies[2]).RootElement;
    Assert(error.GetProperty("user").GetProperty("id").GetInt32() == 5, "error user");
    Assert(await client.CheckInAsync("https://example.invalid/ingest/heartbeat/test", "start", "run1"), "heartbeat sent");
    Assert(handler.Authorization == null, "heartbeat uses URL token alone");
}

static async Task SuppressesRepeatsAndStillSendsACrash()
{
    var release = new TaskCompletionSource();
    var handler = new GatedHandler(release.Task);
    using var http = new HttpClient(handler);
    using var client = NewClient(http);
    try
    {
        var same = new InvalidOperationException("same");
        client.CaptureException(same);
        client.CaptureException(same);
        Assert(handler.Started == 1, "one exception object is one report");
        client.CaptureException(new InvalidOperationException("same"));
        Assert(handler.Started == 2, "an equal but separate failure is still reported");
        for (var i = 0; i < 200; i++) client.CaptureMessage("storm");
        var crash = Task.Run(() => client.CaptureFatal(new Exception("crash")));
        await crash; // gives up after two seconds even though nothing can be delivered
        Assert(handler.Started == 101, $"a crash is sent even when the queue is full (started {handler.Started})");
    }
    finally
    {
        release.SetResult(); // disposal waits for these sends, so a failed assertion would hang
    }
    await client.FlushAsync();
}

static ErrTapClient NewClient(HttpClient http) => new(
    new ErrTapOptions
    {
        Dsn = "et_test",
        Endpoint = "https://example.invalid/ingest/error",
    },
    http);

static void Assert(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

sealed class RecordingHandler(Func<int, HttpResponseMessage> response) : HttpMessageHandler
{
    public int Attempts { get; private set; }
    public string? Authorization { get; private set; }
    public List<string> Bodies { get; } = [];
    public List<string?> IdempotencyKeys { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request,
        CancellationToken cancellationToken)
    {
        Attempts++;
        Authorization = request.Headers.Authorization?.ToString();
        IdempotencyKeys.Add(request.Headers.TryGetValues("Idempotency-Key", out var values) ? values.SingleOrDefault() : null);
        Bodies.Add(await request.Content!.ReadAsStringAsync(cancellationToken));
        return response(Attempts);
    }
}

sealed class GatedHandler(Task gate) : HttpMessageHandler
{
    private int _started;
    public int Started => Volatile.Read(ref _started);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _started);
        await gate.ConfigureAwait(false);
        return new HttpResponseMessage(HttpStatusCode.Accepted);
    }
}

sealed class BrokenFormatting : Exception
{
    public override string Message => throw new FormatException();
    public override string ToString() => throw new FormatException();
}

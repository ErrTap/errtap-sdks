using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

/// <summary>Stands in for the ErrTap API and keeps what it receives.</summary>
internal sealed class Collector(WebApplication app) : IAsyncDisposable
{
    private readonly ConcurrentQueue<(string Kind, JsonElement Body)> _received = new();
    public string Dsn => app.Urls.Single().Replace("://", "://et_test@") + "/1";
    public List<JsonElement> Errors => [.. _received.Where(r => r.Kind == "error").Select(r => r.Body)];
    public List<JsonElement> Logs => [.. _received.Where(r => r.Kind == "log").Select(r => r.Body)];
    public List<JsonElement> Heartbeats => [.. _received.Where(r => r.Kind == "heartbeat").Select(r => r.Body)];
    public string HeartbeatUrl => app.Urls.Single() + "/ingest/heartbeat/test";
    public void Clear() => _received.Clear();

    public static async Task<Collector> Start()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        var app = builder.Build();
        var collector = new Collector(app);
        app.MapPost("/ingest/{kind}", (string kind, JsonElement body) => { collector._received.Enqueue((kind, body)); return Results.Accepted(); });
        app.MapPost("/ingest/heartbeat/{token}", (string token, JsonElement body) => { collector._received.Enqueue(("heartbeat", body)); return Results.Ok(); });
        await app.StartAsync();
        return collector;
    }

    public ValueTask DisposeAsync() => app.DisposeAsync();
}

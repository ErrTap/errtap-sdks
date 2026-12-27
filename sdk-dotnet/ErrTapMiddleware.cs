using System.Diagnostics;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Http;

namespace ErrTap;

/// <summary>
/// Catches unhandled exceptions, reports them to ErrTap, then rethrows so ASP.NET Core
/// can continue its normal error pipeline.
/// </summary>
public sealed class ErrTapMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ErrTapClient _client;

    public ErrTapMiddleware(RequestDelegate next, ErrTapClient client)
    {
        _next = next;
        _client = client;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var start = Stopwatch.GetTimestamp();
        var failed = false;
        var disconnected = false;
        try
        {
            await _next(context).ConfigureAwait(false);
        }
        catch (Exception ex) when (context.RequestAborted.IsCancellationRequested &&
            ex is OperationCanceledException or IOException)
        {
            disconnected = true;
            throw;
        }
        catch (Exception ex)
        {
            failed = true;
            try
            {
                _client.CaptureException(ex, new Dictionary<string, object?>
                {
                    ["url"] = context.Request.Path.ToString(),
                    ["context"] = new Dictionary<string, object?> { ["requestId"] = context.TraceIdentifier },
                    ["tags"] = new Dictionary<string, object?>
                    {
                        ["method"] = context.Request.Method,
                        ["status"] = 500,
                    },
                });
            }
            catch { /* Reporting must never replace the application's exception. */ }
            throw;
        }
        finally
        {
            try
            {
                if (_client.TraceHttp)
                {
                    var status = disconnected ? 499 : failed ? 500 : context.Response.StatusCode;
                    var route = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "(unmatched)";
                    _client.RecordSpan("http.server", $"{context.Request.Method} {route}", Stopwatch.GetElapsedTime(start),
                        status >= 400, status, context.TraceIdentifier);
                }
            }
            catch { /* Reporting must never replace the application's exception. */ }
        }
    }
}

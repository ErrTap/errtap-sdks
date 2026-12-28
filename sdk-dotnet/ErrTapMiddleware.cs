using System.Diagnostics;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Http;

namespace ErrTap;

/// <summary>
/// Reports exceptions that escape the pipeline, then rethrows them so ASP.NET Core can continue
/// its normal error handling. Also reports the ones an inner exception handler answered with a 5xx.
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
        var request = ErrTapRequest.Begin(context);
        try
        {
            await _next(context).ConfigureAwait(false);
            if (context.Response.StatusCode >= 500 &&
                context.Features.Get<IExceptionHandlerFeature>()?.Error is { } handled && !request.Disconnected(handled))
                Report(context, handled, context.Response.StatusCode);
        }
        catch (Exception ex) when (request.Disconnected(ex))
        {
            disconnected = true;
            _client.Ignore(ex); // the server may still log it
            throw;
        }
        catch (Exception ex)
        {
            failed = true;
            Report(context, ex, 500);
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
            request.End();
        }
    }

    // The request's path, ID and user are added by the client.
    private void Report(HttpContext context, Exception exception, int status)
    {
        try
        {
            _client.CaptureException(exception, new Dictionary<string, object?>
            {
                ["tags"] = new Dictionary<string, object?>
                {
                    ["method"] = context.Request.Method,
                    ["status"] = status,
                    ["handled"] = "no",
                    ["mechanism"] = "aspnetcore",
                },
            });
        }
        catch { /* Reporting must never replace the application's exception. */ }
    }
}

using System.Security.Claims;
using Microsoft.AspNetCore.Http;

namespace ErrTap;

/// <summary>
/// The request being served, so anything reported while it runs carries its path, ID and user.
/// ASP.NET Core reuses HttpContext objects. End() drops the reference, or work that outlives
/// the request would report the details of somebody else's.
/// </summary>
internal sealed class ErrTapRequest
{
    private static readonly AsyncLocal<ErrTapRequest?> Slot = new();
    private volatile HttpContext? _context;

    public static ErrTapRequest? Current => Slot.Value is { _context: not null } request ? request : null;

    // An error page runs with its own path, so keep the one the visitor asked for.
    public string Path { get; }

    private ErrTapRequest(HttpContext context)
    {
        _context = context;
        Path = context.Request.Path.ToString();
    }

    public static ErrTapRequest Begin(HttpContext context) => Slot.Value = new ErrTapRequest(context);
    public void End() => _context = null;

    public string? Id => _context?.TraceIdentifier;

    public string? UserId
    {
        get
        {
            var user = _context?.User;
            if (user?.Identity?.IsAuthenticated != true) return null;
            var id = user.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? user.FindFirst("sub")?.Value;
            // Some identity providers use the email address as the ID. Sending that is the app's choice.
            return string.IsNullOrWhiteSpace(id) || id.Contains('@') ? null : id;
        }
    }

    /// <summary>The visitor went away. That is not a failure of the application.</summary>
    public bool Disconnected(Exception exception) =>
        exception is OperationCanceledException or IOException && _context?.RequestAborted.IsCancellationRequested == true;
}

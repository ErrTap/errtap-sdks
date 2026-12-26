using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

using Microsoft.Extensions.Hosting;

namespace ErrTap;

// Resolve the client even in hosts that use only the static facade.
internal sealed class ErrTapLifetime(ErrTapClient client) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    public Task StopAsync(CancellationToken cancellationToken) => client.FlushAsync();
}

public static class ErrTapServiceExtensions
{
    /// <summary>Register ErrTap as a singleton and wire the static facade.</summary>
    public static IServiceCollection AddErrTap(this IServiceCollection services, Action<ErrTapOptions> configure)
    {
        var options = new ErrTapOptions();
        configure(options);
        var client = new ErrTapClient(options);
        ErrTap.UseClient(client);
        // Resolve through a factory so DI owns disposal and drains outstanding requests.
        services.AddSingleton<ErrTapClient>(_ => client);
        services.AddHostedService<ErrTapLifetime>();
        services.AddSingleton(options);
        return services;
    }

    /// <summary>Report unhandled exceptions. Place early in the pipeline (after exception handlers if you use them).</summary>
    public static IApplicationBuilder UseErrTap(this IApplicationBuilder app) =>
        app.UseMiddleware<ErrTapMiddleware>();
}

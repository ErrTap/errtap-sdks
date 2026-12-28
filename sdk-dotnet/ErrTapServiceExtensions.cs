using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ErrTap;

// Resolve the client even in hosts that use only the static facade.
internal sealed class ErrTapLifetime(ErrTapClient client) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    public Task StopAsync(CancellationToken cancellationToken) => client.FlushAsync();
}

public static class ErrTapServiceExtensions
{
    /// <summary>Register ErrTap as a singleton, wire the static facade and report <c>ILogger</c> errors.</summary>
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
        services.AddSingleton<ILoggerProvider>(new ErrTapLoggerProvider(client, options.MinimumLogLevel));
        return services;
    }

    /// <summary>Report unhandled exceptions and add request details to everything reported meanwhile. Place early in the pipeline.</summary>
    public static IApplicationBuilder UseErrTap(this IApplicationBuilder app) =>
        app.UseMiddleware<ErrTapMiddleware>();
}

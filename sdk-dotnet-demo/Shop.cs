using Grpc.Core;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Quartz;

namespace ErrTap.Demo;

public sealed class Order
{
    public int Id { get; set; }
    public string Item { get; set; } = "";
    public decimal Total { get; set; }
}

public sealed class ShopContext(DbContextOptions<ShopContext> options) : DbContext(options)
{
    public DbSet<Order> Orders => Set<Order>();
}

/// <summary>ErrTap.AspNetCore.Grpc: gRPC hides this exception from the rest of the app.</summary>
public sealed class StockService : Stock.StockBase
{
    public override Task<ReserveReply> Reserve(ReserveRequest request, ServerCallContext context) =>
        throw new InvalidOperationException("Warehouse has no stock left to reserve");
}

/// <summary>ErrTap.Hangfire</summary>
public static class HangfireJobs
{
    [AutomaticRetry(Attempts = 0)]
    public static void SendInvoice(int orderId) => throw new TimeoutException("Mail server did not answer");

    public static void CleanUpCarts() => Thread.Sleep(200);
}

/// <summary>ErrTap.Quartz</summary>
public sealed class ReportJob : IJob
{
    public async ValueTask Execute(IJobExecutionContext context, CancellationToken cancellationToken)
    {
        await Task.Delay(200, cancellationToken);
        if (context.MergedJobDataMap.ContainsKey("fail")) throw new InvalidDataException("Sales report has a missing column");
    }
}

/// <summary>What the page shows: every event the SDK prepared, and what the server answered.</summary>
public static class Feed
{
    private static readonly Queue<object> Items = new();
    private static int _id;

    public static void Add(string kind, string? text, string? detail = null)
    {
        lock (Items)
        {
            Items.Enqueue(new { id = ++_id, at = DateTime.Now.ToString("HH:mm:ss"), kind, text, detail });
            if (Items.Count > 60) Items.Dequeue();
        }
    }

    public static object[] Latest() { lock (Items) return [.. Items.Reverse()]; }
}

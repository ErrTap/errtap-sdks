using System.Text.Json;

static class Check
{
    public static void That(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    public static JsonElement One(List<JsonElement> items, string label)
    {
        That(items.Count == 1, $"{label}: expected one, got {items.Count}: {string.Join(" | ", items)}");
        return items[0];
    }

    /// <summary>Wait for work on other threads, then a little longer in case something is sent twice.</summary>
    public static async Task Until(Func<bool> done, string label)
    {
        for (var i = 0; i < 200 && !done(); i++) await Task.Delay(50);
        That(done(), label + ": timed out");
        await Task.Delay(200);
        await ErrTap.ErrTap.FlushAsync();
    }

    public static string? Text(this JsonElement e, params string[] path)
    {
        foreach (var name in path) if (!e.TryGetProperty(name, out e)) return null;
        return e.ToString();
    }
}

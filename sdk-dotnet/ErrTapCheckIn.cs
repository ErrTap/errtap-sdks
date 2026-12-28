using System.Diagnostics;

namespace ErrTap;

/// <summary>
/// One run of a scheduled job, reported to a cron monitor. Never blocks or throws into the job.
/// Create it with <see cref="ErrTapClient.BeginCheckIn"/>.
/// </summary>
public sealed class ErrTapCheckIn
{
    private readonly ErrTapClient _client;
    private readonly string _url;
    private readonly string _runId = Guid.NewGuid().ToString("N");
    private readonly long _start = Stopwatch.GetTimestamp();
    private readonly Task _started;
    private int _finished;

    internal ErrTapCheckIn(ErrTapClient client, string url)
    {
        _client = client;
        _url = url;
        _started = client.CheckInAsync(url, "start", _runId);
    }

    /// <summary>Report the end of the run. An exception makes it a failure. Only the first call counts.</summary>
    public void Finish(Exception? error = null)
    {
        if (Interlocked.Exchange(ref _finished, 1) == 1) return;
        var elapsed = (int)Stopwatch.GetElapsedTime(_start).TotalMilliseconds;
        _client.Track(FinishAsync(elapsed, error?.GetType().Name));
    }

    private async Task FinishAsync(int elapsedMs, string? error)
    {
        await _started.ConfigureAwait(false); // a fast job must not finish before it starts
        await _client.CheckInAsync(_url, error == null ? "success" : "failure", _runId, elapsedMs, error).ConfigureAwait(false);
    }
}

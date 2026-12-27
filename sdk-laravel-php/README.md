# errtap/laravel

Laravel SDK for [ErrTap](https://www.errtap.com). Reports exceptions and structured logs, flags slow queries and N+1 queries, and sends queue diagnostics (job lifecycles, queue depth and unique-lock scans) to the project's **Queues** page. Requires PHP 8.1+ with the `curl` and `mbstring` extensions.

- Package: [`errtap/laravel` v0.6.0](https://packagist.org/packages/errtap/laravel#v0.6.0)
- Docs: [docs.errtap.com/platforms/laravel](https://docs.errtap.com/platforms/laravel)

## Install

```bash
composer require errtap/laravel:0.6.0
```

**Protect sensitive data.** In 0.4.1 and later, set `ERRTAP_SCRUB_SENSITIVE=true` to redact a sensitive field even when its value is an array, such as a list of authorization headers or cookies. In 0.4.0 those values can remain visible. Upgrade, refresh cached configuration and restart long-running workers. Keep raw credentials out of event messages and SQL.

With scrubbing enabled, 0.4.2 and later check both the input and the accepted output of `beforeSend`. On earlier versions, the callback can add sensitive values after scrubbing. Avoid adding credentials in callbacks. Returning `null` or throwing from a callback drops the event.

The service provider is auto-discovered. Add your DSN to `.env`:

```dotenv
ERRTAP_DSN=https://et_<key>@<host>/<project>
ERRTAP_SCRUB_SENSITIVE=true
ERRTAP_INCLUDE_EXCEPTION_MESSAGES=false
ERRTAP_RELEASE=1.4.3   # optional, used for release health and regression detection
```

Copy the DSN from **Project settings → Client keys**.

## Quick start

The provider initializes the client but doesn't hook the exception handler for you. Add one line.

**Laravel 11 and later**, in `bootstrap/app.php`:

```php
use Illuminate\Foundation\Configuration\Exceptions;

->withExceptions(function (Exceptions $exceptions) {
    $exceptions->reportable(fn (Throwable $e) => \ErrTap\ErrTap::captureException($e));
})
```

**Laravel 10 and earlier**, in `App\Exceptions\Handler::register()`:

```php
$this->reportable(fn (Throwable $e) => \ErrTap\ErrTap::captureException($e));
```

## Where this happened

From v0.5.0, `captureException` starts with the exception file and line, followed by callers. The stack omits argument values. The service provider supplies the matched method, route template and controller action for HTTP requests, and associates failed queue jobs with their exception, even with queue monitoring disabled. No additional reporting hook is needed if your existing handler already calls `captureException`.

Set `ERRTAP_REPOSITORY=owner/repository` and `ERRTAP_RELEASE` to a full commit SHA for GitHub links. Use `ERRTAP_SOURCE_PREFIX` for a repository subdirectory. Refresh cached configuration and restart workers after changes. If you replace the default context callback, call `ErrTap::routeContext(request())` inside your HTTP callback to keep the route fields. A custom filter must preserve the corresponding context keys.

## Why this happened

From v0.6.0, `captureException` checks up to eight linked exceptions. Pass the original exception to the SDK. An existing `captureException` hook is enough. A call to `captureMessage` with the exception text loses the exception chain and may leak private data.

| Failure | `context.errtapCause` | What the issue shows |
| --- | --- | --- |
| HTTP client receives 429 | `http_429` | HTTP 429 · Too many requests |
| Duplicate database key | `duplicate_key` | A write conflicted with an existing unique key. |
| Twirp returns `not_found` | `rpc_not_found` | The remote service could not find the requested resource. |
| External process exits with 17 | `process_exit_17` | The external process exited with status 17. |

### Check a cause locally

Run this PHP snippet from the root of a Laravel app with the SDK installed. It creates a response in memory and prints `http_429`. It needs no DSN and sends no requests.

```php
<?php
require 'vendor/autoload.php';

$response = new \Illuminate\Http\Client\Response(
    new \GuzzleHttp\Psr7\Response(429)
);
$exception = new \Illuminate\Http\Client\RequestException($response);
echo \ErrTap\ExceptionCause::from($exception), PHP_EOL;
```

To check delivery, open a recent exception in **Issues → All events** and look for **Why this happened**. A custom reporter can use `\ErrTap\ExceptionCause::from($exception)` and omit `context.errtapCause` when the result is `null`. [Read the evidence on an issue](https://docs.errtap.com/concepts/errors#laravel-and-go-error-details).

**Upgrading from v0.5.0 or earlier** · Automatic exception and queue failure messages now use safe titles. Review filters that match message text and preserve `context.errtapCause` in `beforeSend`. Refresh cached configuration and restart long-running workers. Leave `ERRTAP_INCLUDE_EXCEPTION_MESSAGES` off unless you have reviewed the contents. Field scrubbing cannot reliably remove private data from free text. Check manual messages, SQL monitoring, logs and custom metadata separately.

## Configuration

Settings are read through `config('errtap.*')`, so they keep working after `php artisan config:cache`. To edit the config file directly, publish it:

```bash
php artisan vendor:publish --tag=errtap-config
```

| Env variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `ERRTAP_DSN` | `dsn` | none | URL DSN or bare `et_…` key. Without it the SDK stays off |
| `ERRTAP_ENDPOINT` | `endpoint` | derived from the DSN | Ingest URL override, e.g. `https://<host>/ingest/error`. Required for a bare key |
| `ERRTAP_ENV` | `environment` | `APP_ENV`, then `production` | Environment name |
| `ERRTAP_RELEASE` | `release` | none | Release identifier |
| `ERRTAP_INCLUDE_EXCEPTION_MESSAGES` | `include_exception_messages` | `false` | Opt in to original exception text in issues and queue failures. This can expose private data. |
| `ERRTAP_SCRUB_SENSITIVE` | `scrub_sensitive` | `false` | Redact common credential fields and strip URL parameters on errors and logs. |
| `ERRTAP_REPOSITORY` | `repository` | none | GitHub `owner/repository`. Use a full commit SHA for `ERRTAP_RELEASE` to link to the deployed source. |
| `ERRTAP_SOURCE_PREFIX` | `source_prefix` | none | Repository subdirectory for the Laravel app, such as `services/api`. |
| `ERRTAP_DB_MONITOR` | `db_monitor` | `true` | Report slow queries and N+1 queries |
| `ERRTAP_SLOW_QUERY_MS` | `slow_query_ms` | `500` | Queries at or above this duration are reported |
| `ERRTAP_N1_THRESHOLD` | `n1_threshold` | `10` | Identical SQL run this many times in one request or job is reported as N+1 |
| `ERRTAP_QUEUE_MONITOR` | `queue_monitor` | `true` | Send queue diagnostics |
| `ERRTAP_QUEUE_SAMPLE_RATE` | `queue_sample_rate` | `1.0` | Share of successful jobs reported (0 to 1). Failures and timeouts are always reported |
| `ERRTAP_QUEUE_SNAPSHOT_SECONDS` | `queue_snapshot_seconds` | `10` | How often workers snapshot queue depth |
| `ERRTAP_QUEUES` | `queues` | none | Extra queues to snapshot besides the ones workers serve, e.g. `redis:emails,default` |
| `ERRTAP_QUEUE_CONTROL` | `queue_control` | `false` | Let the dashboard pause, resume and clear queues (see below) |
| `ERRTAP_QUEUE_CONTROL_TOKEN` | `queue_control_token` | none | Upload token used for queue control |

## Capturing errors

```php
use ErrTap\ErrTap;

try {
    $gateway->charge($order);
} catch (Throwable $e) {
    ErrTap::captureException($e, [
        'tags' => ['flow' => 'checkout'],
        'context' => ['orderId' => $order->id],
        'user' => ['id' => $user->id],
    ]);
}

ErrTap::captureMessage('payment fallback used', ['level' => 'warning']);
```

The second argument is merged into the event. Supported keys: `tags`, `context`, `user`, `level`, `fingerprint`, `url`, `release`, `environment`. Events carry `php` (the PHP version) and `sdk: laravel` in their context. Your `context` keys are merged over these, so a key of your own with the same name wins.

## Logs

```php
ErrTap::info('checkout started', ['orderId' => $order->id]);
ErrTap::warning('slow gateway', ['ms' => 2300]);
// also ErrTap::debug(), ErrTap::error(), ErrTap::log($level, $message, $data)
```

Logs appear on the project's **Logs** page with the request URI attached.

## Database monitoring

With `ERRTAP_DB_MONITOR` on, the SDK listens to `DB::listen`:

- A query at or above `ERRTAP_SLOW_QUERY_MS` is reported as a `SlowDbQuery` warning, grouped per SQL statement.
- The same SQL text run `ERRTAP_N1_THRESHOLD` or more times in one request (or one queued job) is reported as an `NPlusOneQuery` warning.

## Queue monitoring

Queue workers report to the project's **Queues** page with no extra setup:

- Each job's lifecycle (queued, started, released, processed, failed, timed out) with wait time, duration, CPU time and peak memory. Peak memory needs PHP 8.2+.
- The depth of each queue a worker serves (pending, delayed, running, oldest wait) and the first jobs in line. Line-up is shown for the Redis and database drivers.
- A scan of held `ShouldBeUnique` locks (Redis and database cache stores). Locks that no queued or running job explains are flagged as stuck.

Data is batched and sent from the worker loop every few seconds, never once per job. Queue telemetry does not count toward your event quota. If ErrTap is unreachable, workers back off instead of retrying on every loop.

### Queue control (opt-in)

With control enabled, the Queues page can pause, resume and clear a queue, move a waiting job to the front (Redis driver; delayed jobs can be run next), and release a unique-job lock that nothing holds any more. Select the target environment in **Queues** before issuing a command. Set `ERRTAP_ENV`
on every worker or use the Laravel `APP_ENV` default. Snapshots, jobs, unique locks,
worker polls and acknowledgements are scoped to that exact name. Upgrade and restart
all workers after the API upgrade. Older clients can report telemetry but cannot
claim commands without an environment.

Workers poll for commands every few seconds, so ErrTap never connects into your network.

```dotenv
ERRTAP_ENV=production   # use a distinct value in each environment
ERRTAP_QUEUE_CONTROL=true
ERRTAP_QUEUE_CONTROL_TOKEN=<upload-token>   # Project settings → Upload tokens
```

- The command channel authenticates with an upload token, never the public DSN. With control on, lock scans are sent over that channel too, and the dashboard only offers **Release** for locks from those scans.
- Pause and resume use `Queue::pause()`, which needs a Laravel version that has it. Clearing works on drivers that implement `ClearableQueue` (Redis, database, SQS, Beanstalkd).
- Only organization owners and admins can send commands, and every command is recorded in the audit log.

## Delivery behaviour

- During HTTP requests, events are held and sent after the response has gone out (on `terminating`), so a slow or unreachable ErrTap never delays your users. A shutdown hook also flushes after fatal errors.
- In the unreleased source, console commands and workers make one immediate attempt with a 500 ms network budget. A transient failure pauses that destination for ten seconds in the process. During that interval immediate events are dropped and diagnostics report `unavailable`.
- Deferred HTTP sends can retry transient failures twice within a shared five-second budget. Each attempt uses at most two seconds to connect and three seconds total.
- Query tracking remembers up to 500 distinct statements of at most 16 KiB per flush. Call `ErrTap::flushQueryStats()` between units of work in long-running commands. Unserializable context can be omitted. The generic logger accepts `warn` and `critical`.
- Other `4xx` responses are final. From 0.4.3, a `429` pauses later sends to the affected endpoint for the same credential. The SDK honors `Retry-After` (60 seconds if missing). For monthly quota or priority reserve limits it permits another send after at most one hour. Set `ERRTAP_RETRY_AFTER_MAX_SECONDS` to a shorter quota recheck interval in seconds.
- The pause is local to the current PHP runtime by default. Set `ERRTAP_COOLDOWN_CACHE_STORE=redis` to share it across workers using a Laravel cache store with atomic locks. The lock wait is limited to one second. On a cache write failure, the local pause remains in effect and `onDiagnostic` reports `cooldown_write_failed`.
- A single request holds at most 50 pending events. From 0.4.4, deferred delivery skips known endpoint pauses and sends errors first. At capacity an incoming error can replace the oldest lower-priority item (`evicted_for_error`). If all 50 items are errors, additional events receive `buffer_full`.
- Telemetry never throws into your application.

## Releases and source maps

Set `ERRTAP_RELEASE` in each deploy. To mark a deploy from CI, POST to `/ingest/release` with an upload token (needs a plan with release health). Regression detection compares releases you've registered this way; see [Releases](https://docs.errtap.com/concepts/releases):

```bash
curl -fsS -X POST "${ERRTAP_ORIGIN:?Set the ingest origin from your DSN}/ingest/release" \
  -H "Authorization: Bearer $ERRTAP_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"version":"1.4.3","environment":"production"}'
```

For front-end assets built with Vite, use [`@errtap/browser`](https://docs.errtap.com/platforms/browser) and its source-map upload.

## Cron heartbeats

Use `ErrTap::checkIn` for start and completion markers. For a simple success ping, create a monitor under **Cron**, then ping its URL when a scheduled task succeeds:

```php
use Illuminate\Support\Facades\Http;

$schedule->command('invoices:generate')->daily()->onSuccess(
    fn () => Http::post(config('services.errtap.invoice_heartbeat_url'))
);
```

The token in the URL authenticates the ping.

## Troubleshooting

- **Nothing is reported.** Check `ERRTAP_DSN` is set, run `php artisan config:clear` after changing `.env`, and confirm the exception hook line is in place.
- **Bare key doesn't work.** Set `ERRTAP_ENDPOINT` as well, or use the full URL DSN.
- **Queues page is empty.** Diagnostics come from running workers (`php artisan queue:work`). Check `ERRTAP_QUEUE_MONITOR` isn't `false`.
- **Queue commands never run.** Set both `ERRTAP_QUEUE_CONTROL=true` and `ERRTAP_QUEUE_CONTROL_TOKEN`, then restart workers.
- **Too many N+1 warnings.** Raise `ERRTAP_N1_THRESHOLD` or set `ERRTAP_DB_MONITOR=false`.

## Requirements

- PHP 8.1 or later with the `curl` and `mbstring` extensions.
- Laravel with package auto-discovery. The exception hook differs between Laravel 11+ and 10 and earlier (see Quick start).

## Links

- [Laravel docs](https://docs.errtap.com/platforms/laravel)
- [Queue monitoring](https://docs.errtap.com/concepts/queues)
- [Issues](https://github.com/ErrTap/errtap-sdks/issues)

## License

MIT

## Diagnostics and tracing in 0.4.0

These options require SDK 0.4.0 or later.

### Worker upgrades

Set `ERRTAP_ENV` explicitly for each worker pool, refresh cached config, and restart long-running workers after upgrading. Command claims and acknowledgements now send that environment. Workers ignore commands for other environments. Use the new backend before enabling remote control.

### Request context, diagnostics and spans

Enable `ERRTAP_SCRUB_SENSITIVE=true` to hide common credential fields and strip URL parameters on errors and logs. Free text and SQL may still contain personal data. The following optional hooks run synchronously after initialization. A failed filter drops its event.

```php
use ErrTap\ErrTap;

ErrTap::beforeSend(static function (array $event, string $kind): ?array {
    unset($event['context']['private']);
    return $event;
});
ErrTap::onDiagnostic(static function (array $result): void {
    // Inspect outcome and status locally, outside the ErrTap logger.
});
```

HTTP events receive a trace ID and any validated incoming request ID. `ErrTap::getContextUsing(fn () => [...])` replaces that context provider. Read live request values inside the callback. Include `user` only for error tracking.

`ERRTAP_TRACE_HTTP=true` records the route template, status and elapsed time. `ERRTAP_TRACE_QUERIES=true` with database monitoring enabled emits one span per query with the connection name. Each timing uses one log and can increase traffic substantially. To record custom durations, call `ErrTap::recordSpan('custom', 'checkout', $durationMs)`.

### Cron runs

Use a server-side heartbeat URL and a unique ID for each job. Pass the same ID to both calls. On failure use `'failure'` and a sanitized error summary. The return value indicates HTTP delivery.

```php
$runId = bin2hex(random_bytes(16));
ErrTap::checkIn($heartbeatUrl, 'start', $runId);
ErrTap::checkIn($heartbeatUrl, 'success', $runId, $durationMs);
```

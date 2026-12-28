<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Laravel

[![Packagist version](https://img.shields.io/packagist/v/errtap/laravel.svg)](https://packagist.org/packages/errtap/laravel)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your Laravel app fails, where it happened and why. The package covers requests, commands and queued jobs.

- Package: [`errtap/laravel` v0.6.2](https://packagist.org/packages/errtap/laravel#v0.6.2)
- Docs: [docs.errtap.com/platforms/laravel](https://docs.errtap.com/platforms/laravel)

## What it reports

- Exceptions, with the route or job, the line that failed and a plain explanation when the cause is known
- Slow queries, and the same query repeated in a loop (N+1)
- Queue activity: waiting jobs, failures and stuck unique locks
- Logs and messages you send yourself

## Requirements

PHP 8.1 or later with the `curl` and `mbstring` extensions.

## Install

```bash
composer require errtap/laravel:0.6.2
```

Laravel finds the package on its own.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

**1. Add your settings** to `.env`:

```dotenv
ERRTAP_DSN=https://et_<key>@api.errtap.com/<project>
ERRTAP_RELEASE=1.4.3
ERRTAP_SCRUB_SENSITIVE=true
```

`ERRTAP_RELEASE` is your version or commit SHA. `ERRTAP_SCRUB_SENSITIVE` masks common secret fields. The environment comes from `APP_ENV`.

**2. Send exceptions to ErrTap.** On Laravel 11 and later, in `bootstrap/app.php`:

```php
use Illuminate\Foundation\Configuration\Exceptions;

->withExceptions(function (Exceptions $exceptions) {
    $exceptions->reportable(
        fn (Throwable $e) => \ErrTap\ErrTap::captureException($e)
    );
})
```

On Laravel 10 and earlier, inside `register()` in `app/Exceptions/Handler.php`:

```php
$this->reportable(
    fn (Throwable $e) => \ErrTap\ErrTap::captureException($e)
);
```

**3. Refresh your config,** now and after every `.env` change:

```bash
php artisan config:cache
php artisan queue:restart
```

## Check that it works

Add this route for a moment, open it and look under **Issues**.

```php
Route::get('/errtap-test', fn () => throw new RuntimeException('Testing ErrTap'));
```

The issue is titled `RuntimeException`, without your message. Exception text often contains customer data, so the SDK leaves it out by default. To send it, set `ERRTAP_INCLUDE_EXCEPTION_MESSAGES=true` after checking what your messages contain.

## Why this happened

Open an issue and ErrTap explains the causes it recognizes:

| What failed | What you read |
| --- | --- |
| An HTTP call got a 429 | HTTP 429 · Too many requests |
| A database key already existed | A write conflicted with an existing unique key. |
| A program exited with code 17 | The external process exited with status 17. |

Pass the original exception to `captureException`. Its text alone isn't enough. [Causes and error locations](https://docs.errtap.com/platforms/laravel#why-this-happened)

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

ErrTap::captureMessage('Used the backup payment provider', ['level' => 'warning']);
ErrTap::info('Checkout started', ['orderId' => $order->id]);
```

## Queues

Workers report to the **Queues** page with no extra setup, and it doesn't use up your monthly events. You can also pause, resume and clear queues from ErrTap, once you [turn on queue control](https://docs.errtap.com/concepts/queues).

## Cron jobs

Create a [cron monitor](https://docs.errtap.com/concepts/cron), store its heartbeat URL as a secret and report when the job succeeds:

```php
Schedule::command('invoices:generate')
    ->daily()
    ->onSuccess(fn () => \ErrTap\ErrTap::checkIn(config('services.errtap.invoice_heartbeat_url')));
```

## Common settings

| Variable | Default | What it does |
| --- | --- | --- |
| `ERRTAP_DSN` | none | Where to send events. Without it, the SDK is off |
| `ERRTAP_ENV` | `APP_ENV` | The environment on every event |
| `ERRTAP_RELEASE` | none | Your version. Use the full commit SHA for GitHub links |
| `ERRTAP_REPOSITORY` | none | `owner/repository`, to link each line to GitHub |
| `ERRTAP_SCRUB_SENSITIVE` | `true` | Mask common secret fields |
| `ERRTAP_INCLUDE_EXCEPTION_MESSAGES` | `false` | Send original exception text |
| `ERRTAP_DB_MONITOR` | `true` | Report slow and repeated queries |
| `ERRTAP_SLOW_QUERY_MS` | `500` | What counts as slow |
| `ERRTAP_N1_THRESHOLD` | `10` | How many repeats count as N+1 |
| `ERRTAP_QUEUE_MONITOR` | `true` | Send queue activity |

[See every setting](https://docs.errtap.com/platforms/laravel#settings). To edit them in a file, run `php artisan vendor:publish --tag=errtap-config`.

## Good to know

- During a web request, events are sent after your response, so ErrTap doesn't slow down your visitors.
- The SDK never throws into your app.

## Upgrading

Refresh your config and restart your workers after every update.

- **From 0.5 or earlier:** exception text is no longer sent by default. Update any filter that matches on message text, and keep `context.errtapCause`.
- **From 0.4 or earlier:** traces start at the line that threw. An old bug can appear as a new issue. If it does, merge the two.

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

This release defaults `ERRTAP_SCRUB_SENSITIVE` to true. Common secret fields are masked before and after callbacks. Keep private data out of free-form messages.

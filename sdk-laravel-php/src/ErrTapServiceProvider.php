<?php

namespace ErrTap;

use Illuminate\Support\ServiceProvider;

/**
 * Auto-discovered by Laravel. Reads config/errtap.php (env-backed, so it survives
 * `php artisan config:cache`) and initializes the
 * client. It does NOT auto-register the exception hook — add one line to
 * bootstrap/app.php (Laravel 11+):
 *
 *   ->withExceptions(function ($exceptions) {
 *       $exceptions->reportable(fn (\Throwable $e) => \ErrTap\ErrTap::captureException($e));
 *   })
 *
 * or in App\Exceptions\Handler::register() (Laravel <=10):
 *
 *   $this->reportable(fn (\Throwable $e) => \ErrTap\ErrTap::captureException($e));
 */
class ErrTapServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../config/errtap.php', 'errtap');
    }

    private static function storeCooldown($cache, string $key, float $until, int $seconds): void
    {
        // A non-blocking lock would silently lose a longer concurrent cooldown.
        // Bound the wait and fall back to local state on timeout or cache failure.
        $cache->lock($key . ':lock', 5)->block(1, static function () use ($cache, $key, $until, $seconds) {
            if ((float) $cache->get($key, 0) < $until && !$cache->put($key, $until, $seconds)) {
                throw new \RuntimeException('Could not persist ErrTap cooldown');
            }
        });
    }

    public function boot(): void
    {
        $this->publishes([
            __DIR__ . '/../config/errtap.php' => $this->app->configPath('errtap.php'),
        ], 'errtap-config');

        $dsn = config('errtap.dsn');
        if (!$dsn) {
            return;
        }
        $opts = [
            'dsn' => $dsn,
            'environment' => config('errtap.environment', 'production'),
            'release' => config('errtap.release'),
            'includeExceptionMessages' => config('errtap.include_exception_messages', false) === true,
            'sourceRoot' => base_path(),
            'repository' => config('errtap.repository'),
            'sourcePrefix' => config('errtap.source_prefix'),
            'retryAfterMaxSeconds' => (int) config('errtap.retry_after_max_seconds', 3600),
            'traceQueries' => (bool) config('errtap.trace_queries', false),
            'scrubSensitive' => (bool) config('errtap.scrub_sensitive', false),
            'getContext' => static function () {
                if (app()->runningInConsole()) return [];
                $request = request();
                $scope = ErrTap::requestContext($request->header('X-Request-ID'), $request->header('traceparent'));
                if (!$request->attributes->has('_errtap_trace')) {
                    $request->attributes->set('_errtap_trace', $scope['traceId'] ?? bin2hex(random_bytes(16)));
                }
                $scope['traceId'] = $request->attributes->get('_errtap_trace');
                return $scope + ErrTap::routeContext($request);
            },
            'slowQueryMs' => (float) config('errtap.slow_query_ms', 500),
            'n1Threshold' => (int) config('errtap.n1_threshold', 10),
        ];
        $endpoint = config('errtap.endpoint');
        if ($endpoint) {
            $opts['endpoint'] = $endpoint;
        } elseif (!str_contains($dsn, '@')) {
            // bare key without URL: keep previous default so existing .env still works
            $opts['endpoint'] = 'http://localhost:4000/ingest/error';
        }
        $cooldownStore = config('errtap.cooldown_cache_store');
        if (is_string($cooldownStore) && $cooldownStore !== '') {
            // Explicit opt-in: do not create new cache connections by default. Keep
            // values monotonic with Laravel's supported atomic cache lock.
            $opts['cooldownRead'] = static fn ($key) => \Illuminate\Support\Facades\Cache::store($cooldownStore)->get($key);
            $opts['cooldownWrite'] = static function ($key, $until, $seconds) use ($cooldownStore) {
                $cache = \Illuminate\Support\Facades\Cache::store($cooldownStore);
                self::storeCooldown($cache, $key, $until, $seconds);
            };
        }
        ErrTap::init($opts);
        $this->app['events']->listen(
            [\Illuminate\Queue\Events\JobExceptionOccurred::class, \Illuminate\Queue\Events\JobFailed::class],
            static fn ($event) => ErrTap::rememberJobException($event),
        );

        if (config('errtap.trace_http', false)) {
            $this->app['events']->listen(\Illuminate\Foundation\Http\Events\RequestHandled::class, static function ($event) {
                $request = $event->request;
                $started = $request->server('REQUEST_TIME_FLOAT');
                if (!is_numeric($started)) return;
                $code = $event->response->getStatusCode();
                $name = $request->method() . ' ' . ($request->route()?->uri() ?? '(unmatched)');
                ErrTap::recordSpan('http.server', $name, (microtime(true) - $started) * 1000, $code >= 400, $code);
            });
        }

        // DB monitoring: slow queries + N+1 detection (ERRTAP_DB_MONITOR=false to disable)
        if (config('errtap.db_monitor', true) && class_exists(\Illuminate\Support\Facades\DB::class)) {
            \Illuminate\Support\Facades\DB::listen(function ($query) {
                ErrTap::recordQuery($query->sql, (float) $query->time, $query->connectionName ?? null);
            });
            $this->app->terminating(fn () => ErrTap::flushQueryStats());
            // A queue worker only terminates when it exits; count queries per job, or
            // counts pile up across every job it runs (memory growth, false N+1s).
            if (class_exists(\Illuminate\Queue\Events\JobProcessed::class)) {
                $this->app['events']->listen(
                    [\Illuminate\Queue\Events\JobProcessed::class, \Illuminate\Queue\Events\JobFailed::class],
                    fn () => ErrTap::flushQueryStats(),
                );
            }
        }

        // Queue diagnostics: job lifecycle, per-job CPU/memory, depth snapshots, unique locks
        if (config('errtap.queue_monitor', true)) {
            QueueMonitor::register($this->app);
            // queued-job events from a request ride out with the request's other events
            $this->app->terminating(fn () => QueueMonitor::flush());
        }

        // HTTP: hold events until the response is out. Console/queue workers have no
        // user waiting and may run for days, so they send immediately. Registered after
        // flushQueryStats (terminating callbacks run in order) so N+1 reports ride along.
        if (!$this->app->runningInConsole()) {
            ErrTap::deferSends(true);
            $this->app->terminating(fn () => ErrTap::flush());
            // backstop for fatals that end the request before `terminating` runs
            register_shutdown_function(fn () => ErrTap::flush());
        } elseif (config('errtap.queue_monitor', true)) {
            // a worker that dies mid-job (fatal, OOM) still reports what it buffered
            register_shutdown_function(fn () => QueueMonitor::flush());
        }
    }
}

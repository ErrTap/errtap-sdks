<?php

namespace ErrTap;

use Throwable;

require_once __DIR__ . '/ExceptionCause.php';

/**
 * Zero-dependency ErrTap client. Sends captured exceptions to the
 * /ingest/error endpoint with `Authorization: DSN <key>`, matching the
 * JS/Node SDK payload shape. Telemetry never throws into the host app.
 *
 * DSN may be a URL (`https://et_key@host`) or a bare key (requires endpoint).
 */
class ErrTap
{
    private static ?array $cfg = null;

    public const VERSION = '0.6.1';
    private const IDENTITY = ['sdkName' => 'errtap/laravel', 'sdkVersion' => self::VERSION];

    /** Read per-capture context from a request-local callback, including user and breadcrumbs. */
    public static function getContextUsing(?callable $callback): void
    {
        if (self::$cfg) self::$cfg['getContext'] = $callback;
    }

    /** With scrubSensitive enabled, both the callback input and its accepted return value are scrubbed. */
    public static function beforeSend(?callable $callback): void
    {
        if (self::$cfg) self::$cfg['beforeSend'] = $callback;
    }

    public static function onDiagnostic(?callable $callback): void
    {
        if (self::$cfg) self::$cfg['onDiagnostic'] = $callback;
    }

    private static function diagnostic(string $outcome, ?int $status = null): void
    {
        static $notifying = false;
        if ($notifying || empty(self::$cfg['onDiagnostic'])) return;
        $notifying = true;
        try {
            (self::$cfg['onDiagnostic'])(compact('outcome', 'status'));
        } catch (Throwable $ignored) {
        } finally {
            $notifying = false;
        }
    }

    /** Heartbeat URLs are credentials. This request never includes a project or upload key. */
    public static function checkIn(string $url, string $status = 'success', ?string $runId = null, ?int $durationMs = null, ?string $error = null): bool
    {
        if (!preg_match('~^https?://~i', $url)) return false;
        try {
            $payload = array_filter([
                'status' => $status,
                'runId' => $runId === null ? null : mb_substr($runId, 0, 100),
                'durationMs' => $durationMs,
                'error' => $error === null ? null : mb_substr($error, 0, 1000),
            ], static fn ($v) => $v !== null);
            $code = self::sendOnce($url, json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE), '', bin2hex(random_bytes(16)));
            return $code >= 200 && $code < 300;
        } catch (Throwable $ignored) {
            return false;
        }
    }

    /** Opt-in operation timings. Only use low-cardinality labels without SQL or user data. */
    public static function recordSpan(string $operation, string $name, float $durationMs, bool $failed = false, ?int $statusCode = null): void
    {
        if (!self::$cfg || !is_finite($durationMs)) return;
        // Reserve outbox capacity for errors during requests with many database calls.
        if (self::$defer && count(self::$outbox) >= self::OUTBOX_MAX / 2) {
            self::diagnostic('span_limit');
            return;
        }
        try {
            self::info('errtap.span', [
                'name' => mb_substr($name, 0, 200), 'operation' => $operation,
                'durationMs' => max(0, round($durationMs, 2)), 'spanId' => bin2hex(random_bytes(8)),
                'status' => $failed ? 'error' : 'ok', 'statusCode' => $statusCode,
            ]);
        } catch (Throwable $ignored) {
        }
    }

    /** Read only correlation IDs. Never copy request headers into an event. */
    public static function requestContext(?string $requestId, ?string $traceparent): array
    {
        $context = [];
        if (preg_match('/^[a-zA-Z0-9._:-]{1,128}$/D', $requestId ?? '')) $context['requestId'] = $requestId;
        if (preg_match('/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/D', $traceparent ?? '', $matches)
            && trim($matches[1], '0') !== '' && trim($matches[2], '0') !== '') {
            $context['traceId'] = $matches[1];
            $context['parentSpanId'] = $matches[2];
        }
        return $context;
    }

    private static function scrubPayload(array $payload): array
    {
        // Normalize nested objects and recursive references at each callback boundary.
        $json = json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR);
        return self::scrub(json_decode($json, true, 512, JSON_THROW_ON_ERROR));
    }

    private static function scrub(array $event): array
    {
        foreach ($event as $key => $value) {
            // Test the key first: headers and cookies hold their secrets in nested arrays.
            if (preg_match('/password|passphrase|secret|authorization|cookie|token|api[-_]?key/i', (string) $key)) {
                $event[$key] = '[redacted]';
            } elseif (is_array($value)) {
                $event[$key] = self::scrub($value);
            } elseif (is_string($value) && preg_match('/^(url|uri|href|referrer)$/i', (string) $key)) {
                $event[$key] = preg_split('/[?#]/', $value, 2)[0];
            }
        }
        return $event;
    }

    private static function prepare(array $payload, bool $isLog): ?array
    {
        // Guard against callbacks that log their own diagnostics through ErrTap.
        static $preparing = false;
        if ($preparing) return null;
        $preparing = true;
        try {
            return self::filtered($payload, $isLog);
        } finally {
            $preparing = false;
        }
    }

    private static function filtered(array $payload, bool $isLog): ?array
    {
        $scope = [];
        try {
            if (!empty(self::$cfg['getContext'])) $scope = (array) (self::$cfg['getContext'])();
        } catch (Throwable $ignored) {
        }
        if (($payload['message'] ?? '') === 'errtap.span' && !isset($scope['traceId'])) {
            try { $scope['traceId'] = bin2hex(random_bytes(16)); } catch (Throwable $ignored) {}
        }
        if (!$isLog && isset($scope['user'])) $payload['user'] ??= $scope['user'];
        unset($scope['user']);
        $payload['context'] = self::IDENTITY + $payload['context'] + $scope;
        if (!$isLog && !ExceptionCause::isValid($payload['context']['errtapCause'] ?? null)) unset($payload['context']['errtapCause']);
        try {
            $scrub = !empty(self::$cfg['scrubSensitive']);
            if ($scrub) $payload = self::scrubPayload($payload);
            if (!empty(self::$cfg['beforeSend'])) {
                $payload = (self::$cfg['beforeSend'])($payload, $isLog ? 'log' : 'error');
                if (!is_array($payload)) {
                    self::diagnostic('filtered');
                    return null;
                }
                if ($scrub) $payload = self::scrubPayload($payload);
            }
            $context = self::IDENTITY + (array) ($payload['context'] ?? []);
            if (!$isLog && !ExceptionCause::isValid($context['errtapCause'] ?? null)) unset($context['errtapCause']);
            $payload['context'] = self::fitBag($context) ?? self::IDENTITY + ['php' => PHP_VERSION, 'sdk' => 'laravel'];
            foreach (['tags', 'user'] as $key) {
                if (isset($payload[$key])) $payload[$key] = self::fitBag($payload[$key]) ?: null;
            }
            foreach (['message' => $isLog ? 8192 : 2000, 'environment' => 100, 'release' => 100,
                'type' => 200, 'url' => 2000, 'fingerprint' => 200, 'stacktrace' => 50000, 'level' => 50] as $key => $max) {
                if (is_string($payload[$key] ?? null)) $payload[$key] = mb_substr($payload[$key], 0, $max);
            }
            return $payload;
        } catch (Throwable $ignored) {
            self::diagnostic('hook_failed');
            return null;
        }
    }

    /** @var array<string,int> per-request duplicate-query counter for N+1 detection */
    private static array $queryCounts = [];
    private const MAX_QUERY_KEYS = 500;
    private const MAX_QUERY_BYTES = 16384;

    /**
     * Events held until the response has gone out (see deferSends).
     * @var list<array{url:string,body:string}>
     */
    private static array $outbox = [];

    private static bool $defer = false;

    private static bool $trackQueries = true;

    /** Bounded fallback for long-lived workers; entries are keyed by hashed destination and credential. */
    private static array $pausedUntil = [];
    private const PAUSE_KEYS_MAX = 32;

    private static function clock(): float
    {
        return microtime(true);
    }

    private static function cooldownKey(string $url, string $authorization): string
    {
        return 'errtap:retry-after:' . hash('sha256', $authorization . "\0" . $url);
    }

    private static function retryAfterSeconds(?string $value, float $now, int $max): int
    {
        $value = trim($value ?? '');
        if (preg_match('/^\d+$/D', $value)) {
            return max(1, min($max, (int) $value));
        }
        // Only HTTP date, never relative text or a date supplied by the app.
        $date = preg_match('/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/D', $value)
            ? \DateTimeImmutable::createFromFormat('!D, d M Y H:i:s \G\M\T', $value, new \DateTimeZone('UTC')) : false;
        if ($date && $date->format('D, d M Y H:i:s \G\M\T') === $value) {
            return (int) max(1, min($max, ceil($date->getTimestamp() - $now)));
        }
        return min(60, $max);
    }

    private static function pauseDeadline(string $key): float
    {
        $until = self::$pausedUntil[$key] ?? 0;
        // Optional configured Laravel cache store shares the pause across PHP-FPM
        // requests. The SDK remains functional if the cache is unavailable.
        try {
            if (isset(self::$cfg['cooldownRead'])) {
                $shared = self::untracked(fn () => (self::$cfg['cooldownRead'])($key));
                if (is_numeric($shared)) $until = max($until, (float) $shared);
            }
        } catch (Throwable $ignored) {
        }
        return $until;
    }

    private static function pause(string $key, float $now, int $seconds): void
    {
        $until = $now + $seconds;
        self::$pausedUntil = array_filter(self::$pausedUntil, static fn ($v) => $v > $now);
        if (count(self::$pausedUntil) >= self::PAUSE_KEYS_MAX && !isset(self::$pausedUntil[$key])) {
            asort(self::$pausedUntil);
            array_shift(self::$pausedUntil);
        }
        self::$pausedUntil[$key] = max(self::$pausedUntil[$key] ?? 0, $until);
        try {
            if (isset(self::$cfg['cooldownWrite'])) {
                self::untracked(fn () => (self::$cfg['cooldownWrite'])($key, $until, $seconds));
            }
        } catch (Throwable $ignored) {
            self::diagnostic('cooldown_write_failed');
        }
    }

    /** Runs the SDK's own queries (queue snapshots, lock scans) without counting them as the app's. */
    public static function untracked(callable $fn)
    {
        $was = self::$trackQueries;
        self::$trackQueries = false;
        try {
            return $fn();
        } finally {
            self::$trackQueries = $was;
        }
    }

    // bounded so an error storm in one request can't grow memory without limit
    private const OUTBOX_MAX = 50;

    // one flush never holds a worker longer than this, however many events fail
    private const FLUSH_BUDGET_SECONDS = 5.0;
    private const IMMEDIATE_BUDGET_SECONDS = 0.5;
    private static array $unavailableUntil = [];

    private const CONNECT_TIMEOUT_SECONDS = 2;

    private const REQUEST_TIMEOUT_SECONDS = 3;

    /**
     * Hold events and send them from flush(). The service provider turns this on for
     * HTTP requests and flushes on `terminating`, which under PHP-FPM runs after the
     * response is sent — so a slow or unreachable ErrTap never delays the user.
     */
    public static function deferSends(bool $defer): void
    {
        self::$defer = $defer;
    }

    /** @var array<string,float> One shared cache lookup per endpoint per batch. */
    private static array $deferredWindows = [];

    private static function enqueue(string $url, string $body): void
    {
        $key = self::cooldownKey($url, 'DSN ' . self::$cfg['dsn']);
        // Delivery rechecks the shared window in case another worker was limited.
        $until = self::$deferredWindows[$key] ??= self::pauseDeadline($key);
        if (max($until, self::$pausedUntil[$key] ?? 0) > self::clock()) {
            self::diagnostic('paused', 429);
            return;
        }
        $error = self::$cfg['endpoint'];
        if ($url === $error && count(self::$outbox) >= self::OUTBOX_MAX) {
            foreach (self::$outbox as $i => $entry) {
                if ($entry['url'] !== $error) {
                    unset(self::$outbox[$i]);
                    self::diagnostic('evicted_for_error');
                    break;
                }
            }
        }
        if (count(self::$outbox) >= self::OUTBOX_MAX) {
            self::diagnostic('buffer_full');
            return;
        }
        self::$outbox[] = ['url' => $url, 'body' => $body];
    }

    /** Send everything held by deferSends(). Safe to call more than once. */
    public static function flush(): void
    {
        $pending = self::$outbox;
        // Stable sort keeps FIFO order within each priority on PHP 8+.
        $error = self::$cfg['endpoint'] ?? null;
        usort($pending, static fn ($a, $b) => ($b['url'] === $error) <=> ($a['url'] === $error));
        self::$outbox = [];
        self::$deferredWindows = [];
        $deadline = microtime(true) + self::FLUSH_BUDGET_SECONDS;
        foreach ($pending as $event) {
            if (microtime(true) >= $deadline) {
                self::diagnostic('flush_timeout');
                return; // drop the rest rather than hold the worker
            }
            self::deliver($event['url'], $event['body'], $deadline);
        }
    }

    /**
     * @return array{key:string,endpoint:string,logEndpoint:string}|null
     */
    public static function resolveDsn(string $dsn, ?string $endpointOverride = null): ?array
    {
        if ($dsn === '') {
            return null;
        }
        if (str_contains($dsn, '@')) {
            $parts = parse_url($dsn);
            if ($parts === false || empty($parts['user']) || empty($parts['host'])) {
                return null;
            }
            $key = rawurldecode($parts['user']);
            $scheme = $parts['scheme'] ?? 'https';
            $port = isset($parts['port']) ? ':' . $parts['port'] : '';
            $origin = $scheme . '://' . $parts['host'] . $port;
            $logOrigin = $origin;
            if ($endpointOverride) {
                $ep = parse_url($endpointOverride);
                if ($ep !== false && !empty($ep['scheme']) && !empty($ep['host'])) {
                    $epPort = isset($ep['port']) ? ':' . $ep['port'] : '';
                    $logOrigin = $ep['scheme'] . '://' . $ep['host'] . $epPort;
                }
            }
            return [
                'key' => $key,
                'endpoint' => $endpointOverride ?: ($origin . '/ingest/error'),
                'logEndpoint' => $logOrigin . '/ingest/log',
            ];
        }
        if (!$endpointOverride) {
            return null;
        }
        $origin = null;
        $ep = parse_url($endpointOverride);
        if ($ep !== false && !empty($ep['scheme']) && !empty($ep['host'])) {
            $port = isset($ep['port']) ? ':' . $ep['port'] : '';
            $origin = $ep['scheme'] . '://' . $ep['host'] . $port;
        }
        return [
            'key' => $dsn,
            'endpoint' => $endpointOverride,
            'logEndpoint' => $origin
                ? ($origin . '/ingest/log')
                : preg_replace('#/ingest/error/?$#', '/ingest/log', $endpointOverride),
        ];
    }

    public static function init(array $options): void
    {
        self::$unavailableUntil = [];
        self::$jobs = null;
        self::$queryCounts = [];
        self::$outbox = [];
        self::$deferredWindows = [];
        $dsn = $options['dsn'] ?? '';
        $endpoint = $options['endpoint'] ?? null;
        $resolved = self::resolveDsn($dsn, $endpoint);
        if (!$resolved) {
            self::$cfg = null;
            return;
        }
        self::$cfg = array_merge([
            'environment' => 'production',
            'slowQueryMs' => 500,
            'n1Threshold' => 10,
        ], $options, [
            'dsn' => $resolved['key'],
            'endpoint' => $resolved['endpoint'],
            'logEndpoint' => $resolved['logEndpoint'],
            'queueEndpoint' => preg_replace('#/ingest/log$#', '/ingest/queue', $resolved['logEndpoint']),
        ]);
    }

    public static function enabled(): bool
    {
        return self::$cfg !== null;
    }

    /** @return mixed a config value from init(), e.g. 'environment' */
    public static function option(string $key, $default = null)
    {
        return self::$cfg[$key] ?? $default;
    }

    /**
     * Queue telemetry batch (see QueueMonitor). Deferred like everything else during
     * an HTTP request; sent now from workers, where the decoded response is returned.
     * `$path` targets the command routes, which take an upload token instead of the DSN.
     */
    public static function postQueue(array $payload, string $path = '', ?string $token = null): ?array
    {
        $cfg = self::$cfg;
        if (!$cfg || empty($cfg['queueEndpoint'])) {
            return null;
        }
        $payload['environment'] = $cfg['environment'] ?? 'production';
        $url = $cfg['queueEndpoint'] . $path;
        $auth = $token !== null ? 'Bearer ' . $token : null;
        $body = self::encode($payload);
        if ($body === false) {
            return null;
        }
        if (self::$defer && $auth === null) {
            self::enqueue($url, $body);
            return null;
        }
        // Authenticated command polling and acknowledgements run outside jobs.
        $budget = $auth === null ? self::IMMEDIATE_BUDGET_SECONDS : self::FLUSH_BUDGET_SECONDS;
        $response = self::deliver($url, $body, microtime(true) + $budget, $auth);
        $decoded = $response === null ? null : json_decode($response, true);
        return is_array($decoded) ? $decoded : null;
    }

    /** Only use the matched route definition, never request paths or parameter values. */
    public static function routeContext(object $request): array
    {
        $route = $request->route();
        if (!$route) return [];
        $method = $request->method();
        $handler = $route->getActionName();
        return array_filter([
            'method' => preg_match('/^[A-Z]{1,16}$/D', $method) ? $method : null,
            'route' => mb_substr('/' . ltrim($route->uri(), '/'), 0, 512),
            'handler' => is_string($handler) && $handler !== 'Closure' ? mb_substr($handler, 0, 256) : null,
        ]);
    }

    /** Queue exceptions are reported after the job has unwound. Key by exception
     * so the next job cannot inherit a previous job's metadata. */
    private static ?\WeakMap $jobs = null;

    public static function rememberJobException(object $event): void
    {
        try {
            $job = method_exists($event->job, 'resolveQueuedJobClass')
                ? $event->job->resolveQueuedJobClass() : $event->job->resolveName();
            $queue = $event->job->getQueue();
            self::$jobs ??= new \WeakMap();
            self::$jobs[$event->exception] = array_filter([
                'job' => is_string($job) && preg_match('~^[A-Za-z_][A-Za-z0-9_\\\\]{0,255}$~D', $job) ? $job : null,
                'queue' => is_string($queue) && preg_match('~^[A-Za-z0-9_.:-]{1,128}$~D', $queue) ? $queue : null,
            ]);
        } catch (Throwable $ignored) {
        }
    }

    /** Pair each location with its enclosing function. PHP's trace starts at
     * the caller, and its string representation can include argument values. */
    private static function exceptionStack(Throwable $e): string
    {
        $root = rtrim(str_replace('\\', '/', (string) (self::$cfg['sourceRoot'] ?? '')), '/');
        $file = $e->getFile();
        $line = $e->getLine();
        $rows = [];
        $frames = array_slice($e->getTrace(), 0, 100);
        $frames[] = [];
        foreach ($frames as $frame) {
            if ($file && $line) {
                $path = str_replace('\\', '/', $file);
                if ($root !== '') {
                    $path = str_starts_with($path, $root . '/') ? substr($path, strlen($root) + 1) : basename($path);
                }
                $name = ($frame['class'] ?? '') . ($frame['type'] ?? '') . ($frame['function'] ?? '');
                if (!preg_match('~^[a-zA-Z0-9_\\\\:>{}-]{1,256}$~D', $name)) $name = '';
                $rows[] = '    at ' . ($name ? "$name ($path:$line)" : "$path:$line");
            }
            $file = $frame['file'] ?? null;
            $line = $frame['line'] ?? null;
        }
        return implode("\n", $rows);
    }

    public static function exceptionType(Throwable $e): string
    {
        $type = (new \ReflectionClass($e))->getShortName();
        return str_contains($type, '@anonymous') ? 'Exception' : $type;
    }

    /** The same message policy applies to issues and queue failures. */
    public static function exceptionTitle(Throwable $e, ?string $cause = null): string
    {
        if ((self::$cfg['includeExceptionMessages'] ?? false) === true && $e->getMessage() !== '') return $e->getMessage();
        return self::exceptionType($e) . (ExceptionCause::isValid($cause) ? ': ' . str_replace('_', ' ', $cause) : '');
    }

    /**
     * @param array $extra merged into the event payload; `fingerprint` overrides
     *                     server-side grouping, `tags`/`context` attach metadata
     */
    public static function captureException(Throwable $e, array $extra = []): void
    {
        if (!self::enabled()) return;
        if (isset(self::$jobs[$e])) {
            $extra['context'] = (array) ($extra['context'] ?? []) + self::$jobs[$e];
        }
        $cause = ExceptionCause::from($e);
        $context = (array) ($extra['context'] ?? []);
        unset($context['errtapCause']);
        if ($cause !== null) $context['errtapCause'] = $cause;
        $extra['context'] = $context;
        self::sendError(array_merge([
            'message' => self::exceptionTitle($e, $cause),
            'type' => self::exceptionType($e),
            'stacktrace' => self::exceptionStack($e),
        ], $extra));
    }

    public static function captureMessage(string $message, array $extra = []): void
    {
        self::sendError(array_merge(['message' => $message, 'type' => 'Message'], $extra));
    }

    public static function log(string $level, string $message, array $data = []): void
    {
        $cfg = self::$cfg;
        if (!$cfg || empty($cfg['logEndpoint'])) {
            return;
        }
        $markers = ['php' => PHP_VERSION, 'sdk' => 'laravel'];
        self::postJson($cfg['logEndpoint'], [
            'level' => match (strtolower($level)) { 'warn' => 'warning', 'critical' => 'error', default => strtolower($level) },
            'message' => mb_substr($message, 0, 8192),
            'environment' => $cfg['environment'] ?? 'production',
            'release' => $cfg['release'] ?? null,
            'tags' => self::fitBag($cfg['tags'] ?? null),
            'url' => isset($_SERVER['REQUEST_URI']) ? mb_substr($_SERVER['REQUEST_URI'], 0, self::URL_MAX) : null,
            'context' => self::fitBag(array_merge($markers, $data)) ?? $markers,
        ]);
    }

    public static function debug(string $message, array $data = []): void
    {
        self::log('debug', $message, $data);
    }

    public static function info(string $message, array $data = []): void
    {
        self::log('info', $message, $data);
    }

    public static function warning(string $message, array $data = []): void
    {
        self::log('warning', $message, $data);
    }

    public static function error(string $message, array $data = []): void
    {
        self::log('error', $message, $data);
    }

    /**
     * Feed every executed query here (wired to DB::listen by the service
     * provider). Reports queries slower than `slowQueryMs` immediately and
     * counts duplicates for N+1 detection.
     */
    public static function recordQuery(string $sql, float $timeMs, ?string $connection = null): void
    {
        if (!self::$cfg || !self::$trackQueries) {
            return;
        }
        if (!empty(self::$cfg['traceQueries'])) {
            self::recordSpan('db.query', $connection ?: 'database', $timeMs);
        }
        if ($timeMs >= (float) self::$cfg['slowQueryMs']) {
            self::sendError([
                'message' => $sql,
                'context' => self::sqlContext($sql),
                'type' => 'SlowDbQuery',
                'level' => 'warning',
                'fingerprint' => 'slow-query:' . md5($sql),
                'tags' => ['time_ms' => round($timeMs), 'connection' => $connection],
                'url' => $_SERVER['REQUEST_URI'] ?? null,
            ]);
        }
        if (strlen($sql) > self::MAX_QUERY_BYTES ||
            (count(self::$queryCounts) >= self::MAX_QUERY_KEYS && !isset(self::$queryCounts[$sql]))) return;
        self::$queryCounts[$sql] = (self::$queryCounts[$sql] ?? 0) + 1;
    }

    /**
     * End-of-request flush (wired to app terminating). The same statement
     * running `n1Threshold`+ times in one request is reported as an N+1.
     * ponytail: naive count of identical SQL text — parameterized queries share text, which is exactly the N+1 shape
     */
    public static function flushQueryStats(): void
    {
        $counts = self::$queryCounts;
        self::$queryCounts = [];
        if (!self::$cfg) {
            return;
        }
        foreach ($counts as $sql => $n) {
            if ($n >= (int) self::$cfg['n1Threshold']) {
                self::sendError([
                    'message' => $sql,
                    'context' => self::sqlContext($sql),
                    'type' => 'NPlusOneQuery',
                    'level' => 'warning',
                    'fingerprint' => 'n-plus-one:' . md5($sql),
                    'tags' => ['count' => $n],
                    'url' => $_SERVER['REQUEST_URI'] ?? null,
                ]);
            }
        }
    }

    // Field caps from the backend ErrorEventDto (backend/src/ingestion/ingestion.controller.ts
    // and limits.ts). One field over its cap gets the event a 400, which is never retried.
    private const MESSAGE_MAX = 2000;
    private const STACKTRACE_MAX = 50000;
    private const URL_MAX = 2000;
    private const METADATA_MAX_BYTES = 32768; // per tags/context/user, JSON-encoded

    /** A statement longer than the message cap still reaches the dashboard whole-ish. */
    private static function sqlContext(string $sql): ?array
    {
        return mb_strlen($sql) > self::MESSAGE_MAX ? ['sql' => mb_strcut($sql, 0, 16384)] : null;
    }

    private static function encode($value): string|false
    {
        try {
            return json_encode($value, JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR);
        } catch (Throwable $ignored) {
            self::diagnostic('serialization_failed');
            return false;
        }
    }

    /** Null when the bag's JSON would exceed the backend's metadata cap. */
    private static function fitBag($bag)
    {
        $json = self::encode($bag);
        return $json !== false && strlen($json) <= self::METADATA_MAX_BYTES ? $bag : null;
    }

    private static function sendError(array $payload): void
    {
        $cfg = self::$cfg;
        if (!$cfg || empty($cfg['dsn']) || empty($cfg['endpoint'])) {
            return;
        }

        $markers = ['php' => PHP_VERSION, 'sdk' => 'laravel'];
        foreach (['repository', 'sourcePrefix'] as $key) {
            if (!empty($cfg[$key])) $markers[$key] = $cfg[$key];
        }
        // Per-event keys win; the SDK markers and configured tags survive a caller's own.
        $tags = $payload['tags'] ?? $cfg['tags'] ?? null;
        if (is_array($payload['tags'] ?? null)) {
            $tags = ($payload['tags'] + (array) ($cfg['tags'] ?? [])) ?: null;
        }
        $event = array_merge([
            'environment' => $cfg['environment'] ?? 'production',
            'release' => $cfg['release'] ?? null,
        ], $payload, [
            'message' => mb_substr((string) ($payload['message'] ?? ''), 0, self::MESSAGE_MAX),
            'tags' => self::fitBag($tags),
            'context' => self::fitBag((is_array($payload['context'] ?? null) ? $payload['context'] : []) + $markers) ?? $markers,
        ]);
        if (is_string($event['stacktrace'] ?? null)) {
            $event['stacktrace'] = mb_substr($event['stacktrace'], 0, self::STACKTRACE_MAX);
        }
        if (is_string($event['url'] ?? null)) {
            $event['url'] = mb_substr($event['url'], 0, self::URL_MAX);
        }
        if (isset($event['user'])) {
            $event['user'] = self::fitBag($event['user']);
        }
        self::postJson($cfg['endpoint'], $event);
    }

    // Network errors, 408 and 5xx are worth retrying. 4xx aren't: 401 (revoked DSN),
    // 413 (too large) and 429 (rate-limited or over quota) fail the same way again.
    private const TRANSPORT_RETRIES = 2;

    private static function postJson(string $url, array $payload): void
    {
        if (!self::$cfg) {
            return;
        }
        $payload = self::prepare($payload, $url === self::$cfg['logEndpoint']);
        if ($payload === null) return;
        $body = self::encode($payload);
        if ($body === false) return;
        if (self::$defer) {
            self::enqueue($url, $body);
            return;
        }
        self::deliver($url, $body, microtime(true) + self::IMMEDIATE_BUDGET_SECONDS);
    }

    /** @return string|null the response body once delivered, null if it never was */
    private static function deliver(string $url, string $body, float $deadline, ?string $authorization = null): ?string
    {
        $cfg = self::$cfg;
        if (!$cfg) {
            return null;
        }
        $immediate = !self::$defer && $authorization === null;
        $authorization = $authorization ?? 'DSN ' . $cfg['dsn'];
        $cooldownKey = self::cooldownKey($url, $authorization);
        if ((self::$unavailableUntil[$cooldownKey] ?? 0) > self::clock()) {
            self::diagnostic('unavailable');
            return null;
        }
        if (self::pauseDeadline($cooldownKey) > self::clock()) {
            self::diagnostic('paused', 429);
            return null;
        }
        try {
            $idempotencyKey = bin2hex(random_bytes(16));
        } catch (Throwable $ignored) {
            $idempotencyKey = uniqid('', true);
        }
        for ($attempt = 0; $attempt <= self::TRANSPORT_RETRIES; $attempt++) {
            $remainingMs = (int) floor(($deadline - microtime(true)) * 1000);
            if ($remainingMs < 1) {
                self::diagnostic('flush_timeout');
                return null;
            }
            $response = null;
            $retryAfter = $reason = null;
            try {
                $status = self::sendOnce($url, $body, $authorization, $idempotencyKey, $response, $retryAfter, $reason, $remainingMs);
            } catch (Throwable $ignored) {
                $status = 0; // never crash the host app over telemetry
            }
            if ($status >= 200 && $status < 300) {
                self::diagnostic('accepted', $status);
                return is_string($response) ? $response : '';
            }
            if ($status === 429) {
                $quota = in_array($reason, ['monthly_quota', 'priority_reserve'], true);
                $max = $quota ? max(1, min(3600, (int) ($cfg['retryAfterMaxSeconds'] ?? 3600))) : PHP_INT_MAX;
                $now = self::clock();
                self::pause($cooldownKey, $now, self::retryAfterSeconds($retryAfter, $now, $max));
                self::diagnostic('rate_limited', 429);
                return null;
            }
            $retryable = $status === 0 || $status === 408 || $status >= 500;
            if (!$retryable) {
                self::diagnostic('rejected', $status);
                return null;
            }
            $backoff = 0.2 * ($attempt + 1);
            if ($immediate || $attempt >= self::TRANSPORT_RETRIES || microtime(true) + $backoff >= $deadline) {
                // A stalled endpoint must not consume the timeout on every job.
                if ($immediate) self::$unavailableUntil[$cooldownKey] = self::clock() + 10;
                self::diagnostic('unavailable', $status);
                return null;
            }
            usleep((int) ($backoff * 1_000_000));
        }
        return null;
    }

    /** @return int HTTP status, or 0 on a network error */
    private static function sendOnce(string $url, string $body, string $authorization, string $idempotencyKey, &$response = null, ?string &$retryAfter = null, ?string &$reason = null, int $remainingMs = 3000): int
    {
        $ch = curl_init($url);
        if ($ch === false) {
            return 0;
        }
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                ...($authorization !== '' ? ['Authorization: ' . $authorization] : []),
                'Idempotency-Key: ' . $idempotencyKey,
            ],
            CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$retryAfter, &$reason): int {
                if (str_starts_with($line, 'HTTP/')) $retryAfter = $reason = null;
                if (stripos($line, 'X-ErrTap-Intake-Reason:') === 0) $reason = trim(substr($line, strlen('X-ErrTap-Intake-Reason:')));
                if (stripos($line, 'Retry-After:') === 0) $retryAfter = trim(substr($line, 12));
                return strlen($line);
            },
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT_MS => min($remainingMs, 1000 * self::CONNECT_TIMEOUT_SECONDS),
            CURLOPT_TIMEOUT_MS => min($remainingMs, 1000 * self::REQUEST_TIMEOUT_SECONDS),
        ]);
        $response = curl_exec($ch);
        $status = curl_errno($ch) !== 0 ? 0 : (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        return $status;
    }
}

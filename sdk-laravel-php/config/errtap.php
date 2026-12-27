<?php

// Read through config(), never env() at runtime: after `php artisan config:cache`
// Laravel stops loading .env, so env() in a service provider returns null.
// Publish to customize: php artisan vendor:publish --tag=errtap-config
return [
    'dsn' => env('ERRTAP_DSN'),
    // optional when the DSN is a URL DSN (https://et_…@host)
    'endpoint' => env('ERRTAP_ENDPOINT'),
    'environment' => env('ERRTAP_ENV', env('APP_ENV', 'production')),
    'release' => env('ERRTAP_RELEASE'),
    'repository' => env('ERRTAP_REPOSITORY'),
    'source_prefix' => env('ERRTAP_SOURCE_PREFIX'),
    // Optional shared cache (e.g. redis). Leave empty for process-local cooldown.
    'cooldown_cache_store' => env('ERRTAP_COOLDOWN_CACHE_STORE'),
    'retry_after_max_seconds' => (int) env('ERRTAP_RETRY_AFTER_MAX_SECONDS', 3600),
    'trace_http' => (bool) env('ERRTAP_TRACE_HTTP', false),
    'trace_queries' => (bool) env('ERRTAP_TRACE_QUERIES', false),
    // Exception text can contain credentials, SQL and response bodies.
    'include_exception_messages' => env('ERRTAP_INCLUDE_EXCEPTION_MESSAGES', false),
    'scrub_sensitive' => (bool) env('ERRTAP_SCRUB_SENSITIVE', false),
    // slow queries + N+1 detection
    'db_monitor' => (bool) env('ERRTAP_DB_MONITOR', true),
    'slow_query_ms' => (float) env('ERRTAP_SLOW_QUERY_MS', 500),
    'n1_threshold' => (int) env('ERRTAP_N1_THRESHOLD', 10),
    // queue diagnostics: job lifecycle + CPU/memory, queue depth, unique-lock scan
    'queue_monitor' => (bool) env('ERRTAP_QUEUE_MONITOR', true),
    // share of successful jobs reported (0–1); failures, timeouts, and the dispatch of
    // unique jobs (which lock detection needs) always are
    'queue_sample_rate' => (float) env('ERRTAP_QUEUE_SAMPLE_RATE', 1.0),
    'queue_snapshot_seconds' => (int) env('ERRTAP_QUEUE_SNAPSHOT_SECONDS', 10),
    // queues to snapshot besides the ones workers are serving: "redis:emails,default"
    'queues' => array_filter(explode(',', (string) env('ERRTAP_QUEUES', ''))),
    // let the dashboard pause, resume and clear queues. Off unless you opt in, and it
    // needs an upload token (Project settings → Upload tokens): the DSN is public.
    'queue_control' => (bool) env('ERRTAP_QUEUE_CONTROL', false),
    'queue_control_token' => env('ERRTAP_QUEUE_CONTROL_TOKEN'),
];

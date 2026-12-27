<?php
// Runnable check for ErrTap payload shaping; no framework needed: php tests/check.php
require __DIR__ . '/../src/ErrTap.php';

use ErrTap\ErrTap;

function check(bool $ok, string $what): void
{
    if (!$ok) {
        fwrite(STDERR, "FAIL: $what\n");
        exit(1);
    }
}

function sent(): array
{
    $outbox = new ReflectionProperty(ErrTap::class, 'outbox');
    $events = array_map(fn ($e) => json_decode($e['body'], true), $outbox->getValue());
    $outbox->setValue(null, []);
    return $events;
}

ErrTap::init(['dsn' => 'https://et_key@example.test/1', 'environment' => 'staging', 'tags' => ['team' => 'core'], 'slowQueryMs' => 0]);
ErrTap::deferSends(true);

ErrTap::postQueue(['environment' => 'production', 'queues' => []]);
[$batch] = sent();
check($batch['environment'] === 'staging', 'queue payload must use the configured environment');

ErrTap::captureMessage(str_repeat('m', 10000), ['context' => ['orderId' => 7, 'sdk' => 'mine'], 'tags' => ['route' => 'x']]);
[$event] = sent();
check(mb_strlen($event['message']) === 2000, 'message cut to ErrorEventDto 2000');
check($event['context']['php'] === PHP_VERSION && $event['context']['orderId'] === 7, 'SDK markers survive caller context');
check($event['context']['sdk'] === 'mine', 'caller context wins on conflicts');
check($event['tags'] === ['route' => 'x', 'team' => 'core'], 'configured tags survive per-event tags');

$sql = 'select * from t where id in (' . str_repeat('?,', 3000) . '?)';
ErrTap::recordQuery($sql, 10.0);
[$slow] = sent();
check(mb_strlen($slow['message']) === 2000 && $slow['type'] === 'SlowDbQuery', 'slow query SQL message cut to 2000');
check(str_starts_with($sql, $slow['context']['sql']) && isset($slow['context']['php']), 'long SQL kept in context with markers');

ErrTap::captureMessage('big', ['context' => ['blob' => str_repeat('c', 40000)]]);
[$big] = sent();
check($big['context'] === ['sdkName' => 'errtap/laravel', 'sdkVersion' => ErrTap::VERSION, 'php' => PHP_VERSION, 'sdk' => 'laravel'], 'context over 32KB falls back to markers');

ErrTap::info('log', ['blob' => str_repeat('c', 40000)]);
[$log] = sent();
check($log['context'] === ['sdkName' => 'errtap/laravel', 'sdkVersion' => ErrTap::VERSION, 'php' => PHP_VERSION, 'sdk' => 'laravel'], 'log context over 32KB falls back to markers');

ErrTap::init(['dsn' => 'https://et_key@example.test/1', 'traceQueries' => true, 'scrubSensitive' => true]);
ErrTap::getContextUsing(fn () => ['user' => ['id' => 41]] + ErrTap::requestContext('req-42', '00-' . str_repeat('a', 32) . '-' . str_repeat('b', 16) . '-01'));
ErrTap::captureMessage('test', ['context' => ['password' => 'private', 'sdkVersion' => 'fake'], 'url' => '/path?secret=1']);
ErrTap::recordQuery('SELECT 1', 10.5);
[$event, $span] = sent();
check($event['user']['id'] === 41 && $event['context']['requestId'] === 'req-42', 'request context');
check($event['context']['password'] === '[redacted]' && $event['url'] === '/path', 'scrub metadata');
check($event['context']['sdkVersion'] === ErrTap::VERSION, 'identity overrides caller');
check($span['message'] === 'errtap.span' && $span['context']['durationMs'] === 10.5 && $span['context']['traceId'] === str_repeat('a', 32), 'query span linked');
check(!isset($span['user']) && !isset($span['context']['user']), 'log skips user');
ErrTap::captureMessage('nested', ['context' => [
    'headers' => ['authorization' => ['Bearer SECRET'], 'cookie' => ['session=SECRET'], 'accept' => ['text/html']],
    'cookies' => ['laravel_session' => 'SECRET'], 'request' => ['url' => '/pay?code=SECRET'],
]]);
[$event] = sent();
check(!str_contains(json_encode($event), 'SECRET'), 'secrets nested in arrays are redacted');
check($event['context']['headers'] === ['authorization' => '[redacted]', 'cookie' => '[redacted]', 'accept' => ['text/html']], 'harmless headers survive');
// A filter sees scrubbed input and may attach fresh metadata, including nested objects.
$seen = [];
ErrTap::beforeSend(static function (array $event, string $kind) use (&$seen): array {
    $seen[$kind] = $event['context']['password'];
    $event['context']['headers'] = (object) [
        'Authorization' => ['Bearer HOOK_SECRET'],
        'Cookie' => ['session=HOOK_SECRET'],
        'Accept' => ['application/json'],
    ];
    $event['context']['request'] = ['uri' => '/pay?code=HOOK_SECRET#private'];
    $event['context']['sdkVersion'] = 'spoofed';
    $event['tags']['api-key'] = 'HOOK_SECRET';
    $event['url'] = '/checkout#HOOK_SECRET';
    return $event;
});
ErrTap::info('filtered log', ['password' => 'private']);
ErrTap::captureMessage('filtered error', ['context' => ['password' => 'private']]);
$filtered = sent();
check($seen === ['log' => '[redacted]', 'error' => '[redacted]'], 'hooks see only scrubbed input');
check(count($filtered) === 2, 'both accepted callbacks send');
foreach ($filtered as $event) {
    check(!str_contains(json_encode($event), 'HOOK_SECRET'), 'callback cannot reintroduce credentials');
    check($event['context']['headers'] === ['Authorization' => '[redacted]', 'Cookie' => '[redacted]', 'Accept' => ['application/json']], 'nested headers from callbacks');
    check($event['context']['request']['uri'] === '/pay' && $event['url'] === '/checkout', 'callback URL fields scrubbed');
    check($event['context']['sdkVersion'] === ErrTap::VERSION, 'SDK identity survives callbacks');
    check($event['tags']['api-key'] === '[redacted]', 'callback tags scrubbed');
}

ErrTap::beforeSend(fn () => null);
ErrTap::info('private');
ErrTap::beforeSend(fn () => throw new RuntimeException('broken hook'));
ErrTap::captureMessage('sensitive');
check(sent() === [], 'failing and rejecting hooks prevent delivery');
ErrTap::init(['dsn' => 'https://et_key@example.test/1', 'scrubSensitive' => false]);
ErrTap::beforeSend(static function (array $event): array {
    $event['context']['token'] = 'opt-in-test';
    return $event;
});
ErrTap::info('scrubbing off');
[$event] = sent();
check($event['context']['token'] === 'opt-in-test', 'scrubbing remains opt-in');
function checkoutFailure(string $private): Throwable
{
    return new RuntimeException('failed');
}

ErrTap::init(['dsn' => 'https://et_key@example.test/1', 'sourceRoot' => dirname(__DIR__), 'repository' => 'example/store']);
$failure = checkoutFailure('PRIVATE_ARGUMENT');
$request = new class {
    public function route() { return $this; }
    public function method() { return 'POST'; }
    public function uri() { return 'orders/{order}'; }
    public function getActionName() { return 'App\\OrderController@store'; }
    public function fullUrl() { throw new RuntimeException('should never read a URL'); }
};
ErrTap::getContextUsing(fn () => ErrTap::routeContext($request));
ErrTap::captureException($failure);
[$event] = sent();
check(str_starts_with($event['stacktrace'], '    at checkoutFailure (tests/check.php:'.$failure->getLine().')'), 'throw site comes first');
check(!str_contains($event['stacktrace'], 'PRIVATE_ARGUMENT') && !str_contains($event['stacktrace'], __DIR__), 'no arguments or absolute source root');
check($event['context']['handler'] === 'App\\OrderController@store' && $event['context']['method'] === 'POST' && $event['context']['route'] === '/orders/{order}', 'registered HTTP details only');
check($event['context']['repository'] === 'example/store', 'repository survives capture');
ErrTap::getContextUsing(null);
$job = new class {
    public function resolveQueuedJobClass() { return 'App\\Jobs\\SendReceipt'; }
    public function getQueue() { return 'emails'; }
};
ErrTap::rememberJobException((object) ['job' => $job, 'exception' => $failure]);
ErrTap::captureException($failure);
ErrTap::captureException(new RuntimeException('unrelated'));
[$one, $two] = sent();
check($one['context']['job'] === 'App\\Jobs\\SendReceipt' && $one['context']['queue'] === 'emails', 'queue context');
check(!isset($two['context']['job']) && !isset($two['context']['queue']), 'no stale job metadata');

require __DIR__ . '/causes.php';
$pdo = new PDOException('SECRET SQL');
$pdo->errorInfo = ['23000', 1062, 'SECRET duplicate value'];
$wrapped = new RuntimeException('SECRET response', 0, $pdo);
ErrTap::captureException($wrapped);
ErrTap::captureException(new RuntimeException('SECRET duplicate entry'));
[$database, $unknown] = sent();
check($database['context']['errtapCause'] === 'duplicate_key', 'wrapped database code');
check($database['message'] === 'RuntimeException: duplicate key', 'safe title');
check(\ErrTap\ExceptionCause::from(new ErrorException('Undefined array key SECRET')) === 'undefined_key', 'fixed PHP diagnostic');
check(!isset($unknown['context']['errtapCause']), 'no message guessing');
check(!str_contains(json_encode([$database, $unknown]), 'SECRET'), 'default exceptions omit raw data');
foreach (['process_exit_1', 'process_exit_255', 'http_429', 'rpc_not_found', 'duplicate_key'] as $code) {
    check(\ErrTap\ExceptionCause::isValid($code), "valid $code");
}
foreach (['process_exit_0', 'process_exit_256', 'http_600', "http_401\n", 'rpc_SECRET', ['raw' => 'SECRET']] as $code) {
    check(!\ErrTap\ExceptionCause::isValid($code), 'reject unrecognized code');
}
ErrTap::beforeSend(function ($event) {
    $event['context']['errtapCause'] = ['raw' => 'SECRET'];
    return $event;
});
ErrTap::captureException(new TypeError('SECRET'));
check(!str_contains(json_encode(sent()), 'SECRET'), 'hook cannot attach raw cause');
require_once __DIR__ . '/../src/QueueMonitor.php';
$failedJob = new class {
    public function uuid() { return 'id'; }
    public function resolveName() { return 'Worker'; }
    public function getConnectionName() { return 'redis'; }
    public function getQueue() { return 'default'; }
    public function attempts() { return 1; }
};
\ErrTap\QueueMonitor::onFinish('failed', $failedJob, $wrapped);
$queueEvents = (new ReflectionProperty(\ErrTap\QueueMonitor::class, 'events'))->getValue();
check($queueEvents[0]['error'] === 'RuntimeException', 'queue monitor protects failure text');
ErrTap::init(['dsn' => 'https://et_key@example.test/1', 'includeExceptionMessages' => true]);
ErrTap::deferSends(true);
ErrTap::captureException(new RuntimeException('explicit opt-in'));
check(sent()[0]['message'] === 'explicit opt-in', 'original message opt-in');
echo "ok\n";

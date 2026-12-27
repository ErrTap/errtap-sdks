<?php
// Simulate cURL, no network. Test actual transport path and deterministic parsing.
namespace Illuminate\Support { class ServiceProvider {} }
namespace ErrTap {
    $calls = [];
    $responses = [];
    function curl_init($url) { return (object) ['url' => $url, 'options' => []]; }
    function curl_setopt_array($ch, $options) { $ch->options = $options; return true; }
    function curl_exec($ch) {
        global $calls, $responses;
        $calls[] = $ch->url;
        $GLOBALS['lastOptions'] = $ch->options;
        $response = array_shift($responses) ?? [202, null];
        $ch->status = $response[0];
        $fn = $ch->options[CURLOPT_HEADERFUNCTION];
        $fn($ch, 'HTTP/1.1 ' . $ch->status . "\r\n");
        if (isset($response[2])) $fn($ch, 'x-errtap-intake-reason: ' . $response[2] . "\r\n");
        if ($response[1] !== null) $fn($ch, 'retry-after: ' . $response[1] . "\r\n");
        return '{}';
    }
    function curl_errno($ch) { return 0; }
    function curl_getinfo($ch, $option) { return $ch->status; }
    function curl_close($ch) {}
}
namespace {
    require __DIR__ . '/../src/ErrTap.php';
    use ErrTap\ErrTap;
    function check($value, $message) {
        if (!$value) throw new \RuntimeException($message);
    }
    $parse = new \ReflectionMethod(ErrTap::class, 'retryAfterSeconds');
    $now = 1798156800.0;
    check($parse->invoke(null, '12', $now, 3600) === 12, 'delta seconds');
    check($parse->invoke(null, gmdate('D, d M Y H:i:s \G\M\T', (int) $now + 30), $now, 3600) === 30, 'HTTP date');
    check($parse->invoke(null, '9999999999999999', $now, 3600) === 3600, 'clamp');
    check($parse->invoke(null, null, $now, 3600) === 60, 'fallback');
    check($parse->invoke(null, 'tomorrow', $now, 10) === 10, 'invalid date fallback clamped');
    check($parse->invoke(null, gmdate('D, d M Y H:i:s \G\M\T', (int) $now - 30), $now, 3600) === 1, 'expired date');

    $outcomes = [];
    $cache = [];
    $init = function ($key = 'et_one') use (&$outcomes, &$cache) {
        ErrTap::init([
            'dsn' => 'https://' . $key . '@example.test/1',
            'onDiagnostic' => function ($event) use (&$outcomes) { $outcomes[] = $event['outcome']; },
            'cooldownRead' => function ($key) use (&$cache) { return $cache[$key] ?? 0; },
            'cooldownWrite' => function ($key, $until, $seconds) use (&$cache) { $cache[$key] = max($cache[$key] ?? 0, $until); },
        ]);
        ErrTap::deferSends(false);
    };
    $init();
    $responses[] = [429, '60'];
    ErrTap::captureMessage('blocked');
    ErrTap::captureMessage('suppressed');
    check(count($calls) === 1 && $outcomes === ['rate_limited', 'paused'], '429 avoids subsequent network traffic');
    ErrTap::info('separate endpoint');
    check(count($calls) === 2 && $outcomes[2] === 'accepted', 'log endpoint unaffected');
    $pause = new \ReflectionProperty(ErrTap::class, 'pausedUntil');
    $pause->setValue(null, []); // a fresh PHP process still reads shared store
    $init();
    ErrTap::captureMessage('shared cooldown');
    check(count($calls) === 2 && end($outcomes) === 'paused', 'shared cache restores cooldown');
    $init('et_two');
    ErrTap::captureMessage('different project');
    check(count($calls) === 3, 'project credential isolated');
    $cache = array_map(fn () => microtime(true) - 1, $cache);
    $pause->setValue(null, []);
    $init();
    ErrTap::captureMessage('expired');
    check(count($calls) === 4 && end($outcomes) === 'accepted', 'expired cooldown resumes');
    foreach (['monthly_quota' => 3600, 'priority_reserve' => 3600, 'other' => 7200] as $reason => $expected) {
        $cache = [];
        $init('et_' . $reason);
        $responses[] = [429, '7200', $reason];
        ErrTap::captureMessage('limit');
        check(abs(reset($cache) - microtime(true) - $expected) < 2, 'wait for ' . $reason);
    }
    // Simulate a second worker publishing its shorter window while this one waits.
    require __DIR__ . '/../src/ErrTapServiceProvider.php';
    $store = new \ReflectionMethod(\ErrTap\ErrTapServiceProvider::class, 'storeCooldown');
    $shared = new class {
        public float $until = 0;
        public function lock($name, $ttl) { return $this; }
        public function block($timeout, $callback) {
            check($timeout > 0 && $timeout <= 1, 'lock has bounded wait');
            if (!$this->until) $this->until = 30;
            return $callback();
        }
        public function get($key, $default) { return $this->until; }
        public function put($key, $until, $seconds) { $this->until = $until; return true; }
    };
    $store->invoke(null, $shared, 'project', 120, 120);
    check($shared->until === 120.0, 'longer cooldown survives lock contention');
    $store->invoke(null, $shared, 'project', 60, 60);
    check($shared->until === 120.0, 'shorter cooldown cannot replace longer one');

    ErrTap::init([
        'dsn' => 'https://et_failed_cache@example.test/1',
        'cooldownWrite' => fn () => throw new \RuntimeException('lock timeout'),
        'onDiagnostic' => function ($event) use (&$outcomes) { $outcomes[] = $event['outcome']; },
    ]);
    $responses[] = [429, '60'];
    ErrTap::captureMessage('lock timeout');
    ErrTap::captureMessage('still paused');
    check(array_slice($outcomes, -3) === ['cooldown_write_failed', 'rate_limited', 'paused'], 'local fallback');
    $init('et_paused_logs');
    $responses[] = [429, '60'];
    ErrTap::info('limit logs');
    $pause->setValue(null, []);
    foreach (['et_paused_logs', 'et_busy_logs'] as $key) {
        $calls = $outcomes = [];
        $init($key);
        ErrTap::deferSends(true);
        for ($i = 0; $i < 50; ++$i) ErrTap::info("log $i");
        ErrTap::captureException(new \RuntimeException('exception after logs'));
        ErrTap::flush();
        check(str_ends_with($calls[0], '/ingest/error'), 'exception first');
        if ($key === 'et_paused_logs') {
            check(count($calls) === 1 && count(array_keys($outcomes, 'paused')) === 50, 'paused logs skipped');
        } else {
            check(count($calls) === 50 && in_array('evicted_for_error', $outcomes, true), 'bounded eviction');
        }
    }
    $init('et_worker');
    $calls = [];
    $responses[] = [503, null];
    ErrTap::captureMessage('slow');
    ErrTap::captureMessage('circuit');
    check(count($calls) === 1 && $lastOptions[CURLOPT_TIMEOUT_MS] <= 500, 'bounded worker timeout and cooldown');
    $bad = new class implements \JsonSerializable {
        public function jsonSerialize(): mixed { throw new \RuntimeException('bad context'); }
    };
    ErrTap::log('critical', 'kept', ['bad' => $bad]);
    $log = json_decode($lastOptions[CURLOPT_POSTFIELDS], true);
    check($log['level'] === 'error' && $log['message'] === 'kept', 'bad context is isolated');
    ErrTap::log('warn', 'warning alias');
    check(json_decode($lastOptions[CURLOPT_POSTFIELDS], true)['level'] === 'warning', 'warn alias');
    for ($i = 0; $i < 1000; $i++) ErrTap::recordQuery("select $i", 1);
    ErrTap::recordQuery('select 1', 1);
    $counts = (new \ReflectionProperty(ErrTap::class, 'queryCounts'))->getValue();
    check(count($counts) === 500 && $counts['select 1'] === 2, 'query counter cap preserves existing keys');
    echo "cooldown checks OK\n";
}

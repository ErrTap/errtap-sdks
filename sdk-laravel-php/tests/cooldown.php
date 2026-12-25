<?php
// Simulate cURL, no network. Test actual transport path and deterministic parsing.
namespace ErrTap {
    $calls = [];
    $responses = [];
    function curl_init($url) { return (object) ['url' => $url, 'options' => []]; }
    function curl_setopt_array($ch, $options) { $ch->options = $options; return true; }
    function curl_exec($ch) {
        global $calls, $responses;
        $calls[] = $ch->url;
        $response = array_shift($responses) ?? [202, null];
        $ch->status = $response[0];
        $fn = $ch->options[CURLOPT_HEADERFUNCTION];
        $fn($ch, 'HTTP/1.1 ' . $ch->status . "\r\n");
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
    echo "cooldown checks OK\n";
}

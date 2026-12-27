import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// 'react-native' doesn't exist under plain Node: stub the one export the SDK uses.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') {
      return { url: 'data:text/javascript,export const Platform = { OS: "ios", Version: "18.0" };', shortCircuit: true };
    }
    return next(specifier, context);
  },
});

let installed;
const order = [];
const previous = (error, isFatal) => order.push(`previous:${isFatal}`);
globalThis.ErrorUtils = { getGlobalHandler: () => previous, setGlobalHandler: (h) => (installed = h) };
const sdk = await import('./index.js');

const memoryStorage = () => {
  const map = new Map();
  return { map, getItem: async (k) => map.get(k) ?? null, setItem: async (k, v) => void map.set(k, v), removeItem: async (k) => void map.delete(k) };
};
const init = (extra = {}) => sdk.init({ dsn: 'et_test', endpoint: 'https://example.test/ingest/error', ...extra });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('a fatal crash waits for its report before React Native ends the app', async () => {
  order.length = 0;
  globalThis.fetch = async () => {
    await tick(50);
    order.push('sent');
    return { ok: true, status: 202 };
  };
  init();
  installed(new Error('fatal boom'), true);
  assert.deepEqual(order, [], 'the previous (app-ending) handler must not run synchronously');
  await tick(150);
  assert.deepEqual(order, ['sent', 'previous:true']);
});

test('the wait is bounded when the network hangs', async () => {
  order.length = 0;
  const gate = Promise.withResolvers();
  globalThis.fetch = () => gate.promise;
  init();
  const t0 = Date.now();
  installed(new Error('fatal offline'), true);
  while (!order.includes('previous:true')) await tick(50);
  const waited = Date.now() - t0;
  gate.resolve({ ok: true, status: 202 });
  assert.ok(waited >= 1900 && waited < 3000, `handed off after ${waited}ms`);
});

test('with storage, a fatal that could not be sent is delivered on next launch', async () => {
  const storage = memoryStorage();
  globalThis.fetch = async () => {
    throw new TypeError('Network request failed');
  };
  init({ storage });
  installed(new Error('fatal while offline'), true);
  await tick(100);
  const saved = JSON.parse(storage.map.get('errtap:pending-fatal'));
  assert.match(saved.body, /fatal while offline/);

  const sent = [];
  globalThis.fetch = async (_url, req) => {
    sent.push(req);
    return { ok: true, status: 202 };
  };
  init({ storage }); // next launch
  await tick(50);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers['Idempotency-Key'], saved.id, 'same key, so a copy that did land is stored once');
  assert.equal(storage.map.has('errtap:pending-fatal'), false);
});

test('circular or BigInt payloads never throw out of the error handler', async () => {
  order.length = 0;
  const bodies = [];
  globalThis.fetch = async (_url, req) => {
    bodies.push(req.body);
    return { ok: true, status: 202 };
  };
  init();
  const circular = { big: 10n };
  circular.self = circular;
  sdk.logger.info('breadcrumb with a cycle', circular);
  assert.doesNotThrow(() => installed(new Error('non-fatal'), false));
  assert.deepEqual(order, ['previous:false']);
  await tick(20);
  assert.ok(bodies.every((b) => typeof b === 'string'));
  assert.match(bodies.at(-1), /\[Circular\]/);
});

test('captureException accepts whatever was thrown', () => {
  globalThis.fetch = async () => ({ ok: true, status: 202 });
  init();
  for (const thrown of [null, undefined, 'text', 7]) assert.doesNotThrow(() => sdk.captureException(thrown));
});

test('fields are cut to the backend DTO caps so the event is not rejected', async () => {
  const bodies = [];
  globalThis.fetch = async (_url, req) => {
    bodies.push(JSON.parse(req.body));
    return { ok: true, status: 202 };
  };
  init({ environment: 'e'.repeat(300) });
  sdk.logger.info('l'.repeat(10_000));
  sdk.captureException(new Error('m'.repeat(10_000)), { stacktrace: 's'.repeat(60_000), context: { big: 'c'.repeat(40 * 1024) } });
  // an unknown field the caps cannot trim forces the oversize fallback envelope
  sdk.captureMessage('f'.repeat(10_000), { extra: 'x'.repeat(300_000) });
  await tick(20);

  const [log, error, fallback] = bodies;
  assert.equal(log.message.length, 8192); // LogEventDto.message
  assert.equal(error.message.length, 2000); // ErrorEventDto.message
  assert.ok(error.stacktrace.length <= 50_000);
  assert.deepEqual(error.context, { sdkName: '@errtap/react-native', sdkVersion: '0.5.6' }); // over the 32KB metadata cap
  assert.equal(fallback.truncated, true);
  assert.ok(fallback.message.length <= 2000);
  assert.ok(fallback.environment.length <= 100);
});

test('without TextEncoder, non-ASCII context is still measured in UTF-8 bytes', async () => {
  // Hermes before React Native 0.74 has no TextEncoder; counting .length there would let a
  // context of 12,000 CJK characters (36,000 bytes) through, and the backend would 400 it.
  const encoder = globalThis.TextEncoder;
  delete globalThis.TextEncoder;
  try {
    const bodies = [];
    globalThis.fetch = async (_url, req) => {
      bodies.push(JSON.parse(req.body));
      return { ok: true, status: 202 };
    };
    init();
    sdk.captureMessage('over', { context: { notes: '中'.repeat(12_000) } });
    // well under the cap: the SDK also adds breadcrumbs to context
    sdk.captureMessage('under', { context: { notes: '中'.repeat(4_000) } });
    await tick(20);
    assert.deepEqual(bodies[0].context, { sdkName: '@errtap/react-native', sdkVersion: '0.5.6' }); // 36,000 bytes > 32KB
    assert.equal(bodies[1].context.notes.length, 4_000); // 12,000 bytes fits
  } finally {
    globalThis.TextEncoder = encoder;
  }
});

test('new app sessions carry protected identity, breadcrumbs and context, then flush buffered telemetry', async () => {
  const calls = [];
  const diagnostics = [];
  let offline = true;
  globalThis.fetch = async (_, req) => {
    calls.push({ headers: req.headers, data: JSON.parse(req.body) });
    if (offline) throw Error('offline');
    return { ok: true, status: 202 };
  };
  init({ sessions: true, scrubSensitive: true, bufferOffline: true, onDiagnostic: d => diagnostics.push(d.outcome) });
  sdk.addBreadcrumb('home', { password: 'private' });
  sdk.captureMessage('problem', { context: { sdkName: 'spoof' } });
  await tick(10);
  assert.equal(calls[0].data.message, 'errtap.session');
  const context = calls[1].data.context;
  assert.equal(context.sessionId, calls[0].data.context.sessionId);
  assert.equal(context.sdkName, '@errtap/react-native');
  assert.equal(context.breadcrumbs[0].data.password, '[redacted]');
  assert.ok(diagnostics.includes('buffered'));
  offline = false;
  await sdk.flush();
  assert.equal(calls.length, 4);
  for (const original of calls.slice(0, 2)) {
    const replay = calls.slice(2).find(call => call.data.message === original.data.message);
    assert.equal(replay.headers['Idempotency-Key'], original.headers['Idempotency-Key']);
  }
});

test('stored fatal retains the retry window and key across launches, then flushes once', async t => {
  let now = 30_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  const sent = [];
  globalThis.fetch = async (_url, req) => {
    sent.push(req.headers['Idempotency-Key']);
    return sent.length === 1
      ? { ok: false, status: 429, headers: new Headers({ 'Retry-After': '30' }) }
      : { ok: true, status: 202 };
  };
  init({ storage });
  installed(Error('slow down'), true);
  await tick(10);
  init({ storage });
  await tick(10);
  assert.equal(sent.length, 1);
  assert.ok(storage.map.has('errtap:pending-fatal'));
  now += 30_000;
  await Promise.all([sdk.flush(), sdk.flush()]);
  assert.deepEqual(sent, [sent[0], sent[0]]);
  assert.equal(storage.map.has('errtap:pending-fatal'), false);
});

test('a saved crash survives repeated quota rechecks and recovers on the original key', async t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  const keys = [];
  globalThis.fetch = async (_url, req) => {
    keys.push(req.headers['Idempotency-Key']);
    return keys.length <= 5
      ? { ok: false, status: 429, headers: new Headers({ 'Retry-After': '518400', 'X-ErrTap-Intake-Reason': 'monthly_quota' }) }
      : { ok: true, status: 202 };
  };
  init({ storage });
  installed(Error('quota crash'), true);
  await sdk.flush();
  for (let i = 1; i <= 5; i++) {
    const pending = JSON.parse(storage.map.get('errtap:pending-fatal'));
    assert.equal(pending.attempts, 0);
    assert.equal(pending.retryAt, now + 3600_000);
    now += 3599_999;
    init({ storage });
    await sdk.flush();
    assert.equal(keys.length, i);
    now++;
    await Promise.all([sdk.flush(), sdk.flush()]);
  }
  assert.equal(keys.length, 6);
  assert.equal(new Set(keys).size, 1);
  assert.equal(storage.map.size, 0);
});

test('stored fatals expire and never cross projects', async t => {
  let now = 30_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  let sends = 0;
  globalThis.fetch = async () => { sends++; throw Error('unavailable'); };
  init({ storage });
  installed(Error('offline'), true);
  await tick(10);
  init({ storage, dsn: 'et_other' });
  await tick(10);
  assert.equal(sends, 1);
  now += 7 * 86400_000;
  init({ storage });
  await tick(10);
  assert.equal(sends, 1);
  assert.equal(storage.map.has('errtap:pending-fatal'), false);
});

test('a URL DSN works with the URL that React Native ships before 0.80', async t => {
  const original = globalThis.URL;
  t.after(() => { globalThis.URL = original; });
  globalThis.URL = class {
    get username() { throw new Error('URL.username is not implemented'); }
    get origin() { throw new Error('URL.origin is not implemented'); }
  };
  const sent = [];
  globalThis.fetch = async (url, req) => { sent.push([url, req.headers.Authorization]); return { ok: true, status: 202 }; };
  sdk.init({ dsn: 'https://et_abc@Ingest.example.test:8443/1' });
  sdk.captureException(Error('old runtime'));
  await tick(10);
  assert.deepEqual(sent, [['https://ingest.example.test:8443/ingest/error', 'DSN et_abc']]);
});

test('an unusable DSN warns instead of failing silently', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  sdk.init({ dsn: 'https://missing-key.example.test/1' });
  assert.equal(warn.mock.callCount(), 1);
  sdk.init({});
  assert.equal(warn.mock.callCount(), 1);
});

test('rejects an incomplete host instead of truncating the destination', () => {
  assert.equal(sdk.resolveDsn('https://et_example@api .invalid/1'), null);
});

test('rejects a nonnumeric port', () => {
  assert.equal(sdk.resolveDsn('https://et_example@example.invalid:badport/1'), null);
});

test('matches the shared SDK for valid URL DSNs and bare keys on both URL runtimes', async t => {
  const { resolveDsn } = await import('../sdk-js/core.js');
  const cases = [
    ['https://et_key@Ingest.example.test/1'],
    ['HTTPS://et_key@Ingest.example.test:443/2'],
    ['http://et_k%65y@localhost:4000/1'],
    ['https://et_abc@my-ingest.example.test:65535'],
    ['http://et_abc@127.0.0.1:80/42'],
    ['http://et_abc@[::1]:4000/42'],
    ['https://et_abc@[2001:db8::1]/5'],
    ['et_test', 'https://example.test:8443/custom/error?env=qa'],
    ['https://et_key@ingest.example.test/7', 'http://localhost:4000/ingest/error'],
  ];
  const expected = cases.map(args => resolveDsn(...args));
  const original = globalThis.URL;
  t.after(() => { globalThis.URL = original; });
  for (const implementation of [original, class {
    get username() { throw new Error('URL.username is not implemented'); }
    get origin() { throw new Error('URL.origin is not implemented'); }
  }]) {
    globalThis.URL = implementation;
    for (const [i, args] of cases.entries()) {
      assert.ok(expected[i]);
      assert.deepEqual(sdk.resolveDsn(...args), expected[i]);
    }
  }
});

test('malformed DSNs and overrides disable delivery and issue one generic warning per init', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 202 }));
  const url = 'https://et_key@api.example.test/1';
  const invalid = [
    ...['', '.example', 'example..test', '-bad.test', 'bad-.test', 'api .test', 'example.test\\extra',
      'api:0', 'api:65536', 'api:-1', 'api:', 'api:80:80', 'api:badport', 'api:4.2', 'api:12abc',
      '127.0.0.256', '127.1', '127.00.0.1', '::1', '[1234]', '[:::]', '[1::2::3]', '[::1]:bad',
      'api@test.invalid', 'api.test\n', 'a'.repeat(64) + '.test'].map(host => ['https://et_key@' + host + '/1']),
    ['https://et_%00@api.test/1'], ['https://et_%%@api.test/1'], ['ftp://et_key@api.test/1'],
    ['https://api.test/1', 'https://example.test/ingest/error'], ['et_key'], ['et_bad key', 'http://localhost/ingest/error'],
    ['et_key', 'https://api.test:99999/ingest/error'], [url, 'https://api .test/ingest/error'],
    [url, 'https://other@api.test/ingest/error'], [url, '/ingest/error'], [url, 123], [42], [{}],
  ];
  init();
  for (const [dsn, endpoint] of invalid) {
    assert.equal(sdk.resolveDsn(dsn, endpoint), null, String(dsn));
    assert.doesNotThrow(() => sdk.init({ dsn, endpoint, sessions: true }));
    sdk.captureMessage('disabled');
    sdk.logger.info('disabled');
  }
  await sdk.flush();
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(warn.mock.callCount(), invalid.length);
  for (const call of warn.mock.calls) {
    assert.deepEqual(call.arguments, ['[ErrTap] Invalid DSN. Error reporting is off.']);
  }
});

test('legacy unclassified delays stay local to the stored crash after upgrade', async t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  storage.map.set('errtap:pending-fatal', JSON.stringify({
    key: 'et_test', endpoint: 'https://example.test/ingest/error', id: 'old',
    body: JSON.stringify({ message: 'old crash' }), retryAt: now + 6 * 86400_000, createdAt: now, attempts: 1,
  }));
  const sent = [];
  globalThis.fetch = async (_, req) => {
    sent.push(req.headers['Idempotency-Key']);
    return { ok: true, status: 202 };
  };
  init({ storage });
  await sdk.flush();
  now += 5 * 86400_000;
  await sdk.flush();
  sdk.captureMessage('new');
  await tick(10);
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0], 'old');
  assert.equal(storage.map.size, 1);
  now += 86400_000;
  await sdk.flush();
  assert.equal(sent[1], 'old');
  assert.equal(storage.map.size, 0);
});

test('fatal capture has a reserved slot and busy flushes never exhaust the saved attempt budget', async () => {
  const storage = memoryStorage();
  const gate = Promise.withResolvers();
  const sent = [];
  globalThis.fetch = async (_, req) => {
    sent.push(req.headers['Idempotency-Key']);
    return gate.promise;
  };
  init({ storage });
  await sdk.flush();
  for (let i = 0; i < 100; i++) sdk.captureMessage(String(i));
  assert.equal(sent.length, 99);
  installed(Error('fatal'), true);
  await tick(10);
  assert.equal(sent.length, 100);
  installed(Error('new fatal'), true);
  const flushing = Array.from({ length: 5 }, () => sdk.flush());
  await tick();
  const pending = JSON.parse(storage.map.get('errtap:pending-fatal'));
  assert.equal(sent.length, 100);
  assert.equal(pending.attempts, 0);
  assert.equal(JSON.parse(pending.body).message, 'new fatal');
  gate.resolve({ ok: true, status: 202 });
  await Promise.all(flushing);
  await tick(10);
  await sdk.flush();
  assert.equal(sent.length, 101);
  assert.equal(sent.at(-1), pending.id);
  assert.equal(storage.map.size, 0);
});

test('four genuine failed attempts remove the stored crash', async () => {
  const storage = memoryStorage();
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw Error('offline'); };
  init({ storage });
  installed(Error('crash'), true);
  for (let i = 0; i < 5; i++) await sdk.flush();
  assert.equal(attempts, 4);
  assert.equal(storage.map.size, 0);
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, test } from 'node:test';
import * as browser from '@errtap/browser';
import * as node from '@errtap/node';
import * as next from '@errtap/next/client';
import * as server from '@errtap/next/server';
import * as nest from '@errtap/nestjs';
import { requestContext, withRequest } from '@errtap/node/request.js';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') {
      return { url: 'data:text/javascript,export const Platform = { OS: "ios", Version: "18" };', shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const native = await import('@errtap/react-native');
const cfg = { dsn: 'https://et_test@example.test/1', exitOnFatal: false };
const originalFetch = globalThis.fetch;
const calls = [];
const accepted = { ok: true, status: 202 };
const rateLimit = (seconds, reason) => ({
  ok: false, status: 429,
  headers: new Headers({ 'Retry-After': seconds, ...(reason && { 'X-ErrTap-Intake-Reason': reason }) }),
});
function setOffline(t) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  t.after(() => Object.defineProperty(globalThis, 'navigator', saved));
}
const tick = () => new Promise(resolve => setImmediate(resolve));
let answer;
beforeEach(() => {
  calls.length = 0;
  answer = () => accepted;
  globalThis.fetch = async (url, req) => {
    const call = { url, id: req.headers['Idempotency-Key'], ...JSON.parse(req.body) };
    calls.push(call);
    return answer(call);
  };
});
afterEach(() => { globalThis.fetch = originalFetch; });

for (const [name, sdk] of [['node', node], ['next/server', server], ['nestjs', nest]]) {
  for (const getContext of [undefined, requestContext]) {
    test(name + ' links feedback only inside the capturing request, getContext=' + !!getContext, async () => {
      sdk.init({ ...cfg, getContext, beforeSend: e => e.message === 'filtered' ? null : e });
      answer = call => call.message === 'rejected' ? { ok: false, status: 400 } : accepted;
      await Promise.all(['one', 'two'].map(label => withRequest({ requestId: label }, async () => {
        await sdk.captureMessage(label);
        await tick();
        const id = calls.find(c => c.message === label).id;
        assert.equal(sdk.lastEventId(), id);
        await sdk.captureFeedback({ message: label + '-note' });
        assert.equal(calls.find(c => c.message === label + '-note').eventId, id);
        await sdk.captureMessage('filtered');
        assert.equal(sdk.lastEventId(), undefined);
        await sdk.captureMessage('ok');
        await sdk.captureException(Error('rejected'));
        assert.equal(sdk.lastEventId(), undefined);
        await sdk.captureFeedback({ message: label + '-after' });
        assert.equal(calls.find(c => c.message === label + '-after').eventId, undefined);
      })));
      await sdk.captureMessage('unscoped');
      await sdk.captureFeedback({ message: 'unlinked' });
      assert.equal(calls.at(-1).eventId, undefined);
      await sdk.captureFeedback({ message: 'explicit', eventId: 'chosen' });
      assert.equal(calls.at(-1).eventId, 'chosen');
    });
  }
}

test('feedback strips query and fragment from page and explicit URLs and preserves contact fields', async () => {
  globalThis.location = { href: 'https://example.test/login?code=private#private' };
  try {
    for (const sdk of [browser, next, node, server, nest]) {
      for (const scrubSensitive of [false, true]) {
        sdk.init({ ...cfg, scrubSensitive });
        await sdk.captureFeedback({ message: 'form' });
        assert.equal(calls.at(-1).url, 'https://example.test/login');
        await sdk.captureFeedback({ message: 'form', url: '/invite#private?private', email: 'contact@example.test' });
        assert.equal(calls.at(-1).url, '/invite');
        assert.equal(calls.at(-1).email, 'contact@example.test');
      }
    }
  } finally { delete globalThis.location; }
});

for (const [name, sdk] of [['browser', browser], ['node', node], ['next', next], ['next/server', server], ['nestjs', nest], ['react-native', native]]) {
  test(name + ' reclaims space from queued logs and flushes errors independently', async t => {
    setOffline(t);
    sdk.init({ ...cfg, bufferOffline: true, deliveryStats: true });
    for (let i = 0; i < 20; i++) await sdk.logger.info('log-' + i);
    await sdk.captureMessage('important');
    await tick();
    assert.equal(sdk.getDeliveryStats().log.evicted_for_error, 1);
    navigator.onLine = true;
    const gate = Promise.withResolvers();
    answer = call => call.message === 'log-1' ? gate.promise : accepted;
    const flushing = sdk.flush();
    await tick();
    assert.deepEqual(calls.map(c => c.message), ['important', 'log-1']);
    assert.equal(sdk.getDeliveryStats().error.accepted, 1);
    gate.resolve(accepted);
    await flushing;
    assert.deepEqual(calls.slice(1).map(c => c.message), Array.from({ length: 19 }, (_, i) => 'log-' + (i + 1)));
  });

  test(name + ' keeps offline order and keys across concurrent flushes, honors pauses per endpoint', async t => {
    let now = 10000;
    t.mock.method(Date, 'now', () => now);
    setOffline(t);
    sdk.init({ ...cfg, bufferOffline: true, deliveryStats: true });
    for (const message of ['one', 'two', 'three']) await sdk.captureMessage(message);
    await sdk.logger.info('log');
    await tick();
    assert.equal(calls.length, 0);
    navigator.onLine = true;
    answer = call => call.message === 'one' ? rateLimit('2') : accepted;
    await Promise.all([sdk.flush(), sdk.flush()]);
    assert.deepEqual(calls.map(c => c.message), ['one', 'log']);
    answer = () => accepted;
    now += 1999;
    await sdk.flush();
    assert.equal(calls.length, 2);
    now += 1;
    await sdk.flush();
    assert.deepEqual(calls.map(c => c.message), ['one', 'log', 'one', 'two', 'three']);
    assert.equal(calls[0].id, calls[2].id);
    const stats = sdk.getDeliveryStats();
    assert.equal(stats.error.accepted, 3);
    assert.equal(stats.error.rate_limited, 1);
    assert.equal(stats.log.accepted, 1);
    stats.error.accepted = 100;
    assert.equal(sdk.getDeliveryStats().error.accepted, 3);
    sdk.init(cfg);
    assert.equal(sdk.getDeliveryStats(), undefined);
  });
}

for (const [name, sdk] of [['browser', browser], ['react-native', native]]) {
  test(name + ' bounds offline queue size, age, retry rounds and long rate windows', async t => {
    let now = 10000;
    t.mock.method(Date, 'now', () => now);
    setOffline(t);
    sdk.init({ ...cfg, bufferOffline: true, deliveryStats: true });
    for (let n = 0; n < 21; n++) await sdk.captureMessage('m' + n);
    await tick();
    assert.equal(sdk.getDeliveryStats().error.buffer_full, 1);
    navigator.onLine = true;
    answer = () => rateLimit('1');
    for (let i = 0; i < 4; i++) { await sdk.flush(); now += 200_000; }
    assert.equal(sdk.getDeliveryStats().error.attempt_limit, 1);
    assert.deepEqual(calls.map(c => c.message), Array(4).fill('m0'));
    now += 3600_000;
    await sdk.flush();
    assert.equal(sdk.getDeliveryStats().error.expired, 19);
    answer = () => rateLimit('86400', 'priority_reserve');
    await sdk.captureMessage('quota');
    await tick();
    now += 3600_001;
    await sdk.captureMessage('hourly-probe');
    await tick();
    await sdk.flush();
    assert.equal(calls.length, 6);
    assert.equal(sdk.getDeliveryStats().error.retry_window_exceeded, 2);
  });
  test(name + ' abandons the old queue on re-initialization during a flush', async t => {
    setOffline(t);
    sdk.init({ ...cfg, bufferOffline: true });
    await sdk.captureMessage('old');
    await sdk.captureMessage('also old');
    await tick();
    navigator.onLine = true;
    const gate = Promise.withResolvers();
    answer = () => gate.promise;
    const pending = sdk.flush();
    await tick();
    sdk.init({ ...cfg, dsn: 'https://et_other@other.test/2', bufferOffline: true });
    gate.resolve(rateLimit('3600'));
    await pending;
    answer = () => accepted;
    await sdk.captureMessage('new');
    await tick();
    await sdk.flush();
    assert.deepEqual(calls.map(c => c.message), ['old', 'new']);
  });
}

test('late server completions cannot revive a superseded request reference', async () => {
  node.init({ ...cfg, beforeSend: event => event.message === 'filtered' ? null : event });
  const gate = Promise.withResolvers();
  answer = () => gate.promise;
  await withRequest({}, async () => {
    const pending = node.captureMessage('pending');
    assert.equal(node.lastEventId(), undefined);
    await node.captureMessage('filtered');
    gate.resolve(accepted);
    await pending;
    assert.equal(node.lastEventId(), undefined);
    answer = () => accepted;
    await node.captureMessage('latest');
    assert.equal(node.lastEventId(), calls.at(-1).id);
    node.init(cfg);
    assert.equal(node.lastEventId(), undefined);
  });
});

test('a busy transport leaves the waiting event available for another flush', async () => {
  node.init({ ...cfg, bufferOffline: true, deliveryStats: true });
  const gate = Promise.withResolvers();
  answer = () => gate.promise;
  const pending = Array.from({length: 99}, (_, index) => node.captureMessage(String(index)));
  await node.captureMessage('waiting');
  const flushing = node.flush();
  await tick();
  assert.equal(calls.length, 99);
  assert.equal(node.getDeliveryStats().error.buffered, 1);
  gate.resolve(accepted);
  await Promise.all([...pending, flushing]);
  await node.flush();
  assert.equal(calls.length, 100);
  assert.equal(calls.at(-1).message, 'waiting');
});

test('HTTP-date pause retains the first request and an unrelated log remains deliverable', async t => {
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  browser.init({ ...cfg, bufferOffline: true });
  answer = () => rateLimit(new Date(now + 2000).toUTCString());
  await browser.captureMessage('first');
  answer = () => accepted;
  await browser.captureMessage('second');
  await browser.logger.info('log');
  assert.deepEqual(calls.map(c => c.message), ['first', 'log']);
  now += 2000;
  await browser.flush();
  assert.deepEqual(calls.map(c => c.message), ['first', 'log', 'first', 'second']);
  assert.equal(calls[0].id, calls[2].id);
});

for (const [name, sdk] of [['browser', browser], ['node', node], ['react-native', native]]) {
  test(name + ' resumes within an hour of a monthly quota reply', async t => {
    let now = 10000;
    t.mock.method(Date, 'now', () => now);
    sdk.init(cfg);
    answer = () => rateLimit(String(20 * 86400), 'monthly_quota');
    await sdk.captureMessage('over quota');
    await tick();
    answer = () => accepted;
    now += 3599_000;
    await sdk.captureMessage('paused');
    await tick();
    assert.equal(calls.length, 1);
    now += 1000;
    await sdk.captureMessage('upgraded');
    await tick();
    assert.equal(calls.at(-1).message, 'upgraded');
  });

  test(name + ' respects long non-quota windows', async t => {
    let now = 10000;
    t.mock.method(Date, 'now', () => now);
    sdk.init(cfg);
    answer = () => rateLimit('7200');
    await sdk.captureMessage('throttled');
    await tick();
    answer = () => accepted;
    now += 7199_000;
    await sdk.captureMessage('still paused');
    await tick();
    assert.equal(calls.length, 1);
    now += 1000;
    await sdk.captureMessage('retry');
    await tick();
    assert.equal(calls.at(-1).message, 'retry');
  });

  test(name + ' backs off a failing item without starving later reports', async t => {
    let now = 10000;
    t.mock.method(Date, 'now', () => now);
    sdk.init({ ...cfg, bufferOffline: true, deliveryStats: true });
    answer = call => call.message === 'poison' ? { ok: false, status: 503 } : accepted;
    await sdk.captureMessage('poison');
    await tick();
    const failedCalls = calls.length;
    for (let i = 0; i < 24; i++) {
      now += 5;
      await sdk.captureMessage('valid-' + i);
      await tick();
    }
    assert.equal(calls.length, failedCalls + 24);
    assert.equal(sdk.getDeliveryStats().error.accepted, 24);
    assert.equal(sdk.getDeliveryStats().error.buffer_full, undefined);
    answer = () => accepted;
    now += 1000;
    await Promise.all([sdk.flush(), sdk.flush()]);
    assert.equal(calls.length, failedCalls + 25);
    assert.equal(calls.at(-1).id, calls[0].id);
  });

  for (const [kind, down] of [['network', () => { throw new TypeError('down'); }], ['503', () => ({ ok: false, status: 503 })]]) {
    test(name + ' keeps every buffered error through a short ' + kind + ' outage', async () => {
      sdk.init({ ...cfg, bufferOffline: true });
      answer = down;
      const messages = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'];
      for (const message of messages) { await sdk.captureMessage(message); await tick(); }
      calls.length = 0;
      answer = () => accepted;
      await sdk.flush();
      assert.deepEqual(calls.map(c => c.message).sort(), messages);
    });
  }
}

test('an explicit flush waits for an automatic retry and picks up skipped items exactly once', async t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  native.init({ ...cfg, bufferOffline: true });
  answer = () => ({ ok: false, status: 503 });
  native.captureMessage('first');
  await tick();
  now += 100;
  native.captureMessage('second');
  await tick();
  now += 1000;
  const gate = Promise.withResolvers();
  answer = call => call.message === 'first' ? gate.promise : accepted;
  native.captureMessage('third');
  await tick();
  const waiting = Promise.all([native.flush(), native.flush()]);
  answer = () => accepted;
  gate.resolve({ ok: false, status: 503 });
  await waiting;
  assert.equal(calls.filter(c => c.message === 'third').length, 1);
  assert.equal(calls.filter(c => c.message === 'second').length, 2);
  assert.equal(calls.at(-1).message, 'first');
  assert.equal(calls.at(-1).id, calls[0].id);
});

test('a wrapper that hides the transport bypass does not make the SDK trace itself', async () => {
  for (const sdk of [browser, node, native]) {
    calls.length = 0;
    const plain = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async (url, init) => {
      if (++requests > 20) throw Error('loop');
      return url === 'https://app.test/' ? accepted : plain(url, init);
    };
    sdk.init(cfg);
    const inner = sdk.instrumentFetch(globalThis.fetch);
    globalThis.fetch = (...args) => inner(...args);
    await fetch('https://app.test/');
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(requests, 2, 'one app request and one span');
    globalThis.fetch = plain;
  }
});

test('a suppressed repeat keeps the link to the browser error already sent', async () => {
  browser.init(cfg);
  const error = Error('same');
  await browser.captureException(error);
  const id = browser.lastEventId();
  assert.ok(id);
  await browser.captureException(error);
  assert.equal(calls.length, 1);
  assert.equal(browser.lastEventId(), id);
});

test('evicting a queued log during a flush skips its snapshot without removing a newer entry', async t => {
  setOffline(t);
  node.init({ ...cfg, bufferOffline: true });
  for (let i = 0; i < 20; i++) await node.logger.info('log-' + i);
  navigator.onLine = true;
  const gate = Promise.withResolvers();
  answer = call => call.message === 'log-0' ? gate.promise : accepted;
  const flushing = node.flush();
  await tick();
  navigator.onLine = false;
  await node.captureMessage('new');
  navigator.onLine = true;
  gate.resolve(accepted);
  await flushing;
  await node.flush();
  assert.equal(calls.length, 20);
  assert.equal(calls[0].message, 'log-0');
  assert.equal(calls[1].message, 'log-2');
  assert.equal(calls.at(-1).message, 'new');
});

for (const [name, sdk] of [['browser', browser], ['next/client', next]]) {
  test(name + ' clears unsuccessful feedback links and lets the same error retry', async t => {
    let now = 10_000;
    t.mock.method(Date, 'now', () => now);
    for (const rejection of [{ ok: false, status: 400 }, rateLimit('5')]) {
      sdk.init(cfg);
      answer = () => rejection;
      const error = Error('bad');
      const sending = sdk.captureException(error);
      const id = sdk.lastEventId();
      assert.ok(id);
      await sdk.captureException(error);
      await sending;
      assert.equal(sdk.lastEventId(), undefined);
      answer = () => accepted;
      await sdk.captureFeedback({ message: 'note' });
      assert.equal(calls.at(-1).eventId, undefined);
      now += 5000;
      await sdk.captureException(error);
      assert.notEqual(sdk.lastEventId(), id);
      assert.equal(sdk.lastEventId(), calls.at(-1).id);
    }
    assert.equal(calls.length, 6);
  });

  test(name + ' clears dropped and expired ids, preserving a newer accepted capture', async t => {
    const gate = Promise.withResolvers();
    sdk.init(cfg);
    answer = () => gate.promise;
    const sending = sdk.captureMessage('old');
    answer = () => accepted;
    await sdk.captureMessage('new');
    gate.resolve({ ok: false, status: 400 });
    await sending;
    assert.equal(sdk.lastEventId(), calls.at(-1).id);
    setOffline(t);
    let now = 10_000;
    t.mock.method(Date, 'now', () => now);
    sdk.init({ ...cfg, bufferOffline: true });
    for (let i = 0; i < 20; i++) await sdk.captureMessage('queued-' + i);
    const last = sdk.lastEventId();
    assert.ok(last);
    await sdk.captureMessage('dropped');
    assert.equal(sdk.lastEventId(), undefined);
    await sdk.captureMessage('queued-19');
    assert.equal(sdk.lastEventId(), last);
    now += 3600_000;
    await sdk.flush();
    assert.equal(sdk.lastEventId(), undefined);
  });
}

test('a previous automatic log retry does not block an explicit error retry', async t => {
  setOffline(t);
  node.init({ ...cfg, bufferOffline: true });
  await node.logger.info('log');
  const gate = Promise.withResolvers();
  answer = call => call.message === 'log' ? gate.promise : accepted;
  navigator.onLine = true;
  await node.captureMessage('trigger');
  await tick();
  navigator.onLine = false;
  await node.captureMessage('queued');
  navigator.onLine = true;
  const retry = node.flush();
  await tick();
  assert.deepEqual(calls.map(c => c.message), ['trigger', 'log', 'queued']);
  gate.resolve(accepted);
  await retry;
  assert.equal(calls.length, 3);
});

for (const [name, sdk] of Object.entries({ browser, node, native, server, nest })) {
  test(name + ' waits for sends and handles shared references, cycles and unusual exceptions', async () => {
    sdk.init(cfg);
    const user = { id: '42' };
    const context = { actor: user };
    context.self = context;
    const gate = Promise.withResolvers();
    answer = () => gate.promise;
    sdk.captureMessage('shared', { user, context });
    let done = false;
    const wait = sdk.flush().then(() => { done = true; });
    await tick();
    assert.equal(done, false);
    gate.resolve(accepted);
    await wait;
    assert.deepEqual(calls[0].user, user);
    assert.deepEqual(calls[0].context.actor, user);
    assert.equal(calls[0].context.self.self, '[Circular]');
    answer = () => accepted;
    sdk.captureException(Object.create(null));
    sdk.captureException({ get message() { throw Error(); }, get stack() { throw Error(); }, name: 'Custom' });
    await sdk.flush();
    assert.equal(calls.length, 3);
  });
}

test('disabled node adapters leave host listeners intact, including on re-init', () => {
  node.init({});
  for (const sdk of [server, nest, node]) {
    const original = ['uncaughtException', 'unhandledRejection'].map(name => process.listeners(name));
    sdk.init(cfg);
    sdk.init({ dsn: '' });
    assert.deepEqual(['uncaughtException', 'unhandledRejection'].map(name => process.listeners(name)), original);
  }
});

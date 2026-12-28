import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, test } from 'node:test';
import * as browser from '@errtap/browser';
import * as node from '@errtap/node';
import * as next from '@errtap/next/client';
import * as server from '@errtap/next/server';
import * as nest from '@errtap/nestjs';
import { addBreadcrumb, requestContext, requestMiddleware, withRequest } from '@errtap/node/request.js';

const cfg = { dsn: 'https://et_key@example.test/1', release: 'r1', environment: 'test', exitOnFatal: false };
const traceId = 'ab'.repeat(16);
const traceparent = '00-' + traceId + '-' + 'cd'.repeat(8) + '-01';
const calls = [];
const original = globalThis.fetch;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, req) => {
    calls.push({ url, req, data: req?.body && JSON.parse(req.body) });
    return { ok: true, status: 202 };
  };
});
afterEach(() => { globalThis.fetch = original; });

for (const [sdk, folder] of [[browser, 'js-browser'], [node, 'node'], [next, 'next'], [server, 'next'], [nest, 'nestjs']]) {
  test('stamps the packaged ' + folder + ' identity after hooks on errors and logs', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../sdk-' + folder + '/package.json', import.meta.url)));
    sdk.init({ ...cfg, beforeSend: event => ({ ...event, context: { ...event.context, sdkVersion: 'old' } }) });
    await sdk.captureMessage('test', { context: { sdkName: 'spoof' } });
    await sdk.logger.info('test', { sdkName: 'spoof' });
    await sdk.captureMessage('large', { context: { big: 'x'.repeat(100_000) } });
    assert.equal(calls.length, 3);
    for (const { data } of calls) {
      assert.equal(data.context.sdkName, pkg.name);
      assert.equal(data.context.sdkVersion, pkg.version);
      assert.equal(data.release, 'r1');
      assert.equal(data.environment, 'test');
    }
  });
}

test('scrubs a detached copy before filtering and keeps breadcrumb history bounded', async () => {
  const diagnostics = [];
  const data = { nested: { api_key: 'private' }, url: '/api?token=1' };
  browser.init({ ...cfg, onDiagnostic: d => diagnostics.push(d.outcome),
    beforeSend(event) {
      if (event.message === 'drop') return null;
      if (event.message === 'throw') throw Error();
      event.context.headers = { authorization: ['private'] };
      return event;
    },
    getContext: () => ({ requestId: 'request', user: { id: 42 } }),
  });
  for (let i = 0; i < 30; i++) browser.addBreadcrumb('action-' + i, { token: 'private' });
  await browser.captureMessage('drop');
  await browser.logger.info('throw');
  await browser.captureMessage('report', { context: data });
  assert.deepEqual(diagnostics, ['filtered', 'hook_failed', 'accepted']);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].req.body.includes('private'));
  assert.equal(calls[0].data.context.url, '/api');
  assert.equal(calls[0].data.context.headers.authorization, '[redacted]');
  assert.equal(calls[0].data.context.breadcrumbs.length, 20);
  assert.equal(calls[0].data.context.breadcrumbs[0].message, 'action-10');
  assert.equal(calls[0].data.user.id, 42);
  assert.equal(data.nested.api_key, 'private');
});

test('sessions opt in and one init uses one anonymous ID across logs and events', async () => {
  browser.init(cfg);
  assert.equal(calls.length, 0);
  browser.init({ ...cfg, sessions: true });
  await browser.captureMessage('crash', { level: 'fatal', context: { big: 'x'.repeat(40000) } });
  assert.equal(calls[0].data.message, 'errtap.session');
  assert.match(calls[0].data.context.sessionId, /^[a-f0-9]{32}$/);
  assert.equal(calls[0].data.context.sessionId, calls[1].data.context.sessionId);
  browser.init({ ...cfg, sessions: true });
  assert.notEqual(calls[0].data.context.sessionId, calls[2].data.context.sessionId);
});

test('offline buffer preserves idempotency, respects opt-in and forgets previous projects', async () => {
  const events = [];
  const save = globalThis.fetch;
  const ids = new Set();
  globalThis.fetch = async (_url, req) => { ids.add(req.headers['Idempotency-Key']); throw Error('offline'); };
  browser.init({ ...cfg, bufferOffline: true, onDiagnostic: d => events.push(d.outcome) });
  await browser.captureMessage('offline');
  assert.deepEqual(events, ['unavailable', 'buffered']);
  globalThis.fetch = save;
  await Promise.all([browser.flush(), browser.flush()]);
  assert.equal(calls.length, 1);
  assert.equal(ids.size, 1);
  assert.ok(ids.has(calls[0].req.headers['Idempotency-Key']));
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    await browser.captureMessage('old');
    browser.init({ ...cfg, dsn: 'https://et_other@elsewhere.test/2' });
  } finally { Object.defineProperty(globalThis, 'navigator', nav); }
  await browser.flush();
  assert.equal(calls.length, 1);
});

test('a wrapped fetch propagates only to selected origins and never traces its own transport', async () => {
  browser.init({ ...cfg, getContext: () => ({ traceId }) });
  globalThis.fetch = browser.instrumentFetch(globalThis.fetch, { propagateTo: ['https://shop.test'] });
  await fetch('https://shop.test/checkout?private');
  await fetch('https://unknown.test/checkout?private');
  await fetch('https://shop.test/checkout?private', { headers: { traceparent } });
  assert.equal(calls.length, 6);
  assert.equal(calls[0].req.headers.get('traceparent'), '00-' + traceId + '-' + calls[1].data.context.spanId + '-01');
  assert.equal(calls[2].req, undefined);
  assert.equal(calls[4].req.headers.traceparent, traceparent);
  assert.ok(calls.filter(c => c.data).every(c => !c.req.body.includes('private')));
  assert.equal(calls[1].data.context.operation, 'http.client');
});

test('isolates simultaneous requests, breadcrumbs and spans, including aborted responses', async () => {
  node.init({ ...cfg, getContext: requestContext });
  const a = withRequest({ requestId: 'one' }, async () => {
    addBreadcrumb('first');
    await new Promise(resolve => setImmediate(resolve));
    await node.captureMessage('first request');
  });
  const b = withRequest({ requestId: 'two' }, async () => {
    addBreadcrumb('second');
    await node.captureMessage('second request');
  });
  await Promise.all([a, b]);
  assert.deepEqual(calls.map(c => c.data.context.requestId), ['two', 'one']);
  assert.deepEqual(calls.map(c => c.data.context.breadcrumbs[0].message), ['second', 'first']);
  const response = new EventEmitter();
  requestMiddleware('orders')({ method: 'POST', headers: { traceparent } }, response, () => {
    assert.equal(requestContext().traceId, traceId);
  });
  response.emit('close');
  response.emit('finish');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].data.context.status, 'error');
  assert.equal(calls[2].data.context.traceId, traceId);
  assert.deepEqual(requestContext(), {});
});

test('server wrappers isolate request headers, track custom spans once, send check-ins without DSNs', async () => {
  server.init(cfg);
  await server.onRequestError(Error('test'), { headers: { traceparent, 'x-request-id': 'req1', authorization: 'secret-header-value' }, path: '/item?secret-query-value' });
  assert.equal(calls[0].data.context.traceId, traceId);
  assert.equal(calls[0].data.context.requestId, 'req1');
  assert.ok(!calls[0].req.body.includes('secret-header-value'));
  assert.equal(calls[0].data.url, '/item');
  const span = server.startSpan('catalog', 'db.query', calls[0].data.context);
  await span.end();
  await span.end();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].data.context.operation, 'db.query');
  assert.equal(calls[1].data.context.traceId, traceId);
  assert.equal(await server.checkIn('https://example.test/ingest/heartbeat/token', { status: 'failure', runId: 'test', durationMs: 123 }), true);
  assert.equal(calls[2].req.headers.Authorization, undefined);
  assert.deepEqual(calls[2].data, { status: 'failure', runId: 'test', durationMs: 123 });
});

for (const [sdk, folder, adapter] of [[node, 'node', 'next'], [browser, 'js-browser', 'next'], [node, 'node', 'nestjs']]) {
  test(folder + ' never infers a ' + adapter + ' wrapper version from its transport', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../sdk-' + folder + '/package.json', import.meta.url)));
    for (const version of [undefined, '0.8.9']) {
      sdk.init(cfg, adapter, version);
      await sdk.captureMessage('test', { context: { sdkVersion: 'wrong', transportVersion: 'wrong' } });
      const { context } = calls.at(-1).data;
      assert.equal(context.sdkName, '@errtap/' + adapter);
      assert.equal(context.sdkVersion, version);
      assert.equal(context.transportName, pkg.name);
      assert.equal(context.transportVersion, pkg.version);
    }
  });
}

test('bounds repeated large values without losing the error', async () => {
  node.init(cfg);
  const branch = { data: 'x'.repeat(64 * 1024) };
  await node.captureMessage('large graph', { context: { branches: Array(100).fill(branch) } });
  assert.equal(calls[0].data.message, 'large graph');
  assert.equal(calls[0].data.context.branches, undefined);
});

for (const [name, sdk] of [['node', node], ['browser', browser]]) {
  test(name + ' masks nested fields by default and honors an explicit opt-out', async () => {
    for (const optOut of [false, true]) {
      sdk.init({ ...cfg, ...(optOut ? { scrubSensitive: false } : {}) });
      await sdk.captureMessage('privacy', { context: { nested: [{ password: 'marker', api_key: 'marker' }] }, url: '/order?id=marker' });
      assert.equal(calls.at(-1).req.body.includes('marker'), optOut);
      assert.equal(calls.at(-1).data.context.nested[0].password, optOut ? 'marker' : '[redacted]');
    }
  });
}

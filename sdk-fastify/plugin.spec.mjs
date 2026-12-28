import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { errtap } from './index.js';

test('reports server failures from every plugin, with the route and request ID', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    sent.push(JSON.parse(request.body));
    return { ok: true, status: 202 };
  });
  const app = Fastify();
  t.after(() => app.close());
  app.register(errtap, { dsn: 'https://et_test@example.test/1', getContext: () => ({ region: 'eu' }) });
  app.register(async (child) => {
    child.get('/orders/:id', async () => { throw new TypeError('order lookup'); });
  });
  app.get('/missing', async () => { throw Object.assign(new Error('no order'), { statusCode: 404 }); });

  const failed = await app.inject({ url: '/orders/9?token=secret', headers: { 'x-request-id': 'req-abc' } });
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.json().message, 'order lookup', 'the response is unchanged');
  assert.equal((await app.inject('/missing')).statusCode, 404);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'TypeError');
  assert.equal(sent[0].url, '/orders/:id');
  assert.equal(sent[0].tags.method, 'GET');
  assert.equal(sent[0].context.requestId, 'req-abc');
  assert.equal(sent[0].context.region, 'eu');
});

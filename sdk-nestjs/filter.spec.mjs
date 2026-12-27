import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { ErrTapExceptionFilter, ErrTapModule, init } from './index.js';

test('reports server failures but not routine 4xx responses', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, request) => {
    requests.push({ url, request });
    return { ok: true };
  };
  try {
    init({ dsn: 'et_test', endpoint: 'https://example.test/ingest/error' });
    const adapter = {
      isHeadersSent: () => false,
      reply: () => undefined,
      end: () => undefined,
    };
    const host = { getArgByIndex: () => ({}) };
    const filter = new ErrTapExceptionFilter(adapter);

    filter.catch(new BadRequestException('invalid input'), host);
    assert.equal(requests.length, 0);

    filter.catch(new InternalServerErrorException('database unavailable'), host);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('preserves GraphQL errors and skips raw framework client errors', async () => {
  const original = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_, req) => { sent.push(JSON.parse(req.body)); return { ok: true }; };
  try {
    init({ dsn: 'https://et_test@example.test/1' });
    const filter = new ErrTapExceptionFilter({ isHeadersSent: () => false, reply() {} });
    const failure = new Error('resolver');
    assert.throws(() => filter.catch(failure, { getType: () => 'graphql' }), err => err === failure);
    const host = { getArgByIndex: () => ({}) };
    filter.catch({ expose: true, status: 413, statusCode: 413, message: 'too large' }, host);
    assert.deepEqual(sent.map(value => value.message), ['resolver']);
    // Axios keeps the upstream status on the error. Nest still answers 500.
    filter.catch(Object.assign(new Error('upstream'), { status: 404 }), host);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent.map(value => value.message), ['resolver', 'upstream']);
  } finally { globalThis.fetch = original; }
});

test('leaves the default Nest filters alone without a DSN', () => {
  assert.deepEqual(ErrTapModule.forRoot({ dsn: '' }).providers, []);
});

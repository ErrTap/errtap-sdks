import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrTap } from './index.js';

test('reports component and router errors, and keeps the app handler', async (t) => {
  const sent = [];
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    sent.push(JSON.parse(request.body));
    return { ok: true, status: 202 };
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  const off = { config: {} };
  ErrTap.install(off, { dsn: undefined });
  assert.equal(off.config.errorHandler, undefined, 'without a DSN Vue keeps its own handling');

  let onRouterError;
  const app = { config: {} };
  ErrTap.install(app, {
    dsn: 'https://et_test@example.test/1',
    vitals: false,
    router: { onError: (handler) => { onRouterError = handler; } },
  });
  app.config.errorHandler(new TypeError('render'), { $options: { __name: 'CartTotal' } }, 'render function');
  onRouterError(new Error('guard'), { matched: [{ path: '/orders' }, { path: '/orders/:id' }] });
  await settle();
  assert.deepEqual(sent.map((event) => [event.type, event.message]), [['TypeError', 'render'], ['Error', 'guard']]);
  assert.equal(sent[0].context.component, 'CartTotal');
  assert.equal(sent[1].context.route, '/orders/:id');
  assert.equal(logged.mock.callCount(), 1, 'still logged, because the app has no handler');

  const own = t.mock.fn();
  const second = { config: { errorHandler: own } };
  ErrTap.install(second);
  second.config.errorHandler(new Error('second'), null, 'setup function');
  await settle();
  assert.equal(sent.length, 3);
  assert.equal(own.mock.callCount(), 1);
  assert.equal(logged.mock.callCount(), 1);
});

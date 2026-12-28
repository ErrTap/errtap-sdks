import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// Nuxt provides these two only inside a built app.
globalThis.nuxtTestConfig = { public: { errtap: { dsn: 'https://et_test@example.test/1', vitals: false, release: 1423 } } };
const stub = 'data:text/javascript,' + encodeURIComponent(`
  export const defineNuxtPlugin = (plugin) => plugin;
  export const defineNitroPlugin = (plugin) => plugin;
  export const useRuntimeConfig = () => globalThis.nuxtTestConfig;`);
registerHooks({
  resolve: (name, context, next) =>
    name === 'nuxt/app' || name === 'nitropack/runtime' ? { url: stub, shortCircuit: true } : next(name, context),
});
const { default: client } = await import('./runtime/client.js');
const { default: server } = await import('./runtime/server.js');

function capture(t) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    sent.push(JSON.parse(request.body));
    return { ok: true, status: 202 };
  });
  return sent;
}
/** The way h3 and Nuxt wrap what was thrown. */
function wrap(cause, statusCode = 500) {
  const error = new Error(cause.message, { cause });
  return Object.assign(error, { stack: cause.stack, statusCode });
}

test('server: reports the original error once and skips 4xx', async (t) => {
  const sent = capture(t);
  let onError;
  server({ hooks: { hook: (name, handler) => { if (name === 'error') onError = handler; } } });
  const event = { path: '/api/orders/9?token=secret', method: 'GET', headers: new Headers(), context: {} };

  await onError(wrap(new RangeError('api')), { event });
  await onError(wrap(new Error('not found'), 404), { event });
  await onError(new Error('loose'), { tags: ['unhandledRejection'] });
  await onError(wrap(new Error('route')), { event: { ...event, context: { matchedRoute: { path: '/api/orders/:id' } } } });
  await onError(new Error('outer', { cause: new Error('inner') }), { event });

  assert.deepEqual(sent.map((e) => [e.type, e.message, e.url]), [
    ['RangeError', 'api', '/api/orders/9'],
    ['Error', 'route', '/api/orders/:id'],
    ['Error', 'outer', '/api/orders/9'],
  ]);
});

test('client: reports an error once even when several hooks receive it', async (t) => {
  const sent = capture(t);
  const hooks = {};
  let onRouterError;
  client.setup({
    hook: (name, handler) => { hooks[name] = handler; },
    $router: { onError: (handler) => { onRouterError = handler; } },
  });
  hooks['app:created']();

  const fatal = new TypeError('fatal');
  hooks['vue:error'](fatal, { $options: { __name: 'Cart' } }, 'setup function');
  hooks['app:error'](wrap(fatal));
  onRouterError(new Error('middleware'), { matched: [{ path: '/account' }] });
  hooks['app:error'](wrap(new Error('no page'), 404));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(sent.map((e) => [e.type, e.message]), [['TypeError', 'fatal'], ['Error', 'middleware']]);
  assert.equal(sent[0].release, '1423');
  assert.equal(sent[0].context.component, 'Cart');
  assert.equal(sent[1].context.route, '/account');
});

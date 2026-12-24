// Node-only entrypoint so edge/client bundles never load node:async_hooks.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { getTraceContext, startSpan } from './index.js';
import { requestScope } from './scope.js';

const store = new AsyncLocalStorage();
requestScope.current = () => store.getStore();

/** Pass to init({ getContext: requestContext }). */
export function requestContext() {
  const current = store.getStore();
  return current ? { ...current, breadcrumbs: current.breadcrumbs.slice() } : {};
}

export function addBreadcrumb(message) {
  const scope = store.getStore();
  if (!scope) return;
  scope.breadcrumbs.push({ message: String(message).slice(0, 256), ts: Date.now() });
  if (scope.breadcrumbs.length > 20) scope.breadcrumbs.shift();
}

/** Isolate concurrent requests or jobs, also useful outside HTTP servers. */
export function withRequest(context, fn) {
  return store.run({ ...context, breadcrumbs: [] }, fn);
}

/** Express/Connect middleware. Only the supplied route label and method are recorded. */
export function requestMiddleware(name = 'request') {
  return (request, response, next) => {
    const incoming = getTraceContext(request.headers);
    incoming.requestId ??= randomUUID();
    const span = startSpan(request.method + ' ' + name, 'http.server', incoming);
    if (!span) return next();
    return withRequest(span.context, () => {
      response.once('finish', () => span.end(response.statusCode >= 400 ? 'error' : 'ok', response.statusCode));
      response.once('close', () => span.end('error'));
      return next();
    });
  };
}

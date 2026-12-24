// GENERATED from sdk-js/telemetry.js by sdk/sync.mjs
// Shared by browser, Node and React Native. All hooks run synchronously. A broken
// telemetry hook must never interrupt a host operation or send an unfiltered event.
const secret = /password|passphrase|secret|authorization|cookie|token|api[-_]?key/i;
function scrub(key, value) {
  if (secret.test(key)) return '[redacted]';
  if (typeof value === 'string' && /^(url|uri|href|referrer)$/i.test(key)) return value.split(/[?#]/, 1)[0];
  return value;
}

export function getTraceContext(headers) {
  const read = (key) => typeof headers?.get === 'function' ? headers.get(key) : headers?.[key];
  const result = {};
  const request = read('x-request-id');
  if (typeof request === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(request)) result.requestId = request;
  const raw = read('traceparent');
  if (typeof raw !== 'string') return result;
  const parent = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(raw);
  if (parent && !/^0+$/.test(parent[1]) && !/^0+$/.test(parent[2])) {
    result.traceId = parent[1];
    result.parentSpanId = parent[2];
  }
  return result;
}

function hexId(length) {
  const bytes = new Uint8Array(length / 2);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
}

export function createTelemetry(options, identity, log, stringify) {
  const crumbs = [];
  const sessionId = options.sessions ? hexId(32) : undefined;
  let notifying = false;
  let preparing = false;
  const diagnose = (kind, outcome, status) => {
    if (notifying || !options.onDiagnostic) return;
    notifying = true;
    try {
      const result = options.onDiagnostic({ kind, outcome, status });
      if (result?.then) Promise.resolve(result).catch(() => {});
    } catch { /* user callback */ }
    finally { notifying = false; }
  };
  function addBreadcrumb(message, data, level = 'info') {
    try {
      const text = stringify(data);
      crumbs.push({ message: String(message).slice(0, 256), ts: Date.now(), level,
        data: text && text.length <= 512 ? JSON.parse(text) : undefined });
      if (crumbs.length > 20) crumbs.shift();
    } catch { /* unusable breadcrumb */ }
  }
  function scope() {
    try { return options.getContext?.() || {}; } catch { return {}; }
  }
  function prepare(payload, kind) {
    if (preparing || notifying) return null;
    preparing = true;
    try {
      const { user, ...context } = scope();
      payload.context = { ...context, ...payload.context,
        ...(sessionId ? { sessionId } : {}), ...identity };
      if (kind === 'error') {
        if (crumbs.length) payload.context.breadcrumbs = crumbs.slice();
        if (user && !payload.user) payload.user = user;
      }
      if (options.beforeSend || options.scrubSensitive) {
        // Detached, JSON-safe copy so a hook cannot mutate app state.
        payload = JSON.parse(stringify(payload), options.scrubSensitive ? scrub : undefined);
        if (options.beforeSend) payload = options.beforeSend(payload, kind);
        if (payload?.then) Promise.resolve(payload).catch(() => {});
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.then) {
          diagnose(kind, 'filtered');
          return null;
        }
        payload = { ...payload, context: { ...payload.context, ...identity } };
      }
      payload.message = String(payload.message ?? '').slice(0, kind === 'error' ? 2000 : 8192);
      return payload;
    } catch {
      diagnose(kind, 'hook_failed');
      return null;
    } finally {
      preparing = false;
    }
  }
  function startSpan(name, operation = 'custom', parent = scope()) {
    const traceId = /^(?!0{32}$)[0-9a-f]{32}$/.test(parent.traceId) ? parent.traceId : hexId(32);
    const spanId = hexId(16);
    const context = { traceId, spanId, parentSpanId: parent.spanId ?? parent.parentSpanId, requestId: parent.requestId };
    const start = Date.now();
    let finished = false;
    return {
      context,
      traceparent: '00-' + traceId + '-' + spanId + '-01',
      end(status = 'ok', statusCode) {
        if (finished) return;
        finished = true;
        try {
          return log('info', 'errtap.span', { ...context, durationMs: Math.max(0, Date.now() - start),
            name: String(name).slice(0, 200), operation, status, statusCode });
        } catch { /* no telemetry failure should mask the host result */ }
      },
    };
  }
  function compact(context) {
    if (!identity) return;
    const result = { ...identity };
    for (const key of ['sessionId', 'traceId', 'spanId', 'parentSpanId', 'requestId']) {
      const value = context?.[key];
      if (typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(value)) result[key] = value;
    }
    return result;
  }
  return { sessionId, identity, diagnose, addBreadcrumb, prepare, startSpan, compact };
}

// A scoped wrapper, never a global fetch patch. Send traceparent only to explicitly
// named origins. Preserve an existing traceparent and never record URLs or bodies.
export function wrapFetch(fetchFn, start, { propagateTo = [], name } = {}) {
  const wrapped = async function (input, init) {
    let span;
    try {
      const url = new URL(input?.url ?? input, globalThis.location?.href);
      const method = init?.method ?? input?.method ?? 'GET';
      const headers = new Headers(init?.headers ?? input?.headers);
      const parent = getTraceContext(headers);
      span = start(name ?? (method + ' ' + url.host), 'http.client', parent.traceId ? parent : undefined);
      if (propagateTo.includes(url.origin) && !headers.has('traceparent') && span) {
        headers.set('traceparent', span.traceparent);
        init = { ...init, headers };
      }
    } catch { /* keep native fetch semantics for unsupported inputs */ }
    try {
      const response = await fetchFn.call(this ?? globalThis, input, init);
      span?.end(response.ok ? 'ok' : 'error', response.status);
      return response;
    } catch (error) {
      span?.end('error');
      throw error;
    }
  };
  // If an app installs this wrapper globally, SDK transport bypasses it.
  Object.defineProperty(wrapped, Symbol.for('errtap.transport'), {
    value: fetchFn[Symbol.for('errtap.transport')] || fetchFn,
  });
  return wrapped;
}

export function transportFetch(url, init) {
  const fn = globalThis.fetch?.[Symbol.for('errtap.transport')] || globalThis.fetch;
  return fn.call(globalThis, url, init);
}

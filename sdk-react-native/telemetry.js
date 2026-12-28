// GENERATED from sdk-js/telemetry.js by sdk/sync.mjs
// Shared by browser, Node and React Native. All hooks run synchronously. A broken
// telemetry hook must never interrupt a host operation or send an unfiltered event.
// Shared references are valid JSON. Only ancestors on the active path form a cycle.
export function stringifySafely(value) {
  const path = [];
  const ancestors = new WeakSet();
  let visits = 0;
  let characters = 0;
  try {
    return JSON.stringify(value, function (_key, item) {
      // A graph with repeated branches can otherwise expand exponentially.
      if (typeof item === 'bigint') item = String(item);
      characters += _key.length + (typeof item === 'string' ? item.length : 0);
      if (++visits > 50000 || characters > 1024 * 1024) throw new RangeError('Telemetry graph too large');
      if (item && typeof item === 'object') {
        while (path.length && path[path.length - 1] !== this) ancestors.delete(path.pop());
        if (ancestors.has(item)) return '[Circular]';
        path.push(item);
        ancestors.add(item);
      }
      return item;
    });
  } catch {
    return null;
  }
}

export function exceptionPayload(error, extra) {
  let message = 'Unknown error';
  let type = 'Error';
  let stacktrace;
  try {
    const text = error?.message;
    message = (typeof text === 'string' && text) || String(error) || message;
  } catch { /* hostile getter or no primitive conversion */ }
  try {
    const name = error?.name;
    if (typeof name === 'string' && name) type = name;
  } catch { /* optional property */ }
  try {
    const stack = error?.stack;
    if (typeof stack === 'string') stacktrace = stack;
  } catch { /* optional property */ }
  return { message, type, stacktrace, ...extra };
}

export function rejectionExtra(reason) {
  try { if (reason instanceof Error) return {}; } catch { /* revoked proxy */ }
  return { message: 'Unhandled rejection: ' + exceptionPayload(reason).message, type: 'Message' };
}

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
  const mask = options.scrubSensitive !== false;
  const crumbs = [];
  const sessionId = options.sessions ? hexId(32) : undefined;
  const counters = options.deliveryStats ? {} : undefined;
  function getDeliveryStats() {
    if (!counters) return;
    const snapshot = {};
    for (const [kind, values] of Object.entries(counters)) snapshot[kind] = { ...values };
    return snapshot;
  }
  let notifying = false;
  let preparing = false;
  const diagnose = (kind, outcome, status) => {
    if (notifying) return;
    if (counters) {
      const counts = counters[kind] ??= {};
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    if (!options.onDiagnostic) return;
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
      if (options.beforeSend || mask) {
        // Detached, JSON-safe copy so a hook cannot mutate app state.
        let json = stringify(payload);
        if (json == null) {
          // A graph can exceed the serialization budget before the transport caps metadata.
          json = stringify({ ...payload, tags: undefined, user: undefined, context: compact(payload.context), truncated: true });
        }
        if (json == null) throw new Error('Unserializable telemetry');
        payload = JSON.parse(json, mask ? scrub : undefined);
        if (options.beforeSend) payload = options.beforeSend(payload, kind);
        if (payload?.then) Promise.resolve(payload).catch(() => {});
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.then) {
          diagnose(kind, 'filtered');
          return null;
        }
        // A filter can attach new nested metadata after the initial scrub.
        if (options.beforeSend && mask) payload = JSON.parse(stringify(payload), scrub);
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
  return { sessionId, identity, diagnose, getDeliveryStats, addBreadcrumb, prepare, startSpan, compact };
}

// A scoped wrapper, never a global fetch patch. Send traceparent only to explicitly
// named origins. Preserve an existing traceparent and never record URLs or bodies.
export function wrapFetch(fetchFn, start, { propagateTo = [], name } = {}) {
  const wrapped = async function (input, init) {
    let span;
    let own = false;
    try {
      const url = new URL(input?.url ?? input, globalThis.location?.href);
      const method = init?.method ?? input?.method ?? 'GET';
      const headers = new Headers(init?.headers ?? input?.headers);
      // Another library can wrap this wrapper and hide the bypass symbol below.
      // Tracing our own delivery would then send a span for every span, forever.
      own = !!headers.get('authorization')?.startsWith('DSN ');
      const parent = getTraceContext(headers);
      if (!own) span = start(name ?? (method + ' ' + url.host), 'http.client', parent.traceId ? parent : undefined);
      if (!own && propagateTo.includes(url.origin) && !headers.has('traceparent') && span) {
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

// Offline buffering is per initialization. Socket and keepalive budgets include
// requests from older instances while those requests finish.
const inFlight = new Map();
let keepaliveBytesInFlight = 0;
const MAX_BUFFER_AGE_MS = 60 * 60_000;
const MAX_SEND_ROUNDS = 4;
// New events trigger a flush, so rounds can pass in seconds during a short outage.
// Only give up on an event that has kept failing for this long.
const MIN_RETRY_MS = 10 * 60_000;
// A monthly quota sends a Retry-After of days, but an upgrade lifts it at once.
const QUOTA_RECHECK_MS = 60 * 60_000;
const MAX_BUFFER_SIZE = 20;

function retryAfterMs(response) {
  const value = response.headers?.get?.('retry-after')?.trim();
  if (!value) return 60_000;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 60_000;
}

export function createDelivery({ enabled, active, diagnose, reserveFatal = false, retries = 0, keepaliveMaxBytes = 0 }) {
  const pausedUntil = new Map();
  const queue = [];
  const passes = { error: {}, log: {} };
  const pending = new Set();

  function pause(url, until) {
    // A simultaneous shorter rate window must not undo a longer pause.
    if (until > (pausedUntil.get(url) ?? 0)) pausedUntil.set(url, until);
  }

  async function attempt({ url, init, bytes }) {
    let answered = false;
    for (let attempt = 0; attempt <= retries && active(); attempt++) {
      if (Date.now() < (pausedUntil.get(url) ?? 0)) return { state: 'paused' };
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller && setTimeout(() => controller.abort(), 10_000);
      const keepalive = bytes > 0 && keepaliveBytesInFlight + bytes <= keepaliveMaxBytes;
      if (keepalive) keepaliveBytesInFlight += bytes;
      try {
        const res = await transportFetch(url, {
          ...init, ...(bytes > 0 ? { keepalive } : {}), signal: controller?.signal,
        });
        answered = true;
        if (res.ok) return { state: 'accepted', status: res.status };
        if (res.status === 429) {
          const reason = res.headers?.get?.('x-errtap-intake-reason');
          const quota = reason === 'monthly_quota' || reason === 'priority_reserve';
          const wait = retryAfterMs(res);
          pause(url, Date.now() + (quota ? Math.min(wait, QUOTA_RECHECK_MS) : wait));
          return { state: 'rate_limited', status: 429 };
        }
        if (res.status !== 408 && res.status < 500) return { state: 'rejected', status: res.status };
      } catch {
        // Transient network failure. Keep the original body and idempotency key.
      } finally {
        if (timer) clearTimeout(timer);
        if (keepalive) keepaliveBytesInFlight -= bytes;
      }
      if (attempt < retries) await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
    }
    return { state: 'unavailable', answered };
  }

  function terminal(state) {
    return state === 'accepted' || state === 'rejected';
  }

  function discard(item) {
    if (item.reference) item.reference.id = undefined;
  }

  function outcome(item, state, status) {
    if (state === 'accepted') {
      if (item.reference) item.reference.id = item.init.headers['Idempotency-Key'];
    } else if (state === 'rejected' || !enabled) {
      discard(item);
    }
    diagnose(item.kind, state, status);
    return state;
  }

  async function dispatch(item) {
    const { url, kind } = item;
    if (Date.now() < (pausedUntil.get(url) ?? 0)) return outcome(item, 'paused');
    const pending = inFlight.get(url) ?? 0;
    // A process that is about to exit cannot wait for ordinary requests.
    const limit = reserveFatal && kind === 'error' && !item.persistent ? 99 : 100;
    if (pending >= limit) return outcome(item, 'busy');
    item.sending = true;
    item.rounds++;
    inFlight.set(url, pending + 1);
    try {
      const { state, status, answered } = await attempt(item);
      // Nothing reached the server, so this says nothing about the event itself.
      if (state === 'unavailable') {
        if (!answered) item.rounds--;
        // Back off each failed item independently. An arrival during an outage
        // must neither re-send the entire backlog nor wait behind a bad payload.
        item.backoff = Math.min(60_000, (item.backoff || 500) * 2);
        item.retryAt = Date.now() + item.backoff * (0.5 + Math.random() / 2);
      }
      return outcome(item, state, status);
    } finally {
      item.sending = false;
      const remaining = inFlight.get(url) - 1;
      if (remaining) inFlight.set(url, remaining);
      else inFlight.delete(url);
    }
  }

  function expired(item) {
    const until = item.createdAt + MAX_BUFFER_AGE_MS;
    let reason;
    if (Date.now() >= until) reason = 'expired';
    else if (item.rounds >= MAX_SEND_ROUNDS && Date.now() - item.createdAt >= MIN_RETRY_MS) reason = 'attempt_limit';
    // Do not retain a payload that will have expired by the next permitted send.
    else if (pausedUntil.get(item.url) >= until) reason = 'retry_window_exceeded';
    if (reason) {
      discard(item);
      diagnose(item.kind, reason);
    }
    return !!reason;
  }

  async function drain(kind, force) {
    // Only an explicit flush (including an online event) bypasses local
    // backoff. Server pauses always apply to the entire affected endpoint.
    for (const item of queue.slice()) {
      if (item.kind !== kind || !queue.includes(item)) continue;
      if (!active()) return;
      let done = expired(item);
      if (!done && globalThis.navigator?.onLine !== false &&
          Date.now() >= (pausedUntil.get(item.url) ?? 0) &&
          (force || Date.now() >= (item.retryAt ?? 0))) {
        done = terminal(await dispatch(item)) || expired(item);
      }
      if (done && queue.includes(item)) queue.splice(queue.indexOf(item), 1);
    }
  }

  function flushKind(kind, force) {
    const pass = passes[kind];
    if (pass.flushing) return pass.flushing;
    if (!force) {
      return pass.automatic ??= Promise.resolve().then(() => drain(kind, false)).finally(() => { pass.automatic = undefined; });
    }
    // An explicit flush may coincide with an automatic pass that skipped
    // backed-off events. Wait for it, then retry the remaining queue once.
    return pass.flushing = Promise.resolve(pass.automatic).then(() => drain(kind, true)).finally(() => { pass.flushing = undefined; });
  }

  async function flush(force = true) {
    // A stalled log drain must not delay this or later error retries.
    await Promise.all([flushKind('error', force), flushKind('log', force), ...(force ? pending : [])]);
  }

  function submit(...args) {
    const send = submitOne(...args);
    pending.add(send);
    const done = () => pending.delete(send);
    send.then(done, done);
    return send;
  }

  async function submitOne(url, init, kind, { bytes, reference, persistent = false } = {}) {
    const item = { url, init, kind, bytes, reference, persistent, createdAt: Date.now(), rounds: 0 };
    if (persistent || !enabled || (kind !== 'error' && kind !== 'log')) return dispatch(item);
    if (globalThis.navigator?.onLine !== false) {
      if (queue.length) void flush(false);
      const state = await dispatch(item);
      if (terminal(state)) return state;
    }
    if (!active() || expired(item)) return;
    let evicted = false;
    if (queue.length >= MAX_BUFFER_SIZE) {
      const index = kind === 'error' ? queue.findIndex(entry => entry.kind === 'log' && !entry.sending) : -1;
      if (index < 0) {
        discard(item);
        diagnose(kind, 'buffer_full');
        return;
      }
      queue.splice(index, 1);
      evicted = true;
    }
    queue.push(item);
    if (evicted) diagnose('log', 'evicted_for_error');
    diagnose(kind, 'buffered');
  }

  return { submit, flush, pause, resumeAt: url => pausedUntil.get(url) ?? 0 };
}

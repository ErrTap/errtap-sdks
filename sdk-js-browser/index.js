// GENERATED FILE — do not edit. Source: sdk/sdk-js (telemetry.js + core.js + browser.js).
// Regenerate with: node sdk/sync.mjs

// Shared by browser, Node and React Native. All hooks run synchronously. A broken
// telemetry hook must never interrupt a host operation or send an unfiltered event.
// Shared references are valid JSON. Only ancestors on the active path form a cycle.
function stringifySafely(value) {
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

function exceptionPayload(error, extra) {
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

function rejectionExtra(reason) {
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

function createTelemetry(options, identity, log, stringify) {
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
function wrapFetch(fetchFn, start, { propagateTo = [], name } = {}) {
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

function transportFetch(url, init) {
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

function createDelivery({ enabled, active, diagnose, reserveFatal = false, retries = 0, keepaliveMaxBytes = 0 }) {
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


let telemetry;
let delivery;
let feedbackScope;
let references;
let pageReference;

export function getDeliveryStats() {
  return telemetry?.getDeliveryStats();
}

export function startSpan(name, operation, parent) {
  return telemetry?.startSpan(name, operation, parent);
}

export function instrumentFetch(fetchFn, options) {
  return wrapFetch(fetchFn, startSpan, options);
}

export function addBreadcrumb(message, data) {
  telemetry?.addBreadcrumb(message, data);
}

// Shared core for the browser and Node entrypoints. Each entry calls configure()
// with an environment-specific context provider and fetch options, then registers
// its own global error handlers.
let cfg = null;
let context = () => ({});
let fetchOpts = {};
// per-runtime send limits (the browser sets these; see browser.js)
let limits = {};
let recentErrors = new Map();
// Errors and logs get separate budgets, pauses and in-flight caps, like the backend's
// separate ingest windows: a chatty logger must never starve error delivery.
let minuteWindows = new Map(); // kind → { start, count }
const PAYLOAD_MAX_BYTES = 256 * 1024;
// Field caps from the backend DTOs (backend/src/ingestion/ingestion.controller.ts and
// limits.ts). One field over its cap gets the whole event a 400, which is never retried,
// so the SDK must cut to fit rather than lose the event.
const LOG_MESSAGE_MAX = 8192; // LogEventDto.message
const FEEDBACK_MESSAGE_MAX = 5000; // FeedbackDto.message
const STACKTRACE_MAX = 32_768; // under ErrorEventDto.stacktrace's 50,000
const FIELD_MAX = { environment: 100, release: 100, level: 50, type: 200, url: 2000, fingerprint: 200, name: 200, email: 320, eventId: 200 };
const METADATA_MAX_BYTES = 32 * 1024; // MAX_INGEST_METADATA_BYTES, per tags/context/user
function telemetryId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Parse a Sentry-style URL DSN (`https://et_key@host[:port]`) or a bare key.
 * @param {string} dsn
 * @param {string} [endpointOverride]
 * @returns {{ key: string, endpoint: string, logEndpoint: string } | null}
 */
export function resolveDsn(dsn, endpointOverride) {
  if (!dsn) return null;
  if (dsn.includes('@')) {
    try {
      const u = new URL(dsn);
      const key = decodeURIComponent(u.username);
      if (!key) return null;
      const origin = u.origin;
      let logOrigin = origin;
      if (endpointOverride) {
        try {
          logOrigin = new URL(endpointOverride).origin;
        } catch {
          /* keep DSN origin */
        }
      }
      return {
        key,
        endpoint: endpointOverride || `${origin}/ingest/error`,
        logEndpoint: `${logOrigin}/ingest/log`,
      };
    } catch {
      return null;
    }
  }
  if (!endpointOverride) return null;
  let origin;
  try {
    origin = new URL(endpointOverride).origin;
  } catch {
    origin = null;
  }
  return {
    key: dsn,
    endpoint: endpointOverride,
    logEndpoint: origin ? `${origin}/ingest/log` : endpointOverride.replace(/\/ingest\/error\/?$/, '/ingest/log'),
  };
}

function configure(options, contextFn = () => ({}), extraFetchOpts = {}, sendLimits = {}, identity, scope) {
  delivery = null;
  telemetry = null;
  feedbackScope = scope;
  references = new WeakMap();
  pageReference = undefined;
  const resolved = resolveDsn(options.dsn, options.endpoint);
  if (!resolved) {
    cfg = null;
    return;
  }
  cfg = {
    environment: 'production',
    ...options,
    dsn: resolved.key,
    endpoint: resolved.endpoint,
    logEndpoint: resolved.logEndpoint,
    vitalsEndpoint: sibling(resolved.logEndpoint, '/ingest/log', '/ingest/vitals'),
  };
  const runtime = createTelemetry(options, identity, (...args) => {
    if (runtime === telemetry) return sendLog(...args);
  }, stringifySafely);
  telemetry = runtime;
  context = contextFn;
  fetchOpts = extraFetchOpts;
  limits = sendLimits;
  recentErrors = new Map();
  minuteWindows = new Map();
  delivery = createDelivery({
    enabled: options.bufferOffline, reserveFatal: !!scope, active: () => runtime === telemetry,
    diagnose: runtime.diagnose, retries: 2, keepaliveMaxBytes: limits.keepaliveMaxBytes,
  });
  if (telemetry.sessionId) void sendLog('info', 'errtap.session', {});
  // inFlight survives re-init: those requests are still under way
}

/** `/ingest/log` → `/ingest/<route>`; undefined when a custom endpoint leaves no route to derive. */
function sibling(url, from, to) {
  return url.endsWith(from) ? url.slice(0, -from.length) + to : undefined;
}

/** Per-minute cap per kind: one looping error must not burn the project's rate limit and quota. */
function withinRate(kind) {
  if (!limits.maxPerMinute) return true;
  const now = Date.now();
  let window = minuteWindows.get(kind);
  if (!window || now - window.start >= 60_000) {
    window = { start: now, count: 0 };
    minuteWindows.set(kind, window);
  }
  return ++window.count <= limits.maxPerMinute;
}

/** An error identical to one sent within `dedupeMs` (render loops, rAF, intervals) is
 *  dropped. Returns the reference of the one already sent, so feedback still links to it. */
function repeatOf(payload, reference) {
  if (!limits.dedupeMs) return;
  const key = `${payload.type}|${payload.message}|${String(payload.stacktrace ?? '').slice(0, 1000)}`;
  const now = Date.now();
  const last = recentErrors.get(key);
  if (last?.reference.id && now - last.at < limits.dedupeMs) return last.reference;
  recentErrors.delete(key); // re-insert so the map stays in recency order
  recentErrors.set(key, { at: now, reference });
  if (recentErrors.size > 200) recentErrors.delete(recentErrors.keys().next().value);
}

function transportInit(body, id = telemetryId()) {
  const init = {
    method: 'POST',
    ...fetchOpts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `DSN ${cfg.dsn}`,
      'Idempotency-Key': id,
    },
    body,
  };
  return init;
}

function mergeTags(...sources) {
  const out = {};
  for (const src of sources) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    Object.assign(out, src);
  }
  return out;
}

function mergeContext(...sources) {
  const out = {};
  for (const src of sources) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [key, value] of Object.entries(src)) {
      const existing = out[key];
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        existing &&
        typeof existing === 'object' &&
        !Array.isArray(existing)
      ) {
        out[key] = { ...existing, ...value };
      } else {
        out[key] = value;
      }
    }
  }
  return out;
}

function runtimeContext() {
  try {
    const value = context();
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** UTF-8 byte length, as the backend measures it. Exact without TextEncoder too
 *  (Hermes before React Native 0.74 has none); `.length` would undercount non-ASCII. */
function jsonBytes(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).byteLength;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { n += 4; i++; } // surrogate pair
    else n += 3;
  }
  return n;
}

/** Cut every field to its backend cap; a metadata bag over its cap is dropped whole. */
function capFields(body) {
  const out = { ...body };
  for (const [key, max] of Object.entries(FIELD_MAX)) {
    if (typeof out[key] === 'string') out[key] = out[key].slice(0, max);
  }
  if (typeof out.stacktrace === 'string') out.stacktrace = out.stacktrace.slice(0, STACKTRACE_MAX);
  for (const key of ['tags', 'context', 'user']) {
    if (out[key] == null) continue;
    const json = stringifySafely(out[key]);
    if (json === null || jsonBytes(json) > METADATA_MAX_BYTES) {
      if (key === 'context' && telemetry?.identity) out.context = telemetry.compact(out.context);
      else delete out[key];
      out.truncated = true;
    }
  }
  return out;
}

// Callers cap `message` to their own endpoint's limit before this.
function serializePayload(payload) {
  const body = capFields(payload);
  const json = stringifySafely(body);
  if (json === null || jsonBytes(json) <= PAYLOAD_MAX_BYTES) return json;

  // Keep a valid, useful envelope instead of cutting a JSON string mid-value.
  return stringifySafely({
    environment: body.environment,
    release: body.release,
    level: body.level,
    type: body.type,
    message: String(body.message ?? ''),
    stacktrace: typeof body.stacktrace === 'string' ? body.stacktrace.slice(0, 8192) : undefined,
    url: body.url,
    truncated: true,
    context: telemetry?.compact(body.context),
    originalBytes: jsonBytes(json),
  });
}

function buildEnvelope(payload) {
  const runtime = runtimeContext();
  const body = {
    environment: cfg.environment,
    release: cfg.release,
    ...runtime,
    ...payload,
    tags: mergeTags(cfg.tags, runtime.tags, payload.tags),
    context: mergeContext(runtime.context, payload.context),
  };
  const event = telemetry.prepare(body, 'error');
  return event && serializePayload(event);
}

export async function flush() {
  await delivery?.flush();
}

async function sendWithRetry(url, init, kind, reference, persistent) {
  const bytes = init.keepalive && limits.keepaliveMaxBytes ? jsonBytes(init.body) : 0;
  await delivery.submit(url, init, kind, { bytes, reference, persistent });
}

/** @param {Error} error — anything thrown is accepted, including `throw null` */
export function captureException(error, extra = {}) {
  return sendError(exceptionPayload(error, extra));
}

/** A dying process cannot wait behind the offline queue: send its report first, then
 *  use what is left of the caller's time for anything still queued. */
async function captureFatal(error, extra = {}) {
  await sendError(exceptionPayload(error, extra), true);
  await flush();
}

export function captureMessage(message, extra = {}) {
  return sendError({ message, type: 'Message', ...extra });
}

/** Unscoped server calls cannot safely infer a feedback target. */
export function lastEventId() {
  return feedbackScope ? references.get(feedbackScope.current())?.id : pageReference?.id;
}

function sendError(payload, direct) {
  if (!cfg) return Promise.resolve();
  // Replace before filtering. A late response updates its own reference only.
  // The buffered envelope never retains the request, its user or breadcrumbs.
  const reference = {};
  if (feedbackScope) {
    const request = feedbackScope.current();
    if (request) references.set(request, reference);
  } else {
    pageReference = reference;
  }
  const sent = repeatOf(payload, reference);
  if (sent && !feedbackScope) pageReference = sent;
  if (sent || !withinRate('error')) {
    telemetry.diagnose('error', 'suppressed');
    return Promise.resolve();
  }
  const runtime = telemetry;
  const body = buildEnvelope(payload);
  if (runtime !== telemetry || body === null) return Promise.resolve();
  // the Idempotency-Key doubles as the event id the server stores it under
  const id = telemetryId();
  // Browser dialogs historically read the ID immediately, before the request settles.
  if (!feedbackScope) reference.id = id;
  return sendWithRetry(cfg.endpoint, transportInit(body, id), 'error', reference, direct);
}

/**
 * What the user was doing when it broke. Linked to the error from `eventId`
 * (defaults to lastEventId() in this request or page) once that error is stored.
 * @param {{ message: string, name?: string, email?: string, url?: string, eventId?: string }} feedback
 */
export function captureFeedback(feedback) {
  if (!cfg || !feedback?.message) return Promise.resolve();
  const endpoint = cfg.endpoint.replace(/\/ingest\/error\/?$/, '/ingest/feedback');
  if (endpoint === cfg.endpoint) return Promise.resolve(); // custom endpoint: no feedback route to derive
  const pageUrl = typeof location !== 'undefined' ? location.href : undefined;
  const url = feedback.url ?? pageUrl;
  const body = serializePayload({
    message: String(feedback.message).slice(0, FEEDBACK_MESSAGE_MAX),
    name: feedback.name,
    email: feedback.email,
    url: typeof url === 'string' ? url.split(/[?#]/, 1)[0] : undefined,
    environment: cfg.environment,
    eventId: feedback.eventId ?? lastEventId(),
  });
  if (body === null) return Promise.resolve();
  return sendWithRetry(endpoint, transportInit(body), 'feedback');
}

/**
 * One page view's web vitals in a single post matching the backend VitalsDto.
 * @param {{ name: string, value: number }[]} vitals
 * @param {string} [url] page URL without query or hash
 */
function sendVitals(vitals, url) {
  if (!cfg?.vitalsEndpoint || cfg.vitals === false || !vitals.length) return;
  const body = serializePayload({
    environment: cfg.environment,
    vitals: vitals.slice(0, 10).map(({ name, value }) => ({ name, value, url })),
  });
  if (body === null) return;
  return sendWithRetry(cfg.vitalsEndpoint, transportInit(body), 'vitals');
}

function sendLog(level, message, data) {
  if (!cfg?.logEndpoint) return Promise.resolve();
  if (!withinRate('log')) {
    telemetry.diagnose('log', 'suppressed');
    return Promise.resolve();
  }
  const runtime = runtimeContext();
  const current = telemetry;
  const event = telemetry.prepare({
    ...runtime,
    level,
    message: String(message).slice(0, LOG_MESSAGE_MAX),
    environment: cfg.environment,
    release: cfg.release,
    tags: mergeTags(cfg.tags, runtime.tags),
    context: mergeContext(runtime.context, data),
  }, 'log');
  const body = event && serializePayload(event);
  if (current !== telemetry || body === null) return Promise.resolve();
  return sendWithRetry(cfg.logEndpoint, transportInit(body), 'log');
}

export const logger = {
  debug: (message, data) => sendLog('debug', message, data),
  info: (message, data) => sendLog('info', message, data),
  warn: (message, data) => sendLog('warning', message, data),
  warning: (message, data) => sendLog('warning', message, data),
  error: (message, data) => sendLog('error', message, data),
};

/** Use as a React root callback or pass the info from componentDidCatch. */
export function captureReactError(error, info, extra = {}) {
  let stack;
  try {
    stack = info?.componentStack || error?.componentStack || error?._componentStack;
  } catch {
    // An error with a throwing getter must still reach the normal transport.
  }
  if (typeof stack !== 'string' || !stack.trim()) return captureException(error, extra);
  return captureException(error, {
    ...extra,
    context: { ...extra.context, componentStack: stack.slice(0, 4096) },
  });
}

let listenersInstalled = false;
let vitalsInstalled = false;

/**
 * @param {{ dsn: string, endpoint?: string, environment?: string, release?: string, tags?: object, vitals?: boolean, vitalsSampleRate?: number }} options
 */
export function init(options, adapter, adapterVersion) {
  configure(
    options,
    () => ({
      url: typeof location !== 'undefined' ? location.href : undefined,
      context: { userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined },
    }),
    // ponytail: sendBeacon can't carry the Authorization header, so keepalive fetch is the send path
    { keepalive: true },
    // ponytail: a fixed per-page cap and dedupe window; make them options if a customer needs to tune them
    { dedupeMs: 60_000, maxPerMinute: 60, keepaliveMaxBytes: 60 * 1024 },
    adapter === 'next'
      ? { sdkName: '@errtap/next', sdkVersion: adapterVersion, transportName: '@errtap/browser', transportVersion: '0.6.5' }
      : { sdkName: '@errtap/browser', sdkVersion: '0.6.5' },
  );
  if (typeof window === 'undefined') return;
  if (!vitalsInstalled && options?.vitals !== false && Math.random() < (options?.vitalsSampleRate ?? 1)) {
    vitalsInstalled = true;
    try {
      trackVitals();
    } catch {
      /* telemetry must never break the page */
    }
  }
  if (listenersInstalled) return;
  listenersInstalled = true;
  window.addEventListener('online', flush);
  window.addEventListener('error', (e) => {
    if (e.error) captureReactError(e.error, e);
    else captureMessage(String(e.message || 'Unknown error'), { url: e.filename });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const extra = rejectionExtra(e.reason);
    if (extra.type) captureException(e.reason, extra);
    else captureReactError(e.reason, e);
  });
}

/**
 * Core Web Vitals for this page view, measured per the web.dev definitions without
 * the web-vitals dependency, and sent as one batch when the page is first hidden.
 */
function trackVitals() {
  if (typeof document === 'undefined' || typeof PerformanceObserver === 'undefined' || typeof performance === 'undefined') {
    return;
  }
  // ponytail: one report per hard page load, attributed to the landing URL — SPA soft
  // navigations and bfcache restores are not separate page views; add per-route reports if needed
  const url = typeof location !== 'undefined' ? location.origin + location.pathname : undefined;
  const nav = performance.getEntriesByType?.('navigation')?.[0];
  const sinceActivation = (t) => Math.max(t - (nav?.activationStart || 0), 0);
  let firstHidden = document.visibilityState === 'hidden' ? 0 : Infinity;
  const values = {};
  const observers = new Map(); // entry type → [observer, handler]

  const observe = (type, handle, opts) => {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return false;
    try {
      const po = new PerformanceObserver((list) => handle(list.getEntries()));
      po.observe({ type, buffered: true, ...opts });
      observers.set(type, [po, handle]);
      return true;
    } catch {
      return false;
    }
  };
  const drain = (type) => {
    const [po, handle] = observers.get(type) || [];
    if (!po) return;
    observers.delete(type);
    handle(po.takeRecords());
    po.disconnect();
  };

  observe('paint', (entries) => {
    for (const e of entries) {
      if (e.name === 'first-contentful-paint' && e.startTime < firstHidden) values.FCP = sinceActivation(e.startTime);
    }
  });

  // LCP: the last candidate before the first input or the page going hidden
  observe('largest-contentful-paint', (entries) => {
    for (const e of entries) if (e.startTime < firstHidden) values.LCP = sinceActivation(e.startTime);
  });
  const stopLcp = () => drain('largest-contentful-paint');
  for (const type of ['keydown', 'click']) window.addEventListener(type, stopLcp, { once: true, capture: true });

  // CLS: the worst session window — shifts <1s apart, window capped at 5s
  values.CLS = 0;
  let session = 0;
  let sessionStart = 0;
  let lastShift = 0;
  const clsObserved = observe('layout-shift', (entries) => {
    for (const e of entries) {
      if (e.hadRecentInput) continue;
      if (session && e.startTime - lastShift < 1000 && e.startTime - sessionStart < 5000) session += e.value;
      else [session, sessionStart] = [e.value, e.startTime];
      lastShift = e.startTime;
      values.CLS = Math.max(values.CLS, session);
    }
  });
  if (!clsObserved) delete values.CLS;

  // INP: the longest interaction, skipping one outlier per 50 interactions (~p98)
  // ponytail: keeps only the 10 longest interactions, so the p98 pick is exact up to 500 interactions per page
  const longest = []; // [{ id, duration }], longest first
  const interactionIds = new Set();
  const onEvents = (entries) => {
    for (const e of entries) {
      if (!e.interactionId) continue;
      interactionIds.add(e.interactionId);
      const known = longest.find((x) => x.id === e.interactionId);
      if (known) known.duration = Math.max(known.duration, e.duration);
      else longest.push({ id: e.interactionId, duration: e.duration });
    }
    longest.sort((a, b) => b.duration - a.duration);
    longest.length = Math.min(longest.length, 10);
  };
  observe('event', onEvents, { durationThreshold: 40 });
  observe('first-input', onEvents);

  let reported = false;
  const report = () => {
    if (reported) return;
    reported = true;
    try {
      for (const type of [...observers.keys()]) drain(type);
      // ponytail: without performance.interactionCount, interactions under the 40ms
      // threshold go uncounted, so the outlier skip kicks in late on very busy pages
      const count = performance.interactionCount ?? interactionIds.size;
      const inp = longest[Math.min(longest.length - 1, Math.floor(count / 50))];
      if (inp) values.INP = inp.duration;
      if (nav?.responseStart > 0) values.TTFB = sinceActivation(nav.responseStart);
      const vitals = Object.entries(values)
        .filter(([, value]) => Number.isFinite(value))
        .map(([name, value]) => ({ name, value }));
      sendVitals(vitals, url)?.catch?.(() => {});
    } catch {
      /* never throw from a page lifecycle handler */
    }
  };
  // ponytail: reports at the first hide only — CLS/INP after the user returns to the tab are not counted
  window.addEventListener(
    'visibilitychange',
    (e) => {
      if (document.visibilityState !== 'hidden') return;
      firstHidden = Math.min(firstHidden, e?.timeStamp ?? 0);
      report();
    },
    true,
  );
  window.addEventListener('pagehide', report, true);
}

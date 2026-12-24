// GENERATED FILE — do not edit. Source: sdk/sdk-js (telemetry.js + core.js + node.js).
// Regenerate with: node sdk/sync.mjs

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

function createTelemetry(options, identity, log, stringify) {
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
function wrapFetch(fetchFn, start, { propagateTo = [], name } = {}) {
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

function transportFetch(url, init) {
  const fn = globalThis.fetch?.[Symbol.for('errtap.transport')] || globalThis.fetch;
  return fn.call(globalThis, url, init);
}


let telemetry;
let buffer = [];
let flushing;

export function startSpan(name, operation, parent) {
  return telemetry?.startSpan(name, operation, parent);
}

export function instrumentFetch(fetchFn, options) {
  return wrapFetch(fetchFn, startSpan, options);
}

function addBreadcrumb(message, data) {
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
const TRANSPORT_TIMEOUT_MS = 10_000;
const TRANSPORT_RETRIES = 2;
const RETRY_AFTER_DEFAULT_MS = 60_000; // the backend's rate windows are per minute
const RETRY_AFTER_MAX_MS = 60 * 60_000;
// set by a 429, per endpoint: its sends are dropped until then instead of piling onto
// a full window
let pausedUntil = new Map();
// When the host is failing, every request throws. Past this many unfinished sends to
// one endpoint, drop new telemetry rather than pile up sockets and memory in the host.
const MAX_IN_FLIGHT = 100;
const inFlight = new Map();
// Browsers cap keepalive bodies at 64KB summed across every keepalive request in
// flight, not per request; past the budget a send must go as a normal fetch.
let keepaliveBytesInFlight = 0;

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

function configure(options, contextFn = () => ({}), extraFetchOpts = {}, sendLimits = {}, identity) {
  buffer = [];
  telemetry = null;
  flushing = null;
  lastId = undefined;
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
  pausedUntil = new Map();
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

/** Drop an error identical to one sent within `dedupeMs` (render loops, rAF, intervals). */
function isRepeat(payload) {
  if (!limits.dedupeMs) return false;
  const key = `${payload.type}|${payload.message}|${String(payload.stacktrace ?? '').slice(0, 1000)}`;
  const now = Date.now();
  const last = recentErrors.get(key);
  if (last !== undefined && now - last < limits.dedupeMs) return true;
  recentErrors.delete(key); // re-insert so the map stays in recency order
  recentErrors.set(key, now);
  if (recentErrors.size > 200) recentErrors.delete(recentErrors.keys().next().value);
  return false;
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

function stringifySafely(value) {
  const seen = new WeakSet();
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'bigint') return String(item);
      if (item && typeof item === 'object') {
        if (seen.has(item)) return '[Circular]';
        seen.add(item);
      }
      return item;
    });
  } catch {
    return null;
  }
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

function retryAfterMs(res) {
  const raw = res.headers?.get?.('retry-after');
  if (raw == null) return RETRY_AFTER_DEFAULT_MS;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : RETRY_AFTER_DEFAULT_MS;
}

// Only explicitly opted-in error/log envelopes are buffered. The bounded
// queue is memory-only and discarded on re-initialization (including DSN changes).
function hold(url, init, kind, runtime) {
  if (runtime !== telemetry || !cfg?.bufferOffline || !['error', 'log'].includes(kind)) return;
  if (buffer.length === 20) runtime.diagnose(buffer.shift().kind, 'buffer_full');
  buffer.push({ url, init, kind, runtime });
  runtime.diagnose(kind, 'buffered');
}

export async function flush() {
  if (flushing) return flushing;
  const saved = buffer.splice(0);
  const active = (async () => {
    for (const { url, init, kind, runtime } of saved) {
      if (runtime !== telemetry) break;
      await sendWithRetry(url, init, kind);
    }
  })();
  flushing = active;
  try { await active; } finally { if (flushing === active) flushing = null; }
}

async function sendWithRetry(url, init, kind) {
  const runtime = telemetry;
  if (cfg?.bufferOffline && globalThis.navigator?.onLine === false && ['error', 'log'].includes(kind)) {
    hold(url, init, kind, runtime);
    return;
  }
  if (Date.now() < (pausedUntil.get(url) ?? 0)) return runtime.diagnose(kind, 'paused');
  const pending = inFlight.get(url) ?? 0;
  if (pending >= MAX_IN_FLIGHT) return runtime.diagnose(kind, 'busy');
  inFlight.set(url, pending + 1);
  try {
    const outcome = await attemptSend(url, init, runtime);
    runtime.diagnose(kind, outcome.state, outcome.status);
    if (outcome.state === 'unavailable') hold(url, init, kind, runtime);
  } finally {
    inFlight.set(url, (inFlight.get(url) ?? 1) - 1);
  }
}

async function attemptSend(url, init, runtime) {
  for (let attempt = 0; attempt <= TRANSPORT_RETRIES; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), TRANSPORT_TIMEOUT_MS) : null;
    // reserve keepalive budget for this attempt, or send without keepalive
    const bytes = init.keepalive && limits.keepaliveMaxBytes ? jsonBytes(init.body) : 0;
    const keepalive = bytes > 0 && keepaliveBytesInFlight + bytes <= limits.keepaliveMaxBytes;
    if (keepalive) keepaliveBytesInFlight += bytes;
    try {
      const res = await transportFetch(url, {
        ...init,
        ...(bytes > 0 ? { keepalive } : {}),
        signal: controller?.signal,
      });
      if (timer) clearTimeout(timer);
      if (res.ok) return { state: 'accepted', status: res.status };
      if (res.status === 429) {
        if (runtime === telemetry) pausedUntil.set(url, Date.now() + Math.min(retryAfterMs(res), RETRY_AFTER_MAX_MS));
        return { state: 'rate_limited', status: 429 };
      }
      // other 4xx (bad DSN, too large) fail identically on retry
      if (res.status !== 408 && res.status < 500) return { state: 'rejected', status: res.status };
    } catch {
      if (timer) clearTimeout(timer); // network error or timeout: worth retrying
    } finally {
      if (keepalive) keepaliveBytesInFlight -= bytes;
    }
    if (attempt < TRANSPORT_RETRIES) {
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  return { state: 'unavailable' };
}

/** @param {Error} error — anything thrown is accepted, including `throw null` */
export function captureException(error, extra = {}) {
  const e = error !== null && typeof error === 'object' ? error : {};
  return sendError(
    {
      message: e.message || String(error),
      type: e.name || 'Error',
      stacktrace: e.stack,
      ...extra,
    },
  );
}

export function captureMessage(message, extra = {}) {
  return sendError({ message, type: 'Message', ...extra });
}

let lastId;

/** Id of the most recent error sent — pass it to captureFeedback to link the two. */
export function lastEventId() {
  return lastId;
}

function sendError(payload) {
  if (!cfg) return Promise.resolve();
  if (isRepeat(payload) || !withinRate('error')) {
    telemetry.diagnose('error', 'suppressed');
    return Promise.resolve();
  }
  const runtime = telemetry;
  const body = buildEnvelope(payload);
  if (runtime !== telemetry || body === null) return Promise.resolve();
  // the Idempotency-Key doubles as the event id the server stores it under
  lastId = telemetryId();
  return sendWithRetry(cfg.endpoint, transportInit(body, lastId), 'error');
}

/**
 * What the user was doing when it broke. Linked to the error from `eventId`
 * (defaults to the last error this SDK sent) once that error is stored.
 * @param {{ message: string, name?: string, email?: string, url?: string, eventId?: string }} feedback
 */
export function captureFeedback(feedback) {
  if (!cfg || !feedback?.message) return Promise.resolve();
  const endpoint = cfg.endpoint.replace(/\/ingest\/error\/?$/, '/ingest/feedback');
  if (endpoint === cfg.endpoint) return Promise.resolve(); // custom endpoint: no feedback route to derive
  const pageUrl = typeof location !== 'undefined' ? location.href : undefined;
  const body = serializePayload({
    message: String(feedback.message).slice(0, FEEDBACK_MESSAGE_MAX),
    name: feedback.name,
    email: feedback.email,
    url: feedback.url ?? pageUrl,
    environment: cfg.environment,
    eventId: feedback.eventId ?? lastId,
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

// re-init (e.g. in tests or hot-reload) would otherwise stack a duplicate pair of
// these listeners on `process` every call; drop the prior pair first.
let uncaughtHandler = null;
let rejectionHandler = null;

// A crashing process gets this long to report, so an unreachable ErrTap can't keep
// a corrupted process serving for the ~30s a full retry cycle takes.
const FATAL_FLUSH_MS = 2000;

/**
 * Node crashes on an unhandled rejection by default (`--unhandled-rejections=throw`),
 * but merely registering a listener switches that off. Keep the host's behaviour:
 * fatal unless the process explicitly opted into `warn` / `none`.
 */
function rejectionsAreFatal() {
  const args = [...(process.execArgv || []), ...String(process.env.NODE_OPTIONS || '').split(/\s+/)];
  const flag = args.find((a) => a.startsWith('--unhandled-rejections='));
  const mode = flag ? flag.slice('--unhandled-rejections='.length) : 'throw';
  return mode === 'throw' || mode === 'strict';
}

async function reportFatal(report) {
  await Promise.race([report(), new Promise((r) => setTimeout(r, FATAL_FLUSH_MS))]);
}

/**
 * @param {{ dsn: string, endpoint?: string, environment?: string, release?: string, tags?: object, exitOnFatal?: boolean }} options
 */
export function init(options = {}, adapter) {
  const exitOnFatal = options.exitOnFatal !== false;
  const identity = adapter === 'next' ? { sdkName: '@errtap/next', sdkVersion: '0.6.0' }
    : adapter === 'nestjs' ? { sdkName: '@errtap/nestjs', sdkVersion: '0.5.0' }
    : { sdkName: '@errtap/node', sdkVersion: '0.5.0' };
  configure(options, () => ({ context: { node: process.version, platform: process.platform } }), {}, {}, identity);

  // Edge / workers expose a partial `process` without EventEmitter APIs.
  const canHookProcess =
    typeof process !== 'undefined' && typeof process.on === 'function';

  if (canHookProcess) {
    if (uncaughtHandler) process.removeListener('uncaughtException', uncaughtHandler);
    if (rejectionHandler) process.removeListener('unhandledRejection', rejectionHandler);

    uncaughtHandler = async (err) => {
      if (!exitOnFatal) return void captureException(err);
      // listening suppresses Node's own crash output, so print it ourselves
      console.error(err);
      await reportFatal(() => captureException(err, { level: 'fatal' }));
      if (typeof process.exit === 'function') process.exit(1);
    };
    rejectionHandler = async (reason) => {
      const fatal = exitOnFatal && rejectionsAreFatal();
      const extra = fatal ? { level: 'fatal' } : {};
      const report = () =>
        reason instanceof Error
          ? captureException(reason, extra)
          : captureMessage(`Unhandled rejection: ${String(reason)}`, extra);
      if (!fatal) return void report();
      console.error(reason);
      await reportFatal(report);
      if (typeof process.exit === 'function') process.exit(1);
    };
    process.on('uncaughtException', uncaughtHandler);
    process.on('unhandledRejection', rejectionHandler);
  }
}

/** Server-only cron heartbeat. The URL token is the credential. Never forward a DSN. */
export async function checkIn(url, { status = 'success', runId, durationMs, error } = {}) {
  try {
    const res = await transportFetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ status, runId: runId?.slice(0, 100), durationMs, error: error?.slice(0, 1000) }),
    });
    return res.ok;
  } catch { return false; }
}

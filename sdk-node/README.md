# @errtap/node

Node.js SDK for [ErrTap](https://www.errtap.com). Captures uncaught exceptions and unhandled promise rejections, and sends handled errors, structured logs and user feedback. No dependencies.

- Package: [`@errtap/node` v0.5.3](https://www.npmjs.com/package/@errtap/node/v/0.5.3)
- Docs: [docs.errtap.com/platforms/nodejs](https://docs.errtap.com/platforms/nodejs)
- Framework wrappers built on this package: [`@errtap/nestjs`](../sdk-nestjs), [`@errtap/next`](../sdk-next) (server side)

## Install

```bash
npm install @errtap/node@0.5.3
```

## Quick start

Call `init` as early as possible, before other code that might throw:

```js
import { init } from '@errtap/node';

init({
  dsn: process.env.ERRTAP_DSN, // https://et_<key>@<host>/<project>
  environment: process.env.NODE_ENV ?? 'production',
  release: process.env.GIT_SHA,
});
```

Copy the DSN from **Project settings → Client keys**. Keep it in an environment variable rather than in source.

After `init`, the SDK registers `uncaughtException` and `unhandledRejection` handlers on `process`. Calling `init` again replaces them instead of stacking duplicates. On runtimes with a partial `process` (Edge, some workers) the handlers are skipped and manual capture still works.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `dsn` | `string` | required | URL DSN (`https://et_<key>@<host>/<project>`), or a bare `et_…` key when `endpoint` is set |
| `endpoint` | `string` | derived from the DSN | Full ingest URL override, e.g. `https://<host>/ingest/error` |
| `environment` | `string` | `'production'` | Environment attached to every event and log |
| `release` | `string` | none | Release identifier. Used for release health and, once the release is registered, regression detection ([Releases](https://docs.errtap.com/concepts/releases)) |
| `tags` | `Record<string, unknown>` | none | Tags attached to every event and log |
| `exitOnFatal` | `boolean` | `true` | Exit with code 1 after reporting an uncaught exception (see below) |

If the DSN can't be parsed, the SDK becomes a no-op instead of throwing.

`endpoint` only sets where errors go. Logs always go to `/ingest/log` on the endpoint's origin, ignoring any path prefix, and `captureFeedback` sends nothing unless the endpoint ends in `/ingest/error`.

### Fatal errors

Registering an `uncaughtException` listener normally stops Node from crashing. To keep Node's default behaviour, with `exitOnFatal: true` the SDK prints the error, waits up to 2 seconds for the report to send, then calls `process.exit(1)`.

Unhandled rejections are treated the same way unless the process runs with `--unhandled-rejections=warn` or `none`, in which case they are reported and the process keeps running.

Set `exitOnFatal: false` when a framework owns the process lifecycle. `@errtap/next` does this for you.

## Capturing errors

```js
import { captureException, captureMessage } from '@errtap/node';

try {
  await syncInvoices();
} catch (err) {
  await captureException(err, {
    tags: { job: 'invoice-sync' },
    context: { invoiceId: 'inv_42' },
    user: { id: 'u_193' },
  });
}

captureMessage('stripe webhook skipped', { level: 'warning' });
```

Once the SDK is initialized, both functions return a promise that resolves when the send finishes (it never rejects). Before `init`, or when the DSN couldn't be parsed, they return `undefined`, so use `await` rather than `.then()`. The second argument is merged into the event:

| Field | Type | Description |
| --- | --- | --- |
| `tags` | `Record<string, unknown>` | Merged over the `init` tags |
| `context` | `Record<string, unknown>` | Arbitrary extra data |
| `user` | `{ id?, email?, … }` | `id` or `email` drives the "users affected" count |
| `level` | `string` | `error` (default), `warning`, `info`, `fatal` |
| `fingerprint` | `string` | Custom grouping key |
| `release` / `environment` | `string` | Override the `init` value for this event |
| `url` | `string` | Request URL or route |

The SDK adds the Node version and platform to every event. For per-request context and breadcrumbs, pass `getContext: requestContext` to `init` and use `withRequest` or `requestMiddleware` from `@errtap/node/request.js`.

### Express

The package doesn't install middleware. Capture from your error handler:

```js
app.use((err, req, res, next) => {
  void captureException(err, { url: req.originalUrl, tags: { method: req.method } });
  next(err);
});
```

## Logs

```js
import { logger } from '@errtap/node';

logger.info('job started', { jobId: 'job_1' });
logger.error('payment provider timeout', { provider: 'stripe' });
```

Levels: `debug`, `info`, `warn` (alias `warning`), `error`. Logs appear on the project's **Logs** page.

## User feedback

```js
import { captureException, captureFeedback } from '@errtap/node';
import { withRequest } from '@errtap/node/request.js';

await withRequest({ requestId }, async () => {
  try {
    await exportReport();
  } catch (error) {
    await captureException(error);
    await captureFeedback({ message: 'Export never finished', email: 'user@example.com' });
  }
});
```

`lastEventId()` returns the latest accepted capture ID in the current request scope. Pass an explicit `eventId` for a later request. Feedback does not count toward your event quota.

## Releases and source maps

Set `release` to the same value you deploy, such as a git SHA. Mark deploys from CI with an upload token (Project settings → Upload tokens):

```bash
curl -fsS -X POST "${ERRTAP_ORIGIN:?Set the ingest origin from your DSN}/ingest/release" \
  -H "Authorization: Bearer $ERRTAP_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"version":"'"$GIT_SHA"'","environment":"production"}'
```

If you bundle or minify server code, upload its source maps to `/ingest/sourcemaps` the same way as for the browser SDK. See [Source maps](https://docs.errtap.com/platforms/browser#source-maps-de-minify-stack-traces).

## Cron heartbeats

Use `checkIn` for start and completion markers. For a simple success ping, create a monitor under **Cron** in the dashboard, then POST its ping URL when a job succeeds:

```js
await fetch(process.env.INVOICE_HEARTBEAT_URL, { method: 'POST' });
```

The token in the URL authenticates the ping; no DSN header is needed.

## Delivery behaviour

- Each request carries an `Idempotency-Key`; retries are stored once.
- Requests time out after 10 seconds. Network errors, timeouts and `5xx` are retried twice; other `4xx` are not.
- On `429`, the SDK pauses that endpoint for the `Retry-After` period and drops new events during the pause unless buffering is enabled.
- The `429` pause and the cap of 100 unfinished requests apply per endpoint, so a paused or backed-up log endpoint doesn't stop error delivery. There is no client-side per-minute budget; the server's per-project limits apply.
- Error messages longer than 2,000 characters are truncated by the SDK, and oversized payloads are trimmed to fit the server's field limits instead of being rejected. See [Limits](https://docs.errtap.com/api/limits).

## Troubleshooting

- **Nothing appears.** A `202` means the event was queued, not stored. Confirm the host in the DSN is reachable from the server.
- **`401`.** The key is wrong or revoked.
- **Process exits after an error.** That's `exitOnFatal: true`, matching Node's default crash behaviour. Set it to `false` if something else manages restarts.
- **Short-lived scripts lose events.** `await` the `captureException` call before the script exits.

## Requirements

- Node.js 18 or later (uses the global `fetch`) when you `import` it.
- ES module only, with TypeScript definitions included. There is no CommonJS build: loading it with `require()` needs Node.js 20.19+ or 22.12+, where `require(esm)` is enabled by default.

## Links

- [Node.js docs](https://docs.errtap.com/platforms/nodejs)
- [Ingest API](https://docs.errtap.com/api/ingest)
- [Issues](https://github.com/ErrTap/errtap-sdks/issues)

## License

MIT

## Diagnostics and tracing

Delivery counters are available from 0.5.1. The retry behavior below applies from 0.5.2.

### Request context and delivery

`init` accepts these optional settings for errors and logs. SDK identity is stamped after filtering.

| Setting | Behaviour |
|---|---|
| `getContext` | Return request-local values such as `requestId` and `traceId`. A nested `user` goes on error events only. |
| `beforeSend` | A synchronous function of `(event, kind)`. Return the edited JSON object to send it or `null` to drop it. Exceptions discard the event. |
| `scrubSensitive` | Set to `true` to mask common password, token, key, cookie and authorization fields and strip queries and fragments from URL fields. Scrubbing runs before and after `beforeSend`. Free text, stack traces and email addresses may still contain personal data. |
| `onDiagnostic` | Receive `{kind, outcome, status}` locally. For example, watch for `rejected`, `rate_limited`, `filtered` and `buffered`. Avoid sending these callbacks back through ErrTap. Accepted means queued. |
| `deliveryStats` | Set to `true` to count outcomes locally. Import `getDeliveryStats` from the SDK and read `getDeliveryStats()?.error?.accepted ?? 0`. It returns a snapshot since `init`, or `undefined` when disabled. No payloads or extra requests are collected. |
| `bufferOffline` | Keep up to 20 errors and logs in memory. When full, an incoming error can displace the oldest waiting log (`evicted_for_error`). Otherwise the new event is dropped (`buffer_full`). Call `flush()` when connectivity returns or after `Retry-After`. Closing the process or calling `init` clears the queue. |

Errors and logs retry independently, so a slow log request cannot stall error delivery. Since v0.5.3, the SDK reserves one of the 100 error request slots for a fatal crash.

Buffered sends keep their original keys. New events can overtake a failed event. New arrivals trigger retries of eligible buffered items with exponential backoff and jitter up to one minute. An explicit `flush()` skips this local delay and still respects server pauses. The SDK checks expiry on retry and drops events after one hour, or once the server has answered four send rounds over at least ten minutes. Rounds that never reach the server do not count.

For monthly quota and priority reserve responses, the SDK caps the pause at one hour so an upgrade can take effect before the monthly reset. Other limits honor the full `Retry-After`. Events that would expire during a pause are dropped with `retry_window_exceeded`. Short pauses preserve the queue. Counters describe outcomes, so a buffered event can later also count as accepted.

Feedback URLs always lose the query and fragment, including the default page URL. Entered names, email addresses and messages are preserved. Avoid putting secrets in the URL path or message.

On the server, await the error capture before sending feedback inside the same `withRequest` or `requestMiddleware` scope. This works without `getContext`. An unscoped, pending, filtered or rejected capture leaves feedback unlinked unless you pass an explicit `eventId`. Import the scope helpers from `@errtap/node/request.js` in Node runtimes only.

Use `startSpan('load basket', 'db.query')` or `startSpan('checkout', 'custom')` to time an operation, then call `span?.end()` or `span?.end('error')`. Pass `span?.context` to an error capture to correlate the two. The span emits one `errtap.span` log, which counts toward log usage. Avoid SQL text, query strings and identifiers in span names.

`instrumentFetch(fetch, { propagateTo: ['https://api.example.com'] })` returns a fetch wrapper that times each call. Pass an empty list to omit trace propagation. Only add trusted, exact origins that accept the `traceparent` header, including CORS preflights. No global fetch patch is required.

### Isolated Node requests

Use the Node-only request entrypoint with Express or Connect. Each request gets an isolated async context and one HTTP span. Add middleware once, before the routes it should monitor.

```js
import { init } from '@errtap/node';
import { requestContext, requestMiddleware } from '@errtap/node/request.js';

init({ dsn: process.env.ERRTAP_DSN, getContext: requestContext });
app.use('/orders', requestMiddleware('/orders'));
```

The request entrypoint also exports `withRequest({ requestId }, fn)` for background jobs and `addBreadcrumb(message)` for the current isolated scope. Parse incoming IDs with `getTraceContext(request.headers)` from the main package.

### Cron runs

Keep the full heartbeat URL server-side. Use a fresh run ID per execution and reuse it for completion. A check-in returns a boolean. Send only a sanitized summary on failure.

```js
import { checkIn } from '@errtap/node';
import { randomUUID } from 'node:crypto';

const runId = randomUUID();
await checkIn(process.env.ERRTAP_HEARTBEAT_URL, { status: 'start', runId });
try {
  await runJob();
  await checkIn(process.env.ERRTAP_HEARTBEAT_URL, { status: 'success', runId });
} catch (error) {
  await checkIn(process.env.ERRTAP_HEARTBEAT_URL, { status: 'failure', runId, error: 'Job failed' });
  throw error;
}
```

## Unreleased delivery fixes

Use `await flush()` to wait for outstanding requests and eligible buffered retries. Server pauses still apply. Reusing an object in user and context fields preserves both copies. Actual cycles are marked `[Circular]`. Capturing a thrown value with inaccessible properties uses a safe fallback. With a missing or unusable DSN, initialization removes any previously installed ErrTap crash handlers and leaves your own listeners in place.

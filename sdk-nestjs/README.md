# @errtap/nestjs

NestJS SDK for [ErrTap](https://www.errtap.com). A module that initializes [`@errtap/node`](../sdk-node) and registers a global exception filter, so unhandled exceptions are reported and Nest still renders its normal error response.

- Package: [`@errtap/nestjs` v0.5.3](https://www.npmjs.com/package/@errtap/nestjs/v/0.5.3)
- Docs: [docs.errtap.com/platforms/nestjs](https://docs.errtap.com/platforms/nestjs)

## Install

```bash
npm install @errtap/nestjs@0.5.3
```

npm installs `@errtap/node@^0.5.3` with this release.

## Quick start

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { ErrTapModule } from '@errtap/nestjs';

@Module({
  imports: [
    ErrTapModule.forRoot({
      dsn: process.env.ERRTAP_DSN!, // https://et_<key>@<host>/<project>
      environment: process.env.NODE_ENV,
      release: process.env.GIT_SHA,
    }),
  ],
})
export class AppModule {}
```

`forRoot` is global, so import it once in the root module. It works with both the Express and Fastify platforms.

## What gets reported

`ErrTapExceptionFilter` is registered as an `APP_FILTER`. For every exception that reaches it:

- `HttpException`s with a status below 500 (validation errors, `NotFoundException`, `UnauthorizedException`, …) are **not** reported.
- Everything else, including `5xx` `HttpException`s and plain errors, is reported. Non-`Error` values are wrapped in an `Error`.
- For HTTP errors, the filter adds the matched route template when available. It also reads validated request and trace IDs from `x-request-id` and `traceparent`.
- The filter then calls Nest's `BaseExceptionFilter`, so responses are unchanged.

The underlying Node SDK also reports uncaught exceptions and unhandled rejections outside the request cycle.

If you already have a global filter, you can extend `ErrTapExceptionFilter` instead:

```ts
import { ErrTapExceptionFilter } from '@errtap/nestjs';

export class AppFilter extends ErrTapExceptionFilter {}
```

## Configuration

`forRoot` takes the `@errtap/node` options:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `dsn` | `string` | required | URL DSN, or a bare `et_…` key when `endpoint` is set |
| `endpoint` | `string` | derived from the DSN | Full ingest URL override |
| `environment` | `string` | `'production'` | Environment attached to every event and log |
| `release` | `string` | none | Release identifier for release health and, once the release is registered, regression detection |
| `tags` | `Record<string, unknown>` | none | Tags attached to every event and log |
| `exitOnFatal` | `boolean` | `true` | Exit with code 1 after reporting an uncaught exception. Nest registers no crash handler of its own, so the default keeps Node's crash-and-restart behaviour |

If `dsn` is empty or invalid, the SDK is a no-op, so you can leave it unset in local development.

## Capturing errors

Everything from `@errtap/node` is re-exported:

```ts
import { captureException, captureMessage } from '@errtap/nestjs';

try {
  await this.billing.charge(order);
} catch (e) {
  await captureException(e as Error, {
    context: { orderId: order.id },
    user: { id: req.user.id },
  });
  throw e;
}
```

Capture options (`tags`, `context`, `user`, `level`, `fingerprint`, `release`, `url`) are listed in the [Node README](../sdk-node#capturing-errors).

## Logs

```ts
import { logger } from '@errtap/nestjs';

logger.info('job started', { jobId });
```

Levels: `debug`, `info`, `warn` (alias `warning`), `error`.

## User feedback

`captureFeedback` and `lastEventId` are re-exported from `@errtap/node`. Feedback is usually collected in the browser; see [`@errtap/browser`](../sdk-js-browser#user-feedback).

## Releases

Set `release` to your deploy identifier and mark deploys from CI with `POST /ingest/release` and an upload token. See the [Node README](../sdk-node#releases-and-source-maps).

## Cron heartbeats

Use `checkIn` for start and completion markers. For a simple success ping, POST the monitor's ping URL at the end of a successful `@Cron` job:

```ts
@Cron('0 3 * * *')
async nightly() {
  await this.reports.build();
  await fetch(process.env.NIGHTLY_HEARTBEAT_URL!, { method: 'POST' });
}
```

## Troubleshooting

- **4xx errors aren't showing up.** By design: only `5xx` and non-HTTP exceptions are reported. Capture others manually if you need them.
- **Errors handled by your own global filter are missing.** Only one filter handles each exception. If another global filter catches it first, extend `ErrTapExceptionFilter` in that filter, or call `captureException` from it.
- **Process exits after an uncaught error.** That's `exitOnFatal: true`. Set it to `false` if you handle restarts differently.

## Requirements

- `@nestjs/common` and `@nestjs/core` 10 or later (peer dependencies).
- The package is ES module only. Nest projects compile to CommonJS by default, and loading an ES module with `require()` needs Node.js 20.19+ or 22.12+. An ESM Nest project runs on Node.js 18 or later.

## Links

- [NestJS docs](https://docs.errtap.com/platforms/nestjs)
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

Errors and logs retry independently, so a slow log request cannot stall error delivery. The SDK reserves one of the 100 error request slots for a fatal crash. Since v0.5.3, the wrapper reports its own `sdkVersion` and the underlying package as `transportName` and `transportVersion`.

Buffered sends keep their original keys. New events can overtake a failed event. New arrivals trigger retries of eligible buffered items with exponential backoff and jitter up to one minute. An explicit `flush()` skips this local delay and still respects server pauses. The SDK checks expiry on retry and drops events after one hour, or once the server has answered four send rounds over at least ten minutes. Rounds that never reach the server do not count.

For monthly quota and priority reserve responses, the SDK caps the pause at one hour so an upgrade can take effect before the monthly reset. Other limits honor the full `Retry-After`. Events that would expire during a pause are dropped with `retry_window_exceeded`. Short pauses preserve the queue. Counters describe outcomes, so a buffered event can later also count as accepted.

Feedback URLs always lose the query and fragment, including the default page URL. Entered names, email addresses and messages are preserved. Avoid putting secrets in the URL path or message.

On the server, await the error capture before sending feedback inside the same `withRequest` or `requestMiddleware` scope. This works without `getContext`. An unscoped, pending, filtered or rejected capture leaves feedback unlinked unless you pass an explicit `eventId`. Import the scope helpers from `@errtap/node/request.js` in Node runtimes only.

Use `startSpan('load basket', 'db.query')` or `startSpan('checkout', 'custom')` to time an operation, then call `span?.end()` or `span?.end('error')`. Pass `span?.context` to an error capture to correlate the two. The span emits one `errtap.span` log, which counts toward log usage. Avoid SQL text, query strings and identifiers in span names.

`instrumentFetch(fetch, { propagateTo: ['https://api.example.com'] })` returns a fetch wrapper that times each call. Pass an empty list to omit trace propagation. Only add trusted, exact origins that accept the `traceparent` header, including CORS preflights. No global fetch patch is required.

With the Express adapter, set `getContext: requestContext` in `ErrTapModule.forRoot` and register `app.use(requestMiddleware())` before routes. Import both helpers from `@errtap/nestjs`. For isolated jobs use `withRequest({ requestId }, fn)` and `addBreadcrumb(message)`. The exception filter also reads incoming request and trace IDs on HTTP failures.

### Cron runs

Keep the full heartbeat URL server-side. Use a fresh run ID per execution and reuse it for completion. A check-in returns a boolean. Send only a sanitized summary on failure.

```js
import { checkIn } from '@errtap/nestjs';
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

Use `await flush()` to wait for outstanding requests and eligible buffered retries. Server pauses still apply. Reusing an object in user and context fields preserves both copies. Actual cycles are marked `[Circular]`. Capturing a thrown value with inaccessible properties uses a safe fallback. Without a usable DSN, initialization leaves process crash handling to your application. The filter preserves non-HTTP exceptions for the original transport and skips framework 4xx responses.

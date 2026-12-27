# @errtap/next

Next.js SDK for [ErrTap](https://www.errtap.com). Reports errors from both sides of an App Router app: the browser (through [`@errtap/browser`](../sdk-js-browser)) and the Node.js server (through [`@errtap/node`](../sdk-node)). Includes a request-error hook, Core Web Vitals, and a source-map uploader.

- Package: [`@errtap/next` v0.7.1](https://www.npmjs.com/package/@errtap/next/v/0.7.1)
- Docs: [docs.errtap.com/platforms/nextjs](https://docs.errtap.com/platforms/nextjs)

## Install

```bash
npm install @errtap/next@0.7.1
```

npm installs `@errtap/browser@^0.6.3` and `@errtap/node@^0.5.3` with this release.

| Import | Wraps | Use in |
| --- | --- | --- |
| `@errtap/next/client` (also the package root) | `@errtap/browser` | `instrumentation-client.ts`, Client Components |
| `@errtap/next/server` | `@errtap/node` | `instrumentation.ts`, Server Components, Route Handlers, Server Actions |

## Quick start

### Server: `instrumentation.ts`

Next calls `register()` for both the Node.js and Edge runtimes. Edge has no `process.on`, so initialize only on Node and load the server SDK with a dynamic import:

```ts
// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.ERRTAP_DSN) return;
  const { init } = await import('@errtap/next/server');
  init({
    dsn: process.env.ERRTAP_DSN, // https://et_<key>@<host>/<project>
    environment: process.env.NODE_ENV,
    release: process.env.ERRTAP_RELEASE || process.env.NEXT_PUBLIC_ERRTAP_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA,
  });
}

export async function onRequestError(error: unknown, request: any, context: any) {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.ERRTAP_DSN) return;
  const { onRequestError } = await import('@errtap/next/server');
  await onRequestError(error, request, context);
}
```

`onRequestError` reports errors thrown while rendering Server Components, in Route Handlers and in Server Actions. It records the request path and method plus Next's route context (`routerKind`, `routePath`, `routeType`, `renderSource`, `renderType`, `revalidateReason`). The hook extracts validated request and trace IDs from `x-request-id` and `traceparent`. It omits the raw headers and strips the query and fragment from the path.

The server `init` defaults `exitOnFatal` to `false` so Next keeps control of the process.

### Browser: `instrumentation-client.ts`

Requires Next.js 15.3 or later. The file runs before the app hydrates:

```ts
// instrumentation-client.ts
import { init } from '@errtap/next/client';

if (process.env.NEXT_PUBLIC_ERRTAP_DSN) {
  init({
    dsn: process.env.NEXT_PUBLIC_ERRTAP_DSN,
    environment: process.env.NODE_ENV,
    // must match the release the source maps are uploaded under
    release: process.env.NEXT_PUBLIC_ERRTAP_RELEASE || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
  });
}
```

On Next.js versions before 15.3, call the same `init` from a Client Component rendered in your root layout.

## Configuration

Both `init` functions take the options of the package they wrap.

| Option | Type | Default | Side | Description |
| --- | --- | --- | --- | --- |
| `dsn` | `string` | required | both | URL DSN, or a bare `et_…` key when `endpoint` is set |
| `endpoint` | `string` | derived from the DSN | both | Full ingest URL override |
| `environment` | `string` | `'production'` | both | Environment name |
| `release` | `string` | none | both | Release identifier; must match uploaded source maps |
| `tags` | `Record<string, unknown>` | none | both | Tags attached to every event and log |
| `vitals` | `boolean` | `true` | client | Report Core Web Vitals once per page view |
| `vitalsSampleRate` | `number` | `1` | client | Fraction of page views (0 to 1) that report vitals |
| `exitOnFatal` | `boolean` | `false` | server | Exit after reporting an uncaught exception |

### Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `ERRTAP_DSN` | server, build | DSN for the Node SDK; also tells the uploader which host to use |
| `NEXT_PUBLIC_ERRTAP_DSN` | browser | DSN for the browser SDK (same or a separate project) |
| `NEXT_PUBLIC_ERRTAP_RELEASE` | browser, server, build | Set this to the same release ID at build time and at runtime. |
| `ERRTAP_RELEASE` | server, build | Optional override for the server and uploader. If set, use the same value as `NEXT_PUBLIC_ERRTAP_RELEASE`. |
| `ERRTAP_AUTH_TOKEN` | build only | Upload token for source maps. A secret: never prefix it with `NEXT_PUBLIC_` |

The DSN is a write-only key, so exposing it through `NEXT_PUBLIC_` is expected. Keep real values in `.env.local` or your host's environment settings.

## Capturing errors

Import from the side you're on:

```ts
import { captureException, captureMessage, logger } from '@errtap/next/server';
// or '@errtap/next/client' in Client Components

try {
  await chargeCard();
} catch (err) {
  await captureException(err as Error, { tags: { flow: 'checkout' }, user: { id: userId } });
  throw err;
}
```

Both sides export `init`, `captureException`, `captureMessage`, `captureFeedback`, `lastEventId`, `logger` and `resolveDsn`. The server also exports `onRequestError`. See the [browser](../sdk-js-browser#capturing-errors) and [Node](../sdk-node#capturing-errors) READMEs for the capture options.

## Logs

```ts
logger.info('checkout started', { cartId });
```

Levels: `debug`, `info`, `warn` (alias `warning`), `error`.

## User feedback

From a Client Component, after an error:

```ts
import { captureFeedback } from '@errtap/next/client';

await captureFeedback({ message: 'Checkout froze', email });
```

The client defaults to the most recent capture on the page. A rejected or discarded event loses its automatic link. Pass an explicit `eventId` for feedback on an earlier error.

## Web Vitals

The client `init` reports LCP, INP, CLS, FCP and TTFB once per page load, when the page is first hidden. Results appear on the project's **Performance** page, ranked by page. Client-side route changes are not reported as separate page views.

```ts
init({ dsn, vitals: false });          // off
init({ dsn, vitalsSampleRate: 0.25 }); // 25% of page loads
```

Each vitals report counts as one event toward your monthly quota.

## Source maps and releases

Starting with v0.7.0, the uploader includes application source from server maps as well as browser maps. ErrTap de-minifies browser and server stack frames at ingest when three things line up:

1. **The build emits source maps:**

   ```js
   // next.config.mjs
   export default { productionBrowserSourceMaps: true };
   ```

2. **The maps are uploaded after the build.** The package ships `errtap-upload-sourcemaps`, which uploads every `.js.map` under `.next/static` and then deletes them so your source isn't served publicly. It also uploads the maps under `.next/server` that contain your own code, and leaves those files in place because Next.js never serves them:

   ```json
   {
     "scripts": {
       "build": "next build",
       "postbuild": "errtap-upload-sourcemaps"
     }
   }
   ```

   Pass a different build directory as the first argument if you changed `distDir`. Server frames are only matched in the default `.next` directory.

   Turbopack writes server maps by default. With `next build --webpack`, turn them on with `experimental: { serverSourceMaps: true }`.

   Review server source before enabling uploads. Keep secrets in environment variables.

3. **Events and maps share a release.** The uploader reads the release from `ERRTAP_RELEASE`, then `NEXT_PUBLIC_ERRTAP_RELEASE`, then `VERCEL_GIT_COMMIT_SHA`. Give both the client and server `init` the same value.

The uploader also reads `ERRTAP_DSN` or `NEXT_PUBLIC_ERRTAP_DSN` (to find the host), `ERRTAP_AUTH_TOKEN` (the upload token) and, for a bare-key DSN only, `ERRTAP_ENDPOINT`. If the token, DSN or release is missing, it removes the browser maps, keeps the server maps and logs that the upload was skipped.

### When two routes emit the same filename

From 0.7.1, the uploader keeps the browser route path when chunk names repeat. For example, `static/chunks/app/cart/page.js` and `static/chunks/app/orders/page.js` have separate maps. A server frame such as `server/app/cart/page.js` requires its own map. If it is missing, the frame stays unmapped.

The uploader reads maps in batches. An incomplete upload receipt or failed cleanup stops the build. You can retry an identical upload. If the API returns `409`, rebuild with a new release ID shared by the client, server and uploader. If your build runs `errtap sourcemaps upload .next`, upgrade the CLI to 0.3.1 and keep a single upload step.

Create the upload token under **Project settings → Upload tokens**. All plans support source map uploads. Marking a deployment requires release health.

## Cron heartbeats

Use `checkIn` for start and completion markers. For a simple success ping, POST a monitor's ping URL from your scheduled Route Handler or job when it succeeds:

```ts
await fetch(process.env.NIGHTLY_HEARTBEAT_URL!, { method: 'POST' });
```

## Troubleshooting

- **Server errors missing.** Check `instrumentation.ts` is at the project root (or in `src/`) and that `ERRTAP_DSN` is set for the server runtime, not only at build time.
- **Browser errors missing.** `NEXT_PUBLIC_` variables are inlined at build time; rebuild after changing them.
- **Edge errors.** The Edge runtime is skipped by the snippet above. Capture manually with the client SDK or move the route to the Node.js runtime.
- **Frames stay minified.** Look for the uploader's log line in the build output. The client `release` must equal the uploaded release exactly.
- **`[errtap] no .js.map files`.** `productionBrowserSourceMaps` is off, or the build directory isn't `.next`.

## Requirements

- Next.js 13 or later (peer dependency); `instrumentation-client.ts` needs 15.3+.
- Node.js 18 or later for the server SDK and the uploader.

## Links

- [Next.js docs](https://docs.errtap.com/platforms/nextjs)
- [Performance and Web Vitals](https://docs.errtap.com/concepts/performance)
- [Issues](https://github.com/ErrTap/errtap-sdks/issues)

## License

MIT

## React component stacks

Import `captureReactError` from `@errtap/next/client` and call
`captureReactError(error, info)` inside a React error boundary's `componentDidCatch`.
If you own the React root, you can also pass it as `onRecoverableError` to
`hydrateRoot`. Frameworks such as Next.js manage their own roots. Global error
listeners can only capture the component stack when the framework attaches it.

## Diagnostics and tracing

Delivery counters are available from 0.6.1. The retry behavior below applies from 0.6.2.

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

Errors and logs retry independently, so a slow log request cannot stall error delivery. On the server, the SDK reserves one of the 100 error request slots for a fatal crash. The wrapper reports its own `sdkVersion` and the underlying package as `transportName` and `transportVersion`. In the browser, `lastEventId()` is available immediately and clears if that event is rejected, discarded or expires. A repeated error can then be sent again.

Buffered sends keep their original keys. New events can overtake a failed event. New arrivals trigger retries of eligible buffered items with exponential backoff and jitter up to one minute. An explicit `flush()` skips this local delay and still respects server pauses. The SDK checks expiry on retry and drops events after one hour, or once the server has answered four send rounds over at least ten minutes. Rounds that never reach the server do not count.

For monthly quota and priority reserve responses, the SDK caps the pause at one hour so an upgrade can take effect before the monthly reset. Other limits honor the full `Retry-After`. Events that would expire during a pause are dropped with `retry_window_exceeded`. Short pauses preserve the queue. Counters describe outcomes, so a buffered event can later also count as accepted.

Feedback URLs always lose the query and fragment, including the default page URL. Entered names, email addresses and messages are preserved. Avoid putting secrets in the URL path or message.

On the server, await the error capture before sending feedback inside the same `withRequest` or `requestMiddleware` scope. This works without `getContext`. An unscoped, pending, filtered or rejected capture leaves feedback unlinked unless you pass an explicit `eventId`. Import the scope helpers from `@errtap/node/request.js` in Node runtimes only.

Use `startSpan('load basket', 'db.query')` or `startSpan('checkout', 'custom')` to time an operation, then call `span?.end()` or `span?.end('error')`. Pass `span?.context` to an error capture to correlate the two. The span emits one `errtap.span` log, which counts toward log usage. Avoid SQL text, query strings and identifiers in span names.

`instrumentFetch(fetch, { propagateTo: ['https://api.example.com'] })` returns a fetch wrapper that times each call. Pass an empty list to omit trace propagation. Only add trusted, exact origins that accept the `traceparent` header, including CORS preflights. No global fetch patch is required.

Use `@errtap/next/client` for sessions, `captureReactError` and breadcrumbs. Server-side `onRequestError` reads validated request and trace IDs without collecting raw headers.

### Sessions and breadcrumbs

Set `sessions: true` to emit one anonymous `errtap.session` log per initialization. Initialize once per page or app launch and supply a release and environment that match the deployment marker. Each start consumes one log. These launch markers alone cannot establish a crash-free session rate. Release health requires authenticated starts and terminal outcomes from a trusted server-side collector. See [session coverage](https://docs.errtap.com/concepts/performance).

Call `addBreadcrumb('checkout opened', { step: 1 })` before important actions. Up to 20 recent entries are attached to the next errors. Only use non-sensitive labels and small payloads.

### Cron runs

Keep the full heartbeat URL server-side. Use a fresh run ID per execution and reuse it for completion. A check-in returns a boolean. Send only a sanitized summary on failure.

```js
import { checkIn } from '@errtap/next/server';

const runId = crypto.randomUUID();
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

Use `await flush()` to wait for outstanding requests and eligible buffered retries. Server pauses still apply. Reusing an object in user and context fields preserves both copies. Actual cycles are marked `[Circular]`. Capturing a thrown value with inaccessible properties uses a safe fallback. Without a usable server DSN, initialization leaves process crash handling to Next.js and your application.

# @errtap/react-native

React Native SDK for [ErrTap](https://www.errtap.com). Captures uncaught JavaScript errors in React Native and Expo apps, keeps fatal crash reports that couldn't be sent in time, and sends structured logs. Includes a source-map uploader. No dependencies.

- Package: [`@errtap/react-native` v0.5.5](https://www.npmjs.com/package/@errtap/react-native/v/0.5.5)
- Docs: [docs.errtap.com/platforms/react-native](https://docs.errtap.com/platforms/react-native)

## Install

```bash
npm install @errtap/react-native@0.5.5
# optional, for offline crash persistence
npm i @react-native-async-storage/async-storage
```

## Quick start

**React Native before 0.80.** Use SDK 0.5.2 or later to use a full URL DSN on older runtimes. You can pass the full DSN as `dsn` and omit `endpoint`. If you supply an invalid DSN, the SDK warns that reporting is off.

SDK 0.5.3 adds full host and port validation on every runtime. Use ASCII hostnames (Punycode for internationalized names), standard IPv4 or bracketed IPv6. An endpoint override must be an absolute HTTP or HTTPS URL without embedded credentials. Use ports 1 through 65535. A malformed destination disables reporting and triggers a warning.

The bare key and explicit endpoint below also work with 0.5.1, where URL parsing can silently disable reporting. For `https://et_example@api.errtap.com/42`, the key is `et_example` and the endpoint is `https://api.errtap.com/ingest/error`. Use your own DSN host.

Call `init` once, as early as possible in your entry file:

```ts
// index.js or App.tsx
import { init } from '@errtap/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

init({
  dsn: process.env.EXPO_PUBLIC_ERRTAP_KEY!, // bare et_… key
  endpoint: 'https://api.errtap.com/ingest/error',
  environment: __DEV__ ? 'development' : 'production',
  release: '1.0.0',
  storage: AsyncStorage,
});
```

With Expo, set `EXPO_PUBLIC_ERRTAP_KEY` to the bare project key. The DSN is a write-only key, so shipping it in the app binary is expected.

## What gets captured

- **Uncaught JS errors**, through React Native's global `ErrorUtils` handler. The SDK reports the error, then calls the previous handler, so the red box in development and the crash in release builds behave as before. Repeated `init` calls don't stack handlers.
- **Fatal errors in release builds.** React Native's handler ends the app, so the SDK holds it for up to 2 seconds while the report is sent. With `storage`, the report is saved first and re-sent on next launch if the app died before it went out. A report that did arrive is not stored twice.
- **Unhandled promise rejections**, in production builds on Hermes only, through Hermes' rejection tracker. Other runtimes are not patched.

Every event carries `platform: react-native` as a tag, and `os` / `osVersion` in its context. Errors caught by the global `ErrorUtils` handler are tagged `fatal: true|false`; unhandled rejections are tagged `unhandledPromise: true`. Manual `captureException` / `captureMessage` calls get no `fatal` tag unless you pass one.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `dsn` | `string` | required | URL DSN, or a bare `et_…` key when `endpoint` is set |
| `endpoint` | `string` | derived from the DSN | Full ingest URL override |
| `environment` | `string` | `'production'` | Environment attached to every event and log |
| `release` | `string` | none | App version. Must match the release of uploaded source maps |
| `tags` | `Record<string, unknown>` | none | Tags attached to every event and log |
| `storage` | `{ getItem, setItem, removeItem }` | none | Key-value store (sync or async) for fatal crash persistence, e.g. AsyncStorage |

If the DSN can't be parsed, the SDK becomes a no-op.

## Capturing errors

```ts
import { captureException, captureMessage } from '@errtap/react-native';

try {
  await pay();
} catch (e) {
  captureException(e, { tags: { screen: 'Checkout' }, user: { id: userId } });
}

captureMessage('offline mode entered', { level: 'warning' });
```

Both calls are fire-and-forget and never throw. The second argument accepts `tags`, `context`, `user`, `level`, `fingerprint`, `release` and `url`, as in the [browser SDK](../sdk-js-browser#capturing-errors).

## Logs and breadcrumbs

```ts
import { logger } from '@errtap/react-native';

logger.info('checkout opened', { items: 3 });
```

Levels: `debug`, `info`, `warn` (alias `warning`), `error`. Each log is sent to the **Logs** page and also kept as a breadcrumb; the last 20 breadcrumbs are attached to the next error's context.

## User feedback and Web Vitals

Not available in this SDK. User feedback can be sent from a backend with [`@errtap/node`](../sdk-node#user-feedback) or with `POST /ingest/feedback`.

## Source maps and releases

Release bundles are minified. Upload the bundle's source map under the same `release` you pass to `init`, once per platform:

```bash
# Android (iOS: --bundle-output main.jsbundle)
npx react-native bundle --platform android --dev false \
  --entry-file index.js \
  --bundle-output index.android.bundle \
  --sourcemap-output index.android.bundle.map

# Set ERRTAP_AUTH_TOKEN and the full ERRTAP_DSN in CI.
ERRTAP_RELEASE=1.0.0 \
  npx errtap-upload-sourcemaps --sourcemap index.android.bundle.map
```

| Flag / variable | Description |
| --- | --- |
| `--sourcemap <path>` | Required. Path to the source map |
| `--bundle <name>` | Filename the runtime stack references. Defaults to the source map name without `.map` |
| `ERRTAP_AUTH_TOKEN` | Upload token from Project settings → Upload tokens. Keep it in CI; never bundle it into the app |
| `ERRTAP_DSN` | Project DSN, used only to find the host |
| `ERRTAP_RELEASE` | Must equal the `release` passed to `init` |
| `ERRTAP_ENDPOINT` | Ingest origin, only for a bare-key DSN |

With **Hermes**, upload the composed map (the Metro map composed with the Hermes bytecode map, for example via `react-native/scripts/compose-source-maps.js`), or columns won't line up. The uploader doesn't delete the map; it's a build artifact, not part of the app.

## Cron heartbeats

Not applicable on devices. Use the backend SDKs or `POST /ingest/heartbeat/<token>` from your server jobs.

## Delivery behaviour

- Each request carries an `Idempotency-Key` and times out after 10 seconds.
- Non-fatal events are sent once by default. Enable `bufferOffline` for retries. Fatal events are persisted first when `storage` is set.
- A `429` pauses the affected endpoint. Saved fatal reports retain their retry time across launches.
- Error messages longer than 2,000 characters are truncated by the SDK, and oversized payloads are trimmed to fit the server's field limits instead of being rejected. See [Limits](https://docs.errtap.com/api/limits).

## Troubleshooting

- **Nothing in development.** Errors are captured in `__DEV__`, but promise rejections are only tracked in production Hermes builds.
- **Crashes missing in release builds.** Pass `storage` so reports survive a crash while offline; they're sent on the next launch.
- **Frames stay minified.** The `release` in `init` must match `ERRTAP_RELEASE`, and `--bundle` must match the file name in the stack (`index.android.bundle` or `main.jsbundle`). On Hermes, upload the composed map.

## Requirements

- React Native 0.72 or later (optional peer dependency); works with Expo.
- The uploader runs on Node.js 18 or later.

## Links

- [React Native docs](https://docs.errtap.com/platforms/react-native)
- [Issues](https://github.com/ErrTap/errtap-sdks/issues)

## License

MIT

## Diagnostics and tracing

Delivery counters are available from 0.5.1. The retry behavior below applies from 0.5.4.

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

Errors and logs retry independently, so a slow log request cannot stall error delivery. The SDK reserves one of the 100 error request slots for a fatal crash.

Buffered sends keep their original keys. New events can overtake a failed event. New arrivals trigger retries of eligible buffered items with exponential backoff and jitter up to one minute. An explicit `flush()` skips this local delay and still respects server pauses. The SDK checks expiry on retry and drops events after one hour, or once the server has answered four send rounds over at least ten minutes. Rounds that never reach the server do not count.

For monthly quota and priority reserve responses, the SDK caps the pause at one hour so an upgrade can take effect before the monthly reset. Other limits honor the full `Retry-After`. Events that would expire during a pause are dropped with `retry_window_exceeded`. Short pauses preserve the queue. Counters describe outcomes, so a buffered event can later also count as accepted.

With `storage`, the latest fatal crash has its own persistent slot. A launch or `flush()` retries it after the server’s delay, with the original key and project. The SDK discards it after four failed attempts or seven days when next checked. In v0.5.5, a busy transport or server pause does not consume an attempt. A delay saved by an older SDK without a rate limit reason applies only to that saved crash.

Use `startSpan('load basket', 'db.query')` or `startSpan('checkout', 'custom')` to time an operation, then call `span?.end()` or `span?.end('error')`. Pass `span?.context` to an error capture to correlate the two. The span emits one `errtap.span` log, which counts toward log usage. Avoid SQL text, query strings and identifiers in span names.

`instrumentFetch(fetch, { propagateTo: ['https://api.example.com'] })` returns a fetch wrapper that times each call. Pass an empty list to omit trace propagation. Only add trusted, exact origins that accept the `traceparent` header, including CORS preflights. No global fetch patch is required.

### Sessions and breadcrumbs

Set `sessions: true` to emit one anonymous `errtap.session` log per initialization. Initialize once per page or app launch and supply a release and environment that match the deployment marker. Each start consumes one log. These launch markers alone cannot establish a crash-free session rate. Release health requires authenticated starts and terminal outcomes from a trusted server-side collector. See [session coverage](https://docs.errtap.com/concepts/performance).

Call `addBreadcrumb('checkout opened', { step: 1 })` before important actions. Up to 20 recent entries are attached to the next errors. Only use non-sensitive labels and small payloads.

The memory buffer is separate from fatal-crash storage. Supply the existing storage adapter to persist a pending fatal report across launches.

## Unreleased delivery fixes

Use `await flush()` to wait for outstanding requests and eligible buffered retries. Server pauses still apply. Reusing an object in user and context fields preserves both copies. Actual cycles are marked `[Circular]`. Capturing a thrown value with inaccessible properties uses a safe fallback. Fatal reports in device storage still follow the saved retry deadline.

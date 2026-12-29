<p align="center">
  <a href="https://www.errtap.com"><img src="./assets/errtap.png" width="104" height="104" alt="ErrTap"></a>
</p>

<h1 align="center">ErrTap SDKs</h1>

<p align="center">
  Capture the error, follow the logs and see which release introduced it.
</p>

<p align="center">
  <a href="https://docs.errtap.com"><strong>Documentation</strong></a> ·
  <a href="https://app.errtap.com/login">Sign in</a> ·
  <a href="https://www.errtap.com/changelog">Changelog</a> ·
  <a href="https://github.com/ErrTap/errtap-sdks/issues">Issues</a> ·
  <a href="./LICENSE">MIT license</a>
</p>

## Connect your app

For **Next.js, Vite, Node.js or Expo**, run the [ErrTap CLI](./sdk-cli) in your app directory with Node.js 22.12 or later.

```sh
npx @errtap/cli@0.3.3 init
```

The wizard detects your framework, installs the SDK and opens your browser so you can sign in and pick a project. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Run `npx @errtap/cli@0.3.3 doctor` to check your credentials without sending an event.

[Other package managers](./sdk-cli#run-from-the-app-directory) · [Upgrade an existing installation](https://docs.errtap.com/cli#upgrade-an-existing-installation) · [Keep your Sentry SDK](https://docs.errtap.com/platforms/sentry-sdks)

## Choose your SDK

Every package README has the same shape: what it reports, install, set up, check that it works, then the most used options.

| Package | Platform | Published version | Install | Docs |
| --- | --- | --- | --- | --- |
| [`@errtap/browser`](./sdk-js-browser) | Browser JS | 0.6.5 | `npm install @errtap/browser@0.6.5` | [Browser](https://docs.errtap.com/platforms/browser) |
| [`@errtap/node`](./sdk-node) | Node.js 18+ (ESM) | 0.5.5 | `npm install @errtap/node@0.5.5` | [Node.js](https://docs.errtap.com/platforms/nodejs) |
| [`@errtap/next`](./sdk-next) | Next.js 13+ | 0.7.3 | `npm install @errtap/next@0.7.3` | [Next.js](https://docs.errtap.com/platforms/nextjs) |
| [`@errtap/nestjs`](./sdk-nestjs) | NestJS 10+ | 0.5.5 | `npm install @errtap/nestjs@0.5.5` | [NestJS](https://docs.errtap.com/platforms/nestjs) |
| [`@errtap/vue`](./sdk-vue) | Vue 3 | 0.1.1 | `npm install @errtap/vue@0.1.1` | [Vue](https://docs.errtap.com/platforms/javascript/vue) |
| [`@errtap/nuxt`](./sdk-nuxt) | Nuxt 3.12+ / 4 | 0.1.1 | `npm install @errtap/nuxt@0.1.1` | [Nuxt](https://docs.errtap.com/platforms/javascript/nuxt) |
| [`@errtap/fastify`](./sdk-fastify) | Fastify 4.10+ | 0.1.1 | `npm install @errtap/fastify@0.1.1` | [Fastify](https://docs.errtap.com/platforms/javascript/fastify) |
| [`@errtap/react-native`](./sdk-react-native) | React Native 0.72+ / Expo | 0.5.7 | `npm install @errtap/react-native@0.5.7` | [React Native](https://docs.errtap.com/platforms/react-native) |
| [`errtap/laravel`](./sdk-laravel-php) | Laravel, PHP 8.1+ | 0.6.2 | `composer require errtap/laravel:0.6.2` | [Laravel](https://docs.errtap.com/platforms/laravel) |
| [`ErrTap`](./sdk-dotnet) | ASP.NET Core, .NET 8+ | 0.5.1 | `dotnet add package ErrTap --version 0.5.1` | [.NET](https://docs.errtap.com/platforms/dotnet) |
| [`github.com/ErrTap/errtap-sdks/sdk-go`](./sdk-go) | Go 1.22+ | 0.4.0 | `go get github.com/ErrTap/errtap-sdks/sdk-go@v0.4.0` | [Go](https://docs.errtap.com/platforms/go) |
| [`errtap` for Python](./sdk-python) | Python 3.9+, with Django | 0.1.0 | `pip install errtap==0.1.0` | [Python](https://docs.errtap.com/platforms/python) |
| [`errtap` for Ruby](./sdk-ruby) | Ruby 3.2+, Rails 7.2+ | 0.1.0 | `bundle add errtap --version 0.1.0` | [Ruby](https://docs.errtap.com/platforms/ruby) |

For .NET, [add-on packages](./sdk-dotnet#errtap-sdk-for-net) for Serilog, Entity Framework Core, Hangfire and others are available at 0.5.1.

Use the App Router for Next.js. Node.js apps using CommonJS need 20.19+ or 22.12+.

For Go, commit the resolved version in your app’s `go.mod` for reproducible builds.

<details>
<summary><strong>Upgrading an existing project</strong></summary>

Compare installed and published versions in **Project settings → SDK health**. The source here can include changes ahead of a release.

```sh
npx @errtap/cli@0.3.3 upgrade --dry-run
```

For Next.js, run `npx @errtap/cli@0.3.3 upgrade --sourcemaps --dry-run`. Check which uploader your build runs. Use `@errtap/next@0.7.3` for `errtap-upload-sourcemaps` or `@errtap/cli@0.3.3` for `errtap sourcemaps upload .next`. Keep one upload step. Review the changes before removing `--dry-run`, then rebuild with a fresh release ID.

The [React Native SDK](./sdk-react-native#set-up) accepts URL DSNs on runtimes before 0.80 and validates the destination host and port. Enable [Laravel scrubbing](./sdk-laravel-php#common-settings) to redact sensitive arrays and check the output of `beforeSend`.

</details>

## Find the cause of a Laravel or Go error

In **Issues**, open an issue and select an event. **Where this happened** shows the application frame and any route or job details. **Why this happened** explains the available evidence for that event. Two events in the same issue can have different causes.

| SDK | What to capture | Example |
| --- | --- | --- |
| [Laravel 0.6.0+](./sdk-laravel-php#why-this-happened) | Pass the exception to `captureException`. Refresh cached configuration and restart workers after upgrading. | A failed HTTP response with status 429 produces `http_429`. |
| [Go 0.3.0+](https://docs.errtap.com/platforms/go#why-this-happened) | Pass the original error to `CaptureError` near the failure. Wrap it with `%w` to preserve the cause. Rebuild and redeploy. | A wrapped `context.DeadlineExceeded` produces `deadline`. |

Original exception and panic text stays local by default. Preserve `context.errtapCause` in custom filters. Manual messages, logs and custom fields need their own privacy review. [Understand missing causes and older events](https://docs.errtap.com/concepts/errors#laravel-and-go-error-details).

## Capture a browser error

[Sign in to ErrTap](https://app.errtap.com/login) and copy your DSN from **Project settings → Client keys**. Initialize the SDK once, then capture exceptions that your application handles.

```js
import { init, captureException } from '@errtap/browser';

init({ dsn: 'https://et_<key>@api.errtap.com/<project>' });

try {
  await saveOrder();
} catch (error) {
  captureException(error);
  showSaveFailure();
}
```

> [!IMPORTANT]
> The DSN is a write-only key for event ingestion. Keep the separate **upload token** for source maps, release markers and Laravel queue control in CI or on a trusted worker.

## Compare capabilities

All eight SDKs support manual error capture, structured logs, operation spans, context, filtering and SDK diagnostics.

| Feature | Browser | Node.js | Next.js | NestJS | React Native | Laravel | .NET | Go |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Uncaught errors | ✓ | ✓ | Client + server | Filter | ✓ | Hook | Middleware (0.4.0 adds crashes, tasks and `ILogger`) | Defer or middleware |
| [Error locations and causes](#find-the-cause-of-a-laravel-or-go-error) | No | No | No | No | No | ✓ | No | ✓ |
| User feedback | ✓ | ✓ | ✓ | ✓ | No | No | No | No |
| Web Vitals | ✓ | No | Client | No | No | No | No | No |
| Request timings | No | Middleware | No | Express middleware | No | Opt-in | Opt-in | Opt-in (0.4.0+) |
| Source maps | CLI | CLI | Built in | CLI | Built in | No | No | No |
| Slow queries and N+1 | No | No | No | No | No | ✓ | No | No |
| Queue diagnostics | No | No | No | No | No | ✓ | No | No |
| Session starts | Opt-in | No | Client | No | Opt-in | No | No | No |
| Cron helper | No | ✓ | Server | ✓ | No | ✓ | ✓ | ✓ |
| Delivery counters | Opt-in | Opt-in | Opt-in | Opt-in | Opt-in | No | No | ✓ |
| Offline buffer | Opt-in | Opt-in | Opt-in | Opt-in | Opt-in | No | No | No |

Session and span reporting uses the log quota. Any language can send a cron heartbeat with an HTTP request to the monitor URL.

<details>
<summary><strong>Delivery, retries and rate limits</strong></summary>

- **Never break the host app.** A missing or invalid DSN turns the SDK into a no-op, and send failures are swallowed.
- **Same DSN format.** `https://et_<key>@<host>/<project>`, or a bare `et_…` key together with an explicit `endpoint`.
- **Idempotent sends.** Every error or log carries an `Idempotency-Key`, so retries are stored once.
- **Rate limits.** A `429` pauses the affected endpoint. Monthly quota and priority reserve pauses last at most one hour. Other limits use the full `Retry-After`. Laravel can share pauses across workers with `ERRTAP_COOLDOWN_CACHE_STORE`.
- **Offline delivery.** With `bufferOffline: true`, the JavaScript SDKs hold up to 20 errors and logs in memory for up to one hour. Call `flush()` when connectivity returns. Server pauses still apply. React Native can also save a fatal crash to device storage.
- **Local delivery counters.** In the JavaScript SDKs, enable `deliveryStats: true` and read `getDeliveryStats()?.log?.rate_limited ?? 0`. Counters reset on init and do not consume quota.
- **Asynchronous ingest.** The API answers `202` once an event is queued; issues appear a moment later.

</details>

## Work on the SDKs

- `sdk-js/` is the shared source for the browser and Node SDKs. `sdk-js-browser/index.js`, `sdk-node/index.js` and `sdk-react-native/telemetry.js` are generated from it with `node sync.mjs`; edit `sdk-js/`, not the generated files.
- One folder per published package; each has its own `README.md`.
- `sdk-dotnet-tests/` holds transport tests for the .NET SDK.
- `sdk-dotnet-integrations/` holds the `ErrTap.*` add-on packages for .NET, and `sdk-dotnet-integrations-tests/` tests them.
- `sdk-dotnet-demo/` is a [demo app](./sdk-dotnet-demo) that uses every .NET package.
- Run `go vet ./...` and `go test -race ./...` from `sdk-go/`.
- Run the JS SDK tests with `npm run test:sdk` from the ErrTap monorepo root.

See the [release runbook](./PUBLISHING.md) for packaging and registry checks.

## Issues and contributions

[Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version, runtime and a minimal reproduction with credentials removed. This repository mirrors the SDKs from ErrTap’s main codebase. We review contributions here and apply accepted changes upstream.

For security reports, email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](./LICENSE) © ErrTap

### Telemetry privacy

The JavaScript, Laravel and .NET releases listed above mask common sensitive fields by default, including nested metadata added by callbacks. Older releases may require explicit configuration. Never put credentials in free-form messages. See the [privacy guide](https://docs.errtap.com/guides/protect-data).

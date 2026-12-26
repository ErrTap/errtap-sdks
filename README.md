# ErrTap SDKs

Official SDKs for [ErrTap](https://www.errtap.com): error tracking, logs, Web Vitals, uptime and cron monitoring, and alerts for startups.

| Package | Platform | Published version | Install | Docs |
| --- | --- | --- | --- | --- |
| [`@errtap/browser`](./sdk-js-browser) | Browser, any JS framework | 0.6.3 | `npm install @errtap/browser@0.6.3` | [Browser](https://docs.errtap.com/platforms/browser) |
| [`@errtap/node`](./sdk-node) | Node.js 18+ (ESM); 20.19+ or 22.12+ from CommonJS | 0.5.3 | `npm install @errtap/node@0.5.3` | [Node.js](https://docs.errtap.com/platforms/nodejs) |
| [`@errtap/next`](./sdk-next) | Next.js 13+ (App Router) | 0.7.0 | `npm install @errtap/next@0.7.0` | [Next.js](https://docs.errtap.com/platforms/nextjs) |
| [`@errtap/nestjs`](./sdk-nestjs) | NestJS 10+ | 0.5.3 | `npm install @errtap/nestjs@0.5.3` | [NestJS](https://docs.errtap.com/platforms/nestjs) |
| [`@errtap/react-native`](./sdk-react-native) | React Native 0.72+, Expo | 0.5.5 | `npm install @errtap/react-native@0.5.5` | [React Native](https://docs.errtap.com/platforms/react-native) |
| [`errtap/laravel`](./sdk-laravel-php) | Laravel, PHP 8.1+ | 0.4.4 | `composer require errtap/laravel:0.4.4` | [Laravel](https://docs.errtap.com/platforms/laravel) |
| [`ErrTap`](./sdk-dotnet) | ASP.NET Core, .NET 8+ | 0.3.2 | `dotnet add package ErrTap --version 0.3.2` | [.NET](https://docs.errtap.com/platforms/dotnet) |

The [Go SDK](./sdk-go) is available from source for Go 1.22 and later. It includes `net/http` panic reporting, structured logs, operation spans and cron check-ins.

The [React Native SDK](./sdk-react-native#install) supports URL DSNs on runtimes before 0.80 and validates the destination host and port. With [Laravel scrubbing](./sdk-laravel-php#install) enabled, the SDK redacts sensitive arrays and checks the output of `beforeSend` before sending events.

Already using a Sentry SDK? Point it at your ErrTap DSN. See [Sentry SDKs](https://docs.errtap.com/platforms/sentry-sdks).

Package source can be ahead of the registries while a release is being tested. The versions above are published on npm, Packagist and NuGet. In **Project settings → SDK health**, compare versions reported by your applications with the registry releases. Maintainers can follow the [release runbook](PUBLISHING.md).

## Set up an application

Already connected? Run `npx @errtap/cli@latest upgrade --dry-run` to preview updates. For Next.js server maps, use `npx @errtap/cli@latest upgrade --sourcemaps`. [Upgrade guide](https://docs.errtap.com/cli#upgrade-an-existing-installation)

The [ErrTap CLI](./sdk-cli) sets up Next.js, Vite, Node.js and Expo apps. It can check project credentials without sending events, upload source maps from CI and mark deployments. Run `npx @errtap/cli@latest init` in the app directory or follow the [pnpm, Yarn and Bun instructions](./sdk-cli#run-from-the-app-directory).

## What each SDK covers

| | Browser | Node | Next | NestJS | React Native | Laravel | .NET | Go |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Uncaught errors | yes | yes | yes (both sides) | yes (filter) | yes | via exception hook | yes (middleware) | defer or middleware |
| Manual capture | yes | yes | yes | yes | yes | yes | yes | yes |
| Structured logs | yes | yes | yes | yes | yes | yes | yes | yes |
| User feedback | yes | yes | yes | yes | no | no | no | no |
| Web Vitals | yes | no | yes (client) | no | no | no | no | no |
| Source-map uploader | curl | curl | `errtap-upload-sourcemaps` | curl | `errtap-upload-sourcemaps` | n/a | n/a | n/a |
| Slow query / N+1 | no | no | no | no | no | yes | no | no |
| Queue diagnostics | no | no | no | no | no | yes | no | no |
| SDK identity, context, filtering and diagnostics | yes | yes | yes | yes | yes | yes | yes | yes |
| Session starts | opt-in | no | client | no | opt-in | no | no | no |
| Operation spans | yes | yes | yes | yes | yes | yes | yes | yes |
| Cron run helper | no | yes | server | yes | no | yes | yes | yes |
| Local delivery counters | opt-in | opt-in | opt-in | opt-in | opt-in | no | no | yes |
| Memory buffer for transient failures | opt-in | opt-in | opt-in | opt-in | opt-in | no | no | no |

Session and span reporting is optional and uses the log quota. Cron heartbeats are plain HTTP pings to a monitor URL and work from any language.

## Quick start

```js
import { init, captureException } from '@errtap/browser';

init({ dsn: 'https://et_<key>@<host>/<project>' });

try {
  risky();
} catch (error) {
  captureException(error);
}
```

Create a project at [app.errtap.com](https://app.errtap.com) and copy its DSN from **Project settings → Client keys**. The DSN is a write-only ingest key; it's safe in client bundles. Source-map uploads, release markers and Laravel queue control use a separate **upload token** (Project settings → Upload tokens), which is a secret for trusted build systems or workers.

## Shared behaviour

All SDKs follow these rules:

- **Never break the host app.** A missing or invalid DSN turns the SDK into a no-op, and send failures are swallowed.
- **Same DSN format.** `https://et_<key>@<host>/<project>`, or a bare `et_…` key together with an explicit `endpoint`.
- **Idempotent sends.** Every error or log carries an `Idempotency-Key`, so retries are stored once.
- **Rate limits.** A `429` pauses the affected endpoint. Monthly quota and priority reserve pauses last at most one hour. Other limits use the full `Retry-After`. Laravel can share pauses across workers with `ERRTAP_COOLDOWN_CACHE_STORE`.
- **Offline delivery.** With `bufferOffline: true`, the JavaScript SDKs hold up to 20 errors and logs in memory for up to one hour. Call `flush()` when connectivity returns. Server pauses still apply. React Native can also save a fatal crash to device storage.
- **Local delivery counters.** In the JavaScript SDKs, enable `deliveryStats: true` and read `getDeliveryStats()?.log?.rate_limited ?? 0`. Counters reset on init and do not consume quota.
- **Asynchronous ingest.** The API answers `202` once an event is queued; issues appear a moment later.

## Layout

- `sdk-js/` is the shared source for the browser and Node SDKs. `sdk-js-browser/index.js`, `sdk-node/index.js` and `sdk-react-native/telemetry.js` are generated from it with `node sync.mjs`; edit `sdk-js/`, not the generated files.
- One folder per published package; each has its own `README.md`.
- `sdk-dotnet-tests/` holds transport tests for the .NET SDK.
- Run the Go checks with `cd sdk-go && go vet ./... && go test -race ./...` from this directory.
- Run the JS SDK tests with `npm run test:sdk` from the ErrTap monorepo root.

## Issues and contributions

Bug reports and feature requests are welcome in [Issues](https://github.com/ErrTap/errtap-sdks/issues). This repository is published automatically from ErrTap's main codebase, where the SDKs are tested against the ingest API, so pull requests can't be merged here directly. We read every one and port the good ones.

Security issues: please email security@errtap.com instead of opening a public issue.

## License

[MIT](./LICENSE)

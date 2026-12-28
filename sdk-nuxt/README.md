<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Nuxt

[![npm version](https://img.shields.io/npm/v/@errtap/nuxt.svg)](https://www.npmjs.com/package/@errtap/nuxt)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your Nuxt app breaks, on the server or in the browser. One module covers both sides.

## What it reports

- Errors in API routes, server middleware and server rendering
- Errors in pages, components, plugins and route middleware in the browser
- Pages that fail to load, and errors in timers and promises that nothing caught
- Page speed (Core Web Vitals) from real visits
- Errors, logs and user feedback you send yourself

Errors with a `4xx` status, such as `createError({ statusCode: 404 })`, are normal responses and are left out.

## Requirements

- Nuxt 3.12 or later, or Nuxt 4
- A Node.js server. Edge hosts such as Cloudflare Workers aren't covered

## Install

```bash
npm install @errtap/nuxt@0.1.1
```

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@errtap/nuxt'],
  errtap: {
    dsn: 'https://et_<key>@api.errtap.com/<project>',
    release: process.env.GIT_SHA, // your version or commit SHA
  },
});
```

These options are visible in the browser. That is fine for the DSN, because it can only send data. Don't put secrets in `tags`.

To change them without a new build, set these where the app runs:

| Variable | Replaces |
| --- | --- |
| `NUXT_PUBLIC_ERRTAP_DSN` | `dsn` |
| `NUXT_PUBLIC_ERRTAP_ENVIRONMENT` | `environment`, which is `production` unless you use `nuxt dev` |
| `NUXT_PUBLIC_ERRTAP_RELEASE` | `release` |

Without a DSN the module stays off.

## Check that it works

Create this file, open `/api/errtap-test` and look under **Issues**. Delete it afterwards.

```ts
// server/api/errtap-test.get.ts
export default defineEventHandler(() => {
  throw new Error('Testing ErrTap on the server');
});
```

## Capturing errors

In pages, components and plugins that run in the browser:

```ts
import { captureException } from '@errtap/browser';

try {
  await saveOrder();
} catch (error) {
  void captureException(error as Error, { tags: { flow: 'checkout' } });
}
```

In the `server` folder, import from `@errtap/node` instead. Install the one you import, such as `npm install @errtap/node`.

## Source maps

Create maps in the build, then upload them so stack traces show your own files:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  sourcemap: { client: 'hidden' },
});
```

```bash
npx @errtap/cli@latest sourcemaps upload .output/public --release "$GIT_SHA" --delete
```

Set `ERRTAP_DSN` and `ERRTAP_AUTH_TOKEN`, a **secret** upload token from **Project settings → Upload tokens**. The release must match the one in your app. [Source map guide](https://docs.errtap.com/guides/source-maps)

## Options

| Option | What it does |
| --- | --- |
| `dsn` | Where to send events |
| `environment` | Default: `production`, or `development` under `nuxt dev` |
| `release` | Your version or commit SHA |
| `tags` | Labels added to every event |
| `vitals` | Report page speed. Default: `true` |
| `vitalsSampleRate` | Share of page views that report page speed, from 0 to 1. Default: `1` |

## Learn more

- [Page speed and Web Vitals](https://docs.errtap.com/concepts/performance)
- [Get told about new errors](https://docs.errtap.com/concepts/alerts)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

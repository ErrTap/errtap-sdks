<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Next.js

[![npm version](https://img.shields.io/npm/v/@errtap/next.svg)](https://www.npmjs.com/package/@errtap/next)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your Next.js app breaks, on the server or in the browser, and read your real code in the stack trace. One package covers both sides.

- Package: [`@errtap/next` v0.7.3](https://www.npmjs.com/package/@errtap/next/v/0.7.3)
- Docs: [docs.errtap.com/platforms/nextjs](https://docs.errtap.com/platforms/nextjs)

## What it reports

- Errors in Server Components, Route Handlers and Server Actions
- Errors in the browser that nothing caught
- Page speed (Core Web Vitals) from real visits
- Errors, logs and user feedback you send yourself

It also includes an uploader for source maps, so production errors point to your own files.

## Requirements

- Next.js 13 or later with the App Router. The setup below needs 15.3 or later. [On an earlier version, change one step](https://docs.errtap.com/platforms/nextjs#before-nextjs-153)
- Node.js 18 or later

## Quick setup

Run this in your app folder with Node.js 22.12 or later. It does everything below for you.

```sh
npx @errtap/cli@latest init
```

## Install

```bash
npm install @errtap/next@0.7.3
```

npm installs `@errtap/browser@^0.6.5` and `@errtap/node@^0.5.5` with this release.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

**1. Add your DSN** to `.env.local` and to your hosting provider:

```dotenv
ERRTAP_DSN=https://et_<key>@api.errtap.com/<project>
NEXT_PUBLIC_ERRTAP_DSN=https://et_<key>@api.errtap.com/<project>
```

The second one is visible in the browser. That is fine, because a DSN can only send data.

**2. Report server errors.** Create `instrumentation.ts` in your project root, or in `src` if you use it:

```ts
import type { Instrumentation } from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { init } = await import('@errtap/next/server');
  init({
    dsn: process.env.ERRTAP_DSN!,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_ERRTAP_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA,
  });
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { onRequestError: report } = await import('@errtap/next/server');
  await report(error, request, context);
};
```

**3. Report browser errors.** Create `instrumentation-client.ts` next to it:

```ts
import { init } from '@errtap/next/client';

init({
  dsn: process.env.NEXT_PUBLIC_ERRTAP_DSN!,
  environment: process.env.NODE_ENV,
  release: process.env.NEXT_PUBLIC_ERRTAP_RELEASE ?? process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
});
```

Code on the Edge runtime isn't covered.

## Check that it works

Create this route, open `/api/errtap-test` and look under **Issues**. Delete it afterwards.

```ts
// app/api/errtap-test/route.ts
export async function GET() {
  throw new Error('Testing ErrTap on the server');
}
```

[Test the browser side too](https://docs.errtap.com/platforms/nextjs#check-that-it-works)

## Capturing errors

Import from the side your code runs on: `/server` or `/client`.

```ts
import { captureException, logger } from '@errtap/next/server';

try {
  await chargeCard();
} catch (error) {
  await captureException(error as Error, { tags: { flow: 'checkout' } });
  throw error;
}

logger.info('Checkout started', { cartId });
```

An `error.tsx` file catches errors before ErrTap sees them. [Report them from there](https://docs.errtap.com/platforms/nextjs#error-pages)

## Source maps

**1. Create maps in the build:**

```js
// next.config.mjs
export default {
  productionBrowserSourceMaps: true,
  experimental: { serverSourceMaps: true }, // only needed with Webpack
};
```

**2. Upload them after the build:**

```json
{
  "scripts": {
    "build": "next build",
    "postbuild": "errtap-upload-sourcemaps"
  }
}
```

With pnpm, Yarn or Bun, use `"build": "next build && errtap-upload-sourcemaps"`.

**3. Set two build variables:**

| Variable | Value |
| --- | --- |
| `ERRTAP_AUTH_TOKEN` | An upload token from **Project settings → Upload tokens**. A **secret**: never add a `NEXT_PUBLIC_` prefix |
| `NEXT_PUBLIC_ERRTAP_RELEASE` | One value per build, such as the commit SHA. You can leave it out on Vercel |

The uploader deletes the public maps after a successful upload. If an upload fails, the build fails, so your source is never published by accident. If the token, DSN or release is missing, it deletes the public maps, uploads nothing and says so in the build log.

Use one uploader. If your build runs `errtap sourcemaps upload .next`, you don't need this one. [Source map guide](https://docs.errtap.com/guides/source-maps)

## Options

The server side takes every [Node.js option](https://docs.errtap.com/platforms/nodejs#options) and the browser side takes every [browser option](https://docs.errtap.com/platforms/browser#options). There is one difference: `exitOnFatal` is `false` on the server, because Next.js controls the process.

## Learn more

- [Page speed and Web Vitals](https://docs.errtap.com/concepts/performance)
- [See which deployment introduced an error](https://docs.errtap.com/concepts/releases)
- [Collect user feedback](https://docs.errtap.com/concepts/feedback)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)
- [Upgrade an existing installation](https://docs.errtap.com/cli#upgrade-an-existing-installation)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

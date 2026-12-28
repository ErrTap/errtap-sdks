<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Fastify

[![npm version](https://img.shields.io/npm/v/@errtap/fastify.svg)](https://www.npmjs.com/package/@errtap/fastify)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Report every failed request from your Fastify app by registering one plugin. Your responses don't change.

## What it reports

| Error | Reported? |
| --- | --- |
| Any error thrown in a route, hook or plugin | Yes, with the route and request ID |
| Errors with a `4xx` status, such as failed validation | No. These are normal responses |
| Crashes and unhandled rejections outside a request | Yes, then the process exits so it can restart |

## Install

You need Fastify 4.10 or later and Node.js 18 or later (20 for Fastify 5).

```bash
npm install @errtap/fastify@0.1.1
```

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Register the plugin **before your other plugins and routes**, so it covers all of them:

```js
import Fastify from 'fastify';
import { errtap } from '@errtap/fastify';

const app = Fastify();

app.register(errtap, {
  dsn: process.env.ERRTAP_DSN,
  environment: process.env.NODE_ENV,
  release: process.env.GIT_SHA, // your version or commit SHA
});
```

Without a DSN the plugin stays off, so you can leave it unset on your own machine. Your own `setErrorHandler` keeps working.

## Check that it works

Add this route for a moment, open it and look under **Issues**.

```js
app.get('/errtap-test', async () => { throw new Error('Testing ErrTap'); });
```

## Request IDs and timings

Every error and log in a request has the same request ID. ErrTap uses the `x-request-id` header if there is one, and Fastify's `request.id` if not.

Add `timings: true` to time each request. Each one uses one log event.

## Capturing errors

```js
import { captureException, logger } from '@errtap/fastify';

logger.info('Job started', { jobId });

try {
  await work();
} catch (error) {
  await captureException(error, { context: { jobId } });
  throw error;
}
```

The package also exports `addBreadcrumb`, `captureMessage`, `checkIn` for cron jobs, `startSpan` for timings and the rest of [`@errtap/node`](https://www.npmjs.com/package/@errtap/node).

## Options

The plugin takes every [Node.js option](https://docs.errtap.com/platforms/nodejs#options), plus `timings`.

## Learn more

- [Add tags, details or a user](https://docs.errtap.com/guides/add-context)
- [Watch scheduled jobs](https://docs.errtap.com/concepts/cron)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

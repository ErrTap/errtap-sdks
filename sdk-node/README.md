<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Node.js

[![npm version](https://img.shields.io/npm/v/@errtap/node.svg)](https://www.npmjs.com/package/@errtap/node)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your server, worker or script fails, and why. `@errtap/node` works with Express and any other Node.js process, and has no dependencies.

- Package: [`@errtap/node` v0.5.5](https://www.npmjs.com/package/@errtap/node/v/0.5.5)
- Docs: [docs.errtap.com/platforms/nodejs](https://docs.errtap.com/platforms/nodejs)

Using a framework? [`@errtap/nestjs`](https://www.npmjs.com/package/@errtap/nestjs) and [`@errtap/next`](https://www.npmjs.com/package/@errtap/next) include this package.

## What it reports

- Crashes and unhandled promise rejections
- Errors, messages and logs you send yourself
- Scheduled jobs that fail or never run
- How long requests, queries and API calls take, if you turn it on

## Requirements

Node.js 18 or later. The package is an ES module. To load it with `require()`, you need Node.js 20.19+ or 22.12+. TypeScript types are included.

## Install

```bash
npm install @errtap/node@0.5.5
```

Or run `npx @errtap/cli@latest init`, which installs the package and connects your project.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Put `init` in its own file, so it runs before your app loads:

```js
// errtap.mjs
import { init } from '@errtap/node';

init({
  dsn: process.env.ERRTAP_DSN,
  environment: process.env.NODE_ENV,
  release: process.env.GIT_SHA, // your version or commit SHA
});
```

```bash
node --import ./errtap.mjs server.js
```

`--import` needs Node.js 18.18 or later. On an older version, import the file on the first line of your entry file.

## Check that it works

Run this once. The error appears under **Issues** within a few seconds.

```js
import { captureException } from '@errtap/node';

await captureException(new Error('Testing ErrTap'));
```

## Capturing errors

```js
import { captureException, captureMessage } from '@errtap/node';

try {
  await syncInvoices();
} catch (error) {
  await captureException(error, {
    tags: { job: 'invoice-sync' },
    context: { invoiceId: 'inv_42' },
    user: { id: 'u_193' },
  });
}

captureMessage('Skipped a duplicate webhook', { level: 'warning' });
```

You can also set `level`, `fingerprint`, `release` and `url`. Use `await` in scripts and serverless functions, so the process doesn't exit first. The promise never rejects.

### Express

Add this after all your routes:

```js
app.use((error, req, res, next) => {
  void captureException(error, { url: req.path, tags: { method: req.method } });
  next(error);
});
```

To add a request ID to every error and time each request, use [`requestMiddleware`](https://docs.errtap.com/guides/add-context#nodejs-and-nestjs).

## Logs

```js
import { logger } from '@errtap/node';

logger.info('Import started', { source: 'csv' });
```

## User feedback

`captureFeedback({ message, email, eventId })` sends a message from a user. [Send feedback from a server](https://docs.errtap.com/concepts/feedback#from-a-server)

## Cron jobs

Create a [cron monitor](https://docs.errtap.com/concepts/cron), store its heartbeat URL as a secret and report each run:

```js
import { checkIn } from '@errtap/node';
import { randomUUID } from 'node:crypto';

const url = process.env.ERRTAP_HEARTBEAT_URL;
const runId = randomUUID();

await checkIn(url, { status: 'start', runId });
try {
  await runJob();
  await checkIn(url, { status: 'success', runId });
} catch (error) {
  await checkIn(url, { status: 'failure', runId, error: 'Import failed' });
  throw error;
}
```

## Common options

| Option | Default | What it does |
| --- | --- | --- |
| `dsn` | required | Where to send events. A missing or invalid DSN turns the SDK off |
| `environment` | `'production'` | Such as `production` or `staging` |
| `release` | none | Your version. Needed for source maps and releases |
| `tags` | none | Tags on every error and log |
| `exitOnFatal` | `true` | Exit with code 1 after reporting a crash, as Node.js does on its own |
| `getContext` | none | Add request details to every event |
| `scrubSensitive` | `true` | Mask common secret fields and remove query strings from URLs |
| `beforeSend` | none | Edit an event, or return `null` to drop it |
| `bufferOffline` | `false` | Hold events in memory while ErrTap can't be reached |

[See every option](https://docs.errtap.com/platforms/nodejs#options)

## Releases and source maps

Send the same `release` that you deploy. If you bundle or compile your server code, [upload its source maps](https://docs.errtap.com/guides/source-maps). To see which version introduced an error, [mark your deployments](https://docs.errtap.com/concepts/releases).

## Learn more

- [What happens when your app crashes](https://docs.errtap.com/platforms/nodejs#when-your-app-crashes)
- [Add context to errors](https://docs.errtap.com/guides/add-context)
- [Time queries and API calls](https://docs.errtap.com/guides/time-operations)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)
- [Retries, limits and offline delivery](https://docs.errtap.com/guides/delivery)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

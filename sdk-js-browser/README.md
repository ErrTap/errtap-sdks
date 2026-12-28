<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for browsers

[![npm version](https://img.shields.io/npm/v/@errtap/browser.svg)](https://www.npmjs.com/package/@errtap/browser)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your website breaks for real visitors, and why. `@errtap/browser` works with any site or single-page app and has no dependencies.

- Package: [`@errtap/browser` v0.6.5](https://www.npmjs.com/package/@errtap/browser/v/0.6.5)
- Docs: [docs.errtap.com/platforms/browser](https://docs.errtap.com/platforms/browser)

Using Next.js? Install [`@errtap/next`](https://www.npmjs.com/package/@errtap/next) instead. It includes this package.

## What it reports

- Errors that nothing caught, and unhandled promise rejections
- Errors, messages and logs you send yourself
- Page speed (Core Web Vitals) from real visits
- Feedback from your users, linked to the error they saw

## Requirements

A modern browser with `fetch`, and a bundler or a page that loads ES modules. TypeScript types are included.

## Install

```bash
npm install @errtap/browser@0.6.5
```

**Using Vite?** `npx @errtap/cli@latest init` installs the package, connects your project and can set up source maps.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Call `init` once, before the rest of your app runs:

```js
import { init } from '@errtap/browser';

init({
  dsn: 'https://et_<key>@api.errtap.com/<project>',
  environment: 'production',
  release: '1.4.3', // your version or commit SHA
});
```

The DSN can only send data, so it is safe in public code.

## Check that it works

Add this for a moment and load the page. The error appears under **Issues** within a few seconds.

```js
setTimeout(() => { throw new Error('Testing ErrTap'); }, 0);
```

## Capturing errors

When you catch an error, pass it on:

```js
import { captureException, captureMessage } from '@errtap/browser';

try {
  await checkout();
} catch (error) {
  captureException(error, {
    tags: { flow: 'checkout' },
    context: { cartId: 'cart_123' },
    user: { id: 'u_193' },
  });
}

captureMessage('Used the backup payment provider', { level: 'warning' });
```

You can also set `level`, `fingerprint`, `release` and `url`. In React, use [`captureReactError`](https://docs.errtap.com/platforms/browser#react-component-stacks) to record which component failed.

## Logs

```js
import { logger } from '@errtap/browser';

logger.info('Checkout started', { orderId: 'ord_1' });
```

## User feedback

```js
import { captureFeedback } from '@errtap/browser';

await captureFeedback({ message: 'The pay button did nothing', email: 'ada@example.com' });
```

Feedback is linked to the last error on the page. For an earlier error, save `lastEventId()` and pass it as `eventId`.

## Common options

| Option | Default | What it does |
| --- | --- | --- |
| `dsn` | required | Where to send events. A missing or invalid DSN turns the SDK off |
| `environment` | `'production'` | Such as `production` or `staging` |
| `release` | none | Your version. Needed for source maps and releases |
| `tags` | none | Tags on every error and log |
| `vitals` | `true` | Measure page speed. Each page load counts as one event |
| `vitalsSampleRate` | `1` | Share of page loads to measure, from 0 to 1 |
| `scrubSensitive` | `true` | Mask common secret fields and remove query strings from URLs |
| `beforeSend` | none | Edit an event, or return `null` to drop it |
| `bufferOffline` | `false` | Hold events in memory while offline |

[See every option](https://docs.errtap.com/platforms/browser#options)

## Good to know

- The SDK never throws into your app.
- The same error is sent once a minute, and a page sends at most 60 errors and 60 logs a minute.
- Page URLs omit the query string and fragment by default.
- If you use a Content Security Policy, allow `https://api.errtap.com` in `connect-src`.

## Learn more

- [Read your real code in stack traces](https://docs.errtap.com/guides/source-maps)
- [Page speed and Web Vitals](https://docs.errtap.com/concepts/performance)
- [Time API calls](https://docs.errtap.com/guides/time-operations)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)
- [Retries, limits and offline delivery](https://docs.errtap.com/guides/delivery)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

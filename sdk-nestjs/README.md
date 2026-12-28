<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for NestJS

[![npm version](https://img.shields.io/npm/v/@errtap/nestjs.svg)](https://www.npmjs.com/package/@errtap/nestjs)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Report every unhandled error from your NestJS app by importing one module. Your responses don't change.

- Package: [`@errtap/nestjs` v0.5.5](https://www.npmjs.com/package/@errtap/nestjs/v/0.5.5)
- Docs: [docs.errtap.com/platforms/nestjs](https://docs.errtap.com/platforms/nestjs)

## What it reports

| Error | Reported? |
| --- | --- |
| Any thrown error that isn't an `HttpException` | Yes |
| `HttpException` with status 500 or above | Yes |
| `HttpException` below 500, such as `NotFoundException` or a validation error | No. These are normal responses |
| A request the framework rejects, such as a body that is too large | No |
| Crashes and unhandled rejections outside a request | Yes, then the process exits so it can restart |

## Requirements

- NestJS 10 or later, with Express or Fastify
- Node.js 20.19+ or 22.12+ if your app compiles to CommonJS, which is the NestJS default. An ES module app works on Node.js 18 or later.

## Install

```bash
npm install @errtap/nestjs@0.5.5
```

npm installs `@errtap/node@^0.5.5` with this release.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Import the module once, in your root module:

```ts
// app.module.ts
import { Module } from '@nestjs/common';
import { ErrTapModule } from '@errtap/nestjs';

@Module({
  imports: [
    ErrTapModule.forRoot({
      dsn: process.env.ERRTAP_DSN!,
      environment: process.env.NODE_ENV,
      release: process.env.GIT_SHA, // your version or commit SHA
    }),
  ],
})
export class AppModule {}
```

Without a DSN the SDK stays off, so you can leave it unset on your own machine.

## Check that it works

Add this route for a moment, open it and look under **Issues**.

```ts
@Get('errtap-test')
test() {
  throw new Error('Testing ErrTap');
}
```

## If you have your own exception filter

A global filter of your own can catch errors before ErrTap sees them. Extend ErrTap's filter to keep both:

```ts
import { ArgumentsHost, Catch } from '@nestjs/common';
import { ErrTapExceptionFilter } from '@errtap/nestjs';

@Catch()
export class AppExceptionFilter extends ErrTapExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    // your own work here
    super.catch(exception, host); // reports, then responds
  }
}
```

## Capturing errors

```ts
import { captureException, logger } from '@errtap/nestjs';

logger.info('Job started', { jobId });

try {
  await work();
} catch (error) {
  await captureException(error as Error, { context: { jobId } });
  throw error;
}
```

The package also exports `captureMessage`, `captureFeedback`, `checkIn` for cron jobs, `startSpan` for timings and the rest of [`@errtap/node`](https://www.npmjs.com/package/@errtap/node).

## Options

`forRoot` takes every [Node.js option](https://docs.errtap.com/platforms/nodejs#options). `exitOnFatal` is `true`, so a crashed process exits and your process manager can restart it.

## Learn more

- [Add a request ID and time each request](https://docs.errtap.com/platforms/nestjs#add-a-request-id-and-timings)
- [Watch scheduled jobs](https://docs.errtap.com/concepts/cron)
- [Upload source maps](https://docs.errtap.com/guides/source-maps) if you bundle your server code
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

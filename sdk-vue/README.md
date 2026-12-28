<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Vue

[![npm version](https://img.shields.io/npm/v/@errtap/vue.svg)](https://www.npmjs.com/package/@errtap/vue)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Report errors from your Vue 3 app, with the component or route that failed.

## What it reports

- Errors in templates, watchers, lifecycle hooks and event handlers, including `async` ones
- Errors in Vue Router guards, and pages that fail to load
- Errors in timers and promises that nothing caught
- Page speed (Core Web Vitals) from real visits
- Errors, logs and user feedback you send yourself

## Install

Vue 3 is required.

```bash
npm install @errtap/vue@0.1.1
```

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

```js
// src/main.js
import { createApp } from 'vue';
import { ErrTap } from '@errtap/vue';
import App from './App.vue';
import router from './router';

const app = createApp(App);

app.use(ErrTap, {
  dsn: 'https://et_<key>@api.errtap.com/<project>',
  environment: 'production',
  release: '1.4.3', // your version or commit SHA
  router, // leave this out if you don't use Vue Router
});

app.use(router);
app.mount('#app');
```

The DSN can only send data, so it is safe in public code. Without a DSN the plugin does nothing.

Errors still appear in the browser console. If you set `app.config.errorHandler` before the plugin, it still runs.

More than one app on the page? Add `app.use(ErrTap)` to the others, without options.

## Check that it works

Add this button for a moment, press it and look under **Issues**.

```vue
<script setup>
function test() {
  throw new Error('Testing ErrTap');
}
</script>

<template>
  <button @click="test">Test ErrTap</button>
</template>
```

## Capturing errors

```js
import { captureException, logger } from '@errtap/vue';

try {
  await saveOrder();
} catch (error) {
  void captureException(error, { tags: { flow: 'checkout' } });
}

logger.info('Checkout opened');
```

An `onErrorCaptured` hook that returns `false` hides the error from ErrTap. Report it there:

```js
import { onErrorCaptured } from 'vue';
import { captureVueError } from '@errtap/vue';

onErrorCaptured((error, component, info) => {
  void captureVueError(error, component, info);
  return false;
});
```

## Options

The plugin takes every [browser option](https://docs.errtap.com/platforms/browser#options), plus `router`.

## Learn more

- [Read your own code in stack traces](https://docs.errtap.com/guides/source-maps)
- [Page speed and Web Vitals](https://docs.errtap.com/concepts/performance)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

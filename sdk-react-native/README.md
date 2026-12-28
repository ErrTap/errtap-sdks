<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for React Native

[![npm version](https://img.shields.io/npm/v/@errtap/react-native.svg)](https://www.npmjs.com/package/@errtap/react-native)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Find out when your app breaks on someone else's phone. `@errtap/react-native` works with Expo and plain React Native, on iOS and Android, and has no dependencies.

- Package: [`@errtap/react-native` v0.5.7](https://www.npmjs.com/package/@errtap/react-native/v/0.5.7)
- Docs: [docs.errtap.com/platforms/react-native](https://docs.errtap.com/platforms/react-native)

## What it reports

- JavaScript errors that nothing caught
- Crashes that happened offline, sent the next time the app opens
- Unhandled promise rejections in release builds that use Hermes
- Errors, messages and logs you send yourself

It reports **JavaScript** errors. Crashes in native code (Swift, Objective-C, Kotlin or Java) aren't covered.

## Requirements

React Native 0.72 or later, or Expo. The source map uploader needs Node.js 18 or later.

## Install

```bash
npm install @errtap/react-native@0.5.7
```

**Using Expo?** `npx @errtap/cli@latest init` installs the package and connects your project.

## Set up

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Call `init` once, as early as you can in your entry file:

```ts
// App.tsx or index.js
import { init } from '@errtap/react-native';

init({
  dsn: process.env.EXPO_PUBLIC_ERRTAP_DSN!,
  environment: __DEV__ ? 'development' : 'production',
  release: '1.0.0', // your app version
});
```

Without Expo, pass the DSN however your app handles settings. It can only send data, so it is safe inside the app.

### Keep crashes that happen offline

```bash
npm install @react-native-async-storage/async-storage
```

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';

init({ dsn, release: '1.0.0', storage: AsyncStorage });
```

The SDK saves the latest crash and sends it at the next launch.

## Check that it works

Add this button for a moment, press it and look under **Issues**.

```tsx
<Button title="Test ErrTap" onPress={() => { throw new Error('Testing ErrTap'); }} />
```

## Capturing errors

```ts
import { captureException, logger } from '@errtap/react-native';

logger.info('Checkout started');

try {
  await pay();
} catch (error) {
  captureException(error, { tags: { screen: 'Checkout' }, user: { id: userId } });
}
```

These calls run in the background and never throw. The last 20 log lines and breadcrumbs are attached to the next error.

## Source maps

Release builds are minified. Upload one map per platform for every release, using an upload token from **Project settings → Upload tokens**:

```bash
npx react-native bundle --platform android --dev false \
  --entry-file index.js \
  --bundle-output index.android.bundle \
  --sourcemap-output index.android.bundle.map

export ERRTAP_AUTH_TOKEN=etu_<token>
export ERRTAP_DSN='https://et_<key>@api.errtap.com/<project>'
export ERRTAP_RELEASE=1.0.0 # the same value as in init

npx errtap-upload-sourcemaps --sourcemap index.android.bundle.map
```

- **iOS:** use `--platform ios` and `main.jsbundle`.
- **Hermes:** upload the final, combined map from your release build. [Why this matters](https://docs.errtap.com/platforms/react-native#source-maps)
- The upload token is a **secret**. Keep it in CI, never in the app.

## Common options

| Option | Default | What it does |
| --- | --- | --- |
| `dsn` | required | Where to send events. With an invalid DSN, the SDK warns and stays off |
| `environment` | `'production'` | Such as `production` or `staging` |
| `release` | none | Your app version. Needed for source maps |
| `tags` | none | Tags on every error and log |
| `storage` | none | Saves a crash until it can be sent |
| `scrubSensitive` | `true` | Mask common secret fields and remove query strings from URLs |
| `beforeSend` | none | Edit an event, or return `null` to drop it |
| `bufferOffline` | `false` | Hold other events in memory while offline |

[See every option](https://docs.errtap.com/platforms/react-native#options)

## Learn more

- [Follow a request from the app to your API](https://docs.errtap.com/guides/time-operations#follow-a-request-across-services)
- [Add context to errors](https://docs.errtap.com/guides/add-context)
- [Protect sensitive data](https://docs.errtap.com/guides/protect-data)
- [Retries, limits and offline delivery](https://docs.errtap.com/guides/delivery)

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)

Sensitive field masking is enabled by default in this release. Keep credentials out of free-form error and log messages.

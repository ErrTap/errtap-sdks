import { captureException, init, resolveDsn } from '@errtap/browser';
import { defineNuxtPlugin, useRuntimeConfig } from 'nuxt/app';
import { isClientError, original, readOptions } from './shared.js';

export default defineNuxtPlugin({
  name: 'errtap',
  enforce: 'pre', // so errors in the app's own plugins are reported
  setup(nuxtApp) {
    const options = readOptions(useRuntimeConfig());
    if (!resolveDsn(options.dsn, options.endpoint)) return;
    init(options);

    // Nuxt passes a fatal error to more than one of these hooks.
    const seen = new WeakSet();
    const report = (wrapped, context) => {
      if (isClientError(wrapped)) return;
      const error = original(wrapped);
      if (error instanceof Object) {
        if (seen.has(error)) return;
        seen.add(error);
      }
      void captureException(error, { context });
    };

    nuxtApp.hook('vue:error', (error, component, info) => {
      report(error, { component: component?.$options?.name ?? component?.$options?.__name, info });
    });
    // Startup and plugins, and anything that shows the error page.
    nuxtApp.hook('app:error', (error) => report(error));
    // Route middleware and pages that fail to load, when following a link.
    nuxtApp.hook('app:created', () => {
      nuxtApp.$router?.onError((error, to) => report(error, { route: to?.matched?.at(-1)?.path }));
    });
  },
});

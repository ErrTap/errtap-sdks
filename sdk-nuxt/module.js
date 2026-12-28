import { fileURLToPath } from 'node:url';
import { addPlugin, addServerPlugin, defineNuxtModule } from '@nuxt/kit';

export default defineNuxtModule({
  meta: { name: '@errtap/nuxt', configKey: 'errtap', compatibility: { nuxt: '>=3.12.0' } },
  setup(options, nuxt) {
    const runtime = fileURLToPath(new URL('./runtime', import.meta.url));
    const config = nuxt.options.runtimeConfig;
    // Runtime config, so NUXT_PUBLIC_ERRTAP_DSN and friends can replace these without a rebuild.
    // The DSN can only send data, so it is safe in the browser.
    config.public.errtap = {
      dsn: '',
      environment: nuxt.options.dev ? 'development' : 'production',
      release: '',
      ...options,
      ...config.public.errtap,
    };
    nuxt.options.build.transpile.push(runtime);
    addPlugin({ src: `${runtime}/client.js`, mode: 'client' });
    addServerPlugin(`${runtime}/server.js`);
  },
});

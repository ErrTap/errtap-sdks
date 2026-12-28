import { captureException, getTraceContext, init, resolveDsn } from '@errtap/node';
import { defineNitroPlugin, useRuntimeConfig } from 'nitropack/runtime';
import { isClientError, original, readOptions } from './shared.js';

export default defineNitroPlugin((nitroApp) => {
  const options = readOptions(useRuntimeConfig());
  if (!resolveDsn(options.dsn, options.endpoint)) return;
  init({ exitOnFatal: false, ...options }); // Nitro decides when its process stops

  nitroApp.hooks.hook('error', (error, { event, tags } = {}) => {
    // init() already reports these two; Nitro passes them on as well.
    if (tags?.includes('unhandledRejection') || tags?.includes('uncaughtException')) return;
    if (isClientError(error)) return;
    const route = event?.context.matchedRoute?.path;
    // Nitro waits for the returned promise, so a serverless function sends before it stops.
    return captureException(original(error), {
      url: route && !route.includes('**') ? route : event?.path?.split(/[?#]/, 1)[0],
      tags: { method: event?.method },
      context: getTraceContext(event?.headers),
    });
  });
});

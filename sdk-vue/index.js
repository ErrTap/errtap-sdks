import { captureException, init, resolveDsn } from '@errtap/browser';

export * from '@errtap/browser';

/** For your own errorHandler or onErrorCaptured. Vue passes the same three arguments. */
export function captureVueError(error, component, info) {
  const name = component?.$options?.name ?? component?.$options?.__name;
  return captureException(error, { context: { component: name, info } });
}

/** app.use(ErrTap, { dsn, router }). Call it without options for more apps on the same page. */
export const ErrTap = {
  install(app, { router, ...options } = {}) {
    if ('dsn' in options) {
      // Without a DSN, leave Vue's own error handling as it is.
      if (!resolveDsn(options.dsn, options.endpoint)) return;
      init(options);
    }
    const previous = app.config.errorHandler;
    app.config.errorHandler = (error, component, info) => {
      void captureVueError(error, component, info);
      // Vue stops logging once a handler is set, so log here unless the app has its own.
      if (previous) previous(error, component, info);
      else console.error(error);
    };
    // vue-router swallows errors from link clicks, including pages that fail to load.
    router?.onError((error, to) => {
      void captureException(error, { context: { route: to?.matched?.at(-1)?.path } });
    });
  },
};

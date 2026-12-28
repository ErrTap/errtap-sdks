import { captureException, getTraceContext, init, resolveDsn, startSpan } from '@errtap/node';
import { requestContext, withRequest } from '@errtap/node/request.js';

export * from '@errtap/node';
export { addBreadcrumb, requestContext, withRequest } from '@errtap/node/request.js';

/** app.register(errtap, { dsn, timings }). Register it before your other plugins. */
export function errtap(app, { timings = false, ...options }, done) {
  // Without a DSN the plugin stays off, so it can be left unset during development.
  if (!resolveDsn(options.dsn, options.endpoint)) return done();
  init({ ...options, getContext: () => ({ ...requestContext(), ...options.getContext?.() }) });

  app.addHook('onRequest', (request, reply, next) => {
    const context = getTraceContext(request.headers);
    context.requestId ??= String(request.id).slice(0, 128);
    const name = `${request.method} ${request.routeOptions.url ?? 'request'}`;
    const span = timings ? startSpan(name, 'http.server', context) : undefined;
    if (span) {
      reply.raw.once('finish', () => span.end(reply.statusCode >= 400 ? 'error' : 'ok', reply.statusCode));
      reply.raw.once('close', () => span.end('error')); // the client left early; ignored after finish
    }
    withRequest(span?.context ?? context, next);
  });

  app.addHook('onError', (request, reply, error, next) => {
    const status = error?.statusCode ?? reply.statusCode;
    if (!(status >= 400 && status < 500)) {
      void captureException(error, { url: request.routeOptions.url, tags: { method: request.method } });
    }
    next();
  });
  done();
}

// What fastify-plugin does: apply the hooks to the whole app, not only inside this plugin.
errtap[Symbol.for('skip-override')] = true;
errtap[Symbol.for('fastify.display-name')] = '@errtap/fastify';

export default errtap;

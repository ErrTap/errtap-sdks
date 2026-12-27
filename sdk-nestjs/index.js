import { Catch } from '@nestjs/common';
import { APP_FILTER, BaseExceptionFilter } from '@nestjs/core';
import {
  init as nodeInit,
  getTraceContext,
  captureException,
  captureMessage,
  captureFeedback,
  lastEventId,
  logger,
  resolveDsn,
} from '@errtap/node';

/**
 * Global filter: report every thrown exception, then let Nest render the response.
 * Applied via `Catch()` at runtime so this package stays plain ESM (no TS build).
 */
export class ErrTapExceptionFilter extends BaseExceptionFilter {
  catch(exception, host) {
    const transport = host.getType?.() ?? 'http';
    try {
      const status = typeof exception?.getStatus === 'function'
        ? exception.getStatus() : this.isHttpError(exception) ? exception.statusCode : undefined; // the status Nest replies with, never an upstream one
      if (!Number.isInteger(status) || status < 400 || status >= 500) {
        const request = transport === 'http' ? host.switchToHttp?.().getRequest() : null;
        const context = getTraceContext(request?.headers);
        if (request?.id && !context.requestId) context.requestId = String(request.id).slice(0, 128);
        void captureException(exception, { context, url: request?.routeOptions?.url ?? request?.route?.path });
      }
    } catch { /* Reporting must preserve the original exception. */ }
    if (transport !== 'http') throw exception;
    super.catch(exception, host);
  }
}
Catch()(ErrTapExceptionFilter);

export class ErrTapModule {
  /**
   * @param {import('@errtap/node').ErrTapOptions} options
   * @returns {import('@nestjs/common').DynamicModule}
   */
  static forRoot(options) {
    // Nest registers no process error handlers of its own, so after an uncaught
    // exception the process should crash and restart as it would without the SDK.
    init(options);
    return {
      module: ErrTapModule,
      global: true,
      providers: resolveDsn(options?.dsn, options?.endpoint)
        ? [{ provide: APP_FILTER, useClass: ErrTapExceptionFilter }] : [],
    };
  }
}

export { init, captureException, captureMessage, captureFeedback, lastEventId, logger, resolveDsn };

function init(options) {
  return nodeInit(options, 'nestjs', '0.5.4');
}
export { checkIn, flush, getDeliveryStats, getTraceContext, instrumentFetch, startSpan } from '@errtap/node';
export { addBreadcrumb, requestContext, requestMiddleware, withRequest } from '@errtap/node/request.js';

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
    const status = typeof exception?.getStatus === 'function' ? exception.getStatus() : undefined;
    if (typeof status !== 'number' || status >= 500) {
      const request = host.getType?.() === 'http' ? host.switchToHttp().getRequest() : null;
      const context = getTraceContext(request?.headers);
      if (request?.id && !context.requestId) context.requestId = String(request.id).slice(0, 128);
      void captureException(exception instanceof Error ? exception : new Error(String(exception)), {
        context, url: request?.routeOptions?.url ?? request?.route?.path,
      });
    }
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
      providers: [{ provide: APP_FILTER, useClass: ErrTapExceptionFilter }],
    };
  }
}

export { init, captureException, captureMessage, captureFeedback, lastEventId, logger, resolveDsn };

function init(options) {
  return nodeInit(options, 'nestjs', '0.5.3');
}
export { checkIn, flush, getDeliveryStats, getTraceContext, instrumentFetch, startSpan } from '@errtap/node';
export { addBreadcrumb, requestContext, requestMiddleware, withRequest } from '@errtap/node/request.js';

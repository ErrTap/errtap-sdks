import type { DynamicModule, ExceptionFilter } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { ErrTapOptions, CaptureExtra } from '@errtap/node';

export type { ErrTapOptions, CaptureExtra };
export {
  flush,
  getTraceContext,
  instrumentFetch,
  startSpan,
  checkIn,
  init,
  captureException,
  captureMessage,
  captureFeedback,
  lastEventId,
  logger,
  resolveDsn,
} from '@errtap/node';

export declare class ErrTapExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void;
}

export declare class ErrTapModule {
  static forRoot(options: ErrTapOptions): DynamicModule;
}

export type { TraceContext, Span, Diagnostic } from '@errtap/node';
export { addBreadcrumb, requestContext, requestMiddleware, withRequest } from '@errtap/node/request.js';

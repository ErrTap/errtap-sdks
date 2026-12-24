export {
  flush,
  getDeliveryStats,
  getTraceContext,
  instrumentFetch,
  startSpan,
  addBreadcrumb,
  init,
  captureException,
  captureReactError,
  captureMessage,
  captureFeedback,
  lastEventId,
  logger,
  resolveDsn,
} from '@errtap/browser';
export type { ErrTapOptions, CaptureExtra } from '@errtap/browser';

export type { TraceContext, Span, Diagnostic, DeliveryStats } from '@errtap/browser';

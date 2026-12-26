import { init as browserInit } from '@errtap/browser';

export function init(options) {
  return browserInit(options, 'next', '0.6.4');
}

export {
  addBreadcrumb,
  flush,
  getDeliveryStats,
  getTraceContext,
  instrumentFetch,
  startSpan,
  captureException,
  captureReactError,
  captureMessage,
  captureFeedback,
  lastEventId,
  logger,
  resolveDsn,
} from '@errtap/browser';

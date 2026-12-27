import { init as browserInit } from '@errtap/browser';

export function init(options) {
  return browserInit(options, 'next', '0.7.1');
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

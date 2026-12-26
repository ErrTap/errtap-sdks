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
 * Init the Node SDK for Next.js server / edge workers that run Node.
 * `exitOnFatal` defaults to false so Next owns the process.
 * @param {import('@errtap/node').ErrTapOptions} options
 */
export function init(options) {
  return nodeInit({ exitOnFatal: false, ...options }, 'next', '0.7.0');
}

/**
 * Next.js instrumentation hook for request-time server errors.
 * Only validated request and trace IDs are read from the headers.
 */
export async function onRequestError(error, request = {}, context = {}) {
  const captured = error instanceof Error ? error : new Error(String(error));
  await captureException(captured, {
    url: request.path?.split(/[?#]/, 1)[0],
    tags: {
      method: request.method,
      routerKind: context.routerKind,
      routeType: context.routeType,
      renderSource: context.renderSource,
    },
    context: {
      ...getTraceContext(request.headers),
      routePath: context.routePath,
      renderType: context.renderType,
      revalidateReason: context.revalidateReason,
    },
  });
}

export { captureException, captureMessage, captureFeedback, lastEventId, logger, resolveDsn };
export { checkIn, flush, getDeliveryStats, getTraceContext, instrumentFetch, startSpan } from '@errtap/node';

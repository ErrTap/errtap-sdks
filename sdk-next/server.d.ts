import type { ErrTapOptions, CaptureExtra } from '@errtap/node';

export type { ErrTapOptions, CaptureExtra };

export declare function init(options: ErrTapOptions): void;
export interface NextRequestErrorRequest {
  headers?: Record<string, string | string[] | undefined> | { get(name: string): string | null };
  path?: string;
  method?: string;
}
export interface NextRequestErrorContext {
  routerKind?: string;
  routePath?: string;
  routeType?: string;
  renderSource?: string;
  renderType?: string;
  revalidateReason?: string;
}
export declare function onRequestError(
  error: unknown,
  request?: NextRequestErrorRequest,
  context?: NextRequestErrorContext,
): Promise<void>;
export {
  flush,
  getDeliveryStats,
  getTraceContext,
  instrumentFetch,
  startSpan,
  checkIn,
  captureException,
  captureMessage,
  captureFeedback,
  lastEventId,
  logger,
  resolveDsn,
} from '@errtap/node';

export type { TraceContext, Span, Diagnostic, DeliveryStats } from '@errtap/node';

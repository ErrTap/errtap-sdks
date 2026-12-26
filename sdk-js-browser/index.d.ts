export interface TraceContext extends Record<string, unknown> { requestId?: string; traceId?: string; spanId?: string; parentSpanId?: string }
export interface Span {
  context: TraceContext;
  traceparent: string;
  end(status?: 'ok' | 'error', statusCode?: number): Promise<void> | void;
}
export interface Diagnostic {
  kind: 'error' | 'log' | 'feedback' | 'vitals';
  outcome: 'accepted' | 'buffered' | 'buffer_full' | 'evicted_for_error' | 'busy' | 'filtered' | 'hook_failed'
    | 'attempt_limit' | 'expired' | 'retry_window_exceeded'
    | 'paused' | 'rate_limited' | 'rejected' | 'suppressed' | 'unavailable';
  status?: number;
}
export type DeliveryStats = Partial<Record<Diagnostic['kind'], Partial<Record<Diagnostic['outcome'], number>>>>;
/** Detached local counts since init(), or undefined if deliveryStats is disabled. */
export function getDeliveryStats(): DeliveryStats | undefined;
export interface ErrTapOptions {
  /** Count delivery outcomes locally. No diagnostic records are transmitted. */
  deliveryStats?: boolean;
  /** Read at capture time. Return request-local data on servers. */
  getContext?: () => Record<string, unknown> & { user?: Record<string, unknown> };
  beforeSend?: (event: Record<string, unknown>, kind: 'error' | 'log') => Record<string, unknown> | null;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  scrubSensitive?: boolean;
  bufferOffline?: boolean;
  sessions?: boolean;
  /** URL DSN (`https://et_…@host`) or bare key (requires `endpoint`) */
  dsn: string;
  /** Override ingest URL; optional when `dsn` is a URL DSN */
  endpoint?: string;
  environment?: string;
  release?: string;
  tags?: Record<string, unknown>;
  /**
   * Report Core Web Vitals (LCP, CLS, INP, FCP, TTFB) once per page
   * view, when the page is first hidden (default true)
   */
  vitals?: boolean;
  /** Fraction of page views that report vitals, 0–1 (default 1) */
  vitalsSampleRate?: number;
}

/** Extra fields merged into the event payload. `fingerprint` overrides server-side grouping. */
export interface CaptureExtra extends Record<string, unknown> {
  fingerprint?: string;
  tags?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

export function resolveDsn(
  dsn: string,
  endpointOverride?: string,
): { key: string; endpoint: string; logEndpoint: string } | null;

export function init(options: ErrTapOptions): void;
export function captureReactError(
  error: unknown,
  info?: { componentStack?: string | null },
  extra?: CaptureExtra,
): Promise<void> | void;
export function captureException(error: Error, extra?: CaptureExtra): Promise<void>;
export function captureMessage(message: string, extra?: CaptureExtra): Promise<void>;
/** Id of the most recent error sent by this SDK, for linking feedback to it. */
export function lastEventId(): string | undefined;
/** Send what the user was doing when it broke; linked to `eventId` (default: the last error sent). */
export function captureFeedback(feedback: {
  message: string;
  name?: string;
  email?: string;
  /** Defaults to the current page in browsers. Query and fragment are always removed. */
  url?: string;
  eventId?: string;
}): Promise<void>;

export const logger: {
  debug(message: string, data?: Record<string, unknown>): Promise<void>;
  info(message: string, data?: Record<string, unknown>): Promise<void>;
  warn(message: string, data?: Record<string, unknown>): Promise<void>;
  warning(message: string, data?: Record<string, unknown>): Promise<void>;
  error(message: string, data?: Record<string, unknown>): Promise<void>;
};

export function addBreadcrumb(message: string, data?: Record<string, unknown>): void;

export function flush(): Promise<void>;
export function getTraceContext(headers?: { get(name: string): string | null } | Record<string, string | string[] | undefined>): TraceContext;
export function startSpan(name: string, operation?: 'http.client' | 'http.server' | 'db.query' | 'custom', parent?: TraceContext): Span | undefined;
export function instrumentFetch<F extends (...args: any[]) => Promise<any>>(fetchFn: F, options?: {
  propagateTo?: string[]; name?: string;
}): F;

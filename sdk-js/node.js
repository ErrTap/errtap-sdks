import { requestScope } from '../sdk-node/scope.js';
import { transportFetch } from './telemetry.js';
import { configure, captureFatal, captureException, captureFeedback, captureMessage, flush, getDeliveryStats, getTraceContext, instrumentFetch, startSpan, lastEventId, logger, resolveDsn } from './core.js';

export { captureException, captureFeedback, captureMessage, flush, getDeliveryStats, getTraceContext, instrumentFetch, startSpan, lastEventId, logger, resolveDsn };

// re-init (e.g. in tests or hot-reload) would otherwise stack a duplicate pair of
// these listeners on `process` every call; drop the prior pair first.
let uncaughtHandler = null;
let rejectionHandler = null;

// A crashing process gets this long to report, so an unreachable ErrTap can't keep
// a corrupted process serving for the ~30s a full retry cycle takes.
const FATAL_FLUSH_MS = 2000;

/**
 * Node crashes on an unhandled rejection by default (`--unhandled-rejections=throw`),
 * but merely registering a listener switches that off. Keep the host's behaviour:
 * fatal unless the process explicitly opted into `warn` / `none`.
 */
function rejectionsAreFatal() {
  const args = [...(process.execArgv || []), ...String(process.env.NODE_OPTIONS || '').split(/\s+/)];
  const flag = args.find((a) => a.startsWith('--unhandled-rejections='));
  const mode = flag ? flag.slice('--unhandled-rejections='.length) : 'throw';
  return mode === 'throw' || mode === 'strict';
}

async function reportFatal(report) {
  await Promise.race([report(), new Promise((r) => setTimeout(r, FATAL_FLUSH_MS))]);
}

/**
 * @param {{ dsn: string, endpoint?: string, environment?: string, release?: string, tags?: object, exitOnFatal?: boolean }} options
 */
export function init(options = {}, adapter, adapterVersion) {
  const exitOnFatal = options.exitOnFatal !== false;
  const identity = adapter === 'next' || adapter === 'nestjs'
    ? { sdkName: '@errtap/' + adapter, sdkVersion: adapterVersion, transportName: '@errtap/node', transportVersion: '0.5.3' }
    : { sdkName: '@errtap/node', sdkVersion: '0.5.3' };
  configure(options, () => ({ context: { node: process.version, platform: process.platform } }), {}, {}, identity, requestScope);

  // Edge / workers expose a partial `process` without EventEmitter APIs.
  const canHookProcess =
    typeof process !== 'undefined' && typeof process.on === 'function';

  if (canHookProcess) {
    if (uncaughtHandler) process.removeListener('uncaughtException', uncaughtHandler);
    if (rejectionHandler) process.removeListener('unhandledRejection', rejectionHandler);

    uncaughtHandler = async (err) => {
      if (!exitOnFatal) return void captureException(err);
      // listening suppresses Node's own crash output, so print it ourselves
      console.error(err);
      await reportFatal(() => captureFatal(err, { level: 'fatal' }));
      if (typeof process.exit === 'function') process.exit(1);
    };
    rejectionHandler = async (reason) => {
      const fatal = exitOnFatal && rejectionsAreFatal();
      if (!fatal) {
        return void (reason instanceof Error
          ? captureException(reason)
          : captureMessage(`Unhandled rejection: ${String(reason)}`));
      }
      console.error(reason);
      await reportFatal(() => captureFatal(reason, {
        level: 'fatal',
        ...(reason instanceof Error ? {} : { message: `Unhandled rejection: ${String(reason)}`, type: 'Message' }),
      }));
      if (typeof process.exit === 'function') process.exit(1);
    };
    process.on('uncaughtException', uncaughtHandler);
    process.on('unhandledRejection', rejectionHandler);
  }
}

/** Server-only cron heartbeat. The URL token is the credential. Never forward a DSN. */
export async function checkIn(url, { status = 'success', runId, durationMs, error } = {}) {
  try {
    const res = await transportFetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ status, runId: runId?.slice(0, 100), durationMs, error: error?.slice(0, 1000) }),
    });
    return res.ok;
  } catch { return false; }
}

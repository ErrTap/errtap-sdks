import type { FastifyPluginCallback } from 'fastify';
import type { ErrTapOptions } from '@errtap/node';

export * from '@errtap/node';
export { addBreadcrumb, requestContext, withRequest } from '@errtap/node/request.js';

export interface ErrTapFastifyOptions extends ErrTapOptions {
  /** Time every request. Each one uses one log event (default false). */
  timings?: boolean;
}

/** Register it before your other plugins. */
export const errtap: FastifyPluginCallback<ErrTapFastifyOptions>;
export default errtap;

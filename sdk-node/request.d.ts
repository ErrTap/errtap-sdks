import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TraceContext } from './index.js';

export function requestContext(): Record<string, unknown> & TraceContext;
export function addBreadcrumb(message: string): void;
export function withRequest<T>(context: Record<string, unknown> & TraceContext, fn: () => T): T;
export function requestMiddleware(name?: string): (request: IncomingMessage, response: ServerResponse, next: () => void) => void;

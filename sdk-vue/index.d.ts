import type { App } from 'vue';
import type { ErrTapOptions } from '@errtap/browser';

export * from '@errtap/browser';

export interface ErrTapVueOptions extends ErrTapOptions {
  /** Your vue-router instance. Reports errors in guards and pages that fail to load. */
  router?: { onError(handler: (error: any, to: any) => any): unknown };
}

/** For your own errorHandler or onErrorCaptured. Vue passes the same three arguments. */
export function captureVueError(error: unknown, component?: unknown, info?: string): Promise<void>;

export const ErrTap: {
  /** Leave out the options when another app on the page has already set them. */
  install(app: App, options?: ErrTapVueOptions): void;
};

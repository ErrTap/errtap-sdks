import type { NuxtModule } from '@nuxt/schema';

/** Written to runtime config, so every value must be plain data. */
export interface ErrTapNuxtOptions {
  /** Your project's DSN. NUXT_PUBLIC_ERRTAP_DSN overrides it when the app starts. */
  dsn?: string;
  /** Override the ingest URL. Only needed with a bare key. */
  endpoint?: string;
  /** Default: production, or development under `nuxt dev`. */
  environment?: string;
  /** Your version or commit SHA. */
  release?: string;
  tags?: Record<string, string | number | boolean>;
  /** Report page speed from the browser (default true). */
  vitals?: boolean;
  /** Fraction of page views that report page speed, 0–1 (default 1). */
  vitalsSampleRate?: number;
}

declare const module: NuxtModule<ErrTapNuxtOptions>;
export default module;

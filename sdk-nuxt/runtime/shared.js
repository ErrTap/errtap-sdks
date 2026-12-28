/** createError({ statusCode: 404 }) and similar are normal responses, not bugs. */
export function isClientError(error) {
  const status = error?.statusCode ?? error?.status;
  return status >= 400 && status < 500;
}

/**
 * Nuxt and Nitro wrap what was thrown in their own error and copy its stack. Report the original,
 * for its type. A different stack means `cause` is the error's own cause, so keep the wrapper.
 */
export function original(error) {
  const cause = error?.cause;
  return cause?.stack && cause.stack === error.stack ? cause : error;
}

/** Nuxt turns NUXT_PUBLIC_ERRTAP_RELEASE=1423 into a number, and ErrTap only accepts text. */
export function readOptions({ public: { errtap } }) {
  return { ...errtap, release: errtap.release ? String(errtap.release) : undefined };
}

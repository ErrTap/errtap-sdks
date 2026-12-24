// Registered by request.js only. Edge runtimes can load the main SDK without
// importing node:async_hooks, and unscoped captures never share a fallback ID.
export const requestScope = { current: () => undefined };

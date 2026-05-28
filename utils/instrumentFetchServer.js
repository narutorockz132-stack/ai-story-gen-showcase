// utils/instrumentFetchServer.js
// Diagnostic-only instrumentation: wrap globalThis.fetch on the server to log URL.
// Guarded to avoid double-wrapping under hot reload / repeated imports.
// (instrumentation marker)

/* eslint-disable no-console */

(function instrumentFetchServer() {
  try {
    if (typeof globalThis === 'undefined') return;
    if (process.env.NODE_ENV === 'production') return;

    // Opt-in: stack traces are extremely noisy in terminals.
    // Set FETCH_TRACE_STACK=1 to include a stack trace with each fetch log.
    const includeStackTrace = process.env.FETCH_TRACE_STACK === '1';

    if (globalThis.__fetchInstrumentedServer) return;
    if (typeof globalThis.fetch !== 'function') return;

    globalThis.__fetchInstrumentedServer = true;
    globalThis.__fetchCountServer = 0;

    const originalFetch = globalThis.fetch.bind(globalThis);

    globalThis.fetch = async (...args) => {
      globalThis.__fetchCountServer += 1;

      let url = args[0];
      try {
        if (typeof args[0] === 'object' && args[0] && 'url' in args[0]) {
          url = args[0].url;
        }
      } catch (e) {}

      const method = (args[1] && args[1].method) ? String(args[1].method).toUpperCase() : 'GET';

      try {
        console.log(`[FETCH(server) #${globalThis.__fetchCountServer}] ${method} ${url}`);
        if (includeStackTrace) console.trace();
      } catch (e) {}

      return originalFetch(...args);
    };
  } catch (e) {
    // Never fail requests due to instrumentation.
  }
})();

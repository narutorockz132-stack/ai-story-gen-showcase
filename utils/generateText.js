// Note: generateText has been consolidated to server-side `/api/generate`.
// This client-side helper is deprecated. Call `/api/generate` instead.
export async function generateText() {
  throw new Error('generateText has been removed. Use the server API at /api/generate instead.');
}
}

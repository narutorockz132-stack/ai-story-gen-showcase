// pages/api/finishSentence.js
// Debug helper route: run the finisher (finishSentence) directly.

import '../../utils/instrumentFetchServer.js';

import { buildStoryContextFromBody, finishSentence, getTextSoFarFromBody } from '../../lib/generate/finisher.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST only' } });
  }

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    const ctx = buildStoryContextFromBody(body);

    // Allow passing finisher decoding overrides via request body.
    if (body.finisherTopP != null) {
      const v = Number(body.finisherTopP);
      if (Number.isFinite(v)) ctx.finisherTopP = v;
    }

    // Allow overriding the finisher model for smoke/benchmarking.
    if (typeof body.finisherModel === 'string') {
      const m = body.finisherModel.trim();
      if (m) ctx.finisherModel = m;
    }

    const textSoFar = typeof body.textSoFar === 'string' ? body.textSoFar : getTextSoFarFromBody(body);
    const purpose = typeof body.purpose === 'string' && body.purpose ? body.purpose : 'base-repair';
    const rawOutput = body.rawOutput === true;
    const debug = body.debug === true;

    const fin = await finishSentence({
      purpose,
      textSoFar,
      ctx,
      priorFinishers: Array.isArray(body.priorFinishers) ? body.priorFinishers : [],
      seed: typeof body.seed === 'string' && body.seed ? body.seed : `${String(ctx?.title || '')}|finishSentence`,
      rawOutput,
      debug,
      // Keep API logs clean; debug payload is returned via JSON.
      onDebugLine: null,
      debugTag: '',
    });

    if (!fin || fin.ok !== true) {
      const status = fin && Number.isFinite(Number(fin.status)) ? Number(fin.status) : 500;
      return res.status(status).json({ ok: false, error: fin?.error || { code: 'UPSTREAM_ERROR', message: 'Finisher failed' } });
    }

    return res.status(200).json({
      ok: true,
      text: String(fin.text || ''),
      survivors: Array.isArray(fin.survivors) ? fin.survivors : [],
      acceptedAttempt: fin.acceptedAttempt ?? null,
      acceptedTemperature: fin.acceptedTemperature ?? null,
      modelUsed: fin.modelUsed ?? null,
      requestMetrics: fin.requestMetrics || null,
      debug: fin.debug || null,
    });
  } catch (err) {
    console.error('[api/finishSentence] error', err);
    return res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: err?.message || 'Internal error' } });
  }
}

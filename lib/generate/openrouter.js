// lib/generate/openrouter.js
// Shared OpenRouter client used by finisher and choices modules.

import {
  stripInjectedDebugLines,
  stripMarkdownArtifacts,
  unescapeModelProseArtifacts,
} from './textUtils.js';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function shouldDryRunOpenRouter() {
  const v = String(process.env.OPENROUTER_DRY_RUN || '').trim();
  if (!v) return false;
  return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
}

function shouldLogOpenRouterRequestSize() {
  const v = String(process.env.OPENROUTER_LOG_REQUEST_SIZE || '').trim();
  if (!v) return false;
  return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
}

function buildFinalPromptFromMessages(messages) {
  const arr = Array.isArray(messages) ? messages : [];
  return arr.map((m) => String(m?.content || '')).join('\n\n');
}

function captureRawChoicesFromData(data) {
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  const rawChoices = choices.map((c) => {
    if (c && c.message && typeof c.message.content === 'string') return c.message.content;
    if (typeof c?.text === 'string') return c.text;
    return String(c?.message?.content || c?.text || '');
  });
  const trimEndChoices = rawChoices.map((t) => String(t ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd());
  return { rawChoices, trimEndChoices };
}

function buildRequestMetrics(messages, model, temperature, top_p, presence_penalty, frequency_penalty, max_tokens, n, data, meta) {
  try {
    const finalPrompt = buildFinalPromptFromMessages(messages);
    const promptChars = finalPrompt.length;
    const approxPromptTokens = Math.ceil(promptChars / 4);
    const m = meta && typeof meta === 'object' ? meta : null;
    const returnedChoices = (() => {
      try {
        const arr = Array.isArray(data?.choices) ? data.choices : [];
        return arr.length;
      } catch {
        return null;
      }
    })();
    return {
      kind: 'openrouter-call',
      model: String(model || ''),
      promptChars,
      approxPromptTokens,
      temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : null,
      top_p: Number.isFinite(Number(top_p)) ? Number(top_p) : null,
      max_tokens: Number.isFinite(Number(max_tokens)) ? Number(max_tokens) : null,
      n: Number.isFinite(Number(n)) ? Number(n) : null,
      returnedChoices,
      meta: m
        ? {
            ...(m.tag ? { tag: String(m.tag) } : {}),
            ...(m.route ? { route: String(m.route) } : {}),
            ...(m.mode ? { mode: String(m.mode) } : {}),
          }
        : null,
      usage: data && typeof data === 'object' ? (data.usage || null) : null,
      ts: Date.now(),
    };
  } catch {
    return {
      kind: 'openrouter-call',
      model: String(model || ''),
      promptChars: null,
      approxPromptTokens: null,
      temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : null,
      top_p: Number.isFinite(Number(top_p)) ? Number(top_p) : null,
      max_tokens: Number.isFinite(Number(max_tokens)) ? Number(max_tokens) : null,
      n: Number.isFinite(Number(n)) ? Number(n) : null,
      returnedChoices: null,
      meta: null,
      usage: null,
      ts: Date.now(),
    };
  }
}

async function openRouterChat({ model, messages, temperature, top_p, presence_penalty, frequency_penalty, max_tokens, n = 1, timeoutMs, meta, } = {}) {
  const isDryRun = shouldDryRunOpenRouter();
  const key = process.env.OPENROUTER_API_KEY;
  if (!isDryRun && !key) throw new Error('Missing OPENROUTER_API_KEY');

  const captureRawChoices = (data) => captureRawChoicesFromData(data);

  const pushDebugRaw = (respLike, data) => {
    try {
      const m = meta && typeof meta === 'object' ? meta : null;
      if (!m || m.debug !== true) return;
      const sink = Array.isArray(m.debugSink) ? m.debugSink : null;
      if (!sink) return;
      const { rawChoices, trimEndChoices } = captureRawChoices(data);
      sink.push({
        ts: Date.now(),
        ok: respLike && typeof respLike === 'object' ? (respLike.ok ?? null) : null,
        status: respLike && typeof respLike === 'object' ? (respLike.status ?? null) : null,
        model: String(model || ''),
        meta: {
          ...(m.tag ? { tag: String(m.tag) } : {}),
          ...(m.route ? { route: String(m.route) } : {}),
          ...(m.mode ? { mode: String(m.mode) } : {}),
        },
        usage: data && typeof data === 'object' ? (data.usage || null) : null,
        rawChoices,
        trimEndChoices,
      });
      if (sink.length > 40) sink.splice(0, sink.length - 40);
    } catch {}
  };

  const shouldLogRaw = () => {
    try {
      const m = meta && typeof meta === 'object' ? meta : null;
      const debugOn = m && m.debug === true;
      if (!debugOn) return false;
      const v = String(process.env.OPENROUTER_LOG_RAW_RESPONSE || '').trim();
      const envOn = v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
      const metaOn = m && (m.rawOutput === true || m.logRawResponse === true);
      return envOn || metaOn;
    } catch {
      return false;
    }
  };

  const logRaw = (respLike, data) => {
    if (!shouldLogRaw()) return;
    try {
      const maxChoiceChars = Number(process.env.OPENROUTER_LOG_RAW_CHOICE_MAX_CHARS || 2200);
      const choices = Array.isArray(data?.choices) ? data.choices : [];
      const preview = choices.slice(0, 6).map((c, i) => {
        const raw = (c && c.message && typeof c.message.content === 'string')
          ? c.message.content
          : (typeof c?.text === 'string' ? c.text : String(c?.message?.content || c?.text || ''));
        const clipped = raw.length > maxChoiceChars ? raw.slice(0, maxChoiceChars) + '…[clipped]…' : raw;
        return {
          i,
          contentLen: raw.length,
          contentJSON: JSON.stringify(clipped),
        };
      });

      const extracted = (() => {
        try {
          return captureRawChoicesFromData(data)
            .trimEndChoices
            .slice(0, 6)
            .map((t) => {
              const raw = String(t || '');
              const clipped = raw.length > maxChoiceChars ? raw.slice(0, maxChoiceChars) + '…[clipped]…' : raw;
              return { contentLen: raw.length, contentJSON: JSON.stringify(clipped) };
            });
        } catch {
          return null;
        }
      })();

      const m = meta && typeof meta === 'object' ? meta : null;
      console.log('[OPENROUTER RAW RESPONSE]', {
        ok: respLike && typeof respLike === 'object' ? !!respLike.ok : null,
        status: respLike && typeof respLike === 'object' ? (respLike.status ?? null) : null,
        model: String(model || ''),
        meta: m
          ? {
              ...(m.tag ? { tag: String(m.tag) } : {}),
              ...(m.route ? { route: String(m.route) } : {}),
              ...(m.mode ? { mode: String(m.mode) } : {}),
            }
          : null,
        usage: data && typeof data === 'object' ? (data.usage || null) : null,
        rawChoices: preview,
        extracted,
      });
    } catch {}
  };

  try {
    if (shouldLogOpenRouterRequestSize()) {
      const finalPrompt = buildFinalPromptFromMessages(messages);
      const tag = meta && typeof meta === 'object' && meta.tag ? String(meta.tag) : 'openrouter';
      const route = meta && typeof meta === 'object' && meta.route ? String(meta.route) : '';
      const mode = meta && typeof meta === 'object' && meta.mode ? String(meta.mode) : '';
      const chars = finalPrompt.length;
      const approxTokens = Math.ceil(chars / 4);

      console.log(`[${tag}] request`, { model, chars, approxTokens, ...(route ? { route } : {}), ...(mode ? { mode } : {}) });
      console.log('OPENROUTER REQUEST SIZE', { chars, approxTokens, ...(mode ? { mode } : {}), ...(route ? { route } : {}) });
    }
  } catch {}

  if (isDryRun) {
    const mode = meta && typeof meta === 'object' ? String(meta.mode || '') : '';
    const safe = (t) => String(t || '').replace(/\s+$/g, '');
    const oneSentence = [
      ' and held still.',
      ' and waited.',
      ' and listened.',
      ' and took a steady breath.',
    ];
    const continuation = [
      'She held her breath and listened.',
      'She shifted her weight and watched the handle.',
      'She kept still, waiting for any sound beyond the door.',
    ];
    const pick = (i) => {
      if (mode.startsWith('finishSentence')) return safe(oneSentence[i % oneSentence.length]);
      if (mode === 'generateContinuation') return safe(continuation[i % continuation.length]);
      return safe(continuation[i % continuation.length]);
    };
    const count = Math.max(1, Math.min(32, Number(n) || 1));
    const out = {
      ok: true,
      status: 200,
      data: {
        choices: Array.from({ length: count }, (_, i) => ({ message: { content: pick(i) } })),
      },
      requestMetrics: buildRequestMetrics(messages, model, temperature, top_p, presence_penalty, frequency_penalty, max_tokens, n, null, meta),
    };
    try { pushDebugRaw({ ok: true, status: 200 }, out.data); } catch {}
    return out;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs || 0) || 0));
  try {
    const provider = (() => {
      const requireParams = (String(process.env.OPENROUTER_REQUIRE_PARAMETERS || '').toLowerCase() === 'true');
      const allowFallbacks = (String(process.env.OPENROUTER_ALLOW_FALLBACKS || '').toLowerCase() !== 'false');
      const orderRaw = String(process.env.OPENROUTER_PROVIDER_ORDER || '').trim();
      const order = orderRaw ? orderRaw.split(',').map((s) => String(s || '').trim()).filter(Boolean) : null;
      const out = { ...(requireParams ? { require_parameters: true } : {}), ...(allowFallbacks === false ? { allow_fallbacks: false } : {}), ...(order && order.length ? { order } : {}), };
      return Object.keys(out).length ? out : null;
    })();

    const resp = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        top_p,
        ...(Number.isFinite(Number(presence_penalty)) ? { presence_penalty: Number(presence_penalty) } : {}),
        ...(Number.isFinite(Number(frequency_penalty)) ? { frequency_penalty: Number(frequency_penalty) } : {}),
        max_tokens,
        ...(Number.isFinite(Number(n)) && Number(n) > 1 ? { n: Math.max(1, Math.min(32, Math.floor(Number(n)))) } : {}),
        ...(provider ? { provider } : {}),
      }),
      signal: controller.signal,
    });

    const data = await resp.json().catch(() => null);
    try { pushDebugRaw({ ok: resp.ok, status: resp.status }, data); } catch {}
    try { logRaw({ ok: resp.ok, status: resp.status }, data); } catch {}
    return { ok: resp.ok, status: resp.status, data, requestMetrics: buildRequestMetrics(messages, model, temperature, top_p, presence_penalty, frequency_penalty, max_tokens, n, data, meta) };
  } finally {
    clearTimeout(timeout);
  }
}

function extractTextsFromOpenRouterResponse(data) {
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  return choices
    .map((c) => String(c?.message?.content || c?.text || '').trimEnd())
    .map((t) => stripMarkdownArtifacts(stripInjectedDebugLines(unescapeModelProseArtifacts(t))))
    .filter(Boolean);
}

export { openRouterChat, extractTextsFromOpenRouterResponse };

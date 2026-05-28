// pages/api/generate.js
// Router-only API handler:
// - delegates all choice generation to lib/generate/choices.js
// - delegates sentence repair + continuation to lib/generate/finisher.js

import '../../utils/instrumentFetchServer.js';

import util from 'node:util';

import { buildStoryContextFromBody, getChapterPlainTextFromBody, getTextSoFarFromBody, runRepairThenContinue } from '../../lib/generate/finisher.js';
import { generateChoiceCards } from '../../lib/generate/choices.js';
import { repairDialogueBoundariesSafe } from '../../lib/generate/textUtils.js';
import { canonicalChoiceKey } from '../../lib/generate/canonicalChoiceKey.js';
import { trimLeadingOverlap } from '../../utils/trimLeadingOverlap.js';

// Best-effort cross-request dedupe for choice cards.
// NOTE: This is process memory only (works reliably in dev / long-lived servers,
// and opportunistically in serverless warm instances). The client still sends
// `priorChoices`, but this helps when UI state resets or append is disabled.
const USED_CHOICES_CACHE = new Map();
const USED_CHOICES_MAX_STORIES = 200;
const USED_CHOICES_TTL_MS = 6 * 60 * 60 * 1000;
const USED_CHOICES_MAX_KEYS_PER_STORY = 900;

function nowMs() {
  return Date.now();
}

function normalizeStoryId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  // Keep it stable but bounded; avoid accidental huge keys.
  return s.length > 160 ? s.slice(0, 160) : s;
}

function normalizeChapterChoiceScope(rawChapterId, rawChapterIndex) {
  const chapterId = normalizeStoryId(rawChapterId);
  if (chapterId) return `id:${chapterId}`;
  const idx = Number(rawChapterIndex);
  if (Number.isFinite(idx) && idx >= 0) return `idx:${Math.floor(idx)}`;
  return '';
}

function pruneUsedChoicesCache() {
  const t = nowMs();
  for (const [k, v] of USED_CHOICES_CACHE.entries()) {
    const last = v && typeof v.lastUsedAt === 'number' ? v.lastUsedAt : 0;
    if (!last || (t - last) > USED_CHOICES_TTL_MS) USED_CHOICES_CACHE.delete(k);
  }
  // Crude LRU: Map preserves insertion order; refresh by delete+set below.
  while (USED_CHOICES_CACHE.size > USED_CHOICES_MAX_STORIES) {
    const oldestKey = USED_CHOICES_CACHE.keys().next().value;
    if (!oldestKey) break;
    USED_CHOICES_CACHE.delete(oldestKey);
  }
}

function getUsedChoicesStoreForStory(storyId) {
  const id = normalizeStoryId(storyId);
  if (!id) return null;

  pruneUsedChoicesCache();

  const existing = USED_CHOICES_CACHE.get(id);
  if (existing) {
    existing.lastUsedAt = nowMs();
    // Refresh LRU order.
    USED_CHOICES_CACHE.delete(id);
    USED_CHOICES_CACHE.set(id, existing);
    return existing.store;
  }

  const entry = {
    lastUsedAt: nowMs(),
    // Maintain bounded membership with counts+queue.
    counts: new Map(),
    order: [],
    store: null,
  };

  const store = {
    has: (k) => {
      try {
        const key = String(k || '');
        if (!key) return false;
        return entry.counts.has(key);
      } catch {
        return false;
      }
    },
    add: (k) => {
      try {
        const key = String(k || '');
        if (!key) return;
        const prev = entry.counts.get(key) || 0;
        entry.counts.set(key, prev + 1);
        entry.order.push(key);
        while (entry.order.length > USED_CHOICES_MAX_KEYS_PER_STORY) {
          const old = entry.order.shift();
          if (!old) continue;
          const c = entry.counts.get(old) || 0;
          if (c <= 1) entry.counts.delete(old);
          else entry.counts.set(old, c - 1);
        }
      } catch {}
    },
  };

  entry.store = store;
  USED_CHOICES_CACHE.set(id, entry);
  return store;
}

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  gray: '\x1b[90m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

function ansiEnabled() {
  try {
    if (process.env.NO_COLOR) return false;
    if (process.env.FORCE_COLOR === '0') return false;
    return Boolean(process.stdout && process.stdout.isTTY);
  } catch {
    return false;
  }
}

function color(code, s) {
  const t = String(s ?? '');
  if (!t) return '';
  if (!ansiEnabled()) return t;
  return `${code}${t}${ANSI.reset}`;
}

function colorizeDebugPrefix(line) {
  const s = String(line ?? '');
  if (!s) return s;
  if (s.startsWith('[gen debug banner]')) return color(ANSI.cyan, s);
  if (s.startsWith('[gen debug continuation]')) return color(ANSI.cyan, s);
  if (s.startsWith('[gen continuation emitted]')) return color(ANSI.cyan, s);
  if (s.startsWith('[gen continuation attempt]')) return color(ANSI.gray, s);
  if (s.startsWith('[gen choices]')) return color(ANSI.cyan, s);
  if (s.startsWith('[gen choice slot')) return color(ANSI.yellow, s);
  if (s.startsWith('[gen finisher')) return color(ANSI.green, s);
  if (s.startsWith('[FINISHER')) return color(ANSI.green, s);
  if (s.toLowerCase().includes('rejected') || s.toLowerCase().includes('error')) return color(ANSI.red, s);
  return s;
}

function clipForPrompt(text, maxChars) {
  const s = String(text || '').trim();
  const max = Math.max(0, Number(maxChars) || 0);
  if (!s || !max) return s;
  if (s.length <= max) return s;
  const head = Math.max(0, Math.floor(max * 0.62));
  const tail = Math.max(0, max - head);
  return [s.slice(0, head).trim(), '…[clipped]…', s.slice(Math.max(0, s.length - tail)).trim()]
    .filter(Boolean)
    .join('\n');
}

function envInt(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  const n = raw == null || raw === '' ? Number(fallback) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// Debug preview: keep leading whitespace; encode with JSON.stringify so quotes/newlines are unambiguous.
function clipTextKeepLeading(text, maxChars) {
  const s = String(text ?? '');
  const max = Math.max(0, Number(maxChars) || 0);
  if (!max) return s;
  if (s.length <= max) return s;
  const head = Math.max(0, Math.floor(max * 0.62));
  const tail = Math.max(0, max - head);
  return [s.slice(0, head), '…[clipped]…', s.slice(Math.max(0, s.length - tail))].join('');
}

// NOTE: Mid-word behavior is controlled exclusively by the client via isMidWord.
// Do not attempt heuristic fragment/token-based detection in server logging.

function inspectOpts({ rawOutput = false } = {}) {
  return {
    colors: ansiEnabled(),
    depth: null,
    compact: false,
    breakLength: 140,
    maxArrayLength: envInt('GEN_DEBUG_MAX_ARRAY', 40, { min: 5, max: 500 }),
    // When rawOutput=1 we want the actual full model output in logs.
    // util.inspect uses `…[clipped]…` when maxStringLength is set.
    maxStringLength: rawOutput ? null : envInt('GEN_DEBUG_MAX_STRING', 2200, { min: 200, max: 20000 }),
  };
}

function debugBlock(tag, payload, { rawOutput = false } = {}) {
  // Old-style, clean debug: header line + pretty-printed object.
  // Avoids long single-line “paragraph” logs and preserves whitespace in strings.
  console.log(colorizeDebugPrefix(tag));
  console.log(util.inspect(payload, inspectOpts({ rawOutput })));
}

function briefText(s, max = 180) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, max) + '…';
}

function logChoiceDebugSkimmable(d, { rawOutput = false } = {}) {
  try {
    const tailChars = rawOutput ? 0 : envInt('GEN_DEBUG_TAIL_CHARS', 1200, { min: 120, max: 20000 });
    const acceptChars = rawOutput ? 0 : envInt('GEN_DEBUG_ACCEPTED_CHARS', 320, { min: 80, max: 6000 });
    const finisherChars = rawOutput ? 0 : envInt('GEN_DEBUG_FINISHER_CHARS', 360, { min: 80, max: 6000 });
    const candChars = rawOutput ? 0 : envInt('GEN_DEBUG_CANDIDATE_CHARS', 260, { min: 80, max: 6000 });
    const spliceChars = rawOutput ? 0 : envInt('GEN_DEBUG_SPLICE_CHARS', 520, { min: 160, max: 20000 });

    const perChoiceFinisherMode = !!d?.perChoiceFinisherMode;
    const slots = Array.isArray(d?.slots) ? d.slots : [];

    debugBlock('[gen choices]', {
      perChoiceFinisherMode,
      tail: clipTextKeepLeading(d?.tail || '', tailChars),
      slotsDebugged: Math.min(4, slots.length),
    }, { rawOutput });
    for (const s of slots.slice(0, 4)) {
      const slotNum = (typeof s?.slot === 'number') ? s.slot + 1 : '?';
      const lens = s?.lens || null;
      const intent = s?.intent || null;
      const useFinisherForSlot = typeof s?.useFinisherForSlot === 'boolean' ? s.useFinisherForSlot : null;
      const tailMutated = typeof s?.tailMutated === 'boolean' ? s.tailMutated : null;
      const accepted = String(s?.accepted || '');
      const creative = s?.creative || {};

      const rej = Array.isArray(s?.rejected) ? s.rejected : [];
      const rejectCounts = {};
      for (const r of rej) {
        const k = String(r?.reason || 'UNKNOWN');
        rejectCounts[k] = (rejectCounts[k] || 0) + 1;
      }

      debugBlock(`[gen choice slot ${slotNum}]`, {
        slot: slotNum,
        lens,
        intent,
        useFinisherForSlot,
        tailMutated,
        creative: {
          acceptedAttempt: creative?.acceptedAttempt ?? null,
          acceptedTemperature: creative?.acceptedTemperature ?? null,
        },
        accepted: accepted ? clipTextKeepLeading(accepted, acceptChars) : '',
        rejected: {
          count: rej.length,
          byReason: rejectCounts,
        },
      }, { rawOutput });

      // Finisher debug (clean, single-line logs for CMD)
      const finDbg = s?.finisherDebug || null;
      const finAttempt = finDbg && Array.isArray(finDbg.attempts) && finDbg.attempts.length > 0
        ? finDbg.attempts[finDbg.attempts.length - 1]
        : null;
      if (finDbg && finAttempt) {
        const finTail = String(finDbg?.tail || '');
        const finisherInserted = String(s?.finisher || '');
        const isMidWord = finDbg?.isMidWord === true || finDbg?.cursorState === 'MID_WORD';

        // Show the splice point: tail end + insertion joined (best-effort).
        let splicePreview = '';
        try {
          const left = String(finTail || '');
          const rightRaw = String(finisherInserted || '');
          const leftEnd = left.length > 240 ? left.slice(left.length - 240) : left;
          const leftTrimEnd = leftEnd.replace(/[\s\u200B]+$/g, '');
          const atSentenceBoundary = /[.!?…][\)\]\}>"'”“’”]*$/.test(leftTrimEnd);
          const right = trimLeadingOverlap(rightRaw, leftEnd, {
            minWords: atSentenceBoundary ? 2 : 1,
            minWordLen: 4,
            stopWords: [
              'a', 'an', 'the',
              'and', 'or', 'but', 'so', 'yet',
              'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'as', 'if',
              'is', 'was', 'were', 'be', 'been', 'being',
              'it', 'he', 'she', 'they', 'we', 'you', 'i',
              'his', 'her', 'their', 'our', 'your', 'its',
              'that', 'this', 'these', 'those',
              'have', 'has', 'had',
            ],
          });
          const lCh = leftEnd ? leftEnd.slice(-1) : '';
          const rCh = right ? right.charAt(0) : '';
          // Mid-word splice: never insert boundary whitespace.
          const needsSpace = !isMidWord && lCh && rCh && /[A-Za-z0-9]/.test(lCh) && /[A-Za-z0-9]/.test(rCh);
          splicePreview = needsSpace ? `${leftEnd} ${right}` : `${leftEnd}${right}`;
        } catch {}

        const survivors = Array.isArray(finAttempt?.survivors) ? finAttempt.survivors : [];
        const poolRaw = Array.isArray(finAttempt?.poolRaw) ? finAttempt.poolRaw : [];
        const rejectedDetailed = Array.isArray(finAttempt?.rejectedDetailed) ? finAttempt.rejectedDetailed : [];
        const rejectsByReason = finAttempt?.rejectsByReason && typeof finAttempt.rejectsByReason === 'object' ? finAttempt.rejectsByReason : null;
        const exampleRejects = rejectedDetailed.slice(0, 6).map((r) => ({
          reason: String(r?.reason || 'UNKNOWN'),
          endReason: r?.endReason ? String(r.endReason) : null,
          cand: clipTextKeepLeading(String(r?.textBrief || r?.text || ''), candChars),
        }));

        const dumpLimit = envInt('GEN_DEBUG_FINISHER_POOL_ITEMS', 18, { min: 3, max: 120 });
        const dumpPoolRaw = poolRaw.length > 0
          ? {
              count: poolRaw.length,
              items: poolRaw.slice(0, dumpLimit).map((x) => clipTextKeepLeading(String(x ?? ''), candChars)),
            }
          : null;
        const dumpRejectedDetailed = rejectedDetailed.length > 0
          ? rejectedDetailed.slice(0, Math.min(18, dumpLimit)).map((r) => ({
              reason: String(r?.reason || 'UNKNOWN'),
              endReason: r?.endReason ? String(r.endReason) : null,
              cand: clipTextKeepLeading(String(r?.textBrief || r?.text || ''), candChars),
            }))
          : [];

        debugBlock(`[gen finisher slot ${slotNum}]`, {
          slot: slotNum,
          finisherAttempt: {
            temperature: finAttempt?.temperature ?? null,
            temperatureBias: finDbg?.temperatureBias ?? null,
          },
          tail: clipTextKeepLeading(finTail, tailChars),
          finisher: finisherInserted ? clipTextKeepLeading(finisherInserted, finisherChars) : '',
          splicePreview: splicePreview ? clipTextKeepLeading(splicePreview, spliceChars) : '',
          candidates: {
            survivors: {
              count: survivors.length,
              items: survivors.slice(0, 10).map((x) => clipTextKeepLeading(String(x ?? ''), candChars)),
            },
            // When FINISHER_DEBUG_DUMP_POOL=1 (default), finisher debug includes the full pool.
            // Dump it here so debug=1 shows *all* candidates, not just the survivors.
            poolRaw: dumpPoolRaw,
            top: Array.isArray(finAttempt?.top) ? finAttempt.top.slice(0, 6).map((x) => ({
              text: clipTextKeepLeading(String(x?.text || ''), candChars),
            })) : [],
          },
          rejects: {
            count: finAttempt?.rejectedCount ?? null,
            byReason: rejectsByReason,
            examples: exampleRejects,
            detailed: dumpRejectedDetailed,
          },
        }, { rawOutput });
      }
    }
  } catch {}
}

function logContinuationDebugSkimmable(d, { rawOutput = false } = {}) {
  try {
    const tailChars = rawOutput ? 0 : envInt('GEN_DEBUG_TAIL_CHARS', 1200, { min: 120, max: 20000 });
    const acceptChars = rawOutput ? 0 : envInt('GEN_DEBUG_ACCEPTED_CHARS', 320, { min: 80, max: 6000 });
    const candChars = rawOutput ? 0 : envInt('GEN_DEBUG_CANDIDATE_CHARS', 260, { min: 80, max: 6000 });

    const tail = String(d?.tail || '');
    const tailAfter = String(d?.tailAfterRepair || '');
    const cursorCompleteBefore = (d?.cursorCompleteBefore ?? d?.cursorComplete) ?? null;
    const cursorCompleteAfter = d?.cursorCompleteAfterRepair ?? null;
    const ranRepair = d?.banner?.ranRepair ?? null;
    const repairCompletion = typeof d?.repairCompletion === 'string' ? d.repairCompletion : '';
    const continuationPart = typeof d?.continuationPart === 'string' ? d.continuationPart : '';
    const finA0 = d?.repair?.attempts?.[0] || null;
    const contA = (d?.continuation?.attempts || []).find((x) => x && x.accepted) || d?.continuation?.attempts?.[0] || null;

    debugBlock('[gen debug continuation]', {
      cursorCompleteBefore,
      cursorCompleteAfter,
      tailBefore: clipTextKeepLeading(tail, tailChars),
      tailAfter: clipTextKeepLeading(tailAfter, tailChars),
    }, { rawOutput });
    if (finA0) {
      const top = Array.isArray(finA0.top) ? finA0.top : [];

      const rejectedDetailed = Array.isArray(finA0.rejectedDetailed) ? finA0.rejectedDetailed : [];
      debugBlock('[gen finisher]', {
        temperature: finA0.temperature ?? null,
        acceptedPool: finA0.accepted ?? null,
        ranRepair,
        cursorCompleteBefore,
        cursorCompleteAfter,
        top: top.slice(0, 5).map((x) => ({
          text: clipTextKeepLeading(String(x?.text || ''), candChars),
        })),
        rejects: {
          count: finA0.rejectedCount ?? null,
          byReason: (finA0.rejectsByReason && typeof finA0.rejectsByReason === 'object') ? finA0.rejectsByReason : null,
          examples: rejectedDetailed.slice(0, 6).map((r) => ({
            reason: String(r?.reason || 'UNKNOWN'),
            endReason: r?.endReason ? String(r.endReason) : null,
            cand: clipTextKeepLeading(String(r?.textBrief || r?.text || ''), candChars),
          })),
        },
      }, { rawOutput });
    }

    // Emit what we actually append next (separate from the finisher repair).
    if (repairCompletion || continuationPart) {
      const rep = String(repairCompletion || '');
      const cont = String(continuationPart || '');
      if (rep) debugBlock('[gen finisher]', { accepted: clipTextKeepLeading(rep, acceptChars) }, { rawOutput });
      if (cont) debugBlock('[gen continuation emitted]', { text: clipTextKeepLeading(cont, rawOutput ? 0 : envInt('GEN_DEBUG_CONTINUATION_CHARS', 420, { min: 120, max: 20000 })) }, { rawOutput });
    }
    if (contA) {
      debugBlock('[gen continuation attempt]', {
        temperature: contA.temperature ?? null,
        attempt: contA.attempt ?? null,
      }, { rawOutput });
    }
  } catch {}
}

function sanitizeChoiceTextForClient(text) {
  let s = String(text || '');
  // Remove any accidental log/debug line injection.
  if (s.includes('[gen debug banner]') || s.includes('[FINISHER')) {
    s = s
      .split(/\r?\n/)
      .filter((ln) => {
        const t = String(ln || '').trim();
        if (!t) return false;
        if (t.startsWith('[gen debug banner]')) return false;
        if (t.startsWith('[FINISHER')) return false;
        return true;
      })
      .join('\n');
  }
  // Normalize common JSON-escape artifacts (e.g., \" in prose).
  s = s.replace(/\\+"/g, '"').replace(/\\+'/g, "'");

  // Canonicalize ellipsis variants so spaced-dot runs like ". . ." never leak to the UI.
  s = s.replace(/\.(?:[\s.]*\.)+/g, '...');
  s = s.replace(/(?:\.(?:\s+\.)){2,}/g, '...');
  s = s.replace(/\.\.\s+\./g, '...').replace(/\.\s+\.\./g, '...');

  return repairDialogueBoundariesSafe(s);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const dryRun = (() => {
    const v = String(process.env.OPENROUTER_DRY_RUN || '').trim();
    if (!v) return false;
    return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
  })();

  if (!dryRun && !process.env.OPENROUTER_API_KEY) {
    return res.status(500).json({ error: 'Missing OPENROUTER_API_KEY' });
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const debug = String(req?.query?.debug || '') === '1';
  const rawOutput = String(req?.query?.raw || '') === '1'
    || body.rawOutput === true
    || String(body.rawOutput || '').toLowerCase() === 'true'
    || String(body.rawOutput || '') === '1';
  const debugLogger = debug
    ? (line) => {
        // Keep logs skimmable: one logical line per console.log, preserve multi-line payloads.
        const raw = String(line || '');
        const lines = raw
          .split(/\r?\n/)
          // Preserve whitespace inside the line; only trim trailing whitespace.
          // Collapsing all whitespace makes tails/cursor insertions hard to reason about.
          .map((ln) => String(ln || '').replace(/\r/g, '').trimEnd())
          .filter(Boolean);
        for (const ln of lines) console.log(colorizeDebugPrefix(ln));
      }
    : null;

  const choiceRequest = body.choiceRequest === true || String(body.choiceRequest || '') === '1' || String(body.choiceRequest || '') === 'true';

  const desiredChoiceCount = (() => {
    const raw =
      (typeof body.desiredCount === 'number' ? body.desiredCount : null) ??
      (typeof body.choiceCount === 'number' ? body.choiceCount : null) ??
      (typeof body.numChoices === 'number' ? body.numChoices : null);
    const n = Number.isFinite(raw) ? Math.floor(raw) : NaN;
    if (!Number.isFinite(n) || n <= 0) return 2;
    return Math.max(1, Math.min(10, n));
  })();

  const ctx = buildStoryContextFromBody(body);
  // Internal-only: used for OpenRouter request-size logging tags.
  ctx.requestTag = 'api/generate';
  if (rawOutput) ctx.rawOutput = true;

  // Editor UX: Conclude Chapter mode
  // When enabled, choice generation should bias toward wrapping up the current chapter.
  const concludingChapter =
    body.concludingChapter === true ||
    String(body.concludingChapter || '').toLowerCase() === 'true' ||
    String(body.concludingChapter || '') === '1';
  ctx.concludingChapter = concludingChapter;

  const textSoFar = getTextSoFarFromBody(body);
  // For repeat-detection, prefer the full chapter text when available.
  // The editor often sends a truncated cursor window as textSoFar for prompting,
  // but repeats can occur several paragraphs above that window.
  try {
    const fullChapterPlain = getChapterPlainTextFromBody(body);
    if (fullChapterPlain && fullChapterPlain.length >= 200) {
      ctx.storyTextForRepeatCheck = fullChapterPlain;
    }
  } catch {}

  // Chapter-scoped choice dedupe within a story (best-effort). Choices.js will consult ctx.usedChoices.
  const storyId = normalizeStoryId(body.storyId);
  if (storyId) ctx.storyId = storyId;
  const chapterChoiceScope = normalizeChapterChoiceScope(body.chapterId, body.chapterIndex);
  if (chapterChoiceScope) ctx.chapterChoiceScope = chapterChoiceScope;
  const usedChoicesStore = storyId
    ? getUsedChoicesStoreForStory(chapterChoiceScope ? `${storyId}:${chapterChoiceScope}` : storyId)
    : null;
  if (usedChoicesStore) ctx.usedChoices = usedChoicesStore;

  try {
    if (choiceRequest) {
      const priorChoices = Array.isArray(body.priorChoices) ? body.priorChoices : [];
      // Pre-populate cross-request dedupe with client-known prior choices.
      if (usedChoicesStore && priorChoices.length > 0) {
        try {
          for (const c of priorChoices.slice(-24)) {
            const k = canonicalChoiceKey(String(c || ''));
            if (k) usedChoicesStore.add(k);
          }
        } catch {}
      }
      // If the client tells us what it just inserted into the story, treat it as “used” too.
      if (usedChoicesStore && typeof body.recentlyInsertedChoice === 'string') {
        try {
          const k = canonicalChoiceKey(body.recentlyInsertedChoice);
          if (k) usedChoicesStore.add(k);
        } catch {}
      }
      // If the client doesn't provide a seed nonce, generate a per-request one.
      // This prevents repeated “same editor state -> same choices” collapse.
      let seedNonce = typeof body.seedNonce === 'string' || typeof body.seedNonce === 'number' ? String(body.seedNonce) : '';
      if (!seedNonce) seedNonce = String(Date.now());

      const r = await generateChoiceCards({
        textSoFar,
        ctx,
        desiredCount: desiredChoiceCount,
        priorChoices,
        seedNonce,
        debug,
        debugLogger,
      });
      if (!r.ok) {
        return res.status(r.status || 502).json({
          error: r.error || { code: 'UPSTREAM_ERROR' },
          ...(debug ? { debug: { mode: 'choices', ...(r.debug || {}) } } : {}),
        });
      }
      const choices = (Array.isArray(r.choices) ? r.choices : []).map((c) => {
        if (!c || typeof c !== 'object') return c;
        const t = sanitizeChoiceTextForClient(c.text);
        const dt = (typeof c.displayText === 'string') ? sanitizeChoiceTextForClient(c.displayText) : c.displayText;
        return { ...c, ...(typeof t === 'string' ? { text: t } : {}), ...(typeof dt === 'string' ? { displayText: dt } : {}) };
      });

      if (debug) {
        try {
          const d = r.debug || {};
          const b = d.banner || null;
          if (b) {
            debugBlock('[gen debug banner]', {
              mode: b.mode,
              opening: Boolean(b.chapterOpeningMode),
              cursorComplete: Boolean(b.cursorComplete),
              inDialogue: Boolean(b.startedInsideOpenDialogue),
              perChoiceFinisher: Boolean(b.perChoiceFinisherMode),
              desired: b.desiredCount ?? null,
            }, { rawOutput });
          }
          // Detailed choice debug: accepted + reject summaries for the first slots.
          logChoiceDebugSkimmable(d, { rawOutput });
        } catch {}
      }

      return res.status(200).json({
        choices,
        text: choices[0]?.text || '',
        closedDialogueThisTurn: false,
        metrics: r.metrics || null,
        ...(debug ? { debug: { mode: 'choices', desiredChoiceCount, ...(r.debug || {}) } } : {}),
      });
    }

    const r = await runRepairThenContinue({ textSoFar, ctx, debug, debugLogger });
    if (!r.ok) {
      return res.status(r.status || 502).json({
        error: r.error || { code: 'UPSTREAM_ERROR' },
        ...(debug ? { debug: { mode: 'continuation', models: r.models || null, ...(r.debug || {}) } } : {}),
      });
    }

    if (debug) {
      try {
        const d = r.debug || {};
        const b = d.banner || null;
        if (b) {
          const ccBefore = (b.cursorCompleteBefore ?? b.cursorComplete);
          const ccAfter = (b.cursorCompleteAfterRepair ?? null);
          debugBlock('[gen debug banner]', {
            mode: b.mode,
            empty: Boolean(b.isEmptySoFar),
            cursorComplete: Boolean(ccBefore),
            cursorCompleteAfter: ccAfter === null ? null : Boolean(ccAfter),
            inDialogue: Boolean(b.startedInsideOpenDialogue),
            ranRepair: Boolean(b.ranRepair),
          }, { rawOutput });
        }
        logContinuationDebugSkimmable(d, { rawOutput });
      } catch {}
    }

    return res.status(200).json({
      text: r.text,
      closedDialogueThisTurn: r.closedDialogueThisTurn === true,
      metrics: r.metrics || null,
      ...(debug ? { debug: { mode: 'continuation', models: r.models || null, ...(r.debug || {}) } } : {}),
    });
  } catch (e) {
    if (debug) {
      console.log('[api/generate] unhandled error', e);
    }
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: e?.message || String(e) } });
  }
}

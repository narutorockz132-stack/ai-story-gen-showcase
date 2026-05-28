// lib/generate/choices.js

import {
  MODELS,
  endsWithDialogueAttributionLeadIn,
  finishSentence,
  normalizeCursorInsertion,
  repairDialogueResumeAfterAttribution,
} from './finisher.js';
import { canonicalChoiceKey } from './canonicalChoiceKey.js';
import { CURSOR_STATES, resolveCursorState } from './cursorPolicy.js';
import {
  cleanDialogueQuoteBoundaries,
  repairDialogueBoundariesSafe,
  normalizeInlineWhitespacePreserveLeading as finisherNormalizeInlineWhitespacePreserveLeading,
  ngramOverlapFractionLocal,
  stripLeadingDuplicateLastWord,
} from './textUtils.js';
import { openRouterChat, extractTextsFromOpenRouterResponse } from './openrouter.js';

function envInt(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  const n = raw == null || raw === '' ? Number(fallback) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function envFloat(name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = process.env[name];
  const n = raw == null || raw === '' ? Number(fallback) : Number.parseFloat(String(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function unescapeModelProseArtifacts(text) {
  let s = String(text || '');
  s = s.replace(/\\+"/g, '"');
  s = s.replace(/\\+'/g, "'");
  return s;
}

function stripControlTokenArtifacts(text) {
  const s = String(text || '');
  if (!s) return '';
  return s
    .replace(/^(\s*)SPACE(?:[\t ]*\r?\n|\s+)/, '$1 ')
    .replace(/^(\s*)space\s*,\s+/i, '$1');
}

function stripInjectedDebugLines(text) {
  const s = String(text || '');
  if (!s) return '';
  if (!s.includes('[gen debug banner]') && !s.includes('[FINISHER')) return s;
  const lines = s.split(/\r?\n/);
  const kept = lines.filter((ln) => {
    const t = String(ln || '').trim();
    if (!t) return false;
    if (t.startsWith('[gen debug banner]')) return false;
    if (t.startsWith('[FINISHER')) return false;
    return true;
  });
  return kept.join('\n');
}

function stripMarkdownArtifacts(text) {
  let s = String(text || '');
  if (!s) return '';

  // Remove fenced code markers (keep inner text).
  s = s.replace(/^\s*```[a-z0-9_-]*\s*$/gim, '');
  s = s.replace(/^\s*~~~[a-z0-9_-]*\s*$/gim, '');

  // Headings / blockquotes.
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');

  // Bullets / numbered lists.
  s = s.replace(/^\s{0,3}(?:[-*+•]|\d+\.)\s+/gm, '');

  // Horizontal rules.
  s = s.replace(/^\s{0,3}(?:[-*_])(?:\s*\1){2,}\s*$/gm, '');

  // Images/links: keep visible text.
  s = s.replace(/!\[([^\]]*)\]\([^\)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^\)]*\)/g, '$1');

  // Inline/backtick code.
  s = s.replace(/`{1,3}([^`]+?)`{1,3}/g, '$1');
  s = s.replace(/`+/g, '');

  // Emphasis markers.
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/__([^_]+)__/g, '$1');
  s = s.replace(/(^|[^\\])\*([^\n*]{1,120})\*(?!\*)/g, '$1$2');
  s = s.replace(/(^|[^\\])_([^\n_]{1,120})_(?!_)/g, '$1$2');

  return s;
}

function sanitizeChoiceText(text, { startedInsideOpenDialogue = false } = {}) {
  let raw = stripControlTokenArtifacts(stripInjectedDebugLines(unescapeModelProseArtifacts(text)));
  if (startedInsideOpenDialogue) {
    // If the cursor is already inside dialogue, a leading quote usually means
    // the model tried to reopen speech instead of continuing it. Do this before
    // quote normalization, or the bogus opener can be misread as the closer.
    raw = raw.replace(/^(\s*)(["\u201c\u201d])(\s*)(?=[A-Za-z0-9'\u2018])/u, (_m, leading, _quote, afterQuoteSpace) => {
      if (leading) return leading;
      return afterQuoteSpace ? ' ' : '';
    });
  }
  let cleaned = finisherNormalizeInlineWhitespacePreserveLeading(
    raw,
    { startedInsideOpenDialogue }
  );
  cleaned = repairMalformedDialogueQuoteSpacing(cleaned);
  if (startedInsideOpenDialogue) {
    cleaned = cleaned.replace(/^(\s*)(["\u201c\u201d])(\s*)(?=[A-Za-z0-9'\u2018])/u, (_m, leading, _quote, afterQuoteSpace) => {
      if (leading) return leading;
      return afterQuoteSpace ? ' ' : '';
    });
  }
  return cleanDialogueQuoteBoundaries(cleaned);
}

function repairMalformedDialogueQuoteSpacing(text) {
  return cleanDialogueQuoteBoundaries(text);
}

export function drySanitizeChoiceTextForTests(text, opts = {}) {
  return cleanDialogueQuoteBoundaries(sanitizeChoiceText(text, opts));
}

export function dryResolveChoiceCursorForTests(text, ctx = {}) {
  const cleaned = cleanDialogueQuoteBoundaries(String(text || ''));
  const cursor = buildChoiceCursorContext(cleaned.replace(/[\s\u200B]+$/g, ''), ctx);
  return {
    cleaned,
    state: cursor.state,
    isComplete: cursor.isComplete,
    startedInsideOpenDialogue: cursor.startedInsideOpenDialogue,
    danglingDialogueAttribution: cursor.danglingDialogueAttribution,
  };
}

function sanitizeStitchedChoiceText(finisherText, creativeText, {
  finisherStartedInsideOpenDialogue = false,
  creativeStartedInsideOpenDialogue = false,
} = {}) {
  const left = sanitizeChoiceText(finisherText, {
    startedInsideOpenDialogue: finisherStartedInsideOpenDialogue,
  });
  const right = sanitizeChoiceText(creativeText, {
    startedInsideOpenDialogue: creativeStartedInsideOpenDialogue,
  });
  return concatWithBoundary(left, right);
}

function buildBareSpeakerFallbackFinisher(cursor) {
  const speaker = cursor?.bareSpeakerAtCursor;
  if (!speaker) return '';
  const punct = String(speaker.quotePunct || '');
  if (punct === '?') return ' asked.';
  return ' said.';
}

function finisherCompletesCursor(textSoFar, finisherText) {
  const fin = String(finisherText || '');
  if (!fin.trim()) return false;
  return isCursorComplete(`${String(textSoFar || '')}${fin}`);
}

function stripRoleplayOrFormatLabels(text) {
  const s = String(text || '');
  if (!s) return '';
  // Remove lines like: "[FORMAT]: ..." or "[SYSTEM]: ..." that occasionally leak.
  return s.replace(/^\s*\[[A-Z_\- ]{2,40}\]\s*:\s*/gm, '');
}

function stripLeadingOrphanPunctuation(text) {
  const raw = String(text || '');
  if (!raw) return raw;
  // Remove a small set of leading punctuation that almost always indicates a malformed opener.
  // Keep leading whitespace decisions for later boundary checks.
  const leadingWs = (raw.match(/^\s+/) || [''])[0];
  let t = raw.trimStart();
  t = t.replace(/^(?:[.,;:!?]+(?:\s+[.,;:!?]+)*)\s*/g, '');
  return leadingWs ? `${leadingWs}${t}` : t;
}

function startsWithReopenedQuoteAfterAttribution(text) {
  const raw = String(text || '');
  if (!raw) return false;
  const trimmed = raw.trimStart().replace(/^(?:[,;:!?]+(?:\s+[,;:!?]+)*)\s*/g, '');
  return /^['"“]/.test(trimmed);
}

function closeUnbalancedQuotesAtEnd(text, { startedInsideOpenDialogue = false } = {}) {
  const raw = String(text || '');
  if (!raw) return raw;
  const s = raw.replace(/[\t ]+$/g, '');
  if (!s) return '';

  const asciiQuotes = (s.match(/"/g) || []).length;
  const curlyOpen = (s.match(/“/g) || []).length;
  const curlyClose = (s.match(/”/g) || []).length;

  let out = s;
  if (asciiQuotes % 2 === 1 && !/["”]$/.test(out)) out += '"';
  if (startedInsideOpenDialogue && asciiQuotes % 2 === 0 && !/["\u201d]$/.test(out)) out += '"';
  const curlyDepth = Math.max(0, curlyOpen - curlyClose);
  if (curlyDepth > 0 && !/["”]$/.test(out)) out += '”'.repeat(Math.min(3, curlyDepth));
  return out.replace(/([.!?])\s+(["\u201d])$/g, '$1$2');
}

function cursorAtSentenceBoundary(textSoFar) {
  const left = String(textSoFar || '').replace(/[\s\u200B]+$/g, '');
  if (!left) return true;
  return /[.!?][\)\]\}"'”“’”]*$/.test(left);
}

function needsBoundarySpace(leftText, rightText) {
  const left = String(leftText || '');
  const right = String(rightText || '');
  if (!left || !right) return false;

  const leftCh = left.slice(-1);
  const rightCh = right.charAt(0);
  if (!leftCh || !rightCh) return false;
  if (/\s/.test(leftCh) || /\s/.test(rightCh)) return false;

  const leftIsWord = /[A-Za-z0-9]/.test(leftCh);
  const rightIsWord = /[A-Za-z0-9]/.test(rightCh);
  if (leftIsWord && rightIsWord) return true;
  // Sentence boundary.
  if (/[.!?…]/.test(leftCh) && rightIsWord) return true;

  // Dialogue boundary: period + opening quote should include a space.
  if (/[.!?…]/.test(leftCh) && /["“]/.test(rightCh)) return true;

  // Sentence boundary with a closing quote at the end (e.g., ?" + The -> ?" The).
  if (/["”]/.test(leftCh)) {
    const prev = left.slice(-2, -1);
    if (/[.!?…]/.test(prev) && rightIsWord) return true;
  }
  return false;
}

function concatWithBoundary(leftText, rightText) {
  const left = String(leftText || '');
  const right = String(rightText || '');
  if (!left) return right;
  if (!right) return left;
  // Quick heuristic: if left ends with a preposition followed by a period
  // (likely produced by finisher) and the right starts with a lowercase word,
  // remove the period to avoid producing ". word" artifacts.
  const preps = ['to', 'into', 'onto', 'for', 'about', 'over', 'under', 'toward', 'towards', 'through'];
  const m = left.match(new RegExp(`\\b(${preps.join('|')})\\.["”']?$`, 'i'));
  if (m) {
    const rightFirst = (right.trimStart().match(/^[a-z]/) || [])[0];
    if (rightFirst) {
      const leftStripped = left.replace(/\.(["”']?)$/, '$1');
      return needsBoundarySpace(leftStripped, right) ? `${leftStripped} ${right}` : `${leftStripped}${right}`;
    }
  }
  return needsBoundarySpace(left, right) ? `${left} ${right}` : `${left}${right}`;
}

function ensureSentenceStartCapitalization(leftText, rightText) {
  const leftRaw = String(leftText || '');
  const rightRaw = String(rightText || '');
  if (!leftRaw || !rightRaw) return rightRaw;

  const leftForTest = String(leftRaw)
    .replace(/[\u200B\u200C\u200D]/g, '')
    .replace(/\s+$/g, '')
    .replace(/[\)\]\}\>\"“”]+$/g, '');

  const leftQuoteState = quoteBalanceDepth(leftForTest, 0);
  if (!/[.!?…]$/.test(leftForTest)) return rightRaw;

  if (/\b(?:mr|mrs|ms|dr|st|jr|sr|vs|etc)\.$/i.test(leftForTest) || /\b(?:e\.g|i\.e)\.$/i.test(leftForTest)) {
    return rightRaw;
  }

  if (leftQuoteState.ok && leftQuoteState.depth > 0 && !/^(\s*[A-Za-z(\[{<])/.test(rightRaw)) {
    return rightRaw;
  }

  const m = rightRaw.match(/^(\s*["“(\[{<]*\s*)([a-z])([\s\S]*)$/);
  if (!m) return rightRaw;
  return `${m[1]}${String(m[2] || '').toUpperCase()}${m[3]}`;
}

function normalizeForWordCompare(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text) {
  const m = normalizeForWordCompare(text).match(/[a-z0-9']+/g);
  return m ? m : [];
}

const CHOICE_SIMILARITY_STOPWORDS = new Set([
  'a', 'an', 'the',
  'and', 'or', 'but', 'so', 'yet',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'as', 'if',
  'is', 'was', 'were', 'be', 'been', 'being',
  'it', 'he', 'she', 'they', 'we', 'you', 'i',
  'his', 'her', 'their', 'our', 'your', 'its',
  'that', 'this', 'these', 'those',
  'have', 'has', 'had',
]);

const CHOICE_FINISHER_LEAD_WEAK_WORDS = new Set([
  'can', 'could', 'will', 'would', 'should', 'shall', 'may', 'might', 'must',
  'just', 'only', 'still', 'even', 'then', 'back', 'here', 'there', 'really',
]);

function prefixMatchRatio(aWords, bWords, k = 8) {
  const a = Array.isArray(aWords) ? aWords : [];
  const b = Array.isArray(bWords) ? bWords : [];
  const kk = Math.max(1, Math.min(32, Math.floor(Number(k) || 8)));
  let matches = 0;
  for (let i = 0; i < kk; i++) {
    const aw = a[i];
    const bw = b[i];
    if (!aw || !bw) break;
    if (aw !== bw) break;
    matches += 1;
  }
  return matches / kk;
}

function jaccardSimilarityFromWordArrays(aWords, bWords) {
  const aArr = Array.isArray(aWords) ? aWords : [];
  const bArr = Array.isArray(bWords) ? bWords : [];
  if (aArr.length === 0 || bArr.length === 0) return 0;
  const a = new Set(aArr);
  const b = new Set(bArr);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const w of a) {
    if (b.has(w)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function filteredSimilarityWords(text) {
  const toks = words(text);
  const out = [];
  for (const w of toks) {
    const t = String(w || '').toLowerCase();
    if (!t) continue;
    if (t.length < 4) continue;
    if (CHOICE_SIMILARITY_STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

function similarityScore(aText, bText) {
  const a = String(aText || '');
  const b = String(bText || '');
  const aNorm = normalizeForWordCompare(a);
  const bNorm = normalizeForWordCompare(b);
  if (aNorm && bNorm && aNorm === bNorm) return 1;

  const aPrefix = words(a).slice(0, 8);
  const bPrefix = words(b).slice(0, 8);
  const prefix = prefixMatchRatio(aPrefix, bPrefix, 8);

  const aFilt = filteredSimilarityWords(a);
  const bFilt = filteredSimilarityWords(b);
  const j = jaccardSimilarityFromWordArrays(aFilt, bFilt);

  return Math.max(prefix, j);
}

function maxSimilarityToPriors(candidateText, priorTexts) {
  const priors = Array.isArray(priorTexts) ? priorTexts : [];
  if (!priors.length) return 0;
  let max = 0;
  for (const p of priors) {
    const s = similarityScore(candidateText, p);
    if (s > max) max = s;
    if (max >= 0.999) return 1;
  }
  return max;
}

function shortFinisherCoreWords(text, { maxSkip = 5, maxTake = 6 } = {}) {
  const toks = words(text);
  if (toks.length === 0) return [];

  let idx = 0;
  while (idx < toks.length && idx < maxSkip) {
    const token = String(toks[idx] || '').toLowerCase();
    if (!token) {
      idx += 1;
      continue;
    }
    const isWeak =
      token.length < 4 ||
      CHOICE_SIMILARITY_STOPWORDS.has(token) ||
      CHOICE_FINISHER_LEAD_WEAK_WORDS.has(token);
    if (!isWeak) break;
    idx += 1;
  }

  return toks.slice(idx, idx + Math.max(2, maxTake));
}

function shortFinisherCoreSimilarity(aText, bText) {
  const aCore = shortFinisherCoreWords(aText);
  const bCore = shortFinisherCoreWords(bText);
  if (aCore.length < 2 || bCore.length < 2) return 0;

  const limit = Math.min(4, aCore.length, bCore.length);
  let matches = 0;
  for (let i = 0; i < limit; i++) {
    if (aCore[i] !== bCore[i]) break;
    matches += 1;
  }
  if (matches < 2) return 0;
  return matches / limit;
}

function maxShortFinisherCoreSimilarity(candidateText, priorTexts) {
  const priors = Array.isArray(priorTexts) ? priorTexts : [];
  if (!priors.length) return 0;
  let max = 0;
  for (const prior of priors) {
    const score = shortFinisherCoreSimilarity(candidateText, prior);
    if (score > max) max = score;
    if (max >= 0.999) return 1;
  }
  return max;
}

function startsWithImproperNewSentenceForMidSentenceCursor(candidateText, { textSoFar, ctx } = {}) {
  const left = String(textSoFar || '').replace(/[\s\u200B]+$/g, '');
  if (!left) return false;
  // Only apply when the cursor is clearly mid-sentence.
  if (/[.!?]["”']?$/.test(left)) return false;

  const lastCh = left.slice(-1);
  const right = String(candidateText || '').trimStart();
  if (!right) return false;

  // Most common bad case: cursor ends with comma/word and model starts a fresh capitalized sentence.
  const m = right.match(/^([A-Za-z][A-Za-z'’\-]{0,40})/);
  const firstWord = m ? m[1] : '';
  if (!firstWord) return false;

  const startsUpper = /^[A-Z]/.test(firstWord);
  if (!startsUpper) return false;

  // Allow "I".
  if (firstWord === 'I') return false;

  // Allow known character names (e.g., "Aiden").
  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const names = chars
    .map((c) => String(c?.name || '').trim())
    .filter(Boolean)
    .map((n) => n.toLowerCase());
  if (names.includes(firstWord.toLowerCase())) return false;

  // Only enforce strongly when the left side ends in a comma or a word character.
  if (lastCh === ',' || /[A-Za-z0-9]$/.test(lastCh)) return true;

  return false;
}

function stableHash32(input) {
  const s = String(input || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function tailWindow(text, maxChars = 6000) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  return s.slice(s.length - maxChars);
}

function quoteBalanceDepth(text, initialDepth = 0) {
  const s = String(text || '');
  let depth = Number(initialDepth) || 0;
  let ok = true;
  const attributionVerbPattern = String.raw`(?:said|asked|answered|replied|murmured|muttered|whispered|breathed|added|called|snapped|shot|growled|groaned|grunted|gasped|moaned|hissed|laughed|joked|teased|sighed|admitted|conceded|warned|promised|told|offered|demanded|ordered|insisted|pressed|urged|rasped|croaked|retorted|finished|chirped)`;
  const looksLikeOrphanClosingAsciiQuote = (idx) => {
    const prev = s[idx - 1] || '';
    if (!/[,?!.]/.test(prev)) return false;
    const after = s.slice(idx + 1, idx + 90);
    return new RegExp(
      String.raw`^\s*(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\s+(?:(?:[a-z]+ly)\s+){0,2}${attributionVerbPattern}\b`,
      'i'
    ).test(after);
  };

  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (ch === '“') {
      depth += 1;
      continue;
    }
    if (ch === '”') {
      if (depth > 0) depth -= 1;
      else ok = false;
      continue;
    }
    if (ch === '"') {
      if (depth === 0 && looksLikeOrphanClosingAsciiQuote(idx)) {
        continue;
      }
      depth = depth ? depth - 1 : depth + 1;
      continue;
    }
  }
  return { ok, depth };
}

function detectInsideDialogueAtCursor(text) {
  const q = quoteBalanceDepth(text, 0);
  return q.depth > 0;
}

function endsWithDanglingDialogueCommaQuote(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  if (!/[,，](?:"|”|’|')\s*$/.test(s)) return false;
  const q = quoteBalanceDepth(s, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function endsWithDanglingDialogueDashQuote(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  if (!/[—–-](?:"|”|’|')\s*$/.test(s)) return false;
  const q = quoteBalanceDepth(s, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function endsWithRealSentenceTerminator(text) {
  const s = String(text || '').trim();
  return /(?:[.!?…]["”']?|["”'][.!?…])\s*$/.test(s);
}

const ELLIPSIS_TAIL_STOPWORDS = new Set([
  'and', 'but', 'or', 'so',
  'because', 'if', 'when', 'while', 'though',
  'to', 'of', 'for', 'with', 'without', 'from', 'into',
  'the', 'a', 'an',
  'my', 'your', 'his', 'her', 'their', 'our', 'its',
  'not', 'just',
]);

function ellipsisTailSeemsIncomplete(text) {
  const raw = String(text || '')
    .replace(/[\u200B\u200C\u200D]/g, '')
    .trimEnd();
  if (!raw) return false;

  const m = raw.match(/(\.{3,}|…)(["”']?)\s*$/);
  if (!m) return false;

  const closingQuote = String(m[2] || '');
  if (closingQuote) return false;

  const idx = typeof m.index === 'number' ? m.index : Math.max(0, raw.length - String(m[0] || '').length);
  const before = raw.slice(0, idx).trimEnd();
  if (!before) return true;

  const tail = before.length > 180 ? before.slice(before.length - 180) : before;
  const ws = words(tail);
  if (ws.length === 0) return true;

  const last = ws[ws.length - 1];
  const last2 = ws.slice(-2).join(' ');

  if (ws.length < 4) return true;
  if (last2 === 'not just') return true;
  if (ELLIPSIS_TAIL_STOPWORDS.has(last)) return true;

  return false;
}

const SUSPICIOUS_OPEN_DIALOGUE_FRAGMENT_WORDS = new Set([
  'i', "i'm", "i've", "i'd", "i'll",
  'just', 'but', 'and', 'so', 'well', 'no', 'yes', 'yeah', 'wait', 'look', 'listen',
  'okay', 'ok', 'maybe', 'really', 'please', 'uh', 'um', 'huh', 'fine', 'sure',
]);

function endsWithSuspiciousOpenDialogueFragment(text, { startedInsideOpenDialogue = false } = {}) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;

  const q = quoteBalanceDepth(s, startedInsideOpenDialogue ? 1 : 0);
  if (!q.ok || q.depth <= 0) return false;

  const lastAscii = s.lastIndexOf('"');
  const lastCurly = s.lastIndexOf('“');
  const openIdx = Math.max(lastAscii, lastCurly);
  if (openIdx < 0) return false;

  const tail = s.slice(openIdx + 1).trim();
  if (!tail) return false;
  if (!/[.!?…]$/.test(tail)) return false;

  const inner = tail.replace(/[.!?…]+$/g, '').trim();
  const tailWords = words(inner);
  if (tailWords.length === 0 || tailWords.length > 2) return false;

  return tailWords.some((w) => SUSPICIOUS_OPEN_DIALOGUE_FRAGMENT_WORDS.has(String(w || '').toLowerCase()));
}

function knownCharacterNamesFromCtx(ctx) {
  const out = [];
  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  for (const c of chars) {
    const n = String(c?.name || '').trim();
    if (n) out.push(n);
  }
  const flat = Array.isArray(ctx?.characterNames) ? ctx.characterNames : [];
  for (const n of flat) {
    const s = String(n || '').trim();
    if (s) out.push(s);
  }
  return Array.from(new Set(out));
}

function extractBareSpeakerAtCursor(textSoFar, ctx) {
  const s = String(textSoFar || '').trimEnd();
  if (!s) return null;

  const names = knownCharacterNamesFromCtx(ctx);
  const m = s.match(/\b([A-Za-z][A-Za-z'’\-]{0,40})\s*$/);
  if (!m) return null;
  const lastWord = String(m[1] || '');
  if (!lastWord) return null;

  let speakerName = '';
  let isPronoun = false;
  for (const n of names) {
    if (String(n).toLowerCase() === lastWord.toLowerCase()) {
      speakerName = String(n);
      break;
    }
  }

  if (!speakerName) {
    const pronouns = new Set(['he', 'she', 'they', 'we', 'i', 'you']);
    if (pronouns.has(lastWord.toLowerCase())) {
      speakerName = lastWord;
      isPronoun = true;
    }
  }

  if (!speakerName && /^[A-Z]/.test(lastWord)) {
    speakerName = lastWord;
  }
  if (!speakerName) return null;

  const beforeName = s.slice(0, Math.max(0, (m.index ?? 0))).replace(/\s+$/g, '');
  const lastCh = beforeName.slice(-1);
  const isCloseQuote = lastCh === '"' || lastCh === '\'' || lastCh === '”' || lastCh === '’';
  if (!isCloseQuote) return null;

  const punct = beforeName.slice(-2, -1);
  const quotePunct = punct === '?' || punct === '!' || punct === '.' ? punct : '';
  return { speakerName, quotePunct, isPronoun };
}

function isCursorComplete(text) {
  if (endsWithSceneBreakMarker(text)) return true;
  if (!endsWithRealSentenceTerminator(text)) return false;
  if (ellipsisTailSeemsIncomplete(text)) return false;
  const q = quoteBalanceDepth(text, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function endsWithSceneBreakMarker(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  const lastLine = (s.split(/\n/).reverse().find((line) => String(line || '').trim()) || '').trim();
  return /^(?:\*{3,}|-{3,})$/.test(lastLine);
}

function buildChoiceCursorContext(text, ctx = null) {
  const left = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!left) {
    return {
      text: left,
      startedInsideOpenDialogue: false,
      danglingDialogueAttribution: false,
      resumingDialogueAfterAttribution: false,
      insideDialogue: false,
      isMidWord: false,
      isComplete: true,
      state: CURSOR_STATES.COMPLETE,
    };
  }

  const startedInsideOpenDialogue = detectInsideDialogueAtCursor(left);
  const bareSpeakerAtCursor = extractBareSpeakerAtCursor(left, ctx);
  const danglingDialogueAttribution =
    endsWithDanglingDialogueCommaQuote(left) || endsWithDanglingDialogueDashQuote(left);
  const resumingDialogueAfterAttribution = endsWithDialogueAttributionLeadIn(left);
  const insideDialogue = startedInsideOpenDialogue || danglingDialogueAttribution;
  const cursorCharsIndicateMidWord =
    /[A-Za-z0-9]/.test(String(ctx?.cursorPrevChar || '')) && /[A-Za-z0-9]/.test(String(ctx?.cursorNextChar || ''));
  const isMidWord = ctx?.isMidWord === true || cursorCharsIndicateMidWord;
  const isComplete = isCursorComplete(left);
  const state = resolveCursorState({
    isComplete,
    isMidWord,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
    insideDialogue,
  });

  return {
    text: left,
    startedInsideOpenDialogue,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
    insideDialogue,
    isMidWord,
    isComplete,
    state,
  };
}

function validateNoMarkdownOrRoleplay(text) {
  const s = String(text || '');
  if (!s.trim()) return { ok: false, reason: 'EMPTY' };
  if (/```|~~~/m.test(s)) return { ok: false, reason: 'MARKDOWN_FENCE' };
  if (/^\s{0,3}#{1,6}\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_HEADING' };
  if (/^\s{0,3}(?:[-*+•]|\d+\.)\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_LIST' };
  if (/^\s{0,3}>\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_BLOCKQUOTE' };
  if (/\[[^\]]+\]\([^\)]+\)/.test(s)) return { ok: false, reason: 'MARKDOWN_LINK' };
  if (/`{1,3}[^`]+`{1,3}/.test(s)) return { ok: false, reason: 'MARKDOWN_CODE' };
  if (/[*_]{1,3}[^\n]+[*_]{1,3}/.test(s)) return { ok: false, reason: 'MARKDOWN_MARKERS' };
  if (/^\s*\[[A-Z_ -]+\]\s*:/m.test(s)) return { ok: false, reason: 'LABELS' };
  return { ok: true, reason: null };
}

function validateEndsCleanly(text, { startedInsideOpenDialogue } = {}) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, reason: 'EMPTY' };
  if (!endsWithRealSentenceTerminator(s)) return { ok: false, reason: 'NO_TERMINATOR' };
  const q = quoteBalanceDepth(s, startedInsideOpenDialogue ? 1 : 0);
  if (!q.ok) return { ok: false, reason: 'QUOTE_MALFORMED' };
  if (q.depth !== 0 && endsWithSuspiciousOpenDialogueFragment(s, { startedInsideOpenDialogue })) {
    return { ok: false, reason: 'DIALOGUE_CUTOFF' };
  }
  if (q.depth !== 0) return { ok: false, reason: 'QUOTE_LEFT_OPEN' };
  if (/[—,]\s*$/.test(s)) return { ok: false, reason: 'DANGLING_PUNCT' };
  return { ok: true, reason: null };
}

function startsByRepeatingRecentTailWords(candidateText, priorText, { minWords = 4, maxWords = 7 } = {}) {
  const candWords = words(candidateText);
  const priorWords = words(priorText);
  if (candWords.length < minWords || priorWords.length < minWords) return false;

  const upper = Math.max(minWords, Math.min(maxWords, candWords.length, priorWords.length));
  for (let count = upper; count >= minWords; count -= 1) {
    const candPrefix = candWords.slice(0, count);
    const priorTail = priorWords.slice(-count);
    let matches = true;
    for (let i = 0; i < count; i += 1) {
      if (candPrefix[i] !== priorTail[i]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }

  return false;
}

function startsWithOrphanPunctuation(text, { allowDialogueContinuation = false } = {}) {
  const s = String(text || '').trimStart();
  if (!s) return false;

  // A leading period/comma/etc almost always indicates the model tried to
  // "continue" a sentence that does not exist in the choice text.
  // Retry instead of post-processing.
  if (/^[.]/.test(s)) return true;

  if (allowDialogueContinuation) {
    // In dialogue, leading punctuation like em-dash or ellipsis can be legitimate.
    return false;
  }

  // Outside dialogue, these are almost always malformed openers.
  if (/^[,;:]/.test(s)) return true;
  if (/^[?\!]/.test(s)) return true;
  return false;
}

function looksLikeNarrativeCommaContinuation(textSoFar, candidateText) {
  const left = String(textSoFar || '').trimEnd();
  const cand = String(candidateText || '').trimStart();
  if (!left || !cand || !/^,/.test(cand)) return false;
  if (/[.!?…]["”']?$/.test(left)) return false;

  const afterComma = cand.replace(/^,\s*/, '');
  if (!afterComma) return false;
  if (/^["“]/.test(afterComma)) return false;

  if (/^[a-z][a-z'’-]{2,}ing\b/.test(afterComma)) return true;
  if (/^(?:his|her|their|its|the|a|an)\b/i.test(afterComma)) return true;
  if (/^(?:as|while|with|without|before|after|when)\b/i.test(afterComma)) return true;

  return false;
}

function startsWithLowercaseFragment(text) {
  const s = String(text || '').trimStart();
  if (!s) return false;
  return /^[a-z]/.test(s);
}

function repairLowercaseChoiceStart(text, ctx = {}) {
  const raw = String(text || '');
  const leading = raw.match(/^\s*/)?.[0] || '';
  const s = raw.slice(leading.length);
  const m = s.match(/^([a-z][A-Za-z'\u2019\-]{0,40})(.*)$/s);
  if (!m) return '';

  const first = String(m[1] || '');
  const rest = String(m[2] || '');
  const lower = first.toLowerCase();
  const safeSentenceStarters = new Set([
    'the', 'a', 'an',
    'he', 'she', 'they', 'we', 'you', 'i',
    'his', 'her', 'their', 'its', 'our', 'your',
    'this', 'that', 'these', 'those',
    'there', 'then', 'now',
    'inside', 'outside', 'nearby', 'across', 'behind', 'beneath', 'beside',
    'after', 'before', 'when', 'while', 'as', 'if', 'because', 'though', 'although',
  ]);
  const characterNames = (Array.isArray(ctx?.characters) ? ctx.characters : [])
    .map((c) => String(c?.name || '').trim().toLowerCase())
    .filter(Boolean);

  if (!safeSentenceStarters.has(lower) && !characterNames.includes(lower)) return '';
  return `${leading}${first.charAt(0).toUpperCase()}${first.slice(1)}${rest}`;
}

function looksLikeChoicePromptLeak(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (/\bTEXT\s+SO\s+FAR\b/i.test(s)) return true;
  if (/LAST\s+COMPLETE\s+PARAGRAPH|CURRENT\s+PARAGRAPH\s*\(cursor\s+anchored\)/i.test(s)) return true;
  if (/^\s*(?:FORMAT|PACING|CHAPTER\s+OPENING|OPENING\s+PHASE|BASELINE\s+PROSE|DIALOGUE\s+ANCHOR|RETRY|INTENT)\b\s*[:\-]/im.test(s)) return true;
  if (/^\s*Hard\s+length\s+rule\b\s*[:\-]/im.test(s)) return true;
  return false;
}

function hasMalformedDialogueSpacing(text) {
  const s = String(text || '');
  if (!s) return false;
  // Broken joins like: dead,"he added / "Hello."Jules nodded
  if (/[,;:.!?]["\u201d']?[A-Za-z]/.test(s)) return true;
  if (/["\u201d'][A-Za-z]/.test(s)) return true;
  return false;
}

function hasMalformedDialogueQuoteSpacing(text) {
  const s = String(text || '');
  if (!s) return false;
  // Broken joins like: dead,"he added / "Hello."Jules nodded.
  if (/[,;:.!?]["'\u201d][A-Za-z]/.test(s)) return true;
  // Missing opening quote at candidate start: Me," Jules said...
  if (/^\s*[A-Za-z0-9'\u2019-]+(?:\s+[A-Za-z0-9'\u2019-]+){0,10}\s*[,?!.]\s*["\u201d']\s*(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z]/.test(s)) return true;
  return false;
}

function buildBestEffortChoiceText(text, { ctx = {}, startedInsideOpenDialogue = false, stripOrphanPunctuation = true } = {}) {
  let s = String(text || '');
  if (!s.trim()) return '';

  s = stripRoleplayOrFormatLabels(stripMarkdownArtifacts(s));
  s = sanitizeChoiceText(s, { startedInsideOpenDialogue });
  if (stripOrphanPunctuation) s = stripLeadingOrphanPunctuation(s);

  if (!s.trim()) return '';
  if (looksLikeChoicePromptLeak(s)) return '';
  if (hasMalformedDialogueQuoteSpacing(s)) return '';

  if (startsWithLowercaseFragment(s)) {
    s = repairLowercaseChoiceStart(s, ctx) || s;
  }

  if (!endsWithRealSentenceTerminator(s)) {
    s = String(s || '').replace(/[\s,;:\u2013\u2014-]+$/g, '').trimEnd();
    if (s && !endsWithRealSentenceTerminator(s)) s += '.';
  }

  try {
    const v = validateEndsCleanly(s, { startedInsideOpenDialogue });
    if (v.ok) return hasMalformedDialogueQuoteSpacing(s) ? '' : s;
    if (v.reason === 'QUOTE_LEFT_OPEN') {
      const closed = closeUnbalancedQuotesAtEnd(s, { startedInsideOpenDialogue });
      const v2 = validateEndsCleanly(closed, { startedInsideOpenDialogue });
      if (v2.ok) return hasMalformedDialogueQuoteSpacing(closed) ? '' : closed;
    }
  } catch {}

  return hasMalformedDialogueQuoteSpacing(s) ? '' : s.trim();
}

const SOFT_SENTENCE_ABBREVIATIONS = new Set([
  // Common honorifics/titles
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'mt',
  'capt',
  'cpt',
  'lt',
  'sgt',
  'gen',
  'col',
  'maj',
  'rev',
  'fr',

  // Common mid-sentence abbreviations
  'vs',
  'etc',
  'no',
]);

function isLikelyAbbreviationSentenceBreak(text, punctStart, punctEnd) {
  const s = String(text || '');
  if (punctStart < 0 || punctEnd <= punctStart) return false;

  const after = s.slice(punctEnd);
  const nextNonSpace = after.match(/\S/);
  if (!nextNonSpace) return false;
  const nextCh = after.charAt(nextNonSpace.index);
  if (!/[A-Za-z]/.test(nextCh)) return false;

  const before = s.slice(Math.max(0, punctStart - 18), punctStart);
  const beforeTrim = before.replace(/[\s\u200B\u200C\u200D]+$/g, '');
  if (/[A-Za-z](?:\.[A-Za-z])+$/i.test(beforeTrim)) return true;

  const wMatch = beforeTrim.match(/([A-Za-z]{1,8})$/);
  const w = wMatch ? wMatch[1] : '';
  const wLower = w.toLowerCase();
  if (wLower && SOFT_SENTENCE_ABBREVIATIONS.has(wLower)) return true;

  if (w.length === 1 && /[A-Za-z]/.test(w)) {
    const idx = beforeTrim.length - 1;
    const chBefore = idx > 0 ? beforeTrim.charAt(idx - 1) : '';
    if (!chBefore || /\s|[\(\[\{<"“'‘]/.test(chBefore)) {
      if (/[A-Z]/.test(nextCh)) return true;
    }
  }

  return false;
}

function isLikelyEllipsisPause(text, punctStart, punctEnd, corePunct) {
  const s = String(text || '');
  if (!s) return false;
  if (punctStart < 0 || punctEnd <= punctStart) return false;

  const core = String(corePunct || '');
  const isEllipsis = core === '…' || /\.{3,}$/.test(core);
  if (!isEllipsis) return false;

  const after = s.slice(punctEnd);
  const nextNonSpace = after.match(/\S/);
  if (!nextNonSpace) return false;
  const nextCh = after.charAt(nextNonSpace.index);

  if (/[a-z]/.test(nextCh)) return true;
  if (nextCh === '—' || nextCh === '–') return true;

  if (nextCh === '"' || nextCh === '“' || nextCh === "'" || nextCh === '‘') {
    const rest = after.slice(nextNonSpace.index + 1);
    const n2 = rest.match(/\S/);
    if (!n2) return false;
    const ch2 = rest.charAt(n2.index);
    if (/[a-z]/.test(ch2)) return true;
  }

  return false;
}

function countSentencesSoft(text, maxScanChars = 2000) {
  const s = String(text || '').slice(0, maxScanChars);
  const re = /[.!?…]+["”']?(?=\s|$)/g;
  let count = 0;
  let m;
  while ((m = re.exec(s))) {
    const matchText = String(m[0] || '');
    const core = matchText.replace(/["”']$/g, '');
    if (core === '.' && isLikelyAbbreviationSentenceBreak(s, m.index, re.lastIndex)) continue;
    if (isLikelyEllipsisPause(s, m.index, re.lastIndex, core)) continue;
    count += 1;
  }
  return count;
}

function hasMinimumChoiceSentences(text, minSentences = 2) {
  const s = String(text || '').trim();
  if (!s) return false;
  return countSentencesSoft(s, 2200) >= Math.max(1, minSentences);
}

function firstSentence(text, maxChars = 420) {
  const s = String(text || '').trim();
  if (!s) return '';
  const cut = s.slice(0, Math.max(1, maxChars));
  const m = cut.match(/[.!?]["”']?\s/);
  if (!m) return cut;
  const idx = cut.indexOf(m[0]);
  return idx >= 0 ? cut.slice(0, idx + 1) : cut;
}

function lastSentence(text, maxScanChars = 800) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const tail = s.length > maxScanChars ? s.slice(s.length - maxScanChars) : s;
  // Find the start of the last sentence without using lookbehind.
  const re = /[.!?]["”']?\s+/g;
  let start = 0;
  let m;
  while ((m = re.exec(tail))) start = m.index + m[0].length;
  const out = tail.slice(start).trim();
  return out || tail.trim();
}

function firstSentenceAppearsInRecentTail(candidateText, realTail, { windowChars = 2600 } = {}) {
  const candFirst = firstSentence(candidateText, 520);
  const candNorm = normalizeForWordCompare(candFirst);
  // Avoid over-filtering on short or generic first sentences.
  if (!candNorm || candNorm.length < 55) return false;

  const recent = tailWindow(realTail, windowChars);
  const recentNorm = normalizeForWordCompare(recent);
  if (!recentNorm) return false;

  // Substring match on normalized text catches near-verbatim repeats without changing output.
  return recentNorm.includes(candNorm);
}

function hasRecentLongDialogueEcho(candidateText, realTail, { windowChars = 3200 } = {}) {
  const candidate = String(candidateText || '');
  if (!candidate.trim()) return false;

  const quoteMatches = [
    ...candidate.matchAll(/"([^"]{16,240})"/g),
    ...candidate.matchAll(/“([^”]{16,240})”/g),
  ];
  if (quoteMatches.length === 0) return false;

  const recentNorm = normalizeForWordCompare(tailWindow(realTail, windowChars));
  if (!recentNorm) return false;

  for (const m of quoteMatches) {
    const quoted = String(m?.[1] || '').trim();
    const quoteWords = words(quoted);

    // Keep this narrow. Short callbacks/reassurances can be intentional; long
    // repeated dialogue is usually the model echoing the emotional tail beat.
    if (quoteWords.length < 7 && quoted.length < 44) continue;

    const quoteNorm = normalizeForWordCompare(quoted);
    if (!quoteNorm || quoteNorm.length < 36) continue;
    if (recentNorm.includes(quoteNorm)) return true;
  }

  return false;
}

function hasRecentInteriorTailEcho(candidateText, realTail, { windowChars = 5200, minWords = 12 } = {}) {
  const candidateWords = words(candidateText);
  if (candidateWords.length < minWords + 4) return false;

  const recentNorm = ` ${normalizeForWordCompare(tailWindow(realTail, windowChars))} `;
  if (!recentNorm.trim()) return false;

  for (let i = 0; i + minWords <= candidateWords.length; i++) {
    const phraseWords = candidateWords.slice(i, i + minWords);
    const significant = phraseWords.filter((w) => {
      const token = String(w || '').toLowerCase();
      return token.length >= 4 && !CHOICE_SIMILARITY_STOPWORDS.has(token);
    });
    if (significant.length < 5) continue;

    const phrase = phraseWords.join(' ').trim();
    if (phrase.length < 58) continue;
    if (recentNorm.includes(` ${phrase} `)) return true;
  }

  return false;
}

// ngramOverlapFractionLocal is provided by lib/generate/textUtils.js

function startsWithRecentTailPhrase(candidateText, priorText, { windowChars = 2600, minWords = 4, maxWords = 8 } = {}) {
  const candidateWords = words(candidateText);
  if (candidateWords.length < minWords) return false;

  const recent = tailWindow(priorText, windowChars);
  const recentNorm = normalizeForWordCompare(recent);
  if (!recentNorm) return false;

  const upper = Math.max(minWords, Math.min(maxWords, candidateWords.length));
  for (let count = upper; count >= minWords; count -= 1) {
    const phraseWords = candidateWords.slice(0, count);
    const significant = phraseWords.filter((w) => {
      const token = String(w || '').toLowerCase();
      return token.length >= 4 && !CHOICE_SIMILARITY_STOPWORDS.has(token);
    });
    const phrase = phraseWords.join(' ').trim();
    if (!phrase) continue;
    if (phrase.length < 18 && significant.length < 2) continue;
    if (recentNorm.includes(phrase)) return true;
  }

  return false;
}

const DETACHED_OPENER_PATTERNS = [
  /^(?:he|she|they|we|i|you|[A-Z][A-Za-z'’\-]{1,40})\s+had\s+no\s+idea\b/i,
  /^(?:he|she|they|we|i|you|[A-Z][A-Za-z'’\-]{1,40})\s+needed\b/i,
  /^(?:he|she|they|we|i|you|[A-Z][A-Za-z'’\-]{1,40})\s+(?:didn't|did not|couldn't|could not)\s+(?:know|understand|handle|reconcile)\b/i,
  /^(?:he|she|they|we|i|you|[A-Z][A-Za-z'’\-]{1,40})\s+(?:wanted|forced\s+himself|forced\s+herself|forced\s+themselves|tried)\s+to\b/i,
  /^(?:the\s+)?(?:image|mental\s+picture|unwanted\s+image)\s+(?:wouldn't|would\s+not|didn't|did\s+not|couldn't|could\s+not|clung|persisted|lingered|stayed)\b/i,
];

function significantTailWords(text, { limit = 10 } = {}) {
  const toks = words(text);
  const out = [];
  for (const token of toks) {
    const t = String(token || '').toLowerCase();
    if (!t) continue;
    if (t.length < 4) continue;
    if (CHOICE_SIMILARITY_STOPWORDS.has(t)) continue;
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

function firstSentenceFeelsDetachedFromTail(candidateText, priorText, ctx) {
  const candFirst = firstSentence(candidateText, 320);
  if (!candFirst) return false;

  const trimmed = candFirst.trim();
  if (!trimmed) return false;

  let matchesDetachedPattern = false;
  for (const re of DETACHED_OPENER_PATTERNS) {
    if (re.test(trimmed)) {
      matchesDetachedPattern = true;
      break;
    }
  }
  if (!matchesDetachedPattern) return false;

  const recentTailSentence = lastSentence(priorText, 500);
  const tailWords = new Set(significantTailWords(recentTailSentence, { limit: 12 }));
  if (tailWords.size === 0) return false;

  const candWords = significantTailWords(trimmed, { limit: 12 });
  const overlap = candWords.filter((w) => tailWords.has(w));
  if (overlap.length > 0) return false;

  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const names = chars
    .map((c) => String(c?.name || '').trim())
    .filter(Boolean);
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(trimmed) && new RegExp(`\\b${escaped}\\b`, 'i').test(recentTailSentence)) {
      return false;
    }
  }

  return true;
}

function chapterOpeningHasSettingAnchor(text, ctx) {
  const s1 = firstSentence(text, 420).toLowerCase();
  if (!s1) return false;

  // Prefer matching location words when available.
  const loc = String(ctx?.location || '').toLowerCase();
  const locWords = (loc.match(/[a-z0-9']+/g) || []).filter((w) => w.length >= 4);
  if (locWords.length > 0 && locWords.some((w) => s1.includes(w))) return true;

  // General sensory/environment anchors.
  const anchors = [
    // Bias toward non-visual grounding cues.
    'temperature', 'cold', 'warm', 'heat', 'chill', 'damp', 'clammy',
    'sound', 'noise', 'hum', 'buzz', 'echo', 'footsteps', 'step', 'drip', 'rattle',
    'smell', 'scent', 'odor', 'smoke',
    'texture', 'rough', 'smooth', 'grit', 'dust', 'sticky', 'slick',
    'pressure', 'weight', 'tight', 'stiff',

    // If you want visual grounding, prefer concrete objects over abstractions.
    'desk', 'glass', 'carpet', 'tile', 'chair', 'metal', 'table', 'mug', 'keyboard',
    'handle', 'lock', 'stairs', 'railing',
  ];
  return anchors.some((a) => s1.includes(a));
}

function startsWithKnownCharacterName(text, ctx) {
  const s = String(text || '').trimStart();
  if (!s) return false;
  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  for (const c of chars) {
    const name = String(c?.name || '').trim();
    if (!name) continue;
    const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}(?:\b|['’])`, 'i');
    if (re.test(s)) return true;
  }
  return false;
}

function leadingWordsKey(text, n = 10) {
  return words(text).slice(0, Math.max(1, n)).join(' ');
}

function openerCues(text, ctx) {
  const raw = String(text || '').trimStart();
  if (!raw) return { firstWord: '', startsWithQuote: false, hasSimile: false, hasAsIf: false, isQuestion: false, startsWithArticle: false, startsWithPronoun: false, startsWithPreposition: false, startsWithFrontedClause: false, startsWithAdverb: false, startsWithName: false, startsWithConjunction: false };

  const startsWithQuote = /^["“”']/.test(raw);
  const noQuote = raw.replace(/^["“”']+\s*/, '');
  const m = noQuote.match(/^([A-Za-z][A-Za-z'’\-]{0,40})/);
  const firstWord = m ? String(m[1] || '') : '';
  const w = firstWord.toLowerCase();

  const hasSimile = /\blike\s+a\b/i.test(raw);
  const hasAsIf = /\bas\s+if\b|\bas\s+though\b/i.test(raw);
  const isQuestion = /\?\s*$/.test(firstSentence(raw, 520));

  const startsWithArticle = w === 'the' || w === 'a' || w === 'an';
  const startsWithPronoun = ['he', 'she', 'they', 'we', 'you', 'i', 'his', 'her', 'their', 'our', 'your'].includes(w);
  const startsWithConjunction = ['but', 'and', 'so', 'or', 'yet'].includes(w);
  const startsWithPreposition = ['in', 'on', 'at', 'into', 'from', 'over', 'under', 'after', 'before', 'within', 'beneath', 'beside', 'around'].includes(w);
  const startsWithFrontedClause = ['as', 'when', 'while', 'because', 'though', 'although', 'once', 'until'].includes(w);
  const startsWithAdverb = /ly$/.test(w) || ['oddly', 'strangely', 'briefly', 'quietly', 'suddenly'].includes(w);

  const names = (Array.isArray(ctx?.characters) ? ctx.characters : [])
    .map((c) => String(c?.name || '').trim())
    .filter(Boolean)
    .map((n) => n.toLowerCase());
  const startsWithName = !!w && names.includes(w);

  return {
    firstWord,
    startsWithQuote,
    hasSimile,
    hasAsIf,
    isQuestion,
    startsWithArticle,
    startsWithPronoun,
    startsWithPreposition,
    startsWithFrontedClause,
    startsWithAdverb,
    startsWithName,
    startsWithConjunction,
  };
}

function buildChoiceDisplayText({ textSoFar, choiceText }) {
  const raw = String(choiceText || '');
  const t = raw.trimStart();
  return repairDialogueBoundariesSafe(t);
}

function stripQuotedSegments(text) {
  let s = String(text || '');
  s = s.replace(/“[^”]*”/g, ' ');
  s = s.replace(/"[^\"]*"/g, ' ');
  return s;
}

function hasThirdPersonPovViolation(text) {
  const s = stripQuotedSegments(text);
  return /\bI\b|\bI['’](?:m|ll|ve|d)\b|\bwe\b|\bwe['’](?:re|ll|ve|d)\b|\byou\b|\byou['’](?:re|ll|ve|d)\b/i.test(s);
}

function buildContextBlock(ctx) {
  const lines = [];
  if (ctx.title) lines.push(`Title: ${ctx.title}`);
  if (ctx.chapterDescription) lines.push(`Chapter description: ${ctx.chapterDescription}`);
  if (ctx.locationHint || ctx.location) lines.push(`Location: ${ctx.locationHint || ctx.location}`);
  if (ctx.backgroundHint || ctx.background) lines.push(`Background: ${ctx.backgroundHint || ctx.background}`);
  if (ctx.tone) lines.push(`Tone: ${ctx.tone}`);

  const ws = String(ctx?.writingStyle || '').trim();
  const cs = String(ctx?.customStyle || '').trim();
  if (cs) {
    lines.push('Style precedence: Style rules (PRIMARY) > Writing style (SECONDARY) > Hard rules.');
    lines.push(`Style rules (PRIMARY/authoritative): ${cs}`);
    if (ws) lines.push(`Writing style (SECONDARY): ${ws}`);
  } else {
    if (ws && ws.toLowerCase() !== 'default') lines.push(`Writing style: ${ws}`);
  }
  if (ctx.characterLines) lines.push(`Characters:\n${ctx.characterLines}`);
  return lines.join('\n');
}

function buildSealedPrompt({ contextBlock, instructionLines, textLabel, text }) {
  const parts = [];
  if (contextBlock) {
    parts.push(contextBlock);
    parts.push('');
  }
  if (Array.isArray(instructionLines) && instructionLines.length > 0) {
    parts.push(...instructionLines);
    parts.push('');
  }
  parts.push(`${textLabel}:`);
  parts.push(text);
  return parts.join('\n');
}

const INTENTS = [
  {
    key: 'observe',
    name: 'Observe',
    instruction: 'Resolution should favour perception, noticing, or immediate awareness. Natural anchors include sensory detail, visual cues, or environmental registration.',
  },
  {
    key: 'react_micro',
    name: 'React micro',
    instruction: 'Resolution should favour tiny immediate responses: subtle physical reactions, micro-movements, or fleeting cognitive shifts.',
  },
  {
    key: 'clarify',
    name: 'Clarify',
    instruction: 'Resolution should favour sharpening or refining understanding through something concrete: a noticed detail, a newly recognized implication, or a specific observable cue. Avoid abstract summary openings.',
  },
  {
    key: 'withhold',
    name: 'Withhold',
    instruction: 'Resolution should favour restraint, suppression, or controlled affect: silence, composure, or contained response energy.',
  },
  {
    key: 'deflect',
    name: 'Deflect',
    instruction: 'Resolution should favour redirection of attention or conversational energy: tonal shifts, reframing, or subtle redirection.',
  },
  {
    key: 'recalibrate',
    name: 'Recalibrate',
    instruction: 'Resolution should favour internal adjustment or expectation shift shown through concrete behaviour: a changed posture, redirected attention, interrupted movement, or a specific decision. Avoid generic introspective opener sentences.',
  },
  {
    key: 'social_attunement',
    name: 'Social attunement',
    instruction: 'Resolution should favour interpersonal dynamics and relational signals: gaze, tone, timing, posture, rapport cues, or social energy shifts. Show them through observable beats, not abstract explanation.',
  },
  {
    key: 'tension_soften',
    name: 'Tension soften',
    instruction: 'Resolution should favour slight easing of intensity or pressure: relaxation, diffusion, or tonal softening.',
  },
  {
    key: 'tension_increase',
    name: 'Tension increase',
    instruction: 'Resolution should favour mild friction, unease, or subtle pressure: hesitation, micro-tension, or perceptual sharpening.',
  },
  {
    key: 'continue_motion',
    name: 'Continue motion',
    instruction: 'Resolution should favour maintaining behavioural or interactional flow: ongoing movement, uninterrupted action, or continuation of the current dynamic.',
  },
];

function pickRotating(arr, seed, count) {
  const a = Array.isArray(arr) ? arr : [];
  const n = Math.max(1, Math.min(a.length, Math.floor(count || 1)));
  if (a.length === 0) return [];
  const start = stableHash32(String(seed || '')) % a.length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(a[(start + i) % a.length]);
  return out;
}

function shuffledUnique(keys, seed) {
  const a = Array.isArray(keys) ? keys.slice() : [];
  if (a.length <= 1) return a;
  // Deterministic Fisher–Yates using stableHash32.
  for (let i = a.length - 1; i > 0; i--) {
    const r = stableHash32(`${seed}|shuffle|${i}`);
    const j = r % (i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function hermesChoiceSystem({ isAdultContent }) {
  const adultBlock = isAdultContent
    ? [
        'ADULT CONTENT MODE ENABLED.',
        'Do not sanitize violence/sex/language/physical detail when present in context.',
      ].join('\n')
    : '';

  return [
    adultBlock,
    'You are generating ONE option for how the story can continue from TEXT SO FAR.',
    '',
    'Prose discipline (apply throughout):',
    '- Use clear, direct, concise language (avoid ornate phrasing).',
    '- Show action and concrete sensory detail; do NOT tell feelings in abstract terms.',
    '- Avoid purple prose, melodrama, and clichés.',
    '- Prefer specific verbs and physical beats over ornate metaphors.',
    '',
    'Hard rules:',
    '- Continue from the cursor; do NOT repeat or paraphrase TEXT SO FAR',
    '- In a non-opening continuation, sentence one must attach to the immediately preceding beat with a concrete action, sensory detail, or observable reaction',
    '- Do not begin with abstract summary or generic introspection such as "He had no idea...", "The image wouldn\'t fade.", or "He needed a distraction" unless the wording is directly grounded in a new concrete beat',
    '- Keep the same location/time unless you explicitly transition (name the new place/time)',
    '- Do not introduce new named characters unless the text implies an entrance',
    '- Output plain text sentences only',
    '- NO Markdown of any kind: no bullets, no numbered lists, no headings, no blockquotes, no links, no backticks, no code fences',
    '- Do not output labels or formatting',
    '- Do not open a new quote in your final sentence; if you open one, close it before you stop',
    '',
    'CHAPTER OPENING MODE:',
    '- If TEXT SO FAR is empty, you are writing the opening paragraph of a chapter.',
    '- First sentence MUST anchor the physical setting with a concrete sensory detail (light/sound/temperature/objects/smell).',
    '- Do NOT start with dialogue in chapter opening mode.',
    '- Build tension gradually; avoid immediate exposition dumps or action spikes.',
    '',
    'PACING RULE:',
    '- Start slow. Begin with a small concrete beat before escalation.',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function generateChoiceCards({ textSoFar, ctx, desiredCount = 4, priorChoices = [], seedNonce = '', debug = false, debugLogger = null } = {}) {
  const rawTextSoFar = String(textSoFar || '');
  const cleanedTextSoFar = cleanDialogueQuoteBoundaries(rawTextSoFar);
  const repeatCheckSource = [
    String(ctx?.storyTextForRepeatCheck || ''),
    cleanedTextSoFar,
  ].filter(Boolean).join('\n\n');
  const textSoFarForCompletionCheck = cleanedTextSoFar.replace(/[\s\u200B]+$/g, '');
  const cursor = buildChoiceCursorContext(textSoFarForCompletionCheck, ctx);

  const metricsCalls = [];
  const pushMetricsCalls = (m) => {
    const walk = (node) => {
      if (!node) return;
      if (node && typeof node === 'object' && Array.isArray(node.calls)) {
        for (const c of node.calls) walk(c);
        return;
      }
      if (node && typeof node === 'object' && node.kind === 'openrouter-call') {
        metricsCalls.push(node);
      }
    };
    walk(m);
  };

  const priorChoiceTexts = (Array.isArray(priorChoices) ? priorChoices : [])
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .slice(-12);

  const startedInsideOpenDialogue = cursor.startedInsideOpenDialogue;
  const structurallyRequiresAttributionFinisher = !!(cursor.bareSpeakerAtCursor || cursor.danglingDialogueAttribution);
  const needsSharedDialogueFinisherFallback = startedInsideOpenDialogue;
  const resumingDialogueAfterAttribution = cursor.resumingDialogueAfterAttribution === true;
  // A trailing terminator inside an unclosed quote still requires a finisher/repair pass.
  const cursorComplete = cursor.isComplete;

  // Per-choice finisher should only run when there's actual text and the cursor
  // is mid-sentence. Trailing whitespace should not flip this on.
  const perChoiceFinisherMode = !!cursor.text && cursor.state !== CURSOR_STATES.COMPLETE;
  const chapterOpeningMode = !textSoFarForCompletionCheck;
  const sceneBreakMode = endsWithSceneBreakMarker(textSoFarForCompletionCheck);
  const concludingChapter = ctx?.concludingChapter === true;

  const seedBase = [
    ctx.title,
    ctx.customStyle,
    ctx.location,
    tailWindow(textSoFar, 1200),
    seedNonce ? `nonce:${String(seedNonce)}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const debugSlots = debug ? [] : null;

  const finishers = [];
  if (perChoiceFinisherMode) {
    const finisherRerollMinSim = envFloat('CHOICE_FINISHER_REROLL_MIN_SIM', 0.86, { min: 0.5, max: 1.0 });
    const finisherRerollMinCoreSim = envFloat('CHOICE_FINISHER_REROLL_MIN_CORE_SIM', 0.999, { min: 0.5, max: 1.0 });
    const finisherMaxCalls = envInt('CHOICE_FINISHER_MAX_CALLS', 1, { min: 1, max: 5 });
    const finisherMeta = [];
    const externalPriorFinishers = priorChoiceTexts
      .map((t) => firstSentence(t, 420))
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .slice(-6);
    for (let i = 0; i < desiredCount; i++) {
      let fin = null;
      let usableFinisher = '';
      let finisherRetries = 0;
      let lastUnusableFinisherSignature = '';
      let repeatedUnusableFinisherCount = 0;

      const allowSharedFinisherBridge = structurallyRequiresAttributionFinisher || needsSharedDialogueFinisherFallback;
      const effectiveFinisherMaxCalls = allowSharedFinisherBridge ? 1 : finisherMaxCalls;

      for (let k = 0; k < effectiveFinisherMaxCalls; k++) {
        finisherRetries = k;
        fin = await finishSentence({
          purpose: 'choice-finisher',
          textSoFar: cleanedTextSoFar,
          ctx,
          priorFinishers: allowSharedFinisherBridge ? externalPriorFinishers : [...externalPriorFinishers, ...finisherMeta],
          avoidOpeningSignatures: [],
          seed: `${seedBase}|slot:${i}|k:${k}`,
          debug: debug,
          onDebugLine: debug ? debugLogger : null,
          debugTag: `choice slot:${i + 1} retry:${k + 1}`,
          slotIndex: i,
        });
        if (!fin.ok) return { ok: false, status: fin.status, error: fin.error };

        try {
          pushMetricsCalls(fin?.requestMetrics || null);
        } catch {}

        const finText = sanitizeChoiceText(String(fin.text || ''), { startedInsideOpenDialogue });
        usableFinisher = words(finText).length > 0 ? finText : '';
        if (usableFinisher) {
          if (!finisherCompletesCursor(cleanedTextSoFar, usableFinisher)) {
            usableFinisher = '';
            continue;
          }
          // Keep retrying while the finisher is too close to another accepted finisher.
          // The finisher itself also rejects high-similarity candidates, but this caller-side
          // guard ensures the last retry does not silently accept a near-duplicate.
          const simToAccepted = finisherMeta.length > 0 ? maxSimilarityToPriors(usableFinisher, finisherMeta) : 0;
          const coreSimToAccepted = finisherMeta.length > 0 ? maxShortFinisherCoreSimilarity(usableFinisher, finisherMeta) : 0;
          if (
            !allowSharedFinisherBridge &&
            finisherMeta.length > 0 &&
            (simToAccepted >= finisherRerollMinSim || coreSimToAccepted >= finisherRerollMinCoreSim)
          ) {
            usableFinisher = '';
            continue;
          }
          finisherMeta.push(usableFinisher);
          break;
        }

        const unusableSignature = String(fin?.candidateSignature || '').trim();
        if (unusableSignature) {
          if (unusableSignature === lastUnusableFinisherSignature) {
            repeatedUnusableFinisherCount += 1;
          } else {
            lastUnusableFinisherSignature = unusableSignature;
            repeatedUnusableFinisherCount = 0;
          }

          // If the model keeps returning the same unusable candidate, stop retrying.
          // This avoids burning extra upstream calls while the UI appears stalled.
          if (repeatedUnusableFinisherCount >= 1) {
            break;
          }
        }
      }

      if (
        !usableFinisher &&
        finisherMeta.length > 0 &&
        (structurallyRequiresAttributionFinisher || needsSharedDialogueFinisherFallback)
      ) {
        usableFinisher = String(finisherMeta[finisherMeta.length - 1] || '');
      }

      if (!usableFinisher && cursor.bareSpeakerAtCursor) {
        const fallbackFinisher = buildBareSpeakerFallbackFinisher(cursor);
        usableFinisher = finisherCompletesCursor(cleanedTextSoFar, fallbackFinisher) ? fallbackFinisher : '';
      }

      finishers.push(usableFinisher);

      if (debugSlots && i < 2) {
        debugSlots.push({
          slot: i,
          finisher: usableFinisher,
          finisherDebug: fin?.debug || null,
          finisherUsable: !!usableFinisher,
          finisherRetries,
        });
      }
    }
  }

  const intents = pickRotating(INTENTS, `${seedBase}|intents`, desiredCount);

  const contextBlock = buildContextBlock(ctx);
  const systemBase = hermesChoiceSystem({ isAdultContent: ctx.isAdultContent });

  const out = [];
  const outCreative = [];
  const usedFinisherBySlot = [];
  const maxTokens = envInt('CREATIVE_CHOICE_MAX_TOKENS', 420, { min: 180, max: 1200 });
  const timeoutMs = envInt('UPSTREAM_TIMEOUT_MS', 45000, { min: 5000, max: 120000 });

  for (let slot = 0; slot < desiredCount; slot++) {
    const slotIntent = intents[slot % intents.length];
    const alreadyUsedFinal = [...priorChoiceTexts, ...out];

    const useFinisherForSlot = perChoiceFinisherMode && !!finishers[slot];
    const mustSpliceMidSentenceInCreative = perChoiceFinisherMode && !useFinisherForSlot;
    // Finisher output is already normalized as cursor insertion text (including leading space/no-space).
    // Do NOT re-run boundary-spacing logic here; it can break suffix-midword repairs ("enjoyi" + "ng" -> "enjoying").
    const baseTextForSlotRaw = useFinisherForSlot ? `${cleanedTextSoFar}${finishers[slot]}` : cleanedTextSoFar;
    const baseTextForSlot = cleanDialogueQuoteBoundaries(baseTextForSlotRaw);

    const slotRules = [
      `INTENT: ${slotIntent.key}. ${slotIntent.instruction}`,
      concludingChapter
        ? 'CONCLUDE CHAPTER MODE: steer toward closure. Favor wrap-up, aftermath, a final exchange, a settled choice, or a closing image. Do NOT introduce a new major beat, fresh problem, or obvious next-chapter hook.'
        : '',
    ].filter(Boolean);

    const minChoiceSentences = envInt('CHOICE_MIN_SENTENCES', 2, { min: 1, max: 3 });
    const lengthRule = concludingChapter
      ? `Write ${minChoiceSentences}–3 sentences.`
      : (ctx.styleWantsShortSharp ? `Write ${minChoiceSentences}–3 sentences.` : `Write ${minChoiceSentences}–4 sentences.`);

    const realTail = baseTextForSlot;
    const workingTail = realTail;

    const baseInstructionLines = [
        ...slotRules,
        '',
        chapterOpeningMode
          ? [
              'CHAPTER OPENING: Start with a concrete setting image in sentence one (light/sound/temperature/objects/smell).',
              'Do not begin with dialogue or a quoted line.',
              'Keep the opening grounded and build into the chapter conflict gradually.',
            ].join(' ')
          : '',
        sceneBreakMode
          ? 'SCENE BREAK: TEXT SO FAR ends with a scene-break marker (*** or ---). Do not repeat the marker. Begin the next moment after the break with a fresh paragraph/time-skip continuation.'
          : '',
        mustSpliceMidSentenceInCreative
          ? [
              'IMPORTANT: TEXT SO FAR ends mid-sentence.',
              'You MUST continue from the cursor and complete that same sentence first (do not start a new sentence).',
              'After completing the sentence, you may add 0–3 additional sentences if needed.',
              'Begin with a single leading space if the next character is a letter/number.',
            ].join(' ')
          : '',
        resumingDialogueAfterAttribution
          ? 'TEXT SO FAR ends with a dialogue attribution lead-in (for example: quote ... he asked). Continue the same sentence with narration or attribution first. Do NOT open a new quote or begin with dialogue before completing that attribution beat.'
          : '',
        // If we branched at a per-slot finisher, the finisher is responsible for quote closure.
        useFinisherForSlot
          ? (concludingChapter
            ? 'Continue from the cursor by helping the chapter land cleanly. Do not restate or re-open the just-finished sentence. Diverge clearly after the shared completion, but keep the option in wrap-up territory rather than opening a new thread.'
            : 'Continue from the cursor with any continuation that fits the context. Do not restate or re-open the just-finished sentence. Diverge clearly after the shared completion; vary the next beat/sentence from other options.')
          : (startedInsideOpenDialogue
            ? (concludingChapter
              ? 'You are inside an open quote in TEXT SO FAR. Continue the same speaker first, close the quote, and guide the scene toward a chapter-ending pause.'
              : 'You are inside an open quote in TEXT SO FAR. Continue the same speaker first and close the quote before you stop.')
            : (concludingChapter
              ? 'Continue from the cursor with a continuation that closes down the current beat and feels chapter-ending.'
              : 'Continue from the cursor with any continuation that fits the context.')),
        useFinisherForSlot
          ? 'The sentence before the cursor has already been completed for you. Do not repeat any phrase from TEXT SO FAR before that completion; start with the next new beat after the completed sentence.'
          : '',
        'Physical continuity rule: Do not jump over obvious small actions between beats. If TEXT SO FAR ends as characters leave, approach a vehicle, reach a door, grab an item, sit/stand, or prepare to move, begin with the immediate bridging action before showing the result (for example: stepping outside, crossing to the bike, mounting up, starting the engine).',
        'Do not repeat or re-say the immediately previous dialogue line as a new quoted line. Respond to it, complicate it, or move the beat forward instead.',
        lengthRule,
        'Return plain text only.',
      ];

    const rejectedForBasin = [];
    const debugRejects = debug && debugSlots && slot < 2 ? [] : null;

    const pushDebugReject = (reason, text) => {
      try {
        console.log('[CHOICE REJECT]', slot, reason);
      } catch {}
      if (!debugRejects) return;
      const t = String(text || '').replace(/\s+/g, ' ').trim();
      debugRejects.push({ reason: String(reason || 'UNKNOWN'), text: t.length > 160 ? t.slice(0, 160) + '…' : t });
      if (debugRejects.length > 40) debugRejects.splice(0, debugRejects.length - 40);
    };

    let accepted = null;
    let acceptedAttempt = null;
    let acceptedTemp = null;
    let acceptedStartedInsideOpenDialogue = startedInsideOpenDialogue;
    let usedCreativeFallback = false;
    let bestEffortAccepted = '';
    let bestEffortReason = '';
    const strictAttributionCreativeFallback = mustSpliceMidSentenceInCreative && resumingDialogueAfterAttribution;
    const disallowCreativeWithoutFinisher = mustSpliceMidSentenceInCreative && structurallyRequiresAttributionFinisher;
    // Call budget: in per-choice-finisher mode, we already paid for a finisher call.
    // Normally do NOT re-roll creative generation in per-choice-finisher mode.
    // Exception: when the cursor ends with a dialogue-attribution lead-in, we need
    // to reject quote-reopening fallbacks rather than accept malformed best-effort output.
    const maxAttempts = perChoiceFinisherMode
      ? (disallowCreativeWithoutFinisher ? 0 : (strictAttributionCreativeFallback ? 3 : 2))
      : (chapterOpeningMode ? 4 : 3);
    for (let attempt = 0; attempt < maxAttempts && !accepted; attempt++) {
      const user = buildSealedPrompt({
        contextBlock,
        instructionLines: baseInstructionLines,
        textLabel: 'TEXT SO FAR',
        text: tailWindow(workingTail, envInt('CREATIVE_CONTEXT_WINDOW_CHARS', 6200, { min: 1800, max: 16000 })),
      });

      const temperatureBase = slot === 0 ? 0.65 : slot === 1 ? 0.85 : 0.95;
      const temperature = Math.max(0.35, Math.min(1.2, temperatureBase - attempt * 0.12));

      const resp = await openRouterChat({
        model: MODELS.CREATIVE,
        messages: [
          { role: 'system', content: systemBase },
          { role: 'user', content: user },
        ],
        temperature,
        top_p: 0.95,
        max_tokens: maxTokens,
        n: 1,
        timeoutMs,
        meta: {
          tag: 'choices',
          route: String(ctx?.requestTag || ''),
          mode: `creative slot:${slot + 1} attempt:${attempt + 1}`,
        },
      });

      try {
        pushMetricsCalls(resp?.requestMetrics || null);
      } catch {}

      if (!resp.ok) {
        if (attempt >= 2) return { ok: false, status: resp.status || 502, error: resp.data || { code: 'UPSTREAM_ERROR' } };
        continue;
      }

      const creativeCursor = buildChoiceCursorContext(baseTextForSlot, ctx);
      const creativeStartedInsideOpenDialogue = creativeCursor.startedInsideOpenDialogue;

      const rawOut = String(extractTextsFromOpenRouterResponse(resp.data)[0] || '');
      let text = sanitizeChoiceText(rawOut, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
      text = repairDialogueResumeAfterAttribution(baseTextForSlot, text);
      const rememberBestEffort = (candidateText, reason) => {
        if (bestEffortAccepted) return;
        const candidate = buildBestEffortChoiceText(candidateText, {
          ctx,
          startedInsideOpenDialogue: creativeStartedInsideOpenDialogue,
          stripOrphanPunctuation: !mustSpliceMidSentenceInCreative,
        });
        if (!candidate) return;
        if (!chapterOpeningMode) {
          const repeatSource = repeatCheckSource || cleanedTextSoFar || baseTextForSlot || '';
          if (!mustSpliceMidSentenceInCreative && !startedInsideOpenDialogue && startsWithLowercaseFragment(candidate)) return;
          if (firstSentenceAppearsInRecentTail(candidate, repeatSource)) return;
          if (startsWithRecentTailPhrase(candidate, repeatSource)) return;
          if (hasRecentLongDialogueEcho(candidate, repeatSource)) return;
          if (hasRecentInteriorTailEcho(candidate, repeatSource)) return;
        }
        bestEffortAccepted = candidate;
        bestEffortReason = String(reason || 'best-effort');
      };
      if (!mustSpliceMidSentenceInCreative) rememberBestEffort(text, 'raw-candidate');

      // Best-effort formatting cleanup (no extra upstream calls).
      const vFmt0 = validateNoMarkdownOrRoleplay(text);
      if (!vFmt0.ok) {
        const cleanedRaw = stripRoleplayOrFormatLabels(stripMarkdownArtifacts(rawOut));
        text = sanitizeChoiceText(cleanedRaw, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
        text = repairDialogueResumeAfterAttribution(baseTextForSlot, text);
      }

      if (mustSpliceMidSentenceInCreative) {
        text = normalizeCursorInsertion(cleanedTextSoFar, text, {
          isMidWord: ctx?.isMidWord === true,
          midWordFragment: String(ctx?.midWordFragment || ''),
        });
        text = stripLeadingDuplicateLastWord(cleanedTextSoFar, text);
        text = ensureSentenceStartCapitalization(cleanedTextSoFar, text);
        text = sanitizeChoiceText(text, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
        text = repairDialogueResumeAfterAttribution(baseTextForSlot, text);
        rememberBestEffort(text, 'cursor-normalized');
      }

      if (mustSpliceMidSentenceInCreative && resumingDialogueAfterAttribution && startsWithReopenedQuoteAfterAttribution(text)) {
        pushDebugReject('ATTRIBUTION_REOPENED_QUOTE', text);
        continue;
      }

      const vFmt = validateNoMarkdownOrRoleplay(text);
      if (!vFmt.ok) {
        pushDebugReject(vFmt.reason || 'FORMAT', text);
        // In per-choice-finisher mode, do not reroll; accept if there's any usable text.
        if (!perChoiceFinisherMode) continue;
      }

      // Hard POV drift guard when story mode is explicitly third-person.
      if (ctx?.povThirdPerson === true && !startedInsideOpenDialogue && hasThirdPersonPovViolation(text)) {
        rejectedForBasin.push({ text, reason: 'POV_DRIFT' });
        pushDebugReject('POV_DRIFT', text);
        if (!perChoiceFinisherMode) continue;
      }

        // Opening mode: allow dialogue if the style calls for dialogue-forward writing.
        if (chapterOpeningMode && /^\s*["“”]/.test(text) && !ctx?.styleAvoidOverdescription && !ctx?.styleWantsShortSharp) {
          pushDebugReject('OPENING_DIALOGUE', text);
          continue;
        }

      if (mustSpliceMidSentenceInCreative && startsWithImproperNewSentenceForMidSentenceCursor(text, { textSoFar: cleanedTextSoFar, ctx })) {
        pushDebugReject('MID_SENTENCE_NEW_SENTENCE', text);
        if (!perChoiceFinisherMode) continue;
      }

      if (mustSpliceMidSentenceInCreative && startsByRepeatingRecentTailWords(text, cleanedTextSoFar)) {
        pushDebugReject('TAIL_ECHO', text);
        continue;
      }

      const validNarrativeCommaContinuation = (
        mustSpliceMidSentenceInCreative &&
        /^,/.test(String(text || '').trimStart()) &&
        (resumingDialogueAfterAttribution || looksLikeNarrativeCommaContinuation(baseTextForSlot, text))
      );

      if (hasMalformedDialogueQuoteSpacing(text) && !validNarrativeCommaContinuation) {
        const repairedDialogueSpacing = repairDialogueBoundariesSafe(text);
        if (repairedDialogueSpacing && !hasMalformedDialogueQuoteSpacing(repairedDialogueSpacing)) {
          text = repairedDialogueSpacing;
          rememberBestEffort(text, 'dialogue-spacing-repaired');
        } else {
          pushDebugReject('MALFORMED_DIALOGUE_SPACING', text);
          continue;
        }
      }


        // Opening mode: do NOT force a setting-anchor check; it tends to produce purple ambience.
        // Also allow starting with a known character name (common in dialogue-forward styles).

      if (
        !useFinisherForSlot &&
        startedInsideOpenDialogue &&
        /,\s*$/.test(String(cleanedTextSoFar || '').trimEnd()) &&
        /^[,;:?!]/.test(String(text || '').trimStart())
      ) {
        pushDebugReject('ORPHAN_PUNCT_AFTER_DIALOGUE_COMMA', text);
        continue;
      }

      if (startsWithOrphanPunctuation(text, { allowDialogueContinuation: !useFinisherForSlot && startedInsideOpenDialogue })) {
        if (validNarrativeCommaContinuation) {
          // A comma after a mid-sentence lead-in is a valid splice:
          //   Jules growled + ", his grip tightening..."
          //   Julian said, gesturing + ", his voice gentle..."
          // Do not strip it; later validation will reject truly malformed quote joins.
        } else {
        // Historically we rejected leading orphan punctuation as malformed.
        // Keep logging it, but strip the leading orphan punctuation before
        // acceptance so ellipsis/dot restarts like "was... ...built" do not
        // survive into the final option text.
        try {
          pushDebugReject('ORPHAN_PUNCT', text);
        } catch {}
        text = stripLeadingOrphanPunctuation(text);
        }
        if (mustSpliceMidSentenceInCreative && resumingDialogueAfterAttribution && startsWithReopenedQuoteAfterAttribution(text)) {
          pushDebugReject('ATTRIBUTION_REOPENED_QUOTE', text);
          continue;
        }
        if (!String(text || '').trim()) {
          continue;
        }
      }

      if (!mustSpliceMidSentenceInCreative && !startedInsideOpenDialogue && startsWithLowercaseFragment(text)) {
        const repairedLowercaseStart = repairLowercaseChoiceStart(text, ctx);
        const shouldRetryLowercaseStart = !perChoiceFinisherMode && attempt < maxAttempts - 1;
        if (shouldRetryLowercaseStart) {
          pushDebugReject('LOWERCASE_FRAGMENT_START', text);
          continue;
        }
        if (repairedLowercaseStart) {
          pushDebugReject('LOWERCASE_FRAGMENT_REPAIRED', text);
          text = sanitizeChoiceText(repairedLowercaseStart, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
        } else {
          pushDebugReject('LOWERCASE_FRAGMENT_START', text);
          continue;
        }
      }

      if (!mustSpliceMidSentenceInCreative && !chapterOpeningMode) {
        if (firstSentenceFeelsDetachedFromTail(text, realTail, ctx)) {
          pushDebugReject('DETACHED_OPENER', text);
          continue;
        }
        // Recent-tail guards: use a soft threshold based on n-gram overlap so
        // we don't kill many valid choices for minor repetition.
        if (firstSentenceAppearsInRecentTail(text, repeatCheckSource)) {
          const recent = tailWindow(repeatCheckSource, 2600);
          const overlap = ngramOverlapFractionLocal(firstSentence(text), recent, 3);
          const THRESH = typeof envFloat === 'function' ? envFloat('CHOICE_RECENT_TAIL_SENTENCE_REJECT_FRAC', 0.65, { min: 0, max: 1 }) : 0.65;
          pushDebugReject('RECENT_TAIL_SENTENCE', text);
          if (overlap >= THRESH) continue;
        }
        if (startsWithRecentTailPhrase(text, repeatCheckSource)) {
          const recent = tailWindow(repeatCheckSource, 2600);
          const overlap = ngramOverlapFractionLocal(text.slice(0, 240), recent, 3);
          const THRESH_P = typeof envFloat === 'function' ? envFloat('CHOICE_RECENT_TAIL_PHRASE_REJECT_FRAC', 0.6, { min: 0, max: 1 }) : 0.6;
          pushDebugReject('RECENT_TAIL_PHRASE', text);
          if (overlap >= THRESH_P) continue;
        }
        if (hasRecentLongDialogueEcho(text, repeatCheckSource)) {
          pushDebugReject('RECENT_DIALOGUE_ECHO', text);
          continue;
        }
      }

      const vEnd = validateEndsCleanly(text, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
      if (!vEnd.ok) {
        // If the only issue is an unclosed left quote, attempt to close it
        // and accept the candidate rather than rejecting and retrying.
        if (vEnd.reason === 'QUOTE_LEFT_OPEN') {
          try {
            text = closeUnbalancedQuotesAtEnd(text, { startedInsideOpenDialogue: creativeStartedInsideOpenDialogue });
          } catch {}
        } else {
          pushDebugReject(vEnd.reason || 'BAD_END', text);
          continue;
        }
      }

      // Similarity guard vs other accepted options
      const finalCandidate = useFinisherForSlot
        ? sanitizeStitchedChoiceText(finishers[slot], text, {
            finisherStartedInsideOpenDialogue: startedInsideOpenDialogue,
            creativeStartedInsideOpenDialogue,
          })
        : text;

      if (!chapterOpeningMode && hasRecentInteriorTailEcho(finalCandidate, repeatCheckSource)) {
        pushDebugReject('RECENT_TAIL_INTERIOR', finalCandidate);
        continue;
      }

      if (minChoiceSentences > 1 && !hasMinimumChoiceSentences(finalCandidate, minChoiceSentences)) {
        pushDebugReject('TOO_SHORT_CARD', finalCandidate);
        continue;
      }

      // Global duplicate guard (per storyId). Canonicalize before storage/compare.
      const canonical = canonicalChoiceKey(finalCandidate);
      if (canonical && ctx?.usedChoices?.has(canonical)) {
        rejectedForBasin.push({ text, reason: 'GLOBAL_DUPLICATE' });
        pushDebugReject('GLOBAL_DUPLICATE', finalCandidate);
        if (!perChoiceFinisherMode) continue;
      }

      // Ensure boundary spacing when we had to rely on pure creative mid-sentence splice.
      if (!useFinisherForSlot && mustSpliceMidSentenceInCreative && ctx?.isMidWord !== true) {
        const candidateNoLead = String(text || '');
        if (needsBoundarySpace(cleanedTextSoFar, candidateNoLead) && !/^\s/.test(candidateNoLead)) {
          text = ` ${candidateNoLead}`;
        }
      }

      accepted = text;
      acceptedAttempt = attempt;
      acceptedTemp = temperature;
      acceptedStartedInsideOpenDialogue = creativeStartedInsideOpenDialogue;
    }

    if (!accepted) {
      if (bestEffortAccepted) {
        accepted = bestEffortAccepted;
        acceptedAttempt = acceptedAttempt ?? null;
        acceptedTemp = acceptedTemp ?? null;
        acceptedStartedInsideOpenDialogue = startedInsideOpenDialogue;
        usedCreativeFallback = true;
        pushDebugReject(`BEST_EFFORT_ACCEPT:${bestEffortReason || 'guard-fallback'}`, accepted);
      }
    }

    if (!accepted && debugSlots && slot < 2 && !debugSlots.find((x) => x && x.slot === slot)) {
      debugSlots.push({
        slot,
        lens: null,
        intent: slotIntent?.key || slotIntent?.name || null,
        perChoiceFinisherMode,
        useFinisherForSlot: !!useFinisherForSlot,
        tail: tailWindow(realTail, 220),
        tailReal: tailWindow(realTail, 220),
        tailWorking: tailWindow(workingTail, 220),
        tailMutated: false,
        creative: {
          model: MODELS.CREATIVE,
          max_tokens: maxTokens,
          top_p: 0.95,
          acceptedAttempt: null,
          acceptedTemperature: null,
        },
        accepted: '',
        rejected: Array.isArray(debugRejects) ? debugRejects.slice(0) : [],
      });
    }

    if (!accepted) {
      // If we are in per-choice finisher mode, never emit a canned new sentence:
      // it violates mid-sentence splice constraints.
      if (perChoiceFinisherMode) {
        if (useFinisherForSlot) {
          // Do not spend a visible option on a finisher-only crumb when cards
          // are expected to carry a full beat.
          if (minChoiceSentences <= 1) {
            accepted = '';
          } else {
            if (out.length > 0) break;
            if (slot < desiredCount - 1) continue;
            break;
          }
        } else {
          // If we already have at least one accepted option, return partial results instead
          // of failing the entire request (prevents the UI from showing “nothing”).
          if (out.length > 0) break;
          if (slot < desiredCount - 1) continue;
          break;
        }
      } else {
        // No synthetic fallback text: either return partial results (if we have any)
        // or fail the request so the caller can retry.
        if (out.length > 0) break;
        if (slot < desiredCount - 1) continue;
        break;
      }
    }

    const finalText = useFinisherForSlot
      ? sanitizeStitchedChoiceText(finishers[slot], accepted, {
          finisherStartedInsideOpenDialogue: startedInsideOpenDialogue,
          creativeStartedInsideOpenDialogue: acceptedStartedInsideOpenDialogue,
        })
      : sanitizeChoiceText(accepted, { startedInsideOpenDialogue: acceptedStartedInsideOpenDialogue });

    out.push(finalText);
    outCreative.push(String(accepted || ''));
    usedFinisherBySlot.push(!!useFinisherForSlot);

    // Persist global per-story memory after accept.
    try {
      const k = canonicalChoiceKey(finalText);
      if (k) ctx?.usedChoices?.add(k);
    } catch {}

    if (debugSlots && slot < 2) {
      const entry = debugSlots.find((x) => x && x.slot === slot) || { slot };
      entry.lens = null;
      entry.intent = slotIntent?.key || slotIntent?.name || null;
      entry.perChoiceFinisherMode = perChoiceFinisherMode;
      entry.useFinisherForSlot = !!useFinisherForSlot;
      entry.tail = tailWindow(realTail, 220);
      entry.tailReal = tailWindow(realTail, 220);
      entry.tailWorking = tailWindow(workingTail, 220);
      entry.tailMutated = false;
      entry.creative = {
        model: MODELS.CREATIVE,
        max_tokens: maxTokens,
        top_p: 0.95,
        acceptedAttempt,
        acceptedTemperature: acceptedTemp,
      };
      entry.usedCreativeFallback = usedCreativeFallback;
      entry.accepted = finalText;
      entry.rejected = Array.isArray(debugRejects) ? debugRejects.slice(0) : [];
      if (!debugSlots.find((x) => x && x.slot === slot)) debugSlots.push(entry);
    }
  }

  return {
    ok: true,
    status: 200,
    choices: out.slice(0, desiredCount).map((t, i) => ({
      text: t,
      closedDialogueThisTurn: false,
      ...(usedFinisherBySlot[i] ? { displayText: buildChoiceDisplayText({ textSoFar: rawTextSoFar, choiceText: t }) } : {}),
    })),
    metrics: {
      kind: 'openrouter-summary',
      calls: metricsCalls,
      totalPromptChars: metricsCalls.reduce((acc, c) => acc + (Number(c?.promptChars) || 0), 0),
      totalApproxPromptTokens: metricsCalls.reduce((acc, c) => acc + (Number(c?.approxPromptTokens) || 0), 0),
      models: [...new Set(metricsCalls.map((c) => String(c?.model || '')).filter(Boolean))],
    },
    ...(debug
      ? {
          debug: {
            banner: {
              mode: 'choices',
              chapterOpeningMode,
              cursorState: cursor.state,
              cursorComplete,
              startedInsideOpenDialogue,
              perChoiceFinisherMode,
              desiredCount,
            },
            perChoiceFinisherMode,
            tail: tailWindow(rawTextSoFar, 220),
            slots: Array.isArray(debugSlots) ? debugSlots.slice(0, 2) : [],
          },
        }
      : {}),
  };
}

// lib/generate/finisher.js
//
// Story writer orchestration:
// - `finishSentence()` produces the exact text to insert at the cursor and end cleanly at a sentence boundary.
import { generateContinuation as generateContinuationImpl } from './continuation.js';
import { CURSOR_STATES, getFinisherPolicy, resolveCursorState } from './cursorPolicy.js';
import { openRouterChat, extractTextsFromOpenRouterResponse } from './openrouter.js';
import {
  cleanDialogueQuoteBoundaries,
  envBool,
  envFloat,
  envInt,
  normalizeInlineWhitespace,
  normalizeInlineWhitespacePreserveLeading,
} from './textUtils.js';

export { normalizeInlineWhitespace, normalizeInlineWhitespacePreserveLeading } from './textUtils.js';

export const MODELS = {
  PRECISION: process.env.FINISHER_PRECISION_MODEL || process.env.OPENROUTER_FINISHER_MODEL || 'deepseek/deepseek-v3.2',
  CREATIVE: process.env.FINISHER_CREATIVE_MODEL || process.env.OPENROUTER_CREATIVE_MODEL || 'nousresearch/hermes-4-70b',
};

function oneLine(s) {
  return String(s || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function briefOneLine(s, max = 220) {
  const t = oneLine(s);
  if (!t) return '';
  if (t.length <= max) return t;
  return `${t.slice(0, max)}...`;
}

function uniqueStrings(items, { limit = 12 } = {}) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(items) ? items : []) {
    const t = String(x || '').trim();
    if (!t) continue;
    const k = oneLine(t);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= limit) break;
  }
  return out;
}

function uniqueStringsPreserveLeading(items, { limit = 12 } = {}) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(items) ? items : []) {
    const raw = String(x ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
    if (!raw) continue;
    const key = oneLine(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
    if (out.length >= limit) break;
  }
  return out;
}

function extractKnownProperPhrasesFromText(text) {
  const s = String(text || '');
  if (!s.trim()) return [];
  const out = [];
  const re = /\b(?:[A-Z][A-Za-z0-9'’-]{2,})(?:\s+(?:[A-Z][A-Za-z0-9'’-]{2,}|of|and|the|&)){0,5}\b/g;
  let m;
  while ((m = re.exec(s))) {
    const phrase = String(m[0] || '').trim();
    if (!phrase) continue;
    const wordsInPhrase = phrase.split(/\s+/).filter(Boolean);
    if (wordsInPhrase.length < 2) continue;
    if (['Chapter', 'Location', 'Background', 'Characters', 'Style'].includes(wordsInPhrase[0])) continue;
    out.push(phrase);
  }
  return uniqueStrings(out, { limit: 80 });
}

function knownPhraseCompletionAtCursor(textSoFar, ctx) {
  const left = String(textSoFar || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!left) return '';
  const phrases = Array.isArray(ctx?.knownProperPhrases) ? ctx.knownProperPhrases : [];
  if (!phrases.length) return '';

  for (const phraseRaw of phrases) {
    const phrase = String(phraseRaw || '').replace(/\s+/g, ' ').trim();
    if (!phrase) continue;
    const wordsInPhrase = phrase.split(/\s+/).filter(Boolean);
    if (wordsInPhrase.length < 2) continue;

    for (let n = wordsInPhrase.length - 1; n >= 1; n -= 1) {
      const prefix = wordsInPhrase.slice(0, n).join(' ');
      const remainder = wordsInPhrase.slice(n).join(' ');
      if (!remainder) continue;
      const re = new RegExp(`\\b${escapeRegExp(prefix)}\\s*$`, 'i');
      if (!re.test(left)) continue;

      const beforePrefix = left.replace(re, '');
      const placeNameContext = /(?:^|[\s"'])\b(?:to|at|in|into|inside|outside|near|toward|towards|past|from|through|around)\s+(?:the\s+)?$/i.test(beforePrefix);
      if (!placeNameContext) continue;

      return ` ${remainder}.`;
    }
  }
  return '';
}

function endsWithDanglingClause(text, { allowMissingTerminator = false } = {}) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D]/g, '').trim();
  if (!s) return null;

  const end = allowMissingTerminator
    ? String.raw`(?:\s*[.!?\u2026]["\u201d']?)?\s*$`
    : String.raw`\s*[.!?\u2026]["\u201d']?\s*$`;

  if (new RegExp(String.raw`\bthat\s+(?:made|makes|making)\b${end}`, 'i').test(s)) return 'DANGLING_REL_CLAUSE';
  if (new RegExp(String.raw`\ball\s+that\b${end}`, 'i').test(s)) return null;
  if (new RegExp(String.raw`\blike\s+that\b${end}`, 'i').test(s)) return null;
  if (new RegExp(String.raw`\b(?:that|which)\b${end}`, 'i').test(s)) return 'DANGLING_CONNECTOR';
  if (new RegExp(String.raw`\b[A-Za-z]{2,}['\u2019]s\b${end}`).test(s)) return 'DANGLING_POSSESSIVE';
  if (
    new RegExp(
      String.raw`\b(?:i['\u2019]m|i\s+am|you['\u2019]re|you\s+are|we['\u2019]re|we\s+are|they['\u2019]re|they\s+are|he['\u2019]s|he\s+is|she['\u2019]s|she\s+is|it['\u2019]s|it\s+is)\s+(?:just|only|still|already|even|simply|kind\s+of|sort\s+of)${end}`,
      'i'
    ).test(s)
  ) {
    return 'DANGLING_PREDICATE';
  }
  return null;
}

function closeUnbalancedQuotesAtEnd(text) {
  const raw = String(text || '');
  if (!raw) return raw;
  const s = raw.replace(/[\t ]+$/g, '');
  if (!s) return '';

  const asciiQuotes = (s.match(/"/g) || []).length;
  const curlyOpen = (s.match(/\u201c/g) || []).length;
  const curlyClose = (s.match(/\u201d/g) || []).length;

  let out = s;
  if (asciiQuotes % 2 === 1 && !/["\u201d]$/.test(out)) out += '"';
  const curlyDepth = Math.max(0, curlyOpen - curlyClose);
  if (curlyDepth > 0 && !/["\u201d]$/.test(out)) out += '\u201d'.repeat(Math.min(3, curlyDepth));
  return out;
}

function normalizeForWordCompare(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text) {
  const m = normalizeForWordCompare(text).match(/[a-z0-9']+/g);
  return m ? m : [];
}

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
    if (OVERLAP_TRIM_STOPWORDS && OVERLAP_TRIM_STOPWORDS.has(t)) continue;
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

// NOTE: Mid-word behavior is inferred server-side from the tail text.
// The client may send cursor metadata, but finisher correctness must not depend on it.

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

  // If we're at the end, treat it as a real sentence boundary.
  const after = s.slice(punctEnd);
  const nextNonSpace = after.match(/\S/);
  if (!nextNonSpace) return false;
  const nextCh = after.charAt(nextNonSpace.index);

  // Abbreviations are only relevant when the sentence continues with a word.
  if (!/[A-Za-z]/.test(nextCh)) return false;

  const before = s.slice(Math.max(0, punctStart - 18), punctStart);
  const beforeTrim = before.replace(/[\s\u200B\u200C\u200D]+$/g, '');

  // Initialisms like "U.S" / "U.K" / "e.g" / "p.m" (internal dot).
  if (/[A-Za-z](?:\.[A-Za-z])+$/i.test(beforeTrim)) return true;

  const wMatch = beforeTrim.match(/([A-Za-z]{1,8})$/);
  const w = wMatch ? wMatch[1] : '';
  const wLower = w.toLowerCase();
  if (wLower && SOFT_SENTENCE_ABBREVIATIONS.has(wLower)) return true;

  // Single-letter initials like "J." in names ("J. Smith").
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

  // If we're at the end, treat it as a real boundary.
  const after = s.slice(punctEnd);
  const nextNonSpace = after.match(/\S/);
  if (!nextNonSpace) return false;
  const nextCh = after.charAt(nextNonSpace.index);

  // Most common mid-sentence usage: "Not just... but" / "Wait… and".
  if (/[a-z]/.test(nextCh)) return true;

  // Also treat ellipsis + dash as a continuation ("Wait... —no.")
  if (nextCh === '—' || nextCh === '–') return true;

  // If the next token begins with a quote, peek one character further.
  if (nextCh === '"' || nextCh === '“' || nextCh === "'" || nextCh === '‘') {
    const rest = after.slice(nextNonSpace.index + 1);
    const n2 = rest.match(/\S/);
    if (!n2) return false;
    const ch2 = rest.charAt(n2.index);
    if (/[a-z]/.test(ch2)) return true;
  }

  return false;
}

function sentenceBoundaryIndicesSoft(text, { maxScanChars = null } = {}) {
  const raw = String(text || '');
  const s = Number.isFinite(Number(maxScanChars)) && Number(maxScanChars) > 0 ? raw.slice(0, maxScanChars) : raw;
  const out = [];
  const re = /[.!?…]+["”']?(?=\s|$)/g;
  let m;
  while ((m = re.exec(s))) {
    const matchText = String(m[0] || '');
    const core = matchText.replace(/["”']$/g, '');

    // Only treat a single '.' as abbreviation-prone.
    if (core === '.' && isLikelyAbbreviationSentenceBreak(s, m.index, re.lastIndex)) continue;

    // Treat ellipses as a pause when the sentence obviously continues.
    if (isLikelyEllipsisPause(s, m.index, re.lastIndex, core)) continue;

    out.push(re.lastIndex);
  }
  return out;
}

function countSentencesSoft(text, maxScanChars = 2000) {
  return sentenceBoundaryIndicesSoft(text, { maxScanChars }).length;
}

function truncateToMaxSentences(text, maxSentences = 6) {
  const s = String(text || '');
  const max = Math.max(1, Math.floor(Number(maxSentences) || 1));
  if (!s.trim()) return '';

  const boundaries = sentenceBoundaryIndicesSoft(s);
  if (boundaries.length < max) return s.trimEnd();
  const endIdx = boundaries[max - 1];
  if (!endIdx || endIdx < 0) return s.trimEnd();
  return s.slice(0, endIdx).trimEnd();
}

function firstSentence(text, maxChars = 420) {
  const s = String(text || '').trim();
  if (!s) return '';
  const cut = s.slice(0, Math.max(1, maxChars));
  // IMPORTANT: preserve closing quotes (e.g., ." or .”) when extracting.
  // Previous implementation sliced only the punctuation and could drop the quote,
  // which can leave the system thinking dialogue is still open.
  const boundaries = sentenceBoundaryIndicesSoft(cut);
  if (!boundaries.length) return cut;
  const endIdx = boundaries[0];
  if (!endIdx || endIdx < 0) return cut;
  return cut.slice(0, endIdx).trimEnd();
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

function countParagraphsSoft(text, maxScanChars = 9000) {
  const raw = String(text || '');
  const s = raw.length > maxScanChars ? raw.slice(0, maxScanChars) : raw;
  if (!s.trim()) return 0;
  const parts = s
    .split(/\r?\n\s*\r?\n+/g)
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  return Math.max(1, parts.length);
}

function startsWithSameLastWord(candidate, priorText) {
  const candWords = words(candidate);
  const priorWords = words(priorText);
  if (candWords.length === 0 || priorWords.length === 0) return false;
  const last = priorWords[priorWords.length - 1];
  if (!last || String(last).length < 2) return false;
  return candWords[0] === priorWords[priorWords.length - 1];
}

function stripLeadingDuplicateLastWord(priorText, insertionText) {
  const priorWords = words(priorText);
  if (priorWords.length === 0) return String(insertionText || '');
  const last = priorWords[priorWords.length - 1];
  if (!last || String(last).length < 2) return String(insertionText || '');

  const raw = String(insertionText || '');
  const leading = (raw.match(/^\s+/) || [''])[0];
  const rest = raw.slice(leading.length);
  if (!rest) return raw;

  // Compare word tokens via normalizeForWordCompare/words() semantics.
  if (!startsWithSameLastWord(rest, last)) {
    // startsWithSameLastWord expects priorText, but passing last as priorText works
    // because words(last) => [last].
    return raw;
  }

  // Remove the duplicated leading word from the *original* casing.
  const re = new RegExp(`^${escapeRegExp(last)}(?:\\b|['’])\\s+`, 'i');
  const stripped = rest.replace(re, '');
  if (!stripped) return raw;
  return `${leading}${stripped}`;
}

function stripLeadingDuplicateTailPhrase(priorText, insertionText) {
  const left = stripZeroWidthForJoin(String(priorText || '')).replace(/[^\S\r\n]+$/g, '');
  const raw = String(insertionText || '');
  if (!left || !raw) return raw;

  // Only trim short repeated phrases when the cursor is still inside the same sentence.
  if (/[.!?…]["”']?$/.test(left)) return raw;

  const leading = (raw.match(/^\s+/) || [''])[0];
  const rest = raw.slice(leading.length);
  if (!rest) return raw;

  const leftWords = words(left);
  if (leftWords.length < 2) return raw;

  const rightTok = tokenizeWordSpansForOverlap(rest, { maxTokens: 12 });
  const rightTokens = Array.isArray(rightTok?.tokens) ? rightTok.tokens : [];
  const rightSpans = Array.isArray(rightTok?.spans) ? rightTok.spans : [];
  if (rightTokens.length < 2 || rightSpans.length < 2) return raw;

  const maxWords = Math.min(5, leftWords.length, rightTokens.length);
  for (let k = maxWords; k >= 2; k--) {
    let matches = true;
    const leftTail = leftWords.slice(-k);
    for (let i = 0; i < k; i++) {
      if (leftTail[i] !== rightTokens[i]) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;

    const cut = rightSpans[k - 1]?.end || 0;
    if (!cut) continue;

    const remainder = rest.slice(cut);
    if (!remainder || !/\S/.test(remainder)) continue;
    return `${leading}${remainder}`;
  }

  return raw;
}

function stripLeadingSuffixRepeatFromLastWord(priorText, insertionText) {
  const priorWords = words(priorText);
  if (priorWords.length === 0) return String(insertionText || '');

  const last = String(priorWords[priorWords.length - 1] || '').toLowerCase();
  if (!last || last.length < 5) return String(insertionText || '');

  const raw = String(insertionText || '');
  const leading = (raw.match(/^\s+/) || [''])[0];
  const rest = raw.slice(leading.length);
  if (!rest) return raw;

  const m = rest.match(/^([A-Za-z][A-Za-z'’\-]{2,})([.!?"”'’]?)(\s+|$)([\s\S]*)$/);
  if (!m) return raw;

  const firstWord = String(m[1] || '').toLowerCase();
  const punct = String(m[2] || '');
  const spacer = String(m[3] || '');
  const tail = String(m[4] || '');

  if (firstWord.length >= last.length) return raw;
  if (last.length - firstWord.length < 2) return raw;
  if (!last.endsWith(firstWord)) return raw;

  // Only trim when the repeated suffix already looks like a completed fragment,
  // such as "hotshot. shot.". Avoid trimming legitimate next words like
  // "moonlight. light spilled..." where the next token continues normally.
  if (!punct && spacer && tail && /^[A-Za-z]/.test(tail)) return raw;

  const remainder = `${spacer}${tail}`;
  if (!remainder) return raw;
  return `${leading}${remainder}`;
}

function knownCharacterNamesFromCtx(ctx) {
  const out = [];
  const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
  for (const c of list) {
    const n = c && typeof c === 'object' ? String(c.name || '').trim() : '';
    if (n) out.push(n);
  }
  // Some callers may pass a flat list.
  const flat = Array.isArray(ctx?.characterNames) ? ctx.characterNames : [];
  for (const n of flat) {
    const s = String(n || '').trim();
    if (s) out.push(s);
  }
  return Array.from(new Set(out));
}

function extractBareSpeakerAtCursor(textSoFar, ctx) {
  // Detect tails like: '"Meet you later?" Aiden' (closing quote + name, no comma/verb yet)
  // This is a fragile splice point: a completion starting with another proper noun yields
  // nonsense like '... Aiden Jax ...'.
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
  const isCloseQuote = lastCh === '"' || lastCh === '”';
  if (!isCloseQuote) return null;

  const punct = beforeName.slice(-2, -1);
  const quotePunct = punct === '?' || punct === '!' || punct === '.' ? punct : '';
  return { speakerName, quotePunct, isPronoun };
}

function insertionStartsWithUppercaseAlpha(insertionText) {
  const s = String(insertionText || '');
  // Skip leading whitespace + common splice punctuation.
  const m = s.match(/^[\s\u200B\u200C\u200D,;:–—\-]*([A-Za-z])/);
  if (!m) return false;
  const ch = String(m[1] || '');
  return ch >= 'A' && ch <= 'Z';
}

function startsByRepeatingTailWords(candidate, priorText, n = 3) {
  const candWords = words(candidate);
  const priorWords = words(priorText);
  const k = Math.max(1, Math.min(Number(n) || 1, 8));
  if (candWords.length < k || priorWords.length < k) return false;
  const tail = priorWords.slice(-k);
  for (let i = 0; i < k; i++) {
    if (candWords[i] !== tail[i]) return false;
  }
  return true;
}

function startsByRepeatingRecentPrefix(candidate, priorText, { prefixWords = 6, lookbackWords = 90 } = {}) {
  const k = Math.max(3, Math.min(Number(prefixWords) || 6, 14));
  const lb = Math.max(k * 2, Math.min(Number(lookbackWords) || 90, 260));

  const candPrefix = words(candidate).slice(0, k);
  if (candPrefix.length < k) return false;

  const priorTail = words(priorText).slice(-lb);
  if (priorTail.length < k) return false;

  const candKey = candPrefix.join(' ');
  const priorKey = priorTail.join(' ');
  if (!candKey || !priorKey) return false;
  return priorKey.includes(candKey);
}

function startsByRepeatingRecentTailPhrase(candidate, priorText, { minWords = 2, maxWords = 4, lookbackWords = 36 } = {}) {
  const candWords = words(candidate);
  const priorWords = words(priorText);
  if (candWords.length < minWords || priorWords.length < minWords + 2) return false;

  const lb = Math.max(12, Math.min(Number(lookbackWords) || 36, 120));
  const recent = priorWords.slice(-lb);
  if (recent.length < minWords + 2) return false;

  for (let k = Math.min(maxWords, candWords.length, recent.length - 1); k >= minWords; k--) {
    const candPrefix = candWords.slice(0, k);
    if (candPrefix.length < k) continue;

    let substantial = 0;
    for (const token of candPrefix) {
      const t = String(token || '');
      if (t.length >= 5) {
        substantial += 1;
        if (substantial >= 1) break;
      }
    }
    if (substantial < 1) continue;

    const candKey = candPrefix.join(' ');
    if (!candKey) continue;

    const recentTailKey = recent.slice(-k).join(' ');
    if (recentTailKey === candKey) continue;

    const recentKey = recent.join(' ');
    if (recentKey.includes(candKey)) return true;
  }

  return false;
}

function cursorEndsWithWord(text, word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return false;
  const s = stripZeroWidthForJoin(String(text || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
  if (!s) return false;
  const m = s.match(/([A-Za-z']+)$/);
  if (!m) return false;
  return String(m[1] || '').toLowerCase() === w;
}

function looksLikeBareVerbStart(word) {
  const w = String(word || '').toLowerCase();
  if (!w) return false;
  if (!/^[a-z']+$/.test(w)) return false;
  // Inflected/obviously-not-bare forms.
  if (w.endsWith('ing') || w.endsWith('ed') || w.endsWith('s')) return false;
  // Allow common auxiliary/modals.
  const allowed = new Set([
    'would', 'could', 'should', 'might', 'may', 'can', 'will',
    'is', 'are', 'was', 'were',
    'has', 'have', 'had',
    'do', 'does', 'did',
    // Allow pronoun/determiner starters for relative clauses.
    'he', 'she', 'it', 'they', 'we', 'i', 'you',
    'the', 'a', 'an', 'this', 'that', 'these', 'those',
    'his', 'her', 'their', 'our', 'my', 'your',
    'not',
  ]);
  if (allowed.has(w)) return false;
  return true;
}

function violatesThatClauseStarterRule(textSoFar, insertion) {
  // Heuristic: if the cursor ends with "that" then starting the completion with a bare
  // base-form verb is frequently ungrammatical ("something that stand" vs "that stands"/"that would stand").
  if (!cursorEndsWithWord(textSoFar, 'that')) return false;

  const right = stripZeroWidthForJoin(String(insertion || '')).trimStart();
  if (!right) return false;

  const m = right.match(/^([A-Za-z']{1,40})\b/);
  const first = m ? String(m[1] || '') : '';
  if (!first) return false;

  return looksLikeBareVerbStart(first);
}

function prefixWords(text, n = 10) {
  const k = Math.max(1, Math.min(Number(n) || 1, 20));
  return words(text).slice(0, k);
}

function prefixKey(text, n = 3) {
  return prefixWords(text, n).join(' ');
}

function looksOverEscalatedForShortOpening(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;

  const normalized = normalizeForWordCompare(raw);
  if (!normalized) return false;

  if (/[?!]/.test(raw)) return true;

  return [
    /\b(?:sudden|suddenly|abruptly|without warning)\b/,
    /\b(?:crash|bang|slam(?:med)?|shatter(?:ed)?|explosion|gunshot|scream(?:ed)?|shriek(?:ed)?)\b/,
    /\b(?:freeze|froze|heart hammering|heart pounding|pulse racing|impossible|ozone)\b/,
    /\b(?:no answer|no response|just the faint)\b/,
    /\b(?:intruder|shadow|figure in the doorway|voice from the hall|sirens?)\b/,
  ].some((re) => re.test(normalized));
}

function quoteBalanceDepth(text, initialDepth = 0) {
  const s = String(text || '');
  let depth = Math.max(0, Math.floor(Number(initialDepth) || 0));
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

function hasOpenDialogueTail(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;

  const tail = s.slice(Math.max(0, s.length - 600));
  const quoteChars = [];
  for (let i = 0; i < tail.length; i++) {
    const ch = tail[i];
    if (ch === '"' || ch === '\u201c' || ch === '\u201d') {
      quoteChars.push(ch);
    }
  }
  if (quoteChars.length === 0) return false;

  const last = quoteChars[quoteChars.length - 1];
  if (last === '\u201c') return true;
  if (last === '\u201d') return false;

  // ASCII quotes are ambiguous; odd parity in the local tail is the least
  // surprising signal for an open dialogue cursor.
  const asciiCount = quoteChars.filter((ch) => ch === '"').length;
  return asciiCount % 2 === 1;
}

function endsWithDanglingDialogueCommaQuote(text) {
  // Detect dialogue tails like: "This," (comma inside a closed quote), which strongly implies
  // an attribution/tag is about to follow ("...," she said.). These cases benefit from Hermes.
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;

  // Require a comma immediately before the closing quote.
  // ASCII: ,"   Curly: ,”   Also tolerate single-quote dialogue: ,’ or ,'
  if (!/[,，](?:"|”)\s*$/.test(s)) return false;

  // Ensure we are not currently inside an open quote; open-quote routing is handled separately.
  const q = quoteBalanceDepth(s, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function endsWithDialogueCommaQuoteSurface(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  return /[,，](?:"|\u201d)\s*$/.test(s);
}

function endsWithDialogueSentenceQuoteSurface(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  return /[.!?\u2026](?:"|\u201d)\s*$/.test(s);
}

function startsWithSubjectlessActionAfterClosedDialogue(textSoFar, candidate) {
  const left = cleanDialogueQuoteBoundaries(String(textSoFar || '')).trimEnd();
  if (!endsWithDialogueSentenceQuoteSurface(left)) return false;

  const cand = String(candidate || '').trimStart();
  if (!cand) return false;
  if (/^(?:he|she|they|we|i|you|it)\b/i.test(cand)) return false;
  const subjectMatch = cand.match(/^([A-Z][A-Za-z'\u2019-]{1,40})\s+[a-z][A-Za-z'\u2019-]*\b/);
  if (subjectMatch && !/(?:ed|ing)$/i.test(String(subjectMatch[1] || ''))) return false;

  const first = (cand.match(/^([A-Za-z][A-Za-z'\u2019-]*)\b/) || [])[1] || '';
  if (!first) return false;
  const lower = first.toLowerCase();
  if (isLikelyDialogueAttributionVerb(lower)) return false;
  if (/^(?:then|and|but|because|as|while|when|if|before|after|with|without)\b/.test(lower)) return false;

  // Bare action after a closed quote needs a subject:
  //   "one more rule?" kissed him...
  // The model should produce "He kissed..." / "Jules kissed..." instead.
  return /(?:ed|ing)$/.test(lower);
}

function endsWithDanglingDialogueDashQuote(text) {
  // Detect dialogue tails like: "Wait—" or "No-" (dash inside a closed quote), which often
  // implies interruption/unfinished unit plus an incoming tag/narration. These cases benefit from Hermes.
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;

  // Require a dash immediately before the closing quote.
  // ASCII: -"   Curly: —” / –”   Also tolerate single-quote dialogue: -’ or -'
  if (!/[—–-](?:"|”)\s*$/.test(s)) return false;

  // Ensure we are not currently inside an open quote; open-quote routing is handled separately.
  const q = quoteBalanceDepth(s, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function endsWithOpenDialogueInterruptionDash(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  if (!/[—–-]\s*$/.test(s)) return false;
  if (!detectInsideDialogueAtCursor(s)) return false;
  if (/["”]\s*$/.test(s)) return false;
  return true;
}

function getTrailingCursorFragment(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return { fragment: '', apostrophePrefixed: false };

  const plain = s.match(/([A-Za-z]{2,})$/);
  if (plain) {
    return {
      fragment: String(plain[1] || ''),
      apostrophePrefixed: false,
    };
  }
  return { fragment: '', apostrophePrefixed: false };
}

function detectLikelyMidWordFragment(text) {
  const { fragment: frag, apostrophePrefixed } = getTrailingCursorFragment(text);
  if (!frag) return '';
  if (frag === 'I') return '';

  const lower = frag.toLowerCase();
  const len = frag.length;
  const isCapital = frag[0] === frag[0].toUpperCase();

  if (apostrophePrefixed) {
    return len >= 1 && len <= 4 ? frag : '';
  }

  // Be conservative: only treat short fragments as mid-word.
  // (Avoid false positives like "her" / "the" at normal word boundaries.)
  const blockedShort = new Set([
    'we', 'he', 'she', 'you', 'me', 'my', 'it', 'us',
    'is', 'am', 'are', 'was', 'be', 'do', 'go',
    'to', 'of', 'in', 'on', 'at', 'as', 'by', 'if', 'or', 'an', 'no', 'so', 'up',
    'the', 'and', 'but', 'for', 'not', 'our', 'her', 'his', 'who', 'had', 'has',
  ]);

  // Proper-name prefix is a common true mid-word case (e.g., "Da" -> "Daniel").
  if (isCapital && len >= 2 && len <= 5 && !['The', 'A', 'An'].includes(frag)) return frag;

  // Lowercase 3-letter words generate too many false positives here
  // (e.g. ordinary words like "sly" at a normal word boundary). Keep
  // automatic detection conservative and rely on explicit cursor metadata
  // for stronger mid-word signals when available.
  if (len === 2 && !blockedShort.has(lower)) return frag;
  return '';
}

function detectInsideDialogue(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  if (detectInsideDialogueAtCursor(s)) return true;
  return endsWithDanglingDialogueCommaQuote(s) || endsWithDanglingDialogueDashQuote(s);
  
}

function buildCursorContext(text, ctx = null) {
  const left = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!left) {
    return {
      text: left,
      startedInsideOpenDialogue: false,
      insideDialogue: false,
      hasEmptyOpenDialogue: false,
      trailingOpenDialogueDash: false,
      bareSpeakerAtCursor: null,
      danglingDialogueAttribution: false,
      resumingDialogueAfterAttribution: false,
      detectedMidWordFragment: '',
      cursorCharsIndicateMidWord: false,
      isMidWord: false,
      midWordFragment: '',
      isComplete: true,
      state: CURSOR_STATES.COMPLETE,
    };
  }

  const startedInsideOpenDialogue = detectInsideDialogueAtCursor(left);
  const trailingOpenDialogueDash = endsWithOpenDialogueInterruptionDash(left);
  const danglingDialogueAttribution = endsWithDanglingDialogueCommaQuote(left) || endsWithDanglingDialogueDashQuote(left);
  const resumingDialogueAfterAttribution = endsWithDialogueAttributionLeadIn(left);
  const insideDialogue = startedInsideOpenDialogue || danglingDialogueAttribution;
  const hasEmptyOpenDialogue = startedInsideOpenDialogue && /["“]\s*$/.test(left);
  const bareSpeakerAtCursor = extractBareSpeakerAtCursor(left, ctx);
  const detectedMidWordFragment = detectLikelyMidWordFragment(left);
  const cursorCharsIndicateMidWord =
    /[A-Za-z0-9]/.test(String(ctx?.cursorPrevChar || '')) && /[A-Za-z0-9]/.test(String(ctx?.cursorNextChar || ''));
  const isMidWord = !!detectedMidWordFragment || cursorCharsIndicateMidWord;
  const midWordFragment = isMidWord ? (detectedMidWordFragment || getTrailingCursorFragment(left).fragment || '') : '';
  const isComplete = isCursorComplete(left);

  const state = resolveCursorState({
    isComplete,
    isMidWord,
    resumingDialogueAfterAttribution,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    insideDialogue,
  });

  return {
    text: left,
    startedInsideOpenDialogue,
    insideDialogue,
    hasEmptyOpenDialogue,
    trailingOpenDialogueDash,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
    detectedMidWordFragment,
    cursorCharsIndicateMidWord,
    isMidWord,
    midWordFragment,
    isComplete,
    state,
  };
}

function repairRestartedWord(left, right) {
  const l = String(left || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  const r = String(right || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');

  const fragInfo = getTrailingCursorFragment(l);
  const frag = fragInfo.fragment;
  if (!frag) return r;

  const leading = (r.match(/^\s+/) || [''])[0];
  const body = r.slice(leading.length);
  const first = body.match(/^([A-Za-z]+)/)?.[1];
  if (!first) return r;

  if (
    first.toLowerCase().startsWith(frag.toLowerCase()) &&
    first.length > frag.length &&
    (frag.length >= 2 || fragInfo.apostrophePrefixed)
  ) {
    return `${leading}${first.slice(frag.length)}${body.slice(first.length)}`;
  }

  return r;
}

function endsWithRealSentenceTerminator(text) {
  const s = String(text || '').trim();
  // Treat unicode ellipsis (…)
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

  // If the user closed a quote right after the ellipsis ("No..."), treat it as complete.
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

  // Very short trailing-off fragments almost always want repair.
  if (ws.length < 4) return true;
  if (last2 === 'not just') return true;
  if (ELLIPSIS_TAIL_STOPWORDS.has(last)) return true;

  return false;
}

const SUSPICIOUS_OPEN_DIALOGUE_FRAGMENT_WORDS = new Set([
  'i', "i'm", "i've", "i'd", "i'll",
  'will', 'would', 'can', 'could', 'should', 'do', 'did', 'are', 'is', 'was', 'were', 'you',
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

function endsWithSceneBreakMarker(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  const lastLine = (s.split(/\n/).reverse().find((line) => String(line || '').trim()) || '').trim();
  return /^(?:\*{3,}|-{3,})$/.test(lastLine);
}

function isCursorComplete(text) {
  if (endsWithSceneBreakMarker(text)) return true;
  if (!endsWithRealSentenceTerminator(text)) return false;
  if (ellipsisTailSeemsIncomplete(text)) return false;
  const q = quoteBalanceDepth(text, 0);
  if (!q.ok) return false;
  return q.depth === 0;
}

function stripQuotedSegments(text) {
  // Remove quoted segments so narration-only checks can ignore dialogue.
  // This is intentionally simple; if quotes are unbalanced we still do something reasonable.
  let s = String(text || '');
  s = s.replace(/“[^”]*”/g, ' ');
  s = s.replace(/"[^\"]*"/g, ' ');
  return s;
}

function hasThirdPersonPovViolation(text) {
  const s = stripQuotedSegments(text);
  return /\bI\b|\bI['’](?:m|ll|ve|d)\b|\bwe\b|\bwe['’](?:re|ll|ve|d)\b|\byou\b|\byou['’](?:re|ll|ve|d)\b/i.test(s);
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

function compactTail(text, maxChars = 180) {
  const s = normalizeInlineWhitespace(String(text || ''));
  if (s.length <= maxChars) return s;
  return s.slice(s.length - maxChars);
}

function validateNoMarkdownOrRoleplay(text) {
  const s = String(text || '');
  if (!s.trim()) return { ok: false, reason: 'EMPTY' };
  if (/```|~~~/m.test(s)) return { ok: false, reason: 'MARKDOWN_FENCE' };
  if (/^\s{0,3}#{1,6}\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_HEADING' };
  if (/^\s{0,3}(?:[-*+•]|\d+\.)\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_LIST' };
  if (/^\s{0,3}>\s+\S/m.test(s)) return { ok: false, reason: 'MARKDOWN_BLOCKQUOTE' };
  if (/\[[^\]]+\]\([^\)]+\)/.test(s)) return { ok: false, reason: 'MARKDOWN_LINK' };
  if (/`{1,3}[^`\n]+`{1,3}/.test(s)) return { ok: false, reason: 'MARKDOWN_CODE' };
  if (/[*_]{1,3}[^\n]+[*_]{1,3}/.test(s)) return { ok: false, reason: 'MARKDOWN_MARKERS' };
  if (/^\s*\[[A-Z_ -]+\]\s*:/m.test(s)) return { ok: false, reason: 'LABELS' };
  return { ok: true, reason: null };
}

function validateMidWordCandidateStart(text, { isMidWord } = {}) {
  if (!isMidWord) return { ok: true, reason: null };

  // Mid-word mode: output must CONTINUE the same word.
  // Reject candidates that begin with punctuation/whitespace-only/etc.
  const cand = String(text || '').trimStart();
  if (!cand) return { ok: false, reason: 'invalid-midword-start' };
  // Allow candidates that begin with letters, or an apostrophe continuation
  // such as "'s" or "'re" which are valid mid-word continuations.
  if (/^[A-Za-z]/.test(cand)) return { ok: true, reason: null };
  if (/^[\u2019'’][A-Za-z]+/.test(cand)) return { ok: true, reason: null };
  return { ok: false, reason: 'invalid-midword-start' };
}

function startsByRepeatingSuspiciousOpenDialogueTail(candidateText, textSoFar, { startedInsideOpenDialogue = false } = {}) {
  try {
    const left = String(textSoFar || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
    if (!left || !endsWithSuspiciousOpenDialogueFragment(left, { startedInsideOpenDialogue: false })) return false;

    const lastAscii = left.lastIndexOf('"');
    const lastCurly = left.lastIndexOf('\u201c');
    const openIdx = Math.max(lastAscii, lastCurly);
    if (openIdx < 0) return false;

    const dialogueTail = left.slice(openIdx + 1).replace(/[.!?\u2026]+$/g, '').trim();
    const tailWords = words(dialogueTail);
    if (tailWords.length === 0 || tailWords.length > 3) return false;

    const cand = String(candidateText || '')
      .trimStart()
      .replace(/^(?:"|\u201c|\u201d)\s*/, '')
      .trimStart();
    const candWords = words(cand);
    if (candWords.length <= tailWords.length) return false;

    for (let i = 0; i < tailWords.length; i += 1) {
      if (String(candWords[i] || '').toLowerCase() !== String(tailWords[i] || '').toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function validateSpliceLexicalBoundary(textSoFar, insertion) {
  const left = String(textSoFar || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  const right = String(insertion || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimStart();
  if (!left || !right) return { ok: true, reason: null };

  const last = (left.match(/([A-Za-z']+)\s*$/) || [])[1]?.toLowerCase() || '';
  const first = (right.match(/^([A-Za-z']+)/) || [])[1]?.toLowerCase() || '';

  if (last === 'behind' && first === 'front') {
    return { ok: false, reason: 'behind-front-boundary' };
  }

  return { ok: true, reason: null };
}

function isPunctuationOnlyFinisherText(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (/[A-Za-z0-9]/.test(s)) return false;
  return /^["'“”‘’()[\]{}.,!?;:…—–\-\s]+$/.test(s);
}

function isClosingQuoteOnlyFinisherText(text, textSoFar) {
  const s = String(text || '').trim();
  if (!/^["\u201d']$/.test(s)) return false;

  const left = String(textSoFar || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!left || !detectInsideDialogueAtCursor(left)) return false;

  return /[.!?\u2026]\s*$/.test(left);
}

function isAttributionOnlyFinisherText(text) {
  const s = String(text || '').trim();
  if (!s) return false;

  // Strip surrounding quotes and loose punctuation
  const inner = s.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '');
  if (!inner) return false;

  const parts = inner.split(/\s+/).filter(Boolean);
  // If it's longer than a short phrase, don't consider it attribution-only.
  if (parts.length === 0 || parts.length > 3) return false;

  const last = parts[parts.length - 1].replace(/[.,!?;:…]+$/g, '').toLowerCase();
  if (DIALOGUE_ATTRIBUTION_VERBS.has(last)) return true;

  // Also accept forms like "he said" or "she said" where the last token is an attribution verb
  if (parts.length >= 2) {
    const last2 = parts[parts.length - 1].replace(/[.,!?;:…]+$/g, '').toLowerCase();
    if (DIALOGUE_ATTRIBUTION_VERBS.has(last2)) return true;
  }

  return false;
}

function startsWithDialogueAttributionOnly(text) {
  const s = String(text || '')
    .trimStart()
    .replace(/^["\u201c\u201d]\s*/, '')
    .trimStart();
  if (!s) return false;

  const subject = String.raw`(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})`;
  const re = new RegExp(
    String.raw`^${subject}\s+(?:(?:[a-z]+ly)\s+){0,2}${DIALOGUE_ATTRIBUTION_VERB_PATTERN}\b(?:\s*(?:[,.;:!?]|\s+(?:his|her|their|my|our|your)\b|$))`,
    'i'
  );
  return re.test(s);
}

function startsWithClosingQuoteAttributionCandidate(text) {
  const s = String(text || '').trimStart();
  if (!/^["\u201c\u201d]/.test(s)) return false;
  const afterQuote = s.replace(/^["\u201c\u201d]\s*/, '');
  if (!afterQuote) return false;

  const subject = String.raw`(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40}|(?:the|a|an)\s+[a-z][A-Za-z'\u2019-]{0,40})`;
  const re = new RegExp(
    String.raw`^${subject}\s+(?:(?:[a-z]+ly)\s+){0,2}${DIALOGUE_ATTRIBUTION_VERB_PATTERN}\b`,
    'i'
  );
  return re.test(afterQuote);
}

function startsWithQuotedSubjectlessActionCandidate(text) {
  const s = String(text || '').trimStart();
  if (!/^["\u201c\u201d]/.test(s)) return false;
  if (startsWithClosingQuoteAttributionCandidate(s)) return false;

  const afterQuote = s.replace(/^["\u201c\u201d]\s*/, '');
  const m = afterQuote.match(/^([a-z][A-Za-z'\u2019-]{1,40})\s+([A-Za-z][A-Za-z'\u2019-]{0,40})\b/);
  const verb = String(m?.[1] || '').toLowerCase();
  const object = String(m?.[2] || '').toLowerCase();
  if (!verb || !object) return false;

  const likelyObject = DIALOGUE_ATTRIBUTION_PRONOUNS.has(object) || ['him', 'her', 'them', 'it', 'me', 'us'].includes(object) || /^[A-Z]/.test(String(m?.[2] || ''));
  if (!likelyObject) return false;
  return ACTION_BEAT_VERBS.has(verb) || /^[a-z]+ed$/.test(verb) || IRREGULAR_PAST_VERBS.has(verb);
}

function isQuotedLowercaseSpeechContinuationCandidate(text) {
  const s = String(text || '').trim();
  if (!/^["\u201c\u201d]/.test(s)) return false;
  if (!/["\u201d']$/.test(s)) return false;
  if (startsWithClosingQuoteAttributionCandidate(s)) return false;
  if (startsWithQuotedSubjectlessActionCandidate(s)) return false;

  const afterQuote = s.replace(/^["\u201c\u201d]\s*/, '');
  return /^[a-z0-9'\u2019]/.test(afterQuote);
}

function restoreFinalQuoteForLowercaseSpeechContinuation(original, normalized) {
  const raw = String(original || '');
  let out = String(normalized || '');
  if (!isQuotedLowercaseSpeechContinuationCandidate(raw)) return out;
  if (/["\u201d']\s*$/.test(out)) return out;
  return `${out.replace(/\s+$/g, '')}"`;
}

function restoreClosingQuoteAttributionCandidate(original, normalized) {
  const raw = String(original || '');
  let out = String(normalized || '');
  if (!startsWithClosingQuoteAttributionCandidate(raw)) return out;
  if (/^\s*["\u201c\u201d]/.test(out)) {
    out = out.replace(/^\s*(["\u201c\u201d])\s*/u, '$1 ');
  } else {
    out = out.replace(/^\s*/, '" ');
  }
  out = out.replace(/^" (He|She|They|We|You)\b/, (_m, pronoun) => `" ${String(pronoun || '').toLowerCase()}`);
  out = out.replace(/["\u201d]\s*$/u, '');
  return out;
}

function shouldRejectOpenDialogueAttributionOnlyFinisher(textSoFar, candidate) {
  const left = String(textSoFar || '');
  if (!left.trim()) return false;
  if (endsWithDialogueCommaQuoteSurface(left)) return false;
  if (endsWithDanglingDialogueCommaQuote(left)) return false;
  if (endsWithDanglingDialogueDashQuote(left)) return false;
  if (!(hasOpenDialogueTail(left) || detectInsideDialogueAtCursor(left))) return false;
  if (startsWithClosingQuoteAttributionCandidate(candidate)) return false;
  return startsWithDialogueAttributionOnly(candidate);
}

function ngramOverlapFraction(a, b, n = 3) {
  const normalize = (s) => String(s || '').toLowerCase().replace(/[\s\n\r]+/g, ' ').trim();
  const sa = normalize(a);
  const sb = normalize(b);
  if (!sa || !sb) return 0;
  const grams = (s) => {
    const toks = s.split(' ');
    const out = new Set();
    for (let i = 0; i + n <= toks.length; i++) out.add(toks.slice(i, i + n).join(' '));
    return out;
  };
  const ga = grams(sa);
  const gb = grams(sb);
  if (ga.size === 0) return 0;
  let overlap = 0;
  for (const g of ga) if (gb.has(g)) overlap++;
  return overlap / ga.size;
}

const DIALOGUE_ATTRIBUTION_VERBS = new Set([
  'said', 'asked', 'answered', 'replied', 'murmured', 'muttered', 'whispered', 'breathed',
  'added', 'called', 'snapped', 'shot', 'growled', 'groaned', 'grunted', 'gasped', 'moaned', 'hissed', 'laughed', 'joked',
  'teased', 'sighed', 'admitted', 'conceded', 'warned', 'promised', 'told', 'offered',
  'demanded', 'ordered', 'insisted', 'pressed', 'urged', 'rasped', 'croaked', 'retorted', 'finished', 'chirped', 'said.', 'asked.',
]);

const DIALOGUE_ATTRIBUTION_PRONOUNS = new Set(['he', 'she', 'they', 'we', 'i', 'you']);
const DIALOGUE_ATTRIBUTION_VERB_PATTERN = String.raw`(?:said|asked|answered|replied|murmured|muttered|whispered|breathed|added|called|snapped|shot|growled|groaned|grunted|gasped|moaned|hissed|laughed|joked|teased|sighed|admitted|conceded|warned|promised|told|offered|demanded|ordered|insisted|pressed|urged|rasped|croaked|retorted|finished|chirped)`;

// Valid after closed dialogue interruption dashes:
//   "We need to talk—" Jules began, ...
// These are not normal dialogue tags, but they are valid interruption/false-start attributions.
const INTERRUPTION_ATTRIBUTION_VERBS = new Set([
  'began', 'started', 'tried', 'faltered', 'stopped', 'broke', 'cut', 'trailed', 'finished',
]);

// Conservative allowlist of action verbs that are reasonable after a bare speaker token,
// e.g. `"Move!" Jules shoved Julian...`
const ACTION_BEAT_VERBS = new Set([
  'shoved', 'grabbed', 'pulled', 'yanked', 'pushed', 'dragged', 'slammed', 'threw', 'snatched', 'jabbed'
]);

// Small set of common irregular past-tense verbs useful for attribution/action beats
const IRREGULAR_PAST_VERBS = new Set([
  'froze', 'fell', 'ran', 'stumbled', 'staggered', 'slumped', 'collapsed', 'gasped', 'choked', 'sobbed',
  'coughed', 'sat', 'stood', 'lunged', 'screeched', 'screamed', 'shouted', 'grimaced', 'jerked', 'flinched'
]);

function isLikelyDialogueAttributionVerb(word) {
  const w = String(word || '').trim().toLowerCase().replace(/[.,!?;:]+$/g, '');
  if (!w) return false;
  return DIALOGUE_ATTRIBUTION_VERBS.has(w);
}

function getPreferredDialogueQuotePair(text) {
  const s = String(text || '');
  const lastCurly = Math.max(s.lastIndexOf('“'), s.lastIndexOf('”'));
  const lastAscii = s.lastIndexOf('"');
  if (lastCurly > lastAscii) return { open: '“', close: '”' };
  return { open: '"', close: '"' };
}

export function endsWithDialogueAttributionLeadIn(text) {
  const s = String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '').trimEnd();
  if (!s) return false;
  if (endsWithRealSentenceTerminator(s)) return false;

  const tail = s.length > 220 ? s.slice(s.length - 220) : s;
  const postVerbAdverbTag = new RegExp(
    String.raw`(?:["\u201d'])\s*(?:[A-Z][A-Za-z'\u2019\-]{0,40}|he|she|they|we|i|you)\s+(?:(?:[a-z]+ly)\s+){0,2}${DIALOGUE_ATTRIBUTION_VERB_PATTERN}(?:\s+(?:[a-z]+ly)){1,2}\s*$`,
    'i'
  );
  if (postVerbAdverbTag.test(tail)) return true;
  return new RegExp(
    String.raw`(?:["”'])\s*(?:[A-Z][A-Za-z'’\-]{0,40}|he|she|they|we|i|you)\s+(?:(?:[a-z]+ly)\s+){0,2}${DIALOGUE_ATTRIBUTION_VERB_PATTERN}\s*$`,
    'i'
  ).test(tail);
}

export function repairDialogueResumeAfterAttribution(textSoFar, insertion) {
  const raw = String(insertion || '');
  if (!raw) return raw;
  if (!endsWithDialogueAttributionLeadIn(textSoFar)) return raw;

  const leading = (raw.match(/^\s*/) || [''])[0];
  let body = raw.slice(leading.length);
  if (!body) return raw;

  const bodyAfterLeadPunct = body.replace(/^[,;:–—\-]+\s*/, '');
  if (/^["“]/.test(bodyAfterLeadPunct)) {
    return `${leading}, ${bodyAfterLeadPunct}`;
  }

  body = body.replace(/^[,;:–—\-]+\s*/, '');
  if (!body) return raw;

  if (/^(?:I|I'm|I['’]m|I've|I['’]ve|I'd|I['’]d|I'll|I['’]ll|we|we're|we['’]re|we've|we['’]ve|you|you're|you['’]re|your|my|me|us|let's|let['’]s|what|why|how|who|where|when)\b/i.test(body)) {
    const { open, close } = preferredQuotePair(textSoFar);
    const terminator = /[.!?…]["”']?\s*$/.test(body) ? '' : '.';
    return `${leading} ${open}${body}${terminator}${close}`;
  }

  // Do not auto-reopen dialogue for plain narration after an attribution lead-in.
  // This path is often used for continuations like:
  //   "Why?" Julian hissed, his voice barely audible.
  // Auto-wrapping such narration into quotes creates the exact broken choice-card
  // behavior the user is seeing.
  return `${leading}, ${body}`;
}

function validateDialogueAttributionCandidateStart(text, { textSoFar = '', bareSpeakerAtCursor = null, danglingDialogueAttribution = false, ctx } = {}) {
  const speakerName = String(bareSpeakerAtCursor?.speakerName || '').trim();
  const needsDialogueTag = !speakerName && danglingDialogueAttribution === true;
  if (!speakerName && !needsDialogueTag) return { ok: true, reason: null };
  const leftEndsWithDialogueDashQuote = endsWithDanglingDialogueDashQuote(textSoFar);

  const cand = String(text || '').trimStart();
  if (!cand) return { ok: false, reason: 'invalid-attribution-start' };

  // If the LEFT context ends inside an open quote and the candidate begins
  // with a lowercase token, it's very likely a continuation of dialogue
  // (e.g. TEXT SO FAR: '"We're' + CANDIDATE: ' heading to...'). In that
  // case, do not treat the candidate as an attribution start.
  try {
    const leftRaw = String(textSoFar || '');
    const leftEndsInOpenQuote = /["“][^"“]*$/.test(leftRaw);
    if (leftEndsInOpenQuote) {
      const mCont = String(cand || '').match(/^\s*([a-z0-9'’])/);
      if (mCont) return { ok: true, reason: null };
    }
  } catch (e) {}

  // If the caller requires a dialogue-tag (danglingDialogueAttribution) and
  // the candidate starts with a bare determiner or demonstrative, reject it.
  // This avoids accepting noun-phrase continuations like "a distraction"
  // which are not valid attributions after a trailing dialogue comma.
  if (danglingDialogueAttribution === true) {
    if (/^(?:a|an|the|this|that|these|those)\b/i.test(cand)) {
      if (/^(?:a|an|the)\s+[a-z][A-Za-z'\u2019\-]{0,40}\s+[A-Za-z][A-Za-z'\u2019\-]{0,40}\b/i.test(cand)) {
        const articleSubject = cand.match(/^(?:a|an|the)\s+([a-z][A-Za-z'\u2019\-]{0,40})\s+([A-Za-z][A-Za-z'\u2019\-]{0,40})\b/i);
        const verb = String(articleSubject?.[2] || '').toLowerCase();
        if (isLikelyDialogueAttributionVerb(verb)) return { ok: true, reason: null };
      }
      return { ok: false, reason: 'needs-attribution-after-dialogue-comma' };
    }
  }

  // If the left side ends with an interruption dash inside a closed quote,
  // another speaker may validly cut in with a quoted completion:
  //   "One, two-" "Three," Jules finished.
  if (leftEndsWithDialogueDashQuote && /^["\u201c]/.test(cand)) {
    if (/^["\u201c]\s*[\u2014\u2013-]\s*["\u201d]/.test(cand)) {
      return { ok: false, reason: 'quoted-dash-repeat-after-dialogue-dash' };
    }
    const quotedCutIn = cand.match(/^["\u201c][^"\u201d]{1,80}["\u201d]\s*([A-Za-z][A-Za-z'\u2019\-]{0,40}|he|she|they|we|i|you)?\s*([A-Za-z][A-Za-z'\u2019\-]{0,40})?/);
    const firstAfterQuote = String(quotedCutIn?.[1] || '');
    const secondAfterQuote = String(quotedCutIn?.[2] || '').toLowerCase();
    if (!firstAfterQuote) return { ok: true, reason: null };
    if (DIALOGUE_ATTRIBUTION_PRONOUNS.has(firstAfterQuote.toLowerCase()) && (isLikelyDialogueAttributionVerb(secondAfterQuote) || INTERRUPTION_ATTRIBUTION_VERBS.has(secondAfterQuote))) {
      return { ok: true, reason: null };
    }
    if (/^[A-Z]/.test(firstAfterQuote) && (isLikelyDialogueAttributionVerb(secondAfterQuote) || INTERRUPTION_ATTRIBUTION_VERBS.has(secondAfterQuote))) {
      return { ok: true, reason: null };
    }
  }

  // If the left side already contains a closed quote plus a speaker name,
  // reopening dialogue immediately is almost always a speaker/attribution mistake.
  if (/^["“]/.test(cand)) return { ok: false, reason: 'reopened-quote-after-speaker' };

  if (speakerName) {
    const cleaned = cand.replace(/^[,;:–—\-]*\s*/, '');
    if (!cleaned) return { ok: false, reason: 'bare-speaker-needs-continuation' };

    // The quote has already closed before the speaker token in TEXT SO FAR.
    // A valid finisher here should continue with attribution or an action beat,
    // not resume/re-close the spoken line.
    if (/["“”]/.test(cleaned)) return { ok: false, reason: 'bare-speaker-quote-continuation' };

    if (
      startsByRepeatingTailWords(cleaned, textSoFar, 2) ||
      startsByRepeatingRecentTailPhrase(cleaned, textSoFar, { minWords: 2, maxWords: 6, lookbackWords: 28 })
    ) {
      return { ok: false, reason: 'bare-speaker-repeats-tail' };
    }

    const mBare = cleaned.match(/^([A-Za-z][A-Za-z'’\-]{0,40})(?:\s+([A-Za-z][A-Za-z'’\-]{0,40}))?/);
    const firstWord = String(mBare?.[1] || '').toLowerCase();
    const secondWord = String(mBare?.[2] || '').toLowerCase();
    const blocked = new Set([
      'and', 'but', 'or', 'so', 'yet', 'for', 'nor',
      'a', 'an', 'the', 'this', 'that', 'these', 'those',
      'he', 'she', 'they', 'we', 'i', 'you',
      'to',
      'just', 'maybe', 'really', 'simply', 'only', 'probably', 'definitely', 'almost',
      'sort', 'kind',
    ]);

    if (isLikelyDialogueAttributionVerb(firstWord)) return { ok: true, reason: null };
    if (/^[a-z]+ly$/.test(firstWord) && isLikelyDialogueAttributionVerb(secondWord)) return { ok: true, reason: null };
    if (/^(?:was|were|is|are|has|have|had|looks|looked|glances|glanced|stares|stared|nods|nodded|smiles|smiled|laughs|laughed|grimaces|grimaced|swallows|swallowed|rubs|rubbed|leans|leaned|turns|turned|steps|stepped|moves|moved|pauses|paused|hesitates|hesitated)\b/.test(firstWord)) {
      return { ok: true, reason: null };
    }
    // Allow a small conservative set of action beats after a bare speaker token,
    // e.g. `"Move!" Jules shoved Julian back...` — treat these as valid continuations.
    if (ACTION_BEAT_VERBS.has(firstWord)) return { ok: true, reason: null };
    // Also accept generic past-tense verb + proper-name/pronoun (e.g. "shoved Julian", "pulled him").
    if (/^[a-z]+ed$/.test(firstWord) && (DIALOGUE_ATTRIBUTION_PRONOUNS.has(secondWord) || (mBare?.[2] && /^[A-Z]/.test(mBare[2])) || ['his','her','their','our','my','your'].includes(secondWord))) {
      return { ok: true, reason: null };
    }
    // Accept common irregular past-tense verbs (e.g. "froze").
    if (IRREGULAR_PAST_VERBS.has(firstWord)) return { ok: true, reason: null };
    // Accept contractions like "didn't" as valid attribution starts (e.g., "didn't need to...").
    if (/^[a-z]+n['’]t$/.test(firstWord)) return { ok: true, reason: null };
    if (blocked.has(firstWord)) return { ok: false, reason: 'bare-speaker-bad-continuation' };
    return { ok: false, reason: 'bare-speaker-bad-continuation' };
  }

  if (needsDialogueTag) {
    const cleaned = cand.replace(/^[,;:–—\-]*\s*/, '');
    if (!cleaned) return { ok: false, reason: 'needs-attribution-after-dialogue-comma' };

    const m2 = cleaned.match(/^([A-Za-z][A-Za-z'’\-]{0,40})(?:\s+([A-Za-z][A-Za-z'’\-]{0,40}))?/);
    const firstWord = String(m2?.[1] || '');
    const secondWord = String(m2?.[2] || '');
    const firstLower = firstWord.toLowerCase();
    const secondLower = secondWord.toLowerCase();
    const knownNames = new Set(knownCharacterNamesFromCtx(ctx).map((n) => String(n || '').toLowerCase()));

    if (isLikelyDialogueAttributionVerb(firstLower)) {
      return { ok: true, reason: null };
    }

    if (DIALOGUE_ATTRIBUTION_PRONOUNS.has(firstLower)) {
      // Accept common pronoun-led attributions where the second token is a
      // canonical dialogue-verb or a past-tense verb (e.g. "he rasped").
      if (isLikelyDialogueAttributionVerb(secondLower)) return { ok: true, reason: null };
      if (leftEndsWithDialogueDashQuote && INTERRUPTION_ATTRIBUTION_VERBS.has(secondLower)) return { ok: true, reason: null };
      if (/^[a-z]+ed$/.test(secondLower)) return { ok: true, reason: null };
      return { ok: false, reason: 'pronoun-without-dialogue-verb' };
    }

    // Allow a simple proper-name attribution even when the speaker is not in the
    // explicit character list. The model often uses a valid local name that the
    // request context does not include, and rejecting that forces a worse creative fallback.
    if (/^[A-Z]/.test(firstWord) && isLikelyDialogueAttributionVerb(secondLower)) {
      return { ok: true, reason: null };
    }

    if (/^[A-Z]/.test(firstWord) && leftEndsWithDialogueDashQuote && INTERRUPTION_ATTRIBUTION_VERBS.has(secondLower)) {
      return { ok: true, reason: null };
    }

    if (knownNames.has(firstLower)) {
      return (isLikelyDialogueAttributionVerb(secondLower) || (leftEndsWithDialogueDashQuote && INTERRUPTION_ATTRIBUTION_VERBS.has(secondLower)))
        ? { ok: true, reason: null }
        : { ok: false, reason: 'name-without-dialogue-verb' };
    }

    return { ok: false, reason: 'needs-attribution-after-dialogue-comma' };
  }

  const m = cand.match(/^[,;:–—\-]*\s*([A-Za-z][A-Za-z'’\-]{0,40})\b/);
  if (!m) return { ok: true, reason: null };

  const firstWord = String(m[1] || '');
  if (!firstWord) return { ok: true, reason: null };

  const knownNames = knownCharacterNamesFromCtx(ctx);
  for (const n of knownNames) {
    if (String(n).toLowerCase() === firstWord.toLowerCase()) {
      return { ok: false, reason: 'speaker-name-restart' };
    }
  }

  return { ok: true, reason: null };
}

function looksLikeNarrativeCommaContinuation(textSoFar, candidate) {
  const left = String(textSoFar || '').trimEnd();
  const cand = String(candidate || '').trimStart();
  if (!left || !cand || !/^,/.test(cand)) return false;
  if (/[.!?…]["”']?$/.test(left)) return false;

  const afterComma = cand.replace(/^,\s*/, '');
  if (!afterComma) return false;
  if (/^["“]/.test(afterComma)) return false;

  // Valid clause attachments we want to keep:
  // - participial continuations: ", casting long shadows..."
  // - light subordinate/prepositional attachments: ", as ..." / ", while ..." / ", with ..."
  if (/^[a-z][a-z'’\-]{2,}ing\b/.test(afterComma)) return true;
  if (/^(?:his|her|their|its|the|a|an)\b/i.test(afterComma)) return true;
  if (/^(?:as|while|with|without|before|after|when)\b/.test(afterComma)) return true;

  return false;
}

function validateLeadingContinuationPunctuation(text, {
  textSoFar = '',
  bareSpeakerAtCursor = null,
  danglingDialogueAttribution = false,
  resumingDialogueAfterAttribution = false,
  startedInsideOpenDialogue = false,
  cursorState = '',
} = {}) {
  const cand = String(text || '').trimStart();
  if (!cand) return { ok: true, reason: null };

  // Leading comma continuations are only valid in a narrow set of splice states,
  // such as closed-quote speaker attributions. In plain narrative mid-sentence
  // tails like "Jules simply nodded", accepting ", we need to..." creates a
  // visible comma splice that the later join logic cannot repair.
  if (/^,/.test(cand)) {
    if (bareSpeakerAtCursor) return { ok: true, reason: null };
    if (danglingDialogueAttribution) return { ok: false, reason: 'leading-comma-after-dialogue-comma' };
    if (resumingDialogueAfterAttribution) {
      const afterComma = cand.replace(/^,\s*/, '');
      if (/^["“]/.test(afterComma)) return { ok: false, reason: 'leading-comma-reopens-dialogue-after-attribution' };
      return { ok: true, reason: null };
    }
    if (startedInsideOpenDialogue) {
      if (cursorState === CURSOR_STATES.MID_DIALOGUE) return { ok: true, reason: null };
      return { ok: false, reason: 'leading-comma-in-open-dialogue' };
    }
    if (looksLikeNarrativeCommaContinuation(textSoFar, cand)) return { ok: true, reason: null };
    return { ok: false, reason: 'leading-comma-splice' };
  }

  return { ok: true, reason: null };
}

function looksLikeDialogueCommaAttribution(text) {
  const cand = String(text || '').trimStart().replace(/^[,;:\u2013\u2014\-]*\s*/, '');
  if (!cand) return false;
  if (/^["\u201c]/.test(cand)) return false;

  const m = cand.match(/^([A-Za-z][A-Za-z'\u2019\-]{0,40})(?:\s+([A-Za-z][A-Za-z'\u2019\-]{0,40}))?(?:\s+([A-Za-z][A-Za-z'\u2019\-]{0,40}))?/);
  const first = String(m?.[1] || '');
  const second = String(m?.[2] || '');
  const third = String(m?.[3] || '');
  const firstLower = first.toLowerCase();
  const secondLower = second.toLowerCase();
  const thirdLower = third.toLowerCase();

  if (isLikelyDialogueAttributionVerb(firstLower)) return true;
  if (DIALOGUE_ATTRIBUTION_PRONOUNS.has(firstLower) && isLikelyDialogueAttributionVerb(secondLower)) return true;
  if (DIALOGUE_ATTRIBUTION_PRONOUNS.has(firstLower) && /^[a-z]+ed$/.test(secondLower)) return true;
  if (DIALOGUE_ATTRIBUTION_PRONOUNS.has(firstLower) && secondLower === 'pointed' && thirdLower === 'out') return true;
  if (/^[A-Z]/.test(first) && isLikelyDialogueAttributionVerb(secondLower)) return true;
  if (/^[A-Z]/.test(first) && /^[a-z]+ed$/.test(secondLower)) return true;
  if (/^[A-Z]/.test(first) && secondLower === 'pointed' && thirdLower === 'out') return true;
  if (/^(?:a|an|the)$/i.test(firstLower) && second && isLikelyDialogueAttributionVerb(thirdLower)) return true;
  if (/^[a-z]+ly$/.test(firstLower) && isLikelyDialogueAttributionVerb(secondLower)) return true;
  return false;
}

function looksLikeOrphanDialogueCloseFragment(text, textSoFar = '') {
  const left = String(textSoFar || '');
  if (detectInsideDialogueAtCursor(left)) return false;

  const cand = String(text || '').trimStart();
  if (!cand) return false;

  // Missing opening quote at candidate start:
  //   Me," Jules breathed...
  //   always," he said...
  return /^[A-Za-z0-9'\u2019-]+(?:\s+[A-Za-z0-9'\u2019-]+){0,10}\s*[,?!.]\s*["\u201d']\s*(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z]/.test(cand);
}

function repairBareSpeakerTrailingQuoteCandidate(text, { bareSpeakerAtCursor = null } = {}) {
  const raw = String(text || '');
  if (!raw || !bareSpeakerAtCursor) return raw;

  const trimmed = raw.replace(/[\t ]+$/g, '');
  if (!/["”']$/.test(trimmed)) return raw;

  const body = trimmed.slice(0, -1);
  if (!body.trim()) return raw;
  if (/["“”']/.test(body)) return raw;

  return body;
}

function validateEndsCleanly(text, { startedInsideOpenDialogue, allowLeftOpenQuotes } = {}) {
  const s = String(text || '').trim();
  if (!s) return { ok: false, reason: 'EMPTY' };
  // Distinguish truly-unsafe endings from "missing terminator" so we can
  // repair the common safe case locally (no retry), while still rejecting
  // structurally unsafe endings (connector / open quote).
  if (!endsWithRealSentenceTerminator(s)) {
    if (/[,;:–—-]\s*$/.test(s)) return { ok: false, reason: 'DANGLING_PUNCT' };
    // Open quote at the end: do not patch with punctuation; it's not a finished sentence.
    if (/["“]\s*$/.test(s)) return { ok: false, reason: 'OPEN_QUOTE' };
    return { ok: false, reason: 'NO_TERMINATOR' };
  }
  const q = quoteBalanceDepth(s, startedInsideOpenDialogue ? 1 : 0);
  if (!q.ok) return { ok: false, reason: 'QUOTE_MALFORMED' };
  if (q.depth !== 0 && endsWithSuspiciousOpenDialogueFragment(s, { startedInsideOpenDialogue })) {
    return { ok: false, reason: 'DIALOGUE_CUTOFF' };
  }
  // Quote closure:
  // - If we started inside open dialogue, allow leaving the quote open by default
  //   (do NOT auto-append punctuation/quotes; we'll handle dialogue closure later).
  // - Otherwise, keep strict quote closure to avoid introducing stray open quotes.
  // You can override via ALLOW_LEFT_OPEN_QUOTES=1/0.
  const allowLeftOpen =
    typeof allowLeftOpenQuotes === 'boolean'
      ? allowLeftOpenQuotes
      : envBool('ALLOW_LEFT_OPEN_QUOTES', startedInsideOpenDialogue === true);
  if (allowLeftOpen && q.depth !== 0 && /["“”]/.test(s)) return { ok: false, reason: 'QUOTE_LEFT_OPEN_AFTER_QUOTE_USE' };
  if (!allowLeftOpen && q.depth !== 0) return { ok: false, reason: 'QUOTE_LEFT_OPEN' };
  if (/[—,]\s*$/.test(s)) return { ok: false, reason: 'DANGLING_PUNCT' };

  const dangling = endsWithDanglingClause(s);
  if (dangling) return { ok: false, reason: dangling };

  return { ok: true, reason: null };
}

function repairNoTerminatorCandidate(text, { startedInsideOpenDialogue = false } = {}) {
  const raw = String(text || '').replace(/[\t \u200B]+$/g, '');
  if (!raw) return null;
  if (endsWithRealSentenceTerminator(raw)) return raw;

  if (startedInsideOpenDialogue && /,["”']\s*$/.test(raw)) {
    return raw.replace(/,(["”'])\s*$/g, '.$1');
  }

  // Deterministic local terminator repair.
  // Only patch when the ending is structurally safe (i.e., not already terminated,
  // not trailing a connector, and not ending on an opening quote).
  if (endsWithDanglingClause(raw, { allowMissingTerminator: true })) return null;
  if (/[,;:–—-]\s*$/.test(raw)) return null;
  if (/["“]\s*$/.test(raw)) return null;

  // If the candidate ends with a closing quote, prefer '.' before the quote.
  // Note: we intentionally do NOT treat plain '"' as a safe closing quote.
  if (/[”’']\s*$/.test(raw)) return raw.replace(/([”’'])\s*$/g, '.$1');

  return `${raw}.`;
}

function repairDanglingCommaCandidate(text) {
  const raw = String(text || '').replace(/[\t \u200B]+$/g, '');
  if (!raw || !/,\s*$/.test(raw)) return null;
  if (words(raw).length < 4) return null;

  const fixed = raw.replace(/,\s*$/g, '.');
  if (!fixed || fixed === raw) return null;
  return fixed;
}

function repairStrayFinalQuoteCandidate(text, { startedInsideOpenDialogue = false } = {}) {
  const raw = String(text || '').replace(/[\t \u200B]+$/g, '');
  if (!raw || startedInsideOpenDialogue) return null;
  if (!/[.!?…]\s*["”']\s*$/.test(raw)) return null;

  const stripped = raw.replace(/([.!?…])\s*["”']\s*$/g, '$1');
  if (!stripped || stripped === raw) return null;
  if (/["“”']/.test(stripped)) return null;

  const v = validateEndsCleanly(stripped, {
    startedInsideOpenDialogue: false,
    allowLeftOpenQuotes: false,
  });
  return v.ok ? stripped : null;
}

function validateOrRepairEndsCleanly(text, { startedInsideOpenDialogue, allowLeftOpenQuotes } = {}) {
  const v = validateEndsCleanly(text, { startedInsideOpenDialogue, allowLeftOpenQuotes });
  if (v.ok) return { ok: true, reason: null, text: String(text || ''), repaired: false };

  if (!startedInsideOpenDialogue && (v.reason === 'QUOTE_LEFT_OPEN' || v.reason === 'QUOTE_LEFT_OPEN_AFTER_QUOTE_USE')) {
    const quoteFixed = repairStrayFinalQuoteCandidate(text, { startedInsideOpenDialogue });
    if (quoteFixed) return { ok: true, reason: null, text: quoteFixed, repaired: true };
  }

  if (startedInsideOpenDialogue && (v.reason === 'QUOTE_LEFT_OPEN' || v.reason === 'QUOTE_LEFT_OPEN_AFTER_QUOTE_USE')) {
    const raw = String(text || '').replace(/[\t \u200B]+$/g, '');
    if (raw && endsWithRealSentenceTerminator(raw) && !/["\u201c\u201d]/.test(raw)) {
      const closed = `${raw}"`;
      const vClosed = validateEndsCleanly(closed, {
        startedInsideOpenDialogue,
        allowLeftOpenQuotes: false,
      });
      if (vClosed.ok) return { ok: true, reason: null, text: closed, repaired: true };
    }
  }

  if (v.reason === 'DANGLING_PUNCT') {
    const commaFixed = repairDanglingCommaCandidate(text);
    if (commaFixed) {
      const vComma = validateEndsCleanly(commaFixed, { startedInsideOpenDialogue, allowLeftOpenQuotes });
      if (vComma.ok) return { ok: true, reason: null, text: commaFixed, repaired: true };
    }
  }

  if (v.reason !== 'NO_TERMINATOR') {
    return { ok: false, reason: v.reason || 'BAD_END', text: String(text || ''), repaired: false };
  }

  const repaired = repairNoTerminatorCandidate(text, { startedInsideOpenDialogue });
  if (!repaired) return { ok: false, reason: 'NO_TERMINATOR', text: String(text || ''), repaired: false };

  const v2 = validateEndsCleanly(repaired, { startedInsideOpenDialogue, allowLeftOpenQuotes });
  if (!v2.ok) return { ok: false, reason: v2.reason || 'BAD_END', text: String(text || ''), repaired: false };
  return { ok: true, reason: null, text: repaired, repaired: true };
}

function cursorRepairSatisfiesState(text, { startedInsideOpenDialogue = false, bareSpeakerAtCursor = null, insertionText = '' } = {}) {
  if (bareSpeakerAtCursor) {
    return validateEndsCleanly(String(insertionText || ''), {
      startedInsideOpenDialogue: false,
      allowLeftOpenQuotes: false,
    }).ok;
  }
  if (!startedInsideOpenDialogue) return isCursorComplete(text);
  const target = normalizeInlineWhitespacePreserveLeading(String(insertionText || text || ''), {
    startedInsideOpenDialogue: true,
  });
  return validateEndsCleanly(target, {
    startedInsideOpenDialogue: true,
    allowLeftOpenQuotes: false,
  }).ok;
}

function looksLikePromptLeakOrCard(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (/\bTEXT\s+SO\s+FAR\b/i.test(s)) return true;
  if (/LAST\s+COMPLETE\s+PARAGRAPH|CURRENT\s+PARAGRAPH\s*\(cursor\s+anchored\)/i.test(s)) return true;
  // Models sometimes echo our internal instruction headings as "card" lines.
  if (/^\s*(?:FORMAT|PACING|CHAPTER\s+OPENING|OPENING\s+PHASE|BASELINE\s+PROSE|DIALOGUE\s+ANCHOR|RETRY)\b\s*[:\-]/im.test(s)) return true;
  if (/^\s*Hard\s+length\s+rule\b\s*[:\-]/im.test(s)) return true;
  return false;
}

function simpleHtmlToPlainText(html) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  s = s.replace(/<\s*br\s*\/?>/gi, '\n');
  s = s.replace(/<\s*\/(p|div|h\d|li|blockquote)\s*>/gi, '\n');
  s = s.replace(/<\s*(p|div|h\d|li|blockquote)[^>]*>/gi, '');
  s = s.replace(/<[^>]+>/g, '');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
  s = s.replace(/\r\n/g, '\n');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

export function getTextSoFarFromBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const stripZeroWidth = (s) => String(s || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');

  const textSoFar = stripZeroWidth(String(b.textSoFar || '')).trim();
  if (textSoFar) return normalizeInlineWhitespace(textSoFar);

  const chapterPlain = stripZeroWidth(simpleHtmlToPlainText(b.chapterContent || ''));
  return normalizeInlineWhitespace(chapterPlain);
}

// Always returns the FULL chapter plain text from chapterContent (HTML), regardless
// of whether the client sent a truncated cursor window in textSoFar.
export function getChapterPlainTextFromBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const stripZeroWidth = (s) => String(s || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');
  const chapterPlain = stripZeroWidth(simpleHtmlToPlainText(b.chapterContent || ''));
  return normalizeInlineWhitespace(chapterPlain);
}

export function buildStoryContextFromBody(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};

  const rawOutput = b.rawOutput === true || String(b.rawOutput || '').toLowerCase() === 'true' || String(b.rawOutput || '') === '1';

  const title = String(b.title || '').trim();
  const chapterDescription = String(b.description || '').trim();
  const tone = String(b.tone || '').trim();
  const writingStyle = String(b.writingStyle || '').trim();
  const customStyle = String(
    b.customWritingStyle ||
      b.customStyle ||
      b.customStyleOverride ||
      b.customStyleRules ||
      b.customStyleText ||
      b.customStyleRaw ||
      b.customStyleValue ||
      b.customStyleSpec ||
      ''
  ).trim();

  const location = String(b.location || '').trim();
  const background = String(b.background || '').trim();

  function hasProperNounSignal(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    // Heuristic: contains a capitalized token that isn't just sentence-initial "A"/"The".
    const m = t.match(/\b([A-Z][a-z]{2,}|[A-Z]{2,})\b/g);
    if (!m) return false;
    return m.some((w) => !['The', 'A', 'An'].includes(w));
  }

  function compressGenericPlace(s) {
    const raw = String(s || '').trim();
    if (!raw) return '';
    if (raw.length <= 42) return raw;
    if (hasProperNounSignal(raw)) return raw;

    let t = raw;
    t = t.replace(/^\s*(a|an|the)\s+/i, '');
    t = t.replace(/\s+(in|within)\s+(the\s+)?(u\.?s\.?a\.?|u\.?s\.?|usa|united\s+states|america)\b\s*$/i, '');
    t = t.replace(/\b(somewhere|someplace)\b\s*/gi, '');
    t = t.replace(/\s+/g, ' ').trim();

    // If we removed too much, fall back to original.
    if (t.length < 10) return raw;
    return t;
  }

  function compressGenericBackground(s) {
    const raw = String(s || '').trim();
    if (!raw) return '';
    if (raw.length <= 90) return raw;
    if (hasProperNounSignal(raw)) return raw;
    // Avoid dragging long generic background prose into the prompt verbatim.
    // Keep it as a hint; the chapter description can carry full intent.
    let t = raw;
    t = t.replace(/\s+/g, ' ').trim();
    // Clip to a compact hint window.
    if (t.length > 140) t = t.slice(0, 140).replace(/\s+\S*$/, '').trim();
    return t;
  }

  const locationHint = compressGenericPlace(location);
  const backgroundHint = compressGenericBackground(background);

  const sceneAnchorRaw = (() => {
    const direct = b.sceneAnchor ?? b.scene ?? b.sceneSummary ?? b.sceneContext ?? b.sceneLines;
    if (Array.isArray(direct)) return direct.map((x) => String(x || '')).join('\n');
    if (direct && typeof direct === 'object') {
      try {
        return String(direct.text || direct.value || direct.summary || '').trim();
      } catch {
        return '';
      }
    }
    return String(direct || '').trim();
  })();

  const sceneLines = (() => {
    const s = String(sceneAnchorRaw || '').trim();
    if (s) return s;

    const parts = [];
    const loc = String(locationHint || location || '').trim();
    const bg = String(backgroundHint || '').trim();
    if (loc) parts.push(`- Location: ${loc}`);
    if (bg) parts.push(`- Context: ${bg}`);
    return parts.join('\n');
  })();

  const characters = Array.isArray(b.characters) ? b.characters : [];
  const characterLines = characters
    .map((c) => {
      const name = String(c?.name || '').trim();
      const desc = String(c?.description || '').trim();
      if (!name && !desc) return '';
      if (!desc) return `- ${name}`;
      return `- ${name}: ${desc}`;
    })
    .filter(Boolean)
    .join('\n');

  const knownProperPhrases = uniqueStrings([
    ...extractKnownProperPhrasesFromText(title),
    ...extractKnownProperPhrasesFromText(chapterDescription),
    ...extractKnownProperPhrasesFromText(location),
    ...extractKnownProperPhrasesFromText(background),
    ...extractKnownProperPhrasesFromText(sceneLines),
    ...characters.map((c) => String(c?.name || '').trim()).filter((name) => /\s/.test(name)),
  ], { limit: 80 });

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  // Distinguish between:
  // - field missing: presence should be inferred (or left unconstrained)
  // - field provided as []: explicit "no one present"
  const presentCharactersProvided = hasOwn(b, 'presentCharacters');
  const presentCharactersRaw = presentCharactersProvided ? b.presentCharacters : undefined;
  const presentCharacters = Array.isArray(presentCharactersRaw) ? presentCharactersRaw : [];
  const presentCharacterLines = presentCharacters
    .map((c) => {
      const name = String(c?.name || '').trim();
      const desc = String(c?.description || '').trim();
      if (!name && !desc) return '';
      if (!desc) return `- ${name}`;
      return `- ${name}: ${desc}`;
    })
    .filter(Boolean)
    .join('\n');

  const isAdultContent =
    String(writingStyle || '').toLowerCase() === 'explicit' ||
    /\b(explicit|adult|nsfw|uncensored|violent|graphic)\b/i.test(String(customStyle || ''));

  const povThirdPerson = (() => {
    const ws = String(writingStyle || '');
    const cs = String(customStyle || '');
    if (/\b(first\s*person|1st\s*person)\b/i.test(ws) || /\b(first\s*person|1st\s*person)\b/i.test(cs)) return false;
    if (/\b(third\s*person|3rd\s*person)\b/i.test(ws) || /\b(third\s*person|3rd\s*person)\b/i.test(cs)) return true;
    return false;
  })();

  const cursorPrevChar = (typeof b.cursorPrevChar === 'string' || typeof b.cursorPrevChar === 'number') ? String(b.cursorPrevChar) : '';
  const cursorNextChar = (typeof b.cursorNextChar === 'string' || typeof b.cursorNextChar === 'number') ? String(b.cursorNextChar) : '';
  const isMidWord = b.isMidWord === true || String(b.isMidWord || '').toLowerCase() === 'true' || String(b.isMidWord || '') === '1';
  const midWordFragment = (typeof b.midWordFragment === 'string' || typeof b.midWordFragment === 'number') ? String(b.midWordFragment) : '';
  const midBranch = b.midBranch === true || String(b.midBranch || '').toLowerCase() === 'true' || String(b.midBranch || '') === '1';

  return {
    title,
    chapterDescription,
    tone,
    writingStyle,
    customStyle,
    location,
    locationHint,
    background,
    backgroundHint,
    sceneLines,
    knownProperPhrases,
    characters,
    characterLines,
    presentCharacters,
    presentCharacterLines,
    presentCharactersProvided,
    isAdultContent,
    povThirdPerson,
    cursorPrevChar,
    cursorNextChar,
    isMidWord,
    midWordFragment,
    midBranch,
    rawOutput,
  };
}

function getStyleMode(ctx) {
  const ws = String(ctx?.writingStyle || '').trim();
  const wsLower = ws.toLowerCase();
  const hasCustomStyle = !!String(ctx?.customStyle || '').trim();
  const isDefaultWritingStyle = !ws || wsLower === 'default';
  return { ws, hasCustomStyle, isDefaultWritingStyle };
}

function shouldApplyHouseProseRules(ctx) {
  const m = getStyleMode(ctx);
  return m.isDefaultWritingStyle && !m.hasCustomStyle;
}

function finisherSystem({ isAdultContent } = {}) {
  const adultLine = isAdultContent
    ? 'Adult content mode is active. Do not sanitize violence, sex, or physical detail.'
    : '';

  return [
    adultLine,
    'You are a sentence finisher for a story-writing app.',
    'Return ONLY the exact text to insert at the cursor.',
    'Do NOT add labels, explanations, or Markdown.',
    'Continue naturally from the cursor and stop at a natural pause or sentence end.',
  ]
    .filter(Boolean)
    .join('\n');
}

function hermesRepairSystem({ startedInsideOpenDialogue, isAdultContent, applyHouseProseRules = true }) {
  const adultLine = isAdultContent
    ? 'Adult content mode is active. Do not sanitize violence, sex, or physical detail.'
    : '';

  const proseDiscipline = applyHouseProseRules
    ? [
        'Prose discipline (DEFAULT style only):',
        '- Match the surrounding prose (cadence, tone, and level of detail).',
        '- Show action.',
      ].join('\n')
    : '';

  const base = [
    'You are an uncensored creative writer.',
    'Return ONLY the text to insert at the cursor.',
    'If Style rules (PRIMARY) are present in the context block, follow them as authoritative.',
    '',
    'INTERNAL DECISION PROCESS (do not reveal):',
    '- Privately generate 5 ways the sentence could be completed using different wording and approaches.',
    '- Variations must differ in framing / mechanics / cognitive resolution — NOT story facts.',
    '- Select the option that best preserves local coherence and not predictability.',
    '- Output ONLY the chosen completion.',
    '- Do NOT mention alternatives or this process.',
    '',
    'Divergence guidance (internal only):',
    '- Candidate completions should explore different resolution mechanics, such as:',
    '  • internal reflection',
    '  • perceptual/sensory resolution',
    '  • micro-action closure',
    '  • speech/response dynamics',
    '  • constraint/state acknowledgement',
    '- Do NOT explicitly label these. Use them only to vary structure.',
    '',
    'Hard rules:',
    '- Continue exactly from the cursor (no restart)',
    '- Use previous text for context but do NOT rewrite, paraphrase, or repeat it',
    '- Keep names/pronouns/POV consistent with previous text',
    '- Finish exactly ONE sentence and stop (end with . ! ?; closing quotes allowed)',
    '- Do NOT advance the scene beyond that sentence',
    '- Names rule: When you need a location/institution/team, use a specific realistic-sounding name (real is OK; otherwise invent one like "University of Riverton", "Westbridge State University", or "Bennett University"). Avoid placeholders like "XYZ University" or "Blue University".',
    '- No meta commentary, labels, or formatting',
    '- NO Markdown of any kind: no bullets, numbered lists, headings, blockquotes, links, backticks, or code fences',
    '- Do NOT output any part of the existing text again',
    '- If your output begins by repeating the last words of TEXT SO FAR, that is a failure: vary your opening immediately from the cursor',
    '',
    proseDiscipline,
    '',
    'Dialogue behavior (when dialogue occurs):',
    '- Favour natural, impulsive speech rather than polished or rhetorically perfect lines.',
    '- Mild social awkwardness, bluntness, or poorly filtered remarks are acceptable when true to the character.',
    '- Prioritise authenticity of character attributes over neatness or symmetry.',
    '',
    adultLine,
    '',
    startedInsideOpenDialogue
      ? [
          'The cursor is inside an open quote.',
          'Continue the SAME speaker. You may close the already-open quote before you stop, but it is not required.',
          'Do NOT add narration outside the quote.',
        ].join('\n')
      : 'If you open a quote, prefer to close it before you stop.',
    '',
    'Output plain text only.',
  ]
    .filter(Boolean)
    .join('\n');

  return base;
}

function hermesCreativeSystem({ isAdultContent }) {
  const adultBlock = isAdultContent
    ? [
        'ADULT CONTENT MODE ENABLED.',
        'The story may include violence, blood, injury, cruelty, and explicit physical detail.',
        'Sexual content between consenting adults is allowed, including explicit descriptions of sexual acts and anatomy.',
        'Use blunt, explicit language over clinical terms.',
        'Do NOT euphemize violence, sex, injury, or physical actions.',
        'Do NOT sanitize or soften content for propriety.',
      ].join('\n')
    : '';

  return [
    adultBlock,
    'You are an uncensored fiction writing model.',
    'Continue the scene from TEXT SO FAR.',
    'If Style rules (PRIMARY) are present in the context block, follow them as authoritative.',
    '',
    'Hard rules:',
    '- Continue from the cursor at the end of TEXT SO FAR',
    '- Do NOT rewrite, paraphrase, summarize, or repeat existing text',
    '- Do NOT restart the sentence',
    '- Do NOT change location/time without an explicit transition beat naming the new place/time',
    '- Names rule: When you need a location/institution/team, use a specific realistic-sounding name (real is OK; otherwise invent one like "University of Riverton", "Westbridge State University", or "Bennett University"). Avoid placeholders like "XYZ University" or "Blue University".',
    '- No meta commentary, labels, or formatting',
    '- NO Markdown of any kind: no bullets, numbered lists, headings, blockquotes, links, backticks, or code fences',
    '- Treat context fields (Title/Description/Location/Background/Characters) as implicit guidance; do NOT quote or restate them verbatim',
  ]
    .filter(Boolean)
    .join('\n');

}

// Use shared `extractTextsFromOpenRouterResponse` from lib/generate/openrouter.js

function needsBoundarySpace(leftText, rightText) {
  const leftRaw = String(leftText || '');
  const rightRaw = String(rightText || '');
  const left = leftRaw.replace(/[\u200B\u200C\u200D\u2060\uFEFF]+$/g, '');
  const right = rightRaw.replace(/^[\u200B\u200C\u200D\u2060\uFEFF]+/g, '');
  if (!left || !right) return false;

  if (/\s$/.test(left)) return false;
  if (/^\s/.test(right)) return false;

  const leftCh = left.slice(-1);
  const rightCh = right.charAt(0);
  if (/[,:;]/.test(leftCh) && /[A-Za-z0-9"“'‘]/.test(rightCh)) return true;
  if (!/[A-Za-z0-9"”]/.test(leftCh)) return false;
  if (!/[A-Za-z0-9"“]/.test(rightCh)) return false;
  return true;
}

function ensureLeadingBoundarySpace(textSoFar, insertion, { isMidWord = false } = {}) {
  const raw = String(insertion || '');
  if (!raw) return '';

  // Mid-word splice: never insert boundary whitespace; prefer to strip it.
  if (isMidWord) return raw.replace(/^[\s\u200B\u200C\u200D]+/, '');

  // Spacing-only post-processing: do not trim/merge tokens.
  return needsBoundarySpace(textSoFar, raw) ? ` ${raw}` : raw;
}

function ensureSpaceAfterBareSpeakerToken(leftText, rightText) {
  const left = String(leftText || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]+/g, '').replace(/\s+$/g, '');
  const right = String(rightText || '');
  if (!left || !right) return right;
  if (/^\s/.test(right)) return right;
  if (!/^[A-Za-z]/.test(right)) return right;
  if (!/(?:["”'])\s*(?:[A-Z][A-Za-z'’\-]{0,40}|he|she|they|we|i|you)\s*$/.test(left)) return right;
  return ` ${right}`;
}

function ensureSpaceAfterSentenceTerminator(leftText, rightText) {
  const leftRaw = String(leftText || '');
  const right = String(rightText || '');
  if (!leftRaw || !right) return right;

  // If either side already provides whitespace at the boundary, do nothing.
  // (This also prevents inserting "\n " when left ends with a newline.)
  if (/\s$/.test(leftRaw)) return right;
  if (/^\s/.test(right)) return right;

  // Evaluate the left boundary after stripping zero-width chars and any trailing whitespace.
  // We do NOT modify the actual joined text here; this is only for the terminator test.
  const leftForTest = cleanDialogueQuoteBoundaries(String(leftRaw))
    .replace(/[\u200B\u200C\u200D]/g, '')
    .replace(/\s+$/g, '');

  const leftQuoteState = quoteBalanceDepth(leftForTest, 0);
  const leftEndsSentence = /[.!?…][\)\]\}>"'”“’”]*$/.test(leftForTest);
  const rightStartsWordOrQuote = /^[A-Za-z0-9"“'‘]/.test(right);
  const rightStartsSentenceTokenInOpenQuote = /^[A-Za-z0-9'‘]/.test(right);

  const shouldInsert = leftEndsSentence && (
    leftQuoteState.ok && leftQuoteState.depth > 0
      ? rightStartsSentenceTokenInOpenQuote
      : rightStartsWordOrQuote
  );

  // Optional one-line diagnostics (off by default).
  // Enable by setting DEBUG_SPACE_JOIN=1 in the server env.
  if (process.env.DEBUG_SPACE_JOIN === '1') {
    try {
      console.log('[space-join]', {
        leftEnd: leftRaw.slice(-12),
        leftEndForTest: leftForTest.slice(-12),
        rightStart: right.slice(0, 12),
        leftEndsSentence,
        rightStartsWordOrQuote,
        inserted: shouldInsert,
      });
    } catch {}
  }

  return shouldInsert ? ` ${right}` : right;
}

function ensureSentenceStartCapitalization(leftText, rightText) {
  const leftRaw = String(leftText || '');
  const rightRaw = String(rightText || '');
  if (!leftRaw || !rightRaw) return rightRaw;

  // Strip trailing whitespace, then strip trailing closing punctuation (quotes/brackets)
  // so we can see the actual sentence terminator.
  const leftForTest = String(leftRaw)
    .replace(/[\u200B\u200C\u200D]/g, '')
    .replace(/\s+$/g, '')
    .replace(/[\)\]\}>"'”“’”]+$/g, '');

  const leftQuoteState = quoteBalanceDepth(leftForTest, 0);
  if (!/[.!?…]$/.test(leftForTest)) return rightRaw;

  // Avoid forcing capitalization after common abbreviations.
  if (/\b(?:mr|mrs|ms|dr|st|jr|sr|vs|etc)\.$/i.test(leftForTest) || /\b(?:e\.g|i\.e)\.$/i.test(leftForTest)) {
    return rightRaw;
  }

  if (leftQuoteState.ok && leftQuoteState.depth > 0 && !/^(\s*[A-Za-z'‘(\[{<])/.test(rightRaw)) {
    return rightRaw;
  }

  const m = rightRaw.match(/^(\s*["“'‘(\[{<]*\s*)([a-z])([\s\S]*)$/);
  if (!m) return rightRaw;
  return `${m[1]}${String(m[2] || '').toUpperCase()}${m[3]}`;
}

function stripZeroWidthForJoin(text) {
  return String(text || '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');
}

const OVERLAP_TRIM_STOPWORDS = new Set([
  'a', 'an', 'the',
  'and', 'or', 'but', 'so', 'yet',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'as', 'if',
  'is', 'was', 'were', 'be', 'been', 'being',
  'it', 'he', 'she', 'they', 'we', 'you', 'i',
  'his', 'her', 'their', 'our', 'your', 'its',
  'that', 'this', 'these', 'those',
  'have', 'has', 'had',
]);

function tokenizeWordSpansForOverlap(text, { maxTokens = 120 } = {}) {
  const s = String(text || '');
  const toks = [];
  const spans = [];
  const re = /[A-Za-z0-9'’]+/g;
  let m;
  while ((m = re.exec(s))) {
    const raw = String(m[0] || '');
    const token = raw.toLowerCase().replace(/[’]/g, "'");
    toks.push(token);
    spans.push({ start: m.index, end: m.index + raw.length });
    if (toks.length >= maxTokens) break;
  }
  return { tokens: toks, spans };
}

function isSingleAdjacentTransposition(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || !y) return false;
  if (x.length !== y.length) return false;
  if (x === y) return false;

  const diffs = [];
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) diffs.push(i);
    if (diffs.length > 2) return false;
  }
  if (diffs.length !== 2) return false;
  const i = diffs[0];
  const j = diffs[1];
  if (j !== i + 1) return false;
  return x[i] === y[j] && x[j] === y[i];
}

function overlapTokensSimilar(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || !y) return false;
  if (x === y) return true;

  // Treat "dont" and "don't" as equivalent for overlap purposes.
  const xa = x.replace(/'/g, '');
  const ya = y.replace(/'/g, '');
  if (xa && xa === ya && xa.length >= 4) return true;

  // Common typo correction: adjacent transposition (receive/recieve, their/thier).
  if (x.length >= 6 && y.length >= 6 && isSingleAdjacentTransposition(x, y)) return true;

  return false;
}

function trimLeadingRepeatedTailOverlap(textSoFar, insertionText) {
  try {
    const leftFull = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    const rightFull = String(insertionText || '');
    if (!leftFull || !rightFull) return rightFull;

    // Keep this cheap: only scan a bounded window.
    const leftTail = leftFull.length > 1600 ? leftFull.slice(leftFull.length - 1600) : leftFull;
    const rightHead = rightFull.length > 1600 ? rightFull.slice(0, 1600) : rightFull;

    const leftTokensAll = tokenizeWordSpansForOverlap(leftTail, { maxTokens: 260 }).tokens;
    const rightTok = tokenizeWordSpansForOverlap(rightHead, { maxTokens: 260 });
    const rightTokens = rightTok.tokens;
    const rightSpans = rightTok.spans;

    const minWords = 6;
    if (leftTokensAll.length < minWords || rightTokens.length < minWords) return rightFull;

    const maxK = Math.min(32, leftTokensAll.length, rightTokens.length);

    for (let k = maxK; k >= minWords; k--) {
      // Avoid trimming on mostly-stopword overlaps.
      let substantial = 0;
      for (let i = 0; i < k; i++) {
        const w = String(rightTokens[i] || '');
        if (!w) continue;
        if (w.length < 4) continue;
        if (OVERLAP_TRIM_STOPWORDS.has(w)) continue;
        substantial += 1;
        if (substantial >= 3) break;
      }
      if (substantial < 3) continue;

      const leftSuffix = leftTokensAll.slice(-k);
      let mismatches = 0;
      const allowed = k >= 10 ? 1 : 0;
      for (let i = 0; i < k; i++) {
        if (!overlapTokensSimilar(leftSuffix[i], rightTokens[i])) {
          mismatches += 1;
          if (mismatches > allowed) break;
        }
      }
      if (mismatches > allowed) continue;

      const cut = rightSpans[k - 1] ? rightSpans[k - 1].end : 0;
      if (!cut || cut <= 0) continue;
      return rightFull.slice(cut);
    }

    return rightFull;
  } catch {
    return String(insertionText || '');
  }
}

function stripLeadingDuplicateSentenceCloser(textSoFar, insertionText) {
  const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
  const raw = String(insertionText || '');
  if (!left || !raw) return raw;
  if (!/[.!?…]["”']?$/.test(left)) return raw;

  const leading = (raw.match(/^\s+/) || [''])[0];
  let body = raw.slice(leading.length);
  if (!body) return raw;

  body = body.replace(/^(?:[.!?…]["”']|["”'][.!?…]|[.!?…])(?=\s|[A-Z"“'‘(\[])/, '');
  if (body === raw.slice(leading.length)) return raw;
  return `${leading}${body}`;
}

function stripLeadingRedundantEllipsisAfterDotTail(textSoFar, insertionText) {
  const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
  const raw = String(insertionText || '');
  if (!left || !raw) return raw;

  // If the left side already ends in a broken dot run or an ellipsis-like pause,
  // do not keep another leading dot cluster from the insertion.
  if (!/(?:\.(?:\s*\.))+\s*$|(?:\.{3,}|…)+\s*$/.test(left)) return raw;

  const leading = (raw.match(/^\s+/) || [''])[0];
  const body = raw.slice(leading.length);
  if (!body) return raw;

  const stripped = body.replace(/^(?:\.{1,}|…)+(?:\s*\.)*\s*/u, '');
  if (!stripped || stripped === body) return raw;
  return `${leading}${stripped}`;
}

function trimRepeatedOpenDialogueTail(textSoFar, insertionText) {
  try {
    const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;
    if (!detectInsideDialogueAtCursor(left)) return raw;

    const lastQuoteIdx = Math.max(left.lastIndexOf('"'), left.lastIndexOf('\u201c'), left.lastIndexOf('\u201d'));
    if (lastQuoteIdx < 0) return raw;

    const openLine = left.slice(lastQuoteIdx + 1).trimStart();
    if (!openLine || openLine.length < 4) return raw;

    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    if (!body) return raw;

    const normalize = (s) => String(s || '')
      .toLowerCase()
      .replace(/[\u201c\u201d"']/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const openNorm = normalize(openLine);
    if (!openNorm) return raw;

    const bodyPrefix = body.slice(0, Math.max(openLine.length + 8, openNorm.length + 8));
    if (!normalize(bodyPrefix).startsWith(openNorm)) return raw;

    let cut = 0;
    let i = 0;
    let j = 0;
    while (i < openLine.length && j < body.length) {
      const a = openLine[i];
      const b = body[j];
      if (/\s/.test(a)) {
        while (j < body.length && /\s/.test(body[j])) j += 1;
        i += 1;
        continue;
      }
      if (String(a || '').toLowerCase() !== String(b || '').toLowerCase()) break;
      i += 1;
      j += 1;
      cut = j;
    }

    if (i < Math.min(openLine.length, 4)) return raw;
    const rest = body.slice(cut);
    if (!rest.trim()) return raw;

    // If the model repeated the whole open dialogue line, keep only the closure.
    if (/^\s*["\u201d']/.test(rest)) return rest.replace(/^\s+/, '');
    return `${leading}${rest}`;
  } catch {
    return String(insertionText || '');
  }
}

function repairClosedDashQuoteSpokenContinuation(textSoFar, insertionText) {
  try {
    const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;
    if (!endsWithDanglingDialogueDashQuote(left)) return raw;

    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    if (!body) return raw;

    const spokenPunctAttribution = body.match(/^[A-Za-z0-9'\u2019-]+(?:\s+[A-Za-z0-9'\u2019-]+){0,16}\s*[,?!.]\s*["\u201d']\s*([\s\S]+)$/);
    if (spokenPunctAttribution) {
      const afterQuote = String(spokenPunctAttribution[1] || '');
      if (/^(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\b/.test(afterQuote.trimStart())) {
        return `${leading} ${afterQuote.trimStart()}`;
      }
    }

    // The model sometimes tries to add the missing spoken word before a quote
    // that already exists in TEXT SO FAR:
    //   LEFT:  "The ultimate form of mind—"
    //   RIGHT: control,"she finished...
    // Since we can only append, keep the attribution and drop the impossible
    // inside-quote fragment.
    const m = body.match(/^[A-Za-z0-9'\u2019\-]+(?:\s+[A-Za-z0-9'\u2019\-]+){0,16}\s*,\s*["\u201d']\s*([\s\S]+)$/);
    if (!m) return raw;

    const afterQuote = String(m[1] || '');
    if (!/^(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019\-]{0,40})\b/.test(afterQuote.trimStart())) return raw;
    return `${leading} ${afterQuote.trimStart()}`;
  } catch {
    return String(insertionText || '');
  }
}

function repairMissingSpaceBeforeReopenedQuote(textSoFar, insertionText) {
  const raw = String(insertionText || '');
  if (!raw) return raw;

  // Fix joins like: Jules said, cutting him off."Pancakes."
  // Keep this local to insertion text; it preserves literal finisher content
  // while avoiding malformed quote adjacency in the final card.
  return raw.replace(/([.!?])(["\u201d'])\s*(?=[A-Z"\u201c])/g, '$1 $2');
}

function repairMissingSpaceAfterDialogueClose(textSoFar, insertionText) {
  const raw = String(insertionText || '');
  if (!raw) return raw;

  // Fix joins like: on tight,"he said / on tight,"Jules said.
  return raw.replace(/([,?!])(["\u201d'])\s*(?=(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40}|(?:the|a|an)\s+[a-z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z])/g, '$1$2 ');
}

function repairDanglingDialogueAttributionLeadingQuote(textSoFar, insertionText) {
  try {
    const left = String(textSoFar || '');
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;
    if (!endsWithDialogueCommaQuoteSurface(left) && !endsWithDanglingDialogueCommaQuote(left)) return raw;

    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    const stripped = body.replace(/^(?:"|\u201c|\u201d)\s*/, '');
    if (!stripped || stripped === body) return raw;
    if (!looksLikeDialogueCommaAttribution(stripped) && !/^(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40}|(?:the|a|an)\s+[a-z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z]/i.test(stripped.trimStart())) {
      return raw;
    }

    return `${leading}${stripped.replace(/^\s+/, '')}`;
  } catch {
    return String(insertionText || '');
  }
}

function repairRepeatedAttributionContinuation(textSoFar, insertionText) {
  try {
    const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;

    const leftAttr = left.match(new RegExp(
      String.raw`\b([A-Z][A-Za-z'\u2019-]{0,40}|he|she|they|we|i|you)\s+${DIALOGUE_ATTRIBUTION_VERB_PATTERN}\s*$`,
      'i'
    ));
    if (!leftAttr) return raw;

    const speaker = String(leftAttr[1] || '').toLowerCase();
    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    if (!body) return raw;

    const repeated = body.match(new RegExp(
      String.raw`^,\s*([A-Z][A-Za-z'\u2019-]{0,40}|he|she|they|we|i|you)\s+${DIALOGUE_ATTRIBUTION_VERB_PATTERN}\b\s*,?\s*`,
      'i'
    ));
    if (repeated && String(repeated[1] || '').toLowerCase() === speaker) {
      const rest = body.slice(repeated[0].length);
      if (rest.trim()) return `${leading}, ${rest.replace(/^\s+/, '')}`;
    }

    return raw;
  } catch {
    return String(insertionText || '');
  }
}

function repairLeadingOrphanSingleLetterContinuation(textSoFar, insertionText, { isMidWord = false } = {}) {
  try {
    if (isMidWord) return String(insertionText || '');
    const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;

    const leftWord = (left.match(/([A-Za-z][A-Za-z'\u2019-]{2,})$/) || [])[1] || '';
    if (!leftWord || !/^[A-Z]/.test(leftWord)) return raw;

    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    const m = body.match(/^([b-z])\s+((?:and|or|with|to|from|in|on|at|who|that|which)\b[\s\S]*)$/i);
    if (!m) return raw;

    return `${leading}${String(m[2] || '').replace(/^\s+/, '')}`;
  } catch {
    return String(insertionText || '');
  }
}

function repairBareDialogueAfterClosedQuote(textSoFar, insertionText) {
  try {
    const left = stripZeroWidthForJoin(String(textSoFar || '')).trimEnd();
    const raw = String(insertionText || '');
    if (!left || !raw) return raw;
    if (!endsWithDialogueSentenceQuoteSurface(left)) return raw;

    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    if (!body || /^["\u201c\u201d]/.test(body)) return raw;

    if (!/^(?:I|I'm|I'd|I'll|I've|We|We're|We'd|We'll|We've|You|You're|You'd|You'll|You've|No|Yes|Yeah|Well|But|And|Maybe|What|Why|How|When|Where)\b/.test(body)) {
      return raw;
    }
    if (!/[.!?\u2026]\s*$/.test(body)) return raw;
    if (/["\u201c\u201d]/.test(body)) return raw;

    return `${leading}"${body.replace(/\s+$/g, '')}"`;
  } catch {
    return String(insertionText || '');
  }
}

function applyCursorInsertionRepairPipeline(textSoFar, insertionText) {
  let out = String(insertionText || '');
  if (!out) return out;

  const repairs = [
    trimRepeatedOpenDialogueTail,
    repairClosedDashQuoteSpokenContinuation,
    repairMissingSpaceBeforeReopenedQuote,
    repairMissingSpaceAfterDialogueClose,
    repairDanglingDialogueAttributionLeadingQuote,
    repairRepeatedAttributionContinuation,
    stripLeadingDuplicateLastWord,
    stripLeadingDuplicateTailPhrase,
    stripLeadingSuffixRepeatFromLastWord,
    trimLeadingRepeatedTailOverlap,
    stripLeadingDuplicateSentenceCloser,
    stripLeadingRedundantEllipsisAfterDotTail,
    repairBareDialogueAfterClosedQuote,
  ];

  for (const repair of repairs) {
    out = repair(textSoFar, out);
    if (!out) return out;
  }

  return out;
}

function repairMidWordSplice(textSoFar, insertionText, { midWordFragment = '' } = {}) {
  try {
    const left = stripZeroWidthForJoin(String(textSoFar || '')).replace(/[\s\u200B\u200C\u200D]+$/g, '');
    if (!left || !/[A-Za-z]$/.test(left)) return String(insertionText || '');

    const raw = String(insertionText || '');
    const noLead = raw.replace(/^[\s\u200B\u200C\u200D]+/, '');
    const right = stripZeroWidthForJoin(noLead);
    if (!right || !/^[A-Za-z]/.test(right) || !needsBoundarySpace(left, right)) return raw;

    const leftTail = left.length > 240 ? left.slice(left.length - 240) : left;
    const leftWords = leftTail.match(/[A-Za-z']+/g) || [];
    const inferredFrag = leftWords.length > 0 ? String(leftWords[leftWords.length - 1] || '') : '';
    const inferredPrev = leftWords.length > 1 ? String(leftWords[leftWords.length - 2] || '') : '';

    const fragRaw = String(midWordFragment || '').trim();
    const frag = fragRaw && left.endsWith(fragRaw) ? fragRaw : inferredFrag;
    const prev = inferredPrev;
    const fragLower = frag ? frag.toLowerCase() : '';
    const prevLower = prev ? prev.toLowerCase() : '';

    const blockedShort = new Set([
      'we', 'he', 'she', 'you', 'me', 'my', 'it', 'us',
      'is', 'am', 'are', 'was', 'be', 'do', 'go',
      'to', 'of', 'in', 'on', 'at', 'as', 'by', 'if', 'or', 'an', 'no', 'so', 'up',
      'the', 'and', 'but', 'for', 'not', 'our', 'her', 'his',
    ]);

    if (fragLower.length >= 2 && fragLower.length < 4 && !blockedShort.has(fragLower)) {
      const rLower = String(right || '').toLowerCase();
      if (rLower.startsWith(fragLower)) {
        const nextCh = String(right || '').charAt(frag.length);
        const continuesSameWord = !!nextCh && /[A-Za-z'’]/.test(nextCh);
        if (continuesSameWord) {
          return String(right || '').slice(frag.length);
        }
      }
    }

    if (/^(?:ng)(?:$|[^A-Za-z])/i.test(right) && /i$/i.test(fragLower)) {
      return noLead;
    }
    if (/^(?:g)(?:$|[^A-Za-z])/i.test(right) && /in$/i.test(fragLower)) {
      return noLead;
    }

    const fragOk = fragLower.length >= 4 && !/^(?:the|and|but|not|that|this|with|from|into|your|their|have|been|were|when|then|just)$/i.test(fragLower);
    if (!fragOk) return raw;

    const m1 = right.match(/^([A-Za-z']+)([\s\S]*)$/);
    if (m1) {
      const w1 = String(m1[1] || '');
      const rest = String(m1[2] || '');
      if (w1 && w1.toLowerCase().startsWith(fragLower) && w1.length > frag.length) {
        const remainder = w1.slice(frag.length);
        return `${remainder}${rest}`;
      }
    }

    const m2 = right.match(/^([A-Za-z']+)(\s+)([A-Za-z']+)([\s\S]*)$/);
    if (!m2) return raw;

    const w1 = String(m2[1] || '');
    const w2 = String(m2[3] || '');
    const rest = String(m2[4] || '');
    if (prevLower && w1.toLowerCase() === prevLower && w2.toLowerCase().startsWith(fragLower) && w2.length > frag.length) {
      const remainder = w2.slice(frag.length);
      return `${remainder}${rest}`;
    }

    return raw;
  } catch {
    return String(insertionText || '');
  }
}

export function normalizeCursorInsertion(textSoFar, insertion, { isMidWord = false, midWordFragment = '' } = {}) {
  let s = String(insertion || '');
  if (!s) return '';

  if (isMidWord) {
    s = s.replace(/^[\s\u200B\u200C\u200D]+/, '');
  }

  s = applyCursorInsertionRepairPipeline(textSoFar, s);

  if (isMidWord) {
    s = repairMidWordSplice(textSoFar, s, { midWordFragment });
  }

  // Cursor-boundary polish (spacing) after salvage.
  s = ensureSpaceAfterSentenceTerminator(textSoFar, s);
  s = ensureSpaceAfterBareSpeakerToken(textSoFar, s);
  s = cleanDialogueQuoteBoundaries(s);

  if (!isMidWord && needsBoundarySpace(textSoFar, s)) {
    return ` ${s}`;
  }

  return s;
}

async function generateTexts({
  model,
  system,
  user,
  temperature,
  top_p,
  max_tokens,
  n,
  timeoutMs,
  meta = null,
  allowNCandidateFallbackCalls = true,
  fallbackMaxExtraCalls = null,
  fallbackTempMin = null,
  fallbackTempMax = null,
  fallbackTopP = null,
} = {}) {
  const desiredN = Math.max(1, Math.min(32, Math.floor(Number(n) || 1)));
  const seen = new Set();
  const out = [];

  const calls = [];
  const pushCall = (m) => {
    if (!m) return;
    if (m && typeof m === 'object' && Array.isArray(m.calls)) {
      for (const c of m.calls) pushCall(c);
      return;
    }
    calls.push(m);
  };

  const addTexts = (arr) => {
    for (const t of Array.isArray(arr) ? arr : []) {
      const s = String(t || '').trimEnd();
      if (!s) continue;
      const k = normalizeForWordCompare(s);
      if (!k) continue;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
      if (out.length >= desiredN) break;
    }
  };

  const base = await openRouterChat({
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature,
    top_p,
    presence_penalty: meta && typeof meta === 'object' && Number.isFinite(Number(meta.presence_penalty)) ? Number(meta.presence_penalty) : undefined,
    frequency_penalty: meta && typeof meta === 'object' && Number.isFinite(Number(meta.frequency_penalty)) ? Number(meta.frequency_penalty) : undefined,
    max_tokens,
    n: desiredN,
    timeoutMs,
    meta,
  });

  try {
    pushCall(base.requestMetrics || null);
  } catch {}

  if (!base.ok) {
    return { ok: false, status: base.status || 502, error: base.data || { code: 'UPSTREAM_ERROR' } };
  }

  addTexts(extractTextsFromOpenRouterResponse(base.data));

  // Fallback for providers that ignore `n` and only return a single choice.
  // We do a few extra calls with slight sampling jitter to approximate a pool.
  if (allowNCandidateFallbackCalls && out.length < desiredN && desiredN > 1) {
    const maxExtra = (() => {
      const forced = Number(fallbackMaxExtraCalls);
      if (Number.isFinite(forced)) return Math.max(0, Math.min(12, Math.floor(forced)));
      // Safety default: keep this small. Even 3 extra calls can be expensive
      // because it repeats the full prompt window.
      return envInt('OPENROUTER_N_FALLBACK_CALLS', Math.min(3, desiredN - out.length), { min: 0, max: 12 });
    })();
    for (let i = 0; i < maxExtra && out.length < desiredN; i++) {
      // Keep within the caller-provided range; do not hard-force 1.0.
      const tempBase = Number.isFinite(Number(temperature)) ? Number(temperature) : 1.0;
      // Caller can override fallback decoding bounds (finisher wants 0.2–0.7; creative might want higher).
      const tempMin = Number.isFinite(Number(fallbackTempMin))
        ? Math.max(0.0, Math.min(2.0, Number(fallbackTempMin)))
        : envFloat('OPENROUTER_FALLBACK_TEMP_MIN', 0.5, { min: 0.0, max: 2.0 });
      const tempMax = Number.isFinite(Number(fallbackTempMax))
        ? Math.max(tempMin, Math.min(2.0, Number(fallbackTempMax)))
        : envFloat('OPENROUTER_FALLBACK_TEMP_MAX', 1.0, { min: tempMin, max: 2.0 });
      const tempUsed = Math.max(tempMin, Math.min(tempMax, tempBase + (i + 1) * 0.03));
      const topPFallback = Number.isFinite(Number(fallbackTopP))
        ? Math.max(0.05, Math.min(1.0, Number(fallbackTopP)))
        : 0.99;
      const resp = await openRouterChat({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: tempUsed,
        top_p: topPFallback,
        presence_penalty: meta && typeof meta === 'object' && Number.isFinite(Number(meta.presence_penalty)) ? Number(meta.presence_penalty) : undefined,
        frequency_penalty: meta && typeof meta === 'object' && Number.isFinite(Number(meta.frequency_penalty)) ? Number(meta.frequency_penalty) : undefined,
        max_tokens,
        n: 1,
        timeoutMs,
        meta,
      });

      try {
        pushCall(resp.requestMetrics || null);
      } catch {}

      if (!resp.ok) continue;
      addTexts(extractTextsFromOpenRouterResponse(resp.data));
    }
  }

  return {
    ok: true,
    status: 200,
    texts: out,
    modelUsed: model,
    raw: base.data,
    requestMetrics: {
      kind: 'openrouter-group',
      model: String(model || ''),
      meta: meta && typeof meta === 'object'
        ? {
            ...(meta.tag ? { tag: String(meta.tag) } : {}),
            ...(meta.route ? { route: String(meta.route) } : {}),
            ...(meta.mode ? { mode: String(meta.mode) } : {}),
          }
        : null,
      calls,
      totalPromptChars: calls.reduce((acc, c) => acc + (Number(c?.promptChars) || 0), 0),
      totalApproxPromptTokens: calls.reduce((acc, c) => acc + (Number(c?.approxPromptTokens) || 0), 0),
    },
  };
}

function buildContextBlock(ctx) {
  function clipForPrompt(text, maxChars) {
    const s = String(text || '').trim();
    const max = Math.max(0, Number(maxChars) || 0);
    if (!s || !max) return s;
    if (s.length <= max) return s;
    const head = Math.max(0, Math.floor(max * 0.62));
    const tail = Math.max(0, max - head);
    const out = [s.slice(0, head).trim(), '…[clipped]…', s.slice(Math.max(0, s.length - tail)).trim()]
      .filter(Boolean)
      .join('\n');
    return out;
  }

  function scrubHugeDataUris(text) {
    // If any accidental base64/data URIs leak into memory/style fields,
    // they can explode prompt tokens. Replace aggressively.
    return String(text || '').replace(/data:[^\s"')>]{200,}/gi, '[DATA_URI_OMITTED]');
  }

  const lines = [];
  if (ctx.title) lines.push(`Title: ${ctx.title}`);
  if (ctx.chapterDescription) lines.push(`Chapter description: ${ctx.chapterDescription}`);
  if (ctx.locationHint || ctx.location) lines.push(`Location: ${ctx.locationHint || ctx.location}`);
  if (ctx.backgroundHint || ctx.background) lines.push(`Background: ${ctx.backgroundHint || ctx.background}`);
  const sceneRaw = scrubHugeDataUris(ctx?.sceneLines);
  const scene = clipForPrompt(sceneRaw, envInt('SCENE_LINES_PROMPT_MAX_CHARS', 1800, { min: 0, max: 50000 }));
  if (scene) lines.push(`Scene:\n${scene}`);
  if (ctx.tone) lines.push(`Tone: ${ctx.tone}`);

  const ws = String(ctx?.writingStyle || '').trim();
  const csRaw = scrubHugeDataUris(ctx?.customStyle);
  const cs = clipForPrompt(csRaw, envInt('CUSTOM_STYLE_PROMPT_MAX_CHARS', 2400, { min: 0, max: 20000 }));
  if (cs) {
    lines.push('Style precedence: Style rules (PRIMARY) > Writing style (SECONDARY) > Hard rules.');
    lines.push(`Style rules (PRIMARY/authoritative): ${cs}`);
    if (ws) lines.push(`Writing style (SECONDARY): ${ws}`);
  } else {
    if (ws && ws.toLowerCase() !== 'default') lines.push(`Writing style: ${ws}`);
  }

  const charsRaw = scrubHugeDataUris(ctx?.characterLines);
  const chars = clipForPrompt(charsRaw, envInt('CHARACTER_LINES_PROMPT_MAX_CHARS', 2600, { min: 0, max: 30000 }));
  if (chars) lines.push(`Characters:\n${chars}`);
  return lines.join('\n');
}

function buildSealedPrompt({ contextBlock, instructionLines, textLabel, text }) {
  const parts = [];
  if (contextBlock) {
    parts.push(contextBlock);
    parts.push('');
  }
  parts.push(`${textLabel}:`);
  parts.push(text);
  if (Array.isArray(instructionLines) && instructionLines.length > 0) {
    parts.push('');
    parts.push(...instructionLines);
  }
  return parts.join('\n');
}

function trimToMaxWordsPreserveLeading(text, maxWords) {
  const raw = String(text || '');
  const max = Math.max(1, Number(maxWords) || 1);
  if (!raw) return '';
  const leading = (raw.match(/^\s+/) || [''])[0];
  const body = raw.trimStart();
  if (!body) return '';
  const parts = body.split(/\s+/).filter(Boolean);
  if (parts.length <= max) return raw;
  let clipped = parts.slice(0, max).join(' ');
  clipped = clipped.replace(/[,;:–—-]\s*$/g, '');
  const out = `${leading}${clipped}`;
  return out;
}

function truncateToOneSentencePreserveLeading(text) {
  const raw = String(text || '');
  if (!raw) return '';
  const leading = (raw.match(/^\s+/) || [''])[0];
  const body = raw.slice(leading.length);
  if (!body) return raw;
  const clipped = truncateToMaxSentences(body, 1);
  return `${leading}${clipped}`;
}

function repairOpenDialogueCandidateQuotes(text, { startedInsideOpenDialogue = false } = {}) {
  let raw = String(text || '');
  if (!raw || !startedInsideOpenDialogue) return raw;

  // A leading quote can be the legitimate closing quote for TEXT SO FAR:
  //   LEFT:  "Yes!
  //   CAND:  " Jules grunted...
  // Keep that quote and normalize it to one post-quote boundary space.
  if (startsWithClosingQuoteAttributionCandidate(raw)) {
    raw = raw.replace(/^\s*(["\u201c\u201d])\s*/u, '$1 ');
  } else {
  // Models sometimes incorrectly reopen the quote even though TEXT SO FAR is
  // already inside dialogue: `... "Not necessarily.` + `"Sometimes...`.
  raw = raw.replace(/^(\s*)(["\u201c\u201d])(\s*)(?=[A-Za-z0-9'\u2018])/u, (_m, leading, _quote, afterQuoteSpace) => {
    // Preserve exactly one boundary space when the quote was the only boundary.
    if (leading) return leading;
    return afterQuoteSpace ? ' ' : '';
  });
  }

  // If the candidate used quotes but still leaves dialogue open, a common
  // failure is a stray final quote after narration: `screen."`. Strip that
  // reopened quote and let the earlier dialogue close stand.
  // If TEXT SO FAR is already inside dialogue, a speaker tag belongs outside
  // the quote. Repair:
  //   ...talks back? + ` Daniel muttered...`
  // into:
  //   ...talks back?" Daniel muttered...
  // This keeps useful attribution candidates without wrapping the tag in speech.
  {
    const leading = (raw.match(/^\s*/) || [''])[0];
    const body = raw.slice(leading.length);
    if (body && !/^["\u201d']/.test(body) && looksLikeDialogueCommaAttribution(body)) {
      const lowered = body.replace(/^([A-Za-z][A-Za-z'\u2019-]{0,40})\b/, (m) => {
        const lower = String(m || '').toLowerCase();
        return DIALOGUE_ATTRIBUTION_PRONOUNS.has(lower) && lower !== 'i' ? lower : m;
      });
      raw = `${leading}" ${lowered}`;
    }
  }

  const quoteState = quoteBalanceDepth(raw, startedInsideOpenDialogue ? 1 : 0);
  if (quoteState.depth !== 0 && /[.!?…]["”]\s*$/u.test(raw) && /["“”]/.test(raw)) {
    raw = raw.replace(/([.!?…])["”](\s*)$/u, '$1$2');
  }

  return raw;
}

function stripAngleBracketWarningLines(text) {
  const s = String(text || '');
  if (!s.includes('<')) return s;
  // Remove lines like: "< !> kink." or "<warning> ..." that some models emit.
  // Only target short, tag-like lines to avoid mangling legitimate prose.
  return s
    .replace(/^\s*<\s*!\s*>\s*[^\n]{0,120}\s*(?:\r?\n|$)/gmi, '')
    .replace(/^\s*<\s*[a-z][a-z0-9_\- ]{0,22}\s*>\s*[^\n]{0,120}\s*(?:\r?\n|$)/gmi, '');
}

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// NOTE: Finisher intentionally does NOT support delimiter-batched multi-option
// output; we rely on OpenRouter's native `n` sampling for alternative candidates.

export async function finishSentence({
  textSoFar,
  ctx,
  priorFinishers = [],
  avoidOpenings = [],
  seed = '',
  purpose = 'base-repair',
  avoidOpeningSignatures = [],
  temperatureBias = 0,
  rawOutput = false,
  debug = false,
  onDebugLine = null,
  debugTag = '',
  slotIndex = null,
} = {}) {
  // Minimal finisher core:
  // - infer cursor state server-side (do not depend on ctx.isMidWord)
  // - always use MODELS.PRECISION for cursor repair/finishing
  // - repair mid-word restarts
  // - splice cleanly and stop at a sentence boundary

  // Clean quote-boundary drift before cursor analysis. Otherwise old malformed
  // joins like `" Question? "Julian asked` make the finisher think the cursor
  // is still inside dialogue and reject valid sentence completions.
  const leftRaw = cleanDialogueQuoteBoundaries(String(textSoFar || ''));
  const cursor = buildCursorContext(leftRaw, ctx);
  const left = cursor.text;

  const rawMode = rawOutput === true || ctx?.rawOutput === true;
  const startedInsideOpenDialogue = cursor.startedInsideOpenDialogue;
  const insideDialogue = cursor.insideDialogue;
  const hasEmptyOpenDialogue = cursor.hasEmptyOpenDialogue;
  const isMidWord = cursor.isMidWord;
  const midWordFragment = cursor.midWordFragment;
  const cursorState = cursor.state;

  const knownPhraseInsertion = knownPhraseCompletionAtCursor(left, ctx);
  if (knownPhraseInsertion && !rawMode) {
    return {
      ok: true,
      status: 200,
      text: knownPhraseInsertion,
      survivors: [knownPhraseInsertion],
      acceptedAttempt: 0,
      acceptedTemperature: null,
      modelUsed: null,
      ...(debug
        ? {
            debug: {
              purpose,
              cursorState,
              startedInsideOpenDialogue,
              insideDialogue,
              isMidWord,
              midWordFragment,
              tail: compactTail(left, envInt('FINISHER_DEBUG_TAIL_CHARS', 900, { min: 120, max: 20000 })),
              attempts: [{
                temperature: null,
                accepted: 1,
                survivors: [knownPhraseInsertion],
                top: [{ text: knownPhraseInsertion }],
                rejectedCount: 0,
                rejectsByReason: {},
                poolRaw: [knownPhraseInsertion],
              }],
            },
          }
        : {}),
    };
  }

  // If the cursor is already complete, no finisher insertion is needed.
  // (Keep rawMode behavior for debugging model behavior.)
  if (cursorState === CURSOR_STATES.COMPLETE && !rawMode) {
    return {
      ok: true,
      status: 200,
      text: '',
      survivors: [],
      acceptedAttempt: 0,
      acceptedTemperature: null,
      modelUsed: null,
      ...(debug
        ? {
            debug: {
              purpose,
              cursorState,
              startedInsideOpenDialogue,
              insideDialogue,
              isMidWord,
              midWordFragment,
              tail: compactTail(left, envInt('FINISHER_DEBUG_TAIL_CHARS', 900, { min: 120, max: 20000 })),
              attempts: [],
            },
          }
        : {}),
    };
  }

  const bareSpeakerAtCursor = cursor.bareSpeakerAtCursor;
  const danglingDialogueAttribution = cursor.danglingDialogueAttribution;
  const resumingDialogueAfterAttribution = cursor.resumingDialogueAfterAttribution;
  const trailingOpenDialogueDash = cursor.trailingOpenDialogueDash === true;
  const policy = getFinisherPolicy({
    purpose,
    startedInsideOpenDialogue,
    hasEmptyOpenDialogue,
    trailingOpenDialogueDash,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
  });

  // Finisher: always use the precision model.
  // Creative models tend to drift into story-generation mode even when asked to "finish".
  const model = MODELS.PRECISION;

  const system = finisherSystem({ isAdultContent: ctx?.isAdultContent });
  const contextBlock = buildContextBlock(ctx);

  // When debug=1, collect upstream raw OpenRouter message.content before any
  // sanitize/normalize so we can compare against later processing.
  const openrouterRawDebug = debug ? [] : null;

  const slotIdx = Number.isFinite(Number(slotIndex)) ? Math.max(0, Math.floor(Number(slotIndex))) : 0;
  const openingWordCount = words(left).length;
  const shortOpeningWordThreshold = envInt('FINISHER_SHORT_OPENING_WORDS', 18, { min: 6, max: 60 });
  const shortOpeningMaxInsertionWords = envInt('FINISHER_SHORT_OPENING_MAX_INSERTION_WORDS', 18, { min: 6, max: 40 });
  const shortOpeningChoiceFinisher =
    purpose === 'choice-finisher' &&
    openingWordCount > 0 &&
    openingWordCount <= shortOpeningWordThreshold &&
    countParagraphsSoft(left) <= 1 &&
    !/[.!?…]["')\]]?\s*$/.test(String(left || '').trimEnd());

  const priorAvoid = uniqueStrings(Array.isArray(priorFinishers) ? priorFinishers : [], { limit: 8 }).join(' | ');

  const baseInstructionLines = [
    'Continue from the cursor.',
    'Rules:',
    '- The cursor is marked with | at the end of TEXT SO FAR. Do NOT output the |.',
    '- Continue the text exactly from the cursor position.',
    '- Prefer to continue the current sentence. If you start a new sentence anyway, follow the punctuation rule below.',
    '- Punctuation rule: if TEXT SO FAR does not already end with . ! ? or … and you start a new sentence, begin your output with a period and (if needed) a space: ". "',
    isMidWord
      ? '- Cursor note: mid-word. Continue the SAME word (no leading space). Do NOT restart the fragment.'
      : '- If you start a NEW word, include exactly one leading space when needed.',
    startedInsideOpenDialogue
      ? (policy.trailingOpenDialogueDash && policy.requireClosedDialogueQuote
        ? '- Dialogue note: TEXT SO FAR ends inside an open quote on a trailing interruption dash. You may either continue and complete the same speaker\'s thought before closing the quote, or close the quote immediately and continue with an interruption/action beat such as " Emilia began, but was cut off. Do NOT open a second quote.'
        : policy.requireClosedDialogueQuote
        ? '- Dialogue note: TEXT SO FAR ends inside an open quote. Continue the same speaker and close the quote before you stop.'
        : '- Dialogue note: TEXT SO FAR ends inside an open quote. Continue the same speaker with dialogue first. You may close the quote before you stop, but it is not required.')
      : '',
    startedInsideOpenDialogue
      ? '- Open-quote rule: do NOT repeat the existing words inside the open quote. If the spoken line is already complete, output only the missing closing quote; otherwise add the missing spoken words and then close the quote.'
      : '',
    policy.trailingOpenDialogueDash && purpose === 'choice-finisher'
      ? (slotIdx % 2 === 0
        ? '- Choice variation: for this option, prefer resolving the interrupted spoken thought before closing the quote.'
        : '- Choice variation: for this option, prefer closing the quote into an interruption beat or narration immediately after the dash.')
      : '',
    policy.hasEmptyOpenDialogue
      ? '- The quote is currently empty. Write at least a short spoken phrase before any closing quote or attribution.'
      : '',
    policy.resumingDialogueAfterAttribution
      ? '- Dialogue note: TEXT SO FAR already ends with a dialogue tag after a closed quote. Continue naturally from that attribution beat. You may either reopen the same speaker\'s dialogue or continue with a short narration/action beat after the tag.'
      : '',
    policy.resumingDialogueAfterAttribution && purpose === 'choice-finisher'
      ? (slotIdx % 2 === 0
        ? '- Choice variation: for this option, prefer reopening the same speaker\'s dialogue after the tag if it reads naturally.'
        : '- Choice variation: for this option, prefer a non-dialogue continuation after the tag (for example a narration, gesture, or action beat). Do NOT reopen the quote unless it is clearly the best fit.')
      : '',
    policy.hasBareSpeakerAtCursor
      ? `- Attribution note: TEXT SO FAR already ends with the speaker token "${bareSpeakerAtCursor.speakerName}" after a closing quote. Continue with a verb-led attribution or immediate action beat for that SAME speaker. Do NOT start with a conjunction, another character name, or open a new quote.`
      : '',
    policy.needsAttribution
      ? '- Attribution note: TEXT SO FAR ends with a quote-comma/dash tail that still needs attribution grammar. Continue with an attribution clause such as "he said" or "Jules muttered". Do NOT open a fresh quote or jump straight into a new sentence/action beat.'
      : '',
    policy.requireClosedDialogueQuote
      ? '- Choice finisher: you MUST close the open quote before you stop.'
      : '',
    shortOpeningChoiceFinisher
      ? `- Opening finisher: this is still the very first beat. Only complete the immediate ongoing action or thought. Keep the continuation modest and grounded, avoid shocks/twists/ominous reveals, and keep your addition short (about ${shortOpeningMaxInsertionWords} words or fewer when possible).`
      : '',
    priorAvoid ? `- Avoid repeating these recent finishers: ${priorAvoid}` : '',
    '- Do not rewrite, paraphrase, or repeat the text before the cursor.',
    '- Output only the continuation text (no explanation, labels, or Markdown).',
    '- Continue naturally from the cursor and stop at a natural pause or sentence end.',
  ].filter(Boolean);

  // Finisher context window: use similar scope as continuation to maintain story coherence.
  // Larger context prevents derailment and nonsense endings (was 220 chars, now 4000-6200).
  const textWindow = tailWindow(left, envInt('FINISHER_CONTEXT_WINDOW_CHARS', 4000, { min: 1800, max: 16000 }));
  const textWindowWithCursor = `${textWindow}|`;

  // Raw/debug mode: single upstream call, no filtering.
  // Intended only for inspecting model behavior.
  if (rawMode) {
    const user = buildSealedPrompt({
      contextBlock,
      instructionLines: baseInstructionLines,
      textLabel: 'TEXT SO FAR',
      text: textWindowWithCursor,
    });

    const topPEnv = envFloat('FINISHER_TOP_P', 0.99, { min: 0.05, max: 1.0 });
    const topPRaw = (() => {
      const v = Number(ctx?.finisherTopP);
      return Number.isFinite(v) ? Math.max(0.05, Math.min(1.0, v)) : topPEnv;
    })();

    const max_tokens = envInt('FINISHER_MAX_TOKENS', 220, { min: 40, max: 600 });
    const timeoutMs = envInt('UPSTREAM_TIMEOUT_MS', 45000, { min: 5000, max: 120000 });

    const resp = await generateTexts({
      model,
      system,
      user,
      temperature: envFloat('FINISHER_TEMP_MIN', 0.2, { min: 0.2, max: 0.7 }),
      top_p: topPRaw,
      max_tokens,
      n: 1,
      timeoutMs,
      meta: {
        tag: 'finisher-raw',
        route: String(ctx?.requestTag || ''),
        mode: 'finishSentence:raw',
        purpose: String(purpose || ''),
        debug: debug === true,
        rawOutput: ctx?.rawOutput === true,
        ...(openrouterRawDebug ? { debugSink: openrouterRawDebug } : {}),
      },
      allowNCandidateFallbackCalls: false,
    });
    if (!resp.ok) return resp;

    const rawText = String(resp.texts?.[0] ?? '');
    return {
      ok: true,
      status: 200,
      text: rawText,
      survivors: rawText ? [rawText] : [],
      acceptedAttempt: 0,
      acceptedTemperature: null,
      modelUsed: model,
      ...(resp.requestMetrics ? { requestMetrics: resp.requestMetrics } : {}),
      ...(debug
        ? {
            debug: {
              rawOutput: true,
              rawCandidate: rawText,
              normalizedInsertionPreview: stripAngleBracketWarningLines(
                ensureSentenceStartCapitalization(
                  left,
                  repairDialogueResumeAfterAttribution(
                    left,
                    normalizeCursorInsertion(
                      left,
                      normalizeInlineWhitespacePreserveLeading(
                        isMidWord ? repairRestartedWord(left, rawText) : rawText,
                        { startedInsideOpenDialogue }
                      ),
                      { isMidWord, midWordFragment }
                    )
                  )
                )
              ),
              startedInsideOpenDialogue,
              insideDialogue,
              cursorState,
              isMidWord,
              midWordFragment,
              ...(openrouterRawDebug ? { raw: { openrouter: openrouterRawDebug } } : {}),
            },
          }
        : {}),
    };
  }

  // Some providers may ignore multi-completion (`n`), but we request a small pool
  // anyway and pick the most distinct survivor. (Fallback multi-call fanout is
  // disabled for finishers to avoid cascading retries.)
  const n = envInt('FINISHER_N', 10, { min: 1, max: 32 });

  // Temperature: dynamic but clamped.
  const isChoiceFinisher = purpose === 'choice-finisher';
  const finTempMin = isChoiceFinisher
    ? envFloat('CHOICE_FINISHER_TEMP_MIN', 0.45, { min: 0.2, max: 1.0 })
    : envFloat('FINISHER_TEMP_MIN', 0.2, { min: 0.2, max: 0.7 });
  const finTempMax = isChoiceFinisher
    ? envFloat('CHOICE_FINISHER_TEMP_MAX', 0.9, { min: finTempMin, max: 1.1 })
    : envFloat('FINISHER_TEMP_MAX', 0.7, { min: finTempMin, max: 0.7 });
  const finTempSteps = envInt('FINISHER_TEMP_STEPS', 9, { min: 2, max: 50 });
  const finTempSeed = `${String(seed || '')}|purpose:${String(purpose || '')}|slot:${String(slotIdx)}|tail:${String(textSoFar || '').slice(-700)}`;
  const finH = Math.abs(stableHash32(`${finTempSeed}|temp`));
  const finIdx = finH % finTempSteps;
  const finT = finTempSteps <= 1 ? 0 : finIdx / (finTempSteps - 1);
  const rawBias = Number(temperatureBias);
  const bias = Number.isFinite(rawBias) ? rawBias : 0;
  const baseTempUnbiased = Math.max(finTempMin, Math.min(finTempMax, finTempMin + (finTempMax - finTempMin) * finT));
  const temperature = Math.max(finTempMin, Math.min(finTempMax, baseTempUnbiased + bias));

  const topPEnv = envFloat('FINISHER_TOP_P', 0.99, { min: 0.05, max: 1.0 });
  const top_p = (() => {
    const v = Number(ctx?.finisherTopP);
    return Number.isFinite(v) ? Math.max(0.05, Math.min(1.0, v)) : topPEnv;
  })();
  const finisherMaxTokens = shortOpeningChoiceFinisher
    ? envInt('FINISHER_SHORT_OPENING_MAX_TOKENS', 80, { min: 24, max: 220 })
    : envInt('FINISHER_MAX_TOKENS', 220, { min: 40, max: 600 });

  // Debug payload size can get large; allow opting out.
  const dumpPool = debug && String(process.env.FINISHER_DEBUG_DUMP_POOL || '1') !== '0';
  const debugTailChars = envInt('FINISHER_DEBUG_TAIL_CHARS', 900, { min: 120, max: 20000 });

  const emit = (kind, payload = '') => {
    if (!debug) return;
    if (typeof onDebugLine !== 'function') return;
    const tag = oneLine(debugTag);
    const prefix = tag ? `[FINISHER ${tag}]` : '[FINISHER]';
    const line = oneLine(`${prefix} ${String(kind || '')} ${String(payload || '')}`);
    if (line) onDebugLine(line);
  };

  if (debug && typeof onDebugLine === 'function') {
    emit('TAIL', `tail=${JSON.stringify(briefOneLine(compactTail(textSoFar, debugTailChars), debugTailChars))}`);
  }

  const debugInfo = debug
    ? {
        purpose,
        cursorState,
        startedInsideOpenDialogue,
        insideDialogue,
        isMidWord,
        midWordFragment,
        temperatureBias: Number.isFinite(bias) && bias !== 0 ? bias : 0,
        tail: compactTail(left, debugTailChars),
        slotIndex: slotIdx,
        attempts: [],
      }
    : null;

  if (debugInfo && openrouterRawDebug) {
    debugInfo.raw = { openrouter: openrouterRawDebug };
  }

  const user = buildSealedPrompt({
    contextBlock,
    instructionLines: baseInstructionLines,
    textLabel: 'TEXT SO FAR',
    text: textWindowWithCursor,
  });

  const gen = await generateTexts({
    model,
    system,
    user,
    temperature,
    top_p,
    max_tokens: finisherMaxTokens,
    n,
    allowNCandidateFallbackCalls: false,
    fallbackMaxExtraCalls: 0,
    fallbackTempMin: finTempMin,
    fallbackTempMax: finTempMax,
    fallbackTopP: top_p,
    timeoutMs: envInt('UPSTREAM_TIMEOUT_MS', 45000, { min: 5000, max: 120000 }),
    meta: {
      tag: 'finisher',
      route: String(ctx?.requestTag || ''),
      mode: `finishSentence:${String(purpose || 'base')}`,
      debug: debug === true,
      rawOutput: ctx?.rawOutput === true,
      ...(openrouterRawDebug ? { debugSink: openrouterRawDebug } : {}),
    },
  });

  if (!gen.ok) return { ok: false, status: gen.status, error: gen.error };

  const requestMetrics = gen.requestMetrics || null;
  const modelUsed = gen.modelUsed || model;

  const rawCompletions = (Array.isArray(gen.texts) ? gen.texts : []).filter(Boolean);
  const candidateSignature = (() => {
    try {
      const first = String(rawCompletions[0] || '').replace(/\s+/g, ' ').trim();
      if (!first) return '';
      return first.length > 180 ? first.slice(0, 180) : first;
    } catch {
      return '';
    }
  })();
  const candidateStartedInsideOpenDialogue = bareSpeakerAtCursor
    ? false
    : (startedInsideOpenDialogue || hasOpenDialogueTail(leftRaw) || hasOpenDialogueTail(left));
  const candidateValidationStartedInsideOpenDialogue = candidateStartedInsideOpenDialogue && !endsWithDialogueCommaQuoteSurface(left);
  const pool = rawCompletions
    .map((t) => {
      const rawCandidate = String(t || '');
      let fixed = stripAngleBracketWarningLines(rawCandidate);
      const openDialogueForCandidateRepair = (
        candidateValidationStartedInsideOpenDialogue ||
        hasOpenDialogueTail(leftRaw) ||
        hasOpenDialogueTail(left)
      ) && !endsWithDialogueCommaQuoteSurface(left);
      fixed = repairOpenDialogueCandidateQuotes(fixed, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
      fixed = normalizeInlineWhitespacePreserveLeading(fixed, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
      fixed = repairOpenDialogueCandidateQuotes(fixed, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
      fixed = truncateToOneSentencePreserveLeading(fixed);
      fixed = repairOpenDialogueCandidateQuotes(fixed, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
      if (isMidWord) fixed = repairRestartedWord(left, fixed);
      fixed = normalizeCursorInsertion(left, fixed, { isMidWord, midWordFragment });
      fixed = repairDialogueResumeAfterAttribution(left, fixed);
      fixed = ensureSentenceStartCapitalization(left, fixed);
      fixed = repairBareSpeakerTrailingQuoteCandidate(fixed, { bareSpeakerAtCursor });
      fixed = applyCursorInsertionRepairPipeline(left, fixed);
      fixed = repairDanglingDialogueAttributionLeadingQuote(left, fixed);
      fixed = repairLeadingOrphanSingleLetterContinuation(left, fixed, { isMidWord });
      fixed = repairOpenDialogueCandidateQuotes(fixed, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
      if (openDialogueForCandidateRepair) fixed = restoreClosingQuoteAttributionCandidate(rawCandidate, fixed);
      if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCandidate, fixed);
      return stripAngleBracketWarningLines(fixed);
    })
    .filter(Boolean);

  // Simplified finisher: return the first valid candidate.
  // Checks:
  // 1) format (no Markdown/labels)
  // 2) ends cleanly (terminator + quotes balanced; deterministic local repair allowed)
  // 3) does not start by repeating the last word of TEXT SO FAR
  const simpleRejects = debugInfo ? [] : null;
  const recordSimpleReject = (reason, cand, extra = null) => {
    if (!simpleRejects) return;
    const entry = {
      reason: String(reason || 'UNKNOWN'),
      text: String(cand || ''),
      textBrief: briefOneLine(String(cand || ''), 220),
    };
    if (extra && typeof extra === 'object') {
      for (const [k, v] of Object.entries(extra)) {
        if (v == null) continue;
        entry[k] = v;
      }
    }
    simpleRejects.push(entry);
    const cap = dumpPool ? 600 : 80;
    if (simpleRejects.length > cap) simpleRejects.splice(0, simpleRejects.length - cap);
  };

  const priorForSimilarity = uniqueStrings(Array.isArray(priorFinishers) ? priorFinishers : [], { limit: 8 });
  const similarityRejectMin = purpose === 'choice-finisher'
    ? envFloat('CHOICE_FINISHER_REJECT_MIN_SIM', 0.9, { min: 0.5, max: 1.01 })
    : envFloat('FINISHER_REJECT_MIN_SIM', 1.01, { min: 0.5, max: 1.01 });
  const effectiveSimilarityRejectMin = resumingDialogueAfterAttribution && purpose === 'choice-finisher'
    ? envFloat('CHOICE_FINISHER_ATTRIBUTION_REJECT_MIN_SIM', 0.98, { min: 0.5, max: 1.01 })
    : similarityRejectMin;
  const scoredSurvivors = [];
  for (const rawCand of pool) {
    if (candidateValidationStartedInsideOpenDialogue && startsWithQuotedSubjectlessActionCandidate(rawCand)) {
      recordSimpleReject('subjectless-action-after-dialogue', rawCand);
      continue;
    }

    if (shouldRejectOpenDialogueAttributionOnlyFinisher(left, rawCand)) {
      recordSimpleReject('open-dialogue-attribution-only', rawCand);
      continue;
    }

    let cand = repairDanglingDialogueAttributionLeadingQuote(left, rawCand);
    cand = repairOpenDialogueCandidateQuotes(cand, {
      startedInsideOpenDialogue: (
        candidateValidationStartedInsideOpenDialogue ||
        hasOpenDialogueTail(leftRaw) ||
        hasOpenDialogueTail(left)
      ) && !endsWithDialogueCommaQuoteSurface(left),
    });

    if (looksLikePromptLeakOrCard(cand)) {
      recordSimpleReject('prompt-leak', cand);
      continue;
    }

    if (
      endsWithDialogueCommaQuoteSurface(left) &&
      /^\s*["\u201c\u201d]\s*(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z]/.test(String(cand || ''))
    ) {
      recordSimpleReject('unrepaired-dialogue-attribution-quote', cand);
      continue;
    }

    if (
      (candidateValidationStartedInsideOpenDialogue || hasOpenDialogueTail(left) || detectInsideDialogueAtCursor(left)) &&
      !endsWithDialogueCommaQuoteSurface(left) &&
      /^\s*["\u201c\u201d]\s*[A-Za-z0-9'\u2018]/.test(String(cand || ''))
    ) {
      const strippedOpenQuote = String(cand || '').replace(/^(\s*)(["\u201c\u201d])(\s*)(?=[A-Za-z0-9'\u2018])/u, (_m, leading, _quote, afterQuoteSpace) => {
        if (leading) return leading;
        return afterQuoteSpace ? ' ' : '';
      });
      if (strippedOpenQuote && strippedOpenQuote !== cand) {
        cand = strippedOpenQuote;
      } else {
        recordSimpleReject('open-dialogue-leading-quote', cand);
        continue;
      }
    }

    if (looksLikeOrphanDialogueCloseFragment(cand, left)) {
      recordSimpleReject('orphan-dialogue-close-fragment', cand);
      continue;
    }

    const vStart = validateMidWordCandidateStart(cand, { isMidWord });
    if (!vStart.ok) {
      recordSimpleReject('midword-start', cand);
      continue;
    }

    if (
      !isMidWord &&
      /^\s*[b-z]\s+(?:and|or|with|to|from|in|on|at|who|that|which)\b/i.test(String(cand || '')) &&
      /[A-Z][A-Za-z'\u2019-]{2,}\s*$/.test(String(left || '').trimEnd())
    ) {
      recordSimpleReject('orphan-single-letter-start', cand);
      continue;
    }

    if (startsByRepeatingSuspiciousOpenDialogueTail(cand, left, {
      startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
    })) {
      recordSimpleReject('repeated-open-dialogue-fragment', cand);
      continue;
    }

    const vAttr = validateDialogueAttributionCandidateStart(cand, {
      textSoFar: left,
      bareSpeakerAtCursor,
      danglingDialogueAttribution,
      ctx,
    });
    if (!vAttr.ok) {
      recordSimpleReject('attribution-start', cand, { attrReason: vAttr.reason || null });
      continue;
    }

    if (endsWithDanglingDialogueCommaQuote(left) && !looksLikeDialogueCommaAttribution(cand)) {
      recordSimpleReject('needs-attribution-after-dialogue-comma', cand);
      continue;
    }

    if (endsWithDanglingDialogueDashQuote(left) && !looksLikeDialogueCommaAttribution(cand)) {
      recordSimpleReject('needs-attribution-after-dialogue-dash', cand);
      continue;
    }

    if (startsWithSubjectlessActionAfterClosedDialogue(left, cand)) {
      recordSimpleReject('subjectless-action-after-dialogue', cand);
      continue;
    }

    const vLeadPunct = validateLeadingContinuationPunctuation(cand, {
      textSoFar: left,
      bareSpeakerAtCursor,
      danglingDialogueAttribution,
      resumingDialogueAfterAttribution,
      startedInsideOpenDialogue,
      cursorState,
    });
    if (!vLeadPunct.ok) {
      recordSimpleReject('leading-punct', cand, { punctReason: vLeadPunct.reason || null });
      continue;
    }

    const vFmt = validateNoMarkdownOrRoleplay(cand);
    if (!vFmt.ok) {
      recordSimpleReject('format', cand, { fmtReason: vFmt.reason || null });
      continue;
    }

    const closingQuoteOnlyFinisher = isClosingQuoteOnlyFinisherText(cand, left);

    if (isPunctuationOnlyFinisherText(cand) && !closingQuoteOnlyFinisher) {
      recordSimpleReject('punct-only', cand);
      continue;
    }

    // If the candidate is nothing but a tiny dialogue attribution (e.g. " said.")
    // and the cursor is inside open dialogue, drop it. This must key off the
    // left text too because fallback repairs can occasionally clear the local
    // startedInsideOpenDialogue flag before this guard sees the candidate.
    if ((candidateValidationStartedInsideOpenDialogue || detectInsideDialogueAtCursor(left)) && !endsWithDialogueCommaQuoteSurface(left) && isAttributionOnlyFinisherText(cand)) {
      recordSimpleReject('attr-only-finisher', cand);
      continue;
    }

    if (candidateValidationStartedInsideOpenDialogue) {
      cand = restoreClosingQuoteAttributionCandidate(rawCand, cand);
      cand = truncateToOneSentencePreserveLeading(cand);
    }

    const vEnd = closingQuoteOnlyFinisher
      ? { ok: true, reason: null, text: cand, repaired: false }
      : validateOrRepairEndsCleanly(cand, {
          startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
          allowLeftOpenQuotes: candidateValidationStartedInsideOpenDialogue ? policy.allowLeftOpenDialogue : undefined,
        });
    if (!vEnd.ok) {
      recordSimpleReject('bad-ending', cand, { endReason: vEnd.reason || null });
      continue;
    }

    if (/(?:\.{3,}|…)(?:["”']?)\s*$/.test(String(vEnd.text || '').trim())) {
      recordSimpleReject('ellipsis-ending', String(vEnd.text || ''));
      continue;
    }

    let fixed = normalizeInlineWhitespacePreserveLeading(vEnd.text, { startedInsideOpenDialogue });
    if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(cand, fixed);
    if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCand, fixed);
    if (isMidWord) fixed = repairRestartedWord(left, fixed);
    fixed = normalizeCursorInsertion(left, fixed, { isMidWord, midWordFragment });
    fixed = repairDialogueResumeAfterAttribution(left, fixed);
    fixed = repairStrayFinalQuoteCandidate(fixed, {
      startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
    }) || fixed;
    fixed = ensureSentenceStartCapitalization(left, fixed);
    if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(rawCand, fixed);
    if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCand, fixed);

    if (startsWithSubjectlessActionAfterClosedDialogue(left, fixed)) {
      recordSimpleReject('subjectless-action-after-dialogue', fixed);
      continue;
    }

    const vBoundary = validateSpliceLexicalBoundary(left, fixed);
    if (!vBoundary.ok) {
      recordSimpleReject('bad-lexical-boundary', fixed, { boundaryReason: vBoundary.reason || null });
      continue;
    }

    if (shortOpeningChoiceFinisher) {
      const insertionWords = words(fixed).length;
      if (insertionWords > shortOpeningMaxInsertionWords) {
        recordSimpleReject('opening-overlength', fixed, { insertionWords, maxInsertionWords: shortOpeningMaxInsertionWords });
        continue;
      }
      if (looksOverEscalatedForShortOpening(fixed)) {
        recordSimpleReject('opening-overescalated', fixed);
        continue;
      }
    }

    if (startsWithSameLastWord(fixed, left)) {
      recordSimpleReject('duplicate-opening', fixed);
      continue;
    }

    if (purpose === 'choice-finisher' && startsByRepeatingRecentTailPhrase(fixed, left, { minWords: 3, maxWords: 6, lookbackWords: 36 })) {
      recordSimpleReject('duplicate-recent-phrase', fixed);
      continue;
    }

    // Hard gate: ensure the splice makes the cursor complete. Some providers
    // append a stray quote after a complete narrative sentence; salvage that
    // instead of burning a good finisher candidate.
    let cursorCandidate = fixed;
    if (!cursorRepairSatisfiesState(`${left}${cursorCandidate}`, {
      startedInsideOpenDialogue: policy.allowLeftOpenDialogue ? startedInsideOpenDialogue : false,
      bareSpeakerAtCursor,
      insertionText: cursorCandidate,
    })) {
      const quoteRepaired = repairStrayFinalQuoteCandidate(cursorCandidate, {
        startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
      });
      if (!quoteRepaired || !cursorRepairSatisfiesState(`${left}${quoteRepaired}`, {
        startedInsideOpenDialogue: policy.allowLeftOpenDialogue ? startedInsideOpenDialogue : false,
        bareSpeakerAtCursor,
        insertionText: quoteRepaired,
      })) {
        recordSimpleReject('cursor-incomplete-after-splice', cursorCandidate);
        continue;
      }
      cursorCandidate = quoteRepaired;
      fixed = cursorCandidate;
    }

    if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(rawCand, fixed);

    const simToPrior = priorForSimilarity.length ? maxSimilarityToPriors(fixed, priorForSimilarity) : 0;
    if (priorForSimilarity.length > 0 && simToPrior >= effectiveSimilarityRejectMin) {
      recordSimpleReject('similar-to-prior', fixed, {
        simToPrior,
        similarityRejectMin: effectiveSimilarityRejectMin,
      });
      continue;
    }
    scoredSurvivors.push({ text: fixed, simToPrior, idx: scoredSurvivors.length });
  }

    if (scoredSurvivors.length > 0) {
    // Apply a deterministic diversity penalty based on n-gram overlap
    const DIVERSITY_PENALTY = typeof envFloat === 'function' ? envFloat('FINISHER_DIVERSITY_PENALTY', 0.15, { min: 0, max: 2 }) : 0.15;
    const recentContext = typeof textWindow === 'string' ? textWindow : (typeof left === 'string' ? left : '');
    let best = null;
    for (const s of scoredSurvivors) {
      const overlap = ngramOverlapFraction(s.text, recentContext, 3);
      s._divScore = Number(s.simToPrior || 0) + DIVERSITY_PENALTY * overlap;
      if (!best || s._divScore + 1e-9 < best._divScore) best = s;
    }
    const picked = best.text;

    if (debugInfo) {
      const top = scoredSurvivors
        .slice()
        .sort((a, b) => (a.simToPrior - b.simToPrior) || (a.idx - b.idx))
        .slice(0, 6)
        .map((x) => ({ text: x.text, simToPrior: Number.isFinite(Number(x.simToPrior)) ? Number(x.simToPrior) : null }));

      debugInfo.attempts.push({
        temperature,
        top_p,
        pool: pool.length,
        accepted: 1,
        survivors: uniqueStringsPreserveLeading(scoredSurvivors.map((x) => x.text), { limit: 10 }),
        rejected: [],
        rejectedCount: pool.length - scoredSurvivors.length,
        rejectsByReason: simpleRejects
          ? simpleRejects.reduce((acc, r) => {
              const k = String(r?.reason || 'UNKNOWN');
              acc[k] = (acc[k] || 0) + 1;
              return acc;
            }, {})
          : null,
        rejectedDetailed: simpleRejects ? (dumpPool ? simpleRejects.slice(0) : simpleRejects.slice(0, 25)) : [],
        ...(dumpPool ? { poolRaw: pool.slice(0) } : {}),
        top,
        model: gen.modelUsed,
      });
    }

    if (debug && typeof onDebugLine === 'function') {
      emit('ACCEPTED', `picked text=${JSON.stringify(briefOneLine(picked, 260))} simToPrior=${best.simToPrior.toFixed(3)}`);
    }

    return {
      ok: true,
      status: 200,
      text: picked,
      survivors: uniqueStringsPreserveLeading([picked], { limit: 10 }),
      acceptedAttempt: 1,
      acceptedTemperature: temperature,
      modelUsed,
      candidateSignature,
      ...(requestMetrics ? { requestMetrics } : {}),
      ...(debugInfo ? { debug: debugInfo } : {}),
    };
  }

  if (debugInfo) {
    debugInfo.attempts.push({
      temperature,
      top_p,
      pool: pool.length,
      accepted: 0,
      survivors: [],
      rejected: uniqueStringsPreserveLeading(pool, { limit: 10 }),
      rejectedCount: pool.length,
      rejectsByReason: simpleRejects
        ? simpleRejects.reduce((acc, r) => {
            const k = String(r?.reason || 'UNKNOWN');
            acc[k] = (acc[k] || 0) + 1;
            return acc;
          }, {})
        : null,
      rejectedDetailed: simpleRejects ? (dumpPool ? simpleRejects.slice(0) : simpleRejects.slice(0, 25)) : [],
      ...(dumpPool ? { poolRaw: pool.slice(0) } : {}),
      top: [],
      model: gen.modelUsed,
    });
  }

  return {
    ok: true,
    status: 200,
    text: '',
    survivors: [],
    acceptedAttempt: null,
    acceptedTemperature: null,
    modelUsed,
    candidateSignature,
    ...(requestMetrics ? { requestMetrics } : {}),
    ...(debugInfo ? { debug: debugInfo } : {}),
  };
}

export function dryRunFinisherCandidate({
  textSoFar,
  candidate,
  ctx = {},
  purpose = 'choice-finisher',
} = {}) {
  const leftRaw = cleanDialogueQuoteBoundaries(String(textSoFar || ''));
  const cursor = buildCursorContext(leftRaw, ctx);
  const left = cursor.text;
  const startedInsideOpenDialogue = cursor.startedInsideOpenDialogue;
  const hasEmptyOpenDialogue = cursor.hasEmptyOpenDialogue;
  const isMidWord = cursor.isMidWord;
  const midWordFragment = cursor.midWordFragment;
  const cursorState = cursor.state;
  const bareSpeakerAtCursor = cursor.bareSpeakerAtCursor;
  const danglingDialogueAttribution = cursor.danglingDialogueAttribution;
  const resumingDialogueAfterAttribution = cursor.resumingDialogueAfterAttribution;
  const trailingOpenDialogueDash = cursor.trailingOpenDialogueDash === true;
  const policy = getFinisherPolicy({
    purpose,
    startedInsideOpenDialogue,
    hasEmptyOpenDialogue,
    trailingOpenDialogueDash,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
  });

  const reject = (reason, text = candidate, extra = {}) => ({
    ok: false,
    accepted: '',
    reason: String(reason || 'UNKNOWN'),
    text: String(text || ''),
    ...extra,
  });

  const candidateStartedInsideOpenDialogue = bareSpeakerAtCursor
    ? false
    : (startedInsideOpenDialogue || hasOpenDialogueTail(leftRaw) || hasOpenDialogueTail(left));
  const candidateValidationStartedInsideOpenDialogue = candidateStartedInsideOpenDialogue && !endsWithDialogueCommaQuoteSurface(left);
  const openDialogueForCandidateRepair = (
    candidateValidationStartedInsideOpenDialogue ||
    hasOpenDialogueTail(leftRaw) ||
    hasOpenDialogueTail(left)
  ) && !endsWithDialogueCommaQuoteSurface(left);

  let cand = stripAngleBracketWarningLines(String(candidate || ''));
  if (candidateValidationStartedInsideOpenDialogue && startsWithQuotedSubjectlessActionCandidate(cand)) {
    return reject('subjectless-action-after-dialogue', cand);
  }
  if (shouldRejectOpenDialogueAttributionOnlyFinisher(left, cand)) {
    return reject('open-dialogue-attribution-only', cand);
  }
  const rawCandidateForClosingQuoteRestore = cand;

  cand = repairOpenDialogueCandidateQuotes(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  cand = normalizeInlineWhitespacePreserveLeading(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  if (openDialogueForCandidateRepair) cand = restoreClosingQuoteAttributionCandidate(rawCandidateForClosingQuoteRestore, cand);
  if (startedInsideOpenDialogue) cand = restoreFinalQuoteForLowercaseSpeechContinuation(rawCandidateForClosingQuoteRestore, cand);
  cand = repairOpenDialogueCandidateQuotes(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  cand = truncateToOneSentencePreserveLeading(cand);
  cand = repairOpenDialogueCandidateQuotes(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  if (isMidWord) cand = repairRestartedWord(left, cand);
  cand = normalizeCursorInsertion(left, cand, { isMidWord, midWordFragment });
  cand = repairDialogueResumeAfterAttribution(left, cand);
  cand = ensureSentenceStartCapitalization(left, cand);
  cand = repairBareSpeakerTrailingQuoteCandidate(cand, { bareSpeakerAtCursor });
  cand = applyCursorInsertionRepairPipeline(left, cand);
  cand = repairDanglingDialogueAttributionLeadingQuote(left, cand);
  cand = repairLeadingOrphanSingleLetterContinuation(left, cand, { isMidWord });
  cand = repairOpenDialogueCandidateQuotes(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  cand = stripAngleBracketWarningLines(cand);
  cand = repairDanglingDialogueAttributionLeadingQuote(left, cand);
  cand = repairOpenDialogueCandidateQuotes(cand, { startedInsideOpenDialogue: openDialogueForCandidateRepair });
  if (!cand) return reject('empty-after-repair', cand);
  if (looksLikePromptLeakOrCard(cand)) return reject('prompt-leak', cand);
  if (
    endsWithDialogueCommaQuoteSurface(left) &&
    /^\s*["\u201c\u201d]\s*(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40})\s+[A-Za-z]/.test(String(cand || ''))
  ) {
    return reject('unrepaired-dialogue-attribution-quote', cand);
  }
  if (
    (candidateValidationStartedInsideOpenDialogue || hasOpenDialogueTail(left) || detectInsideDialogueAtCursor(left)) &&
    !endsWithDialogueCommaQuoteSurface(left) &&
    /^\s*["\u201c\u201d]\s*[A-Za-z0-9'\u2018]/.test(String(cand || ''))
  ) {
    const strippedOpenQuote = String(cand || '').replace(/^(\s*)(["\u201c\u201d])(\s*)(?=[A-Za-z0-9'\u2018])/u, (_m, leading, _quote, afterQuoteSpace) => {
      if (leading) return leading;
      return afterQuoteSpace ? ' ' : '';
    });
    if (strippedOpenQuote && strippedOpenQuote !== cand) {
      cand = strippedOpenQuote;
    } else {
      return reject('open-dialogue-leading-quote', cand);
    }
  }
  if (looksLikeOrphanDialogueCloseFragment(cand, left)) return reject('orphan-dialogue-close-fragment', cand);

  const vStart = validateMidWordCandidateStart(cand, { isMidWord });
  if (!vStart.ok) return reject('midword-start', cand);
  if (
    !isMidWord &&
    /^\s*[b-z]\s+(?:and|or|with|to|from|in|on|at|who|that|which)\b/i.test(String(cand || '')) &&
    /[A-Z][A-Za-z'\u2019-]{2,}\s*$/.test(String(left || '').trimEnd())
  ) {
    return reject('orphan-single-letter-start', cand);
  }
  if (startsByRepeatingSuspiciousOpenDialogueTail(cand, left, {
    startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
  })) {
    return reject('repeated-open-dialogue-fragment', cand);
  }

  const vAttr = validateDialogueAttributionCandidateStart(cand, {
    textSoFar: left,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    ctx,
  });
  if (!vAttr.ok) return reject('attribution-start', cand, { attrReason: vAttr.reason || null });

  if (endsWithDanglingDialogueCommaQuote(left) && !looksLikeDialogueCommaAttribution(cand)) {
    return reject('needs-attribution-after-dialogue-comma', cand);
  }

  if (endsWithDanglingDialogueDashQuote(left) && !looksLikeDialogueCommaAttribution(cand)) {
    return reject('needs-attribution-after-dialogue-dash', cand);
  }

  if (startsWithSubjectlessActionAfterClosedDialogue(left, cand)) {
    return reject('subjectless-action-after-dialogue', cand);
  }

  const vLeadPunct = validateLeadingContinuationPunctuation(cand, {
    textSoFar: left,
    bareSpeakerAtCursor,
    danglingDialogueAttribution,
    resumingDialogueAfterAttribution,
    startedInsideOpenDialogue,
    cursorState,
  });
  if (!vLeadPunct.ok) return reject('leading-punct', cand, { punctReason: vLeadPunct.reason || null });

  const vFmt = validateNoMarkdownOrRoleplay(cand);
  if (!vFmt.ok) return reject('format', cand, { fmtReason: vFmt.reason || null });

  const closingQuoteOnlyFinisher = isClosingQuoteOnlyFinisherText(cand, left);
  if (isPunctuationOnlyFinisherText(cand) && !closingQuoteOnlyFinisher) return reject('punct-only', cand);
  if ((candidateValidationStartedInsideOpenDialogue || detectInsideDialogueAtCursor(left)) && !endsWithDialogueCommaQuoteSurface(left) && isAttributionOnlyFinisherText(cand)) {
    return reject('attr-only-finisher', cand);
  }

  if (candidateValidationStartedInsideOpenDialogue) {
    cand = restoreClosingQuoteAttributionCandidate(rawCandidateForClosingQuoteRestore, cand);
    cand = truncateToOneSentencePreserveLeading(cand);
  }

  const vEnd = closingQuoteOnlyFinisher
    ? { ok: true, reason: null, text: cand, repaired: false }
    : validateOrRepairEndsCleanly(cand, {
        startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
        allowLeftOpenQuotes: candidateValidationStartedInsideOpenDialogue ? policy.allowLeftOpenDialogue : undefined,
      });
  if (!vEnd.ok) return reject('bad-ending', cand, { endReason: vEnd.reason || null });
  if (/(?:\.{3,}|…)(?:["”']?)\s*$/.test(String(vEnd.text || '').trim())) return reject('ellipsis-ending', String(vEnd.text || ''));

  let fixed = normalizeInlineWhitespacePreserveLeading(vEnd.text, { startedInsideOpenDialogue });
  if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(cand, fixed);
  if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCandidateForClosingQuoteRestore, fixed);
  if (isMidWord) fixed = repairRestartedWord(left, fixed);
  fixed = normalizeCursorInsertion(left, fixed, { isMidWord, midWordFragment });
  fixed = repairDialogueResumeAfterAttribution(left, fixed);
  fixed = repairStrayFinalQuoteCandidate(fixed, {
    startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
  }) || fixed;
  fixed = ensureSentenceStartCapitalization(left, fixed);
  if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(rawCandidateForClosingQuoteRestore, fixed);
  if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCandidateForClosingQuoteRestore, fixed);

  if (startsWithSubjectlessActionAfterClosedDialogue(left, fixed)) {
    return reject('subjectless-action-after-dialogue', fixed);
  }

  const vBoundary = validateSpliceLexicalBoundary(left, fixed);
  if (!vBoundary.ok) return reject('bad-lexical-boundary', fixed, { boundaryReason: vBoundary.reason || null });
  if (startsWithSameLastWord(fixed, left)) return reject('duplicate-opening', fixed);
  if (purpose === 'choice-finisher' && startsByRepeatingRecentTailPhrase(fixed, left, { minWords: 3, maxWords: 6, lookbackWords: 36 })) {
    return reject('duplicate-recent-phrase', fixed);
  }

  let cursorCandidate = fixed;
  if (!cursorRepairSatisfiesState(`${left}${cursorCandidate}`, {
    startedInsideOpenDialogue: policy.allowLeftOpenDialogue ? startedInsideOpenDialogue : false,
    bareSpeakerAtCursor,
    insertionText: cursorCandidate,
  })) {
    const quoteRepaired = repairStrayFinalQuoteCandidate(cursorCandidate, {
      startedInsideOpenDialogue: candidateValidationStartedInsideOpenDialogue,
    });
    if (!quoteRepaired || !cursorRepairSatisfiesState(`${left}${quoteRepaired}`, {
      startedInsideOpenDialogue: policy.allowLeftOpenDialogue ? startedInsideOpenDialogue : false,
      bareSpeakerAtCursor,
      insertionText: quoteRepaired,
    })) {
      return reject('cursor-incomplete-after-splice', cursorCandidate);
    }
    cursorCandidate = quoteRepaired;
    fixed = cursorCandidate;
  }

  if (candidateValidationStartedInsideOpenDialogue) fixed = restoreClosingQuoteAttributionCandidate(rawCandidateForClosingQuoteRestore, fixed);
  if (startedInsideOpenDialogue) fixed = restoreFinalQuoteForLowercaseSpeechContinuation(rawCandidateForClosingQuoteRestore, fixed);

  return {
    ok: true,
    accepted: fixed,
    reason: null,
    text: fixed,
    splicePreview: `${left}${fixed}`,
    cursor: {
      state: cursorState,
      startedInsideOpenDialogue,
      candidateStartedInsideOpenDialogue,
      candidateValidationStartedInsideOpenDialogue,
      danglingDialogueAttribution,
    },
  };
}

// Export validator for testing convenience
export { validateDialogueAttributionCandidateStart };

export async function generateContinuation({ textSoFar, ctx, debug = false } = {}) {
  return generateContinuationImpl({
    textSoFar,
    ctx,
    debug,
    deps: {
      MODELS,
      envInt,
      envFloat,
      detectInsideDialogueAtCursor,
      countParagraphsSoft,
      words,
      shouldApplyHouseProseRules,
      hermesCreativeSystem,
      buildContextBlock,
      buildSealedPrompt,
      tailWindow,
      compactTail,
      generateTexts,
      normalizeInlineWhitespacePreserveLeading,
      validateNoMarkdownOrRoleplay,
      looksLikePromptLeakOrCard,
      hasThirdPersonPovViolation,
      validateOrRepairEndsCleanly,
      startsWithSameLastWord,
      startsByRepeatingTailWords,
      countSentencesSoft,
      briefOneLine,
      normalizeForWordCompare,
      firstSentence,
      lastSentence,
      truncateToMaxSentences,
      normalizeCursorInsertion,
      repairDialogueResumeAfterAttribution,
      ensureSentenceStartCapitalization,
      isCursorCompleteText: isCursorComplete,
    },
  });
}

export async function runRepairThenContinue({ textSoFar, ctx, debug = false, debugLogger = null } = {}) {
  const isEmptySoFar = !String(textSoFar || '').trim();
  const cursor = buildCursorContext(textSoFar, ctx);
  const cursorCompleteBefore = isEmptySoFar ? true : cursor.isComplete;
  const startedInsideOpenDialogue = cursor.startedInsideOpenDialogue;

  const rawMode = ctx?.rawOutput === true;

  let repairedText = textSoFar;
  let repairCompletion = '';
  let repairModelUsed = null;
  let repairDebug = null;
  let repairRequestMetrics = null;

  const buildErrorDebug = ({ continuation = null, errorStage = '' } = {}) => ({
    banner: {
      mode: 'continuation',
      isEmptySoFar,
      cursorComplete: cursorCompleteBefore,
      cursorCompleteBefore,
      cursorCompleteAfterRepair: !String(repairedText || '').trim() ? true : isCursorComplete(repairedText),
      startedInsideOpenDialogue,
      ranRepair,
      errorStage: String(errorStage || ''),
    },
    cursorComplete: cursorCompleteBefore,
    cursorCompleteBefore,
    cursorCompleteAfterRepair: !String(repairedText || '').trim() ? true : isCursorComplete(repairedText),
    startedInsideOpenDialogue,
    tail: compactTail(textSoFar, 200),
    tailAfterRepair: compactTail(repairedText, 200),
    repairCompletion: String(repairCompletion || ''),
    continuationPart: '',
    repair: repairDebug,
    continuation: continuation?.debug || null,
    raw: {
      openrouter: [
        ...(Array.isArray(repairDebug?.raw?.openrouter) ? repairDebug.raw.openrouter : (repairDebug?.raw?.openrouter ? [repairDebug.raw.openrouter] : [])),
        ...(Array.isArray(continuation?.debug?.raw?.openrouter) ? continuation.debug.raw.openrouter : (continuation?.debug?.raw?.openrouter ? [continuation.debug.raw.openrouter] : [])),
      ],
    },
  });

  const ranRepair = !cursorCompleteBefore && !rawMode;
  if (!cursorCompleteBefore && !rawMode) {
    const seed = [ctx.title, ctx.chapterDescription, ctx.tone, ctx.writingStyle, ctx.customStyle, ctx.location, ctx.background, tailWindow(textSoFar, 1200)]
      .filter(Boolean)
      .join('\n');

    const fin = await finishSentence({
      textSoFar,
      ctx,
      priorFinishers: [],
      seed,
      debug,
      // Avoid emitting a second, competing debug log stream ([FINISHER ...]).
      // The API route prints a single consolidated debug view from fin.debug.
      onDebugLine: null,
      debugTag: 'repair',
    });
    if (!fin.ok) {
      return {
        ok: false,
        status: fin.status,
        error: fin.error,
        ...(debug ? { debug: buildErrorDebug({ errorStage: 'repair' }) } : {}),
      };
    }

    repairCompletion = String(fin.text || '');
    repairModelUsed = fin.modelUsed || null;
    repairDebug = fin.debug || null;
    repairRequestMetrics = fin.requestMetrics || null;

    // For upstream context we can normalize, but preserve leading spaces in the repairCompletion itself.
    repairedText = normalizeInlineWhitespace(`${String(textSoFar || '')}${String(repairCompletion || '')}`);
  }

  const cursorCompleteAfterRepair = !String(repairedText || '').trim() ? true : isCursorComplete(repairedText);

  if (ctx?.midBranch === true && startedInsideOpenDialogue && repairCompletion) {
    let repairOnlyText = String(repairCompletion || '');
    let combinedRepair = `${String(textSoFar || '')}${repairOnlyText}`;
    if (detectInsideDialogueAtCursor(combinedRepair)) {
      repairOnlyText = /["”]\s*$/.test(repairOnlyText)
        ? repairOnlyText
        : `${repairOnlyText}"`;
      combinedRepair = `${String(textSoFar || '')}${repairOnlyText}`;
      if (detectInsideDialogueAtCursor(combinedRepair)) {
        repairOnlyText = closeUnbalancedQuotesAtEnd(repairOnlyText);
      }
    }
    let insertionText = normalizeCursorInsertion(String(textSoFar || ''), repairOnlyText, {
      isMidWord: ctx?.isMidWord === true,
      midWordFragment: String(ctx?.midWordFragment || ''),
    });
    insertionText = repairDialogueResumeAfterAttribution(String(textSoFar || ''), insertionText);
    insertionText = ensureSentenceStartCapitalization(String(textSoFar || ''), insertionText);

    const dialogueOpenAfterRepairOnly = detectInsideDialogueAtCursor(`${String(textSoFar || '')}${insertionText}`);

    return {
      ok: true,
      status: 200,
      text: insertionText,
      closedDialogueThisTurn: startedInsideOpenDialogue && !dialogueOpenAfterRepairOnly,
      models: {
        repair: repairModelUsed,
        creative: null,
      },
      metrics: {
        repair: repairRequestMetrics || null,
        continuation: null,
        totalApproxPromptTokens: repairRequestMetrics && typeof repairRequestMetrics === 'object'
          ? (Number(repairRequestMetrics.totalApproxPromptTokens) || 0)
          : 0,
        totalPromptChars: repairRequestMetrics && typeof repairRequestMetrics === 'object'
          ? (Number(repairRequestMetrics.totalPromptChars) || 0)
          : 0,
      },
      ...(debug
        ? {
            debug: {
              banner: {
                mode: 'continuation',
                isEmptySoFar,
                cursorComplete: cursorCompleteBefore,
                cursorCompleteBefore,
                cursorCompleteAfterRepair: !String(`${String(textSoFar || '')}${String(insertionText || '')}` || '').trim()
                  ? true
                  : isCursorComplete(`${String(textSoFar || '')}${String(insertionText || '')}`),
                startedInsideOpenDialogue,
                ranRepair,
                midBranchShortCircuit: true,
              },
              raw: {
                openrouter: [
                  ...(Array.isArray(repairDebug?.raw?.openrouter) ? repairDebug.raw.openrouter : (repairDebug?.raw?.openrouter ? [repairDebug.raw.openrouter] : [])),
                ],
              },
              cursorComplete: cursorCompleteBefore,
              cursorCompleteBefore,
              cursorCompleteAfterRepair: !String(`${String(textSoFar || '')}${String(insertionText || '')}` || '').trim()
                ? true
                : isCursorComplete(`${String(textSoFar || '')}${String(insertionText || '')}`),
              startedInsideOpenDialogue,
              tail: compactTail(textSoFar, 200),
              tailAfterRepair: compactTail(`${String(textSoFar || '')}${String(insertionText || '')}`, 200),
              repairCompletion: String(insertionText || ''),
              continuationPart: '',
              repair: repairDebug,
              continuation: null,
            },
          }
        : {}),
    };
  }

  const cont = await generateContinuation({ textSoFar: repairedText, ctx, debug });
  if (!cont.ok) {
    return {
      ok: false,
      status: cont.status,
      error: cont.error,
      ...(debug ? { debug: buildErrorDebug({ continuation: cont, errorStage: 'continuation' }) } : {}),
    };
  }
  const continuationRequestMetrics = cont.requestMetrics || null;

  // Spacing-only post-processing: do not trim/merge tokens.
  const contText = String(cont.text || '');

  // Returned insertion must preserve leading whitespace.
  // Also ensure we don't accidentally produce ".Begun" when repair ends with ".".
  const contPart = ensureSpaceAfterSentenceTerminator(String(repairCompletion || ''), contText);
  const fullText = normalizeInlineWhitespacePreserveLeading(`${String(repairCompletion || '')}${String(contPart || '')}`);
  let insertionText = normalizeCursorInsertion(String(textSoFar || ''), fullText, {
    isMidWord: ctx?.isMidWord === true,
    midWordFragment: String(ctx?.midWordFragment || ''),
  });
  insertionText = repairDialogueResumeAfterAttribution(String(textSoFar || ''), insertionText);
  insertionText = ensureSentenceStartCapitalization(String(textSoFar || ''), insertionText);

  // Closed-dialogue detection (best-effort)
  const dialogueOpenAfter = detectInsideDialogueAtCursor(`${String(textSoFar || '')}${insertionText}`);
  const closedDialogueThisTurn = startedInsideOpenDialogue && !dialogueOpenAfter;

  return {
    ok: true,
    status: 200,
    text: insertionText,
    closedDialogueThisTurn,
    models: {
      repair: repairModelUsed,
      creative: cont.modelUsed || null,
    },
    metrics: (() => {
      const sum = (m) => (m && typeof m === 'object' ? (Number(m.totalApproxPromptTokens) || 0) : 0);
      const sumChars = (m) => (m && typeof m === 'object' ? (Number(m.totalPromptChars) || 0) : 0);
      const repair = repairRequestMetrics || null;
      const continuation = continuationRequestMetrics || null;
      const totalApproxPromptTokens = sum(repair) + sum(continuation);
      const totalPromptChars = sumChars(repair) + sumChars(continuation);
      return {
        repair,
        continuation,
        totalApproxPromptTokens,
        totalPromptChars,
      };
    })(),
    ...(debug
      ? {
          debug: {
            banner: {
              mode: 'continuation',
              isEmptySoFar,
              // Back-compat: keep cursorComplete as the pre-repair cursor state.
              cursorComplete: cursorCompleteBefore,
              cursorCompleteBefore,
              cursorCompleteAfterRepair,
              startedInsideOpenDialogue,
              ranRepair,
            },
            raw: {
              openrouter: [
                ...(Array.isArray(repairDebug?.raw?.openrouter) ? repairDebug.raw.openrouter : (repairDebug?.raw?.openrouter ? [repairDebug.raw.openrouter] : [])),
                ...(Array.isArray(cont?.debug?.raw?.openrouter) ? cont.debug.raw.openrouter : (cont?.debug?.raw?.openrouter ? [cont.debug.raw.openrouter] : [])),
              ],
            },
            cursorComplete: cursorCompleteBefore,
            cursorCompleteBefore,
            cursorCompleteAfterRepair,
            startedInsideOpenDialogue,
            tail: compactTail(textSoFar, 200),
            tailAfterRepair: compactTail(repairedText, 200),
            repairCompletion: String(repairCompletion || ''),
            continuationPart: String(contPart || ''),
            repair: repairDebug,
            continuation: cont.debug || null,
          },
        }
      : {}),
  };
}

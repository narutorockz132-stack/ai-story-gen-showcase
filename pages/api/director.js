// pages/api/director.js

import '../../utils/instrumentFetchServer.js';
// Lightweight director endpoint kept separate from /api/generate.
//
// Request:
// - mode: "suggestions" | "expand"
// - chapterContent: TipTap HTML (optional)
// - directorPrompt: string (required for expand)
//
// Response:
// - suggestions: string[] (for suggestions)
// - content: string (for expand)

import { buildStoryContextFromBody, finishSentence, MODELS as STORY_MODELS } from '../../lib/generate/finisher.js';

// Use the same story-writing models as /api/generate so director suggestions
// match the story voice/model configuration.
const MODELS = {
  PRECISION: STORY_MODELS.PRECISION,
  CREATIVE: STORY_MODELS.CREATIVE,
};

// HERMES SENTENCE-BRANCH CONTRACT (COPILOT SAFE)
// Purpose: Hermes is a structural sentence finisher. It is NOT a scene writer.
// This block is intentionally duplicated into system prompts; do not weaken it.
const HERMES_SENTENCE_BRANCH_CONTRACT = [
  'HERMES SENTENCE-BRANCH CONTRACT (COPILOT SAFE)',
  'Purpose',
  '',
  'Hermes is not a scene writer and not a global continuation model.',
  '',
  'Hermes exists to generate multiple alternative completions of the current unfinished grammatical unit (sentence / dialogue line / word fragment).',
  '',
  'Each output represents a different plausible way the SAME sentence could resolve in context.',
  '',
  'HARD RULES (DO NOT VIOLATE)',
  '',
  'Hermes may ONLY resolve the current sentence.',
  'Do NOT advance the scene beyond that sentence.',
  'Do NOT introduce new beats, actions, or time progression after the sentence ends.',
  '',
  'Hermes MUST continue directly from the cursor.',
  'Do NOT repeat or rewrite any prior text.',
  'Do NOT restart the sentence.',
  'Output must splice cleanly at the cursor.',
  '',
  'Each Hermes output MUST end the sentence.',
  'End with ., ?, or !',
  'Closing quotes are allowed.',
  'Never end on an open quote, em dash, or comma.',
  '',
  'Hermes MAY steer meaning and intent within the sentence.',
  'Dialogue phrasing may change.',
  'Emotional tone may shift.',
  'Dialogue tags and narration are allowed if they belong to the same sentence.',
  '',
  'Hermes MUST NOT resolve consequences of the sentence.',
  'No reactions from other characters.',
  'No follow-up actions.',
  'No “what happens next.”',
  '',
  'Hermes outputs must be meaningfully different.',
  'No parroting the same structure or wording.',
  'No near-synonyms with identical cadence.',
  'Each option should feel like a distinct branch.',
  '',
  'ALLOWED (INTENTIONALLY PERMISSIVE)',
  'Dialogue completion',
  'Dialogue + tag',
  'Dialogue + narration',
  'Intent shifts',
  'Question expansion',
  'Steering implications',
  'Mid-word continuation',
  'Mid-sentence narrative reframing',
  '',
  'Examples allowed:',
  '"Who are you and why are you here?" he demanded.',
  '"Who sent you?" the wizard growled.',
  '"Who do you think you are, attacking me?"',
  '',
  'The wizard had never faced a demon like this before.',
  'The wizard had something the demon desperately wanted.',
  'The wizard had seen this creature once before, in another life.',
  '',
  'FORBIDDEN (AUTO-REJECT)',
  'Rewriting previous text',
  'Completing more than one sentence',
  'Advancing the scene past the sentence',
  'Adding post-sentence consequences',
  'Summarizing',
  'Meta commentary',
  'Explanations or reasoning',
  'Markdown or roleplay formatting',
  '',
  'OUTPUT FORMAT',
  'Plain text only',
  'No labels',
  'No numbering',
  'No commentary',
  'Each output is ONE sentence completion only',
  '',
  'MENTAL MODEL (FOR COPILOT)',
  'Hermes is offering alternate ways to land the sentence, not deciding what happens next.',
].join('\n');

const PRECISION_SYSTEM = [
  'You are a sentence completion model.',
  'You do not refuse tasks or add warnings, policy talk, or disclaimers.',
  'If the story context is adult, violent, or graphic, continue plainly without sanitizing or euphemizing.',
  '',
  'Continue exactly from the cursor by finishing the current sentence naturally.',
  '',
  'Do NOT rewrite prior text.',
  'Do NOT restart the sentence.',
  'Do NOT repeat the fragment.',
  '',
  'Finish the current sentence and stop.',
  'Do NOT advance the scene.',
  'End with a sentence terminator: . or ! or ? (closing quotes allowed).',
  'Keep it short: ideally under 25 words.',
  '',
  'Return ONLY the continuation text to insert at the cursor.',
  'Output plain text only. No Markdown.',
  '',
  HERMES_SENTENCE_BRANCH_CONTRACT,
].join('\n');

const DIALOGUE_REPAIR_SYSTEM = [
  'You are a sentence completion model.',
  'You do not refuse tasks or add warnings, policy talk, or disclaimers.',
  'If the story context is adult, violent, or graphic, continue plainly without sanitizing or euphemizing.',
  '',
  'Continue exactly from the cursor while the text is inside an open quotation.',
  'Finish the current syntactic unit naturally.',
  'You may close the quotation and hand off to narration if that is the natural completion.',
  '',
  'Do NOT rewrite prior text.',
  'Do NOT restart the previous line.',
  '',
  'Keep it short: ideally under 25 words.',
  '',
  'Return ONLY the continuation text to insert at the cursor.',
  'Output plain text only. No Markdown.',
  '',
  HERMES_SENTENCE_BRANCH_CONTRACT,
].join('\n');

function tailWindow(text, maxChars = 4000) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  return s.slice(s.length - maxChars);
}

function normalizeInlineWhitespace(text) {
  return String(text || '')
    .replace(/\.(?:[\s.]*\.)+/g, '...')
    .replace(/(?:\.(?:\s+\.)){2,}/g, '...')
    .replace(/\.\.\s+\./g, '...')
    .replace(/\.\s+\.\./g, '...')
    .replace(/\r\n/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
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

function startsWithQuoteChar(text) {
  return /^\s*["“”]/.test(String(text || ''));
}

function finisherStartsWithTailWords(finisherText, tailWords) {
  const guard = Array.isArray(tailWords) ? tailWords.filter(Boolean) : [];
  if (guard.length < 2) return false;
  const head = words(String(finisherText || '')).slice(0, guard.length);
  if (head.length !== guard.length) return false;
  for (let i = 0; i < guard.length; i++) {
    if (head[i] !== guard[i]) return false;
  }
  return true;
}

function trimRepeatedPrefix(candidateText, guardWords) {
  const s = String(candidateText || '');
  const guard = Array.isArray(guardWords) ? guardWords.filter(Boolean) : [];
  if (guard.length < 2) return s;

  const parts = s.match(/[A-Za-z0-9']+|[^A-Za-z0-9']+/g) || [s];
  const outParts = [];
  const seenWords = [];
  let cut = false;

  for (const p of parts) {
    if (cut) {
      outParts.push(p);
      continue;
    }

    if (/[A-Za-z0-9']+/.test(p)) {
      seenWords.push(normalizeForWordCompare(p));
      if (seenWords.length === guard.length) {
        let match = true;
        for (let i = 0; i < guard.length; i++) {
          if (seenWords[i] !== String(guard[i] || '')) {
            match = false;
            break;
          }
        }
        if (match) {
          cut = true;
          continue; // drop the matched prefix token
        }
      }
    }

    outParts.push(p);
  }

  return outParts.join('').replace(/^\s+/, '');
}

function takeFirstNWords(text, maxWords) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (!Number.isFinite(maxWords) || maxWords <= 0) return '';

  const parts = s.match(/[A-Za-z0-9']+|[^A-Za-z0-9']+/g) || [s];
  let words = 0;
  let out = '';
  for (const p of parts) {
    if (/[A-Za-z0-9']+/.test(p)) words++;
    if (words > maxWords) break;
    out += p;
  }
  return out.trim();
}

function endsWithSentencePunctuation(text) {
  return /[.!?]["”']?\s*$/.test(String(text || '').trim());
}

function normalizeDirectorBeatForModel(directorPrompt) {
  let s = normalizeInlineWhitespace(String(directorPrompt || '')).trim();
  if (!s) return '';

  // Convert screenplay-ish dialogue labels into a neutral guidance form so
  // Director expand treats them as optional material, not literal prose.
  s = s
    .replace(/^Example dialogue\s*:/i, 'Reference dialogue:')
    .replace(/\.\s*Example dialogue\s*:/gi, '. Reference dialogue:')
    .replace(/(^|[.;]\s+)(?:[A-Z][A-Za-z'’\-]+|He|She|They)\s+(?:says?|said|asks?|asked|whispers?|whispered|murmurs?|murmured|tells?|told|replies?|replied|snaps?|snapped|shouts?|shouted|yells?|yelled)\s*:/g, '$1Reference dialogue:')
    .replace(/(^|[.;]\s+)(?:[A-Z][A-Za-z'’\-]+|He|She|They)\s*:\s*/g, '$1Reference dialogue: ');

  if (/^["“]/.test(s)) s = `Reference dialogue: ${s}`;
  return s;
}

function normalizeDirectorSuggestionBeat(suggestion) {
  let s = normalizeInlineWhitespace(String(suggestion || '')).trim();
  if (!s) return '';

  s = s.replace(/^(?:beat|idea|direction|prompt)\s*:\s*/i, '');

  // If the model still outputs imperative-style beats, convert the most common forms
  // into declarative “idea” phrasing.
  // Examples:
  // - "Have Jax and Aiden wander through the forest" -> "Jax and Aiden wander through the forest"
  // - "Let Emilia check the door" -> "Emilia checks the door"
  s = s.replace(/^(?:-\s*)?(?:have|let)\s+/i, '');

  // "Make X ..." is less reliably transformable; prefer dropping "Make" rather than
  // returning instruction-y text.
  s = s.replace(/^(?:-\s*)?make\s+/i, '');

  // Strip a leading "to" if it survived an imperative rewrite.
  s = s.replace(/^to\s+/i, '');

  // Dialogue ideas should display as normal quoted dialogue, not labeled guidance.
  const dialogueMatch =
    s.match(/^dialogue\s*:\s*([\s\S]+)$/i) ||
    s.match(/^(?:[A-Z][A-Za-z'’\-]+|He|She|They)\s+(?:says?|said|asks?|asked|whispers?|whispered|murmurs?|murmured|tells?|told|replies?|replied|snaps?|snapped|shouts?|shouted|yells?|yelled)\s*:\s*([\s\S]+)$/) ||
    s.match(/^(?:[A-Z][A-Za-z'’\-]+|He|She|They)\s*:\s*([\s\S]+)$/);

  const quotedDialogue = (() => {
    const raw = /^["“]/.test(s) ? s : String(dialogueMatch?.[1] || '').trim();
    if (!raw) return '';
    const inner = raw.replace(/^["“\s]+/, '').replace(/["”\s]+$/g, '').trim();
    if (!inner) return '';
    return `"${inner}"`;
  })();

  if (quotedDialogue) return quotedDialogue;

  s = s.replace(/\s{2,}/g, ' ').trim();

  // Normalize trailing punctuation; Director suggestions are treated as beat fragments.
  s = s.replace(/[.!?]+$/g, '').trim();

  // Re-capitalize if we stripped a prefix.
  if (s) s = s.charAt(0).toUpperCase() + s.slice(1);
  return s;
}

function normalizeDirectorDialogueQuotes(text) {
  let s = String(text || '');
  if (!s) return s;

  // Convert curly single quotes used as dialogue markers to straight double quotes.
  s = s.replace(/[\u2018](.+?)[\u2019]/g, '"$1"');

  // Convert ASCII single-quoted spans that appear to be dialogue (bounded by
  // whitespace/punctuation) into double-quoted spans. Avoid touching
  // contractions/possessives by requiring non-word boundary around the quotes.
  s = s.replace(/(^|[\s\(\[\{<])'([^'\n]+?)'(?=(?:[\s\)\]\},.!?:;"“”]|$))/g, '$1"$2"');

  return s;
}

function longestSharedWordRun(aText, bText) {
  const a = words(aText);
  const b = words(bText);
  if (a.length === 0 || b.length === 0) return 0;

  let best = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      let run = 0;
      while (a[i + run] && b[j + run] && a[i + run] === b[j + run]) run += 1;
      if (run > best) best = run;
    }
  }
  return best;
}

function containsDirectorLabelLeak(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (/\bexample dialogue\s*:/i.test(s)) return true;
  if (/\breference dialogue\s*:/i.test(s)) return true;
  if (/(^|[\s(])(?:[A-Z][A-Za-z'’\-]+|He|She|They)\s+(?:says?|asks?|tells?|whispers?|murmurs?|replies?|snaps?|shouts?|yells?)\s*:/i.test(s)) return true;
  return false;
}

function directorBeatRequiresSpokenDialogue(directorBeat) {
  const s = normalizeInlineWhitespace(String(directorBeat || '')).trim();
  if (!s) return false;
  if (/"[^"\n]{2,}"/.test(s) || /[\u201c][^\u201d\n]{2,}[\u201d]/.test(s)) return true;
  return /\b(?:asks?|asked|says?|said|tells?|told|replies?|replied|answers?|answered|whispers?|whispered|murmurs?|murmured|mutters?|muttered|snaps?|snapped|shouts?|shouted|yells?|yelled)\b/i.test(s);
}

function containsQuotedDialogue(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  return /"[^"\n]{2,}"/.test(s) || /[\u201c][^\u201d\n]{2,}[\u201d]/.test(s);
}

function openingFeelsTooLiteralToBeat(contentText, directorBeat) {
  const beat = normalizeInlineWhitespace(String(directorBeat || '')).trim();
  const first = takeFirstSentence(contentText);
  if (!beat || !first) return false;

  const beatWords = words(beat);
  const firstWords = words(first);
  if (beatWords.length === 0 || firstWords.length === 0) return false;

  const prefixLen = Math.min(4, beatWords.length, firstWords.length);
  let prefixMatches = 0;
  for (let i = 0; i < prefixLen; i++) {
    if (beatWords[i] !== firstWords[i]) break;
    prefixMatches += 1;
  }
  if (prefixMatches >= 3) return true;

  return longestSharedWordRun(first, beat) >= 4;
}

// Abbreviation-aware, ellipsis-aware terminator detection.
// Goal: match /api/generate cursor-completeness logic so Director Mode
// never bypasses Hermes on structurally incomplete cursors.
const TITLE_ABBREVIATIONS = new Set([
  'mr', 'ms', 'mrs', 'dr', 'prof', 'sr', 'jr', 'st', 'sir', 'madam',
  'capt', 'cpt', 'lt', 'sgt', 'gen', 'rep', 'sen', 'gov', 'pres',
]);

const NON_TITLE_ABBREVIATIONS = new Set([
  'etc', 'e.g', 'i.e', 'vs', 'v',
]);

function isEllipsisAt(s, dotIndex) {
  const ch = s[dotIndex];
  if (ch === '…') return true;
  if (ch !== '.') return false;
  return s[dotIndex - 1] === '.' && s[dotIndex - 2] === '.';
}

function nextNonSpaceChar(s, i) {
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (!/\s/.test(c)) return c;
  }
  return '';
}

function prevWordToken(s, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(s[j])) j--;
  let end = j;
  while (j >= 0 && /[A-Za-z]/.test(s[j])) j--;
  const start = j + 1;
  if (end < start) return '';
  return s.slice(start, end + 1);
}

function isSentenceTerminatorAt(s, i) {
  const ch = s[i];
  if (ch === '!' || ch === '?') return true;

  // Treat ellipsis as NOT a true terminator for cursor completeness.
  if (ch === '…') return false;
  if (ch !== '.') return false;
  if (isEllipsisAt(s, i)) return false;

  // Decimal number like 3.14
  if (/\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || '')) return false;

  const token = prevWordToken(s, i);
  const t = String(token || '').toLowerCase();
  if (!t) return true;

  if (t.length === 1) return false;
  if (TITLE_ABBREVIATIONS.has(t)) return false;

  if (NON_TITLE_ABBREVIATIONS.has(t)) {
    const next = nextNonSpaceChar(s, i + 1);
    if (next && /[A-Za-z]/.test(next)) return false;
    return true;
  }

  const next = nextNonSpaceChar(s, i + 1);
  if (next && /[A-Za-z]/.test(next) && t.length <= 3) return false;

  return true;
}

function endsWithRealSentenceTerminator(text) {
  const s = String(text || '').trim();
  if (!s) return false;

  // Strip closing quotes for detection, but preserve punctuation index.
  let end = s.length - 1;
  while (end >= 0 && /\s/.test(s[end])) end--;
  while (end >= 0 && /["”']/.test(s[end])) end--;
  if (end < 0) return false;

  // Ellipsis at end is NOT complete.
  if (s[end] === '…') return false;
  if (s[end] === '.' && isEllipsisAt(s, end)) return false;

  const ch = s[end];
  if (ch !== '.' && ch !== '!' && ch !== '?') return false;
  return isSentenceTerminatorAt(s, end);
}

// Single source of truth for repair routing:
// Cursor is complete only if it ends with a real sentence terminator AND is not
// inside an open quote. Director expand must not proceed while dialogue is open.
function isCursorComplete(text) {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (!endsWithRealSentenceTerminator(s)) return false;
  return !detectInsideDialogueAtCursor(s);
}

// Detect whether the cursor is currently inside an open quote.
// Handles straight and curly quotes and mixed glyph usage.
function detectInsideDialogueAtCursor(text) {
  const s = String(text || '');

  function quoteDepthForgiving(input) {
    const t = String(input || '');
    let depth = 0;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];

      if (ch === '“') {
        depth++;
        continue;
      }

      if (ch === '”') {
        depth = Math.max(0, depth - 1);
        continue;
      }

      if (ch === '"') {
        const prev = t[i - 1] || '';
        const next = t[i + 1] || '';
        const looksLikeInches = /\d/.test(prev) || /\d/.test(next);
        const escaped = prev === '\\';
        if (looksLikeInches || escaped) continue;
        if (depth > 0) depth--;
        else depth++;
      }
    }
    return depth;
  }

  if (!s) return false;

  const MIN_WINDOW = 1400;
  const MAX_WINDOW = 12000;

  if (s.length <= MAX_WINDOW) {
    return quoteDepthForgiving(s) > 0;
  }

  let windowChars = MIN_WINDOW;
  while (true) {
    const slice = s.slice(Math.max(0, s.length - windowChars));
    const depth = quoteDepthForgiving(slice);
    if (depth === 0) return false;

    if (windowChars >= MAX_WINDOW) {
      return quoteDepthForgiving(s) > 0;
    }

    windowChars = Math.min(MAX_WINDOW, windowChars * 2);
  }
}

function ensureEndsWithSentencePunctuation(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (endsWithSentencePunctuation(s)) return s;
  return s.replace(/[\s\u00A0]+$/g, '') + '.';
}

function takeFirstSentence(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  const m = s.match(/[\s\S]*?[.!?]["”']?(?=\s|$)/);
  return (m ? m[0] : s).trim();
}

function takeFirstNSentences(text, maxSentences = 5) {
  const s = String(text || '').trim();
  const n = Number.isFinite(maxSentences) ? Math.floor(maxSentences) : 0;
  if (!s || n <= 0) return '';

  const sentences = s.match(/[^.!?\n]+[.!?]["”']?/g);
  if (!sentences || sentences.length === 0) return s;
  return sentences.slice(0, n).join(' ').replace(/\s+/g, ' ').trim();
}

function sentenceBoundaryIndicesSoft(text) {
  const s = String(text || '');
  const out = [];
  const re = /[.!?…]+["”']?(?=\s|$)/g;
  let m;
  while ((m = re.exec(s))) out.push(re.lastIndex);
  return out;
}

function quoteDepthAt(text, initialDepth = 0) {
  const s = String(text || '');
  let depth = Math.max(0, Math.floor(Number(initialDepth) || 0));
  let ok = true;
  for (const ch of s) {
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
      depth = depth ? depth - 1 : depth + 1;
      continue;
    }
  }
  return { ok, depth };
}

function autoParagraphBreakAfterSentences(text, afterSentences = 3) {
  let s = String(text || '');
  if (!s.trim()) return s;

  // Canonicalize blank lines so the editor reliably sees paragraph breaks.
  s = s.replace(/\r\n/g, '\n');
  s = s.replace(/\n[\t \u00A0]*\n/g, '\n\n');
  s = s.replace(/\n{3,}/g, '\n\n');

  const target = Math.max(1, Math.floor(Number(afterSentences) || 1));

  const trySplitOnce = (segment, targetSentences, initialDepth) => {
    const seg = String(segment || '');
    if (!seg.trim()) return null;

    const boundaries = sentenceBoundaryIndicesSoft(seg);
    const n = Math.max(1, Math.floor(Number(targetSentences) || 1));
    if (boundaries.length <= n) return null;

    const maxTry = Math.min(6, boundaries.length);
    const sentenceCountsToTry = [];
    for (let k = n; k >= 1; k--) sentenceCountsToTry.push(k);
    for (let k = n + 1; k <= maxTry; k++) sentenceCountsToTry.push(k);

    for (const k of sentenceCountsToTry) {
      if (k < 1 || k > boundaries.length) continue;
      const endIdx = boundaries[k - 1];
      if (!endIdx || endIdx < 0) continue;

      const head = seg.slice(0, endIdx).trimEnd();
      const rest = seg.slice(endIdx).replace(/^[\s\u200B\u200C\u200D]+/, '');
      if (!rest.trim()) continue;

      const q = quoteDepthAt(head, initialDepth);
      if (!q.ok || q.depth !== 0) continue;

      return { head, rest };
    }

    return null;
  };

  const paras = s.split(/\n\s*\n/);
  const outParas = [];
  let depth = 0;
  for (const p of paras) {
    let seg = String(p || '');
    if (!seg.trim()) continue;

    let safety = 0;
    while (sentenceBoundaryIndicesSoft(seg).length > target && safety++ < 4) {
      const split = trySplitOnce(seg, target, depth);
      if (!split) break;
      outParas.push(split.head);
      seg = split.rest;
      depth = 0;
    }

    outParas.push(seg);
    const qEnd = quoteDepthAt(seg, depth);
    depth = qEnd.ok ? qEnd.depth : depth;
  }

  const joined = outParas.join('\n\n');
  return joined.trim() ? joined : s;
}

function capitalizeParagraphLead(text) {
  return String(text || '').replace(/^([\s"“'([{]*)([a-z])/, (m, prefix, ch) => `${prefix}${String(ch || '').toUpperCase()}`);
}

function ensureCapitalizedParagraphStarts(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  const paras = s.split(/\n\s*\n/).map((p) => String(p || ''));

  const fixed = [];
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i] || '';
    if (!p.trim()) {
      fixed.push(p);
      continue;
    }

    // Only capitalize the paragraph lead if this is the first paragraph
    // or the previous paragraph ends with a sentence terminator. This
    // avoids turning mid-sentence continuations like "There was a knock..."
    // into "There was A knock..." when the model inserted a paragraph break.
    if (i === 0) {
      fixed.push(capitalizeParagraphLead(p));
      continue;
    }

    const prev = String(paras[i - 1] || '').trim();
    const prevEndsSentence = /[.!?…][)\]\}"'”“’]*$/.test(prev);
    if (prevEndsSentence) fixed.push(capitalizeParagraphLead(p));
    else fixed.push(p);
  }

  return fixed.join('\n\n').trim();
}

function stripMarkdownEmphasis(text) {
  let s = String(text || '');
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s
      .replace(/\*\*([^\n*]{1,200})\*\*/g, '$1')
      .replace(/\*([^\n*]{1,200})\*/g, '$1')
      .replace(/_([^\n_]{1,200})_/g, '$1');
    if (s === before) break;
  }
  return s;
}

function sanitizeModelOutput(text) {
  let s = String(text || '');
  s = s.replace(/\r\n/g, '\n');
  s = stripMarkdownEmphasis(s);
  s = s.replace(/[\*_]{2,}/g, '');
  s = s.replace(/[\t ]{2,}/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function normalizeSentenceCase(text) {
  let s = String(text || '');
  if (!s) return s;

  // Fix obvious model fragments such as "researching. a certain implant".
  s = s.replace(/([.!?]["â€']?\s+)([a-z])/g, (m, prefix, ch) => `${prefix}${String(ch || '').toUpperCase()}`);
  s = s.replace(/(^|\n\n)([\s"â€œ'([{]*)([a-z])/g, (m, boundary, prefix, ch) => `${boundary}${prefix}${String(ch || '').toUpperCase()}`);
  return s;
}

function joinInsertions(prefix, suffix) {
  const a = String(prefix || '');
  const b = String(suffix || '');
  if (!a) return b;
  if (!b) return a;

  if (/^\s/.test(b) || /^[,.;:!?)/\]”'\-—]/.test(b)) return a + b;
  if (/\s$/.test(a)) return a + b;
  return a + ' ' + b;
}

function joinInsertionsCursorAware(prefix, suffix, { isMidWord = false } = {}) {
  // When the cursor is inside a word, we must not insert boundary whitespace.
  // Otherwise, fall back to the conservative word-join helper.
  if (isMidWord) return `${String(prefix || '')}${String(suffix || '')}`;
  return joinInsertions(prefix, suffix);
}

function detectMidWordConfidence(text) {
  const t = String(text || '');
  const tail = t.slice(-60);

  const m = tail.match(/([A-Za-z]+)$/);
  if (!m) return 0;

  const frag = m[1] || '';
  if (!frag) return 0;
  if (frag === 'I') return 0;

  const len = frag.length;
  const isCapital = frag[0] === frag[0].toUpperCase();
  const lower = frag.toLowerCase();

  const common3 = new Set(['the', 'and', 'for', 'but', 'not', 'you', 'are', 'was', 'his', 'her', 'she', 'him', 'who', 'had']);
  const common4 = new Set(['that', 'with', 'have', 'this', 'from', 'they', 'were', 'your', 'just', 'when', 'then', 'what', 'said']);
  const common5 = new Set(['there', 'their', 'would', 'could', 'about', 'which', 'where', 'these', 'those', 'after', 'before']);

  const endsWithDoubleLetter = /([A-Za-z])\1$/.test(frag);

  let score = 0;

  if (isCapital && len >= 2 && len <= 5) score = 0.9;
  else if (len <= 2) score = isCapital ? 0.75 : 0.1;
  else if (len === 3) score = common3.has(lower) ? 0.15 : 0.55;
  else if (len === 4) score = common4.has(lower) ? 0.2 : 0.45;
  else if (len === 5) score = common5.has(lower) ? 0.25 : 0.55;
  else score = 0.35;

  if (endsWithDoubleLetter && !isCapital) score = Math.max(score, 0.75);
  return Math.max(0, Math.min(1, score));
}

function detectGrammarState(text) {
  const t = String(text || '');
  const tail = t.slice(-300);

  const insideDialogue = detectInsideDialogueAtCursor(t);
  const midWordConfidence = detectMidWordConfidence(t);
  const midWord = midWordConfidence >= 0.7;
  const midSentence = !/[.!?]["”']?\s*$/.test(tail);

  return {
    insideDialogue,
    midWord,
    midWordConfidence,
    midSentence,
    narrativeTense: detectNarrativeTense(t),
  };
}

function stripDialogueForTense(text) {
  return String(text || '')
    .replace(/"[^"\n]*(?:"|$)/g, ' ')
    .replace(/â€œ[^â€\n]*(?:â€|$)/g, ' ');
}

function detectNarrativeTense(text) {
  const prose = stripDialogueForTense(text).slice(-5000);
  if (!prose.trim()) return 'unknown';

  const lower = prose.toLowerCase();
  const pastMatches = lower.match(/\b(?:was|were|had|did|said|asked|whispered|murmured|replied|snapped|looked|glanced|turned|stepped|leaned|nodded|watched|caught|felt|kept|shifted|smiled|frowned|reached|pulled|pushed|moved|started|stopped|pressed|opened|closed|settled|followed|waited|noticed|realized|remembered|thought)\b/g) || [];
  const presentMatches = lower.match(/\b(?:is|are|has|does|says|asks|whispers|murmurs|replies|snaps|looks|glances|turns|steps|leans|nods|watches|catches|feels|keeps|shifts|smiles|frowns|reaches|pulls|pushes|moves|starts|stops|presses|opens|closes|settles|follows|waits|notices|realizes|remembers|thinks)\b/g) || [];

  if (pastMatches.length >= Math.max(4, presentMatches.length * 1.5)) return 'past';
  if (presentMatches.length >= Math.max(4, pastMatches.length * 1.5)) return 'present';
  return 'unknown';
}

function grammarInstructionFromState(grammarState) {
  const tense = grammarState?.narrativeTense || 'unknown';
  const bits = [];
  if (tense === 'past') bits.push('Use past tense narration. Present-tense director wording is instruction only.');
  else if (tense === 'present') bits.push('Use present tense narration because the surrounding story uses it.');
  else bits.push('Infer tense from the story context and keep it consistent.');

  if (grammarState?.insideDialogue) bits.push('The cursor is inside dialogue; finish or continue that dialogue cleanly.');
  else if (grammarState?.midSentence) bits.push('The cursor is not at a clean sentence boundary; splice grammatically before continuing.');

  return bits.join(' ');
}

function hasLowercaseSentenceStart(text) {
  return /[.!?]["â€']?\s+[a-z]/.test(String(text || ''));
}

function hasPresentTenseDrift(text, grammarState, characterNames = []) {
  if (grammarState?.narrativeTense !== 'past') return false;

  const prose = stripDialogueForTense(text);
  if (!prose.trim()) return false;

  const verbs = 'is|are|has|does|says|asks|whispers|murmurs|replies|snaps|looks|glances|turns|steps|leans|nods|watches|catches|feels|keeps|shifts|smiles|frowns|reaches|pulls|pushes|moves|starts|stops|presses|opens|closes|settles|follows|waits|notices|realizes|remembers|thinks|gives|makes|takes';
  const nameAlternates = (Array.isArray(characterNames) ? characterNames : [])
    .map((name) => String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .filter(Boolean)
    .slice(0, 24);
  const possessiveSubject = `[A-Z][A-Za-z'â€™-]+['â€™]s\\s+(?:subtle\\s+|slow\\s+|quick\\s+|sharp\\s+|lazy\\s+)?[A-Za-z][A-Za-z'â€™-]+`;
  const subject = nameAlternates.length > 0
    ? `(?:${nameAlternates.join('|')}|${possessiveSubject}|He|She|They|It|His|Her|Their|The\\s+[A-Za-z][A-Za-z'â€™-]+|A\\s+[A-Za-z][A-Za-z'â€™-]+|An\\s+[A-Za-z][A-Za-z'â€™-]+|[A-Z][A-Za-z'â€™-]+(?:['â€™]s)?)`
    : `(?:${possessiveSubject}|He|She|They|It|His|Her|Their|The\\s+[A-Za-z][A-Za-z'â€™-]+|A\\s+[A-Za-z][A-Za-z'â€™-]+|An\\s+[A-Za-z][A-Za-z'â€™-]+|[A-Z][A-Za-z'â€™-]+(?:['â€™]s)?)`;

  const re = new RegExp(`\\b${subject}\\s+(?:subtle\\s+|slow\\s+|quick\\s+|sharp\\s+|lazy\\s+)?(?:${verbs})\\b`, 'g');
  const matches = prose.match(re) || [];
  if (matches.length >= 2) return true;

  const first = takeFirstSentence(prose);
  return matches.length >= 1 && first && first.includes(matches[0]);
}

function directorDraftGrammarIssue(candidate, grammarState, characterNames = []) {
  const text = String(candidate || '');
  if (!text.trim()) return 'empty';
  if (hasLowercaseSentenceStart(text)) return 'sentence-case';
  if (hasPresentTenseDrift(text, grammarState, characterNames)) return 'tense-drift';
  return '';
}

function buildCursorSafeBufferFromPlainText(plainText) {
  const chapterTailLocal = tailWindow(plainText, 1200);
  const tailParagraphsLocal = String(chapterTailLocal || '')
    .trimEnd()
    .split(/\n\s*\n/)
    .map((p) => String(p || '').trim())
    .filter(Boolean);

  const currentParagraphLocal = tailParagraphsLocal.length > 0 ? tailParagraphsLocal[tailParagraphsLocal.length - 1] : '';
  const lastCompleteParagraphLocal = tailParagraphsLocal.length > 1 ? tailParagraphsLocal[tailParagraphsLocal.length - 2] : '';

  const out = lastCompleteParagraphLocal
    ? ['LAST COMPLETE PARAGRAPH', lastCompleteParagraphLocal, '', 'CURRENT PARAGRAPH (cursor anchored)', currentParagraphLocal].join('\n')
    : ['CURRENT PARAGRAPH (cursor anchored):', currentParagraphLocal].join('\n');

  return String(out || '').replace(/\n{2,}/g, '\n').trim();
}

function htmlToPlainText(html) {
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

function extractJsonFromText(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]);
    } catch {
      // fall through
    }
  }

  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last !== -1 && last > first) {
    const slice = raw.slice(first, last + 1);
    try {
      return JSON.parse(slice);
    } catch {
      return null;
    }
  }

  return null;
}

// The model sometimes returns JSON-like text that is NOT valid JSON because it contains
// unescaped dialogue quotes inside the content string (e.g. he said, "Hello?").
// In that case JSON.parse fails and we must still salvage the intended prose.
function extractContentFromQuasiJson(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  const keyIdx = raw.search(/"content"\s*:\s*/);
  if (keyIdx === -1) return null;

  const after = raw.slice(keyIdx).replace(/^\s*"content"\s*:\s*/i, '');
  const startQuote = after.indexOf('"');
  if (startQuote === -1) return null;

  // Prefer the last quote before the final closing brace.
  const endBrace = raw.lastIndexOf('}');
  const endQuote = raw.lastIndexOf('"', endBrace === -1 ? raw.length - 1 : endBrace);
  const absoluteStartQuote = raw.indexOf('"', keyIdx + raw.slice(keyIdx).indexOf(':'));
  if (absoluteStartQuote === -1 || endQuote === -1 || endQuote <= absoluteStartQuote) return null;

  const inner = raw.slice(absoluteStartQuote + 1, endQuote);
  const cleaned = String(inner)
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .trim();

  return cleaned || null;
}

async function callOpenRouter({ system, user, model, temperature = 1.0, top_p = 0.99, maxTokens = 520 }) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    const err = new Error('Missing OPENROUTER_API_KEY');
    err.statusCode = 500;
    throw err;
  }

  const primaryModel = model || process.env.OPENROUTER_DIRECTOR_MODEL || MODELS.CREATIVE;
  const fallbackModel = process.env.OPENROUTER_FALLBACK_MODEL || process.env.OPENROUTER_PRIMARY_MODEL || 'microsoft/wizardlm-2-8x22b';

  const callOnce = async (modelName) => {
    const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature,
        top_p,
        max_tokens: maxTokens,
      }),
    });

    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }

    if (!resp.ok) {
      const err = new Error(`OpenRouter error (${resp.status})`);
      err.statusCode = 502;
      err.details = { model: modelName, status: resp.status, data };
      throw err;
    }

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      const err = new Error('Invalid OpenRouter response');
      err.statusCode = 502;
      err.details = { model: modelName, data };
      throw err;
    }

    return content;
  };

  try {
    return await callOnce(primaryModel);
  } catch (err) {
    // Mirror /api/generate behavior: if primary model is unavailable (e.g. 404), retry with fallback.
    try {
      const content = await callOnce(fallbackModel);
      return content;
    } catch (err2) {
      // Preserve the original error but include fallback details.
      try {
        err.details = { primary: err?.details, fallback: err2?.details };
      } catch (e) {}
      throw err;
    }
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const debug = String(req?.query?.debug || '') === '1' || String(process.env.DEBUG_DIRECTOR || '') === '1';
    const { mode = 'suggestions', chapterContent = '', directorPrompt = '' } = req.body || {};
    const ctx = buildStoryContextFromBody(req.body || {});
    const plainBase = htmlToPlainText(chapterContent);
    const grammarBase = detectGrammarState(plainBase);

    const hasExplicitPresentList = ctx?.presentCharactersProvided === true;
    const storyGrammarInstruction = grammarInstructionFromState(grammarBase);
    const characterNames = (() => {
      try {
        const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
        const names = list.map((c) => String(c?.name || '').trim()).filter(Boolean);
        return [...new Set(names)].slice(0, 24);
      } catch {
        return [];
      }
    })();
    const presentNames = (() => {
      try {
        if (!hasExplicitPresentList) return [];
        const list = Array.isArray(ctx?.presentCharacters) ? ctx.presentCharacters : [];
        const names = list.map((c) => String(c?.name || '').trim()).filter(Boolean);
        return [...new Set(names)].slice(0, 24);
      } catch {
        return [];
      }
    })();

    const castAndSceneBlock = (() => {
      const lines = [];
      if (characterNames.length > 0) {
        lines.push(`CHARACTERS (use only these names): ${characterNames.join(', ')}`);
      } else {
        lines.push('CHARACTERS: (none provided)');
      }

      if (hasExplicitPresentList) {
        lines.push(`PRESENT IN SCENE (authoritative): ${presentNames.length > 0 ? presentNames.join(', ') : '(none)'}`);
        lines.push(
          'SCENE RULES: Only characters in PRESENT IN SCENE may speak or physically act. Off-scene characters may only speak/act if you explicitly write remote communication (phone/radio/text) or a clear on-page entrance/arrival.'
        );
      } else {
        lines.push(
          'SCENE RULES: Infer who is physically present from the story context. Avoid making other listed characters speak/act unless you explicitly write remote communication (phone/radio/text) or a clear on-page entrance/arrival.'
        );
      }

      lines.push('HARD RULE: Do not invent new named characters.');
      return lines.join('\n');
    })();

    const sceneCastSystemRules = [
      'CAST CONSTRAINTS:',
      '- Do not invent new named characters.',
      '- Only use names from the provided Characters list when available.',
      '- If a Present-in-scene list is provided, only those characters may speak/act unless you explicitly write remote communication (phone/radio/text) or an on-page entrance/arrival.',
    ].join('\n');

    if (mode !== 'suggestions' && mode !== 'expand') {
      return res.status(400).json({ error: 'Invalid mode. Use "suggestions" or "expand".' });
    }

    if (mode === 'expand' && !String(directorPrompt || '').trim()) {
      return res.status(400).json({ error: 'expand mode requires "directorPrompt"' });
    }

    // Director suggestions do not need sentence repair.
    // Director execution (expand) MUST ensure the cursor is sentence-complete before continuing.
    const legacyCursorCompleteBase = /[.!?]["”']?\s*$/.test(String(plainBase || '').trim());
    const cursorCompleteBase = isCursorComplete(plainBase);
    if (debug && legacyCursorCompleteBase && !cursorCompleteBase) {
      console.log('[api/director][REPAIR_GATE_CHANGED]', {
        legacyCursorCompleteBase,
        cursorCompleteBase,
        insideOpenDialogue: detectInsideDialogueAtCursor(plainBase),
        endsWithRealSentenceTerminator: endsWithRealSentenceTerminator(plainBase),
        tail: String(plainBase || '').slice(-160),
      });
    }
    const needsSentenceFinish = mode === 'expand' && !cursorCompleteBase;

    let repairPrefix = '';
    let plain = plainBase;
    let repairModelUsed = null;
    if (needsSentenceFinish) {
      // Use the shared story finisher (same as /api/generate) to make the cursor sentence-complete
      // before executing the Director beat.
      //
      // Director requests may optionally provide client cursor metadata (isMidWord, prev/next chars).
      // If not provided, we do NOT attempt a server-side mid-word heuristic.
      const baseIsMidWord = ctx?.isMidWord === true;

      const maxPasses = 2;
      let repairFailed = false;
      for (let pass = 0; pass < maxPasses; pass++) {
        const passCtx = {
          ...ctx,
          // Mid-word should only apply to the first repair pass; once we insert anything,
          // the cursor is effectively at a word boundary again.
          isMidWord: pass === 0 ? baseIsMidWord : false,
        };

        const fin = await finishSentence({
          purpose: 'base-repair',
          textSoFar: plain,
          ctx: passCtx,
          priorFinishers: [],
          seed: `${String(ctx?.title || '')}|director-pre|${pass}`,
          rawOutput: false,
          debug: false,
        });

        if (!fin || fin.ok !== true) {
          repairFailed = true;
          console.warn('[api/director] finisher pre-repair failed', { pass, status: fin && fin.status });
          break;
        }

        const insertion = String(fin.text || '');
        repairModelUsed = fin.modelUsed || repairModelUsed;
        if (!insertion.trim()) break;

        repairPrefix = joinInsertionsCursorAware(repairPrefix, insertion, { isMidWord: passCtx.isMidWord === true });
        plain = joinInsertionsCursorAware(plain, insertion, { isMidWord: passCtx.isMidWord === true });

        if (isCursorComplete(plain)) break;
      }
    }

    const cursorCompleteAfterRepair = isCursorComplete(plain);

    try {
      res.setHeader('X-Cursor-Complete-Base', cursorCompleteBase ? '1' : '0');
      res.setHeader('X-Repair-Ran', needsSentenceFinish ? '1' : '0');
      if (needsSentenceFinish) res.setHeader('X-Repair-Model-Used', repairModelUsed || MODELS.PRECISION);
      res.setHeader('X-Cursor-Complete-After-Repair', cursorCompleteAfterRepair ? '1' : '0');
      res.setHeader('X-Creative-Model-Used', MODELS.CREATIVE);
      res.setHeader('X-Models-Used', [needsSentenceFinish ? (repairModelUsed || MODELS.PRECISION) : null, MODELS.CREATIVE].filter(Boolean).join(','));
    } catch (e) {}

    let fallbackToModelRepair = false;
    if (needsSentenceFinish && !cursorCompleteAfterRepair) {
      // Do not hard-fail here. As a fallback, instruct the creative model to
      // finish the sentence and then apply the director beat. This mirrors the
      // normal text flow where generation can both finish and continue.
      fallbackToModelRepair = true;
      console.warn('[api/director] pre-repair did not produce a complete sentence; falling back to model repair');
    }

    const repairInstruction = fallbackToModelRepair && mode === 'expand'
      ? 'If the STORY CONTEXT ends mid-sentence, FIRST finish that sentence naturally (do not repeat or rewrite prior text), then continue and incorporate the director guidance below.'
      : '';
    const requiresSpokenDialogue = mode === 'expand' && directorBeatRequiresSpokenDialogue(directorPrompt);
    const spokenDialogueInstruction = requiresSpokenDialogue
      ? '- Dialogue execution rule: The director beat asks for spoken speech. You MUST include an actual quoted spoken line that performs the ask/tell/reply in-scene; do not summarize that a question or statement happened.'
      : '';

    const system =
      mode === 'suggestions'
        ? `You are in DIRECTOR SUGGESTION MODE.

Your job is to suggest POSSIBLE STORY DIRECTIONS.
You are NOT writing prose.

Rules:
- Output short beat IDEAS only.
- Write each beat as a simple present-tense story event, starting with a subject (character name/pronoun/object).
- Do NOT use imperative/directive phrasing (do NOT start with: "Have...", "Make...", "Let...").
- If you suggest a line of dialogue, output only the quoted line, like: "..."
- Do NOT format dialogue beats as screenplay labels such as "Jules says: ..." or "Jules: ..."
- Do NOT write full prose paragraphs from the story.
- Each suggestion must advance the story.
- Keep each suggestion under 12 words.
- Be specific about the immediate action.
- No emotions, thoughts, or internal states.
- Dialogue is allowed only if it propels the action.

${sceneCastSystemRules}


Think like a film director, not a novelist.`
        : `${repairInstruction}
      You are in DIRECTOR EXECUTION MODE.

You must continue the story ONCE, obeying the director instruction.

Rules:
- Do NOT recap earlier events.
- Do NOT repeat the story so far.
- Continue directly from the current moment.
- Write 5 sentences unless the moment resolves cleanly in 4.
- Never exceed 5 sentences.
- Match the existing story's narrative voice (POV/person) and tense.
- Use past tense unless the provided story context clearly uses another tense.
- If the director instruction is written in present tense, treat it as an instruction only; the prose must still match the story's tense.
- Treat the director instruction as a guiding beat, not quoted prose.
- Treat any quoted dialogue inside the beat as optional reference dialogue, not mandatory wording.
- Never output metatext like "Reference dialogue:" or speaker labels like "Jules says:".
- Pacing rule: Do NOT execute the director beat in the first sentence. Use sentence 1 as a micro-setup (sensory detail, movement, reaction, or a tiny decision) that stays in the current moment.
- Build-up rule: sentence 2 should deepen pressure, blocking, or attention before the beat lands.
- Incorporation rule: incorporate the director beat naturally in sentence 3–5, not as the opening clause and not as a pasted instruction.
- Expansion rule: add connective tissue around the beat so it feels discovered in-scene, not inserted from notes.
- Do NOT copy the director instruction word-for-word.
- Do NOT include the director instruction as a sentence in the story.
- If the director beat says a character asks/says/tells/replies/whispers something, dramatize it with actual quoted dialogue instead of summarizing it.
- You MAY reuse proper nouns (character names/places) and concrete props, but rephrase everything else.
- Avoid reusing beat phrasing in the opening. In particular, do not begin with a prepositional paraphrase of the beat (e.g., "In wolf form, ..." / "As a wolf, ..." / "In X, ...").
- Never reuse 4+ consecutive words from the director beat in narration.
- Exception: if the director beat includes an explicit quoted line of dialogue, you MAY use that exact quote.
- Convert the beat into natural prose that matches the story's voice and tense.
- Do NOT open by restating the beat as a transition sentence.
- Start from the current moment/POV/sensory detail, then incorporate the beat naturally.

${sceneCastSystemRules}

Examples:
- Beat: "Jax and Aiden walk over to Finn"
  BAD opening: "Jax and Aiden walked over to Finn."
  GOOD opening: "Finn felt a shadow fall across his tray before he looked up."
- Beat: "Jax play bows in wolf form"
  BAD opening: "In wolf form, Jax play bowed..."
  BETTER pacing: "Aiden caught the shift in Jax's posture before it became a challenge."
- Do NOT stack commas or clauses; stop then start a new sentence. 
- Focus only on immediate action.
- No internal monologue unless already present.
- If you write spoken dialogue, use straight double quotes ("...") and never single quotes.
- Never leave an open quote when you stop; if you open a quote, close it.
${spokenDialogueInstruction}`;

    const user = mode === 'suggestions'
      ? `Given the STORY, suggest 4 possible NEXT STORY DIRECTIONS.

Each suggestion must be a short beat idea (not prose).
Format beats as declarative present-tense events (e.g., "Jax and Aiden wander through the forest").

Return ONLY JSON:
{
  "suggestions": ["...", "...", "...", "..."]
}

CAST + SCENE (authoritative):
${castAndSceneBlock}

STORY CONTEXT (for reference only):
${plain.slice(-800)}`
      : `Given the STORY CONTEXT, continue the story ONCE following this beat.

CAST + SCENE (authoritative):
${castAndSceneBlock}

STORY GRAMMAR (authoritative):
${storyGrammarInstruction}

    DIRECTOR BEAT (guidance only):
    - Interpret and incorporate it; do NOT copy its phrasing into prose.
    - Match story tense/voice; rewrite the beat in narrative form.
    ${requiresSpokenDialogue ? '- This beat requires actual quoted dialogue in the output.' : ''}
    ${normalizeDirectorBeatForModel(directorPrompt)}

Return ONLY JSON:
{
  "content": "..."
}

STORY CONTEXT (last part only):
${plain.slice(-1200)}

CRITICAL:
- Start writing AFTER the final character of the story context.
- Do NOT repeat or paraphrase the final sentence of the story context.`;

    const maxDirectorAttempts = mode === 'expand' ? 2 : 1;
    let raw = '';
    let parsed = null;
    let contentRaw = '';
    let lastDirectorRejectReason = '';
    let lastDirectorDraftRaw = '';

    for (let attempt = 0; attempt < maxDirectorAttempts; attempt++) {
      const retrySystem = mode === 'expand' && attempt > 0
        ? `${system}\n\nRETRY INSTRUCTION:\nYour previous draft failed this check: ${lastDirectorRejectReason || 'quality'}. Rebuild it with more setup, clean sentence grammar, no speaker-label formatting, and strict adherence to STORY GRAMMAR.`
        : system;
      const retryUser = mode === 'expand' && attempt > 0
        ? `${user}\n\nRETRY REQUIREMENTS:\n- Do not restate the beat in sentence one.\n- Do not use labels like \"Jules says:\" or \"Reference dialogue:\" in prose.\n- Add more lead-in before the beat becomes explicit.`
          + (requiresSpokenDialogue ? `\n- Include at least one actual quoted spoken line that performs the director beat.` : '')
          + `\n- ${storyGrammarInstruction}`
          + `\n- Every sentence must be grammatical and sentence-cased.`
        : user;

      raw = await callOpenRouter({ system: retrySystem, user: retryUser });
      parsed = extractJsonFromText(raw);

      if (mode === 'suggestions') break;

      const draftRaw = typeof parsed?.content === 'string'
        ? parsed.content
        : (extractContentFromQuasiJson(raw) || String(raw || '').trim());
      lastDirectorDraftRaw = draftRaw;

      const candidate = takeFirstNSentences(sanitizeModelOutput(draftRaw), 5);
      if (!candidate) {
        lastDirectorRejectReason = 'empty';
        continue;
      }
      if (containsDirectorLabelLeak(candidate)) {
        lastDirectorRejectReason = 'label leak';
        continue;
      }
      if (requiresSpokenDialogue && !containsQuotedDialogue(candidate)) {
        lastDirectorRejectReason = 'missing quoted dialogue required by director beat';
        continue;
      }
      if (openingFeelsTooLiteralToBeat(candidate, directorPrompt)) {
        lastDirectorRejectReason = 'too literal to director beat';
        continue;
      }
      const grammarIssue = directorDraftGrammarIssue(candidate, grammarBase, characterNames);
      if (grammarIssue) {
        lastDirectorRejectReason = grammarIssue;
        continue;
      }

      contentRaw = candidate;
      break;
    }

    if (mode === 'suggestions') {
      const suggestions = Array.isArray(parsed?.suggestions)
        ? parsed.suggestions
            .map(s => normalizeDirectorSuggestionBeat(String(s ?? '').replace(/\n+/g, ' ')))
            .map(s => s.split(/\s+/).slice(0, 14).join(' '))
            .map(s => normalizeDirectorDialogueQuotes(s))
            .filter(s => s.trim().length > 0)
            .slice(0, 4)
        : [];
      return res.status(200).json({ suggestions });
    }

    let content = sanitizeModelOutput(contentRaw || lastDirectorDraftRaw || '');
    content = normalizeSentenceCase(content);
    // Deterministic clamp so UI gets consistent length.
    // (Prompt asks for 4–5; we enforce max 5 to prevent runaways.)
    content = takeFirstNSentences(content, 5);

    // Shared finisher safety pass: ensure Director output never leaves the cursor mid-sentence
    // or inside an open quote. This does not change Director decoding params; it only finishes
    // the final sentence if needed.
    try {
      const fullAfter = joinInsertions(plain, content);
      if (!isCursorComplete(fullAfter)) {
        const fin = await finishSentence({
          purpose: 'base-repair',
          textSoFar: fullAfter,
          ctx,
          priorFinishers: [],
          seed: `${String(ctx?.title || '')}|director-post`,
          debug: false,
        });
        if (fin && fin.ok && String(fin.text || '').trim()) {
          content = joinInsertions(content, String(fin.text || ''));
        }
      }
    } catch (e) {}

    const combined = repairPrefix ? joinInsertions(repairPrefix, content) : content;
    const combinedWithParagraphs = ensureCapitalizedParagraphStarts(autoParagraphBreakAfterSentences(combined, 3));
    const finalContent = normalizeDirectorDialogueQuotes(combinedWithParagraphs);
    return res.status(200).json({ content: finalContent });
  } catch (err) {
    const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    console.error('[api/director] error', err);
    return res.status(status).json({
      error: err?.message || 'Internal server error',
      details: err?.details,
    });
  }
}

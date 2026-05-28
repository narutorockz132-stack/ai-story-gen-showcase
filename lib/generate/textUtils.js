// lib/generate/textUtils.js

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

function envBool(name, fallback = false) {
  const raw = process.env[name];
  if (raw == null || raw === '') return !!fallback;
  const v = String(raw).trim().toLowerCase();
  if (!v) return !!fallback;
  if (v === '1' || v === 'true' || v === 'yes' || v === 'y' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'n' || v === 'off') return false;
  return !!fallback;
}

function normalizeQuoteSpacing(text, { startedInsideOpenDialogue = false } = {}) {
  const s = String(text || '');
  if (!s) return '';
  if (!s.includes('"') && !s.includes('“') && !s.includes('”')) return s;

  let out = '';
  let asciiDepth = startedInsideOpenDialogue ? 1 : 0;
  let curlyDepth = 0;
  const isTrimSpace = (ch) => ch === ' ' || ch === '\t';
  const looksLikeClosingAsciiQuote = (idx) => {
    const prev = s[idx - 1] || '';
    if (!/[.!?…]/.test(prev)) return false;
    const after = s.slice(idx + 1, idx + 100);
    if (!after.trim()) return true;
    return /^\s*(?:He|She|They|[A-Z][A-Za-z'\u2019-]{1,40}(?:['\u2019]s\s+[a-z][A-Za-z'\u2019-]{1,40})?)\s+[a-z][A-Za-z'\u2019-]{1,40}\b/.test(after);
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '“') {
      curlyDepth += 1;
      out += ch;
      let j = i + 1;
      while (j < s.length && isTrimSpace(s[j])) j++;
      i = j - 1;
      continue;
    }
    if (ch === '”') {
      out = out.replace(/[ \t]+$/g, '');
      if (curlyDepth > 0) curlyDepth -= 1;
      else if (asciiDepth > 0) asciiDepth = 0;
      out += ch;
      continue;
    }
    if (ch === '"') {
      if (asciiDepth === 0 && curlyDepth === 0 && looksLikeClosingAsciiQuote(i)) {
        out = out.replace(/[ \t]+$/g, '');
        out += ch;
        continue;
      }
      const isOpening = asciiDepth === 0 && curlyDepth === 0;
      if (isOpening) {
        out += ch;
        asciiDepth = 1;
        let j = i + 1;
        while (j < s.length && isTrimSpace(s[j])) j++;
        i = j - 1;
        continue;
      }
      out = out.replace(/[ \t]+$/g, '');
      out += ch;
      if (asciiDepth > 0) asciiDepth = 0;
      else if (curlyDepth > 0) curlyDepth = 0;
      continue;
    }
    out += ch;
  }
  return out.replace(/ {2,}/g, ' ');
}

function normalizeDialogueBoundarySpacing(text, { startedInsideOpenDialogue = false } = {}) {
  const s = String(text || '');
  if (!s) return '';
  return sanitizeDialogueBoundaries(s, { startedInsideOpenDialogue });
}

function normalizeEllipsisRuns(text) {
  let s = String(text || '');
  if (!s) return '';
  s = s.replace(/\.(?:[\s.]*\.)+/g, '...');
  s = s.replace(/\.\s*\.\s*\.(?:\s*\.)*/g, '...');
  s = s.replace(/\.{4,}/g, '...');
  s = s.replace(/…(?:\s*…)+/g, '…');
  return s;
}

function normalizeInlineWhitespace(text, { startedInsideOpenDialogue = false } = {}) {
  const s = normalizeEllipsisRuns(String(text || ''))
    .replace(/\r\n/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n[\t \u00A0]*\n/g, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return sanitizeDialogueBoundaries(s, { startedInsideOpenDialogue });
}

function normalizeInlineWhitespacePreserveLeading(text, { startedInsideOpenDialogue = false } = {}) {
  const s = normalizeEllipsisRuns(String(text || ''))
    .replace(/\r\n/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n[\t \u00A0]*\n/g, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[\t ]+$/g, '');
  return sanitizeDialogueBoundaries(s, { startedInsideOpenDialogue });
}

const DIALOGUE_ATTRIBUTION_BOUNDARY_VERBS = [
  'shifted', 'watched', 'met', 'stared', 'looked', 'leaned', 'reached',
  'swallowed', 'nodded', 'shook', 'sighed', 'muttered', 'said', 'asked',
  'answered', 'replied', 'whispered', 'continued', 'added', 'finished',
  'admitted', 'pressed', 'traced', 'turned', 'trailed', 'snapped', 'told',
  'growled', 'groaned', 'grunted', 'gasped', 'moaned', 'hissed',
  'hit', 'closed',
  'opened', 'copied', 'pasted', 'typed', 'saved', 'clicked', 'tapped',
  'pushed', 'pulled', 'set', 'grabbed', 'picked', 'lifted', 'lowered',
  'slipped', 'stepped', 'moved', 'walked', 'hurried', 'headed', 'started',
  'followed', 'crossed', 'left', 'exited', 'jabbed', 'punched', 'steered',
  'ushered', 'bit', 'paused', 'realized', 'realised', 'blinked', 'froze',
  'smiled', 'frowned', 'grinned', 'exhaled', 'inhaled', 'buzzed', 'rang',
  'vibrated', 'pinged', 'chirped', 'lit',
];

function trimInteriorQuotePadding(text) {
  const s = String(text || '');
  if (!s) return '';
  const quoteChars = new Set(['"', '\u201c', '\u201d']);
  const isSpace = (ch) => ch === ' ' || ch === '\t';
  const looksLikeClosingAsciiQuote = (idx) => {
    const prev = s[idx - 1] || '';
    if (!/[.!?…]/.test(prev)) return false;
    const after = s.slice(idx + 1, idx + 100);
    if (!after.trim()) return true;
    return /^\s*(?:He|She|They|[A-Z][A-Za-z'\u2019-]{1,40}(?:['\u2019]s\s+[a-z][A-Za-z'\u2019-]{1,40})?)\s+[a-z][A-Za-z'\u2019-]{1,40}\b/.test(after);
  };
  let out = '';
  let depth = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = s[i - 1] || '';
    const next = s[i + 1] || '';

    if (ch === '\u201c') {
      out += ch;
      depth += 1;
      while (isSpace(s[i + 1] || '')) i += 1;
      continue;
    }

    if (ch === '\u201d') {
      out = out.replace(/[ \t]+$/g, '');
      out += ch;
      depth = Math.max(0, depth - 1);
      continue;
    }

    if (ch === '"') {
      if (depth === 0 && looksLikeClosingAsciiQuote(i)) {
        out = out.replace(/[ \t]+$/g, '');
        out += ch;
        continue;
      }
      const prevNonSpace = (() => {
        for (let j = i - 1; j >= 0; j--) {
          const c = s[j] || '';
          if (!isSpace(c)) return c;
        }
        return '';
      })();
      const previousLooksLikeBoundary = !prev || /[\s([{\u2014\u2013-]/.test(prev) || /[.!?]/.test(prevNonSpace);
      const nextLooksLikeText = /[A-Za-z0-9'\u2018]/.test(next);
      const isOpening = depth === 0 && (previousLooksLikeBoundary || nextLooksLikeText);

      if (isOpening) {
        out += ch;
        depth += 1;
        while (isSpace(s[i + 1] || '')) i += 1;
        continue;
      }

      out = out.replace(/[ \t]+$/g, '');
      out += ch;
      depth = Math.max(0, depth - 1);
      continue;
    }

    out += ch;
  }
  return out;
}

function repairSentenceQuoteBoundaries(text) {
  let s = String(text || '');
  if (!s) return '';

  const speechStarters = String.raw`(?:I|I'm|I'd|I'll|I've|You|You're|You'd|You'll|You've|We|We're|We'd|We'll|We've|They|They're|They'd|They'll|They've|He|He's|She|She's|It|It's|A|An|The|My|Your|His|Her|Their|This|That|These|Those|Maybe|No|Not|Yes|Yeah|Well|But|And|Because|What|Why|How|When|Where|Then|Trust|Exactly|Simple|Great|Smart|Sure|Fine|Relax)`;
  const attributionVerbs = DIALOGUE_ATTRIBUTION_BOUNDARY_VERBS.join('|');
  const dialogueTagVerbs = String.raw`(?:said|asked|answered|replied|murmured|muttered|whispered|breathed|added|called|snapped|shot|growled|groaned|grunted|gasped|moaned|hissed|laughed|joked|teased|sighed|admitted|conceded|warned|promised|told|offered|demanded|ordered|insisted|pressed|urged|rasped|croaked|retorted|finished|chirped)`;
  const speakerThenAttribution = String.raw`(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40}|(?:the|a|an)\s+[a-z][A-Za-z'\u2019-]{0,40})\s+(?:(?:[a-z]+ly)\s+){0,2}${dialogueTagVerbs}\b`;
  const properNameAction = String.raw`(?!(?:I|You|We|He|She|They)\b)[A-Z][A-Za-z'\u2019-]{1,40}\s+(?:${attributionVerbs})\b`;
  const possessiveSubjectAction = String.raw`[A-Z][A-Za-z'\u2019-]{1,40}['\u2019]s\s+[a-z][A-Za-z'\u2019-]{1,40}\s+(?:${attributionVerbs})\b`;
  const articleSubjectAction = String.raw`(?:The|A|An)\s+[a-z][A-Za-z'\u2019-]{1,40}\s+(?:${attributionVerbs})\b`;
  const pronounAction = String.raw`(?:He|She|They)\s+(?:${attributionVerbs})\b`;
  const nameAction = String.raw`(?:${properNameAction}|${possessiveSubjectAction}|${articleSubjectAction}|${pronounAction})`;

  // Adjacent close/open dialogue quotes from finisher + creative stitching:
  // help.""Not -> help." "Not
  s = s.replace(new RegExp(String.raw`([.!?…]["\u201d])(["\u201c])(?=${speechStarters}\b)`, 'g'), '$1 $2');

  // Closed dialogue glued to the next narrative beat. Run this before the
  // opening-quote repair so decision."The phone buzzed is not misread as
  // decision. "The phone buzzed.
  s = s.replace(new RegExp(String.raw`([.!?])(["\u201d])(?=${nameAction})`, 'g'), '$1$2 ');
  s = s.replace(new RegExp(String.raw`(\.\.\.)(["\u201d])(?=${nameAction})`, 'g'), '$1$2 ');

  // Opening quote glued to prior sentence: tabletop." That's -> tabletop. "That's
  s = s.replace(new RegExp(String.raw`([.!?])\s*(["\u201c\u201d])\s*(?=${speechStarters}\b)`, 'g'), '$1 $2');
  // Quote after an attribution/comma should have the boundary before the quote,
  // not inside it: lifting," I can -> lifting, "I can
  s = s.replace(new RegExp(String.raw`([,;:])\s*(["\u201c\u201d])\s+(?=${speechStarters}\b)`, 'g'), '$1 $2');

  // Closing quote drifted into following narration: safe. "Julian shifted -> safe." Julian shifted
  s = s.replace(new RegExp(String.raw`([.!?])\s+(["\u201d])(?=${nameAction})`, 'g'), '$1$2 ');
  s = s.replace(new RegExp(String.raw`(\.\.\.)\s+(["\u201d])(?=${nameAction})`, 'g'), '$1$2 ');

  s = trimInteriorQuotePadding(s);

  // The padding stripper intentionally removes quote-internal spaces. Put the
  // boundary back when a comma/colon introduces a fresh quoted sentence.
  s = s.replace(new RegExp(String.raw`([,;:])(["\u201c\u201d])(?=${speechStarters}\b)`, 'g'), '$1 $2');

  // Restore the separator after a real closing quote when the following text is
  // action narration. Keep this narrower than speech starters so desk. "I lifted"
  // does not get mistaken for a closed quote plus attribution.
  s = s.replace(new RegExp(String.raw`([.!?]["\u201d])(?=${nameAction})`, 'g'), '$1 ');
  s = s.replace(new RegExp(String.raw`(\.\.\.["\u201d])(?=${nameAction})`, 'g'), '$1 ');

  // Closing quote should separate from attribution/narration when punctuation
  // is already inside the quote: tight,"he said -> tight," he said
  s = s.replace(new RegExp(String.raw`([,?!.]["\u201d])(?=${speakerThenAttribution})`, 'g'), '$1 ');

  // Late guard for adjacent close/open quotes after earlier passes have had a
  // chance to normalize the fragment.
  s = s.replace(/([.!?]["\u201d'])(["\u201c])(?=[A-Z])/g, '$1 $2');

  return s.replace(/ {2,}/g, ' ');
}

function sanitizeDialogueBoundaries(text, { startedInsideOpenDialogue = false } = {}) {
  let s = String(text || '');
  if (!s) return '';
  s = normalizeQuoteSpacing(s, { startedInsideOpenDialogue });
  s = trimInteriorQuotePadding(s);
  s = repairSentenceQuoteBoundaries(s);
  return s.replace(/ {2,}/g, ' ');
}

function repairDialogueBoundariesSafe(text) {
  let s = String(text || '');
  if (!s) return '';

  const speechStarters = String.raw`(?:I|I'm|I'd|I'll|I've|You|You're|You'd|You'll|You've|We|We're|We'd|We'll|We've|They|They're|They'd|They'll|They've|He|He's|She|She's|It|It's|A|An|The|My|Your|His|Her|Their|This|That|These|Those|Maybe|No|Not|Yes|Yeah|Well|But|And|Because|What|Why|How|When|Where|Then|Trust|Exactly|Simple|Great|Smart|Sure|Fine|Relax)`;
  const actionVerbs = DIALOGUE_ATTRIBUTION_BOUNDARY_VERBS.join('|');
  const postQuoteNarration = String.raw`(?:(?:He|She|They)\s+(?:${actionVerbs})\b|[A-Z][A-Za-z'\u2019-]{1,40}\s+(?:${actionVerbs})\b|[A-Z][A-Za-z'\u2019-]{1,40}['\u2019]s\s+[a-z][A-Za-z'\u2019-]{1,40}\s+(?:${actionVerbs})\b|(?:The|A|An)\s+[a-z][A-Za-z'\u2019-]{1,40}\s+(?:${actionVerbs})\b)`;

  // Safe mode only repairs obvious boundaries. It does not rebalance quotes,
  // infer open/closed state globally, or trim arbitrary quote-internal padding.
  s = s.replace(new RegExp(String.raw`([.!?…]["\u201d])(["\u201c])(?=${speechStarters}\b)`, 'g'), '$1 $2');
  s = s.replace(/([.!?…]["\u201d'])(["\u201c])(?=[A-Z])/g, '$1 $2');
  s = s.replace(new RegExp(String.raw`([.!?…])\s*(["\u201c])\s+(?=${speechStarters}\b)`, 'g'), '$1 $2');
  s = s.replace(new RegExp(String.raw`([.!?…])(["\u201d'])(?=${postQuoteNarration})`, 'g'), '$1$2 ');
  s = s.replace(new RegExp(String.raw`([.!?…])\s+(["\u201d'])(?=${postQuoteNarration})`, 'g'), '$1$2 ');
  s = s.replace(new RegExp(String.raw`([,?!.]["\u201d'])(?=(?:he|she|they|we|i|you|[A-Z][A-Za-z'\u2019-]{0,40}|(?:the|a|an)\s+[a-z][A-Za-z'\u2019-]{0,40})\s+(?:said|asked|answered|replied|murmured|muttered|whispered|breathed|added|called|snapped|shot|growled|groaned|grunted|gasped|moaned|hissed|laughed|joked|teased|sighed|admitted|conceded|warned|promised|told|offered|demanded|ordered|insisted|pressed|urged|rasped|croaked|retorted|finished|chirped)\b)`, 'g'), '$1 ');

  return s.replace(/ {2,}/g, ' ');
}

function stripPaddingAfterQuoteChars(text) {
  return trimInteriorQuotePadding(text);
}

function cleanDialogueQuoteBoundaries(text) {
  return sanitizeDialogueBoundaries(text);
}

function unescapeModelProseArtifacts(text) {
  let s = String(text || '');
  s = s.replace(/\\+"/g, '"');
  s = s.replace(/\\+'?/g, "'");
  return s;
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
  s = s.replace(/^\s*```[a-z0-9_-]*\s*$/gim, '');
  s = s.replace(/^\s*~~~[a-z0-9_-]*\s*$/gim, '');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s{0,3}(?:[-*+•]|\d+\.)\s+/gm, '');
  s = s.replace(/^\s{0,3}(?:[-*_])(?:\s*\1){2,}\s*$/gm, '');
  s = s.replace(/!\[([^\]]*)\]\([^\)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^\)]*\)/g, '$1');
  s = s.replace(/`{1,3}([^`]+?)`{1,3}/g, '$1');
  s = s.replace(/`+/g, '');
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/__([^_]+)__/g, '$1');
  s = s.replace(/(^|[^\\])\*([^\n*]{1,120})\*(?!\*)/g, '$1$2');
  s = s.replace(/(^|[^\\])_([^\n_]{1,120})_(?!_)/g, '$1$2');
  return s;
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

function stripLeadingDuplicateLastWord(priorText, insertionText, { minWordLength = 3 } = {}) {
  const prior = words(priorText);
  if (!prior.length) return String(insertionText || '');
  const last = prior[prior.length - 1];
  if (!last || last.length < Math.max(1, Number(minWordLength) || 1)) return String(insertionText || '');

  const raw = String(insertionText || '');
  const leading = (raw.match(/^\s*/) || [''])[0];
  const body = raw.slice(leading.length);
  const m = body.match(/^([A-Za-z0-9']+)\b([\s\S]*)$/);
  if (!m) return raw;
  if (String(m[1] || '').toLowerCase() !== last) return raw;

  const rest = String(m[2] || '');
  if (!rest.trim()) return raw;
  if (/^\s*[,;:.!?]/.test(rest)) return rest.replace(/^\s+/, '');
  return `${leading}${rest.replace(/^\s+/, '')}`;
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

function tailWindow(text, maxChars = 6000) {
  const s = String(text || '');
  if (s.length <= maxChars) return s;
  return s.slice(s.length - maxChars);
}

function ngramOverlapFractionLocal(a, b, n = 3) {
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

export {
  envInt,
  envFloat,
  envBool,
  normalizeQuoteSpacing,
  normalizeEllipsisRuns,
  normalizeInlineWhitespace,
  normalizeInlineWhitespacePreserveLeading,
  sanitizeDialogueBoundaries,
  repairDialogueBoundariesSafe,
  cleanDialogueQuoteBoundaries,
  stripPaddingAfterQuoteChars,
  unescapeModelProseArtifacts,
  stripInjectedDebugLines,
  stripMarkdownArtifacts,
  normalizeForWordCompare,
  words,
  stripLeadingDuplicateLastWord,
  quoteBalanceDepth,
  detectInsideDialogueAtCursor,
  tailWindow,
  ngramOverlapFractionLocal,
};

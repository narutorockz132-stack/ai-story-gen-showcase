function escapeRegex(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function buildLeadingWordsRegex(words) {
  const arr = Array.isArray(words) ? words.filter(Boolean) : [];
  if (arr.length === 0) return null;
  const parts = arr.map((w) => `${escapeRegex(w)}\\b`);
  // Allow arbitrary punctuation/whitespace between words.
  const between = `(?:[^A-Za-z0-9']+|\\s+)+`;
  return new RegExp(`^\\s*${parts.join(between)}`, 'i');
}

function normalizeStopWords(stopWords) {
  if (!stopWords) return new Set();
  if (stopWords instanceof Set) {
    return new Set(Array.from(stopWords).map((w) => String(w || '').toLowerCase()).filter(Boolean));
  }
  if (Array.isArray(stopWords)) {
    return new Set(stopWords.map((w) => String(w || '').toLowerCase()).filter(Boolean));
  }
  return new Set();
}

// Trims repeated leading overlap from `generated` when it already appears at the end of `fragment`.
//
// Default behavior (no opts) preserves the original conservative 20-char threshold.
// For story splicing, you can pass e.g. { minWords: 2 } to handle short phrase echoes like
// "... something about" + " something about ...".
export function trimLeadingOverlap(generated, fragment, opts = {}) {
  if (!fragment) return generated;

  const g = generated || '';
  const f = fragment || '';
  if (!g) return g;

  const minChars = Number.isFinite(Number(opts?.minChars)) ? Number(opts.minChars) : 20;
  const minWords = Number.isFinite(Number(opts?.minWords)) ? Number(opts.minWords) : 0;
  const minWordLen = Number.isFinite(Number(opts?.minWordLen)) ? Number(opts.minWordLen) : 0;
  const stop = normalizeStopWords(opts?.stopWords);

  // If model started by repeating the fragment exactly
  if (g.startsWith(f)) return g.slice(f.length);

  // Otherwise trim the longest suffix of fragment that matches the prefix of generated
  const max = Math.min(f.length, g.length);
  for (let k = max; k >= Math.max(1, minChars); k--) {
    if (f.slice(-k) === g.slice(0, k)) return g.slice(k);
  }

  // Word-boundary overlap trimming (handles short repeated phrases safely).
  if (minWords >= 1) {
    const fw = normalizeWords(f);
    const gw = normalizeWords(g);
    const maxW = Math.min(fw.length, gw.length);

    for (let k = maxW; k >= minWords; k--) {
      // For single-word overlaps, be conservative: only trim substantive words.
      if (k === 1) {
        const w = String(gw[0] || '');
        const wl = w.length;
        if (minWordLen && wl < minWordLen) continue;
        if (stop.size > 0 && stop.has(w)) continue;
      }
      const fragSuffix = fw.slice(-k).join(' ');
      const genPrefix = gw.slice(0, k).join(' ');
      if (!fragSuffix || fragSuffix !== genPrefix) continue;

      const re = buildLeadingWordsRegex(gw.slice(0, k));
      if (!re) continue;
      const m = g.match(re);
      if (m && m[0]) return g.slice(m[0].length);
    }
  }

  return g;
}

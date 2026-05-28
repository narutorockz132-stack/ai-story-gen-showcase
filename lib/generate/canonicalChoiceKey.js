// lib/generate/canonicalChoiceKey.js

export function normalizeForWordCompare(text) {
  const s = String(text || '');
  // Normalize common typographic punctuation so canonical keys and repeat checks
  // are stable across model/OS “smart quote” variations.
  const normalized = s
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u2018\u2019\u201A\u201B\u02BC\u2032\u2035]/g, "'")
    .replace(/[\u201C\u201D\u2033\u2036]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  return normalized
    .toLowerCase()
    .replace(/[^a-z0-9'\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function canonicalChoiceKey(text) {
  return normalizeForWordCompare(text);
}

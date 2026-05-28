// utils/placeholderGuard.js
// Detect obvious template/placeholder tokens that read like prompt scaffolding.
// This is a lightweight quality guard to prevent outputs like "XYZ University".

function stripZeroWidth(s) {
  return String(s || '').replace(/[\u200B\u200C\u200D]/g, '');
}

function safeMatch(text, re) {
  try {
    const m = String(text || '').match(re);
    return m && m[0] ? String(m[0]) : '';
  } catch {
    return '';
  }
}

export function findPlaceholderTemplateIssue(text, { allowText = '' } = {}) {
  const raw = stripZeroWidth(String(text || ''));
  if (!raw.trim()) return null;

  const allow = stripZeroWidth(String(allowText || ''));

  const patterns = [
    { code: 'XYZ_UNIVERSITY', re: /\bxyz\s+university\b/i },
    { code: 'XYZ', re: /\bxyz\b/i },
    { code: 'ABC_UNIVERSITY', re: /\babc\s+university\b/i },
    { code: 'TBD', re: /\b(?:tbd|tba)\b/i },
    { code: 'LOREM_IPSUM', re: /\blorem\s+ipsum\b/i },
    // Overly-generic institution names that read like placeholders ("Blue University").
    // Keep the list tight to avoid false positives like "Brown University".
    { code: 'GENERIC_COLOR_INSTITUTION', re: /\b(?:blue|red|green|black|white|yellow|orange|purple|pink|silver|gold)\s+(?:university|college|institute)\b/i },
    // Common "fill in" placeholders.
    { code: 'BRACKET_PLACEHOLDER', re: /\[(?:insert|name|character|location|city|state|country|university|college|company|organization|school|date)[^\]]*\]/i },
    { code: 'ANGLE_PLACEHOLDER', re: /<(?:insert|name|character|location|city|state|country|university|college|company|organization|school|date)[^>]*>/i },
    { code: 'CURLY_PLACEHOLDER', re: /\{(?:insert|name|character|location|city|state|country|university|college|company|organization|school|date)[^}]*\}/i },
  ];

  for (const p of patterns) {
    if (!p || !p.re) continue;
    if (!p.re.test(raw)) continue;

    // If the token already exists in the provided context, don't block it; otherwise
    // we can get stuck rejecting everything when the user already wrote it.
    if (allow && p.re.test(allow)) continue;

    return {
      code: String(p.code || 'PLACEHOLDER'),
      match: safeMatch(raw, p.re),
    };
  }

  return null;
}

export function countWords(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .length;
}

export function safeTrimToWords(text, maxWords) {
  const n = Number(maxWords || 0);
  if (!n || n <= 0) return '';
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, n)
    .join(' ');
}

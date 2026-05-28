// /pages/api/generateTitle.js

import '../../utils/instrumentFetchServer.js';

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { idea } = req.body;
  if (!idea) {
    return res.status(400).json({ error: "No idea provided" });
  }

  const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
  if (!OPENROUTER_KEY) {
    return res.status(500).json({ error: "Missing OpenRouter API key" });
  }

  const system = [
    'You generate story titles.',
    '',
    'Return ONLY one JSON object in this exact shape:',
    '{"title":"Your Title"}',
    '',
    'Hard rules:',
    '- JSON only. No markdown. No commentary. No extra keys.',
    '- Title must be <= 80 characters and <= 12 words.',
    '- Do not output weird symbols like << >> @ # or ???.',
    '- Avoid generic overused title words: Shadows, Echoes, Secrets, Dark, Hidden, Beneath, Lost, Forgotten, Whispers.',
    '- Avoid formulaic "X and Y" pairs.',
  ].join('\n');

  const user = [
    'Generate one distinctive, memorable title for this story idea:',
    '',
    String(idea || '').trim(),
  ].join('\n');

  try {
    const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENROUTER_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_TITLE_MODEL || process.env.OPENROUTER_PRIMARY_MODEL || "microsoft/wizardlm-2-8x22b",
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        n: Math.min(8, Math.max(2, Number.parseInt(process.env.OPENROUTER_TITLE_N || '5', 10) || 5)),
        max_tokens: 60,
        temperature: 1.0,
        top_p: 0.99,
      }),
    });

    const rawText = await resp.text();

    if (!resp.ok) {
      console.error("OpenRouter error:", resp.status, rawText);
      return res.status(500).json({ error: "OpenRouter request failed" });
    }

    const json = JSON.parse(rawText);
    const choices = Array.isArray(json?.choices) ? json.choices : [];
    const texts = choices
      .map((c) => String(c?.message?.content || c?.text || '').trim())
      .filter(Boolean);

    const title = pickBestTitleFromCandidates(texts);

    return res.status(200).json({
      title: title || "Untitled Story",
    });
  } catch (err) {
    console.error("Handler crashed:", err);
    return res.status(500).json({ error: "Server error" });
  }
}

/* ------------------------------------------------------------------ */
/* 🔍 Helper: clean + extract title robustly                            */
/* ------------------------------------------------------------------ */
function parseModelOutput(raw) {
  if (!raw) return "";

  const cleaned = raw
    .replace(/^<s>/, "")
    .replace(/```json|```/g, "")
    .trim();

  // 1️⃣ Try full JSON parse
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed?.title) return parsed.title.trim();
  } catch {
    // continue
  }

  // 2️⃣ Try extracting `"title": "..."` anywhere
  const titleMatch = cleaned.match(/"title"\s*:\s*"([^"]+)"/);
  if (titleMatch?.[1]) return titleMatch[1].trim();

  // 3️⃣ If model returned just a quoted string
  const quotedOnly = cleaned.match(/^["'](.+?)["']$/);
  if (quotedOnly?.[1]) return quotedOnly[1].trim();

  // 4️⃣ Final fallback: first non-empty line (raw title)
  const firstLine = cleaned.split(/\r?\n/).find(Boolean);
  return firstLine?.replace(/^["']|["']$/g, "").trim() || "";
}

function sanitizeTitleText(title) {
  let s = String(title || '')
    .replace(/\r\n/g, '\n')
    .replace(/```json|```/gi, '')
    .trim();

  // If it looks like it contains a JSON object anywhere, try extracting that substring.
  const jsonMatch = s.match(/\{[\s\S]*\}/);
  if (jsonMatch && jsonMatch[0]) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed?.title) s = String(parsed.title);
    } catch {}
  }

  // Strip surrounding quotes.
  s = s.replace(/^\s*["“”']+/, '').replace(/["“”']+\s*$/g, '').trim();

  // First non-empty line only.
  s = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || s;
  s = s.replace(/\s+/g, ' ').trim();

  // Remove common prefixes.
  s = s.replace(/^\s*(title\s*[:\-]\s*)/i, '').trim();

  // Remove trailing punctuation runs.
  s = s.replace(/[.!?]+\s*$/g, '').trim();

  return s;
}

function validateTitle(title) {
  const t = sanitizeTitleText(title);
  if (!t) return { ok: false, reason: 'EMPTY' };
  if (t.length > 80) return { ok: false, reason: 'TOO_LONG_CHARS' };

  if (/[<>\[\]{}|\\]/.test(t)) return { ok: false, reason: 'BAD_CHARS' };
  if (/<<|>>|@@|\?\?\?|###/.test(t)) return { ok: false, reason: 'GARBAGE_TOKENS' };
  if (/@/.test(t)) return { ok: false, reason: 'AT_SIGN' };
  if (!/[A-Za-z]/.test(t)) return { ok: false, reason: 'NO_LETTERS' };

  const words = t.trim().split(/\s+/).filter(Boolean);
  if (words.length > 12) return { ok: false, reason: 'TOO_LONG_WORDS' };

  // Avoid dumping multiple sentences.
  if ((t.match(/[.!?]/g) || []).length >= 2) return { ok: false, reason: 'MULTI_SENTENCE' };

  // Whitelist-ish: allow common title punctuation only.
  if (/[^A-Za-z0-9'":,\-—\s]/.test(t)) return { ok: false, reason: 'NONSTANDARD_SYMBOLS' };

  return { ok: true, title: t };
}

function scoreTitle(title) {
  const v = validateTitle(title);
  if (!v.ok) return { score: -1e9, title: '' };
  const t = v.title;
  const wordCount = t.split(/\s+/).filter(Boolean).length;
  const len = t.length;

  let score = 0;
  // Prefer 2–8 words.
  score += Math.max(0, 20 - Math.abs(wordCount - 5) * 2);
  // Prefer 15–60 chars.
  score += Math.max(0, 20 - Math.abs(len - 34) * 0.6);

  const banned = ['shadows', 'echoes', 'secrets', 'dark', 'hidden', 'beneath', 'lost', 'forgotten', 'whispers'];
  const lower = t.toLowerCase();
  for (const w of banned) if (lower.includes(w)) score -= 8;
  if (/\b\w+\s+and\s+\w+\b/i.test(t)) score -= 6;

  return { score, title: t };
}

function pickBestTitleFromCandidates(texts) {
  const arr = Array.isArray(texts) ? texts : [];
  const scored = [];

  for (const raw of arr) {
    const extracted = parseModelOutput(raw);
    const candidate = extracted || raw;
    const s = scoreTitle(candidate);
    if (s.title) scored.push(s);
  }

  if (scored.length === 0) {
    const first = arr[0] || '';
    const t = sanitizeTitleText(parseModelOutput(first) || first);
    const v = validateTitle(t);
    return v.ok ? v.title : '';
  }

  scored.sort((a, b) => (b.score ?? -1e9) - (a.score ?? -1e9));
  return scored[0].title;
}

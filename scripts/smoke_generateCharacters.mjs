// Smoke test for /api/generateCharacters
// Usage:
//   $env:STORY_ID = "<existing story id in Supabase>"; node .\scripts\smoke_generateCharacters.mjs
// Optional:
//   $env:BASE_URL = "http://localhost:3002"   (defaults to http://localhost:3002)
//   $env:TITLE = "Test Title"
//   $env:IDEA = "Your story idea"
//
// This endpoint validates that storyId exists and has a user_id, so you MUST provide a real STORY_ID.

const BASE_URL = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3002}`;
const STORY_ID = process.env.STORY_ID;

const TITLE = process.env.TITLE || 'Smoke Test';
const IDEA = process.env.IDEA || 'A tense heist unfolds in a locked museum at midnight.';

const MAX_WORDS = 80;

function countWords(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .length;
}

function looksLikeList(text) {
  const t = String(text || '');
  return /(^|\n)\s*([-*•]|\d+\.)\s+/.test(t);
}

function endsWithSentencePunctuation(text) {
  const t = String(text || '').trim();
  return /[.?!]["')\]]?\s*$/.test(t);
}

async function main() {
  if (!STORY_ID) {
    console.error('Missing STORY_ID. Set $env:STORY_ID to an existing stories.id in Supabase.');
    process.exit(2);
  }

  const url = `${BASE_URL.replace(/\/$/, '')}/api/generateCharacters`;
  const body = { title: TITLE, idea: IDEA, storyId: STORY_ID };

  console.log('POST', url);
  console.log('Body:', JSON.stringify(body, null, 2));

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const text = await resp.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    console.error('Non-JSON response:', text);
    process.exit(1);
  }

  if (!resp.ok) {
    console.error('HTTP', resp.status, json);
    process.exit(1);
  }

  const characters = Array.isArray(json.characters) ? json.characters : [];
  console.log('Got', characters.length, 'characters');

  let failed = false;

  for (const c of characters) {
    const name = c?.name;
    const desc = c?.description;
    const wc = countWords(desc);

    console.log('\n---');
    console.log('Name:', name);
    console.log(`Words: ${wc}/${MAX_WORDS}`);
    console.log('Description:', desc);

    if (wc > MAX_WORDS) {
      console.error('FAIL: description exceeds 80 words');
      failed = true;
    }

    if (looksLikeList(desc)) {
      console.error('FAIL: description looks like a list (bullets/numbered lines)');
      failed = true;
    }

    if (!endsWithSentencePunctuation(desc)) {
      console.warn('WARN: description may not end on sentence punctuation');
    }
  }

  if (failed) {
    process.exit(1);
  }

  console.log('\nPASS: All descriptions within 80 words and not list-formatted.');
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});

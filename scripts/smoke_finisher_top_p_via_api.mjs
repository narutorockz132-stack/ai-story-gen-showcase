const TAIL = 'Jax and Aiden watched Finn disappear around the corner, exchanging a knowing glance. "He\'s like a shy little mouse. Still cute as f';

const TOP_PS = [0.4, 0.6, 0.75, 0.9, 0.99, 1.0];
const BASE_URL = process.env.SMOKE_BASE_URL || 'http://localhost:3002';

function brief(s, max = 220) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

async function postJson(url, body, timeoutMs = 30000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => null);
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

async function runOne({ top_p, rawOutput }) {
  const url = `${BASE_URL}/api/finishSentence`;
  const body = {
    // Story ctx fields (minimal)
    writingStyle: 'Default',
    tone: 'tense',
    title: 'Smoke',
    description: '',
    location: '',
    background: '',
    characters: [],

    // Finisher request
    textSoFar: TAIL,
    purpose: 'base-repair',
    rawOutput,
    debug: false,
    finisherTopP: top_p,

    // Force the mid-word path for your exact case.
    isMidWord: true,
    midWordFragment: 'f',

    seed: `tail|top_p:${top_p}|raw:${rawOutput ? 1 : 0}`,
  };

  const resp = await postJson(url, body, 45000);
  return resp;
}

async function main() {
  console.log(`Base URL: ${BASE_URL}`);
  console.log('Tail:');
  console.log(TAIL);
  console.log('---');

  for (const p of TOP_PS) {
    const normal = await runOne({ top_p: p, rawOutput: false });
    const raw = await runOne({ top_p: p, rawOutput: true });

    console.log(`\n=== top_p=${p} (normal) ===`);
    console.log(`http ${normal.status} ok=${normal.ok}`);
    if (!normal.ok) {
      console.log(normal.data);
    } else {
      console.log(`text: ${JSON.stringify(String(normal.data?.text ?? ''))}`);
      const surv = Array.isArray(normal.data?.survivors) ? normal.data.survivors : [];
      if (surv.length) {
        console.log(`survivors(${surv.length}):`);
        for (const s of surv.slice(0, 8)) console.log(`  - ${JSON.stringify(brief(s, 180))}`);
      }
    }

    console.log(`\n=== top_p=${p} (rawOutput) ===`);
    console.log(`http ${raw.status} ok=${raw.ok}`);
    if (!raw.ok) {
      console.log(raw.data);
    } else {
      console.log(`text: ${JSON.stringify(String(raw.data?.text ?? ''))}`);
      const surv = Array.isArray(raw.data?.survivors) ? raw.data.survivors : [];
      if (surv.length) {
        console.log(`survivors(${surv.length}):`);
        for (const s of surv.slice(0, 4)) console.log(`  - ${JSON.stringify(brief(s, 180))}`);
      }
    }
  }
}

main().catch((err) => {
  console.error('smoke_finisher_top_p_via_api failed', err);
  process.exitCode = 1;
});

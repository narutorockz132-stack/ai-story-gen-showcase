import { finishSentence } from '../lib/generate/finisher.js';

const TAIL = 'Jax and Aiden watched Finn disappear around the corner, exchanging a knowing glance. "He\'s like a shy little mouse. Still cute as f';

const TOP_PS = [0.4, 0.6, 0.75, 0.9, 0.99, 1.0];

function brief(s, max = 220) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1))}…`;
}

async function runOne({ top_p, rawOutput }) {
  const ctx = {
    requestTag: `smoke_finisher_top_p:${top_p}:${rawOutput ? 'raw' : 'normal'}`,
    writingStyle: 'Default',
    tone: 'tense',
    title: 'Smoke',
    description: '',
    location: '',
    background: '',
    characters: [],
    povThirdPerson: true,

    // Force the mid-word path for the exact case you're debugging.
    isMidWord: true,
    midWordFragment: 'f',

    // New override (added for this smoke script)
    finisherTopP: top_p,

    // Keep any higher-level raw-mode logic off; we’re targeting finisher only.
    rawOutput: false,
  };

  const res = await finishSentence({
    purpose: 'base-repair',
    textSoFar: TAIL,
    ctx,
    seed: `tail|top_p:${top_p}|raw:${rawOutput ? 1 : 0}`,
    rawOutput,
    debug: false,
  });

  return {
    ok: res?.ok,
    status: res?.status,
    text: String(res?.text ?? ''),
    survivors: Array.isArray(res?.survivors) ? res.survivors.map((x) => String(x ?? '')) : [],
    modelUsed: res?.modelUsed ?? null,
    acceptedAttempt: res?.acceptedAttempt ?? null,
  };
}

async function main() {
  const dryRun = String(process.env.OPENROUTER_DRY_RUN || '').trim();
  if (dryRun && dryRun !== '0') {
    console.log('NOTE: OPENROUTER_DRY_RUN is enabled; results will not reflect real sampling.');
  }

  console.log('Tail:');
  console.log(TAIL);
  console.log('---');

  for (const p of TOP_PS) {
    const a = await runOne({ top_p: p, rawOutput: false });
    const b = await runOne({ top_p: p, rawOutput: true });

    console.log(`\n=== top_p=${p} (normal) ===`);
    console.log(`ok=${a.ok} status=${a.status} model=${a.modelUsed} acceptedAttempt=${a.acceptedAttempt}`);
    console.log(`text: ${JSON.stringify(a.text)}`);
    if (a.survivors.length) {
      console.log(`survivors(${a.survivors.length}):`);
      for (const s of a.survivors.slice(0, 8)) console.log(`  - ${JSON.stringify(brief(s, 180))}`);
    }

    console.log(`\n=== top_p=${p} (rawOutput) ===`);
    console.log(`ok=${b.ok} status=${b.status} model=${b.modelUsed} acceptedAttempt=${b.acceptedAttempt}`);
    console.log(`text: ${JSON.stringify(b.text)}`);
    if (b.survivors.length) {
      console.log(`survivors(${b.survivors.length}):`);
      for (const s of b.survivors.slice(0, 4)) console.log(`  - ${JSON.stringify(brief(s, 180))}`);
    }
  }
}

main().catch((err) => {
  console.error('smoke_finisher_top_p failed', err);
  process.exitCode = 1;
});

// scripts/smoke_choices.mjs
// Smoke test: choiceRequest diversity + per-choice finisher
//
// Usage:
//   node scripts/smoke_choices.mjs
//   SMOKE_DEBUG=1 node scripts/smoke_choices.mjs

const endpointBase = process.env.SMOKE_URL || 'http://localhost:3002/api/generate';
const debugEnabled = String(process.env.SMOKE_DEBUG || '') === '1' || process.argv.includes('--debug');
const endpoint = debugEnabled ? `${endpointBase}?debug=1` : endpointBase;
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 20000);

const runs = Math.max(1, Math.min(200, Number.parseInt(String(process.env.SMOKE_RUNS || '1'), 10) || 1));
const forbidRaw = String(process.env.SMOKE_FORBID || '').trim();
const failOnForbid = forbidRaw ? (String(process.env.SMOKE_FAIL_ON_FORBID || '1') !== '0') : false;

function normalizeForCompare(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u00A0\u2009\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const forbidNorm = forbidRaw ? normalizeForCompare(forbidRaw) : '';

const body = {
  choiceRequest: true,
  desiredCount: 4,
  title: 'Test',
  description: 'Test',
  tone: 'tense',
  writingStyle: 'Default',
  location: 'Test room',
  background: '',
  characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
  // Mid-sentence (but not mid-word) to trigger per-choice finisher reliably.
  textSoFar: process.env.SMOKE_TEXTSOFAR || 'Emilia watched the door and waited for',
};

let sawForbidden = false;

for (let run = 1; run <= runs; run++) {
  console.log(`\n=== RUN ${run}/${runs} ===`);
  console.log('POST', endpoint, `(timeout ${timeoutMs}ms)`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await resp.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    console.log('STATUS', resp.status);
    console.log(text);
    process.exit(resp.ok ? 0 : 1);
  }

  console.log('STATUS', resp.status);
  if (!resp.ok) {
    console.log(JSON.stringify(json, null, 2));
    process.exit(1);
  }

  const choices = Array.isArray(json.choices) ? json.choices : [];
  console.log('CHOICES', choices.length);

  if (forbidNorm) {
    for (const c of choices) {
      const t = normalizeForCompare(String(c?.text || ''));
      if (t && forbidNorm && t.includes(forbidNorm)) {
        sawForbidden = true;
        console.log('\n[FORBID HIT] A choice contains SMOKE_FORBID.');
        break;
      }
    }
  }

  if (debugEnabled && json && typeof json === 'object' && json.debug) {
    const d = json.debug;
    const slots = Array.isArray(d.slots) ? d.slots : [];
    console.log('\n=== DEBUG (accepted only; slots 1-2) ===');
    if (d.tail) console.log('tail:', String(d.tail));
    if (d.batch) console.log('batch:', d.batch);
    try {
      const calls = Array.isArray(json?.metrics?.calls) ? json.metrics.calls : [];
      const choiceCalls = calls.filter((c) => String(c?.meta?.tag || '') === 'choices');
      if (choiceCalls.length > 0) {
        console.log('choiceCalls:', choiceCalls.map((c) => ({ model: c.model, n: c.n, max_tokens: c.max_tokens, mode: c?.meta?.mode })).slice(0, 10));
      }
    } catch {}
    console.log('perChoiceFinisherMode:', !!d.perChoiceFinisherMode);
    for (const s of slots.slice(0, 2)) {
      const idx = Number(s?.slot);
      const label = Number.isFinite(idx) ? `slot ${idx + 1}` : 'slot';
      console.log(`\n-- ${label} --`);
      if (s?.finisher) console.log('finisher:', String(s.finisher));
      if (s?.lens) console.log('lens:', String(s.lens));
      if (s?.intent) console.log('intent:', String(s.intent));
      if (s?.creative) {
        const c = s.creative;
        console.log(
          'temp:',
          c.acceptedTemperature,
          'attempt:',
          c.acceptedAttempt,
          'max_tokens:',
          c.max_tokens,
          'requestedN:',
          c.requestedN,
          'candidateCount:',
          c.candidateCount,
          'acceptedBatchCount:',
          c.acceptedBatchCount
        );
      }
      if (s?.accepted) console.log('accepted:', String(s.accepted));
      const rej = Array.isArray(s?.rejected) ? s.rejected : [];
      if (rej.length > 0) {
        console.log('rejected(sample):', rej.slice(0, 10).map((r) => `${String(r?.reason)}:${String(r?.text || '').slice(0, 80)}`).join(' | '));
      }
      const finDbg = s?.finisherDebug;
      if (finDbg && Array.isArray(finDbg.attempts) && finDbg.attempts.length > 0) {
        const a0 = finDbg.attempts[0];
        if (a0) {
          console.log('finisher temp:', a0.temperature, 'n:', a0.n, 'acceptedPool:', a0.accepted);
          const top = Array.isArray(a0.top) ? a0.top : [];
          if (top.length > 0) console.log('finisher top:', top.map((x) => String(x?.text || '')).filter(Boolean));
        }
      }
    }

    const candidateCalls = Array.isArray(d?.candidateCalls) ? d.candidateCalls : [];
    if (candidateCalls.length > 0) {
      console.log(`\n=== DEBUG (candidateCalls: ${candidateCalls.length}) ===`);
      for (const c of candidateCalls) {
        const slotNum = Number.isFinite(Number(c?.slot)) ? Number(c.slot) + 1 : '?';
        const callIndex = Number.isFinite(Number(c?.callIndex)) ? Number(c.callIndex) : 0;
        console.log(`\n-- call slot ${slotNum} #${callIndex} --`);
        console.log('model:', c?.model, 'temp:', c?.temperature, 'requestedN:', c?.requestedN, 'batchTarget:', c?.batchTarget);

        const raw = Array.isArray(c?.rawCompletions) ? c.rawCompletions : [];
        const cand = Array.isArray(c?.candidates) ? c.candidates : [];
        const acc = Array.isArray(c?.acceptedBatch) ? c.acceptedBatch : [];

        console.log('rawCompletions:', raw.length);
        for (let i = 0; i < raw.length; i++) {
          console.log(`  [raw ${i + 1}]`, String(raw[i] || '').replace(/\s+/g, ' ').trim());
        }

        console.log('candidates:', cand.length);
        for (let i = 0; i < cand.length; i++) {
          console.log(`  [cand ${i + 1}]`, String(cand[i] || '').replace(/\s+/g, ' ').trim());
        }

        console.log('acceptedBatch:', acc.length);
        for (let i = 0; i < acc.length; i++) {
          const t = String(acc[i]?.text || '').replace(/\s+/g, ' ').trim();
          console.log(`  [acc ${i + 1}]`, t);
        }
      }
    }
  }

  if (!debugEnabled) {
    for (let i = 0; i < choices.length; i++) {
      const t = String(choices[i]?.text || '').trim();
      console.log(`\n--- choice ${i + 1} ---`);
      console.log(t);
    }
  }
}

if (sawForbidden) {
  console.log(`\nResult: saw forbidden text in at least one run.`);
  process.exit(failOnForbid ? 2 : 0);
}

console.log(`\nResult: no forbidden text seen across ${runs} runs.`);

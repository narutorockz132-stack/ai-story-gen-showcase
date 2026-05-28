const portsToTry = [3002, 3001, 3000];

function brief(value, max = 2000) {
  const s = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return s.length > max ? `${s.slice(0, max)}\n...<truncated>` : s;
}

function printCompactDebug(parsed) {
  try {
    const d = parsed && typeof parsed === 'object' ? parsed.debug : null;
    if (!d) return;

    console.log('--- DEBUG (accepted only) ---');
    if (d.tail) console.log('tail:', String(d.tail));
    if (typeof d.cursorComplete === 'boolean') console.log('cursorComplete:', d.cursorComplete);

    const repair = d.repair;
    if (repair && Array.isArray(repair.attempts) && repair.attempts.length > 0) {
      const a0 = repair.attempts[0];
      if (a0) {
        console.log('finisher:', { temp: a0.temperature, n: a0.n, accepted: a0.accepted, pool: a0.pool });
        if (a0.rejectsByReason) {
          console.log('finisherRejectsByReason:', a0.rejectsByReason);
        }
        if (Array.isArray(a0.rejectedDetailed) && a0.rejectedDetailed.length) {
          console.log('finisherRejectedDetailed (first 10):', a0.rejectedDetailed.slice(0, 10));
        }
        if (Array.isArray(a0.top) && a0.top.length) {
          console.log('finisherTop:', a0.top.map((x) => String(x?.text || '')).filter(Boolean));
        }
      }
    }

    const cont = d.continuation;
    if (cont && Array.isArray(cont.attempts) && cont.attempts.length > 0) {
      const accepted = cont.attempts.find((x) => x && x.accepted) || cont.attempts[0];
      if (accepted) {
        console.log('continuation:', { temp: accepted.temperature, attempt: accepted.attempt, model: accepted.model });
      }
    }
  } catch {}
}

async function tryPost(port, body, timeoutMs = 45000) {
  const debug = String(process.env.DEBUG_GEN || '') === '1' || String(process.env.DEBUG_GEN || '').toLowerCase() === 'true';
  const url = `http://localhost:${port}/api/generate${debug ? '?debug=1' : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const started = Date.now();
    console.log(`POST ${url} (timeout ${timeoutMs}ms)`);
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    console.log(`...response headers in ${Date.now() - started}ms`);
    try {
      const modelUsed = resp.headers.get('x-model-used');
      if (modelUsed) console.log(`...x-model-used: ${modelUsed}`);
    } catch {}
    const text = await resp.text();
    console.log(`...body read in ${Date.now() - started}ms`);
    return { port, status: resp.status, ok: resp.ok, text };
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 20000);
  const sceneAnchorAB = String(process.env.SCENE_ANCHOR_AB || '').trim();
  const sceneAnchorInPromptEnv = String(process.env.SCENE_ANCHOR_IN_PROMPT || '').trim();
  const sceneAnchorInPrompt =
    sceneAnchorInPromptEnv === ''
      ? undefined
      : !(sceneAnchorInPromptEnv.toLowerCase() === 'false' || sceneAnchorInPromptEnv === '0');

  const withAB = (body) => {
    const out = { ...body };
    if (sceneAnchorAB) out.sceneAnchorAB = sceneAnchorAB;
    if (typeof sceneAnchorInPrompt === 'boolean') out.sceneAnchorInPrompt = sceneAnchorInPrompt;
    return out;
  };

  const cases = [
    {
      name: 'suffix-basic',
      body: {
        textSoFar: 'Emilia watched the door.',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
      },
    },
    {
      name: 'suffix-needs-attribution',
      body: {
        // Triggers needsDialogueAttribution via "near closed quote without tag".
        textSoFar: '"Emilia watched the door."',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
      },
    },
    {
      name: 'suffix-inside-open-quote (dialogue-complete-only midBranch)',
      body: {
        midBranch: true,
        // Inside an open quote: should finish the sentence only (very short output).
        textSoFar: '"Emilia watched the door and held her breath',
        quoteStateText: '"Emilia watched the door and held her breath',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
      },
    },
    {
      name: 'suffix-post-attribution-beat (midBranch)',
      body: {
        midBranch: true,
        // Triggers post-attribution beat detection: ends with "said," with a quote nearby.
        textSoFar: '"Emilia watched the door." Emilia said,',
        cursorPrevChar: 'a',
        cursorNextChar: '',
        isMidWord: false,
        midWordFragment: '',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
      },
    },
    {
      name: 'suffix-mid-word (attribution prefix requirement)',
      body: {
        midBranch: true,
        // Simulate cursor inside a token: the next char is a word char.
        // Goal: model must begin by completing the token before any attribution/verbs.
        textSoFar: '"...again," Da',
        cursorPrevChar: 'a',
        cursorNextChar: 'n',
        isMidWord: true,
        midWordFragment: 'Da',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Daniel', description: 'A guarded operative.' }],
      },
    },
    {
      name: 'suffix-mid-sentence',
      body: {
        textSoFar: 'Emilia watched the door and held her breath',
        writingStyle: 'Default',
        tone: 'tense',
        title: 'Test',
        description: 'Test desc',
        location: 'Test room',
        background: '',
        characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
      },
    },
  ];

  let workingPort = null;
  for (const p of portsToTry) {
    try {
      const probe = await tryPost(p, cases[0].body, timeoutMs);
      if (probe.ok) {
        workingPort = p;
        console.log(`Using port ${p} (status ${probe.status}).`);
        break;
      }
      console.log(`Port ${p} responded with HTTP ${probe.status}; trying next.`);
    } catch {
      // keep trying
    }
  }

  if (!workingPort) {
    console.error(`No dev server reachable on ports: ${portsToTry.join(', ')}`);
    process.exit(1);
  }

  for (const tc of cases) {
    console.log('\n=== ' + tc.name + ' ===');
    try {
      const r = await tryPost(workingPort, withAB(tc.body), timeoutMs);
      console.log(`HTTP ${r.status} (${r.ok ? 'ok' : 'error'})`);
      console.log(brief(r.text));

      // Minimal validation: ensure JSON parses and has text
      try {
        if (r.ok) {
          const parsed = JSON.parse(r.text);
          const debug = String(process.env.DEBUG_GEN || '') === '1' || String(process.env.DEBUG_GEN || '').toLowerCase() === 'true';
          if (debug) printCompactDebug(parsed);
          if (typeof parsed?.text !== 'string' || !parsed.text.trim()) {
            console.log('WARN: Response missing text');
          }
        }
      } catch {}
    } catch (e) {
      const msg = e?.name === 'AbortError' ? 'Request timed out' : (e?.message || String(e));
      console.log(`Request failed: ${msg}`);
    }
  }

  console.log('\nDone.');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});

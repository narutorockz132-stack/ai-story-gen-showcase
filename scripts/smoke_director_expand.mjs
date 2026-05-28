const portsToTry = [3002, 3001, 3000];

function brief(value, max = 2400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return s.length > max ? `${s.slice(0, max)}\n...<truncated>` : s;
}

function endsCleanly(text) {
  const s = String(text || '').trimEnd();
  if (!s) return false;
  return /[.!?][\)\]}"]?\s*$/.test(s) || /[.!?][\)\]}'”“’”]?\s*$/.test(s);
}

function quoteDepth(text) {
  // Small heuristic:
  // - treat curly quotes as open/close
  // - treat straight quotes as toggles
  // - EXCEPT: a straight quote immediately following sentence punctuation is
  //   very often a closing quote (e.g., `."`), not an opening quote.
  const s = String(text || '');
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '“') {
      depth += 1;
      continue;
    }
    if (ch === '”') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === '"') {
      const prev = i > 0 ? s[i - 1] : '';
      const likelyClosing = prev === '.' || prev === '!' || prev === '?' || prev === '…';
      if (likelyClosing) {
        depth = Math.max(0, depth - 1);
      } else {
        depth = depth ? depth - 1 : depth + 1;
      }
    }
  }
  return depth;
}

async function tryPostDirector(port, body, timeoutMs = 45000) {
  const debug = String(process.env.DEBUG_DIRECTOR || '').trim();
  const url = `http://localhost:${port}/api/director${debug === '1' || debug.toLowerCase() === 'true' ? '?debug=1' : ''}`;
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

    const text = await resp.text();
    const headers = {
      cursorCompleteBase: resp.headers.get('x-cursor-complete-base'),
      repairRan: resp.headers.get('x-repair-ran'),
      cursorCompleteAfterRepair: resp.headers.get('x-cursor-complete-after-repair'),
      modelsUsed: resp.headers.get('x-models-used'),
    };

    console.log(`...HTTP ${resp.status} in ${Date.now() - started}ms`);
    return { port, ok: resp.ok, status: resp.status, headers, text };
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 25000);

  const baseCtx = {
    writingStyle: 'Default',
    tone: 'tense',
    title: 'Director Smoke',
    description: 'Smoke test',
    location: 'Test room',
    background: '',
    characters: [{ name: 'Emilia', description: 'A cautious operative.' }],
  };

  const cases = [
    {
      name: 'expand-complete-cursor',
      body: {
        ...baseCtx,
        mode: 'expand',
        chapterContent: '<p>Emilia watched the door.</p>',
        directorPrompt: 'Have Emilia check the lock quietly.',
      },
      expectRepair: false,
    },
    {
      name: 'expand-mid-sentence',
      body: {
        ...baseCtx,
        mode: 'expand',
        chapterContent: '<p>Emilia watched the door and held her breath</p>',
        directorPrompt: 'Make a soft knock interrupt her.',
      },
      expectRepair: true,
    },
    {
      name: 'expand-inside-open-quote',
      body: {
        ...baseCtx,
        mode: 'expand',
        chapterContent: '<p>"Emilia watched the door and held her breath</p>',
        directorPrompt: 'Have her whisper a warning to herself.',
      },
      expectRepair: true,
    },
    {
      name: 'expand-mid-word (explicit client cursor)',
      body: {
        ...baseCtx,
        mode: 'expand',
        chapterContent: '<p>"...again," Da</p>',
        directorPrompt: 'Have Daniel correct himself and continue.',
        cursorPrevChar: 'a',
        cursorNextChar: 'n',
        isMidWord: true,
        midWordFragment: 'Da',
        characters: [
          { name: 'Daniel', description: 'A guarded operative.' },
          { name: 'Emilia', description: 'A cautious operative.' },
        ],
      },
      expectRepair: true,
    },
  ];

  let workingPort = null;
  for (const p of portsToTry) {
    try {
      const probe = await tryPostDirector(p, cases[0].body, timeoutMs);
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
    console.log(`\n=== ${tc.name} ===`);
    let r;
    try {
      r = await tryPostDirector(workingPort, tc.body, timeoutMs);
    } catch (e) {
      const msg = e?.name === 'AbortError' ? 'Request timed out' : (e?.message || String(e));
      console.log(`Request failed: ${msg}`);
      continue;
    }

    console.log('headers:', r.headers);
    console.log(brief(r.text));

    if (!r.ok) continue;

    try {
      const parsed = JSON.parse(r.text);
      const content = String(parsed?.content || '');
      if (!content.trim()) console.log('WARN: missing content');

      const clean = endsCleanly(content);
      const qd = quoteDepth(content);
      if (!clean) console.log('WARN: content may not end cleanly');
      if (qd !== 0) console.log(`WARN: content quoteDepth=${qd} (may indicate unclosed quote)`);

      const repairRan = r.headers.repairRan === '1';
      if (typeof tc.expectRepair === 'boolean' && repairRan !== tc.expectRepair) {
        console.log(`WARN: expected repairRan=${tc.expectRepair} but got ${repairRan}`);
      }

      if (r.headers.cursorCompleteAfterRepair !== null && r.headers.cursorCompleteAfterRepair !== '1') {
        console.log('WARN: x-cursor-complete-after-repair != 1');
      }
    } catch {
      // not fatal
    }
  }

  console.log('\nDone.');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});

// scripts/smoke_openrouter_n.mjs
// Smoke-test OpenRouter chat completions to see whether `n` ever yields >1 choices.
// Usage:
//   node scripts/smoke_openrouter_n.mjs
//   node scripts/smoke_openrouter_n.mjs --trials 5 --n 10 --maxTokens 40
//   node scripts/smoke_openrouter_n.mjs google/gemma-3-27b-it qwen/qwen3-32b

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_API = 'https://openrouter.ai/api/v1';

function loadDotEnvFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (const ln of lines) {
      const line = String(ln || '').trim();
      if (!line) continue;
      if (line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if (!k) continue;
      // Do not overwrite explicit process env.
      if (process.env[k] != null && String(process.env[k]) !== '') continue;

      // Strip surrounding quotes.
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      process.env[k] = v;
    }
    return true;
  } catch {
    return false;
  }
}

function loadLocalEnvFiles() {
  try {
    const cwd = process.cwd();
    loadDotEnvFile(path.join(cwd, '.env.local'));
    loadDotEnvFile(path.join(cwd, '.env'));

    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(scriptDir, '..');
    if (repoRoot && repoRoot !== cwd) {
      loadDotEnvFile(path.join(repoRoot, '.env.local'));
      loadDotEnvFile(path.join(repoRoot, '.env'));
    }
  } catch {
    // ignore
  }
}

function getArgValue(flag, fallback = null) {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf(flag);
  if (idx === -1) return fallback;
  const v = argv[idx + 1];
  if (v == null) return fallback;
  return v;
}

function hasFlag(flag) {
  return process.argv.slice(2).includes(flag);
}

function parseIntArg(flag, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = getArgValue(flag, null);
  const n = raw == null ? Number(fallback) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseFloatArg(flag, fallback, { min = -Infinity, max = Infinity } = {}) {
  const raw = getArgValue(flag, null);
  const n = raw == null ? Number(fallback) : Number.parseFloat(String(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeTextForUniq(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractChoiceText(choice) {
  if (!choice || typeof choice !== 'object') return '';
  const msg = choice.message;
  if (msg && typeof msg === 'object' && typeof msg.content === 'string') return msg.content;
  if (typeof choice.text === 'string') return choice.text;
  return '';
}

async function fetchJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 45000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs || 0) || 0));
  try {
    const resp = await fetch(url, {
      method,
      headers,
      ...(body != null ? { body } : {}),
      signal: controller.signal,
    });

    const text = await resp.text().catch(() => '');
    const data = (() => {
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return null;
      }
    })();

    return { ok: resp.ok, status: resp.status, data, text };
  } finally {
    clearTimeout(timeout);
  }
}

async function getModelEndpoints(model, key) {
  const raw = String(model || '').trim();
  if (!raw.includes('/')) return { ok: false, status: 0, data: null, urlTried: null };
  const [author, ...rest] = raw.split('/');
  const slug = rest.join('/');

  const urls = [
    `${OPENROUTER_API}/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`,
    `${OPENROUTER_API}/models/${encodeURIComponent(raw)}/endpoints`,
  ];

  for (const url of urls) {
    const r = await fetchJson(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
      },
      timeoutMs: 30000,
    });
    if (r.ok && r.data) return { ...r, urlTried: url };
    // If it's a 404, try the next style.
    if (r.status === 404) continue;
    // Otherwise, stop early: auth/rate limit/etc.
    return { ...r, urlTried: url };
  }

  return { ok: false, status: 404, data: null, urlTried: urls[0] };
}

function summarizeSupportedParameters(endpointsData) {
  const endpoints = Array.isArray(endpointsData?.data) ? endpointsData.data : (Array.isArray(endpointsData?.endpoints) ? endpointsData.endpoints : []);
  const rows = [];
  for (const ep of endpoints) {
    const name = String(ep?.name || ep?.provider_name || ep?.provider || '').trim();
    const params = Array.isArray(ep?.supported_parameters) ? ep.supported_parameters : [];
    rows.push({ name: name || '(endpoint)', supported_parameters: params });
  }

  const anySupportsN = rows.some((r) => Array.isArray(r.supported_parameters) && r.supported_parameters.includes('n'));
  const supportsAny = rows.some((r) => Array.isArray(r.supported_parameters) && r.supported_parameters.length > 0);

  return { rows, anySupportsN, supportsAny };
}

async function smokeModel({ model, trials, n, temperature, top_p, max_tokens, key }) {
  const results = [];
  for (let t = 0; t < trials; t++) {
    const body = {
      model,
      messages: [
        {
          role: 'system',
          content:
            'Return a single short sentence of plain text. No Markdown, no quotes, no lists.',
        },
        {
          role: 'user',
          content:
            'Write a short sentence about a detective in a rain-soaked alley. Make it different each time.',
        },
      ],
      temperature,
      top_p,
      max_tokens,
      n,
    };

    const r = await fetchJson(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      timeoutMs: 60000,
    });

    const choices = Array.isArray(r.data?.choices) ? r.data.choices : [];
    const texts = choices.map(extractChoiceText).map((s) => String(s || '').trimEnd()).filter(Boolean);
    const uniq = new Set(texts.map(normalizeTextForUniq));

    results.push({ ok: r.ok, status: r.status, choices: choices.length, uniq: uniq.size, sample: texts.slice(0, 3) });

    // Small delay to be polite to rate limits.
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const maxChoices = results.reduce((m, x) => Math.max(m, x.choices || 0), 0);
  const anyOver1 = results.some((x) => (x.choices || 0) > 1);

  return { model, trials, n, results, maxChoices, anyOver1 };
}

async function main() {
  loadLocalEnvFiles();
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    console.error('Missing OPENROUTER_API_KEY');
    process.exitCode = 1;
    return;
  }

  const trials = parseIntArg('--trials', 3, { min: 1, max: 20 });
  const n = parseIntArg('--n', 10, { min: 1, max: 32 });
  const max_tokens = parseIntArg('--maxTokens', 40, { min: 8, max: 200 });
  const temperature = parseFloatArg('--temp', 1.0, { min: 0.0, max: 2.0 });
  const top_p = parseFloatArg('--topP', 1.0, { min: 0.0, max: 1.0 });

  const positional = process.argv.slice(2).filter((a) => !String(a).startsWith('--')).filter((a) => a !== String(trials) && a !== String(n) && a !== String(max_tokens) && a !== String(temperature) && a !== String(top_p));

  const defaultModels = [
    'google/gemma-3-27b-it',
    'mistralai/mistral-small-24b-instruct-2501',
    'z-ai/glm-4-32b',
    'mistralai/mistral-nemo',
    'qwen/qwen3-32b',
  ];

  const models = positional.length ? positional : defaultModels;

  const showEndpoints = !hasFlag('--noEndpoints');

  console.log('OpenRouter n-smoke');
  console.log(JSON.stringify({ trials, n, temperature, top_p, max_tokens }, null, 2));
  console.log('---');

  const summary = [];

  for (const model of models) {
    console.log(`\n== ${model} ==`);

    if (showEndpoints) {
      const ep = await getModelEndpoints(model, key);
      if (ep.ok && ep.data) {
        const s = summarizeSupportedParameters(ep.data);
        console.log('endpoints:', { anySupportsN: s.anySupportsN, endpointsReported: s.rows.length });
      } else {
        console.log('endpoints: unavailable', { status: ep.status, url: ep.urlTried });
      }
    }

    const r = await smokeModel({ model, trials, n, temperature, top_p, max_tokens, key });
    for (let i = 0; i < r.results.length; i++) {
      const x = r.results[i];
      console.log(`trial ${i + 1}: http=${x.status} choices=${x.choices} uniq=${x.uniq}`);
      if ((x.choices || 0) > 1) {
        console.log('  sample:', x.sample.map((s) => JSON.stringify(s.slice(0, 140))).join(' | '));
      }
    }

    summary.push({ model, maxChoices: r.maxChoices, anyOver1: r.anyOver1 });
  }

  console.log('\n---');
  console.log('Summary (max choices returned):');
  for (const s of summary) {
    console.log(`${s.model}: maxChoices=${s.maxChoices}${s.anyOver1 ? ' (saw >1)' : ''}`);
  }
}

main().catch((err) => {
  console.error('smoke_openrouter_n failed', err);
  process.exitCode = 1;
});

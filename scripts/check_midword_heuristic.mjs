import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd());

const targets = [
  'lib/generate/finisher.js',
  'lib/generate/choices.js',
  'pages/api/generate.js',
];

let ok = true;
for (const rel of targets) {
  const p = path.join(root, rel);
  const src = fs.readFileSync(p, 'utf8');

  const forbidden = [
    'COMMON_SHORT_WORDS_2',
    'COMMON_SHORT_WORDS_3',
    'trailingWordToken',
    'trailingWordFragment',
    'isLikelyMidWordFragment',
    'shouldJoinMidWord',
    'startsWithImproperNewSentenceForMidSentenceCursor',
  ];

  const hits = forbidden.filter((s) => src.includes(s));
  if (hits.length > 0) {
    ok = false;
    console.error(`[FAIL] ${rel}`);
    console.error(`  forbiddenPresent=${hits.join(', ')}`);
  } else {
    console.log(`[OK] ${rel}`);
  }
}

if (!ok) process.exit(1);

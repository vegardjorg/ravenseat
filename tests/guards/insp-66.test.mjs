// Gate INSP-66 (npm run test:guards, signature ce1136adef21): settingsRegistry.test.ts "every registry key is in the
// table of its category, once, public or internal as the registry says, with its marks" went red 4 times in 4 tasks
// (GUARD-RESTS-1, CTX-SLIM-3, BRIEF-1, QUEUE-LOCK-1, 17.12). The history of plugin/docs/queue/configuration.md shows the
// cause: a track adds a settings row (lib/settings/*.js) but its configuration.md row comes later, as a WIRE line or a
// follow-up (e6423195f "ECO-6 left it out, settingsRegistry red", c87d3312a "KS-S45 ... (WIRE W3)"), so the tip a track
// delivers is red until the doc row lands. The register test is right each time; it is caught at receive because the
// track's targeted run does not include it (a doc table has no import edge).
// The guard chosen is an instruction line (in the KS-S59 report): a track that adds or renames a settings row adds its
// configuration.md row in the same change (ask for the file with edit --add-files when it is not owned) and runs
// settingsRegistry.test.ts in its targeted tests. A cheaper earlier gate, the same key scan in the precheck
// (scripts/precheck-guards.mjs, not owned here), is proposed as its own task.
// This file pins the scan the instruction relies on, on the real files: every registry key has a row in the doc. Red on
// a minimal reproduction (the real doc with one real row cut, the shape of a row that comes later as WIRE), green on the
// real doc.
//
// Pure: two file reads and the registry module; no process. Run: node --test tests/guards/insp-66.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const R = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'settingsRegistry.js'));
const DOC = 'plugin/docs/queue/configuration.md';
const doc = fs.readFileSync(path.join(REPO, ...DOC.split('/')), 'utf8').replace(/\r\n/g, '\n');

/** The keys named in the first cell of a doc table row (`| \`key\` ... |`), the way settingsRegistry.test.ts reads them. */
function docKeys(text) {
  const keys = new Set();
  for (const line of text.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const first = line.split(/(?<!\\)\|/)[1] ?? '';
    for (const m of first.matchAll(/`([^`]+)`/g)) keys.add(m[1]);
  }
  return keys;
}

/** The registry keys with no row in the doc, each as one line that names the fix. Pure. */
function missingRows(text, rows = R.SETTINGS) {
  const have = docKeys(text);
  return rows.filter((r) => !have.has(r.key)).map((r) => `${r.key}: no row in ${DOC}: add it in the same change as the registry row`);
}

test('red: a registry key whose doc row comes later (cut here) is named with its fix', () => {
  const key = R.SETTINGS[R.SETTINGS.length - 1].key;
  const cut = doc
    .split('\n')
    .filter((l) => !(l.startsWith('| `') && (l.split(/(?<!\\)\|/)[1] ?? '').includes(`\`${key}\``)))
    .join('\n');
  assert.notEqual(cut, doc, `the reproduction must cut the row of ${key}`);
  const missing = missingRows(cut);
  assert.equal(missing.length, 1, JSON.stringify(missing));
  assert.match(missing[0], new RegExp(`^${key.replace(/\./g, '\\.')}: no row in .*same change`));
});

test('green: every registry key has its row in configuration.md', () => {
  assert.ok(R.SETTINGS.length > 100, 'the registry is read');
  assert.deepEqual(missingRows(doc), []);
});

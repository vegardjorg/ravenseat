// Gate INSP-70 (npm run test:guards, signature 5415ec37f1bf): "coverage: every setting has a row > every leaf key in
// STANDARD" went red in 2 tasks (ST-C-WINDOW-1, SPLIT-PULSE-2, 17.12 to 18.12). Neither track touched a setting: both
// merged a main that was red. The wiring of SESSION-SIZE-WARN-1 (a49d574b6) added the default sessionLog.warnMb to
// STANDARD in lib/queueConfig.js without its row in the settings registry, every quick gate after it was red on the
// register test (tests/orchestrator/lib/__tests__/settingsRegistry.test.ts, run by test:guards), and the default was
// taken out again by hand (5cb556924) until READ-TRIM-SETTINGS-1 brought it back with its row (lib/settings/project.js).
// The register test is the right gate; what let it through was a wiring step that changed STANDARD without the row in
// the same change. The lesson is an instruction for whoever writes or applies a WIRE line (a new STANDARD key comes with
// its settings row or INTERNAL entry in the same change), given in the INSP-70 report. This file pins the coverage rule
// the register test applies, on the real registry: red on a minimal reproduction (the registry without the
// sessionLog.warnMb row, as main was at a49d574b6), green with the row, and green on main's STANDARD and rows.
//
// Pure: the registry modules required in memory, no process, no file written.
// Run: node --test tests/guards/insp-70.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const LIB = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib');
const QC = require(path.join(LIB, 'queueConfig.js'));
const R = require(path.join(LIB, 'settingsRegistry.js'));

const KEY = 'sessionLog.warnMb';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The leaf keys of STANDARD, as settingsRegistry.test.ts reads them: an object with keys is walked, the rest is a leaf. */
function leaves(o, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isObject(v) && Object.keys(v).length) out.push(...leaves(v, key));
    else out.push(key);
  }
  return out;
}

/** The STANDARD leaf keys no row (or `object` row or INTERNAL entry above it) covers: the register test's first check. */
function uncovered(standard, rows, internal) {
  const keys = [...rows.map((r) => ({ key: r.key, object: r.type === 'object' })), ...internal.map((key) => ({ key, object: true }))];
  return leaves(standard).filter((k) => !keys.some((r) => r.key === k || (r.object && k.startsWith(`${r.key}.`))));
}

test('red: a STANDARD default without its settings row is uncovered (SESSION-SIZE-WARN-1 wiring, a49d574b6)', () => {
  assert.equal(QC.STANDARD.sessionLog?.warnMb, 200, 'the reproduction needs the default in STANDARD');
  const rowsThen = R.SETTINGS.filter((r) => r.key !== KEY);
  assert.deepEqual(uncovered(QC.STANDARD, rowsThen, R.INTERNAL), [KEY]);
});

test('green: the same default with its row (READ-TRIM-SETTINGS-1) is covered, and main has no uncovered key', () => {
  assert.ok(R.SETTINGS.some((r) => r.key === KEY), 'the row the fix added');
  assert.deepEqual(uncovered(QC.STANDARD, R.SETTINGS, R.INTERNAL), []);
});

test('green: an INTERNAL entry covers a key too (the other way a default may land without a visible row)', () => {
  const rowsThen = R.SETTINGS.filter((r) => r.key !== KEY);
  assert.deepEqual(uncovered(QC.STANDARD, rowsThen, [...R.INTERNAL, 'sessionLog']), []);
});

// Gate INSP-72 (signature b6803f19d662): a data folder name the register does not know (DATA-GUARD-1) was found 19 times
// by the quick gate at receive, never by the track's own precheck. The check works (storeRegister.test.ts; INSP-56 pins
// it), it ran too late: the precheck had only eslint and precheck-guards.mjs, and neither scans for such a name.
// The guard chosen is one more `gates.precheck` entry, ENTRY below, that runs that same test when a script it scans
// changed. queue.config.json is not in git, so this file cannot read the live entry: it pins that ENTRY, planned by the
// real precheck code (lib/gatePrecheck.js), starts for every script the test scans, and that the test file is there.
//
// In process, no file written. Run: node --test tests/guards/insp-72.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { checksFrom, planCheck, runPrecheck } = require('../../plugin/scripts/orchestrator/lib/gatePrecheck.js');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = 'plugin/scripts/orchestrator';
const REGISTER_TEST = 'tests/orchestrator/lib/__tests__/storeRegister.test.ts';

/** The entry for gates.precheck in queue.config.json. */
const ENTRY = { name: 'store-register', command: `npx vitest run ${REGISTER_TEST}`, files: [`${ORCH}/`, REGISTER_TEST], budgetSec: 120 };
/** The precheck entries during the 19 reds. */
const BEFORE = [
  { name: 'eslint', command: 'npx eslint {changed}', files: ['*.js', '*.mjs'] },
  { name: 'repo-guards', command: 'node scripts/precheck-guards.mjs {changed}', files: ['*.js', '*.mjs'] },
];

/** A precheck of one changed script with an unregistered name: only the register test sees it (as in the real run). */
const precheckOnRepro = (precheck) =>
  runPrecheck({
    checks: checksFrom({ precheck }, () => false),
    changed: [`${ORCH}/lib/newState.js`],
    run: (command) => (command.includes(REGISTER_TEST) ? { status: 1, out: 'AssertionError: written in the data folder but not in the register' } : { status: 0, out: '' }),
  });

test('the precheck without the entry is green on an unregistered data folder name, with it red at store-register', async () => {
  assert.equal((await precheckOnRepro(BEFORE)).status, 'GREEN');
  const after = await precheckOnRepro([...BEFORE, ENTRY]);
  assert.equal(after.status, 'RED');
  assert.equal(after.stoppedAt, 'store-register');
});

test('the entry starts for every script the register test scans, and not for a doc or another test', () => {
  const scripts = fs
    .readdirSync(path.join(ROOT, ORCH), { recursive: true })
    .map((f) => `${ORCH}/${String(f).split(path.sep).join('/')}`)
    .filter((f) => /\.m?js$/.test(f) && !/\/(?:node_modules|__tests__|demo-data)\//.test(f));
  assert.ok(scripts.length > 100, `found too few scripts (${scripts.length}): the check would pass on nothing`);
  assert.deepEqual(scripts.filter((f) => !planCheck(ENTRY, [f]).commands), []);
  for (const f of ['README.md', 'plugin/docs/orchestration.md', 'tests/guards/insp-56.test.mjs']) assert.ok(planCheck(ENTRY, [f]).skip, f);
});

test('the test the entry runs exists', () => {
  assert.ok(fs.existsSync(path.join(ROOT, REGISTER_TEST)), `${REGISTER_TEST} is gone: change the store-register entry of gates.precheck too`);
});

// Gate INSP-56 (data folder trust mark, DATA-GUARD-1): a task that writes a new file in the queue's data folder must add
// its family with a trust mark to lib/store/families.js, and a track-denied one to lib/writeGuard.js PROTECTED.
// storeRegister.test.ts (then in npm run test:guards) went red on a missed one 3 times on 17.12 (QUEUE-SWEEP-1 queue-sweep.json,
// HANDOVER-PRUNE-1 handover.json, PUSH-CHAT-1 push-chat-word.json; signature b6803f19d662), and each track fixed it alone
// before a merge: the gate works, the rule was found late. The guard chosen is an instruction line (in the KS-S49
// report); this file pins the reproduction: the one-name check below is red on a name the register does not know, and
// green on the three names as they were fixed (the track-denied one really denied by the write guard).
//
// In process, pure: the register and the write guard are read as libraries; no process, no file written.
// Run: node --test tests/guards/insp-56.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FAM = require('../../plugin/scripts/orchestrator/lib/store/families.js');
const WG = require('../../plugin/scripts/orchestrator/lib/writeGuard.js');

/** A data folder for the guard calls (no file is written). */
const FOLDER = path.resolve(path.sep, 'tmp', 'ravenseat-insp56', '.queue');

/**
 * The DATA-GUARD-1 check for one data folder file name (storeRegisterScan.mjs trustProblems, one name): the register
 * knows it, its family has a trust mark, and a track-denied file is denied to a track by the write guard.
 */
function problemsOf(name, guard = WG) {
  const f = FAM.classify(name, false) ?? FAM.classify(name, true);
  if (!f) return [`${name}: written in the data folder but not in the register`];
  if (!FAM.TRUST.includes(f.trust)) return [`${name}: its family ${f.name} has no trust mark`];
  if (f.trust !== 'track-denied') return [];
  const denied = guard.PROTECTED.some((g) => g.re.test(name)) && guard.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, name), folder: FOLDER }) != null;
  return denied ? [] : [`${name} (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`];
}

const FIXED = ['queue-sweep.json', 'handover.json', 'push-chat-word.json'];

test('red: a new data folder file the register does not know fails the check', () => {
  assert.deepEqual(problemsOf('insp56-repro-state.json'), ['insp56-repro-state.json: written in the data folder but not in the register']);
});

// (A test that dropped push-chat-word.json's PROTECTED entry from a local copy and found it missing was removed in
// TEST-SPEED-CLEAN-1: it only re-checked its own filter. The real deny is the assessWrite call in problemsOf.)
test('green: the three names as they were fixed pass, each with a trust mark', () => {
  for (const name of FIXED) {
    assert.deepEqual(problemsOf(name), [], name);
    assert.ok(FAM.TRUST.includes((FAM.classify(name, false) ?? {}).trust), `${name}: no trust mark`);
  }
  assert.equal(FAM.classify('push-chat-word.json', false).trust, 'track-denied');
});

// cicd-RV115 (TEST-SPEED-CLEAN-1 reviewer-tests#2:L1): the deny branch goes red when the write guard does not deny a
// track-denied name: a guard without its PROTECTED entry, or one whose assessWrite lets a track write it, is a problem.
// The same names pass against the real WG.
test('red: a track-denied name the write guard does not deny fails the check', () => {
  const name = 'push-chat-word.json';
  const line = [`${name} (${FAM.classify(name, false).name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`];
  const noEntry = { PROTECTED: WG.PROTECTED.filter((g) => !g.re.test(name)), assessWrite: WG.assessWrite };
  assert.deepEqual(problemsOf(name, noEntry), line);
  assert.deepEqual(problemsOf(name, { PROTECTED: WG.PROTECTED, assessWrite: () => null }), line);
  assert.deepEqual(problemsOf(name), []);
  assert.ok(WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, name), folder: FOLDER }) != null, 'the real write guard lets a track write it');
});

// cicd-RV90 (KS-S49 reviewer-gap L2): the one-name check above is a reproduction, not the gate. The two tests below tie
// it to the real check: every name the register lists passes it (not only the three fixed ones), and the real check
// (scripts/lib/storeRegisterScan.mjs storeRegisterProblems, which also scans the code for names the register does not
// know; PRECHECK-REGISTER-1) is still started by `npm run test:guards` whatever changed, and is red on a new unregistered
// data file. A gate taken out of test:guards turns this file red.
test('every name the register lists for a data folder family passes the one-name check', () => {
  const names = [];
  for (const f of FAM.all()) {
    if (f.root !== 'data') continue;
    if (f.file) names.push(f.file);
    for (const m of f.match ?? []) if (typeof m === 'string') names.push(m);
  }
  assert.ok(names.length > 20, `the register lists too few names (${names.length}): the check would pass on nothing`);
  for (const name of FIXED) assert.ok(names.includes(name), `${name} is no longer listed in the register`);
  for (const name of names) assert.deepEqual(problemsOf(name), [], name);
});

test('the real check is wired: npm run test:guards runs the store register check, and it is red on an unregistered file', async () => {
  const { guardExtraSteps } = await import('../../scripts/test-phases.mjs');
  const { checkStoreRegister, STORE_REGISTER_FLAG } = await import('../../scripts/precheck-guards.mjs');
  const S = await import('../../scripts/lib/storeRegisterScan.mjs');
  // With no changed file at all: the flag alone starts it.
  const step = guardExtraSteps({ changed: [] }).find((s) => s.args[0].endsWith('precheck-guards.mjs'));
  assert.ok(step?.args.includes(STORE_REGISTER_FLAG), 'npm run test:guards no longer runs the store register check');
  const main = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'precheck-guards.mjs'), 'utf8');
  assert.match(main, /await checkStoreRegister\(files, \{ always: args\.includes\(STORE_REGISTER_FLAG\), say: console\.log \}\)/, 'precheck-guards.mjs no longer runs the check on the flag');
  const planted = { file: path.join(S.ORCH, 'lib', 'insp56.js'), text: "path.join(dataFolder(), 'insp56-repro-state.json')" };
  const out = await checkStoreRegister([], { always: true, scan: async () => S.storeRegisterOnce({ texts: [...S.readScripts(), planted] }) });
  assert.equal(out[0], 'store register: insp56-repro-state.json (lib/insp56.js): written in the data folder but not in the register; add a family with a trust mark');
});

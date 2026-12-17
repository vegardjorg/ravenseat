// Gate INSP-56 (data folder trust mark, DATA-GUARD-1): a task that writes a new file in the queue's data folder must add
// its family with a trust mark to lib/store/families.js, and a track-denied one to lib/writeGuard.js PROTECTED.
// storeRegister.test.ts (in npm run test:guards) went red on a missed one 3 times on 17.12 (QUEUE-SWEEP-1 queue-sweep.json,
// HANDOVER-PRUNE-1 handover.json, PUSH-CHAT-1 push-chat-word.json; signature b6803f19d662), and each track fixed it alone
// before a merge: the gate works, the rule was found late. The guard chosen is an instruction line (in the KS-S49
// report); this file pins the reproduction: the one-name check below is red on a name the register does not know and on a
// track-denied name PROTECTED does not deny, and green on the three names as they were fixed.
//
// In process, pure: the register and the write guard are read as libraries; no process, no file written.
// Run: node --test tests/guards/insp-56.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FAM = require('../../plugin/scripts/orchestrator/lib/store/families.js');
const WG = require('../../plugin/scripts/orchestrator/lib/writeGuard.js');

/** A data folder for the guard calls (no file is written). */
const FOLDER = path.resolve(path.sep, 'tmp', 'ravenseat-insp56', '.queue');

/**
 * The DATA-GUARD-1 check for one data folder file name (storeRegister.test.ts trustProblems, one name): the register
 * knows it, its family has a trust mark, and a track-denied file is denied to a track by the write guard.
 */
function problemsOf(name, guards = WG.PROTECTED) {
  const f = FAM.classify(name, false) ?? FAM.classify(name, true);
  if (!f) return [`${name}: written in the data folder but not in the register`];
  if (!FAM.TRUST.includes(f.trust)) return [`${name}: its family ${f.name} has no trust mark`];
  if (f.trust !== 'track-denied') return [];
  const denied = guards.some((g) => g.re.test(name)) && WG.assessWrite({ agentType: 'track', filePath: path.join(FOLDER, name), folder: FOLDER }) != null;
  return denied ? [] : [`${name} (${f.name}): track-denied but lib/writeGuard.js PROTECTED does not deny it`];
}

const FIXED = ['queue-sweep.json', 'handover.json', 'push-chat-word.json'];

test('red: a new data folder file the register does not know fails the check', () => {
  assert.deepEqual(problemsOf('insp56-repro-state.json'), ['insp56-repro-state.json: written in the data folder but not in the register']);
});

test('red: a track-denied file the write guard does not deny fails the check (PUSH-CHAT-1 before its PROTECTED entry)', () => {
  const without = WG.PROTECTED.filter((g) => !g.re.test('push-chat-word.json'));
  assert.ok(without.length < WG.PROTECTED.length, 'the reproduction must drop the push-chat-word.json entry');
  assert.equal(problemsOf('push-chat-word.json', without).length, 1);
});

test('green: the three names as they were fixed pass, each with a trust mark', () => {
  for (const name of FIXED) {
    assert.deepEqual(problemsOf(name), [], name);
    assert.ok(FAM.TRUST.includes((FAM.classify(name, false) ?? {}).trust), `${name}: no trust mark`);
  }
  assert.equal(FAM.classify('push-chat-word.json', false).trust, 'track-denied');
});

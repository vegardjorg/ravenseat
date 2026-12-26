// Gate INSP-111 (repo-guards, signature 36d378a2513e): "skillSize: plugin/skills/queue/SKILL.md is <n> bytes, at most <n>"
// went red in PUSH-AUTO-SETUP-1 and TAG-YES-1 on 26.12. Both added a rule to the queue skill, which every orchestrator
// session loads, and shortened it after the red (TAG-YES-1: 2cfcd34d4). The limit is right and the precheck
// (scripts/precheck-guards.mjs checkFiles) is the earliest gate. This file pins that path on the real skill text: one byte
// over is red with the way out, at the limit is green.
//
// A temp folder, no process. Run: node --test tests/guards/insp-111.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { INSTRUCTION_BUDGETS, checkFiles } from '../../scripts/precheck-guards.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILL = 'plugin/skills/queue/SKILL.md';
const MAX = INSTRUCTION_BUDGETS.coreSkillBytes;

/** The skillSize problems and their fix line for the real queue skill, made `bytes` long in a throw-away repo. */
function problemsAt(t, bytes) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-insp111-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const text = fs.readFileSync(path.join(REPO, SKILL), 'utf8').replace(/\r\n/g, '\n');
  const spare = bytes - Buffer.byteLength(text);
  assert.ok(spare >= 0, `${SKILL} itself is over ${MAX} bytes: move detail to plugin/docs/queue/skill-queue-details.md`);
  fs.mkdirSync(path.dirname(path.join(repo, SKILL)), { recursive: true });
  fs.writeFileSync(path.join(repo, SKILL), text + 'x'.repeat(spare));
  return checkFiles([SKILL], repo).filter((l) => /^skillSize:|Fix: shorten the text/.test(l));
}

test('INSP-111 red: the queue skill one byte over its limit is a repo-guards problem that names the fix', (t) => {
  const out = problemsAt(t, MAX + 1);
  assert.equal(out[0], `skillSize: ${SKILL} is ${MAX + 1} bytes, at most ${MAX}`);
  assert.match(out[1] ?? '', /Fix: shorten the text, or raise the budget in .*skillSize\.test\.ts.* with the owner's yes/);
});

test('INSP-111 green: the queue skill at its limit passes', (t) => {
  assert.deepEqual(problemsAt(t, MAX), []);
});

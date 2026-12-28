// Gate GATE-26 (one proof per push, CIPROOF-PREPUSH-1, owner 16.12: "No more double work, and only the required
// amount"): push-check and the push guard never ask for two proofs of one tip. On 16.12 a 50 min local thorough full
// run ran though push.ciProof was on, and push-check still wanted `ravenseat prepush` (a subset of full) on top.
//
// How: (1) the pure verdicts on a fixture tip with no full gate, push.prepush required and push.ciProof on: the pre-push
// run does not block, the verdict names one proof, and nextStep gives exactly one Next line naming one proof step (the
// batch/ push for the CI proof); a green full or CI proof covers the pre-push run. (2) push-check.mjs and
// hook-push-guard.mjs both hand the same pushProof result to lib/prepushEvidence.js, so they cannot disagree.
// Pure: requires the lib modules and reads two source files; no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-26.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(REPO, 'plugin', 'scripts', 'orchestrator');
const require = createRequire(import.meta.url);
const PB = require(path.join(ORCH, 'lib', 'pushBatch.js'));
const PE = require(path.join(ORCH, 'lib', 'prepushEvidence.js'));

const TIP = 'c'.repeat(40);
// PUSH-DOCS-1: mode threshold, since in mode owner a missing proof holds nothing, so there is no proof step to count.
const CFG = { remote: 'origin', baseBranch: 'main', push: { mode: 'threshold', ciProof: true, ciProofWorkflows: ['CI'], prepush: 'npm run prepush', prepushRequired: true } };
const batch = { taskCount: 3, firstParent: 3, tip: TIP };
const setup = PB.pushSetup(CFG);
const NOW = Date.parse('2026-12-16T20:00:00Z');

/** What push-check computes from a proof: the pre-push verdict, the batch verdict and the Next line. */
function pushCheckLines(proof, evidence = null) {
  const pre = PE.verdict({ cfg: CFG, evidence, sha: TIP, proof });
  const blocked = pre.blocked ? [pre.text] : [];
  const ciProof = PB.ciProofOn(CFG);
  const fullGate = proof.verdict;
  const verdict = PB.batchVerdict({ batch, setup, fullGate, blocked, deltaBase: proof.deltaBase ?? null, ciProof });
  const next = PB.nextStep({ verdict, batch, setup, fullGate, blocked, deltaBase: proof.deltaBase ?? null, ciProof, now: NOW, pushWord: true });
  return { pre, verdict, next };
}

test('full missing + prepush required + ciProof on: one Next line, one proof named, the pre-push run never a second step', () => {
  const { pre, verdict, next } = pushCheckLines({ verdict: 'missing', proof: null });
  assert.equal(pre.blocked, false, `the pre-push run must not block beside a missing proof: ${pre.text}`);
  assert.equal(verdict.verdict, 'BLOCKED');
  assert.doesNotMatch(verdict.reason, /prepush|pre-push/, 'the verdict names only the one proof');
  assert.equal(String(next).split('\n').length, 1);
  assert.match(next, /^Next: push the tip to a new batch\/2026-12-16-<n> branch for the CI proof/);
  assert.doesNotMatch(next, /gates --full|prepush/, 'one proof step only: CI, not also a local full or pre-push run');
});

test('a green full, delta or CI proof covers the pre-push run; a delta proof base gives the delta run as the one step', () => {
  for (const proof of [{ verdict: 'green', proof: 'full' }, { verdict: 'green', proof: 'delta' }, { verdict: 'green', proof: 'ci' }]) {
    const { pre, verdict, next } = pushCheckLines(proof);
    assert.equal(pre.state, 'covered', proof.proof);
    assert.notEqual(verdict.verdict, 'BLOCKED', proof.proof);
    assert.ok(!next || !/gates|prepush|batch\//.test(next), `no proof step after a green ${proof.proof} proof: ${next}`);
  }
  const { next } = pushCheckLines({ verdict: 'missing', proof: null, deltaBase: 'd'.repeat(40) });
  assert.match(next, /^Next: ravenseat gates --delta /);
  assert.doesNotMatch(next, /batch\/|gates --full|prepush/);
});

test('push-check and the push guard hand the same pushProof to the pre-push verdict', () => {
  const pc = fs.readFileSync(path.join(ORCH, 'push-check.mjs'), 'utf8');
  const hg = fs.readFileSync(path.join(ORCH, 'hook-push-guard.mjs'), 'utf8');
  assert.match(pc, /prepushEvidence\.js'\)\.check\(\{[^}]*\bproof: PROOF\b[^}]*\}\)/, 'push-check passes PROOF to prepushEvidence.check');
  assert.match(hg, /prepushEvidence\.js'\)\.blockedTexts\(\{[^}]*\bproof\b[^}]*\}\)/, 'the push guard passes proof to prepushEvidence.blockedTexts');
  for (const [name, src] of [['push-check.mjs', pc], ['hook-push-guard.mjs', hg]])
    assert.match(src, /batchVerdict\(\{[^}]*ciProof:/, `${name} gives batchVerdict the CI proof setting`);
});

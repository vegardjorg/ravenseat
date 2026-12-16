// =============================================================
// redteam/receivePlan-cli.test.ts: receive's probe and gate share one test plan per track (TEST-EFF-2), end to end.
//
// Why (Codex review 12.12): receiveChecks.wideProbe was one fixed command (test-changed --gate --list) while the gate
// ran the class's own list (gates.byClass: K --unit-only, U lint only). A U track got a needless dependency scan, a K
// track was judged by the D pick, and a narrow pick of 298 of 654 files ran 37 min yet passed. Now the probe is the
// class's own test command with --list (cli/merge/evidence.mjs trackPlan, lib/gateClass.js probeFor) with the gate's
// base, and an estimate over the class's budget (receiveChecks.planBudgetSec) defers the gate, marked unverified.
// Locks: a U track runs no probe; a K track's probe is its --unit-only command with the base the gate gets; an
// over-budget plan is deferred to the pre-push gate with `unverified: true` and the gate never runs.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './project';

type Call = { argv: string[]; base: string };

/**
 * One fake test-changed for both the probe and the gate: every call leaves its arguments and QUEUE_GATE_BASE in
 * `calls`; with --list it prints a narrow pick and an estimate (seconds from the file `est`), else it is a green gate.
 */
function fakeTestChanged(estimateSec: number) {
  const dir = tmp('plan-tc-');
  const file = path.join(dir, 'tc.cjs');
  fs.writeFileSync(path.join(dir, 'est'), String(estimateSec));
  fs.writeFileSync(
    file,
    [
      "const fs = require('fs'); const path = require('path');",
      'const argv = process.argv.slice(2);',
      "fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify({ argv, base: process.env.QUEUE_GATE_BASE || '' }) + '\\n');",
      "if (argv.includes('--list')) {",
      "  const est = fs.readFileSync(path.join(__dirname, 'est'), 'utf8').trim();",
      "  console.log('test:changed: 2 of 90 test files (1 changed files against abc; imports; 0.1 s)');",
      "  console.log('test:changed: estimate ' + est + ' s for 2 test files (scripts/slow-e2e.json medians, else about 1 s per 10 KB; one after another)');",
      "  console.log('tests/a.test.ts  (imports lib/A.ts)');",
      '  process.exit(0);',
      '}',
      "console.log('all green');",
      '',
    ].join('\n'),
  );
  const calls = (): Call[] =>
    fs.existsSync(path.join(dir, 'calls'))
      ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { tc: `node "${file}"`, calls };
}

function setup(cls: string, estimateSec: number, receiveChecks: Record<string, unknown> = {}, { byClass = true } = {}) {
  const f = fakeTestChanged(estimateSec);
  const lint = 'node -e "process.exit(0)"';
  const gates = {
    quick: [lint, `${f.tc} --gate`],
    ...(byClass ? { byClass: { U: [lint], K: [lint, `${f.tc} --gate --unit-only`], D: [lint, `${f.tc} --gate`] } } : {}),
  };
  const p = project({ gates: gates.quick, config: { gates, receiveChecks: { wideProbe: `${f.tc} --gate --list`, ...receiveChecks } }, tasks: [task('A', { class: cls })] });
  const scratch = p.localDelivers('A');
  const A = () => p.taskOf('A') as { status: string; review_sha?: string; gate_check?: Record<string, unknown> };
  return { p, A, scratch, ...f };
}

const probes = (calls: Call[]) => calls.filter((c) => c.argv.includes('--list'));
const gateRuns = (calls: Call[]) => calls.filter((c) => !c.argv.includes('--list'));

describe('TEST-EFF-2: one test plan for the receive probe and the gate', () => {
  it('a U track (lint only) runs no test probe; its lint gate runs', () => {
    const { p, A, calls } = setup('U', 5);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(probes(calls())).toEqual([]);
    expect(r.out).toMatch(/No test probe for A: gates\.byClass\.U runs no `node "[^`]+tc\.cjs"` command/);
    expect(r.out).not.toMatch(/GATE DEFERRED/);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  it("a K track's probe and gate use the same --unit-only plan and base", () => {
    const { p, A, calls } = setup('K', 5);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    const [probe, ...more] = probes(calls());
    expect(more).toEqual([]);
    expect(probe.argv).toEqual(['--gate', '--unit-only', '--list']);
    const [gate] = gateRuns(calls());
    expect(gate.argv).toEqual(['--gate', '--unit-only']);
    expect(probe.base).toBe(p.g(['rev-parse', 'main']));
    expect(gate.base).toBe(probe.base);
    expect(r.out).toMatch(/plan K: 2 test files, estimated 5 s of 45 s/);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  it('an over-budget plan is deferred to the batch/pre-push gate, marked unverified; the gate never runs', () => {
    const { p, A, calls } = setup('K', 100);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE DEFERRED \(UNVERIFIED\): A's quick gate plan is over its time budget \(estimated 100 s, over the class K budget of 45 s/);
    expect(gateRuns(calls())).toEqual([]);
    expect(A().status).toBe('review');
    expect(A().gate_check).toMatchObject({
      state: 'deferred', deferred: 'batch/pre-push gate', unverified: true, ok: null, ran: false, estimate_s: 100, budget_s: 45, class: 'K',
    });
  }, 240_000);

  it('receiveChecks.planBudgetSec raises a class budget: the same plan then runs', () => {
    const { p, A, calls } = setup('K', 100, { planBudgetSec: { K: 120 } });
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/GATE DEFERRED/);
    expect(gateRuns(calls())).toHaveLength(1);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  // Fix round 1 (M1): without gates.byClass every class runs gates.quick, so no class budget applies there.
  it('without gates.byClass a U task with a large estimate is not deferred by a budget; the fixed wideProbe runs', () => {
    const { p, A, calls } = setup('U', 100, {}, { byClass: false });
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(probes(calls()).map((c) => c.argv)).toEqual([['--gate', '--list']]);
    expect(r.out).not.toMatch(/GATE DEFERRED/);
    expect(gateRuns(calls())).toHaveLength(1);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  // Fix round 1 (L4): after a fix round the plan's base is the reviewed tip (HF-7), for the probe and the gate alike.
  it('in a fix round the probe and the gate both get the green review_sha as base', () => {
    const { p, A, scratch, calls } = setup('K', 5);
    expect(p.run('receive', 'A').code).toBe(0);
    const tip1 = p.g(['rev-parse', 'queue/A']);
    expect(A().review_sha).toBe(tip1);
    fs.writeFileSync(path.join(scratch, 'findings.md'), 'FINDINGS H=0 M=1 L=0\n- M1 lib/A.ts:1 the value');
    const res = p.run('resume', 'A', '--reason', 'fix', '--findings-file', path.join(scratch, 'findings.md'), '--from', 'reviewer');
    expect(res.code, res.out).toBe(0);
    // The fix round's agent: the branch checked out again, one commit, its RESULT line.
    const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-A');
    p.g(['switch', '-q', 'queue/A'], wt);
    fs.appendFileSync(path.join(wt, 'lib', 'A.ts'), 'fix round 1\n');
    p.g(['commit', '-q', '-am', 'fix: A round 1'], wt);
    const dir = path.join(scratch, 'A-r1');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'track-result.md');
    fs.writeFileSync(f, 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n');
    const later = Date.now() / 1000 + 120;
    fs.utimesSync(f, later, later);
    const before = calls().length;
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    const round = calls().slice(before);
    const [probe] = probes(round);
    const [gate] = gateRuns(round);
    expect(probe?.base).toBe(tip1);
    expect(gate?.base).toBe(tip1);
    expect(r.out).toContain(`only the changes since the last review at ${tip1.slice(0, 12)}`);
  }, 240_000);
});

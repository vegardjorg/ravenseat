// =============================================================
// redteam/fixPlateau-cli.test.ts: the fix-round plateau end to end (receive and resume, lib/fixPlateau.js), and what
// receive does with a gate that is not a real red (RCV-1).
//
// Why: a fix round costs a whole track session. When the previous round committed nothing, or the check fails exactly
// as before, the queue asks the owner (exit 8, one question) instead of starting more of the same until the cap. The
// owner's answer allows the round; "fixPlateau": false turns the check off.
// RCV-1 (plans/reports/stops-2026-12-09.md, R2 and R3): on 09.12 five receive gates stopped on the time budget with no
// failing test; receive called each one red, wrote no review package and a fix round at once, and the plateau then counted
// that never-run round and asked the owner. Now: a budget stop with no failing test is the state `timeout` (the package
// and the reviewer lines, no fix round, one line that the batch gate decides); a round whose agent never ran is no
// plateau; a quick gate that would be wide (receiveChecks.wideProbe) is deferred to the batch gate; and two receives
// never run their gates at the same time (a receive lane in the gate queue's folder).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './project';

/** A quick gate that is red wherever lib/A.ts exists (A's worktree), green elsewhere. Same output every run. */
function redForA() {
  const file = path.join(tmp('plateau-gate-'), 'gate.cjs');
  fs.writeFileSync(file, "process.exit(require('fs').existsSync('lib/A.ts') ? 1 : 0);\n");
  return `node "${file}"`;
}

type Mode = 'green' | 'sleep' | 'fail-then-sleep';

/**
 * A quick gate whose behaviour comes from a file next to it (green, sleep past the 2 s budget, or a failed test and then
 * sleep), and that leaves one line in `ran` for every run, so a test can say the gate never started.
 */
function modeGate(mode: Mode) {
  const dir = tmp('rcv1-gate-');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    [
      "const fs = require('fs'); const path = require('path');",
      "fs.appendFileSync(path.join(__dirname, 'ran'), 'run\\n');",
      "const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8').trim();",
      "if (mode === 'green') { console.log('all green'); process.exit(0); }",
      "if (mode === 'fail-then-sleep') console.log(' FAIL  lib/A.test.ts > adds two numbers');",
      "console.log('RUN  v3.2.4'); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 20000);",
      '',
    ].join('\n'),
  );
  const set = (m: Mode) => fs.writeFileSync(path.join(dir, 'mode'), m);
  set(mode);
  const runs = () => (fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').split('\n').filter(Boolean).length : 0);
  return { command: `node "${file}"`, set, runs };
}

type Task = {
  id: string;
  status: string;
  waiting_on?: string[];
  resumed?: { round: number; tip?: string; signature?: string }[];
  blocks?: { code: string; to?: string }[];
  gate_check?: Record<string, unknown>;
  review_package?: string;
  attempts?: { round: number; state: string; started?: string; ended?: string }[];
};

function setup(config: Record<string, unknown> = {}, gates: string[] = [redForA()]) {
  const p = project({ gates, config, tasks: [task('A')] });
  const queue = () => JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
  const A = () => p.taskOf('A') as Task;
  const scratch = p.localDelivers('A');
  const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-A');
  /** The time log rows of a build agent that ran the round (SubagentStart and stop, as hook-time.mjs writes them). */
  const agentRan = (round: number) => {
    const t = Date.now();
    const row = (event: string, ms: number) => ({
      time: new Date(ms).toISOString(), wave: 'queue', track: `A-r${round}`, event, agent_id: `agent-r${round}`, agent_type: 'track',
    });
    fs.appendFileSync(p.env.QUEUE_TIME_LOG as string, `${JSON.stringify(row('start', t + 1000))}\n${JSON.stringify(row('done', t + 2000))}\n`);
  };
  /** The agent's fix round: it ran (unless told not to), optionally one more commit, and its RESULT line. */
  const fixRound = (round: number, { commit = true, ran = true } = {}) => {
    if (ran) agentRan(round);
    if (commit) {
      fs.appendFileSync(path.join(wt, 'lib', 'A.ts'), `fix round ${round}\n`);
      p.g(['commit', '-q', '-am', `fix: A round ${round}`], wt);
    }
    const dir = path.join(scratch, `A-r${round}`);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'track-result.md');
    fs.writeFileSync(f, `RESULT status=DONE branch=queue/A commits=${commit ? 1 : 0} migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`);
    const later = Date.now() / 1000 + 60 * (round + 1);
    fs.utimesSync(f, later, later);
  };
  const questions = () => Object.keys(queue().question ?? {}).filter((k) => k.startsWith('A.'));
  return { p, A, scratch, fixRound, questions };
}

describe('the fix-round plateau', () => {
  it('the same red gate after a fix round: one owner question, and the answer allows the round', () => {
    const { p, A, scratch, fixRound, questions } = setup();
    const first = p.run('receive', 'A');
    expect(first.out).toContain('RESUME A-r1 (fix)');
    expect(A().resumed?.[0]?.tip).toMatch(/^[0-9a-f]{40}$/);
    expect(A().resumed?.[0]?.signature).toMatch(/^gate:1:/);
    fixRound(1);

    const stuck = p.run('receive', 'A');
    expect(stuck.code, stuck.out).toBe(8);
    expect(stuck.out).toContain('FIX-ROUND PLATEAU: A looks stuck (the same failure as before fix round 1)');
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r2.md'))).toBe(false);
    expect(questions()).toEqual(['A.plateau1']);
    expect(A().waiting_on).toEqual(['A.plateau1']);
    expect(A().blocks?.find((b) => !b.to)?.code).toBe('owner-question');
    // Not asked twice.
    expect(p.run('resume', 'A', '--reason', 'fix').code).toBe(8);
    expect(questions()).toEqual(['A.plateau1']);
    expect(A().resumed).toHaveLength(1);

    const answered = p.run('resolve', 'A.plateau1', '--answer', 'read the gate output first');
    expect(answered.code, answered.out).toBe(0);
    const again = p.run('resume', 'A', '--reason', 'fix');
    expect(again.code, again.out).toBe(0);
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r2.md'))).toBe(true);
    expect(A().resumed).toHaveLength(2);
  }, 240_000);

  it('a fix round with no new commits is a plateau too', () => {
    const { p, fixRound } = setup();
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    fixRound(1, { commit: false });
    const stuck = p.run('receive', 'A');
    expect(stuck.code, stuck.out).toBe(8);
    expect(stuck.out).toContain('fix round 1 committed nothing');
  }, 240_000);

  it('RCV-1: a fix round whose agent never ran is no plateau (the round is not counted)', () => {
    const { p, A, fixRound, questions } = setup();
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    // No agent started round 1 (09.12, S8): no start row, no commit.
    fixRound(1, { commit: false, ran: false });
    const next = p.run('receive', 'A');
    expect(next.out).not.toContain('FIX-ROUND PLATEAU');
    expect(next.out).toContain('RESUME A-r2 (fix)');
    expect(questions()).toEqual([]);
    const r1 = A().attempts?.find((x) => x.round === 1);
    expect(r1?.started).toBeUndefined();
  }, 240_000);

  it('"fixPlateau": false: the rounds go on until the cap', () => {
    const { p, fixRound, questions } = setup({ fixPlateau: false });
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    fixRound(1);
    const next = p.run('receive', 'A');
    expect(next.out).toContain('RESUME A-r2 (fix)');
    expect(questions()).toEqual([]);
  }, 240_000);
});

const BUDGET = { baseGate: { timeoutSec: 2 } };

describe('RCV-1: a receive gate that is not a real red', () => {
  it('stopped on its time budget with no failing test: state timeout, the package and the reviewer lines, no fix round', () => {
    const g = modeGate('sleep');
    const { p, A, scratch } = setup(BUDGET, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE TIMEOUT: A's quick gates stopped at the time budget with no failing test/);
    expect(r.out).toMatch(/BATCH GATE DECIDES: A/);
    expect(r.out).not.toContain('RESUME A-r1');
    expect(r.out).not.toContain('NOT DONE');
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r1.md'))).toBe(false);
    expect(A().status).toBe('review');
    expect(A().resumed ?? []).toEqual([]);
    expect(A().gate_check).toMatchObject({ state: 'timeout', ok: null, timed_out: true });
    expect(A().blocks?.find((b) => !b.to)?.code).not.toBe('gate-red');
    // The package and the reviewer lines, as for a green gate.
    expect(fs.existsSync(path.join(String(A().review_package), '00-package.md'))).toBe(true);
    expect(r.out).toMatch(/Package: /);
    expect(r.out).toMatch(/Merge \(/);
  }, 240_000);

  it('a failed test before the budget is red as before: a fix round', () => {
    const g = modeGate('fail-then-sleep');
    const { p, A } = setup(BUDGET, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.out).toContain('RESUME A-r1 (fix)');
    expect(r.out).not.toMatch(/GATE TIMEOUT/);
    expect(A().gate_check).toMatchObject({ ok: false });
  }, 240_000);

  it('a wide quick gate (receiveChecks.wideProbe says FULL) is skipped with a clear line; the package is still written', () => {
    const g = modeGate('green');
    const probeDir = tmp('rcv1-probe-');
    const probe = path.join(probeDir, 'probe.cjs');
    fs.writeFileSync(
      probe,
      "require('fs').writeFileSync(require('path').join(__dirname, 'base'), String(process.env.QUEUE_GATE_BASE || ''));\n" +
        "console.log('test:changed: FULL: lib/A.ts reaches a core file (0.1 s)');\n",
    );
    const { p, A } = setup({ receiveChecks: { wideProbe: `node "${probe}"` } }, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide \(test:changed: FULL: lib\/A\.ts reaches a core file/);
    expect(r.out).toMatch(/deferred to batch gate/);
    expect(r.out).toMatch(/BATCH GATE DECIDES: A/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('review');
    expect(A().gate_check).toMatchObject({ state: 'deferred', deferred: 'batch gate', ok: null, ran: false });
    expect(fs.existsSync(path.join(String(A().review_package), '00-package.md'))).toBe(true);
    // The probe got the fork point of the track, as gates.mjs gives a quick gate command.
    expect(fs.readFileSync(path.join(probeDir, 'base'), 'utf8')).toBe(p.g(['rev-parse', 'main']));
  }, 240_000);

  it('a narrow pick runs the quick gate as before', () => {
    const g = modeGate('green');
    const probe = path.join(tmp('rcv1-probe-'), 'probe.cjs');
    fs.writeFileSync(probe, "console.log('test:changed: 2 of 90 test files (1 changed files against abc; imports; 0.1 s)');\n");
    const { p, A } = setup({ receiveChecks: { wideProbe: `node "${probe}"` } }, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/GATE DEFERRED/);
    expect(g.runs()).toBe(1);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);
});

describe('RCV-1: two receives never run their gates at the same time', () => {
  it('a receive waits in the gate queue while another receive gate runs, and runs once the lane is free', () => {
    const g = modeGate('green');
    const { p, A } = setup({ gateQueue: { maxWaitMin: 0.05 } }, [g.command]);
    const root = tmp('rcv1-queue-');
    Object.assign(p.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: root });
    // Another receive holds the lane: a live process (this test's own) with a fresh start time.
    const slot = path.join(root, 'receive', 'slot-0');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(
      path.join(slot, 'holder.json'),
      `${JSON.stringify({ project: 'other', kind: 'receive', track: 'B', pid: process.pid, started: new Date().toISOString() })}\n`,
    );
    const waited = p.run('receive', 'A');
    expect(waited.code, waited.out).not.toBe(0);
    expect(waited.out).toMatch(/RECEIVE GATE QUEUE: A waits; another receive runs its gates now \(B of other, pid \d+\)/);
    expect(waited.out).toMatch(/No status changed/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('running');

    fs.rmSync(slot, { recursive: true, force: true });
    const ran = p.run('receive', 'A');
    expect(ran.code, ran.out).toBe(0);
    expect(g.runs()).toBe(1);
    expect(A().status).toBe('review');
    // The lane is given back when receive ends.
    expect(fs.existsSync(slot)).toBe(false);
  }, 240_000);
});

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
import { createRequire } from 'node:module';
import { project, task, tmp } from './project';

const req = createRequire(import.meta.url);
const GE = req('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
/** The evidence store's entries of a data folder, as receive and merge read them. */
const storeOf = (folder: string): Record<string, unknown>[] => GE.readStore(GE.storeFile(folder)).entries;
/** The time log's gateLayer rows of one layer (GATE-COUNT-2). */
const layerRows = (log: string, layer: string) =>
  (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.event === 'gateLayer' && r.layer === layer);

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

function setup(config: Record<string, unknown> = {}, gates: string[] = [redForA()], taskExtra: Record<string, unknown> = {}) {
  // SEC-EASE-3 (owner 17.12): the shipped default is off, so these cases pin the plateau on (a test's own value wins).
  const p = project({ gates, config: { fixPlateau: true, ...config }, tasks: [task('A', taskExtra)] });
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
  /**
   * The agent's fix round: it ran, optionally one more commit, and its RESULT line. A round whose agent never ran
   * (`ran: false`) leaves nothing: no time log rows, no commit, no report of its own. `hook: false`: the agent ran, but
   * the time log hook wrote no rows for it.
   */
  const fixRound = (round: number, { commit = true, ran = true, hook = true } = {}) => {
    if (!ran) return;
    if (hook) agentRan(round);
    // The new agent's prepare-track --continue checks the branch out again: resume detached the old worktree (WT-FREE-B).
    p.g(['switch', '-q', 'queue/A'], wt);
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
  it('ERR-ROUTE-1: the same red gate after a fix round is a code error: the next round starts with one note line, no question', () => {
    const { p, fixRound, questions } = setup();
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    fixRound(1);
    const next = p.run('receive', 'A');
    expect(next.out).toContain('Fix-round plateau without an owner question: the causes are code');
    expect(next.out).toContain('RESUME A-r2 (fix)');
    expect(questions()).toEqual([]);
  }, 240_000);

  it('errorRoute.mode ask: the same red gate after a fix round gives one owner question, and the answer allows the round', () => {
    const { p, A, scratch, fixRound, questions } = setup({ errorRoute: { mode: 'ask' } });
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
    // No agent started round 1 (09.12, S8): no start row, no commit, no report of its own.
    fixRound(1, { ran: false });
    const next = p.run('receive', 'A');
    expect(next.out).not.toContain('FIX-ROUND PLATEAU');
    expect(next.out).toContain('RESUME A-r2 (fix)');
    expect(questions()).toEqual([]);
    const r1 = A().attempts?.find((x) => x.round === 1);
    expect(r1?.started).toBeUndefined();
  }, 240_000);

  it('RCV-1 fix round 1: no time log rows (the hook missing), but the round\'s own report was received: the plateau still asks', () => {
    const { p, A, fixRound, questions } = setup();
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    fixRound(1, { commit: false, hook: false });
    const stuck = p.run('receive', 'A');
    expect(stuck.code, stuck.out).toBe(8);
    expect(stuck.out).toContain('fix round 1 committed nothing');
    expect(questions()).toEqual(['A.plateau1']);
    expect(A().attempts?.find((x) => x.round === 1)?.started).toBeUndefined();
  }, 240_000);

  it('"fixPlateau": false: the rounds go on until the cap', () => {
    const { p, fixRound, questions } = setup({ fixPlateau: false });
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    fixRound(1);
    const next = p.run('receive', 'A');
    expect(next.out).toContain('RESUME A-r2 (fix)');
    expect(questions()).toEqual([]);
  }, 240_000);

  // SEC-EASE-3 acceptance 3 (owner 17.12): with the shipped config, a track on the plateau pattern (each round commits
  // nothing and the gate fails the same way) gets fix rounds through receive and resume until the cap of 3 asks.
  // SHIPPED is the queue.config.json value: the SEC-EASE-3 WIRE line makes it undefined (no key, the shipped default)
  // when the default lands; until then it is the value that default will have.
  const SHIPPED = { fixPlateau: undefined };
  it('SEC-EASE-3 + ERR-ROUTE-1: the shipped config on the plateau pattern: rounds 2 and 3 start, and a red gate (code) goes past the cap with no question', () => {
    const { p, A, fixRound, questions } = setup(SHIPPED);
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    for (const round of [1, 2]) {
      fixRound(round, { commit: false });
      const next = p.run('receive', 'A');
      expect(next.out, next.out).not.toContain('FIX-ROUND PLATEAU');
      expect(next.out).toContain(`RESUME A-r${round + 1} (fix)`);
    }
    fixRound(3, { commit: false });
    const capped = p.run('receive', 'A');
    expect(capped.code, capped.out).not.toBe(8);
    expect(capped.out).toContain('Fix round 4 past the cap (3) without an owner question: the causes are code');
    expect(capped.out).toContain('RESUME A-r4 (fix)');
    expect(capped.out).not.toContain('FIX-ROUND PLATEAU');
    expect(questions()).toEqual([]);
    expect(A().resumed).toHaveLength(4);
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
    // The exit and time say whether receive ended by itself or was ended from outside (no output after GATES).
    expect(r.out, `receive exit ${r.code} after ${r.ms} ms`).toContain('RESUME A-r1 (fix)');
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
    // KS-S7-REST-1 (writer side): the deferral is in ravenseat's store for this task and tip, and its time log row is there.
    const tip = String(A().gate_check?.tip);
    expect(storeOf(p.folder).filter((e) => e.kind === 'deferred' && e.task === 'A' && e.sha === tip)).toHaveLength(1);
    expect(layerRows(p.env.QUEUE_TIME_LOG as string, 'deferral')).toHaveLength(1);
  }, 240_000);

  // KS-S7-REST-1 (GATE-COUNT-2 review L1, the writer side): a deferral the store refuses is no deferral: no time log row,
  // the NOTE line, and receive says the task merges solo (merge runs the gate).
  it('a deferral the evidence store cannot take: the NOTE line, no deferral row, the solo line', () => {
    const g = modeGate('green');
    const probe = path.join(tmp('rcv1-probe-'), 'probe.cjs');
    fs.writeFileSync(probe, "console.log('test:changed: FULL: lib/A.ts reaches a core file (0.1 s)');\n");
    const { p } = setup({ receiveChecks: { wideProbe: `node "${probe}"` } }, [g.command]);
    // A folder where the store file goes: every write to it fails, every read finds no entries.
    fs.mkdirSync(GE.storeFile(p.folder), { recursive: true });
    const r = p.run('receive', 'A');
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide/);
    expect(r.out).toContain("NOTE: the deferral of A's quick gate could not be recorded in the evidence store; merge will run the gate.");
    expect(layerRows(p.env.QUEUE_TIME_LOG as string, 'deferral')).toEqual([]);
    expect(r.out).not.toMatch(/BATCH GATE DECIDES/);
    expect(r.out).toMatch(/MERGE GATE DECIDES: A's quick gate was deferred \(wide\).*\(no waiver in the evidence store\)/);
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

  // Fix round 1 (M1): `test-changed.mjs --gate` picks with maxShare 1, so the 09.12 case (a core file grows the pick to
  // almost the whole suite) prints "<n> of <total> test files" and never FULL; with --list the picked files follow it.
  it('a pick of most of the suite (no FULL line, the real --gate --list format) is wide too', () => {
    const g = modeGate('green');
    const probe = path.join(tmp('rcv1-probe-'), 'probe.cjs');
    fs.writeFileSync(
      probe,
      [
        "console.log('test:changed: base 0123456789ab, the newest commit with a green full gate run, 2 commit(s) back (instead of origin/main)');",
        "console.log('test:changed: 412 of 431 test files (3 changed files against 0123456789ab; imports; 1.2 s)');",
        "for (let i = 0; i < 412; i++) console.log('tests/orchestrator/__tests__/t' + i + '.test.ts  (imports lib/A.ts)');",
        '',
      ].join('\n'),
    );
    const { p, A } = setup({ receiveChecks: { wideProbe: `node "${probe}"` } }, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide \(test:changed: 412 of 431 test files/);
    expect(g.runs()).toBe(0);
    expect(A().gate_check).toMatchObject({ state: 'deferred', ok: null, ran: false });
  }, 240_000);

  it('receiveChecks.wideShare sets the share: a pick under it runs the gate', () => {
    const g = modeGate('green');
    const probe = path.join(tmp('rcv1-probe-'), 'probe.cjs');
    fs.writeFileSync(probe, "console.log('test:changed: 80 of 90 test files (1 changed files against abc; imports; 0.1 s)');\n");
    const { p, A } = setup({ receiveChecks: { wideProbe: `node "${probe}"`, wideShare: 0.95 } }, [g.command]);
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/GATE DEFERRED/);
    expect(g.runs()).toBe(1);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  // KS-S7-REST-1 (GATE-STATE-1 review L1): batch merge sends a task with an open gate-red block solo (receiveWaived), so
  // receive must not promise a batch for it.
  it('deferred while a gate-red block is still open: the solo line, never BATCH GATE DECIDES', () => {
    const probeDir = tmp('rcv1-probe-');
    const probe = path.join(probeDir, 'probe.cjs');
    fs.writeFileSync(
      probe,
      "const fs = require('fs'); const wide = fs.existsSync(require('path').join(__dirname, 'wide'));\n" +
        "console.log(wide ? 'test:changed: FULL: lib/A.ts reaches a core file (0.1 s)' : 'test:changed: 2 of 90 test files (1 changed files against abc; imports; 0.1 s)');\n",
    );
    const { p, A, fixRound } = setup({ receiveChecks: { wideProbe: `node "${probe}"` } });
    expect(p.run('receive', 'A').out).toContain('RESUME A-r1 (fix)');
    expect(A().blocks?.some((b) => b.code === 'gate-red' && !b.to)).toBe(true);
    fixRound(1);
    fs.writeFileSync(path.join(probeDir, 'wide'), '1');
    const r = p.run('receive', 'A');
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide/);
    expect(r.out).not.toMatch(/BATCH GATE DECIDES/);
    expect(r.out).toMatch(/MERGE GATE DECIDES: A's quick gate was deferred \(wide\) at receive.*A merges solo, not in a batch \(a gate-red block is still open\)/);
    expect(A().blocks?.some((b) => b.code === 'gate-red' && !b.to)).toBe(true);
  }, 240_000);

  // The probe's pick line is scripts/test-changed.mjs's own: a change to its wording must show here. That script is this
  // repository's, not the plugin's, so a copy of the plugin without it has nothing to pin.
  const testChanged = path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'test-changed.mjs');
  it.skipIf(!fs.existsSync(testChanged))('the pick line format is the one scripts/test-changed.mjs prints', () => {
    const src = fs.readFileSync(testChanged, 'utf8');
    expect(src).toContain('console.log(`test:changed: ${pick.tests.length} of ${pick.total} test files (');
    expect(src).toContain('console.log(`test:changed: FULL: ${pick.reason}');
    // TC-CONFIG-1 put the old texts (`before`) into the call, cicd-RV7 the explicit gate flag, PERF-SMALL-1 (1bcd63aa1)
    // moved the call into graphRun (maxShare and gate computed there); the pick line above is unchanged.
    expect(src).toMatch(/selectTests\(\{ changed, files, (before: beforeTexts\(ref, changed\), )?maxShare: gate \? 1 : FULL_SHARE(, gate: !!gate)?(, cache)? \}\)|selectTests\(\{ changed, files, before: before\(\), maxShare, gate, cache \}\)/);
  });

  // Fix round 1 (M2): with gateEvidence.mode off, merge reads only gate_check and runs no gate of its own, so a record
  // that is neither green nor red would merge with no verdict. There a budget stop stays red and nothing is deferred.
  it('gateEvidence.mode off: no timeout state and no deferral; the gate runs and a budget stop is red as before', () => {
    const g = modeGate('sleep');
    const probe = path.join(tmp('rcv1-probe-'), 'probe.cjs');
    fs.writeFileSync(probe, "console.log('test:changed: FULL: lib/A.ts reaches a core file (0.1 s)');\n");
    const { p, A, scratch } = setup({ ...BUDGET, gateEvidence: { mode: 'off' }, receiveChecks: { wideProbe: `node "${probe}"` } }, [g.command]);
    // gates=OK would be taken at its word in mode off (no gate run at all): a track that did not say green.
    fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n');
    const r = p.run('receive', 'A');
    expect(r.out).not.toMatch(/GATE DEFERRED|GATE TIMEOUT|BATCH GATE DECIDES/);
    expect(g.runs()).toBe(1);
    expect(r.out).toContain('RESUME A-r1 (fix)');
    expect(A().gate_check).toMatchObject({ ok: false });
    expect(A().gate_check?.state).toBeUndefined();
    // KS-S7-REST-1 (writer side): mode off writes no waiver of any kind and no deferral row.
    expect(storeOf(p.folder).filter((e) => e.kind === 'deferred' || e.kind === 'wait-gave-up')).toEqual([]);
    expect(layerRows(p.env.QUEUE_TIME_LOG as string, 'deferral')).toEqual([]);
  }, 240_000);
});

describe('RCV-1 fix round 1 (M3): a gate run that did not complete', () => {
  /** The gate queue on, in its own folder, with the last quick run known as heavy (so gates.mjs waits for a slot). */
  const heavyQueue = (p: { env: Record<string, string | undefined> }) => {
    const root = tmp('rcv1-gq-');
    Object.assign(p.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: root });
    fs.appendFileSync(p.env.QUEUE_TIME_LOG as string, `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 500 })}\n`);
    return root;
  };

  it('the wait for a gate queue slot ran out (NOT COMPLETED, exit 3): GATE TIMEOUT, not red, no fix round', () => {
    const g = modeGate('green');
    // U2 (audit P1-4): a slot wait no longer counts against the run's budget, so only gateQueue.maxWaitMin ends it; with
    // maxWaitMin 0 the budget from the wait's start does (gateQueue.js waitEnd), which keeps this case at 2 s.
    const { p, A, scratch } = setup({ ...BUDGET, gateQueue: { maxWaitMin: 0 } }, [g.command]);
    const root = heavyQueue(p);
    // Another run holds the one slot: a live process (this test's own) with a fresh start time.
    fs.mkdirSync(path.join(root, 'slot-0'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'slot-0', 'holder.json'),
      JSON.stringify({ pid: process.pid, kind: 'full', project: 'other', track: 'HOLDER', started: new Date().toISOString() }),
    );
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE TIMEOUT: A's quick gates stopped at the time budget with no failing test: the run did not complete/);
    expect(r.out).toMatch(/BATCH GATE DECIDES: A/);
    expect(r.out).not.toContain('RESUME A-r1');
    expect(g.runs()).toBe(0);
    expect(fs.existsSync(path.join(scratch, 'prompt-A-r1.md'))).toBe(false);
    expect(A().status).toBe('review');
    expect(A().gate_check).toMatchObject({ state: 'timeout', ok: null, timed_out: true, exit: 3 });
    // KS-S7-REST-1 (GATE-WAIT-1 security review L1, the writer side): receive's own store entry for the wait, on this tip.
    const waits = storeOf(p.folder).filter((e) => e.kind === 'wait-gave-up');
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ task: 'A', sha: A().gate_check?.tip, state: 'timeout', ok: null, ran: false, writer: 'orchestrator' });
    // V2 (review P1-9): the reason names the budget the wait ran to, never "gateQueue.maxWaitMin (0 min)".
    const isLog = (f: string) => /gates-[^\\/]*-A\.log$/.test(f);
    const logs = [
      ...fs.readdirSync(scratch, { recursive: true }).map(String).filter(isLog).map((f) => path.join(scratch, f)),
      ...fs.readdirSync(p.folder).filter(isLog).map((f) => path.join(p.folder, f)),
    ].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    expect(logs).toMatch(/NOT COMPLETED/);
    expect(logs).not.toContain('maxWaitMin (0 min)');
  }, 240_000);

  // KS-S7-REST-1 (GATE-STATE-1 review L1): a time-out is neither green nor red, so it never closes an open gate-red block
  // (receiveRecord.mjs gateClosesRed), and with that block open the task merges solo.
  it('a time-out keeps an open gate-red block open and says the task merges solo', () => {
    const g = modeGate('green');
    const red = { blocks: [{ code: 'gate-red', from: '2026-12-13T00:00:00.000Z', note: 'fake red gate' }] };
    const { p, A } = setup({ ...BUDGET, gateQueue: { maxWaitMin: 0 } }, [g.command], red);
    const root = heavyQueue(p);
    fs.mkdirSync(path.join(root, 'slot-0'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'slot-0', 'holder.json'),
      JSON.stringify({ pid: process.pid, kind: 'full', project: 'other', track: 'HOLDER', started: new Date().toISOString() }),
    );
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE TIMEOUT: A's quick gates/);
    expect(A().gate_check).toMatchObject({ state: 'timeout', ok: null });
    const open = ((A() as { blocks?: Array<{ code: string; to?: string }> }).blocks ?? []).find((b) => !b.to);
    expect(open?.code).toBe('gate-red');
    expect(r.out).toMatch(/MERGE GATE DECIDES: A's quick gate .* merges solo, not in a batch \(a gate-red block is still open\)/);
    expect(r.out).not.toMatch(/BATCH GATE DECIDES/);
  }, 240_000);

  it('a run that lost its slot after a failed test (NOT COMPLETED, a FAIL line in the log) stays red: a fix round', () => {
    const fail = path.join(tmp('rcv1-fail-'), 'fail.cjs');
    fs.writeFileSync(fail, "console.log(' FAIL  lib/A.test.ts > adds two numbers'); process.exit(1);\n");
    const steal = path.join(tmp('rcv1-steal-'), 'steal.cjs');
    const { p, A } = setup({}, [`node "${fail}"`, `node "${steal}"`]);
    const root = heavyQueue(p);
    // The second command takes the run's slot over (as a waiter does with a holder that looks silent) and hangs: at its
    // next beat (1 s here through QUEUE_GATE_BEAT_MS; 30 s by default) gates.mjs sees the slot is no longer its own and ends
    // NOT COMPLETED (LH-15 lostHold).
    p.env.QUEUE_GATE_BEAT_MS = '1000';
    fs.writeFileSync(
      steal,
      [
        "const fs = require('fs'); const path = require('path');",
        `const file = path.join(${JSON.stringify(root)}, 'slot-0', 'holder.json');`,
        "fs.writeFileSync(file, JSON.stringify({ pid: process.pid, kind: 'quick', project: 'other', track: 'THIEF', started: new Date().toISOString() }));",
        'setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 90000);',
        '',
      ].join('\n'),
    );
    const r = p.run('receive', 'A');
    expect(r.out).toMatch(/NOT COMPLETED: this run lost its gate queue slot/);
    expect(r.out).not.toMatch(/GATE TIMEOUT/);
    expect(r.out).toContain('RESUME A-r1 (fix)');
    expect(A().gate_check).toMatchObject({ ok: false, exit: 3 });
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

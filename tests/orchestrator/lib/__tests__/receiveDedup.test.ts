// =============================================================
// receiveDedup.test.ts: one receive per track, and a red gate on an unchanged tip is not run again (RCV-DEDUP-1, FR-87).
//
// Why: on 12.12 (05:13-05:45) the stuck sweep started detached receives for three tracks and the orchestrator then
// started its own receives of the same ids. The second receive queued behind the first in the receive lane and, when
// the first ended RED, would have run the same 13-min quick gate again on the same red tip.
// Locks: (1) a second `receive <id>` while one for the same id is live starts no gate, exits 1 with ALREADY RECEIVING and
// prints the live run's `--wait` line (or says the live one runs in a foreground with no run to attach to);
// (2) ravenseat's own red quick run on the unchanged tip is reused: no gate runs, the same NOT DONE and fix round
// follow, one line names the reused run; `--rerun-gates` runs the gate anew; (3) the stuck sweep never offers a
// receive for an id with a live receive run (lib/stuckSweep.js detect and act).
// The code: cli/merge/receiveChecks.mjs (claimReceive, liveReceiveRun, redGateReused), lib/stuckSweep.js.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from '../../__tests__/redteam/project';

const SS = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js');

/** A quick gate that leaves one line in `ran` for every run (green or red), so a test can say whether it started. */
function countingGate(red: boolean) {
  const dir = tmp('rcvdedup-gate-');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    "require('fs').appendFileSync(require('path').join(__dirname, 'ran'), 'run\\n');\n" +
      (red ? "console.log('FAIL lib/A.test.ts > A works'); process.exit(1);\n" : "console.log('all green');\n"),
  );
  const runs = () => (fs.existsSync(path.join(dir, 'ran')) ? fs.readFileSync(path.join(dir, 'ran'), 'utf8').split('\n').filter(Boolean).length : 0);
  return { command: `node "${file}"`, runs };
}

/** A project with task A delivered on queue/A and the given quick gate. */
function setup(red: boolean) {
  const g = countingGate(red);
  const p = project({ gates: [g.command], tasks: [task('A')] });
  const scratch = p.localDelivers('A');
  // The report is written just before the task's start time is set: move it after the start, as a real delivery is.
  const later = Date.now() / 1000 + 60;
  fs.utimesSync(path.join(scratch, 'A', 'track-result.md'), later, later);
  const A = () => p.taskOf('A') as { status: string; gate_check?: Record<string, unknown> };
  return { p, g, A, scratch };
}

/**
 * Another receive of A is live: its claim file (receive's own, `<data folder>/receive-claims/<project>--A.json`) held by
 * a live process, and with `run` also its wait-mode run (`<data folder>/runs/receive-<id>.json` with a live runner pid).
 * The live pid is this test's parent process: alive for the whole test, and never the receive's own runner.
 */
function liveReceive(p: ReturnType<typeof project>, { run }: { run: boolean }) {
  const now = new Date().toISOString();
  const pid = process.ppid;
  const claims = path.join(p.folder, 'receive-claims');
  fs.mkdirSync(claims, { recursive: true });
  // The test project sets no projectName, so the config's default names the claim (lib/queueConfig.js).
  fs.writeFileSync(path.join(claims, 'theProject--A.json'), JSON.stringify({ pid, id: 'A', started: now, at: now }));
  if (!run) return null;
  const runs = path.join(p.folder, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const id = 'receive-mlive01abc';
  fs.writeFileSync(
    path.join(runs, `${id}.json`),
    JSON.stringify({ id, command: 'receive', args: ['A', '--scratchpad', 'x'], what: 'receive A', cwd: p.repo, key: 'k', startedAt: now, hardSec: 3600 }),
  );
  fs.writeFileSync(path.join(runs, `${id}.pid`), String(pid));
  return id;
}

describe('RCV-DEDUP-1 (1): a second receive of the same id attaches to the live one', () => {
  it('a live wait-mode receive of A: no gate runs, exit 1, ALREADY RECEIVING with that run\'s --wait line', () => {
    const { p, g, A } = setup(false);
    const runId = liveReceive(p, { run: true });
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(new RegExp(`ALREADY RECEIVING: A is being received by pid \\d+ since \\S+ \\(run ${runId}, started [^)]+\\)`));
    expect(r.out).toMatch(new RegExp(`Next: \\S*ravenseat\\S* receive --wait ${runId}`));
    expect(r.out).not.toMatch(/<run-id>/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('running');
  }, 240_000);

  it('a live foreground receive of A (no run): no gate runs, and the line says there is no run to attach to', () => {
    const { p, g, A } = setup(false);
    liveReceive(p, { run: false });
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).toMatch(/no wait-mode run to attach to/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('running');
  }, 240_000);
});

describe('RCV-DEDUP-1 (2): a red gate on an unchanged tip is not run again', () => {
  it('the second receive reuses the red run (same NOT DONE, one reuse line); --rerun-gates runs the gate anew', () => {
    const { p, g, A } = setup(true);
    const first = p.run('receive', 'A');
    expect(first.code, first.out).toBe(1);
    expect(first.out).toMatch(/NOT DONE: A's quick gate run/);
    // The first receive ran the gate (gates.mjs may run a red command once more on the same commit: a flaky check).
    const ran = g.runs();
    expect(ran).toBeGreaterThan(0);

    const again = p.run('receive', 'A');
    expect(g.runs(), again.out).toBe(ran);
    expect(again.code, again.out).not.toBe(0);
    expect(again.out).toMatch(/Gates RED at [0-9a-f]{12} \(exit 1\): reused ravenseat's own red run at \S+ on this commit/);
    expect(again.out).toMatch(/NOT DONE: A's quick gate run/);
    expect(again.out).toMatch(/FAIL lib\/A\.test\.ts > A works/);
    expect(A().gate_check).toMatchObject({ ok: false, ran: false, reused: true });

    const rerun = p.run('receive', 'A', '--rerun-gates');
    expect(g.runs(), rerun.out).toBeGreaterThan(ran);
    expect(rerun.out).not.toMatch(/reused ravenseat's own red run/);
  }, 240_000);

  it('a later receive with another --scratchpad still finds the red run\'s log in the task\'s saved scratchpad (GEMINI-P2-1)', () => {
    const { p, g } = setup(true);
    const first = p.run('receive', 'A');
    expect(first.code, first.out).toBe(1);
    const ran = g.runs();
    const other = tmp('rcvdedup-other-');
    const again = p.run('receive', 'A', '--scratchpad', other);
    expect(g.runs(), again.out).toBe(ran);
    expect(again.out).toMatch(/reused ravenseat's own red run at \S+ on this commit/);
    expect(again.out).toMatch(/FAIL lib\/A\.test\.ts > A works/);
  }, 240_000);
});

describe('RCV-DEDUP-1 (1b): the receive leaves its own wait-mode run out by its run id, not by its parent pid (GEMINI-P2-1)', () => {
  it('a live run whose id is this receive\'s own (RAVENSEAT_WAIT_RUN) is never named as the other receive to wait for', () => {
    const { p, g, A } = setup(false);
    // The run file's runner pid is a live process that is not this receive's parent (on Windows an extra shell or the
    // tree guard sits between the runner and the receive), so only the run id says that the run is this receive's own.
    const runId = liveReceive(p, { run: true });
    p.env.RAVENSEAT_WAIT_RUN = runId!;
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).not.toContain(runId!);
    expect(r.out).toMatch(/no wait-mode run to attach to/);
    expect(g.runs()).toBe(0);
    expect(A().status).toBe('running');
  }, 240_000);
});

describe('RCV-DEDUP-1 (3): the stuck sweep never starts a receive for an id with a live receive run', () => {
  const now = Date.parse('2026-12-12T06:00:00Z');
  const deliveries = [{ id: 'A', mtimeMs: now - 60 * 60_000, status: 'DONE', ahead: 1 }];
  const receiveOf = (findings: { state: string; task?: string; action?: { command?: string } }[]) =>
    findings.filter((f) => f.task === 'A' && f.action?.command === 'receive');

  it('no live run: one receive for A; a live receive run of A (by track or by argument): none', () => {
    expect(receiveOf(SS.detect({ now, deliveries, runs: [] }))).toHaveLength(1);
    const byTrack = [{ running: true, command: 'receive', track: 'A', args: [] }];
    const byArg = [{ running: true, command: 'receive', track: null, args: ['A', '--scratchpad', 'x'] }];
    expect(receiveOf(SS.detect({ now, deliveries, runs: byTrack }))).toEqual([]);
    expect(receiveOf(SS.detect({ now, deliveries, runs: byArg }))).toEqual([]);
    // A finished run or a run of another command does not hold the id.
    const other = [{ running: false, command: 'receive', track: 'A', args: ['A'] }, { running: true, command: 'merge', track: 'A', args: ['A'] }];
    expect(receiveOf(SS.detect({ now, deliveries, runs: other }))).toHaveLength(1);
  });

  it('a live receive of any id counts against the one receive per sweep: act starts none', () => {
    const planned = SS.plan(SS.detect({ now, deliveries, runs: [] }), { setup: SS.setupFrom({}), memory: {} });
    const started: string[][] = [];
    const deps = { startRun: (_c: string, args: string[]) => (started.push(args), { id: 'receive-x' }) };
    const live = SS.liveReceiveCount([{ running: true, command: 'receive', track: 'B', args: ['B'] }]);
    SS.act(planned, { deps, memory: {}, now, liveReceives: live });
    expect(started).toEqual([]);
    SS.act(planned, { deps, memory: {}, now, liveReceives: 0 });
    expect(started).toEqual([['A']]);
  });
});

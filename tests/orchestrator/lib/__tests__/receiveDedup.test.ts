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
// receive for an id with a live receive run (lib/stuckSweep.js detect and act): pure, in receiveDedupSweep.test.ts so it
// runs in the unit pool (TEST-LEVEL-1); this file runs receive in a test project, so it is in the E2E fork pool.
// The code: cli/merge/receiveChecks.mjs (claimReceive, liveReceiveRun, redGateReused), lib/stuckSweep.js.
// =============================================================
/* e2e-ok: runs receive in a redteam test project (RCV-DEDUP-1 (1), (1b) and (2)) */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from '../../__tests__/redteam/project';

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

/** A project with task A (with `fields` over task()'s) delivered on queue/A and the given quick gate. */
function setup(red: boolean, config: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) {
  const g = countingGate(red);
  const p = project({ gates: [g.command], tasks: [task('A', fields)], config });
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

describe('a receive whose claim folder cannot be made', () => {
  it('goes on, with one NOTE that says it has no claim', () => {
    const { p, g } = setup(false);
    const claims = path.join(p.folder, 'receive-claims');
    fs.writeFileSync(claims, ''); // a file where the folder should be
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out.match(/NOTE: A's receive claim could not be \w+ \(\w+\)/g), r.out).toEqual(["NOTE: A's receive claim could not be made (EEXIST)"]);
    expect(g.runs()).toBe(1);
  }, 240_000);
});

describe('LOG-6: a refused second receive leaves the live receive\'s review package alone', () => {
  it('with a live receive of A, a second receive is refused and rev-A is unchanged (not removed and made again)', () => {
    const { p, g, scratch } = setup(false);
    const pkg = path.join(scratch, 'rev-A');
    fs.mkdirSync(path.join(pkg, 'files'), { recursive: true });
    fs.writeFileSync(path.join(pkg, '00-package.md'), 'the live receive\'s package\n');
    liveReceive(p, { run: false });
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/ALREADY RECEIVING: A/);
    expect(g.runs()).toBe(0);
    expect(fs.readFileSync(path.join(pkg, '00-package.md'), 'utf8')).toBe('the live receive\'s package\n');
    expect(fs.readdirSync(pkg).sort()).toEqual(['00-package.md', 'files']);
  }, 240_000);

  it('a delivery from another attempt (CLW-1) is refused before the last package is replaced', () => {
    // The current attempt a2 is in the start queue (no raw queue rewrite; seedQueue drops attempts, as add does).
    const attempts = [{ id: 'a2', state: 'running', reserved_at: new Date().toISOString() }];
    const { p, g, scratch } = setup(false, {}, { attempts });
    expect((p.taskOf('A') as { attempts?: unknown }).attempts).toEqual(attempts);
    const pkg = path.join(scratch, 'rev-A');
    fs.mkdirSync(path.join(pkg, 'files'), { recursive: true });
    fs.writeFileSync(path.join(pkg, '00-package.md'), 'the last package\n');
    const r = p.run('receive', 'A', '--result', 'RESULT status=DONE branch=queue/A commits=1 attempt=a1');
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/the delivery is from another attempt \(--result names attempt a1\), not from the current attempt a2/);
    expect(g.runs()).toBe(0);
    expect(fs.readFileSync(path.join(pkg, '00-package.md'), 'utf8')).toBe('the last package\n');
  }, 240_000);
});

describe('LOG-10: --rerun-gates reuses no earlier result and defers nothing', () => {
  it('a green run on the unchanged tip is reused without the flag and run anew with it', () => {
    const { p, g, A } = setup(false);
    const first = p.run('receive', 'A');
    expect(first.code, first.out).toBe(0);
    expect(g.runs()).toBe(1);
    const again = p.run('receive', 'A');
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/not run again/);
    expect(g.runs()).toBe(1);
    // The same commit and round: the summary says the reviewers were printed before, above their start lines.
    expect(first.out).not.toContain('ALREADY PRINTED');
    expect(again.out.slice(again.out.indexOf('SUMMARY A'))).toMatch(/^ALREADY PRINTED A: .* \d+ min ago[^]*^Start these in the SAME turn/m);
    const rerun = p.run('receive', 'A', '--rerun-gates');
    expect(rerun.code, rerun.out).toBe(0);
    expect(rerun.out).toMatch(/--rerun-gates: A's quick gates run anew/);
    expect(g.runs(), rerun.out).toBe(2);
    expect(A().gate_check).toMatchObject({ ok: true });
    expect(A().gate_check?.ran).not.toBe(false);
  }, 240_000);

  it('a wide gate (receiveChecks.wideProbe says FULL) is deferred without the flag and runs with it', () => {
    const probe = path.join(tmp('rcvdedup-probe-'), 'probe.cjs');
    fs.writeFileSync(probe, "console.log('test:changed: FULL: lib/A.ts reaches a core file (0.1 s)');\n");
    const { p, g, A } = setup(false, { receiveChecks: { wideProbe: `node "${probe}"` } });
    const first = p.run('receive', 'A');
    expect(first.code, first.out).toBe(0);
    expect(first.out).toMatch(/GATE DEFERRED/);
    expect(g.runs()).toBe(0);
    const rerun = p.run('receive', 'A', '--rerun-gates');
    expect(rerun.code, rerun.out).toBe(0);
    expect(rerun.out).not.toMatch(/GATE DEFERRED/);
    expect(g.runs(), rerun.out).toBe(1);
    expect(A().gate_check).toMatchObject({ ok: true });
  }, 240_000);

  it('a rerun the time budget stops says plainly that no new result was recorded', () => {
    const dir = tmp('rcvdedup-sleep-');
    const file = path.join(dir, 'gate.cjs');
    fs.writeFileSync(file, "console.log('RUN  v3.2.4'); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 20000);\n");
    const p = project({ gates: [`node "${file}"`], tasks: [task('A')], config: { baseGate: { timeoutSec: 2 } } });
    p.localDelivers('A');
    const r = p.run('receive', 'A', '--rerun-gates');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE TIMEOUT: A's quick gates stopped/);
    expect(r.out).toMatch(/NO NEW GATE RESULT: --rerun-gates asked for a fresh run of A's quick gates, but the run stopped at its time budget/);
  }, 240_000);
});

describe('a second chat window: the commands say what the first one did', () => {
  it('fill --ids on a running task says its start line was printed before; a second, different answer shows the first and replaces it', () => {
    const { p } = setup(false, {}, { waiting_on: ['Q-1'] });
    const fill = p.run('fill', '--ids', 'A');
    expect(fill.code, fill.out).toBe(0);
    expect(fill.out).toMatch(/^ALREADY RUNNING A: its start line was printed \d+ min ago[^]*^Start these in the SAME turn/m);

    const answer = (text: string) => p.run('resolve', 'Q-1', '--answer', text);
    const answers = () => (p.taskOf('A') as { bonus: { text: string }[] }).bonus.map((b) => b.text);
    expect(answer('one').out).not.toContain('ALREADY ANSWERED');
    expect(answer('one').out).not.toContain('ALREADY ANSWERED');
    const other = answer('two');
    expect(other.code, other.out).toBe(0);
    expect(other.out).toMatch(/^ALREADY ANSWERED: Q-1 had another answer, .*: "one"\./m);
    expect(answers()).toEqual([expect.stringMatching(/^OWNER_ANSWER Q-1 \([\d-]+\): two$/)]);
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

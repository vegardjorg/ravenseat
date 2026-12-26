// =============================================================
// queueTimedOutMerge.test.ts: JAM-1, a gate run stopped only by its time budget is unverified, never a merge stop or a
// red base (owner 07.12: "one stopped task must not stop the rest").
//
// Why: on 07.12 18 of 19 quick gate runs were red only because the 900 s budget stopped them, with no failed test. Each
// such run stopped the merge (`same-tip`, then --force-red-gate on the owner's word), and a time-out after a merge froze
// the base with a fix task, so every later merge was refused. Now (lib/baseHealth.js timeoutOnly, runTimeoutOnly):
//   - merge: timed-out evidence on the track tip is no evidence, so merge runs the quick gates once itself; if that run
//     also stops only at the budget, the merge goes on with one UNVERIFIED line and a `merged-unverified` time log row;
//   - the base check before the merge and the quick gates after it record `unverified`, add no fix task, freeze nothing;
//   - a real failure in the same run (a failed test before the budget) is red as before.
//
// The scenario runs ravenseat itself against a temporary repo (__tests__/redteam/project.ts). The gate is a small script
// whose behaviour per place (the track's worktree, the main checkout) comes from a file next to it, so one test can make
// the first run green and every later run sleep past the 1 s budget.
//
// Time (TEST-TOP-SLOW-1): the file took 137-151 s, one ravenseat call at a time. Now the calls are async and the scenarios run
// at once; the track is delivered locally and gated by ravenseat's own gates run (cloud collect, 9 s per track, is not the
// subject here: redteam/rt15-hanging-gate.test.ts collects a cloud track with green gates and then merges it, also as
// unverified); and the two tests that start with "A merges unverified" read one real run of it.
// =============================================================
import { describe, it, expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { project, SCRIPTS, tmp } from './redteam/project';
import { merge } from './redteam/merge';

// 3 at once was no faster (53 s against 50 s on 22.12): the shared unverified merge plus B's merge is the longest chain.
vi.setConfig({ maxConcurrency: 2 });

type Project = ReturnType<typeof project>;
type Run = { code: number | null; out: string; ms: number };

/** A node script in the project's environment, without blocking the other scenarios. */
const node = (p: Project, args: string[], cwd = p.repo) =>
  new Promise<Run>((resolve, reject) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, args, { cwd, env: p.env, timeout: 170_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - t0 }));
  });
const ravenseat = (p: Project, ...args: string[]) => node(p, [path.join(SCRIPTS, 'queue.mjs'), ...args]);
/** redteam/merge.ts with the async run: it only hands its arguments to `run` and returns what that gives. */
const mergeAsync = (p: Project, id: string) =>
  merge({ folder: p.folder, run: ((...args: string[]) => ravenseat(p, ...args)) as never }, id) as unknown as Promise<Run>;

type Mode = 'green' | 'sleep' | 'fail-then-sleep';

/**
 * A gate command whose behaviour is read at each run from mode-track (in a worktree under .claude/worktrees) or mode-main
 * (anywhere else). sleep: past every budget here, ended by itself after 20 s at the latest (never left running).
 */
function gate() {
  const dir = tmp('jam1-gate-');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    [
      "const fs = require('fs'); const path = require('path');",
      "const where = /[\\\\/]worktrees[\\\\/]/.test(process.cwd()) ? 'track' : 'main';",
      "const mode = fs.readFileSync(path.join(__dirname, 'mode-' + where), 'utf8').trim();",
      "if (mode === 'green') { console.log('all green'); process.exit(0); }",
      "if (mode === 'fail-then-sleep') console.log(' FAIL  lib/sum.test.ts > adds two numbers');",
      "console.log('RUN  v3.2.4'); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 20000);",
      '',
    ].join('\n'),
  );
  const set = (track: Mode, main: Mode = track) => {
    fs.writeFileSync(path.join(dir, 'mode-track'), track);
    fs.writeFileSync(path.join(dir, 'mode-main'), main);
  };
  set('green');
  return { command: `node "${file}"`, set };
}

/**
 * The time budget, per phase (FLAKE-LOAD-2). The green phase (delivered) gets a wide one: a green gate ends at once,
 * so it costs no time here, but under a loaded machine node's own start-up took over 2 s and the green run stopped at the
 * budget. The phases under test then get the 1 s the messages name (the lowest a config takes: each of the up to six
 * stopped runs waits it out); only sleeping runs reach it there. Each ravenseat
 * call reads queue.config.json anew, so the change applies from the next call.
 */
const GREEN_BUDGET_SEC = 120;
const BUDGET_SEC = 1;
const CONFIG = { baseGate: { timeoutSec: GREEN_BUDGET_SEC } };
const budget = (p: ReturnType<typeof project>, sec: number) =>
  fs.writeFileSync(p.configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(p.configFile, 'utf8')), baseGate: { timeoutSec: sec } }));
/**
 * Records main green in the green phase, where the main checkout's gate is green: merge then trusts that health and
 * runs no base check of its own before the merge. That check would run the green gate under the short budget, and under
 * load a slow node start-up there reads as a time-out (BASE UNVERIFIED) that the scenario never meant.
 */
const baseGreen = async (p: Project) => {
  await ravenseat(p, 'base', '--recheck');
  expect(health(p).current).toMatchObject({ status: 'green', tip: p.g(['rev-parse', 'main']) });
};

const worktree = (p: Project, id: string) => path.join(p.repo, '.claude', 'worktrees', `agent-${id}`);

/** ravenseat's own gates run on the track's worktree, as receive runs it: trusted evidence for the tip. */
const gatesOnTrack = (p: Project, id: string, sec = BUDGET_SEC) => {
  const wt = worktree(p, id);
  return node(p, [path.join(SCRIPTS, 'gates.mjs'), '--quick', '--evidence', '--cwd', wt, '--track', id, '--timeout-sec', String(sec)], wt);
};

/** The tracks as receive leaves them: committed in their worktrees, in review, with green evidence on each tip. */
async function delivered(p: Project, ...ids: string[]) {
  for (const id of ids) p.localDelivers(id);
  const file = path.join(p.folder, 'queue.json');
  const q = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: { id: string; status: string }[] };
  for (const t of q.tasks) if (ids.includes(t.id)) t.status = 'review';
  fs.writeFileSync(file, JSON.stringify(q));
  // One at a time: two evidence runs at once in one project each read the whole process table (3 s on Windows).
  for (const id of ids) {
    const r = await gatesOnTrack(p, id, GREEN_BUDGET_SEC);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/Evidence for [0-9a-f]{12}: [\s\S]*ALL GREEN/);
  }
}

const rows = (p: ReturnType<typeof project>) =>
  fs
    .readFileSync(p.env.QUEUE_TIME_LOG as string, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const health = (p: ReturnType<typeof project>) =>
  JSON.parse(fs.readFileSync(path.join(p.folder, 'base-health.json'), 'utf8')) as { current: Record<string, unknown> };

const tasks = (p: ReturnType<typeof project>) =>
  JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).tasks as { id: string; status: string }[];

/**
 * A and B delivered with green gates, then every gate sleeps and A merges unverified: the start of two of the tests, run
 * once. What the first test reads is taken here, before the other one merges B.
 */
async function mergeUnverified() {
  const g = gate();
  const p = project({ gates: [g.command], config: CONFIG });
  await delivered(p, 'A', 'B');
  budget(p, BUDGET_SEC);
  // The newest evidence on the tip: stopped by the budget, no failed test (red on main before JAM-1: STOP same-tip).
  g.set('sleep');
  const own = await gatesOnTrack(p, 'A');
  const m = await mergeAsync(p, 'A');
  const after = { statusA: p.taskOf('A')?.status, rows: rows(p), tasks: tasks(p), health: health(p), main: p.g(['rev-parse', 'main']) };
  return { p, own, m, after, show: await ravenseat(p, 'show') };
}
let unverifiedRun: ReturnType<typeof mergeUnverified> | null = null;
const unverifiedMerge = () => (unverifiedRun ??= mergeUnverified());

describe.concurrent('JAM-1: a gate run stopped only by its time budget is unverified', () => {
  it('timed-out evidence is no stop: merge runs the gates, a second time-out merges unverified, the base is unverified, nothing asks', async () => {
    const { own, m, after, show } = await unverifiedMerge();
    expect(own.code).not.toBe(0);

    expect(m.out).not.toMatch(/STOP:/);
    expect(m.out).toMatch(/stopped by the time budget .* so merge runs them once now/);
    expect(m.out).toMatch(
      /UNVERIFIED: A merged at [0-9a-f]{12}; the quick gate stopped at the time budget \(1 s\) with no failed test\. The next full run or CI decides\./,
    );
    expect(m.out).toMatch(/BASE UNVERIFIED: main at [0-9a-f]{12}/);
    expect(m.code, m.out).toBe(0);
    // The gates gave no verdict (the tip run and the run after the merge): the closing line never says Verified.
    expect(m.out).not.toContain('Verified: your checks passed');
    expect(m.out).toMatch(/NOT VERIFIED: the quick gates gave no verdict: they stopped at the time budget \(1 s\)/);
    expect(m.ms, 'three runs of a 1 s budget, not a hang').toBeLessThan(90_000);
    expect(after.statusA).toBe('done');
    // One merged-unverified row (track, tip, budget); no override row and no base fix task.
    const unverifiedRows = after.rows.filter((r) => r.event === 'merged-unverified');
    expect(unverifiedRows).toHaveLength(1);
    expect(unverifiedRows[0]).toMatchObject({ track: 'A' });
    expect(String(unverifiedRows[0].remark)).toMatch(/^tip [0-9a-f]{12}, merge [0-9a-f]{12}, budget 1 s$/);
    expect(after.rows.some((r) => /overridden/.test(String(r.event)))).toBe(false);
    expect(after.tasks.some((t) => /BASE/.test(t.id))).toBe(false);
    const h = after.health;
    expect(h.current).toMatchObject({ status: 'unverified', timed_out: true });
    expect(h.current.tip).toBe(after.main);
    // show names it, and the next merge is not refused or rechecked on that tip.
    expect(show.out).toMatch(/BASE main: unverified at [0-9a-f]{12} \(time budget\)/);
  }, 180_000);

  it('a real failure in the same run stays red: a failed test before the budget stops the merge as before', async () => {
    const g = gate();
    const p = project({ gates: [g.command], config: CONFIG });
    await delivered(p, 'A');
    await baseGreen(p);
    // 4 s, where this test had 2 s when it ran alone: the gate has to start node and print its FAIL line before the
    // budget, and node's start alone has taken over 2 s on a loaded machine (FLAKE-LOAD-2). Too short a budget would turn
    // this red run into a plain time-out. No message asserted here names the number.
    budget(p, 4);
    g.set('fail-then-sleep', 'green');
    expect((await gatesOnTrack(p, 'A', 4)).code).not.toBe(0);

    const m = await mergeAsync(p, 'A');
    expect(m.code).not.toBe(0);
    expect(m.out).toMatch(/a failed test showed before the budget stopped the run/);
    expect(m.out).toMatch(/STOP: A is not merged\. The quick gates were red on this exact commit/);
    expect(m.out).not.toMatch(/UNVERIFIED/);
    expect(p.taskOf('A')?.status).toBe('review');
    expect(rows(p).some((r) => r.event === 'merged-unverified')).toBe(false);
  }, 180_000);

  it('M1: unverified is no lasting way past the gate: a stop on the previous tip and again on the new one is red', async () => {
    const g = gate();
    const p = project({ gates: [g.command], config: CONFIG });
    await delivered(p, 'A');
    await baseGreen(p);
    budget(p, BUDGET_SEC);
    g.set('sleep', 'green');
    // The previous tip stopped at the budget (ravenseat's own run, trusted evidence for track A).
    expect((await gatesOnTrack(p, 'A')).code).not.toBe(0);
    // A fix round adds a commit: a new tip with no evidence, so merge runs the gates, and they stop again.
    p.g(['commit', '-q', '--allow-empty', '-m', 'fix round'], worktree(p, 'A'));

    const m = await mergeAsync(p, 'A');
    expect(m.out).toMatch(/stopped at the time budget on `.*` again \(the previous tip [0-9a-f]{12} stopped on it too\): red, not unverified/);
    expect(m.out).toMatch(/STOP: A is not merged\. The quick gates were red on this exact commit/);
    expect(m.out).not.toMatch(/UNVERIFIED: A merged/);
    expect(m.code).not.toBe(0);
    expect(p.taskOf('A')?.status).toBe('review');
    expect(rows(p).some((r) => r.event === 'merged-unverified')).toBe(false);
  }, 180_000);

  it('M1: a base left unverified by one merge is red when the next merge stops at the budget on the same command', async () => {
    // A as in the first test: its newest evidence stopped at the budget, so it merges unverified and the base too.
    const { p, own, m: a, after } = await unverifiedMerge();
    expect(own.code).not.toBe(0);
    expect(a.out).toMatch(/BASE UNVERIFIED: main at [0-9a-f]{12}/);
    expect(after.health.current).toMatchObject({ status: 'unverified', unverified_by: 'A' });

    // B: its own gates were green at delivery; after its merge the base stops at the budget again on the same command.
    const b = await mergeAsync(p, 'B');
    expect(b.out).toMatch(/twice in a row.*: red, not unverified/);
    expect(b.out).not.toMatch(/BASE UNVERIFIED/);
    expect(health(p).current).toMatchObject({ status: 'red' });
    expect(tasks(p).some((t) => /BASE/.test(t.id))).toBe(true);
  }, 240_000);
});

// =============================================================
// pulseHungFlow.test.ts: SLOT-FREE-2 A4 on the pulse path (the pulseCheck.mjs wiring W1/W2 and its review follow-ups).
//
// Why: lib/logic/guards.js lists a receive or merge run past its budget (hungRuns) and openHungBlocks opens an `other`
// block for it, but nothing called them from the pulse, so a hung run was neither named nor set aside there.
//
// Locks: (1) a hung run gives a HUNG line in `ravenseat pulse-check` and an open block "hung run <run> (...)" on its
// task; the line names only known task ids, never a flag value (`--max 3`); (2) a failed busy reading (an unreadable
// run file) never closes that block; (3) once the run no longer hangs and the reading is clean, the next pulse closes the
// block, even though no run hangs any more; (4) TOKEN-5: `pulse-check --agent` exits 0 on ACTION (status in the first
// line), 13 without --agent, 2 on a bad use.
// Runs ravenseat.mjs against a temporary queue and repo. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';
import { project as configProject, registerTempCleanup, SCRIPTS } from './helpers/queueAttemptProject';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Task = Record<string, unknown> & { id: string; status: string };

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'review',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 60,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: OLD_ISO,
  branch: `queue/${id}`,
  started: OLD_ISO,
  migr_block: null,
  review_items: [],
  ...extra,
});

function project(tasks: Task[], config: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-hung-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  // seedQueue validates each task as `add` would and writes the queue file the way the CLI does (SEED-QUEUE-2).
  const { file: queueFile } = seedQueue(folder, { tasks, projects: {}, now: OLD_ISO, extra: { limits: {}, next_migr: 3600 } });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', ...config }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const queue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  const runs = path.join(folder, 'runs');
  fs.mkdirSync(runs);
  return { folder, runs, run, queue, env };
}

/**
 * A live wait-mode run (this test process's pid) started 5 s ago with a 1 s hard cap: past its budget (a hang), long
 * before waitMode's lost margin.
 */
function hungRun(runs: string, id: string, command: string, args: string[]) {
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify({ id, command, args, startedAt, hardSec: 1 }));
  fs.writeFileSync(path.join(runs, `${id}.pid`), String(process.pid));
}

const blocksOf = (q: { tasks: Task[] }, id: string) => (q.tasks.find((t) => t.id === id)?.blocks ?? []) as { code: string; note?: string; to?: string }[];

describe('SLOT-FREE-2 A4 on the pulse path', () => {
  it('a hung run is named HUNG and blocked; a failed busy reading keeps the block; a clean one closes it', () => {
    const p = project([task('R-1')]);
    hungRun(p.runs, 'merge-hang1', 'merge', ['--batch', '--max', '3', 'R-1']);

    const first = p.run('pulse-check');
    expect(first.err).not.toMatch(/TypeError|ReferenceError/);
    expect(first.out).toMatch(/^HUNG R-1: merge run merge-hang1 has run \d+ min, past its budget of \d+ min; set aside/m);
    expect(first.out).not.toMatch(/HUNG 3/);
    const opened = blocksOf(p.queue(), 'R-1');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ code: 'other', note: 'hung run merge-hang1 (merge, 0 min, budget 0 min)' });
    expect(opened[0].to).toBeUndefined();

    // The run is gone, but a run file cannot be read: the reading failed, so the block stays open.
    fs.rmSync(path.join(p.runs, 'merge-hang1.json'));
    fs.rmSync(path.join(p.runs, 'merge-hang1.pid'));
    fs.writeFileSync(path.join(p.runs, 'receive-bad1.json'), '{');
    const second = p.run('pulse-check');
    expect(second.out).not.toMatch(/^HUNG /m);
    expect(blocksOf(p.queue(), 'R-1')[0].to).toBeUndefined();

    // A clean reading with no hung run: the pulse closes its own block.
    fs.rmSync(path.join(p.runs, 'receive-bad1.json'));
    p.run('pulse-check');
    expect(blocksOf(p.queue(), 'R-1')[0].to).toEqual(expect.any(String));
  });

  it('TOKEN-5: --agent exits 0 on ACTION with the status first; without it 13; a bad use is 2', () => {
    const p = project([task('R-1')]);
    hungRun(p.runs, 'merge-hang4', 'merge', ['R-1']);
    const agent = p.run('pulse-check', '--agent');
    expect(agent.out).toMatch(/^ACTION: \d+\n/);
    expect(agent.code).toBe(0);
    expect(p.run('pulse-check').code).toBe(13);
    const bad = p.run('pulse-check', '--agent', '--no-such-flag');
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/unknown flag --no-such-flag/);
  });

  it('hotfix 13.12 P1-8b (red first): a held task is never named HUNG and never blocked; its run is no "HUNG -" line', () => {
    const p = project([task('R-1'), task('R-2')]);
    expect(p.run('pulse-check', '--hold', 'R-1', '--reason', 'the owner looks').code).toBe(0);
    hungRun(p.runs, 'merge-hang2', 'merge', ['R-1']);
    const only = p.run('pulse-check');
    expect(only.out).not.toMatch(/^HUNG /m);
    expect(blocksOf(p.queue(), 'R-1')).toEqual([]);

    // A batch of a held and a free task: only the free one is named and blocked.
    fs.rmSync(path.join(p.runs, 'merge-hang2.json'));
    hungRun(p.runs, 'merge-hang3', 'merge', ['--batch', 'R-1', 'R-2']);
    const both = p.run('pulse-check');
    expect(both.out).toMatch(/^HUNG R-2: merge run merge-hang3 /m);
    expect(both.out).not.toMatch(/HUNG [^:]*R-1/);
    expect(blocksOf(p.queue(), 'R-1')).toEqual([]);
    expect(blocksOf(p.queue(), 'R-2')).toHaveLength(1);
  });
});

// PULSE-IDLE-1 (owner 15.12): the queue stood idle for hours with free slots and 0 startable, because a task merged
// PARTIAL sat in review with no agent and kept the file every waiting task needed; pulse-check said SILENT every tick.
// The pure rule is lib/pulseJammed.js (unit file lib/__tests__/pulseJammed.test.ts); this is its one smoke on the CLI.
describe('PULSE-IDLE-1: pulse-check names a review task with no agent that jams the queue', () => {
  const merged = new Date(Date.now() - 2 * 3600_000).toISOString();
  // Merged in part, nothing runs, one review item still open (so PARTIAL-RELEASE-1 does not release its claim).
  const holder = (extra: Partial<Task> = {}) =>
    task('CUT-B', {
      owned_files: ['lib/shared.ts'],
      delivered: OLD_ISO,
      delivered_partial: true,
      merge_commit: 'abc1234',
      t_merge: merged,
      attempts: [{ id: 'a1', state: 'ended', round: 1, reserved: OLD_ISO, started: OLD_ISO, ended: OLD_ISO }],
      review_items: [{ id: 'r1', status: 'open', text: 'the rest of the cut' }],
      ...extra,
    });
  const waiter = (id: string, files: string[]) => task(id, { status: 'waiting', owned_files: files, branch: undefined, started: undefined });
  const waiters = () => [waiter('W-1', ['lib/shared.ts']), waiter('W-2', ['lib/shared.ts', 'lib/w2.ts'])];

  // A jam needs a hard lock: under the soft default (LOCK-SOFT-2) an ordinary file like lib/shared.ts blocks nobody, so
  // there is nothing to jam. The hard mode keeps this smoke on the blocking path.
  const HARD = { locks: { mode: 'hard' } };

  it('JAMMED with the resume command and exit 13; parked, no JAMMED', () => {
    const r = project([holder(), ...waiters()], HARD).run('pulse-check');
    expect(r.err).not.toMatch(/TypeError|ReferenceError/);
    expect(r.out).toMatch(/^ACTION: \d+\n/);
    expect(r.out).toMatch(
      /^JAMMED CUT-B: in review with no agent, holds 1 file\(s\) that block 2 waiting task\(s\) \(W-1, W-2\)\. Next: ravenseat resume CUT-B --reason context/m,
    );
    expect(r.out).not.toMatch(/^IDLE CUT-B/m);
    expect(r.code).toBe(13);

    const parked = project([holder({ parked: { by: 'owner', at: OLD_ISO, reason: 'owner later' } }), ...waiters()], HARD);
    expect(parked.run('pulse-check').out).not.toMatch(/JAMMED/);
  });
});

// E2E-DEFERRED-1 (KS-S23 rest): TOKEN-5's said-once filter on the real pulse path (pulseCheck.mjs PS.apply wiring; the
// pure rule is lib/pulseSaid.js, unit file lib/__tests__/pulseSaid.test.ts). Fails when the pulse no longer passes its
// items through PS.apply.
describe('E2E-DEFERRED-1: pulse-check says an unchanged CONFLICTS line once (PS.apply wiring)', () => {
  const lines = (out: string) => out.split(/\r?\n/);
  const conflicts = (out: string) => lines(out).filter((l) => l.startsWith('CONFLICTS:'));
  const unchanged = (out: string) => lines(out).filter((l) => l.startsWith('Unchanged:'));

  it('run twice: the second run leaves the line out and shows one Unchanged line; --full shows it again', () => {
    const p = project([task('A'), task('B')]);
    // Both track branches change the same line of README.md: a predicted conflict between A and B.
    const repo = path.join(p.folder, 'repo');
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
    for (const id of ['A', 'B']) {
      g(['checkout', '-q', '-b', `queue/${id}`, 'main']);
      fs.writeFileSync(path.join(repo, 'README.md'), `from ${id}\n`);
      g(['commit', '-q', '-am', `feat: ${id}`]);
    }
    g(['checkout', '-q', 'main']);

    const first = p.run('pulse-check').out;
    expect(conflicts(first), first).toHaveLength(1);
    expect(unchanged(first), first).toEqual([]);

    const second = p.run('pulse-check').out;
    expect(conflicts(second), second).toEqual([]);
    expect(unchanged(second), second).toHaveLength(1);
    expect(unchanged(second)[0]).toMatch(/^Unchanged: 1 conflict, 0 inspections /);

    const full = p.run('pulse-check', '--full').out;
    expect(conflicts(full), full).toHaveLength(1);
    expect(unchanged(full), full).toEqual([]);
  });
});

// CI-PROOF-CADENCE-1: the two call sites of lib/pushCheck.js. The rules: lib/__tests__/proofCadence.test.ts.
describe('CI-PROOF-CADENCE-1: push-check and the pulse print the proof note', () => {
  registerTempCleanup();

  it('one PROOF NOTE above the threshold, also in push-check --json, and the exit codes are as without it', () => {
    const setup = (proofNoteCommits: number) => {
      const p = configProject([], { gates: { full: ['node --version'] }, push: { proofNoteCommits, controlsWarning: false } });
      p.g(['update-ref', 'refs/remotes/origin/main', 'main']);
      for (const n of [1, 2, 3]) p.g(['commit', '-q', '--allow-empty', '-m', `work ${n}`]);
      const pushCheck = (...args: string[]) => {
        const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'push-check.mjs'), ...args], { encoding: 'utf8', env: p.env, cwd: p.folder });
        return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
      };
      return { ...p, pushCheck };
    };
    const notes = (text: string) => text.split(/\r?\n/).filter((l) => l.startsWith('PROOF NOTE: '));

    const on = setup(2);
    const off = setup(0);
    const check = on.pushCheck();
    expect(notes(check.out), check.error).toEqual([expect.stringContaining('PROOF NOTE: 3 unpushed commits on main')]);
    expect(JSON.parse(on.pushCheck('--json').out).batch.proof_note).toMatchObject({ count: 3, base: null, max: 2 });
    const pulse = on.run(['pulse-check', '--include-owner']);
    expect(notes(pulse.out), pulse.error).toEqual([expect.stringContaining('PROOF NOTE: 3 unpushed commits on main')]);

    const checkOff = off.pushCheck();
    const pulseOff = off.run(['pulse-check', '--include-owner']);
    expect([...notes(checkOff.out), ...notes(pulseOff.out)]).toEqual([]);
    expect([check.code, pulse.code]).toEqual([checkOff.code, pulseOff.code]);
  }, 120_000);
});

// EX-S23 (AUDIT-1812D-FLOW-1 part d): waiting QA alone never makes a quiet pulse longer.
describe('the QA line in the pulse', () => {
  registerTempCleanup();

  it('a quiet pulse with QA waiting prints SILENT alone; --include-owner shows the QA line', () => {
    const waiting = { ...task('A', { status: 'done', done: OLD_ISO }), qa_status: 'waiting', evidence: { type: 'test', ref: ['a.test.ts'] } };
    const p = configProject([waiting] as never, { qa: { autoCommand: 'node {refs}' }, push: { controlsWarning: false } });
    const quiet = p.run(['pulse-check']);
    expect(quiet.code, quiet.error).toBe(0);
    expect(quiet.out.trim().split(/\r?\n/)).toEqual(['SILENT']);
    expect(p.run(['pulse-check', '--include-owner']).out).toMatch(/^1 QA entry can be checked automatically: /m);
  }, 120_000);
});

// PULSE-SELF-1: the orchestrator pulse does the full stuck sweep itself. The rules (a failed or slow sweep, the lock, the
// board's line) are unit tested in lib/__tests__/stuckPiggyback.test.ts and queueBoardStuckSweep.test.ts.
describe('PULSE-SELF-1: the orchestrator pulse does the full sweep itself', { timeout: 120_000 }, () => {
  const HOUR = 3_600_000;
  /** W waits on C, a cancelled task that was merged into R; the last full sweep is 5 h old. */
  function setup() {
    const p = project(
      [task('C', { status: 'cancelled' }), task('R', { status: 'proposed', merged_from: ['C'] }), task('W', { status: 'waiting', depends_on: ['C'] })],
      { gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off' },
    );
    const memoryFile = path.join(p.folder, 'stuck-sweep.json');
    fs.writeFileSync(memoryFile, JSON.stringify({ heartbeat: new Date(Date.now() - 5 * HOUR).toISOString() }));
    const env = { ...p.env, QUEUE_WAIT: 'off', QUEUE_LOAD: 'free=80,cpu=5', QUEUE_STUCK_PIGGYBACK: '' };
    const run = (...args: string[]) =>
      new Promise<{ code: number | string; out: string }>((resolve) => {
        execFile(process.execPath, [RAVENSEAT, ...args], { cwd: p.folder, env, timeout: 90_000, encoding: 'utf8', windowsHide: true }, (e, stdout, stderr) =>
          resolve({ code: e ? (e.code ?? 'killed') : 0, out: `${stdout}\n${stderr}` }));
      });
    return { ...p, run, memory: () => JSON.parse(fs.readFileSync(memoryFile, 'utf8')) };
  }

  // e2e-ok: only two real processes at once show that the lock lets each fix run once
  it('criterion 2: two orchestrator pulses at once update the heartbeat and do the safe fix once', async () => {
    const p = setup();
    const both = await Promise.all([p.run('orchestrator', 'pulse', '--session', 'one'), p.run('orchestrator', 'pulse', '--session', 'one')]);
    const out = both.map((r) => r.out).join('\n');
    expect(both.map((r) => r.code), out).toEqual([0, 0]);
    expect(out).not.toMatch(/PULSE STOPPED/);
    expect(out.match(/FIXED cancelledDep W/g), out).toHaveLength(1);
    expect(Date.now() - Date.parse(p.memory().heartbeat)).toBeLessThan(HOUR);
    expect(p.queue().tasks.find((t: Task) => t.id === 'W').depends_on).toEqual(['R']);
    const rows = fs.readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"stuck-fixed"'));
    expect(rows).toHaveLength(1);
  });
});

describe('FLOW-SHOW-1: what the owner sees of a push and of staged files (the rules are in lib/__tests__/flowShow.test.ts)', { timeout: 120_000 }, () => {
  registerTempCleanup();

  // e2e-ok: the printed list beside an unchanged verdict and exit code is what the real command shows on a real git range
  it('push-check names the merged and the open tasks of a feature, and its verdict and exit code are the same without the list', () => {
    const done = (feature?: string) => ({ status: 'done', done: OLD_ISO, project: 'app', ...(feature ? { feature } : {}) });
    const p = configProject(
      [task('A-1', done('board')), task('A-2', done('board')), task('A-3', { status: 'waiting', project: 'app', feature: 'board' }), task('P-1', done())] as never,
      { push: { mode: 'threshold', minTasks: 0, controlsWarning: false } },
    );
    p.g(['update-ref', 'refs/remotes/origin/main', 'main']);
    for (const id of ['A-1', 'P-1', 'OLD-1', 'GONE-1', 'A-2']) p.g(['commit', '-q', '--allow-empty', '-m', `work ${id}`, '-m', `Queue-Task: ${id}`]);
    p.g(['commit', '-q', '--allow-empty', '-m', 'from outside the queue']);
    fs.writeFileSync(path.join(p.folder, 'queue-archive.json'), JSON.stringify({ version: 1, tasks: [task('OLD-1', { ...done('login'), archived_at: OLD_ISO })] }));
    const check = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'push-check.mjs'), ...args], { encoding: 'utf8', env: p.env, cwd: p.folder, windowsHide: true });
      return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
    };
    const text = check();
    expect(text.out, text.err).toContain(
      ['Merged tasks by feature:', '  board: 2 task(s): A-1, A-2', '    still open: A-3', '  app: 1 task(s): P-1', '  login: 1 task(s): OLD-1', '  other: 1 task(s): GONE-1', ''].join('\n'),
    );
    const { groups, ...rest } = JSON.parse(check('--json').out).batch;
    expect(groups).toHaveLength(4);
    expect(groups[0]).toEqual({ group: 'board', tasks: ['A-1', 'A-2'], open: ['A-3'] });

    // FLOW-SHIP-1: --feature puts its answer on top, and the rest, the verdict and the exit code are the ordinary ones.
    const ages = (s: string) => s.replace(/oldest .*? old/g, 'oldest X old');
    const asked = check('--feature', 'Board');
    expect(asked.out, asked.err).toMatch(
      /^Feature board: not done, 1 of 3 task\(s\) still open: A-3 \(waiting\)\.\n {2}In this push: A-1, A-2\n {2}Goes along: app 1 task\(s\), login 1 task\(s\), other 1 task\(s\), 1 commit\(s\) not from the queue\..*\n\n/,
    );
    expect(ages(asked.out.slice(asked.out.indexOf('\n\n') + 2))).toBe(ages(text.out));
    expect(asked.code).toBe(text.code);
    const { feature, ...json } = JSON.parse(check('--feature', 'board', '--json').out);
    expect(feature).toMatchObject({ name: 'board', done: false, in_push: ['A-1', 'A-2'] });
    expect(json).toEqual(JSON.parse(check('--json').out));
    const wrong = check('--feature', 'bord');
    expect([wrong.code, wrong.out]).toEqual([1, '']);
    expect(wrong.err).toMatch(/no task has the feature "bord"\. The features: app, board, login\./);
    expect(check('--feature').code).toBe(1);

    // queue.json cannot be read: everything as before, only without the list.
    fs.writeFileSync(path.join(p.folder, 'queue.json'), '{');
    const bare = check();
    const verdict = (out: string) => out.split('\n').filter((l) => /^(Batch|Verdict): /.test(l));
    expect(bare.out).not.toContain('Merged tasks by feature');
    expect(verdict(text.out)).toHaveLength(2);
    expect(verdict(bare.out)).toEqual(verdict(text.out));
    expect([text.code, bare.code]).toEqual([2, 2]);
    expect(JSON.parse(check('--json').out).batch).toEqual(rest);
    const blind = check('--feature', 'board');
    expect(blind.out).toMatch(/^Feature board: not known, the queue could not be read\.\n/);
    expect([blind.code, verdict(blind.out)]).toEqual([bare.code, verdict(bare.out)]);
  });

  // e2e-ok: two real pulses share the memory file, and the pulse's other lines must not drop this key from it
  it('the pulse names staged files once, and not while no task waits to merge', () => {
    const said = (out: string) => out.split(/\r?\n/).filter((l) => l.startsWith('STAGED FILES: '));
    const p = configProject([task('R-1', { delivered: OLD_ISO })] as never, { push: { controlsWarning: false } });
    fs.writeFileSync(path.join(p.folder, 'repo', 'mine.txt'), 'mine\n');
    p.g(['add', '--', 'mine.txt']);
    const none = p.run(['pulse-check']);
    expect(said(none.out), none.error).toEqual([]);
    p.g(['update-ref', 'refs/heads/queue/R-1', p.g(['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'work'])]);
    const first = p.run(['pulse-check']);
    expect(said(first.out), first.error).toEqual([expect.stringMatching(/^STAGED FILES: mine\.txt .*\(R-1\)/)]);
    const second = p.run(['pulse-check']);
    expect(said(second.out)).toEqual([]);
    expect([first.code, second.code]).toEqual([none.code, none.code]);
  });
});

describe('PROJECTS-GLANCE-1: two projects on one machine (the rules are in lib/__tests__/projectsGlance.test.ts)', () => {
  registerTempCleanup();
  it('pulse-check writes one summary, and projects --others in the other project shows it', () => {
    const a = configProject([task('A', { title: 'SECRET TITLE', status: 'waiting', waiting_on: ['A.q1'] })] as never);
    const b = configProject([task('B', { status: 'waiting' })] as never);
    const machine = path.join(a.folder, 'machine');
    const run = (p: { folder: string; env: NodeJS.ProcessEnv }, args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { encoding: 'utf8', cwd: p.folder, env: { ...p.env, QUEUE_GATE_QUEUE_DIR: machine }, windowsHide: true });
      return { code: r.status, out: r.stdout, error: r.stderr };
    };
    run(a, ['pulse-check']);
    const files = fs.readdirSync(path.join(machine, 'projects'));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(machine, 'projects', files[0]), 'utf8')).not.toContain('SECRET');

    const list = run(b, ['projects', '--others']);
    expect(list.error).toBe('');
    expect(list.out).toContain(`${path.basename(a.folder)} · 1 waiting`);
    expect(list.out).toContain(`  ${a.folder} · ravenseat board open`);
    expect(run(a, ['projects', '--others']).out).toMatch(/^No other project/);
    // The command without the flag is as it was.
    expect(run(b, ['projects']).out).toContain('The register is empty');

    // A machine folder that cannot be written: the pulse goes on as before and says nothing of it.
    fs.rmSync(path.join(machine, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(machine, 'projects'), 'in the way');
    const pulse = run(a, ['pulse-check']);
    expect(pulse.code).not.toBe(1);
    expect(`${pulse.out}${pulse.error}`).not.toMatch(/projects|EEXIST|ENOTDIR/);
  }, 120_000);
});

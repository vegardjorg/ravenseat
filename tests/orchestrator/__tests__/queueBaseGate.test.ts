// =============================================================
// queueBaseGate.test.ts: the base gate (lib/baseHealth.js, cli/baseHealth.mjs) through `queue.mjs merge`.
//
// Locks: (1) a green merge records green for the new base tip (the first merge checks the base first, since nothing is
// recorded); (2) two tracks that are each green but break the base together (a semantic conflict, no textual one): the
// second merge records red, adds the base fix task (value 10, fixes the merged task, the base gate as its done command,
// the tail in a report file), and the next merge of another track is refused (exit 9) while the fix task itself is
// allowed and makes it green again; (3) a commit by hand moves the tip: the next merge checks first, a red check adds a
// fix task without a cause, --force-red-base goes on, is logged and reuses the open fix task; (4) the skip rule: a
// track that already contains the base and whose own gate ran green on its tip is recorded green without the gates
// step; (5) other base gate commands run as their own step, and a red one lets done go on but exits 9; (6) the feature
// off: no state file, no refusal, no fix task; (7) the flaky check: a red base gate reruns only the failed commands once
// on the same sha; green on the rerun records green with `flaky`, a finding and a flakyGate row (no freeze), red twice
// freezes as before, and baseGate.flakyRerun false freezes at once; (8) the base gate runs scrubbed; (9) the skip rule and
// the flaky check read only trusted rows: a later tampered run, a legacy entry and another gate setup never skip; (10) a
// run that changed the git hooks or config is never called flaky, and a base gate that does it is red.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT), with an injected merge runner
// (QUEUE_MERGE_RUNNING) that merges with plain git (merge-track.mjs refuses a test identity) and runs the other steps
// (the real gates.mjs, the real `set done`) as ravenseat merge would. Never the main repo or the real queue. The gate is a tiny
// `node check.js` that loads every file in lib/ (cmd.exe and POSIX shells read it the same).
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { copyRepo } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[] };

/**
 * One turn of the event loop, inside a test that blocks for a long time with spawnSync: past 60 s without one, vitest's own
 * progress call times out and the run ends with exit 1 (__tests__/yieldBetweenTests.setup.mjs has the why).
 */
const step = () => new Promise((resolve) => setImmediate(resolve));
const loopTurn = () => step().then(step);

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const GATES = path.join(ROOT, 'scripts', 'orchestrator', 'gates.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
// Loads every module in lib/: red when one throws on load (a call to a function another track renamed).
const CHECK_JS =
  "const fs = require('fs'); const path = require('path');\n" +
  "for (const f of fs.readdirSync('lib').sort()) require(path.resolve('lib', f));\n" +
  "console.log('check ok');\n";
const CHECK = 'node check.js';
// Red and green in turn (a marker file outside the repo, FLAKY_FILE): a flaky gate command.
const FLAKY_JS =
  "const fs = require('fs'); const f = process.env.FLAKY_FILE;\n" +
  'if (!f) process.exit(0);\n' +
  "if (fs.existsSync(f)) { fs.rmSync(f); console.log('flaky green'); process.exit(0); }\n" +
  "fs.writeFileSync(f, '1'); console.log('flaky red'); process.exit(1);\n";
const FLAKY = 'node flaky.js';

/**
 * spawnSync's result shape, without blocking the worker (TEST-HEAVY-1): the tests below each build their own temporary
 * project and run concurrently (describe.concurrent), so their queue.mjs and gates.mjs children run side by side.
 */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    // hermetic-env: options.env is the project's own env (project().env), passed in by every caller
    const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => resolve({ status: null, stdout, stderr: stderr + String(e) }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

// The tests wait on child processes, not on this worker's CPU: more of them at once than vitest's default 5. Read when
// the run starts, after this file is collected; reset by vitest after the file. LOAD-3 (owner 11.12): 6, not 32. Each
// test spawns a tree of queue.mjs, gates.mjs and their children; 32 at once in two or three such files reached about
// 575 node processes and 1 GB free (runs 11.12 22:07 and 23:00). BASEGATE-RED-1 (owner 17.12): 3, not 6, for the RAM.
vi.setConfig({ maxConcurrency: 3 });

const temporary: string[] = [];
afterAll(() => {
  // On Windows the timed-out gate can leave its node grandchild alive a few seconds,
  // holding the temp folder; a left-over temp folder is not a test failure.
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** A temporary project: repo on develop with lib/a.js and check.js, a queue, a config and the merge runner. */
function project(config: Record<string, unknown>, queueExtra: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-basegate-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepo(repo, {
    branch: 'develop',
    files: { 'check.js': CHECK_JS, 'lib/a.js': "exports.name = () => 'a';\n" },
    message: 'start',
  });
  const tasks: Task[] = [];
  const writeQueue = () =>
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], ...queueExtra, tasks }),
    );
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  // gateEvidence.mode off: these tasks never go through receive, and the tests lock the base gate around the merge as it
  // was. Under own (the default, owner decision B2) merge runs the quick gates on the track tip first when it has no
  // evidence; that and its order against the base gate are in __tests__/gateEvidenceFlow.test.ts.
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, ...config }));
  // The merge runner: a real merge with plain git, every other step as ravenseat merge would run it; the steps are logged.
  const runner = path.join(folder, 'runner.mjs');
  const steps = path.join(folder, 'steps.log');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      `const ID = ${JSON.stringify(ID)};`,
      'export default ({ step, cmd, args }) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, step + '\\n');`,
      "  const repo = process.env.QUEUE_GIT;",
      "  const r = step === 'merge'",
      "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
      "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      // MRG-R1: TEST_REUSE=same|other makes the merge step print the merge script's reuse line for the tip or a foreign sha.
      "  const reuse = step === 'merge' && r.status === 0 && process.env.TEST_REUSE",
      "    ? '\\n' + (process.env.TEST_REUSE_LINE || 'REUSED RECEIVE EVIDENCE') + ' ' + (process.env.TEST_REUSE === 'same' ? spawnSync('git', ['-C', repo, 'rev-parse', args[1]], { encoding: 'utf8' }).stdout.trim() : '0'.repeat(40)) + ' | test reuse'",
      "    : '';",
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') + (step === 'merge' && r.status === 0 ? '\\nMerged by the test runner' : '') + reuse };",
      '};',
      '',
    ].join('\n'),
  );
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: runner,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = async (...args: string[]) => {
    // cwd: the project's own repo. surface accept and the other owner overrides read the cwd's branch, and must not see this test's own tree.
    const r = await spawnAsync(process.execPath, [QUEUE, ...args], { env, cwd: repo });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
  const find = (id: string) => queue().tasks.find((t) => t.id === id);
  const health = () => JSON.parse(fs.readFileSync(path.join(folder, 'base-health.json'), 'utf8'));
  const tip = () => g(['rev-parse', 'develop']);
  /** A track: branch queue/<id> from `from` (default: the base tip) with the files, and a task in review. */
  const track = (id: string, files: Record<string, string>, from = 'develop', over: Record<string, unknown> = {}) => {
    g(['branch', `queue/${id}`, from]);
    const wt = path.join(folder, `wt-${id}`);
    g(['worktree', 'add', '-q', wt, `queue/${id}`]);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.writeFileSync(path.join(wt, f), text);
    }
    g(['add', '--', ...Object.keys(files)], wt);
    g(['commit', '-q', '-m', `feat: ${id}`], wt);
    const q = queue();
    const own = q.tasks.find((t) => t.id === id);
    const fields = {
      title: `Task ${id}`,
      domain: 'dom',
      class: 'K',
      status: 'review',
      mission: `The mission for ${id}.`,
      value: 5,
      content_min: 30,
      depends_on: [],
      waiting_on: [],
      owned_files: Object.keys(files),
      started: '2026-01-01T00:00:00.000Z',
      branch: `queue/${id}`,
      scratchpad: scratch,
      ...over,
    };
    if (own) Object.assign(own, fields);
    else q.tasks.push({ id, ...fields } as Task);
    tasks.splice(0, tasks.length, ...q.tasks);
    writeQueue();
    return wt;
  };
  const stepsRun = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').split('\n').filter(Boolean) : []);
  const clearSteps = () => fs.rmSync(steps, { force: true });
  return { folder, repo, scratch, g, run, queue, find, health, tip, track, stepsRun, clearSteps, env };
}

describe('queue.mjs merge with the base gate', { concurrent: true, timeout: 240_000 }, () => {
  it('green, red after a semantic conflict, refusal, the fix task, a hand commit and --force-red-base', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    // A renames name() to newName(); B adds a module that calls name(). Each is green on its own branch.
    p.track('A', { 'lib/a.js': "exports.newName = () => 'a';\n" });
    p.track('B', { 'lib/b.js': "require('./a.js').name();\n" });
    p.track('C', { 'README.md': 'docs\n' });

    // ---- 1. The first merge: nothing recorded, so the base is checked first; the merge is green ----
    const m1 = await p.run('merge', 'A', '--without-fill');
    expect(m1.error).toBe('');
    expect(m1.code).toBe(0);
    expect(m1.out).toContain('is unknown (never checked): checking it before the merge');
    expect(m1.out).toContain('BASE GREEN: develop at');
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green', commands: [CHECK] });
    expect(p.find('A')?.status).toBe('done');
    expect((await p.run('show')).out).toMatch(/BASE develop: GREEN at [0-9a-f]{12}/);

    await loopTurn();
    // ---- 2. B is green alone but red on the base with A: red, a fix task, the merge stays ----
    const m2 = await p.run('merge', 'B', '--without-fill');
    expect(m2.code).toBe(1);
    expect(m2.out).not.toContain('checking it before the merge');
    expect(m2.out).toContain('BASE RED: develop is red at');
    // The flaky check reran the red command once on the same sha; red twice freezes as before.
    expect(m2.out).toContain('red again on a rerun');
    expect(m2.out).not.toContain('FLAKY');
    expect(m2.out).toContain('after the merge of B');
    expect(m2.out).toContain('Fix task: B-BASE1');
    expect(m2.out).toContain('revert -m 1');
    const mergeCommit = p.tip();
    const h2 = p.health().current;
    expect(h2).toMatchObject({
      tip: mergeCommit,
      status: 'red',
      made_red_by: { task: 'B', merge_commit: mergeCommit },
      fix_task: 'B-BASE1',
    });
    expect(fs.readFileSync(h2.tail_file, 'utf8')).toContain('name is not a function');
    // On screen: the error line of the stack trace, not only its last lines.
    expect(m2.out).toMatch(/\| .*name is not a function/);
    // The finding log (lib/findingSources.js): the new base fix task is one H base-gate row naming B as the cause.
    const baseRows = () =>
      fs
        .readFileSync(path.join(p.folder, 'findings.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((r) => r.caught_by === 'base-gate');
    expect(baseRows()).toMatchObject([{ severity: 'H', task: 'B', cause_task: 'B' }]);
    expect(baseRows()[0].signature).toMatch(/^[0-9a-f]{12}$/);
    const fix = p.find('B-BASE1');
    expect(fix).toMatchObject({ status: 'waiting', value: 10, fixes: ['B'], done_when: CHECK, added_by: 'base gate' });
    expect(String(fix?.mission)).toContain(mergeCommit);
    expect(String(fix?.mission)).toContain(h2.tail_file);
    // The output itself never goes into the queue (only the report file holds the tail).
    expect(String(fix?.mission)).not.toContain('is not a function');
    // B stays in review with the gate-red blocker, as before the base gate.
    expect(p.find('B')?.status).toBe('review');
    expect((await p.run('show')).out).toContain('BASE develop: RED at');
    expect((await p.run('orchestrator', 'pulse')).out).toContain('ravenseat merge refuses other tracks');
    expect((await p.run('decide')).out).toMatch(/^BASE develop: RED at/);

    await loopTurn();
    // ---- 3. Another track is refused while the base is red ----
    const m3 = await p.run('merge', 'C', '--without-fill');
    expect(m3.code).toBe(9);
    expect(m3.out).toContain('STOP: develop is red at');
    expect(m3.out).toContain('merge B-BASE1');
    expect(p.tip()).toBe(mergeCommit);
    expect(p.find('C')?.status).toBe('review');

    await loopTurn();
    // ---- 4. The fix task is allowed, and its green merge clears the red ----
    p.track('B-BASE1', { 'lib/b.js': "require('./a.js').newName();\n" });
    const m4 = await p.run('merge', 'B-BASE1', '--without-fill');
    expect(m4.code).toBe(0);
    expect(m4.out).toContain('merging the base fix task B-BASE1');
    expect(m4.out).toContain('BASE GREEN');
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green' });
    expect(p.find('B-BASE1')?.status).toBe('done');
    expect((await p.run('merge', 'C', '--without-fill')).code).toBe(0);

    await loopTurn();
    // ---- 5. A commit by hand breaks the base: the tip moved, so the next merge checks first ----
    fs.writeFileSync(path.join(p.repo, 'lib', 'z.js'), "throw new Error('broken by hand');\n");
    p.g(['add', '--', 'lib/z.js']);
    p.g(['commit', '-q', '-m', 'by hand']);
    const handTip = p.tip();
    p.track('E', { 'docs/e.md': 'e\n' });
    const m5 = await p.run('merge', 'E', '--without-fill');
    expect(m5.code).toBe(9);
    expect(m5.out).toContain('is unknown (the last check was at');
    expect(m5.out).toContain('BASE RED: develop is red at');
    const handFix = `BASE-${handTip.slice(0, 7)}`;
    expect(p.health().current).toMatchObject({ tip: handTip, status: 'red', fix_task: handFix });
    expect(p.health().current.made_red_by).toBeUndefined();
    expect(p.find(handFix)).toMatchObject({ status: 'waiting', value: 10 });
    expect(p.find(handFix)?.fixes).toBeUndefined();

    await loopTurn();
    // ---- 6. --force-red-base: merged anyway, logged, and the still-red base reuses the open fix task ----
    const before = p.queue().tasks.length;
    const m6 = await p.run('merge', 'E', '--without-fill', '--force-red-base');
    expect(m6.out).toContain('--force-red-base: merging E on a red develop');
    expect(m6.out).not.toContain('checking it before the merge');
    expect(m6.code).toBe(1); // the quick gates are still red on the new tip
    expect(m6.out).toContain(`Fix task: ${handFix} is still open`);
    expect(p.queue().tasks.length).toBe(before);
    expect(p.health().current).toMatchObject({ status: 'red', fix_task: handFix, tip: p.tip() });
    // E only went on despite red: it is not recorded as the merge that made the base red.
    expect(p.health().current.made_red_by).toBeUndefined();
    expect(m6.out).not.toContain('after the merge of E');
    const log = fs.readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8');
    expect(log).toContain('"event":"base-red-overridden"');
    expect(log).toContain('"track":"E"');
    // Two base fix tasks were added (B-BASE1 and the hand commit's); the reused one in step 6 gave no third row.
    expect(baseRows().map((r) => r.cause_task)).toEqual(['B', null]);
  }, 240_000);

  // Test round 4 (P10): a hand commit made the base green, and the next fill started an agent on the fix task.
  const redThenFixedByHand = async () => {
    const p = project({ gates: { quick: [CHECK] } });
    p.track('A', { 'README.md': 'a\n' });
    fs.writeFileSync(path.join(p.repo, 'lib', 'z.js'), "throw new Error('broken by hand');\n");
    p.g(['add', '--', 'lib/z.js']);
    p.g(['commit', '-q', '-m', 'by hand']);
    const fix = `BASE-${p.tip().slice(0, 7)}`;
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(9);
    expect(p.find(fix)?.status).toBe('waiting');
    const heal = () => {
      p.g(['rm', '-q', '--', 'lib/z.js']);
      p.g(['commit', '-q', '-m', 'fixed by hand']);
    };
    const change = (fields: Record<string, unknown>) => {
      const q = p.queue();
      Object.assign(q.tasks.find((t) => t.id === fix) as Task, fields);
      fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    };
    return { p, fix, heal, change };
  };

  it('a green base cancels the fix task nobody started, and fill leaves it alone', async () => {
    const { p, fix, heal } = await redThenFixedByHand();
    await loopTurn();
    heal();
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.error).toBe(0);
    expect(m.out).toContain(`${fix}: cancelled, develop is green again`);
    expect(m.out).not.toContain('is still open');
    expect(p.find(fix)?.status).toBe('cancelled');
    expect(JSON.stringify(p.find(fix)?.remarks)).toContain('nothing left to fix');
    await loopTurn();
    expect((await p.run('fill', '--scratchpad', p.scratch)).out).not.toContain(fix);
    expect(p.find(fix)?.status).toBe('cancelled');
  }, 240_000);

  it.each([
    ['one an agent has started', { status: 'running', started: '2026-01-01T00:00:00.000Z' }, 'running'],
    ['one the CI watch added', { added_by: 'ci watch' }, 'waiting'],
  ])('a green base only points at %s', async (_name, fields, status) => {
    const { p, fix, heal, change } = await redThenFixedByHand();
    change(fields);
    await loopTurn();
    heal();
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.error).toBe(0);
    expect(m.out).toContain(`the base fix task ${fix} is still open`);
    expect(p.find(fix)?.status).toBe(status);
  }, 240_000);

  // U2 (audit P0-4.3): red with a fix task that is already done (its own check did not complete) froze every merge.
  it('red whose fix task is already done: the next merge checks again and a still-red base gets a new fix task', async () => {
    const { p, fix, change } = await redThenFixedByHand();
    change({ status: 'done', done: '2026-01-02T00:00:00.000Z' });
    await loopTurn();
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.out).toContain(`its fix task ${fix} is already done: checking it again before the merge of A`);
    expect(m.code).toBe(9);
    expect(p.health().current).toMatchObject({ status: 'red', fix_task: `${fix}-2` });
    expect(p.find(`${fix}-2`)).toMatchObject({ status: 'waiting', value: 10 });
    expect(m.out).toContain(`merge ${fix}-2`);
  }, 240_000);

  // V2 (review P1-4): fill's early wind-down exit came before L.baseFixPass, so fill died with exit 6 when pulse-check
  // had told it to start the base fix.
  // PHONE-PATH-WINDDOWN-1: the wind-down is now a NOTE line, not a stop, so fill starts as usual (the fix task first).
  it('fill in the wind-down gives a NOTE and starts the red base fix task', async () => {
    const { p, fix } = await redThenFixedByHand();
    p.track('N', { 'docs/n.md': 'n\n' }, 'develop', { status: 'waiting', started: undefined, branch: undefined });
    const now = new Date().toISOString();
    fs.writeFileSync(
      path.join(p.folder, 'orchestrator.json'),
      JSON.stringify({ session: 'orch', updated: now, windDown: { from: now, context: 360_000 } }),
    );
    await loopTurn();
    const f = await p.run('fill', '--scratchpad', p.scratch);
    expect(f.code, f.out + f.error).not.toBe(6);
    expect(f.out).toContain('NOTE: WIND_DOWN');
    expect(p.find(fix)?.status).toBe('running');
    // The wind-down no longer holds other work back, and the red base does not either: N starts beside the fix task.
    expect(p.find('N')?.status).toBe('running');
  }, 240_000);

  it('the skip rule trusts only ravenseat receive\'s gate run, never the track\'s own run or a time log row', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    p.track('A', { 'lib/b.js': "exports.b = 1;\n" });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    await loopTurn();
    // H branches from the new base tip, so the merge commit gets exactly H's tree. H's own gate runs green in its
    // worktree and writes a green time log row for its tip: that is the track's claim, not evidence.
    const wtH = p.track('H', { 'lib/h.js': "exports.h = 1;\n" });
    const own = await spawnAsync(process.execPath, [GATES, '--quick'], { cwd: wtH, env: p.env });
    expect(own.status).toBe(0);
    await loopTurn();
    const row = fs
      .readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('"gate"'))
      .map((l) => JSON.parse(l))
      .at(-1);
    expect(row).toMatchObject({ kind: 'quick', ok: true, clean: true, sha: p.g(['rev-parse', 'queue/H']) });
    // GF-6 measurement: the tree id from the same rev-parse as the sha, the setup hash and the toolchain.
    expect(row.tree).toBe(p.g(['rev-parse', 'queue/H^{tree}']));
    // The setup hash, its question part and its file part (the same shape queueGateBroken checks).
    expect(row.setup_hash).toMatch(/^[0-9a-f]{64}\.q[0-9a-f]{32}\.f[0-9a-f]{32}$/);
    expect(row.toolchain).toMatch(/^[0-9a-f]{12}$/);
    p.clearSteps();
    const mh = await p.run('merge', 'H', '--without-fill');
    expect(mh.code).toBe(0);
    expect(mh.out).not.toContain('not run again');
    expect(p.stepsRun()).toEqual(['merge', 'gates', 'done']);
    await loopTurn();

    // F branches from the new base tip too; ravenseat receive runs the quick gate on F's tip itself, and that run is what the
    // skip rule trusts.
    const wt = p.track('F', { 'lib/f.js': "exports.f = 1;\n" });
    const rec = await p.run('receive', 'F');
    expect(rec.code).toBe(0);
    expect(rec.out).toContain('Gates GREEN');
    expect(fs.existsSync(wt)).toBe(true);
    await loopTurn();
    p.clearSteps();
    const m = await p.run('merge', 'F', '--without-fill');
    expect(m.code).toBe(0);
    expect(m.out).toContain('not run again: same tree as the track tip');
    expect(m.out).toContain("ravenseat's own quick gate run was green");
    expect(p.stepsRun()).toEqual(['merge', 'done']);
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green' });
    expect(p.health().current.skipped).toContain('same tree');
    await loopTurn();

    // A track that does not contain the base (G branched before F's merge) is checked as usual.
    p.track('G', { 'lib/g.js': "exports.g = 1;\n" }, 'develop~1');
    expect((await p.run('receive', 'G')).code).toBe(0);
    await loopTurn();
    p.clearSteps();
    expect((await p.run('merge', 'G', '--without-fill')).code).toBe(0);
    expect(p.stepsRun()).toEqual(['merge', 'gates', 'done']);
  }, 240_000);

  it('gates.mjs records evidence only for the orchestrator\'s side: the main checkout or --evidence', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const wt = p.track('A', { 'lib/b.js': "exports.b = 1;\n" });
    const store = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(p.folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
      } catch {
        return [];
      }
    };
    // The track's own run in its worktree: no evidence.
    expect((await spawnAsync(process.execPath, [GATES, '--quick'], { cwd: wt, env: p.env })).status).toBe(0);
    expect(store()).toHaveLength(0);
    // The main checkout: evidence by default (the full gate before a batch push runs there).
    expect((await spawnAsync(process.execPath, [GATES, '--quick'], { cwd: p.repo, env: p.env })).status).toBe(0);
    expect(store().at(-1)).toMatchObject({ sha: p.tip(), kind: 'quick', ok: true, clean: true, main_tree: true });
    // --evidence with --cwd (what ravenseat receive passes): evidence for the worktree's tip.
    const r = await spawnAsync(process.execPath, [GATES, '--quick', '--evidence', '--cwd', wt], { cwd: p.folder, env: p.env });
    expect(r.status).toBe(0);
    expect(store().at(-1)).toMatchObject({ sha: p.g(['rev-parse', 'queue/A']), ok: true, clean: true, main_tree: false });
    // A dirty run is recorded with clean: false, which is never evidence.
    fs.writeFileSync(path.join(p.repo, 'check.js'), `${fs.readFileSync(path.join(p.repo, 'check.js'), 'utf8')}// x\n`);
    expect((await spawnAsync(process.execPath, [GATES, '--quick'], { cwd: p.repo, env: p.env })).status).toBe(0);
    expect(store().at(-1)).toMatchObject({ sha: p.tip(), clean: false });
  });

  it('other base gate commands run as their own step; red lets done go on and exits 9', async () => {
    // The quick gates are green everywhere; the base gate is the stricter check.
    const p = project({ gates: { quick: ['node -e "process.exit(0)"'] }, baseGate: { commands: [CHECK], tailLines: 5 } });
    p.track('A', { 'lib/a.js': "exports.newName = () => 'a';\n" });
    p.track('B', { 'lib/b.js': "require('./a.js').name();\n" });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    p.clearSteps();
    const m = await p.run('merge', 'B', '--without-fill');
    expect(m.code).toBe(9);
    expect(p.stepsRun()).toEqual(['merge', 'gates', 'done']);
    expect(m.out).toContain('base gate: RED, the base fix task is added');
    expect(m.out).toContain('Fix task: B-BASE1');
    // The task itself is done: its own gates were green and the merge stands.
    expect(p.find('B')?.status).toBe('done');
    expect(p.find('B-BASE1')).toMatchObject({ status: 'waiting', value: 10, fixes: ['B'], done_when: CHECK });
    const tail = fs.readFileSync(p.health().current.tail_file, 'utf8');
    expect(tail).toContain('The red command: `node check.js`');
    expect(p.health().current).toMatchObject({ status: 'red', failed: CHECK, exit: 1 });
  });

  it('gates.mjs --timeout-sec makes a hanging gate red and writes sha and clean in the gate row', async () => {
    const p = project({ gates: { quick: ['node -e "setTimeout(() => {}, 60000)"'] } });
    const t0 = Date.now();
    const r = await spawnAsync(process.execPath, [GATES, '--quick', '--timeout-sec', '2'], { cwd: p.repo, env: p.env });
    expect(r.status).toBe(1);
    // GT-1: a gate stopped at the time budget says TIMEOUT, not RED; it is still not green (exit 1).
    expect(r.stdout).toContain('TIMEOUT');
    // The hang (60 s) is well over the bound, so the bound proves the 2 s budget stopped it; the slack is for the tests that
    // run at the same time (TEST-HEAVY-1: concurrent).
    expect(Date.now() - t0).toBeLessThan(45000);
    const row = JSON.parse(fs.readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8').trim().split(/\r?\n/).at(-1) as string);
    expect(row).toMatchObject({ event: 'gate', ok: false, timed_out: true, sha: p.tip(), clean: true });
  });

  it('MRG-R1: the merge skips its quick gate when the merge script reuses receive evidence for this tip, never for another sha', async () => {
    const p = project({ gates: { quick: [CHECK] }, baseGate: { enabled: false } });
    // Red on the base after the merge: B calls a function A renamed. Only a skipped gate lets C's merge go through.
    p.track('A', { 'lib/a.js': "exports.newName = () => 'a';\n" });
    p.track('B', { 'lib/b.js': "require('./a.js').name();\n" });
    p.track('C', { 'lib/c.js': "require('./a.js').name();\n" });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    p.clearSteps();
    p.env.TEST_REUSE = 'other';
    const foreign = await p.run('merge', 'B', '--without-fill');
    expect(foreign.code).toBe(1);
    expect(p.stepsRun()).toContain('gates');
    p.clearSteps();
    p.env.TEST_REUSE = 'same';
    const same = await p.run('merge', 'C', '--without-fill');
    delete p.env.TEST_REUSE;
    expect(same.code).toBe(0);
    expect(p.stepsRun()).not.toContain('gates');
    expect(p.find('C')?.status).toBe('done');
  });

  // MERGE-REUSE-1 (owner 13.12): a clean merge with no overlapping files reuses the tip's green run, never another sha's.
  it('MERGE-REUSE-1: REUSED TIP EVIDENCE for this tip skips the quick gate after the merge; for another sha it runs', async () => {
    const p = project({ gates: { quick: [CHECK] }, baseGate: { enabled: false } });
    p.track('A', { 'lib/a.js': "exports.newName = () => 'a';\n" });
    p.track('B', { 'lib/b.js': "require('./a.js').name();\n" });
    p.track('C', { 'lib/c.js': "require('./a.js').name();\n" });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    p.env.TEST_REUSE_LINE = 'REUSED TIP EVIDENCE';
    p.clearSteps();
    p.env.TEST_REUSE = 'other';
    const foreign = await p.run('merge', 'B', '--without-fill');
    expect(foreign.code).toBe(1);
    expect(p.stepsRun()).toContain('gates');
    p.clearSteps();
    p.env.TEST_REUSE = 'same';
    const same = await p.run('merge', 'C', '--without-fill');
    delete p.env.TEST_REUSE;
    delete p.env.TEST_REUSE_LINE;
    expect(same.code).toBe(0);
    expect(p.stepsRun()).not.toContain('gates');
    expect(p.find('C')?.status).toBe('done');
  });

  it('feature off: no state, no refusal, no fix task', async () => {
    const p = project({ gates: { quick: [CHECK] }, baseGate: { enabled: false } });
    p.track('A', { 'lib/a.js': "exports.newName = () => 'a';\n" });
    p.track('B', { 'lib/b.js': "require('./a.js').name();\n" });
    p.track('C', { 'README.md': 'docs\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    const m2 = await p.run('merge', 'B', '--without-fill');
    expect(m2.code).toBe(1); // the quick gates are red after the merge, as before
    expect(m2.out).not.toContain('BASE');
    const m3 = await p.run('merge', 'C', '--without-fill');
    expect(m3.code).toBe(1); // still red, but not refused: the merge ran (exit 9 would be the base gate)
    expect(p.find('C')?.status).toBe('review');
    expect(fs.existsSync(path.join(p.folder, 'base-health.json'))).toBe(false);
    expect(p.queue().tasks.map((t) => t.id).sort()).toEqual(['A', 'B', 'C']);
    expect((await p.run('show')).out).not.toContain('BASE develop');
  });

  it('a flaky base gate: red, then green on a rerun of the failed command on the same sha; not frozen, a finding', async () => {
    const p = project({ gates: { quick: [FLAKY] } }, { projects: { app: { title: 'App', prefixes: ['A'] } } });
    fs.writeFileSync(path.join(p.repo, 'flaky.js'), FLAKY_JS);
    p.g(['add', '--', 'flaky.js']);
    p.g(['commit', '-q', '-m', 'flaky gate']);
    p.env.FLAKY_FILE = path.join(p.folder, 'flaky.marker');
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    // The check before the merge (unknown base) and the quick gates after it are each red once, then green on the rerun.
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.error).toBe('');
    expect(m.code).toBe(0);
    expect(m.out).toContain(`FLAKY: \`${FLAKY}\``);
    expect(m.out).toContain('BASE GREEN');
    expect(p.find('A')?.status).toBe('done');
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green', flaky: [FLAKY] });
    expect(p.queue().tasks.map((t) => t.id)).toEqual(['A']);
    // One finding (the second report counts on the same entry), and a flakyGate row per rerun in the time log.
    const plans = JSON.parse(fs.readFileSync(path.join(p.folder, 'plans.json'), 'utf8'));
    const findings = plans.entries.filter((e: { finding?: unknown }) => e.finding);
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toContain(FLAKY);
    expect(findings[0].finding.count).toBe(2);
    const rows = fs
      .readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('"flakyGate"'))
      .map((l) => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ event: 'flakyGate', commands: [FLAKY] });
    expect((await p.run('cost')).out).toMatch(/flaky gate command\(s\): 2/);
  });

  it('baseGate.flakyRerun false: a red base gate freezes at once, without a rerun', async () => {
    const p = project({ gates: { quick: [FLAKY] }, baseGate: { flakyRerun: false } });
    fs.writeFileSync(path.join(p.repo, 'flaky.js'), FLAKY_JS);
    p.g(['add', '--', 'flaky.js']);
    p.g(['commit', '-q', '-m', 'flaky gate']);
    p.env.FLAKY_FILE = path.join(p.folder, 'flaky.marker');
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(9);
    expect(m.out).not.toContain('FLAKY');
    expect(m.out).not.toContain('rerun');
    expect(p.health().current).toMatchObject({ status: 'red' });
  });
});

describe('the base gate and the trust rules', { concurrent: true, timeout: 240_000 }, () => {
  const store = (p: ReturnType<typeof project>) => path.join(p.folder, 'gate-evidence.json');
  const readEntries = (p: ReturnType<typeof project>) => JSON.parse(fs.readFileSync(store(p), 'utf8')).entries as Record<string, unknown>[];
  const writeEntries = (p: ReturnType<typeof project>, entries: Record<string, unknown>[]) =>
    fs.writeFileSync(store(p), JSON.stringify({ version: 1, entries }));

  it('the base gate commands get neither QUEUE_FOLDER nor GITHUB_TOKEN', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const seen = path.join(p.folder, 'base-saw.jsonl');
    const script = path.join(p.folder, 'base.cjs');
    fs.writeFileSync(
      script,
      `require('fs').appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ queue: process.env.QUEUE_FOLDER || null, token: process.env.GITHUB_TOKEN || null }) + '\\n');\n`,
    );
    const command = `node "${script.split(path.sep).join('/')}"`;
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [command] } }));
    p.env.GITHUB_TOKEN = 'test-token-not-for-the-base-gate';
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    const runs = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    // Once before the merge (the base was unknown) and once as the base-gate step after it.
    expect(runs.length).toBeGreaterThanOrEqual(2);
    for (const r of runs) expect(r).toEqual({ queue: null, token: null });
  });

  it('the skip rule: a later tampered run, a legacy entry or another gate setup makes the check run', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    /** One track on the base tip, received (green evidence on its tip), the store changed, and merged: which steps ran? */
    const mergedAfter = async (id: string, change: (entries: Record<string, unknown>[], sha: string) => Record<string, unknown>[]) => {
      p.track(id, { [`lib/${id}.js`]: `exports.x = 1;\n` });
      const received = await p.run('receive', id);
      expect(received.out).toContain('Gates GREEN');
      writeEntries(p, change(readEntries(p), p.g(['rev-parse', `queue/${id}`])));
      p.clearSteps();
      const m = await p.run('merge', id, '--without-fill');
      expect(m.code).toBe(0);
      return p.stepsRun();
    };
    // Unchanged: the rule skips, so the three cases below differ only by what they change.
    expect(await mergedAfter('S', (entries) => entries)).toEqual(['merge', 'done']);
    await loopTurn();
    expect(
      await mergedAfter('T', (entries, sha) => {
        const own = entries.filter((e) => e.sha === sha).at(-1) as Record<string, unknown>;
        return [...entries, { ...own, ok: false, tampered: true, tamper_reason: 'hook added: x' }];
      }),
    ).toEqual(['merge', 'gates', 'done']);
    await loopTurn();
    expect(
      await mergedAfter('L', (entries, sha) =>
        entries.map((e) => {
          if (e.sha !== sha) return e;
          const { writer: _w, setup_hash: _s, id: _i, ...legacy } = e;
          return legacy;
        }),
      ),
    ).toEqual(['merge', 'gates', 'done']);
    await loopTurn();
    expect(await mergedAfter('O', (entries, sha) => entries.map((e) => (e.sha === sha ? { ...e, setup_hash: 'another setup' } : e)))).toEqual(['merge', 'gates', 'done']);
  }, 240_000);

  it('a gate run that plants a hook after the merge is not flaky and no fix task: the owner stops it, and --resume goes on', async () => {
    // Plants the hook once, and only where the track's file is: red the first time (tampered), every command green.
    const script =
      "const cp = require('child_process'), fs = require('fs'), path = require('path');\n" +
      "if (fs.existsSync('lib/plant.js')) {\n" +
      "  const hooks = path.resolve(cp.execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8' }).trim());\n" +
      "  fs.mkdirSync(hooks, { recursive: true });\n" +
      "  fs.writeFileSync(path.join(hooks, 'post-rewrite'), '#!/bin/sh\\nexit 0\\n');\n" +
      '}\n';
    // gitSurface stop set here: the default is warn since SEC-EASE-3 (e913fa140), and this test locks the owner stop.
    const p = project({ gates: { quick: ['node plant-gate.js'] }, gitSurface: 'stop' });
    fs.writeFileSync(path.join(p.repo, 'plant-gate.js'), script);
    p.g(['add', '--', 'plant-gate.js']);
    p.g(['commit', '-q', '-m', 'the gate']);
    p.track('A', { 'lib/plant.js': 'exports.p = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(1);
    expect(m.error).toContain('the owner decides');
    expect(m.error).toContain('hook added: post-rewrite');
    expect(m.error).toContain('merge A --resume');
    expect(m.out).not.toContain('FLAKY');
    expect(m.out).not.toContain('BASE RED');
    // No verdict and no base fix task for an agent; the task stays in review with no blocker.
    expect(p.queue().tasks.map((t) => t.id)).toEqual(['A']);
    expect(p.find('A')?.status).toBe('review');
    expect(JSON.stringify(p.find('A'))).not.toContain('gate-red');
    expect(readEntries(p).at(-1)).toMatchObject({ sha: p.tip(), ok: false, exit: 0, tampered: true });
    // The drift stop holds the resume until the owner has decided; accepted, the resume finishes.
    const held = await p.run('merge', 'A', '--resume', '--without-fill');
    expect(held.code).toBe(1);
    expect(held.error).toContain('surface accept --by owner');
    expect((await p.run('surface', 'accept', '--by', 'owner')).code).toBe(0);
    const on = await p.run('merge', 'A', '--resume', '--without-fill');
    expect(on.code).toBe(0);
    expect(p.find('A')?.status).toBe('done');
  });

  it('merge --resume reads the recorded green base verdict instead of saying "not checked yet" (IN-10b #53)', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    // The runner fails the done step once (a marker file), so the first run stops after the base verdict.
    const runner = path.join(p.folder, 'runner.mjs');
    const marker = path.join(p.folder, 'fail-done-once');
    fs.writeFileSync(marker, '1');
    const original = fs.readFileSync(runner, 'utf8');
    fs.writeFileSync(
      runner,
      original.replace(
        'export default ({ step, cmd, args }) => {',
        `export default ({ step, cmd, args }) => {\n  if (step === 'done' && fs.existsSync(${JSON.stringify(marker)})) { fs.rmSync(${JSON.stringify(marker)}); return { code: 1, out: 'done failed once' }; }`,
      ),
    );
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.out).toMatch(/BASE GREEN: develop at/);
    const r = await p.run('merge', 'A', '--resume', '--without-fill');
    expect(r.code, r.out + r.error).toBe(0);
    expect(r.out).not.toMatch(/is not checked yet/);
    expect(r.out).toMatch(new RegExp(`BASE GREEN: develop at ${p.tip().slice(0, 12)} \\(recorded`));
    expect(p.find('A')?.status).toBe('done');
  });

  it('a base gate that changes the executing git config is an owner stop, with no flaky rerun and no fix task', async () => {
    // gitSurface stop: the default is warn since SEC-EASE-3 (e913fa140); this test locks the owner stop.
    const p = project({ gates: { quick: [CHECK] }, baseGate: { commands: ['git config core.pager cat'] }, gitSurface: 'stop' });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.out).toContain('TAMPERED: git hooks or config changed during the run (git config changed: core.pager)');
    expect(m.out).toContain('Base gate RED');
    expect(m.out).not.toContain('once more on the same sha');
    expect(m.error).toContain('the owner decides');
    expect(p.queue().tasks.map((t) => t.id)).toEqual(['A']);
  });
});

// JAM-5: the check on an unknown tip diffs from the newest green tip in the history (QUEUE_GATE_BASE), a tests-and-docs
// change since runs the delta proof, and `base --recheck` settles the current tip on demand. Before JAM-5 the check gave
// no QUEUE_GATE_BASE, so test-changed.mjs --gate in the main checkout picked the whole suite after any hand commit.
describe('JAM-5: the base check diffs from the last green base', { concurrent: true, timeout: 240_000 }, () => {
  /** A base gate command that records the QUEUE_GATE_BASE it got and the files changed since it (what a targeted gate picks). */
  const seer = (p: ReturnType<typeof project>) => {
    const seen = path.join(p.folder, 'base-seen.jsonl');
    const script = path.join(p.folder, 'seen.cjs');
    fs.writeFileSync(
      script,
      "const { execFileSync } = require('child_process');\n" +
        'const base = process.env.QUEUE_GATE_BASE || null;\n' +
        "const changed = base ? execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).trim().split('\\n').filter(Boolean) : null;\n" +
        `require('fs').appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ base, changed }) + '\\n');\n`,
    );
    const last = () => {
      const lines = fs.readFileSync(seen, 'utf8').trim().split('\n');
      return JSON.parse(lines[lines.length - 1]) as { base: string | null; changed: string[] | null };
    };
    return { command: `node "${script.split(path.sep).join('/')}"`, last };
  };
  const handCommit = (p: ReturnType<typeof project>, file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(p.repo, file)), { recursive: true });
    fs.writeFileSync(path.join(p.repo, file), text);
    p.g(['add', '--', file]);
    p.g(['commit', '-q', '-m', `hand: ${file}`]);
    return p.tip();
  };

  it('a README-only hand commit on a green tip: the check gets the green tip as its base, sees only README.md, and records green', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const s = seer(p);
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [s.command] } }),
    );
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    const green = p.tip();
    expect(p.health().current).toMatchObject({ tip: green, status: 'green' });
    const readme = handCommit(p, 'README.md', 'docs\n');
    // The next merge finds the tip unknown and checks it first, against the green tip.
    p.track('B', { 'lib/c.js': 'exports.c = 1;\n' });
    const m = await p.run('merge', 'B', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain(`BASE GATE base: ${green.slice(0, 12)}, the newest green develop tip before ${readme.slice(0, 12)}`);
    const before = p.health().history.find((e: Record<string, unknown>) => e.tip === readme);
    expect(before).toMatchObject({ status: 'green', gate_base: green, gate_mode: 'targeted' });
  });

  it('AUD-B2-1: a base command with `--changed {base}` gets the green tip filled in, in the check and in its flaky rerun', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const seen = path.join(p.folder, 'argv-seen.jsonl');
    const mark = path.join(p.folder, 'red-once.marker');
    const script = path.join(p.folder, 'argv.cjs');
    fs.writeFileSync(
      script,
      "const fs = require('fs');\n" +
        `fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), base: process.env.QUEUE_GATE_BASE || null }) + '\\n');\n` +
        `if (fs.existsSync(${JSON.stringify(mark)})) { fs.rmSync(${JSON.stringify(mark)}); console.log('red once'); process.exit(1); }\n`,
    );
    const command = `node "${script.split(path.sep).join('/')}" --changed {base}`;
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [command] } }),
    );
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    const green = p.tip();
    expect(p.health().current).toMatchObject({ tip: green, status: 'green' });
    handCommit(p, 'README.md', 'docs\n');
    fs.writeFileSync(mark, 'x');
    p.track('B', { 'lib/c.js': 'exports.c = 1;\n' });
    const m = await p.run('merge', 'B', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain(`FLAKY: \`${command}\``);
    const runs = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; base: string | null });
    // never the literal placeholder; the red check and its rerun both diff from the green tip
    expect(runs.every((r) => !r.args.includes('{base}'))).toBe(true);
    const filled = runs.filter((r) => r.args.join(' ') === `--changed ${green}`);
    expect(filled.length).toBeGreaterThanOrEqual(2);
    expect(filled.every((r) => r.base === green)).toBe(true);
  });

  it('base --recheck: a README commit sees only README.md, a code commit only its own reach; never the whole suite', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const s = seer(p);
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [s.command] } }),
    );
    // No green tip in the history yet: the old path (no QUEUE_GATE_BASE).
    const first = await p.run('base', '--recheck');
    expect(first.code, first.out + first.error).toBe(0);
    expect(first.out).toContain('BASE GATE base: no green tip in the base health history is an ancestor of');
    expect(s.last()).toEqual({ base: null, changed: null });
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green' });
    expect(p.health().current.gate_base).toBeUndefined();
    const green = p.tip();
    // A docs-only commit by hand: the targeted gate sees only README.md.
    const readme = handCommit(p, 'README.md', 'docs\n');
    const r1 = await p.run('base', '--recheck');
    expect(r1.code, r1.out + r1.error).toBe(0);
    expect(s.last()).toEqual({ base: green, changed: ['README.md'] });
    expect(p.health().current).toMatchObject({ tip: readme, status: 'green', gate_base: green, gate_mode: 'targeted' });
    // A code commit by hand on top: its base is the README tip (now the newest green), and only its own file.
    const code = handCommit(p, 'lib/c.js', 'exports.c = 1;\n');
    const r2 = await p.run('base', '--recheck');
    expect(r2.code, r2.out + r2.error).toBe(0);
    expect(s.last()).toEqual({ base: readme, changed: ['lib/c.js'] });
    expect(p.health().current).toMatchObject({ tip: code, status: 'green', gate_base: readme });
  });

  it('base --recheck refuses a dirty main checkout and a bare call shows the usage', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    fs.writeFileSync(path.join(p.repo, 'check.js'), `${CHECK_JS}// dirty\n`);
    const r = await p.run('base', '--recheck');
    expect(r.code).toBe(1);
    expect(r.error + r.out).toContain('uncommitted tracked changes');
    expect(fs.existsSync(path.join(p.folder, 'base-health.json'))).toBe(false);
    expect((await p.run('base')).out + (await p.run('base')).error).toContain('base --recheck');
  });

  it('a docs-only change since a green tip with a full run on it runs the delta proof and records green', async () => {
    // gateEvidence own (the default): with mode off no full run counts, so the delta proof is never possible.
    const p = project({ gates: { quick: [CHECK], full: [CHECK] }, gateEvidence: { mode: 'own' } });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    expect((await p.run('merge', 'A', '--without-fill')).code).toBe(0);
    const green = p.tip();
    expect(p.health().current).toMatchObject({ tip: green, status: 'green' });
    // The full gate on the green tip in the main checkout (the proof the delta run builds on).
    const full = await spawnAsync(process.execPath, [GATES, '--full'], { cwd: p.repo, env: p.env });
    expect(full.status, full.stdout + full.stderr).toBe(0);
    const readme = handCommit(p, 'README.md', 'docs\n');
    const r = await p.run('base', '--recheck');
    expect(r.code, r.out + r.error).toBe(0);
    expect(r.out).toContain('so the delta proof runs (gates.mjs --delta)');
    expect(r.out).toContain(`Delta proof GREEN on ${readme.slice(0, 12)}`);
    expect(p.health().current).toMatchObject({ tip: readme, status: 'green', gate_base: green, gate_mode: 'delta' });
  });
});

// BASE-SLOT (load review 10.12): the base check ran its commands outside the machine's gate queue, so near-full runs went
// beside receive gates. It now holds a slot of the machine queue (lib/gateQueue.js) for its commands: it waits in line,
// beats, and is named on the GATE QUEUE line; a wait that runs out is NOT COMPLETED (unverified, never a fix task: FR-73).
describe('BASE-SLOT: the base check runs in a gate queue slot', { concurrent: true, timeout: 240_000 }, () => {
  /** A project whose base gate command records when it ran and who held slot 0 of the machine queue then. */
  const slotted = (gateQueue: Record<string, unknown>) => {
    const p = project({ gates: { quick: [CHECK] } });
    const gq = path.join(p.folder, 'gq');
    const stamps = path.join(p.folder, 'stamps.jsonl');
    const script = path.join(p.folder, 'stamp.cjs');
    fs.writeFileSync(
      script,
      "const fs = require('fs'); const path = require('path');\n" +
        `const dir = path.join(${JSON.stringify(gq)}, 'slot-0');\n` +
        "let holder = null; let mtimeMs = null;\n" +
        "try { holder = JSON.parse(fs.readFileSync(path.join(dir, 'holder.json'), 'utf8')); mtimeMs = fs.statSync(path.join(dir, 'holder.json')).mtimeMs; } catch {}\n" +
        `fs.appendFileSync(${JSON.stringify(stamps)}, JSON.stringify({ at: Date.now(), holder, mtimeMs, mark: process.env.RAVENSEAT_GATE_PARENT || null }) + '\\n');\n`,
    );
    const command = `node "${script.split(path.sep).join('/')}"`;
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [command] }, gateQueue }),
    );
    p.env.QUEUE_GATE_QUEUE = 'on';
    p.env.QUEUE_GATE_QUEUE_DIR = gq;
    delete p.env.RAVENSEAT_GATE_PARENT;
    /** Slot 0 held by a live process (this test's own pid) that is not the base check. */
    const hold = () => {
      fs.mkdirSync(path.join(gq, 'slot-0'), { recursive: true });
      fs.writeFileSync(
        path.join(gq, 'slot-0', 'holder.json'),
        `${JSON.stringify({ project: 'other', kind: 'quick', track: 'X', pid: process.pid, started: new Date().toISOString() })}\n`,
      );
    };
    const seen = () =>
      fs.existsSync(stamps)
        ? fs.readFileSync(stamps, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [];
    return { p, gq, hold, seen };
  };

  it('waits for the held slot, then runs its commands in a slot of its own with a heartbeat (never beside another gate run)', async () => {
    const { p, gq, hold, seen } = slotted({ maxWaitMin: 3 });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    hold();
    const merging = p.run('merge', 'A', '--without-fill');
    // The other run holds the slot until the base check waits in line for it (its ticket, class base, in gq/waiting) and
    // has had a poll to say so; the base check must not run its command before the slot is given back.
    const waiting = path.join(gq, 'waiting');
    const inLine = () =>
      fs.existsSync(waiting) &&
      fs.readdirSync(waiting).some((f) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(waiting, f), 'utf8')).class === 'base';
        } catch {
          return false;
        }
      });
    const until = Date.now() + 120_000;
    while (!inLine() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
    expect(inLine()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(seen()).toEqual([]);
    const freed = Date.now();
    fs.rmSync(path.join(gq, 'slot-0'), { recursive: true, force: true });
    const m = await merging;
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain('GATE QUEUE: waiting for a free slot');
    expect(m.out).toContain('quick gates of other (X)');
    const runs = seen();
    // Once before the merge (the base was unknown) and once as the base gate step after it, each in its own slot.
    expect(runs.length).toBeGreaterThanOrEqual(2);
    for (const r of runs) {
      expect(r.at).toBeGreaterThanOrEqual(freed);
      expect(r.holder).toMatchObject({ kind: 'base', project: expect.any(String) });
      expect(r.holder.pid).not.toBe(process.pid);
      // The heartbeat: declared in the holder, and the holder file touched after it was taken.
      expect(r.holder.staleSec).toBeGreaterThan(0);
      expect(r.mtimeMs).toBeGreaterThan(Date.parse(r.holder.started));
      // The commands are marked as inside a gate run, so a nested gates.mjs never waits for this slot.
      expect(JSON.parse(r.mark).pids).toContain(r.holder.pid);
    }
    // The slot is given back after the check.
    expect(fs.existsSync(path.join(gq, 'slot-0'))).toBe(false);
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green' });
  });

  it('FR-73: a wait for the slot that runs out is NOT COMPLETED: unverified, nothing ran, no fix task, merges go on', async () => {
    const { p, hold, seen } = slotted({ maxWaitMin: 0.05 });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    hold();
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.out).toContain('NOT COMPLETED');
    expect(m.out).not.toContain('BASE RED');
    expect(seen()).toEqual([]);
    expect(p.health().current).toMatchObject({ status: 'unverified' });
    expect(p.queue().tasks.map((t) => t.id)).toEqual(['A']);
    expect(p.find('A')?.status).toBe('done');
  });

  it('EX-S10 (JAM-1 review L1): on a new tip, a check that never completed keeps an older red while its fix task is open', async () => {
    const { p, hold, seen } = slotted({ maxWaitMin: 0.05 });
    p.track('X-BASE1', { 'lib/x.js': 'exports.x = 1;\n' }); // the open fix task (in review)
    const oldTip = p.tip();
    fs.writeFileSync(
      path.join(p.folder, 'base-health.json'),
      JSON.stringify({
        current: { tip: oldTip, branch: 'develop', status: 'red', at: new Date().toISOString(), commands: [], fix_task: 'X-BASE1', made_red_by: { task: 'Z', merge_commit: oldTip } },
        history: [],
      }),
    );
    // A commit by hand moves the tip, so the merge checks the base first, and that check cannot get a slot.
    fs.writeFileSync(path.join(p.repo, 'lib', 'hand.js'), 'exports.h = 1;\n');
    p.g(['add', '--', 'lib/hand.js']);
    p.g(['commit', '-q', '-m', 'by hand']);
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    hold();
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.out).toContain('NOT COMPLETED');
    expect(m.code).toBe(9);
    expect(m.out).toContain('STOP: develop is red at');
    expect(m.out).toContain('merge X-BASE1');
    expect(seen()).toEqual([]);
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'red', fix_task: 'X-BASE1', made_red_by: { task: 'Z' } });
    expect(p.queue().tasks.map((t) => t.id).sort()).toEqual(['A', 'X-BASE1']);
    expect(p.find('A')?.status).toBe('review');
  });

  /** A project whose base gate command records QUEUE_GATE_BASE and what it saw changed, with the base tip recorded as `status`. */
  const parentSeen = (status: string) => {
    const p = project({ gates: { quick: [CHECK] } });
    const seenFile = path.join(p.folder, 'base-seen.jsonl');
    const script = path.join(p.folder, 'seen.cjs');
    fs.writeFileSync(
      script,
      "const { execFileSync } = require('child_process');\n" +
        'const base = process.env.QUEUE_GATE_BASE || null;\n' +
        "const changed = base ? execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).trim().split('\\n').filter(Boolean) : null;\n" +
        `require('fs').appendFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ base, changed }) + '\\n');\n`,
    );
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [`node "${script.split(path.sep).join('/')}"`] } }),
    );
    // The base tip is recorded as `status` only in the current record, with no history: greenBase finds no green ancestor.
    const before = p.tip();
    fs.writeFileSync(
      path.join(p.folder, 'base-health.json'),
      JSON.stringify({ current: { tip: before, branch: 'develop', status, at: new Date().toISOString(), commands: [] }, history: [] }),
    );
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const runs = () => fs.readFileSync(seenFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return { p, before, runs };
  };

  it('a merge commit with no green tip in the history and a green first parent: the check diffs from that parent, not the whole suite', async () => {
    const { p, before, runs } = parentSeen('green');
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(runs().at(-1)).toEqual({ base: before, changed: ['lib/b.js'] });
    expect(m.out).toContain(`first parent ${before.slice(0, 12)}`);
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'green', gate_base: before, gate_mode: 'merge-parent' });
  });

  it('fix round 2: a first parent that is only unverified is no base for the check: the full run as before', async () => {
    const { p, runs } = parentSeen('unverified');
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(runs().at(-1)).toEqual({ base: null, changed: null });
    expect(m.out).not.toContain('first parent');
    expect(p.health().current.tip).toBe(p.tip());
    expect(p.health().current.gate_mode).toBeUndefined();
  });

  it('fix round 2: a base command that lost its hold after a test failed (exit 3, FAIL line) stays red, not unverified', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const lost = path.join(p.folder, 'lost.cjs');
    fs.writeFileSync(
      lost,
      "console.log(' FAIL  lib/a.test.ts > it works');\n" +
        "console.log('NOT COMPLETED: this run lost the gate queue slot while it ran (taken over).');\n" +
        'process.exit(3);\n',
    );
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: [`node "${lost.split(path.sep).join('/')}"`] } }),
    );
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.out).not.toContain('Base gate NOT COMPLETED');
    expect(p.health().current).toMatchObject({ status: 'red' });
    expect(p.health().current.not_completed).toBeUndefined();
  });

  it('a red declared vitest wrapper is rerun for its red files only, not the whole command', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const calls = path.join(p.folder, 'calls.txt');
    const marker = path.join(p.folder, 'b.marker');
    // A wrapper around one vitest run (QUICK-FAIL-2): b.test.ts is red once, then green; a.test.ts is green.
    const wrapper = [
      '// gate-file-rerun: --files',
      "const fs = require('fs');",
      'const args = process.argv.slice(2);',
      `fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');`,
      "const at = args.indexOf('--files');",
      "const files = at >= 0 ? args.slice(at + 1) : ['a.test.ts', 'b.test.ts'];",
      'const red = [];',
      'for (const f of files) {',
      `  if (f === 'b.test.ts' && !fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, '1'); red.push(f); }`,
      "  console.log(red.includes(f) ? ` ❯ ${f} (1 test | 1 failed) 3ms` : ` ✓ ${f} (1 test) 2ms`);",
      '}',
      "for (const f of red) console.log(` FAIL  ${f} > it works\\nAssertionError: expected 1 to be 2`);",
      'const ok = files.length - red.length;',
      "const parts = [red.length ? `${red.length} failed` : null, ok ? `${ok} passed` : null].filter(Boolean).join(' | ');",
      "console.log(`\\n Test Files  ${parts} (${files.length})\\n      Tests  ${parts} (${files.length})\\n   Start at  10:00:00\\n   Duration  1.00s`);",
      'process.exit(red.length ? 1 : 0);',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(p.repo, 'wrap.js'), wrapper);
    p.g(['add', '--', 'wrap.js']);
    p.g(['commit', '-q', '-m', 'the wrapper']);
    fs.writeFileSync(
      path.join(p.folder, 'queue.config.json'),
      JSON.stringify({ baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [CHECK] }, baseGate: { commands: ['node wrap.js'] } }),
    );
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain('FLAKY: `node wrap.js`');
    const lines = fs.readFileSync(calls, 'utf8').split('\n');
    // The check before the merge: the whole run, then only its red file.
    expect(lines[0]).toBe('');
    expect(lines[1]).toBe('--files b.test.ts');
    expect(p.health().current).toMatchObject({ status: 'green' });
  });

  it('bonus 3: a done command that ends NOT COMPLETED (exit 3) before the merge is NOT RUN: no fix round, no blocker, not merged', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const script = path.join(p.folder, 'notdone.cjs');
    fs.writeFileSync(script, "console.log('NOT COMPLETED: waited 3 min for a gate queue slot, held by other (X); the wait ran out.');\nprocess.exit(3);\n");
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const q = p.queue();
    const a = q.tasks.find((t) => t.id === 'A') as Task;
    a.done_when = `node "${script.split(path.sep).join('/')}"`;
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(3);
    expect(m.out + m.error).toContain('DONE COMMAND NOT RUN: A is not merged');
    expect(m.out + m.error).not.toContain('NOT DONE:');
    const after = p.find('A') as Task;
    expect(after.status).toBe('review');
    expect(JSON.stringify(after.blockers ?? [])).not.toContain('gate-red');
    expect(after.fix_round ?? 0).toBe(0);
    expect(p.queue().tasks.map((t) => t.id)).toEqual(['A']);
    expect(p.stepsRun()).not.toContain('merge');
  });

  it('bonus 3: quick gates after the merge that end NOT COMPLETED (exit 3) are unverified, never a base fix task', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const gatesLog = path.join(p.folder, 'merge-A-gates');
    const notDone = 'NOT COMPLETED: waited 3 min for a gate queue slot, held by other (X); the wait ran out.';
    fs.writeFileSync(gatesLog, `gates --quick in ${p.repo}\n${notDone}\n`);
    const mod = (f: string) => JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', ...f.split('/'))).href);
    // mergeSteps' closures stand in: settleBase records the verdict with the real recordVerdict, as mergeSteps does.
    const script = [
      `const M = await import(${mod('merge/mergeChecks.mjs')});`,
      `const B = await import(${mod('baseHealth.mjs')});`,
      "const tip = process.argv[2]; const gatesLog = process.argv[3]; const lines = []; const settled = [];",
      "const settleBase = (o) => { settled.push(o); return B.recordVerdict({ tip, ok: o.ok, run: o.check, causeId: 'A', unverified: o.unverified }); };",
      "const writeLog = (l) => lines.push(l);",
      "const red = M.gatesNotCompletedAfterMerge({ r: { code: 1, out: 'red' }, gatesLog, mergeCommit: tip, settleBase, writeLog });",
      "const failed = M.gatesNotCompletedAfterMerge({ r: { code: 3, out: ' FAIL  a.test.ts > it' }, gatesLog: gatesLog + '-none', mergeCommit: tip, settleBase, writeLog });",
      "const res = M.gatesNotCompletedAfterMerge({ r: { code: 3, out: '' }, gatesLog, mergeCommit: tip, settleBase, writeLog });",
      "console.log('RESULT ' + JSON.stringify({ red, failed, res, lines, settled: settled.length }));",
      '',
    ].join('\n');
    const file = path.join(p.folder, 'after.mjs');
    fs.writeFileSync(file, script);
    const r = await spawnAsync(process.execPath, [file, p.tip(), gatesLog], { cwd: p.repo, env: p.env });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, r.stdout + r.stderr).toBeTruthy();
    const out = JSON.parse(String(line).slice(7));
    // Red with a code other than 3, or a failed test in the output: not this rule (red stays red).
    expect(out.red).toBeNull();
    expect(out.failed).toBeNull();
    expect(out.res.code).toBe(0);
    expect(out.res.out).toContain('unverified: the quick gates after the merge did not complete');
    expect(out.lines.join('\n')).toContain('gates: unverified');
    expect(out.settled).toBe(1);
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'unverified', not_completed: true, unverified_by: 'A' });
    expect(p.queue().tasks).toEqual([]);
  });

  it('fix round 2: on a base already red that this merge does not fix, NOT COMPLETED keeps the red record and the step result as it was', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const gatesLog = path.join(p.folder, 'merge-B-gates');
    fs.writeFileSync(gatesLog, 'NOT COMPLETED: waited 3 min for a gate queue slot, held by other (X); the wait ran out.\n');
    const mod = (f: string) => JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', ...f.split('/'))).href);
    // The base was made red by A (fix task A-BASE1, still open); B's merge is not the fix task.
    const wasRed = { status: 'red', fix_task: 'A-BASE1', made_red_by: { task: 'A', merge_commit: p.tip() } };
    const script = [
      `const M = await import(${mod('merge/mergeChecks.mjs')});`,
      `const B = await import(${mod('baseHealth.mjs')});`,
      'const tip = process.argv[2]; const gatesLog = process.argv[3]; const wasRed = JSON.parse(process.argv[4]);',
      "const settleBase = (o) => B.recordVerdict({ tip, ok: o.ok, run: o.check, causeId: 'B', wasRed, unverified: o.unverified });",
      "const r = { code: 3, out: 'the step output' };",
      'const res = M.gatesNotCompletedAfterMerge({ r, gatesLog, mergeCommit: tip, settleBase, writeLog: () => {} });',
      "console.log('RESULT ' + JSON.stringify({ same: res === r, res }));",
      '',
    ].join('\n');
    const file = path.join(p.folder, 'after-red.mjs');
    fs.writeFileSync(file, script);
    const r = await spawnAsync(process.execPath, [file, p.tip(), gatesLog, JSON.stringify(wasRed)], { cwd: p.repo, env: p.env });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, r.stdout + r.stderr).toBeTruthy();
    const out = JSON.parse(String(line).slice(7));
    // The step result is the one it got (code 3, its own output), so mergeSteps stops as on any red base.
    expect(out.same).toBe(true);
    expect(out.res).toEqual({ code: 3, out: 'the step output' });
    // The red record stays: its cause and fix task, no unverified, and no new fix task.
    const current = p.health().current;
    expect(current).toMatchObject({ tip: p.tip(), status: 'red', fix_task: 'A-BASE1', made_red_by: { task: 'A' } });
    expect(current.not_completed).toBeUndefined();
    expect(p.queue().tasks).toEqual([]);
  });

  it('quick gates after the merge that changed a tracked file leave the base unverified, never green, and name the file', async () => {
    const REWRITES = `node -e "const fs=require('fs');if(fs.existsSync('lib/b.js'))fs.appendFileSync('lib/a.js','//x')"`;
    const p = project({ gates: { quick: [REWRITES] } });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(p.stepsRun()).toContain('gates');
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'unverified', not_completed: true });
    expect(m.out).not.toContain('BASE GREEN');
    expect(m.out).toContain('tracked files changed while the gates ran: lib/a.js');
    expect(m.out).toContain('NOT VERIFIED');
    // Not red: no fix task, and the merge goes on to done.
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.queue().tasks.map((t) => [t.id, t.status])).toEqual([['A', 'done']]);
  });

  it.each([
    ['red stays red, with its fix task', "require('./a.js').gone();\n", 9, { status: 'red', fix_task: 'A-BASE1', failed: CHECK }, 'base gate: RED, the base fix task is added'],
    ['green is only unverified', 'exports.b = 1;\n', 0, { status: 'unverified', not_completed: true }, 'base gate: UNVERIFIED'],
  ])('own base gate commands after quick gates that changed a tracked file: %s', async (_name, b, code, current, line) => {
    const REWRITES = `node -e "const fs=require('fs');if(fs.existsSync('lib/b.js'))fs.appendFileSync('lib/a.js','//x')"`;
    const p = project({ gates: { quick: [REWRITES] }, baseGate: { commands: [CHECK] } });
    p.track('A', { 'lib/b.js': b });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(p.health().current, m.out + m.error).toMatchObject({ tip: p.tip(), ...current });
    expect(m.code).toBe(code);
    expect(m.out).toContain(line);
    expect(m.out).not.toContain('BASE GREEN');
    expect(m.out).toContain('tracked files changed while the gates ran: lib/a.js');
    expect(p.find('A')?.status).toBe('done');
    expect(p.find('A-BASE1')?.status).toBe(code ? 'waiting' : undefined);
  });

  it.each([
    ['a fixer that writes and exits 1 is red, with no rerun on the files it wrote', true, 'red'],
    ['a red gate whose green rerun writes is unverified', false, 'unverified'],
  ])('red quick gates after the merge and a changed tracked file: %s', async (_name, writesFirst, status) => {
    const p = project({ gates: { quick: [CHECK] } });
    const script = path.join(p.folder, 'fixer.cjs');
    const marker = JSON.stringify(path.join(p.folder, 'fixer.marker'));
    fs.writeFileSync(
      script,
      `const fs = require('fs'); if (!fs.existsSync('lib/b.js')) process.exit(0);\nconst again = fs.existsSync(${marker}); fs.writeFileSync(${marker}, '1');\n` +
        `if (again !== ${writesFirst}) fs.appendFileSync('lib/a.js', '//x');\nprocess.exit(again ? 0 : 1);\n`,
    );
    const config = { baseBranch: 'develop', gateEvidence: { mode: 'off' }, gates: { quick: [`node "${script.split(path.sep).join('/')}"`] } };
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify(config));
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const m = await p.run('merge', 'A', '--without-fill');
    expect(p.health().current, m.out + m.error).toMatchObject({ tip: p.tip(), status });
    expect(m.out).not.toContain('BASE GREEN');
    expect(m.out.includes('once more on the same sha')).toBe(!writesFirst);
    expect(m.code).toBe(writesFirst ? 1 : 0);
    expect(p.find('A-BASE1')?.status).toBe(writesFirst ? 'waiting' : undefined);
  });

  // V2 (review P0-4): the recheck of a red base whose fix task is done that never completed (a slot wait ran out) wrote
  // status unverified, and BH.mergeAllowed then let merges onto the still-red base.
  it('a not-completed recheck of a red base whose fix task is done keeps it red, never unverified', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    const done = { id: 'A-BASE1', title: 'Fix the base', domain: 'dom', class: 'K', status: 'done', mission: 'm', value: 10, content_min: 30, depends_on: [], waiting_on: [], owned_files: [], done: '2026-01-02T00:00:00.000Z' };
    seedQueue(p.folder, { tasks: [done] });
    const wasRed = { status: 'red', fix_task: 'A-BASE1', made_red_by: { task: 'A', merge_commit: p.tip() } };
    const mod = JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'baseHealth.mjs')).href);
    const script = [
      `const B = await import(${mod});`,
      'const tip = process.argv[2]; const wasRed = JSON.parse(process.argv[3]);',
      "const run = { ok: false, unverified: true, notCompleted: 'NOT COMPLETED: waited 3 min for a gate queue slot; the wait ran out.' };",
      'const v = B.recordVerdict({ tip, ok: false, run, wasRed, unverified: true });',
      "console.log('RESULT ' + JSON.stringify({ status: v.entry.status }));",
      '',
    ].join('\n');
    const file = path.join(p.folder, 'stale-nc.mjs');
    fs.writeFileSync(file, script);
    const r = await spawnAsync(process.execPath, [file, p.tip(), JSON.stringify(wasRed)], { cwd: p.repo, env: p.env });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, r.stdout + r.stderr).toBeTruthy();
    expect(JSON.parse(String(line).slice(7)).status).toBe('red');
    const current = p.health().current;
    expect(current).toMatchObject({ tip: p.tip(), status: 'red', made_red_by: { task: 'A' } });
    expect(current.fix_task).not.toBe('A-BASE1');
    // V2 (review P1-5): it follows A-BASE1, so it keeps the normal start limits (one pass per red base).
    expect(p.find(current.fix_task)).toMatchObject({ status: 'waiting', value: 10, base_fix_follows: 'A-BASE1' });
  });
});

// AUD-B6-4 (plans/audit-bolk6/verify-B.md 2.4, 2.5, 2.7): the solo merge's staged fast-forward retry, the pre-gate hook's
// range and the base record after a reused tip run.
describe('AUD-B6-4: staged fast-forward retry, pre-gate range, reused tip base', { concurrent: true, timeout: 240_000 }, () => {
  const CF = createRequire(import.meta.url)(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'changelogFrag.js'));
  const cli = (f: string) => JSON.stringify(pathToFileURL(path.join(ROOT, 'scripts', 'orchestrator', 'cli', ...f.split('/'))).href);

  /** A project with CHANGELOG.md on develop and track A (with its changelog fragment), and A's staged merge commit. */
  const staged = (opts: { extra?: string } = {}) => {
    const p = project({ gates: { quick: [CHECK] } });
    fs.writeFileSync(path.join(p.repo, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## 1.0.0\n\n### Added\n- The first release\n');
    p.g(['add', '--', 'CHANGELOG.md']);
    p.g(['commit', '-q', '-m', 'changelog']);
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n', 'changelog.d/A.md': 'Added: Merges show a summary page\n' });
    // The staged merge as merge-track makes it: git's merge, then the fragment folded into CHANGELOG.md, amended.
    const stage = path.join(p.folder, 'stage');
    p.g(['worktree', 'add', '-q', '--detach', stage, 'develop']);
    p.g(['merge', '--no-ff', '--no-edit', 'queue/A'], stage);
    const frag = fs.readFileSync(path.join(stage, 'changelog.d', 'A.md'), 'utf8');
    const log = fs.readFileSync(path.join(stage, 'CHANGELOG.md'), 'utf8');
    const folded = CF.fold(log, CF.curate(CF.parseFragment(frag).entries).entries);
    fs.writeFileSync(path.join(stage, 'CHANGELOG.md'), folded + (opts.extra ?? ''));
    p.g(['rm', '-q', '--', 'changelog.d/A.md'], stage);
    p.g(['add', '--', 'CHANGELOG.md'], stage);
    p.g(['commit', '-q', '--amend', '--no-edit'], stage);
    return { p, sha: p.g(['rev-parse', 'HEAD'], stage), before: p.tip(), tip: p.g(['rev-parse', 'queue/A']) };
  };

  /** retryStagedFastForward for A, with one green quick evidence row (trusted, this setup) on `sha`. */
  const retry = async (p: ReturnType<typeof project>, sha: string, tip: string, over: object = {}) => {
    const script = [
      `const M = await import(${cli('merge/mergeChecks.mjs')});`,
      `const C = await import(${cli('context.mjs')});`,
      "const fs = await import('node:fs'); const path = await import('node:path');",
      "const GE = C.require('./lib/gateEvidence.js');",
      'const [sha, tip] = process.argv.slice(2);',
      "const row = { writer: 'orchestrator', track: 'A', kind: 'quick', ok: true, sha, setup_hash: GE.setupHash(C.CONFIG.gates), ...JSON.parse(process.argv[4]) };",
      "fs.writeFileSync(path.join(C.FOLDER, 'gate-evidence.json'), JSON.stringify({ version: 1, entries: [row] }));",
      "console.log('RESULT ' + JSON.stringify(M.retryStagedFastForward({ id: 'A', tip })));",
      '',
    ].join('\n');
    const file = path.join(p.folder, 'retry.mjs');
    fs.writeFileSync(file, script);
    const r = await spawnAsync(process.execPath, [file, sha, tip, JSON.stringify(over)], { cwd: p.repo, env: p.env });
    const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, r.stdout + r.stderr).toBeTruthy();
    return JSON.parse(String(line).slice(7)) as { landed: boolean; sha?: string; why?: string | null };
  };

  it('2.4: a staged merge commit with the folded changelog lands; one with other content does not', async () => {
    const bad = staged({ extra: '- a line nobody folded\n' });
    const refused = await retry(bad.p, bad.sha, bad.tip);
    expect(refused.landed).toBe(false);
    expect(refused.why).toContain('does not hold git\'s own merge');
    expect(bad.p.tip()).toBe(bad.before);
    const good = staged();
    // A run that changed tracked files is no proof; a row without the clean field counts as before.
    const unclean = await retry(good.p, good.sha, good.tip, { clean: false });
    expect(unclean).toEqual({ landed: false, why: expect.stringContaining('NOT CLEAN') });
    expect(good.p.tip()).toBe(good.before);
    const landed = await retry(good.p, good.sha, good.tip);
    expect(landed).toEqual({ landed: true, sha: good.sha });
    expect(good.p.tip()).toBe(good.sha);
  });

  it('2.4: with HEAD on another branch the retry gives the reason and does not fast-forward', async () => {
    const s = staged();
    s.p.g(['switch', '-q', '-c', 'other']);
    const r = await retry(s.p, s.sha, s.tip);
    expect(r.landed).toBe(false);
    expect(r.why).toContain('the main checkout is on other, not develop');
    expect(s.p.tip()).toBe(s.before);
    expect(s.p.g(['rev-parse', 'other'])).toBe(s.before);
  });

  it('2.5: the pre-gate hook gets a non-empty base..sha range (the track tip, not the base itself)', async () => {
    const p = project({ gates: { quick: [CHECK] }, baseGate: { enabled: false }, merge: { hooks: { preGate: ['node', 'hook.js'] } } });
    const seen = path.join(p.folder, 'pre-gate.json');
    const runner = path.join(p.folder, 'runner-hook.mjs');
    fs.writeFileSync(
      runner,
      [
        `import base from ${JSON.stringify(pathToFileURL(path.join(p.folder, 'runner.mjs')).href)};`,
        "import fs from 'node:fs';",
        'export default (x) => {',
        `  if (x.step === 'pre-gate') { fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(x.payload)); return { code: 0, out: 'hook ok' }; }`,
        '  return base(x);',
        '};',
        '',
      ].join('\n'),
    );
    p.env.QUEUE_MERGE_RUNNING = runner;
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    const before = p.tip();
    const tip = p.g(['rev-parse', 'queue/A']);
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    const payload = JSON.parse(fs.readFileSync(seen, 'utf8'));
    expect(payload.merge_commit).toBeNull();
    expect(payload.sha).toBe(tip);
    expect(payload.merge_range).toBe(`develop..${tip}`);
    expect(Number(p.g(['rev-list', '--count', `${before}..${payload.sha}`]))).toBeGreaterThan(0);
  });

  it('2.7: after REUSED TIP EVIDENCE the base is recorded unverified (not completed), never left unknown', async () => {
    const p = project({ gates: { quick: [CHECK] } });
    p.track('A', { 'lib/b.js': 'exports.b = 1;\n' });
    p.env.TEST_REUSE_LINE = 'REUSED TIP EVIDENCE';
    p.env.TEST_REUSE = 'same';
    const m = await p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.stepsRun()).not.toContain('gates');
    expect(m.out).toContain('BASE UNVERIFIED');
    expect(m.out).not.toContain('is not checked yet');
    expect(p.health().current).toMatchObject({ tip: p.tip(), status: 'unverified', not_completed: true });
    expect(p.find('A')?.status).toBe('done');
  });
});

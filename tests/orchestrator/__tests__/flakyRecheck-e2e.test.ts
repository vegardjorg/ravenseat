// =============================================================
// flakyRecheck-e2e.test.ts: FLAKY-RECHECK-TEST-1 (AUD-B2-1 review M1). cli/baseHealth.mjs flakyRecheck, which
// cli/merge/mergeSteps.mjs calls after the quick gates after a merge go red, through the real CLI.
//
// Locks: (1) a post-merge quick gate red once and green on the rerun: flakyRecheck reruns only the failed command (the
// green one runs once), in a gate queue slot of its own (kind base, "base check after A"), prints the FLAKY line, records
// the base green with `flaky`, and the merge goes on to done; (2) a tampered evidence entry for the merge commit makes
// flakyRecheck return null: no rerun, no FLAKY line, the base is red as before; (3) FLAKE-PUSH-1: a red run recorded
// without a base gets a rerun without one, so its green leaves no red run for push-check.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT) with an injected merge runner
// (QUEUE_MERGE_RUNNING) that merges with plain git and runs the other steps (the real gates.mjs) as ravenseat merge would.
// Never the main repo or the real queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit, runNode } from './helpers/runNode';
import { copyRepoWithWorktree } from './fixtures/gitTemplate';
import { registerTempCleanup, temporary } from './helpers/gateEvidenceFlowProject';

registerTempCleanup();

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const GE_LIB = path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'gateEvidence.js');
const GE = createRequire(__filename)(GE_LIB);
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

// Both gate commands are green on the base (no lib/A.ts there) and log a call only on the merged tree (the track adds it).
const STABLE_JS =
  "const fs = require('fs');\n" +
  "if (fs.existsSync('lib/A.ts')) fs.appendFileSync(process.env.CALLS_FILE, JSON.stringify({ cmd: 'stable' }) + '\\n');\n";
// Red the first time on the merged tree, green after (a marker outside the repo); logs who held the gate queue slots.
const FLAKY_JS =
  "const fs = require('fs'); const path = require('path');\n" +
  "if (!fs.existsSync('lib/A.ts')) process.exit(0);\n" +
  'const holders = [];\n' +
  'try {\n' +
  "  for (const d of fs.readdirSync(process.env.GQ_DIR).filter((n) => n.startsWith('slot-'))) {\n" +
  "    try { holders.push(JSON.parse(fs.readFileSync(path.join(process.env.GQ_DIR, d, 'holder.json'), 'utf8'))); } catch {}\n" +
  '  }\n' +
  '} catch {}\n' +
  'const red = !fs.existsSync(process.env.FLAKY_FILE);\n' +
  "if (red) fs.writeFileSync(process.env.FLAKY_FILE, '1');\n" +
  "fs.appendFileSync(process.env.CALLS_FILE, JSON.stringify({ cmd: 'flaky', red, holders, mark: process.env.RAVENSEAT_GATE_PARENT || null }) + '\\n');\n" +
  "console.log(red ? 'flaky red' : 'flaky green');\n" +
  'process.exit(red ? 1 : 0);\n';
const STABLE = 'node stable.js';
const FLAKY = 'node flaky.js';

type Call = { cmd: string; red?: boolean; holders?: Array<Record<string, unknown>>; mark?: string | null };

/** A temporary project: develop with the two gate scripts, queue/A (lib/A.ts) in review, the runner and the env. */
function project({ tamper = false, noBase = false } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-flaky-recheck-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  const gq = path.join(folder, 'gq');
  const calls = path.join(folder, 'calls.jsonl');
  const steps = path.join(folder, 'steps.log');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  copyRepoWithWorktree(repo, worktree, {
    branch: 'develop',
    files: { 'README.md': 'start\n', 'stable.js': STABLE_JS, 'flaky.js': FLAKY_JS },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  const task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'review',
    mission: 'The mission for A.',
    value: 5,
    content_min: 30,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    scratchpad: scratch,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({
      created: task.started,
      limits: {},
      next_migr: 3600,
      resolved: [],
      projects: { app: { title: 'App', prefixes: ['A'] } },
      tasks: [task],
    }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  // gateEvidence off: the task never goes through receive, so the merge runs the quick gates after the merge (the step
  // whose red calls flakyRecheck). The base gate is on with its defaults (sameAsQuick, flakyRerun).
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'develop',
      gateEvidence: { mode: 'off' },
      gates: { quick: [STABLE, FLAKY] },
      gateQueue: { maxWaitMin: 3 },
    }),
  );
  // The merge runner: a real merge with plain git, every other step as ravenseat merge runs it. With TAMPER_AFTER_GATES
  // it adds, after the gates step, a tampered copy of the merge commit's quick entry under another track (so the merge
  // step's own tamper check for A does not see it, and only flakyRecheck reads it). With GATES_WITHOUT_BASE the gates step
  // gets no --track-base: gates.mjs on the base head then has nothing to diff against and records the run without a base.
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      "import { createRequire } from 'node:module';",
      `const GE = createRequire(import.meta.url)(${JSON.stringify(GE_LIB)});`,
      `const ID = ${JSON.stringify(ID)};`,
      `const STEPS = ${JSON.stringify(steps)};`,
      'export default ({ step, cmd, args }) => {',
      "  fs.appendFileSync(STEPS, step + '\\n');",
      '  const repo = process.env.QUEUE_GIT;',
      "  if (step === 'gates' && process.env.GATES_WITHOUT_BASE === '1')",
      "    args = args.filter((a, i) => !['--track-base', '--track-tip'].some((o) => o === a || o === args[i - 1]));",
      "  const r = step === 'merge'",
      "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
      "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
      "  if (step === 'gates' && process.env.TAMPER_AFTER_GATES === '1') {",
      "    const head = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();",
      '    const file = GE.storeFile(process.env.QUEUE_FOLDER);',
      '    const entries = GE.readStore(file).entries;',
      "    const own = entries.filter((e) => e && e.sha === head && e.kind === 'quick').at(-1);",
      '    if (own) {',
      "      const bad = { ...own, id: 'tamper-1', track: 'OTHER', ok: false, tampered: true, tamper_reason: 'the store was changed in the test' };",
      '      GE.writeStore(file, { version: 1, entries: [...entries, bad] });',
      "      fs.appendFileSync(STEPS, 'tamper-planted\\n');",
      '    }',
      '  }',
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') + (step === 'merge' && r.status === 0 ? '\\nMerged by the test runner' : '') };",
      '};',
      '',
    ].join('\n'),
  );
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: runner,
    QUEUE_GATE_QUEUE: 'on',
    QUEUE_GATE_QUEUE_DIR: gq,
    GQ_DIR: gq,
    FLAKY_FILE: path.join(folder, 'flaky.marker'),
    CALLS_FILE: calls,
    TAMPER_AFTER_GATES: tamper ? '1' : undefined,
    GATES_WITHOUT_BASE: noBase ? '1' : undefined,
  });
  const run = (...args: string[]) => {
    const r = runNode(QUEUE, args, { env, cwd: repo, timeoutMs: 200_000 });
    return { code: r.code, out: r.stdout, error: r.stderr, timedOut: r.timedOut };
  };
  const callsRun = (): Call[] =>
    fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Call) : [];
  const stepsRun = () => (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8').split('\n').filter(Boolean) : []);
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Array<Record<string, unknown>> };
  const health = () => JSON.parse(fs.readFileSync(path.join(folder, 'base-health.json'), 'utf8')) as { current: Record<string, unknown>; history: Array<Record<string, unknown>> };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env }).trim();
  return { folder, repo, run, callsRun, stepsRun, queue, health, git };
}

describe('flakyRecheck after a red post-merge quick gate (FLAKY-RECHECK-TEST-1)', () => {
  it('red once, green on the rerun: only the failed command reruns, in a gate slot, with a FLAKY line, and the merge goes on', () => {
    const p = project();
    // The base moved after the track started, so the red run's base (the fork point) is older than the newest green base.
    const fork = p.git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(p.repo, 'other.txt'), 'x\n');
    p.git('add', 'other.txt');
    p.git('commit', '-q', '-m', 'other');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.timedOut).toBe(false);
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.stepsRun()).toEqual(['merge', 'gates', 'done']);
    // The rerun names only the red command, never the green one.
    expect(m.out).toMatch(/running the failed command\(s\) once more on the same sha \([0-9a-f]+\): node flaky\.js\r?\n/);
    expect(m.out).toContain(`FLAKY: \`${FLAKY}\` was red, then green on a rerun on the same sha`);
    // On the merged tree: the green command ran once (the gates step), the flaky one twice (red, then the green rerun).
    const calls = p.callsRun();
    expect(calls.filter((c) => c.cmd === 'stable')).toHaveLength(1);
    const flaky = calls.filter((c) => c.cmd === 'flaky');
    expect(flaky.map((c) => c.red)).toEqual([true, false]);
    // The rerun ran in a gate queue slot the base check took for itself (BASE-SLOT), marked as inside a gate run.
    const holder = flaky[1].holders?.find((h) => h.kind === 'base');
    expect(holder).toMatchObject({ kind: 'base', track: 'base check after A' });
    expect(JSON.parse(String(flaky[1].mark)).pids).toContain(holder?.pid);
    // The base is green with `flaky`, and A is done.
    // PUSH-HOLDS-CUT-2: it names the base the rerun had, the red run's own, so that red run holds no push.
    expect(p.health().current).toMatchObject({ status: 'green', flaky: [FLAKY], gate_base: fork });
    const tip = p.git('rev-parse', 'HEAD');
    const red = GE.readStore(GE.storeFile(p.folder)).entries.filter((e: { sha: string }) => e.sha === tip);
    expect(red).toMatchObject([{ kind: 'quick', ok: false, base: fork }]);
    expect(GE.pushProof({ folder: p.folder, sha: tip, cfg: { gates: { quick: [STABLE, FLAKY] } } }).redSignals).toBeUndefined();
    expect(p.queue().tasks.find((t) => t.id === 'A')?.status).toBe('done');
  }, 240_000);

  it('a red run without a base (it ran everything): the rerun gets none either, so its green leaves no red run for push-check', () => {
    const p = project({ noBase: true });
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.timedOut).toBe(false);
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain(`FLAKY: \`${FLAKY}\` was red, then green on a rerun on the same sha`);
    const tip = p.git('rev-parse', 'HEAD');
    const red = GE.readStore(GE.storeFile(p.folder)).entries.filter((e: { sha: string }) => e.sha === tip);
    expect(red).toMatchObject([{ kind: 'quick', ok: false }]);
    expect(red[0].base ?? null).toBeNull();
    // A green ancestor is on record, so the check plan has a base to give: only the red run's own (none) is right.
    const { current, history } = p.health();
    expect(history.some((c) => c.status === 'green' && c.tip !== tip)).toBe(true);
    expect(GE.pushProof({ folder: p.folder, sha: tip, cfg: { gates: { quick: [STABLE, FLAKY] } } }).redSignals).toBeUndefined();
    expect(current).toMatchObject({ status: 'green', tip, flaky: [FLAKY] });
    expect(current.gate_base ?? null).toBeNull();
  }, 240_000);

  it('a tampered quick entry for the merge commit: flakyRecheck returns null, no rerun and no FLAKY line, the base is red', () => {
    const p = project({ tamper: true });
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.timedOut).toBe(false);
    expect(p.stepsRun()).toContain('tamper-planted');
    expect(m.out).not.toContain('FLAKY');
    expect(m.out).not.toContain('once more on the same sha');
    // The flaky command ran once (red), never again.
    expect(p.callsRun().filter((c) => c.cmd === 'flaky').map((c) => c.red)).toEqual([true]);
    // The red stands as without the rerun: the gates step stops the merge flow, the base is red, A stays in review.
    expect(m.code, m.out + m.error).toBe(1);
    expect(m.out).toContain('BASE RED');
    expect(p.health().current).toMatchObject({ status: 'red' });
    expect(p.queue().tasks.find((t) => t.id === 'A')?.status).toBe('review');
  }, 240_000);
});

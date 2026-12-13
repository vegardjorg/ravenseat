// =============================================================
// gateEvidenceAppendLock.test.ts: every writer of gate-evidence.json takes its lock (RACE-1, lib/gateEvidence.js
// append and withStoreLock), and `ravenseat merge --resume` does not run the done command again (cli/merge/mergeChecks.mjs).
//
// Locks: (1) a second process appending (the done command's entry) while a recording gate run holds the evidence lock
// waits for it: the run's recordRun is not tampered and both entries are kept (before RACE-1 the append went in at once,
// the run went RED tampered and the appended entry was dropped); (2) the wait is bounded: past it nothing is written and
// append says false; `lockHeld` and an ancestor gate run holding this store's lock (QUEUE_EVIDENCE_LOCK) write at once;
// a dead holder is taken over; the slot is given back after the write; (3) `ravenseat merge A --resume` after the
// worktree is gone does not run done_when (before, it stopped with "no worktree has queue/A checked out").
// Temporary folders only: never the real store or the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence';
import * as GQ from '../../../../plugin/scripts/orchestrator/lib/gateQueue';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const A = 'a'.repeat(40);
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'gateEvidence.js');
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* left for the OS */
    }
  }
});

function tempDir(prefix = 'ravenseat-ge-lock-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
}

/** An environment without any gate run's lock marks, so a run of this suite under `ravenseat gates` behaves the same. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.QUEUE_EVIDENCE_LOCK;
  delete env[GQ.PARENT_ENV];
  return env;
}

const runEntry = (time: string) => GE.entry({ kind: 'quick', sha: A, clean: true, exit: 0, gates: ['npm test'], time } as never);
const doneEntry = () => GE.doneEntry({ sha: A, command: 'node --version', ok: true, exit: 0, clean: true, step: 'merge', task: 'X' } as never);

/** A pid that is certainly not running: a child that has exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8', env: cleanEnv() });
  return Number(r.stdout);
}

describe('the evidence lock around append (RACE-1)', () => {
  it('a done entry appended during a recording run waits for the lock: the run is not tampered and both entries stay', async () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    GE.append(file, runEntry('old'));
    // This process is the recording gate run (gates.mjs): it holds the lock, then reads the store's text (before).
    const held = GQ.tryAcquire({ root: `${file}.lock`, slots: 1, who: { kind: 'quick', track: 'OTHER' } });
    expect(held.ok).toBe(true);
    const before = GE.readStoreText(file);
    // A second process writes the done command's entry (cli/merge/evidence.mjs runDoneCommand) while the run goes on.
    const script = path.join(dir, 'append-done.cjs');
    fs.writeFileSync(
      script,
      [
        `const GE = require(${JSON.stringify(LIB)});`,
        "process.stdout.write('ready\\n');",
        `const ok = GE.append(${JSON.stringify(file)}, ${JSON.stringify(doneEntry())}, { waitMs: 60000, pollMs: 50, onWait: () => process.stdout.write('waiting\\n') });`,
        "process.stdout.write('appended ' + ok + '\\n');",
        '',
      ].join('\n'),
    );
    const child = spawn(process.execPath, [script], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (b) => (out += String(b)));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    // The run's commands go on for a while after the writer started: long enough for an unlocked write to land.
    await new Promise<void>((resolve) => {
      const tick = () => (out.includes('ready') ? setTimeout(resolve, 800) : setTimeout(tick, 20));
      tick();
    });
    // This process holds the lock already (EVIDENCE-LOCK-1: recordRun takes it itself unless told so).
    const r = GE.recordRun({ file, before, entry: runEntry('run'), lockHeld: true });
    expect(GQ.release((held as { slot: unknown }).slot as never)).toBe(true);
    expect(await exited).toBe(0);
    expect(r).toEqual({ recorded: true, tampered: false });
    expect(out).toContain('appended true');
    const entries = GE.readStore(file).entries;
    expect(entries).toHaveLength(3);
    expect(entries.slice(0, 2).map((x) => x.time)).toEqual(['old', 'run']);
    expect(entries[1]).toMatchObject({ ok: true });
    expect(entries[1]).not.toHaveProperty('tampered');
    expect(entries[2]).toMatchObject({ kind: 'done', task: 'X', ok: true });
  }, 60_000);

  it('the wait is bounded; lockHeld and a parent gate run holding this store write at once; the slot is given back', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const root = `${file}.lock`;
    // Another live process holds the lock (the pid of this run's parent stands in for a gate run).
    const held = GQ.tryAcquire({ root, slots: 1, who: { kind: 'full', track: 'OTHER' }, pid: process.ppid });
    expect(held.ok).toBe(true);
    const seen: unknown[][] = [];
    const t0 = Date.now();
    expect(GE.append(file, runEntry('late'), { waitMs: 300, pollMs: 50, env: cleanEnv(), onWait: (h: unknown[]) => seen.push(h) })).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual([expect.objectContaining({ pid: process.ppid, track: 'OTHER' })]);
    expect(GE.readStoreText(file)).toBeNull();
    // The caller says it holds the lock (recordRun's caller): no wait.
    expect(GE.append(file, runEntry('held'), { lockHeld: true, waitMs: 0, env: cleanEnv() })).toBe(true);
    // An ancestor gate run holds exactly this store's lock: waiting for it would only end at the limit.
    const nested = { ...cleanEnv(), QUEUE_EVIDENCE_LOCK: GE.lockToken(file) };
    expect(GE.append(file, runEntry('nested'), { waitMs: 0, env: nested })).toBe(true);
    // Another store's token does not count.
    const other = { ...cleanEnv(), QUEUE_EVIDENCE_LOCK: GE.lockToken(path.join(tempDir(), 'gate-evidence.json')) };
    expect(GE.append(file, runEntry('other'), { waitMs: 100, pollMs: 50, env: other, onWait: () => {} })).toBe(false);
    expect(GQ.release((held as { slot: unknown }).slot as never)).toBe(true);
    // Free again: written, and the slot is given back.
    expect(GE.append(file, runEntry('free'), { env: cleanEnv() })).toBe(true);
    expect(fs.existsSync(path.join(root, 'slot-0'))).toBe(false);
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['held', 'nested', 'free']);
  });

  it('a dead holder is taken over', () => {
    const dir = tempDir();
    const file = GE.storeFile(dir);
    const gone = GQ.tryAcquire({ root: `${file}.lock`, slots: 1, who: { kind: 'quick' }, pid: deadPid() });
    expect(gone.ok).toBe(true);
    expect(GE.append(file, runEntry('after'), { waitMs: 5000, pollMs: 50, env: cleanEnv() })).toBe(true);
    expect(GE.readStore(file).entries.map((x) => x.time)).toEqual(['after']);
  });
});

describe('ravenseat merge --resume and the done command (RACE-1)', () => {
  it('a resume after the worktree is gone does not run done_when again', () => {
    const folder = tempDir('queue-race1-resume-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
    g(['init', '-q', '-b', 'develop']);
    fs.writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
    g(['add', '--', 'shared.txt']);
    g(['commit', '-q', '-m', 'start']);
    g(['switch', '-q', '-c', 'queue/A', 'develop']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'from A\n');
    g(['add', '--', 'a.txt']);
    g(['commit', '-q', '-m', 'feat: A']);
    g(['switch', '-q', 'develop']);
    const task: Record<string, unknown> = {
      id: 'A', title: 'Task A', domain: 'dom', class: 'K', status: 'review', mission: 'The mission for A.', value: 5,
      content_min: 30, depends_on: [], waiting_on: [], owned_files: ['a.txt'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A',
    };
    const queueFile = path.join(folder, 'queue.json');
    const writeQueue = () =>
      fs.writeFileSync(queueFile, JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [task] }));
    writeQueue();
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
    // The merge runner (as __tests__/queueMergeResume.test.ts): plain git for the merge, a scenario file for the other steps.
    const runner = path.join(folder, 'runner.mjs');
    const scenarioFile = path.join(folder, 'scenario.json');
    fs.writeFileSync(
      runner,
      [
        "import { spawnSync } from 'node:child_process';",
        "import fs from 'node:fs';",
        `const ID = ${JSON.stringify(ID)};`,
        'export default ({ step, cmd, args }) => {',
        `  const sc = fs.existsSync(${JSON.stringify(scenarioFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(scenarioFile)}, 'utf8')) : {};`,
        '  const x = sc[step];',
        "  if (x && x.signal) return { code: null, signal: x.signal, out: '' };",
        '  const repo = process.env.QUEUE_GIT;',
        "  const r = step === 'merge'",
        "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
        "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
        "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') + (step === 'merge' && r.status === 0 ? '\\nMerged by the test runner' : '') };",
        '};',
        '',
      ].join('\n'),
    );
    const env = {
      ...cleanEnv(),
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_MERGE_RUNNING: runner,
      QUEUE_LOAD: 'free=100,cpu=5',
    } as NodeJS.ProcessEnv;
    delete env.QUEUE_SCRATCHPAD;
    delete env.QUEUE_SESSION;
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    // Interrupted after the merge (Ctrl-C in the gates): the merge is in, the state says what is left.
    fs.writeFileSync(scenarioFile, JSON.stringify({ gates: { signal: 'SIGINT' } }));
    const m = run('merge', 'A', '--without-fill');
    expect(m.code).toBe(130);
    // The task has a done command now, no worktree has the branch, and no green done entry is cached for the tip.
    const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    q.tasks[0].done_when = 'node --version';
    fs.writeFileSync(queueFile, JSON.stringify(q));
    fs.writeFileSync(scenarioFile, JSON.stringify({}));
    const r = run('merge', 'A', '--resume', '--without-fill');
    expect(r.error).not.toContain('the done command cannot run');
    expect(r.out).not.toContain('DONE COMMAND');
    expect(r.code).toBe(0);
    const after = JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks[0];
    expect(after.status).toBe('done');
  }, 120_000);
});

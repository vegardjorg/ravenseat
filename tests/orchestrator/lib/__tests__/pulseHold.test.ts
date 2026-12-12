// =============================================================
// pulseHold.test.ts: PULSE-HOLD-1, a task the owner holds is not reported every round (cli/pulseCheck.mjs,
// lib/logic/base.js holdOf / heldTasks).
//
// Why: pulse-check said RECEIVE and STUCK for tasks the owner had said to leave alone (AG-INT-1b, TEST-POOL-1) on every
// round, so a pulse was never SILENT and every round cost a reply. Locks: (1) a held delivered track gives SILENT and
// exit 0; with --include-owner one HELD line names it; (2) --unhold brings its RECEIVE back; (3) --hold needs a reason
// and a known open task; (4) the pure helpers: holdOf, heldTasks, withoutHeld, heldLine.
// Runs ravenseat.mjs against a temporary queue and repo. Never the main repo.
// =============================================================
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');

// The pure helpers of cli/pulseCheck.mjs, imported against an empty temporary queue (context.mjs reads it on load).
let PC: typeof import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');
const pcFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-hold-pc-'));
beforeAll(async () => {
  seedQueue(pcFolder);
  fs.writeFileSync(path.join(pcFolder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
  vi.stubEnv('QUEUE_FOLDER', pcFolder);
  vi.stubEnv('QUEUE_CONFIG', path.join(pcFolder, 'queue.config.json'));
  vi.stubEnv('QUEUE_ROOT', pcFolder);
  vi.stubEnv('QUEUE_GIT', pcFolder);
  vi.stubEnv('QUEUE_TIME_LOG', path.join(pcFolder, 'times.jsonl'));
  vi.stubEnv('QUEUE_TRANSCRIPTS', path.join(pcFolder, 'transcripts'));
  PC = await import('../../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(pcFolder, { recursive: true, force: true });
});

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();
const EXIT_ACTION = 13;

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
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 60,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: new Date().toISOString(),
  ...extra,
});

function project(tasks: Task[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-hold-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: cleanEnv({ GIT_COMMITTER_DATE: OLD_ISO, GIT_AUTHOR_DATE: OLD_ISO }),
    }).trim();
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: OLD_ISO, limits: {}, next_migr: 3600, resolved: [], tasks }, null, 2),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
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
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
  return { folder, scratch, run, queue };
}

function delivered(hold?: object) {
  const p = project([task('A', { status: 'running', branch: 'queue/A', started: OLD_ISO, migr_block: null, ...(hold ? { hold } : {}) })]);
  const report = path.join(p.scratch, 'A', 'track-result.md');
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(report, `${RES}\n\nThe report.\n`);
  return p;
}

describe('pulse-check and a held task (PULSE-HOLD-1)', () => {
  it('a held delivered track is SILENT with exit 0; --include-owner names it once in a HELD line', () => {
    const p = delivered({ reason: 'owner: leave it alone until Monday', from: OLD_ISO });
    const r = p.run('pulse-check', '--scratchpad', p.scratch);
    expect(r.out).toBe('SILENT\n');
    expect(r.code).toBe(0);
    const o = p.run('pulse-check', '--scratchpad', p.scratch, '--include-owner');
    expect(o.out).not.toContain('RECEIVE A');
    expect(o.out.split('\n').filter((l) => l.startsWith('HELD: '))).toEqual([
      'HELD: A (owner: leave it alone until Monday). Not reported until ravenseat pulse-check --unhold <id>.',
    ]);
  });

  it('--hold sets the hold, --unhold clears it and RECEIVE comes back', () => {
    const p = delivered();
    expect(p.run('pulse-check', '--scratchpad', p.scratch).out).toContain('RECEIVE A');
    const h = p.run('pulse-check', '--hold', 'A', '--reason', 'the owner holds it');
    expect(h.code).toBe(0);
    expect(h.out).toMatch(/^HELD A: the owner holds it\./);
    expect(p.queue().tasks[0].hold).toMatchObject({ reason: 'the owner holds it' });
    expect(p.run('pulse-check', '--scratchpad', p.scratch).out).toBe('SILENT\n');
    const u = p.run('pulse-check', '--unhold', 'A');
    expect(u.out).toMatch(/^UNHELD A/);
    expect(p.queue().tasks[0].hold).toBeUndefined();
    const r = p.run('pulse-check', '--scratchpad', p.scratch);
    expect(r.code).toBe(EXIT_ACTION);
    expect(r.out).toContain('RECEIVE A');
  });

  it('--hold needs a reason and an open task', () => {
    const p = delivered();
    const noReason = p.run('pulse-check', '--hold', 'A');
    expect(noReason.code).toBe(2);
    expect(noReason.err).toMatch(/--hold needs --reason/);
    const unknown = p.run('pulse-check', '--hold', 'NOPE', '--reason', 'x');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toMatch(/no task NOPE/);
    expect(p.queue().tasks[0].hold).toBeUndefined();
  });
});

describe('the hold helpers', () => {
  it('holdOf: an open task with a reason; never a done task or an empty reason', () => {
    expect(B.holdOf({ id: 'A', status: 'running', hold: { reason: ' wait ', from: OLD_ISO } })).toEqual({ reason: 'wait', from: OLD_ISO });
    expect(B.holdOf({ id: 'A', status: 'done', hold: { reason: 'wait' } })).toBeNull();
    expect(B.holdOf({ id: 'A', status: 'waiting', hold: { reason: '  ' } })).toBeNull();
    expect(B.holdOf({ id: 'A', status: 'waiting', hold: 'yes' })).toBeNull();
    expect(B.heldTasks({ tasks: [{ id: 'A', status: 'review', hold: { reason: 'r' } }, { id: 'B', status: 'waiting' }] })).toEqual([
      { id: 'A', reason: 'r', from: null },
    ]);
  });

  it('withoutHeld drops the items whose head names a held task, and only those', () => {
    const items = ['RECEIVE A: x. Next: y', 'STUCK gate-red A: z', 'SILENT AB: q', 'START 1 task(s) can start (A)'];
    const r = PC.withoutHeld(items, new Set(['A']));
    expect(r.items).toEqual(['SILENT AB: q', 'START 1 task(s) can start (A)']);
    expect(r.hidden).toHaveLength(2);
    expect(PC.withoutHeld(items, new Set()).items).toBe(items);
    expect(PC.heldLine([])).toBeNull();
  });

  it('parseArgs: --reason only with --hold, never --hold and --unhold together', () => {
    expect(PC.parseArgs(['--reason', 'x']).error).toMatch(/--reason goes with --hold/);
    expect(PC.parseArgs(['--hold', 'A', '--unhold', 'A']).error).toMatch(/two commands/);
    expect(PC.parseArgs(['--hold', 'A', '--reason', 'why'])).toMatchObject({ hold: 'A', reason: 'why' });
  });
});

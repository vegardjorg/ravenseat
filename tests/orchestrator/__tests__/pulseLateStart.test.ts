// =============================================================
// pulseLateStart.test.ts: PARK-MERGE-1B, the ACTION LATE START line on the pulse path (cli/pulseCheck.mjs).
//
// Why (review 16.12): an agent that starts late on an auto-parked task whose file another task took meanwhile keeps
// its park with parked.reclaim, and lib/autoUnblock.js says so once (the reclaim mark keeps the next pulse quiet). As a
// display line it came after SILENT with exit 0, so `wait --pulse` slept through it and the orchestrator never learned
// a live agent works on contested files. Locked: a tick whose only event is that late start gives ACTION: 1 and exit 13,
// also when the task is held; the next tick does not say it again.
// Runs ravenseat.mjs against a temporary queue and repo. Never the main repo.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const OLD_ISO = ago(180);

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
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: OLD_ISO,
  branch: `queue/${id}`,
  started: OLD_ISO,
  review_items: [],
  ...extra,
});

function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-late-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  // R: delivered, its agent reserved before the auto park and started after it; W: holds lib/shared.ts now.
  const r = task('R', { owned_files: ['lib/shared.ts', 'lib/R.ts'], delivered: ago(150) });
  const w = task('W', { status: 'running', started: ago(5), owned_files: ['lib/shared.ts'] });
  const { file: queueFile } = seedQueue(folder, { tasks: [r, w], projects: {}, now: OLD_ISO, extra: { limits: {}, next_migr: 3600 } });
  // The auto park and the attempts are state no add writes (validate refuses the reserved label): set after the seed.
  const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  const R = q.tasks.find((t: Task) => t.id === 'R');
  R.parked = { by: 'auto-unblock', at: ago(60), reason: 'waits on q1', wait_on: ['q1'], wait_kind: 'owner' };
  R.attempts = [{ id: 'a2', state: 'running', reserved: ago(120), started: ago(10) }];
  q.tasks.find((t: Task) => t.id === 'W').attempts = [{ id: 'w1', state: 'running', reserved: ago(5), started: ago(5) }];
  fs.writeFileSync(queueFile, JSON.stringify(q, null, 2));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', locks: { mode: 'hard' } }));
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
    const x = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: x.status, out: x.stdout ?? '', err: x.stderr ?? '' };
  };
  const queue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  return { run, queue };
}

describe('PARK-MERGE-1B: ACTION LATE START wakes the pulse', () => {
  it('a tick whose only event is a late-start wait gives ACTION: 1 and exit 13, once', () => {
    const p = project();
    const first = p.run('pulse-check');
    expect(first.err).not.toMatch(/TypeError|ReferenceError/);
    expect(first.out.split('\n')[0]).toBe('ACTION: 1');
    expect(first.out).toMatch(/^ACTION LATE START R: its agent \(attempt a2, started .*\) started after the auto park .*W/m);
    expect(first.code).toBe(13);
    expect(p.queue().tasks.find((t: Task) => t.id === 'R').parked).toMatchObject({ by: 'auto-unblock', reclaim: { with: 'W' } });
    // Said once: the reclaim mark keeps the next tick from asking again.
    const second = p.run('pulse-check');
    expect(second.out).not.toMatch(/ACTION LATE START/);
  });

  it('a held task still gets its one ACTION LATE START (the reclaim mark is set either way, so it is never shown later)', () => {
    const p = project();
    const held = p.run('pulse-check', '--hold', 'R', '--reason', 'leave it');
    expect(held.out).toMatch(/^HELD R:/m);
    const first = p.run('pulse-check');
    expect(first.out).toMatch(/^ACTION LATE START R: /m);
    expect(first.code).toBe(13);
  });
});

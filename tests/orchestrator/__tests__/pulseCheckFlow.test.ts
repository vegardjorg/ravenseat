// =============================================================
// pulseCheckFlow.test.ts: PULSE-IDLE-1 on the pulse path (cli/pulseCheck.mjs with lib/pulseJammed.js).
//
// Why: on 14.12-15.12 the queue stood idle for hours with free slots, waiting tasks and 0 startable, because a task
// merged PARTIAL sat in review with no agent and kept its files; pulse-check said SILENT every tick.
// Locks: a review task (partial, merged, no agent) that owns the file two waiting tasks need gives
// `JAMMED <id>: ... Next: ravenseat resume <id> --reason context` and exit 13; parked, it gives no JAMMED line.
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
const OLD_ISO = new Date(Date.now() - 5 * 3600_000).toISOString();
const MERGED_ISO = new Date(Date.now() - 4 * 3600_000).toISOString();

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
  added_at: OLD_ISO,
  migr_block: null,
  review_items: [],
  ...extra,
});

// Merged in part, nothing runs, one review item still open (so PARTIAL-RELEASE-1 does not release its claim).
const holder = (extra: Partial<Task> = {}) =>
  task('CUT-B', {
    status: 'review',
    owned_files: ['lib/shared.ts'],
    branch: 'queue/CUT-B',
    started: OLD_ISO,
    delivered: OLD_ISO,
    delivered_partial: true,
    merge_commit: 'abc1234',
    t_merge: MERGED_ISO,
    attempts: [{ id: 'a1', state: 'ended', round: 1, reserved: OLD_ISO, started: OLD_ISO, ended: OLD_ISO }],
    review_items: [{ id: 'r1', status: 'open', text: 'the rest of the cut' }],
    ...extra,
  });

function project(tasks: Task[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-jammed-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', '--', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  seedQueue(folder, { tasks, projects: {}, now: OLD_ISO, extra: { limits: {}, next_migr: 3600 } });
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
  return { run };
}

const waiters = () => [task('W-1', { owned_files: ['lib/shared.ts'] }), task('W-2', { owned_files: ['lib/shared.ts', 'lib/w2.ts'] })];

describe('PULSE-IDLE-1: pulse-check names a review task with no agent that jams the queue', () => {
  it('JAMMED with the resume command and exit 13; parked, no JAMMED', () => {
    const p = project([holder(), ...waiters()]);
    const r = p.run('pulse-check');
    expect(r.err).not.toMatch(/TypeError|ReferenceError/);
    expect(r.out).toMatch(/^ACTION: \d+\n/);
    expect(r.out).toMatch(
      /^JAMMED CUT-B: in review with no agent, holds 1 file\(s\) that block 2 waiting task\(s\) \(W-1, W-2\)\. Next: ravenseat resume CUT-B --reason context/m,
    );
    expect(r.code).toBe(13);

    const parked = project([holder({ parked: { by: 'owner', at: OLD_ISO, reason: 'owner later' } }), ...waiters()]);
    expect(parked.run('pulse-check').out).not.toMatch(/JAMMED/);
  });
});

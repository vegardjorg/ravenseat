// End-to-end smoke (AUD-B4-3): `edit --json` from a track worktree cannot set the owner stamp, the fix-round record, the
// review items, the wiring, the blockers or the park state; the main session still can. A --json value that is not a
// plain object is refused for every caller.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { seedQueue } from './helpers/seedQueue';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
let root = '';
let folder = '';
let track = '';
let env: NodeJS.ProcessEnv = {};
const run = (cwd: string, cmd: string, args: string[]) =>
  new Promise<{ status: number | null; out: string }>((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env });
    let out = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.on('error', reject);
    p.on('close', (status) => resolve({ status, out }));
  });
const ravenseat = (cwd: string, ...args: string[]) => run(cwd, process.execPath, [QUEUE, ...args]);
const find = (id: string) =>
  (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Record<string, unknown>[]).find((o) => o.id === id)!;
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'ui',
  class: 'K',
  value: 5,
  content_min: 90,
  mission: `scripts/.queue/mission/${id}.md`,
  status: 'waiting',
  depends_on: [],
  waiting_on: [],
  owned_files: [],
  owner_db: [],
  shared_patch: [],
  ...extra,
});

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-edit-deny-'));
  folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'no-config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  expect((await ravenseat(root, 'init')).status).toBe(0);
  seedQueue(folder, { tasks: [task('T-1', { review_items: [{ id: 'r1' }] }), task('T-2')] });
  // A track worktree: the cwd on a queue/<id> branch.
  track = path.join(root, 'track');
  fs.mkdirSync(track);
  const git = (...g: string[]) => run(track, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...g]);
  expect((await git('init', '-q', '-b', 'queue/T-1')).status).toBe(0);
  expect((await git('commit', '-q', '--allow-empty', '-m', 'x')).status).toBe(0);
}, 30_000);
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('edit --json: track-denied fields and a plain object only', () => {
  it('a track cannot clear its review items or set the owner stamp; the main session can set them', async () => {
    const r = await ravenseat(track, 'edit', 'T-1', '--json', '{"review_items":[],"added_by":"owner"}', '--by', 'T-1');
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/track worktree .*cannot set added_by, review_items/);
    expect(find('T-1').review_items).toEqual([{ id: 'r1' }]);
    expect(find('T-1').added_by).toBeUndefined();
    // A field a track may still set goes through from the worktree.
    expect((await ravenseat(track, 'edit', 'T-1', '--json', '{"value":3}', '--by', 'T-1')).status).toBe(0);
    expect(find('T-1').value).toBe(3);
    // The main session keeps every field.
    const m = await ravenseat(root, 'edit', 'T-1', '--json', '{"review_items":[],"resumed":1}', '--by', 'orchestrator');
    expect(m.status, m.out).toBe(0);
    expect(find('T-1').review_items).toEqual([]);
    expect(find('T-1').resumed).toBe(1);
  }, 60_000);

  it('a --json value that is null, an array or a string is refused and changes nothing', async () => {
    const before = JSON.stringify(find('T-2'));
    for (const bad of ['null', '[1,2]', '"x"', '5']) {
      const r = await ravenseat(root, 'edit', 'T-2', '--json', bad, '--by', 'orchestrator');
      expect(r.status, `${bad}: ${r.out}`).toBe(1);
      expect(r.out).toMatch(/--json must be an object/);
    }
    expect(JSON.stringify(find('T-2'))).toBe(before);
  }, 60_000);
});

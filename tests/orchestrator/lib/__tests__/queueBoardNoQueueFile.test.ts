// =============================================================
// queueBoardNoQueueFile.test.ts: a project without a queue file shows an empty board with the demo offer, not an error.
//
// Why: in a project where queue.json does not exist yet (no `ravenseat init`), the board answered /api/state with
// "Could not read the queue (ENOENT)" and the first-run demo offer never showed. A missing file is an empty queue in
// the board's read path (lib/stateFile.js readQueueOrEmpty); a broken file still errors, so a real fault is never
// hidden behind an empty board.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBoard } from './helpers/startBoard';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const SF = require('../../../../plugin/scripts/orchestrator/lib/stateFile.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

describe('readQueueOrEmpty (the board read path)', () => {
  it('a missing file is an empty queue, a broken file throws, a good file parses', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-noqueue-unit-'));
    try {
      const file = path.join(dir, 'queue.json');
      expect(SF.readQueueOrEmpty(file)).toEqual({ tasks: [] });
      expect(SF.mtimeOrZero(file)).toBe(0);
      fs.writeFileSync(file, '{ "tasks": [');
      expect(() => SF.readQueueOrEmpty(file)).toThrow();
      fs.writeFileSync(file, '{ "tasks": [{ "id": "A" }] }');
      expect(SF.readQueueOrEmpty(file).tasks).toHaveLength(1);
      expect(SF.mtimeOrZero(file)).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('only ENOENT means empty: any other read or stat error throws (fix round 1, finding 1)', () => {
    const file = path.join(os.tmpdir(), 'ravenseat-noqueue-injected', 'queue.json');
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const fail = () => {
        throw Object.assign(new Error(`injected ${code}`), { code });
      };
      const f = { readFileSync: fail, statSync: fail };
      expect(() => SF.readQueueOrEmpty(file, f)).toThrow(new RegExp(`injected ${code}`));
      expect(() => SF.mtimeOrZero(file, f)).toThrow(new RegExp(`injected ${code}`));
    }
    const enoent = () => {
      throw Object.assign(new Error('injected ENOENT'), { code: 'ENOENT' });
    };
    expect(SF.readQueueOrEmpty(file, { readFileSync: enoent })).toEqual({ tasks: [] });
    expect(SF.mtimeOrZero(file, { statSync: enoent })).toBe(0);
  });

  it('a directory at the queue file path throws, never an empty queue', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-noqueue-dir-'));
    try {
      const file = path.join(dir, 'queue.json');
      fs.mkdirSync(file);
      expect(() => SF.readQueueOrEmpty(file)).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

let root = '';
let folder = '';
let base = '';
let key = '';
let stop = async () => {};

const get = async (route: string) => {
  const r = await fetch(`${base}${route}`, { headers: { 'x-queue-key': key } });
  return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-board-noqueue-'));
  folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'queue.config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  fs.writeFileSync(path.join(root, 'queue.config.json'), '{ "mode": "full" }\n');
  // No `queue.mjs init`: the folder has no queue.json.
  ({ base, key, stop } = await startBoard(root, env));
}, 90_000);

afterAll(async () => {
  await stop();
  // A child the board started in the background (the Checks report) can hold the folder for a moment on Windows; a
  // leftover temp folder is not a test failure.
  try {
    if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* left for the OS temp cleanup */
  }
});

describe('a board without a queue file', () => {
  it('shows an empty board with the demo offer, and the statistics build', async () => {
    const r = await get('/api/state');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.demo).toMatchObject({ on: false, offer: true });
    const s = await get('/api/statistics');
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const since = await get('/api/since');
    expect(since.status, JSON.stringify(since.body)).toBe(200);
    // Nothing was created: reading is not init.
    expect(fs.existsSync(path.join(folder, 'queue.json'))).toBe(false);
  });

  // ARCHIVE-STAMP-1: the archived count behind the offer is read again when only a month file of the archive changes.
  it('a month file with an archived task takes the demo offer away, and it is back when the file is gone', async () => {
    const offer = async () => (await get('/api/state')).body.data.demo.offer;
    expect(await offer()).toBe(true);
    const months = path.join(folder, 'queue-archive');
    fs.mkdirSync(months);
    fs.writeFileSync(path.join(months, '2026-11.json'), JSON.stringify({ version: 1, tasks: [{ id: 'A-1', status: 'done' }] }));
    expect(await offer()).toBe(false);
    fs.rmSync(months, { recursive: true });
    expect(await offer()).toBe(true);
  });

  it('a broken queue file still errors', async () => {
    fs.writeFileSync(path.join(folder, 'queue.json'), '{ "tasks": [');
    const r = await get('/api/state');
    expect(r.status).toBe(503);
    expect(String(r.body.message)).toMatch(/Could not read the queue/);
  });
});

// =============================================================
// Smoke test for `ravenseat pick --area` and `ravenseat release` through the real entry (queue.mjs), on a copied git repo
// and a temporary queue folder. The rules themselves: ownArea.test.ts.
// =============================================================
import { afterAll, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';

const QUEUE = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-own-area-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('an area holds the ready task in it until it is released, and the running one is named and goes on', () => {
  const repo = path.join(root, 'repo');
  const folder = path.join(root, 'queue');
  copyRepo(repo, { branch: 'main', files: { 'src/auth/login.js': 'a\n', 'src/pay.js': 'b\n' }, message: 'start' });
  fs.mkdirSync(folder);
  const task = (id: string, file: string, status = 'waiting') => ({
    id, title: id, domain: 'app', class: 'K', status, value: 5, content_min: 30, migr_tens: 0, mission: 'm',
    depends_on: [], waiting_on: [], owned_files: [file], owner_db: [], shared_patch: [],
    ...(status === 'running' ? { started: new Date().toISOString() } : {}),
  });
  const file = path.join(folder, 'queue.json');
  fs.writeFileSync(file, JSON.stringify({
    created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 10, resolved: [],
    tasks: [task('IN', 'src/auth/login.js'), task('OUT', 'src/pay.js'), task('RUN', 'src/auth/token.js', 'running')],
  }));
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], {
      encoding: 'utf8', cwd: repo, windowsHide: true, env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: repo },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  const add = run('pick', '--area', 'src/auth/**', '--until', 'tomorrow');
  expect(add.out).toContain('You work in src/auth/** until ');
  expect(add.code).toBe(0);
  expect(add.out).toContain('1 ready task waits for it: IN. 1 is not affected.');
  expect(add.out).toContain('RUN (running) already has files there and goes on: src/auth/token.js');

  expect(run('start', 'IN').out).toContain('you work in src/auth/** until ');
  const next = run('next').out;
  expect(next).toMatch(/^OUT\s/m);
  expect(next).not.toMatch(/^IN\s/m);

  const row = JSON.parse(fs.readFileSync(file, 'utf8')).tasks.find((o: { area?: unknown }) => o.area);
  const free = run('release', row.id);
  expect(free.out).toContain('src/auth/** is free for the agents again');
  expect(free.code).toBe(0);
  expect(run('next').out).toMatch(/^IN\s/m);

  const bad = run('pick', '--area', 'src/auth/**', '--until', 'someday');
  expect(bad.code).toBe(1);
  expect(bad.out).toContain('--until');
}, 120_000);

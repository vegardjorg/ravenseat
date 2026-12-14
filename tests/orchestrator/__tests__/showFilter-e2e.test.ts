// =============================================================
// showFilter-e2e.test.ts: the CLI smoke for show's flag check and row filter (TOKEN-14, lib/showArgs.js).
//
// Why: `show --full --grep x` printed the whole table as if it were the answer (review 13.12 L06). The pure rules are
// in lib/__tests__/showArgs.test.ts; this file spawns queue.mjs against a seeded temporary queue, never the real one.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const QUEUE_MJS = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

describe('ravenseat show: unknown flags and --filter (TOKEN-14)', () => {
  let folder: string;
  const run = (...args: string[]) =>
    runNode(QUEUE_MJS, args, {
      cwd: folder,
      env: cleanEnv({ QUEUE_ROOT: folder, QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') }),
    });
  const task = (id: string, title: string) => ({ id, title, domain: 'x', class: 'K', mission: `Do ${id}.`, project: 'example', feature: 'f', content_min: 90 });

  beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'show-filter-'));
    seedQueue(folder, { tasks: [task('TOKEN-14', 'show filter'), task('TOKEN-8', 'add rules'), task('OTHER-1', 'something else')] });
  });
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

  it('show --full --grep x exits 2 with one line and no table', () => {
    const r = run('show', '--full', '--grep', 'x');
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^show: unknown flag --grep .*Example: ravenseat show --filter TOKEN/);
  });

  it('show --filter TOKEN prints only the matching rows; zero hits print the count and the filter', () => {
    const r = run('show', '--filter', 'TOKEN');
    expect(r.code, r.out).toBe(0);
    expect(r.stdout).toMatch(/^TOKEN-14\s/m);
    expect(r.stdout).toMatch(/^TOKEN-8\s/m);
    expect(r.stdout).not.toContain('OTHER-1');
    expect(r.stdout).toContain('show --filter "TOKEN": 2 of 3 row(s) match.');
    const none = run('show', '--full', '--filter', 'zzzqq');
    expect(none.code).toBe(0);
    expect(none.stdout.trim()).toBe('show: 0 of 3 row(s) match --filter "zzzqq".');
  });
});

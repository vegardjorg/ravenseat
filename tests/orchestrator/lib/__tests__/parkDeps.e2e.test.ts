/* e2e-ok: runs queue.mjs add, edit and park in a temporary folder (the CLI call sites of PARK-DEP-CHECK-1) */
// =============================================================
// parkDeps.e2e.test.ts: PARK-DEP-CHECK-1 through the CLI (queue.mjs against a seeded queue in a temporary folder).
//
// The pure checks are in parkDeps.test.ts; this file proves the wiring: add refuses a dependency on a parked task and
// passes with --reason (the reason in the remarks), edit the same, and park prints the tasks that now wait on it.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

type Task = { id: string; depends_on?: string[]; remarks?: string[]; parked?: { reason?: string } };

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const PARKED = { by: 'owner', at: '2026-12-14T00:00:00.000Z', reason: 'scope freeze' };
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'core',
  class: 'K',
  mission: `Do ${id}`,
  project: 'example',
  feature: 'Parking',
  ...extra,
});

describe('PARK-DEP-CHECK-1 through the CLI', () => {
  let folder: string;
  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: { ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: x.stdout ?? '', error: x.stderr ?? '' };
    }
  }
  const taskIn = (id: string): Task | undefined =>
    (JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find((x) => x.id === id);

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'park-deps-'));
    seedQueue(folder, { tasks: [task('EX-1', { parked: PARKED }), task('EX-2'), task('EX-3')] });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('add refuses a dependency on a parked task, and passes with --reason, recording it in the remarks', () => {
    const json = JSON.stringify(task('EX-4', { depends_on: ['EX-1'] }));
    const refused = run(['add', '--json', json]);
    expect(refused.code).not.toBe(0);
    expect(refused.error).toMatch(/waits on the parked task EX-1 \(parked: scope freeze\)/);
    expect(taskIn('EX-4')).toBeUndefined();
    const passed = run(['add', '--json', json, '--reason', 'waits for the freeze to lift']);
    expect(passed.code, passed.error).toBe(0);
    expect(taskIn('EX-4')?.remarks?.join('\n')).toMatch(/waits on a parked task on purpose \(--reason\): waits for the freeze to lift/);
  });

  it('edit refuses a new dependency on a parked task, and passes with --reason, recording it in the remarks', () => {
    const json = JSON.stringify({ depends_on: ['EX-1'] });
    const refused = run(['edit', 'EX-2', '--json', json]);
    expect(refused.code).not.toBe(0);
    expect(refused.error).toMatch(/waits on the parked task EX-1/);
    expect(taskIn('EX-2')?.depends_on ?? []).toEqual([]);
    const passed = run(['edit', 'EX-2', '--json', json, '--reason', 'deliberate']);
    expect(passed.code, passed.error).toBe(0);
    expect(taskIn('EX-2')?.depends_on).toEqual(['EX-1']);
    expect(taskIn('EX-2')?.remarks?.join('\n')).toMatch(/on purpose \(--reason\): deliberate/);
  });

  it('park prints the tasks that now wait on the parked one', () => {
    seedQueue(folder, { tasks: [task('EX-1'), task('EX-2', { depends_on: ['EX-1'] }), task('EX-3', { depends_on: ['EX-2'] })] });
    const p = run(['park', 'EX-1', '--reason', 'later', '--by', 'owner']);
    expect(p.code, p.error).toBe(0);
    expect(p.out).toMatch(/Now waits on parked EX-1: EX-2; it cannot start until/);
    expect(p.out).toMatch(/Now waits on parked EX-1: EX-3 \(through EX-2\)/);
  });
});

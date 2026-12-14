/* e2e-ok: runs queue.mjs apply in a temporary folder (the undo coverage lines before and after the run, through the real CLI) */
// =============================================================
// applyUndoGroup.e2e.test.ts: the smoke of APPLY-UNDO-1 through `queue.mjs apply --file --by owner`: before the run it
// names the operations undo does not fully cover, and after it says Applied / Failed / Not run, Undo available and
// Manual reversal; a batch that stops part-way is said not to be one unit. The logic is unit tested in
// applyUndoGroup.test.ts.
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const ISO = '2026-12-14T12:00:00.000Z';
const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, domain: 'w', class: 'K', status: 'waiting', mission: 'x', title: id, ...extra });

describe('queue.mjs apply: what undo covers (against a copy)', () => {
  let folder: string;
  function run(args: string[]): { code: number; out: string; error: string } {
    const env: Record<string, string | undefined> = { ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') };
    delete env.RAVENSEAT_CHANGE_GROUP;
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], { env, cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: x.stdout ?? '', error: x.stderr ?? '' };
    }
  }
  const opsFile = (ops: unknown) => {
    const f = join(folder, 'ops.json');
    writeFileSync(f, JSON.stringify(ops));
    return f;
  };
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-apply-undo-'));
    seedQueue(folder, {
      tasks: [task('SB-1'), task('SB-2'), task('SB-3', { status: 'review' })],
      projects: { warehouse: { title: 'Warehouse', prefixes: ['SB-'] } },
      now: ISO,
      extra: { next_migr: 1000 },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('names a set before the run and in the summary, beside the edit undo covers', () => {
    const r = run(['apply', '--file', opsFile([{ op: 'edit', id: 'SB-1', json: { priority_bonus: 5 } }, { op: 'set', id: 'SB-2', status: 'proposed' }]), '--by', 'owner']);
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Undo: 1 of 2 operations can be rolled back by undo');
    expect(r.out).toContain('Manual reversal (1): 2. SB-2 set');
    expect(r.out.indexOf('Manual reversal (1)')).toBeLessThan(r.out.indexOf('Applied 1. SB-1'));
    expect(r.out).toContain('Applied 2, Failed 0, Not run 0.');
    expect(r.out).toContain('Undo available: 1 (1. SB-1 edit)');
  });

  it('a batch that stops part-way says Failed, Not run and that it is not one unit', () => {
    const r = run(['apply', '--file', opsFile([{ op: 'edit', id: 'SB-1', json: { priority_bonus: 5 } }, { op: 'cancel', id: 'SB-3' }, { op: 'edit', id: 'SB-2', json: { priority_bonus: 6 } }]), '--by', 'owner']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Applied 1, Failed 1, Not run 1.');
    expect(r.out).toContain('Failed: 2. SB-3 cancel');
    expect(r.out).toContain('Not run: 3. SB-2 edit');
    expect(r.out).toContain('stopped at operation 2: it is not one unit');
  });
});

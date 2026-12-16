/* e2e-ok: runs queue.mjs apply in a temporary folder (the undo coverage lines before and after the run, through the real CLI) */
// =============================================================
// applyUndoGroup.e2e.test.ts: the smoke of APPLY-UNDO-1 through `queue.mjs apply --file --by owner`: before the run it
// names the operations undo does not fully cover, and after it says Applied / Failed / Not run, Undo available and
// Manual reversal; a batch that stops part-way is said not to be one unit. The logic is unit tested in
// applyUndoGroup.test.ts.
// =============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  // KS-S7-REST-1 (cicd-RV5 #3): a batch past CHANGELOG_MAX (20) through the real child runs, then a separate undo: the
  // group file holds the entries the trim archived, so every field comes back, not only the last 20.
  it('more than 20 operations through apply, then a separate undo restores every field', () => {
    const before = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    const ops = Array.from({ length: 22 }, (_, i) => ({ op: 'edit', id: `SB-${(i % 2) + 1}`, json: { priority_bonus: i + 1 } }));
    const a = run(['apply', '--file', opsFile(ops), '--by', 'owner']);
    expect(a.code, a.out + a.error).toBe(0);
    expect(a.out).toContain('Applied 22, Failed 0, Not run 0.');
    const mid = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    expect(mid.changelog).toHaveLength(20);
    expect(mid.tasks.find((t: { id: string }) => t.id === 'SB-1').priority_bonus).toBe(21);
    expect(mid.tasks.find((t: { id: string }) => t.id === 'SB-2').priority_bonus).toBe(22);
    const u = run(['undo', '--by', 'owner']);
    expect(u.code, u.out + u.error).toBe(0);
    const after = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    for (const id of ['SB-1', 'SB-2', 'SB-3']) {
      const was = before.tasks.find((t: { id: string }) => t.id === id);
      const now = after.tasks.find((t: { id: string }) => t.id === id);
      expect(now, id).toEqual(was);
    }
  });
});

// cleanupSweepParts.test.ts: the small parts of cli/cleanupSweep.mjs the CLEANUP-1 review found untested: sweepAllowed
// (its VITEST/off switch keeps a test's pulse from sweeping the real repo), taskByBranch (a stored branch name protects
// its task too) and keptAfterUnlink (a worktree kept after its links went is listed). Pure: no process, no file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { contextFor, sweepAllowed, taskByBranch, keptAfterUnlink } from '../../../../plugin/scripts/orchestrator/cli/cleanupSweep.mjs';

describe('sweepAllowed', () => {
  it('off anywhere; under the test runner only with on; outside it by default', () => {
    expect(sweepAllowed({})).toBe(true);
    expect(sweepAllowed({ QUEUE_CLEANUP_SWEEP: 'off' })).toBe(false);
    expect(sweepAllowed({ QUEUE_CLEANUP_SWEEP: ' OFF ' })).toBe(false);
    expect(sweepAllowed({ VITEST: 'true' })).toBe(false);
    expect(sweepAllowed({ VITEST: 'true', QUEUE_CLEANUP_SWEEP: 'on' })).toBe(true);
    expect(sweepAllowed({ VITEST: 'true', QUEUE_CLEANUP_SWEEP: 'off' })).toBe(false);
  });
});

describe('taskByBranch', () => {
  it('maps <prefix><id> and a stored branch name to the task', () => {
    const a = { id: 'A-1', status: 'running', branch: 'feature/a-1' };
    const b = { id: 'B-2', status: 'review' };
    const m = taskByBranch({ prefix: 'queue/', tasks: [a, b, { status: 'running' }, null] });
    expect(m.get('queue/A-1')).toBe(a);
    expect(m.get('feature/a-1')).toBe(a);
    expect(m.get('queue/B-2')).toBe(b);
    expect(m.size).toBe(3);
  });

  it('cicd-RV45: an ended task whose stored branch equals an active task\'s branch never takes the name, in either order', () => {
    const live = { id: 'A-1', status: 'running' };
    const ended = { id: 'OLD-1', status: 'done', branch: 'queue/A-1' };
    expect(taskByBranch({ prefix: 'queue/', tasks: [live, ended] }).get('queue/A-1')).toBe(live);
    expect(taskByBranch({ prefix: 'queue/', tasks: [ended, live] }).get('queue/A-1')).toBe(live);
    // Between two ended tasks (or two active ones) the later one still wins, as before.
    const later = { id: 'OLD-2', status: 'cancelled', branch: 'queue/OLD-1' };
    expect(taskByBranch({ prefix: 'queue/', tasks: [ended, later] }).get('queue/OLD-1')).toBe(later);
  });
});

describe('keptAfterUnlink', () => {
  const out = () => ({ found: 0, remove: [], removed: [], kept: {} as Record<string, number>, error: null, note: null, stranded: [] as unknown[] });

  it('a refusal after the links went is kept and listed as stranded', () => {
    const o = out();
    keptAfterUnlink(o, '/w/x', { status: 'skipped', message: 'x: git worktree remove refused (busy); the links are removed', unlinked: ['node_modules'] });
    expect(o.kept).toEqual({ 'git worktree remove refused (busy); the links are removed': 1 });
    expect(o.stranded).toEqual([{ path: '/w/x', reason: 'git worktree remove refused (busy); the links are removed', unlinked: ['node_modules'] }]);
  });

  it('a keep with no link removed is only kept', () => {
    const o = out();
    keptAfterUnlink(o, '/w/y', { status: 'skipped', message: 'y: not merged', unlinked: [] });
    keptAfterUnlink(o, '/w/z', { status: 'skipped', message: 'z: not merged' });
    expect(o.kept).toEqual({ 'not merged': 2 });
    expect(o.stranded).toEqual([]);
  });
});

describe('contextFor (RESILIENCE-CLEANUP-1)', () => {
  it('merges archived tasks from queue-archive.json so ended archived worktrees are recognized', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-sweep-ctx-'));
    const prev = process.env.QUEUE_FOLDER;
    try {
      fs.writeFileSync(path.join(dir, 'queue.json'), '\uFEFF' + JSON.stringify({ tasks: [{ id: 'LIVE-1', status: 'running' }] }));
      fs.writeFileSync(
        path.join(dir, 'queue-archive.json'),
        JSON.stringify({ version: 1, tasks: [{ id: 'ARCH-1', status: 'cancelled', branch: 'queue/ARCH-1' }] }),
      );
      process.env.QUEUE_FOLDER = dir;
      const ctx = contextFor({ main: dir });
      expect(ctx.tasks?.map((t: { id: string }) => t.id)).toEqual(['LIVE-1', 'ARCH-1']);
      expect(taskByBranch(ctx).get('queue/ARCH-1')).toMatchObject({ id: 'ARCH-1', status: 'cancelled' });
    } finally {
      if (prev === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

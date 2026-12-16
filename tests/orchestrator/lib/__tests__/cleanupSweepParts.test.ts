// cleanupSweepParts.test.ts: the small parts of cli/cleanupSweep.mjs the CLEANUP-1 review found untested: sweepAllowed
// (its VITEST/off switch keeps a test's pulse from sweeping the real repo), taskByBranch (a stored branch name protects
// its task too) and keptAfterUnlink (a worktree kept after its links went is listed). Pure: no process, no file.
import { describe, it, expect } from 'vitest';
import { sweepAllowed, taskByBranch, keptAfterUnlink } from '../../../../plugin/scripts/orchestrator/cli/cleanupSweep.mjs';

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

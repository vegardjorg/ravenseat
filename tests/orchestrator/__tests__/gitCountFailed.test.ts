// =============================================================
// gitCountFailed.test.ts: receive and merge say what really happened, through the real CLI (QUEUE-FIX-2).
//
// Locks: (1) a `git rev-list --count` that fails is no empty delivery: receive and merge stop with the retry line and
// change nothing; (2) a receive gate run with no verdict (NOT COMPLETED, exit 3) is never called RED.
// The rules are unit tested in lib/__tests__/receiveGateTimeout.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, registerTempCleanup, RESULT, task } from './helpers/queueAttemptProject';

registerTempCleanup();

describe('a commit count git cannot make', () => {
  it('receive and merge stop with a retry line, never "no commits", and the task is as before', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const first = p.branch('A');
    const tip = p.g(['commit-tree', 'queue/A^{tree}', '-p', first, '-m', 'more work']);
    p.g(['update-ref', 'refs/heads/queue/A', tip]);
    p.report('A', RESULT('A'));
    // The tip is still readable, but the walk to the base meets a missing commit: rev-list --count fails.
    fs.rmSync(path.join(p.folder, 'repo', '.git', 'objects', first.slice(0, 2), first.slice(2)), { force: true });
    expect(p.g(['rev-parse', '--verify', 'refs/heads/queue/A'])).toBe(tip);
    expect(() => p.g(['rev-list', '--count', 'main..queue/A'])).toThrow();

    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.out + r.error).toContain('git could not count the commits of queue/A');
    expect(r.error).toMatch(/run \S+ receive A again/);
    expect(r.out + r.error).not.toMatch(/Nothing to receive|no commits/i);
    expect(p.find('A').status).toBe('running');

    p.patch('A', (o) => {
      o.status = 'review';
    });
    for (const flags of [[], ['--dry']]) {
      const m = p.run(['merge', 'A', '--without-fill', ...flags]);
      expect(m.out + m.error, flags.join(' ')).toContain('git could not count the commits of queue/A');
      expect(m.out + m.error, flags.join(' ')).not.toMatch(/no commits|already merged/);
      expect(p.find('A').status, flags.join(' ')).toBe('review');
    }
  }, 120_000);
});

describe('a receive gate run with no verdict', () => {
  it('says NOT COMPLETED in the output, the summary and the gates file, never RED', () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(0)"'] }, gateQueue: { maxWaitMin: 0.05 } });
    // Another run holds the only gate slot (a live pid: this test's own), so receive's gate run gives up its wait.
    const queue = path.join(p.folder, 'gq');
    fs.mkdirSync(path.join(queue, 'slot-0'), { recursive: true });
    fs.writeFileSync(
      path.join(queue, 'slot-0', 'holder.json'),
      JSON.stringify({ project: 'other', kind: 'quick', track: 'X', pid: process.pid, started: new Date().toISOString() }),
    );
    Object.assign(p.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queue });
    delete p.env.RAVENSEAT_GATE_PARENT;
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    // The last quick gate was a heavy one: a light run would not wait for the slot.
    fs.appendFileSync(p.timeLog, `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 500 })}\n`);
    const r = p.run(['receive', 'A']);
    const said = r.out.split('\n').filter((l) => l.startsWith('Gates NOT COMPLETED at '));
    expect(said.length, r.out + r.error).toBe(2); // where it happened, and the copy in the summary
    expect(r.out + r.error).not.toMatch(/Gates RED/);
    const file = path.join(p.scratch, 'gates-A.md');
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^# Quick gates for A at [0-9a-f]{12}: NOT COMPLETED \(exit 3\)/);
  }, 120_000);
});

// =============================================================
// machineMerge.e2e.test.ts: MACH-MERGE-1 through the real commands: receive asks the owner about a task built on another
// machine, and merge, merge --dry and merge --batch stop until the owner's yes. The rules are in lib/machineHold.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { project, registerTempCleanup, RESULT, SCRIPTS, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const QID = 'A.machine-merge';
const launched = (machine?: string) => ({
  status: 'running',
  attempts: [{ id: 'a1', state: 'running', round: 0, launched: { at: '2026-12-27T12:00:00.000Z', mode: 'local', ...(machine ? { machine } : {}) } }],
});

describe('a task built on another machine, with tracks.autoMerge on', () => {
  it('is asked about once, stops on no answer and on Do not merge, and merges on the owner\'s yes; one built here just merges', () => {
    const p = project([task('A', launched('mac-mini')), task('B', launched())], { tracks: { autoMerge: true } });
    p.g(['config', 'user.name', 'Queue Owner']); // a batch takes no task under a test identity
    p.g(['config', 'user.email', 'owner@company.no']);
    for (const id of ['A', 'B']) {
      p.branch(id);
      p.worktree(id);
      p.report(id, RESULT(id));
    }
    const merge = (id: string, ...more: string[]) => {
      const r = p.run(['merge', id, '--without-fill', ...more]);
      return { code: r.code, all: `${r.out}\n${r.error}` };
    };
    const inMain = (id: string) => p.g(['ls-tree', '--name-only', 'main']).split('\n').includes(`${id}.txt`);
    const question = () => (p.queue() as unknown as { question?: Record<string, unknown> }).question ?? {};

    const b = p.run(['receive', 'B']);
    expect(b.code, b.error).toBe(0);
    expect(b.out).not.toContain('another machine');
    expect(question()).toEqual({});
    const a = p.run(['receive', 'A']);
    expect(a.code, a.error).toBe(0);
    expect(a.out).toMatch(/^MERGE WAITS: A was built on another machine \(mac-mini\) and waits for the owner's answer to A\.machine-merge\./m);
    expect(Object.keys(question())).toEqual([QID]);
    expect(p.find('A').merge_waiting_on).toEqual([QID]);

    expect(merge('A')).toMatchObject({ code: 1, all: expect.stringMatching(/STOP: A was built on another machine \(mac-mini\) and waits/) });
    expect(merge('A', '--dry').all).toMatch(/A was built on another machine \(mac-mini\) and waits/);

    expect(p.run(['resolve', QID, '--choice', '2', '--by', 'owner']).code).toBe(0);
    expect(merge('A')).toMatchObject({ code: 1, all: expect.stringMatching(/STOP: A was built .* is "Do not merge"/) });
    expect(p.run(['merge', '--batch', '--plan', 'A', 'B']).out).toMatch(/^SOLO A: A was built .* is "Do not merge"/m);
    expect(p.run(['receive', 'A']).out).toMatch(/^MERGE WAITS: .* is "Do not merge"/m); // the answer stays
    // The step underneath, run by hand as receive's last line names it.
    const direct = spawnSync(process.execPath, [path.join(SCRIPTS, 'merge-track.mjs'), 'queue/A'], { encoding: 'utf8', env: p.env, cwd: p.repo });
    expect(`${direct.status} ${direct.stderr}`).toMatch(/^2 STOP: A was built .* is "Do not merge"/);
    expect(inMain('A')).toBe(false);

    expect(p.run(['resolve', QID, '--choice', '1', '--by', 'owner']).code).toBe(0);
    const yes = merge('A');
    expect(yes.code, yes.all).toBe(0);
    const local = merge('B');
    expect(local.code, local.all).toBe(0);
    expect([inMain('A'), inMain('B')]).toEqual([true, true]);
  }, 120_000);
});

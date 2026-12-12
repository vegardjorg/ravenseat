// =============================================================
// queueAttempt.test.ts: the attempt model through real queue.mjs and hook-time.mjs processes, against a temporary repo
// and a temporary queue (QUEUE_FOLDER, QUEUE_GIT). The pure rules are in lib/__tests__/attempt.test.ts.
//
// Split across files (TSP-5, TEST-SPLIT-1) so Vitest runs them across parallel workers instead of pinning one worker:
//   - queueAttempt.test.ts: reservation, TTL
//   - queueAttempt-hook.test.ts: running hook rows, takeover, add
//   - queueAttempt-records.test.ts: receive/attempt, ravenseat attempt
//   - queueAttempt-compat.test.ts: agents cannot edit attempts, compatibility
//   - queueAttemptReceive.test.ts: test round 2 (M2-M22, L1, L3)
//   - queueAttemptRounds*.test.ts: test round 3 & 4 (N1-N32, P1, P2, IN-16)
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  Attempt,
  RESULT,
  project,
  registerTempCleanup,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('reservation', () => {
  it('start reserves one attempt, with the base sha and the guard, and prints no attempt id', () => {
    const p = project([task('A')]);
    const r = p.run(['start', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/attempt|\ba1\b/i);
    const [x, ...rest] = p.find('A').attempts as Attempt[];
    expect(rest).toEqual([]);
    expect(x).toMatchObject({
      id: 'a1',
      client: 'claude',
      role: 'track',
      round: 0,
      state: 'reserved',
      base_sha: p.g(['rev-parse', 'main']),
      guard: { sandbox: false, network: 'hook', hooks: true },
      artifacts: { report: null, handover: null },
    });
    expect(Number.isNaN(Date.parse(String(x.reserved)))).toBe(false);
  });

  it('fill reserves too, and keeps the attempt out of queue-fill.json and stdout', () => {
    const p = project([task('A'), task('B')]);
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/attempt/i);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(p.find('B').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readFileSync(path.join(p.scratch, 'queue-fill.json'), 'utf8')).not.toMatch(/attempt/i);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A.md'), 'utf8')).not.toMatch(/attempt_id/);
  });

  it('fill --ids on a running task keeps a fresh reservation (new prompt files, no new attempt)', () => {
    const p = project([task('A')]);
    p.run(['fill']);
    const r = p.run(['fill', '--ids', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
  });

  it('resume reserves an attempt for the round', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', RESULT('A'));
    expect(p.run(['receive', 'A']).code).toBe(0);
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/attempt/i);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.round])).toEqual([
      ['a1', 'ended', 0],
      ['a2', 'reserved', 1],
    ]);
  });

  it('two concurrent starts of a task give one attempt (real processes)', async () => {
    const p = project([task('A')]);
    const runs = await p.concurrent([
      ['start', 'A'],
      ['start', 'A'],
      ['start', 'A'],
      ['start', 'A'],
    ]);
    // One wins the lock; for the rest the task is running already, so the existing status check refuses them.
    expect(runs.filter((r) => r.code === 0)).toHaveLength(1);
    for (const r of runs.filter((x) => x.code !== 0)) expect(r.error).toMatch(/status running/);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readdirSync(p.folder)).not.toContain('.lockState');
  });

  it('two concurrent fills of a task share one attempt (real processes)', async () => {
    const p = project([task('A')]);
    const runs = await p.concurrent([
      ['fill', '--ids', 'A'],
      ['fill', '--ids', 'A'],
    ]);
    for (const r of runs) expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readdirSync(p.folder)).not.toContain('.lockState');
  });

  it('two concurrent resumes of the same round give one new attempt (real processes)', async () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const runs = await p.concurrent([
      ['resume', 'A', '--reason', 'context', '--round', '1'],
      ['resume', 'A', '--reason', 'context', '--round', '1'],
    ]);
    for (const r of runs) expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'superseded'],
      ['a2', 'reserved', null],
    ]);
  });
});

describe('a reservation does not block', () => {
  it('after the TTL it reads as expired, and the next start takes a new attempt', () => {
    const p = project([task('A')], { attempts: { reservationTtlMin: 5 } });
    p.run(['fill']);
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(Date.now() - 6 * 60_000).toISOString();
    });
    const list = p.run(['attempt', 'list', 'A']);
    expect(list.code, list.error).toBe(0);
    expect(list.out).toMatch(/a1\s+expired/);
    // The stored state stays `reserved`: expiry is a reading.
    expect(p.find('A').attempts![0].state).toBe('reserved');
    const r = p.run(['fill', '--ids', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'expired'],
      ['a2', 'reserved', null],
    ]);
  });

  it('nor before the TTL: resume supersedes it', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.state)).toEqual(['ended', 'reserved']);
  });
});

// =============================================================
// fillReads.test.ts: an end-to-end smoke test of how much work `ravenseat fill` does around the queue lock (AUD-B1-4).
// One real queue.mjs fill in a temporary queue, with a --require preload (fixtures/fillReadsPreload.cjs) that counts the
// reads of queue.json and records whether the queue lock was held when the Claude setup fingerprint was made.
//
// Locks: a fill that starts three tasks makes the fingerprint once and outside the lock (it was once per started task,
// inside it), and reads queue.json a few times, not once per step (it was about 16 reads).
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { SCRIPTS, project, registerTempCleanup, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const PRELOAD = path.join(__dirname, 'fixtures', 'fillReadsPreload.cjs');

describe('fill around the queue lock (AUD-B1-4)', () => {
  it('a fill of three starts: one fingerprint, outside the lock, and few reads of queue.json', () => {
    const p = project([task('A'), task('B'), task('C')]);
    const out = path.join(p.folder, 'fill-reads.json');
    const r = spawnSync(process.execPath, ['--require', PRELOAD, path.join(SCRIPTS, 'queue.mjs'), 'fill'], {
      encoding: 'utf8',
      env: { ...p.env, FILL_READS_OUT: out, FILL_READS_ORCH: SCRIPTS },
      cwd: p.folder,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['running', 'running', 'running']);
    expect(p.find('A').claude_fp).toMatchObject({ dir: 'fake-claude' });
    const got = JSON.parse(fs.readFileSync(out, 'utf8'));
    console.log('PROBE', JSON.stringify(got));
    expect(got.fps).toEqual([{ locked: false }]);
    expect(got.reads).toBeLessThanOrEqual(8);
  }, 60_000);
});

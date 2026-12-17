// =============================================================
// fillReads.test.ts: an end-to-end smoke test of how often `ravenseat fill` reads queue.json (AUD-B1-4). One real
// queue.mjs fill in a temporary queue, with a --require preload (fixtures/fillReadsPreload.cjs) that counts the reads.
//
// Locks: a fill that starts three tasks reads queue.json once before the lock, once in it and once after it, plus the
// few helpers that read on their own (7 here; it was 20, about 22 ms each on the real 2.3 MB queue).
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { SCRIPTS, project, registerTempCleanup, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const PRELOAD = path.join(__dirname, 'fixtures', 'fillReadsPreload.cjs');

describe('fill reads queue.json a few times (AUD-B1-4)', () => {
  it('a fill of three starts reads queue.json at most 8 times', () => {
    const p = project([task('A'), task('B'), task('C')]);
    const out = path.join(p.folder, 'fill-reads.json');
    const r = spawnSync(process.execPath, ['--require', PRELOAD, path.join(SCRIPTS, 'queue.mjs'), 'fill'], {
      encoding: 'utf8',
      env: { ...p.env, FILL_READS_OUT: out },
      cwd: p.folder,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(['A', 'B', 'C'].map((id) => p.find(id).status)).toEqual(['running', 'running', 'running']);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).reads).toBeLessThanOrEqual(8);
  }, 60_000);
});

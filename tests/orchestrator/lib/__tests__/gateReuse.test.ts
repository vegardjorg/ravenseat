// =============================================================
// gateReuse.test.ts: the GF-6 measurement (lib/gateReuse.js): how many quick/full gate runs WOULD have been reused under
// rule (a), an earlier green clean run of the same kind and commands with the same tree, setup_hash and toolchain.
// Built from real gate rows (lib/timeLogRows.js gateRow).
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/gateReuse');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TL = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows');

const KEYS = { tree: 't1', setupHash: 's1', toolchain: 'c1' };
/** A green clean quick run of ['lint', 'test'] on commit a1, 10 s. */
const run = (o: Record<string, unknown> = {}) =>
  TL.gateRow({ kind: 'quick', gates: ['lint', 'test'], exit: 0, durationSec: 10, sha: 'a1', clean: true, ...KEYS, ...o });

describe('gateReuse (rule a)', () => {
  it('a second green clean run with the same keys is a hit, with its seconds; the first is not', () => {
    const m = R.gateReuse([run(), run({ sha: 'a2', durationSec: 12 })]);
    expect(m).toMatchObject({ total: 2, hits: 1, unknown: 0, sameSha: 0, flipped: 0, savedSec: 12 });
    expect(m.byKind.quick).toMatchObject({ total: 2, hits: 1 });
    expect(m.byKind.full).toMatchObject({ total: 0, hits: 0 });
  });

  it('a red earlier run is never a source; a red run after a green one is a hit that flipped', () => {
    expect(R.gateReuse([run({ exit: 1, failed: ['test'] }), run()]).hits).toBe(0);
    const m = R.gateReuse([run(), run({ exit: 1, failed: ['test'] })]);
    expect(m).toMatchObject({ hits: 1, flipped: 1 });
  });

  it('a dirty run is neither a source nor a hit', () => {
    expect(R.gateReuse([run({ clean: false }), run()]).hits).toBe(0);
    expect(R.gateReuse([run(), run({ clean: false })]).hits).toBe(0);
  });

  it('a changed tree, setup_hash or toolchain is a miss', () => {
    expect(R.gateReuse([run(), run({ tree: 't2' })]).hits).toBe(0);
    expect(R.gateReuse([run(), run({ setupHash: 's2' })]).hits).toBe(0);
    expect(R.gateReuse([run(), run({ toolchain: 'c2' })]).hits).toBe(0);
  });

  it('another kind or command set is a miss; the same commands in another order are the same set', () => {
    expect(R.gateReuse([run(), run({ kind: 'full' })]).hits).toBe(0);
    expect(R.gateReuse([run(), run({ gates: ['lint'] })]).hits).toBe(0);
    expect(R.gateReuse([run(), run({ gates: ['test', 'lint'] })]).hits).toBe(1);
  });

  it('a row without the fields counts as unknown; prechecks and other events are skipped', () => {
    const old = TL.gateRow({ kind: 'quick', gates: ['lint', 'test'], exit: 0, durationSec: 10, sha: 'a1', clean: true });
    const m = R.gateReuse([old, run(), run({ toolchain: null }), run({ kind: 'precheck' }), { event: 'compact' }]);
    expect(m).toMatchObject({ total: 3, hits: 0, unknown: 2 });
  });

  it('sameSha counts the hits whose source was the same commit (receive reuses those already)', () => {
    const m = R.gateReuse([run(), run(), run({ sha: 'a2' })]);
    expect(m).toMatchObject({ hits: 2, sameSha: 1 });
  });

  it('the health line', () => {
    const line = R.reuseLine(R.gateReuse([run(), run({ sha: 'a2', durationSec: 12.34 }), run(), TL.gateRow({ kind: 'full', gates: ['x'], exit: 0, durationSec: 1 })]));
    expect(line).toBe('Would reuse (GF-6 measurement): 2 of 4 runs, 22.3 s saved (1 same commit, 1 unknown)');
    expect(R.reuseLine(R.gateReuse([run(), run({ exit: 1 })]))).toMatch(/, 1 red on rerun\)$/);
  });
});

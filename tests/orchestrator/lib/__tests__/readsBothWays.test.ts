// =============================================================
// readsBothWays.test.ts: two tasks chosen in the same round are checked for a read overlap both ways (logic/select.js
// selectNext, logic/conflicts.js readsPart { sameRound }).
//
// Why: a task chosen in this round still has the status waiting, so its reads were skipped (HF-5 counts them only for a
// running or picked task). A writer chosen first held back the reader, but a reader chosen first let the writer start too.
// Pure logic only: no git, no process.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RC = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js');
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');

const NOW = Date.parse('2026-11-11T12:00:00.000Z');
const FILE = 'src/api.ts';
const task = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: id,
  domain: `d-${id}`,
  class: 'K',
  value: 5,
  content_min: 30,
  depends_on: [],
  waiting_on: [],
  mission: 'x',
  status: 'waiting',
  owned_files: [`${id}.txt`],
  ...over,
});
const active = (id: string, over: Record<string, unknown> = {}) =>
  task(id, { status: 'running', started: '2026-11-11T11:00:00.000Z', branch: `queue/${id}`, ...over });
const chosen = (tasks: object[]) =>
  SEL.selectNext({ created: '2026-01-01T00:00:00.000Z', limits: {}, resolved: [], tasks }, NOW).map((x: { id: string }) => x.id);

describe('one round: a read overlap is seen in either order', () => {
  it('the reader is chosen first: the writer waits', () => {
    expect(chosen([task('R', { reads: [FILE], value: 9 }), task('W', { owned_files: [FILE], value: 1 })])).toEqual(['R']);
  });

  it('the writer is chosen first: the reader waits', () => {
    expect(chosen([task('R', { reads: [FILE], value: 1 }), task('W', { owned_files: [FILE], value: 9 })])).toEqual(['W']);
  });

  it('two readers, and a reader next to a writer of another file, still start together', () => {
    expect(chosen([task('R1', { reads: [FILE], value: 9 }), task('R2', { reads: [FILE], value: 1 })])).toEqual(['R1', 'R2']);
    expect(chosen([task('R', { reads: [FILE], value: 9 }), task('W', { value: 1 })])).toEqual(['R', 'W']);
  });
});

describe('two separate rounds: as before', () => {
  it('a running or picked reader holds the writer back', () => {
    for (const status of ['running', 'picked'])
      expect(chosen([active('R', { status, reads: [FILE] }), task('W', { owned_files: [FILE] })])).toEqual([]);
  });

  it('a reader in review does not hold the writer back, a writer in review holds the reader back', () => {
    expect(chosen([active('R', { status: 'review', reads: [FILE] }), task('W', { owned_files: [FILE] })])).toEqual(['W']);
    expect(chosen([active('W', { status: 'review', owned_files: [FILE] }), task('R', { reads: [FILE] })])).toEqual([]);
  });

  it('a reader that only waits blocks nobody outside the round', () => {
    const w = task('W', { owned_files: [FILE] });
    const r = task('R', { reads: [FILE] });
    expect(RC.conflict(w, r)).toBeNull();
    expect(RC.blockers(w, [r, w], [])).toEqual([]);
  });
});

describe('start --force', () => {
  it('still passes a read overlap, either way', () => {
    const w = task('W', { owned_files: [FILE] });
    const r = task('R', { reads: [FILE] });
    expect(RC.forcedBlockers(w, [w, active('R', { reads: [FILE] })], [], { force: true })).toEqual([]);
    expect(RC.forcedBlockers(r, [r, active('W', { owned_files: [FILE] })], [], { force: true })).toEqual([]);
  });
});

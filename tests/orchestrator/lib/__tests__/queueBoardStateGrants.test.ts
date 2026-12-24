// =============================================================
// queueBoardStateGrants.test.ts: the board's state uses the one grant decision (GRANT-FILTER-2).
// - queue-board/data/state.mjs reviewFiles: a protected path the decision grants (lib/autoAgreed.js grantFor, while
//   merge.autoAgreed is on) is not on the owner-needed list; the grants in the remarks are listed with their reason;
// - grantRows: each grant becomes a "Decided for you" row with the reason and an undo command.
// Pure: no git, no process.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const load = () => import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));

const PROT = ['plugin/scripts/orchestrator/', 'plugin/hooks/', '.github/', 'package.json'];
const OWNED = 'plugin/scripts/orchestrator/lib/alpha.js';
const NEXT_TO = 'plugin/scripts/orchestrator/lib/beta.js';
const GRANTED = 'plugin/scripts/orchestrator/cli/gamma.mjs';
const GUARD = 'plugin/hooks/hook-push-guard.mjs';
const T = (extra: Record<string, unknown> = {}) => ({
  id: 'A',
  status: 'review',
  title: 'Board grants',
  mission: 'Change lib/alpha.js.',
  owned_files: [OWNED, GRANTED],
  started: '2026-12-13T10:00:00.000Z',
  remarks: [`2026-12-13T11:22:33.000Z files auto-granted (during the track, by auto-grant): ${GRANTED} [named in the mission]`],
  ...extra,
});

describe('reviewFiles (GRANT-FILTER-2)', () => {
  it('a plausible changed file is not owner-needed; the remark grant is listed with its reason', async () => {
    const { reviewFiles } = await load();
    const r = reviewFiles(T(), [OWNED, NEXT_TO, GRANTED, GUARD], { protectedPaths: PROT, config: {} });
    expect(r.files).toEqual([GUARD]);
    expect(r.files).not.toContain(NEXT_TO);
    expect(r.granted).toEqual([{ path: GRANTED, reason: 'named in the mission' }]);
    expect(r.pending).toEqual([{ path: NEXT_TO, reason: `next to the owned file ${OWNED}` }]);
  });

  it('merge.autoAgreed off: the owner adds the plausible file, and the grants on record still show', async () => {
    const { reviewFiles } = await load();
    const r = reviewFiles(T(), [NEXT_TO, GUARD], { protectedPaths: PROT, config: { merge: { autoAgreed: false } } });
    expect(r.files).toEqual([NEXT_TO, GUARD]);
    expect(r.granted.map((g: { path: string }) => g.path)).toEqual([GRANTED]);
    expect(r.pending).toEqual([]);
  });
});

describe('grantRows (GRANT-FILTER-2)', () => {
  it('a granted file reads as a Decided for you row with the reason, its time and an undo command', async () => {
    const { reviewFiles, grantRows } = await load();
    const task = T();
    const rows = grantRows(task, reviewFiles(task, [NEXT_TO], { protectedPaths: PROT, config: {} }));
    expect(rows).toHaveLength(2);
    const [granted, pending] = rows;
    expect(granted).toMatchObject({ source: 'auto-grant', id: 'A', category: 'Files', why: 'named in the mission', at: '2026-12-13T11:22:33.000Z' });
    expect(granted.what).toContain(GRANTED);
    expect(granted.undo_parts.cli).toBe(`ravenseat edit A --files ${OWNED}`);
    expect(pending.what).toContain('not added yet');
    expect(pending.at).toBe('2026-12-13T10:00:00.000Z');
    expect(pending.undo_parts.cli).toBeNull();
    expect(pending.undo_parts.note).toContain(`ravenseat edit A --add-files ${NEXT_TO}`);
  });

  it('the time is the grant\'s own, not that of an earlier remark that quotes one', async () => {
    const { reviewFiles, grantRows } = await load();
    const [record] = T().remarks as string[];
    const task = T({ remarks: [record.replace('2026-12-13T11:22:33.000Z ', '2026-12-13T09:00:00.000Z (from hook:bot) '), record] });
    const [row] = grantRows(task, reviewFiles(task, [], { protectedPaths: PROT, config: {} }));
    expect(row.at).toBe('2026-12-13T11:22:33.000Z');
  });

  it('no grants, no rows; a task without an id gives none', async () => {
    const { grantRows } = await load();
    expect(grantRows(T({ remarks: [] }), { granted: [], pending: [] })).toEqual([]);
    expect(grantRows({}, { granted: [{ path: GRANTED, reason: 'x' }] })).toEqual([]);
  });
});

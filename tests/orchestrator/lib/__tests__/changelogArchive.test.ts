// =============================================================
// changelogArchive.test.ts: the changelog archive (lib/changelogArchive.js, LOG-CHANGELOG-1).
//
// Locks: an array-to-array change is written as { added, removed } and keeps every added and removed item (repeats
// counted); every other change is written as it is; rows land in the month file of the month they were written in; a
// rotation and later writes never remove an old row; the month files belong to the 'changelog-archive' family.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive.js') as any;
const FAM = require('../../../../plugin/scripts/orchestrator/lib/store/families.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-clarchive-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const NOV = Date.parse('2026-11-20T10:00:00.000Z');
const DEC = Date.parse('2026-12-02T10:00:00.000Z');
const JAN = Date.parse('2027-01-03T10:00:00.000Z');
const rows = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
/** Appends at `now` and dates the file to that moment, as a real write then would. */
function writeAt(now: number, entries: object[]) {
  CA.appendDropped(dir, entries, { now });
  fs.utimesSync(CA.archiveFile(dir), now / 1000, now / 1000);
}
const entry = (nr: number, changes: object[]) => ({ nr, at: new Date(NOV).toISOString(), by: 'agent', action: 'review-item', changes });

describe('compactChange', () => {
  it('writes an array change as { added, removed } and keeps every moved item, repeats counted', () => {
    const a = { id: 'R1', text: 'one' };
    const b = { id: 'R2', text: 'two' };
    const c = { id: 'R3', text: 'three' };
    const out = CA.compactChange({ id: 'T-1', field: 'review_items', before: [a, b, b], after: [a, b, c, c] });
    expect(out).toEqual({ id: 'T-1', field: 'review_items', added: [c, c], removed: [b] });
    expect(out).not.toHaveProperty('before');
    expect(out).not.toHaveProperty('after');
  });

  it('from an empty array and to an empty array keeps all items', () => {
    expect(CA.compactChange({ id: 'T', field: 'f', before: [], after: [1, 2] })).toEqual({ id: 'T', field: 'f', added: [1, 2], removed: [] });
    expect(CA.compactChange({ id: 'T', field: 'f', before: ['x', 'y'], after: [] })).toEqual({ id: 'T', field: 'f', added: [], removed: ['x', 'y'] });
  });

  it('keeps an order-only change whole: the same items in a new order (focus.order) have no delta (AUD-B4-2)', () => {
    const order = { id: 'focus', field: 'order', before: ['A', 'B', 'C'], after: ['C', 'A', 'B'] };
    expect(CA.compactChange(order)).toEqual(order);
    // Unchanged arrays still compact to an empty delta.
    expect(CA.compactChange({ id: 'T', field: 'f', before: [1], after: [1] })).toEqual({ id: 'T', field: 'f', added: [], removed: [] });
  });

  it('leaves every change that is not array to array as it is', () => {
    const text = { id: 'T', field: 'status', before: 'queued', after: 'done' };
    const fromNull = { id: 'T', field: 'review_items', before: null, after: [{ id: 'R1' }] };
    expect(CA.compactChange(text)).toBe(text);
    expect(CA.compactChange(fromNull)).toBe(fromNull);
  });

  it('compacts the changes of an entry and keeps its other fields', () => {
    const e = entry(7, [{ id: 'T', field: 'tags', before: ['a'], after: ['a', 'b'] }]);
    expect(CA.compactEntry(e)).toEqual({ ...e, changes: [{ id: 'T', field: 'tags', added: ['b'], removed: [] }] });
    expect(e.changes[0]).toHaveProperty('before'); // the queue's own entry is never changed
  });
});

describe('appendDropped', () => {
  it('appends compacted rows to changelog-archive.jsonl', () => {
    writeAt(DEC, [entry(1, [{ id: 'T', field: 'tags', before: ['a'], after: ['b'] }]), entry(2, [])]);
    const got = rows(CA.archiveFile(dir));
    expect(got.map((r) => r.nr)).toEqual([1, 2]);
    expect(got[0].changes[0]).toEqual({ id: 'T', field: 'tags', added: ['b'], removed: ['a'] });
  });

  it('puts rows in the month file of the month they were written in and never removes an old row', () => {
    writeAt(NOV, [entry(1, []), entry(2, [])]);
    writeAt(DEC, [entry(3, [])]);
    writeAt(DEC, [entry(4, [])]);
    writeAt(JAN, [entry(5, [])]);
    const nov = path.join(dir, 'changelog-archive-2026-11.jsonl');
    const dec = path.join(dir, 'changelog-archive-2026-12.jsonl');
    expect(rows(nov).map((r) => r.nr)).toEqual([1, 2]);
    expect(rows(dec).map((r) => r.nr)).toEqual([3, 4]);
    expect(rows(CA.archiveFile(dir)).map((r) => r.nr)).toEqual([5]);
    const all = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).flatMap((n) => rows(path.join(dir, n)).map((r) => r.nr));
    expect(all.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('never writes over an existing month file (a second one gets .2)', () => {
    fs.writeFileSync(path.join(dir, 'changelog-archive-2026-11.jsonl'), JSON.stringify(entry(0, [])) + '\n');
    writeAt(NOV, [entry(1, [])]);
    writeAt(DEC, [entry(2, [])]);
    expect(rows(path.join(dir, 'changelog-archive-2026-11.jsonl')).map((r) => r.nr)).toEqual([0]);
    expect(rows(path.join(dir, 'changelog-archive-2026-11.2.jsonl')).map((r) => r.nr)).toEqual([1]);
  });

  it('writes nothing for no entries', () => {
    CA.appendDropped(dir, [], { now: DEC });
    expect(fs.existsSync(CA.archiveFile(dir))).toBe(false);
  });
});

describe('reading for the statistics (ST-DATA-1)', () => {
  const owner = (nr: number, ms: number, id = 'A') => ({ nr, at: new Date(ms).toISOString(), by: 'owner', action: 'edit', changes: [{ id, field: 'title', before: 'a', after: 'b' }] });
  const agent = (nr: number, ms: number) => ({ nr, at: new Date(ms).toISOString(), by: 'agent', action: 'edit', changes: [{ id: 'A', field: 'title', before: 'a', after: 'b' }] });
  const write = (file: string, entries: object[], mtime: number) => {
    fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.utimesSync(file, mtime / 1000, mtime / 1000);
  };
  const novFile = () => path.join(dir, 'changelog-archive-2026-11.jsonl');

  it('skips a month file that ended before the read start (the archive covers it) and parses only the keep lines', () => {
    write(novFile(), [owner(1, NOV)], NOV + 60_000);
    write(CA.archiveFile(dir), [agent(2, DEC), owner(3, DEC + 60_000)], DEC + 60_000);
    const r = CA.readSince(dir, { from: DEC - 86_400_000, keep: CA.statsKeep() });
    expect(r.rows.map((e: { nr: number }) => e.nr)).toEqual([3]);
    expect(r.covered).toBe(true);
    expect(r.files).toBe(1);
  });

  it('reads the month file of the window start; not covered when its first row is later (complete from that row on)', () => {
    write(novFile(), [owner(2, NOV)], NOV + 60_000);
    write(CA.archiveFile(dir), [owner(3, DEC)], DEC + 60_000);
    const from = Date.parse('2026-11-01T00:00:00.000Z');
    const r = CA.readSince(dir, { from, keep: CA.statsKeep() });
    expect(r.rows.map((e: { nr: number }) => e.nr)).toEqual([2, 3]);
    expect(r.covered).toBe(false);
    expect(r.firstAt).toBe(new Date(NOV).toISOString());
    const q = CA.withArchivedChangelog({ tasks: [], changelog: [owner(4, DEC + 1000)] }, r, { from });
    expect(q.changelog.map((e: { nr: number }) => e.nr)).toEqual([2, 3, 4]);
    expect(q.changelog_from).toBe(new Date(NOV).toISOString());
  });

  it('the join is a copy: the queue is never changed, and an entry the queue still holds is not repeated', () => {
    const queue = { tasks: [], changelog: [owner(3, DEC)] };
    const before = JSON.stringify(queue);
    const q = CA.withArchivedChangelog(queue, { rows: [owner(2, NOV), owner(3, DEC)], covered: true, firstAt: null }, { from: NOV });
    expect(q.changelog.map((e: { nr: number }) => e.nr)).toEqual([2, 3]);
    expect(q.changelog_from).toBe(new Date(NOV).toISOString());
    expect(q).not.toBe(queue);
    expect(JSON.stringify(queue)).toBe(before);
  });

  it('an empty archive (no file) joins nothing and leaves the old rule (changelog_from null)', () => {
    const queue = { tasks: [], changelog: [owner(3, DEC)] };
    const r = CA.statisticsQueue(dir, queue, { from: DEC });
    expect(r.archive).toEqual({ rows: 0, covered: false, broken: 0, error: null });
    expect(r.queue.changelog).toEqual(queue.changelog);
    expect(r.queue.changelog_from).toBeNull();
  });

  it('an archive that cannot be read gives the queue back as it was, with the error', () => {
    fs.mkdirSync(CA.archiveFile(dir));
    const queue = { tasks: [], changelog: [] };
    const r = CA.statisticsQueue(dir, queue, { from: DEC });
    expect(r.queue).toBe(queue);
    expect(r.archive.error).toBeTruthy();
  });

  it('the read starts STAT_LEAD_MS before the window, at the start of a UTC day', () => {
    const t = CA.statsReadFrom(DEC);
    expect(t).toBe(Date.parse('2026-11-18T00:00:00.000Z'));
    expect(CA.STAT_LEAD_MS).toBe(14 * 86_400_000);
  });
});

describe('the register', () => {
  it('knows the archive and its month files as the changelog-archive family, never shared', () => {
    expect(CA.FILE).toBe(FAM.family('changelog-archive').file);
    for (const name of ['changelog-archive.jsonl', 'changelog-archive-2026-11.jsonl', 'changelog-archive-2026-11.2.jsonl']) {
      expect(FAM.classify(name, false)?.name).toBe('changelog-archive');
    }
    expect(FAM.family('changelog-archive').share).toBe('never');
  });
});

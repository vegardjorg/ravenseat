// =============================================================
// timeLogArchive.test.ts: the monthly rotation of the time log (lib/timeLogArchive.js, owner decision B5).
//
// Locks: a write in a new UTC month moves the old file to times-<YYYY-MM>.jsonl next to it before it appends; an
// existing archive is never overwritten (a second one gets .2); `off` never rotates; a reader with a window skips only
// archives that end well before it, and the cost of a window that spans a rotation is the same as before it; many
// writers at once at the month boundary lose and duplicate nothing; a lock left by a dead process and a crash between
// the rename and the append leave a state the next write and every reader can use.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TA = require('../../../../plugin/scripts/orchestrator/lib/timeLogArchive.js') as any;
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js') as any;
const TL = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const MODULE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'timeLogArchive.js');
let dir = '';
let log = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-timelog-'));
  log = path.join(dir, 'times.jsonl');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const NOV = Date.parse('2026-11-02T10:00:00.000Z');
const OCT_MTIME = Date.parse('2026-10-31T23:00:00.000Z') / 1000;
const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const lines = (file: string) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
/** Writes the log and dates it to the last day of October, as if the last write was then. */
function octoberLog(rows: object[]) {
  fs.writeFileSync(log, jsonl(rows));
  fs.utimesSync(log, OCT_MTIME, OCT_MTIME);
}

describe('rotateIfDue and appendText', () => {
  it('the first write in a new month moves the old file to times-2026-10.jsonl, then appends to a new file', () => {
    octoberLog([{ time: '2026-10-31T22:00:00.000Z', event: 'start', agent_id: 'a' }]);
    TA.appendText(log, `${JSON.stringify({ time: '2026-11-02T10:00:00.000Z', event: 'x' })}\n`, { now: NOV, mode: 'monthly' });
    const archive = path.join(dir, 'times-2026-10.jsonl');
    expect(lines(archive)).toHaveLength(1);
    expect(lines(log)).toHaveLength(1);
    expect(JSON.parse(lines(log)[0]).event).toBe('x');
    expect(TA.archives(log).map((a: any) => path.basename(a.file))).toEqual(['times-2026-10.jsonl']);
  });

  it('a write in the same month does not rotate', () => {
    fs.writeFileSync(log, jsonl([{ time: '2026-11-01T01:00:00.000Z' }]));
    const now = Date.now();
    expect(TA.rotateIfDue(log, { now, mode: 'monthly' }).rotated).toBe(false);
    expect(TA.archives(log)).toEqual([]);
  });

  it('mode off never rotates, however old the file is', () => {
    octoberLog([{ time: '2026-10-01T00:00:00.000Z' }]);
    TA.appendText(log, '{"a":1}\n', { now: NOV, mode: 'off' });
    expect(TA.archives(log)).toEqual([]);
    expect(lines(log)).toHaveLength(2);
  });

  it('an archive of that month that exists already is never overwritten: the new one is .2', () => {
    fs.writeFileSync(path.join(dir, 'times-2026-10.jsonl'), '{"old":1}\n');
    octoberLog([{ time: '2026-10-31T22:00:00.000Z', n: 2 }]);
    expect(TA.rotateIfDue(log, { now: NOV, mode: 'monthly' })).toMatchObject({ rotated: true });
    expect(lines(path.join(dir, 'times-2026-10.jsonl'))).toEqual(['{"old":1}']);
    expect(lines(path.join(dir, 'times-2026-10.2.jsonl'))).toHaveLength(1);
    expect(TA.archives(log).map((a: any) => path.basename(a.file))).toEqual(['times-2026-10.jsonl', 'times-2026-10.2.jsonl']);
  });

  it('timeLogRows.appendRows rotates too (every writer goes through appendText), with the mode from the config', () => {
    fs.writeFileSync(log, '{"n":1}\n');
    const old = (Date.now() - 40 * 86_400_000) / 1000;
    fs.utimesSync(log, old, old);
    expect(TL.appendRows(log, { event: 'gate' })).toBe(true);
    const month = new Date(old * 1000).toISOString().slice(0, 7);
    expect(fs.existsSync(path.join(dir, `times-${month}.jsonl`))).toBe(true);
    expect(lines(log)).toHaveLength(1);
  });

  it('a lock left by a dead process does not stop the rotation (taken over)', () => {
    octoberLog([{ time: '2026-10-31T22:00:00.000Z' }]);
    const lock = TA.lockDir(log);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner-1.json'), JSON.stringify({ generation: 1, pid: 999999, nonce: 'x', hostname: os.hostname() }));
    expect(TA.rotateIfDue(log, { now: NOV, mode: 'monthly' }).rotated).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('a crash after the rename and before the append: readers still see every row, and the next write goes on', () => {
    octoberLog([{ time: '2026-10-31T22:00:00.000Z', n: 1 }]);
    TA.rotateIfDue(log, { now: NOV, mode: 'monthly' });
    expect(fs.existsSync(log)).toBe(false);
    expect(TK.readRows(TA.readText(log)).map((r: any) => r.n)).toEqual([1]);
    TA.appendText(log, '{"n":2}\n', { now: NOV, mode: 'monthly' });
    expect(TK.readRows(TA.readText(log)).map((r: any) => r.n)).toEqual([1, 2]);
  });
});

describe('readText', () => {
  it('reads the archives oldest first, then the current file; without any file it throws ENOENT as before', () => {
    expect(() => TA.readText(log)).toThrow(/ENOENT/);
    fs.writeFileSync(path.join(dir, 'times-2026-09.jsonl'), '{"n":1}\n');
    fs.writeFileSync(path.join(dir, 'times-2026-10.jsonl'), '{"n":2}'); // a half line at the end of a file
    fs.writeFileSync(log, '{"n":3}\n');
    expect(TK.readRows(TA.readText(log)).map((r: any) => r.n)).toEqual([1, 2, 3]);
  });

  it('a window skips only archives that ended more than the margin before it', () => {
    fs.writeFileSync(path.join(dir, 'times-2026-08.jsonl'), '{"n":8}\n');
    fs.writeFileSync(path.join(dir, 'times-2026-09.jsonl'), '{"n":9}\n');
    fs.writeFileSync(path.join(dir, 'times-2026-10.jsonl'), '{"n":10}\n');
    fs.writeFileSync(log, '{"n":11}\n');
    // From 5 October: September ended 4 days before (inside the 7-day margin), August long before.
    const rows = TK.readRows(TA.readText(log, { from: '2026-10-05T00:00:00.000Z' })).map((r: any) => r.n);
    expect(rows).toEqual([9, 10, 11]);
    expect(TK.readRows(TA.readText(log, { from: Date.parse('2026-11-20T00:00:00.000Z') })).map((r: any) => r.n)).toEqual([11]);
  });

  it('the cost of a day that spans a rotation is the same before and after it (cumulative rows across files)', () => {
    // One agent from 31 October to 1 November (Oslo): its rows are cumulative, so the 1 November cost is the growth.
    const usage = (mtok: number, time: string) => ({
      time, event: 'done', agent_id: 'a1', agent_type: 'track', track: 'T-1', cumulative: true,
      tokens: { input: 0, output: mtok * 1_000_000, cache_read: 0, cache_written: 0 },
    });
    const rows = [
      usage(4, '2026-10-31T20:00:00.000Z'),
      usage(5, '2026-10-31T22:30:00.000Z'), // 23:30 in Oslo: still 31 October there
      usage(9, '2026-10-31T23:30:00.000Z'), // 00:30 on 1 November in Oslo
    ];
    octoberLog(rows);
    const day = '2026-11-01';
    const sum = (text: string) => TK.usageEvents(TK.readRows(text)).reduce((s: number, e: any) => s + e.usd, 0);
    const before = TK.dailyUsage(TK.readRows(fs.readFileSync(log, 'utf8')), day, 'Europe/Oslo');
    const beforeAll = sum(fs.readFileSync(log, 'utf8'));
    expect(before).toBeGreaterThan(0);
    TA.appendText(log, `${JSON.stringify(usage(12, '2026-11-02T09:00:00.000Z'))}\n`, { now: NOV, mode: 'monthly' });
    expect(fs.existsSync(path.join(dir, 'times-2026-10.jsonl'))).toBe(true);
    // A window from 31 October reads the October archive (inside the margin) and gets exactly the same day.
    const after = TK.dailyUsage(TK.readRows(TA.readText(log, { from: Date.parse('2026-10-31T00:00:00.000Z') })), day, 'Europe/Oslo');
    expect(after).toBe(before);
    // Everything read: the old total plus the new row's growth only (12 - 9 million output tokens), nothing twice.
    const allAfter = sum(TA.readText(log));
    const growth = sum(jsonl([usage(9, '2026-10-31T23:30:00.000Z'), usage(12, '2026-11-02T09:00:00.000Z')])) - sum(jsonl([usage(9, '2026-10-31T23:30:00.000Z')]));
    expect(allAfter).toBeCloseTo(beforeAll + growth, 9);
    // The current file alone would count the new row as all new: that is why the window reads the archive.
    expect(sum(fs.readFileSync(log, 'utf8'))).toBeGreaterThan(growth);
  });

  it('signature changes when an archive appears, so a cache keyed on it reads again', () => {
    fs.writeFileSync(log, '{"n":1}\n');
    const a = TA.signature(log);
    fs.writeFileSync(path.join(dir, 'times-2026-10.jsonl'), '{"n":0}\n');
    expect(TA.signature(log)).not.toBe(a);
  });
});

describe('a window on the current file (AUD-B1-4)', () => {
  const HOUR = 3_600_000;
  const T0 = Date.parse('2026-12-01T00:00:00.000Z');
  /** n rows, one per hour from T0, each padded so the file spans many read stretches. */
  const hourly = (n: number) =>
    jsonl(Array.from({ length: n }, (_, i) => ({ time: new Date(T0 + i * HOUR).toISOString(), n: i, pad: 'x'.repeat(200) })));

  it('readText with `from` reads the current file only back to the window (minus the margin), not whole', () => {
    fs.writeFileSync(log, hourly(5000)); // about 1.2 MB, more than four 256 KB stretches
    const from = T0 + 4990 * HOUR;
    const all = TK.readRows(TA.readText(log)).length;
    const windowed = TK.readRows(TA.readText(log, { from, margin: 0 })).map((r: any) => r.n);
    expect(all).toBe(5000);
    // Every row inside the window, and only the last stretch or so before it (not the 5000 rows a whole read gives).
    expect(windowed.slice(-10)).toEqual([4990, 4991, 4992, 4993, 4994, 4995, 4996, 4997, 4998, 4999]);
    expect(windowed.length).toBeLessThan(2500);
    // With the default margin (7 days = 168 rows here) the rows of the margin are still read.
    const margin = TK.readRows(TA.readText(log, { from })).map((r: any) => r.n);
    expect(margin).toEqual(expect.arrayContaining(Array.from({ length: 178 }, (_, i) => 4822 + i)));
  });

  it('tailText keeps whole lines (multi-byte text across stretch edges) and drops only the old stretches', () => {
    const cut = Date.parse('2026-12-05T00:00:00.000Z');
    const rows = [
      { time: '2026-12-01T00:00:00.000Z', n: 0 },
      { time: '2026-12-01T01:00:00.000Z', n: 1 },
      { time: '2026-12-10T00:00:00.000Z', n: 2, note: 'æøå' },
      { time: '2026-12-10T01:00:00.000Z', n: 3, note: 'ÆØÅ' },
    ];
    fs.writeFileSync(log, jsonl(rows));
    const text = TA.tailText(log, cut, 16); // 16-byte stretches: every row spans several
    expect(TK.readRows(text).map((r: any) => r.n)).toEqual([2, 3]);
    expect(text).toContain('æøå');
    expect(TK.readRows(TA.tailText(log, Date.parse('2026-11-01T00:00:00.000Z'), 16)).map((r: any) => r.n)).toEqual([0, 1, 2, 3]);
    // Rows without a time never end the read.
    fs.writeFileSync(log, '{"n":1}\n{"n":2}\n');
    expect(TK.readRows(TA.tailText(log, cut, 4)).map((r: any) => r.n)).toEqual([1, 2]);
    expect(() => TA.tailText(path.join(dir, 'missing.jsonl'), cut)).toThrow(/ENOENT/);
  });

  it('a backfilled row with an old time written late does not end the read early', () => {
    const old = hourly(3000); // 1 December 2026 to early April 2027, all before the window below
    const late = jsonl([
      { time: '2027-06-01T00:00:00.000Z', n: 'new-1' },
      { time: '2026-11-01T00:00:00.000Z', n: 'backfill' }, // an old time, written after a new row
      { time: '2027-06-01T01:00:00.000Z', n: 'new-2' },
    ]);
    fs.writeFileSync(log, old + late);
    const got = TK.readRows(TA.readText(log, { from: Date.parse('2027-05-31T00:00:00.000Z'), margin: 0 })).map((r: any) => r.n);
    expect(got.slice(-3)).toEqual(['new-1', 'backfill', 'new-2']);
    expect(got.length).toBeLessThan(3000);
  });
});

describe('many writers at the month boundary', () => {
  it('eight processes appending at once after the month changed: one rotation, no row lost or doubled', async () => {
    const old = Array.from({ length: 50 }, (_, i) => ({ time: '2026-10-31T20:00:00.000Z', id: `old-${i}` }));
    octoberLog(old);
    const PER = 40;
    const script = (w: number) =>
      `const TA = require(${JSON.stringify(MODULE)});` +
      `for (let i = 0; i < ${PER}; i++) TA.appendText(${JSON.stringify(log)}, JSON.stringify({ id: 'w${w}-' + i }) + '\\n', { now: ${NOV}, mode: 'monthly' });`;
    await Promise.all(
      Array.from({ length: 8 }, (_, w) =>
        new Promise<void>((resolve, reject) => {
          const p = spawn(process.execPath, ['-e', script(w)], { stdio: 'ignore' });
          p.on('error', reject);
          p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${w} exit ${code}`))));
        }),
      ),
    );
    const archived = TA.archives(log);
    expect(archived.map((a: any) => path.basename(a.file))).toEqual(['times-2026-10.jsonl']);
    expect(lines(archived[0].file).map((l) => JSON.parse(l).id)).toEqual(old.map((r) => r.id));
    const ids = TK.readRows(TA.readText(log)).map((r: any) => r.id);
    expect(ids).toHaveLength(50 + 8 * PER);
    expect(new Set(ids).size).toBe(ids.length);
    expect(fs.existsSync(TA.lockDir(log))).toBe(false);
  });
});

describe('modeOf and stats', () => {
  it('monthly unless the config says off', () => {
    expect(TA.modeOf({})).toBe('monthly');
    expect(TA.modeOf({ history: { rotateTimeLog: 'off' } })).toBe('off');
    expect(TA.modeOf({ history: { rotateTimeLog: 'weekly' } })).toBe('monthly');
  });

  it('stats counts the rows and bytes of the current file and the archives', () => {
    fs.writeFileSync(path.join(dir, 'times-2026-10.jsonl'), '{"n":1}\n{"n":2}\n');
    fs.writeFileSync(log, '{"n":3}\n');
    expect(TA.stats(log)).toMatchObject({ rows: 1, archives: 1, archiveRows: 2 });
  });
});

// QUEUE-ARCHIVE-1: why B5 history never moved anything.
// The rotation ran only on a write that found the mtime in an earlier month. When that first write of a month could not
// rotate (lock busy, rename refused), it still appended, the mtime moved into the new month, and no later write ever saw
// the log as due: times.jsonl kept every row from 31 Oct on. The CATCH-UP rule in lib/timeLogArchive.js fixes it.
describe('the catch-up: a rotation missed on the first write of a month is not lost (QUEUE-ARCHIVE-1)', () => {
  const NOV_30 = new Date('2026-11-30T10:00:00.000Z');
  const DEC_1 = Date.parse('2026-12-01T22:12:37.000Z');
  const row = (time: string, i = 0) => `${JSON.stringify({ time, event: 'gate', n: i, pad: 'x'.repeat(200) })}\n`;
  /** A log of `rows` rows from 31 October on, last written 30 November (about 90 KB for 400 rows). */
  const novemberLog = (rows: number) => {
    let text = '';
    for (let i = 0; i < rows; i++) text += row(new Date(Date.parse('2026-10-31T22:41:53.000Z') + i * 60_000).toISOString(), i);
    fs.writeFileSync(log, text);
    fs.utimesSync(log, NOV_30, NOV_30);
  };
  /** Another live writer on this machine holds the rotate lock (this process's pid, a nonce it never made). */
  const busyLock = () => {
    const lock = TA.lockDir(log);
    fs.mkdirSync(lock);
    const token = { generation: 1, pid: process.pid, nonce: 'other-writer', hostname: os.hostname(), started: new Date().toISOString() };
    fs.writeFileSync(path.join(lock, 'owner-1.json'), JSON.stringify(token));
    return lock;
  };
  const rowsIn = (text: string) => text.split('\n').filter((l) => l.trim()).length;

  it('the first December write finds the lock busy and appends; the next write still moves the November log', () => {
    novemberLog(400);
    const lock = busyLock();
    expect(TA.rotateIfDue(log, { now: DEC_1, mode: 'monthly', waitMs: 0 })).toEqual({ rotated: false, reason: 'lock' });
    TA.appendText(log, row('2026-12-01T22:12:37.000Z', 400), { now: DEC_1, mode: 'monthly', waitMs: 0 });
    // The append moved the mtime into December (fixed here, so the test does not depend on the machine's clock).
    fs.utimesSync(log, new Date(DEC_1), new Date(DEC_1));
    fs.rmSync(lock, { recursive: true, force: true });

    TA.appendText(log, row('2026-12-01T22:15:40.000Z', 401), { now: DEC_1 + 183_000, mode: 'monthly' });

    const list = TA.archives(log);
    expect(list.map((a: any) => a.month)).toEqual(['2026-12']); // named after its last write, so a window never skips a row in it
    expect(rowsIn(fs.readFileSync(list[0].file, 'utf8'))).toBe(401);
    expect(rowsIn(fs.readFileSync(log, 'utf8'))).toBe(1);
    expect(rowsIn(TA.readText(log))).toBe(402); // nothing lost, nothing doubled
  });

  it('a log whose mtime is this month but whose first row is from an earlier month moves on the next write', () => {
    novemberLog(400);
    fs.utimesSync(log, new Date(DEC_1), new Date(DEC_1));
    expect(TA.rotateIfDue(log, { now: DEC_1 + 1000, mode: 'monthly' }).rotated).toBe(true);
    // Once moved, the new file starts with a December row and stays until January.
    TA.appendText(log, row('2026-12-01T22:13:00.000Z'), { now: DEC_1 + 2000, mode: 'monthly' });
    fs.utimesSync(log, new Date(DEC_1 + 2000), new Date(DEC_1 + 2000));
    expect(TA.rotateIfDue(log, { now: DEC_1 + 3000, mode: 'monthly' }).rotated).toBe(false);
  });

  it('a changelog archive (rows dated by "at") whose first row is from an earlier month moves too (AUD-B4-2)', () => {
    const at = (time: string, i: number) => `${JSON.stringify({ nr: i, at: time, action: 'edit', pad: 'x'.repeat(200) })}\n`;
    let text = '';
    for (let i = 0; i < 400; i++) text += at(new Date(Date.parse('2026-12-31T20:00:00.000Z') + i * 60_000).toISOString(), i);
    fs.writeFileSync(log, text);
    const JAN_1 = Date.parse('2027-01-01T10:00:00.000Z');
    fs.utimesSync(log, new Date(JAN_1), new Date(JAN_1));
    expect(fs.statSync(log).size).toBeGreaterThanOrEqual(TA.CATCH_UP_BYTES);
    expect(TA.rotateIfDue(log, { now: JAN_1 + 1000, mode: 'monthly' }).rotated).toBe(true);
  });

  it('a small new file that starts with a late row from last month (a backfilled push) does not move at once', () => {
    fs.writeFileSync(log, row('2026-11-25T14:48:07.000Z') + row('2026-12-02T08:00:00.000Z'));
    fs.utimesSync(log, new Date(DEC_1 + 36e5), new Date(DEC_1 + 36e5));
    expect(fs.statSync(log).size).toBeLessThan(TA.CATCH_UP_BYTES);
    expect(TA.rotateIfDue(log, { now: DEC_1 + 2 * 36e5, mode: 'monthly' }).rotated).toBe(false);
  });

  it('a catch-up archive named after a later month ends at its last write: readText skips it past that + the margin (LOG-ARCH-END-1)', () => {
    // Named December by the catch-up, rows and last write end on 11 December.
    const archive = path.join(dir, 'times-2026-12.jsonl');
    fs.writeFileSync(archive, row('2026-12-10T08:00:00.000Z', 1) + row('2026-12-11T09:00:00.000Z', 2));
    const lastWrite = Date.parse('2026-12-11T09:00:00.000Z');
    fs.utimesSync(archive, new Date(lastWrite), new Date(lastWrite));
    fs.writeFileSync(log, row('2026-12-12T00:00:00.000Z', 3));
    expect(TA.archives(log)[0].endMs).toBe(lastWrite);
    const read = (from: number) => TK.readRows(TA.readText(log, { from })).map((r: any) => r.n);
    // Before last write + margin: still read (an agent's earlier cumulative row may be in it).
    expect(read(lastWrite + TA.MARGIN_MS - 36e5)).toEqual([1, 2, 3]);
    // After it: skipped, although its month runs to 1 January.
    expect(read(lastWrite + TA.MARGIN_MS + 36e5)).toEqual([3]);
    // An archive last written after its month (a copy) still ends at its month's end.
    const copy = path.join(dir, 'times-2026-10.jsonl');
    fs.writeFileSync(copy, row('2026-10-30T00:00:00.000Z', 0));
    expect(TA.archives(log).find((a: any) => a.month === '2026-10').endMs).toBe(TA.monthEnd('2026-10'));
  });

  it('rotation off: the catch-up never moves anything either', () => {
    novemberLog(400);
    fs.utimesSync(log, new Date(DEC_1), new Date(DEC_1));
    expect(TA.rotateIfDue(log, { now: DEC_1 + 1000, mode: 'off' })).toEqual({ rotated: false, reason: 'off' });
    expect(TA.archives(log)).toEqual([]);
  });
});

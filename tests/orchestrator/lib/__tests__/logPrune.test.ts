// logPrune.test.ts: LOG-PRUNE-1, the old queue logs the cleanup sweep trims (owner 17.12): leftovers in runs/ after
// 24 h (never an active run), the changelog-archive month files by age (90 days) and a size cap (never the newest), and
// gate-logs after 3 days. Temporary data folders only; no process starts (a live pid is a stub).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RULES, sweep } from '../../../../plugin/scripts/orchestrator/cli/cleanupSweep.mjs';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const GK = require('../../../../plugin/scripts/orchestrator/lib/gateLogKeep.js');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-17T12:00:00Z');

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function dataFolder() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-logprune-'));
  made.push(folder);
  return folder;
}
/** Writes `name` under `dir` with its file time `ageMs` before NOW. */
function put(dir: string, name: string, ageMs: number, text = 'x') {
  const f = path.join(dir, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  const t = (NOW - ageMs) / 1000;
  fs.utimesSync(f, t, t);
  return f;
}
const kind = (report: { kinds: { kind: string }[] }, k: string) => report.kinds.find((x) => x.kind === k) as unknown as {
  removed: { path: string }[];
  remove: { path: string }[];
  error: string | null;
};
const only = (k: string) => RULES.filter((r: { kind: string }) => r.kind === k);

describe('run leftovers in runs/ (24 h, never an active run)', () => {
  it('removes loose logs, orphan run files and finished folders older than 24 h; keeps younger ones', () => {
    const folder = dataFolder();
    const runs = path.join(folder, 'runs');
    const oldLog = put(runs, 'auto-batch-1797401110954.log', 30 * DAY);
    const orphanOut = put(runs, 'receive-abc123.out', 25 * HOUR);
    const orphanErr = put(runs, 'receive-abc123.err', 25 * HOUR);
    const youngLog = put(runs, 'auto-batch-1797538728170.log', 20 * HOUR);
    const oldDir = put(runs, 'old-run/result.txt', 40 * HOUR);
    fs.utimesSync(path.dirname(oldDir), (NOW - 40 * HOUR) / 1000, (NOW - 40 * HOUR) / 1000);
    const youngDir = put(runs, 'young-run/result.txt', 2 * HOUR);
    const k = kind(sweep({ folder, now: NOW }, { execute: true, force: true, now: NOW, rules: only('run-leftovers') }), 'run-leftovers');
    expect(k.error).toBeNull();
    for (const f of [oldLog, orphanOut, orphanErr, path.dirname(oldDir)]) expect(fs.existsSync(f), f).toBe(false);
    for (const f of [youngLog, youngDir]) expect(fs.existsSync(f), f).toBe(true);
    expect(k.removed).toHaveLength(4);
  });

  it('never touches an active run: a live pid, a lock, a run with its meta file, key pointers and the sweep marker', () => {
    const folder = dataFolder();
    const runs = path.join(folder, 'runs');
    const livePid = put(runs, 'merge-live1.pid', 30 * HOUR, '4242');
    const liveOut = put(runs, 'merge-live1.out', 30 * HOUR);
    const lock = path.join(runs, 'gates-locked1.lockState');
    fs.mkdirSync(lock, { recursive: true });
    const lockedOut = put(runs, 'gates-locked1.out', 30 * HOUR);
    const meta = put(runs, 'receive-meta1.json', 30 * HOUR, '{}');
    const metaOut = put(runs, 'receive-meta1.out', 30 * HOUR);
    const key = put(runs, 'key-abc.run', 30 * HOUR, 'receive-meta1');
    const marker = put(runs, '.swept', 30 * HOUR, '');
    const lockedDir = put(runs, 'busy-run/data.txt', 30 * HOUR);
    fs.mkdirSync(path.join(runs, 'busy-run', 'x.lockState'));
    const alive = ({ pid }: { pid: number }) => pid === 4242;
    const report = sweep({ folder, now: NOW, pidAlive: alive }, { execute: true, force: true, now: NOW, rules: only('run-leftovers') });
    expect(kind(report, 'run-leftovers').removed).toEqual([]);
    for (const f of [livePid, liveOut, lock, lockedOut, meta, metaOut, key, marker, lockedDir]) expect(fs.existsSync(f), f).toBe(true);
  });

  it('age is the newest file of the stem: a 30 h .out beside a 1 h .err keeps both; all over 24 h goes', () => {
    const folder = dataFolder();
    const runs = path.join(folder, 'runs');
    const mixedOut = put(runs, 'receive-mixed1.out', 30 * HOUR);
    const mixedErr = put(runs, 'receive-mixed1.err', HOUR);
    const oldOut = put(runs, 'receive-old1.out', 30 * HOUR);
    const oldErr = put(runs, 'receive-old1.err', 26 * HOUR);
    const k = kind(sweep({ folder, now: NOW }, { execute: true, force: true, now: NOW, rules: only('run-leftovers') }), 'run-leftovers');
    for (const f of [mixedOut, mixedErr]) expect(fs.existsSync(f), f).toBe(true);
    for (const f of [oldOut, oldErr]) expect(fs.existsSync(f), f).toBe(false);
    expect(k.removed).toHaveLength(2);
  });

  it('only a live pid keeps a run: a dead pid, junk in the pid file (0, NaN, a fraction) and an unreadable one do not', () => {
    const folder = dataFolder();
    const runs = path.join(folder, 'runs');
    const asked: number[] = [];
    const alive = ({ pid }: { pid: number }) => {
      asked.push(pid);
      return pid !== 999; // every pid but 999 answers live, so junk must never reach this stub as a pid
    };
    const live = [put(runs, 'merge-live2.pid', 30 * HOUR, '4242'), put(runs, 'merge-live2.out', 30 * HOUR)];
    const gone = [
      put(runs, 'merge-dead1.pid', 30 * HOUR, '999'),
      put(runs, 'merge-dead1.out', 30 * HOUR),
      put(runs, 'merge-zero1.pid', 30 * HOUR, '0'),
      put(runs, 'merge-zero1.out', 30 * HOUR),
      put(runs, 'merge-text1.pid', 30 * HOUR, 'not a pid'),
      put(runs, 'merge-text1.out', 30 * HOUR),
      put(runs, 'merge-frac1.pid', 30 * HOUR, '12.5'),
      put(runs, 'merge-frac1.out', 30 * HOUR),
      put(runs, 'merge-unread1.out', 30 * HOUR),
    ];
    // a pid "file" that cannot be read as a file (a folder by that name): it names no process
    const unreadable = path.join(runs, 'merge-unread1.pid');
    fs.mkdirSync(unreadable);
    fs.utimesSync(unreadable, (NOW - 30 * HOUR) / 1000, (NOW - 30 * HOUR) / 1000);
    gone.push(unreadable);
    sweep({ folder, now: NOW, pidAlive: alive }, { execute: true, force: true, now: NOW, rules: only('run-leftovers') });
    for (const f of live) expect(fs.existsSync(f), f).toBe(true);
    for (const f of gone) expect(fs.existsSync(f), f).toBe(false);
    expect([...new Set(asked)].sort()).toEqual([4242, 999]);
  });

  it('a dry run lists what it would remove and removes nothing', () => {
    const folder = dataFolder();
    const oldLog = put(path.join(folder, 'runs'), 'stuck-push-check-1797191192935.log', 5 * DAY);
    const k = kind(sweep({ folder, now: NOW }, { now: NOW, rules: only('run-leftovers') }), 'run-leftovers');
    expect(k.remove.map((r) => r.path)).toEqual([oldLog]);
    expect(fs.existsSync(oldLog)).toBe(true);
  });
});

describe('changelog-archive month files (90 days, size cap, never the newest)', () => {
  const month = (m: string, endMs: number, size: number) => ({ file: `/x/changelog-archive-${m}.jsonl`, month: m, n: 1, endMs, size });

  it('pruneVerdicts drops months older than 90 days, then the oldest while over the cap; the newest always stays', () => {
    expect(CA.ARCHIVE_KEEP_DAYS).toBe(90);
    expect(CA.ARCHIVE_CAP_BYTES).toBe(20 * 1024 * 1024);
    const list = [month('2026-06', NOW - 170 * DAY, 10), month('2026-10', NOW - 50 * DAY, 60), month('2026-11', NOW - 20 * DAY, 30), month('2026-12', NOW - DAY, 50)];
    const v = CA.pruneVerdicts(list, { now: NOW, capBytes: 80 });
    expect(v.map((x: { keep: boolean }) => x.keep)).toEqual([false, false, true, true]);
    expect(v[0].reason).toBe('older than 90 days');
    expect(v[1].reason).toBe('over the size cap (oldest first)');
  });

  it('SCAN-HIST-1: a current file and a newest month over the cap alone take no older month with them', () => {
    const folder = dataFolder();
    const MB = 1024 * 1024;
    const older = put(folder, 'changelog-archive-2026-10.jsonl', 50 * DAY, 'x');
    const newest = put(folder, 'changelog-archive-2026-11.jsonl', 20 * DAY, 'x');
    const current = put(folder, CA.FILE, HOUR, 'x');
    for (const f of [newest, current]) fs.truncateSync(f, 21 * MB);
    const k = kind(sweep({ folder, now: NOW }, { execute: true, force: true, now: NOW, rules: only('changelog-archive') }), 'changelog-archive');
    expect(k.error).toBeNull();
    for (const f of [older, newest, current]) expect(fs.existsSync(f), f).toBe(true);
  });

  it('a month that ended exactly 90 days ago stays; one a millisecond older goes', () => {
    const list = [month('2026-08', NOW - 90 * DAY - 1, 1), month('2026-09', NOW - 90 * DAY, 1), month('2026-12', NOW, 1)];
    const v = CA.pruneVerdicts(list, { now: NOW, capBytes: 1000 });
    expect(v.map((x: { keep: boolean }) => x.keep)).toEqual([false, true, true]);
  });

  it('archiveMonths lists the month files oldest first with their sizes, without the current file', () => {
    const folder = dataFolder();
    expect(CA.archiveMonths(folder)).toEqual({ months: [] });
    put(folder, 'changelog-archive-2026-11.jsonl', 20 * DAY, '{"nr":2}\n');
    put(folder, 'changelog-archive-2026-10.jsonl', 50 * DAY, '{"nr":1}\n');
    put(folder, 'notes.jsonl', DAY, 'x');
    put(folder, CA.FILE, HOUR, '12345');
    const r = CA.archiveMonths(folder);
    expect(r.months.map((m: { month: string; size: number }) => [m.month, m.size])).toEqual([
      ['2026-10', 9],
      ['2026-11', 9],
    ]);
  });

  it('the newest month stays even when it is old and alone over the cap', () => {
    const v = CA.pruneVerdicts([month('2026-01', NOW - 300 * DAY, 500)], { now: NOW, capBytes: 100 });
    expect(v.map((x: { keep: boolean }) => x.keep)).toEqual([true]);
  });

  it('the sweep removes the old month files on disk and never the current archive file', () => {
    const folder = dataFolder();
    const old = put(folder, 'changelog-archive-2026-05.jsonl', 200 * DAY, '{"nr":1}\n');
    const recent = put(folder, 'changelog-archive-2026-11.jsonl', 20 * DAY, '{"nr":2}\n');
    const january = put(folder, 'changelog-archive-2026-01.jsonl', 340 * DAY, '{"nr":0}\n');
    const current = put(folder, CA.FILE, 400 * DAY, '{"nr":3}\n');
    const k = kind(sweep({ folder, now: NOW }, { execute: true, force: true, now: NOW, rules: only('changelog-archive') }), 'changelog-archive');
    expect(k.error).toBeNull();
    for (const f of [old, january]) expect(fs.existsSync(f), f).toBe(false);
    for (const f of [recent, current]) expect(fs.existsSync(f), f).toBe(true);
  });
});

describe('gate-logs (3 days, the newest 20 runs)', () => {
  it('KEEP_DAYS is 3 and KEEP_RUNS 20', () => {
    expect(GK.KEEP_DAYS).toBe(3);
    expect(GK.KEEP_RUNS).toBe(20);
  });

  it('the sweep removes gate logs older than 3 days and keeps the newest 20 runs', () => {
    const folder = dataFolder();
    const logs = path.join(folder, 'gate-logs');
    // the newest stamp, but 4 days old by its file time: only the day rule takes it
    const stale = put(logs, '20261217T235959Z-3-1.log', 4 * DAY);
    const fresh: string[] = [];
    for (let i = 0; i < 22; i += 1) fresh.push(put(logs, `20261217T${String(100000 + i)}Z-2-1.log`, HOUR));
    sweep({ folder, now: NOW }, { execute: true, force: true, now: NOW, rules: only('gate-logs') });
    expect(fs.existsSync(stale)).toBe(false);
    const left = fresh.filter((f) => fs.existsSync(f));
    expect(left).toEqual(fresh.slice(2));
    expect(fs.readdirSync(logs)).toHaveLength(GK.KEEP_RUNS);
  });
});

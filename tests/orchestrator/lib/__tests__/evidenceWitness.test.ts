// =============================================================
// evidenceWitness.test.ts: the OS check of who wrote a sealed gate evidence run file (lib/evidenceWitness.js,
// EVIDENCE-LOCK-1 review r1). Pure logic on given process lists: no process is started here.
//
// Locks: (1) a writer is confirmed only with its pid running at the sealed start time and a witness child of that very
// pid naming the file and hash; (2) a writer inside a live window owner's tree (a gate command, also a grandchild) is
// refused, while a process outside every window is confirmed; (3) a reused pid (another start time) confirms nobody,
// as a writer, as a window owner and as a parent in the walk; (4) an unreadable list confirms nobody; (5) the Windows
// and ps listings parse into the same rows.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/evidenceWitness.js') as {
  MARK: string;
  parseWin: (t: string) => Row[] | null;
  parsePs: (t: string, now?: number) => Row[];
  etimeMs: (t: string) => number;
  startMatches: (row: Row, start: number) => boolean;
  liveOwners: (table: Row[] | null, owners: { pid: number; start?: number | null }[]) => { pid: number }[];
  ownerAbove: (table: Row[], pid: number, owners: Set<number>) => number | null;
  judgeSeal: (x: { table: Row[] | null; name: string; seal: unknown; owners?: { pid: number; start?: number | null }[] }) => string | null;
};
type Row = { pid: number; ppid: number; startMs: number; cmd: string };

const T0 = 1_800_000_000_000;
const NAME = '000000000001-ge-abc.json';
const HASH = 'f'.repeat(64);
const witnessCmd = (name = NAME, hash = HASH) => `node.exe -e "setTimeout(() => {}, 60000)" ${W.MARK} ${name} ${hash}`;

/** claude (1) > merge (10) > gates.mjs window owner (20) > shell (30) > gate command (40) > its child (50); receive (60). */
function table(extra: Row[] = []): Row[] {
  return [
    { pid: 1, ppid: 0, startMs: T0, cmd: '' },
    { pid: 10, ppid: 1, startMs: T0 + 1000, cmd: '' },
    { pid: 20, ppid: 10, startMs: T0 + 2000, cmd: '' },
    { pid: 30, ppid: 20, startMs: T0 + 3000, cmd: '' },
    { pid: 40, ppid: 30, startMs: T0 + 4000, cmd: '' },
    { pid: 50, ppid: 40, startMs: T0 + 5000, cmd: '' },
    { pid: 60, ppid: 1, startMs: T0 + 6000, cmd: '' },
    ...extra,
  ];
}
const owner = { pid: 20, start: T0 + 2000 };
const witnessOf = (pid: number, name = NAME, hash = HASH): Row => ({ pid: 900 + pid, ppid: pid, startMs: T0 + 9000, cmd: witnessCmd(name, hash) });
const seal = (pid: number, start: number) => ({ hash: HASH, pid, start });

describe('judgeSeal: the writer of a sealed run file, from the OS list', () => {
  it('confirms a writer outside every window, with its start time and its witness', () => {
    expect(W.judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toBeNull();
    // A start time a little off (the process's own reading against the OS list) is the same process.
    expect(W.judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 6000 + 1500), owners: [owner] })).toBeNull();
  });

  it('refuses a gate command of a window owner, and its child, even with a witness of its own', () => {
    for (const pid of [40, 50]) {
      expect(W.judgeSeal({ table: table([witnessOf(pid)]), name: NAME, seal: seal(pid, T0 + (pid / 10) * 1000), owners: [owner] })).toMatch(/inside a gate run/);
    }
  });

  it('refuses a name with no witness of the claimed writer: another pid\'s witness, another name or hash, none', () => {
    const t = table([{ ...witnessOf(40), ppid: 40 }]);
    // The gate command (40) started the witness but claims the receive (60) as the writer.
    expect(W.judgeSeal({ table: t, name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(W.judgeSeal({ table: table([witnessOf(60, 'other.json')]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(W.judgeSeal({ table: table([witnessOf(60, NAME, 'e'.repeat(64))]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(W.judgeSeal({ table: table(), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
  });

  it('refuses a writer that is gone or whose pid runs another process now, and a line that names nobody', () => {
    expect(W.judgeSeal({ table: table(), name: NAME, seal: seal(77, T0), owners: [owner] })).toMatch(/not running/);
    expect(W.judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 60_000), owners: [owner] })).toMatch(/another process/);
    expect(W.judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: { hash: HASH }, owners: [owner] })).toMatch(/names no writer/);
    expect(W.judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: null, owners: [owner] })).toMatch(/names no writer/);
  });

  it('an unreadable process list confirms nobody', () => {
    expect(W.judgeSeal({ table: null, name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/could not be read/);
  });

  it('a window owner whose pid now runs another process does not count, so its old tree is not refused for it', () => {
    const t = table([witnessOf(40)]);
    expect(W.judgeSeal({ table: t, name: NAME, seal: seal(40, T0 + 4000), owners: [{ pid: 20, start: T0 - 3_600_000 }] })).toBeNull();
    expect(W.liveOwners(t, [{ pid: 20, start: T0 - 3_600_000 }, { pid: 99 }, { pid: 10 }])).toEqual([{ pid: 10 }]);
  });
});

describe('ownerAbove: the walk up the parent chain', () => {
  it('finds the nearest owner among the ancestors, never the process itself', () => {
    expect(W.ownerAbove(table(), 50, new Set([20]))).toBe(20);
    expect(W.ownerAbove(table(), 20, new Set([20]))).toBeNull();
    expect(W.ownerAbove(table(), 60, new Set([20]))).toBeNull();
  });

  it('stops at a parent that started after its child (the real parent is gone and its pid was reused), and at a loop', () => {
    const reused = table().map((r) => (r.pid === 30 ? { ...r, startMs: T0 + 99_000 } : r));
    expect(W.ownerAbove(reused, 40, new Set([20]))).toBeNull();
    const loop: Row[] = [
      { pid: 5, ppid: 6, startMs: T0, cmd: '' },
      { pid: 6, ppid: 5, startMs: T0, cmd: '' },
    ];
    expect(W.ownerAbove(loop, 5, new Set([20]))).toBeNull();
  });
});

describe('the process listings', () => {
  it('reads the Windows query and the ps listing into the same rows', () => {
    const win = W.parseWin(JSON.stringify([{ p: 4, q: 0, s: 0, c: null }, { p: 40, q: 30, s: T0, c: witnessCmd() }]));
    expect(win).toEqual([
      { pid: 4, ppid: 0, startMs: NaN, cmd: '' },
      { pid: 40, ppid: 30, startMs: T0, cmd: witnessCmd() },
    ]);
    expect(W.parseWin(JSON.stringify({ p: 7, q: 1, s: T0, c: 'x' }))).toEqual([{ pid: 7, ppid: 1, startMs: T0, cmd: 'x' }]);
    expect(W.parseWin('not json')).toBeNull();
    const now = T0 + 90_061_000;
    const ps = W.parsePs(`    1     0 1-01:01:01 /sbin/init\n   40    30      00:05 node -e x ${W.MARK} ${NAME} ${HASH}\n   41    30   01:00\n`, now);
    expect(ps).toEqual([
      { pid: 1, ppid: 0, startMs: now - 90_061_000, cmd: '/sbin/init' },
      { pid: 40, ppid: 30, startMs: now - 5000, cmd: `node -e x ${W.MARK} ${NAME} ${HASH}` },
      { pid: 41, ppid: 30, startMs: now - 60_000, cmd: '' },
    ]);
    expect(W.etimeMs('bad')).toBeNaN();
  });

  it('a start time matches only when both are known and within the slack', () => {
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, T0 + 4000)).toBe(true);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, T0 + 6000)).toBe(false);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: NaN, cmd: '' }, T0)).toBe(false);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, undefined as never)).toBe(false);
  });
});

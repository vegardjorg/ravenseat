// =============================================================
// evidenceWitness.test.ts: the OS check of who wrote a sealed gate evidence run file (lib/evidenceWitness.js,
// EVIDENCE-LOCK-1 review r1 and r2). Pure logic on given process lists: no process is started here.
//
// Locks: (1) a writer is confirmed only with its pid running at the sealed start time, a witness child of that very pid
// naming the file and hash, a live parent that started before it, and a known writer's command line (gates.mjs or the
// ravenseat CLI); (2) a writer inside a live window owner's tree (a gate command, also a grandchild) is refused and the
// verdict names that owner, while a known writer outside every window is confirmed; (3) review r2 orphan paths: a
// writer whose parent died, a writer under pid 1 or a subreaper, a `node -e` writer, are refused; (4) a run that handed
// its window over (the fast lane's cap) is no owner for the gates.mjs it started itself, only for that one; (5) a reused
// pid confirms nobody; (6) an unreadable list is no verdict (retry), never a refusal; (7) the Windows listing (raw WMI
// time with its own UTC offset, review r2 F-L2) and the ps listing parse into the same rows, keeping only the command
// lines of witnesses and known writers; (8) review r3 H1/L2: a known writer is node running THIS install's gates.mjs or
// ravenseat.mjs (or queue.mjs) as its script (resolved paths, case folded on Windows), never after any node option such
// as -e (the grandchild exploit); a relative script without a folder, and another install's Ravenseat script, are
// "cannot tell" (follow-up M1); a writer that ended is marked gone.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/evidenceWitness.js') as {
  MARK: string;
  parseWin: (t: string) => Row[] | null;
  parsePs: (t: string, now?: number) => Row[];
  etimeMs: (t: string) => number;
  dmtfMs: (t: string) => number;
  writerKind: (c: string, o?: { writers?: string[]; platform?: string }) => string | null;
  writerOf: (row: Partial<Row>, o?: { writers?: string[]; platform?: string }) => { kind: string | null; why?: string; unsure?: boolean };
  scriptArg: (args: string[]) => { script: string | null; why?: string };
  splitWinCmd: (t: string) => string[];
  startMatches: (row: Row, start: number) => boolean;
  liveOwners: (table: Row[] | null, owners: Owner[]) => { pid: number }[];
  ownerAbove: (table: Row[], pid: number, owners: Set<number>) => number | null;
  judge: (x: JudgeIn) => Verdict;
};
type Row = { pid: number; ppid: number; startMs: number; cmd: string; args?: string[]; cwd?: string };
type Owner = { pid: number; start?: number | null; handedOver?: boolean };
type JudgeIn = { table: Row[] | null; name: string; seal: unknown; owners?: Owner[]; writers?: string[]; platform?: string };
type Verdict = { why: string | null; owner: number | null; retry?: boolean; unsure?: boolean; gone?: boolean };

const T0 = 1_800_000_000_000;
const NAME = '000000000001-ge-abc.json';
const HASH = 'f'.repeat(64);
const witnessCmd = (name = NAME, hash = HASH) => `node.exe -e "setTimeout(() => {}, 60000)" ${W.MARK} ${name} ${hash}`;
/** The install the window judges for (review r3 H1: its own gates.mjs and ravenseat.mjs, as resolved paths). */
const WRITERS = ['/p/plugin/scripts/orchestrator/gates.mjs', '/p/plugin/scripts/orchestrator/ravenseat.mjs'];
const GATES = 'node /p/plugin/scripts/orchestrator/gates.mjs --full --evidence';
const CLI = 'node /p/plugin/scripts/orchestrator/ravenseat.mjs receive T-1';
/** The judge for that install on Linux command lines (the Windows rules have their own tests below). */
const judge = (x: JudgeIn) => W.judge({ writers: WRITERS, platform: 'linux', ...x });
const judgeSeal = (x: JudgeIn) => judge(x).why;

/**
 * init (1) > claude (5) > merge (10, ravenseat) > gates.mjs window owner (20) > shell (30) > gate command (40) > its
 * child (50); receive (60, ravenseat) under claude.
 */
function table(extra: Row[] = []): Row[] {
  return [
    { pid: 1, ppid: 0, startMs: T0 - 1000, cmd: '' },
    { pid: 5, ppid: 1, startMs: T0, cmd: '' },
    { pid: 10, ppid: 5, startMs: T0 + 1000, cmd: CLI },
    { pid: 20, ppid: 10, startMs: T0 + 2000, cmd: GATES },
    { pid: 30, ppid: 20, startMs: T0 + 3000, cmd: '' },
    { pid: 40, ppid: 30, startMs: T0 + 4000, cmd: '' },
    { pid: 50, ppid: 40, startMs: T0 + 5000, cmd: '' },
    { pid: 60, ppid: 5, startMs: T0 + 6000, cmd: CLI },
    ...extra,
  ];
}
const owner = { pid: 20, start: T0 + 2000 };
const witnessOf = (pid: number, name = NAME, hash = HASH): Row => ({ pid: 900 + pid, ppid: pid, startMs: T0 + 9000, cmd: witnessCmd(name, hash) });
const seal = (pid: number, start: number) => ({ hash: HASH, pid, start });

describe('judge: the writer of a sealed run file, from the OS list', () => {
  it('confirms a known writer outside every window, with its start time, its witness and a live parent', () => {
    expect(judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toBeNull();
    // A start time a little off (two OS readings) is the same process.
    expect(judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 6000 + 1500), owners: [owner] })).toBeNull();
    // Another gate run (gates.mjs) outside the window's tree is a known writer too.
    const other: Row = { pid: 70, ppid: 5, startMs: T0 + 7000, cmd: GATES };
    expect(judgeSeal({ table: table([other, witnessOf(70)]), name: NAME, seal: seal(70, T0 + 7000), owners: [owner] })).toBeNull();
  });

  it('refuses a gate command of a window owner, and its child, even with a witness of its own, and names that owner', () => {
    for (const pid of [40, 50]) {
      const v = judge({ table: table([witnessOf(pid)]), name: NAME, seal: seal(pid, T0 + (pid / 10) * 1000), owners: [owner] });
      expect(v.why).toMatch(/inside a gate run/);
      expect(v.owner).toBe(20);
    }
  });

  it('refuses a name with no witness of the claimed writer: another pid\'s witness, another name or hash, none', () => {
    const t = table([{ ...witnessOf(40), ppid: 40 }]);
    // The gate command (40) started the witness but claims the receive (60) as the writer.
    expect(judgeSeal({ table: t, name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(judgeSeal({ table: table([witnessOf(60, 'other.json')]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(judgeSeal({ table: table([witnessOf(60, NAME, 'e'.repeat(64))]), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    expect(judgeSeal({ table: table(), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] })).toMatch(/no witness/);
    // An unattributed refusal names no owner.
    expect(judge({ table: table(), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] }).owner).toBeNull();
  });

  it('refuses a writer that is gone or whose pid runs another process now, and a line that names nobody', () => {
    expect(judgeSeal({ table: table(), name: NAME, seal: seal(77, T0), owners: [owner] })).toMatch(/not running/);
    expect(judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 60_000), owners: [owner] })).toMatch(/another process/);
    expect(judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: { hash: HASH }, owners: [owner] })).toMatch(/names no writer/);
    expect(judgeSeal({ table: table([witnessOf(60)]), name: NAME, seal: null, owners: [owner] })).toMatch(/names no writer/);
  });

  it('an unreadable process list is no verdict (asked again), never a refusal', () => {
    const v = judge({ table: null, name: NAME, seal: seal(60, T0 + 6000), owners: [owner] });
    expect(v.retry).toBe(true);
    expect(v.why).toMatch(/could not be read/);
  });

  it('a window owner whose pid now runs another process does not count, so its old tree is not refused for it', () => {
    const t = table([witnessOf(40)]);
    expect(judgeSeal({ table: t, name: NAME, seal: seal(40, T0 + 4000), owners: [{ pid: 20, start: T0 - 3_600_000 }] })).not.toMatch(/inside/);
    expect(W.liveOwners(t, [{ pid: 20, start: T0 - 3_600_000 }, { pid: 99 }, { pid: 10 }])).toEqual([{ pid: 10 }]);
  });
});

describe('judge, review r2: orphans and unknown writers are refused', () => {
  it('Windows path: a known writer whose parent died (an intermediate that exited) is refused', () => {
    const orphan: Row = { pid: 80, ppid: 77, startMs: T0 + 8000, cmd: CLI };
    expect(judgeSeal({ table: table([orphan, witnessOf(80)]), name: NAME, seal: seal(80, T0 + 8000), owners: [owner] })).toMatch(/lost its parent/);
    // A parent pid now held by a newer process is a dead parent too.
    const newer: Row = { pid: 77, ppid: 5, startMs: T0 + 50_000, cmd: '' };
    expect(judgeSeal({ table: table([orphan, newer, witnessOf(80)]), name: NAME, seal: seal(80, T0 + 8000), owners: [owner] })).toMatch(/lost its parent/);
  });

  it('Linux path: a sealed line naming pid 1 with an orphaned witness under it, and a writer adopted by pid 1, are refused', () => {
    const t = table([{ pid: 300, ppid: 1, startMs: T0 + 9000, cmd: witnessCmd() }]);
    expect(judgeSeal({ table: t, name: NAME, seal: seal(1, T0 - 1000), owners: [owner] })).toMatch(/lost its parent|neither a gate run/);
    const adopted: Row = { pid: 81, ppid: 1, startMs: T0 + 8000, cmd: GATES };
    expect(judgeSeal({ table: table([adopted, witnessOf(81)]), name: NAME, seal: seal(81, T0 + 8000), owners: [owner] })).toMatch(/lost its parent/);
  });

  it('a subreaper named as the writer (its own command line is no known writer) is refused', () => {
    // A subreaper (systemd --user, 400) adopted the orphaned witness; the forged line names it as the writer.
    const t = table([
      { pid: 400, ppid: 5, startMs: T0 + 500, cmd: '' },
      { pid: 301, ppid: 400, startMs: T0 + 9000, cmd: witnessCmd() },
    ]);
    expect(judgeSeal({ table: t, name: NAME, seal: seal(400, T0 + 500), owners: [owner] })).toMatch(/neither a gate run/);
  });

  it('a `node -e` writer outside every window, with a witness and a live parent, is refused', () => {
    const script: Row = { pid: 82, ppid: 5, startMs: T0 + 8000, cmd: '' };
    expect(judgeSeal({ table: table([script, witnessOf(82)]), name: NAME, seal: seal(82, T0 + 8000), owners: [owner] })).toMatch(/neither a gate run/);
  });

  it('a handed-over window owner is no owner for the gates.mjs it started itself, but still for its gate commands', () => {
    const rerun: Row = { pid: 25, ppid: 20, startMs: T0 + 2500, cmd: GATES };
    const t = table([rerun, witnessOf(25), witnessOf(40)]);
    expect(judge({ table: t, name: NAME, seal: seal(25, T0 + 2500), owners: [owner] }).owner).toBe(20);
    expect(judgeSeal({ table: t, name: NAME, seal: seal(25, T0 + 2500), owners: [{ ...owner, handedOver: true }] })).toBeNull();
    expect(judgeSeal({ table: t, name: NAME, seal: seal(40, T0 + 4000), owners: [{ ...owner, handedOver: true }] })).toMatch(/inside a gate run/);
  });

  it('marks a writer or witness that has ended as gone (the window decides whether that was late), nothing else', () => {
    expect(judge({ table: table(), name: NAME, seal: seal(77, T0), owners: [owner] }).gone).toBe(true);
    expect(judge({ table: table([witnessOf(60)]), name: NAME, seal: seal(60, T0 + 60_000), owners: [owner] }).gone).toBe(true);
    expect(judge({ table: table(), name: NAME, seal: seal(60, T0 + 6000), owners: [owner] }).gone).toBe(true);
    expect(judge({ table: table([witnessOf(40)]), name: NAME, seal: seal(40, T0 + 4000), owners: [owner] }).gone).toBeUndefined();
  });
});

describe('judge, review r3 H1 and L2: a known writer is THIS install\'s gates.mjs or ravenseat.mjs, as node\'s script', () => {
  const L = { writers: WRITERS, platform: 'linux' };
  it('takes the script after node and its options, and compares resolved paths', () => {
    expect(W.writerKind(GATES, L)).toBe('gates');
    expect(W.writerKind(CLI, L)).toBe('ravenseat');
    expect(W.writerKind('node /p/plugin/scripts/orchestrator/../orchestrator/gates.mjs --quick', L)).toBe('gates');
    expect(W.writerKind('node /p/plugin/scripts/orchestrator/gates.mjs.bak', L)).toBeNull();
    // Another folder's orchestrator/gates.mjs (the r2 name rule accepted it) is no known writer of this install.
    expect(W.writerKind('node /x/orchestrator/gates.mjs', L)).toBeNull();
    expect(W.writerKind('node -e "x"', L)).toBeNull();
  });
  it('follow-up M1: another install\'s orchestrator/gates.mjs, ravenseat.mjs or queue.mjs cannot be told (unsure), never confirmed', () => {
    for (const s of ['/home/u/.claude/plugins/cache/ravenseat/ravenseat/0.27.0/scripts/orchestrator/ravenseat.mjs', '/repo/plugin/scripts/orchestrator/gates.mjs', '/x/scripts/orchestrator/queue.mjs']) {
      const v = W.writerOf({ cmd: `node ${s} merge T-1 --done` }, L);
      expect(v).toMatchObject({ kind: null, unsure: true });
      expect(v.why).toMatch(/another install's Ravenseat script/);
    }
    // The same name outside an orchestrator folder, or after a node option, is refused, not unsure.
    expect(W.writerOf({ cmd: 'node /x/gates.mjs' }, L).unsure).toBeUndefined();
    expect(W.writerOf({ cmd: 'node -e x /x/orchestrator/gates.mjs' }, L).unsure).toBeUndefined();
    // This install's queue.mjs (merge starts `queue.mjs set ... done`) is a known writer.
    expect(W.writerKind('node /p/plugin/scripts/orchestrator/queue.mjs set T-1 done', { writers: [...WRITERS, '/p/plugin/scripts/orchestrator/queue.mjs'], platform: 'linux' })).toBe('ravenseat');
    // Through judge: an outside writer of another install is no verdict either way.
    const other: Row = { pid: 88, ppid: 5, startMs: T0 + 8000, cmd: 'node /repo/plugin/scripts/orchestrator/ravenseat.mjs merge T-1' };
    expect(judge({ table: table([other, witnessOf(88)]), name: NAME, seal: seal(88, T0 + 8000), owners: [owner] })).toMatchObject({ owner: null, unsure: true });
  });
  it('refuses any node option before the script (follow-up L1: not a list), wherever the name appears on the line', () => {
    for (const opt of ['-e "GE.append()"', '--eval=x', '-p 1', '--print x', '-r ./hook.js', '--require=./hook.js', '--import ./h.mjs', '--loader ./l.mjs', '--env-file=.env', '-pe 1', '--max-old-space-size=4096', '--no-warnings']) {
      const v = W.writerOf({ cmd: `node ${opt} /p/plugin/scripts/orchestrator/gates.mjs` }, L);
      expect(v.kind).toBeNull();
      expect(v.why).toMatch(/node option -/);
    }
    expect(W.writerOf({ cmd: 'python /p/plugin/scripts/orchestrator/gates.mjs' }, L).why).toMatch(/not started by node/);
    expect(W.scriptArg(['node', '--', '/p/x.mjs'])).toEqual({ script: '/p/x.mjs', at: 2 });
    expect(W.scriptArg(['node', '-']).script).toBeNull();
  });
  it('RT (the r3 grandchild exploit): a live-parented `node -e <forged append> <dir>/orchestrator/gates.mjs` writer is refused', () => {
    const forged = `node -e "require('/p/plugin/scripts/orchestrator/lib/gateEvidence.js').append(f, e)" /p/plugin/scripts/orchestrator/gates.mjs`;
    const keepalive: Row = { pid: 85, ppid: 1, startMs: T0 + 8000, cmd: '' };
    const writer: Row = { pid: 86, ppid: 85, startMs: T0 + 8500, cmd: forged };
    const v = judge({ table: table([keepalive, writer, witnessOf(86)]), name: NAME, seal: seal(86, T0 + 8500), owners: [owner] });
    expect(v.why).toMatch(/node option -e before the script/);
  });
  it('Linux: a relative script resolves against the writer\'s folder from /proc; without one it cannot be told (unsure)', () => {
    const inside: Row = { pid: 87, ppid: 5, startMs: T0 + 8000, cmd: 'node gates.mjs --quick', args: ['node', 'gates.mjs', '--quick'], cwd: '/p/plugin/scripts/orchestrator' };
    expect(judgeSeal({ table: table([inside, witnessOf(87)]), name: NAME, seal: seal(87, T0 + 8000), owners: [owner] })).toBeNull();
    expect(W.writerOf({ ...inside, cwd: '/x' }, L).kind).toBeNull();
    const v = judge({ table: table([{ ...inside, cwd: undefined }, witnessOf(87)]), name: NAME, seal: seal(87, T0 + 8000), owners: [owner] });
    expect(v.unsure).toBe(true);
    expect(v.why).toMatch(/relative path/);
  });
  it('Windows: the command line splits by the Windows rules, letter case is folded, a relative script is unsure', () => {
    const WIN = { writers: ['C:\\Users\\Me\\plugin\\scripts\\orchestrator\\gates.mjs', 'C:\\Users\\Me\\plugin\\scripts\\orchestrator\\ravenseat.mjs'], platform: 'win32' };
    expect(W.splitWinCmd('"C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\x.mjs" --k "say \\"hi\\"" c:\\d\\\\')).toEqual(['C:\\Program Files\\nodejs\\node.exe', 'C:\\a b\\x.mjs', '--k', 'say "hi"', 'c:\\d\\\\']);
    expect(W.writerKind('"C:\\Program Files\\nodejs\\node.exe" "c:\\users\\me\\PLUGIN\\scripts\\orchestrator\\gates.mjs" --quick', WIN)).toBe('gates');
    expect(W.writerKind('node.exe C:/Users/Me/plugin/scripts/orchestrator/ravenseat.mjs receive T-1', WIN)).toBe('ravenseat');
    expect(W.writerKind('node.exe -e "x" C:\\Users\\Me\\plugin\\scripts\\orchestrator\\gates.mjs', WIN)).toBeNull();
    const rel = W.writerOf({ cmd: 'node gates.mjs --quick' }, WIN);
    expect(rel).toMatchObject({ kind: null, unsure: true });
    // On Linux the same letter case difference is another file.
    expect(W.writerKind('node /P/plugin/scripts/orchestrator/gates.mjs', L)).toBeNull();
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
  it('reads the Windows query and the ps listing into the same rows, keeping only witness and known writer lines', () => {
    const win = W.parseWin(JSON.stringify([{ p: 4, q: 0, s: '', c: null }, { p: 40, q: 30, s: '20270115083000.000000+060', c: witnessCmd() }]));
    expect(win).toEqual([
      { pid: 4, ppid: 0, startMs: NaN, cmd: '' },
      { pid: 40, ppid: 30, startMs: Date.UTC(2027, 0, 15, 7, 30), cmd: witnessCmd() },
    ]);
    expect(W.parseWin(JSON.stringify({ p: 7, q: 1, s: T0, c: 'x' }))).toEqual([{ pid: 7, ppid: 1, startMs: T0, cmd: 'x' }]);
    expect(W.parseWin('not json')).toBeNull();
    const now = T0 + 90_061_000;
    const ps = W.parsePs(`    1     0 1-01:01:01 /sbin/init\n   40    30      00:05 node -e x ${W.MARK} ${NAME} ${HASH}\n   41    30   01:00\n   20    10   02:00 ${GATES}\n`, now);
    expect(ps).toEqual([
      { pid: 1, ppid: 0, startMs: now - 90_061_000, cmd: '' },
      { pid: 40, ppid: 30, startMs: now - 5000, cmd: `node -e x ${W.MARK} ${NAME} ${HASH}` },
      { pid: 41, ppid: 30, startMs: now - 60_000, cmd: '' },
      { pid: 20, ppid: 10, startMs: now - 120_000, cmd: GATES },
    ]);
    expect(W.etimeMs('bad')).toBeNaN();
  });

  it('a WMI time uses its own UTC offset: the two 02:30 of the autumn fall-back hour are an hour apart', () => {
    // Central Europe, 25 Oct 2026: 02:30 summer time (+120) comes before 02:30 winter time (+060).
    expect(W.dmtfMs('20261025023000.000000+120')).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(W.dmtfMs('20261025023000.000000+060')).toBe(Date.UTC(2026, 9, 25, 1, 30));
    expect(W.dmtfMs('20261025023000.500000-300')).toBe(Date.UTC(2026, 9, 25, 7, 30, 0, 500));
    expect(W.dmtfMs('')).toBeNaN();
    expect(W.dmtfMs('2026-10-25')).toBeNaN();
  });

  it('a start time matches only when both are known and within the slack', () => {
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, T0 + 4000)).toBe(true);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, T0 + 6000)).toBe(false);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: NaN, cmd: '' }, T0)).toBe(false);
    expect(W.startMatches({ pid: 1, ppid: 0, startMs: T0, cmd: '' }, undefined as never)).toBe(false);
  });
});

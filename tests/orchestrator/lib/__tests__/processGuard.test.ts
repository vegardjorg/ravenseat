// =============================================================
// processGuard.test.ts: the process guard (roadmap 0s part A, lib/processGuard.js).
//
// Locks: (1) the settings and their defaults (register and sweep on; autoKill and lowerPriority off; overtime factor 2);
// (2) the meta a caller hands the guard (lib/treeRun.js): the registry folder only with register on, a short command
// label without values, the track tag, lower priority only for heavy kinds; the child environment keeps the track tag
// and drops the meta; (3) the register: one file per process, read back, removed at the end; (4) the sweep: a dead
// entry is pruned, a live one whose owner is gone or that is over its max time is a finding with the stop command, a
// long heavy run without a track tag is shown apart, nothing else; (5) the automatic stop is off by default and never
// ends a process it cannot confirm as Ravenseat's own guard, and a row whose pid now belongs to another program is gone
// and never named, one that cannot be read has no stop command (PROC-PID-REUSE-1); (6) overtime per track against factor x estimate;
// (7) priority: BELOW_NORMAL, never IDLE, and a failure is no error; (8) a real guard run registers itself while it
// runs, removes the file at the end and tags its command; with lowerPriority on it is BELOW_NORMAL by the time it
// registers (read from outside, FLAKY-GUARD-1); (9) lib/treeRun.js runBounded returns when its run has ended, also while
// a leftover process holds the output, with the same result as before (RUN-PIPE-HANG-1). Only processes this test
// starts run.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { type Kept, endKept, keep } from '../../__tests__/helpers/endKept';
import { cleanEnv } from '../../__tests__/helpers/runNode';

type Entry = Record<string, unknown> & { pid: number; file?: string };
type Sweep = { left: (Entry & { why: string; ageMs: number })[]; untagged: (Entry & { ageMs: number })[]; gone: string[] };
/* eslint-disable @typescript-eslint/no-require-imports */
const PG = require('../../../../plugin/scripts/orchestrator/lib/processGuard.js') as {
  META_ENV: string;
  TRACK_ENV: string;
  UNTAGGED_LONG_MS: number;
  SLACK_MS: number;
  setupOf: (cfg?: object) => { register: boolean; sweep: boolean; autoKill: boolean; lowerPriority: boolean; overtimeFactor: number };
  metaFor: (cfg: object, x: { folder: string; kind: string; track?: string | null; maxMs?: number | null; command?: string }) => string | null;
  withMeta: (env: Record<string, string | undefined>, meta: string | null) => Record<string, string | undefined>;
  childEnv: (env: Record<string, string | undefined>) => Record<string, string | undefined>;
  readMeta: (env: Record<string, string | undefined>) => Record<string, unknown> | null;
  register: (meta: Record<string, unknown>, x: { pid: number; parentPid: number; now?: number }) => string | null;
  unregister: (file: string | null) => void;
  readRegister: (dir: string) => Entry[];
  classify: (entries: Entry[], x: { now: number; alive: (pid: number) => boolean }) => Sweep;
  stopCommand: (pid: number, platform?: string) => string;
  autoStop: (left: Entry[], x: { on: boolean; identify: (pid: number) => boolean; killTree: (pid: number) => void }) => number[];
  overtimeTracks: (tasks: object[], x: { now: number; factor: number }) => { id: string; elapsedMin: number; estimateMin: number }[];
  lowerSelf: (x?: { os?: object }) => boolean;
  doctorRows: (s: Sweep, x: { platform?: string; overtime?: object[]; factor?: number; now?: number }) => { status: string; name: string; message: string; fix: string | null }[];
  pulseItems: (s: Sweep, x?: { platform?: string }) => string[];
};
const TR_PATH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'treeRun.js');
// Hermetic (HE-1, PL-FINDING-2): a child this test starts never inherits the parent's GIT_*, HOME or RAVENSEAT_*. A gate
// run sets RAVENSEAT_TRACK (and may set the guard meta) for its children, so the test's own tag must win.
const hermeticEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return env;
};

// The budget a test hands the real process lookup instead of identify's production budget (PG-FLAKE-1/2): it only ends
// a lookup that truly hangs.
const PATIENT_MS = 240_000;

const temps: string[] = [];
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

describe('settings', () => {
  it('has the defaults: register, sweep and lower priority on, the automatic stop off, overtime at 2x', () => {
    expect(PG.setupOf({})).toEqual({ register: true, sweep: true, autoKill: false, lowerPriority: false, overtimeFactor: 2 });
  });
  it('takes the project values, and a bad factor falls back to the default', () => {
    const s = PG.setupOf({ processGuard: { register: false, autoKill: true, lowerPriority: false }, tracks: { overtimeFactor: 0 } });
    expect(s).toMatchObject({ register: false, autoKill: true, lowerPriority: false, overtimeFactor: 0 });
    expect(PG.setupOf({ tracks: { overtimeFactor: 'x' } }).overtimeFactor).toBe(2);
  });
});

describe('meta for the guard', () => {
  it('names the registry folder, the owner and the max time, and a short label without values', () => {
    const m = JSON.parse(PG.metaFor({}, { folder: '/data', kind: 'gate', track: 'T-1', maxMs: 60_000, command: 'API_KEY=abc123 npm run test -- --reporter dot' }) as string);
    expect(m.dir).toBe(path.join('/data', 'processes'));
    expect(m).toMatchObject({ kind: 'gate', track: 'T-1', owner: 'T-1', maxMs: 60_000, lower: false });
    expect(m.label).not.toContain('abc123');
    expect(m.label).toContain('npm run test');
  });
  it('has no folder with register off, and no meta at all when nothing is on', () => {
    const m = JSON.parse(PG.metaFor({ processGuard: { register: false, lowerPriority: true } }, { folder: '/data', kind: 'gate' }) as string);
    expect(m.dir).toBeNull();
    expect(PG.metaFor({ processGuard: { register: false, lowerPriority: false } }, { folder: '/data', kind: 'gate' })).toBeNull();
  });
  it('lowers nothing by default; with lowerPriority on, only heavy kinds (gate, done, base), never the wait runner', () => {
    expect(JSON.parse(PG.metaFor({}, { folder: '/d', kind: 'done' }) as string).lower).toBe(false);
    const on = { processGuard: { lowerPriority: true } };
    expect(JSON.parse(PG.metaFor(on, { folder: '/d', kind: 'wait' }) as string).lower).toBe(false);
    expect(JSON.parse(PG.metaFor(on, { folder: '/d', kind: 'done' }) as string).lower).toBe(true);
  });
  it('the owner is the command label when there is no track', () => {
    expect(JSON.parse(PG.metaFor({}, { folder: '/d', kind: 'base', command: 'npm test' }) as string).owner).toBe('base: npm test');
  });
  it('tags the environment with the track, and the child keeps the tag but not the meta', () => {
    const meta = PG.metaFor({}, { folder: '/d', kind: 'gate', track: 'T-9' });
    const env = PG.withMeta({ PATH: 'x' }, meta);
    expect(env[PG.TRACK_ENV]).toBe('T-9');
    expect(PG.readMeta(env)?.track).toBe('T-9');
    const child = PG.childEnv(env);
    expect(child[PG.META_ENV]).toBeUndefined();
    expect(child[PG.TRACK_ENV]).toBe('T-9');
    expect(child.PATH).toBe('x');
  });
  it('keeps a track tag the caller already had, and no meta leaves the environment as it was', () => {
    expect(PG.withMeta({ [PG.TRACK_ENV]: 'OLD' }, PG.metaFor({}, { folder: '/d', kind: 'gate' }))[PG.TRACK_ENV]).toBe('OLD');
    expect(PG.withMeta({ A: '1' }, null)).toEqual({ A: '1' });
    expect(PG.readMeta({ [PG.META_ENV]: '{not json' })).toBeNull();
  });
});

describe('the register', () => {
  it('writes one file per process, reads it back and removes it', () => {
    const dir = path.join(tempDir(), 'processes');
    const file = PG.register({ dir, kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: 1000, label: 'npm test' }, { pid: 4242, parentPid: 1, now: 5 });
    expect(file).toBe(path.join(dir, '4242.json'));
    const [e] = PG.readRegister(dir);
    expect(e).toMatchObject({ pid: 4242, parentPid: 1, kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: 1000, label: 'npm test', startedAt: new Date(5).toISOString() });
    PG.unregister(file);
    expect(PG.readRegister(dir)).toEqual([]);
  });
  it('writes nothing without a folder and never throws', () => {
    expect(PG.register({ dir: null }, { pid: 1, parentPid: 1 })).toBeNull();
    expect(PG.readRegister(path.join(tempDir(), 'none'))).toEqual([]);
    expect(() => PG.unregister(path.join(tempDir(), 'none.json'))).not.toThrow();
  });
});

describe('the sweep', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const entry = (pid: number, x: object = {}): Entry => ({ pid, parentPid: 100, kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: 600_000, startedAt: at(1), file: `/r/${pid}.json`, ...x });
  const alive = (pid: number) => [1, 2, 3, 4, 5, 100].includes(pid);

  it('prunes dead entries, finds the ones that outlived their owner or their max time, and shows long untagged runs', () => {
    const s = PG.classify(
      [
        entry(9), // dead
        entry(1, { parentPid: 999 }), // owner gone
        entry(2, { startedAt: at(20) }), // over 10 min + slack
        entry(3, { track: null, owner: 'base: npm test', maxMs: null, startedAt: at(40) }), // untagged, long
        entry(4, { startedAt: at(5) }), // fine
        entry(5, { track: null, kind: 'wait', maxMs: null, startedAt: at(90) }), // not heavy: not shown
      ],
      { now, alive },
    );
    expect(s.gone).toEqual(['/r/9.json']);
    expect(s.left.map((e) => [e.pid, e.why])).toEqual([
      [1, 'owner gone'],
      [2, 'over time'],
    ]);
    expect(s.untagged.map((e) => e.pid)).toEqual([3]);
  });
  // GL-2 (12.12): a row whose pid was reused after a reboot stayed for hours as a live run.
  it('by default a row from before the last boot is gone, even when its pid now runs', () => {
    const real = Date.now();
    const beforeBoot = new Date(real - require('node:os').uptime() * 1000 - 24 * 3_600_000).toISOString();
    const row = { pid: process.pid, parentPid: process.pid, kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: null, startedAt: beforeBoot, file: '/r/old.json', mtimeMs: real - 7 * 3_600_000 };
    expect(PG.classify([row], { now: real }).gone).toEqual(['/r/old.json']);
    const fresh = { ...row, startedAt: new Date(real - 60_000).toISOString(), file: '/r/new.json' };
    expect(PG.classify([fresh], { now: real }).gone).toEqual([]);
  });
  it('a run just over its max time is not a finding yet (slack)', () => {
    const s = PG.classify([entry(2, { maxMs: 600_000, startedAt: new Date(now - 600_000 - PG.SLACK_MS + 1000).toISOString() })], { now, alive });
    expect(s.left).toEqual([]);
  });
  it('names the stop command for the platform: the whole tree', () => {
    expect(PG.stopCommand(77, 'win32')).toBe('taskkill /pid 77 /T /F');
    expect(PG.stopCommand(77, 'linux')).toBe('kill -KILL -- -77');
  });
  it('doctor and the pulse name pid, owner, age and the stop command', () => {
    const s = PG.classify([entry(1, { parentPid: 999, startedAt: at(75) })], { now, alive });
    const rows = PG.doctorRows(s, { platform: 'linux' });
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'processes' });
    expect(rows[0].message).toContain('pid 1');
    expect(rows[0].message).toContain('T-1');
    expect(rows[0].message).toContain('1 h 15 min');
    expect(rows[0].fix).toContain('kill -KILL -- -1');
    const items = PG.pulseItems(s, { platform: 'win32' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^PROCESS 1: /);
    expect(items[0]).toContain('taskkill /pid 1 /T /F');
  });
  it('nothing to say gives an OK row and no pulse item', () => {
    const s = PG.classify([], { now, alive });
    expect(PG.doctorRows(s, {})).toEqual([{ status: 'OK', name: 'processes', message: 'no process Ravenseat started is left over', fix: null }]);
    expect(PG.pulseItems(s)).toEqual([]);
  });
  it('untagged long runs are an INFO row, display only', () => {
    const s = PG.classify([entry(3, { track: null, owner: 'base: npm test', maxMs: null, startedAt: at(40) })], { now, alive });
    const rows = PG.doctorRows(s, { platform: 'linux' });
    expect(rows.map((r) => r.status)).toEqual(['OK', 'INFO']);
    expect(rows[1].message).toContain('pid 3');
    expect(PG.pulseItems(s)).toEqual([]);
  });
});

describe('the automatic stop', () => {
  const left = [{ pid: 11 }, { pid: 12 }] as Entry[];
  it('is off by default and then stops nothing', () => {
    const killed: number[] = [];
    expect(PG.autoStop(left, { on: false, identify: () => true, killTree: (p) => killed.push(p) })).toEqual([]);
    expect(killed).toEqual([]);
  });
  it('stops only what it can confirm as its own guard', () => {
    const killed: number[] = [];
    expect(PG.autoStop(left, { on: true, identify: (p) => p === 12, killTree: (p) => killed.push(p) })).toEqual([12]);
    expect(killed).toEqual([12]);
  });
  // PG-FLAKE-2 (L1): the real-run tests hand identify a patient spawnSync, so the production budget is locked here.
  it('identify keeps its production budget: 15 s for the PowerShell lookup, 5 s for ps; a timeout is false', () => {
    const I = PG as unknown as { identify: (pid: number, x?: { platform?: string; spawnSync?: unknown }) => boolean };
    const seen: { cmd: string; timeout: unknown }[] = [];
    const fake = (stdout: string, status: number | null) => (cmd: string, _args: string[], opts: { timeout?: number }) => {
      seen.push({ cmd, timeout: opts.timeout });
      return { status, stdout };
    };
    expect(I.identify(42, { platform: 'win32', spawnSync: fake('node C:/x/lib/treeRun.js guard 1 exec y', 0) })).toBe(true);
    expect(I.identify(42, { platform: 'linux', spawnSync: fake('node /x/lib/treeRun.js guard 1 exec y', 0) })).toBe(true);
    expect(seen).toEqual([
      { cmd: 'powershell.exe', timeout: 15_000 },
      { cmd: 'ps', timeout: 5000 },
    ]);
    // A lookup cut by its budget has no status: never confirmed, so never stopped.
    expect(I.identify(42, { platform: 'win32', spawnSync: fake('node C:/x/lib/treeRun.js guard 1 exec y', null) })).toBe(false);
  });
});

describe('overtime per track', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  const started = (min: number) => new Date(now - min * 60_000).toISOString();
  it('a running track over factor x estimate is listed, with elapsed and estimate minutes', () => {
    // class K weight 1, content 30 min: estimate 30, so over 60 min at factor 2
    const tasks = [
      { id: 'A', status: 'running', class: 'K', content_min: 30, started: started(70) },
      { id: 'B', status: 'running', class: 'K', content_min: 30, started: started(50) },
      { id: 'C', status: 'review', class: 'K', content_min: 30, started: started(300) },
      { id: 'D', status: 'running', class: 'K', content_min: 30 },
    ];
    expect(PG.overtimeTracks(tasks, { now, factor: 2 })).toEqual([{ id: 'A', elapsedMin: 70, estimateMin: 30 }]);
  });
  it('factor 0 turns it off', () => {
    expect(PG.overtimeTracks([{ id: 'A', status: 'running', content_min: 1, started: started(500) }], { now, factor: 0 })).toEqual([]);
  });
  it('doctor warns per track, never fails', () => {
    const rows = PG.doctorRows(PG.classify([], { now, alive: () => false }), { overtime: [{ id: 'A', elapsedMin: 70, estimateMin: 30 }], factor: 2 });
    const o = rows.find((r) => r.name === 'overtime');
    expect(o?.status).toBe('WARN');
    expect(o?.message).toContain('A');
    expect(o?.message).toContain('70 min');
  });
});

describe('priority', () => {
  it('asks for BELOW_NORMAL on this process, never IDLE', () => {
    const calls: number[][] = [];
    const fake = { constants: os.constants, setPriority: (a: number, b?: number) => calls.push(b === undefined ? [a] : [a, b]) };
    expect(PG.lowerSelf({ os: fake })).toBe(true);
    expect(calls).toEqual([[0, os.constants.priority.PRIORITY_BELOW_NORMAL]]);
    expect(calls.flat()).not.toContain(os.constants.priority.PRIORITY_LOWEST);
  });
  it('a refusal is no error', () => {
    const fake = { constants: os.constants, setPriority: () => { throw new Error('EACCES'); } };
    expect(PG.lowerSelf({ os: fake })).toBe(false);
  });
});

describe('the hook-ins (doctor, pulse, Checks)', () => {
  type Rows = { status: string; name: string; message: string; fix: string | null }[];
  const H = PG as unknown as {
    rowsFor: (x: object) => Rows;
    pulseFor: (x: object) => string[];
    factsFor: (x: object) => { left: { pid: number; stop: string }[]; untagged: object[]; overtime: object[]; factor: number };
    cardLine: (key: string, f: object) => string | null;
  };
  // A pid that is surely gone: a process this test started and that has ended.
  const deadPid = () => spawnSync(process.execPath, ['-e', '0'], { env: hermeticEnv() }).pid as number;
  // CI fix (run 48994932717, ubuntu): rowsFor and pulseFor judge a row by the GL-2 rule (lib/pidIdentity.js
  // holderAlive), which on Linux reads the pid's real start from /proc. A row claiming this process started 5 min ago,
  // while the vitest worker started seconds ago, is rightly a reused pid there (gone, no finding). Those tests register
  // this process with its true start (`own`); the read-only facts test (pid-only alive) keeps the 5 min age it shows.
  const ownStart = () => new Date(Date.now() - process.uptime() * 1000).toISOString();
  // What the process query answers for a row (PROC-PID-REUSE-1), so these tests start no PowerShell or ps.
  const ours = () => 'ours';
  const setUp = ({ own = false }: { own?: boolean } = {}) => {
    const folder = tempDir();
    const dir = path.join(folder, 'processes');
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    fs.mkdirSync(dir, { recursive: true });
    // This test's own process, registered as if its starter were gone: a finding that must never be stopped (not a guard).
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, parentPid: deadPid(), kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: null, startedAt: own ? ownStart() : old }));
    const stale = path.join(dir, `${deadPid()}.json`);
    fs.writeFileSync(stale, JSON.stringify({ pid: Number(path.basename(stale, '.json')), parentPid: 1, kind: 'gate', startedAt: old }));
    fs.utimesSync(stale, new Date(Date.now() - 10 * 60_000), new Date(Date.now() - 10 * 60_000));
    return { folder, stale };
  };

  it('doctor: a WARN row for the finding, the stale file removed, nothing stopped while autoKill is off', () => {
    const { folder, stale } = setUp({ own: true });
    const killed: number[] = [];
    const rows = H.rowsFor({ folder, cfg: {}, tasks: [], whose: ours, killTree: (p: number) => killed.push(p) });
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'processes' });
    expect(rows[0].message).toContain(`pid ${process.pid}`);
    expect(fs.existsSync(stale)).toBe(false);
    expect(killed).toEqual([]);
  });
  it('autoKill on still leaves a process it cannot confirm as its own guard', () => {
    const { folder } = setUp({ own: true });
    const killed: number[] = [];
    // PG-FLAKE-2: rowsFor runs the real identify, which asks PowerShell (Windows, 15 s budget) or ps (5 s). On a loaded
    // machine that budget ran out, so identify said false for the wrong reason and the test could outlast its own
    // timeout. As in PG-FLAKE-1, the real lookup gets a patient spawnSync: identify reads child_process.spawnSync at each
    // call, so the test swaps it in for this call only and checks that the lookup really finished.
    const cp = require('node:child_process') as { spawnSync: typeof spawnSync };
    const original = cp.spawnSync;
    const lookups: { pid: string; status: number | null }[] = [];
    cp.spawnSync = ((cmd: string, args: string[], opts: object) => {
      const r = original(cmd, args, { ...opts, timeout: PATIENT_MS, env: cleanEnv() });
      lookups.push({ pid: String(args[args.length - 1]), status: r.status });
      return r;
    }) as unknown as typeof spawnSync;
    let rows: Rows = [];
    try {
      rows = H.rowsFor({ folder, cfg: { processGuard: { autoKill: true } }, tasks: [], killTree: (p: number) => killed.push(p) });
    } finally {
      cp.spawnSync = original;
    }
    expect(killed).toEqual([]);
    // The lookup ran for this test's own process and answered (status 0), so false means "not a guard", not a timeout.
    expect(lookups).toHaveLength(1);
    expect(lookups[0].pid).toContain(String(process.pid));
    expect(lookups[0].status).toBe(0);
    // PROC-PID-REUSE-1, through the real lookup: this pid runs vitest, not a guard, so the row is gone and unnamed.
    expect(rows).toEqual([{ status: 'OK', name: 'processes', message: 'no process Ravenseat started is left over', fix: null }]);
    expect(fs.readdirSync(path.join(folder, 'processes'))).toEqual([]);
  }, PATIENT_MS + 30_000);

  // PROC-PID-REUSE-1 (FR-239): Windows gave a dead guard's pid to another program, and the pulse printed its taskkill.
  describe('a pid that now belongs to another program (PROC-PID-REUSE-1)', () => {
    const stopText = /taskkill|kill -KILL/;
    /** One live row (this process); `x` makes it a leftover or a long untagged run. */
    const oneRow = (x: object) => {
      const folder = tempDir();
      const dir = path.join(folder, 'processes');
      fs.mkdirSync(dir);
      const file = path.join(dir, `${process.pid}.json`);
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, parentPid: process.pid, kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: null, startedAt: ownStart(), ...x }));
      return { folder, file };
    };
    const leftover = () => oneRow({ parentPid: deadPid() });
    // Judged two hours from now, so a run that started just now has run long; its pid and start stay true.
    const later = () => Date.now() + 2 * 3_600_000;
    const untagged = () => oneRow({ track: null, owner: 'base: npm test' });

    it('the row is gone: its file is removed and no stop command is printed (pulse and doctor)', () => {
      const a = leftover();
      expect(H.pulseFor({ folder: a.folder, cfg: {}, whose: () => 'other' })).toEqual([]);
      expect(fs.existsSync(a.file)).toBe(false);
      const b = leftover();
      expect(JSON.stringify(H.rowsFor({ folder: b.folder, cfg: {}, whose: () => 'other' }))).not.toMatch(stopText);
      expect(fs.existsSync(b.file)).toBe(false);
    });
    it('the Checks card does not name it, and removes nothing (read only)', () => {
      const { folder, file } = leftover();
      expect(H.factsFor({ folder, cfg: {}, whose: () => 'other' }).left).toEqual([]);
      expect(fs.existsSync(file)).toBe(true);
    });
    it('a long untagged run is held to the same rule', () => {
      const { folder, file } = untagged();
      expect(H.factsFor({ folder, cfg: {}, now: later(), whose: () => 'other' }).untagged).toEqual([]);
      expect(H.rowsFor({ folder, cfg: {}, now: later(), whose: () => 'other' }).map((r) => r.status)).toEqual(['OK']);
      expect(fs.existsSync(file)).toBe(false);
    });
    it('a real leftover guard is still named with its stop command', () => {
      const { folder, file } = leftover();
      const stop = `taskkill /pid ${process.pid} /T /F`;
      expect(H.pulseFor({ folder, cfg: {}, platform: 'win32', whose: ours })[0]).toContain(stop);
      expect(H.rowsFor({ folder, cfg: {}, platform: 'win32', whose: ours })[0].fix).toContain(stop);
      expect(H.cardLine('processes-left', H.factsFor({ folder, cfg: {}, platform: 'win32', whose: ours }))).toContain(stop);
      expect(fs.existsSync(file)).toBe(true);
    });
    it('a program that cannot be read: the line says so, prints no stop command, and nothing is stopped or removed', () => {
      const { folder, file } = leftover();
      const killed: number[] = [];
      const x = { folder, cfg: { processGuard: { autoKill: true } }, whose: () => 'unknown', killTree: (p: number) => killed.push(p) };
      const lines = [H.pulseFor(x)[0], JSON.stringify(H.rowsFor(x)), H.cardLine('processes-left', H.factsFor(x))];
      for (const line of lines) {
        expect(line).toContain(`pid ${process.pid}`);
        expect(line).toContain('could not be read');
        expect(line).not.toMatch(stopText);
      }
      expect(killed).toEqual([]);
      expect(fs.existsSync(file)).toBe(true);
    });
    it('an untagged run that cannot be read gets no stop command either', () => {
      const { folder } = untagged();
      const x = { folder, cfg: {}, now: later(), whose: () => 'unknown' };
      for (const line of [JSON.stringify(H.rowsFor(x)), H.cardLine('processes-untagged', H.factsFor(x))]) {
        expect(line).toContain('could not be read');
        expect(line).not.toMatch(stopText);
      }
    });
    it('whose reads the command line: ours, another program, a guard of another starter, or unknown', () => {
      const W = PG as unknown as { whose: (row: object, x: { platform: string; spawnSync: unknown }) => string };
      const say = (stdout: string, status: number | null = 0) => ({ platform: 'win32', spawnSync: () => ({ status, stdout }) });
      const row = { pid: 42, parentPid: 7 };
      expect(W.whose(row, say('"C:\\node.exe" "C:\\a b\\lib\\treeRun.js" guard 7 shell "npm test"\r\n'))).toBe('ours');
      expect(W.whose(row, say('"C:\\Program Files\\WindowsApps\\ms-teams.exe" --x\r\n'))).toBe('other');
      expect(W.whose(row, say('node /x/lib/treeRun.js guard 8 shell y'))).toBe('other');
      expect(W.whose(row, say('\r\n'))).toBe('unknown'); // another user's process: no command line
      expect(W.whose(row, say('node /x/lib/treeRun.js guard 7 shell y', null))).toBe('unknown'); // cut by the budget
      const broken = () => {
        throw new Error('EPERM');
      };
      expect(W.whose(row, { platform: 'linux', spawnSync: broken })).toBe('unknown');
    });
  });
  it('the pulse names it; sweep off gives no row and no line', () => {
    const { folder } = setUp({ own: true });
    expect(H.pulseFor({ folder, cfg: {}, whose: ours, killTree: () => {} })[0]).toMatch(new RegExp(`^PROCESS ${process.pid}: `));
    expect(H.pulseFor({ folder, cfg: { processGuard: { sweep: false } } })).toEqual([]);
    expect(H.rowsFor({ folder, cfg: { processGuard: { sweep: false } }, tasks: [] })).toEqual([]);
  });
  it('the Checks facts and card lines name pid, owner, age and the stop command', () => {
    // AUD-B2-2 (8c): the facts judge a row by the boot rule too, so the row carries this process's true start.
    const { folder } = setUp({ own: true });
    const f = H.factsFor({ folder, cfg: {}, tasks: [], platform: 'win32', whose: ours });
    expect(f.left.map((e) => e.pid)).toEqual([process.pid]);
    const line = H.cardLine('processes-left', f) as string;
    expect(line).toMatch(new RegExp(`pid ${process.pid} \\(T-1, \\d+ min, owner gone\\)`));
    expect(line).toContain(`taskkill /pid ${process.pid} /T /F`);
    expect(H.cardLine('tracks-overtime', { overtime: [{ id: 'A', elapsedMin: 70, estimateMin: 30 }], factor: 2 })).toBe('Over 2x the estimate: A (70 min, estimate 30 min).');
    expect(H.cardLine('processes-untagged', f)).toBeNull();
  });
  it('AUD-B2-2 (8c): a row from before the last boot is not shown with a stop command, though its pid runs now', () => {
    const folder = tempDir();
    const dir = path.join(folder, 'processes');
    fs.mkdirSync(dir, { recursive: true });
    const beforeBoot = new Date(Date.now() - os.uptime() * 1000 - 24 * 3_600_000).toISOString();
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, parentPid: deadPid(), kind: 'gate', owner: 'T-1', track: 'T-1', maxMs: null, startedAt: beforeBoot }));
    const f = H.factsFor({ folder, cfg: {}, tasks: [], platform: 'win32' });
    expect(f.left).toEqual([]);
    expect(f.untagged).toEqual([]);
  });
});

describe('a real guard run', () => {
  // PG-FLAKE-1: these runs wait on the guard's own exit (the 'close' event), never on a fixed budget. With
  // lowerPriority on, the guard and its command run BELOW_NORMAL, so on a machine busy with normal-priority work (a full
  // suite, other gates) the OS starves them: two node starts then took over 30 s, spawnSync's timeout killed only the
  // guard (status null) and still waited for the command's pipes ('expected null to be +0' after 39-62 s). The ceiling
  // below only ends a run that truly hangs, and then the whole tree, so nothing is left behind.
  const CEILING_MS = 240_000;
  const TR = require('../../../../plugin/scripts/orchestrator/lib/treeRun.js') as { killTree: (pid: number) => void; alive: (pid: number) => boolean };
  type Run = { status: number | null; signal: string | null; stdout: string; stderr: string; ms: number; hung: boolean };
  const runGuard = (args: string[], env: NodeJS.ProcessEnv): Promise<Run> =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const c = spawn(process.execPath, [TR_PATH, 'guard', String(process.pid), ...args], {
        env,
        windowsHide: true,
        detached: process.platform !== 'win32', // POSIX: its own group, so killTree at the ceiling ends the command too
      });
      let stdout = '';
      let stderr = '';
      let hung = false;
      c.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
      c.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
      const ceiling = setTimeout(() => {
        hung = true;
        if (c.exitCode === null && c.signalCode === null) TR.killTree(c.pid as number); // after its end the number can be another's
      }, CEILING_MS);
      c.on('error', (e) => {
        clearTimeout(ceiling);
        reject(e);
      });
      c.on('close', (status, signal) => {
        clearTimeout(ceiling);
        resolve({ status, signal, stdout, stderr, ms: Date.now() - t0, hung });
      });
    });
  const why = (r: Run) => `status ${r.status}, signal ${r.signal}, ${r.ms} ms${r.hung ? ', hit the ceiling' : ''}, stderr: ${r.stderr.slice(0, 500)}`;

  // FLAKY-GUARD-1: a run with lowerPriority on is BELOW_NORMAL from the guard's lowerSelf to its exit, so its length
  // was the machine's load, not the code (0.5 s idle, 25 s under two vitest runs and busy threads, 257 s and the
  // ceiling in PERM-10's receive gate). The register run below stays at normal priority, and the priority run is read
  // from outside: the test waits on the guard's priority class turning BELOW_NORMAL, gives it the normal class back
  // and then waits on its register file, so no step waits on CPU time a BELOW_NORMAL process gets only when the
  // machine is idle.
  it('registers while it runs, removes the file after and tags the command', async () => {
    const data = tempDir();
    const meta = PG.metaFor({}, { folder: data, kind: 'gate', track: 'T-REAL', maxMs: 60_000, command: 'node -e probe' });
    const dir = path.join(data, 'processes');
    // The command: its own priority, its environment's tag and meta, and the register as it sees it while running.
    const script =
      `const fs=require('fs');const os=require('os');` +
      `const files=fs.readdirSync(${JSON.stringify(dir)});` +
      `console.log(JSON.stringify({prio:os.getPriority(),track:process.env.RAVENSEAT_TRACK??null,meta:process.env.RAVENSEAT_GUARD_META??null,files}))`;
    const r = await runGuard(['exec', process.execPath, '-e', script], PG.withMeta(hermeticEnv(), meta));
    expect(r.status, why(r)).toBe(0);
    const seen = JSON.parse(r.stdout.trim().split('\n').pop() as string);
    expect(seen.files).toHaveLength(1);
    expect(seen.track).toBe('T-REAL');
    expect(seen.meta).toBeNull();
    expect(seen.prio).toBe(os.getPriority()); // lowerPriority is off by default: the command keeps the caller's
    expect(fs.readdirSync(dir)).toEqual([]);
  }, CEILING_MS + 30_000);
  it('with lowerPriority on, the guard lowers itself to BELOW_NORMAL and registers', async () => {
    const data = tempDir();
    const meta = PG.metaFor({ processGuard: { lowerPriority: true } }, { folder: data, kind: 'gate', track: 'T-LOW', maxMs: 60_000, command: 'node -e wait' });
    const dir = path.join(data, 'processes');
    const g = spawn(process.execPath, [TR_PATH, 'guard', String(process.pid), 'exec', process.execPath, '-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore',
      env: PG.withMeta(hermeticEnv(), meta),
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let exited = false;
    g.once('exit', () => (exited = true));
    try {
      // The signals, read from outside at normal priority: first the guard's priority class turns BELOW_NORMAL (its
      // lowerSelf, which runs before it registers and spawns the command, so the command inherits the class), then its
      // register file. The ceiling only ends a guard that never gets there; an early exit fails at once.
      const pid = g.pid as number;
      const LOW = os.constants.priority.PRIORITY_BELOW_NORMAL;
      const file = path.join(dir, `${pid}.json`);
      const prioOf = () => {
        try {
          return os.getPriority(pid);
        } catch {
          return null; // not started yet, or gone (then `exited` ends the wait)
        }
      };
      // The result is the condition as the loop last saw it, so the assert does not read the guard a second time (it
      // could exit or change class between the wait and a new read).
      const until = async (done: () => boolean) => {
        const t0 = Date.now();
        let ok = done();
        while (!ok && !exited && Date.now() - t0 < CEILING_MS) {
          await new Promise((res) => setTimeout(res, 50));
          ok = done();
        }
        return { ok, ms: Date.now() - t0 };
      };
      const low = await until(() => prioOf() === LOW);
      expect(low.ok, `not BELOW_NORMAL after ${low.ms} ms, guard exited: ${exited}`).toBe(true);
      // Give the guard its normal class back, so the rest (register, spawn) does not wait on the machine's load. POSIX
      // may refuse a non-root caller to raise it again; the rest then runs at nice 10, which still gets its share there.
      try {
        os.setPriority(pid, os.constants.priority.PRIORITY_NORMAL);
      } catch {
        // see above
      }
      const registered = await until(() => fs.existsSync(file));
      expect(registered.ok, `no register file after ${registered.ms} ms, guard exited: ${exited}`).toBe(true);
      const row = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(row).toMatchObject({ pid, parentPid: process.pid, track: 'T-LOW', kind: 'gate' });
    } finally {
      if (!exited) TR.killTree(g.pid as number); // after its end the number can be another's
    }
    if (!exited) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, CEILING_MS);
        g.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    expect(TR.alive(g.pid as number)).toBe(false);
  }, 2 * CEILING_MS + 30_000);
  it('identify confirms a real guard (one this test started, and ends)', async () => {
    const g = spawn(process.execPath, [TR_PATH, 'guard', String(process.pid), 'exec', process.execPath, '-e', 'setTimeout(()=>{},60000)'], {
      stdio: 'ignore',
      env: hermeticEnv(),
      detached: true,
      windowsHide: true,
    });
    try {
      // The guard's command line exists from its start, so no wait is needed. identify asks PowerShell (Windows) with a
      // 15 s budget, which a loaded machine can exceed (seen: false after 14.7 s); the test hands it the same spawnSync
      // with the ceiling instead, so it still proves the real lookup and the real match.
      const I = PG as unknown as { identify: (pid: number, x?: { spawnSync?: typeof spawnSync }) => boolean };
      const patient = ((cmd: string, args: string[], opts: object) => spawnSync(cmd, args, { ...opts, timeout: CEILING_MS, env: cleanEnv() })) as unknown as typeof spawnSync;
      expect(I.identify(g.pid as number, { spawnSync: patient })).toBe(true);
    } finally {
      if (g.exitCode === null && g.signalCode === null) TR.killTree(g.pid as number); // after its end the number can be another's
    }
    // Wait on the exit event (killTree is synchronous, so it may have fired already), with the ceiling.
    if (g.exitCode === null && g.signalCode === null) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, CEILING_MS);
        g.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    expect(TR.alive(g.pid as number)).toBe(false);
  }, 2 * CEILING_MS + 30_000);
  it('without meta registers nothing and leaves the priority alone', async () => {
    const r = await runGuard(['exec', process.execPath, '-e', 'console.log(require("os").getPriority())'], PG.childEnv(hermeticEnv()));
    expect(r.status, why(r)).toBe(0);
    expect(Number(r.stdout.trim())).toBe(os.getPriority());
  }, CEILING_MS + 30_000);
});

// Salvaged from hard2ProcessKeys.test.ts (TC-1c): taskkill never hangs the caller, and a stuck one falls back.
describe('killTree on Windows (HARD-2)', () => {
  const TR = require('../../../../plugin/scripts/orchestrator/lib/treeRun.js') as {
    TASKKILL_TIMEOUT_MS: number;
    killTree: (pid: number, platform: string, run: (cmd: string, args: string[], opts: Record<string, unknown>) => unknown) => void;
  };
  it('passes a bounded timeout to taskkill', () => {
    const calls: Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }> = [];
    TR.killTree(999_999_999, 'win32', (cmd, args, opts) => (calls.push({ cmd, args, opts }), { status: 0 }));
    expect(calls).toEqual([{ cmd: 'taskkill', args: ['/pid', '999999999', '/T', '/F'], opts: expect.objectContaining({ timeout: TR.TASKKILL_TIMEOUT_MS }) }]);
    expect(TR.TASKKILL_TIMEOUT_MS).toBeGreaterThan(0);
    expect(TR.TASKKILL_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('a taskkill that timed out falls back to killing the process itself', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: cleanEnv() });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const err = Object.assign(new Error('spawnSync taskkill ETIMEDOUT'), { code: 'ETIMEDOUT' });
    TR.killTree(child.pid as number, 'win32', () => ({ status: null, error: err }));
    await expect(Promise.race([exited.then(() => 'gone'), new Promise((r) => setTimeout(() => r('alive'), 10_000))])).resolves.toBe('gone');
  });
});

// RUN-PIPE-HANG-1: runBounded returned only when a process that had left the run's tree closed the output it inherited,
// at most 30 s (FALLBACK_MS) past the limit, and then called a green run timed out. Real processes: the bug is in what
// the operating system does with inherited handles, so a fake spawn cannot show it.
describe('runBounded with real processes (RUN-PIPE-HANG-1)', () => {
  type Bounded = { status: number | null; stdout: string; stderr: string; timedOut: boolean; error?: Error & { code?: string } };
  const TR = require('../../../../plugin/scripts/orchestrator/lib/treeRun.js') as {
    alive: (pid: number) => boolean;
    GRACE_MS: number;
    leftInGroup: (pid: number, platform: string, kill: (pid: number, signal: unknown) => void) => boolean;
    runBounded: (command: string, o: { cwd: string; timeoutMs: number; maxBuffer?: number; spawn: (f: string, a: string[], o: object) => unknown }) => Bounded;
  };
  const LIMIT_MS = 60_000; // for a run that ends by itself
  const run = (command: string, cwd: string, o: { timeoutMs?: number; maxBuffer?: number } = {}) =>
    TR.runBounded(command, { cwd, timeoutMs: LIMIT_MS, ...o, spawn: (f, a, opts) => spawnSync(f, a, { ...opts, env: hermeticEnv() }) });
  const script = (dir: string, name: string, text: string) => {
    fs.writeFileSync(path.join(dir, name), text);
    return `node ${name}`;
  };

  // How long the leftover lives by itself. Under the short limit below plus FALLBACK_MS, so a call that waits for it
  // returns after its end: "the leftover still lives when the call returns" is the whole check, with no clock.
  const HOLD_MS = 32_000;
  /**
   * leave.cjs starts a detached process that inherits stdout and stderr, waits until it runs, and ends. With the
   * argument in-group the process is not detached: on POSIX it stays in the run's process group.
   */
  const withLeftover = () => {
    const dir = tempDir();
    script(
      dir,
      'hold.cjs',
      `const fs = require('node:fs');
fs.writeFileSync('holder.tmp', String(process.pid));
fs.renameSync('holder.tmp', 'holder.pid');
process.chdir(require('node:path').parse(process.cwd()).root); // it holds the output only, not the folder
setTimeout(() => process.exit(0), ${HOLD_MS});
`,
    );
    const leave = script(
      dir,
      'leave.cjs',
      `const fs = require('node:fs');
require('node:child_process')
  .spawn(process.execPath, ['hold.cjs'], { detached: process.argv[2] !== 'in-group', stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
  .unref();
const t = setInterval(() => {
  if (!fs.existsSync('holder.pid')) return;
  clearInterval(t);
  console.log('to out');
  console.error('to err');
  process.exitCode = 3;
}, 20);
`,
    );
    /** True when the leftover lives; it is then ended, so the test leaves nothing behind. */
    const livedOn = () => {
      const file = path.join(dir, 'holder.pid');
      const pid = Number(fs.readFileSync(file, 'utf8'));
      const lives = TR.alive(pid);
      const kept: Kept = new Map();
      keep(kept, file, pid);
      endKept(kept);
      return lives;
    };
    return { dir, leave, livedOn };
  };

  it.skipIf(process.platform === 'win32')('POSIX: a leftover still in the process group of the run is ended when the grace runs out', async () => {
    const { dir, leave, livedOn } = withLeftover();
    const r = run(`${leave} in-group`, dir);
    expect(r).toMatchObject({ status: 3, stdout: 'to out\n', stderr: 'to err\n', timedOut: false });
    // A moment for init to reap the ended process (until then its pid still answers), far under HOLD_MS.
    const pid = Number(fs.readFileSync(path.join(dir, 'holder.pid'), 'utf8'));
    for (let i = 0; i < 50 && TR.alive(pid); i++) await new Promise((res) => setTimeout(res, 100));
    expect(livedOn(), 'a background child in the process group outlived the run').toBe(false);
  }, 120_000);

  it.skipIf(process.platform === 'win32')('POSIX: a stop signal during the grace ends the leftover in the process group of the run too', async () => {
    const { dir, leave, livedOn } = withLeftover();
    const s = spawn(process.execPath, [TR_PATH, String(LIMIT_MS), `${leave} in-group`, String(process.pid)], { cwd: dir, env: hermeticEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    const ended = new Promise<number | null>((resolve) => s.once('exit', (code) => resolve(code)));
    // The command writes as it ends, so one second later its guard is gone and the grace (5 s) runs. A slower machine
    // gets the signal before that, and then the whole tree is ended: the same outcome.
    await new Promise((resolve) => s.stdout.once('data', resolve));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    s.kill('SIGTERM');
    expect(await ended, 'ended by the grace, not by the signal').toBe(1);
    const pid = Number(fs.readFileSync(path.join(dir, 'holder.pid'), 'utf8'));
    for (let i = 0; i < 50 && TR.alive(pid); i++) await new Promise((res) => setTimeout(res, 100));
    expect(livedOn(), 'the leftover outlived the stop').toBe(false);
  }, 120_000);

  it('the group of an ended run is only signalled later when something was left in it as the guard ended', () => {
    const asked: unknown[][] = [];
    const answer = (code: string | null) => (pid: number, signal: unknown) => {
      asked.push([pid, signal]);
      if (code) throw Object.assign(new Error(code), { code });
    };
    expect(TR.leftInGroup(42, 'linux', answer(null))).toBe(true);
    expect(TR.leftInGroup(42, 'linux', answer('EPERM'))).toBe(true);
    // Empty: the number is free, and can be another program's group before the grace is over.
    expect(TR.leftInGroup(42, 'linux', answer('ESRCH'))).toBe(false);
    expect(asked).toEqual([[-42, 0], [-42, 0], [-42, 0]]); // signal 0 only asks
    expect(TR.leftInGroup(42, 'win32', answer(null))).toBe(false);
    expect(asked).toHaveLength(3);
  });

  it('the grace is short: a fixed bound, since a clock around the real runs below would measure the load of the machine', () => {
    expect(TR.GRACE_MS).toBeGreaterThan(0);
    expect(TR.GRACE_MS).toBeLessThanOrEqual(5000);
  });

  it('the command ended while a leftover process holds its output: returns with the exit code and the output so far', () => {
    const { dir, leave, livedOn } = withLeftover();
    const r = run(leave, dir);
    expect(livedOn(), 'the call waited for the leftover process (or ended it)').toBe(true);
    expect(r).toMatchObject({ status: 3, stdout: 'to out\n', stderr: 'to err\n', timedOut: false });
    expect(r.error).toBeUndefined();
  }, 120_000);

  it('the limit is reached while a leftover process holds the output: returns with timedOut', () => {
    const { dir, livedOn } = withLeftover();
    const hang = script(
      dir,
      'hang.cjs',
      `require('node:child_process').spawnSync(process.execPath, ['leave.cjs'], { stdio: 'inherit', windowsHide: true });
setTimeout(() => {}, 60000);
`,
    );
    const r = run(hang, dir, { timeoutMs: 8000 });
    expect(livedOn(), 'the call waited for the leftover process (or ended it)').toBe(true);
    expect(r).toMatchObject({ status: 1, stdout: 'to out\n', timedOut: true });
    expect(r.error).toBeUndefined();
  }, 120_000);

  it('the result of a green run, a red run, a run over the limit and one that cannot start', () => {
    const dir = tempDir();
    const say = script(dir, 'say.cjs', "console.log('to out');console.error('to err');process.exitCode = Number(process.argv[2]);\n");
    for (const status of [0, 3]) {
      const r = run(`${say} ${status}`, dir);
      expect(r).toMatchObject({ status, stdout: 'to out\n', stderr: 'to err\n', timedOut: false });
      expect(r.error).toBeUndefined();
    }
    const over = run(script(dir, 'hang.cjs', "console.log('started');setTimeout(() => {}, 60000);\n"), dir, { timeoutMs: 4000 });
    expect(over).toMatchObject({ status: 1, stdout: 'started\n', timedOut: true });
    expect(over.error).toBeUndefined();
    const noFolder = run('node -v', path.join(dir, 'gone'));
    expect(noFolder).toMatchObject({ status: null, timedOut: false, error: { code: 'ENOENT' } });
    const unknown = run('no-such-command-here', dir);
    expect(unknown).toMatchObject({ stdout: '', timedOut: false });
    expect(unknown.error).toBeUndefined();
    expect(unknown.status).toBeGreaterThan(0);
    expect(unknown.stderr).toContain('no-such-command-here');
  }, 240_000);

  it('large output on both streams is whole, and output over maxBuffer is an error', () => {
    const dir = tempDir();
    const LINES = 200_000;
    const big = (mark: string) => `${mark} æøå 0123456789 0123456789\n`.repeat(LINES);
    const flood = script(
      dir,
      'flood.cjs',
      `const big = (mark) => (mark + ' æøå 0123456789 0123456789\\n').repeat(${LINES});
process.stdout.write(big('out'));
process.stderr.write(big('err'));
`,
    );
    const r = run(flood, dir);
    expect(r).toMatchObject({ status: 0, timedOut: false });
    // compared as booleans: a failing text diff of 7 MB would hide the reason
    expect([r.stdout.length, r.stderr.length]).toEqual([big('out').length, big('err').length]);
    expect([r.stdout === big('out'), r.stderr === big('err')]).toEqual([true, true]);
    expect(run(flood, dir, { maxBuffer: 1000 })).toMatchObject({ timedOut: false, error: { code: 'ENOBUFS' } });
  }, 240_000);

  it('output that cannot be passed on is a failed run with that reason, never green', () => {
    const dir = tempDir();
    const say = script(dir, 'say.cjs', "console.log('lost');\n");
    const fd = fs.openSync(path.join(dir, 'say.cjs'), 'r'); // stdout opened for reading only: every write to it fails
    try {
      const r = TR.runBounded(say, {
        cwd: dir,
        timeoutMs: LIMIT_MS,
        spawn: (f, a, opts) => spawnSync(f, a, { ...opts, stdio: ['ignore', fd, 'pipe', 'pipe'], env: hermeticEnv() }),
      });
      expect(r).toMatchObject({ status: 1, timedOut: false });
      expect(r.error?.message).toMatch(/output of the run could not be passed on/);
    } finally {
      fs.closeSync(fd);
    }
  }, 120_000);
});

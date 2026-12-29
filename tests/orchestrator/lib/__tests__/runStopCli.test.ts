// =============================================================
// runStopCli.test.ts: who may stop which run (cli/runStop.mjs cmdRunStop, RUN-STOP-1 r2, security review M1).
//
// Locks: from a track worktree, another track's run (or the orchestrator's merge) is refused and stopRun is never
// called; the refusal for an unknown id lists only the track's own live runs; the track's own run (its id in the
// arguments, or a gates run from its own worktree) still reaches stopRun. The main tree (track null) is unchanged.
// Unit level: run meta files in a temp folder and a spy for stopRun; no process is started or killed here (the real
// stop of a process tree is in tests/orchestrator/__tests__/receiveChecks.test.ts).
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { cmdRunStop, runOfTrack, trackHere } = await import('../../../../plugin/scripts/orchestrator/cli/runStop.mjs');

const temporary: string[] = [];
afterEach(() => {
  for (const d of temporary.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A runs folder with meta files only (no pid file: a run younger than STARTING_MS counts as running). */
function folderWith(runs: Record<string, object>) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-unit-'));
  temporary.push(folder);
  for (const [id, meta] of Object.entries(runs)) {
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, startedAt: new Date().toISOString(), hardSec: 600, ...meta }));
  }
  return folder;
}

function call(argv: string[], o: { folder: string; track: { id: string; tree?: string | null } | null }) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { id: string }[] = [];
  // The spy answers as stopRun does: unknown for an id with no meta file, otherwise stopped (nothing is killed).
  const stop = (x: { id: string }) => {
    calls.push(x);
    return fs.existsSync(path.join(o.folder, `${x.id}.json`)) ? { stopped: true, pid: 4242, meta: { what: 'w' } } : { unknown: true };
  };
  const code = cmdRunStop(argv, { ...o, out: (l: string) => out.push(l), err: (l: string) => err.push(l), stop });
  return { code, out: out.join('\n'), err: err.join('\n'), calls };
}

describe('ravenseat run stop from a track (RUN-STOP-1 r2, M1)', () => {
  const tree = fs.realpathSync.native(os.tmpdir());
  const runs = {
    'receive-mine1': { command: 'receive', args: ['TRACK-A'], what: 'ravenseat receive TRACK-A', cwd: '/main' },
    'gates-mine2': { command: 'gates', args: ['--precheck'], what: 'ravenseat gates --precheck', keyCwd: tree },
    'receive-other1': { command: 'receive', args: ['TRACK-B'], what: 'ravenseat receive TRACK-B', cwd: '/main' },
    'merge-mine3': { command: 'merge', args: ['TRACK-A'], what: 'ravenseat merge TRACK-A', cwd: '/main' },
  };
  const track = { id: 'TRACK-A', tree };

  it("refuses another track's run and the orchestrator's merge, and kills nothing", () => {
    const folder = folderWith(runs);
    for (const id of ['receive-other1', 'merge-mine3']) {
      const r = call(['stop', id], { folder, track });
      expect(r.code).toBe(1);
      expect(r.calls).toEqual([]);
      expect(r.err).toMatch(new RegExp(`run ${id} is not a run of track TRACK-A`));
    }
  });

  it('an unknown id lists only the track own live runs, never another run id', () => {
    const folder = folderWith(runs);
    const r = call(['stop', 'receive-nosuch'], { folder, track });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.err).toMatch(/receive-mine1/);
    expect(r.err).toMatch(/gates-mine2/);
    expect(r.err).not.toMatch(/receive-other1/);
    expect(r.err).not.toMatch(/merge-mine3/);
  });

  it('its own run (named in the arguments, or gated from its worktree) still reaches stopRun', () => {
    const folder = folderWith(runs);
    for (const id of ['receive-mine1', 'gates-mine2']) {
      const r = call(['stop', id, '--reason', 'moved'], { folder, track });
      expect(r.code, r.err).toBe(0);
      expect(r.calls.map((c) => c.id)).toEqual([id]);
      expect(r.out).toMatch(new RegExp(`^STOPPED run ${id}`));
    }
  });

  it('the main tree (no track) may stop any run, and lists every live run for an unknown id', () => {
    const folder = folderWith(runs);
    expect(call(['stop', 'receive-other1'], { folder, track: null }).calls.map((c) => c.id)).toEqual(['receive-other1']);
    const r = call(['stop', 'receive-nosuch'], { folder, track: null });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/receive-other1/);
  });

  it('runOfTrack: exact id only, never a merge, never a missing meta', () => {
    expect(runOfTrack({ command: 'receive', args: ['TRACK-A2'] }, { id: 'TRACK-A' })).toBe(false);
    expect(runOfTrack({ command: 'receive', args: ['TRACK-A'] }, { id: 'TRACK-A' })).toBe(true);
    expect(runOfTrack({ command: 'merge', args: ['TRACK-A'] }, { id: 'TRACK-A' })).toBe(false);
    expect(runOfTrack(null, { id: 'TRACK-A' })).toBe(false);
  });

  it('a track with no id (a linked worktree off a queue branch) stops only the runs gated in its own tree', () => {
    // KS-S26 (review security#3 L1): such a worktree is no longer treated as the main tree.
    const folder = folderWith(runs);
    const noId = { id: null, tree };
    expect(runOfTrack(runs['gates-mine2'], noId)).toBe(true);
    expect(runOfTrack(runs['receive-mine1'], noId)).toBe(false);
    const r = call(['stop', 'receive-other1'], { folder, track: noId });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.err).toContain(`is not a run of the track in ${tree}`);
    expect(call(['stop', 'gates-mine2'], { folder, track: noId }).calls.map((c) => c.id)).toEqual(['gates-mine2']);
  });
});

describe('trackHere: the calling track from git in cwd, failing closed (KS-S26, review security#3 L1-L3)', () => {
  const MAIN = path.resolve('/repo');
  const WT = path.resolve('/repo/.claude/worktrees/agent-1');
  /** A fake git: the three lines of `rev-parse --absolute-git-dir --show-toplevel --abbrev-ref HEAD`, or a throw. */
  const fake = (lines: string[] | Error) => (args: string[]) => {
    expect(args).toEqual(['rev-parse', '--absolute-git-dir', '--show-toplevel', '--abbrev-ref', 'HEAD']);
    if (lines instanceof Error) throw lines;
    return lines.join('\n');
  };
  const no = () => false;
  const yes = () => true;

  it('the main tree is null, also when its own folder is named worktrees', () => {
    expect(trackHere({ cwd: MAIN, git: fake([`${MAIN}/.git`, MAIN, 'main']), prefix: 'queue/', linked: no })).toBeNull();
    const odd = path.resolve('/x/worktrees');
    expect(trackHere({ cwd: odd, git: fake([`${odd}/.git`, odd, 'main']), prefix: 'queue/', linked: no })).toBeNull();
  });

  it('a linked worktree on a queue branch is that track; on another branch a track with no id', () => {
    const gd = path.join(MAIN, '.git', 'worktrees', 'agent-1');
    expect(trackHere({ cwd: WT, git: fake([gd, WT, 'queue/TRACK-A']), prefix: 'queue/', linked: no })).toEqual({ id: 'TRACK-A', tree: WT });
    expect(trackHere({ cwd: WT, git: fake([gd, WT, 'worktree-agent-1']), prefix: 'queue/', linked: no })).toEqual({ id: null, tree: WT });
    expect(trackHere({ cwd: WT, git: fake([gd, WT, 'queue/']), prefix: 'queue/', linked: no })).toEqual({ id: null, tree: WT });
  });

  it('fails closed: git that cannot answer (an error or its time limit) in a linked worktree is a track with no id', () => {
    const timedOut = Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' });
    expect(trackHere({ cwd: WT, git: fake(timedOut), prefix: 'queue/', linked: yes })).toEqual({ id: null, tree: WT });
    expect(trackHere({ cwd: WT, git: fake(['', '', '']), prefix: 'queue/', linked: yes })).toEqual({ id: null, tree: WT });
    // Outside git (no .git file above): no track, as before.
    expect(trackHere({ cwd: MAIN, git: fake(new Error('not a git repository')), prefix: 'queue/', linked: no })).toBeNull();
  });

  it('the environment never decides: QUEUE_ROOT and CLAUDE_PROJECT_DIR pointing at the main tree change nothing', () => {
    const was = { q: process.env.QUEUE_ROOT, c: process.env.CLAUDE_PROJECT_DIR };
    process.env.QUEUE_ROOT = MAIN;
    process.env.CLAUDE_PROJECT_DIR = MAIN;
    try {
      const gd = path.join(MAIN, '.git', 'worktrees', 'agent-1');
      expect(trackHere({ cwd: WT, git: fake([gd, WT, 'queue/TRACK-A']), prefix: 'queue/', linked: no })).toEqual({ id: 'TRACK-A', tree: WT });
    } finally {
      for (const [k, v] of [['QUEUE_ROOT', was.q], ['CLAUDE_PROJECT_DIR', was.c]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('run stop on a run that is not live (KS-S26, review gap#2 L2): the real stopRun, no process', () => {
  const tree = fs.realpathSync.native(os.tmpdir());
  const track = { id: 'TRACK-A', tree };
  const real = (argv: string[], folder: string, t: typeof track | null = null) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = cmdRunStop(argv, { folder, track: t, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('an already finished run: exit 0, one line with its exit code, nothing written', () => {
    const folder = folderWith({ 'receive-done1': { command: 'receive', args: ['TRACK-A'], what: 'ravenseat receive TRACK-A' } });
    fs.writeFileSync(path.join(folder, 'receive-done1.done.json'), JSON.stringify({ exit: 0 }));
    for (const t of [null, track]) {
      const r = real(['stop', 'receive-done1'], folder, t);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toBe('Run receive-done1 has already finished (exit 0); nothing to stop.');
    }
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'receive-done1.done.json'), 'utf8'))).toEqual({ exit: 0 });
  });

  it('a run still starting (no runner pid yet): exit 1 and the line to ask again', () => {
    const folder = folderWith({ 'receive-new1': { command: 'receive', args: ['TRACK-A'], what: 'ravenseat receive TRACK-A' } });
    const r = real(['stop', 'receive-new1'], folder);
    expect(r.code).toBe(1);
    expect(r.err).toBe('Run receive-new1 is still starting (no runner pid yet); run ravenseat run stop receive-new1 again in a few seconds.');
    expect(fs.existsSync(path.join(folder, 'receive-new1.done.json'))).toBe(false);
  });

  it('a run whose pid cannot be identified: exit 1, nothing ended, and no advice to end that pid by hand', () => {
    const folder = folderWith({ 'receive-who1': { command: 'receive', args: ['TRACK-A'], what: 'ravenseat receive TRACK-A' } });
    const err: string[] = [];
    const stop = () => ({ survived: true, unsure: true, pid: 4242, meta: {} });
    expect(cmdRunStop(['stop', 'receive-who1'], { folder, track: null, stop, err: (l: string) => err.push(l) })).toBe(1);
    expect(err.join('\n')).toMatch(/^NOT STOPPED: .*start time of pid 4242 could not be read.*Nothing was ended/);
    expect(err.join('\n')).not.toMatch(/by hand|yourself/);
  });

  it('a lost run (no pid long after its start): exit 0, already gone, nothing killed', () => {
    const folder = folderWith({ 'receive-lost1': { command: 'receive', args: ['TRACK-A'], what: 'w', startedAt: new Date(Date.now() - 3_600_000).toISOString() } });
    const r = real(['stop', 'receive-lost1'], folder);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Run receive-lost1 is already gone/);
  });
});

describe('waitMode stop guards (KS-S26, review security#2 L2 and L3)', () => {
  const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');

  it('killRunTree asks stillOurs after the process list and before any signal; false sends nothing', () => {
    const order: string[] = [];
    const sent: number[] = [];
    const list = () => (order.push('list'), [{ pid: 11, ppid: 10 }]);
    const r = W.killRunTree(10, { platform: 'linux', list, signal: (p: number) => sent.push(p), stillOurs: () => (order.push('ours'), false) });
    expect(r).toBe(false);
    expect(order).toEqual(['list', 'ours']);
    expect(sent).toEqual([]);
    const win: number[] = [];
    expect(W.killRunTree(10, { platform: 'win32', killTree: (p: number) => win.push(p), stillOurs: () => false })).toBe(false);
    expect(win).toEqual([]);
    expect(W.killRunTree(10, { platform: 'win32', killTree: (p: number) => win.push(p), stillOurs: () => true })).toBe(true);
    expect(win).toEqual([10]);
  });

  it('stopRun: a pid that stops being the runner inside the kill is lost, and no done file is written', () => {
    const folder = folderWith({ 'gates-swap1': { command: 'gates', args: [], what: 'w' } });
    fs.writeFileSync(path.join(folder, 'gates-swap1.pid'), '4242');
    let asks = 0;
    // Alive for runState and the check before the kill; the pid is handed to another process inside the kill.
    const alive = () => ++asks <= 2;
    const kill = (_pid: number, o: { stillOurs: () => boolean }) => (o.stillOurs() ? true : false);
    const r = W.stopRun({ folder, id: 'gates-swap1', alive, kill, goneMs: 0, uid: null });
    expect(r.already).toBe('lost');
    expect(fs.existsSync(path.join(folder, 'gates-swap1.done.json'))).toBe(false);
  });

  it('the temp runs folder is per user on POSIX, and a run file another user owns is never stopped', () => {
    expect(W.runsFolder(null, { uid: 1000 })).toBe(path.join(os.tmpdir(), 'ravenseat.1000', 'runs'));
    expect(W.runsFolder(null, { uid: null })).toBe(path.join(os.tmpdir(), 'ravenseat', 'runs'));
    expect(W.runsFolder('/data', { uid: 1000 })).toBe(path.join('/data', 'runs'));
    expect(W.ownRunFile('/x.json', { uid: 1000, stat: () => ({ uid: 1001 }) })).toBe(false);
    expect(W.ownRunFile('/x.json', { uid: 1000, stat: () => ({ uid: 1000 }) })).toBe(true);
    expect(W.ownRunFile('/x.json', { uid: null })).toBe(true);
    // A planted run: its meta file's owner is not this user, so stopRun reads it as no such run (the uid of the file
    // here is this user's, so the test passes a uid that differs from it; on Windows the file has uid 0).
    const folder = folderWith({ 'gates-plant1': { command: 'gates', args: [], what: 'w' } });
    fs.writeFileSync(path.join(folder, 'gates-plant1.pid'), '4242');
    const fileUid = fs.statSync(path.join(folder, 'gates-plant1.json')).uid;
    let killed = 0;
    const r = W.stopRun({ folder, id: 'gates-plant1', alive: () => true, kill: () => (killed += 1), goneMs: 0, uid: fileUid + 1 });
    expect(r).toEqual({ unknown: true });
    expect(killed).toBe(0);
  });
});

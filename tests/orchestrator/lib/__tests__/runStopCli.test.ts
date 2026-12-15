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

const { cmdRunStop, runOfTrack } = await import('../../../../plugin/scripts/orchestrator/cli/runStop.mjs');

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
});

// =============================================================
// goneLaunched.test.ts: the launched-dead GONE sign (GONE-LAUNCHED). A track started by tracks.launch whose process
// exited or whose heartbeat went stale is reported by lib/trackActivity.js goneAttempts, through
// lib/logic/attempt.js goneAgent and goneLine. Pid liveness and the heartbeat read are injected.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Row = Record<string, unknown>;
/* eslint-disable @typescript-eslint/no-require-imports */
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js') as {
  goneAgent: (o: Row) => (Row & { sign: string }) | null;
  goneLine: (taskId: string, x: Row, ravenseat: string, ageText: (ms: number) => string) => string;
  goneWhy: (x: Row) => string;
};
const TA = require('../../../../plugin/scripts/orchestrator/lib/trackActivity.js') as {
  goneAttempts: (o: Row) => (Row & { id: string; sign: string })[];
  launchedLife: (launched: unknown, o?: Row) => Row | null;
  heartbeatMs: (file: string) => number | null;
};

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const OLD = new Date(NOW - 60 * 60_000).toISOString(); // launched an hour ago, over the 20 min SILENT clock
const RECENT = new Date(NOW - 60_000).toISOString();

function task(launched: Row, extra: Row = {}) {
  return {
    id: 'T',
    status: 'running',
    attempts: [{ id: 'a1', state: 'running', round: 0, reserved: OLD, started: OLD, launched, ...extra }],
  };
}
function gone(tasks: unknown[], o: Row = {}) {
  return TA.goneAttempts({
    tasks,
    rows: [],
    find: () => null,
    sessionOf: () => null,
    now: NOW,
    quietMin: 20,
    readBeat: () => null,
    ...o,
  });
}
const dead = () => false;
const alive = () => true;

describe('goneAttempts: a launched track whose process died', () => {
  it('dead pid, quiet: one GONE with sign launched-dead and the pid in the line', () => {
    const out = gone([task({ at: OLD, pid: 4242, mode: 'local' })], { alive: dead });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'T', attempt: 'a1', sign: 'launched-dead', by: 'pid', pid: 4242, agent: null });
    const line = AT.goneLine('T', out[0], 'ravenseat', () => '1 h');
    expect(line).toMatch(/^GONE T: attempt a1's agent has written nothing for 1 h and its launched process \(pid 4242\) has exited/);
    expect(line).toContain('Next: ravenseat resume T --reason context');
  });

  it('alive pid: nothing', () => {
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local' })], { alive })).toEqual([]);
  });

  it('dead pid but launched recently (a wrapper pid that exits at once): nothing until the quiet time has passed', () => {
    expect(gone([task({ at: RECENT, pid: 4242, mode: 'local' })], { alive: dead })).toEqual([]);
  });

  it('no pid and no heartbeat file: as before (no session id, nothing checked)', () => {
    expect(gone([task({ at: OLD, mode: 'local' })], { alive: dead })).toEqual([]);
    expect(gone([task(undefined as unknown as Row)], { alive: dead })).toEqual([]);
  });

  it('a cloud launch: its pid is not on this machine, so it is not checked', () => {
    expect(gone([task({ at: OLD, pid: 4242, mode: 'cloud' })], { alive: dead })).toEqual([]);
  });

  it('pid liveness uses the launch time as the holder start (pid reuse)', () => {
    const seen: Row[] = [];
    gone([task({ at: OLD, pid: 4242, mode: 'local' })], { alive: (h: Row) => (seen.push(h), true) });
    expect(seen).toEqual([{ pid: 4242, started: OLD }]);
  });

  it('a recent row of the launched session keeps it from GONE', () => {
    const rows = [{ agent_id: 'ext-1', time: RECENT }];
    expect(gone([task({ at: OLD, pid: 4242, mode: 'local' }, { session_id: 'ext-1' })], { alive: dead, rows })).toEqual([]);
  });
});

describe('goneAttempts: a launched track whose heartbeat went stale', () => {
  it('stale beat (or none since the launch): GONE by heartbeat; a fresh beat: nothing', () => {
    const t = task({ at: OLD, heartbeat_file: 'hb.json', mode: 'local' });
    const stale = gone([t], { readBeat: () => NOW - 30 * 60_000 });
    expect(stale[0]).toMatchObject({ sign: 'launched-dead', by: 'heartbeat' });
    expect(AT.goneWhy(stale[0])).toBe('its launcher heartbeat went stale');
    expect(gone([t], { readBeat: () => null })[0]).toMatchObject({ by: 'heartbeat' });
    expect(gone([t], { readBeat: () => NOW - 60_000 })).toEqual([]);
  });

  it('heartbeatMs reads beatAt, else the mtime, and null for a missing file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-launched-'));
    try {
      const a = path.join(dir, 'a.json');
      fs.writeFileSync(a, JSON.stringify({ pid: 1, beatAt: OLD }));
      expect(TA.heartbeatMs(a)).toBe(Date.parse(OLD));
      const b = path.join(dir, 'b.txt');
      fs.writeFileSync(b, 'beat');
      expect(TA.heartbeatMs(b)).toBe(fs.statSync(b).mtimeMs);
      expect(TA.heartbeatMs(path.join(dir, 'missing.json'))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('goneAgent: the session signs still come first', () => {
  it('a transcript whose session ended stays session-ended, even with a dead launched pid', () => {
    const x = AT.goneAgent({
      attempt: { id: 'a1', state: 'running', session_id: 'ext-1' },
      transcript: { session: 's1', mtimeMs: NOW - 60 * 60_000 },
      ended: ['s1'],
      now: NOW,
      quietMin: 20,
      launch: { pid: 7, pidDead: true, heartbeat: false, beatMs: null, atMs: NOW - 60 * 60_000 },
    });
    expect(x).toMatchObject({ sign: 'session-ended' });
  });

  it('launchedLife: null without pid and heartbeat file', () => {
    expect(TA.launchedLife({ at: OLD })).toBeNull();
    expect(TA.launchedLife(null)).toBeNull();
  });
});

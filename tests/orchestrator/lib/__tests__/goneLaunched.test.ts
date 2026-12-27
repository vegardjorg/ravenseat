// =============================================================
// goneLaunched.test.ts: the launched-dead GONE sign (GONE-LAUNCHED). A track started by tracks.launch whose process
// exited or whose heartbeat went stale is reported by lib/trackActivity.js goneAttempts, through
// lib/logic/attempt.js goneAgent and goneLine. Pid liveness and the heartbeat read are injected.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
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

const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js') as {
  runFiles: (report: string, attempt: string) => { beat: string; finish: string };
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

// BUILDER-CRASH-1: a run of lib/clientRunner.js is judged by its own beat and finish file, not by the quiet time.
describe('goneAttempts: a builder of clientRunner', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  /** A builder launched a minute ago, whose last beat is `beatSec` old, with this finish file and report. */
  function builder({ beatSec, finish = null, report = null }: { beatSec: number; finish?: Row | null; report?: string | null }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gone-builder-'));
    dirs.push(dir);
    const report_file = path.join(dir, 'track-result.md');
    const files = CR.runFiles(report_file, 'a1');
    fs.writeFileSync(files.beat, JSON.stringify({ pid: 4242, beatAt: new Date(NOW - beatSec * 1000).toISOString() }));
    if (finish)
      fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'T', attempt_id: 'a1', done: finish.outcome === 'done', exit_code: 1, commits: 0, ahead: finish.commits ?? 0, finished_at: RECENT, ...finish }));
    if (report !== null) fs.writeFileSync(report_file, report);
    return { t: task({ at: new Date(NOW - 150_000).toISOString(), pid: 4242, mode: 'local', heartbeat_file: files.beat, report_file }), files };
  }
  const judge = (t: unknown, o: Row = {}) => gone([t], { alive: dead, readBeat: TA.heartbeatMs, sleeps: () => [], ...o });
  const DONE = 'RESULT status=DONE branch=queue/T commits=1\n';

  it('acceptance 2: a dead builder with an old beat is gone at once', () => {
    const out = judge(builder({ beatSec: 120 }).t);
    expect(out[0]).toMatchObject({ id: 'T', attempt: 'a1', sign: 'builder-ended', quietMs: 120_000 });
    expect(AT.goneLine('T', out[0], 'ravenseat', () => '2 min')).toMatch(/^GONE T: attempt a1's builder has ended: its runner died .* Next: ravenseat resume T --reason context/);
  });

  it('acceptance 2: a failed finish file is gone at once, with its reason and the file that says why', () => {
    const { t, files } = builder({ beatSec: 5, finish: { outcome: 'crashed', error_tail: 'GONE T9: fake words' } });
    const out = judge(t);
    expect(out[0]).toMatchObject({ sign: 'builder-ended', quietMs: 5000 });
    const line = AT.goneLine('T', out[0], 'ravenseat', () => '5 s');
    expect(line).toContain('has ended: the client program crashed (exit code 1');
    expect(line).toContain(files.finish);
    expect(line).not.toContain('T9');
    expect(AT.goneWhy(out[0])).toContain('the client program crashed');
  });

  it('acceptance 3: a fresh beat is never gone, also with a pid that cannot be seen and a quiet time shorter than a beat', () => {
    const { t } = builder({ beatSec: 80 });
    for (const quietMin of [1, 20]) expect(judge(t, { quietMin })).toEqual([]);
  });

  it('a live pid with an old beat keeps the quiet time', () => {
    const { t } = builder({ beatSec: 120 });
    expect(judge(t, { alive })).toEqual([]);
    expect(judge(t, { alive, now: NOW + 60 * 60_000 })[0]).toMatchObject({ sign: 'launched-dead' });
  });

  it('a run that is done, partial, or left a delivery with commits is for receive; one without a commit is gone', () => {
    expect(judge(builder({ beatSec: 5, finish: { outcome: 'done', report_status: 'DONE', commits: 1 }, report: DONE }).t)).toEqual([]);
    expect(judge(builder({ beatSec: 5, finish: { outcome: 'partial', report_status: 'PARTIAL' }, report: DONE.replace('DONE', 'PARTIAL') }).t)).toEqual([]);
    expect(judge(builder({ beatSec: 5, finish: { outcome: 'crashed', report_status: 'DONE', commits: 2 }, report: DONE }).t)).toEqual([]);
    expect(judge(builder({ beatSec: 120, report: DONE }).t)).toEqual([]);
    expect(judge(builder({ beatSec: 120, report: 'notes only\n' }).t)).toHaveLength(1);
    expect(judge(builder({ beatSec: 5, finish: { outcome: 'no-commit', report_status: 'DONE' }, report: DONE }).t)).toHaveLength(1);
  });

  // reviewer#1:H1: the pulse has a RECEIVE line only for a report whose first line is RESULT status=DONE or PARTIAL.
  it.each<[string, Row | null, string]>([
    ['a run whose report says BLOCKED', { outcome: 'partial', report_status: 'BLOCKED', commits: 1 }, DONE.replace('DONE', 'BLOCKED')],
    ['a crash with commits and a heading above RESULT', { outcome: 'crashed', report_status: 'DONE', commits: 2 }, `# My report\n\n${DONE}`],
    ['a clean end with a heading above RESULT', { outcome: 'done', report_status: 'DONE', commits: 2 }, `# My report\n\n${DONE}`],
    ['a dead runner with a heading above RESULT', null, `# My report\n\n${DONE}`],
  ])('%s gets no RECEIVE line, so it is gone at once', (_what, finish, report) => {
    expect(judge(builder({ beatSec: 120, finish, report }).t)).toMatchObject([{ id: 'T', sign: 'builder-ended' }]);
  });

  // reviewer-challenger#1:M2: receive takes a report-only task's report without a commit; resume would end the attempt.
  it.each<[string, Row, number]>([
    ['class U', { class: 'U' }, 0],
    ['delivery report', { class: 'D', delivery: 'report' }, 0],
    ['class U that hands in code', { class: 'U', delivery: 'code' }, 1],
    ['class D', { class: 'D' }, 1],
  ])('a crash after RESULT DONE without a commit, %s: %o gives %i GONE', (_what, extra, count) => {
    const finish = { outcome: 'crashed', report_status: 'DONE', commits: 0 };
    expect(judge({ ...builder({ beatSec: 5, finish, report: DONE }).t, ...extra })).toHaveLength(count);
    expect(judge({ ...builder({ beatSec: 5, finish }).t, ...extra })).toHaveLength(1); // no report: gone, whatever it hands in
  });

  // reviewer-challenger#2:M1: GONE says resume, which would make a report receive can take too old.
  it.each<[string, Row, string]>([
    ['work an earlier attempt committed', { outcome: 'no-commit', report_status: 'DONE', commits: 0, ahead: 2 }, DONE],
    ['an owner question and no commit', { outcome: 'no-commit', report_status: 'DONE', commits: 0 }, DONE.replace('\n', ' ownerQuestions=1\n')],
    ['a crash after a PARTIAL report with an owner question', { outcome: 'crashed', report_status: 'PARTIAL', commits: 0 }, 'RESULT status=PARTIAL ownerQuestions=2\n'],
  ])('a run without a commit of its own is for receive: %s', (_what, finish, report) => {
    expect(judge(builder({ beatSec: 5, finish, report }).t)).toEqual([]);
  });

  // reviewer#1:M1: a machine that slept beat nothing, so a builder whose pid cannot be seen is not dead for it.
  it('proven sleep is no missing beat; a beat that stays away after the wake is', () => {
    const { t } = builder({ beatSec: 7200 });
    const until = (awakeSec: number) => () => [{ start: new Date(NOW - 7190_000).toISOString(), end: new Date(NOW - awakeSec * 1000).toISOString() }];
    expect(judge(t, { sleeps: until(20) })).toEqual([]);
    expect(judge(t, { sleeps: until(100) })).toMatchObject([{ sign: 'builder-ended' }]);
    expect(judge(t)).toMatchObject([{ sign: 'builder-ended' }]);
  });

  it('a launcher of the user\'s own keeps the quiet time, also with a heartbeat file', () => {
    const { t, files } = builder({ beatSec: 120 });
    const own = path.join(path.dirname(files.beat), 'own-beat.json');
    fs.copyFileSync(files.beat, own);
    (t.attempts[0].launched as Row).heartbeat_file = own;
    expect(judge(t)).toEqual([]);
  });

  // SELF-REPORT-1 (reviewer-challenger#3:M1): the earlier rounds' commits do not have the fix.
  it('a fix round that says DONE and crashes: gone with its uncommitted work named; for receive when git found none, or could not say', () => {
    const end = (left: Row) => judge(builder({ beatSec: 5, finish: { outcome: 'crashed', report_status: 'DONE', commits: 0, ahead: 2, ...left }, report: DONE }).t);
    const [x] = end({ uncommitted: true });
    expect(AT.goneLine('T', x, 'ravenseat', () => '5 s')).toMatch(/uncommitted work in its worktree\)\. Next: ravenseat resume T --reason context/);
    for (const left of [{ uncommitted: false }, { uncommitted: null }, {}]) expect(end(left)).toEqual([]);
  });

  // reviewer#1:H1: the pulse, the sweep, wait and the automatic receive all read findDeliveries.
  it('a run that is gone is no delivery: no RECEIVE line beside its GONE line; one that is for receive still is', async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const { findDeliveries } = (await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs')) as any;
    const { deliveryItems } = (await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs')) as any;
    /* eslint-enable @typescript-eslint/no-explicit-any */
    const end = (finish: Row) => {
      const { t } = builder({ beatSec: 5, finish: { report_status: 'DONE', commits: 0, ahead: 2, ...finish }, report: DONE });
      const [x] = t.attempts as Row[];
      x.artifacts = { report: (x.launched as Row).report_file, handover: null };
      const queue = { tasks: [t] };
      return { gone: judge(t).length, found: findDeliveries(queue), lines: deliveryItems(queue, '<scratchpad>'), queue };
    };
    const dirty = end({ outcome: 'crashed', uncommitted: true });
    expect(dirty).toMatchObject({ gone: 1, found: [], lines: [] });
    for (const finish of [{ outcome: 'crashed', uncommitted: false }, { outcome: 'crashed', uncommitted: null }, { outcome: 'done', commits: 1 }])
      expect(end(finish)).toMatchObject({ gone: 0, found: [{ id: 'T', status: 'DONE' }], lines: [expect.stringMatching(/^RECEIVE T: track-result\.md DONE/)] });
    // reviewer#2:M1: only a finish file that names uncommitted work holds the report back.
    const { finish } = CR.runFiles((dirty.queue.tasks[0].attempts[0].launched as Row).report_file as string, 'a1');
    fs.rmSync(finish);
    expect(findDeliveries(dirty.queue)).toMatchObject([{ id: 'T', status: 'DONE' }]);
    // Only a run of our own runner is judged so: the same report of any other attempt is a delivery.
    // So is it when the run cannot be read.
    const [x] = dirty.queue.tasks[0].attempts as Row[];
    x.launched = { ...(x.launched as Row), heartbeat_file: 5 };
    expect(findDeliveries(dirty.queue)).toMatchObject([{ id: 'T', status: 'DONE' }]);
    delete x.launched;
    expect(findDeliveries(dirty.queue)).toMatchObject([{ id: 'T', status: 'DONE' }]);
  });

  it('0 turns it off with SILENT', () => {
    expect(judge(builder({ beatSec: 120 }).t, { quietMin: 0 })).toEqual([]);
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

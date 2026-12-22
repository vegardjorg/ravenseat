// =============================================================
// autonomyLog.test.ts: lib/autonomyLog.js (AUTONOMY-LOG-1), the decision log of the automatic steps.
//
// Locks: (1) a skip writes one line with its reason and gives one AUTO SKIP line; the same skip again (same task, head,
// step and reason) writes and prints nothing; a new reason or head prints again; (2) an act always writes, with its run
// id; (3) a write error never throws, the decisions still give their lines plus one log error line; (4) rotation keeps
// the newest lines (the old file as .1); (5) `ravenseat autonomy --task X --skips` (parse + report) lists only X's
// skips, and --json is valid JSON. Pure logic and a temp folder only: no process is started.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const AL = require('../../../../plugin/scripts/orchestrator/lib/autonomyLog.js');
const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');

const TIP = 'abcdef0123'.padEnd(40, '7');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-log-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const T0 = Date.parse('2026-12-16T10:00:00Z');
const skip = (o: Record<string, unknown> = {}) => ({ step: 'receive', task: 'T-1', head: TIP, kind: 'skip', reason: 'status=PARTIAL', ...o });

describe('a skip: one log line with its reason, AUTO SKIP once', () => {
  it('the decide skip of a PARTIAL delivery is written and printed once; the next pulse is quiet', () => {
    const folder = tmp();
    const line = `RESULT status=PARTIAL branch=queue/T-1 head=${TIP.slice(0, 12)} commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-`;
    const actions = AU.decide(
      { tasks: [{ id: 'T-1', status: 'running', branch: 'queue/T-1' }] },
      { mode: 'safe', deliveries: [{ id: 'T-1', status: 'PARTIAL', line, branch: 'queue/T-1', tip: TIP }], memory: [], receiving: [] },
    );
    expect(actions[0].kind).toBe('skip');
    const decisions = actions.map((x: { taskId: string; kind: string; reason: string }) => ({ step: 'receive', task: x.taskId, head: TIP, kind: x.kind, reason: x.reason }));

    const first = AL.recordDecisions(folder, decisions, { now: T0, session: 'orch', mode: 'safe' });
    expect(first.error).toBeNull();
    expect(first.lines).toEqual(['AUTO SKIP T-1 (receive): status=PARTIAL']);
    const rows = AL.readRows(folder);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ step: 'receive', task: 'T-1', head: TIP, kind: 'skip', reason: 'status=PARTIAL', session: 'orch', mode: 'safe', time: '2026-12-16T10:00:00.000Z' });

    const second = AL.recordDecisions(folder, decisions, { now: T0 + 300_000, session: 'orch', mode: 'safe' });
    expect(second.lines).toEqual([]);
    expect(AL.readRows(folder)).toHaveLength(1);
  });

  it('a new reason or a new head is a new decision: written and printed again', () => {
    const folder = tmp();
    AL.recordDecisions(folder, [skip()], { now: T0 });
    const other = AL.recordDecisions(folder, [skip({ reason: 'gates=RED' }), skip({ head: 'f'.repeat(40) })], { now: T0 + 1 });
    expect(other.lines).toEqual(['AUTO SKIP T-1 (receive): gates=RED', 'AUTO SKIP T-1 (receive): status=PARTIAL']);
    expect(AL.readRows(folder)).toHaveLength(3);
  });

  it('the same skip twice in one pulse is one line', () => {
    const folder = tmp();
    const r = AL.recordDecisions(folder, [skip(), skip()], { now: T0 });
    expect(r.lines).toHaveLength(1);
    expect(AL.readRows(folder)).toHaveLength(1);
  });

  it('a skip older than the tail window is still known: not written or printed again', () => {
    const folder = tmp();
    AL.recordDecisions(folder, [skip()], { now: T0 });
    const act = AL.buildRow({ step: 'receive', task: 'T-9', head: TIP, kind: 'receive', outcome: 'x'.repeat(250) }, { now: T0 + 1 });
    const line = `${JSON.stringify(act)}\n`;
    fs.appendFileSync(AL.logFile(folder), line.repeat(Math.ceil(AL.TAIL_SCAN_BYTES / line.length) + 1));
    expect(AL.readTailRows(folder).some((r: { task: string }) => r.task === 'T-1')).toBe(false);
    const again = AL.recordDecisions(folder, [skip()], { now: T0 + 2 });
    expect(again).toEqual({ lines: [], written: [], error: null });
    expect(AL.readRows(folder).filter((r: { task: string }) => r.task === 'T-1')).toHaveLength(1);
  });

  it('a skip rotated into .1 and older than the tail window there is still known', () => {
    const folder = tmp();
    AL.recordDecisions(folder, [skip()], { now: T0 });
    const act = { step: 'receive', task: 'T-9', head: TIP, kind: 'receive', outcome: 'x'.repeat(250) };
    const line = `${JSON.stringify(AL.buildRow(act, { now: T0 + 1 }))}\n`;
    const file = AL.logFile(folder);
    fs.appendFileSync(file, line.repeat(Math.ceil(AL.TAIL_SCAN_BYTES / line.length) + 2));
    AL.recordDecisions(folder, [act], { now: T0 + 2, maxBytes: AL.TAIL_SCAN_BYTES }); // rotates
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toContain('"T-1"');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('"T-1"');
    expect(AL.readTailRows(folder).some((r: { task: string }) => r.task === 'T-1')).toBe(false);
    expect(AL.recordDecisions(folder, [skip()], { now: T0 + 3 })).toEqual({ lines: [], written: [], error: null });
  });

  it('a noop is logged once and never printed', () => {
    const folder = tmp();
    const noop = skip({ kind: 'noop', reason: 'already handled (started)' });
    expect(AL.recordDecisions(folder, [noop], { now: T0 }).lines).toEqual([]);
    AL.recordDecisions(folder, [noop], { now: T0 + 1 });
    expect(AL.readRows(folder)).toHaveLength(1);
  });
});

describe('an act: always written, with its run id', () => {
  it('two receives on two pulses are two lines with run and outcome', () => {
    const folder = tmp();
    const act = { step: 'receive', task: 'T-2', head: TIP, kind: 'receive', run: 'run-42', outcome: 'started' };
    expect(AL.recordDecisions(folder, [act], { now: T0 }).lines).toEqual([]);
    AL.recordDecisions(folder, [act], { now: T0 + 1 });
    const rows = AL.readRows(folder);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: 'receive', run: 'run-42', outcome: 'started' });
    expect(rows[0].reason).toBeUndefined();
  });
});

describe('a write error never stops the pulse step', () => {
  it('an append that throws gives the skip line and one error line, and recordDecisions does not throw', () => {
    const folder = tmp();
    const io = {
      ...fs,
      readFileSync: fs.readFileSync,
      appendFileSync: () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
    };
    let r: { lines: string[]; error: string | null } = { lines: [], error: null };
    expect(() => {
      r = AL.recordDecisions(folder, [skip()], { now: T0, io });
    }).not.toThrow();
    expect(r.lines[0]).toBe('AUTO SKIP T-1 (receive): status=PARTIAL');
    expect(r.lines[1]).toMatch(/^\(autonomy log: auto-transitions\.log\.jsonl not read or written \(EACCES: permission denied\); the pulse goes on\)$/);
    expect(r.error).toMatch(/EACCES/);
  });

  it('a folder that is a file (mkdir fails) does not throw either', () => {
    const parent = tmp();
    const blocker = path.join(parent, 'file');
    fs.writeFileSync(blocker, 'x');
    const r = AL.recordDecisions(path.join(blocker, 'data'), [skip()], { now: T0 });
    expect(r.error).not.toBeNull();
    expect(r.lines.at(-1)).toMatch(/the pulse goes on/);
  });
});

describe('rotation keeps the newest lines', () => {
  it('past maxBytes the old file becomes .1 and the newest rows stay readable', () => {
    const folder = tmp();
    for (let i = 0; i < 12; i += 1) {
      AL.recordDecisions(folder, [{ step: 'defer', task: `T-${i}`, head: TIP, kind: 'defer', outcome: 'done' }], { now: T0 + i, maxBytes: 800 });
    }
    const file = AL.logFile(folder);
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(800);
    const rows = AL.readRows(folder);
    expect(rows.at(-1).task).toBe('T-11');
    expect(rows.length).toBeLessThan(12);
    expect(rows.map((r: { task: string }) => r.task)).toEqual([...rows.map((r: { task: string }) => r.task)].sort((p, q) => Number(p.slice(2)) - Number(q.slice(2))));
  });
});

describe('ravenseat autonomy: --task X --skips and --json', () => {
  const rows = [
    AL.buildRow(skip(), { now: T0 }),
    AL.buildRow(skip({ task: 'T-2', reason: 'gates=RED' }), { now: T0 + 1000 }),
    AL.buildRow({ step: 'receive', task: 'T-1', head: TIP, kind: 'receive', run: 'run-1', outcome: 'started' }, { now: T0 + 2000 }),
    AL.buildRow(skip({ step: 'defer', reason: 'no FINDINGS report yet' }), { now: T0 + 3000 }),
  ];
  const state = { file: 'auto-transitions.json', parses: true, entries: 3 };

  it('--task T-1 --skips lists only T-1 skips, newest first', () => {
    const opts = AL.parseAutonomyArgs(['--task', 'T-1', '--skips']);
    expect(opts).toMatchObject({ task: 'T-1', skips: true, json: false });
    const { text } = AL.autonomyReport({ rows, mode: 'safe', state, lock: null, opts });
    const listed = text.split('\n').filter((l: string) => l.startsWith('  '));
    expect(listed).toHaveLength(2);
    expect(listed[0]).toContain('defer SKIP T-1');
    expect(listed[0]).toContain('no FINDINGS report yet');
    expect(listed[1]).toContain('receive SKIP T-1');
    expect(text).not.toContain('T-2');
    expect(text).toContain('autonomy.transitions safe');
    expect(text).toContain('Lock: free.');
  });

  it('--json parses and holds only the selected decisions, the state and the lock', () => {
    const opts = AL.parseAutonomyArgs(['--task', 'T-1', '--skips', '--json']);
    const r = AL.autonomyReport({ rows, mode: 'safe', state: { ...state, parses: false }, lock: { pid: 7, at: 'x', stale: false }, opts });
    const j = JSON.parse(JSON.stringify(r.json));
    expect(j.decisions.map((d: { task: string; kind: string }) => `${d.task}/${d.kind}`)).toEqual(['T-1/skip', 'T-1/skip']);
    expect(j.state.parses).toBe(false);
    expect(j.lock.pid).toBe(7);
    expect(j.mode).toBe('safe');
  });

  it('a broken state file and a held lock are said in the text', () => {
    const { text } = AL.autonomyReport({ rows: [], mode: 'full', state: { ...state, parses: false }, lock: { pid: 9, at: '2026-12-16T10:00:00Z', stale: true }, opts: AL.parseAutonomyArgs([]) });
    expect(text).toMatch(/does NOT parse/);
    expect(text).toMatch(/held by pid 9 .*stale/);
  });

  it('--since reads 2h and an ISO time, and refuses anything else', () => {
    const now = T0;
    expect(AL.parseAutonomyArgs(['--since', '2h'], now).since).toBe(now - 2 * 3_600_000);
    expect(AL.parseAutonomyArgs(['--since', '2026-12-16T09:00:00Z'], now).since).toBe(Date.parse('2026-12-16T09:00:00Z'));
    expect(AL.parseAutonomyArgs(['--since', 'yesterday']).error).toMatch(/--since/);
    expect(AL.parseAutonomyArgs(['--bogus']).error).toMatch(/unknown flag/);
    const since = AL.parseAutonomyArgs(['--since', '1970-01-01T00:00:00Z']).since;
    expect(AL.selectRows(rows, { since: T0 + 1500 })).toHaveLength(2);
    expect(AL.selectRows(rows, { since })).toHaveLength(4);
  });
});

// =============================================================
// queueFollow.test.ts: the "Follow up" entries in the work queue (lib/queueFollow.js + `queue.mjs follow`).
//
// A follow-up entry is an observation with a start, an end, goals, a log and a fixed report template. The rules are
// asserted where they are enforced: the pure functions in queueFollow.js (data model, validation, due date, log,
// extend, report and the view lines), and queue.mjs follow against a temporary data folder (QUEUE_FOLDER), so the lock,
// the storage in follow.json and the report file are the real ones.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { copyRepo, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync,rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

type Goal = { name: string; how: string; expected: string };
type Log = { at: string; source: string; text?: string; values?: Record<string, string> };
type Entry = {
  id: string;
  title: string;
  why: string;
  start: string;
  end: string;
  status: string;
  owner: string;
  goals: Goal[];
  log: Log[];
  report_template: string[];
  related?: { tasks?: string[]; memory?: string[] };
  close_action?: string[];
  decision?: string;
  report?: string;
};
type Register = { entries: Entry[]; changed?: string | null };
type Answer = { error: string[]; entry?: Entry };

const F = require('../../../../plugin/scripts/orchestrator/lib/queueFollow.js') as {
  STATUSES: string[];
  REPORT_TEMPLATE: string[];
  LOCAL_TZ: string;
  emptyRegister: () => Register;
  normalize: (r: unknown) => Register;
  dayDate: (now: Date, tz?: string) => string;
  effectiveStatus: (p: Entry, today: string) => string;
  add: (r: Register, input: unknown, o: { now: string }) => Answer;
  log: (
    r: Register,
    id: string,
    input: { text?: string; values?: Record<string, string>; source?: string },
    o: { now: string },
  ) => Answer;
  extend: (r: Register, id: string, to: string, o: { now: string }) => Answer;
  close: (
    r: Register,
    id: string,
    input: { decision: string; cancelled?: boolean },
    o: { now: string },
  ) => Answer;
  markReported: (r: Register, id: string, path: string, o: { now: string }) => Answer;
  reportText: (p: Entry, o: { now: string }) => string;
  mergedReport: (old: string, p: Entry, o: { now: string }) => string;
  followCounts: (r: Register, today: string) => { active: number; due: number; first: string | null; decision: number };
  countLine: (x: { follow: object; findings: { new: number } | null; inbox: { new: number; proposals?: number; triage?: string } | null }) => {
    line: string | null;
    state: string[];
  };
  shortLines: (r: Register, today: string) => string[];
  listLines: (r: Register, today: string) => string[];
  showLines: (p: Entry, today: string) => string[];
  boardData: (r: Register, today: string) => { today: string; lines: string[]; entries: (Entry & { decided: boolean })[] };
};

const NOW = '2026-10-10T08:00:00.000Z';
const baseEntry = () => ({
  id: 'F-TEST',
  title: 'Trial of something',
  why: 'Does it hold over time?',
  start: '2026-10-08',
  end: '2026-10-15',
  owner: 'orchestrator',
  goals: [
    { name: 'count', how: 'count in the log', expected: '>= 1' },
    { name: 'loss', how: 'read the handover note', expected: 'no' },
  ],
});
const withEntry = (over: Record<string, unknown> = {}) => {
  const r = F.emptyRegister();
  const s = F.add(r, { ...baseEntry(), ...over }, { now: NOW });
  expect(s.error).toEqual([]);
  return r;
};

describe('queueFollow: data model and validation', () => {
  it('add fills in the defaults (status active, empty log, the fixed report template)', () => {
    const p = withEntry().entries[0];
    expect(p.status).toBe('active');
    expect(p.log).toEqual([]);
    expect(p.report_template).toEqual([
      'Question',
      'Setup',
      'Measurements',
      'Findings',
      'Deviations and losses',
      'Recommendation',
      'Owner decision',
    ]);
    expect(F.STATUSES).toEqual(['active', 'to-report', 'reported', 'cancelled']);
  });

  it('end must be after start (the same day and before are refused)', () => {
    for (const end of ['2026-10-08', '2026-10-01']) {
      const r = F.emptyRegister();
      expect(F.add(r, { ...baseEntry(), end }, { now: NOW }).error.join(' ')).toMatch(/end .* after start/);
      expect(r.entries).toEqual([]);
    }
  });

  it('the id must be unique and have the prefix F-', () => {
    const r = withEntry();
    expect(F.add(r, baseEntry(), { now: NOW }).error.join(' ')).toMatch(/already exists/);
    expect(F.add(r, { ...baseEntry(), id: 'COMPACT' }, { now: NOW }).error.join(' ')).toMatch(/F-/);
    expect(r.entries).toHaveLength(1);
  });

  it('refuses invalid dates, missing fields, unknown status and double goal names', () => {
    const r = F.emptyRegister();
    const s = F.add(
      r,
      {
        ...baseEntry(),
        start: '2026-13-01',
        title: '',
        status: 'ongoing',
        goals: [
          { name: 'a', how: 'x', expected: '1' },
          { name: 'a', how: 'y', expected: '2' },
        ],
      },
      { now: NOW },
    );
    const t = s.error.join(' | ');
    expect(t).toMatch(/start/);
    expect(t).toMatch(/title/);
    expect(t).toMatch(/status/);
    expect(t).toMatch(/twice/);
    expect(r.entries).toEqual([]);
  });

  it('requires at least one goal with name, how and expected', () => {
    const r = F.emptyRegister();
    expect(F.add(r, { ...baseEntry(), goals: [] }, { now: NOW }).error.join(' ')).toMatch(/at least one goal/);
    expect(F.add(r, { ...baseEntry(), goals: [{ name: 'a' }] }, { now: NOW }).error.join(' ')).toMatch(/how/);
  });

  it('accepts related and close_action (text or list) and refuses the wrong type', () => {
    const r = withEntry({
      related: { tasks: ['Q-COMPACT-2'], memory: ['compact-trial'] },
      close_action: 'ravenseat compact manual',
    });
    expect(r.entries[0].close_action).toEqual(['ravenseat compact manual']);
    const s = F.add(F.emptyRegister(), { ...baseEntry(), related: { tasks: 'X' } }, { now: NOW });
    expect(s.error.join(' ')).toMatch(/related/);
  });

  it('a log that comes with add must have at, source and known goal names', () => {
    const ok = withEntry({
      log: [{ at: NOW, source: 'memory', text: 'moved from the memory', values: { count: '1' } }],
    });
    expect(ok.entries[0].log).toHaveLength(1);
    const s = F.add(
      F.emptyRegister(),
      { ...baseEntry(), log: [{ at: NOW, source: 'x', values: { unknown: '1' } }, { text: 'y' }] },
      { now: NOW },
    );
    expect(s.error.join(' ')).toMatch(/unknown goal unknown/);
    expect(s.error.join(' ')).toMatch(/log\[1\] must have at and source/);
  });

  it('normalize tolerates an empty or broken file', () => {
    expect(F.normalize(null).entries).toEqual([]);
    expect(F.normalize({ entries: 'x' }).entries).toEqual([]);
  });
});

describe('queueFollow: due date', () => {
  it('active becomes to-report when the end date is reached', () => {
    const p = withEntry().entries[0];
    expect(F.effectiveStatus(p, '2026-10-14')).toBe('active');
    expect(F.effectiveStatus(p, '2026-10-15')).toBe('to-report');
    expect(F.effectiveStatus(p, '2026-10-30')).toBe('to-report');
    expect(F.effectiveStatus({ ...p, status: 'reported' }, '2026-10-30')).toBe('reported');
    expect(F.effectiveStatus({ ...p, status: 'cancelled' }, '2026-10-30')).toBe('cancelled');
  });

  it('dayDate follows the local time zone of the machine, not UTC', () => {
    expect(F.LOCAL_TZ).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // The local calendar day of the moment, computed with the Date's own local fields.
    const at = new Date('2026-10-14T22:30:00Z');
    const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
    expect(F.dayDate(at)).toBe(local);
    // An explicit zone: 22:30 UTC on 14.10 is 15.10 in Oslo and still 14.10 in New York.
    expect(F.dayDate(at, 'Europe/Oslo')).toBe('2026-10-15');
    expect(F.dayDate(at, 'America/New_York')).toBe('2026-10-14');
  });

  it('shortLines: one line with the active ones, and a clear TO REPORT when the end is reached', () => {
    const r = withEntry();
    F.add(r, { ...baseEntry(), id: 'F-OTHER', start: '2026-10-01', end: '2026-12-01' }, { now: NOW });
    const before = F.shortLines(r, '2026-10-10');
    expect(before).toHaveLength(1);
    expect(before[0]).toMatch(/FOLLOW UP: 2 active/);
    expect(before[0]).not.toMatch(/TO REPORT/);
    const after = F.shortLines(r, '2026-10-20');
    expect(after.join('\n')).toMatch(/TO REPORT: F-TEST/);
    expect(after.join('\n')).toMatch(/ravenseat follow report F-TEST/);
  });

  it('countLine: every number that is not 0 in one line, with its command; nothing at all gives no line', () => {
    const r = withEntry();
    F.add(r, { ...baseEntry(), id: 'F-OTHER', start: '2026-10-01', end: '2026-12-01' }, { now: NOW });
    const none = { new: 0 };
    const c = F.countLine({ follow: F.followCounts(r, '2026-10-20'), findings: { new: 3 }, inbox: { new: 2, proposals: 1 } });
    expect(c.line).toBe(
      'COUNTS: 1 follow-up active (ravenseat follow) · 1 TO REPORT (ravenseat follow report F-TEST) · ' +
        '3 new findings (ravenseat finding list) · 2 captured plans not sorted (ravenseat plan inbox), 1 with a proposal waiting on the owner',
    );
    expect(c.state).toEqual(['active 1', 'due 1', 'findings 3', 'inbox 2', 'proposals 1']);
    F.markReported(r, 'F-TEST', 'x.md', { now: NOW });
    const decided = F.countLine({ follow: F.followCounts(r, '2026-10-20'), findings: none, inbox: none });
    expect(decided.line).toMatch(/1 follow-up waiting on an owner decision/);
    expect(decided.line).not.toMatch(/TO REPORT|finding|captured/);
    // plans.inboxTriage idle still asks for the sorting.
    const empty = F.followCounts(F.emptyRegister(), '2026-10-20');
    expect(F.countLine({ follow: empty, findings: none, inbox: { new: 1, triage: 'idle' } }).line).toMatch(/sort them when a slot is free/);
    expect(F.countLine({ follow: empty, findings: none, inbox: none })).toEqual({ line: null, state: [] });
  });

  it('countLine: a due follow-up is shown when the findings and captured plans cannot be read, and the line names what is missing', () => {
    const follow = F.followCounts(withEntry(), '2026-10-20');
    const due = 'COUNTS: 1 TO REPORT (ravenseat follow report F-TEST)';
    expect(F.countLine({ follow, findings: null, inbox: null })).toEqual({ line: `${due} · findings, captured plans not counted (could not be read)`, state: ['due 1', 'unread findings, captured plans'] });
    expect(F.countLine({ follow, findings: { new: 2 }, inbox: null }).line).toBe(`${due} · 2 new findings (ravenseat finding list) · captured plans not counted (could not be read)`);
    // Nothing else to say: no line about the unreadable part alone.
    expect(F.countLine({ follow: F.followCounts(F.emptyRegister(), '2026-10-20'), findings: null, inbox: null }).line).toBeNull();
  });

  it('shortLines is empty without open entries, and reminds of the decision after the report', () => {
    expect(F.shortLines(F.emptyRegister(), '2026-10-10')).toEqual([]);
    const r = withEntry();
    F.markReported(r, 'F-TEST', 'scripts/.queue/follow/F-TEST-report.md', { now: NOW });
    const l = F.shortLines(r, '2026-10-20').join('\n');
    expect(l).not.toMatch(/TO REPORT/);
    expect(l).toMatch(/waiting on an owner decision: F-TEST/);
    F.close(r, 'F-TEST', { decision: 'keep' }, { now: NOW });
    expect(F.shortLines(r, '2026-10-20')).toEqual([]);
  });

  it('boardData sorts the open ones first and marks the decided ones', () => {
    const r = withEntry();
    F.add(r, { ...baseEntry(), id: 'F-DONE', start: '2026-09-01', end: '2026-09-10' }, { now: NOW });
    F.close(r, 'F-DONE', { decision: 'stop' }, { now: NOW });
    const d = F.boardData(r, '2026-10-20');
    expect(d.entries.map((p) => [p.id, p.status, p.decided])).toEqual([
      ['F-TEST', 'to-report', false],
      ['F-DONE', 'reported', true],
    ]);
    expect(d.lines.join('\n')).toMatch(/TO REPORT: F-TEST/);
  });
});

describe('queueFollow: log, extend and close', () => {
  it('log adds text and goal values with time and source', () => {
    const r = withEntry();
    const s = F.log(r, 'F-TEST', { text: 'first', values: { count: '1' }, source: 'orchestrator' }, { now: NOW });
    expect(s.error).toEqual([]);
    expect(r.entries[0].log).toEqual([{ at: NOW, source: 'orchestrator', text: 'first', values: { count: '1' } }]);
  });

  it('log refuses an unknown goal name, an empty entry, an unknown id and closed entries', () => {
    const r = withEntry();
    expect(F.log(r, 'F-TEST', { values: { unknown: '1' } }, { now: NOW }).error.join(' ')).toMatch(/count, loss/);
    expect(F.log(r, 'F-TEST', {}, { now: NOW }).error.join(' ')).toMatch(/--text/);
    expect(F.log(r, 'F-NO', { text: 'x' }, { now: NOW }).error.join(' ')).toMatch(/Unknown/);
    F.close(r, 'F-TEST', { decision: 'off' }, { now: NOW });
    expect(F.log(r, 'F-TEST', { text: 'x' }, { now: NOW }).error.join(' ')).toMatch(/closed/);
    expect(r.entries[0].log.filter((l) => l.source !== 'queue.mjs follow close')).toEqual([]);
  });

  it('extend moves the end forward, sets to-report back to active and logs it', () => {
    const r = withEntry();
    r.entries[0].status = 'to-report';
    expect(F.extend(r, 'F-TEST', '2026-10-14', { now: NOW }).error.join(' ')).toMatch(/after the current end/);
    const s = F.extend(r, 'F-TEST', '2026-10-22', { now: NOW });
    expect(s.error).toEqual([]);
    expect(r.entries[0].end).toBe('2026-10-22');
    expect(r.entries[0].status).toBe('active');
    expect(r.entries[0].log.at(-1)?.text).toMatch(/2026-10-15 -> 2026-10-22/);
  });

  it('close requires a decision; --cancelled gives status cancelled', () => {
    const r = withEntry();
    expect(F.close(r, 'F-TEST', { decision: ' ' }, { now: NOW }).error.join(' ')).toMatch(/decision/);
    expect(F.close(r, 'F-TEST', { decision: 'stop', cancelled: true }, { now: NOW }).error).toEqual([]);
    expect(r.entries[0].status).toBe('cancelled');
    expect(r.entries[0].decision).toBe('stop');
    expect(F.close(r, 'F-TEST', { decision: 'again' }, { now: NOW }).error.join(' ')).toMatch(/already closed/);
  });
});

describe('queueFollow: the report', () => {
  it('has the fixed headings in order, with setup, measurements and log filled in', () => {
    const r = withEntry({ close_action: ['ravenseat compact manual'] });
    F.log(r, 'F-TEST', { text: 'went well', values: { count: '2' } }, { now: NOW });
    F.log(r, 'F-TEST', { values: { count: '3', loss: 'no' } }, { now: '2026-10-12T09:00:00Z' });
    const t = F.reportText(r.entries[0], { now: NOW });
    const headings = [...t.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual(F.REPORT_TEMPLATE);
    expect(t).toContain('# F-TEST: Trial of something');
    expect(t).toContain('Does it hold over time?');
    expect(t).toContain('2026-10-08 to 2026-10-15');
    expect(t).toMatch(/count.*count in the log.*>= 1/);
    expect(t).toMatch(/last: 3/);
    expect(t).toContain('went well');
    expect(t).toContain('ravenseat compact manual');
    expect(t).toMatch(/Owner decision\n\n\(not decided/);
  });

  it('fills in the owner decision when the entry is closed', () => {
    const r = withEntry();
    F.close(r, 'F-TEST', { decision: 'Keep auto.' }, { now: NOW });
    expect(F.reportText(r.entries[0], { now: NOW })).toMatch(/## Owner decision\n\nKeep auto\./);
  });
});

// ---- queue.mjs follow against a temporary data folder -------------------------------------------------------------
describe('mergedReport (SCAN-HIST-1): a report that is there already', () => {
  const p = { ...baseEntry(), status: 'reported', log: [{ at: NOW, source: 'agent', text: 'one' }], report_template: [] } as Entry;
  const later = { ...p, log: [...p.log, { at: NOW, source: 'agent', text: 'two' }] };
  const closed = { ...p, decision: 'Stop.' };
  const old = F.reportText(p, { now: NOW });

  it('open: a filled Findings section stays, an empty one takes the new log text', () => {
    expect(F.mergedReport(old, later, { now: NOW })).toBe(F.reportText(later, { now: NOW }));
    const filled = old.replace(': one\n', ': one\n\nIt held.\n');
    expect(F.mergedReport(filled, later, { now: NOW })).toContain(': one\n\nIt held.\n');
  });

  it('without a heading of the template it is kept as it is, and close adds the decision at the end', () => {
    const own = '# My report\n\nIt held.\n';
    expect(F.mergedReport(own, later, { now: NOW })).toBe(own);
    expect(F.mergedReport(own, closed, { now: NOW })).toBe(`${own}\n## Owner decision\n\nStop.\n`);
  });

  it('close leaves what follows the decision', () => {
    expect(F.mergedReport(`${old}\n## Appendix\n\nRaw.\n`, closed, { now: NOW })).toMatch(/## Owner decision\n\nStop\.\n\n## Appendix\n\nRaw\.\n$/);
  });
});

describe('queue.mjs follow', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder = '';
  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: {
          ...process.env,
          QUEUE_FOLDER: folder,
          QUEUE_GIT: folder,
          QUEUE_ROOT: folder,
          QUEUE_CONFIG: join(folder, 'queue.config.json'),
          QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  const readReg = (): Register => JSON.parse(readFileSync(join(folder, 'follow.json'), 'utf8'));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-follow-'));
    seedQueue(folder, { limits: { maxConcurrent: 5 }, extra: { next_migr: 100 } });
    // The follow module is off by default (features.follow); these tests run with it on.
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ features: { follow: true } }));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('add, log, show, report and close (the entry is due, so show prints TO REPORT)', () => {
    const file = join(folder, 'entry.json');
    writeFileSync(
      file,
      JSON.stringify({ ...baseEntry(), start: '2026-01-01', end: '2026-01-08', close_action: 'ravenseat compact manual' }),
    );
    const added = run(['follow', 'add', '--file', file]);
    expect(added.error).toBe('');
    expect(added.code).toBe(0);
    expect(run(['follow', 'add', '--file', file]).error).toMatch(/already exists/);

    const l = run(['follow', 'log', 'F-TEST', '--text', 'measured', '--value', 'count=4']);
    expect(l.code).toBe(0);
    expect(readReg().entries[0].log[0].values).toEqual({ count: '4' });

    expect(run(['follow']).out).toMatch(/F-TEST.*to-report/);
    expect(run(['follow', 'show', 'F-TEST']).out).toContain('count=4');
    const due = /^COUNTS: 1 TO REPORT \(ravenseat follow report F-TEST\)$/m;
    expect(run(['show']).out).toMatch(due);
    expect(run(['show', '--full']).out).toMatch(/TO REPORT: F-TEST/);
    // The pulse names a session, so it is the first print there; the next pulse is quiet.
    expect(run(['orchestrator', 'pulse', '--session', 'test']).out).toMatch(due);
    expect(run(['orchestrator', 'pulse', '--session', 'test']).out).not.toMatch(/COUNTS/);
    // Plans that cannot be read do not hide it.
    writeFileSync(join(folder, 'plans.json'), '{ not json');
    expect(run(['orchestrator', 'pulse', '--session', 'test']).out).toMatch(/^COUNTS: 1 TO REPORT .* · findings, captured plans not counted/m);
    rmSync(join(folder, 'plans.json'));

    const rep = run(['follow', 'report', 'F-TEST']);
    expect(rep.code).toBe(0);
    const repFile = join(folder, 'follow', 'F-TEST-report.md');
    expect(existsSync(repFile)).toBe(true);
    expect(readFileSync(repFile, 'utf8')).toContain('## Deviations and losses');
    expect(readReg().entries[0].status).toBe('reported');
    expect(run(['show']).out).not.toMatch(/TO REPORT/);

    // SCAN-HIST-1: what is written in the report stays, through a second report and the close.
    const edited = readFileSync(repFile, 'utf8').replace(/(## Recommendation\n\n)[^\n]+/, '$1Go back.\n\n## Appendix\n\nRaw numbers.');
    writeFileSync(repFile, edited);
    expect(run(['follow', 'log', 'F-TEST', '--text', 'again', '--value', 'count=5']).code).toBe(0);
    expect(run(['follow', 'report', 'F-TEST']).code).toBe(0);
    const second = readFileSync(repFile, 'utf8');
    expect(second).toContain('last: 5');
    expect(second).toContain(': again');
    expect(second).toContain('## Recommendation\n\nGo back.\n\n## Appendix\n\nRaw numbers.\n\n## Owner decision');

    const c = run(['follow', 'close', 'F-TEST', '--decision', 'Back to manual.']);
    expect(c.code).toBe(0);
    expect(c.out).toMatch(/Close action.*\n {2}ravenseat compact manual/);
    expect(readFileSync(repFile, 'utf8')).toBe(second.replace(/\(not decided;[^\n]*/, 'Back to manual.'));
    expect(readReg().entries[0].decision).toBe('Back to manual.');
  });

  it('extend and an invalid add change nothing when the validation fails', () => {
    const file = join(folder, 'entry.json');
    writeFileSync(file, JSON.stringify({ ...baseEntry(), end: '2026-10-01' }));
    expect(run(['follow', 'add', '--file', file]).code).toBe(1);
    expect(existsSync(join(folder, 'follow.json'))).toBe(false);
    writeFileSync(file, JSON.stringify(baseEntry()));
    expect(run(['follow', 'add', '--file', file]).code).toBe(0);
    expect(run(['follow', 'extend', 'F-TEST', '--to', '2026-10-01']).code).toBe(1);
    expect(run(['follow', 'extend', 'F-TEST', '--to', '2026-10-20']).code).toBe(0);
    expect(readReg().entries[0].end).toBe('2026-10-20');
  });

  it('a broken follow.json never stops show', () => {
    writeFileSync(join(folder, 'follow.json'), '{ not json');
    const r = run(['show']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/WARNING: could not read .*follow\.json/);
    expect(r.out).not.toMatch(/COUNTS/);
  });

  it('with features.follow off (the default) the commands say so and show and pulse print no follow lines', () => {
    const file = join(folder, 'entry.json');
    writeFileSync(file, JSON.stringify({ ...baseEntry(), start: '2026-01-01', end: '2026-01-08' }));
    expect(run(['follow', 'add', '--file', file]).code).toBe(0); // a due entry, made while the module was on
    expect(run(['show']).out).toMatch(/1 TO REPORT/);
    rmSync(join(folder, 'queue.config.json')); // no config: the defaults, follow off
    for (const args of [['follow'], ['follow', 'show', 'F-TEST'], ['follow', 'add', '--file', file]]) {
      const r = run(args);
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe('Follow is off (features.follow in queue.config.json).');
    }
    expect(run(['show']).out).not.toMatch(/TO REPORT/);
    expect(run(['orchestrator', 'pulse', '--session', 'test']).out).not.toMatch(/TO REPORT/);
  });
});

// ---- STATUS-CHANGE-1: a status line is printed only when it changed (the pure rules: countLine above) --------------
describe('queue.mjs show, fill and orchestrator pulse: status lines only on a change', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as { forgetQuiet: (folder: string) => boolean };
  const COUNTS = /^COUNTS: .*$/m;
  let folder = '';
  const run = (args: string[], extra: Record<string, string | undefined> = {}, cwd = folder) => {
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
      QUEUE_LOAD: 'free=90',
      QUEUE_HOOK: undefined,
      ...extra,
    });
    const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], { encoding: 'utf8', env, cwd });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const pulse = () => run(['orchestrator', 'pulse', '--session', 'test']).out;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-status-'));
    writeFileSync(join(folder, 'queue.config.json'), '{}');
    seedQueue(folder, {
      projects: { app: { title: 'App' }, old: { title: 'Old' } },
      limits: { maxConcurrent: 5 },
      // Nothing is left in the project "old": the focus is done, and the queue continues.
      extra: { focus: { name: 'Goods', from: '2026-10-01T00:00:00.000Z', to: null, order: ['project:old'], rest: 'fill', continue_when_empty: true } },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  // e2e-ok: which tree a command runs in is read from its own folder at start.
  it('a show from a track worktree prints the count every time and does not use up the one of the orchestrator', () => {
    expect(run(['finding', 'No linter', '--project', 'app']).code).toBe(0);
    const repo = join(folder, 'repo');
    const tree = join(folder, 'tree');
    copyRepoWithWorktree(repo, tree, { extraBranch: { name: 'queue/T-1', files: { 'a.txt': 'a\n' }, message: 'feat: T-1' } });
    const here = { QUEUE_ROOT: undefined, QUEUE_GIT: repo };
    for (let i = 0; i < 2; i++) expect(run(['show'], here, tree).out).toMatch(COUNTS);
    expect(run(['show'], here, repo).out).toMatch(COUNTS);
    expect(run(['show'], here, repo).out).not.toMatch(COUNTS);
  }, 120_000);

  // e2e-ok: pulse and fill are two processes that share only the file with the last printed lines.
  it('a wait on a parked task is said by the pulse and not again by the fill after it, until it changes', () => {
    copyRepo(folder);
    const file = join(folder, 'queue.json');
    const q = JSON.parse(readFileSync(file, 'utf8'));
    const task = (id: string, more: object) => ({ id, title: id, domain: id, class: 'K', project: 'app', status: 'waiting', mission: 'm', content_min: 30, owned_files: [`${id}.js`], depends_on: [], waiting_on: [], ...more });
    q.tasks.push(task('P-1', { parked: { by: 'owner', at: '2026-10-01T00:00:00.000Z', reason: 'later' } }), task('T-1', { depends_on: ['P-1'] }));
    writeFileSync(file, JSON.stringify(q));
    const said = /waits on the parked task P-1/;
    const fill = () => run(['fill', '--scratchpad', folder]).out;
    expect(pulse()).not.toMatch(said); // a loop that has not filled yet is low by definition
    expect(fill()).toMatch(said);

    q.tasks.push(task('T-2', { depends_on: ['P-1'] }));
    writeFileSync(file, JSON.stringify(q));
    expect(pulse()).toMatch(said);
    const quiet = fill();
    expect(quiet).not.toMatch(said);
    expect(quiet).toMatch(/LOW PARALLELISM.* See ravenseat diagnose\./);
  }, 120_000);

  // e2e-ok: the last printed line is kept between processes.
  it('an unchanged count is printed once, a changed count and a compaction print it again; show --full has the full lines', () => {
    expect(run(['finding', 'No linter', '--project', 'app']).code).toBe(0);
    expect(pulse()).toMatch(/^COUNTS: 1 new finding \(ravenseat finding list\)$/m);
    expect(pulse()).not.toMatch(COUNTS);
    expect(run(['show']).out).toMatch(COUNTS);
    expect(run(['show']).out).not.toMatch(COUNTS);

    expect(run(['plan', 'capture', 'Dark mode']).code).toBe(0);
    const both = /^COUNTS: 1 new finding .* · 1 captured plan not sorted \(ravenseat plan inbox\)$/m;
    // A show, also in another terminal, has its own record: it never uses up the pulse's line.
    expect(run(['show']).out).toMatch(both);
    expect(pulse()).toMatch(both);
    expect(pulse()).not.toMatch(COUNTS);

    // After a compaction: the hook's own show leaves the line to the pulse that follows, which prints it once.
    expect(OW.forgetQuiet(folder)).toBe(true);
    expect(run(['show'], { QUEUE_HOOK: '1' }).out).not.toMatch(COUNTS);
    expect(pulse()).toMatch(both);
    expect(pulse()).not.toMatch(COUNTS);

    for (let i = 0; i < 2; i++) {
      const full = run(['show', '--full']).out;
      expect(full).toMatch(/^FINDINGS: 1 new from the tracks, not triaged \(PL-FINDING-1\)/m);
      expect(full).toMatch(/^INBOX: 1 captured plan not sorted yet \(PL-DARK-MODE-1\)/m);
      expect(full).toMatch(/^NOTICE: Focus "Goods" is done/m);
    }
  }, 120_000);

  // e2e-ok: a broken file must not stop the command itself.
  it('a last state that cannot be read prints the line, and unreadable plans give no line and no error', () => {
    expect(run(['finding', 'No linter', '--project', 'app']).code).toBe(0);
    rmSync(join(folder, 'waiting-line.json'), { recursive: true, force: true });
    mkdirSync(join(folder, 'waiting-line.json')); // neither readable nor writable as a file
    expect(run(['show']).out).toMatch(COUNTS);
    expect(run(['show']).out).toMatch(COUNTS);

    writeFileSync(join(folder, 'plans.json'), '{ not json');
    const r = run(['show']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^ACTIVE \(0\):/m);
    expect(r.out).not.toMatch(COUNTS);
  }, 120_000);

  // e2e-ok: show and fill are two processes, and the start lines come from the real fill.
  it('"Focus is done" is said once by show and once by fill; the lines that start agents come in full every time', () => {
    copyRepo(folder);
    const done = /Focus "Goods" is done/;
    pulse(); // names the orchestrator session the lines are remembered for
    expect(run(['show']).out).toMatch(done);
    expect(run(['show']).out).not.toMatch(done);
    expect(run(['fill', '--scratchpad', folder]).out).toMatch(done);

    // Two rounds with every status line quiet: each still tells the session to start its agent.
    const file = join(folder, 'queue.json');
    for (const id of ['T-1', 'T-2']) {
      const q = JSON.parse(readFileSync(file, 'utf8'));
      q.tasks.push({ id, title: id, domain: id, class: 'K', project: 'app', status: 'waiting', mission: 'm', content_min: 30, owned_files: [`${id}.js`], depends_on: [], waiting_on: [] });
      writeFileSync(file, JSON.stringify(q));
      const f = run(['fill', '--scratchpad', folder]);
      expect(f.out + f.error).toMatch(/^FILLED 1 /m);
      expect(f.out).not.toMatch(done);
      expect(f.out).toMatch(new RegExp(`^Start these in the SAME turn:\\n {2}subagent_type=\\S+ · message: You are track ${id} .* is binding: read it first`, 'm'));
    }

    // A track nobody started is said in full by every show.
    const q = JSON.parse(readFileSync(file, 'utf8'));
    for (const t of q.tasks) t.started = new Date(Date.now() - 3 * 3_600_000).toISOString();
    writeFileSync(file, JSON.stringify(q));
    rmSync(join(folder, 'times.jsonl'), { force: true });
    for (let i = 0; i < 2; i++) expect(run(['show']).out).toMatch(/^STARTED WITHOUT AGENT \(2\): .*\n {2}T-1 .*\n {2}T-2 /m);

    // A focus that ended with the queue paused starts nothing, so that is said every time.
    q.focus.continue_when_empty = false;
    writeFileSync(file, JSON.stringify(q));
    for (let i = 0; i < 2; i++) expect(run(['show']).out).toMatch(/Focus "Goods" is done.*paused/);
  }, 180_000);
});

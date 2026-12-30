// =============================================================
// morningBrief.test.ts: the morning brief in lib/morningBrief.js (BRIEF-1).
//
// Locks: a quiet night; a stop is worked out from the runs themselves (start, length, cause in plain words), and a
// window without runs is "not known"; each suggestion rule fires and does not fire; a missing data source drops its line instead of guessing; no line ever suggests or asks about a push; the
// brief stays at most 14 lines; the one-time brief on the owner's return (first message after 4 h gets it, the next
// does not, a track session never; always on with a fixed 4 h threshold).
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const MB = require('../../../../plugin/scripts/orchestrator/lib/morningBrief.js');
const AW = require('../../../../plugin/scripts/orchestrator/lib/awaySummary.js');

const H = 3_600_000;
const NOW = Date.parse('2026-12-18T07:00:00.000Z');
const FROM = NOW - 9 * H;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();

type Row = Record<string, unknown>;

function queue(extra: Row[] = [], limits: Row = { maxConcurrent: 3 }) {
  return {
    limits,
    tasks: [
      { id: 'A-1', status: 'done', started: at(8.5), done: at(7) },
      { id: 'A-2', status: 'done', started: at(6), done: at(4), resumed: [{ reason: 'fix', round: 1 }] },
      { id: 'A-3', status: 'running', started: at(1) },
      { id: 'A-4', status: 'review', started: at(2) },
      ...extra,
    ],
  };
}

const load = (hoursAgo: number, free: number, limited: string | null = null): Row => ({
  time: at(hoursAgo),
  event: 'load',
  free_memory_pct: free,
  limited_by: limited,
  stopped: false,
});
const session = (hoursAgo: number, usd: number, week: number): Row => ({
  time: at(hoursAgo),
  event: 'session',
  session_id: 'S1',
  usd,
  seven_day_pct: week,
});
const quick = (hoursAgo: number, s: number, ok = true, failed: string[] = []): Row => ({
  time: at(hoursAgo),
  event: 'gate',
  kind: 'quick',
  track: 'A-1',
  duration_s: s,
  ok,
  failed,
});

function brief(q: Row, rows: Row[], o: Row = {}) {
  const summary = AW.awaySummary({ queue: q, rows, from: FROM, to: NOW, waiting: null });
  return MB.morningBrief({ queue: q, rows, summary, from: FROM, to: NOW, ...o });
}

const agent = (id: string, event: 'start' | 'done', hoursAgo: number, extra: Row = {}): Row => ({ time: at(hoursAgo), event, agent_id: id, agent_type: 'track', ...extra });

// One agent runs through the whole night, so nothing in it is a stop.
const quietRows = (): Row[] => [
  agent('a1', 'start', 9.2),
  { time: at(8.9), event: 'queue-start', command: 'fill' },
  load(8, 45),
  load(5, 40),
  load(2, 50),
  session(8.5, 1, 40),
  session(1, 5, 44),
  quick(7, 240),
  quick(3, 300),
];

describe('the brief lines', () => {
  it('a quiet night: work, cost, machine, no stops', () => {
    const lines = brief(queue(), quietRows());
    expect(lines[0]).toMatch(/^Morning brief \(since \d\d:\d\d, 9 h\)$/);
    expect(lines).toContain('Work: 2 done (0.2/h), 1 without a fix round, 1 running, 1 in review');
    expect(lines.find((l: string) => l.startsWith('Cost:'))).toMatch(/per merge, 7-day quota 40 % -> 44 %/);
    expect(lines.find((l: string) => l.startsWith('Machine:'))).toBe('Machine: free RAM mean 45 %, low 40 %, 0 memory throttles, quick gate median 5 min');
    expect(lines).toContain('Stops: none, ran 9 h');
    expect(lines.length).toBeLessThanOrEqual(MB.MAX_LINES);
  });

  // The night of 30.12: two tasks in review, both with a question to the owner, and no agent for four hours. The rows that
  // go on in such a night (the session's cost, an unnamed helper of the client) are no run.
  const wait = (id: string, qid: string): Row => ({ id, status: 'review', added_at: at(12), started: at(8), waiting_on: [qid] });
  const asked = (hoursAgo: number) => ({ type: 'question', text: 'x', added_at: at(hoursAgo) });
  const stopNight = (): Row[] => [
    agent('a1', 'start', 9.2),
    agent('a1', 'done', 5),
    agent('r1', 'start', 5),
    agent('r1', 'done', 4),
    session(2, 5, 44),
    agent('h1', 'done', 2, { agent_type: '' }),
  ];

  it('a night where every task waited on the owner is one stop, with its length and the questions', () => {
    const q = { ...queue(), tasks: [wait('T-1', 'T-1.q'), wait('T-2', 'T-2.q')], question: { 'T-1.q': asked(6), 'T-2.q': asked(4) } };
    const d = new Date(NOW - 4 * H);
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const lines = brief(q, stopNight());
    expect(lines).toContain('Stops: 1 over 30 min, ran 5 h');
    expect(lines).toContain(`  ${hhmm} 4 h, waiting on you: T-1.q, T-2.q`);
    // Answered a minute before the brief: they were still open in the stop.
    const answered = { ...q, resolved: ['T-1.q', 'T-2.q'], resolutions: { 'T-1.q': { time: at(0.02) }, 'T-2.q': { time: at(0.02) } } };
    expect(brief(answered, stopNight())).toContain(`  ${hhmm} 4 h, waiting on you: T-1.q, T-2.q`);
  });

  it('with more stops than lines the longest are shown, in time order', () => {
    const runs = [[9.2, 8.4], [7.8, 7.7], [6.7, 6.6], [6, 5.9], [2, 0]];
    const rows = runs.flatMap(([s, e], i) => [agent(`a${i}`, 'start', s), agent(`a${i}`, 'done', e)]);
    const stops = brief({ limits: {}, tasks: [] }, rows).filter((l: string) => /^ {2}\d\d:\d\d /.test(l));
    expect(stops.map((l: string) => l.slice(8).split(',')[0])).toEqual(['36 min', '1 h', '3 h 54 min']);
    expect(stops[2]).toMatch(/\(\+1 more\)$/);
  });

  it.each([
    ['no work left', [], [], 'nothing left to start'],
    ['a task nobody started', [{ id: 'W-1', status: 'waiting', added_at: at(12) }], [], '1 open task nobody picked up'],
    ['a task added after the stop began is not open work in it', [{ id: 'W-1', status: 'waiting', added_at: at(1) }], [], 'nothing left to start'],
    [
      'a question on one task, and another one free',
      [wait('T-1', 'T-1.q'), { id: 'W-1', status: 'waiting', added_at: at(12) }],
      [],
      'waiting on you: T-1.q (and 1 open task nobody picked up)',
    ],
    [
      'a task that needs the one that waits is not free',
      [wait('T-1', 'T-1.q'), { id: 'W-1', status: 'waiting', added_at: at(12), depends_on: ['T-1'] }],
      [],
      'waiting on you: T-1.q',
    ],
    ['a question open for less than half of the stop', [wait('T-2', 'T-2.q')], [], '1 open task nobody picked up'],
    ['a red base', [], [{ time: at(4.05), event: 'baseGate', ok: false }], 'the base branch was red'],
    ['a dialog', [], [{ time: at(1), event: 'dialog-wait', who: 'main', start: at(3.9), end: at(1) }], 'a dialog waited for your click'],
    ['a sleep', [], [{ time: at(0.5), event: 'sleep', from: at(3.8), to: at(0.6) }], 'the computer slept'],
  ])('the cause in plain words: %s', (_name, tasks, extra, cause) => {
    const q = { limits: {}, tasks, question: { 'T-1.q': asked(4), 'T-2.q': asked(1.5) } };
    const stops = brief(q as Row, [...stopNight(), ...(extra as Row[])]).filter((l: string) => /^ {2}\d\d:\d\d /.test(l));
    expect(stops).toHaveLength(1);
    expect(stops[0].slice(8)).toBe(`4 h, ${cause}`);
  });

  it('an agent that runs all night with no other row is no stop; one that ended before it, or a killed one, does not hide a stop', () => {
    expect(brief(queue(), [agent('a1', 'start', 9.2)])).toContain('Stops: none, ran 9 h');
    expect(brief(queue(), [agent('a1', 'start', 9.2), agent('a1', 'done', 0)])).toContain('Stops: none, ran 9 h');
    // The done row of a killed agent is written when somebody finds it; its length says when it ended.
    const killed = [agent('a1', 'start', 9), agent('a1', 'done', 0.1, { killed: true, duration_s: 7 * 3600 })];
    expect(brief(queue(), killed)).toContain('Stops: 1 over 30 min, ran 7 h');
    // An agent that was woken again has no new start row: only its active time since its last end is a run.
    const woken = [agent('a1', 'start', 9), agent('a1', 'done', 5, { active_s: 14_000 }), agent('a1', 'done', 0, { active_s: 17_600 })];
    expect(brief(queue(), woken)).toContain('Stops: 1 over 30 min, ran 5 h');
  });

  // The night of 30.12: the session was stopped, so its two agents never got a done row. Only the queue knows they ended.
  const attempt = (agentId: string, hoursAgo: number, ended: number | null): Row => ({
    id: `T-${agentId}`,
    status: 'running',
    added_at: at(12),
    attempts: [{ id: 'a1', state: ended == null ? 'running' : 'ended', session_id: agentId, started: at(hoursAgo), ...(ended == null ? {} : { ended: at(ended) }) }],
  });
  const stopLines = (tasks: Row[], rows: Row[]) => brief({ limits: {}, tasks }, rows).filter((l: string) => l.startsWith('Stops:') || /^ {2}\d\d:\d\d /.test(l));

  it('two agents that were cut off do not hide a later stop of four hours', () => {
    const rows = [
      ...['c1', 'c2'].map((id) => agent(id, 'start', 8.9)),
      agent('a1', 'start', 8.8),
      agent('a1', 'done', 4.5),
      agent('a2', 'start', 0.5),
    ];
    const lines = stopLines([attempt('c1', 8.9, 7.7), attempt('c2', 8.9, 7.7)], rows);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Stops: 1 over 30 min, ran 5 h');
    expect(lines[1]).toMatch(/^ {2}\d\d:\d\d 4 h, /);
  });

  it.each([
    ['its attempt is still open', [attempt('b1', 1.34, null)], []],
    ['the queue does not know it', [], []],
    ['its attempt was closed, but it wrote a row after that', [attempt('b1', 1.34, 1.2)], [agent('b1', 'done', 1.1, { event: 'guard-deny' })]],
  ])('an agent that has worked quietly for 80 minutes is no stop: %s', (_name, tasks, extra) => {
    const rows = [agent('a1', 'start', 9.2), agent('a1', 'done', 1.3), agent('b1', 'start', 1.34), ...(extra as Row[])];
    expect(stopLines(tasks as Row[], rows)).toEqual(['Stops: none, ran 9 h']);
  });

  it.each([
    ['a gate row', [quick(2, 60)], ['1 h 59 min', '2 h']],
    ['a cloud run', [{ time: at(3), event: 'cloud-start', track: 'C-1' }, { time: at(2), event: 'cloud-done', track: 'C-1' }], ['1 h', '2 h']],
  ])('%s in the middle of a quiet night splits the stop', (_name, extra, lengths) => {
    const lines = stopLines([], [...stopNight(), ...(extra as Row[])]);
    expect(lines.slice(1).map((l: string) => l.slice(8).split(',')[0])).toEqual(lengths);
  });

  it('no row about a run in the window: "not known", never "none"', () => {
    for (const rows of [[], [load(8, 45), session(1, 5, 44)], [agent('a1', 'start', 11), agent('a1', 'done', 10)]]) {
      const stops = brief(queue(), rows).filter((l: string) => l.startsWith('Stops:'));
      expect(stops).toEqual(['Stops: not known, the log has no run in these 9 h']);
    }
  });

  it('a missing data source drops its line, never a guess', () => {
    const lines = brief(queue(), []);
    expect(lines.some((l: string) => l.startsWith('Cost:'))).toBe(false);
    expect(lines.some((l: string) => l.startsWith('Machine:'))).toBe(false);
    expect(lines.some((l: string) => l.startsWith('Waiting on you'))).toBe(false);
    expect(lines.some((l: string) => l.startsWith('Unpushed'))).toBe(false);
    expect(lines.some((l: string) => l.startsWith('Suggestions'))).toBe(false);
    expect(lines[1]).toMatch(/^Work: /);
  });

  it('waiting is counts by kind with the decide command, never the list', () => {
    const groups = AW.digestGroups({
      items: [
        { id: 'Q-1', verb: 'decide', title: 'secret question text' },
        { id: 'Q-2', verb: 'decide', title: 'another' },
        { id: 'T-9', verb: 'check', title: 'a QA check' },
      ],
      extra: [{ group: 'release', id: 'push', text: 'held push line' }],
    });
    const lines = brief(queue(), quietRows(), { groups, unpushed: 4 });
    expect(lines).toContain('Waiting on you: 3 (2 to decide, 1 to do yourself) -> ravenseat decide');
    expect(lines.join('\n')).not.toMatch(/secret question text|Q-1|held push line/);
    expect(lines).toContain('Unpushed: 4 commits');
  });
});

describe('the suggestions', () => {
  const ready = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `W-${i}`, status: 'waiting' }));

  it('more slots fires with RAM p10 >= 30 %, no throttles and waiting >= maxConcurrent + 2', () => {
    const lines = brief(queue(ready(5)), quietRows());
    expect(lines).toContain('  More slots (RAM p10 40 %, 5 ready): ravenseat limit maxConcurrent 4');
  });

  it('more slots does not fire with too few waiting, low RAM or a throttle', () => {
    expect(brief(queue(ready(4)), quietRows()).join('\n')).not.toMatch(/More slots/);
    const low = quietRows().map((r) => (r.event === 'load' ? { ...r, free_memory_pct: 20 } : r));
    expect(brief(queue(ready(6)), low).join('\n')).not.toMatch(/More slots/);
    expect(brief(queue(ready(6)), [...quietRows(), load(1, 50, 'memory')]).join('\n')).not.toMatch(/More slots/);
  });

  it('fewer slots fires on 3 throttles or RAM min < 15 %, not otherwise', () => {
    const throttled = [...quietRows(), load(3, 40, 'memory'), load(2.5, 40, 'memory'), load(2.2, 40, 'memory')];
    expect(brief(queue(), throttled)).toContain('  Fewer slots (3 throttles, RAM min 40 %): ravenseat limit maxConcurrent 2');
    expect(brief(queue(), [...quietRows(), load(1, 10)]).join('\n')).toMatch(/Fewer slots \(0 throttles, RAM min 10 %\)/);
    expect(brief(queue(), [...quietRows(), load(3, 40, 'memory'), load(1, 16)]).join('\n')).not.toMatch(/Fewer slots/);
  });

  it('the same gate red 3 times is named with a look command; 2 times is not', () => {
    const red = (n: number) => Array.from({ length: n }, (_, i) => quick(5 - i * 0.5, 100, false, ['npm run lint']));
    expect(brief(queue(), [...quietRows(), ...red(3)])).toContain('  npm run lint red 3 times, take a look: ravenseat gates --health');
    expect(brief(queue(), [...quietRows(), ...red(2)]).join('\n')).not.toMatch(/red \d times/);
  });

  it('at most 3 suggestions', () => {
    const red = ['a', 'b', 'c', 'd'].flatMap((g) => [1, 2, 3].map((i) => quick(i, 100, false, [`npm run ${g}`])));
    const lines = brief(queue(), [...quietRows(), load(1, 10), ...red]);
    const at0 = lines.indexOf('Suggestions (nothing runs without your answer):');
    expect(at0).toBeGreaterThan(0);
    expect(lines.slice(at0 + 1).length).toBe(3);
  });
});

describe('never a push suggestion, never over 14 lines', () => {
  it('a busy night with everything held stays short and has no push word', () => {
    const rows = [
      ...quietRows(),
      agent('a1', 'done', 6),
      ...[5, 4, 3, 2].flatMap((h) => [agent(`b${h}`, 'start', h), agent(`b${h}`, 'done', h - 0.2)]),
      { time: at(1), event: 'push', task_count: 3, branch: 'main' },
      load(3, 10, 'memory'),
      load(2, 10, 'memory'),
      load(1.5, 10, 'memory'),
      ...[1, 2, 3].flatMap((i) => [quick(i, 100, false, ['npm run lint']), quick(i, 100, false, ['npm run test:guards'])]),
    ];
    const groups = AW.digestGroups({
      items: [{ id: 'Q-1', verb: 'decide', title: 'x' }],
      extra: [{ group: 'release', id: 'push', text: '5 commits held, push when ready' }],
    });
    const update = 'New version: ravenseat 0.4.0 is out (you have 0.3.0). How to update: ravenseat update check';
    const issues = 'You have 2 new issues on GitHub: ravenseat issues review';
    const lines = brief(queue(Array.from({ length: 9 }, (_, i) => ({ id: `W-${i}`, status: 'waiting' }))), rows, { groups, unpushed: 12, issues, update });
    expect(lines.length).toBeLessThanOrEqual(14);
    expect(lines.filter((l: string) => l === update)).toHaveLength(1);
    for (const l of lines) expect(l).not.toMatch(/\bpush/i);
    expect(lines.join('\n')).toMatch(/Unpushed: 12 commits/);
  });
});

// UPDATE-TELL-1: the brief's line about a newer Ravenseat, from the cache in the data folder only.
describe('a newer version in the brief', () => {
  let dir = '';
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-news-'));
    fs.mkdirSync(path.join(dir, 'code'));
    fs.writeFileSync(path.join(dir, 'code', 'ravenseat-version.json'), JSON.stringify({ version: '0.3.0' }));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const cache = (o: Row) => fs.writeFileSync(path.join(dir, 'update-check.json'), JSON.stringify({ checkedAt: Date.now(), ...o }));
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'update-check.json'), 'utf8'));
  const news = (config: Row = {}) => MB.updateNews({ config, env: {}, folder: dir, here: path.join(dir, 'code'), mainTree: dir });

  it('one line with both versions; shown, it counts as told', () => {
    cache({ latest: '0.4.0' });
    const n = news();
    expect(n.line).toBe('New version: ravenseat 0.4.0 is out (you have 0.3.0). How to update: ravenseat update check');
    expect(brief(queue(), quietRows(), { update: n.line }).filter((l: string) => l === n.line)).toHaveLength(1);
    expect(saved().told).toBeUndefined();
    expect(n.told()).toBe(true);
    expect(saved().told.version).toBe('0.4.0');
    // The next brief has it again: only the pulse waits.
    expect(news().line).toBe(n.line);
  });
  it('no line when hidden, not newer, turned off, or with no or a broken cache, and nothing is written', () => {
    expect(news().line).toBeNull();
    fs.writeFileSync(path.join(dir, 'update-check.json'), '{ broken');
    expect(news().line).toBeNull();
    cache({ latest: '0.3.0' });
    expect(news().line).toBeNull();
    cache({ latest: '0.4.0' });
    expect(news({ updates: { check: false } }).line).toBeNull();
    cache({ latest: '0.4.0', dismissed: '0.4.0' });
    expect(news().line).toBeNull();
    expect(news().told()).toBe(false);
    expect(saved().told).toBeUndefined();
    expect(brief(queue(), quietRows(), { update: null }).join('\n')).not.toContain('New version');
  });
});

// autonomi-RV14: the flag reader of `ravenseat since`; the printed brief is in tests/orchestrator/__tests__/afterCompactSessions-e2e.test.ts.
describe('since --brief: the arguments', () => {
  it('--brief alone and with --json and --window; a wrong flag is an error, not a brief', async () => {
    const { parseSinceArgs } = await import('../../../../plugin/scripts/orchestrator/cli/since.mjs');
    expect(parseSinceArgs(['--brief'])).toEqual({ window: null, json: false, mark: false, brief: true, max: 20 });
    expect(parseSinceArgs(['--window', '24h', '--brief', '--json'])).toMatchObject({ window: '24h', json: true, brief: true });
    expect(parseSinceArgs([])).toMatchObject({ brief: false });
    expect(parseSinceArgs(['--breif'])).toEqual({ error: 'unknown flag --breif' });
  });
});

describe('the one-time brief on the owner return', () => {
  let dir = '';
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const build = (from: number) => [`Morning brief (since ${from})`];

  it('the first owner message after 4 h gets the brief once, the next one does not', () => {
    expect(MB.autoBriefStep({ folder: dir, now: NOW - 5 * H, owner: true, build })).toBeNull(); // no record yet
    const first = MB.autoBriefStep({ folder: dir, now: NOW, owner: true, build });
    expect(first).toContain('show this brief to the owner as it is, first');
    expect(first).toContain(`Morning brief (since ${NOW - 5 * H})`);
    expect(MB.autoBriefStep({ folder: dir, now: NOW + 60_000, owner: true, build })).toBeNull();
    // the seen mark moved to the brief time
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8')).at).toBe(new Date(NOW).toISOString());
  });

  it('under 4 h gets nothing', () => {
    MB.autoBriefStep({ folder: dir, now: NOW - 3 * H, owner: true, build });
    expect(MB.autoBriefStep({ folder: dir, now: NOW, owner: true, build })).toBeNull();
  });

  it('a track session (or a system message) never gets it and records nothing', () => {
    MB.autoBriefStep({ folder: dir, now: NOW - 6 * H, owner: true, build });
    expect(MB.autoBriefStep({ folder: dir, now: NOW, owner: false, build })).toBeNull();
    // the owner's own next message still gets it: the track message did not move the record
    expect(MB.autoBriefStep({ folder: dir, now: NOW + 1000, owner: true, build })).toContain('Morning brief');
  });

  it('the threshold is a fixed 4 h: exactly 4 h gets it', () => {
    expect(MB.AUTO_BRIEF_HOURS).toBe(4);
    MB.autoBriefStep({ folder: dir, now: NOW - 4 * H, owner: true, build });
    expect(MB.autoBriefStep({ folder: dir, now: NOW, owner: true, build })).toContain('Morning brief');
  });
});

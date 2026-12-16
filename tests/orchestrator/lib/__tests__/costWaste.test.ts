// =============================================================
// costWaste.test.ts: TOKEN-11, the Waste section of ravenseat cost (lib/costMeasures.js analyzeWaste, sumWaste,
// wasteLines): a fixture orchestrator transcript with known repeats gives exact counts.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');

const T0 = Date.parse('2026-12-13T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const asst = (id: string, s: number, cacheRead: number, content: object[]) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(s),
    message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: cacheRead }, content },
  });
const bash = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const say = (t: string) => ({ type: 'text', text: t });
const res = (s: number, id: string, content: string, isError = true) =>
  JSON.stringify({
    type: 'user',
    timestamp: at(s),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
  });
const human = (s: number, t: string) => JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: t } });
const note = (s: number, toolId: string, status: string) =>
  JSON.stringify({
    type: 'user',
    timestamp: at(s),
    message: { role: 'user', content: `<task-notification><tool-use-id>${toolId}</tool-use-id>${status}</task-notification>` },
  });

const FIXTURE = [
  // r1: denied by OWNER FIRST; r2 repeats it with no text (ownerRepeat, 100). r3 repeats once more (ownerRepeat, 110).
  asst('m1', 0, 90, [bash('a1', 'ravenseat gates --precheck')]),
  res(1, 'a1', 'PreToolUse hook: OWNER FIRST: answer the owner'),
  asst('m2', 2, 100, [bash('a2', 'ravenseat gates --precheck')]),
  res(3, 'a2', 'ok', false),
  // r3 has text, so it is no repeat.
  asst('m3', 4, 105, [say('Done.'), bash('a3', 'git status')]),
  res(5, 'a3', 'clean', false),
  // wait: exit 75, then the same command again 20 s later with no text (waitRestart, 120).
  asst('m4', 10, 110, [bash('w1', 'ravenseat wait --pulse run-1 --wait')]),
  res(11, 'w1', 'Exit code 75\nRUNNING'),
  asst('m5', 30, 120, [bash('w2', 'ravenseat wait --pulse run-1 --wait')]),
  res(31, 'w2', 'ok', false),
  // a human message, then the same command is no restart; a pulse-check exit 13 (pulseExit13, 130).
  human(100, 'go on'),
  asst('m6', 101, 130, [bash('p1', 'ravenseat pulse-check')]),
  res(102, 'p1', 'Exit code 13\nACTION: review TOKEN-3'),
  // a push guard deny (guardDeny, 140) and a guessed command (guessed, 150).
  asst('m7', 110, 140, [bash('g1', 'git push origin main')]),
  res(111, 'g1', 'PreToolUse:Bash hook error: the push guard blocked this push'),
  asst('m8', 120, 150, [bash('u1', 'ravenseat runs')]),
  res(121, 'u1', 'Exit code 1\nUnknown command: runs'),
  // a streamed copy of m8 (same message id) is one round, and a subagent row is no orchestrator round.
  asst('m8', 120, 150, [bash('u1', 'ravenseat runs')]),
  JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: at(130), message: { id: 'sx', model: 'x', usage: {}, content: [bash('s1', 'ls')] } }),
];

describe('TOKEN-11 analyzeWaste', () => {
  const w = C.analyzeWaste(FIXTURE);

  it('counts every round once and the cache read of the whole transcript', () => {
    expect(w.rounds).toBe(8);
    expect(w.cacheRead).toBe(90 + 100 + 105 + 110 + 120 + 130 + 140 + 150);
  });

  it('gives the exact rounds and cache read per category', () => {
    expect(w.waste.ownerRepeat).toEqual({ rounds: 1, cacheRead: 100 });
    expect(w.waste.waitRestart).toEqual({ rounds: 1, cacheRead: 120 });
    expect(w.waste.pulseExit13).toEqual({ rounds: 1, cacheRead: 130 });
    // m1 (the OWNER FIRST deny itself) and m7 (the push guard) are denied rounds.
    expect(w.waste.guardDeny).toEqual({ rounds: 2, cacheRead: 230 });
    expect(w.waste.guessed).toEqual({ rounds: 1, cacheRead: 150 });
    expect(w.total).toEqual({ rounds: 6, cacheRead: 730 });
    expect(w.guards).toEqual({ 'OWNER FIRST': 1, 'push guard': 1 });
  });

  it('does not count a repeat that has text or follows a human message', () => {
    const lines = [
      asst('a', 0, 10, [bash('x1', 'cmd')]),
      res(1, 'x1', 'OWNER FIRST'),
      asst('b', 2, 20, [say('thinking'), bash('x2', 'cmd')]),
      res(3, 'x2', 'OWNER FIRST'),
      human(4, 'yes'),
      asst('c', 5, 30, [bash('x3', 'cmd')]),
    ];
    expect(C.analyzeWaste(lines).waste.ownerRepeat.rounds).toBe(0);
  });

  it('reads the exit 75 from a background notification and ignores a restart after 60 s', () => {
    const lines = [
      asst('a', 0, 10, [bash('b1', 'ravenseat wait --wait')]),
      note(5, 'b1', 'completed (exit code 75)'),
      asst('b', 20, 20, [bash('b2', 'ravenseat wait --wait')]),
      asst('c', 200, 30, [bash('b3', 'ravenseat wait --wait')]),
    ];
    const r = C.analyzeWaste(lines);
    expect(r.waste.waitRestart).toEqual({ rounds: 1, cacheRead: 20 });
  });

  it('reads the real notification shape and counts the rounds run during a backgrounded wait, before and after H9', () => {
    const real = (s: number, id: string) =>
      JSON.stringify({
        type: 'user',
        timestamp: at(s),
        message: {
          role: 'user',
          content: `<task-notification>\n<task-id>b2p</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>failed</status>\n<summary>Background command "Wait" failed with exit code 75</summary>\n</task-notification>`,
        },
      });
    const lines = [
      asst('a', 0, 10, [bash('b1', 'ravenseat gates --wait run-1')]),
      asst('b', 10, 20, [bash('x', 'ls')]),
      asst('c', 20, 30, [bash('y', 'ls')]),
      real(40, 'b1'),
    ];
    const r = C.analyzeWaste(lines);
    expect(r.waits.before).toEqual({ waits: 1, rounds: 2, cacheRead: 50 });
    expect(r.waits.after).toEqual({ waits: 0, rounds: 0, cacheRead: 0 });
    const late = (s: number) => new Date(C.WASTE_FIRST_CHANGE_MS + s * 1000).toISOString();
    const row = (id: string, t: string, content: object[]) =>
      JSON.stringify({ type: 'assistant', timestamp: t, message: { id, model: 'm', usage: { cache_read_input_tokens: 7 }, content } });
    const after = [
      row('a', late(0), [bash('b1', 'ravenseat gates --wait run-1')]),
      row('b', late(5), [bash('x', 'ls')]),
      JSON.stringify({ type: 'user', timestamp: late(9), message: { role: 'user', content: '<task-notification><tool-use-id>b1</tool-use-id>exit code 75</task-notification>' } }),
    ];
    expect(C.analyzeWaste(after).waits.after).toEqual({ waits: 1, rounds: 1, cacheRead: 7 });
  });

  it('is safe on bad lines and sums sessions', () => {
    expect(C.analyzeWaste(['not json', '', '{}']).rounds).toBe(0);
    const s = C.sumWaste([w, w]);
    expect(s.rounds).toBe(16);
    expect(s.total).toEqual({ rounds: 12, cacheRead: 1460 });
    expect(s.guards).toEqual({ 'OWNER FIRST': 2, 'push guard': 2 });
  });
});

describe('TOKEN-11 taskEfficiency', () => {
  const ev = (track: string, turns: number, i: number, o: number, cr: number, round: number | null = null) => ({
    track,
    turns,
    round,
    tokens: { input: i, output: o, cache_read: cr, cache_written: 0 },
  });
  const queue = {
    tasks: [
      { id: 'A', class: 'K', status: 'done' },
      { id: 'B', class: 'K', status: 'done' },
      { id: 'C', class: 'D', status: 'cancelled' },
      { id: 'E', class: 'K', status: 'working' },
    ],
  };
  const events = [
    ev('A', 10, 100, 50, 850),
    ev('A-r1', 4, 10, 5, 85, 1),
    ev('B', 20, 200, 100, 700),
    ev('C', 3, 50, 50, 400),
    ev('E', 5, 1, 1, 8),
  ];
  const e = C.taskEfficiency({ queue, events });

  it('gives rounds, input, output and rework per task', () => {
    const a = e.tasks.find((t: { id: string }) => t.id === 'A');
    expect(a).toMatchObject({ rounds: 14, input: 110, output: 55, tokens: 1100, rework: 100, outcome: 'merged' });
    expect(e.tasks.find((t: { id: string }) => t.id === 'C')).toMatchObject({ rework: 500, outcome: 'aborted' });
    expect(e.tasks.find((t: { id: string }) => t.id === 'E')).toMatchObject({ outcome: 'open', rework: 0 });
  });

  it('gives n, median, p90 and rework_share per class', () => {
    expect(e.classes.K).toMatchObject({
      n: 2,
      aborted: 0,
      open: 1,
      rounds: { median: 17, p90: 20 },
      input: { median: 155, p90: 200 },
      output: { median: 77.5, p90: 100 },
      rework_share: 4.7,
      tokens: 2110,
    });
    expect(e.classes.D).toMatchObject({ n: 0, aborted: 1, rounds: { median: null, p90: null }, rework_share: 100 });
  });

  it('prints one line per class', () => {
    const lines = C.taskEfficiencyLines(e, 'x');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('n=2');
    expect(lines[2]).toContain('rounds 17/20');
    expect(lines[2]).toContain('rework 4.7 %');
    expect(C.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
  });
});

describe('TOKEN-11 wasteLines', () => {
  it('prints each category with rounds and cache read, the share and the baseline', () => {
    const lines = C.wasteLines(C.analyzeWaste(FIXTURE), 'last 28 days');
    const text = lines.join('\n');
    expect(lines[0]).toMatch(/^Waste \(last 28 days\)/);
    expect(text).toContain('6 of 8 rounds (75 %), cache read 730 of 945');
    for (const k of C.WASTE_CATEGORIES) expect(text).toContain(k);
    expect(text).toContain('guard denies: OWNER FIRST 1, push guard 1');
    expect(text).toContain('baseline 2026-12-13: 114 rounds, 20,501,134 cache read');
  });

  it('prints nothing without rounds', () => {
    expect(C.wasteLines(C.analyzeWaste([]))).toEqual([]);
  });

  it('WASTE_BASELINE is the frozen 13.12 measuring point, printed from the object', () => {
    expect(Object.isFrozen(C.WASTE_BASELINE)).toBe(true);
    // A measured number (plans/token-gjennomgang-2026-12-13.md), not derived: the run's total rounds were not kept.
    expect(C.WASTE_BASELINE).toEqual({ rounds: 114, cacheRead: 20_501_134, sharePct: 3.4, from: '2026-12-13' });
    const text = C.wasteLines(C.analyzeWaste(FIXTURE)).join('\n');
    expect(text).toContain(`${C.WASTE_BASELINE.sharePct} % of rounds`);
  });

  it('percentile is the one nearest-rank definition of queueStatistics', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics');
    for (const [xs, p] of [[[], 90], [[7], 90], [[3, 1, 2], 50], [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 85]] as [number[], number][])
      expect(C.percentile(xs, p)).toBe(S.percentile(xs, p));
  });
});

describe('cicd-RV27 wasteFromTranscripts (the cost.mjs wasteFor wiring)', () => {
  const rows = [
    { event: 'session', orchestrator: true, session_id: 'orch-1' },
    { event: 'session', orchestrator: true, session_id: 'orch-2' },
    { event: 'session', orchestrator: false, session_id: 'track-1' },
  ];
  const content: Record<string, string[]> = { 'o1.jsonl': FIXTURE, 'o2.jsonl': FIXTURE, 't1.jsonl': FIXTURE, 'big.jsonl': FIXTURE };
  const readLines = ({ file }: { file: string }) => {
    if (file === 'bad.jsonl') throw new Error('EACCES');
    return content[file];
  };

  it('sums only the orchestrator main transcripts', () => {
    const w = C.wasteFromTranscripts({
      rows,
      files: [
        { file: 'o1.jsonl', session: 'orch-1', main: true, size: 10 },
        { file: 't1.jsonl', session: 'track-1', main: true, size: 10 },
        { file: 'o2.jsonl', session: 'orch-2', main: false, size: 10 },
      ],
      readLines,
      maxFile: 100,
      budget: 1000,
    });
    expect(w.rounds).toBe(8);
    expect(w.total).toEqual({ rounds: 6, cacheRead: 730 });
    expect(w.skipped).toEqual({ files: 0, bytes: 0 });
    expect(C.wasteLines(w).join('\n')).not.toContain('left out');
  });

  it('counts a transcript over the cap, past the budget or unreadable as skipped and says so', () => {
    const w = C.wasteFromTranscripts({
      rows,
      files: [
        { file: 'o1.jsonl', session: 'orch-1', main: true, size: 60 },
        { file: 'big.jsonl', session: 'orch-2', main: true, size: 101 },
        { file: 'o2.jsonl', session: 'orch-2', main: true, size: 50 },
        { file: 'bad.jsonl', session: 'orch-1', main: true, size: 5 },
      ],
      readLines,
      maxFile: 100,
      budget: 100,
    });
    expect(w.rounds).toBe(8);
    expect(w.skipped).toEqual({ files: 3, bytes: 156 });
    expect(C.wasteLines(w)).toContain('  left out: 3 orchestrator transcript(s), 156 bytes (over the size cap or read budget, or unreadable)');
  });

  it('says what was left out even when nothing could be read', () => {
    const w = C.wasteFromTranscripts({ rows, files: [{ file: 'big.jsonl', session: 'orch-1', main: true, size: 500 }], readLines, maxFile: 100, budget: 1000 });
    expect(w.rounds).toBe(0);
    const lines = C.wasteLines(w, 'x');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('left out: 1 orchestrator transcript(s)');
  });

  it('keeps the shape the --json waste key had (sumWaste) plus skipped', () => {
    const w = C.wasteFromTranscripts({ rows: [], files: [], readLines, maxFile: 1, budget: 1 });
    expect(Object.keys(w).sort()).toEqual([...Object.keys(C.sumWaste([])), 'skipped'].sort());
  });
});

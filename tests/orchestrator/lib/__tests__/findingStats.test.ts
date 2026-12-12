// =============================================================
// findingStats.test.ts: the catch report per stage and source (GF-2, `ravenseat finding stats`).
//
// Locks: (1) counts per stage and per source, a row without a stage is "unknown" and never guessed; (2) "only review":
// H/M review and fix-round rows of a task with no red earlier stage (no finding row of an earlier stage, no red
// gate_check), grouped by class, L and rows without a task left out (the second counted as not visible); (3) "slipped
// past": ci, qa and post-merge rows whose task (cause_task first) was green at receive; (4) "silent gates": commands
// with at least minRuns runs and no red, with their wall time, and runs marked as reused counted apart; (5) the window;
// (6) the text lines say what the report cannot see.
// The fixture is a small finding log and time log in JSONL, as the files hold them.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const FS = require('../../../../plugin/scripts/orchestrator/lib/findingStats.js');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The finding log fixture (only the fields the report reads). */
const FINDINGS_JSONL = [
  // T-1: review caught it, nothing earlier was red: only review (M, class unchecked-error).
  { id: 'F-1', time: at(2), caught_by: 'review:reviewer', stage: 'review', severity: 'M', class: 'unchecked-error', task: 'T-1' },
  // T-1 again in a fix round, H, another class.
  { id: 'F-2', time: at(2), caught_by: 'review:reviewer-security', stage: 'fix-round', severity: 'H', class: 'missing-auth', task: 'T-1' },
  // T-1 an L from review: never a gate candidate.
  { id: 'F-3', time: at(2), caught_by: 'review:reviewer', stage: 'review', severity: 'L', class: 'naming', task: 'T-1' },
  // T-2: the track gate was red first, then review: not only review.
  { id: 'F-4', time: at(3), caught_by: 'gate', stage: 'track-gate', severity: 'H', class: 'contract-drift', task: 'T-2' },
  { id: 'F-5', time: at(3), caught_by: 'review:reviewer', stage: 'review', severity: 'M', class: 'unchecked-error', task: 'T-2' },
  // T-3: gate_check red at receive (no finding row for it): not only review.
  { id: 'F-6', time: at(4), caught_by: 'review:reviewer', stage: 'review', severity: 'M', class: 'unchecked-error', task: 'T-3' },
  // A review row without a task: cannot be checked.
  { id: 'F-7', time: at(4), caught_by: 'review:reviewer', stage: 'review', severity: 'H', class: 'missing-auth', task: null },
  // T-4 was green at receive; CI caught something after: slipped past.
  { id: 'F-8', time: at(1), caught_by: 'ci', stage: 'ci', severity: 'M', class: 'contract-drift', task: 'T-4' },
  // A post-merge defect of T-1 (cause_task), green at receive: slipped past.
  { id: 'F-9', time: at(1), caught_by: 'post-merge', stage: 'post-merge', severity: 'H', class: 'logic', task: 'T-9', cause_task: 'T-1' },
  // QA on T-3 (red at receive): not slipped past.
  { id: 'F-10', time: at(1), caught_by: 'qa', stage: 'qa', severity: 'M', class: 'ux', task: 'T-3' },
  // QA on a task the queue does not know: cannot be checked.
  { id: 'F-11', time: at(1), caught_by: 'qa', stage: 'qa', severity: 'M', class: 'ux', task: 'T-404' },
  // An old row from before GF-1: no stage.
  { id: 'F-12', time: at(5), caught_by: 'secret-scan', severity: 'H', class: 'secret-leak', task: 'T-4' },
  // Outside a 30-day window.
  { id: 'F-13', time: at(40), caught_by: 'ci', stage: 'ci', severity: 'H', class: 'contract-drift', task: 'T-4' },
]
  .map((r) => JSON.stringify(r))
  .join('\n');

/** The time log fixture: gate rows (and one agent row the report skips). */
const TIMELOG_JSONL = [
  ...Array.from({ length: 6 }, (_, i) => ({
    time: at(1 + i * 0.1),
    event: 'gate',
    kind: 'quick',
    gates: ['npm run lint', 'npm test'],
    failed: i === 0 ? ['npm test'] : [],
    durations: { 'npm run lint': 10, 'npm test': 20 },
  })),
  // A reused run (whole row) and a run with one reused command: counted apart, never as silent runs.
  { time: at(1), event: 'gate', kind: 'quick', gates: ['npm run lint', 'npm test'], failed: [], reused: true },
  { time: at(1), event: 'gate', kind: 'quick', gates: ['npm run lint', 'npm test'], failed: [], reused: ['npm run lint'], durations: { 'npm test': 20 } },
  // Outside the window.
  { time: at(40), event: 'gate', kind: 'quick', gates: ['npm run lint'], failed: ['npm run lint'], durations: { 'npm run lint': 10 } },
  { time: at(1), event: 'done', track: 'T-1' },
]
  .map((r) => JSON.stringify(r))
  .join('\n');

const parse = (text: string) => text.split('\n').map((l) => JSON.parse(l));
const findings = parse(FINDINGS_JSONL);
const gateRows = parse(TIMELOG_JSONL);
const tasks = [
  { id: 'T-1', gate_check: { ok: true } },
  { id: 'T-2', gate_check: { ok: true } },
  { id: 'T-3', gate_check: { ok: false } },
  { id: 'T-4', gate_check: { ok: true } },
  { id: 'T-9' },
];

describe('findingStats.stats', () => {
  const st = FS.stats({ findings, gateRows, tasks, now: NOW });

  it('counts per stage and per source in the window, a row without a stage as unknown', () => {
    expect(st.days).toBe(30);
    expect(st.total).toBe(12);
    expect(st.stages).toEqual([
      { stage: 'track-gate', n: 1 },
      { stage: 'ci', n: 1 },
      { stage: 'review', n: 5 },
      { stage: 'fix-round', n: 1 },
      { stage: 'qa', n: 2 },
      { stage: 'post-merge', n: 1 },
      { stage: 'unknown', n: 1 },
    ]);
    expect(st.sources[0]).toEqual({ source: 'review:reviewer', n: 5 });
    expect(st.sources.find((s: { source: string }) => s.source === 'secret-scan')).toEqual({ source: 'secret-scan', n: 1 });
    expect(st.cannotSee.noStage).toBe(1);
  });

  it('only review: H/M rows of tasks with no red earlier stage, by class', () => {
    expect(st.onlyReview.rows).toBe(2);
    expect(st.onlyReview.classes).toEqual([
      { class: 'missing-auth', H: 1, M: 0, tasks: ['T-1'] },
      { class: 'unchecked-error', H: 0, M: 1, tasks: ['T-1'] },
    ]);
    expect(st.cannotSee.reviewWithoutTask).toBe(1);
  });

  it('slipped past: ci, qa and post-merge rows of tasks green at receive', () => {
    expect(st.slipped.rows).toBe(2);
    expect(st.slipped.items.map((x: { id: string; task: string }) => [x.id, x.task])).toEqual([
      ['F-8', 'T-4'],
      ['F-9', 'T-1'],
    ]);
    expect(st.slipped.byStage).toEqual({ ci: 1, qa: 0, 'post-merge': 1 });
    expect(st.cannotSee.slipUnknownTask).toBe(1);
  });

  it('silent gates: no red in minRuns runs, with wall time; reused runs counted apart', () => {
    expect(st.gates.runs).toBe(7);
    expect(st.gates.reusedRuns).toBe(2);
    const lint = st.gates.commands.find((c: { command: string }) => c.command === 'npm run lint');
    expect(lint).toEqual({ command: 'npm run lint', runs: 6, catches: 0, seconds: 60, secondsPerCatch: null, reused: 2 });
    const test = st.gates.commands.find((c: { command: string }) => c.command === 'npm test');
    expect(test).toEqual({ command: 'npm test', runs: 7, catches: 1, seconds: 140, secondsPerCatch: 140, reused: 1 });
    expect(st.gates.silent.map((c: { command: string }) => c.command)).toEqual(['npm run lint']);
  });

  it('a higher minRuns leaves a command out of the silent list', () => {
    expect(FS.stats({ findings, gateRows, tasks, now: NOW, minRuns: 7 }).gates.silent).toEqual([]);
  });

  it('a wider window takes the old rows in', () => {
    const wide = FS.stats({ findings, gateRows, tasks, now: NOW, days: 60 });
    expect(wide.total).toBe(13);
    expect(wide.gates.commands.find((c: { command: string }) => c.command === 'npm run lint').catches).toBe(1);
  });

  it('no data gives empty lists, never a throw', () => {
    const empty = FS.stats({ findings: [], gateRows: [], tasks: [], now: NOW });
    expect(empty).toMatchObject({ total: 0, stages: [], sources: [], onlyReview: { rows: 0, classes: [] }, slipped: { rows: 0 } });
    expect(FS.lines(empty).join('\n')).toMatch(/No finding log rows in the last 30 days/);
  });
});

describe('findingStats.lines', () => {
  const st = FS.stats({ findings, gateRows, tasks, now: NOW });
  const text = FS.lines(st).join('\n');

  it('names each part and what it cannot see', () => {
    expect(text).toMatch(/By stage: .*review 5.*unknown 1/);
    expect(text).toMatch(/Only review caught \(gate candidates\): .*missing-auth/);
    expect(text).toMatch(/Slipped past green track gates: 2/);
    expect(text).toMatch(/Silent gates.*npm run lint: 6 runs, 60 s/);
    expect(text).toMatch(/2 gate run\(s\) reused/);
    expect(text).toMatch(/Cannot see: 1 row\(s\) without a stage \(written before GF-1\)/);
  });

  it('says there are too few runs, not "none", when no command has minRuns runs (seen on the board, wcb)', () => {
    const few = FS.stats({ findings, gateRows: [{ event: 'gate', time: at(1), gates: ['npm test'], failed: [] }], tasks, now: NOW });
    const t = FS.lines(few).join('\n');
    expect(t).not.toMatch(/Silent gates: none/);
    expect(t).toMatch(/Silent gates: too few runs to tell \(no gate command has 5\+ runs yet\)/);
  });

  it('top keeps the first lines only', () => {
    expect(FS.lines(st, { top: 3 })).toHaveLength(3);
  });
});

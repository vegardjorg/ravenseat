// =============================================================
// queueBoardStatsAutonomy.test.ts: the Automatic steps and Agreement with recommendations tables under Autonomy and
// your time (ST-INSIGHT-AUTONOMY).
//   - data/statistics.mjs autonomySection: per step completed, failed and done by hand first from autonomy log rows
//     (lib/autonomyLog.js usageCounters, window only), per category the agreement (lib/decisionRows.js agreement), and
//     the error state of each part on its own,
//   - board/statistics.js: the two tables, the empty, too-few and error lines, and the "?" keys in helptexts.js.
// A unit file: the board functions run alone with a stub `el` (a plain tree), no DOM and no process.
// =============================================================
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const board = join(root, 'queue-board');
const source = readFileSync(join(board, 'board', 'statistics.js'), 'utf8');
const helpSource = readFileSync(join(board, 'board', 'helptexts.js'), 'utf8');
const fnNamed = (name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js') as any;

type Node = { tag: string; attrs: Record<string, unknown> | null; kids: unknown[] };
const stubEl = (tag: string, attrs: Record<string, unknown> | null, ...kids: unknown[]): Node => ({
  tag,
  attrs,
  kids: kids.flat().filter((k) => k != null && k !== false),
});
const textOf = (n: unknown): string =>
  Array.isArray(n)
    ? n.map(textOf).join(' ')
    : n && typeof n === 'object' ? [String((n as Node).attrs?.text ?? ''), ...(n as Node).kids.map(textOf)].join(' ') : n == null ? '' : String(n);
const find = (n: unknown, pred: (x: Node) => boolean): Node[] => {
  if (!n || typeof n !== 'object') return [];
  if (Array.isArray(n)) return n.flatMap((k) => find(k, pred));
  const x = n as Node;
  return [...(pred(x) ? [x] : []), ...x.kids.flatMap((k) => find(k, pred))];
};
const tables = (n: unknown) => find(n, (x) => x.tag === 'table').map((t) => t.attrs as { head: string[]; rows: string[][] });

// eslint-disable-next-line no-new-func
const HELP_TEXTS = new Function(`${helpSource}; return HELP_TEXTS;`)() as Record<string, { tip: string }>;
const NAMES = ['answerTime', 'stepName', 'autonomyTables', 'autonomyCard', 'figureRowsShown', 'figureCard'];

let B: {
  answerTime: (m: unknown) => string;
  autonomyTables: (a: unknown, days?: number) => Node[];
  autonomyCard: (f: unknown, a?: unknown, days?: number) => Node;
};
let D: Record<string, any>;

beforeAll(async () => {
  const own: Record<string, unknown> = {
    el: stubEl,
    counts: (x: number, d = 0) => Number(x).toFixed(d),
    plural: (n: number, w: string) => `${n} ${w}`,
    figureValue: (x: unknown) => (x == null ? '-' : String(x)),
    metricsTableOf: (head: string[], rows: string[][], o: { labelledBy?: string } = {}) => stubEl('table', { head, rows, 'aria-labelledby': o.labelledBy }),
    scrollBox: (x: unknown) => stubEl('div', { class: 'scroll' }, x),
    cardTitle: (id: string, text: string, help: string) => stubEl('h4', { id, help }, text),
    toggletip: (id: string, o: { label?: string } = {}) => stubEl('button', { 'data-toggletip-id': id, label: o.label }),
  };
  const env = new Proxy(own, {
    has: (o, k) => typeof k === 'string' && (k in o || !(k in globalThis)),
    get: (o, k) => (k in o ? o[k as string] : k === Symbol.unscopables ? undefined : (...a: unknown[]) => stubEl(`stub:${String(k)}`, null, ...a)),
  });
  // eslint-disable-next-line no-new-func
  B = new Function('env', `with (env) { ${NAMES.map(fnNamed).join('\n')}; return { ${NAMES.join(', ')} }; }`)(env);
  D = await import(join(board, 'data', 'statistics.mjs'));
});

const DAY = 86_400_000;
const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (d: number) => new Date(now - d * DAY).toISOString();
const log = (o: Record<string, unknown>) => ({ schema: 'ravenseat.autonomy-log.v1', time: ago(1), session: null, mode: null, head: 'abc1234', ...o });

/** Autonomy log rows: receive completed twice, failed once and once by hand first; a defer act done; a skip-only step. */
const steps = [
  log({ step: 'receive', task: 'A', kind: 'completed' }),
  log({ step: 'receive', task: 'B', kind: 'completed' }),
  log({ step: 'receive', task: 'C', kind: 'failed' }),
  log({ step: 'receive', task: 'D', kind: 'skip', reason: AU.RECEIVE_CLAIMED }),
  log({ step: 'receive', task: 'E', kind: 'completed', time: ago(30) }), // before the window
  log({ step: 'defer', task: 'F', kind: 'defer', outcome: 'done' }),
  log({ step: 'wire', task: 'G', kind: 'skip', reason: 'no wiring lines' }),
];
const decision = (category: string, followed: boolean | null, waitMin: number) => ({
  time: ago(1),
  event: 'decision',
  category,
  followed,
  asked_at: new Date(now - DAY - waitMin * 60_000).toISOString(),
  answered_at: ago(1),
});
const decisions = [
  ...[10, 20, 30, 40, 50].map((w, i) => decision('dependency', i < 4, w)),
  decision('product', true, 5),
  decision('product', null, 5),
];
const input = (over: Record<string, unknown> = {}) => ({ readSteps: () => steps, decisions, from: now - 14 * DAY, to: now + 1, ...over });

describe('autonomySection: the payload', () => {
  it('per step completed, failed and by hand first in the window; a step with only skips is left out', () => {
    const { steps: s } = D.autonomySection(input());
    expect(s.state).toBe('ok');
    expect(s.rows).toEqual([
      { step: 'defer', completed: 1, failed: 0, manualFirst: 0 },
      { step: 'receive', completed: 2, failed: 1, manualFirst: 1 },
    ]);
  });

  it('per category the followed share and the median answer time, followed true or false only', () => {
    const { agreement } = D.autonomySection(input());
    expect(agreement.state).toBe('ok');
    expect(agreement.min).toBe(5);
    expect(agreement.rows.map((r: any) => [r.category, r.answered, r.followed, r.pct, r.median_answer_min])).toEqual([
      ['dependency', 5, 4, 80, 30],
      ['product', 1, 1, null, 5],
    ]);
  });

  it('empty: no rows in the window', () => {
    const out = D.autonomySection(input({ readSteps: () => [], decisions: [] }));
    expect(out.steps).toEqual({ state: 'empty', rows: [] });
    expect(out.agreement).toMatchObject({ state: 'empty', rows: [] });
  });

  it('error: an unreadable autonomy log or time log stops only its own part', () => {
    const out = D.autonomySection(
      input({
        readSteps: () => {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
      }),
    );
    expect(out.steps).toEqual({ state: 'error', error: 'EACCES' });
    expect(out.agreement.state).toBe('ok');
    const bad = D.autonomySection(input({ decisionsError: 'EACCES' }));
    expect(bad.agreement).toEqual({ state: 'error', error: 'EACCES' });
    expect(bad.steps.state).toBe('ok');
  });
});

describe('the board: Automatic steps and Agreement with recommendations', () => {
  const a = (over: Record<string, unknown> = {}) => ({
    steps: { state: 'ok', rows: [{ step: 'receive', completed: 2, failed: 1, manualFirst: 1 }] },
    agreement: {
      state: 'ok',
      min: 5,
      rows: [
        { category: 'dependency', title: 'New libraries', answered: 5, followed: 4, pct: 80, median_answer_min: 30 },
        { category: 'product', title: 'Product', answered: 2, followed: 1, pct: null, median_answer_min: 150 },
      ],
    },
    ...over,
  });

  it('two tables with their rows; under 5 answers the share says too few, with the line under it', () => {
    const t = tables(B.autonomyTables(a(), 14));
    expect(t[0]).toEqual({ head: ['Step', 'Completed', 'Failed', 'By hand first'], rows: [['Receive', '2', '1', '1']], 'aria-labelledby': 'autonomy-steps-title' });
    expect(t[1].head).toEqual(['Category', 'Followed', 'Answers', 'Median answer time']);
    expect(t[1].rows).toEqual([
      ['New libraries', '80 %', '5', '30 min'],
      ['Product', 'too few', '2', '2.5 h'],
    ]);
    expect(textOf(B.autonomyTables(a(), 14))).toContain('Under 5 answers in a category: too few for a share.');
  });

  it('each table has a heading with its "?" (a helptexts key with a plain tip)', () => {
    const tips = find(B.autonomyTables(a(), 14), (x) => x.tag === 'button').map((b) => b.attrs!['data-toggletip-id']);
    expect(tips).toEqual(['stat.autonomy.steps', 'stat.autonomy.agreement']);
    for (const k of tips as string[]) {
      expect(HELP_TEXTS[k]?.tip, k).toBeTruthy();
      expect(HELP_TEXTS[k].tip.length, k).toBeLessThan(200);
    }
  });

  it('empty and error lines in place of the tables; the error says what to do, never the internals', () => {
    const empty = B.autonomyTables(a({ steps: { state: 'empty', rows: [] }, agreement: { state: 'empty', rows: [] } }), 7);
    expect(tables(empty)).toEqual([]);
    expect(textOf(empty)).toContain('No automatic step completed, failed or was done by hand first in the last 7 days.');
    expect(textOf(empty)).toContain('No answered question with a recommendation in the last 7 days.');
    const error = B.autonomyTables(a({ steps: { state: 'error', error: 'EACCES' }, agreement: { state: 'error', error: 'EACCES' } }), 14);
    expect(tables(error)).toEqual([]);
    expect(textOf(error)).toContain('Could not read the automatic steps log; reload the board.');
    expect(textOf(error)).toContain('Could not read the time log; reload the board.');
    expect(textOf(error)).not.toContain('EACCES');
    expect(B.autonomyTables(null, 14)).toEqual([]);
  });

  it('the card carries the tables under its figures, also without flow figures', () => {
    const card = B.autonomyCard({}, a(), 14);
    expect(card.attrs!['aria-labelledby']).toBe('autonomy-stat-title');
    // cicd-RV108: with tables under it, the empty line speaks only for the figures.
    expect(textOf(card)).toContain('No figures measured in the window yet.');
    expect(textOf(card)).not.toContain('Nothing measured in the window yet.');
    expect(textOf(B.autonomyCard({}, null, 14))).toContain('Nothing measured in the window yet.');
    expect(tables(card)).toHaveLength(2);
    expect(source).toContain('autonomyCard(d.flow, a, d.windowDays)');
  });

  it('cicd-RV108: each table is named by its heading (aria-labelledby), and the heading has that id', () => {
    const out = B.autonomyTables(a(), 14);
    const named = find(out, (x) => x.tag === 'table').map((t) => t.attrs!['aria-labelledby']);
    expect(named).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
    const ids = find(out, (x) => x.tag === 'h5').map((h) => h.attrs!.id);
    expect(ids).toEqual(['autonomy-steps-title', 'autonomy-agreement-title']);
  });

  it('the answer time in words', () => {
    expect(B.answerTime(null)).toBe('-');
    expect(B.answerTime(12.4)).toBe('12 min');
    expect(B.answerTime(90)).toBe('1.5 h');
    expect(B.answerTime(3 * 1440)).toBe('3.0 days');
  });
});

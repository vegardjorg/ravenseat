// =============================================================
// decideLines.test.ts: the pure text helpers of `ravenseat decide` (lib/decideLines.js): the grouped table of a long
// list (OQ-GROUP), the why-now text of a question (OQ-WHYNOW) and the closing lines of a bulk answer (OQ-PARTIAL-ECHO).
// No process is started; the CLI smoke tests are in queueDecide.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const DL = require('../../../../plugin/scripts/orchestrator/lib/decideLines.js') as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js') as any;

const question = (nr: number, id: string, categoryTitle: string | null, recommendation: string | null, extra = {}) => ({
  nr,
  id,
  verb: 'decide',
  kind: 'question',
  kindName: 'Question',
  title: `Question ${id}?`,
  categoryTitle,
  recommendation,
  noRecommendation: recommendation ? null : 'none was given, so this needs your call',
  options: [],
  ...extra,
});
const proposal = (nr: number, id: string) => ({
  nr,
  id,
  verb: 'approve',
  kindName: 'Proposed',
  title: `Task ${id}`,
  options: [
    { label: 'Approve', recommended: true },
    { label: 'Decline', recommended: false },
  ],
});
const stuck = (nr: number, id: string, kindName: string) => ({
  nr,
  id,
  verb: 'unstick',
  kindName,
  title: `Task ${id}`,
  options: [{ label: 'Seen', recommended: true }],
});

describe('themeOf and recommendationOf', () => {
  it('a question goes under its category title, an uncategorized one under its kind; other cards by their verb', () => {
    expect(DL.themeOf(question(1, 'Q-1', 'Security and access', 'Yes'))).toBe('Security and access');
    expect(DL.themeOf(question(1, 'Q-1', null, 'Yes'))).toBe('Questions without a category');
    expect(DL.themeOf({ verb: 'decide', kind: 'condition', kindName: 'Condition' })).toBe('Condition');
    expect(DL.themeOf(proposal(1, 'T-1'))).toBe('Proposed tasks');
    expect(DL.themeOf({ verb: 'check', kindName: 'QA' })).toBe('Check finished work');
    expect(DL.themeOf(stuck(1, 'T-2', 'Silent'))).toBe('Stuck: Silent');
  });

  it('the recommendation as the brief head says it', () => {
    expect(DL.recommendationOf(question(1, 'Q-1', null, 'Vendor B'))).toBe('Vendor B');
    expect(DL.recommendationOf(question(1, 'Q-1', null, null))).toBe(DL.NO_RECOMMENDATION);
    expect(DL.recommendationOf(proposal(1, 'T-1'))).toBe('Approve');
    expect(DL.recommendationOf({ verb: 'check', options: [] })).toBe(DL.NO_RECOMMENDATION);
  });
});

describe('groupItems (OQ-GROUP)', () => {
  const items = [
    question(1, 'Q-1', 'Security and access', 'Yes'),
    proposal(2, 'T-5'),
    question(3, 'Q-2', 'Security and access', 'No'),
    proposal(4, 'T-6'),
    question(5, 'Q-3', null, null),
    question(6, 'Q-4', null, null),
  ];

  it('themes in the order of their first item, items in the list order', () => {
    const g = DL.groupItems(items);
    expect(g.map((x: any) => [x.theme, x.items.map((i: any) => i.nr)])).toEqual([
      ['Security and access', [1, 3]],
      ['Proposed tasks', [2, 4]],
      ['Questions without a category', [5, 6]],
    ]);
  });

  it('a theme shares one recommendation only when every item has the same one, never "none"', () => {
    const g = DL.groupItems(items);
    expect(g.map((x: any) => x.shared)).toEqual([null, 'Approve', null]);
    // One item alone never shares.
    expect(DL.groupItems([proposal(1, 'T-1')])[0].shared).toBeNull();
  });
});

describe('groupedLines (OQ-GROUP)', () => {
  const items = [
    question(1, 'Q-1', 'Security and access', 'Yes'),
    proposal(2, 'T-5'),
    question(3, 'Q-2', 'Security and access', 'No'),
    proposal(4, 'T-6'),
    stuck(5, 'T-7', 'Silent'),
    proposal(6, 'T-8'),
    question(7, 'Q-3', null, null),
  ];

  it('a heading with its count per theme, then a table Nr | Id | What | Recommendation with the list numbers', () => {
    const out = DL.groupedLines(items);
    const head = out.indexOf('Security and access (2)');
    expect(head).toBeGreaterThan(-1);
    expect(out[head + 1]).toMatch(/^ {2}Nr \| Id +\| What +\| Recommendation$/);
    expect(out[head + 2]).toMatch(/^ {2}1 +\| Q-1 +\| Question Q-1\? +\| Yes$/);
    expect(out[head + 3]).toMatch(/^ {2}3 +\| Q-2 +\| Question Q-2\? +\| No$/);
    expect(out).toContain('Stuck: Silent (1)');
    expect(out).toContain('Questions without a category (1)');
    expect(out.join('\n')).toContain(DL.NO_RECOMMENDATION);
  });

  it('items of one kind with the same recommendation share it: said once above the table', () => {
    const out = DL.groupedLines(items);
    const head = out.indexOf('Proposed tasks (3)');
    expect(out[head + 1]).toBe('  Recommendation for all 3: Approve');
    const rows = out.slice(head + 3, head + 6);
    expect(rows.map((l: string) => l.split('|')[0].trim())).toEqual(['2', '4', '6']);
    for (const r of rows) expect(r.endsWith(DL.SHARED)).toBe(true);
  });

  it("a delivery's door and blast radius (MS-1) and a disagreeing reviewer stay visible right under its row", () => {
    const danger = { badge: 'One-way door', text: 'Blast radius: data (the track says)', disagree: ['Reviewer: two-way, local'] };
    const withDanger = [...items.slice(0, 6), { ...proposal(7, 'T-9'), danger }];
    const out = DL.groupedLines(withDanger);
    const row = out.findIndex((l: string) => /^ {2}7 +\| T-9 /.test(l));
    expect(row).toBeGreaterThan(-1);
    expect(out[row + 1]).toBe('       One-way door. Blast radius: data (the track says)');
    expect(out[row + 2]).toBe('       Reviewer: two-way, local');
    // Without a badge only the text; a narrow width cuts the line.
    const plain = DL.groupedLines([{ ...proposal(1, 'T-1'), danger: { text: 'Blast radius: module', disagree: [] } }]);
    expect(plain).toContain('       Blast radius: module');
    const narrow = DL.groupedLines([{ ...proposal(1, 'T-1'), danger: { badge: 'One-way door', text: 'z'.repeat(200), disagree: [] } }], { width: 60 });
    expect(narrow.find((l: string) => l.includes('One-way door')).length).toBeLessThanOrEqual(60);
  });

  it('a question whose answer adds files says which, whole, right under its row (DECIDE-GRANT-1)', () => {
    const file = `src/${'deep/'.repeat(20)}hooks.js`;
    const grant = {
      text: 'Which client?',
      recommendation: 'Add hooks.js',
      choices: ['Add hooks.js', 'Leave it'],
      if_yes: `Run: ravenseat edit T-9 --add-files ${file} --by owner.`,
    };
    const out = DL.groupedLines(items, { width: 80, questionOf: (id: string) => (id === 'Q-1' ? grant : { text: 'Other?' }) });
    const row = out.findIndex((l: string) => /^ {2}1 +\| Q-1 /.test(l));
    expect(out[row + 1]).toContain(`File grant: ${file} to T-9`);
    expect(out.filter((l: string) => l.includes('File grant:'))).toHaveLength(1);
  });

  it('the columns line up over all tables; a narrow width cuts What and Recommendation, never Nr or Id', () => {
    const out = DL.groupedLines(items);
    const bars = out.filter((l: string) => l.startsWith('  ') && l.includes(' | ')).map((l: string) => l.indexOf(' | '));
    expect(new Set(bars).size).toBe(1);
    const long = [question(1, 'Q-LONG-1', 'Big design choices', 'x'.repeat(200), { title: 'y'.repeat(200) })];
    const narrow = DL.groupedLines(long, { width: 80 });
    const row = narrow.find((l: string) => l.includes('Q-LONG-1'));
    expect(row.length).toBeLessThanOrEqual(80);
    expect(row).toContain('…');
    // Without a width (not a terminal) nothing is cut.
    expect(DL.groupedLines(long).find((l: string) => l.includes('Q-LONG-1'))).toContain('y'.repeat(200));
  });
});

describe('answerEchoLines (OQ-PARTIAL-ECHO)', () => {
  const items = [question(1, 'Q-1', null, 'Vendor B'), proposal(2, 'T-5'), question(3, 'Q-2', null, null)];

  it('Applied: the ids done; Still open: the rest, each with its recommendation', () => {
    expect(DL.answerEchoLines(items, ['Q-1'])).toEqual(['Applied: Q-1', `Still open: T-5 (Approve), Q-2 (${DL.NO_RECOMMENDATION})`]);
  });

  it('says none on either side', () => {
    expect(DL.answerEchoLines(items, [])[0]).toBe('Applied: none');
    expect(DL.answerEchoLines(items, ['Q-1', 'T-5', 'Q-2'])[1]).toBe('Still open: none');
  });
});

describe('why_now on an owner question (OQ-WHYNOW)', () => {
  it('whyNowOf: the trimmed text, or null for an old post or blanks', () => {
    expect(DL.whyNowOf({ why_now: '  T-1 waits on it today  ' })).toBe('T-1 waits on it today');
    expect(DL.whyNowOf({})).toBeNull();
    expect(DL.whyNowOf({ why_now: '   ' })).toBeNull();
    expect(DL.whyNowOf(null)).toBeNull();
  });

  it('setQuestion keeps why_now, refuses one that is too long, and works without it', () => {
    const queue: any = { tasks: [] };
    expect(Q.setQuestion(queue, { 'Q-1': { text: 'Which vendor?', why_now: ' The trial ends Friday. ' } }).error).toEqual([]);
    expect(queue.question['Q-1'].why_now).toBe('The trial ends Friday.');
    expect(Q.questionOverview(queue).find((r: any) => r.sp === 'Q-1').why_now).toBe('The trial ends Friday.');
    const r = Q.setQuestion(queue, { 'Q-2': { text: 'Too long?', why_now: 'x'.repeat(301) } });
    expect(r.error.join(' ')).toContain('why_now must be at most 300 characters');
    expect(Q.setQuestion(queue, { 'Q-3': { text: 'Old shape' } }).error).toEqual([]);
    expect(queue.question['Q-3'].why_now).toBeUndefined();
    expect(Q.questionOverview(queue).find((r2: any) => r2.sp === 'Q-3').why_now).toBeNull();
  });

  it('an update without why_now keeps it; null clears it', () => {
    const queue: any = { tasks: [] };
    Q.setQuestion(queue, { 'Q-1': { text: 'Which vendor?', why_now: 'Now.' } });
    Q.setQuestion(queue, { 'Q-1': { recommendation: 'B' } });
    expect(queue.question['Q-1'].why_now).toBe('Now.');
    Q.setQuestion(queue, { 'Q-1': { why_now: null } });
    expect(queue.question['Q-1'].why_now).toBeUndefined();
  });
});

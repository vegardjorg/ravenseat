// =============================================================
// taskDiscussion.test.ts: the discussion about one task in lib/taskDiscussion.js, and the panel's fold of it
// (queue-board/board/panel.js discussionSection).
//
// Covers: one list in time order with each outcome and its reason; a plan review stored twice shows once; open and
// reopened items; tasks that lack fields; a finding log that cannot be read; control characters; long texts; and that the
// fold sets text and never HTML. The CLI and /api/task are in __tests__/historyFlow.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TD = require('../../../../plugin/scripts/orchestrator/lib/taskDiscussion.js') as any;
const BOARD = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board');

const at = (h: number) => `2026-12-20T${String(h).padStart(2, '0')}:00:00.000Z`;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const SHA = 'a5058c8e6327e4ca8022a5be70e0583722f2b3a8';

const item = (own: object = {}) => ({
  key: 'reviewer#1:M1', code: 'M1', severity: 'M', file: 'src/a.js', line: 4, text: 'The error is lost', status: 'open',
  disposition: null, reviewer: 'reviewer', round: 1, added: at(5), ...own,
});
const fixedItem = item({ status: 'closed', disposition: { kind: 'fixed', ref: SHA }, closed: at(8), by: 'ravenseat' });
const rejectedItem = item({
  key: 'reviewer-security#1:L1', severity: 'L', text: 'No limit on the size', reviewer: 'reviewer-security', client: 'codex',
  status: 'closed', disposition: { kind: 'rejected', ref: 'false-positive', note: 'The caller caps it at 1 MB.' }, closed: at(9),
});

/** A stored task with one of everything, and the queue it is in. */
function life() {
  const task = {
    id: 'EX-1', title: 'Task EX-1', status: 'done', mission: 'Do the thing.', description: 'Keep the error', added_at: at(1), added_by: 'owner',
    triage_log: [{ verdict: 'ready', at: at(2), note: 'Not done on main' }],
    plan_review: { result: 'notes', at: at(3), note: 'src/a.js:4 has a second caller' },
    bonus: [
      { time: at(3), text: 'PLAN REVIEW notes (2026-12-20): src/a.js:4 has a second caller (a read-only review before the start)' },
      { time: at(4), text: 'Also cover the empty file' },
    ],
    review_items: [fixedItem, rejectedItem],
    waiting_on: ['Q-7'],
    resumed: [{ round: 1, reason: 'fix', cause: 'review-M', severity: { H: 0, M: 1, L: 1 }, from: ['reviewer'], time: at(7) }],
  };
  const queue = {
    tasks: [task],
    question: { 'Q-7': { text: 'Keep the old name?', track: 'EX-1', added_at: at(5) }, 'Q-8': { text: 'Another task', added_at: at(5) } },
    resolved: ['Q-7'],
    resolutions: { 'Q-7': { time: at(6), answer: 'Yes, keep it', by: 'owner' } },
  };
  return { task, queue };
}
const of = (task: object, more: object = {}) => TD.taskDiscussion({ task, ...more }).entries as any[];
const all = (e: any) => [e.who, e.kind, e.text, e.outcome].filter(Boolean).join(' | ');

describe('taskDiscussion', () => {
  it('gives the plan, the reviews, the answers and the fix round in time order, with the reason of a rejection', () => {
    const entries = of(life().task, { queue: life().queue });
    expect(entries.map((e) => e.kind)).toEqual([
      'plan', 'triage', 'plan-review', 'addition', 'finding', 'finding', 'question', 'answer', 'fix-round',
    ]);
    expect(entries.map((e) => e.time)).toEqual([at(1), at(2), at(3), at(4), at(5), at(5), at(5), at(6), at(7)]);
    expect(entries[0]).toEqual({ time: at(1), who: 'you', kind: 'plan', text: 'Keep the error', outcome: null });
    expect(entries[4]).toMatchObject({ who: 'reviewer', text: 'M src/a.js:4: The error is lost', outcome: 'fixed in a5058c8 on 2026-12-20 by ravenseat' });
    expect(entries[5]).toMatchObject({ who: 'reviewer-security (codex)', outcome: 'rejected as false-positive on 2026-12-20: The caller caps it at 1 MB.' });
    expect(entries[6]).toMatchObject({ who: 'EX-1', text: 'Q-7: Keep the old name?', outcome: 'answered' });
    expect(entries[7]).toMatchObject({ who: 'you', text: 'Q-7: Yes, keep it' });
    expect(entries[8]).toMatchObject({ who: 'reviewer', text: 'Fix round 1, cause review-M (H 0, M 1, L 1)' });
  });

  it('shows a plan review that is stored in plan_review and in bonus once, and an earlier one that only bonus has', () => {
    const { task } = life();
    expect(of(task).filter((e) => all(e).includes('second caller'))).toHaveLength(1);
    const older = { time: at(2), text: 'PLAN REVIEW ask (2026-12-20): which caller?' };
    expect(of({ ...task, bonus: [older, ...task.bonus] }).filter((e) => /which caller|second caller/.test(e.text))).toHaveLength(2);
  });

  it('shows a triage note that is stored in triage_log and in bonus once', () => {
    const task = { id: 'A', triage_log: [{ verdict: 'adjust', at: at(2), note: 'Use b.js' }], bonus: [{ time: at(2), text: 'TRIAGE adjust (2026-12-20): Use b.js' }] };
    expect(of(task).map(all)).toEqual(['triage helper | triage | Use b.js | adjust']);
  });

  it('shows an answer that is repeated in bonus once, and keeps an earlier answer that was replaced', () => {
    const { task, queue } = life();
    const said = (answer: string) => ({ time: at(6), text: `OWNER_ANSWER Q-7 (2026-12-20): ${answer}` });
    const texts = of({ ...task, bonus: [said('No'), said('Yes, keep it')] }, { queue }).map((e) => e.text);
    expect(texts.filter((x) => x.includes('Yes, keep it'))).toEqual(['Q-7: Yes, keep it']);
    expect(texts).toContain('OWNER_ANSWER Q-7 (2026-12-20): No');
  });

  it('marks an open item open, and shows the close and the reopening of one that was opened again', () => {
    const again = item({ reopened: [{ key: 'reviewer#2:M1', round: 2, at: at(10), was: { kind: 'fixed', ref: SHA }, closed: at(8) }] });
    const entries = of({ id: 'A', review_items: [again] });
    expect(entries.map((e) => [e.time, e.kind, e.outcome])).toEqual([
      [at(5), 'finding', 'open'],
      [at(8), 'closed', 'fixed in a5058c8'],
      [at(10), 'reopened', null],
    ]);
    expect(entries[2].text).toBe('reviewer#1:M1 opened again: review round 2 found it once more');
  });

  it('says where a finding was moved', () => {
    const moved = (kind: string) => of({ id: 'A', review_items: [item({ status: 'closed', disposition: { kind, ref: 'B-2', note: 'Can wait' } })] })[0].outcome;
    expect(moved('task')).toBe('moved to task B-2: Can wait');
    expect(moved('batch')).toBe('moved to batch task B-2: Can wait');
  });

  it('gives an archived task, a task with only a mission and odd fields what they have, and no error', () => {
    const { task, queue } = life();
    const archived = { ...task, archived_at: at(20), archived: true };
    expect(of(archived, { queue: { ...queue, tasks: [] } })).toEqual(of(task, { queue }));
    expect(of({ id: 'OLD', mission: 'Only a mission.', added_at: at(1) }).map(all)).toEqual(['plan | Only a mission.']);
    expect(of({ id: 'OLD', mission: 'Only a mission.' })).toEqual([{ time: null, who: null, kind: 'plan', text: 'Only a mission.', outcome: null }]);
    expect(of({ id: 'BARE' })).toEqual([]);
    expect(TD.taskDiscussion({ task: null })).toEqual({ id: null, entries: [] });
    expect(TD.taskDiscussion()).toEqual({ id: null, entries: [] });
    const odd = { id: 'ODD', triage_log: 'x', plan_review: 3, bonus: [null, 'text'], review_items: [null, 4], resumed: {}, xreview: { imports: [null] }, waiting_on: 'Q' };
    expect(of(odd, { queue: { question: [], resolutions: null }, readFindings: () => [] })).toEqual([]);
  });

  it('an outside review shows its findings with the verdict, and says so when the finding log cannot be read', () => {
    const task = { id: 'A', mission: 'M', added_at: at(1), xreview: { imports: [{ time: at(4), sha: SHA, ids: ['F-1', 'F-2'] }] } };
    const row = (id: string, own: object = {}) => ({ id, severity: 'M', caught_by: 'review:external:gemini', where: { files: ['b.js'], line: 2 }, excerpt: `Text ${id}`, time: at(15), ...own });
    expect(of(task, { readFindings: () => [row('F-1', { verdict: 'accepted' }), row('F-2')] }).slice(1)).toEqual([
      { time: at(4), who: 'gemini', kind: 'outside-review', text: '2 findings (H 0, M 2, L 0)', outcome: null },
      { time: at(4), who: 'gemini', kind: 'finding', text: 'F-1 M b.js:2: Text F-1', outcome: 'accepted' },
      { time: at(4), who: 'gemini', kind: 'finding', text: 'F-2 M b.js:2: Text F-2', outcome: 'no verdict yet' },
    ]);
    const broken = of(task, { readFindings: () => { throw new Error('EACCES'); } });
    expect(broken.map(all)).toEqual(['plan | M', 'outside-review | 2 findings | the finding log could not be read']);
    // A task without an outside review never opens the log.
    expect(of({ id: 'A', mission: 'M' }, { readFindings: () => { throw new Error('read'); } })).toHaveLength(1);
  });

  it('takes control characters out of every text, in the entries and in the terminal lines', () => {
    const c = (n: number) => String.fromCharCode(n);
    const bad = `red${c(27)}[31m${c(7)}${c(0x9b)}2J${c(0x202e)}\nnext`;
    const task = { id: 'A', mission: bad, added_by: bad, review_items: [item({ text: bad, reviewer: bad, status: 'closed', disposition: { kind: 'rejected', ref: 'wont-fix', note: bad } })] };
    const d = TD.taskDiscussion({ task });
    const shown = [...d.entries.map(all), ...TD.discussionLines(d, { now: NOW })].join('');
    // eslint-disable-next-line no-control-regex
    expect(shown).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(shown).toContain('next');
  });

  it('the terminal cuts a long text to 300 characters and names --json; the entry keeps all of it', () => {
    const long = 'word '.repeat(200).trim();
    const d = TD.taskDiscussion({ task: { id: 'A', review_items: [item({ text: long })] } });
    expect(d.entries[0].text).toContain(long);
    const lines = TD.discussionLines(d, { now: NOW });
    expect(Math.max(...lines.map((l: string) => l.length))).toBeLessThan(340);
    expect(lines.at(-1)).toContain('--json');
    expect(TD.discussionLines(TD.taskDiscussion({ task: life().task }), { now: NOW }).join('\n')).toContain('rejected as false-positive');
    expect(TD.discussionLines({ id: 'A', entries: [] })).toEqual(['Discussion of A: nothing recorded yet.']);
  });
});

describe('the Discussion fold in the task panel', () => {
  class Node {
    kids: (Node | string)[] = [];
    attr: Record<string, any> = {};
    open = false;
    constructor(public tag: string) {}
    addEventListener() {}
    find(tag: string): Node[] {
      return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [...(k.tag === tag ? [k] : []), ...k.find(tag)]));
    }
    get textContent(): string {
      return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join('');
    }
  }
  const el = (tag: string, attr: Record<string, any> | null, ...children: any[]) => {
    const n = new Node(tag);
    n.attr = attr ?? {};
    if (attr?.text != null) n.kids.push(String(attr.text));
    for (const k of children.flat(Infinity)) if (k != null && k !== false) n.kids.push(k instanceof Node ? k : String(k));
    return n;
  };
  const panel = fs.readFileSync(path.join(BOARD, 'panel.js'), 'utf8').replace(/\r\n/g, '\n');
  const fn = (name: string) => {
    const start = panel.indexOf(`function ${name}(`);
    return start < 0 ? '' : panel.slice(start, panel.indexOf('\n}\n', start) + 3);
  };
  const draw = (d: unknown): Node =>
    new Function(
      'el', 'localTime', 'store',
      `const DISCUSSION_CUT = 300, PANEL_DISCUSSION_STORAGE = ''; let panelDiscussionOpen = true;
      ${fn('discussionText')}${fn('discussionSection')} return discussionSection;`,
    )(el, (x: string) => x, { setItem() {} })(d);

  it('a finished task with a rejected finding shows the reason, as text and never as HTML', () => {
    const html = '<img src=x onerror=alert(1)>';
    const box = draw({ discussion: TD.taskDiscussion({ task: { ...life().task, review_items: [{ ...rejectedItem, text: html }] } }) });
    expect(box.textContent).toContain('rejected as false-positive on 2026-12-20: The caller caps it at 1 MB.');
    expect(box.textContent).toContain(html);
    expect(box.find('img')).toEqual([]);
    expect(fn('discussionSection') + fn('discussionText')).not.toMatch(/innerHTML|insertAdjacentHTML|markdown\(/);
    expect(box.find('ol')[0].attr.class).toBe('history-list');
  });

  it('cuts a long text with all of it in the title, and says when there is nothing or it could not be read', () => {
    const long = 'x'.repeat(500);
    const cut = draw({ discussion: { entries: [{ time: null, who: null, kind: 'plan', text: long, outcome: null }] } });
    const node = cut.find('div').find((n) => n.attr.title);
    expect(node?.attr.title).toBe(long);
    expect(node?.textContent).toHaveLength(300);
    expect(draw({ discussion: { entries: [] } }).textContent).toContain('Nothing recorded yet.');
    expect(draw({ discussion: null }).textContent).toContain('could not be read');
    expect(draw({ error: 'no answer' }).textContent).toContain('no answer');
    expect(draw(null).textContent).toContain('Fetching');
  });

  it('stands above History', () => {
    expect(panel).toMatch(/\n {4}discussionSection\(d\),\n {4}history,/);
  });
});

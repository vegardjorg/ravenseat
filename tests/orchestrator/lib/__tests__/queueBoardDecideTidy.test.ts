// =============================================================
// queueBoardDecideTidy.test.ts (BOARD-DECIDE-TIDY-1): an answer counts as logged when it is given.
//   - queue-board/data/state.mjs earlierDecisionsOf: the answered questions for "Earlier decisions", newest first, with
//     the owner's line; an old queue with logged: false rows reads like any other.
//   - board/decide.js strongSortIds: only a confident proposal for a task without a project is accepted by itself.
//   - cli/decide.mjs prints no "Not in the decision log yet" line; `resolutions --unlogged` and --mark-logged stay.
//   - board/decide.js earlierBody: the rows' hover text and fallbacks, and the Previous and Next buttons.
// The room itself (closed section, pages, search, the auto-accept POST) runs in queueBoardDecideRefresh.test.ts.
// =============================================================
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const decideBoard = readFileSync(join(ORCH, 'queue-board', 'board', 'decide.js'), 'utf8');
const decideCli = readFileSync(join(ORCH, 'cli', 'decide.mjs'), 'utf8');
const ownerCli = readFileSync(join(ORCH, 'cli', 'owner.mjs'), 'utf8');
const fnOf = (src: string, name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0];

// eslint-disable-next-line no-new-func
const strongSortIds = new Function(`${fnOf(decideBoard, 'strongSortIds')}\nreturn strongSortIds;`)() as (
  rows: unknown,
  can?: (id: string) => boolean,
) => string[];

describe('earlierDecisionsOf', () => {
  it('newest first, answered only, question text in one line, the owner line kept', async () => {
    const { earlierDecisionsOf } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs');
    const queue = {
      question: { 'Q-1': { text: 'Which\n  vendor?' }, 'Q-2': { text: 'Ship it?' } },
      resolutions: {
        'Q-1': { time: '2026-12-01T10:00:00Z', answer: 'B', by: 'owner', owner_said: 'ja, B', logged: true },
        'Q-2': { time: '2026-12-03T10:00:00Z', answer: 'yes', by: 'owner', logged: false },
        'Q-3': { time: '2026-12-04T10:00:00Z', answer: null, by: 'owner' },
        'Q-4': { time: '2026-12-02T10:00:00Z', answer: 'later' },
      },
    };
    const rows = earlierDecisionsOf(queue);
    expect(rows.map((r: any) => r.id)).toEqual(['Q-2', 'Q-4', 'Q-1']);
    expect(rows[2]).toEqual({ id: 'Q-1', at: '2026-12-01T10:00:00Z', question: 'Which vendor?', answer: 'B', by: 'owner', said: 'ja, B' });
    // An old queue's logged: false row is an earlier decision like any other; an archived question has no text.
    expect(rows[0].answer).toBe('yes');
    expect(rows[1].question).toBeNull();
    expect(earlierDecisionsOf({})).toEqual([]);
    expect(earlierDecisionsOf(queue, { max: 1 })).toHaveLength(1);
  });

  it('answers of the same time come in the order of their ids, whatever order the queue has them in', async () => {
    const { earlierDecisionsOf } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs');
    const time = '2026-12-01T10:00:00Z';
    const resolutions = { 'Q-3': { time, answer: 'c' }, 'Q-1': { time, answer: 'a' }, 'Q-2': { time, answer: 'b' } };
    expect(earlierDecisionsOf({ resolutions }).map((r: any) => r.id)).toEqual(['Q-1', 'Q-2', 'Q-3']);
  });

  it('the state sends it to the board', () => {
    const state = readFileSync(join(ORCH, 'queue-board', 'data', 'state.mjs'), 'utf8');
    expect(state).toContain('data.earlierDecisions = earlierDecisionsOf(queue);');
  });
});

describe('strongSortIds: what the board accepts by itself', () => {
  const rows = [
    { id: 'A', type: 'move', proposed: 'web' },
    { id: 'B', type: 'disagree', proposed: 'api' },
    { id: 'C', type: 'sort', proposed: 'web' },
    { id: 'D', type: 'sort', proposed: null },
    { id: 'E', type: 'move', proposed: null },
    { id: 'F', type: 'move', proposed: 'web' },
  ];
  it('only a confident proposal for a task without a project; a conflict or a weak one stays for the owner', () => {
    expect(strongSortIds(rows)).toEqual(['A', 'F']);
  });
  it('a row the board cannot change (or already tried) is left alone', () => {
    expect(strongSortIds(rows, (id) => id !== 'A')).toEqual(['F']);
    expect(strongSortIds(null)).toEqual([]);
  });
});

// One page of "Earlier decisions" with core.js's own el() in jsdom; the room around it is in queueBoardDecideRefresh.test.ts.
describe('earlierBody: the rows and the pager', () => {
  const read = (f: string) => readFileSync(join(ORCH, 'queue-board', 'board', f), 'utf8');
  type Row = { id: string; at: string | null; question: string | null; answer: string | null; by: string | null; said: string | null };
  // eslint-disable-next-line no-new-func
  const earlierBody = new Function(
    'document',
    [
      fnOf(read('core.js'), 'el'),
      fnOf(read('statistics.js'), 'guardPageOf'),
      fnOf(decideBoard, 'earlierMatch'),
      /\r?\nconst earlierDate = .*/.exec(decideBoard)![0],
      fnOf(decideBoard, 'earlierBody'),
      'return earlierBody;',
    ].join('\n'),
  )(document) as (rows: Row[], query: string, page: number, go: (p: number) => void) => { page: number; nodes: HTMLElement[] };
  const row = (over: Partial<Row> = {}): Row => ({ id: 'Q-1', at: '2026-12-01T10:00:00Z', question: 'Which vendor?', answer: 'B', by: 'owner', said: null, ...over });
  const draw = (rows: Row[], page = 1, go: (p: number) => void = () => {}) => {
    const box = document.createElement('div');
    box.append(...earlierBody(rows, '', page, go).nodes);
    return box;
  };

  it('the hover text is the owner line, else who answered, else nothing', () => {
    const title = (over: Partial<Row>) => draw([row(over)]).querySelector('li')!.getAttribute('title');
    expect(title({ said: 'yes, B' })).toBe('Owner: yes, B');
    expect(title({})).toBe('By owner');
    expect(title({ by: null })).toBeNull();
  });

  it('an archived question and a row without a date say so', () => {
    const words = [...draw([row({ question: null, at: null })]).querySelectorAll('li span')].map((x) => x.textContent);
    expect(words).toEqual(['?', 'Q-1', '(question archived)', 'Answer: B']);
  });

  it('Previous is off on the first page and turns one page back on the second; one page has no pager', () => {
    const rows = Array.from({ length: 11 }, (_, i) => row({ id: `Q-${i}` }));
    const turned: number[] = [];
    const button = (box: HTMLElement, name: string) => box.querySelector<HTMLButtonElement>(`[data-focus="earlier-${name}"]`)!;
    const first = draw(rows);
    expect([button(first, 'prev').disabled, button(first, 'next').disabled]).toEqual([true, false]);
    const second = draw(rows, 2, (p) => turned.push(p));
    expect([button(second, 'prev').disabled, button(second, 'next').disabled]).toEqual([false, true]);
    button(second, 'prev').click();
    expect(turned).toEqual([1]);
    expect(button(draw(rows.slice(0, 10)), 'prev')).toBeNull();
  });
});

describe('the CLI: no "Not in the decision log yet" for the owner', () => {
  it('decide prints no such line; resolutions --unlogged and --mark-logged still work for old scripts', () => {
    expect(decideCli).not.toContain('Not in the decision log yet');
    expect(ownerCli).toContain("a.includes('--mark-logged')");
    expect(ownerCli).toContain("a.includes('--unlogged')");
  });
});

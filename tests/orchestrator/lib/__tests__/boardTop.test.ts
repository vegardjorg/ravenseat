/**
 * @vitest-environment jsdom
 */
/* e2e-ok: mounts the whole board in jsdom, since a press on a number or a filter goes through several of its scripts (the redraw, the focus, the cards shown) */
// =============================================================
// boardTop.test.ts (BOARD-TOP-1): the top of the Queue view, with the whole board mounted in jsdom.
//   - work on hold is counted by itself in a neutral tile, never in the red Blocked number, and each number leads to
//     exactly the cards it counts
//   - "Without project (N)" is one more quick filter: it filters the cards and opens the list with the proposals
//   - every control the top had is still there, and the search in the board says "Filter cards"
// =============================================================
import { beforeAll, beforeEach, describe, it, expect } from 'vitest';
import { mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const iso = new Date(Date.now() - 86_400_000).toISOString();
const task = (id: string, own: object = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d${id}`,
  class: 'K',
  value: 5,
  content_min: 30,
  status: 'waiting',
  depends_on: [],
  waiting_on: [],
  owned_files: [`file/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  mission: `scripts/.queue/mission/${id}.md`,
  added_by: 'test',
  added_at: iso,
  ...own,
});
const parked = { parked: { reason: 'later', by: 'owner' } };

type SortRow = { id: string; title: string; type: string; now: string; proposed: string | null };
const uncertain = (id: string): SortRow => ({ id, title: `Task ${id}`, type: 'sort', now: 'without-project', proposed: null });

let state: { version: string; data: any };
let round = 0;
/** A new state for the next fetch. The Sort rows are set directly, so the test does not depend on the classifier. */
function setState(tasks: object[], sort: SortRow[] = []) {
  const data = B.board({
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks,
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  });
  round += 1;
  state = {
    version: `v${round}`,
    data: { ...data, inbox: { ...data.inbox, sort }, gitError: null, logo: false, features: KK.features(KK.STANDARD) },
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const click = async (selector: string) => {
  const node = q(selector);
  expect(node, selector).not.toBeNull();
  node!.click();
  await flush();
};
const show = async (tasks: object[], sort: SortRow[] = []) => {
  setState(tasks, sort);
  window.dispatchEvent(new Event('focus'));
  await flush();
};
const number = (key: string) => q(`[data-overview="${key}"] .overview-number`)?.textContent ?? null;
const cards = () =>
  [...document.querySelectorAll<HTMLElement>('#board .summary[data-id]')]
    .filter((c) => !c.hidden)
    .map((c) => c.dataset.id)
    .sort();
const CHIP = '#quick-filters [data-quick="noProject"]';

beforeAll(async () => {
  resetBoardWindow();
  setState([task('EX-1')]);
  mountBoard({
    scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/boardSearch.js', 'board/'],
    before() {
      (window as any).fetch = async (filePath: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          filePath.startsWith('/api/state')
            ? filePath.includes(`version=${state.version}`)
              ? { version: state.version, unchanged: true }
              : state
            : { ok: false, message: 'not in this test' },
      });
    },
  });
  await flush();
}, 60_000);

beforeEach(async () => {
  await show([task('EX-1')]);
  if (q('#quick-filters .quick-clear')) await click('#quick-filters .quick-clear');
});

describe('On hold is counted by itself', () => {
  const tasks = [
    task('EX-1'), // ready
    task('EX-2', { depends_on: ['EX-1'] }), // stuck without a choice
    task('EX-3', parked),
    task('EX-4', { ...parked, depends_on: ['EX-1'] }), // on hold and waiting for another task
    task('EX-5', { hold: { reason: 'not before the launch', from: iso } }), // the owner's hold
  ];

  it('work on hold is never in the red Blocked number, and On hold is neutral', async () => {
    await show(tasks);
    expect(number('blocked')).toBe('1');
    expect(number('onHold')).toBe('3');
    expect(q('[data-overview="blocked"]')!.classList.contains('attention')).toBe(true);
    expect(q('[data-overview="onHold"]')!.classList.contains('attention')).toBe(false);
  });

  it('a task both on hold and waiting for another task is counted once, as on hold', async () => {
    await show([task('EX-1'), task('EX-4', { ...parked, depends_on: ['EX-1'] })]);
    expect(number('blocked')).toBe('0');
    expect(number('onHold')).toBe('1');
    expect(q('[data-overview="blocked"]')!.classList.contains('attention')).toBe(false);
  });

  it('nothing on hold: no On hold count', async () => {
    await show([task('EX-1'), task('EX-2', { depends_on: ['EX-1'] })]);
    expect(number('blocked')).toBe('1');
    expect(q('[data-overview="onHold"]')).toBeNull();
  });

  it('a press shows exactly the cards the number counts, as a pressed filter that can be taken off', async () => {
    await show(tasks);
    await click('[data-overview="blocked"]');
    expect(cards()).toEqual(['EX-2']);
    await click('[data-overview="onHold"]');
    expect(cards()).toEqual(['EX-3', 'EX-4', 'EX-5']);
    const pill = q('#quick-filters [data-quick="onHold"]')!;
    expect(pill.getAttribute('aria-pressed')).toBe('true');
    pill.focus();
    await click('#quick-filters [data-quick="onHold"]');
    expect(cards()).toEqual(['EX-1', 'EX-2', 'EX-3', 'EX-4', 'EX-5']);
    expect(q('#quick-filters [data-quick="onHold"]')).toBeNull();
    expect(document.activeElement).toBe(q('#quick-filters [data-quick]')); // the pill is gone, the focus is not lost
  });
});

describe('Without project is a quick filter beside the others', () => {
  const tasks = [task('EX-1'), task('EX-2'), task('EX-3')];

  it('it stands right after the other quick filters, with their look and its count', async () => {
    await show(tasks, [uncertain('EX-2'), uncertain('EX-3')]);
    const filters = [...document.querySelectorAll<HTMLElement>('#quick-filters .quick-filter')];
    expect(filters.map((f) => f.textContent)).toEqual(['Changed 24 h', 'Older than usual', 'Red gate', 'Without project (2)']);
    expect(q(CHIP)!.className).toBe(filters[0].className);
  });

  it('a press shows only its cards and opens the proposals; Clear all and a second press take it off', async () => {
    await show(tasks, [uncertain('EX-2'), uncertain('EX-3')]);
    expect(cards()).toEqual(['EX-1', 'EX-2', 'EX-3']);
    await click(CHIP);
    expect(cards()).toEqual(['EX-2', 'EX-3']);
    expect(q(CHIP)!.classList.contains('active')).toBe(true);
    expect((q('.decide-sort') as HTMLDetailsElement).open).toBe(true);
    expect(document.querySelectorAll('.decide-sort-row')).toHaveLength(2);
    await click('#quick-filters .quick-clear');
    expect(cards()).toEqual(['EX-1', 'EX-2', 'EX-3']);
    expect((q('.decide-sort') as HTMLDetailsElement).open).toBe(false);
    await click(CHIP);
    await click(CHIP);
    expect(cards()).toEqual(['EX-1', 'EX-2', 'EX-3']);
  });

  it('a tick in the open list keeps the scroll and the focus', async () => {
    await show(tasks, [{ ...uncertain('EX-2'), proposed: 'ex' }, { ...uncertain('EX-3'), proposed: 'ex' }]);
    await click(CHIP);
    const list = () => q('.decide-sort > .decide-list')!;
    list().scrollTop = 40;
    (q('[data-focus="sort:EX-3"]') as HTMLInputElement).focus();
    await click('[data-focus="sort:EX-3"]');
    expect((q('[data-focus="sort:EX-3"]') as HTMLInputElement).checked).toBe(true);
    expect(document.activeElement).toBe(q('[data-focus="sort:EX-3"]'));
    expect(list().scrollTop).toBe(40);
  });

  it('it combines with another quick filter', async () => {
    const old = new Date(Date.now() - 9 * 86_400_000).toISOString();
    await show([task('EX-1'), task('EX-2', { added_at: old }), task('EX-3')], [uncertain('EX-2'), uncertain('EX-3')]);
    state.data.columns.queue.forEach((k: any) => (k.changed_at = k.id === 'EX-2' ? old : new Date().toISOString()));
    await click('#quick-filters [data-quick="changed24"]');
    await click(CHIP);
    expect(cards()).toEqual(['EX-3']);
  });

  it('no tasks without a project: no such filter, also when it was on as the last one got its project', async () => {
    await show(tasks);
    expect(q(CHIP)).toBeNull();
    await show(tasks, [uncertain('EX-2')]);
    await click(CHIP);
    expect(cards()).toEqual(['EX-2']);
    await show(tasks);
    expect(q(CHIP)).toBeNull();
    expect(cards()).toEqual(['EX-1', 'EX-2', 'EX-3']);
    expect(q('#quick-filters .quick-clear')).toBeNull();
    expect(JSON.parse(localStorage.getItem('queue-board-quick') ?? '[]')).toEqual([]);
  });
});

describe('the controls in the top', () => {
  it('every control that was in the top is still there', async () => {
    await show([task('EX-1'), task('EX-2')], [{ ...uncertain('EX-2'), proposed: 'ex' }]);
    const rooms = ['room-plans', 'room-queue', 'show-decisions', 'show-checks', 'palette-open', 'settings'];
    const tabs = ['show-flat', 'show-lanes', 'show-plan', 'show-graph', 'show-timeline', 'show-cloud', 'show-statistics'];
    for (const id of [...rooms, ...tabs, 'search', 'filter-button', 'grouping']) expect(q(`header.top #${id}`), id).not.toBeNull();
    for (const key of ['running', 'waiting', 'done7', 'blocked']) expect(q(`[data-overview="${key}"]`), key).not.toBeNull();
    for (const id of ['changed24', 'aging', 'gateRed']) expect(q(`#quick-filters [data-quick="${id}"]`), id).not.toBeNull();
    // The list behind "Without project" keeps its own buttons.
    await click(CHIP);
    expect([...document.querySelectorAll('.decide-sort button')].map((b) => b.textContent)).toEqual([
      'EX-2',
      'Accept proposal',
      'Select all with proposal',
      'Accept all proposals for selected (0)',
    ]);
  });

  it('the search in the board says Filter cards, the other one Search / Go to', () => {
    const search = q('#search') as HTMLInputElement;
    expect(search.placeholder).toBe('Filter cards');
    expect(search.getAttribute('aria-label')).toBe('Filter cards');
    expect(search.title).toContain('id, title or feature');
    expect(q('#palette-open')!.textContent).toContain('Search / Go to');
  });
});

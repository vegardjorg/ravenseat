/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardDecideRefresh.test.ts (DEC-UI-2): the Decisions room redraws steadily.
//   - A poll with a new state keeps the board area's scroll position, the focused card and the unchanged cards' nodes
//     (keyed by data-key); only a card whose data changed is built anew.
//   - An answer moves focus to the next card without jumping to the top.
//   - The focus is one small chip in the room's head, not the focus line's whole row (that line is hidden there).
// The whole board runs in jsdom with a small synthetic queue (no real data).
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const iso = new Date(Date.now() - 86_400_000).toISOString();
const task = (id: string, own: object = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'ui',
  class: 'K',
  value: 5,
  content_min: 90,
  status: 'proposed',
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
const queueWith = (tasks: object[]) => ({
  created: iso,
  limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
  tasks,
  projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
  areas: {},
  question: [],
  resolutions: [],
  changelog: [],
});
const dataOf = (q: unknown) => ({
  ...T.board(q),
  gitError: null,
  logo: false,
  features: KK.features(KK.STANDARD),
  boardSwitches: KK.boardSwitches(KK.STANDARD, null),
});
const state: { version: string; data: any } = {
  version: 'v1',
  data: dataOf(queueWith([task('EX-1'), task('EX-2'), task('EX-3')])),
};

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const main = () => $('board');
const cards = () => [...document.querySelectorAll('.decide-card')] as HTMLElement[];
const card = (id: string) => document.querySelector(`.decide-card[data-key="approve:${id}"]`) as HTMLElement;
const key = (k: string, target: Element) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
/** A new state from the server, fetched as the 15-second poll does. */
const poll = async (version: string, data = state.data) => {
  state.version = version;
  state.data = data;
  window.dispatchEvent(new Event('focus'));
  await flush();
};

beforeAll(async () => {
  resetBoardWindow();
  const w = window as any;
  mountBoard({
    scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
    before() {
      // jsdom has no layout: the board area's scroll position is a plain number here, as a browser keeps it.
      let top = 0;
      Object.defineProperty(document.getElementById('board')!, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (v: number) => (top = v),
      });
      w.fetch = async (filePath: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          filePath.startsWith('/api/state')
            ? filePath.includes(`version=${state.version}`)
              ? { version: state.version, unchanged: true }
              : state
            : filePath.startsWith('/api/settings')
              ? { ok: false, message: 'not in this test' }
              : { ok: true, message: 'ok', info: [] },
      });
    },
  });
  await flush();
}, 60_000);

describe('Decisions: a steady refresh', () => {
  it('lands on Decisions with three cards', () => {
    expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
    expect(cards()).toHaveLength(3);
  });

  it('a poll keeps the scroll position, the focused card and the unchanged card nodes', async () => {
    const before = cards();
    card('EX-2').focus();
    main().scrollTop = 420;
    main().dispatchEvent(new Event('scroll'));
    await poll('v2', dataOf(queueWith([task('EX-1'), task('EX-2'), task('EX-3')])));
    expect(main().scrollTop).toBe(420);
    expect(document.activeElement).toBe(card('EX-2'));
    // The same nodes: nothing was rebuilt, so nothing blinked.
    expect(cards()).toEqual(before);
    expect(cards().every((c, i) => c === before[i])).toBe(true);
  });

  it('only the card whose data changed is built anew', async () => {
    const [one, , three] = cards();
    await poll('v3', dataOf(queueWith([task('EX-1'), task('EX-2', { title: 'Task EX-2, renamed' }), task('EX-3')])));
    expect(card('EX-1')).toBe(one);
    expect(card('EX-3')).toBe(three);
    expect(card('EX-2').textContent).toContain('Task EX-2, renamed');
    // The focus stays on that card (the new node), and the room stays where it was.
    expect(document.activeElement).toBe(card('EX-2'));
    expect(main().scrollTop).toBe(420);
  });

  it('an answer moves focus to the next card and keeps the scroll position', async () => {
    const focused = card('EX-2');
    focused.focus();
    key('Enter', focused);
    await flush();
    expect(cards().map((c) => c.dataset.key)).not.toContain('approve:EX-2');
    expect(document.activeElement).toBe(card('EX-3'));
    expect(main().scrollTop).toBe(420);
    key('u', document.body);
    await flush();
    expect(cards().map((c) => c.dataset.key)).toContain('approve:EX-2');
  });
});

describe('Decisions: the focus as a small chip', () => {
  it('hides the focus line and names the focus in plain words in the head', async () => {
    const data = dataOf(queueWith([task('EX-1'), task('EX-2'), task('EX-3')]));
    data.focus = {
      name: 'Auth',
      order: [],
      stage: [],
      now_count: 1,
      rest: 'wait',
      active: true,
      notice: 'Nothing in focus is ready.',
    };
    await poll('v4', data);
    expect($('focusLine').hidden).toBe(true);
    const chip = document.querySelector('.decide-head .decide-focus') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.classList.contains('warn')).toBe(true);
    expect(chip.textContent).toContain('Focus "Auth" picks what starts first');
    expect(chip.title).toContain('Clear focus');
    const button = chip.querySelector('button') as HTMLButtonElement;
    expect(button.textContent).toBe('Change or end');
    button.click();
    await flush();
    // Leaving for the Focus tab brings the focus line back there.
    expect($('focusLine').hidden).toBe(false);
    expect(document.querySelector('.decide-focus')).toBeNull();
  });
});

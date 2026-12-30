/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardDecideRefresh.test.ts: the board suites that mount the whole board in one jsdom window. Each block resets
// the window (boardClient.ts resetBoardWindow) and mounts its own board: the Decisions room, then the cards and the
// side panel (UXD-2), the board chrome and the bulk bar (UX-1), the Settings page, and the other coding clients.
//
// The Decisions room (DEC-UI-2) redraws steadily.
//   - A poll with a new state keeps the board area's scroll position, the focused card and the unchanged cards' nodes
//     (keyed by data-key); only a card whose data changed is built anew.
//   - An answer moves focus to the next card without jumping to the top.
//   - The focus is one small chip in the room's head, not the focus line's whole row (that line is hidden there).
// The whole board runs in jsdom with a small synthetic queue (no real data).
//   - UXD-3: a question shows every choice as its own button with the question first; Since you left and Sort are one
//     closed line each; the catalog sits behind a link; Seen posts decide-seen; away mode and held-back lines in the head.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clientSource, mountBoard, resetBoardWindow } from './boardClient';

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
});
const state: { version: string; data: any } = {
  version: 'v1',
  data: dataOf(queueWith([task('EX-1'), task('EX-2'), task('EX-3')])),
};

/** UXD-3: the writes posted by the room ({ path, body }), and the /api/since answer (null: none). */
const posts: { path: string; body: any }[] = [];
let sinceAnswer: any = null;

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
      w.fetch = async (filePath: string, init: any = {}) => {
        // UXD-3: the writes the room posts, and "Since you left" once a test sets its answer.
        if (init.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? 'null') });
        return {
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/since') && sinceAnswer
                ? sinceAnswer
                : filePath.startsWith('/api/settings')
                  ? { ok: false, message: 'not in this test' }
                  : { ok: true, message: 'ok', info: [] },
        };
      };
    },
  });
  await flush();
}, 60_000);

// The window as it was before the first block, so no listener, timer or fetch of the last board is left.
afterAll(() => resetBoardWindow());

describe('Decisions: a steady refresh', () => {
  it('QUEUE-NO-AUTOJUMP-1: stays on Queue on load with red Decisions badge, and clicking Queue from Plans never lands back in Decisions', async () => {
    expect($('room-queue').getAttribute('aria-selected')).toBe('true');
    expect($('show-decisions').getAttribute('aria-selected')).toBe('false');
    expect($('show-decisions').classList.contains('has-marker')).toBe(true);
    expect($('show-decisions').dataset.count).toBe('3');
    // Opening Decisions explicitly shows the three cards.
    $('show-decisions').click();
    await flush();
    expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
    expect(cards()).toHaveLength(3);
    // Regression: clicking Queue while body.room-plans is active and t.view is 'decisions' must land in Queue, not Decisions.
    document.body.classList.add('room-plans');
    const prevPlans = (window as unknown as { QueuePlans?: { showQueue?: () => void } }).QueuePlans;
    (window as unknown as { QueuePlans?: { showQueue?: () => void } }).QueuePlans = {
      showQueue: () => document.body.classList.remove('room-plans'),
    };
    try {
      $('room-queue').click();
      await flush();
      expect(document.body.classList.contains('room-plans')).toBe(false);
      expect($('room-queue').getAttribute('aria-selected')).toBe('true');
      expect($('show-decisions').getAttribute('aria-selected')).toBe('false');
    } finally {
      (window as unknown as { QueuePlans?: { showQueue?: () => void } }).QueuePlans = prevPlans;
    }
    // Re-open Decisions so the steady-refresh tests below stay in the Decisions room.
    $('show-decisions').click();
    await flush();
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

  it('a held number key on a card answers nothing; the same key pressed anew does', async () => {
    const down = (repeat: boolean) => card('EX-2').dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, repeat }));
    card('EX-2').focus();
    down(true);
    await flush();
    expect(cards()).toHaveLength(3);
    expect(document.getElementById('decide-text')).toBeNull();
    down(false);
    await flush();
    expect(cards().map((c) => c.dataset.key)).not.toContain('approve:EX-2');
    key('u', document.body);
    await flush();
    expect(cards()).toHaveLength(3);
  });

  it('a poll that takes the focused list row or filter tab away brings the card that gets the focus into view', async () => {
    const seen: (string | undefined)[] = [];
    const real = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen.push(this.dataset.key);
      main().scrollTop = 77;
    };
    try {
      const three = [task('EX-1'), task('EX-2'), task('EX-3')];
      const base = dataOf(queueWith([]));
      const question = { sp: 'Q-9', type: 'question', text: 'Which one?', recommendation: 'A', choices: [{ label: 'A', recommended: true }, { label: 'B' }], direct: [], count: 0, minutes: 0, focus: null };
      const onlyQuestion = { ...base, inbox: { ...base.inbox, question: [question], count: 1 } };
      for (const [version, selector] of [['row', '[data-row="approve:EX-2"]'], ['tab', '[data-focus="inbox-tab:approve"]']]) {
        await poll(`${version}-before`, dataOf(queueWith(three)));
        (document.querySelector(selector) as HTMLElement).focus();
        main().scrollTop = 420;
        main().dispatchEvent(new Event('scroll'));
        seen.length = 0;
        // The row: EX-2 was answered elsewhere. The tab: every proposal was, and a question came in.
        await poll(`${version}-after`, version === 'row' ? dataOf(queueWith([three[0], three[2]])) : onlyQuestion);
        const focused = document.activeElement as HTMLElement;
        expect(focused.classList.contains('decide-card'), version).toBe(true);
        expect(seen, version).toEqual([focused.dataset.key]);
        expect(main().scrollTop, version).toBe(77);
      }
      // A focused card that is only built anew does not move the room under the owner.
      await poll('card-before', dataOf(queueWith(three)));
      card('EX-3').focus();
      main().scrollTop = 420;
      main().dispatchEvent(new Event('scroll'));
      seen.length = 0;
      await poll('card-after', dataOf(queueWith([three[0], three[1], task('EX-3', { title: 'Renamed' })])));
      expect(document.activeElement).toBe(card('EX-3'));
      expect([seen, main().scrollTop]).toEqual([[], 420]);
    } finally {
      HTMLElement.prototype.scrollIntoView = real;
    }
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

// UXD-3: Decide shows every choice and keeps the room quiet (the pure parts: queueBoardDecideChoices.test.ts).
describe('UXD-3 every choice on the card, a quiet room', () => {
  const inbox = () => ({
    question: [
      {
        sp: 'Q-1',
        type: 'question',
        text: 'Which vendor?',
        context: 'Two vendors fit the budget.',
        recommendation: 'Vendor B',
        choices: [{ label: 'Vendor A' }, { label: 'Vendor B', recommended: true }, { label: 'Vendor C' }],
        direct: ['EX-1'],
        count: 1,
        minutes: 60,
        focus: null,
      },
    ],
    qa: [],
    proposed: [],
    stuck: [{ id: 'T-8', title: 'Long run', status: 'running', no_agent_round: { round: 2, reason: 'fix' } }],
    sort: [{ id: 'T-3', title: 'No project', type: 'sort', now: '-', proposed: null }],
    decided: [],
    decided_for_you: [],
    count: 2,
  });
  const roomData = (extra: object = {}) => ({
    ...dataOf(queueWith([])),
    inbox: inbox(),
    catalogGroups: [{ title: 'Design language', entries: [{ id: 'D-0001', title: 'Tokens', status: 'accepted' }] }],
    notBuilding: [{ id: 'NB-1', title: 'A mobile app', status: 'not-building' }],
    ...extra,
  });
  const q = (s: string) => document.querySelector(s) as HTMLElement | null;
  const head = () => q('.decide-head')!;
  const buttonsOf = (root: Element) => [...root.querySelectorAll('button')] as HTMLButtonElement[];

  beforeAll(async () => {
    sinceAnswer = {
      on: true,
      default_choice: 'last-seen',
      window: { used: 'last-seen', from: Date.now() - 3_600_000, text: 'since 10:00' },
      summary: {
        empty: false,
        counts: { merged: 4, recovered: 0, blocked: 1, waiting: 0, spend_usd: 2.1 },
        events: [{ time: new Date().toISOString(), text: 'EX-1 merged' }],
        total_events: 1,
      },
      decided: [],
      decided_for_you: [],
    };
    $('show-decisions').click();
    await poll('u1', roomData());
  });

  it('a question shows every option as its own button, the recommended one filled, then Other / Comment', () => {
    const box = q('.decide-card[data-key="decide:Q-1"]')!;
    const buttons = [...box.querySelectorAll('.decide-options button')] as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(['1Vendor A', '2As recommended: Vendor B', '3Vendor C', 'Other / Comment']);
    expect(buttons[1].classList.contains('button-filled')).toBe(true);
    expect(buttons[0].classList.contains('button-filled')).toBe(false);
    expect(buttons[3].classList.contains('button-filled')).toBe(false);
  });

  it('puts the question text above the Context block', () => {
    const block = q('.decide-card[data-key="decide:Q-1"] .sp-context-block')!;
    const kids = [...block.children].map((c) => c.className.split(' ')[0]);
    expect(kids.indexOf('decide-title')).toBeLessThan(kids.indexOf('sp-context-label'));
    expect(kids.indexOf('sp-context-label')).toBeLessThan(kids.indexOf('sp-why'));
  });

  it('Since you left is one closed line with Expand and Mark seen', async () => {
    expect(q('.since-title')!.textContent).toBe('Since last seen: 4 merged · 1 blocked · $2.10');
    expect(q('.since .since-numbers')).toBeNull();
    expect(q('.since .since-events')).toBeNull();
    const expand = q('.since .since-expand') as HTMLButtonElement;
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(buttonsOf(q('.since')!).some((b) => b.textContent === 'Mark seen')).toBe(true);
    expand.click();
    await flush();
    expect(q('.since .since-numbers')).not.toBeNull();
    (q('.since .since-expand') as HTMLButtonElement).click();
    await flush();
    expect(q('.since .since-numbers')).toBeNull();
  });

  it('Sort is not in the room (BOARD-DECIDE-TIDY-1), and Project catalog and Not building sit behind a link', async () => {
    expect(q('.decide details.decide-sort')).toBeNull();
    expect(document.querySelector('.decide')!.textContent).not.toContain('not entered in the decision log');
    const summaries = () => [...document.querySelectorAll('.decide summary')].map((s) => s.textContent);
    expect(summaries()).not.toContain('Project catalog (1)');
    const links = buttonsOf(q('.decide-reference')!);
    expect(links.map((b) => b.textContent)).toEqual(['Project catalog (1)', 'Not building (1)']);
    links[1].click();
    await flush();
    expect(summaries()).toContain('Not building (1)');
  });

  it('folds the raw ravenseat command of a stuck card under Details', () => {
    const box = q('.decide-card[data-key="unstick:T-8"]')!;
    const plain = [...box.querySelectorAll(':scope > .decide-context')].map((p) => p.textContent);
    expect(plain.some((x) => x?.includes('ravenseat resume'))).toBe(false);
    const fold = box.querySelector('details.decide-more') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain('ravenseat resume T-8 --reason fix');
  });

  it('Seen on a stuck card posts decide-seen, and no longer says "until the board is reloaded"', async () => {
    posts.length = 0;
    const box = q('.decide-card[data-key="unstick:T-8"]')!;
    const seen = buttonsOf(box).find((b) => b.textContent?.includes('Seen')) as HTMLButtonElement;
    seen.click();
    await flush();
    expect(posts).toContainEqual({ path: '/api/action', body: { type: 'decide-seen', id: 'T-8' } });
    expect(document.body.textContent).not.toContain('until the board is reloaded');
  });

  it('away mode shows N approved ready; Apply approved runs away-apply', async () => {
    await poll('u2', roomData({ away: { on: true, why: 'switch', ready: 2 } }));
    expect(head().textContent).toContain('Away mode on');
    expect(head().textContent).toContain('2 approved ready');
    posts.length = 0;
    buttonsOf(head()).find((b) => b.textContent === 'Apply approved')!.click();
    await flush();
    expect(posts).toContainEqual({ path: '/api/action', body: { type: 'away-apply' } });
  });

  it('shows no away line when away is off and nothing waits', async () => {
    await poll('u3', roomData({ away: { on: false, why: null, ready: 0 } }));
    expect(head().textContent).not.toContain('Away mode');
    expect(head().textContent).not.toContain('approved ready');
  });

  it('warns on a held-back task instead of "Nothing waiting on you", with no listening line', async () => {
    const data = roomData({ heldBack: [{ id: 'EX-1', file: 'src/a.ts' }] });
    data.inbox = { ...data.inbox, question: [], stuck: [], sort: [], count: 0 };
    await poll('u4', data);
    const warning = q('.decide-head .decide-attention')!;
    expect(warning.textContent).toContain('EX-1: src/a.ts');
    expect(warning.textContent).toContain('commit it and it can start');
    // The whole warning shows: nothing in it carries the one-line class with an ellipsis (decide-focus-text, nowrap).
    expect(warning.querySelector('.decide-focus-text')).toBeNull();
    expect(warning.querySelector('.decide-attention-text')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Nothing waiting on you');
    expect(q('.decide-head .inbox-listening')).toBeNull();
  });

  it('shows Why now on the question and the auto-merge under Decided for you', async () => {
    const at = new Date().toISOString();
    const undo = { when: 'merged', cli: 'ravenseat undo EX-9', note: null };
    await poll(
      'u5',
      roomData({
        questionLines: { 'Q-1': { whyNow: 'The vendor call closes Friday.', grant: null } },
        autoDecided: [{ source: 'auto', id: 'EX-9', title: 'Auto one', what: 'Auto one', category: 'Auto-merge', who: 'Done by the pulse', why: 'merged without you', at, undo: 'merged: ravenseat undo EX-9', undo_parts: undo }],
      }),
    );
    expect(q('.decide-card[data-key="decide:Q-1"] .decide-why-now')!.textContent).toBe('Why now: The vendor call closes Friday.');
    const forYou = q('details.decide-for')!;
    expect(forYou.querySelector('summary')!.textContent).toBe('Decided for you (1)');
    expect(forYou.textContent).toContain('ravenseat undo EX-9');
  });
});

// BOARD-DECIDE-TIDY-1: no "not entered in the decision log" line; "Earlier decisions" closed at the bottom, 10 a page
// with a search; Sort's strong proposals are accepted by themselves, conflicts and uncertain ones stay for the owner.
describe('BOARD-DECIDE-TIDY-1 Earlier decisions and the auto-accept', () => {
  const q = (s: string) => document.querySelector(s) as HTMLElement | null;
  const earlier = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `Q-${i + 1}`,
      at: `2026-12-${String(1 + (n - i)).padStart(2, '0')}T10:00:00.000Z`,
      question: i === 0 ? 'Which vendor for mail?' : `Question ${i + 1}`,
      answer: i === 0 ? 'Vendor B' : `Answer ${i + 1}`,
      by: 'owner',
      said: i === 0 ? 'ja, B' : null,
    }));
  const room = (extra: object = {}, sort: object[] = []) => {
    const data: any = { ...dataOf(queueWith([task('EX-1'), task('EX-2'), task('EX-3')])), ...extra };
    data.inbox = { ...data.inbox, sort, unlogged: [{ sp: 'OLD-1', time: iso, by: 'owner' }] };
    return data;
  };

  it('an old queue with unlogged rows: no line, nothing breaks', async () => {
    await poll('t1', room({ earlierDecisions: earlier(3) }));
    expect(q('.decide')!.textContent).not.toContain('not entered in the decision log');
    expect(q('.decide')!.textContent).not.toContain('OLD-1');
  });

  it('Earlier decisions is closed at the bottom; newest first, 10 a page, the owner line on hover', async () => {
    await poll('t2', room({ earlierDecisions: earlier(12) }));
    const box = q('details.decide-earlier') as HTMLDetailsElement;
    expect(box.open).toBe(false);
    expect(q('.decide')!.lastElementChild).toBe(box);
    expect(box.querySelector('summary')!.textContent).toBe('Earlier decisions (12)');
    const rows = () => [...box.querySelectorAll('li')] as HTMLElement[];
    expect(rows()).toHaveLength(10);
    expect(rows()[0].dataset.id).toBe('Q-1');
    expect(rows()[0].textContent).toContain('Which vendor for mail?');
    expect(rows()[0].textContent).toContain('Answer: Vendor B');
    expect(rows()[0].title).toBe('Owner: ja, B');
    expect(box.textContent).toContain('Page 1 of 2 (12 decisions)');
    (box.querySelector('[data-focus="earlier-next"]') as HTMLButtonElement).click();
    expect(rows().map((r) => r.dataset.id)).toEqual(['Q-11', 'Q-12']);
  });

  it('the search covers question, answer and id; no hits says so', async () => {
    const box = q('details.decide-earlier')!;
    const search = box.querySelector('#decide-earlier-search') as HTMLInputElement;
    const type = (v: string) => {
      search.value = v;
      search.dispatchEvent(new Event('input'));
    };
    type('vendor b');
    expect([...box.querySelectorAll('li')].map((r) => (r as HTMLElement).dataset.id)).toEqual(['Q-1']);
    type('q-12');
    expect([...box.querySelectorAll('li')].map((r) => (r as HTMLElement).dataset.id)).toEqual(['Q-12']);
    type('nothing like this');
    expect(box.querySelectorAll('li')).toHaveLength(0);
    expect(box.textContent).toContain('No earlier decisions match');
    type('');
  });

  it('a strong proposal is accepted by itself with accept-suggestion; a conflict or an uncertain one is not', async () => {
    posts.length = 0;
    await poll(
      't3',
      room({}, [
        { id: 'EX-1', title: 'Strong', type: 'move', now: 'without-project', proposed: 'ex' },
        { id: 'EX-2', title: 'Conflict', type: 'disagree', now: 'ex', proposed: 'other' },
        { id: 'EX-3', title: 'Weak', type: 'sort', now: 'without-project', proposed: 'ex' },
      ]),
    );
    await flush();
    const bulk = posts.filter((p) => p.path === '/api/bulk');
    expect(bulk).toEqual([{ path: '/api/bulk', body: { action: 'accept-suggestion', ids: ['EX-1'], val: { auto: true }, dry: false, confirm: true } }]);
    // Once per page: the next poll with the same row does not write again.
    await poll('t4', room({}, [{ id: 'EX-1', title: 'Strong', type: 'move', now: 'without-project', proposed: 'ex' }]));
    await flush();
    expect(posts.filter((p) => p.path === '/api/bulk')).toHaveLength(1);
  });
});

// BOARD-UI-S1 fix round 1 (M1, M2): the auto-accept's refusals and limits, and the "Without project" line itself. The
// board is mounted again with one extra line at the end of its scripts that hands the room's functions to the test
// (the scripts share one strict eval scope, so their top-level names are not on window).
describe('BOARD-DECIDE-TIDY-1 the auto-accept guards and the Without project line', () => {
  type Hook = {
    sortChip: () => HTMLDetailsElement | null;
    autoAcceptSort: () => Promise<void>;
    t: any;
    busy: () => boolean;
    tried: () => Set<string>;
  };
  let S: Hook;
  const own: { path: string; body: any }[] = [];
  let bulkFails = false;
  const local = { version: 'm1', data: null as any };
  const ids = Array.from({ length: 70 }, (_, i) => `EX-${i + 1}`);
  const move = (id: string) => ({ id, title: `Task ${id}`, type: 'move', now: 'without-project', proposed: 'ex' });
  const bulk = () => own.filter((p) => p.path === '/api/bulk');
  /** Puts Sort rows on the board's current data without a poll (a poll would start the auto-accept by itself). */
  const rows = (sort: object[]) => (S.t.data.inbox = { ...S.t.data.inbox, sort });

  beforeAll(async () => {
    resetBoardWindow();
    localStorage.clear(); // the suite above accepted EX-1, and the browser remembers it
    local.data = dataOf(queueWith(ids.map((id) => task(id))));
    const w = window as any;
    mountBoard({
      scripts: [],
      before() {
        Object.defineProperty(document.getElementById('board')!, 'scrollTop', { configurable: true, get: () => 0, set: () => {} });
        w.fetch = async (filePath: string, init: any = {}) => {
          if (init.method === 'POST') own.push({ path: filePath, body: JSON.parse(init.body ?? 'null') });
          const refused = filePath === '/api/bulk' && bulkFails;
          return {
            ok: !refused,
            status: refused ? 500 : 200,
            json: async () =>
              refused
                ? { ok: false, message: 'refused in the test' }
                : filePath.startsWith('/api/state')
                  ? filePath.includes(`version=${local.version}`)
                    ? { version: local.version, unchanged: true }
                    : local
                  : filePath.startsWith('/api/settings')
                    ? { ok: false, message: 'not in this test' }
                    : { ok: true, message: 'ok', info: [] },
          };
        };
      },
    });
    const hook =
      '\nwindow.__sortHook = { sortChip, autoAcceptSort, t, busy: () => sortAutoBusy, tried: () => sortAutoTried };';
    for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js'])
      (0, eval)(clientSource(f));
    (0, eval)(clientSource('board/') + hook);
    await flush();
    S = w.__sortHook as Hook;
  }, 60_000);

  it('a stale board writes nothing', async () => {
    expect(S.t.data).toBeTruthy();
    rows([move('EX-1')]);
    S.t.stale = true;
    await S.autoAcceptSort();
    expect(bulk()).toHaveLength(0);
    expect(S.tried().has('EX-1')).toBe(false);
    S.t.stale = false;
  });

  it('a refused write does not throw, frees the busy flag and is not tried again', async () => {
    bulkFails = true;
    rows([move('EX-1')]);
    await expect(S.autoAcceptSort()).resolves.toBeUndefined();
    expect(bulk()).toHaveLength(1);
    expect(S.busy()).toBe(false);
    // The next call (and a poll that draws the room) leaves the refused id alone.
    await S.autoAcceptSort();
    local.version = 'm2';
    window.dispatchEvent(new Event('focus'));
    await flush();
    rows([move('EX-1')]);
    await S.autoAcceptSort();
    expect(bulk()).toHaveLength(1);
    bulkFails = false;
  });

  it('only rows the board can change are sent (markable)', async () => {
    own.length = 0;
    rows([move('EX-2'), move('NOT-A-TASK')]);
    await S.autoAcceptSort();
    await flush();
    expect(bulk().map((p) => p.body.ids)).toEqual([['EX-2']]);
  });

  it('an undone project is not set again after a reload; a broken or blocked browser store changes nothing on this page', async () => {
    const reload = () => S.tried().clear(); // a new page starts with what the browser stored, and nothing else
    own.length = 0;
    reload();
    rows([move('EX-2')]); // undone after the test above: without a project again
    await S.autoAcceptSort();
    expect(bulk()).toHaveLength(0);
    // A refused write is not remembered: the next page tries it once more.
    rows([move('EX-1')]);
    await S.autoAcceptSort();
    expect(bulk().map((p) => p.body.ids)).toEqual([['EX-1']]);
    // A store value that is no list, or no store at all: one write on this page, then no more.
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
    for (const [id, broken] of [['EX-5', '{"a":1}'], ['EX-6', 'not json'], ['EX-7', null]] as const) {
      own.length = 0;
      if (broken != null) localStorage.setItem('queue-board-sort-tried', broken);
      else Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked'); } });
      try {
        rows([move(id)]);
        await S.autoAcceptSort();
        rows([move(id)]);
        await S.autoAcceptSort();
      } finally {
        Object.defineProperty(globalThis, 'localStorage', real);
      }
      expect(bulk().map((p) => p.body.ids), id).toEqual([[id]]);
    }
  });

  it('the server takes only a task that still has no project from the automatic call; the button takes a conflict too', () => {
    const q: any = queueWith([task('A-1', { status: 'waiting', owned_files: ['billing/a.ts'] }), task('A-2', { status: 'waiting', owned_files: ['billing/b.ts'] })]);
    q.projects = { billing: { title: 'Billing', prefixes: [], fileRoot: ['billing/'] }, shop: { title: 'Shop', prefixes: [] } };
    q.tasks[1].project = 'shop'; // chosen since the board's last poll
    const plan = (list: string[], val: object) => (T as any).bulkPlan(q, 'accept-suggestion', list, val);
    expect(plan(['A-1', 'A-2'], { auto: true }).content).toEqual({ tasks: [{ id: 'A-1', project: 'billing' }] });
    expect(plan(['A-2'], { auto: true }).error).toEqual(['none of the marked ones has a proposed project']);
    expect(plan(['A-2'], {}).content).toEqual({ tasks: [{ id: 'A-2', project: 'billing' }] });
  });

  it('at most 50 ids a write; the rest go in the next one', async () => {
    own.length = 0;
    const many = ids.slice(10, 70).map(move); // EX-11 .. EX-70: 60 rows
    rows(many);
    await S.autoAcceptSort();
    await flush();
    rows(many);
    await S.autoAcceptSort();
    await flush();
    const sent = bulk().map((p) => p.body.ids as string[]);
    expect(sent.map((x) => x.length)).toEqual([50, 10]);
    expect(new Set(sent.flat()).size).toBe(60);
  });

  it('sortChip: one closed "Without project (N)" line with the conflict and the uncertain row; select and accept one work', async () => {
    own.length = 0;
    rows([
      { id: 'EX-3', title: 'Uncertain', type: 'sort', now: 'without-project', proposed: 'ex' },
      { id: 'EX-4', title: 'Conflict', type: 'disagree', now: 'ex', proposed: 'other' },
    ]);
    const chip = S.sortChip()!;
    expect(bulk()).toHaveLength(0); // neither is a strong proposal
    document.body.append(chip);
    expect(chip.tagName).toBe('DETAILS');
    expect(chip.open).toBe(false);
    expect(chip.querySelector('summary')!.textContent).toBe('Without project (2)');
    expect([...chip.querySelectorAll('.decide-sort-row')].map((r) => r.textContent)).toEqual([
      expect.stringContaining('EX-3'),
      expect.stringContaining('EX-4'),
    ]);
    const box = chip.querySelector('input[data-focus="sort:EX-3"]') as HTMLInputElement;
    box.click();
    expect(S.t.selectedSort.has('EX-3')).toBe(true);
    const accept = [...chip.querySelectorAll('button')].find((b) => b.textContent === 'Accept proposal') as HTMLButtonElement;
    accept.click();
    await flush();
    expect(document.getElementById('bulk-background')!.hidden).toBe(false);
    expect(document.getElementById('bulk-title')!.textContent).toBe('Accept proposed project');
    expect(bulk()).toContainEqual({ path: '/api/bulk', body: { action: 'accept-suggestion', ids: ['EX-3'], val: {}, dry: true } });
    chip.remove();
  });
});

// ---- The cards and the side panel (UXD-2): calmer cards and a side panel that reads top down ----
//   1. A ready card in Ready now shows title, id, project (not inside a Project lane), at most one status signal and its
//      size only when heavy: no Ready now badge, no Add to focus or "at …" buttons, no second cloud checkbox.
//   2. The side panel shows the status, project, blockers and the 2-3 main actions before the mission; the mission and
//      the technical details are folded; a proposed card has Approve. The batch queue fold starts closed.
//   3. A review card with open review items or a merge conflict lists them in the panel; the card carries at most one
//      conflict pill. Reviews read "1/2 reviews · 1 critical".
describe('The cards and the side panel', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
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
    ...extra,
  });

  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-1', { acceptance: ['The card is calm'], plan: 'PL-1' }),
      task('EX-2', { status: 'proposed' }),
      task('EX-3', { status: 'review', delivered: iso, started: iso }),
      task('EX-4', { class: 'D+', content_min: 240 }),
      task('EX-5', { batched: true }),
      task('EX-6', { batched: true }),
      task('EX-7', { status: 'review', delivered: iso, started: iso }),
      task('EX-10', { content_min: 119 }),
      task('EX-11', { content_min: 120 }),
      task('EX-12', { class: 'D+', content_min: 30 }),
      task('EX-8', { status: 'picked', picked_by: 'cloud', started: iso }),
      // Done today: the only day in Built that is open from the start.
      task('EX-9', { status: 'done', delivered: iso, started: iso, done: new Date().toISOString(), qa_status: 'waiting', labels: ['visual'] }),
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };

  const data = { ...B.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD) };
  // The review card's signals as the board row carries them once wired (lib/queueBoard.js, see the track's WIRE lines).
  const row = (id: string) =>
    Object.values(data.columns as Record<string, any[]>)
      .flat()
      .find((x) => x.id === id);
  Object.assign(row('EX-3'), {
    reviews: { done: 1, total: 2, missing: ['security'], high: [{ type: 'security', H: 1 }] },
    review_items: ['security#1:a H before-merge src/a.ts:4: the input is not checked'],
    merge_conflict: { files: ['src/a.ts', 'src/b.ts'] },
  });
  Object.assign(row('EX-7'), { reviews: { done: 1, total: 2, missing: ['security'], high: [{ type: 'security', H: 1 }] } });
  Object.assign(row('EX-10'), { zone: { fact: 'payments: the checkout path\nauth: the login flow' } });
  Object.assign(row('EX-8'), { in_cloud: true, branch: 'queue/EX-8' });
  Object.assign(row('EX-9'), { qa_status: 'waiting' });
  const state = { version: 'v1', data };

  const calls: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const card = (id: string, col: string) => document.querySelector(`.summary[data-id="${id}"][data-col="${col}"]`) as HTMLElement;
  const open = async (id: string, col: string) => {
    (card(id, col).querySelector('.summary-button') as HTMLElement).click();
    await flush();
    return document.getElementById('panel') as HTMLElement;
  };
  const texts = (root: Element, sel: string) => [...root.querySelectorAll(sel)].map((e) => e.textContent?.trim());
  /** The index of the first element matching sel among the panel's direct parts (its children), or -1. */
  const at = (panel: HTMLElement, sel: string) => [...panel.children].findIndex((c) => c.matches(sel));

  /** Mounts the board on `st`, with stored filters when given, and goes to the queue on Flat. */
  async function mount(st: { version: string; data: any }, filter?: Record<string, string[]>) {
    resetBoardWindow();
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        if (filter) localStorage.setItem('queue-board-filter', JSON.stringify(filter));
        const state = st;
        w.fetch = async (filePath: string, init?: { body?: string }) => {
          calls.push({ path: filePath, body: init?.body ? JSON.parse(init.body) : null });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/task')
                  ? { mission: { text: 'The whole mission text.', path: 'scripts/.queue/mission/X.md' }, branch: { name: 'queue/X', exists: false } }
                  : { ok: true, version: 'v1' },
          };
        };
      },
    });
    await flush();
    // A waiting proposal opens the board on Decisions: back to the queue, on Flat.
    (document.getElementById('room-queue') as HTMLElement).click();
    await flush();
    (document.getElementById('show-flat') as HTMLElement).click();
    await flush();
  }

  beforeAll(() => mount(state), 60_000);

  describe('UXD-2 the card', () => {
    it('a ready card in Ready now: title, id, project, no badge, no buttons, no size for a light task', () => {
      const c = card('EX-1', 'queue');
      expect(c).not.toBeNull();
      expect(c.querySelector('.summary-id')?.textContent).toBe('EX-1');
      expect(c.querySelector('.summary-project')?.textContent).toBe('ex');
      expect(c.querySelector('.summary-button')?.textContent).toBe('Task EX-1');
      expect(c.querySelector('.ready-badge')).toBeNull();
      expect(c.textContent).not.toContain('Ready now');
      // The title is the only button: no Add to focus, no "at …", no plan badge.
      expect(c.querySelectorAll('button').length).toBe(1);
      expect(c.querySelector('.focus-add, .focus-add-at, .plan-entry-badge, .issue-badge, .summary-visual, .locks')).toBeNull();
      expect(c.querySelector('.summary-estimate, .summary-class')).toBeNull();
      // At most one status signal, and none for a ready card; at most one checkbox.
      expect(c.querySelector('.summary-footer')?.children.length).toBe(0);
      expect(c.querySelectorAll('input[type="checkbox"]').length).toBeLessThanOrEqual(1);
      expect(c.querySelector('.cloud-select')).toBeNull();
    });

    it('a heavy card shows its risk and size', () => {
      const c = card('EX-4', 'queue');
      expect(c.querySelector('.summary-class')?.textContent).toBe('D+');
      expect(c.querySelector('.summary-estimate')?.textContent).toMatch(/^\d+ min$/);
    });

    it('the size shows from 120 min (119 does not), and a short D+ shows its class but no minutes', () => {
      expect(card('EX-10', 'queue').querySelector('.summary-estimate')).toBeNull();
      expect(card('EX-11', 'queue').querySelector('.summary-estimate')?.textContent).toBe('120 min');
      const dplus = card('EX-12', 'queue');
      expect(dplus.querySelector('.summary-class')?.textContent).toBe('D+');
      expect(dplus.querySelector('.summary-class')?.getAttribute('aria-label')).toBe('Risk class D+: heavy');
      expect(dplus.querySelector('.summary-estimate')).toBeNull();
    });

    it('a review card: one conflict pill, nothing more in its footer', () => {
      const c = card('EX-3', 'review');
      const footer = c.querySelector('.summary-footer') as HTMLElement;
      expect(footer.children.length).toBe(1);
      expect(c.querySelectorAll('.conflict-badge').length).toBe(1);
      expect(footer.textContent).toBe('Conflict');
    });

    it('the batch queue fold starts closed', () => {
      const b = document.querySelector('[data-section="batch"] > h3 > .fold-button') as HTMLElement;
      expect(b).not.toBeNull();
      expect(b.getAttribute('aria-expanded')).toBe('false');
    });

    it('inside a Project lane the card leaves its project chip out', async () => {
      (document.getElementById('show-lanes') as HTMLElement).click();
      await flush();
      const c = document.querySelector('.lane .summary[data-id="EX-1"]') as HTMLElement;
      expect(c).not.toBeNull();
      expect(c.querySelector('.summary-project')).toBeNull();
      (document.getElementById('show-flat') as HTMLElement).click();
      await flush();
    });
  });

  describe('UXD-2 the side panel', () => {
    it('a waiting card: header with status and project, blockers, 2-3 main buttons and More before the mission', async () => {
      const panel = await open('EX-1', 'queue');
      const header = panel.querySelector('.panel-header') as HTMLElement;
      expect(header.querySelector('.panel-status')?.textContent).toBe('Ready now');
      expect(header.querySelector('.panel-project')?.textContent).toBe('Example');
      expect(header.querySelector('.plan-entry-badge')?.textContent).toBe('PL-1');
      const row = panel.querySelector('.panel-actions') as HTMLElement;
      const mainButtons = [...row.children].filter((c) => c.tagName === 'BUTTON');
      expect(mainButtons.length).toBeGreaterThanOrEqual(2);
      expect(mainButtons.length).toBeLessThanOrEqual(3);
      // Pick, Send to cloud, hold, batch, Move to project and the red Cancel task are behind More.
      const more = row.querySelector('details.panel-more') as HTMLDetailsElement;
      expect(more.open).toBe(false);
      const behind = texts(more, '.panel-more-items button');
      expect(behind).toContain('Pick');
      expect(behind).toContain('Put on hold');
      expect(behind).toContain('Move to project …');
      expect(behind[behind.length - 1]).toBe('Cancel task');
      expect(more.querySelector('.panel-more-items > button:last-child')?.classList.contains('button-fare')).toBe(true);
      expect(texts(row, ':scope > button')).not.toContain('Pick');
      // The order: header, action row, summary facts, then the folded mission and technical details.
      const mission = panel.querySelector('details.mission') as HTMLDetailsElement;
      expect(mission.open).toBe(false);
      expect(mission.querySelector('summary')?.textContent).toBe('The mission');
      expect(panel.textContent).not.toContain('scripts/.queue/mission');
      expect(at(panel, '.panel-header')).toBeLessThan(at(panel, '.panel-actions'));
      expect(at(panel, '.panel-actions')).toBeLessThan(at(panel, '.panel-finish'));
      expect(at(panel, '.panel-finish')).toBeLessThan(at(panel, 'details.mission'));
      const tech = [...panel.querySelectorAll(':scope > details.panel-details')].find((d) => d.querySelector('summary')?.textContent?.startsWith('Technical details')) as HTMLDetailsElement;
      expect(tech.open).toBe(false);
      expect(at(panel, 'details.mission')).toBeLessThan([...panel.children].indexOf(tech));
      expect(texts(tech, 'dt')).toContain('Owner files');
      expect(texts(panel.querySelector('.panel-finish') as Element, 'dt')).toContain('Acceptance');
    });

    it('a proposed card has a primary Approve that approves it', async () => {
      (document.querySelector('[data-section="proposed"] > h3 > .fold-button') as HTMLElement).click();
      await flush();
      const panel = await open('EX-2', 'proposed');
      expect(panel.querySelector('.panel-status')?.textContent).toBe('Proposed');
      const approve = [...panel.querySelectorAll('.panel-actions > button')].find((b) => b.textContent === 'Approve') as HTMLElement;
      expect(approve).toBeTruthy();
      expect(approve.classList.contains('button-filled')).toBe(true);
      approve.click();
      await flush();
      expect(calls.some((c) => c.path === '/api/action' && c.body?.type === 'approve' && c.body?.id === 'EX-2')).toBe(true);
    });

    it('a review card lists its merge conflict and open review items before the actions', async () => {
      const panel = await open('EX-3', 'review');
      const blockers = panel.querySelector('.panel-blockers') as HTMLElement;
      expect(blockers).not.toBeNull();
      expect(texts(blockers, 'dt')).toEqual(expect.arrayContaining(['Merge conflict', 'Review items']));
      expect(blockers.textContent).toContain('src/b.ts');
      expect(blockers.textContent).toContain('the input is not checked');
      expect(at(panel, '.panel-blockers')).toBeLessThan(at(panel, '.panel-actions'));
      expect(texts(panel, '.panel-actions > .mark-actions button')).toContain('Put on hold (review)');
    });

    it('a card in a sensitive zone lists it in Blockers, not in Technical details', async () => {
      const panel = await open('EX-10', 'queue');
      const blockers = panel.querySelector('.panel-blockers') as HTMLElement;
      expect(blockers).not.toBeNull();
      expect(texts(blockers, 'dt')).toContain('Sensitive zone');
      expect(blockers.textContent).toContain('payments: the checkout path');
      expect(blockers.textContent).toContain('auth: the login flow');
      const tech = [...panel.querySelectorAll(':scope > details.panel-details')].find((d) => d.querySelector('summary')?.textContent?.startsWith('Technical details')) as HTMLElement;
      expect(tech).toBeTruthy();
      expect(texts(tech, 'dt')).not.toContain('Sensitive zone');
    });

    it('a cloud session task keeps one main button; the branch field and Cancel cloud are behind More', async () => {
      (document.querySelector('.summary[data-id="EX-8"] .summary-button') as HTMLElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      const row = panel.querySelector('.panel-actions') as HTMLElement;
      expect(texts(row, ':scope > button')).toContain('Completed in cloud');
      expect(texts(row, ':scope > button')).not.toContain('Cancel cloud');
      expect(row.querySelector(':scope > .field')).toBeNull();
      const more = row.querySelector('details.panel-more') as HTMLElement;
      expect(texts(more, 'button')).toContain('Cancel cloud');
      expect(more.querySelector('#cloud-branch')).not.toBeNull();
    });

    it('a QA deviation draft survives a redraw', async () => {
      (document.querySelector('.summary[data-id="EX-9"] .summary-button') as HTMLElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      expect(panel.querySelector('#qa-text')).toBeNull();
      const toggle = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'QA deviation') as HTMLElement;
      toggle.click();
      await flush();
      const box = panel.querySelector('#qa-text') as HTMLTextAreaElement;
      box.value = 'The badge overlaps the title';
      box.dispatchEvent(new Event('input'));
      // A redraw of the same card (as a poll does): the panel is built again from scratch.
      (document.querySelector('.summary[data-id="EX-9"] .summary-button') as HTMLElement).click();
      await flush();
      expect(panel.querySelector('#qa-text')).not.toBe(box);
      expect((panel.querySelector('#qa-text') as HTMLTextAreaElement).value).toBe('The badge overlaps the title');
    });

    // cicd-RV76 (UXD-2 review design L3 and design#2 L1): closing the box keeps the text for that card, and focus goes
    // back to the QA deviation button, not the page.
    it('closing the QA deviation box refocuses its button and keeps the draft for a reopen', async () => {
      (document.querySelector('.summary[data-id="EX-9"] .summary-button') as HTMLElement).click();
      await flush();
      const panel = document.getElementById('panel') as HTMLElement;
      const toggle = () => panel.querySelector('#qa-deviation-button') as HTMLButtonElement;
      // The test before leaves the box open on this card (the panel state is shared): start from a closed box.
      if (panel.querySelector('#qa-text')) {
        toggle().click();
        await flush();
      }
      toggle().click();
      await flush();
      const box = panel.querySelector('#qa-text') as HTMLTextAreaElement;
      expect(document.activeElement).toBe(box);
      box.value = 'Wrong colour on the pill';
      box.dispatchEvent(new Event('input'));
      toggle().click();
      await flush();
      expect(panel.querySelector('#qa-text')).toBeNull();
      expect(document.activeElement).toBe(toggle());
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
      toggle().click();
      await flush();
      expect((panel.querySelector('#qa-text') as HTMLTextAreaElement).value).toBe('Wrong colour on the pill');
    });

    it('the reviews signal reads "1/2 reviews · 1 critical" when merge stops on it', () => {
      // Without a conflict, the reviews are the card's one signal.
      const footer = card('EX-7', 'review').querySelector('.summary-footer') as HTMLElement;
      expect(footer.children.length).toBe(1);
      expect(footer.textContent).toBe('1/2 reviews · 1 critical');
    });
  });

  describe('UXD-2 the "Suitable for cloud" filter', () => {
    beforeAll(async () => {
      const cloudData = JSON.parse(JSON.stringify(data));
      cloudData.features = { ...cloudData.features, cloud: true };
      for (const k of cloudData.columns.queue) if (k.id === 'EX-1' || k.id === 'EX-10') k.cloud = { suitable: true };
      await mount({ version: 'c1', data: cloudData }, { show: ['cloud'] });
    }, 60_000);

    it('a suitable card has exactly one checkbox, the cloud one, after the id and project', () => {
      const c = card('EX-1', 'queue');
      expect(c).not.toBeNull();
      const inputs = c.querySelectorAll('input');
      expect(inputs.length).toBe(1);
      expect(inputs[0].closest('.cloud-select')).not.toBeNull();
      expect(c.querySelector('.mark-box')).toBeNull();
      // The cloud box comes after the metadata in the header, so the id stays first on its line.
      const header = c.querySelector('.summary-header') as HTMLElement;
      expect(header.firstElementChild?.classList.contains('summary-meta')).toBe(true);
      expect(header.lastElementChild?.classList.contains('cloud-select')).toBe(true);
    });
  });
});

// ---- The board chrome and the bulk bar (UX-1); the bulk actions themselves are in queueBoardBulk.test.ts ----
describe('UX-1 the board chrome and the bulk bar (jsdom)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const task = (id: string) => ({
    id,
    title: `Task ${id}`,
    domain: `d${id}`,
    class: 'K',
    value: 5,
    content_min: 90,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: iso,
  });
  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [task('EX-1'), task('EX-2'), task('EX-3')],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const state = {
    version: 'v1',
    data: { ...B.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD) },
  };
  const calls: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const click = async (e: Element | null) => {
    (e as HTMLElement).click();
    await flush();
  };
  const view = async (name: string) => click($(`show-${name}`));

  beforeAll(async () => {
    resetBoardWindow();
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { body?: string }) => {
          calls.push({ path: filePath, body: init?.body ? JSON.parse(init.body) : null });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/bulk')
                  ? { ok: true, changes: [], rules: [], warnings: [], version: 'v1' }
                  : { ok: false, message: 'not in this test' },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('the status line above the columns', () => {
    it('lands on Flat, with no #next-step row anywhere', () => {
      expect($('show-flat').getAttribute('aria-selected')).toBe('true');
      expect(document.getElementById('next-step')).toBeNull();
    });

    it('#focusLine and #stripe are one status line, shown on Flat', () => {
      const line = $('status-line');
      expect(line).not.toBeNull();
      expect(line.contains($('focusLine'))).toBe(true);
      expect(line.contains($('stripe'))).toBe(true);
      expect(line.hidden).toBe(false);
    });

    it('with no focus set the focus part is one small Set focus pill', () => {
      const buttons = [...$('focusLine').querySelectorAll('button')];
      expect(buttons.map((b) => b.textContent)).toEqual(['Set focus']);
      expect(buttons[0].classList.contains('focus-pill')).toBe(true);
      expect($('focusLine').querySelector('.focus-text')).toBeNull();
    });

    it('shows on Project lanes and Dependencies, hides on Focus and Statistics, and never draws #next-step', async () => {
      for (const [name, on] of [
        ['lanes', true],
        ['graph', true],
        ['plan', false],
        ['statistics', false],
        ['flat', true],
      ] as const) {
        await view(name);
        expect($('status-line').hidden, name).toBe(!on);
        expect(document.getElementById('next-step'), name).toBeNull();
      }
    });
  });

  describe('row 2 on Decisions and Checks', () => {
    it('row 2 (the view tabs) is hidden on Decisions and back on the queue', async () => {
      const row2 = document.querySelector('.top-row2') as HTMLElement;
      await click($('show-decisions'));
      expect(row2.hidden).toBe(true);
      expect($('status-line').hidden).toBe(true);
      await click($('room-queue'));
      expect(row2.hidden).toBe(false);
      await view('flat');
    });
  });

  describe('the Search / Go to (Ctrl+K) button', () => {
    it('sits in row 1, names Ctrl+K and opens the palette', async () => {
      const b = $('palette-open');
      expect(b.closest('.top-row1')).not.toBeNull();
      expect(b.textContent).toContain('Search / Go to');
      expect(`${b.title} ${b.getAttribute('aria-keyshortcuts')}`).toContain('Ctrl+K');
      expect($('palette-background').hidden).toBe(true);
      await click(b);
      expect($('palette-background').hidden).toBe(false);
      $('palette').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
      expect($('palette-background').hidden).toBe(true);
    });
  });

  describe('one filter row and one Clear all', () => {
    it('the filter menu says Preset views, not Quick filters', async () => {
      await click($('filter-button'));
      const heads = [...$('filter-menu').querySelectorAll('h3')].map((h) => h.textContent);
      expect(heads).toContain('Preset views');
      expect(heads).not.toContain('Quick filters');
      expect($('filter-button').title).not.toMatch(/Quick filters/);
    });

    it('Clear all empties the search, the checked filters and the quick toggles together', async () => {
      // A checked filter in the open menu, a search and a quick toggle.
      const box = $('filter-menu').querySelector('input[type="checkbox"]') as HTMLInputElement;
      box.click();
      await flush();
      expect($('filter-menu').querySelector('input[type="checkbox"]:checked')).not.toBeNull();
      const search = $('search') as HTMLInputElement;
      search.value = 'EX-1';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await click(document.querySelector('#quick-filters [data-quick="aging"]'));
      expect(document.querySelector('#quick-filters [aria-pressed="true"]')).not.toBeNull();
      // The menu has Clear all (the old Show all and Reset are the same action now), and no Reset.
      await click($('filter-button'));
      const labels = [...$('filter-menu').querySelectorAll('button')].map((b) => b.textContent);
      expect(labels).toContain('Clear all');
      expect(labels).not.toContain('Reset');
      expect(labels).not.toContain('Show all');
      const clear = [...$('filter-menu').querySelectorAll('button')].find((b) => b.textContent === 'Clear all');
      await click(clear ?? null);
      expect(search.value).toBe('');
      expect(document.querySelector('#quick-filters [aria-pressed="true"]')).toBeNull();
      expect(localStorage.getItem('queue-board-quick')).toBe('[]');
      await click($('filter-button'));
      expect($('filter-menu').querySelector('input[type="checkbox"]:checked')).toBeNull();
      await click($('filter-button'));
    });

    it('the filter row has its own Clear all while anything filters, and it clears the quick toggles', async () => {
      expect(document.querySelector('#quick-filters .quick-clear')).toBeNull();
      await click(document.querySelector('#quick-filters [data-quick="gateRed"]'));
      const clear = document.querySelector('#quick-filters .quick-clear') as HTMLElement;
      expect(clear?.textContent).toBe('Clear all');
      await click(clear);
      expect(document.querySelector('#quick-filters [aria-pressed="true"]')).toBeNull();
    });

    it('the search help gives examples such as class:D+', () => {
      expect($('search').title).toContain('class:D+');
    });
  });

  describe('the bulk bar at the bottom on desktop', () => {
    const check = async (id: string) => {
      const box = document.querySelector(`.summary[data-id="${id}"] .mark-box input`) as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
    };

    it('a checked card shows the bottom bar (a toolbar), not the floating menu', async () => {
      await check('EX-1');
      const line = $('optionLine');
      expect(line.hidden).toBe(false);
      expect(line.classList.contains('as-menu')).toBe(false);
      expect(line.querySelector('[role="toolbar"]')).not.toBeNull();
      expect(line.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
      expect(document.body.classList.contains('with-option-line')).toBe(true);
    });

    it('Esc clears the selection and the bar together', async () => {
      // Out of the search box (the filter row's Clear all left the focus there; Esc in a text field is its own).
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
      expect($('optionLine').hidden).toBe(true);
      expect(document.querySelector('.summary.marked')).toBeNull();
    });

    it('the bulk dialog works out the preview by itself 300 ms after the last change', async () => {
      await check('EX-2');
      await click($('optionLine').querySelector('[data-action="label"]'));
      const input = $('bulk-label') as HTMLInputElement;
      const dry = () => calls.filter((c) => c.path.startsWith('/api/bulk') && c.body?.dry === true).length;
      const before = dry();
      // Fake setTimeout only (flush uses setImmediate): the 300 ms debounce runs on the test's clock, not a real wait.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        input.value = 'ux';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        vi.advanceTimersByTime(100);
        input.value = 'uxa';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        vi.advanceTimersByTime(150);
        await flush();
        // Not yet: the last change was 150 ms ago.
        expect(dry()).toBe(before);
        vi.advanceTimersByTime(150);
        await flush();
      } finally {
        vi.useRealTimers();
      }
      expect(dry()).toBe(before + 1);
      expect(calls.filter((c) => c.path.startsWith('/api/bulk')).pop()?.body?.val?.label).toBe('uxa');
    });
  });
});

// ---- The Settings page; the routes behind it are in queueBoardLimitBelow.test.ts ----
describe('The Settings page', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as {
    board: (queue: unknown, option?: unknown) => any;
    settings: (queue: unknown, option?: unknown) => any[];
    settingsGroups: (queue: unknown, option?: unknown) => any;
  };
  const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js');
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
  const { BATCHED_BLOCKER } = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
  /* eslint-enable @typescript-eslint/no-require-imports */

  const uxQueue = { created: new Date(Date.now() - 86_400_000).toISOString(), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
  // A changed row too, so the changed line with its Reset is drawn (state, not help: it stays in sight).
  const uxConfig = KK.merge(KK.STANDARD, { mode: 'full', secretScan: { enabled: false } });
  const uxView = SV.settingsView({ config: uxConfig, queue: uxQueue, migrations: false, publicOnly: true });
  /** One plain row (a switch at its default, no guard, no need) whose help text is taken away. */
  const NO_TEXT = uxView.categories
    .flatMap((c: { rows: any[] }) => c.rows)
    .find((r: any) => r.type === 'onoff' && r.edit === 'set' && !r.hidden && !r.changed && !r.protects && !r.requires?.length && !/^(guidance|checksPanel|board|features|helpers|cloud|limits|proposals)\b/.test(r.key));
  NO_TEXT.explanation = '';
  const HELPER = {
    name: 'reviewer-extra',
    title: 'Extra reviewer',
    source: 'builtin',
    enabled: false,
    text: 'Reads the diff for a second opinion. It costs one more agent run when it hits.',
    when: 'Runs when the task touches the payment folder.',
    fixedIn: [],
  };
  const BARE_HELPER = { name: 'bare', title: 'Bare helper', source: 'builtin', enabled: false, text: 'Does one thing.', when: '', fixedIn: [] };
  const TIDY = { worktrees: 2, branches: 1, size: '5 MB', command: 'ravenseat tidy', at: new Date().toISOString() };

  /** The /api/settings answer, built as queue-board/api/settings.mjs getSettings builds it, with the tidy count pending. */
  function uxAnswer() {
    return {
      ok: true,
      mode: 'full',
      field: T.settings(uxQueue, { migrations: false, mode: 'full' }),
      registry: {
        ...uxView,
        internal: SV.settingsView({ config: uxConfig, queue: uxQueue, migrations: false, rows: R.SETTINGS.filter((r: { key: string }) => !R.isPublic(r.key)) }).categories.flatMap(
          (c: { rows: unknown[] }) => c.rows,
        ),
      },
      guidance: 'guided',
      checksPanel: true,
      usageToday: 0,
      night: { active: false },
      setup: { rules: [], rulesSource: 'docs/orchestration.md' },
      tidy: { pending: true, command: 'ravenseat tidy' },
      helpers: [HELPER, BARE_HELPER],
      autoAccept: PR.boardData(uxConfig.proposals?.autoAccept, uxQueue),
    };
  }

  /** Visible: no hidden ancestor and no closed details on the way up. */
  function visible(n: Element): boolean {
    for (let x: Element | null = n; x; x = x.parentElement) {
      if ((x as HTMLElement).hidden) return false;
      if (x.tagName === 'DETAILS' && !(x as HTMLDetailsElement).open) return false;
    }
    return true;
  }
  /**
   * The help paragraphs a reader sees in a row: not the error, not the changed line (state with Reset), not the value
   * line of a row without a control (.registry-now) and not a list row's entries with where to change them (its control).
   */
  const shownLines = (row: Element) =>
    [...row.querySelectorAll('p')].filter(
      (p) =>
        visible(p) &&
        p.closest('.setting-field, .registry-field') === row &&
        !p.classList.contains('setting-error') &&
        !p.classList.contains('registry-changed-line') &&
        !p.classList.contains('registry-now') &&
        !p.closest('.registry-list'),
    );
  /** Every tab panel and fold open, so each row is looked at as a reader who opened it sees it. */
  const openAll = () => {
    for (const p of document.querySelectorAll('[role=tabpanel]')) (p as HTMLElement).hidden = false;
    for (const d of document.querySelectorAll('details')) (d as HTMLDetailsElement).open = true;
  };

  describe('the limit field offers "Set it anyway" for the below-use refusal (board)', () => {
    const posts: { path: string; body: any }[] = [];
    const protectedPaths = Array.from({ length: 91 }, (_, i) => `src/file-${i + 1}.json`);
    const refusal = { ok: false, belowUse: true, guardConfirmed: false, message: 'maxConcurrent 1 is below what is in use now: 3 running. Fill starts nothing new for it until that drops.' };

    beforeAll(async () => {
      resetBoardWindow();
      mountBoard({ scripts: [] }); // the page and the stubs; the scripts run below, after this block's own fetch
      const w = window as any;
      const queue = { created: new Date(Date.now() - 86_400_000).toISOString(), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] };
      const config = KK.merge(KK.STANDARD, { mode: 'full', protectedPaths, secretScan: { enabled: false } });
      const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
      w.fetch =async (filePath: string, init?: { method?: string; body?: string }) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(init.body ?? '{}');
          posts.push({ path: filePath, body });
          if (filePath === '/api/limit' && body.belowUse !== true) return { ok: false, status: 409, json: async () => refusal };
          return { ok: true, status: 200, json: async () => ({ ok: true, message: 'ok', info: [] }) };
        }
        if (filePath.startsWith('/api/settings'))
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              mode: 'full',
              field: T.settings(queue, { migrations: false, mode: 'full' }),
              registry: T.settingsGroups(queue, { config, migrations: false }),
              usageToday: 0,
              night: { active: false },
              setup: { rules: [], rulesSource: 'docs/orchestration.md' },
              helpers: [],
              autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
            }),
          };
        if (filePath.startsWith('/api/state'))
          return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
        return { ok: true, status: 200, json: async () => ({}) };
      };
      for (const f of ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'])
        (0, eval)(clientSource(f));
      await flush();
      (document.getElementById('settings') as HTMLButtonElement).click();
      await flush();
    }, 60_000);

    it('shows the refusal, and the button resends the value with belowUse: true', async () => {
      const input = document.getElementById('g-maxConcurrent') as HTMLInputElement;
      expect(input).not.toBeNull();
      const field = input.closest('.setting-field') as HTMLElement;
      input.value = '1';
      (input.parentElement!.querySelector('button') as HTMLButtonElement).click();
      await flush();
      const error = field.querySelector('.setting-error') as HTMLElement;
      expect(error.hidden).toBe(false);
      expect(error.textContent).toContain('is below what is in use now: 3 running');
      const again = error.querySelector('button.limit-below-use') as HTMLButtonElement;
      expect(again?.textContent).toBe('Set it anyway');
      expect(document.activeElement).toBe(again);
      again.click();
      await flush();
      expect(posts.filter((p) => p.path === '/api/limit')).toEqual([
        { path: '/api/limit', body: { name: 'maxConcurrent', val: '1' } },
        { path: '/api/limit', body: { name: 'maxConcurrent', val: '1', belowUse: true } },
      ]);
    });

    // BOARD-SETTINGS-1: the same page. The board has no field for a list, so "saving" is a save of another setting: it
    // sends that setting alone, and the folded list is whole after the redraw.
    it('a list of 91 shows five and Show all 91; a save sends no list and keeps all 91', async () => {
      const list = () => document.querySelector('[data-key="protectedPaths"] .registry-list') as HTMLElement;
      const entries = () => [...list().querySelectorAll('.ll-row')].map((r) => r.textContent);
      const all = () => [...list().querySelectorAll('button')].find((b) => b.textContent === 'Show all 91');
      expect(entries()).toEqual(protectedPaths.slice(0, 5));
      expect(all()).toBeDefined();
      const before = list();
      posts.length = 0;
      const input = document.getElementById('g-maxConcurrent') as HTMLInputElement;
      input.value = '3';
      (input.parentElement!.querySelector('button') as HTMLButtonElement).click();
      await flush();
      (document.querySelector('button.limit-below-use') as HTMLButtonElement).click(); // this page's server asks first
      await flush();
      expect(posts).toHaveLength(2);
      expect(JSON.stringify(posts)).not.toContain('protected');
      expect(list()).not.toBe(before);
      all()!.click();
      expect(entries()).toEqual(protectedPaths);
    });

    it('Settings opens with the banner on one line, and the two links under the tabs and in no fold', async () => {
      const banner = document.getElementById('settings-weakened') as HTMLElement;
      expect(banner.querySelector('.settings-weakened-title')?.textContent).toMatch(/weaker than the default$/);
      expect(banner.querySelector('ul')!.hidden).toBe(true);
      const tabs = document.querySelector('.settings-tabs') as HTMLElement;
      expect(tabs.nextElementSibling?.className).toBe('settings-links');
      for (const id of ['settings-open-safety', 'settings-open-plugins']) {
        const link = tabs.nextElementSibling!.querySelector(`#${id}`)!;
        expect(link.closest('details, [role=tabpanel]')).toBeNull();
      }
      const search = document.getElementById('settings-search') as HTMLInputElement;
      search.value = 'jira';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.waitFor(() => expect(document.querySelector('[data-section="plugins"] a')).not.toBeNull());
      (document.querySelector('[data-section="plugins"] a') as HTMLElement).click();
      await flush();
      expect(document.querySelector('#board h2')?.textContent).toBe('Ravenseat Plugins');
    });
  });

  describe('BOARD-SETTINGS-UX-1 Settings rows (board)', () => {
    const calls: string[] = [];
    let settingsFails = false;

    beforeAll(async () => {
      resetBoardWindow();
      mountBoard({
        scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
        before: () => {
          const state = { version: 'v1', data: { ...T.board(uxQueue), gitError: null, logo: false, update: null } };
          (window as any).fetch = async (filePath: string) => {
            if (filePath.startsWith('/api/settings')) {
              calls.push(filePath);
              if (settingsFails) return { ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the settings (EACCES).' }) };
              if (filePath.includes('part=tidy')) return { ok: true, status: 200, json: async () => ({ ok: true, tidy: TIDY }) };
              return { ok: true, status: 200, json: async () => uxAnswer() };
            }
            if (filePath.startsWith('/api/state'))
              return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
            return { ok: true, status: 200, json: async () => ({}) };
          };
        },
      });
      await flush();
      (document.getElementById('settings') as HTMLButtonElement).click();
      await flush();
    }, 60_000);

    it('acceptance 1: every registry row has its name and its control, and at most one short help line in sight', () => {
      openAll();
      const rows = [...document.querySelectorAll('.registry-field')];
      expect(rows.length).toBeGreaterThan(20);
      for (const row of rows) {
        const key = row.getAttribute('data-key') ?? '';
        expect(R.rowFor(key), key).toBeTruthy();
        expect(row.querySelector('label, .registry-title')?.textContent, key).toBeTruthy();
        expect(row.querySelector('input, select, textarea, .registry-now, .registry-list'), key).not.toBeNull();
        const lines = shownLines(row);
        expect(lines.length, `${key}: ${lines.map((p) => p.textContent).join(' | ')}`).toBeLessThanOrEqual(1);
        for (const p of lines) expect((p.textContent ?? '').length, `${key}: ${p.textContent}`).toBeLessThanOrEqual(200);
      }
    });

    it('acceptance 1: the own sections (Guidance, Checks, Helper agents, Auto-accept) show one short line each', () => {
      openAll();
      for (const id of ['setting-guidance', 'setting-checks', 'setting-helpers', 'setting-auto-accept']) {
        const section = document.getElementById(id)?.closest('section') as HTMLElement;
        expect(section, id).toBeTruthy();
        const own = [...section.querySelectorAll('p.setting-explanation')].filter((p) => visible(p) && !p.closest('.setting-field'));
        expect(own.length, id).toBeLessThanOrEqual(1);
        for (const p of own) expect((p.textContent ?? '').length, `${id}: ${p.textContent}`).toBeLessThanOrEqual(200);
      }
      for (const row of document.querySelectorAll('.helper-row')) expect(shownLines(row).length, row.getAttribute('data-helper') ?? '').toBeLessThanOrEqual(1);
    });

    it('acceptance 2: a native "?" button opens the fold; Escape closes it and gives focus back', () => {
      const row = document.querySelector('.registry-field[data-key="secretScan.enabled"]') as HTMLElement;
      expect(row).not.toBeNull();
      const button = row.querySelector('.registry-help-toggle') as HTMLButtonElement;
      expect(button.tagName).toBe('BUTTON');
      expect(button.type).toBe('button');
      expect(button.tabIndex).toBe(0);
      const region = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
      expect(region.hidden).toBe(true);
      expect(button.getAttribute('aria-expanded')).toBe('false');
      // Enter and Space on a native button fire its click.
      button.click();
      expect(region.hidden).toBe(false);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(region.textContent).toMatch(/Protects against:/);
      region.querySelector('p')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(region.hidden).toBe(true);
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
      button.click();
      // Focus came back to the button, so its tooltip shows: the first Escape only hides that (board/tips.js, capture),
      // the next one closes the fold.
      expect(document.querySelector('[role="tooltip"]:not([hidden])')).not.toBeNull();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.querySelector('[role="tooltip"]:not([hidden])')).toBeNull();
      expect(region.hidden).toBe(false);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(region.hidden).toBe(true);
    });

    it('acceptance 2: an own section folds its help the same way (Helper agents)', () => {
      const section = document.getElementById('setting-helpers')?.closest('section') as HTMLElement;
      const button = section.querySelector('.settings-section-head .registry-help-toggle') as HTMLButtonElement;
      expect(button).not.toBeNull();
      const region = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
      expect(region.hidden).toBe(true);
      button.click();
      expect(region.textContent).toMatch(/approved it for the file as it is now/);
      button.click();
      expect(region.hidden).toBe(true);
    });

    it("acceptance 3: every sentence of a row's explanation, what it protects against and its default stay in the row", () => {
      for (const c of uxView.categories)
        for (const r of c.rows) {
          const row = document.querySelector(`.registry-field[data-key="${r.key}"]`);
          if (!row) continue; // drawn in its own section: the next tests
          const all = (row.textContent ?? '').replace(/\s+/g, ' ');
          for (const s of String(r.explanation ?? '').split(/(?<=[.!?])\s+(?=[A-Z"'(`])/).filter(Boolean))
            expect(all, `${r.key}: ${s}`).toContain(s.replace(/\s+/g, ' ').trim());
          if (r.protects) expect(all, r.key).toContain(`Protects against: ${r.protects}`);
          expect(all, r.key).toMatch(r.changed ? /Changed from the default/ : /default: /);
        }
    });

    it('acceptance 3: every row is drawn under its own registry key, and a public row is never dropped', () => {
      const drawn = new Set([...document.querySelectorAll('.registry-field')].map((x) => x.getAttribute('data-key')));
      for (const key of drawn) expect(R.rowFor(key), String(key)).toBeTruthy();
      // The keys with their own section in the gear (board/settings.js OWN_SECTION and ownSection).
      const ownSection = (k: string) =>
        ['guidance', 'checksPanel.mode', 'board.mascot', 'features.cloud', 'helpers'].includes(k) ||
        k.startsWith('proposals.autoAccept.') ||
        k.startsWith('cloud.');
      for (const c of uxView.categories) for (const r of c.rows) expect(drawn.has(r.key) || ownSection(r.key), r.key).toBe(true);
    });

    it('acceptance 3: the own sections keep their whole text (Guidance, Checks, Helper agents, Auto-accept, a helper row)', () => {
      const text = (id: string) => (document.getElementById(id)?.closest('section')?.textContent ?? '').replace(/\s+/g, ' ');
      expect(text('setting-guidance')).toContain('If no check is set up, nothing reminds you.');
      expect(text('setting-checks')).toContain('Guidance in the Board & Interface tab stops other advice.');
      expect(text('setting-helpers')).toContain('a later change to the file turns it off.');
      expect(text('setting-auto-accept')).toContain('or protected paths, whatever is set here.');
      const helper = document.querySelector('[data-helper="reviewer-extra"]')?.textContent ?? '';
      for (const s of [...HELPER.text.split(/(?<=\.) /), HELPER.when]) expect(helper).toContain(s);
    });

    it('a row with no more help shows no "?" and no empty fold', () => {
      const bare = document.querySelector('[data-helper="bare"]') as HTMLElement;
      expect(bare).not.toBeNull();
      expect(bare.querySelector('.registry-help-toggle')).toBeNull();
      expect(bare.querySelector('.registry-more')).toBeNull();
    });

    // autonomi-RV16: a registry row always has its default and where it is saved, so its "?" opens those and nothing blank.
    it('a registry row with an empty explanation draws no blank help line; its "?" holds only the default and where it is saved', () => {
      const row = document.querySelector(`.registry-field[data-key="${NO_TEXT.key}"]`) as HTMLElement;
      expect(row).not.toBeNull();
      expect(shownLines(row).filter((p) => !p.closest('.registry-more'))).toEqual([]);
      const fold = row.querySelector('.registry-more') as HTMLElement;
      expect([...fold.querySelectorAll('p')].map((p) => p.className)).toEqual(['setting-meta']);
      expect(fold.textContent).toMatch(/^default: ./);
      for (const p of row.querySelectorAll('p:not(.setting-error)')) expect((p.textContent ?? '').trim()).not.toBe('');
    });

    it('a row that can weaken a guard keeps what off costs, what it protects against and what it needs in its fold', () => {
      const rows = uxView.categories.flatMap((c: { rows: any[] }) => c.rows);
      const inFold = (key: string, sel: string) => document.querySelector(`.registry-field[data-key="${key}"] .registry-more ${sel}`);
      const seen = { off: 0, protects: 0, requires: 0 };
      for (const r of rows) {
        if (!document.querySelector(`.registry-field[data-key="${r.key}"] .registry-help-toggle`)) continue;
        if (r.key.startsWith('limits.')) continue; // drawn by settingField
        if (r.protects && ++seen.protects) expect(inFold(r.key, '.registry-protects'), r.key).not.toBeNull();
        if (r.requires?.length && ++seen.requires) expect(inFold(r.key, '.registry-requires'), r.key).not.toBeNull();
        if (r.canWeaken && / Off: /.test(r.explanation) && ++seen.off) expect(inFold(r.key, '.registry-off')?.textContent, r.key).toMatch(/^Off/);
      }
      for (const [k, n] of Object.entries(seen)) expect(n, k).toBeGreaterThan(0);
    });

    it('the batch-queue reason is said in words on the Timeline', () => {
      // The board's scripts are strict, so an eval leaves no global: the helper (board/longlist.js, whose other reasons
      // boardLongList.test.ts tests) with the real reason from logic/base.js.
      const inWords = new Function(`${clientSource('board/longlist.js')}; return reasonInWords;`)() as (reason: unknown) => string;
      const said = inWords(BATCHED_BLOCKER);
      expect(said).toMatch(/^In the batch queue: it starts packed into one track/);
      expect(said).not.toMatch(/ravenseat|--json|\{/);
    });

    it('the rows are drawn before the tidy count; the count fills in from /api/settings?part=tidy', () => {
      expect(calls[0]).toBe('/api/settings');
      expect(calls.indexOf('/api/settings?part=tidy')).toBeGreaterThan(0);
      const tidy = document.querySelector('[data-part="tidy"]') as HTMLElement;
      expect(tidy.textContent).toMatch(/2 merged, clean worktree\(s\) \(5 MB\) and 1 merged branch/);
    });

    it('a failing settings answer shows the error state, never an empty list', async () => {
      settingsFails = true;
      try {
        (document.getElementById('settings') as HTMLButtonElement).click(); // closes
        (document.getElementById('settings') as HTMLButtonElement).click(); // opens again
        await flush();
        const panel = document.getElementById('panel') as HTMLElement;
        expect(panel.textContent).toMatch(/Could not read the settings: Could not read the settings \(EACCES\)\./);
        expect(panel.querySelector('.registry-field')).toBeNull();
      } finally {
        settingsFails = false;
      }
    });
  });

  describe('BOARD-SETTINGS-SPEED-2 Settings fills in the statistics after the rows (board)', () => {
    const calls: string[] = [];
    /** The pending ?part=stats answers, resolved by the tests. */
    const waiting: { resolve: (v: any) => void }[] = [];

    beforeAll(async () => {
      resetBoardWindow();
      mountBoard({
        scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
        before: () => {
          const state = { version: 'v1', data: { ...T.board(uxQueue), gitError: null, logo: false, update: null } };
          (window as any).fetch = async (filePath: string) => {
            if (filePath.startsWith('/api/settings')) {
              calls.push(filePath);
              if (filePath.includes('part=stats')) return new Promise((resolve) => waiting.push({ resolve }));
              if (filePath.includes('part=tidy')) return { ok: true, status: 200, json: async () => ({ ok: true, tidy: TIDY }) };
              return { ok: true, status: 200, json: async () => ({ ...uxAnswer(), usageToday: null, stats: { pending: true } }) };
            }
            if (filePath.startsWith('/api/state'))
              return { ok: true, status: 200, json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state) };
            return { ok: true, status: 200, json: async () => ({}) };
          };
        },
      });
      await flush();
    }, 60_000);

    const usage = () => document.querySelector('[data-part="usage-today"]')?.textContent;
    const setupText = () => document.querySelector('[data-part="setup"]')?.textContent ?? '';
    const reopen = async () => {
      const gear = document.getElementById('settings') as HTMLButtonElement;
      if (document.querySelector('[data-part="setup"]')) gear.click(); // closes
      gear.click();
      await flush();
    };

    it('the rows show at once with "loading", then today\'s usage and the models fill in', async () => {
      await reopen();
      expect(calls[0]).toBe('/api/settings');
      expect(calls).toContain('/api/settings?part=stats');
      expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
      expect(usage()).toBe('used today: loading …');
      expect(setupText()).toContain('Model in the last tracks');
      expect(setupText()).toContain('loading …');
      waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 2.5, models: [{ model: 'opus', count: 4 }] }) });
      await flush();
      expect(usage()).toMatch(/^used today: .*2\.5/);
      expect(setupText()).toContain('opus (4)');
    });

    it('a failing ?part=stats shows its error in both places; the rest of the panel stays usable', async () => {
      await reopen();
      waiting.shift()!.resolve({ ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the statistics (EACCES).' }) });
      await flush();
      expect(usage()).toMatch(/^used today: could not read it \(.*EACCES/);
      expect(setupText()).toMatch(/could not read it \(.*EACCES/);
      expect(document.querySelectorAll('.registry-field').length).toBeGreaterThan(20);
      expect((document.getElementById('g-maxConcurrent') as HTMLInputElement | null)?.disabled ?? false).toBe(false);
    });

    it('a part that comes after a reload is left alone: the newer load wins', async () => {
      await reopen();
      const old = waiting.shift()!;
      await reopen();
      old.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 99, models: [{ model: 'stale', count: 1 }] }) });
      await flush();
      expect(usage()).toBe('used today: loading …');
      expect(setupText()).not.toContain('stale');
      waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, usageToday: 3, models: [] }) });
      await flush();
      expect(usage()).toMatch(/^used today: .*3/);
      expect(setupText()).toContain('not logged yet');
    });

    // SETTINGS-STATS-WAIT-1: the last figures come at once, marked, and the page asks again until the new ones are ready.
    const answer = (body: object) => waiting.shift()!.resolve({ ok: true, status: 200, json: async () => ({ ok: true, ...body }) });
    const asks = () => calls.filter((c) => c.includes('part=stats')).length;
    const old = [{ model: 'opus', count: 4 }];
    /** Runs `test` with the page's timers in hand (setImmediate, which flush uses, stays real). */
    const withTimers = async (test: () => Promise<void>) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await test();
      } finally {
        vi.useRealTimers();
      }
    };

    it('figures being updated show with an updating mark, and the new ones replace them when they are ready', () =>
      withTimers(async () => {
        await reopen();
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        expect(usage()).toMatch(/^used today: .*2\.50 \(updating …\)$/);
        expect(setupText()).toContain('opus (4) (updating …)');
        const before = asks();
        vi.advanceTimersByTime(10_000);
        await flush();
        expect(asks()).toBe(before + 1);
        answer({ usageToday: 4.25, models: [{ model: 'opus', count: 5 }] });
        await flush();
        expect(usage()).toMatch(/^used today: .*4\.25$/);
        expect(setupText()).toContain('opus (5)');
        expect(setupText()).not.toContain('updating');
        vi.advanceTimersByTime(60_000);
        await flush();
        expect(asks()).toBe(before + 1);
      }));

    it('figures from another day (usage null) say updating, never an amount', () =>
      withTimers(async () => {
        await reopen();
        answer({ usageToday: null, models: old, updating: true });
        await flush();
        expect(usage()).toBe('used today: updating …');
        expect(setupText()).toContain('opus (4) (updating …)');
      }));

    it('figures kept after a failed build say why, and a failed ask keeps the last figures', () =>
      withTimers(async () => {
        await reopen();
        answer({ usageToday: 2.5, models: old, stale: { error: 'worker stopped', since: '2026-12-20T10:00:00Z' } });
        await flush();
        expect(usage()).toMatch(/2\.50 \(not updated: worker stopped\)$/);
        expect(setupText()).toContain('opus (4) (not updated: worker stopped)');
        await reopen();
        answer({ usageToday: null, models: old, stale: { error: 'worker stopped' } });
        await flush();
        expect(usage()).toBe('used today: not known (not updated: worker stopped)');
        await reopen();
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        vi.advanceTimersByTime(10_000);
        await flush();
        waiting.shift()!.resolve({ ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the statistics (EACCES).' }) });
        await flush();
        expect(usage()).toMatch(/2\.50 \(not updated: .*EACCES/);
        expect(setupText()).toContain('opus (4) (not updated: ');
      }));

    it('a closed Settings asks no more', () =>
      withTimers(async () => {
        await reopen();
        answer({ usageToday: 2.5, models: old, updating: true });
        await flush();
        const before = asks();
        (document.getElementById('settings') as HTMLButtonElement).click(); // closes
        vi.advanceTimersByTime(60_000);
        await flush();
        expect(asks()).toBe(before);
      }));

    // SETTINGS-POLL-CAP-1: figures that keep updating are asked for less and less often, and never from a hidden tab.
    it('the wait between asks grows to a fixed maximum while the figures keep updating, and the mark stays', () =>
      withTimers(async () => {
        await reopen();
        const waits: number[] = [];
        for (let n = 0; n < 8; n++) {
          answer({ usageToday: 2.5, models: old, updating: true });
          await flush();
          expect(usage()).toMatch(/updating …/);
          const before = asks();
          let s = 0;
          while (asks() === before && s < 200) {
            vi.advanceTimersByTime(1000);
            s += 1;
          }
          waits.push(s);
          await flush();
        }
        expect(waits).toEqual([4, 4, 4, 8, 16, 32, 60, 60]);
        answer({ usageToday: 3, models: old });
        await flush();
        expect(usage()).not.toMatch(/updating/);
      }));

    it('a hidden tab asks nothing while the figures update; shown again it asks once, at once', () =>
      withTimers(async () => {
        const show = async (hidden: boolean) => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
          document.dispatchEvent(new Event('visibilitychange'));
          await flush();
        };
        try {
          await reopen();
          answer({ usageToday: 2.5, models: old, updating: true });
          await flush();
          const before = asks();
          // Hidden and shown again before the wait is over: the wait goes on, no extra ask.
          await show(true);
          await show(false);
          expect(asks()).toBe(before);
          await show(true);
          vi.advanceTimersByTime(600_000);
          await flush();
          expect(asks()).toBe(before);
          expect(usage()).toMatch(/2\.50 \(updating …\)$/);
          await show(false);
          expect(asks()).toBe(before + 1);
          answer({ usageToday: 2.5, models: old, updating: true });
          await flush();
          // Closed while hidden: showing the tab asks nothing.
          await show(true);
          vi.advanceTimersByTime(60_000);
          await flush();
          (document.getElementById('settings') as HTMLButtonElement).click(); // closes
          await show(false);
          expect(asks()).toBe(before + 1);
        } finally {
          delete (document as any).hidden;
        }
      }));
  });
});

// BOARD-DECIDE-LIST-1: Decisions in a PC window below 1200 px. The list with its filters comes first, a click opens one
// card and never answers it, and a half-written answer is kept. Then the long lists of the room (board/longlist.js).
// The width is what matchMedia answers. The rules alone are in boardDecideList.test.ts.
describe('BOARD-DECIDE-LIST-1 Decisions in a narrow window, and its long lists', () => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const base = () => ({
    ...T.board({ created: ago(0), limits: {}, tasks: [], projects: {}, areas: {}, question: [], resolutions: [], changelog: [] }),
    gitError: null,
    logo: false,
    features: KK.features(KK.STANDARD),
  });
  /** A question; `min` minutes old, so the list (newest first) has them in the order given. */
  const ask = (sp: string, min: number) => ({
    sp,
    type: 'question',
    text: `Text of ${sp}?`,
    recommendation: 'A',
    choices: [{ label: 'A', recommended: true }, { label: 'B' }],
    direct: [],
    count: 0,
    minutes: 0,
    focus: null,
    added_at: ago(min),
  });
  const room = (ids: string[], extra: object = {}) => {
    const data = base();
    return { ...data, ...extra, inbox: { ...data.inbox, question: ids.map((id, i) => ask(id, i + 1)), count: ids.length } };
  };
  const proposals = (ids: string[]) => {
    const task = (id: string) => ({ id, title: `Task ${id}`, domain: 'ui', class: 'K', status: 'proposed', depends_on: [], waiting_on: [], owned_files: [], added_at: ago(60) });
    return { ...base(), ...T.board({ created: ago(0), limits: {}, tasks: ids.map(task), projects: {}, areas: {}, question: [], resolutions: [], changelog: [] }) };
  };

  const state = { version: 'v0', data: room([]) as any };
  let sinceAnswer: any = { on: false };
  const posts: { path: string; body: any }[] = [];
  let width = 960;
  const media: { query: string; fns: (() => void)[] }[] = [];
  const matches = (query: string) => {
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    return (!!min || !!max) && (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
  };
  const resize = async (to: number) => {
    const before = media.map((m) => matches(m.query));
    width = to;
    media.forEach((m, i) => before[i] !== matches(m.query) && m.fns.forEach((f) => f()));
    await flush();
  };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const q = (s: string) => document.querySelector(s) as HTMLElement | null;
  const all = (s: string) => [...document.querySelectorAll(s)] as HTMLElement[];
  const cards = () => all('.decide-card').map((c) => c.dataset.key);
  const rows = () => all('.decide-inbox-row').map((r) => r.dataset.row);
  const row = (id: string) => q(`.decide-inbox-row[data-row="decide:${id}"]`)!;
  const field = () => document.getElementById('decide-text') as HTMLTextAreaElement | null;
  const press = async (s: string) => {
    q(s)!.click();
    await flush();
  };
  const BACK = '[data-focus="decide-back"]';
  const NEXT = '[data-focus="decide-next"]';
  const key = async (k: string) => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    await flush();
  };
  let versions = 0;
  const poll = async (data: any) => {
    state.version = `v${++versions}`;
    state.data = data;
    window.dispatchEvent(new Event('focus'));
    await flush();
  };
  /** Opens the room anew with this data at this width. */
  const enter = async (data: any, at = 960) => {
    await press('#room-queue');
    await resize(at);
    await poll(data);
    posts.length = 0;
    await press('#show-decisions');
  };
  const write = (text: string) => {
    field()!.value = text;
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  };

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        const w = window as any;
        w.matchMedia = (query: string) => {
          const m = { query, fns: [] as (() => void)[] };
          media.push(m);
          return {
            get matches() {
              return matches(query);
            },
            addEventListener: (_: string, f: () => void) => m.fns.push(f),
            removeEventListener() {},
          };
        };
        w.fetch = async (path: string, init: any = {}) => {
          if (init.method === 'POST') posts.push({ path, body: JSON.parse(init.body ?? 'null') });
          const answer = path.startsWith('/api/state')
            ? path.includes(`version=${state.version}`)
              ? { version: state.version, unchanged: true }
              : state
            : path.startsWith('/api/since')
              ? sinceAnswer
              : { ok: true, message: 'ok', info: [] };
          return { ok: true, status: 200, json: async () => answer };
        };
      },
    });
    await flush();
  }, 60_000);
  afterAll(() => resetBoardWindow());

  describe('Below 1200 px: the list first, one card at a time', () => {
    it('shows the list with its filters and no card; a click opens that one card', async () => {
      await enter(room(['A-1', 'A-2', 'A-3']));
      expect(rows()).toEqual(['decide:A-1', 'decide:A-2', 'decide:A-3']);
      expect(all('.decide-inbox-tabs button').map((b) => b.textContent)).toEqual(['All 3', 'Decide 3']);
      expect(cards()).toEqual([]);
      // The list stands right after the head, before everything else in the room.
      expect(q('.decide-head')!.nextElementSibling).toBe(q('.decide-inbox'));
      await press('[data-row="decide:A-2"]');
      expect(cards()).toEqual(['decide:A-2']);
      expect(rows()).toEqual([]);
      expect((document.activeElement as HTMLElement).dataset.key).toBe('decide:A-2');
    });

    it('Next goes on in the order of the list and stops at the last; Back returns to the row', async () => {
      await enter(room(['B-1', 'B-2', 'B-3']));
      await press('[data-row="decide:B-2"]');
      expect(q('.decide-one')!.textContent).toContain('2 of 3');
      await press(NEXT);
      expect(cards()).toEqual(['decide:B-3']);
      expect((q(NEXT) as HTMLButtonElement).disabled).toBe(true);
      await press(BACK);
      expect(cards()).toEqual([]);
      expect(document.activeElement).toBe(row('B-3'));
    });

    it('j and k move in the list, and from card to card when one is open', async () => {
      await enter(room(['C-1', 'C-2']));
      row('C-1').focus();
      await key('j');
      expect(document.activeElement).toBe(row('C-2'));
      await press('[data-row="decide:C-2"]');
      await key('k');
      expect(cards()).toEqual(['decide:C-1']);
    });

    it('from 1200 px the list stands beside all the cards, as before', async () => {
      await enter(room(['D-1', 'D-2']), 1440);
      expect(rows()).toHaveLength(2);
      expect(cards()).toHaveLength(2);
      expect(q(BACK)).toBeNull();
      expect(q('.decide')!.contains(q('.decide-inbox'))).toBe(false);
    });

    it('a link to one question, from a task that waits on it, opens that question', async () => {
      const task = { id: 'W-1', title: 'Waits', domain: 'ui', class: 'K', status: 'waiting', depends_on: [], waiting_on: ['E-2'], owned_files: [], added_at: ago(60) };
      const board = T.board({ created: ago(0), limits: {}, tasks: [task], projects: {}, areas: {}, question: { 'E-2': { text: 'Text of E-2?' } }, resolutions: {}, changelog: [] });
      await enter({ ...room([]), ...board, inbox: room(['E-1', 'E-2']).inbox });
      await press('#room-queue');
      all('.summary-button').find((b) => b.textContent!.includes('Waits'))!.click();
      await flush();
      all('#panel .link-button').find((b) => b.title === 'Open the question in Decisions')!.click();
      await flush();
      expect(cards()).toEqual(['decide:E-2']);
      expect((document.activeElement as HTMLElement).dataset.key).toBe('decide:E-2');
      // The tab again: the open card stays.
      await press('#show-decisions');
      expect(cards()).toEqual(['decide:E-2']);
    });

    it('many can still be approved at once, from the list', async () => {
      await enter(proposals(['EX-1', 'EX-2', 'EX-3']));
      expect(cards()).toEqual([]);
      await press('.decide-inbox [data-focus="select:approve:EX-2"]');
      expect(cards()).toEqual([]);
      expect(q('[data-focus="bulk:approve"]')!.textContent).toBe('Approve selected (1)');
      await press('[data-focus="bulk:approve"]');
      expect(posts.map((p) => p.body)).toContainEqual({ type: 'approve', ids: ['EX-2'] });
    });
  });

  describe('Opening a card never answers it', () => {
    const answered = () => posts.length > 0 || !document.getElementById('undo-message')!.hidden;

    it('a click, a double click and Next send nothing', async () => {
      await enter(room(['F-1', 'F-2', 'F-3']));
      await press('[data-row="decide:F-1"]');
      // The second click of a double click lands on what the card has put under the pointer: an answer button.
      q('.decide-options button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
      await flush();
      expect(cards()).toEqual(['decide:F-1']);
      await press(NEXT);
      expect(cards()).toEqual(['decide:F-2']);
      expect(answered()).toBe(false);
    });

    it('a number key or Enter in the list answers nothing, also with the focus on the page', async () => {
      await enter(room(['G-1', 'G-2']));
      row('G-1').focus();
      await key('1');
      (document.activeElement as HTMLElement).blur();
      await key('1');
      await key('Enter');
      expect(rows()).toHaveLength(2);
      expect(answered()).toBe(false);
    });

    it('an answer on the open card works as before: it leaves the list, the next one opens, u takes it back', async () => {
      await enter(room(['H-1', 'H-2', 'H-3']));
      await press('[data-row="decide:H-1"]');
      await key('1');
      expect(cards()).toEqual(['decide:H-2']);
      expect(q('.decide-notice')).toBeNull();
      await key('u');
      expect(cards()).toEqual(['decide:H-1']);
      expect(posts).toEqual([]);
    });
  });

  describe('A half-written answer is kept', () => {
    it('to the list and back, also after another card was open', async () => {
      await enter(room(['I-1', 'I-2']));
      await press('[data-row="decide:I-1"]');
      await press('.decide-other');
      write('half a sent');
      await press(BACK);
      await press('[data-row="decide:I-2"]');
      await press('.decide-other');
      expect(field()!.value).toBe('');
      write('other text');
      await press(BACK);
      await press('[data-row="decide:I-1"]');
      expect(field()!.value).toBe('half a sent');
      await press(NEXT);
      expect(field()!.value).toBe('other text');
    });

    it('through a redraw, in the card and from the list', async () => {
      await enter(room(['J-1', 'J-2']));
      await press('[data-row="decide:J-1"]');
      await press('.decide-other');
      write('keep me');
      await poll(room(['J-1', 'J-2', 'J-3']));
      expect(field()!.value).toBe('keep me');
      field()!.blur();
      await poll(room(['J-1', 'J-2']));
      expect(field()!.value).toBe('keep me');
      await press(BACK);
      await poll(room(['J-1', 'J-2', 'J-3']));
      expect(cards()).toEqual([]);
      await press('[data-row="decide:J-1"]');
      expect(field()!.value).toBe('keep me');
    });

    it('through a change of width, with the same card open', async () => {
      await enter(room(['K-1', 'K-2']));
      await press('[data-row="decide:K-2"]');
      await press('.decide-other');
      write('wide and narrow');
      await resize(1440);
      expect(cards()).toHaveLength(2);
      expect(field()!.value).toBe('wide and narrow');
      await resize(960);
      expect(cards()).toEqual(['decide:K-2']);
      expect(field()!.value).toBe('wide and narrow');
    });
  });

  describe('Failure paths', () => {
    it('the open question is answered elsewhere: back to the list with one line, and no other card opens', async () => {
      await enter(room(['L-1', 'L-2']));
      await press('[data-row="decide:L-1"]');
      await press('.decide-other');
      write('my unsent words');
      expect(document.activeElement).toBe(field());
      await poll(room(['L-2']));
      expect(cards()).toEqual([]);
      expect(rows()).toEqual(['decide:L-2']);
      expect(all('.decide-notice')).toHaveLength(1);
      expect(q('.decide-notice')!.textContent).toContain('L-1 was answered or closed elsewhere');
      expect(q('.decide-notice')!.textContent).toContain('my unsent words');
      await press('[data-row="decide:L-2"]');
      expect(q('.decide-notice')).toBeNull();
    });

    it('one question only opens at once; one that is left in a list on screen does not', async () => {
      await enter(room(['M-1']));
      expect(cards()).toEqual(['decide:M-1']);
      expect(q(BACK)).toBeNull();
      await enter(room(['M-2', 'M-3']));
      await poll(room(['M-3']));
      expect(rows()).toEqual(['decide:M-3']);
      expect(cards()).toEqual([]);
    });

    it('no questions: the empty state', async () => {
      await enter(room([]));
      expect(q('.inbox-empty')!.textContent).toContain('Nothing waiting on you');
      expect([cards(), rows()]).toEqual([[], []]);
    });
  });

  describe('The long lists', () => {
    const event = (kind: string, i: number, fail = false) => ({ kind, time: ago(i), task: `${kind}-${i}`, text: `${kind}-${i} ${kind}`, fail });
    const decided = Array.from({ length: 14 }, (_, i) => ({ at: ago(i), verb: 'decide', id: `DONE-${i}`, what: `Answer ${i}` }));
    const forYou = Array.from({ length: 12 }, (_, i) => ({ at: ago(i), id: `FOR-${i}`, what: `What ${i}`, category: 'Auto', who: 'The pulse', why: 'a rule', undo: `ravenseat undo FOR-${i}` }));
    const texts = (s: string) => all(s).map((b) => b.textContent);

    beforeAll(async () => {
      const events = [
        ...Array.from({ length: 24 }, (_, i) => event('merged', i)),
        event('question', 30),
        event('gate-red', 31, true),
        event('started', 32),
      ];
      sinceAnswer = {
        on: true,
        default_choice: 'last-seen',
        window: { used: 'last-seen', from: Date.now() - 3_600_000, text: 'since 10:00' },
        summary: { empty: false, counts: { merged: 24, recovered: 0, blocked: 0, waiting: 0, spend_usd: null }, events, total_events: events.length, more: 0 },
        decided,
        decided_for_you: forYou,
      };
      await enter(room(['N-1', 'N-2']), 1440);
      await flush();
      await press('.since-expand');
    });

    it('Since last seen is grouped by kind, 10 first, and Show all brings every event', async () => {
      expect(texts('.since .ll-head .fold-button')).toEqual(['Waiting or blocked (1)', 'Failed (1)', 'Merged (24)', 'Other (1)']);
      expect(all('.since .since-event')).toHaveLength(12);
      all('.since .ll-more').find((b) => b.textContent!.startsWith('Show all 24'))!.click();
      all('.since .ll-head .fold-button').at(-1)!.click();
      await flush();
      expect(all('.since .since-event')).toHaveLength(27);
      // A redraw keeps what is open.
      await poll(room(['N-1', 'N-2']));
      expect(all('.since .since-event')).toHaveLength(27);
    });

    it('the Decided lists show 10 first, then all; a poll leaves the focus in the list', async () => {
      expect(all('.decide-done .decide-done-row')).toHaveLength(10);
      expect(all('.decide-for .decide-for-item')).toHaveLength(10);
      (q('.decide-for') as HTMLDetailsElement).open = true;
      all('.decide-for .ll-more').find((b) => b.textContent!.startsWith('Show all 12'))!.click();
      expect(all('.decide-for .decide-for-item')).toHaveLength(12);
      const at = () => (document.activeElement as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
      const was = at();
      expect(was).toContain('FOR-10');
      await poll(room(['N-1', 'N-2']));
      expect(at()).toBe(was);
    });
  });
});

// ---- The other coding clients (CLIENTS-UI-1, board/clients.js): Settings > Other clients, and the client choice in Add
// task and the Edit form. The rows are the server's own (lib/clientPresence.js clientRows, with an empty home folder);
// only whether a client is installed is made up. The server's side is in boardClients.test.ts ----
describe('The other coding clients', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const lib = (f: string) => require(`../../../../plugin/scripts/orchestrator/lib/${f}`) as any;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const [T, KK, SV, R, PR, CP] = ['queueBoard.js', 'queueConfig.js', 'settingsView.js', 'settingsRegistry.js', 'queueProposals.js', 'clientPresence.js'].map(lib);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-clients-'));
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const task = (id: string, own: object = {}) => ({
    id, title: `Task ${id}`, domain: 'ui', class: 'K', value: 5, content_min: 90, status: 'waiting', depends_on: [], waiting_on: [],
    owned_files: [], owner_db: [], shared_patch: [], mission: `m/${id}.md`, added_by: 'test', added_at: iso, ...own,
  });
  const queueWith = (tasks: object[]) => ({ created: iso, limits: {}, tasks, projects: {}, areas: {}, question: [], resolutions: [], changelog: [] });
  const config = KK.merge(KK.STANDARD, { mode: 'full' });
  const rowsFor = (tasks: object[], states: Record<string, object> | null, over: object = {}) =>
    CP.clientRows({ tasks, config, projectRoot: home, cli: 'ravenseat', configFile: 'C:\\p\\queue.config.json', states, env: {}, home }).map((r: any) => ({ ...r, ...(typeof over === 'function' ? over(r) : over) }));
  const states = (codex: string, antigravity: string) => ({ codex: { state: codex, dir: 'C:\\bin' }, antigravity: { state: antigravity, dir: 'C:\\bin' }, opencode: { state: 'missing', dir: null }, grok: { state: 'missing', dir: null } });

  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as any;
  const block = (id: string) => document.querySelector(`[data-client="${id}"]`) as HTMLElement;
  const badge = (id: string) => block(id).querySelector('[data-state]')!.textContent;
  const pick = (el: any, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  let posts: { path: string; body: any }[] = [];
  // write: what a POST is refused with (503), when it is given.
  /** How many times the page asked GET /api/settings?part=clients since it was mounted. */
  let asks = 0;
  type Setup = { tasks?: any[]; states?: Record<string, object>; part?: () => Promise<any>; demo?: boolean; over?: object; run?: object; write?: () => Promise<string> };

  /** The whole board with a server that answers Settings, the clients part, one task and the writes. */
  async function board(o: Setup = {}) {
    posts = [];
    asks = 0;
    const tasks = o.tasks ?? [task('EX-1')];
    const queue = queueWith(tasks);
    const data = { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), ...(o.demo ? { demo: { on: true } } : {}) };
    const settings = {
      ok: true, mode: 'full', field: T.settings(queue, { migrations: false, mode: 'full' }),
      registry: {
        ...SV.settingsView({ config, queue, migrations: false, publicOnly: true }),
        internal: SV.settingsView({ config, queue, migrations: false, rows: R.SETTINGS.filter((r: any) => !R.isPublic(r.key)) }).categories.flatMap((c: any) => c.rows),
      },
      guidance: 'guided', checksPanel: true, usageToday: 0, night: { active: false }, setup: { rules: [], rulesSource: 'x' }, helpers: [],
      autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
      clients: { pending: true, list: rowsFor(tasks, null, o.over) },
    };
    const part = o.part ?? (async () => ({ ok: true, clients: { list: rowsFor(tasks, o.states ?? states('installed', 'missing'), o.over) } }));
    const reply = async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        posts.push({ path: url, body: JSON.parse(init.body ?? '{}') });
        return { ok: true, message: 'ok', info: [], version: 'v1' };
      }
      if (url.startsWith('/api/settings?part=clients')) {
        asks++;
        return part();
      }
      if (url.startsWith('/api/settings')) return structuredClone(settings);
      if (url.startsWith('/api/state')) return url.includes('version=v1') ? { version: 'v1', unchanged: true } : { version: 'v1', data };
      if (url.startsWith('/api/task?'))
        return { mission: { text: 'Do it.' }, description: null, run: { model: null, effort: null, client: null, delivery: null, models: [], efforts: [], text: '', ...o.run } };
      return {};
    };
    resetBoardWindow();
    mountBoard({
      before: () => {
        (window as any).fetch = async (url: string, init?: { method?: string }) => {
          const no = init?.method === 'POST' && o.write ? await o.write() : null;
          return no ? { ok: false, status: 503, json: async () => ({ ok: false, message: no }) } : { ok: true, status: 200, json: () => reply(url, init) };
        };
      },
    });
    await flush();
  }
  async function openSettings(o: Setup = {}) {
    await board(o);
    $('settings').click();
    await flush();
  }

  describe('Settings > Other clients', () => {
    it.each([
      ['installed', 'Installed'],
      ['restart', 'Installed, not on PATH'],
      ['missing', 'Not installed'],
    ])('Settings shows each client as installed, not on PATH or not installed: %s', async (state, text) => {
      await openSettings({ tasks: [task('EX-1', { client: 'codex', class: 'U' })], states: states(state, 'missing') });
      expect(badge('codex')).toBe(text);
      expect(block('codex').textContent!.includes('only needed to type codex in a terminal')).toBe(state === 'restart');
      expect(badge('antigravity')).toBe('Not installed');
      expect(block('codex').textContent).toContain('Ravenseat hooks: not set up · Used by 1 open task');
      expect(block('codex').textContent).toContain('sent to its provider, OpenAI.');
      expect(block('antigravity').textContent).toContain('sent to its provider, Google.');
    });

    it('the status line comes from the adapter and is visible without a hover', async () => {
      await openSettings();
      const status = (id: string) => block(id).querySelector('[data-client-status]') as HTMLElement;
      const line = status('codex');
      expect(line.textContent).toBe('Not tested in a real session');
      expect(status('antigravity').textContent).toBe('Not tested in a real session');
      expect(line.closest('details, [hidden]:not([role=tabpanel]), [role=tooltip]')).toBeNull();
      expect(block('codex').textContent).toContain('No fix rounds');
      expect(block('codex').textContent).toContain('No cost figures');
      // Another adapter answer, another text: nothing is fixed on the board.
      await openSettings({ over: { facts: { status: null, limits: [] } } });
      expect(block('codex').querySelector('[data-client-status]')).toBeNull();
      expect(block('codex').textContent).not.toMatch(/read-only|fix rounds|cost figures/i);
    });

    it('the board never runs setup for a client, it only shows the commands', async () => {
      await openSettings();
      const commands = [...block('codex').querySelectorAll('ol code')].map((c) => c.textContent);
      expect(commands).toEqual(['ravenseat setup --client codex', 'ravenseat setup --client codex --apply', 'ravenseat setup --client codex --undo <id> --apply']);
      for (const b of block('codex').querySelectorAll('summary, button')) (b as HTMLElement).click();
      await flush();
      expect(posts).toEqual([]);
    });

    it('the switch writes clients.<id>.autoLaunch, says why a launch cannot work yet, and the launcher names its file', async () => {
      await openSettings();
      expect(document.querySelectorAll('[id="clients-codex-autoLaunch"]')).toHaveLength(1);
      expect($('clients-codex-autoLaunch').disabled).toBe(false);
      // Ravenseat starts both itself, so neither needs a launcher.
      for (const id of ['codex', 'antigravity']) expect($(`clients-${id}-autoLaunch-help`).textContent).toContain('ready tasks for this client start by themselves');
      await openSettings({ over: { launchBlock: 'no launcher for these tasks' } });
      expect($('clients-antigravity-autoLaunch-help').textContent).toContain('no launcher for these tasks');
      await openSettings();
      const box = $('clients-codex-autoLaunch');
      expect(block('codex').textContent).toContain('Launcher command: not set. Change it in C:\\p\\queue.config.json, key clients.codex.launch.');
      box.click();
      await flush();
      expect(posts).toEqual([{ path: '/api/setting', body: { key: 'clients.codex.autoLaunch', value: 'on' } }]);
    });

    it('a presence check that fails: the status is unknown and the page still opens', async () => {
      await openSettings({ part: () => Promise.reject(new Error('reg.exe timed out')) });
      expect(badge('codex')).toBe('Status unknown');
      expect($('g-maxConcurrent')).not.toBeNull();
    });

    it('a slow presence check: the page is open while it looks, then the state is filled in', async () => {
      let answer = (_: unknown) => {};
      await openSettings({ part: () => new Promise((r) => (answer = r)) });
      expect(badge('codex')).toBe('Checking …');
      expect($('g-maxConcurrent')).not.toBeNull();
      $('clients-codex-autoLaunch').focus();
      answer({ ok: true, clients: { list: rowsFor([], states('restart', 'missing')) } });
      await flush();
      expect(badge('codex')).toBe('Installed, not on PATH');
      expect(document.activeElement!.id).toBe('clients-codex-autoLaunch');
    });

    it('a switch being saved when the state lands: the same switch, its lock, its focus and then its error are kept', async () => {
      let answer = (_: unknown) => {};
      let refuse = (_: string) => {};
      await openSettings({ part: () => new Promise((r) => (answer = r)), write: () => new Promise((r) => (refuse = r)) });
      const box = $('clients-codex-autoLaunch');
      const fold = block('codex').querySelector('details');
      box.focus();
      box.click();
      await flush();
      expect(box.disabled).toBe(true);
      answer({ ok: true, clients: { list: rowsFor([], states('installed', 'missing')) } });
      await flush();
      expect(badge('codex')).toBe('Installed');
      expect($('clients-codex-autoLaunch')).toBe(box);
      expect([box.checked, box.disabled]).toEqual([true, true]);
      expect(block('codex').querySelector('details')).toBe(fold);
      expect(document.activeElement).toBe(box);
      refuse('the queue is locked');
      await flush();
      expect(box.checked).toBe(false);
      expect(block('codex').querySelector('.setting-error:not([hidden])')!.textContent).toContain('the queue is locked');
    });

    it('an error shown when the state lands stays in sight', async () => {
      let answer = (_: unknown) => {};
      await openSettings({ part: () => new Promise((r) => (answer = r)), write: async () => 'the queue is locked' });
      $('clients-codex-autoLaunch').click();
      await flush();
      answer({ ok: true, clients: { list: rowsFor([], states('missing', 'missing')) } });
      await flush();
      expect($('setting-clients').textContent).toContain('No other coding client is installed');
      expect(block('codex').querySelector('.setting-error:not([hidden])')!.textContent).toContain('the queue is locked');
    });

    it('no other client installed: a short start text and no error', async () => {
      await openSettings({ states: states('missing', 'missing') });
      expect($('setting-clients').textContent).toContain('No other coding client is installed, so Claude Code runs every task.');
      expect($('setting-clients').querySelector('.setting-error:not([hidden])')).toBeNull();
    });

    it('demo mode: the switches are off with the reason', async () => {
      await openSettings({ demo: true });
      for (const id of ['codex', 'antigravity']) {
        expect($(`clients-${id}-autoLaunch`).disabled).toBe(true);
        expect($(`clients-${id}-autoLaunch-help`).textContent).toContain('demo');
      }
    });
  });

  describe('the client choice on a task', () => {
    const REASON = /Antigravity is read-only here, so it cannot take class K/;
    /** No client is read-only today, so the row of one that is, is made here. */
    const readOnly = (r: { id: string }) => (r.id === 'antigravity' ? { refuses: { byClass: { K: 'Antigravity is read-only here, so it cannot take class K.' }, byDelivery: {} } } : {});

    it('Antigravity can be given a task that writes code: no reason against it is shown (SELF-AGY-1)', async () => {
      await board({ states: states('installed', 'installed') });
      $('add-task-button').click();
      await flush();
      pick($('add-task-client'), 'antigravity');
      expect($('add-task-class').value).toBe('K');
      expect($('add-task-client-why').textContent).toBe('');
    });

    it('Add task: a task can be given a client, and a class it cannot take shows the reason', async () => {
      await board({ states: states('installed', 'installed'), over: readOnly });
      $('add-task-button').click();
      await flush();
      const client = $('add-task-client');
      expect([...client.options].map((x: any) => x.value)).toEqual(['', 'codex', 'antigravity']);
      expect(client.value).toBe('');
      expect($('add-task-class').closest('.field').hidden).toBe(true);
      pick(client, 'antigravity');
      expect($('add-task-class').closest('.field').hidden).toBe(false);
      expect($('add-task-client-why').textContent).toMatch(REASON);
      pick($('add-task-class'), 'U');
      expect($('add-task-client-why').textContent).toBe('');
      // Codex takes writing work (SELF-CODEX-1).
      pick(client, 'codex');
      pick($('add-task-class'), 'K');
      expect($('add-task-client-why').textContent).toBe('');
      $('add-task-title').value = 'Read the logs';
      $('add-task-title').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.add-task-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
      expect(posts[0]).toMatchObject({ path: '/api/plan-to-task', body: { form: { client: 'codex', class: 'K' } } });
    });

    it('Add task: with no other client installed or used the form is as before', async () => {
      await board({ states: states('missing', 'unknown') });
      $('add-task-button').click();
      await flush();
      expect($('add-task-client').closest('.field').hidden).toBe(true);
      $('add-task-title').value = 'Plain';
      $('add-task-title').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.add-task-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
      expect(posts[0].body.form.class).toBe('K');
      expect(posts[0].body.form).not.toHaveProperty('client');
    });

    const openEdit = async (o: Setup) => {
      await board(o);
      (document.querySelector('.summary[data-id="EX-1"] .summary-button') as HTMLElement).click();
      await flush();
      ([...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit') as HTMLButtonElement).click();
      await flush();
    };
    const save = async () => {
      document.querySelector('form.task-edit')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
      return posts.find((p) => p.path === '/api/task-edit')!.body.form;
    };

    it('the edit form: a task can be given a client, and a class it cannot take shows the reason', async () => {
      await openEdit({ states: states('installed', 'installed'), over: readOnly });
      pick($('edit-client'), 'antigravity');
      expect($('edit-client-why').textContent).toMatch(REASON);
      pick($('edit-class'), 'U');
      expect($('edit-client-why').textContent).toBe('');
      expect(await save()).toMatchObject({ client: 'antigravity', class: 'U' });
    });

    it('the edit form: the client field is really gone from the page with no other client, and there with one', async () => {
      // The rules of board.css that touch a field: a display of their own there wins over the hidden attribute.
      const css = clientSource('board.css').replace(/\/\*[\s\S]*?\*\//g, '');
      const style = (css.match(/[^{}]*\.field[^{}]*\{[^{}]*\}/g) ?? []).join('\n');
      const shown = async (o: Setup) => {
        await openEdit(o);
        document.head.append(Object.assign(document.createElement('style'), { textContent: style }));
        expect(getComputedStyle($('edit-class').closest('.field')).display).toBe('flex');
        return getComputedStyle($('edit-client').closest('.field')).display;
      };
      expect(await shown({ states: states('missing', 'unknown') })).toBe('none');
      expect(await shown({})).toBe('flex');
    });

    // When it asks again: boardClients.test.ts, with a clock of its own.
    it('the edit form drawn again and again asks for the clients once', async () => {
      await openEdit({});
      const edit = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit') as HTMLButtonElement;
      const again = async () => {
        const old = $('edit-client');
        edit().click();
        await flush();
        if (!$('edit-client')) edit().click();
        await flush();
        expect($('edit-client')).not.toBe(old);
        expect([...$('edit-client').options].map((x: any) => x.value)).toEqual(['', 'codex']);
      };
      for (let i = 0; i < 3; i++) await again();
      expect(asks).toBe(1);
    });

    it("the edit form keeps the task's own client when the list cannot be read, and sends nothing for it untouched", async () => {
      await openEdit({ run: { client: 'codex' }, part: () => Promise.reject(new Error('down')) });
      expect($('edit-client').closest('.field').hidden).toBe(false);
      expect($('edit-client').value).toBe('codex');
      expect(await save()).not.toHaveProperty('client');
    });

    it("a task's own delivery decides before its class", async () => {
      await openEdit({ states: states('missing', 'installed'), run: { client: 'antigravity', delivery: 'report' } });
      expect($('edit-client-why').textContent).toBe('');
    });
  });

  beforeEach(() => {
    posts = [];
  });
});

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
//   - UXD-3: a question shows every choice as its own button with the question first; Since you left and Sort are one
//     closed line each; the catalog sits behind a link; Seen posts decide-seen; away mode and held-back lines in the head.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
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
    expect(bulk).toEqual([{ path: '/api/bulk', body: { action: 'accept-suggestion', ids: ['EX-1'], val: {}, dry: false, confirm: true } }]);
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

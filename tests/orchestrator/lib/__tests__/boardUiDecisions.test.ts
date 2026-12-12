/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiDecisions.test.ts: board UI tests in one jsdom window: the Decisions room and its cards, owner questions and
// answers, the inbox, prompts, silent tracks and "since".
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource, boardSource } from './boardClient';

describe('queueBoardDecisions', () => {
  // =============================================================
  // queueBoardDecisions.test.ts: the board's Decisions view (board/decide.js with lib/queueDecisions.js).
  //   - With something waiting on the owner the board lands on Decisions, and the tab shows the count.
  //   - Enter on a card takes the recommendation: the card leaves and an "Undo" toast stands; u takes it back and
  //     nothing is written. A new answer writes the waiting one (the same /api/action body as the CLI's command).
  //   - The side panel "Waiting on you" stays (the bulk tools).
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const task = (id: string, status: string, own: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 90,
    status,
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
  const queue = {
    created: iso,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-1', 'proposed'),
      task('EX-2', 'proposed'),
      // Approved by the owner's rules today and a merged delivery with a decision signal: "Decided for you", not counted.
      task('EX-3', 'waiting', { approved: new Date().toISOString() }),
      task('EX-4', 'done', {
        merge_commit: 'abcdef1234567890',
        decision_signals: {
          at: new Date().toISOString(),
          tip: 'abc',
          signals: [{ category: 'dependency', what: '1 new package: date-fns', items: ['date-fns'], asked: false, told: false }],
          not_asked: ['dependency'],
        },
      }),
    ],
    auto_accepted: [{ id: 'EX-3', at: new Date().toISOString(), reason: 'class K' }],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
    },
  };

  const posts: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const cards = () => [...document.querySelectorAll('.decide-card')] as HTMLElement[];
  const key = (k: string, target: Element = document.activeElement ?? document.body) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { body?: string }) => {
          if (init?.body && !filePath.startsWith('/api/state')) posts.push({ path: filePath, body: JSON.parse(init.body) });
          return {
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
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('the Decisions view', () => {
    it('lands on Decisions on a first visit when something waits, with the one count on the Decisions tab', () => {
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect($('room-queue').getAttribute('aria-selected')).toBe('false');
      expect($('show-decisions').dataset.count).toBe('2');
      expect($('show-decisions').querySelector('.inbox-count')).toBeNull();
      expect(document.getElementById('inbox')).toBeNull();
      expect(document.querySelector('.decide-group-title')?.textContent).toContain('Approve');
      expect(cards()).toHaveLength(2);
      const first = cards()[0];
      expect(first.querySelector('.button-filled')?.textContent).toContain('Approve (recommended)');
      expect(first.querySelector('.decide-impact')?.textContent).toMatch(/^queues it/);
    });

    it('"Decided for you" sits next to "Decided today", closed, with who, why and the undo step, outside the count', () => {
      const box = document.querySelector('details.decide-for') as HTMLDetailsElement;
      expect(box).not.toBeNull();
      expect(box.open).toBe(false);
      expect(box.querySelector('summary')?.textContent).toBe('Decided for you (2)');
      const rows = [...box.querySelectorAll('.decide-for-item')].map((li) => li.textContent);
      expect(rows[0]).toContain('Follow-up tasks');
      expect(rows[0]).toContain('Approved by your rules, class K');
      expect(rows[0]).toContain('Undo: ravenseat proposals undo EX-3');
      expect(rows[1]).toContain('New package');
      expect(rows[1]).toContain('The agent decided, not asked');
      // The state in words, only the command as code.
      expect(rows[1]).toContain('Undo (merged): ravenseat undo EX-4');
      expect(box.querySelectorAll('.decide-for-undo')[1].textContent).toBe('ravenseat undo EX-4');
      expect($('show-decisions').dataset.count).toBe('2');
    });

    it('Enter takes the recommendation behind an undo window; u takes it back and nothing is written', async () => {
      const first = cards()[0];
      const id = first.dataset.key;
      first.focus();
      key('Enter', first);
      await flush();
      expect(cards().map((c) => c.dataset.key)).not.toContain(id);
      expect($('undo-message').textContent).toContain('approved');
      key('u', document.body);
      await flush();
      expect(cards().map((c) => c.dataset.key)).toContain(id);
      expect(posts).toHaveLength(0);
    });

    it('a second answer writes the first one, with the same body the CLI command maps to', async () => {
      const [a, b] = cards();
      a.focus();
      key('1', a); // option 1 = Approve
      await flush();
      const next = cards().find((c) => c.dataset.key === b.dataset.key)!;
      next.focus();
      key('1', next);
      await flush();
      expect(posts[0]).toEqual({ path: '/api/action', body: { type: 'approve', id: a.dataset.key!.split(':')[1] } });
    });

    it('the Focus tab says FINISHED and QUEUE PAUSED when the focus has ended and the queue waits', async () => {
      (state.data as any).focus = {
        name: 'Auth',
        order: [],
        stage: [],
        now_count: 1,
        rest: 'wait',
        active: false,
        expired: false,
        finished: true,
        halted: true,
        finished_at: iso,
        continue_when_empty: { on: false, setting: false, from: 'config focus.continueWhenEmpty', setting_from: 'config focus.continueWhenEmpty' },
      };
      state.version = 'v-focus';
      window.dispatchEvent(new Event('focus'));
      await flush();
      $('room-queue').click();
      await flush();
      expect($('show-plan').textContent).toContain('finished');
      expect($('show-plan').textContent).toContain('queue paused');
      (state.data as any).focus = null;
      state.version = 'v-nofocus';
      window.dispatchEvent(new Event('focus'));
      await flush();
      expect($('show-plan').textContent?.trim()).toBe('Focus');
    });

    it('j/k move between the cards; Queue goes back to the queue view', async () => {
      // Back to a clean list (the state is unchanged, so both cards are there after the writes were "done").
      state.version = 'v2';
      window.dispatchEvent(new Event('focus'));
      await flush();
      const list = cards();
      if (list.length >= 2) {
        list[0].focus();
        key('j', list[0]);
        expect(document.activeElement).toBe(list[1]);
        key('k', list[1]);
        expect(document.activeElement).toBe(list[0]);
      }
      $('room-queue').click();
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('false');
      expect(document.querySelector('.decide')).toBeNull();
    });
  });
});

describe('queueBoardChoices', () => {
  // =============================================================
  // queueBoardChoices.test.ts: the Decisions room (where "Waiting on you" leads since B24) shows the choices of an owner
  // question as buttons in their written order, and a click answers through POST /api/action { type: 'resolve', sp, choice }
  // (the same path as the free text answer); the text field can go along as the choice's note. A question without
  // choices keeps the plain "Answer" button. The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const posts: { path: string; body: any }[] = [];

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, waiting: string) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value: 5,
      content_min: 90,
      status: 'waiting',
      depends_on: [],
      waiting_on: [waiting],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 'PICK'), task('EX-2', 'FREE')],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        PICK: {
          type: 'question',
          text: 'Which vendor?',
          choices: ['Vendor A', 'Vendor B'],
          recommendation: 'Vendor B',
          added_at: iso,
        },
        FREE: { type: 'question', text: 'Anything else?', added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const card = (sp: string) => document.querySelector(`.decide-card[data-key="decide:${sp}"]`) as HTMLElement;
  /** The choice buttons on a card (not the free answer, not "Open <task>"). */
  const choices = (sp: string) =>
    [...card(sp).querySelectorAll(':scope > .decide-options > button:not(.link-button):not([data-focus$=":free"])')] as HTMLButtonElement[];
  /** The visible text of a button without the key hint (the "1" in the Decisions room). */
  const label = (b: Element) =>
    [...b.childNodes]
      .filter((n) => !(n instanceof HTMLElement && n.classList.contains('decide-key')))
      .map((n) => n.textContent)
      .join('');

  beforeAll(async () => {
    const state = { version: 'v1', data: { ...T.board(makeQueue()), gitError: null, logo: false } };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : { ok: true },
          };
        };
      },
    });
    await flush();
    (document.getElementById('show-decisions') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('Decisions: choices on an owner question', () => {
    it('shows ONE filled "As recommended: <choice>" (owner 10.12) and "Answer with a comment"; no choice buttons without choices', () => {
      const buttons = choices('PICK');
      expect(buttons.map(label)).toEqual(['As recommended: Vendor B']);
      expect(buttons[0].className).toContain('button-filled');
      expect(card('PICK').querySelector('.decide-options')?.getAttribute('role')).toBe('group');
      // The other choices and the own answer are behind "Answer with a comment".
      expect([...card('PICK').querySelectorAll('.decide-options > [data-focus$=":free"]')].map((b) => b.textContent)).toEqual([
        'Answer with a comment',
      ]);
      expect(choices('FREE')).toHaveLength(0);
      expect([...card('FREE').querySelectorAll('.decide-options > .button')].map((b) => b.textContent)).toContain('Answer');
    });

    it('a click answers through POST /api/action { type: resolve, sp, choice } (1-based), and a choice can take the text as a note', async () => {
      // The answer waits in its undo window (5 s); the test catches that timer and runs it now.
      const w = window as any;
      const realTimeout = w.setTimeout;
      let undoWindow: (() => unknown) | null = null;
      w.setTimeout = (fn: () => unknown, ms?: number) => (ms === 5000 ? ((undoWindow = fn), 0) : realTimeout(fn, ms));
      choices('PICK')[0].click();
      await flush();
      w.setTimeout = realTimeout;
      expect(undoWindow).not.toBeNull();
      await undoWindow!();
      await flush();
      expect(posts.filter((p) => p.path === '/api/action').at(-1)?.body).toEqual({
        type: 'resolve',
        sp: 'PICK',
        choice: 2,
      });
      // "Answer with a comment": the comment goes with the recommended choice as its note (or with another choice).
      const open = card('PICK').querySelector('.decide-options > [data-focus$=":free"]') as HTMLButtonElement;
      open.click();
      await flush();
      const field = card('PICK').querySelector('textarea') as HTMLTextAreaElement;
      field.value = 'from March';
      const others = [...card('PICK').querySelectorAll('.decide-form .decide-options button')] as HTMLButtonElement[];
      expect(others.map((b) => b.textContent)).toEqual(['Vendor A, with this comment']);
      const withNote = [...card('PICK').querySelectorAll('.decide-form button')].find(
        (b) => b.textContent === 'As recommended, with this comment',
      ) as HTMLButtonElement;
      withNote.click();
      await flush();
      window.dispatchEvent(new Event('pagehide'));
      await flush();
      expect(posts.filter((p) => p.path === '/api/action').at(-1)?.body).toEqual({
        type: 'resolve',
        sp: 'PICK',
        choice: 2,
        answer: 'from March',
      });
    });
  });
});

describe('queueBoardKeepAnswer', () => {
  // =============================================================
  // queueBoardKeepAnswer.test.ts: "Keep as design choice" in the Decisions room (roadmap 0z Z-A, catalog.captureAnswers).
  //
  // Locks: with captureAnswers explicit, a plain owner question has one toggle button (aria-pressed) under its answers; a
  // condition has none. Pressed, the next answer goes as POST /api/action { ..., keep: true } (resolve --keep), and the
  // undo toast says it will be kept; not pressed, no keep. With suggest, a question that reads like a lasting rule gets
  // the hint next to the button (never pressed by itself). With off, or without the setting in the state, no button.
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const posts: { path: string; body: any }[] = [];

  function makeQueue() {
    const iso = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, waiting: string) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
      class: 'K',
      value: 5,
      content_min: 90,
      status: 'waiting',
      depends_on: [],
      waiting_on: [waiting],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      mission: `scripts/.queue/mission/${id}.md`,
      added_by: 'test',
      added_at: iso,
    });
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 'PICK'), task('EX-2', 'RULE'), task('EX-3', 'COND')],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        PICK: { type: 'question', text: 'Which vendor?', choices: ['Vendor A', 'Vendor B'], recommendation: 'Vendor B', added_at: iso },
        RULE: { type: 'question', text: 'Should buttons always be filled?', recommendation: 'Yes, always filled', added_at: iso },
        COND: { type: 'condition', text: 'The contract is signed', added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const card = (sp: string) => document.querySelector(`.decide-card[data-key="decide:${sp}"]`) as HTMLElement;
  const keepButton = (sp: string) => card(sp)?.querySelector('.decide-keep button') as HTMLButtonElement | null;
  const state: { version: string; data: any } = { version: 'v1', data: null };
  const w = window as any;

  /** Puts a new state on the board (a new version, so the next poll draws it). */
  async function showState(captureAnswers: string | null) {
    state.version = `v-${captureAnswers}-${Math.random()}`;
    state.data = { ...T.board(makeQueue(), { captureAnswers }), gitError: null, logo: false };
    window.dispatchEvent(new Event('focus'));
    await flush();
  }

  beforeAll(async () => {
    state.data = { ...T.board(makeQueue(), { captureAnswers: 'explicit' }), gitError: null, logo: false };
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : { ok: true },
          };
        };
      },
    });
    await flush();
    (document.getElementById('show-decisions') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('Decisions: Keep as design choice', () => {
    it('explicit: a toggle under a plain question, none on a condition, no hint', () => {
      const b = keepButton('PICK');
      expect(b).not.toBeNull();
      expect(b!.textContent).toMatch(/Keep as design choice/);
      expect(b!.getAttribute('aria-pressed')).toBe('false');
      expect(b!.type).toBe('button');
      expect(keepButton('COND')).toBeNull();
      expect(card('RULE').querySelector('.decide-keep-hint')).toBeNull();
    });

    it('pressed, the answer goes with keep: true and the toast says so; not pressed, no keep', async () => {
      keepButton('PICK')!.click();
      await flush();
      expect(keepButton('PICK')!.getAttribute('aria-pressed')).toBe('true');
      const realTimeout = w.setTimeout;
      let undoWindow: (() => unknown) | null = null;
      w.setTimeout = (fn: () => unknown, ms?: number) => (ms === 5000 ? ((undoWindow = fn), 0) : realTimeout(fn, ms));
      (card('PICK').querySelector('.decide-options > button') as HTMLButtonElement).click();
      await flush();
      w.setTimeout = realTimeout;
      expect(document.getElementById('undo-message')!.textContent).toMatch(/kept as a proposed design choice/);
      await undoWindow!();
      await flush();
      expect(posts.filter((p) => p.path === '/api/action').at(-1)?.body).toEqual({ type: 'resolve', sp: 'PICK', choice: 2, keep: true }); // the first answer is "As recommended" (DEC-UI)

      await showState('explicit');
      let second: (() => unknown) | null = null;
      w.setTimeout = (fn: () => unknown, ms?: number) => (ms === 5000 ? ((second = fn), 0) : realTimeout(fn, ms));
      (card('PICK').querySelector('.decide-options > button') as HTMLButtonElement).click();
      await flush();
      w.setTimeout = realTimeout;
      await second!();
      await flush();
      expect(posts.filter((p) => p.path === '/api/action').at(-1)?.body).toEqual({ type: 'resolve', sp: 'PICK', choice: 2 });
    });

    it('suggest: a lasting-looking question gets the hint, and the button is still not pressed', async () => {
      await showState('suggest');
      expect(card('RULE').querySelector('.decide-keep-hint')?.textContent).toMatch(/lasting rule/);
      expect(keepButton('RULE')!.getAttribute('aria-pressed')).toBe('false');
      expect(card('PICK').querySelector('.decide-keep-hint')).toBeNull();
    });

    it('off, or no setting in the state: no button', async () => {
      await showState('off');
      expect(keepButton('PICK')).toBeNull();
      await showState(null);
      expect(keepButton('RULE')).toBeNull();
    });
  });
});

describe('queueBoardOneQuestion', () => {
  // =============================================================
  // queueBoardOneQuestion.test.ts: one question card and one counter on every surface (board step B24).
  //
  // What the tests prove:
  //   - one word table (QueueDecisions.QUESTION_WORDS) gives the type names and the button words, and the Plans view
  //     (QueuePlanView.DEC_TYPE) takes its names from it, so "Owner task" is "Owner task" everywhere,
  //   - the choices keep the order they were written in on every surface (the number on the button is the --choice
  //     number), the recommended one filled and marked "As recommended",
  //   - the Decisions card, the Plans > Decisions detail and the Plans overview row are drawn by the same renderer
  //     (board/question.js, window.QueueQuestion) and show the same order, type names and button words,
  //   - an owner task's button is a verb ("Mark done") with an optional note, and the POST body keeps its shape,
  //   - the "Waiting on you" drawer is gone: the button opens the Decisions room and carries the only counter,
  //   - what only the drawer had (Sort with accept-suggestion, QA ok and Approve for many, the unlogged answers) is in
  //     Decisions now,
  //   - the landing rule: Decisions on load only when something is new since the last visit.
  // The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  const P = require('../../../../plugin/scripts/orchestrator/lib/queuePlan.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const task = (id: string, status: string, waiting: string[] = []) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 90,
    status,
    depends_on: [],
    waiting_on: waiting,
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: iso,
  });

  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', 'waiting', ['Q-SSO']),
        task('EX-2', 'waiting', ['PICK']),
        task('EX-3', 'waiting', ['FREE']),
        task('EX-5', 'proposed'),
        task('EX-6', 'proposed'),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        'Q-SSO': {
          type: 'question',
          text: 'Do we offer sign-in with Apple and Google from day one?',
          recommendation: 'Yes for Apple, Google later.',
          added_at: iso,
        },
        PICK: {
          type: 'question',
          text: 'How long should the free trial be?',
          choices: ['7 days', '14 days', '30 days'],
          recommendation: '14 days',
          context: 'Habits take about two weeks.',
          added_at: iso,
        },
        FREE: { type: 'owner-task', text: 'Write the launch note.', added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const posts: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const card = (key: string) => document.querySelector(`.decide-card[data-key="${key}"]`) as HTMLElement;
  /** The visible text of a button without the key hint (the "1" in the Decisions view). */
  const label = (b: Element) =>
    [...b.childNodes]
      .filter((n) => !(n instanceof HTMLElement && n.classList.contains('decide-key')))
      .map((n) => n.textContent)
      .join('')
      .trim();
  const answerLabels = (root: Element) =>
    [...root.querySelectorAll('.decide-options button')].map(label);
  const keys = (root: Element) =>
    [...root.querySelectorAll('.decide-options .decide-key')].map((k) => k.textContent);

  /** The Plans rows for the same queue, made by the server's own function (queuePlan.ownerDecisions). */
  const planRows = () => P.ownerDecisions({ entries: [] }, makeQueue()).openOnes as any[];

  const state: any = { version: 'v1', data: null };

  beforeAll(async () => {
    const data = {
      ...T.board(makeQueue()),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
    };
    // What only the drawer had: the Sort list, QA for many and the answers not in the decision log yet.
    data.inbox.sort = [{ id: 'EX-5', type: 'move', now: '(none)', proposed: 'ex', title: 'Task EX-5', reason: 'prefix EX-' }];
    data.inbox.unlogged = [{ sp: 'OLD-1' }];
    state.data = data;
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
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
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('one word table', () => {
    it('names every type once, and the Plans view takes its names from it', () => {
      expect(D.QUESTION_WORDS['owner-task'].name).toBe('Owner task');
      for (const [type, w] of Object.entries(D.QUESTION_WORDS) as [string, any][])
        expect(V.DEC_TYPE[type]).toBe(w.name);
    });

    it('the owner task is answered with a verb, never with a question on the button', () => {
      const w = D.QUESTION_WORDS['owner-task'];
      expect(w.answer).toBe('Mark done');
      expect(w.answer).not.toMatch(/\?$/);
      expect(w.optional).toBe(true);
      for (const x of Object.values(D.QUESTION_WORDS) as any[]) expect(x.answer).not.toMatch(/\?$/);
      const src = [boardSource(), readFileSync(join(CLIENT, 'plans', 'legal.js'), 'utf8'), readFileSync(join(CLIENT, 'plans', 'overview.js'), 'utf8')].join('\n');
      expect(src).not.toContain('What is completed?');
      expect(src).not.toContain('Use the recommendation');
      expect(src).not.toContain("'? Owner question'");
      expect(src).not.toContain("'Owner action'");
    });
  });

  describe('the choices keep their order, the recommended one marked', () => {
    it('the decision item keeps the written order and the 1-based choice number', () => {
      const items = D.fromInbox(T.board(makeQueue()).inbox);
      const pick = items.find((x: any) => x.key === 'decide:PICK');
      expect(pick.options.map((o: any) => o.label)).toEqual(['7 days', '14 days', '30 days']);
      expect(pick.options.map((o: any) => o.recommended)).toEqual([false, true, false]);
      expect(pick.options.map((o: any) => o.action.choice)).toEqual([1, 2, 3]);
    });

    it('the Decisions card: one filled "As recommended" (owner 10.12), its number is the choice number', () => {
      const c = card('decide:PICK');
      expect(answerLabels(c)).toEqual(['As recommended: 14 days', 'Answer with a comment']);
      expect(keys(c)).toEqual(['2']);
      expect(c.querySelector('.decide-options .button-filled')?.textContent).toContain('14 days');
    });

    it('Plans > Decisions and the Plans overview: the same renderer gives the same words and order', () => {
      const Q = (window as any).QueueQuestion;
      expect(Q).toBeTruthy();
      const rows = planRows();
      const pick = rows.find((r) => r.id === 'PICK');
      expect(pick.choices.map((c: any) => c.label)).toEqual(['7 days', '14 days', '30 days']);
      expect(pick.context).toBe('Habits take about two weeks.');
      const item = Q.fromPlan(pick);
      const detail = document.createElement('div');
      detail.append(Q.answers(item, { onOption() {}, onFree() {} }));
      expect(answerLabels(detail)).toEqual(answerLabels(card('decide:PICK')));
      // Same for the question without choices and the owner task.
      for (const sp of ['Q-SSO', 'FREE']) {
        const box = document.createElement('div');
        box.append(Q.answers(Q.fromPlan(rows.find((r) => r.id === sp)), { onOption() {}, onFree() {} }));
        expect(answerLabels(box)).toEqual(answerLabels(card(`decide:${sp}`)));
      }
      // The overview row: the same type name as the card, led by what the answer unlocks.
      const free = Q.compact(Q.fromPlan(rows.find((r) => r.id === 'FREE')), { onOpen() {} });
      expect(free.querySelector('.sp-type')?.textContent).toBe('Owner task');
      expect(card('decide:FREE').querySelector('.sp-type')?.textContent).toBe('Owner task');
      expect(free.querySelector('.question-meta')?.textContent).toMatch(/^unlocks 1 task \(1 h 30 min\)/);
      expect(free.querySelector('button')?.textContent).toBe('Mark done');
      // Both Plans surfaces draw through the shared renderer.
      expect(readFileSync(join(CLIENT, 'plans', 'legal.js'), 'utf8')).toContain('QueueQuestion');
      expect(readFileSync(join(CLIENT, 'plans', 'overview.js'), 'utf8')).toContain('QueueQuestion');
    });
  });

  describe('no drawer, one counter', () => {
    it('the board landed in Decisions on a first visit (everything is new)', () => {
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect(document.querySelector('.decide')).not.toBeNull();
    });

    it('the one count is the marker on the Decisions tab (CHK-UI), and the old button at the top is gone', () => {
      expect($('show-decisions').querySelector('.inbox-count')).toBeNull();
      expect($('show-decisions').textContent?.trim()).toBe('Decisions');
      expect($('show-decisions').dataset.count).toBe('5');
      expect($('show-decisions').getAttribute('aria-label')).toBe('Decisions, 5 waiting');
      expect(document.getElementById('inbox')).toBeNull();
    });

    it('the Decisions tab opens the room, not a side panel', async () => {
      expect($('show-decisions').hasAttribute('aria-haspopup')).toBe(false);
      expect($('show-decisions').hasAttribute('aria-expanded')).toBe(false);
      $('room-queue').click();
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('false');
      $('show-decisions').click();
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect($('panel').hidden).toBe(true);
      expect(document.querySelector('.inbox-row')).toBeNull();
      const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
      expect(html).not.toContain('board/inbox.js');
      expect(boardSource()).not.toMatch(/function (openInbox|drawInbox)\b/);
    });
  });

  describe('what the drawer had is in Decisions now', () => {
    it('the Sort list, with "Accept proposal" (the accept-suggestion bulk action)', async () => {
      const sort = document.querySelector('.decide-sort') as HTMLElement;
      expect(sort).not.toBeNull();
      expect(sort.textContent).toContain('Sort (1)');
      const accept = [...sort.querySelectorAll('button')].find((b) => b.textContent === 'Accept proposal') as HTMLButtonElement;
      expect(accept).toBeTruthy();
      accept.click();
      await flush();
      // The bulk dialog opens with accept-suggestion for that task (you see the change before it is saved).
      expect($('bulk-background').hidden).toBe(false);
      expect($('bulk-title').textContent).toBe('Accept proposed project');
      ([...$('bulk').querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement).click();
      await flush();
      expect($('bulk-background').hidden).toBe(true);
    });

    it('Approve for many: check the cards, then "Approve selected" writes them at once', async () => {
      const group = document.querySelector('.decide-group[aria-labelledby="decide-approve"]') as HTMLElement;
      const bulk = () => [...group.querySelectorAll('button')].find((b) => /^Approve selected/.test(b.textContent ?? '')) as HTMLButtonElement;
      expect(bulk().disabled).toBe(true);
      for (const id of ['EX-5', 'EX-6']) {
        const box = card(`approve:${id}`).querySelector('input[type="checkbox"]') as HTMLInputElement;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await flush();
      }
      const fresh = document.querySelector('.decide-group[aria-labelledby="decide-approve"]') as HTMLElement;
      const button = [...fresh.querySelectorAll('button')].find((b) => /^Approve selected/.test(b.textContent ?? '')) as HTMLButtonElement;
      expect(button.textContent).toBe('Approve selected (2)');
      button.click();
      await flush();
      expect(posts.at(-1)).toEqual({ path: '/api/action', body: { type: 'approve', ids: ['EX-5', 'EX-6'] } });
    });

    it('the answers not in the decision log yet', () => {
      expect(document.querySelector('.decide')?.textContent).toContain('not entered in the decision log yet (OLD-1)');
    });
  });

  describe('the owner task: "Mark done" with an optional note, the same POST body', () => {
    it('"Mark done" opens an optional note; saving writes { type: resolve, sp, answer }', async () => {
      const c = card('decide:FREE');
      expect(answerLabels(c)).toEqual(['Mark done']);
      (c.querySelector('.decide-options button') as HTMLButtonElement).click();
      await flush();
      const form = card('decide:FREE').querySelector('.decide-form') as HTMLElement;
      expect(form.querySelector('label')?.textContent).toBe('Note (optional)');
      const save = [...form.querySelectorAll('button')].find((b) => b.textContent === 'Mark done') as HTMLButtonElement;
      expect(save).toBeTruthy();
      (form.querySelector('textarea') as HTMLTextAreaElement).value = 'Sent to the list';
      save.click();
      await flush();
      // The answer waits for its undo window; leaving the page writes it.
      window.dispatchEvent(new Event('pagehide'));
      await flush();
      expect(posts.at(-1)).toEqual({ path: '/api/action', body: { type: 'resolve', sp: 'FREE', answer: 'Sent to the list' } });
    });

    it('without a note the answer is "Done" (the server still gets a non-empty answer)', () => {
      const item = D.fromInbox(T.board(makeQueue()).inbox).find((x: any) => x.key === 'decide:FREE');
      expect(item.free.label).toBe('Mark done');
      expect(item.free.optional).toBe(true);
      expect(D.freeAnswer(item, '  ')).toBe('Done');
      expect(D.freeAnswer(item, 'x')).toBe('x');
      const q = D.fromInbox(T.board(makeQueue()).inbox).find((x: any) => x.key === 'decide:Q-SSO');
      expect(D.freeAnswer(q, '  ')).toBe('');
    });
  });

  describe('the landing rule', () => {
    it('Decisions only when a decision is new since the last visit', () => {
      expect(D.landInDecisions(['decide:A', 'check:B'], null)).toBe(true); // first visit
      expect(D.landInDecisions(['decide:A', 'check:B'], ['decide:A', 'check:B'])).toBe(false);
      expect(D.landInDecisions(['decide:A'], ['decide:A', 'check:B'])).toBe(false); // one left: nothing new
      expect(D.landInDecisions(['decide:A', 'decide:C'], ['decide:A'])).toBe(true);
      expect(D.landInDecisions([], null)).toBe(false); // nothing waits
    });

    it('a visit to Decisions remembers what was there', () => {
      const seen = JSON.parse(localStorage.getItem('queue-board-decisions-seen') ?? 'null');
      expect(seen).toEqual(expect.arrayContaining(['decide:PICK', 'decide:FREE', 'approve:EX-5']));
    });
  });
});

describe('queueBoardOwnerQuestion', () => {
  // =============================================================
  // queueBoardOwnerQuestion.test.ts: an owner question reads like a question in a chat (board step B15).
  //
  // What the tests prove, on the Decisions card (board/decide.js, drawn by board/question.js, the one renderer Plans uses
  // too; "Waiting on you" opens this room since B24):
  //   - the order is fixed: the question, the recommendation as its own block, the context (what waits, why, the source),
  //     then the answers,
  //   - the recommendation sits on the tone-info surface with a "Recommendation" label, at least the size of the question,
  //     and is not a muted meta line,
  //   - the one-click answer is "As recommended" (not "Use the recommendation (recommended)"), and a choice equal to the
  //     recommendation reads "As recommended: <choice>" without a "(recommended)" suffix; the aria-label says what is
  //     answered ("Answer Q-SSO as recommended: ..."),
  //   - "Answer with a comment" opens the optional comment field (DEC-UI),
  //   - the optional `context` field on a question (setQuestion, `ravenseat question <id> --context`) reaches the card,
  //     and a question without it works as before,
  //   - the colors are token pairs with at least 4.5:1 in light and dark.
  // The whole board runs in jsdom with a small synthetic queue (no real data); board.css is read as text.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any; PALETTE: any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
  const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as { contrast: (a: string, b: string) => number };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const SSO_REC = 'Yes for Apple, Google later.';
  const SSO_WHY = 'Apple requires its own sign-in on iOS when other social sign-in exists.';

  const task = (id: string, waiting: string) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 90,
    status: 'waiting',
    depends_on: [],
    waiting_on: [waiting],
    owned_files: [`file/${id}.ts`],
    owner_db: [],
    shared_patch: [],
    mission: `scripts/.queue/mission/${id}.md`,
    added_by: 'test',
    added_at: iso,
  });

  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [task('EX-1', 'Q-SSO'), task('EX-2', 'PICK'), task('EX-3', 'FREE')],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        'Q-SSO': {
          type: 'question',
          text: 'Do we offer sign-in with Apple and Google from day one?',
          recommendation: SSO_REC,
          context: SSO_WHY,
          source: 'docs/roadmap.md',
          added_at: iso,
        },
        PICK: {
          type: 'question',
          text: 'Which vendor?',
          choices: ['Vendor A', 'Vendor B'],
          recommendation: 'Vendor B',
          added_at: iso,
        },
        FREE: { type: 'owner-task', text: 'Write the launch note.', added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const posts: { path: string; body: any }[] = [];
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const card = (sp: string) => document.querySelector(`.decide-card[data-key="decide:${sp}"]`) as HTMLElement;
  /** a comes before b in the document. */
  const before = (a: Element | null, b: Element | null) =>
    !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  /** The visible text of a button without the key hint (the "1" in the Decisions view). */
  const label = (b: Element) =>
    [...b.childNodes]
      .filter((n) => !(n instanceof HTMLElement && n.classList.contains('decide-key')))
      .map((n) => n.textContent)
      .join('')
      .trim();

  /** The declarations of the first rule whose selector is exactly `selector`. */
  function ruleFor(selector: string): Record<string, string> {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
    const out: Record<string, string> = {};
    if (!m) return out;
    for (const d of m[1].matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
    return out;
  }
  /** The px value of a --text-* token. */
  const textPx = (v: string) => {
    const name = v.match(/var\((--text-[a-z]+)\)/)?.[1];
    const m = name ? css.match(new RegExp(`${name}:\\s*(\\d+)px;`)) : null;
    return m ? Number(m[1]) : NaN;
  };

  beforeAll(async () => {
    const state = {
      version: 'v1',
      data: {
        ...T.board(makeQueue()),
        gitError: null,
        logo: false,
        features: KK.features(KK.STANDARD),
        boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      },
    };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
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
          };
        };
      },
    });
    await flush();
    (document.getElementById('show-decisions') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('the Decisions card: a question reads like a question in a chat', () => {
    it('the order is the question, the recommendation, the context, then the answers', () => {
      const c = card('Q-SSO');
      const question = c.querySelector('.sp-ask');
      const rec = c.querySelector('.sp-recommendation');
      const context = c.querySelector('.sp-context');
      const answers = c.querySelector('.decide-options');
      expect(question?.textContent).toBe('Do we offer sign-in with Apple and Google from day one?');
      expect(before(question, rec)).toBe(true);
      expect(before(rec, context)).toBe(true);
      expect(before(context, answers)).toBe(true);
      // Every button of the card is in the answers, after the recommendation.
      for (const x of c.querySelectorAll('button:not(.link-button)')) expect(before(rec, x)).toBe(true);
    });

    it('the recommendation is its own block with a label, not a muted meta line', () => {
      const c = card('Q-SSO');
      const rec = c.querySelector('.sp-recommendation') as HTMLElement;
      expect(rec.classList.contains('sp-meta')).toBe(false);
      expect(rec.querySelector('.sp-recommendation-label')?.textContent).toBe('Recommended');
      expect(rec.querySelector('.sp-recommendation-text')?.textContent).toBe(SSO_REC);
      expect([...c.querySelectorAll('.sp-meta, .decide-context')].some((m) => /Recommendation/.test(m.textContent ?? ''))).toBe(false);
    });

    it('the context: why it is asked, and one muted line with what it unlocks, what waits and the source', () => {
      const c = card('Q-SSO');
      expect(c.querySelector('.sp-why')?.textContent).toBe(SSO_WHY);
      const meta = c.querySelector('.sp-context .sp-meta') as HTMLElement;
      expect(meta.textContent).toContain('unlocks 1 task');
      expect(meta.textContent).toContain('Waiting:');
      expect(meta.textContent).toContain('EX-1');
      expect(meta.textContent).toContain('Source: docs/roadmap.md');
      // "unlocks" is context in the muted line, not a separate impact headline on a question.
      expect(c.querySelector('.decide-impact')).toBeNull();
    });

    it('a choice equal to the recommendation says "As recommended", without a "(recommended)" suffix', () => {
      const c = card('PICK');
      const buttons = [...c.querySelectorAll('.decide-options button:not(.link-button)')] as HTMLButtonElement[];
      // Owner 10.12: ONE filled "As recommended" and ONE outline "Answer with a comment"; the other choices are in the comment.
      expect(buttons.map(label)).toEqual(['As recommended: Vendor B', 'Answer with a comment']);
      // The number on the button is the --choice number.
      expect(buttons[0].querySelector('.decide-key')?.textContent).toBe('2');
      expect(buttons[0].className).toContain('button-filled');
      expect(buttons[0].getAttribute('aria-label')).toBe('Answer PICK as recommended: Vendor B');
      expect(buttons[1].className).toContain('button-outline');
      // The recommended choice is the one-click answer, so there is no second "As recommended" button.
      expect(c.querySelectorAll('.button-filled')).toHaveLength(1);
      expect(c.textContent).not.toContain('(recommended)');
    });

    it('"Answer with a comment" opens the text field; an owner task without a recommendation is answered with its verb', async () => {
      const other = [...card('PICK').querySelectorAll('.decide-options button')].find(
        (x) => x.textContent === 'Answer with a comment',
      ) as HTMLButtonElement;
      expect(other).toBeTruthy();
      expect(other.className).not.toContain('button-filled');
      other.click();
      await flush();
      expect(card('PICK').querySelector('textarea')).not.toBeNull();
      // The recommendation stays on top while the field is open.
      expect(before(card('PICK').querySelector('.sp-recommendation'), card('PICK').querySelector('textarea'))).toBe(true);
      const free = card('FREE');
      expect(free.querySelector('.sp-recommendation')).toBeNull();
      // An owner task is done, not answered: "Mark done" (B24, the one word table).
      expect([...free.querySelectorAll('.decide-options button')].map((x) => x.textContent)).toEqual(['Mark done']);
    });

    it('"As recommended" is the filled button, its aria-label says what is answered, and one click answers', async () => {
      const c = card('Q-SSO');
      const filled = [...c.querySelectorAll('.decide-options .button-filled')] as HTMLButtonElement[];
      expect(filled.map(label)).toEqual(['As recommended']);
      expect(filled[0].getAttribute('aria-label')).toBe(`Answer Q-SSO as recommended: ${SSO_REC}`);
      expect(c.textContent).not.toContain('(recommended)');
      expect(c.textContent).not.toContain('Use the recommendation');
      filled[0].click();
      await flush();
      // The answer waits in its undo window; leaving the page writes it.
      window.dispatchEvent(new Event('pagehide'));
      await flush();
      expect(posts.filter((p) => p.path === '/api/action').at(-1)?.body).toEqual({
        type: 'resolve',
        sp: 'Q-SSO',
        answer: SSO_REC,
      });
    });
  });

  describe('the colors: tokens only, readable in light and dark', () => {
    it('the recommendation sits on the tone-info pair with the control radius, at least the size of the question', () => {
      const box = ruleFor('.sp-recommendation');
      expect(box.background).toBe('var(--color-tone-info)');
      expect(box.color).toBe('var(--color-on-tone-info)');
      expect(box['border-radius']).toBe('var(--radius-md)');
      const q = textPx(ruleFor('.sp-ask')['font-size']);
      const r = textPx(ruleFor('.sp-recommendation-text')['font-size']);
      expect(q).toBeGreaterThanOrEqual(16);
      expect(r).toBeGreaterThanOrEqual(q);
      for (const sel of ['.sp-recommendation', '.sp-recommendation-label', '.sp-recommendation-text', '.sp-ask', '.sp-why'])
        for (const v of Object.values(ruleFor(sel))) expect(v).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });

    it.each(['light', 'dark'])('every text on the question card holds 4.5:1 in %s mode', (mode) => {
      const p = T.PALETTE[mode];
      expect(U.contrast(p['on-tone-info'], p['tone-info'])).toBeGreaterThanOrEqual(4.5);
      expect(U.contrast(p['on-surface'], p['surface-container-lowest'])).toBeGreaterThanOrEqual(4.5);
      expect(U.contrast(p['on-surface-variant'], p['surface-container-lowest'])).toBeGreaterThanOrEqual(4.5);
      expect(U.contrast(p['on-primary'], p.primary)).toBeGreaterThanOrEqual(4.5);
    });
  });

  describe('the optional context field on a question', () => {
    it('setQuestion keeps it, null never removes it (audit gap 7), and a question without it is unchanged', () => {
      const queue: any = { question: {} };
      expect(L.setQuestion(queue, { 'Q-NEW': { text: 'Which?', context: '  Because X.  ' } }).error).toEqual([]);
      expect(queue.question['Q-NEW'].context).toBe('Because X.');
      L.setQuestion(queue, { 'Q-NEW': { recommendation: 'This one' } });
      expect(queue.question['Q-NEW'].context).toBe('Because X.');
      expect(L.setQuestion(queue, { 'Q-NEW': { context: null } }).error[0]).toMatch(/context cannot be removed/);
      expect(queue.question['Q-NEW'].context).toBe('Because X.');
      expect(L.setQuestion(queue, { 'Q-OLD': { text: 'Plain?' } }).error).toEqual([]);
      expect(Object.keys(queue.question['Q-OLD']).sort()).toEqual(['added_at', 'text', 'type']);
      expect(L.setQuestion(queue, { 'Q-NEW': { contxt: 'typo' } }).error[0]).toContain('unknown field contxt');
    });

    it('the decision item carries it as `background`, and the one-click answer is labelled "As recommended"', () => {
      const items = D.fromInbox(T.board(makeQueue()).inbox);
      const sso = items.find((x: any) => x.key === 'decide:Q-SSO');
      expect(sso.background).toBe(SSO_WHY);
      expect(sso.options[0].label).toBe('As recommended');
      expect(sso.context.some((c: string) => c.startsWith('Recommendation'))).toBe(false);
      expect(items.find((x: any) => x.key === 'decide:FREE').background).toBeNull();
    });
  });
});

describe('queueBoardQuestionCard', () => {
  // =============================================================
  // queueBoardQuestionCard.test.ts: the card fields on the Decisions room (section 6.1 and 6.2 of
  // plans/autonomi-nivaa-utredning.md), drawn by board/question.js.
  //
  // What the tests prove, with the whole board in jsdom on a small synthetic queue:
  //   - a new-format question shows its category title next to the type, then the question, the recommendation, "If you
  //     follow the recommendation" and "If you choose something else", then why it is asked, then the answers,
  //   - an old post looks as before: no category badge, no consequence list,
  //   - an approval (a machine card) gets its two lines from code,
  //   - a track question written as free text is marked "Not filled in by the agent",
  //   - the new styles use tokens only, and the warn pair holds 4.5:1 in light and dark.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any; PALETTE: any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as { contrast: (a: string, b: string) => number };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const css = readFileSync(join(CLIENT, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const iso = new Date(Date.now() - 86_400_000).toISOString();

  const IF_YES = 'One new package (about 20 kB), and the bug is fixed in this round.';
  const IF_NO = 'About 40 lines of our own code, and one more round.';
  const WHY = 'The report shows the wrong day at midnight for users outside UTC.';

  const task = (id: string, status: string, own: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 45,
    status,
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

  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', 'waiting', { waiting_on: ['Q-DATE'] }),
        task('EX-2', 'waiting', { waiting_on: ['OLD'] }),
        task('EX-3', 'proposed', { added_by: 'EX-9' }),
        task('EX-4', 'review', {
          blocks: [{ code: 'track-question', from: iso, note: 'Should the export include archived rows?', unfilled: 1, registered: [] }],
        }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        'Q-DATE': {
          type: 'question',
          text: 'Use date-fns for time zones in the report?',
          category: 'dependency',
          context: WHY,
          if_yes: IF_YES,
          if_no: IF_NO,
          recommendation: 'Use date-fns',
          choices: ['Use date-fns', 'Write it ourselves'],
          added_at: iso,
        },
        OLD: { type: 'question', text: 'An old question without the new fields?', recommendation: 'Yes', added_at: iso },
        NOREC: { type: 'question', text: 'A question with no recommendation?', added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const card = (key: string) => document.querySelector(`.decide-card[data-key="${key}"]`) as HTMLElement;
  const before = (a: Element | null, b: Element | null) =>
    !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  function ruleFor(selector: string): Record<string, string> {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
    const out: Record<string, string> = {};
    if (!m) return out;
    for (const d of m[1].matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
    return out;
  }

  beforeAll(async () => {
    const state = {
      version: 'v1',
      data: {
        ...T.board(makeQueue()),
        gitError: null,
        logo: false,
        features: KK.features(KK.STANDARD),
        boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      },
    };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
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
    (document.getElementById('show-decisions') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('a new-format question card', () => {
    it('shows the category title next to the type', () => {
      const c = card('decide:Q-DATE');
      const badge = c.querySelector('.decide-card-head .sp-category');
      expect(badge?.textContent).toBe('New libraries');
    });

    it('reads (owner 10.12): Context (why, then the question), the recommendation, both consequence lines, then the answers', () => {
      const c = card('decide:Q-DATE');
      const rec = c.querySelector('.sp-recommendation');
      const list = c.querySelector('dl.sp-if');
      const why = c.querySelector('.sp-why');
      const answers = c.querySelector('.decide-options');
      expect([...(list?.querySelectorAll('dt') ?? [])].map((x) => x.textContent)).toEqual([
        'If you follow the recommendation',
        'If you choose something else',
      ]);
      expect([...(list?.querySelectorAll('dd') ?? [])].map((x) => x.textContent)).toEqual([IF_YES, IF_NO]);
      expect(why?.textContent).toBe(WHY);
      expect(before(why, c.querySelector('.sp-ask'))).toBe(true);
      expect(before(c.querySelector('.sp-ask'), rec)).toBe(true);
      expect(before(rec, list)).toBe(true);
      expect(before(list, answers)).toBe(true);
    });

    it('a question without a recommendation shows "No recommendation" and the reason (audit gap 5)', () => {
      const c = card('decide:NOREC');
      expect(c.querySelector('.sp-no-recommendation .sp-recommendation-label')?.textContent).toBe('No recommendation');
      expect(c.querySelector('.sp-no-recommendation .sp-recommendation-text')?.textContent).toBe(
        `No recommendation: ${(window as any).QueueDecisions.NO_RECOMMENDATION_DEFAULT}`,
      );
      // The reason the question gives is shown as it is.
      const item = (window as any).QueueDecisions.questionItem({
        sp: 'X',
        type: 'question',
        text: 'Which?',
        no_recommendation_reason: 'Only you know the budget.',
      });
      const host = document.createElement('div');
      for (const n of (window as any).QueueQuestion.body(item)) if (n) host.append(n);
      expect(host.querySelector('.sp-no-recommendation .sp-recommendation-text')?.textContent).toBe('No recommendation: Only you know the budget.');
      // A card with a recommendation has no such block.
      expect(card('decide:Q-DATE').querySelector('.sp-no-recommendation')).toBeNull();
    });

    it('an old post looks as before: no category badge and no consequence list', () => {
      const c = card('decide:OLD');
      expect(c.querySelector('.sp-category')).toBeNull();
      expect(c.querySelector('.sp-if')).toBeNull();
      expect(c.querySelector('.sp-recommendation-text')?.textContent).toBe('Yes');
    });
  });

  describe('machine cards and free text', () => {
    it('an approval gets its two lines from code', () => {
      const c = card('approve:EX-3');
      const dd = [...c.querySelectorAll('dl.sp-if dd')].map((x) => x.textContent);
      expect(dd).toEqual(['About 45 min of agent work.', 'Nothing changes, and it stays declined.']);
    });

    it('a track question written as free text is marked "Not filled in by the agent"', () => {
      const c = card('unstick:EX-4');
      expect(c.querySelector('.decide-card-head .sp-not-filled')?.textContent).toBe('Not filled in by the agent');
      expect(c.textContent).toContain('Should the export include archived rows?');
    });
  });

  describe('the colors: tokens only', () => {
    it('the new rules use tokens, never a raw color', () => {
      for (const sel of ['.badge.sp-category', '.badge.sp-not-filled', '.sp-if', '.sp-if-label', '.sp-if-text']) {
        const r = ruleFor(sel);
        expect(Object.keys(r).length, sel).toBeGreaterThan(0);
        for (const v of Object.values(r)) expect(v).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
      }
      expect(ruleFor('.badge.sp-not-filled').background).toBe('var(--color-tone-warn)');
      expect(ruleFor('.badge.sp-not-filled').color).toBe('var(--color-on-tone-warn)');
    });

    it.each(['light', 'dark'])('the text pairs hold 4.5:1 in %s mode', (mode) => {
      const p = T.PALETTE[mode];
      expect(U.contrast(p['on-tone-warn'], p['tone-warn'])).toBeGreaterThanOrEqual(4.5);
      expect(U.contrast(p['on-surface-variant'], p['surface-container-lowest'])).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe('queueDecisionsCommentFlow', () => {
  // =============================================================
  // queueDecisionsCommentFlow.test.ts: the Decisions card after the owner's review of 10.12 (track DEC-UI).
  //
  // What the tests prove, with the whole board in jsdom on a small synthetic queue:
  //   - recommended: a bold "Context" block comes first (why, then the question), then a bold "Recommended" block, then
  //     ONE filled "As recommended" and ONE outline "Answer with a comment"; the other choices are not loose buttons,
  //   - comment with the recommended choice: the field is optional ("Comment (optional)"); "As recommended, with this
  //     comment" sends the recommended choice with or without the comment as its note; the other choices are under it,
  //   - "Own answer" is the only one that needs text, and the error shows under the field (aria-invalid,
  //     aria-describedby, role alert), not only in a toast,
  //   - no recommendation: one bold "No recommendation: <reason>" line, no filled button, every choice an equal outline
  //     button plus "Answer with a comment",
  //   - needs text: a track question's text option is "Write your answer to the track", never recommended,
  //   - an old post whose recommendation is not one of its choices still gets one-click "As recommended" (L4),
  //   - QueueDecisions.withComment never replaces a recommendation's text with the comment.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const WHY = 'The report shows the wrong day at midnight for users outside UTC.';
  const posts: { path: string; body: any }[] = [];

  const task = (id: string, status: string, own: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 45,
    status,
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

  const question = (text: string, own: object = {}) => ({
    type: 'question',
    text,
    category: 'dependency',
    context: WHY,
    if_yes: 'One new package, and the bug is fixed in this round.',
    if_no: 'About 40 lines of our own code, and one more round.',
    added_at: iso,
    ...own,
  });

  function makeQueue() {
    return {
      created: iso,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', 'waiting', { waiting_on: ['REC'] }),
        task('EX-4', 'review', {
          blocks: [{ code: 'track-question', from: iso, note: 'Should the export include archived rows?', unfilled: 0, registered: [] }],
        }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: {
        REC: question('Use date-fns for time zones?', { recommendation: 'Use date-fns', choices: ['Write it ourselves', 'Use date-fns'] }),
        PLAIN: question('Ship the export on Monday?', { recommendation: 'Monday', choices: ['Monday', 'Friday'] }),
        NOREC: question('Which colour for the badge?', {
          no_recommendation_reason: 'a matter of taste',
          if_yes: undefined,
          if_no: undefined,
          choices: ['Blue', 'Green'],
        }),
        OLD: { type: 'question', text: 'An old post?', recommendation: 'Ship it on Monday morning', choices: ['Monday', 'Friday'], added_at: iso },
      },
      resolutions: {},
      changelog: [],
    };
  }

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const card = (key: string) => document.querySelector(`.decide-card[data-key="${key}"]`) as HTMLElement;
  const answers = (key: string) =>
    [...card(key).querySelectorAll(':scope > .decide-options > button')] as HTMLButtonElement[];
  const before = (a: Element | null, b: Element | null) =>
    !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const lastAction = () => posts.filter((p) => p.path === '/api/action').at(-1)?.body;
  /** Writes the answer waiting in its undo window now (leaving the page does that). */
  const commitNow = async () => {
    window.dispatchEvent(new Event('pagehide'));
    await flush();
  };
  const openComment = async (key: string) => {
    answers(key)
      .find((b) => b.textContent === 'Answer with a comment')!
      .click();
    await flush();
    return card(key).querySelector('.decide-form') as HTMLElement;
  };

  beforeAll(async () => {
    const state = {
      version: 'v1',
      data: {
        ...T.board(makeQueue()),
        gitError: null,
        logo: false,
        features: KK.features(KK.STANDARD),
        boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      },
    };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          return {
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
          };
        };
      },
    });
    await flush();
    (document.getElementById('show-decisions') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  describe('recommended: Context first, Recommended next, one filled "As recommended"', () => {
    it('reads Context (why, then the question), then Recommended, then the answers', () => {
      const c = card('decide:REC');
      const context = c.querySelector('.sp-context-block');
      expect(context?.querySelector('.sp-context-label')?.textContent).toBe('Context');
      expect(context?.querySelector('.sp-why')?.textContent).toBe(WHY);
      expect(context?.querySelector('.sp-ask')?.textContent).toBe('Use date-fns for time zones?');
      const rec = c.querySelector('.sp-recommendation');
      expect(rec?.querySelector('.sp-recommendation-label')?.textContent).toBe('Recommended');
      expect(before(context, rec)).toBe(true);
      expect(before(rec, c.querySelector('.decide-options'))).toBe(true);
    });

    it('has ONE filled "As recommended" and ONE outline "Answer with a comment", and no loose choice buttons', () => {
      const b = answers('decide:REC');
      expect(b.map((x) => x.textContent?.replace(/^\d/, ''))).toEqual(['As recommended: Use date-fns', 'Answer with a comment']);
      expect(b[0].className).toContain('button-filled');
      expect(b[0].className).toContain('decide-recommended');
      expect(b[1].className).toContain('button-outline');
      expect(card('decide:REC').querySelectorAll('.button-filled')).toHaveLength(1);
    });
  });

  describe('comment with the recommended choice', () => {
    it('the comment is optional; "Own answer" needs text and says so under the field', async () => {
      const form = await openComment('decide:PLAIN');
      const field = form.querySelector('textarea') as HTMLTextAreaElement;
      expect(form.querySelector(`label[for="${field.id}"]`)?.textContent).toBe('Comment (optional)');
      const buttons = [...form.querySelectorAll('button')] as HTMLButtonElement[];
      expect(buttons.map((x) => x.textContent)).toEqual([
        'As recommended, with this comment',
        'Friday, with this comment',
        'Own answer',
        'Cancel',
      ]);
      const sent = posts.length;
      buttons.find((x) => x.textContent === 'Own answer')!.click();
      await flush();
      const error = form.querySelector('.decide-field-error') as HTMLElement;
      expect(error.hidden).toBe(false);
      expect(error.getAttribute('role')).toBe('alert');
      expect(error.textContent).toMatch(/write your answer/);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(error.id);
      expect(posts.length).toBe(sent);
    });

    it('"As recommended, with this comment" sends the recommended choice with the comment as its note', async () => {
      const form = card('decide:PLAIN').querySelector('.decide-form') as HTMLElement;
      const field = form.querySelector('textarea') as HTMLTextAreaElement;
      field.value = 'after the demo';
      field.dispatchEvent(new Event('input'));
      expect(field.hasAttribute('aria-invalid')).toBe(false);
      ([...form.querySelectorAll('button')] as HTMLButtonElement[])
        .find((x) => x.textContent === 'As recommended, with this comment')!
        .click();
      await commitNow();
      expect(lastAction()).toEqual({ type: 'resolve', sp: 'PLAIN', choice: 1, answer: 'after the demo' });
    });

    it('with the field left empty it sends the recommended choice alone', async () => {
      const form = await openComment('decide:REC');
      ([...form.querySelectorAll('button')] as HTMLButtonElement[])
        .find((x) => x.textContent === 'As recommended, with this comment')!
        .click();
      await commitNow();
      expect(lastAction()).toEqual({ type: 'resolve', sp: 'REC', choice: 2 });
    });
  });

  describe('no recommendation', () => {
    it('one bold "No recommendation: <reason>" line, no filled button, equal outline choices plus the comment', () => {
      const c = card('decide:NOREC');
      expect(c.querySelector('.sp-no-recommendation')?.textContent).toBe('No recommendation: a matter of taste');
      expect(c.querySelector('.sp-no-recommendation strong')).not.toBeNull();
      expect(c.querySelectorAll('.button-filled')).toHaveLength(0);
      const b = answers('decide:NOREC');
      expect(b.map((x) => x.textContent?.replace(/^\d/, ''))).toEqual(['Blue', 'Green', 'Answer with a comment']);
      for (const x of b) expect(x.className).toContain('button-outline');
    });
  });

  describe('an old post whose recommendation is not a choice word for word (L4)', () => {
    it('still gets one-click "As recommended", which sends the recommendation text', async () => {
      const b = answers('decide:OLD');
      expect(b[0].textContent?.replace(/^\d/, '')).toBe('As recommended');
      expect(b[0].className).toContain('button-filled');
      b[0].click();
      await commitNow();
      expect(lastAction()).toEqual({ type: 'resolve', sp: 'OLD', answer: 'Ship it on Monday morning' });
    });
  });

  describe('needs text: a track question', () => {
    it('labels its text option "Write your answer to the track", never recommended, and asks for the text under the field', async () => {
      const c = card('unstick:EX-4');
      const b = answers('unstick:EX-4');
      const write = b.find((x) => x.textContent?.includes('Write your answer to the track'))!;
      expect(write).toBeTruthy();
      expect(write.textContent).not.toMatch(/recommended/);
      expect(write.className).not.toContain('button-filled');
      expect(c.querySelector('.button-filled')).toBeNull();
      write.click();
      await flush();
      const form = card('unstick:EX-4').querySelector('.decide-form') as HTMLElement;
      const field = form.querySelector('textarea') as HTMLTextAreaElement;
      expect(form.querySelector('label')?.textContent).toBe('Your answer to the track');
      const sent = posts.length;
      (form.querySelector('.button-filled') as HTMLButtonElement).click();
      await flush();
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect((form.querySelector('.decide-field-error') as HTMLElement).hidden).toBe(false);
      expect(posts.length).toBe(sent);
    });
  });

  describe('QueueDecisions (pure)', () => {
    it('withComment keeps a recommendation text and adds the comment after it; a choice takes the comment as its note', () => {
      const rec = { action: { type: 'resolve', sp: 'Q', answer: 'Use B' } };
      const choice = { action: { type: 'resolve', sp: 'Q', choice: 2 } };
      expect(D.withComment(rec, '')).toBe('Use B');
      expect(D.withComment(rec, ' from March ')).toBe('Use B (owner comment: from March)');
      expect(D.withComment(choice, '')).toBeNull();
      expect(D.withComment(choice, 'from March')).toBe('from March');
    });

    it('a question with a recommendation never has a recommended option that needs text', () => {
      const items = D.fromInbox({
        question: [{ sp: 'Q', text: 'x?', recommendation: 'Yes', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
        stuck: [],
      });
      for (const item of items) for (const o of item.options) if (o.recommended) expect(o.needsText ?? null).toBeNull();
    });
  });
});

describe('queueInboxSeen', () => {
  // =============================================================
  // queueInboxSeen.test.ts: a card set aside with Seen in Decisions also leaves the count (Q4 in test round 5).
  //
  // Why: the counter once said one thing and the list behind it another. Since B24 there is one list (the Decisions room)
  // and one counter (on the Decisions tab since CHK-UI, which opens that room), and both agree. Here the real board client runs in
  // jsdom with a small synthetic queue.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const hourAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

  const QUEUE = {
    created: hourAgo(48),
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      {
        id: 'EX-1',
        title: 'Task EX-1',
        domain: 'dom',
        class: 'K',
        value: 5,
        content_min: 90,
        status: 'running',
        branch: 'queue/EX-1',
        started: hourAgo(3),
        depends_on: [],
        waiting_on: [],
        owned_files: ['file/a.ts'],
        owner_db: [],
        shared_patch: [],
        added_by: 'test',
        added_at: hourAgo(48),
      },
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const SILENT = [{ id: 'EX-1', branch: 'queue/EX-1', last_activity: hourAgo(2), silent_ms: 2 * 3600_000 }];

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  describe('Seen on the Decisions tab', () => {
    beforeAll(async () => {
      const state = { version: 'v1', data: { ...T.board(QUEUE, { silent: SILENT }), gitError: null, logo: false } };
      const w = window as any;
      mountBoard({
        state: () => state,
        scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      });
      await flush();
    }, 60_000);

    const roomText = () => document.querySelector('.decide')?.textContent ?? '';
    const openWaiting = async () => {
      (document.getElementById('show-decisions') as HTMLButtonElement).click();
      await flush();
    };

    it('before: the Decisions tab opens the room, which lists the silent track', async () => {
      await openWaiting();
      expect(document.getElementById('show-decisions')?.getAttribute('aria-selected')).toBe('true');
      expect(document.getElementById('panel')?.hidden).toBe(true);
      expect(roomText()).toContain('EX-1');
      expect(document.getElementById('show-decisions')?.dataset.count).toBe('1');
      expect(document.getElementById('inbox')).toBeNull();
    });

    it('after: the counter is gone and the room it opens says nothing is waiting', async () => {
      const seen = document.querySelector('.decide-card button[aria-label^="Seen"]') as HTMLButtonElement | null;
      expect(seen).toBeTruthy();
      seen!.click();
      await flush();
      expect(document.getElementById('show-decisions')?.dataset.count).toBeUndefined();
      expect(document.getElementById('show-decisions')?.getAttribute('aria-label')).toBe('Decisions');
      await openWaiting();
      expect(roomText()).not.toContain('EX-1');
      expect(roomText()).toContain('Nothing waiting on you');
    });
  });
});

describe('queueBoardLandingSeen', () => {
  // =============================================================
  // queueBoardLandingSeen.test.ts: the landing rule when nothing is new (board step B24).
  //
  // The board lands in Decisions only when a decision is new since the last visit. Here the browser already saw every
  // decision that waits (queue-board-decisions-seen) and the owner last used Project lanes, so the board opens Project
  // lanes; the count stays on "Waiting on you". The companion case (a first visit, so everything is new) is in
  // queueBoardOneQuestion.test.ts. The whole board runs in jsdom with a small synthetic queue (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const task = (id: string, status: string) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 90,
    status,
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
    tasks: [task('EX-1', 'proposed'), task('EX-2', 'waiting')],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
  };
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;

  beforeAll(async () => {
    const state = {
      version: 'v1',
      data: { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), boardSwitches: KK.boardSwitches(KK.STANDARD, null) },
    };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        // The last visit saw the one decision that waits, and the owner was in Project lanes.
        localStorage.setItem('queue-board-decisions-seen', JSON.stringify(['approve:EX-1']));
        localStorage.setItem('queue-board-view', 'lanes');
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

  describe('the landing rule: nothing new since the last visit', () => {
    it('opens the queue view used last, not Decisions', () => {
      expect($('show-decisions').getAttribute('aria-selected')).toBe('false');
      expect($('show-lanes').getAttribute('aria-selected')).toBe('true');
      expect(document.querySelector('.decide')).toBeNull();
    });

    it('the counter on the Decisions tab still shows what waits, and the tab opens Decisions', async () => {
      expect($('show-decisions').dataset.count).toBe('1');
      $('show-decisions').click();
      await flush();
      expect($('show-decisions').getAttribute('aria-selected')).toBe('true');
      expect(document.querySelector('.decide-card[data-key="approve:EX-1"]')).not.toBeNull();
    });
  });
});

describe('queueBoardPrompts', () => {
  // =============================================================
  // queueBoardPrompts.test.ts (PERM-1B): the "Permission prompts in the main session" card in the Statistics tab. The server
  // (queue-board/data/statistics.mjs boardPrompts) counts the permission-prompt rows per hour of main-session work over the
  // Statistics window (lib/eventStatistics.js promptStatistics, the same as `ravenseat stats prompts`); the board only shows
  // them. Two prompt rows and one session row in the same clock hour read as 2 per hour.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const HOUR = 3_600_000;
  const now = Date.now();
  // The start of a clock hour two hours back, so the three rows share one hour and lie inside the window.
  const hourStart = Math.floor(now / HOUR) * HOUR - 2 * HOUR;
  const at = (min: number) => new Date(hourStart + min * 60_000).toISOString();
  const rows = [
    { time: at(5), event: 'session', session: 'fake-session', cost_usd: 1 },
    { time: at(10), event: 'permission-prompt', tool: 'Bash', first: 'git push', mode: 'default' },
    { time: at(40), event: 'permission-prompt', tool: 'Bash', first: 'git push', mode: 'acceptEdits' },
    { time: new Date(now - 30 * 86_400_000).toISOString(), event: 'permission-prompt', tool: 'Bash', first: 'rm', mode: 'default' }, // outside
    { time: at(20), event: 'load', command: 'fill' }, // another event: not work, not a prompt
  ];

  const queue = { limits: {}, projects: {}, areas: {}, tasks: [], question: {}, resolutions: {}, changelog: [] };
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
  let prompts: any = null;

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };

  beforeAll(async () => {
    const data = await import('../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs');
    prompts = data.boardPrompts(rows, { now });
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/statistics'))
            return { ok: true, status: 200, json: async () => ({ version: 's1', data: { ...S.statistics(queue, []), timeLogError: null, prompts } }) };
          if (filePath.startsWith('/api/state'))
            return {
              ok: true,
              status: 200,
              json: async () => (filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state),
            };
          return { ok: true, status: 200, json: async () => ({}) };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('Statistics: permission prompts in the main session (PERM-1B)', () => {
    it('the server counts two prompt rows and a session row in one hour as 2 per hour, over the Statistics window', () => {
      expect(prompts).toMatchObject({
        prompts: 2,
        work_hours: 1,
        per_hour: 2,
        by_tool: [{ tool: 'Bash', n: 2 }],
        by_first: [{ first: 'git push', n: 2 }],
        by_mode: { default: 1, acceptEdits: 1 },
        days: S.WINDOW_DAYS,
      });
    });

    it('the Statistics tab shows the card with 2 per hour and the breakdown', async () => {
      (document.getElementById('show-statistics') as HTMLButtonElement).click();
      await flush();
      const card = document.querySelector('[aria-labelledby="prompt-stat-title"]') as HTMLElement;
      expect(card).not.toBeNull();
      expect(card.querySelector('h4')?.textContent).toBe(`Permission prompts in the main session, last ${S.WINDOW_DAYS} days`);
      expect(card.querySelector('.prompt-per-hour')?.textContent).toBe('2 per hour: 2 prompts in 1 hour of main-session work.');
      const cells = [...card.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
      expect(cells).toEqual([
        ['Tool', 'Bash', '2'],
        ['First word', 'git push', '2'],
        ['Mode', 'acceptEdits', '1'],
        ['Mode', 'default', '1'],
      ]);
    });
  });
});

describe('queueBoardSilent', () => {
  // =============================================================
  // queueBoardSilent.test.ts: the "silent" badge on a running card and the "Blockers last 7 days" table in Statistics.
  //
  // The server measures SILENT (queueLogic.silentTracks, cached) and passes the list to queueBoard.board; the blocker
  // table comes from queueLogic.blockerSummary in /api/statistics. Here: the card summary gets `silent`, and the whole
  // board runs in jsdom with a small synthetic queue (no real data) and shows the badge and the table.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js') as { statistics: (queue: unknown, rows: unknown[]) => any };
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as { blockerSummary: (queue: unknown, option?: unknown) => unknown[] };

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const hourAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

  function makeQueue() {
    const task = (id: string, extra: Record<string, unknown>) => ({
      id,
      title: `Task ${id}`,
      domain: `dom-${id}`,
      class: 'K',
      value: 5,
      content_min: 90,
      depends_on: [],
      waiting_on: [],
      owned_files: [`file/${id}.ts`],
      owner_db: [],
      shared_patch: [],
      added_by: 'test',
      added_at: hourAgo(48),
      ...extra,
    });
    return {
      created: hourAgo(48),
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1', { status: 'running', branch: 'queue/EX-1', started: hourAgo(2) }),
        task('EX-2', { status: 'running', branch: 'queue/EX-2', started: hourAgo(2) }),
        task('EX-3', {
          status: 'waiting',
          blocks: [
            { code: 'gate-red', from: hourAgo(5), to: hourAgo(3) },
            { code: 'context', from: hourAgo(1) },
          ],
        }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }
  const SILENT = [{ id: 'EX-1', branch: 'queue/EX-1', last_activity: hourAgo(0.5), silent_ms: 30 * 60_000 }];

  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  describe('the card summary', () => {
    it('a silent track gets silent with minutes; the others get null', () => {
      const b = T.board(makeQueue(), { silent: SILENT });
      const cards = b.columns.inProgress as { id: string; silent: unknown }[];
      expect(cards.find((k) => k.id === 'EX-1')?.silent).toEqual({ minutes: 30, last_activity: SILENT[0].last_activity });
      expect(cards.find((k) => k.id === 'EX-2')?.silent).toBeNull();
      // Without the option (older callers) nothing is marked.
      expect((T.board(makeQueue()).columns.inProgress as { silent: unknown }[]).every((k) => k.silent === null)).toBe(true);
    });
  });

  describe('the board in jsdom', () => {
    beforeAll(async () => {
      const queue = makeQueue();
      const state = { version: 'v1', data: { ...T.board(queue, { silent: SILENT }), gitError: null, logo: false } };
      const stat = {
        version: 's1',
        data: { ...S.statistics(queue, []), blockers: L.blockerSummary(queue, { days: 7 }), timeLogError: null },
      };
      const w = window as any;
      mountBoard({
        before() {
          w.fetch = async (filePath: string) => ({
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/statistics')
                  ? filePath.includes(`version=${stat.version}`)
                    ? { version: stat.version, unchanged: true }
                    : stat
                  : {},
          });
        },
      });
      await flush();
    }, 60_000);

    it('shows the silent badge on the silent card only, with the advice as text', () => {
      const silentCard = document.querySelector('.summary[data-id="EX-1"]') as HTMLElement;
      const otherCard = document.querySelector('.summary[data-id="EX-2"]') as HTMLElement;
      expect(silentCard).not.toBeNull();
      const badge = silentCard.querySelector('.silent-badge') as HTMLElement;
      expect(badge?.textContent).toBe('silent');
      expect(badge.getAttribute('title')).toContain('ravenseat resume EX-1 --reason context');
      // Keyboard and screen reader users get the same text (not only the tooltip).
      expect(silentCard.textContent).toContain('Silent for 30 min');
      expect(otherCard.querySelector('.silent-badge')).toBeNull();
    });

    it('the Statistics view has the table "Blockers last 7 days", top first', async () => {
      (document.getElementById('show-statistics') as HTMLButtonElement).click();
      await flush();
      // Since S2 the table is a card in the Flow section, with an h4 under the section's h3.
      const section = document.querySelector('[aria-labelledby="blocker-stat-title"]') as HTMLElement;
      expect(section).not.toBeNull();
      expect(section.querySelector('h4')?.textContent).toBe('Blockers last 7 days');
      const rows = [...section.querySelectorAll('tbody tr')].map((tr) =>
        [...tr.children].map((c) => c.textContent),
      );
      expect(rows).toEqual([
        ['gate-red', '1', '2 h 0 min'],
        ['context', '1 (1 open)', '1 h 0 min'],
      ]);
      expect([...section.querySelectorAll('thead th')].map((th) => th.getAttribute('scope'))).toEqual([
        'col',
        'col',
        'col',
      ]);
    });
  });
});

describe('queueBoardSince', () => {
  // =============================================================
  // queueBoardSince.test.ts: the "Since you left" band in Decisions (roadmap 3e AW-2, AW-3, AW-8;
  // plans/borte-flate-vurdering-2026-11-21.md, owner answers 21.11 as recommended).
  //
  // Locks: the band sits under the Decisions head with the window in words, the numbers and the events (a failure says
  // "Failed" in words, an event with a task links to its card with the J2 deep link); the window choice is fetched and
  // remembered in this browser; "Mark seen" posts the seen mark and the band starts from now; the band on screen for a
  // few seconds posts the mark once, keeping the visit's window (?from=); X hides it for the visit; it is left out when
  // nothing happened or with board.sinceLast off; "Decided" follows the band's window. The whole board runs in jsdom.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const queue = {
    created: old,
    limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      {
        id: 'EX-1',
        title: 'Task EX-1',
        domain: 'd',
        class: 'K',
        value: 5,
        content_min: 90,
        status: 'proposed',
        depends_on: [],
        waiting_on: [],
        owned_files: ['f/EX-1.ts'],
        added_by: 'test',
        added_at: old,
      },
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const now = new Date().toISOString();
  const since = (over: any = {}) => ({
    on: true,
    default_choice: 'last-seen',
    seen: { at: old, by: 'board', previous: null },
    window: { choice: 'last-seen', used: 'last-seen', from: Date.parse(old), to: Date.now(), note: null, text: 'since 21:40 yesterday (9 h 20 min)' },
    summary: {
      counts: { merged: 6, recovered: 2, blocked: 1, waiting: 1, spend_usd: 4.5, longest_stretch_h: 3.2 },
      events: [
        { time: now, kind: 'gate-red', task: 'EX-2', fail: true, text: 'EX-2 quick gate red: npm test' },
        { time: now, kind: 'push', task: null, fail: false, text: 'Pushed 2 tasks to main' },
      ],
      total_events: 12,
      more: 10,
      empty: false,
    },
    decided: [{ verb: 'decide', id: 'Q7', what: 'yes', at: now, by: 'owner' }],
    ...over,
  });

  let state: any;
  let sinceAnswer: any = since();
  const gets: string[] = [];
  const posts: { path: string; body: any }[] = [];
  const timers: (() => void)[] = [];
  const band = () => document.querySelector('.since') as HTMLElement | null;
  const refetch = async () => {
    state = { version: `v${Math.random()}`, data: state.data };
    window.dispatchEvent(new Event('focus'));
    await flush();
  };

  beforeAll(async () => {
    state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), boardSwitches: KK.boardSwitches(KK.STANDARD, null) } };
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        // The "on screen a few seconds" timer (5 s) is kept here, so the test runs it when it wants.
        const realTimeout = w.setTimeout.bind(w);
        w.setTimeout = (f: () => void, ms?: number) => (ms === 5000 ? (timers.push(f), 0) : realTimeout(f, ms));
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? '{}') });
          else gets.push(filePath);
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/since')
                  ? sinceAnswer
                  : filePath.startsWith('/api/seen')
                    ? { ok: true, seen: { at: now, by: 'board' } }
                    : { ok: false, message: 'not in this test' },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('the band in Decisions', () => {
    it('the board lands in Decisions and shows the band under the head', () => {
      expect(document.getElementById('show-decisions')?.getAttribute('aria-selected')).toBe('true');
      const b = band();
      expect(b).toBeTruthy();
      expect(b!.previousElementSibling?.classList.contains('decide-head')).toBe(true);
      expect(b!.textContent).toContain('Since you left');
      expect(b!.textContent).toContain('since 21:40 yesterday (9 h 20 min)');
      const numbers = [...b!.querySelectorAll('.since-number')].map((x) => x.textContent);
      expect(numbers).toEqual(['6merged', '2recovered without you', '1blocked now', '1waiting on you', '$4.50spend']);
      expect(gets.some((g) => g.startsWith('/api/since'))).toBe(true);
    });

    it('a failure says Failed in words and a task links to its card', () => {
      const rows = [...band()!.querySelectorAll('.since-event')];
      expect(rows).toHaveLength(2);
      expect(rows[0].classList.contains('fail')).toBe(true);
      expect(rows[0].querySelector('.since-fail')?.textContent).toBe('Failed');
      expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('#view=flat&task=EX-2');
      expect(rows[1].querySelector('.since-fail')).toBeNull();
      expect(rows[1].querySelector('a')).toBeNull();
      expect(band()!.querySelector('.since-events summary')?.textContent).toBe('Latest events (2 of 12)');
    });

    it('Decided follows the window', () => {
      const summary = document.querySelector('.decide-done summary')?.textContent;
      expect(summary).toBe('Decided, since last seen (1)');
    });

    it('after a few seconds on screen it sets the seen mark once and keeps the window for the visit', async () => {
      expect(timers.length).toBeGreaterThan(0);
      timers.splice(0).forEach((f) => f());
      await flush();
      expect(posts.filter((p) => p.path === '/api/seen')).toHaveLength(1);
      gets.length = 0;
      await refetch();
      const again = gets.filter((g) => g.startsWith('/api/since'));
      expect(again.at(-1)).toContain(`from=${Date.parse(old)}`);
      timers.splice(0).forEach((f) => f());
      await flush();
      expect(posts.filter((p) => p.path === '/api/seen')).toHaveLength(1);
    });

    it('the window choice is fetched and remembered in this browser', async () => {
      gets.length = 0;
      const select = band()!.querySelector('select') as HTMLSelectElement;
      select.value = '7d';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      expect(gets.at(-1)).toBe('/api/since?window=7d');
      expect(localStorage.getItem('queue-board-since-window')).toBe('7d');
    });

    it('Mark seen posts the mark; with nothing new the band goes away', async () => {
      sinceAnswer = since({ summary: { ...since().summary, events: [], total_events: 0, more: 0, empty: true } });
      const button = [...band()!.querySelectorAll('button')].find((x) => x.textContent === 'Mark seen') as HTMLButtonElement;
      button.click();
      await flush();
      expect(posts.filter((p) => p.path === '/api/seen')).toHaveLength(2);
      expect(band()).toBeNull();
    });

    it('X hides it for the visit', async () => {
      sinceAnswer = since();
      await refetch();
      expect(band()).toBeTruthy();
      (band()!.querySelector('.since-close') as HTMLButtonElement).click();
      await flush();
      expect(band()).toBeNull();
    });
  });

  describe('board.sinceLast off', () => {
    it('no band, and Decided is today again', async () => {
      sinceAnswer = { on: false, default_choice: 'last-seen' };
      await refetch();
      expect(band()).toBeNull();
      expect(document.querySelector('.decide-done summary')).toBeNull();
    });
  });
});

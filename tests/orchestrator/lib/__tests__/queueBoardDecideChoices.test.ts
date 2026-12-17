/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardDecideChoices.test.ts (UXD-3): Decide shows every choice and keeps the room quiet.
//   - A question with a recommendation shows every option as its own button (the recommended one filled) plus a
//     quiet "Other / Comment", with the question above the Context block (board/question.js).
//   - "Since you left" and "Sort" are one closed line each; Project catalog and Not building sit behind a link.
//   - "Seen" on a stuck card is posted to the server (decide-seen), which records it in decide-seen.json, so the card
//     stays hidden after a reload and in `ravenseat decide` (lib/decideSeen.js hideSeen on both).
//   - Away mode: "Away mode on" and "N approved ready" with "Apply approved" (away-apply), nothing when off and empty.
//   - The head warns on held-back tasks instead of "Nothing waiting on you"; no listening line with nothing waiting.
//   - The pure state parts (queue-board/data/state.mjs): awayView, questionLinesOf, autoDecidedRows.
// The whole board runs in jsdom with a small synthetic queue (no real data, no process).
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountBoard, resetBoardWindow } from './boardClient';
import { autoDecidedRows, awayView, questionLinesOf } from '../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
const DSEEN = require('../../../../plugin/scripts/orchestrator/lib/decideSeen.js') as any;
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const iso = new Date(Date.now() - 86_400_000).toISOString();
const queue = {
  created: iso,
  limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
  tasks: [],
  projects: {},
  areas: {},
  question: [],
  resolutions: [],
  changelog: [],
};
const inbox = () => ({
  question: [
    {
      sp: 'Q-1',
      type: 'question',
      text: 'Which vendor?',
      context: 'Two vendors fit the budget.',
      recommendation: 'Vendor B',
      choices: [{ label: 'Vendor A' }, { label: 'Vendor B', recommended: true }, { label: 'Vendor C' }],
      direct: ['T-1'],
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
const dataOf = (extra: object = {}) => ({
  ...T.board(queue),
  inbox: inbox(),
  gitError: null,
  logo: false,
  features: KK.features(KK.STANDARD),
  catalogGroups: [{ title: 'Design language', entries: [{ id: 'D-0001', title: 'Tokens', status: 'accepted' }] }],
  notBuilding: [{ id: 'NB-1', title: 'A mobile app', status: 'not-building' }],
  ...extra,
});
const since = {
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
const state: { version: string; data: any } = { version: 'v1', data: dataOf() };
const posts: { path: string; body: any }[] = [];

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const q = (s: string) => document.querySelector(s) as HTMLElement | null;
const poll = async (version: string, data: any) => {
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
      w.fetch = async (filePath: string, init: any = {}) => {
        if (init.method === 'POST') posts.push({ path: filePath, body: JSON.parse(init.body ?? 'null') });
        return {
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/since')
                ? since
                : filePath.startsWith('/api/settings')
                  ? { ok: false, message: 'not in this test' }
                  : { ok: true, message: 'ok', info: [] },
        };
      };
    },
  });
  await flush();
}, 60_000);

describe('a question shows every choice', () => {
  it('draws each option as its own button, the recommended one filled, then Other / Comment', () => {
    const card = q('.decide-card[data-key="decide:Q-1"]')!;
    const buttons = [...card.querySelectorAll('.decide-options button')] as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(['1Vendor A', '2As recommended: Vendor B', '3Vendor C', 'Other / Comment']);
    expect(buttons[1].classList.contains('button-filled')).toBe(true);
    expect(buttons[0].classList.contains('button-outline')).toBe(true);
    expect(buttons[2].classList.contains('button-outline')).toBe(true);
    expect(buttons[3].classList.contains('button-filled')).toBe(false);
  });

  it('puts the question above the Context block', () => {
    const block = q('.decide-card[data-key="decide:Q-1"] .sp-context-block')!;
    const kids = [...block.children].map((c) => c.className.split(' ')[0]);
    expect(kids.indexOf('decide-title')).toBeLessThan(kids.indexOf('sp-context-label'));
    expect(kids.indexOf('sp-context-label')).toBeLessThan(kids.indexOf('sp-why'));
  });

  it('answers with a choice that is not recommended straight from its button', async () => {
    const button = [...document.querySelectorAll('.decide-card[data-key="decide:Q-1"] .decide-options button')][2] as HTMLButtonElement;
    button.click();
    await flush();
    expect(q('.decide-card[data-key="decide:Q-1"]')).toBeNull();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }));
    await flush();
    expect(q('.decide-card[data-key="decide:Q-1"]')).not.toBeNull();
  });
});

describe('the room is quiet by default', () => {
  it('Since you left is one closed line with Expand and Mark seen', async () => {
    const band = q('.since')!;
    expect(band).not.toBeNull();
    expect(q('.since-title')!.textContent).toBe('Since last seen: 4 merged · 1 blocked · $2.10');
    expect(band.querySelector('.since-numbers')).toBeNull();
    expect(band.querySelector('.since-events')).toBeNull();
    const expand = band.querySelector('.since-expand') as HTMLButtonElement;
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect([...band.querySelectorAll('button')].some((b) => b.textContent === 'Mark seen')).toBe(true);
    expand.click();
    await flush();
    expect(q('.since .since-numbers')).not.toBeNull();
    (q('.since .since-expand') as HTMLButtonElement).click();
    await flush();
    expect(q('.since .since-numbers')).toBeNull();
  });

  it('Sort (N) is closed by default', () => {
    const sort = q('details.decide-sort') as HTMLDetailsElement;
    expect(sort).not.toBeNull();
    expect(sort.open).toBe(false);
    expect(sort.querySelector('summary')!.textContent).toBe('Sort (1)');
  });

  it('Project catalog and Not building sit behind a link, not in the room', async () => {
    expect([...document.querySelectorAll('.decide summary')].map((s) => s.textContent)).not.toContain('Project catalog (1)');
    const links = [...document.querySelectorAll('.decide-reference button')] as HTMLButtonElement[];
    expect(links.map((b) => b.textContent)).toEqual(['Project catalog (1)', 'Not building (1)']);
    links[1].click();
    await flush();
    expect([...document.querySelectorAll('.decide summary')].map((s) => s.textContent)).toContain('Not building (1)');
  });
});

describe('Seen on a stuck card is kept on the server', () => {
  it('folds the raw ravenseat command of a stuck card under Details', () => {
    const card = q('.decide-card[data-key="unstick:T-8"]')!;
    const plain = [...card.querySelectorAll(':scope > .decide-context')].map((p) => p.textContent);
    expect(plain.some((x) => x?.includes('ravenseat resume'))).toBe(false);
    const fold = card.querySelector('details.decide-more') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain('ravenseat resume T-8 --reason fix');
  });

  it('posts decide-seen for the card, and does not say "until the board is reloaded"', async () => {
    posts.length = 0;
    const card = q('.decide-card[data-key="unstick:T-8"]')!;
    const seen = [...card.querySelectorAll('.decide-options button')].find((b) => b.textContent?.includes('Seen')) as HTMLButtonElement;
    seen.click();
    await flush();
    expect(posts).toContainEqual({ path: '/api/action', body: { type: 'decide-seen', id: 'T-8' } });
    expect(document.body.textContent).not.toContain('until the board is reloaded');
  });

  it('a recorded Seen hides the card in the inbox the board and ravenseat decide both read', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'uxd3-seen-'));
    try {
      const box = inbox();
      const card = DSEEN.stuckCards(box, DEC)[0];
      expect(DSEEN.markSeen(folder, [{ key: card.key, fp: card.fp }]).ok).toBe(true);
      const after = DSEEN.hideSeen(box, DSEEN.readSeen(folder), DEC);
      expect(after.stuck).toEqual([]);
      expect(DEC.fromInbox(after).map((x: any) => x.key)).not.toContain('unstick:T-8');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('away mode and the head', () => {
  it('shows Away mode on and N approved ready; Apply approved runs away-apply', async () => {
    await poll('v2', dataOf({ away: { on: true, why: 'switch', ready: 2 } }));
    const head = q('.decide-head')!;
    expect(head.textContent).toContain('Away mode on');
    expect(head.textContent).toContain('2 approved ready');
    posts.length = 0;
    const apply = [...head.querySelectorAll('button')].find((b) => b.textContent === 'Apply approved') as HTMLButtonElement;
    apply.click();
    await flush();
    expect(posts).toContainEqual({ path: '/api/action', body: { type: 'away-apply' } });
  });

  it('shows nothing when away is off and nothing waits', async () => {
    await poll('v3', dataOf({ away: { on: false, why: null, ready: 0 } }));
    const head = q('.decide-head')!;
    expect(head.textContent).not.toContain('Away mode');
    expect(head.textContent).not.toContain('approved ready');
  });

  it('warns on a held-back task instead of "Nothing waiting on you", with no listening line', async () => {
    const data = dataOf({ heldBack: [{ id: 'EX-1', file: 'src/a.ts' }] });
    data.inbox = { ...data.inbox, question: [], stuck: [], sort: [], count: 0 };
    await poll('v4', data);
    expect(q('.decide-head .decide-attention')!.textContent).toContain('EX-1: src/a.ts');
    expect(document.body.textContent).not.toContain('Nothing waiting on you');
    expect(q('.decide-head .inbox-listening')).toBeNull();
  });

  it('shows Why now and the auto-merge under Decided for you', async () => {
    const data = dataOf({
      questionLines: { 'Q-1': { whyNow: 'The vendor call closes Friday.', grant: null } },
      autoDecided: [{ source: 'auto', id: 'EX-9', title: 'Auto one', what: 'Auto one', category: 'Auto-merge', who: 'Done by the pulse', why: 'merged without you', at: new Date().toISOString(), undo: 'merged: ravenseat undo EX-9', undo_parts: { when: 'merged', cli: 'ravenseat undo EX-9', note: null } }],
    });
    await poll('v5', data);
    expect(q('.decide-card[data-key="decide:Q-1"] .decide-why-now')!.textContent).toBe('Why now: The vendor call closes Friday.');
    const forYou = q('details.decide-for')!;
    expect(forYou.querySelector('summary')!.textContent).toBe('Decided for you (1)');
    expect(forYou.textContent).toContain('ravenseat undo EX-9');
  });
});

describe('the state parts (queue-board/data/state.mjs)', () => {
  it('awayView counts only the asks answered "Run it" by the owner', () => {
    const rec = { status: 'queued', tool: 'Bash', rule: 'push', command: 'git push origin main', at: '2026-12-17T08:00:00.000Z', question: true };
    const asks = { 'ask-1': rec, 'ask-2': { ...rec } };
    const text = AW.questionFor('ask-1', rec)['ask-1'].text;
    const q2 = {
      question: { 'ask-1': { text }, 'ask-2': { text } },
      resolved: ['ask-1', 'ask-2'],
      resolutions: {
        'ask-1': { answer: 'Run it', by: 'owner', time: '2026-12-17T09:00:00.000Z' },
        'ask-2': { answer: 'Leave it', by: 'owner', time: '2026-12-17T09:00:00.000Z' },
      },
    };
    expect(awayView({ on: true, why: 'switch' }, asks, q2)).toEqual({ on: true, why: 'switch', ready: 1 });
    expect(awayView({ on: false }, {}, q2)).toEqual({ on: false, why: null, ready: 0 });
  });

  it('questionLinesOf keeps the why-now and file grant lines that are set', () => {
    const lines = questionLinesOf({
      'Q-1': { text: 'a', why_now: ' Friday ' },
      'Q-2': { text: 'b', actions: { 1: { task: 'EX-1', addFiles: ['src/a.ts'] } } },
      'Q-3': { text: 'c' },
    });
    expect(lines['Q-1']).toEqual({ whyNow: 'Friday', grant: null });
    expect(lines['Q-2'].grant).toMatch(/^File grant: src\/a\.ts to EX-1/);
    expect(lines['Q-3']).toBeUndefined();
  });

  it('autoDecidedRows takes started auto-merges and done auto-defers, newest first', () => {
    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const rows = [
      { time: '2026-12-17T10:00:00.000Z', step: 'merge', task: 'EX-1', kind: 'merge', outcome: 'started' },
      { time: '2026-12-17T11:00:00.000Z', step: 'defer', task: 'EX-2', kind: 'defer', outcome: 'done: 2 items deferred' },
      { time: '2026-12-17T11:30:00.000Z', step: 'defer', task: 'EX-3', kind: 'defer', outcome: 'failed' },
      { time: '2026-12-17T11:40:00.000Z', step: 'merge', task: 'EX-4', kind: 'skip', reason: 'red' },
      { time: '2026-11-01T11:40:00.000Z', step: 'merge', task: 'EX-5', kind: 'merge', outcome: 'started' },
    ];
    const out = autoDecidedRows(rows, { tasks: [{ id: 'EX-1', title: 'One', status: 'done' }] }, { now });
    expect(out.map((r) => [r.id, r.category])).toEqual([
      ['EX-2', 'Auto-defer'],
      ['EX-1', 'Auto-merge'],
    ]);
    expect(out[1].undo_parts.cli).toBe('ravenseat undo EX-1');
    expect(out[0].why).toContain('2 items deferred');
  });
});

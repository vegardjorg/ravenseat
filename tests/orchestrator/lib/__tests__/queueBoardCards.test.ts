/**
 * @vitest-environment jsdom
 */
// =============================================================
// queueBoardCards.test.ts (UXD-2): calmer cards and a side panel that reads top down.
//   1. A ready card in Ready now shows title, id, project (not inside a Project lane), at most one status signal and its
//      size only when heavy: no Ready now badge, no Add to focus or "at …" buttons, no second cloud checkbox.
//   2. The side panel shows the status, project, blockers and the 2-3 main actions before the mission; the mission and
//      the technical details are folded; a proposed card has Approve. The batch queue fold starts closed.
//   3. A review card with open review items or a merge conflict lists them in the panel; the card carries at most one
//      conflict pill. Reviews read "1/2 reviews · 1 critical".
// The whole board is mounted in jsdom (tests/.../boardClient.ts), with the board data from lib/queueBoard.js; no
// process and no server.
// =============================================================
/* e2e-ok: mounts the whole board in jsdom (cards and side panel as drawn, as queueBoardBulk.test.ts UX-1); no process or server */
import { describe, it, expect, beforeAll } from 'vitest';
import { mountBoard, resetBoardWindow } from './boardClient';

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
    task('EX-9', { status: 'done', delivered: iso, started: iso, done: iso, qa_status: 'waiting', labels: ['visual'] }),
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

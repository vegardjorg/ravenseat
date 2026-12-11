/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiPlanWork.test.ts: board UI tests in one jsdom window: plan work on the board: the roadmap, plan cleanup, the
// post check, document search and plan to tasks.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';
import fs from 'fs';
import os from 'node:os';
import path from 'path';

describe('queueBoardPlansRoadmap', () => {
  // =============================================================
  // queueBoardPlansRoadmap.test.ts: the Roadmap and the plan page in the Plans room (P1 and P2 of
  // plans/plans-tab-ux-review-2026-11-19.md; concept B, with the horizons as columns on a wide screen).
  //
  // What the tests prove:
  //   - the roadmap reads top to bottom: one section per horizon with a heading and its count ("Now, 2 plans"), each plan
  //     a list item whose button name is the title and whose description is the status line (status, area, next step),
  //   - the row shows the person's summary, else the lead from the plan document (marked), else "No summary yet",
  //   - a wide screen gets the horizons side by side as columns (the Queue's column header), a narrow one a list, and
  //     the layout toggle saves the viewer's choice,
  //   - 300+ plans stay readable: long sections fold past N with "Show n more", Done is folded, a search unfolds all,
  //     and Compact gives one line per plan,
  //   - the plan page leads with the title, the status sentence and the summary, then the actions, the plan document and
  //     the tasks; the technical facts are last under Details, closed by default and remembered; the CLI lines are chips
  //     under More,
  //   - nothing is set with innerHTML.
  // The view is the repo's own plans/roadmap.js, run in jsdom with the real QueuePlanView (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const roadmapJs = readFileSync(join(CLIENT, 'plans', 'roadmap.js'), 'utf8');
  const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');

  type Post = Record<string, unknown>;

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      summary: null,
      project: 'auth',
      module: 'account',
      priority: 'later',
      now_category: [],
      priority_set_by: 'owner',
      maturity: 'idea',
      size: 'M',
      deadline: null,
      sources: [],
      ownerQuestions: [],
      legal_open: 0,
      stale: false,
      finished: 0,
      total: 0,
      queue: [],
      active: null,
      inbox: null,
      lead: null,
      history: [],
      depends_on: [],
      blocks: [],
      ...extra,
    };
  }

  function data(entries: Post[]) {
    return {
      exists: true,
      modules: [
        { oid: 'account', title: 'Account' },
        { oid: 'data', title: 'Data and sync' },
      ],
      projects: {},
      entries,
      view: { startView: 'roadmap', roadmapLayout: 'auto', roadmapFoldAfter: 8, leadFromDocument: true },
    };
  }

  /** The same small element helper as plans.js. */
  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  function setup({ width = 1440, prefs = {}, state = {}, detailsOpen = false } = {}) {
    const w: any = { QueuePlanView: V };
    new Function('window', roadmapJs)(w);
    const calls: { use: Post[]; prefs: Post[]; details: boolean[]; expanded: string[] } = {
      use: [],
      prefs: [],
      details: [],
      expanded: [],
    };
    const expanded = new Set<string>();
    const t = { filter: V.emptyFilter(), search: '', surface: 'roadmap', entry: null, ...state };
    const h = {
      el,
      state: () => t,
      use: (change: Post) => calls.use.push(change),
      width: () => width,
      prefs: () => ({ layout: null, group: 'horizon', compact: false, ...prefs }),
      setPref: (p: Post) => calls.prefs.push(p),
      isExpanded: (id: string) => expanded.has(id),
      toggleExpanded: (id: string) => {
        calls.expanded.push(id);
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
      },
      detailsOpen: () => detailsOpen,
      setDetailsOpen: (v: boolean) => calls.details.push(v),
      activeFilters: () => el('div', { class: 'plans-chips' }),
      copyButton: (text: string, label: string) => el('button', { type: 'button', text: 'Copy', 'aria-label': label }),
      cliChip: (command: string) => el('span', { class: 'cli-chip' }, el('code', { text: command })),
      tabContent: (tab: string) => el('div', { class: `stub-tab-${tab}`, text: `tab ${tab}` }),
      planDocument: (p: Post) => el('div', { class: 'stub-doc', text: `doc of ${p.id}` }),
      showInQueue: () => {},
      search: (value: string) => calls.use.push({ search: value }),
      date: (x: string) => x,
    };
    return { w, h, calls };
  }

  function draw(entries: Post[], o: Parameters<typeof setup>[0] = {}) {
    const { w, h, calls } = setup(o);
    const d = data(entries);
    const match = V.filter(d.entries, h.state().filter, h.state().search);
    const node = w.QueuePlanRoadmap.cells(h, d, match);
    document.body.replaceChildren(node);
    return { node, calls, w, h, d };
  }

  const MIX = [
    entry('PL-ASK', { priority: 'owner', ownerQuestions: [{ id: 'Q-OFF', resolved: false }] }),
    entry('PL-AUTH', {
      priority: 'now',
      maturity: 'partial',
      finished: 3,
      total: 7,
      summary: 'Users get accounts so they keep their streaks when they change phones.',
    }),
    entry('PL-BILL', { priority: 'now', maturity: 'ready', lead: { text: 'Charge for the pro plan.', path: 'docs/b.md' } }),
    entry('PL-SOCIAL', { priority: 'later', module: 'data' }),
    entry('PL-DONE', { maturity: 'built' }),
  ];

  describe('the roadmap reads top to bottom', () => {
    it('one section per horizon, with a heading and its count', () => {
      const { node } = draw(MIX, { width: 1000 });
      const heads = [...node.querySelectorAll('.roadmap-section')].map((s) => s.getAttribute('aria-label'));
      expect(heads).toEqual(['Waiting on you, 1 plan', 'Now, 1 plan', 'Next, 1 plan', 'Later, 1 plan', 'Done, 1 plan']);
      expect(node.querySelector('.roadmap-section h2')?.textContent).toBe('Waiting on you');
      expect(node.querySelector('.roadmap-section .counter')?.textContent).toBe('1');
    });

    it('a plan is a list item: the title is the button, the status line describes it', () => {
      const { node } = draw(MIX, { width: 1000 });
      const card = node.querySelector('[data-roadmap-entry="PL-AUTH"]') as HTMLElement;
      expect(card.tagName).toBe('LI');
      const button = card.querySelector('button.roadmap-card-link') as HTMLElement;
      expect(button.textContent).toBe('Title PL-AUTH');
      // P4: the card describes itself with its status line and, for a plan with tasks, its progress in words
      const [lineId, progressId] = String(button.getAttribute('aria-describedby')).split(' ');
      const line = document.getElementById(lineId);
      expect(line?.textContent).toBe('Being built: 3 of 7 tasks done · Account');
      const progress = document.getElementById(progressId) as HTMLElement;
      expect(progress.textContent).toBe('43% done');
      expect(progress.querySelector('.plans-progress-bar')?.getAttribute('aria-hidden')).toBe('true');
      expect((progress.querySelector('.plans-progress-fill') as HTMLElement).style.getPropertyValue('--progress')).toBe('43%');
      expect(card.querySelector('.roadmap-card-sentence')?.textContent).toBe(
        'Users get accounts so they keep their streaks when they change phones.',
      );
    });

    it('the next step and warnings are words in the line', () => {
      const { node } = draw(MIX, { width: 1000 });
      const line = node.querySelector('[data-roadmap-entry="PL-ASK"] .roadmap-card-line');
      expect(line?.textContent).toBe('Waiting on your answer to Q-OFF · Account · Answer Q-OFF');
    });

    it('the lead from the document is shown and marked; without either it says "No summary yet"', () => {
      const { node } = draw(MIX, { width: 1000 });
      const lead = node.querySelector('[data-roadmap-entry="PL-BILL"] .roadmap-card-sentence') as HTMLElement;
      expect(lead.textContent).toBe('Charge for the pro plan.');
      expect(lead.classList.contains('from-document')).toBe(true);
      expect(lead.getAttribute('title')).toBe('From the plan document');
      expect(node.querySelector('[data-roadmap-entry="PL-SOCIAL"] .roadmap-card-sentence')?.textContent).toBe(
        'No summary yet',
      );
    });

    it('a click on the title opens the plan page', () => {
      const { node, calls } = draw(MIX, { width: 1000 });
      (node.querySelector('[data-roadmap-entry="PL-AUTH"] button') as HTMLElement).click();
      expect(calls.use.at(-1)).toEqual({ entry: 'PL-AUTH' });
    });
  });

  describe('the layout: columns on a wide screen, a list on a narrow one', () => {
    it('wide: the horizons side by side, with the Queue column header and empty columns kept', () => {
      const { node } = draw([entry('PL-1', { priority: 'now', maturity: 'ready' })], { width: 1440 });
      const cols = node.querySelector('.roadmap-body');
      expect(cols?.classList.contains('roadmap-columns')).toBe(true);
      expect([...node.querySelectorAll('.roadmap-section .col-header h2')].map((x) => x.textContent)).toEqual([
        'Waiting on you',
        'Now',
        'Next',
        'Later',
        'Done',
      ]);
    });

    it('narrow: one list, empty horizons left out', () => {
      const { node } = draw([entry('PL-1', { priority: 'now', maturity: 'ready' })], { width: 1000 });
      expect(node.querySelector('.roadmap-body')?.classList.contains('roadmap-list')).toBe(true);
      expect(node.querySelectorAll('.roadmap-section').length).toBe(1);
    });

    it('the toggle shows the layout in use and saves the viewer\'s choice', () => {
      const { node, calls } = draw(MIX, { width: 1440 });
      const group = node.querySelector('[aria-label="Layout"]') as HTMLElement;
      const [columns, list] = [...group.querySelectorAll('button')] as HTMLElement[];
      expect(columns.getAttribute('aria-pressed')).toBe('true');
      expect(list.getAttribute('aria-pressed')).toBe('false');
      list.click();
      expect(calls.prefs.at(-1)).toEqual({ layout: 'list' });
    });

    it('a remembered choice wins over the width', () => {
      const { node } = draw(MIX, { width: 1440, prefs: { layout: 'list' } });
      expect(node.querySelector('.roadmap-body')?.classList.contains('roadmap-list')).toBe(true);
    });

    it('group by area: one section per area with the built share', () => {
      const { node } = draw(MIX, { width: 1000, prefs: { group: 'area' } });
      const heads = [...node.querySelectorAll('.roadmap-section h2')].map((x) => x.textContent);
      expect(heads).toEqual(['Account', 'Data and sync']);
      expect(node.querySelector('.roadmap-section-note')?.textContent).toBe('1 of 4 built');
    });
  });

  describe('300+ plans', () => {
    const many = [
      ...Array.from({ length: 12 }, (_, i) => entry(`PL-L${i}`)),
      ...Array.from({ length: 3 }, (_, i) => entry(`PL-D${i}`, { maturity: 'built' })),
    ];

    it('a long section folds past N, Done is folded, each with a button that says how many', () => {
      const { node } = draw(many, { width: 1000 });
      const later = node.querySelector('.roadmap-section.h-later') as HTMLElement;
      expect(later.querySelectorAll('.roadmap-card').length).toBe(8);
      const more = later.querySelector('.roadmap-more') as HTMLElement;
      expect(more.textContent).toBe('Show 4 more');
      expect(more.getAttribute('aria-expanded')).toBe('false');
      const done = node.querySelector('.roadmap-section.h-done') as HTMLElement;
      expect(done.querySelectorAll('.roadmap-card').length).toBe(0);
      expect(done.querySelector('.roadmap-more')?.textContent).toBe('Show 3 done');
    });

    it('the fold button opens the section', () => {
      const { node, calls } = draw(many, { width: 1000 });
      (node.querySelector('.roadmap-section.h-later .roadmap-more') as HTMLElement).click();
      expect(calls.expanded).toEqual(['later']);
    });

    it('a search shows every match', () => {
      const { node } = draw(many, { width: 1000, state: { search: 'Title' } });
      expect(node.querySelectorAll('.roadmap-section.h-later .roadmap-card').length).toBe(12);
      expect(node.querySelectorAll('.roadmap-section.h-done .roadmap-card').length).toBe(3);
    });

    it('Compact gives one line per plan: no sentence', () => {
      const { node } = draw(MIX, { width: 1000, prefs: { compact: true } });
      expect(node.querySelector('.roadmap-body')?.classList.contains('compact')).toBe(true);
      expect(node.querySelectorAll('.roadmap-card-sentence').length).toBe(0);
      // P4: Compact keeps one line, so no progress row either
      expect(node.querySelectorAll('.roadmap-card-progress').length).toBe(0);
      expect(node.querySelector('[aria-label="Density"] button')?.getAttribute('aria-pressed')).toBe('true');
    });

    it('the count says how many plans are shown', () => {
      const { node } = draw(many, { width: 1000 });
      expect(node.querySelector('.roadmap-count')?.textContent).toBe('15 plans');
    });
  });

  describe('empty states', () => {
    it('no register', () => {
      const { w, h } = setup({ width: 1000 });
      const node = w.QueuePlanRoadmap.cells(h, { ...data([]), exists: false }, []);
      expect(node.querySelector('.empty')?.textContent).toMatch(/^No plans yet\./);
    });

    it('no match names the search and offers to clear it', () => {
      const { node, calls } = draw(MIX, { width: 1000, state: { search: 'zzz' } });
      expect(node.querySelector('.empty p')?.textContent).toBe('No plans match "zzz".');
      // P9: Clear search clears only the search (Clear filter is its own button, shown when a filter is on)
      (node.querySelector('.empty button') as HTMLElement).click();
      expect(calls.use.at(-1)).toEqual({ search: '' });
    });
  });

  describe('the plan page: the plan first, the technical facts last', () => {
    function page(p: Post, o: Parameters<typeof setup>[0] = {}) {
      const { w, h, calls } = setup(o);
      const d = data([p]);
      const node = w.QueuePlanRoadmap.page(h, d, p);
      document.body.replaceChildren(node);
      return { node, calls };
    }
    const AUTH = entry('PL-AUTH', {
      priority: 'now',
      maturity: 'partial',
      finished: 3,
      total: 7,
      summary: 'Users get accounts so they keep their streaks.',
      queue: [
        { id: 'AUTH-3', title: 'Sessions', column: 'inProgress' },
        { id: 'AUTH-1', title: 'Accounts', column: 'built' },
      ],
      sources: [{ path: 'docs/plans/auth.md', anchor: '§ 1', role: 'plan' }],
    });

    it('title, status sentence with the next step, summary, then actions, document, tasks and Details, in that order', () => {
      const { node } = page(AUTH);
      expect(node.querySelector('h2')?.textContent).toBe('Title PL-AUTH');
      expect(node.querySelector('.plans-page-status')?.textContent).toBe(
        'Being built: 3 of 7 tasks done. Next: AUTH-3 is running.',
      );
      expect(node.querySelector('.plans-page-summary')?.textContent).toBe('Users get accounts so they keep their streaks.');
      const order = [
        '.plans-page-summary',
        '.plans-page-actions',
        '.plans-page-doc',
        '.plans-page-tasks',
        '.plans-page-details',
      ].map((s) => {
        const all = [...node.querySelectorAll('*')];
        return all.indexOf(node.querySelector(s) as Element);
      });
      expect(order.every((x) => x >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(node.querySelector('.plans-page-doc .stub-doc')?.textContent).toBe('doc of PL-AUTH');
      expect(node.querySelector('.plans-page-tasks p')?.textContent).toBe('2 tasks: 1 done, 1 running.');
    });

    it('P4: the progress in words with a small bar, and the document in the main column with tasks and Details beside it', () => {
      const { node } = page(AUTH);
      const g = node.querySelector('.plans-page-progress') as HTMLElement;
      expect(g.textContent).toBe('43% done, 3 of 7 tasks');
      expect(g.querySelector('.plans-progress-bar')?.getAttribute('aria-hidden')).toBe('true');
      const main = node.querySelector('.plans-page-main') as HTMLElement;
      const side = node.querySelector('.plans-page-side') as HTMLElement;
      expect(main.querySelector('.plans-page-doc')).toBeTruthy();
      expect(side.querySelector('.plans-page-tasks')).toBeTruthy();
      expect(side.querySelector('.plans-page-details')).toBeTruthy();
      // a plan without tasks shows no progress (no "0 of 0")
      const bare = page(entry('PL-NEW', { total: 0, finished: 0 })).node;
      expect(bare.querySelector('.plans-progress')).toBe(null);
    });

    it('each task is one row with its own status attached (never a line that reads as a heading for the next task)', () => {
      const { node } = page(AUTH);
      const rows = [...node.querySelectorAll('.plans-page-task-list > li')] as HTMLElement[];
      expect(rows).toHaveLength(2);
      for (const li of rows) {
        expect(li.classList.contains('plans-page-task')).toBe(true);
        const button = li.querySelector('button') as HTMLElement;
        const status = li.querySelector('.plans-page-task-status') as HTMLElement;
        expect(status.parentElement).toBe(li);
        // the status is read with its own task
        expect(button.getAttribute('aria-describedby')).toBe(status.id);
      }
      expect(rows[0].querySelector('.plans-page-task-status')?.textContent).toBe('In progress');
      // CSS: a grid row per task (title left, status right in the same row, a divider between rows), no wrapping flex
      const rule = css.match(/\.plans-page-task-list li \{[^}]*\}/)?.[0] ?? '';
      expect(rule).toMatch(/display: grid/);
      expect(rule).not.toMatch(/flex-wrap/);
      expect(rule).toMatch(/border-top/);
      // the wide side column takes the free width instead of stopping at 360 px
      expect(css).toMatch(/grid-template-columns: minmax\(0, 80ch\) minmax\(300px, 1fr\)/);
    });

    it('Details is closed by default, shows the key facts on its row and remembers a toggle', () => {
      const { node, calls } = page(AUTH);
      const det = node.querySelector('details.plans-page-details') as HTMLDetailsElement;
      expect(det.open).toBe(false);
      expect(det.querySelector('summary')?.textContent).toBe('DetailsNow · Partially built · M · PL-AUTH');
      expect(det.querySelector('.stub-tab-summary')).toBeTruthy();
      expect(det.querySelector('.stub-tab-history')).toBeTruthy();
      det.open = true;
      det.dispatchEvent(new Event('toggle'));
      expect(calls.details).toEqual([true]);
      expect(page(AUTH, { detailsOpen: true }).node.querySelector('details.plans-page-details')?.hasAttribute('open')).toBe(
        true,
      );
    });

    it('the CLI lines are chips under More, not buttons in the way', () => {
      const { node } = page(AUTH);
      const more = node.querySelector('details.plans-page-more') as HTMLElement;
      expect(more.querySelector('summary')?.textContent).toBe('More');
      const chips = [...more.querySelectorAll('.cli-chip code')].map((c) => c.textContent);
      expect(chips[0]).toMatch(/^\/plans PL-AUTH/);
      expect(chips[1]).toMatch(/^\/add-to-queue PL-AUTH/);
    });

    it('Back returns to the roadmap', () => {
      const { node, calls } = page(AUTH);
      (node.querySelector('.plans-page-back') as HTMLElement).click();
      expect(calls.use.at(-1)).toEqual({ entry: null });
    });

    it('the lead is marked as coming from the plan document; without one it says so', () => {
      const lead = page(entry('PL-L', { lead: { text: 'Words from the doc.', path: 'docs/l.md', anchor: null } })).node;
      expect(lead.querySelector('.plans-page-summary')?.textContent).toBe('Words from the doc.');
      expect(lead.querySelector('.plans-page-from')?.textContent).toBe('From the plan document, docs/l.md');
      const none = page(entry('PL-N')).node;
      expect(none.querySelector('.plans-page-summary')?.textContent).toBe(
        'No summary yet. Claude writes one when the plan is shaped.',
      );
    });

    it('questions and legal points only when there are any', () => {
      expect(page(AUTH).node.querySelector('.plans-page-questions')).toBe(null);
      const q = page(entry('PL-Q', { ownerQuestions: [{ id: 'Q-1', resolved: false }] })).node;
      expect(q.querySelector('.plans-page-questions .stub-tab-decisions')).toBeTruthy();
    });
  });

  describe('the plan document on the plan page (read.js planDocument)', () => {
    const readJs = readFileSync(join(CLIENT, 'plans', 'read.js'), 'utf8');
    function reader() {
      const w: any = { QueuePlanView: V };
      const fetched: string[] = [];
      const g = globalThis as any;
      g.fetch = (url: string) => {
        fetched.push(url);
        return new Promise(() => {}); // stays loading: the test looks at what is asked for and drawn first
      };
      new Function('window', readJs)(w);
      const h = { el, date: (x: string) => x, copyButton: () => el('button', { text: 'Copy' }), draw: () => {} };
      return { R: w.QueuePlanRead, h, fetched };
    }

    it('opens on the plan source (role plan first) with no click, and lists the others under "Also"', () => {
      const { R, h, fetched } = reader();
      const p = entry('PL-AUTH', {
        sources: [
          { path: 'docs/design/auth.md', anchor: null, role: 'design' },
          { path: 'docs/plans/auth.md', anchor: '§ 1', role: 'plan' },
        ],
      });
      const node = R.planDocument(h, p);
      expect(fetched[0]).toContain(encodeURIComponent('docs/plans/auth.md'));
      expect(node.querySelector('.read-path')?.textContent).toBe('docs/plans/auth.md');
      // P9: the source open in the reader is not offered again under "Also"
      expect([...node.querySelectorAll('.plans-page-also button')].map((b: any) => b.textContent)).toEqual([
        'docs/design/auth.md',
      ]);
      // the page has no Close: the document is what it is about
      expect([...node.querySelectorAll('button')].some((b: any) => b.textContent === 'Close')).toBe(false);
    });

    it('without a readable source it says so', () => {
      const { R, h } = reader();
      // P9: the same words as the plan page's empty state (V.planDocEmpty)
      expect(R.planDocument(h, entry('PL-N')).textContent).toBe('No plan document yet');
      expect(
        R.planDocument(h, entry('PL-O', { sources: [{ path: '../secret.md' }] })).textContent,
      ).toMatch(/not shown here/);
    });
  });

  describe('the code', () => {
    const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
    const plans = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
    const work = readFileSync(join(CLIENT, 'plans', 'work.js'), 'utf8');
    const server = readFileSync(join(CLIENT, '..', 'queue-board.mjs'), 'utf8');

    it('wired in: loaded before plans.js, served, drawn for surface=roadmap, the viewer\'s choices kept with try/catch', () => {
      expect(html.indexOf('/plans/roadmap.js')).toBeGreaterThan(0);
      expect(html.indexOf('/plans/roadmap.js')).toBeLessThan(html.indexOf('/plans/plans.js'));
      expect(server).toContain("'/plans/roadmap.js'");
      expect(plans).toMatch(/window\.QueuePlanRoadmap\.cells\(roadmapHelp, d, /);
      expect(plans).toMatch(/window\.QueuePlanRoadmap\.page\(roadmapHelp, d, /);
      expect(plans).toContain("'queue-board-plans-roadmap'");
      // the maps and the overview are under More views, not tabs or a toggle row
      expect(plans).toMatch(/V\.MORE_VIEWS/);
      expect(plans).not.toMatch(/'aria-label': 'View'/);
    });

    it('the keyboard on the Roadmap: / searches, j and k move between plans, Escape leaves the plan page', () => {
      expect(work).toMatch(/surface === 'roadmap'/);
      expect(work).toMatch(/data-roadmap-entry/);
    });

    it('no innerHTML in roadmap.js', () => {
      expect(roadmapJs).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    });

    it('the CSS: tokens only, the columns and a narrow rule that drops the layout toggle', () => {
      const start = css.indexOf('/* ---- The Roadmap');
      expect(start).toBeGreaterThan(0);
      const own = css.slice(start);
      expect(own).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(own).toMatch(/\.roadmap-columns \{/);
      expect(own).toMatch(/@media \(max-width: 699px\)[\s\S]*\.roadmap-layout/);
    });
  });
});

describe('queueBoardPlanCleanup', () => {
  // =============================================================
  // queueBoardPlanCleanup.test.ts: "Clean up plans" on the Plans view (owner 10.12, PC-2).
  //
  // What the tests prove:
  //   - GET /api/plan-cleanup is `plan cleanup --json`, cleaned to the known verdicts and fields, cached until the files
  //     change, and an error from the CLI is said in words (503),
  //   - POST /api/plan-keep is `plan verify <id> --findings` with the owner option: dry previews, the write carries
  //     --expect-changed, and a failure undoes what was written (all or nothing); bad ids are refused,
  //   - the panel (plans/cleanup.js): the toolbar button opens it and reads the verdicts, the rows come grouped by verdict
  //     with "no action" hidden until asked, one button per row, Close and Keep preview first and save with `expect`
  //     from the preview, Undo sends the changelog numbers, an outdated register is said in words, multi select closes
  //     several with one reason, Add as task uses the form when it is there and opens the entry when it is not,
  //   - the wiring: plans.js draws the button and the panel; no innerHTML; colours only from tokens.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const cleanupJs = readFileSync(join(CLIENT, 'plans', 'cleanup.js'), 'utf8');
  const plansJs = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');
  const css = readFileSync(join(CLIENT, 'plans', 'plans.css'), 'utf8');

  /* eslint-disable @typescript-eslint/no-explicit-any */
  type Any = any;

  async function api(): Promise<Any> {
    return await import('../../../../plugin/scripts/orchestrator/queue-board/api/plans.mjs');
  }

  /** A fake queueJson: answers by the sub-command, and records every call. */
  function fakeQueue(answer: (args: string[]) => Any) {
    const calls: string[][] = [];
    return {
      calls,
      queueJson: async (args: string[]) => {
        calls.push(args);
        return answer(args);
      },
    };
  }

  const ROWS = [
    { id: 'PL-A', title: 'Built thing', verdict: 'built-close', label: 'built? close', evidence: 'all 2 linked tasks done', action: 'close', signals: [{ verdict: 'built-close', evidence: 'x' }] },
    { id: 'PL-B', title: 'Old idea', verdict: 'stale', label: 'stale?', evidence: 'no change for 40 days', action: 'keep', signals: [] },
    { id: 'PL-C', title: 'Ready plan', verdict: 'add-task', label: 'add-as-task candidate', evidence: 'maturity ready, no task', action: 'add-task', signals: [] },
    { id: 'PL-D', title: 'Moved doc', verdict: 'dead-path', label: 'dead source path', evidence: 'plans/x.md is gone', action: 'edit', signals: [] },
    { id: 'PL-E', title: 'Fine', verdict: 'ok', label: 'no action', evidence: 'no signal', action: null, signals: [] },
  ];

  describe('GET /api/plan-cleanup (api/plans.mjs)', () => {
    it('cleanupRows keeps only known verdicts and valid ids, cuts the text and drops unknown actions', async () => {
      const A = await api();
      const rows = A.cleanupRows([
        ...ROWS,
        { id: 'not-an-id', verdict: 'ok' },
        { id: 'PL-X', verdict: 'made-up' },
        { id: 'PL-Y', verdict: 'stale', action: 'rm -rf', evidence: 'e'.repeat(1000), title: 't\u0000x' },
      ]);
      expect(rows.map((r: Any) => r.id)).toEqual(['PL-A', 'PL-B', 'PL-C', 'PL-D', 'PL-E', 'PL-Y']);
      const y = rows.find((r: Any) => r.id === 'PL-Y');
      expect(y.action).toBeNull();
      expect(y.evidence.length).toBe(400);
      expect(y.title).toBe('t x');
    });

    it('runs plan cleanup --json once and caches the answer; a reset reads again', async () => {
      const A = await api();
      A.resetPlanCheck();
      const q = fakeQueue(() => ({ ok: true, data: { ok: true, changed: '2026-12-11T00:00:00Z', rows: ROWS, counts: { stale: 1 }, dropped: 3, staleDays: 30 } }));
      const ctx = { ...q, PLAN_FILE: null, FILE: null };
      const a = await A.planCleanup(ctx);
      expect(q.calls).toEqual([['plan', 'cleanup', '--json']]);
      expect(a.ok).toBe(true);
      expect(a.rows).toHaveLength(5);
      expect(a.counts.stale).toBe(1);
      expect(a.counts.ok).toBe(0);
      expect(a.dropped).toBe(3);
      await A.planCleanup(ctx);
      expect(q.calls).toHaveLength(1);
      A.resetPlanCheck();
      await A.planCleanup(ctx);
      expect(q.calls).toHaveLength(2);
    });

    it('a failing CLI is said in words, not cached', async () => {
      const A = await api();
      A.resetPlanCheck();
      const q = fakeQueue(() => ({ ok: false, code: 1, out: '', error: 'boom', data: { ok: false, error: ['plans.json does not parse'] } }));
      const a = await A.planCleanup({ ...q, PLAN_FILE: null, FILE: null });
      expect(a.ok).toBe(false);
      expect(typeof a.message).toBe('string');
      await A.planCleanup({ ...q, PLAN_FILE: null, FILE: null });
      expect(q.calls).toHaveLength(2);
    });
  });

  describe('POST /api/plan-keep (api/plans.mjs)', () => {
    it('keepCall: plan verify with the owner option per id; bad, duplicate or too many ids are refused', async () => {
      const A = await api();
      const { error, call } = A.keepCall(['PL-A', 'PL-B']);
      expect(error).toEqual([]);
      expect(call[0]).toEqual(['plan', 'verify', 'PL-A', '--findings', A.KEEP_FINDINGS, '--set-by', 'owner', '--by', 'theBoard', '--json']);
      expect(A.keepCall([]).error[0]).toMatch(/no entries/);
      expect(A.keepCall(['PL-A', 'PL-A']).error[0]).toMatch(/duplicate/);
      expect(A.keepCall(['--dry']).error[0]).toMatch(/invalid/);
      expect(A.keepCall(Array.from({ length: 101 }, (_, i) => `PL-K${i}`)).error[0]).toMatch(/too many/);
    });

    it('dry: every call with --dry, the changes summed, the version from the first', async () => {
      const A = await api();
      const q = fakeQueue((args) => ({ ok: true, data: { ok: true, dry: true, changed: 'v1', changes: [{ id: args[2], field: 'verified' }], warnings: [] } }));
      const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], dry: true });
      expect(r.status).toBe(200);
      expect(r.answer).toMatchObject({ ok: true, dry: true, changed: 'v1', can: true });
      expect(r.answer.changes).toHaveLength(2);
      expect(q.calls.every((c) => c.includes('--dry'))).toBe(true);
    });

    it('write: --expect-changed from the preview, then from the previous call; the log numbers come back', async () => {
      const A = await api();
      let n = 0;
      const q = fakeQueue(() => {
        n += 1;
        return { ok: true, data: { ok: true, changed: `v${n + 1}`, log: 10 + n } };
      });
      const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], expect: '2026-12-11T00:00:00Z' });
      expect(r.status).toBe(200);
      expect(r.answer.log).toEqual([11, 12]);
      expect(q.calls[0].slice(-2)).toEqual(['--expect-changed', '2026-12-11T00:00:00Z']);
      expect(q.calls[1].slice(-2)).toEqual(['--expect-changed', 'v2']);
    });

    it('a failure undoes the written ones (all or nothing) and an outdated register gives 409 in words', async () => {
      const A = await api();
      const q = fakeQueue((args) => {
        if (args[1] === 'undo') return { ok: true, data: { ok: true } };
        if (args[2] === 'PL-B') return { ok: false, code: 6, data: { ok: false, outdated: true } };
        return { ok: true, data: { ok: true, changed: 'v2', log: 21 } };
      });
      const r = await A.planKeep(q, { ids: ['PL-A', 'PL-B'], expect: '2026-12-11T00:00:00Z' });
      expect(r.status).toBe(409);
      expect(r.answer.outdated).toBe(true);
      expect(r.answer.message).toMatch(/changed since the preview/);
      expect(q.calls.at(-1)).toEqual(['plan', 'undo', '--nr', '21', '--json', '--by', 'theBoard']);
    });

    it('an invalid expect is refused before anything runs', async () => {
      const A = await api();
      const q = fakeQueue(() => ({ ok: true, data: { ok: true } }));
      const r = await A.planKeep(q, { ids: ['PL-A'], expect: 'not a date' });
      expect(r.status).toBe(400);
      expect(q.calls).toHaveLength(0);
    });
  });

  // ---- The panel (plans/cleanup.js) in jsdom ----

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  function setup({ answers = {} as Record<string, Any>, fail = null as Any, addTask = null as Any } = {}) {
    const w: Any = {};
    new Function('window', cleanupJs)(w);
    const C = w.QueuePlanCleanup;
    const st: Any = { open: false, data: null, loading: false, selected: new Set(), preview: null, busy: false, error: null, showAll: false };
    const calls: Any = { get: [], post: [], message: [], undo: [], select: [], refresh: 0, addTask: [] };
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    const h: Any = {
      el,
      featureOn: () => true,
      cleanup: () => st,
      setCleanup: (change: Any) => {
        Object.assign(st, change);
        redraw();
      },
      message: (t: string, e = false) => calls.message.push([t, e]),
      undoToast: (t: string, fn: () => void) => calls.undo.push([t, fn]),
      refresh: async () => {
        calls.refresh += 1;
      },
      selectEntry: (id: string) => calls.select.push(id),
      addTask: addTask ? (id: string) => calls.addTask.push(id) : null,
      get: async (p: string) => {
        calls.get.push(p);
        return { ok: true, rows: ROWS, counts: {}, dropped: 2 };
      },
      post: async (p: string, body: Any) => {
        calls.post.push([p, body]);
        if (fail && !body.dry) throw fail;
        return answers[`${p}${body.dry ? ':dry' : ''}`] ?? { ok: true };
      },
    };
    function redraw() {
      root.replaceChildren(...[C.button(h), C.panel(h)].filter(Boolean));
    }
    redraw();
    return { C, h, st, calls, root, redraw };
  }

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const buttonNamed = (root: HTMLElement, text: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

  describe('the Clean up plans panel (plans/cleanup.js)', () => {
    it('the toolbar button opens the panel and reads the verdicts; rows are grouped and "no action" is hidden', async () => {
      const { root, calls, st } = setup();
      const open = root.querySelector('.plans-cleanup-open') as HTMLButtonElement;
      expect(open.textContent).toBe('Clean up plans');
      expect(open.getAttribute('aria-expanded')).toBe('false');
      open.click();
      await flush();
      expect(calls.get).toEqual(['/api/plan-cleanup']);
      expect(st.open).toBe(true);
      expect(root.querySelector('.plans-cleanup-open')!.getAttribute('aria-expanded')).toBe('true');
      const ids = [...root.querySelectorAll('[data-cleanup]')].map((x) => (x as HTMLElement).dataset.cleanup);
      expect(ids).toEqual(['PL-A', 'PL-D', 'PL-C', 'PL-B']);
      expect(root.querySelector('.plans-cleanup-chip.verdict-built-close')!.textContent).toBe('built? close');
      expect(root.querySelector('.plans-cleanup-summary')!.textContent).toMatch(/5 entries, 4 with a verdict, 2 dropped/);
      buttonNamed(root, 'Show the 1 with no action').click();
      expect(root.querySelector('[data-cleanup="PL-E"]')).not.toBeNull();
      expect(root.querySelector('[data-cleanup="PL-E"] .plans-cleanup-act')).toBeNull();
    });

    it('one button per row: Close, Keep, Add as task, Open entry', async () => {
      const { root } = setup();
      (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      const act = (id: string) => root.querySelector(`[data-cleanup="${id}"] .plans-cleanup-act`)!.textContent;
      expect(act('PL-A')).toBe('Close');
      expect(act('PL-B')).toBe('Keep');
      expect(act('PL-C')).toBe('Add as task');
      expect(act('PL-D')).toBe('Open entry');
    });

    it('Close previews first (plan-bulk drop with the reason), Confirm saves with expect, Undo sends the numbers', async () => {
      const { root, calls, st } = setup({
        answers: {
          '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v7', changes: [{ id: 'PL-A', field: 'priority', before: 'later', after: 'drop' }], warnings: [], error: [], can: true },
          '/api/plan-bulk': { ok: true, log: [31], message: 'Saved: PL-A to drop.' },
        },
      });
      (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      (root.querySelector('[data-cleanup="PL-A"] .plans-cleanup-act') as HTMLButtonElement).click();
      await flush();
      const [path, body] = calls.post[0];
      expect(path).toBe('/api/plan-bulk');
      expect(body).toMatchObject({ action: 'priority', ids: ['PL-A'], priority: 'drop', dry: true });
      expect(body.reason).toMatch(/^Closed at plan cleanup: built\? close\. all 2 linked tasks done/);
      expect(root.querySelector('.plans-cleanup-changes')!.textContent).toBe('PL-A priority: later → drop');
      buttonNamed(root, 'Confirm').click();
      await flush();
      expect(calls.post[1][1]).toMatchObject({ ids: ['PL-A'], expect: 'v7' });
      expect(calls.post[1][1].dry).toBeUndefined();
      expect(st.preview).toBeNull();
      expect(calls.undo[0][0]).toBe('Saved: PL-A to drop.');
      expect(calls.refresh).toBe(1);
      calls.undo[0][1]();
      await flush();
      expect(calls.post[2]).toEqual(['/api/plan-undo', { nr: [31] }]);
    });

    it('Keep goes to /api/plan-keep with a preview first', async () => {
      const { root, calls } = setup({ answers: { '/api/plan-keep:dry': { ok: true, dry: true, changed: 'v2', changes: [], warnings: [], error: [], can: true } } });
      (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      (root.querySelector('[data-cleanup="PL-B"] .plans-cleanup-act') as HTMLButtonElement).click();
      await flush();
      expect(calls.post[0]).toEqual(['/api/plan-keep', { ids: ['PL-B'], dry: true }]);
      expect(root.querySelector('.plans-cleanup-preview h3')!.textContent).toMatch(/Keep/);
    });

    it('a register changed since the preview is said in words and Confirm is off', async () => {
      const outdated = Object.assign(new Error('changed'), { outdated: true });
      const { root, st } = setup({
        fail: outdated,
        answers: { '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v1', changes: [], warnings: [], error: [], can: true } },
      });
      (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      (root.querySelector('[data-cleanup="PL-A"] .plans-cleanup-act') as HTMLButtonElement).click();
      await flush();
      buttonNamed(root, 'Confirm').click();
      await flush();
      expect(st.error).toMatch(/changed since the preview/);
      expect(buttonNamed(root, 'Confirm').disabled).toBe(true);
    });

    it('multi select: Close selected sends both ids with one reason', async () => {
      const { root, calls } = setup({ answers: { '/api/plan-bulk:dry': { ok: true, dry: true, changed: 'v1', changes: [], warnings: [], error: [], can: true } } });
      (root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      for (const id of ['PL-A', 'PL-B']) {
        const box = root.querySelector(`[data-cleanup="${id}"] .plans-cleanup-pick`) as HTMLInputElement;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
      }
      expect(root.querySelector('.plans-cleanup-bar')!.textContent).toMatch(/2 selected/);
      buttonNamed(root, 'Close selected').click();
      await flush();
      expect(calls.post[0][1].ids).toEqual(['PL-A', 'PL-B']);
      expect(calls.post[0][1].reason).toMatch(/2 entries/);
    });

    it('Add as task opens the form when it is there, else opens the entry; Open entry selects it', async () => {
      const a = setup({ addTask: true });
      (a.root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      (a.root.querySelector('[data-cleanup="PL-C"] .plans-cleanup-act') as HTMLButtonElement).click();
      expect(a.calls.addTask).toEqual(['PL-C']);
      const b = setup();
      (b.root.querySelector('.plans-cleanup-open') as HTMLButtonElement).click();
      await flush();
      (b.root.querySelector('[data-cleanup="PL-C"] .plans-cleanup-act') as HTMLButtonElement).click();
      (b.root.querySelector('[data-cleanup="PL-D"] .plans-cleanup-act') as HTMLButtonElement).click();
      expect(b.calls.select).toEqual(['PL-C', 'PL-D']);
      expect(b.calls.post).toHaveLength(0);
    });

    it('pure helpers: groups in verdict order and a reason under 300 characters', () => {
      const { C } = setup();
      expect(C.groups(ROWS).map((g: Any) => g.verdict)).toEqual(['built-close', 'dead-path', 'add-task', 'stale']);
      expect(C.groups(ROWS, true).at(-1).verdict).toBe('ok');
      expect(C.closeReason([{ label: 'x', evidence: 'y'.repeat(500) }]).length).toBe(300);
    });
  });

  describe('the wiring and the design rules', () => {
    it('plans.js draws the button in the toolbar and the panel under it', () => {
      expect(plansJs).toContain('window.QueuePlanCleanup?.button(cleanupHelp)');
      expect(plansJs).toContain('window.QueuePlanCleanup?.panel(cleanupHelp)');
    });

    it('no innerHTML in cleanup.js, and the PC-2 styles take colours only from tokens', () => {
      expect(cleanupJs.replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/innerHTML/);
      const block = css.slice(css.indexOf('/* ---- PC-2'), css.indexOf('/* ---- end of PC-2'));
      expect(block.length).toBeGreaterThan(100);
      expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
      expect(block).not.toMatch(/font-weight:\s*700/);
    });
  });
});

describe('queueBoardPlanPostCheck', () => {
  // =============================================================
  // queueBoardPlanPostCheck.test.ts: "Did the plans hold?" in Statistics, Flow (PG-6, lib/planPostCheck.js section,
  // lib/statisticsSections.js plans, board/statistics.js plansFollowUp).
  //
  // What the tests prove:
  //   - the server gives `plans` only when the caller passes the register; a built plan has a row, an unbuilt one none,
  //   - the board draws the card with one row per built plan ("no estimate" for an unsized one, the success answer) and
  //     the record per size, as tables with row and column headers (screen readers),
  //   - without built plans, nothing is drawn.
  // The whole board runs in jsdom with a mock server (no network), as in queueBoardStatsS1.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const now = Date.now();
  const iso = (min: number) => new Date(now - min * 60_000).toISOString();
  const task = (id: string, plan: string, own: object = {}) => ({
    id,
    plan,
    project: 'a',
    title: `Title ${id}`,
    class: 'K',
    status: 'done',
    content_min: 60,
    added_at: iso(400),
    started: iso(300),
    delivered: iso(200),
    done: iso(100),
    ...own,
  });
  const queue = {
    limits: {},
    projects: {},
    areas: {},
    tasks: [task('EX-1', 'PL-EX'), task('EX-2', 'PL-EX', { cost: { phases: { fix_rounds: 1 } } }), task('UN-1', 'PL-UN'), task('OP-1', 'PL-OP', { status: 'waiting', done: null })],
    question: {},
    resolved: ['PC-PL-EX'],
    resolutions: { 'PC-PL-EX': { answer: 'Met' } },
    changelog: [],
  };
  const entries = [
    { id: 'PL-EX', title: 'Exports', size: 'L', sources: [] },
    { id: 'PL-UN', title: 'Unsized', sources: [] },
    { id: 'PL-OP', title: 'Open', size: 'S', sources: [] },
  ];
  const plans = { entries, measureFor: (e: any) => (e.id === 'PL-EX' ? 'exports open' : null) };
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/statistics'))
            return {
              ok: true,
              status: 200,
              json: async () => {
                const stat = S.statistics(queue, []);
                return { version: 's1', data: { ...stat, sections: SX.sections({ queue, rows: [], statistics: stat, plans }), guards: null, timeLogError: null } };
              },
            };
          if (filePath.startsWith('/api/settings')) return { ok: true, status: 200, json: async () => ({ error: 'not in this test' }) };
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
    (document.getElementById('show-statistics') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  const card = () => document.querySelector('[aria-labelledby="plans-stat-title"]') as HTMLElement | null;
  const rowsOf = (table: Element) =>
    [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));

  describe('the plan follow-up on the server', () => {
    it('gives plans only with the register, and rows only for built plans', () => {
      const stat = S.statistics(queue, []);
      expect(SX.sections({ queue, rows: [], statistics: stat })).not.toHaveProperty('plans');
      const p = SX.sections({ queue, rows: [], statistics: stat, plans }).plans;
      expect(p.rows.map((r: any) => r.id).sort()).toEqual(['PL-EX', 'PL-UN']);
      expect(p.total).toBe(2);
    });
  });

  describe('"Did the plans hold?" on the board', () => {
    it('is a card in Flow with a row per built plan, the unsized one without an estimate', () => {
      const c = card();
      expect(c).toBeTruthy();
      expect(c?.closest('#stat-section-flow')).toBeTruthy();
      expect(c?.querySelector('h4')?.textContent).toBe('Did the plans hold?');
      const [plansTable, sizeTable] = [...(c as HTMLElement).querySelectorAll('table')];
      const rows = rowsOf(plansTable);
      const ex = rows.find((r) => r[0] === 'PL-EX') as (string | null)[];
      expect(ex.slice(1, 5)).toEqual(['L', '7 tracks', '2 + 1', '2 h 0 min']);
      // Measured: 200 min per task, start to done.
      expect(ex[5]).toBe('6 h 40 min');
      expect(ex[7]).toBe('Met');
      const un = rows.find((r) => r[0] === 'PL-UN') as (string | null)[];
      expect(un[2]).toBe('no estimate');
      expect(un[7]).toBe('-');
      // Screen readers: the first cell is a row header and the header cells are column headers.
      expect(plansTable.querySelector('tbody tr th[scope="row"]')).toBeTruthy();
      expect(plansTable.querySelectorAll('thead th[scope="col"]').length).toBe(8);
      const sizes = rowsOf(sizeTable);
      expect(sizes.map((r) => r[0])).toEqual(['L', 'no size']);
      expect(sizes[0][5]).toBe('1, 0, 0 of 1');
    });
  });
});

describe('queuePlanDocSearch', () => {
  // =============================================================
  // queuePlanDocSearch.test.ts: P5 of plans/plans-tab-ux-review-2026-11-19.md, full-text search in the plan documents.
  //
  // What the tests prove:
  //   - the pure rules (lib/queuePlanView.js): a document becomes plain passages (markup stripped, code skipped, the
  //     heading above each passage kept), a search finds the sentence with the match, case-insensitive, clipped to a
  //     short snippet with the match itself apart, so the view can mark it with textContent only,
  //   - plans whose document matches come after the plans whose own words match (title and summary rank first), and
  //     only when they also fit the filters; each carries its hit,
  //   - the server reader (lib/queueBoard.js planDocSearcher) searches only the plan document (planSource, the
  //     document folders), at its anchor's section, through the /api/doc guard with the size cap, and reads a file once
  //     while its time and size stay the same,
  //   - the setting plans.searchDocuments is on by default and checked on its own,
  //   - the Roadmap card shows the snippet under the row with the match in a <mark>, and HTML in a document stays text.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  type Post = Record<string, unknown>;

  const DOC = [
    '# Sync',
    '',
    '## 1. Scope',
    '',
    'The app works offline. It keeps a **local copy** of the streaks and syncs them when the train leaves the tunnel.',
    'Nothing else changes.',
    '',
    '```js',
    'const tunnel = "not prose";',
    '```',
    '',
    '## 2. Design',
    '',
    '- A queue of changes, sent in order.',
    '- Conflicts: the newest write wins.',
    '',
  ].join('\n');

  describe('the passages and the hit (pure)', () => {
    it('finds the sentence with the match, with the heading above it and the match apart', () => {
      const hit = V.documentHit(V.documentPassages(DOC), 'TUNNEL');
      expect(hit).toEqual({
        heading: '1. Scope',
        before: 'It keeps a local copy of the streaks and syncs them when the train leaves the ',
        match: 'tunnel',
        after: '.',
      });
    });

    it('skips code, finds list points, and gives null without a match or for a short query', () => {
      const passages = V.documentPassages(DOC);
      expect(passages.some((p: Post) => String(p.text).includes('not prose'))).toBe(false);
      expect(V.documentHit(passages, 'newest write')).toEqual({
        heading: '2. Design',
        before: 'Conflicts: the ',
        match: 'newest write',
        after: ' wins.',
      });
      expect(V.documentHit(passages, 'billing')).toBe(null);
      expect(V.documentHit(passages, 'tu')).toBe(null);
    });

    it('clips a long sentence near the match with an ellipsis', () => {
      const long = `${'word '.repeat(60)}needle ${'more '.repeat(60)}end.`;
      const hit = V.documentHit(V.documentPassages(long), 'needle');
      expect(hit.match).toBe('needle');
      expect(hit.before.startsWith('…')).toBe(true);
      expect(hit.after.endsWith('…')).toBe(true);
      expect(hit.before.length).toBeLessThanOrEqual(V.DOC_HIT_SIDE + 2);
      expect(hit.after.length).toBeLessThanOrEqual(V.DOC_HIT_SIDE + 2);
    });

    it('treats the query as text, not as a pattern', () => {
      expect(V.documentHit(V.documentPassages('Costs (a) lot.'), '(a)')?.match).toBe('(a)');
      expect(V.documentHit(V.documentPassages('Costs a lot.'), '.*.')).toBe(null);
    });
  });

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      summary: null,
      project: 'auth',
      module: 'account',
      priority: 'later',
      now_category: [],
      maturity: 'idea',
      sources: [],
      ownerQuestions: [],
      legal_open: 0,
      queue: [],
      history: [],
      blocks: [],
      ...extra,
    };
  }

  describe('search with the document hits (pure)', () => {
    const entries = [
      entry('PL-DOC', { priority: 'now' }),
      entry('PL-TITLE', { title: 'Offline sync', priority: 'later' }),
      entry('PL-OTHER', { priority: 'next', module: 'data' }),
    ];
    const hit = { heading: null, before: 'Works ', match: 'offline', after: '.' };

    it('own matches first, then the plans found in their document, each with its hit', () => {
      const hits = new Map([
        ['PL-DOC', hit],
        ['PL-TITLE', hit],
      ]);
      const list = V.searchWithDocuments(entries, V.emptyFilter(), 'offline', hits, { sort: 'roadmap' });
      expect(list.map((p: Post) => p.id)).toEqual(['PL-TITLE', 'PL-DOC']);
      expect(list[0].docHit).toBeUndefined();
      expect(list[1].docHit).toEqual(hit);
    });

    it('a document hit still has to fit the filters, and without a search nothing is added', () => {
      const hits = new Map([['PL-OTHER', hit]]);
      const filter = { ...V.emptyFilter(), module: ['account'] };
      expect(V.searchWithDocuments(entries, filter, 'offline', hits).map((p: Post) => p.id)).toEqual(['PL-TITLE']);
      expect(V.searchWithDocuments(entries, V.emptyFilter(), '', hits).map((p: Post) => p.id)).toEqual(
        V.filter(entries, V.emptyFilter(), '').map((p: Post) => p.id),
      );
    });

    it('the status line says what the documents added', () => {
      expect(V.docSearchText(0, { busy: true })).toBe('Searching the plan documents…');
      expect(V.docSearchText(0)).toBe(null);
      expect(V.docSearchText(1)).toBe('1 more plan found in the plan documents');
      expect(V.docSearchText(3, { partial: true })).toBe(
        '3 more plans found in the plan documents (the search stopped early; a longer search finds the rest)',
      );
    });

    it('in an area section the own matches stay above the document hits', () => {
      const hits = new Map([['PL-DOC', hit]]);
      const list = V.searchWithDocuments(entries, V.emptyFilter(), 'offline', hits);
      const [account] = V.roadmapSections(list, { group: 'area', modules: [{ oid: 'account', title: 'Account' }] });
      expect(account.entries.map((p: Post) => p.id)).toEqual(['PL-TITLE', 'PL-DOC']);
    });
  });

  describe('planDocSearcher (server)', () => {
    let root: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-search-'));
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'docs', 'plan.md'), DOC);
      fs.writeFileSync(path.join(root, 'docs', 'shared.md'), '# All\n\n## 1. Apples\n\nApples here.\n\n## 2. Bananas\n\nBananas here.\n');
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    function countingFs() {
      const counter = { reads: 0 };
      const io = {
        fs: {
          ...fs,
          readFileSync: (...a: unknown[]) => {
            counter.reads += 1;
            return (fs.readFileSync as any)(...a);
          },
        },
        path,
      };
      return { io, counter };
    }

    it('finds a plan by the words in its plan document, with the path it came from', () => {
      const { io } = countingFs();
      const search = T.planDocSearcher(root, io);
      const r = search([entry('PL-SYNC', { sources: [{ path: 'docs/plan.md', role: 'plan' }] })], 'tunnel');
      expect(r.hits).toEqual([
        {
          id: 'PL-SYNC',
          path: 'docs/plan.md',
          heading: '1. Scope',
          before: 'It keeps a local copy of the streaks and syncs them when the train leaves the ',
          match: 'tunnel',
          after: '.',
        },
      ]);
      expect(r.partial).toBe(false);
    });

    it('searches only the section of the anchor in a shared document', () => {
      const { io } = countingFs();
      const search = T.planDocSearcher(root, io);
      const list = [
        entry('PL-A', { sources: [{ path: 'docs/shared.md', anchor: '§ 1', role: 'plan' }] }),
        entry('PL-B', { sources: [{ path: 'docs/shared.md', anchor: '§ 2', role: 'plan' }] }),
      ];
      expect(search(list, 'bananas').hits.map((x: Post) => x.id)).toEqual(['PL-B']);
    });

    it('reads a file once while it is unchanged, also for many plans and searches', () => {
      const { io, counter } = countingFs();
      const search = T.planDocSearcher(root, io);
      const list = ['PL-A', 'PL-B'].map((id) => entry(id, { sources: [{ path: 'docs/shared.md', role: 'plan' }] }));
      search(list, 'apples');
      search(list, 'bananas');
      expect(counter.reads).toBe(1);
      const file = path.join(root, 'docs', 'shared.md');
      fs.writeFileSync(file, '# All\n\nCherries now.\n');
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(file, later, later);
      expect(search(list, 'cherries').hits.length).toBe(2);
      expect(counter.reads).toBe(2);
    });

    it('reads nothing outside the folders, for a missing file, a large one, or a short query', () => {
      const { io, counter } = countingFs();
      const search = T.planDocSearcher(root, io, { max: 64 });
      const list = [
        entry('PL-OUT', { sources: [{ path: '../outside.md', role: 'plan' }] }),
        entry('PL-MISS', { sources: [{ path: 'docs/missing.md', role: 'plan' }] }),
        entry('PL-BIG', { sources: [{ path: 'docs/plan.md', role: 'plan' }] }), // over 64 bytes
        entry('PL-NONE'),
      ];
      expect(search(list, 'tunnel').hits).toEqual([]);
      expect(T.planDocSearcher(root, io)(list, 'tu').hits).toEqual([]);
      expect(counter.reads).toBe(0);
    });

    it('stops at the limit', () => {
      const { io } = countingFs();
      const search = T.planDocSearcher(root, io);
      const list = ['PL-1', 'PL-2', 'PL-3'].map((id) => entry(id, { sources: [{ path: 'docs/shared.md', role: 'plan' }] }));
      expect(search(list, 'here', { limit: 2 }).hits.length).toBe(2);
    });
  });

  describe('the setting', () => {
    it('plans.searchDocuments is on by default, checked on its own, and has a registry row', () => {
      expect(KK.STANDARD.plans.searchDocuments).toBe(true);
      expect(KK.plansView({}).searchDocuments).toBe(true);
      expect(KK.plansView({ plans: { searchDocuments: false } }).searchDocuments).toBe(false);
      expect(KK.plansView({ plans: { searchDocuments: 'no' } }).searchDocuments).toBe(true);
      const rows = (REG.REGISTRY ?? REG.rows ?? REG.SETTINGS) as Post[];
      expect(rows.some((r) => r.key === 'plans.searchDocuments')).toBe(true);
    });
  });

  describe('the snippet under the Roadmap row', () => {
    const CLIENT = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
    const roadmapJs = fs.readFileSync(path.join(CLIENT, 'plans', 'roadmap.js'), 'utf8');

    function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attr ?? {})) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = String(v);
        else if (k === 'text') e.textContent = String(v);
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
        else if (k.startsWith('--')) e.style.setProperty(k, String(v));
        else e.setAttribute(k, v === true ? '' : String(v));
      }
      for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
      return e;
    }

    it('shows the matching sentence with the match marked, as text only', () => {
      const w: any = { QueuePlanView: V };
      new Function('window', roadmapJs)(w);
      const t = { filter: V.emptyFilter(), search: 'tunnel', surface: 'roadmap', entry: null };
      const h = {
        el,
        state: () => t,
        use: () => {},
        width: () => 1000,
        prefs: () => ({ layout: 'list', group: 'horizon', compact: false }),
        setPref: () => {},
        isExpanded: () => false,
        toggleExpanded: () => {},
        activeFilters: () => el('div', null),
        search: () => {},
      };
      const hit = { heading: '1. Scope', before: 'Leaves the <b>', match: 'tunnel', after: '</b> soon.' };
      const p = { ...entry('PL-SYNC', { priority: 'now' }), docHit: hit };
      const d = { exists: true, modules: [], projects: {}, entries: [p], view: {} };
      const node = w.QueuePlanRoadmap.cells(h, d, [p]);
      document.body.replaceChildren(node);
      const card = node.querySelector('[data-roadmap-entry="PL-SYNC"]') as HTMLElement;
      const snippet = card.querySelector('.plans-doc-hit') as HTMLElement;
      expect(snippet).not.toBe(null);
      expect(snippet.querySelector('mark')?.textContent).toBe('tunnel');
      expect(snippet.querySelector('b')).toBe(null); // the HTML in the document stays text
      expect(snippet.textContent).toContain('Leaves the <b>tunnel</b> soon.');
      expect(snippet.textContent).toContain('1. Scope');
      const described = String(card.querySelector('.roadmap-card-link')?.getAttribute('aria-describedby'));
      expect(described.split(' ')).toContain(snippet.id);
    });
  });
});

describe('queuePlanToTasks', () => {
  // =============================================================
  // queuePlanToTasks.test.ts: from a plan to tasks (P8 of plans/plans-tab-ux-review-2026-11-19.md, section 7.4).
  //
  // What the tests prove:
  //   - a shaped plan (maturity ready) without tasks gets "Turn into tasks": a button that opens one line saying Claude
  //     splits the plan into queue tasks, and the /add-to-queue line as a Claude Code chip with Copy. The board adds
  //     nothing itself (no write), and the warnings before packing (open question, legal point) are listed,
  //   - a plan that is not shaped yet gets no button, only a line that says it must be shaped first,
  //   - a plan with tasks gets "See tasks", which opens the Queue filtered on the plan (plan:<id> in the Queue search),
  //   - the plan page says "In focus through step Tn" when a task of the plan sits in a focus step (the first one),
  //   - the Queue search understands plan:<id> next to plain words, case-insensitively, and is wired into the board.
  // The view is the repo's own plans/roadmap.js, run in jsdom with the real QueuePlanView (no real data).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const V = require('../../../../plugin/scripts/orchestrator/lib/queuePlanView.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const roadmapJs = readFileSync(join(CLIENT, 'plans', 'roadmap.js'), 'utf8');

  type Post = Record<string, unknown>;

  function entry(id: string, extra: Post = {}): Post {
    return {
      id,
      title: `Title ${id}`,
      summary: null,
      project: 'auth',
      module: 'account',
      priority: 'now',
      now_category: [],
      priority_set_by: 'owner',
      maturity: 'ready',
      size: 'M',
      deadline: null,
      sources: [],
      ownerQuestions: [],
      legal_open: 0,
      stale: false,
      finished: 0,
      total: 0,
      queue: [],
      active: null,
      inbox: null,
      lead: null,
      history: [],
      depends_on: [],
      blocks: [],
      ...extra,
    };
  }

  const data = (entries: Post[]) => ({
    exists: true,
    modules: [{ oid: 'account', title: 'Account' }],
    projects: {},
    entries,
    view: {},
  });

  function el(tag: string, attr: Record<string, unknown> | null, ...children: unknown[]) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
      else if (k.startsWith('--')) e.style.setProperty(k, String(v));
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const b of (children as unknown[]).flat()) if (b != null && b !== false) e.append(b as Node);
    return e;
  }

  function page(p: Post, { expanded = [] as string[] } = {}) {
    const w: any = { QueuePlanView: V };
    new Function('window', roadmapJs)(w);
    const calls = { toggled: [] as string[], planTasks: [] as string[], use: [] as Post[] };
    const open = new Set(expanded);
    const h = {
      el,
      state: () => ({ filter: V.emptyFilter(), search: '', surface: 'roadmap', entry: p.id }),
      use: (c: Post) => calls.use.push(c),
      width: () => 1440,
      prefs: () => ({ layout: null, group: 'horizon', compact: false }),
      setPref: () => {},
      isExpanded: (id: string) => open.has(id),
      toggleExpanded: (id: string) => calls.toggled.push(id),
      detailsOpen: () => false,
      setDetailsOpen: () => {},
      activeFilters: () => el('div', {}),
      copyButton: () => el('button', { type: 'button', text: 'Copy' }),
      cliChip: (command: string) =>
        el('span', { class: 'cli-chip' }, el('code', { text: command }), el('button', { type: 'button', text: 'Copy' })),
      tabContent: (tab: string) => el('div', { class: `stub-tab-${tab}` }),
      planDocument: () => el('div', { class: 'stub-doc' }),
      showInQueue: () => {},
      showPlanTasks: (id: string) => calls.planTasks.push(id),
      search: () => {},
      date: (x: string) => x,
    };
    const node = w.QueuePlanRoadmap.page(h, data([p]), p);
    document.body.replaceChildren(node);
    return { node, calls };
  }

  const buttons = (node: Element) => [...node.querySelectorAll('.plans-page-actions button')] as HTMLElement[];
  const named = (node: Element, text: string) => buttons(node).find((b) => b.textContent === text) ?? null;

  describe('planToTasks: which action a plan gets', () => {
    it('a plan with tasks: See tasks (cancelled ones do not count)', () => {
      const p = entry('PL-A', { maturity: 'in-queue', queue: [{ id: 'A-1', column: 'queue' }, { id: 'A-2', status: 'cancelled' }] });
      expect(V.planToTasks(p, data([p]))).toMatchObject({ kind: 'see', count: 1 });
      const gone = entry('PL-B', { maturity: 'ready', queue: [{ id: 'B-1', status: 'cancelled' }] });
      expect(V.planToTasks(gone, data([gone])).kind).toBe('turn');
    });

    it('a shaped plan without tasks: Turn into tasks, with the /add-to-queue line and the checks before packing', () => {
      const p = entry('PL-C', { ownerQuestions: [{ id: 'Q-1', resolved: false }] });
      const r = V.planToTasks(p, data([p]));
      expect(r.kind).toBe('turn');
      expect(r.line).toMatch(/^\/add-to-queue PL-C /);
      expect(r.warnings.join(' ')).toMatch(/Q-1/);
    });

    it('not shaped, in the inbox, dropped or done without tasks: no Turn into tasks', () => {
      for (const m of ['idea', 'investigated', 'planned']) expect(V.planToTasks(entry('PL-I', { maturity: m })).kind).toBe('shape');
      expect(V.planToTasks(entry('PL-X', { inbox: { at: 'x', by: 'owner' } })).kind).toBe('shape');
      expect(V.planToTasks(entry('PL-D', { priority: 'drop' })).kind).toBe('none');
      expect(V.planToTasks(entry('PL-B', { maturity: 'built' })).kind).toBe('none');
    });
  });

  describe('planFocus: the first focus step that covers a task of the plan', () => {
    it('the lowest step among the plan tasks in the queue that the focus covers', () => {
      const p = entry('PL-F', {
        queue: [
          { id: 'F-1', column: 'queue', applies: true, outside: false, step: 2, step_title: 'Later step' },
          { id: 'F-2', column: 'queue', applies: true, outside: false, step: 1, step_title: 'Core' },
          { id: 'F-3', column: 'inProgress' },
        ],
      });
      expect(V.planFocus(p)).toEqual({ step: 1, title: 'Core', text: 'In focus through step T2: Core.' });
    });

    it('none without a focus, outside it, or with no task waiting in the queue', () => {
      expect(V.planFocus(entry('PL-N'))).toBe(null);
      expect(V.planFocus(entry('PL-O', { queue: [{ id: 'O-1', column: 'queue', applies: true, outside: true, step: null }] }))).toBe(null);
      expect(V.planFocus(entry('PL-P', { queue: [{ id: 'P-1', column: 'queue', applies: false, step: 0 }] }))).toBe(null);
      expect(V.planFocus(entry('PL-Q', { queue: [{ id: 'Q-1', column: 'queue', applies: true, step: 0 }] }))?.text).toBe(
        'In focus through step T1.',
      );
    });
  });

  describe('the Queue search: plan:<id> next to plain words', () => {
    it('splits the plan ids from the words, case-insensitively', () => {
      expect(V.searchParts('plan:PL-AUTH sessions')).toEqual({ plans: ['pl-auth'], text: 'sessions' });
      expect(V.searchParts('login')).toEqual({ plans: [], text: 'login' });
      expect(V.searchParts('')).toEqual({ plans: [], text: '' });
      // a lone "plan:" is just a word
      expect(V.searchParts('plan:')).toEqual({ plans: [], text: 'plan:' });
    });

    it('a card matches the plan (any of several) and the words', () => {
      const k = { id: 'AUTH-3', title: 'Sessions', feature: 'Login', project: 'auth', plan: 'PL-AUTH' };
      expect(V.cardMatchesSearch(k, 'plan:pl-auth')).toBe(true);
      expect(V.cardMatchesSearch(k, 'plan:PL-AUTH sessions')).toBe(true);
      expect(V.cardMatchesSearch(k, 'plan:pl-auth billing')).toBe(false);
      expect(V.cardMatchesSearch(k, 'plan:pl-bill')).toBe(false);
      expect(V.cardMatchesSearch(k, 'plan:pl-bill plan:pl-auth')).toBe(true);
      expect(V.cardMatchesSearch({ ...k, plan: null }, 'plan:pl-auth')).toBe(false);
      expect(V.cardMatchesSearch(k, 'auth-3')).toBe(true);
      expect(V.cardMatchesSearch(k, '')).toBe(true);
    });
  });

  describe('the plan page', () => {
    it('a plan with tasks: See tasks opens the Queue on the plan', () => {
      const { node, calls } = page(entry('PL-AUTH', { maturity: 'in-queue', queue: [{ id: 'AUTH-1', column: 'queue' }] }));
      expect(named(node, 'Turn into tasks')).toBe(null);
      const see = named(node, 'See tasks') as HTMLElement;
      expect(see).toBeTruthy();
      see.click();
      expect(calls.planTasks).toEqual(['PL-AUTH']);
    });

    it('a shaped plan without tasks: Turn into tasks opens the hand-off, which writes nothing', () => {
      const p = entry('PL-BILL');
      const shut = page(p);
      const turn = named(shut.node, 'Turn into tasks') as HTMLElement;
      expect(turn.getAttribute('aria-expanded')).toBe('false');
      expect(shut.node.querySelector('.plans-page-handoff')).toBe(null);
      turn.click();
      expect(shut.calls.toggled).toEqual(['turn:PL-BILL']);

      const { node } = page(p, { expanded: ['turn:PL-BILL'] });
      const open = named(node, 'Turn into tasks') as HTMLElement;
      expect(open.getAttribute('aria-expanded')).toBe('true');
      const box = node.querySelector('.plans-page-handoff') as HTMLElement;
      expect(open.getAttribute('aria-controls')).toBe(box.id);
      expect(box.textContent).toMatch(/Claude splits the plan into queue tasks/);
      expect(box.textContent).toMatch(/Decisions/);
      expect(box.querySelector('.cli-chip code')?.textContent).toMatch(/^\/add-to-queue PL-BILL /);
      expect(node.querySelector('.plans-page-tasks')?.textContent).toMatch(/No tasks yet\./);
    });

    it('an unshaped plan gets no button, and the tasks say why', () => {
      const { node } = page(entry('PL-IDEA', { maturity: 'idea', priority: 'later' }));
      expect(named(node, 'Turn into tasks')).toBe(null);
      expect(named(node, 'See tasks')).toBe(null);
      expect(node.querySelector('.plans-page-tasks')?.textContent).toMatch(/shaped/);
    });

    it('the focus line when a task of the plan is in a focus step, none otherwise', () => {
      const p = entry('PL-F', {
        maturity: 'in-queue',
        queue: [{ id: 'F-1', title: 'One', column: 'queue', applies: true, outside: false, step: 0, step_title: 'Core' }],
      });
      expect(page(p).node.querySelector('.plans-page-focus')?.textContent).toBe('In focus through step T1: Core.');
      expect(page(entry('PL-G', { maturity: 'in-queue', queue: [{ id: 'G-1', column: 'queue' }] })).node.querySelector('.plans-page-focus')).toBe(
        null,
      );
    });
  });

  describe('the code', () => {
    const cards = readFileSync(join(CLIENT, 'board', 'cards.js'), 'utf8');
    const start = readFileSync(join(CLIENT, 'board', 'start.js'), 'utf8');
    const plans = readFileSync(join(CLIENT, 'plans', 'plans.js'), 'utf8');

    it('the Queue search uses the shared rule, the board can open a plan filter, Plans passes it on', () => {
      expect(cards).toMatch(/cardMatchesSearch\(/);
      expect(start).toMatch(/showPlan\(id\)/);
      expect(plans).toMatch(/showPlanTasks:/);
      expect(plans).toMatch(/QueueBoard\?\.showPlan\?\.\(/);
    });

    it('no innerHTML in roadmap.js', () => {
      expect(roadmapJs).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    });
  });
});

/**
 * @vitest-environment jsdom
 */
// =============================================================
// boardUiStats.test.ts: board UI tests in one jsdom window: Statistics, the timeline, motion and events, the mascot and
// the stale state.
//
// JSDOM-MERGE-1: each describe below was its own test file (named in the describe), kept with its tests and hooks
// as they were. resetBoardWindow() puts the window back first, as a new file would find it, and the block mounts its
// own board with mountBoard() (boardClient.ts), which does what the copied beforeAll did.
// =============================================================
import { beforeAll, describe, it, expect, beforeEach, vi, afterEach, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mountBoard, resetBoardWindow, clientSource } from './boardClient';

describe('queueBoardStatsPolish', () => {
  // =============================================================
  // queueBoardStatsPolish.test.ts: the display polish after the Statistics rework (track st1).
  //
  // What the tests prove:
  //   - a chart is drawn at the width its card really has, at every screen width (not only under 720 px): a 560 unit
  //     drawing in a 430 px card made its 12 unit text about 9 px. A chart whose card has no width yet (a closed fold)
  //     is left as it is and fitted when the fold opens,
  //   - a key figure whose value is words ("too few answers yet") gets the smaller text style, numbers keep the large one,
  //   - "Pushes per week" with no push says so in words instead of "- tasks per push",
  //   - the chosen view tab is scrolled into sight in its row (at 390 px the row scrolls and Statistics was cut off).
  // The whole board runs in jsdom with a mock server (no network), as in queueBoardStatsS1.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStatistics.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const now = Date.now();
  const iso = (min: number) => new Date(now - min * 60_000).toISOString();

  const task = (id: string, back: number) => ({
    id,
    project: 'a',
    title: `Title ${id}`,
    class: 'K',
    status: 'done',
    estimate: 100,
    added_at: iso(back + 200),
    started: iso(back + 110),
    delivered: iso(back + 20),
    done: iso(back),
  });
  const queue = {
    limits: {},
    projects: {},
    areas: {},
    tasks: [task('K-1', 120), task('K-2', 60)],
    question: {},
    resolutions: {},
    changelog: [],
  };
  const rows = [
    { time: iso(90), event: 'done', agent_id: 'a1', agent_type: 'track', tokens: { input: 1000 }, context: { end: 150_000 } },
    { time: iso(30), event: 'done', agent_id: 'a2', agent_type: 'track', tokens: { input: 1000 }, context: { end: 288_000 } },
  ];
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  // The width jsdom reports for a chart (it has no layout): set per test.
  let chartWidth = 0;

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js', 'board/'],
      before() {
        const rect = (width: number, left = 0) => ({ width, height: 10, left, right: left + width, top: 0, bottom: 10, x: left, y: 0 });
        w.SVGElement.prototype.getBoundingClientRect = function () {
          return rect(this.classList?.contains('graph-svg') ? chartWidth : 0);
        };
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/statistics'))
            return {
              ok: true,
              status: 200,
              json: async () => {
                const stat = S.statistics(queue, rows);
                // No flow rows: no push in the window.
                const flow = ES.flowStatistics(queue, [], { from: now - 14 * 86_400_000, to: now });
                return {
                  version: 'p1',
                  data: { ...stat, sections: SX.sections({ queue, rows, statistics: stat }), flow, guards: null, timeLogError: null },
                };
              },
            };
          if (filePath.startsWith('/api/settings'))
            return { ok: true, status: 200, json: async () => ({ error: 'not in this test' }) };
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

  const charts = () => [...document.querySelectorAll('.board.statistics svg.graph-svg')] as SVGSVGElement[];
  const drawnWidth = (svg: SVGSVGElement) => Number(svg.getAttribute('viewBox')?.split(' ')[2]);
  // A window resize (jsdom has no layout, so the first guess stays the same and only the cards are measured again).
  const resize = async () => {
    window.dispatchEvent(new Event('resize'));
    await new Promise((r) => setTimeout(r, 200));
  };

  describe('Statistics polish: the chart is drawn at its card width at every screen width', () => {
    it('a chart without a measured width keeps the drawing it has', async () => {
      chartWidth = 0;
      const before = charts().map(drawnWidth);
      expect(before.every((w) => w === 560)).toBe(true);
      await resize();
      expect(charts().map(drawnWidth)).toEqual(before);
    });

    it('a 430 px card gets a 430 unit drawing (the three-column case at 1440), and a 690 px card 690', async () => {
      chartWidth = 430;
      await resize();
      expect(charts().length).toBeGreaterThan(3);
      expect(charts().every((c) => drawnWidth(c) === 430)).toBe(true);
      chartWidth = 690;
      await resize();
      expect(charts().every((c) => drawnWidth(c) === 690)).toBe(true);
      // The redrawn chart is still a labelled image.
      expect(charts().every((c) => c.getAttribute('role') === 'img' && c.getAttribute('aria-label'))).toBe(true);
    });
  });

  describe('Statistics polish: texts', () => {
    it('a key figure in words gets the smaller value style, a number keeps the large one', () => {
      const tiles = [...document.querySelectorAll('.keyFigures .tile')];
      const value = (name: string) =>
        tiles.find((x) => x.querySelector('.tile-name')?.textContent === name)?.querySelector('.tile-value') as HTMLElement;
      expect(value('Weekly quota').textContent).toBe('no reading');
      expect(value('Weekly quota').classList.contains('tile-value-text')).toBe(true);
      expect(value('Cost per merged change').classList.contains('tile-value-text')).toBe(false);
    });

    it('"Pushes per week" with no push says so in words', () => {
      const row = [...document.querySelectorAll('.board.statistics tr')].find((r) => r.textContent?.startsWith('Pushes per week'));
      expect(row?.textContent).toContain('no push in the window');
      expect(row?.textContent).not.toContain('- tasks per push');
    });
  });

  describe('Statistics polish: the chosen view tab is in sight', () => {
    it('a tab past the right edge of its scrolling row is scrolled into the row', () => {
      const row = document.getElementById('tabs') as HTMLElement;
      const tab = document.getElementById('show-statistics') as HTMLElement;
      Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 520 });
      Object.defineProperty(row, 'clientWidth', { configurable: true, value: 358 });
      row.getBoundingClientRect = () => ({ left: 16, right: 374, width: 358 }) as DOMRect;
      tab.getBoundingClientRect = () => ({ left: 400, right: 480, width: 80 }) as DOMRect;
      row.scrollLeft = 0;
      // Choosing the view (again) puts its tab in sight; jsdom keeps scrollLeft as set.
      tab.click();
      expect(row.scrollLeft).toBeGreaterThanOrEqual(106);
    });
  });
});

describe('queueBoardStatsS1', () => {
  // =============================================================
  // queueBoardStatsS1.test.ts: the Statistics cards keep their own styles, and the value texts give way to the lines
  // (board step S1, the bugs 1.1 and 1.2 in the statistics review of 2026-11-18).
  //
  // What the tests prove:
  //   - no CSS rule written for another view leaks into a Statistics card: no rule from the Dependencies section, and no
  //     rule for the help legend (.explanation, .legend) or a legend sample (.draw-line) from outside the Statistics
  //     section, matches an element inside a chart card. That was the bug: `.graph-svg { height: 100% }` (the graph) and
  //     `.explanation { display: grid }` (the help) came later in board.css and won, so the legends ran below the card,
  //   - the Statistics rules that replace them have their own scope (.graph ...) with the intended values,
  //   - a legend sample is drawn like its line in the chart: dashed for a dashed line, solid for "Added" (solid),
  //   - a value text next to a bar never sits on a vertical line (cap, estimate): it moves past the line, and the lines
  //     are drawn before the texts so a text is on top,
  //   - the context chart's axis ends at 1.1 times the larger of max and cap, so the top value is never on the edge.
  // The whole board runs in jsdom with a mock server (no network), as in queueBoardMetrics.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const cssText = readFileSync(join(CLIENT, 'board.css'), 'utf8');
  const now = Date.now();
  const iso = (min: number) => new Date(now - min * 60_000).toISOString();

  // Two finished K tasks (time per class with an estimate line) and two track agents with context, the larger at 288k
  // against the 300k cap (the case from the review where "288k" sat on the cap line).
  const task = (id: string, back: number) => ({
    id,
    project: 'a',
    title: `Title ${id}`,
    class: 'K',
    status: 'done',
    estimate: 100,
    added_at: iso(back + 200),
    started: iso(back + 110),
    delivered: iso(back + 20),
    done: iso(back),
  });
  const queue = {
    limits: {},
    projects: {},
    areas: {},
    tasks: [task('K-1', 120), task('K-2', 60)],
    question: {},
    resolutions: {},
    changelog: [],
  };
  const rows = [
    { time: iso(90), event: 'done', agent_id: 'a1', agent_type: 'track', tokens: { input: 1000 }, context: { end: 150_000 } },
    { time: iso(30), event: 'done', agent_id: 'a2', agent_type: 'track', tokens: { input: 1000 }, context: { end: 288_000 } },
  ];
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
                const stat = S.statistics(queue, rows);
                return { version: 's1', data: { ...stat, sections: SX.sections({ queue, rows, statistics: stat }), guards: null, timeLogError: null } };
              },
            };
          // Settings is only opened by the advice button; its content is not in this test.
          if (filePath.startsWith('/api/settings'))
            return { ok: true, status: 200, json: async () => ({ error: 'not in this test' }) };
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

  /** board.css split at its section headers ("/* ---- Name ---- *\/"), each section's style rules parsed by jsdom. */
  function sections(): { name: string; rules: CSSStyleRule[] }[] {
    const parts = cssText.split(/\n(?=\/\* ---- )/);
    return parts.map((text) => {
      const name = text.match(/^\/\* ---- ([^\n]*?)(?: ----|$)/m)?.[1] ?? '(top)';
      const style = document.createElement('style');
      style.textContent = text;
      document.head.append(style);
      const rules: CSSStyleRule[] = [];
      const walk = (list: CSSRuleList) => {
        for (const r of [...list]) {
          if ((r as CSSStyleRule).selectorText) rules.push(r as CSSStyleRule);
          else if ((r as CSSMediaRule).cssRules) walk((r as CSSMediaRule).cssRules);
        }
      };
      walk((style.sheet as CSSStyleSheet).cssRules);
      style.remove();
      return { name, rules };
    });
  }

  /** The declarations of the rules with exactly this selector in the Statistics section, later ones winning. */
  function statRule(selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    const stat = sections().find((x) => x.name === 'Statistics');
    for (const r of stat?.rules ?? []) {
      const sels = r.selectorText.split(',').map((x) => x.trim().replace(/\s+/g, ' '));
      if (!sels.includes(selector)) continue;
      for (let i = 0; i < r.style.length; i++) out[r.style[i]] = r.style.getPropertyValue(r.style[i]);
    }
    return out;
  }

  const cards = () => [...document.querySelectorAll('.board.statistics .graphs > .graph')] as HTMLElement[];

  describe('Statistics S1: no style from another view leaks into the chart cards', () => {
    it('draws the chart cards with their legends (S2: five in Cost and tokens, two in Flow, three in Machine)', () => {
      expect(cards()).toHaveLength(10);
      expect(cards().every((c) => c.querySelector('ul.explanation'))).toBe(true);
      // No phases measured and no timed gate run: those two cards say so instead of drawing an empty chart.
      expect(cards().filter((c) => c.querySelector('svg.graph-svg'))).toHaveLength(8);
    });

    it('no rule from Dependencies, or for the help legend or a legend sample outside Statistics, matches in a card', () => {
      const foreign: string[] = [];
      for (const sec of sections()) {
        for (const r of sec.rules) {
          for (const sel of r.selectorText.split(',').map((x) => x.trim())) {
            const own = sec.name === 'Statistics';
            const help = /\.(explanation|legend|draw-line|draw-dot)\b/.test(sel);
            if (!(sec.name.startsWith('Dependencies') || (help && !own))) continue;
            // Pseudo-elements never match an element; strip them so the base selector is checked.
            const base = sel.replace(/::?(before|after|placeholder|marker)\b.*$/, '').trim();
            if (!base) continue;
            let hit = false;
            for (const c of cards()) {
              try {
                hit = c.matches(base) || !!c.querySelector(base);
              } catch {
                hit = false;
              }
              if (hit) break;
            }
            if (hit) foreign.push(`${sec.name}: ${sel}`);
          }
        }
      }
      expect(foreign).toEqual([]);
    });

    it('the Statistics rules have their own scope with the intended values', () => {
      expect(statRule('.graph .graph-svg').height).toBe('auto');
      const ex = statRule('.graph .explanation');
      expect(ex.display).toBe('flex');
      expect(ex['flex-wrap']).toBe('wrap');
      expect(statRule('.graph .draw-line')['border-top']).toMatch(/dashed/);
      expect(statRule('.graph .draw-line.draw-solid')['border-top-style']).toBe('solid');
    });

    it('a legend sample is drawn like its line: solid for Added, dashed for the estimate and the cap', () => {
      const sample = (text: string) =>
        [...document.querySelectorAll('.board.statistics .graph .explanation li')]
          .find((li) => li.textContent === text)
          ?.querySelector('span');
      expect(sample('Added')?.classList.contains('draw-solid')).toBe(true);
      for (const t of ['Estimated average', 'Cap 300k']) {
        expect(sample(t)?.classList.contains('draw-line')).toBe(true);
        expect(sample(t)?.classList.contains('draw-solid')).toBe(false);
      }
    });
  });

  describe('Statistics S1: the value texts give way to the lines', () => {
    /** The x of the vertical lines (cap, estimate) in a horizontal chart. */
    const lineXs = (svg: SVGSVGElement) =>
      [...svg.querySelectorAll('line[class^="line-"]')].map((l) => Number(l.getAttribute('x1')));
    const horizontal = () =>
      cards()
        .map((c) => c.querySelector('svg.graph-svg') as SVGSVGElement)
        .filter(Boolean)
        .filter((svg) => svg.querySelector('line[class^="line-"]') && svg.querySelector('text.value'));

    it('every value text is marked, and no vertical line runs through one (text width about 7.2 units a character)', () => {
      // Time per class (the estimate line); the context is a point strip since S4.
      expect(horizontal().length).toBe(1);
      for (const svg of horizontal()) {
        for (const t of [...svg.querySelectorAll('text.value')]) {
          const x0 = Number(t.getAttribute('x'));
          const w = (t.textContent ?? '').length * 7.2;
          const [from, to] = t.getAttribute('text-anchor') === 'end' ? [x0 - w, x0] : [x0, x0 + w];
          for (const lx of lineXs(svg))
            expect(lx < from - 2 || lx > to + 2, `${t.textContent} at ${from}..${to}, line at ${lx}`).toBe(true);
          expect(to).toBeLessThanOrEqual(560);
        }
      }
    });

    it('the lines are drawn before the value texts, so a text is on top', () => {
      for (const svg of horizontal()) {
        const all = [...svg.children];
        const lastLine = Math.max(...[...svg.querySelectorAll('line[class^="line-"]')].map((l) => all.indexOf(l)));
        const firstText = Math.min(...[...svg.querySelectorAll('text.value')].map((t) => all.indexOf(t)));
        expect(lastLine).toBeLessThan(firstText);
      }
    });

    it('the context strip ends at 1.1 times the larger of max and cap, with one point per track and the cap labelled', () => {
      const card = cards().find((c) => c.querySelector('figcaption')?.textContent === 'Do the tracks come near the cap?');
      const svg = card?.querySelector('svg.graph-svg') as SVGSVGElement;
      const axis = svg.querySelector('line.axis') as SVGLineElement;
      const left = Number(axis.getAttribute('x1'));
      const right = Number(axis.getAttribute('x2'));
      const cap = Number(svg.querySelector('line.line-cap')?.getAttribute('x1'));
      // 300k of 330k: the cap sits at about 91 % of the axis, not on the edge.
      expect((cap - left) / (right - left)).toBeCloseTo(300 / 330, 3);
      expect([...svg.querySelectorAll('text')].map((t) => t.textContent)).toContain('cap 300k');
      const dots = [...svg.querySelectorAll('circle.dot')];
      expect(dots).toHaveLength(2);
      // 288k is over 80 % of the cap: marked near, the 150k one not.
      expect(dots.filter((c) => c.classList.contains('s-near'))).toHaveLength(1);
    });
  });

  // The rework (S2 to S7 of the same review): the order, the questions, the advice lines and the colors.
  describe('Statistics S2 to S7: the top row, the sections and the advice', () => {
    const tab = () => document.querySelector('.board.statistics') as HTMLElement;

    it('the top row has the five numbers in order, and the legend for the classes is gone from the tab', () => {
      const names = [...tab().querySelectorAll('.keyFigures .tile-name')].map((x) => x.textContent);
      expect(names).toEqual(['Cost per merged change', 'Finished against new', 'Right first time', 'Waiting on you', 'Weekly quota']);
      // Too few answers is said, not hidden.
      expect(tab().querySelectorAll('.keyFigures .tile-value')[3].textContent).toBe('too few answers yet');
      expect(tab().querySelector('.legend')).toBeNull();
    });

    it('five sections as folds with a heading each, in the order of the review (Efficiency first, EFF-0b)', () => {
      const titles = [...tab().querySelectorAll('details.stat-section > summary h3')].map((h) => h.textContent);
      expect(titles).toEqual(['Efficiency', 'Cost and tokens', 'Flow', 'Quality', 'Machine']);
      expect(statRule('.stat-section-title')['text-transform'] ?? '').not.toBe('uppercase');
    });

    it('every chart asks one question and has a "Does this look bad?" line', () => {
      for (const c of cards()) {
        expect(c.querySelector('figcaption')?.textContent).toMatch(/\?$/);
        expect(c.querySelector('.graph-advice')?.textContent).toMatch(/^Does this look bad\? /);
      }
    });

    it('a setting button opens the gear', async () => {
      const button = [...tab().querySelectorAll('.graph-advice button')].find((b) => b.textContent === 'limits.dailyBudget') as HTMLButtonElement;
      expect(button.getAttribute('aria-label')).toBe('Open the setting limits.dailyBudget');
      button.click();
      await flush();
      expect(document.getElementById('settings')?.getAttribute('aria-expanded')).toBe('true');
    });

    it('night is a muted blue and Added a neutral: purple is for D+ only', () => {
      expect(cssText).toMatch(/\.s-night \{\s*--s: var\(--color-category-slate\)/);
      expect(cssText).not.toMatch(/\.s-in \{\s*--s: var\(--color-category-plum\)/);
    });

    // Last in the file: it narrows the board. A window that turns narrow gets its charts drawn again at the new width.
    it('a resize to phone width draws the charts again at the card width', async () => {
      const width = () => Number(cards()[0].querySelector('svg.graph-svg')?.getAttribute('viewBox')?.split(' ')[2]);
      expect(width()).toBe(560);
      const main = document.getElementById('board') as HTMLElement;
      Object.defineProperty(main, 'clientWidth', { configurable: true, get: () => 390 });
      window.dispatchEvent(new Event('resize'));
      await new Promise((r) => setTimeout(r, 200));
      await flush();
      expect(width()).toBe(390 - 66);
    });
  });
});

describe('queueBoardMetrics', () => {
  // =============================================================
  // queueBoardMetrics.test.ts: the "models, tools and errors" section in the Statistics tab (statistics.js
  // transcriptMetricsSection). The server computes the numbers (queueStatistics.transcriptMetrics, the same as
  // `ravenseat cost`); the board only shows them. The whole board runs in jsdom with a mock server (no network).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const MILL = 1_000_000;
  const now = Date.now();
  const iso = (min: number) => new Date(now - min * 60_000).toISOString();

  const queue = { limits: {}, projects: {}, areas: {}, tasks: [], question: {}, resolutions: {}, changelog: [] };
  // Two agents in the window: an Opus track with tools and an API error, and a killed Haiku reviewer.
  const rows = [
    {
      time: iso(60),
      event: 'done',
      agent_id: 'a1',
      agent_type: 'track',
      tokens: { input: MILL },
      model: 'claude-opus-5-5',
      byModel: { 'claude-opus-5-5': { turns: 4, tokens: { input: MILL } } },
      tools: { Bash: { calls: 8, errors: 2 }, Read: { calls: 3, errors: 0 } },
      api_errors: { rate_limit: 0, overloaded: 1, other: 0 },
      duration_s: 3600,
      active_s: 1800,
      idle_gaps: 2,
    },
    {
      time: iso(30),
      event: 'done',
      agent_id: 'a2',
      agent_type: 'reviewer',
      killed: true,
      tokens: { output: MILL },
      model: 'claude-haiku-5-5',
      byModel: { 'claude-haiku-5-5': { turns: 2, tokens: { output: MILL } } },
      tools: {},
      api_errors: { rate_limit: 0, overloaded: 0, other: 0 },
      duration_s: 600,
      active_s: 600,
      idle_gaps: 0,
    },
  ];
  // The guards' decisions (lib/guardLog.js counts, as queue-board.mjs builds them): two denials for one track, one ask
  // in the main session and a force-merged override.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
  const guards = GL.counts([
    { time: iso(20), event: 'guard-deny', track: 'T-1', guard: 'write', rule: 'control-file' },
    { time: iso(19), event: 'guard-deny', track: 'T-1', guard: 'push', rule: 'force-push' },
    { time: iso(18), event: 'guard-ask', track: null, guard: 'push', rule: 'deploy' },
    { time: iso(17), event: 'force-merged', track: 'T-1' },
  ]);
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
              json: async () => ({ version: 's1', data: { ...S.statistics(queue, rows), guards, timeLogError: null } }),
            };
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

  describe('Statistics: models, tools and errors', () => {
    it('the server data has the per-model cost, the top tools and the killed agent', () => {
      const m = S.statistics(queue, rows, { now }).metrics;
      expect(m.perModel.map((x: { model: string; usd: number }) => [x.model, x.usd])).toEqual([
        ['claude-opus-5-5', 4],
        ['claude-haiku-5-5', 0.5],
      ]);
      expect(m.tools[0]).toEqual({ name: 'Bash', calls: 8, errors: 2, errorRate: 25 });
      expect(m.killed).toBe(1);
    });

    it('shows a labelled section with the model and tool tables and the facts', async () => {
      (document.getElementById('show-statistics') as HTMLButtonElement).click();
      await flush();
      const section = document.querySelector('[aria-labelledby="metrics-stat-title"]') as HTMLElement;
      expect(section).not.toBeNull();
      expect(document.getElementById('metrics-stat-title')?.textContent).toBe(
        'Agents last 14 days: models, tools and errors',
      );
      const tables = [...section.querySelectorAll('table')];
      expect(tables).toHaveLength(2);
      const cells = (t: Element) => [...t.querySelectorAll('tbody tr')].map((r) => r.textContent);
      expect(cells(tables[0])[0]).toMatch(/^claude-opus-5-5.*4\.00 USD/);
      expect(cells(tables[1])[0]).toMatch(/^Bash8225\.0 %$/);
      const text = section.textContent ?? '';
      expect(text).toMatch(/Active time 40 min of 1 h 10 min wall time \(2 idle gaps left out\)\./);
      expect(text).toMatch(/API errors: 0 rate limit, 1 overloaded, 0 other\./);
      expect(text).toMatch(/1 killed agents measured from their transcripts\./);
    });

    it('shows the guard decisions per track with the rules and the overrides, never a command', async () => {
      const section = document.querySelector('[aria-labelledby="guard-stat-title"]') as HTMLElement;
      expect(section).not.toBeNull();
      expect(document.getElementById('guard-stat-title')?.textContent).toBe('Guard decisions last 7 days');
      const rowsShown = [...section.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
      expect(rowsShown).toEqual([
        ['T-1', '2', '0', 'control-file, force-push'],
        ['main', '0', '1', 'deploy'],
      ]);
      expect(section.textContent).toMatch(/Overrides: force-merged 1/);
    });
  });
});

describe('queueBoardEfficiency', () => {
  // =============================================================
  // queueBoardEfficiency.test.ts: the Efficiency block in Statistics (EFF-0b, lib/statisticsSections.js efficiencyBlock,
  // board/statistics.js efficiencySectionOf).
  //
  // What the tests prove:
  //   - the board draws one row per figure from the server's block, with the same texts, the unlinked share as its own
  //     row, row and column headers for screen readers, and "(estimate)" on the estimated figures,
  //   - each figure's "?" is a real button (aria-expanded, aria-controls) that opens and closes its one-line help,
  //   - the loading, error and empty states each say so in words (role status), and a failed block alone is an error.
  // The whole board runs in jsdom with a mock server (no network), as in queueBoardPlanPostCheck.test.ts.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const S = require('../../../../plugin/scripts/orchestrator/lib/queueStatistics.js');
  const SX = require('../../../../plugin/scripts/orchestrator/lib/statisticsSections.js');
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const now = Date.now();
  const iso = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const queue = {
    limits: {},
    projects: {},
    areas: {},
    question: {},
    resolved: [],
    changelog: [],
    tasks: [
      { id: 'A', project: 'a', title: 'A', class: 'K', status: 'done', content_min: 60, added_at: iso(50), started: iso(40), delivered: iso(30), done: iso(24), cost: { usd: 1, phases: { build: 0.8, review: 0.2, fix: 0 } } },
    ],
  };
  const rows = [
    { event: 'done', time: iso(30), agent_id: 'a1', agent_type: 'track', track: 'A', model: 'claude-sonnet-4-5', tokens: { input: 50_000, output: 5_000, cache_read: 0, cache_written: 0 } },
    { event: 'done', time: iso(20), agent_id: 'x1', agent_type: 'general-purpose', track: 'x1', model: 'claude-sonnet-4-5', tokens: { input: 10_000, output: 1_000, cache_read: 0, cache_written: 0 } },
  ];
  const state = { version: 'v1', data: { ...T.board(queue), gitError: null, logo: false, update: null } };
  const stat = S.statistics(queue, rows);
  const sx = SX.sections({ queue, rows, statistics: stat });

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueUpdate.js'],
      before() {
        w.fetch = async (filePath: string) => {
          if (filePath.startsWith('/api/statistics'))
            return { ok: true, status: 200, json: async () => ({ version: 's1', data: { ...stat, sections: sx, guards: null, timeLogError: null } }) };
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
    // The board scripts run in strict mode: expose the block's drawing function for the state tests.
    (0, eval)(`${clientSource('board/')}\nwindow.__efficiencySectionOf = efficiencySectionOf;`);
    await flush();
    (document.getElementById('show-statistics') as HTMLButtonElement).click();
    await flush();
  }, 60_000);

  const section = () => document.getElementById('stat-section-efficiency') as HTMLElement | null;

  describe('the Efficiency block on the board', () => {
    it('is its own section with one row per figure and the same texts as the server block', () => {
      const s = section();
      expect(s).toBeTruthy();
      expect(s?.querySelector('h3')?.textContent).toBe('Efficiency');
      const table = s?.querySelector('table') as HTMLTableElement;
      const shown = [...table.querySelectorAll('tbody tr.eff-row')];
      expect(shown.map((tr) => tr.getAttribute('data-key'))).toEqual(sx.efficiency.items.map((x: any) => x.key));
      for (const [i, tr] of shown.entries()) expect(tr.children[1].textContent).toBe(sx.efficiency.items[i].text);
      // The unlinked share is its own row, with its tokens.
      const un = table.querySelector('tr.eff-unlinked') as HTMLElement;
      expect(un.children[1].textContent).toMatch(/^\d+(\.\d)? % \(\$\d+\.\d\d of \$\d+\.\d\d at list price\)$/);
      expect(un.children[2].textContent).toContain('tokens');
      // Screen readers: row and column headers; the estimates say so in words.
      expect(table.querySelectorAll('thead th[scope="col"]').length).toBe(3);
      expect(table.querySelector('tr[data-key="costAllIn"] th[scope="row"]')?.textContent).toContain('(estimate)');
      expect(table.querySelector('tr[data-key="firstPass"] th[scope="row"]')?.textContent).not.toContain('(estimate)');
      expect(s?.textContent).toContain('$ is list price from the tokens, not the invoice.');
    });

    it('each "?" is a button that opens and closes its one-line help', () => {
      const toggle = section()?.querySelector('tr[data-key="leadTime"] button.eff-help-toggle') as HTMLButtonElement;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const help = document.getElementById(toggle.getAttribute('aria-controls') as string) as HTMLElement;
      expect(help.hidden).toBe(true);
      expect(toggle.getAttribute('aria-label')).toBe('How Lead time is computed');
      toggle.click();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(help.hidden).toBe(false);
      expect(help.textContent).toMatch(/added to done.*Exact\./);
      toggle.click();
      expect(help.hidden).toBe(true);
    });

    it('says loading, error and empty in words', () => {
      const w = window as any;
      const text = (e: HTMLElement) => (e.querySelector('[role="status"]') as HTMLElement).textContent;
      const loading = w.__efficiencySectionOf(null, null);
      expect(text(loading)).toBe('Fetching the efficiency figures …');
      expect(loading.querySelector('[aria-busy="true"]')).toBeTruthy();
      expect(text(w.__efficiencySectionOf(null, 'HTTP 500'))).toBe('Could not build the efficiency figures: HTTP 500');
      expect(text(w.__efficiencySectionOf({ sections: { efficiency: { error: 'boom' } } }))).toBe('Could not build the efficiency figures: boom.');
      expect(text(w.__efficiencySectionOf({ sections: null }))).toBe('Could not build the efficiency figures (see the board server log).');
      const empty = SX.sections({ queue: { ...queue, tasks: [] }, rows: [], statistics: stat }).efficiency;
      expect(text(w.__efficiencySectionOf({ sections: { efficiency: empty } }))).toBe('No task accepted and no cost measured in the last 28 days yet.');
    });
  });
});

describe('queueBoardTimeline', () => {
  // =============================================================
  // queueBoardTimeline.test.ts: the board's Timeline tab (roadmap TIDSLINJE T-A; plans/gantt-utredning-2026-11-18.md).
  //
  // Locks: the tab is there only with board.timeline on; opening it fetches GET /api/schedule (and nothing is posted:
  // read only) and draws an inline SVG with the row titles, a now line and one button per bar that opens the card; a
  // bar's words say rough and never a clock time; a wait on the owner is its own hatched part; the tasks that cannot
  // start are listed with the reason; "Table" shows the same tasks with column and row headers (remembered in this
  // browser); "Projects" switches the rows; the CSS for the tab uses tokens only and scrolls only inside the chart and
  // table boxes. The whole board runs in jsdom with a small queue and the real payload (lib/queueTimeline.js).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const NOW = Date.now();
  const H = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const task = (id: string, extra: object) => ({
    id,
    title: `Task ${id}`,
    domain: id,
    class: 'K',
    value: 5,
    content_min: 60,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`f/${id}.ts`],
    added_by: 'test',
    added_at: iso(NOW - 48 * H),
    ...extra,
  });
  const queue = {
    created: iso(NOW - 72 * H),
    limits: { maxConcurrent: 3, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    projects: { ex: { title: 'Example', prefixes: ['EX-'] }, ot: { title: 'Other', prefixes: ['OT-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
    tasks: [
      task('EX-1', {}),
      task('OT-1', { waiting_on: ['Q1'] }),
      task('EX-2', { status: 'running', started: iso(NOW - H) }),
      task('EX-3', { status: 'done', started: iso(NOW - 6 * H), delivered: iso(NOW - 4 * H), done: iso(NOW - 3 * H) }),
      task('EX-4', { depends_on: ['EX-404'] }),
    ],
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };

  let state: any;
  const gets: string[] = [];
  const posts: string[] = [];
  const payload = QT.timelineData(queue, { now: NOW });
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const stateWith = (timeline: object) => ({
    version: `v${Math.random()}`,
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      boardTimeline: { on: true, horizonDays: 3, rows: 'step', ...timeline },
    },
  });
  const refetch = async () => {
    window.dispatchEvent(new Event('focus'));
    await flush();
  };

  beforeAll(async () => {
    state = stateWith({ on: false });
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/timelineLayout.js', 'board/'],
      before() {
        localStorage.setItem('queue-board-view', 'flat');
        w.fetch = async (filePath: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST') posts.push(filePath);
          else gets.push(filePath);
          return {
            ok: true,
            status: 200,
            json: async () =>
              filePath.startsWith('/api/state')
                ? filePath.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : filePath.startsWith('/api/schedule')
                  ? { ok: true, version: 'sched-1', data: { enabled: true, ...payload } }
                  : { ok: false, message: 'not in this test' },
          };
        };
      },
    });
    await flush();
  }, 60_000);

  describe('the tab', () => {
    it('is hidden with board.timeline off, and nothing is fetched', () => {
      expect($('show-timeline').hidden).toBe(true);
      expect(gets.some((g) => g.startsWith('/api/schedule'))).toBe(false);
    });

    it('shows with board.timeline on; opening it fetches the schedule and posts nothing', async () => {
      state = stateWith({});
      await refetch();
      expect($('show-timeline').hidden).toBe(false);
      $('show-timeline').click();
      await flush();
      expect($('show-timeline').getAttribute('aria-selected')).toBe('true');
      expect(gets.some((g) => g.startsWith('/api/schedule'))).toBe(true);
      expect(posts).toEqual([]);
      expect(document.querySelector('.tl-view h2')?.textContent).toBe('Timeline');
    });
  });

  describe('the chart', () => {
    it('row titles: the ran part first, then the plan; a now line', () => {
      const titles = [...document.querySelectorAll('.tl-title-text')].map((e) => e.textContent);
      expect(titles[0]).toBe('Ran and running');
      expect(titles).toContain('Planned');
      expect(document.querySelector('.tl-svg .tl-now line')).toBeTruthy();
      expect(document.querySelector('.tl-svg')?.getAttribute('role')).toBe('group');
    });

    it('one button per bar, with rough words and no clock time; a click opens the card', () => {
      const bars = [...document.querySelectorAll('.tl-bar')] as HTMLElement[];
      const ids = bars.map((b) => b.dataset.id);
      expect(ids).toEqual(expect.arrayContaining(['EX-3', 'EX-2', 'EX-1', 'OT-1']));
      expect(ids).not.toContain('EX-4');
      for (const b of bars) {
        expect(b.getAttribute('role')).toBe('button');
        expect(b.getAttribute('tabindex')).toBe('0');
        expect(b.getAttribute('aria-label')).not.toMatch(/\d\d:\d\d/);
      }
      const planned = bars.find((b) => b.dataset.id === 'EX-1')!;
      expect(planned.getAttribute('aria-label')).toContain('rough: ');
      expect(planned.querySelector('.tl-band')).toBeTruthy();
      const ran = bars.find((b) => b.dataset.id === 'EX-3')!;
      expect(ran.querySelector('.tl-review')).toBeTruthy();
      planned.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect($('panel').hidden).toBe(false);
    });

    it('a wait on the owner is its own hatched part, said in words', () => {
      const w = document.querySelector('.tl-bar[data-id="OT-1"]') as HTMLElement;
      expect(w.getAttribute('aria-label')).toContain('waits on you');
      expect(w.querySelector('.tl-wait')).toBeTruthy();
      expect(document.querySelector('#tl-hatch')).toBeTruthy();
    });

    it('a turned phone or a narrowed window gets the chart again at the new width (narrow title column)', async () => {
      const main = $('board'); // the board's `main` (board/core.js)
      const wide = (document.querySelector('.tl-titles') as HTMLElement).style.getPropertyValue('--tl-w');
      expect(wide).toBe('190px');
      Object.defineProperty(main, 'clientWidth', { configurable: true, get: () => 360 });
      window.dispatchEvent(new Event('resize'));
      await new Promise((r) => setTimeout(r, 200));
      await flush();
      expect((document.querySelector('.tl-titles') as HTMLElement).style.getPropertyValue('--tl-w')).toBe('104px');
      delete (main as any).clientWidth;
      window.dispatchEvent(new Event('resize'));
      await new Promise((r) => setTimeout(r, 200));
      await flush();
      expect((document.querySelector('.tl-titles') as HTMLElement).style.getPropertyValue('--tl-w')).toBe('190px');
    });

    it('the tasks that cannot start are listed with the reason', () => {
      const list = document.querySelector('.tl-cannot') as HTMLElement;
      expect(list.textContent).toContain('Cannot start (1)');
      expect(list.textContent).toContain('EX-4');
      expect(list.textContent).toContain('EX-404');
    });
  });

  describe('the table and the rows switch', () => {
    it('"Table" shows the same tasks with column and row headers, remembered in this browser', async () => {
      const button = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Table') as HTMLElement;
      button.click();
      await flush();
      const table = document.querySelector('.tl-table') as HTMLTableElement;
      expect(table).toBeTruthy();
      expect(table.querySelector('caption')?.textContent).toMatch(/rough/);
      expect([...table.querySelectorAll('thead th')].map((th) => [th.textContent, th.getAttribute('scope')])).toEqual(
        ['Task', 'Row', 'State', 'Starts', 'Takes', 'Note'].map((c) => [c, 'col']),
      );
      const heads = [...table.querySelectorAll('tbody th')];
      expect(heads.every((th) => th.getAttribute('scope') === 'row')).toBe(true);
      const text = table.textContent ?? '';
      expect(text).toContain('Waits on you');
      expect(text).toContain('Cannot start');
      expect(JSON.parse(localStorage.getItem('queue-board-timeline') ?? '{}').display).toBe('table');
      expect(document.querySelector('.tl-svg')).toBeNull();
    });

    it('"Projects" switches the rows to one per project', async () => {
      const button = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Projects') as HTMLElement;
      // A real click focuses the button first (jsdom's click() does not).
      button.focus();
      button.click();
      await flush();
      const rows = [...document.querySelectorAll('.tl-table tbody tr td:first-of-type')].map((e) => e.textContent);
      expect(rows).toEqual(expect.arrayContaining(['Example', 'Other']));
      // The switch is drawn again: the new Projects button is pressed and has the focus (a keyboard user stays put).
      const again = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Projects') as HTMLElement;
      expect(again.getAttribute('aria-pressed')).toBe('true');
      expect(document.activeElement).toBe(again);
    });

    it('board.timeline off again: the tab hides and the board goes back to Flat', async () => {
      state = stateWith({ on: false });
      await refetch();
      expect($('show-timeline').hidden).toBe(true);
      expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('the CSS', () => {
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    const part = css.slice(css.indexOf('/* ---- The Timeline tab'));
    it('tokens only, no raw hex', () => {
      expect(part.length).toBeGreaterThan(100);
      expect(part).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
    it('only the chart and the table boxes scroll sideways', () => {
      const scrolls = [...part.matchAll(/([^{}]+)\{[^}]*overflow-x:\s*auto/g)].map((m) => m[1].trim());
      expect(scrolls).toEqual(['.tl-scroll', '.tl-table-wrap']);
    });
  });
});

describe('queueBoardTimelineBand', () => {
  // =============================================================
  // queueBoardTimelineBand.test.ts: the board side of the Timeline's uncertainty band (roadmap TIDSLINJE T-C).
  //
  // Locks: with a band in the payload each focus step row has one shaded band (no band on a task), its label says "done
  // around X (likely by Y)", the legend has the band, the notes carry the backtest line, and the table view has a step
  // table with the same numbers. Without enough data the row has no band and a note says why. The whole board runs in
  // jsdom with the real payload of queueTimeline.timelineData; the server is a fetch mock.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const NOW = Date.now();
  const MIN = 60_000;
  const H = 60 * MIN;
  const iso = (ms: number) => new Date(ms).toISOString();
  const task = (id: string, extra: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: id.toLowerCase(),
    class: 'K',
    value: 5,
    content_min: 30,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`f/${id}.ts`],
    added_by: 'test',
    added_at: iso(NOW - 48 * H),
    ...extra,
  });
  // Five done K tasks two days back (16, 16, 16, 32 and 48 minutes) give the measured spread.
  const history = [16, 16, 16, 32, 48].map((c, i) =>
    task(`H-${i}`, { status: 'done', started: iso(NOW - 48 * H - c * MIN), done: iso(NOW - 48 * H) }),
  );
  const queue = {
    created: iso(NOW - 72 * H),
    changed: iso(NOW - H),
    limits: { maxConcurrent: 1, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    projects: { a: { title: 'Alpha', prefixes: ['A-'] }, b: { title: 'Beta', prefixes: ['B-'] }, h: { title: 'Old', prefixes: ['H-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
    focus: { order: ['project:a', 'project:b'], rest: 'wait', from: iso(NOW - 24 * H), now_count: 1 },
    tasks: [...history, task('A-1', { value: 8 }), task('A-2', { value: 3 }), task('B-1')],
  };
  const withBand = QT.timelineData(queue, { now: NOW, uncertainty: true });
  const noData = QT.timelineData({ ...queue, tasks: queue.tasks.filter((o) => !o.id.startsWith('H-')) }, { now: NOW, uncertainty: true });
  let payload: any = withBand;
  let version = 'band-1';
  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const state = {
    version: 'v1',
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      boardTimeline: { on: true, horizonDays: 3, rows: 'step', drag: true, dragPreview: true, uncertainty: true },
    },
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const view = () => document.querySelector('.tl-view') as HTMLElement;
  const refetch = async () => {
    window.dispatchEvent(new Event('focus'));
    await flush();
  };

  beforeAll(async () => {
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/timelineLayout.js', '../lib/timelineDrag.js', 'board/'],
      before() {
        localStorage.setItem('queue-board-view', 'flat');
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes(`version=${state.version}`)
                ? { version: state.version, unchanged: true }
                : state
              : filePath.startsWith('/api/schedule')
                ? filePath.includes(`version=${version}`)
                  ? { version, unchanged: true }
                  : { ok: true, version, data: { enabled: true, settings: state.data.boardTimeline, ...payload } }
                : { ok: false, message: 'not in this test' },
        });
      },
    });
    await flush();
    $('show-timeline').click();
    await flush();
  }, 60_000);

  describe('the uncertainty band on the Timeline', () => {
    it('the payload has a band for both steps', () => {
      expect(withBand.uncertainty.enough).toBe(true);
      expect(withBand.uncertainty.steps.map((s: any) => s.step)).toEqual([0, 1]);
    });

    it('one shaded band per step row, none on a task; the label says done around and likely by', () => {
      const bands = view().querySelectorAll('.tl-svg .tl-step-band');
      expect(bands.length).toBe(2);
      for (const b of bands) expect(b.closest('.tl-bar')).toBeNull();
      const notes = [...view().querySelectorAll('.tl-row-note')].map((n) => n.textContent);
      expect(notes.some((n) => /^done around \w{3} \d\d:\d\d \(likely by \w{3} \d\d:\d\d\)/.test(n ?? ''))).toBe(true);
      const legend = [...view().querySelectorAll('.tl-legend-item')].map((n) => n.textContent);
      expect(legend).toContain('Step likely done in here (P50 to P85)');
      const text = view().textContent ?? '';
      expect(text).toContain(withBand.backtest.text);
    });

    // T-C follow-up: the step band replaces the per-task whisker of planned bars, and one line explains a band that
    // starts after the step's last bar.
    it('with a band the planned bars draw no likely-range whisker and the legend drops it', () => {
      expect(view().querySelectorAll('.tl-svg .tl-bar.planned').length).toBeGreaterThan(0);
      expect(view().querySelectorAll('.tl-svg .tl-bar.planned .tl-band').length).toBe(0);
      const legend = [...view().querySelectorAll('.tl-legend-item')].map((n) => n.textContent);
      expect(legend).not.toContain('Likely range');
    });

    it('the help line shows exactly when a band starts after the last bar of its step', () => {
      const num = (e: Element, a: string) => Number(e.getAttribute(a));
      const bars = [...view().querySelectorAll('.tl-svg .tl-bar.planned .tl-planned')];
      const right = [...view().querySelectorAll('.tl-svg .tl-step-band')].some((band) => {
        const top = num(band, 'y');
        const bottom = top + num(band, 'height');
        const mine = bars.filter((r) => num(r, 'y') >= top - 30 && num(r, 'y') <= bottom);
        return mine.length > 0 && num(band, 'x') > Math.max(...mine.map((r) => num(r, 'x') + num(r, 'width')));
      });
      // The fixture's skewed history (16 to 48 minutes) puts at least one band after its bars.
      expect(right).toBe(true);
      const help = view().querySelectorAll('.tl-band-help');
      expect(help.length).toBe(1);
      expect(help[0].textContent).toMatch(/^The band can start after the last bar/);
    });

    it('the table view has a step table with the same numbers', async () => {
      const button = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Table') as HTMLElement;
      button.click();
      await flush();
      const table = view().querySelector('.tl-step-table') as HTMLTableElement;
      expect(table).toBeTruthy();
      // The table view is unchanged: no chart help line there.
      expect(view().querySelectorAll('.tl-band-help').length).toBe(0);
      expect([...table.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Step', 'Tasks', 'Done around', 'Likely by']);
      const first = [...table.querySelectorAll('tbody tr')][0];
      expect(first.querySelector('th')?.textContent).toBe('1 Alpha');
      const cells = [...first.querySelectorAll('td')].map((td) => td.textContent);
      expect(cells[0]).toBe('2');
      expect(cells[1]).toMatch(/^around \w{3} \d\d:\d\d$/);
      expect(cells[2]).toMatch(/^\w{3} \d\d:\d\d$/);
      // The same "likely by" as the chart's label for step 1.
      const back = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Chart') as HTMLElement;
      back.click();
      await flush();
      const note = [...view().querySelectorAll('.tl-row-note')].map((n) => n.textContent ?? '').find((n) => n.includes('likely by'));
      expect(note).toContain(`(likely by ${cells[2]})`);
    });

    it('too few measured tasks: no band, and a note says why', async () => {
      payload = noData;
      version = 'band-2';
      await refetch();
      expect(view().querySelectorAll('.tl-svg .tl-step-band').length).toBe(0);
      expect(view().textContent).toContain('No band yet: 0 finished tasks with a measured time in the last 28 days, needs at least 5.');
      const notes = [...view().querySelectorAll('.tl-row-note')].map((n) => n.textContent ?? '');
      expect(notes.every((n) => !n.includes('likely by'))).toBe(true);
      // No band: the planned bars keep their whisker, the legend keeps it, and there is no help line.
      expect(view().querySelectorAll('.tl-svg .tl-bar.planned .tl-band').length).toBeGreaterThan(0);
      const legend = [...view().querySelectorAll('.tl-legend-item')].map((n) => n.textContent);
      expect(legend).toContain('Likely range');
      expect(view().querySelectorAll('.tl-band-help').length).toBe(0);
    });
  });
});

describe('queueBoardTimelineDragClient', () => {
  // =============================================================
  // queueBoardTimelineDragClient.test.ts: the board side of the Timeline's drag for order (roadmap TIDSLINJE T-B).
  //
  // Locks the keyboard model on a planned bar and on a step row (Space lifts, the arrows move with the place said in the
  // live region, Enter drops, Escape cancels, left and right give the sideways refusal), the preview before a save (the
  // dry run with plan_effect, the plan sentence, Save and Cancel), the save with the preview's version and the Undo toast
  // with the changelog number, the direct save when board.timelineDragPreview is off, the table's Move up and Move down
  // buttons, and that with board.timelineDrag off nothing lifts (Space opens the card, as before). The whole board runs
  // in jsdom with a small queue with two focus steps and the real schedule payload; the server is a fetch mock.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const QT = require('../../../../plugin/scripts/orchestrator/lib/queueTimeline.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports */

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const NOW = Date.now();
  const H = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const task = (id: string, extra: object = {}) => ({
    id,
    title: `Task ${id}`,
    domain: id.toLowerCase(),
    class: 'K',
    value: 5,
    content_min: 60,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`f/${id}.ts`],
    added_by: 'test',
    added_at: iso(NOW - 48 * H),
    ...extra,
  });
  const queue = {
    created: iso(NOW - 72 * H),
    changed: iso(NOW - H),
    limits: { maxConcurrent: 1, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    projects: { a: { title: 'Alpha', prefixes: ['A-'] }, b: { title: 'Beta', prefixes: ['B-'] } },
    areas: {},
    question: {},
    resolutions: {},
    changelog: [],
    focus: { order: ['project:a', 'project:b'], rest: 'wait', from: iso(NOW - 24 * H), now_count: 1 },
    tasks: [task('A-1', { value: 8 }), task('A-2', { value: 3 }), task('B-1')],
  };
  const flush = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
  };

  let state: any;
  let timeline: object = {};
  const posts: { path: string; body: any }[] = [];
  const payload = QT.timelineData(queue, { now: NOW });
  const SENTENCE = 'Step 2 (Beta) done about 1 h later; A-2 starts first in step 1 (Alpha).';
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const stateWith = () => ({
    version: `v${Math.random()}`,
    data: {
      ...T.board(queue),
      gitError: null,
      logo: false,
      features: KK.features(KK.STANDARD),
      boardSwitches: KK.boardSwitches(KK.STANDARD, null),
      boardTimeline: { on: true, horizonDays: 3, rows: 'step', drag: true, dragPreview: true, ...timeline },
    },
  });
  const answerFor = (p: string, body: any) => {
    if (p === '/api/bulk' && body.dry)
      return { ok: true, dry: true, changed: 'V1', lines: ['A-2 priority_bonus: (none) → 2'], warnings: [], error: [], guard: [], can: true, plan: { sentence: SENTENCE, parts: [] } };
    if (p === '/api/bulk') return { ok: true, message: '1', log: 41 };
    if (p === '/api/focus' && body.dry)
      return { ok: true, dry: true, changed: 'V2', before_text: 'a, b', after_text: 'b, a', lines: [], warnings: [], error: [], can: true, plan: { sentence: 'Step 1 (Beta) done about 2 h earlier; B-1 starts first.', parts: [] } };
    if (p === '/api/focus') return { ok: true, message: 'Focus saved', info: [], log: 42 };
    if (p === '/api/undo') return { ok: true, message: 'Undone' };
    return { ok: false, message: 'not in this test' };
  };
  const refetch = async () => {
    window.dispatchEvent(new Event('focus'));
    await flush();
  };
  const key = (target: Element, k: string) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  };
  const bar = (id: string) => document.querySelector(`.tl-bar[data-id="${id}"]`) as HTMLElement;
  const live = () => $('tl-live').textContent ?? '';
  const dialog = () => document.getElementById('tl-drop') as HTMLElement | null;
  const button = (root: ParentNode, text: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

  beforeAll(async () => {
    state = stateWith();
    const w = window as any;
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', '../lib/timelineLayout.js', '../lib/timelineDrag.js', 'board/'],
      before() {
        localStorage.setItem('queue-board-view', 'timeline');
        w.fetch = async (p: string, init?: { method?: string; body?: string }) => {
          const body = init?.body ? JSON.parse(init.body) : null;
          if (init?.method === 'POST') posts.push({ path: p, body });
          return {
            ok: true,
            status: 200,
            json: async () =>
              p.startsWith('/api/state')
                ? p.includes(`version=${state.version}`)
                  ? { version: state.version, unchanged: true }
                  : state
                : p.startsWith('/api/schedule')
                  ? { ok: true, version: `sched-${state.version}`, data: { enabled: true, ...payload } }
                  : init?.method === 'POST'
                    ? answerFor(p, body)
                    : { ok: false, message: 'not in this test' },
          };
        };
      },
    });
    await flush();
    $('show-timeline').click();
    await flush();
  }, 60_000);

  beforeEach(async () => {
    posts.length = 0;
    if (dialog() && !(dialog()!.closest('.guard-background') as HTMLElement).hidden) button(dialog()!, 'Cancel')?.click();
    await flush();
  });

  describe('a planned bar with the keyboard', () => {
    it('the first in its step is A-1, then A-2 (the order the bars start in)', () => {
      expect(bar('A-1')).toBeTruthy();
      expect(bar('A-2')).toBeTruthy();
      expect(bar('A-1').dataset.movable).toBe('true');
    });

    it('Space lifts and says the place; ArrowDown moves it; Escape cancels and posts nothing', async () => {
      key(bar('A-1'), ' ');
      expect(live()).toBe('A-1 lifted: place 1 of 2 in step 1 (Alpha), where it is now. Up and down move, Enter drops, Escape cancels.');
      expect(bar('A-1').classList.contains('lifted')).toBe(true);
      key(bar('A-1'), 'ArrowDown');
      expect(live()).toBe('A-1: place 2 of 2 in step 1 (Alpha), right below A-2.');
      key(bar('A-1'), 'ArrowDown');
      expect(live()).toMatch(/last place in step 1/);
      key(bar('A-1'), 'Escape');
      expect(live()).toBe('Move cancelled: A-1 stays where it was.');
      await flush();
      expect(posts).toEqual([]);
      expect(dialog() == null || (dialog()!.closest('.guard-background') as HTMLElement).hidden).toBe(true);
    });

    it('left or right while lifted: the sideways refusal, the bar stays lifted', () => {
      key(bar('A-2'), ' ');
      key(bar('A-2'), 'ArrowRight');
      expect(live()).toMatch(/time is calculated/i);
      expect(bar('A-2').classList.contains('lifted')).toBe(true);
      key(bar('A-2'), 'Escape');
    });

    it('Enter drops: the preview with the plan sentence, then Save writes with the preview version and offers Undo', async () => {
      key(bar('A-2'), ' ');
      key(bar('A-2'), 'ArrowUp');
      key(bar('A-2'), 'Enter');
      await flush();
      expect(posts[0]).toEqual({
        path: '/api/bulk',
        body: { action: 'rank', ids: ['A-2'], val: { space: 'over', ref: 'A-1' }, dry: true, plan_effect: true },
      });
      const d = dialog()!;
      expect((d.closest('.guard-background') as HTMLElement).hidden).toBe(false);
      expect(d.querySelector('.tl-plan-sentence')?.textContent).toBe(SENTENCE);
      // T-C 0a: the plan sentence comes first (right after the title), then the move in words; the raw field lines
      // ("A-2 priority_bonus: ...") are only behind a closed Details.
      expect(d.querySelector('h2 + p')?.className).toBe('tl-plan-sentence');
      expect(d.querySelector('.tl-plan-sentence + p')?.textContent).toBe('A-2: place 1 of 2 in step 1 (Alpha), right above A-1.');
      const details = d.querySelector('details.tl-drop-details') as HTMLDetailsElement;
      expect(details).toBeTruthy();
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')?.textContent).toBe('Details');
      expect(details.textContent).toContain('priority_bonus');
      const outside = [...d.children].filter((c) => c !== details).map((c) => c.textContent).join(' ');
      expect(outside).not.toContain('priority_bonus');
      // A part the dry run does not have (the focus line for a rank) is left out, never written as "null".
      expect(d.textContent).not.toContain('null');
      button(d, 'Save order').click();
      await flush();
      expect(posts[1]).toEqual({ path: '/api/bulk', body: { action: 'rank', ids: ['A-2'], val: { space: 'over', ref: 'A-1' }, expect: 'V1' } });
      expect($('undo-message').hidden).toBe(false);
      const undo = button($('undo-message'), 'Undo');
      expect(undo).toBeTruthy();
      undo.click();
      await flush();
      expect(posts.find((p) => p.path === '/api/undo')?.body).toEqual({ nr: 41 });
    });

    it('Cancel in the preview saves nothing', async () => {
      key(bar('A-2'), ' ');
      key(bar('A-2'), 'ArrowUp');
      key(bar('A-2'), 'Enter');
      await flush();
      button(dialog()!, 'Cancel').click();
      await flush();
      expect(posts.map((p) => p.body.dry)).toEqual([true]);
    });
  });

  describe('a step row with the keyboard', () => {
    it('Space on the step title lifts it, ArrowDown and Enter preview the new focus order (POST /api/focus dry)', async () => {
      const title = document.querySelector('.tl-title[data-stage="project:a"]') as HTMLElement;
      expect(title.getAttribute('role')).toBe('button');
      key(title, ' ');
      expect(live()).toMatch(/^Step 1 \(Alpha\) lifted: place 1 of 2/);
      key(title, 'ArrowDown');
      expect(live()).toMatch(/place 2 of 2/);
      key(title, 'Enter');
      await flush();
      expect(posts[0].path).toBe('/api/focus');
      expect(posts[0].body.dry).toBe(true);
      expect(posts[0].body.plan_effect).toBe(true);
      expect(posts[0].body.plan.order).toEqual(['project:b', 'project:a']);
      expect(dialog()!.querySelector('.tl-plan-sentence')?.textContent).toBe('Step 1 (Beta) done about 2 h earlier; B-1 starts first.');
      button(dialog()!, 'Save order').click();
      await flush();
      expect(posts[1].body.expect).toBe('V2');
      expect(posts[1].body.dry).toBeUndefined();
      expect(button($('undo-message'), 'Undo')).toBeTruthy();
    });
  });

  // tbx (owner report 23.11): with a real mouse the press started a text selection across the chart and nothing followed
  // the pointer. A press on a movable bar or step title now takes the pointer (no selection, pointer capture), the chart
  // is unselectable only while something is lifted, a ghost of the bar follows the pointer, the landing shows as a lane
  // highlight with an insertion line and the place tag, and Escape, pointercancel and leaving the window clean up.
  describe('the pointer (tbx)', () => {
    const PE = ((window as any).PointerEvent ?? MouseEvent) as typeof MouseEvent;
    const pointer = (target: EventTarget, type: string, x: number, y: number) => {
      const e = new PE(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 7 } as any);
      target.dispatchEvent(e);
      return e;
    };
    const frame = () => document.querySelector('.tl-frame') as HTMLElement;
    const captured: unknown[] = [];
    beforeAll(() => {
      (Element.prototype as any).setPointerCapture = function (id: unknown) {
        captured.push(id);
      };
      (Element.prototype as any).releasePointerCapture = function () {};
    });

    it('a press on a movable bar takes the pointer: no text selection starts, the pointer is captured', () => {
      captured.length = 0;
      const e = pointer(bar('A-1'), 'pointerdown', 100, 100);
      expect(e.defaultPrevented).toBe(true);
      expect(captured.length).toBe(1);
      // A press alone lifts nothing and leaves the chart selectable.
      expect(frame().classList.contains('dragging')).toBe(false);
      pointer(window, 'pointerup', 100, 100);
    });

    it('a press on a step title takes the pointer too; a drag shows the step ghost and names the neighbour', async () => {
      const title = document.querySelector('.tl-title[data-stage="project:a"]') as HTMLElement;
      expect(pointer(title, 'pointerdown', 20, 100).defaultPrevented).toBe(true);
      pointer(window, 'pointermove', 20, 2000);
      expect(document.querySelectorAll('.tl-ghost .tl-ghost-row').length).toBe(1);
      expect(document.querySelector('.tl-drag-tag text')?.textContent).toBe('Place 2 of 2 in the focus, below step 2 (Beta)');
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(esc);
      pointer(window, 'pointerup', 20, 2000);
      await flush();
      expect(posts).toEqual([]);
    });

    it('a drag down: the chart is unselectable, a ghost follows, the lane and the place show; the drop previews', async () => {
      pointer(bar('A-1'), 'pointerdown', 100, 100);
      pointer(window, 'pointermove', 100, 110);
      pointer(window, 'pointermove', 100, 120);
      expect(frame().classList.contains('dragging')).toBe(true);
      expect(document.querySelectorAll('.tl-ghost').length).toBe(1);
      expect(document.querySelector('.tl-ghost')?.getAttribute('transform')).toMatch(/^translate\(0 /);
      expect(document.querySelectorAll('.tl-drop-lane').length).toBe(1);
      expect(document.querySelectorAll('.tl-drop-line').length).toBe(1);
      expect(document.querySelector('.tl-drag-tag text')?.textContent).toBe('Place 2 of 2, below A-2');
      pointer(window, 'pointerup', 100, 120);
      await flush();
      // The ghost and the drag state go at the release; the landing stays behind the preview as its context.
      expect(frame().classList.contains('dragging')).toBe(false);
      expect(document.querySelectorAll('.tl-ghost').length).toBe(0);
      expect(document.querySelectorAll('.tl-drop-lane').length).toBe(1);
      expect(posts[0]).toEqual({
        path: '/api/bulk',
        body: { action: 'rank', ids: ['A-1'], val: { space: 'under', ref: 'A-2' }, dry: true, plan_effect: true },
      });
      expect(dialog()!.querySelector('.tl-plan-sentence + p')?.textContent).toBe('A-1: place 2 of 2 in step 1 (Alpha), right below A-2.');
    });

    it('back where it was: the tag says so (always some feedback while lifted)', () => {
      pointer(bar('A-1'), 'pointerdown', 100, 100);
      pointer(window, 'pointermove', 100, 110);
      pointer(window, 'pointermove', 100, 101);
      expect(document.querySelector('.tl-drag-tag text')?.textContent).toBe('Place 1 of 2, where it is now');
      expect(document.querySelectorAll('.tl-drop-line').length).toBe(0);
      pointer(window, 'pointerup', 100, 101);
    });

    it('sideways: the refusal tag, the ghost marked refused, no lane or line; the release saves nothing', async () => {
      pointer(bar('A-1'), 'pointerdown', 100, 100);
      pointer(window, 'pointermove', 140, 101);
      pointer(window, 'pointermove', 190, 102);
      expect(document.querySelector('.tl-drag-tag.refused text')?.textContent).toBe('Time is calculated: drag up or down');
      expect(document.querySelector('.tl-ghost')?.classList.contains('refused')).toBe(true);
      expect(frame().classList.contains('refused')).toBe(true);
      expect(document.querySelectorAll('.tl-drop-lane, .tl-drop-line').length).toBe(0);
      // As visible as a landing: the bar's own row is lit in the error tone.
      expect(document.querySelectorAll('.tl-refuse-lane').length).toBe(1);
      pointer(window, 'pointerup', 190, 102);
      await flush();
      expect(posts).toEqual([]);
      expect(frame().classList.contains('refused')).toBe(false);
    });

    it('Escape mid-drag cancels: the marks go, later moves and the release do nothing', async () => {
      pointer(bar('A-1'), 'pointerdown', 100, 100);
      pointer(window, 'pointermove', 100, 120);
      expect(document.querySelectorAll('.tl-ghost').length).toBe(1);
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(esc);
      expect(esc.defaultPrevented).toBe(true);
      expect(live()).toBe('Move cancelled: A-1 stays where it was.');
      expect(document.querySelectorAll('.tl-ghost, .tl-drop-lane, .tl-drop-line, .tl-drag-tag, .lifted').length).toBe(0);
      expect(frame().classList.contains('dragging')).toBe(false);
      pointer(window, 'pointermove', 100, 140);
      expect(document.querySelectorAll('.tl-ghost').length).toBe(0);
      pointer(window, 'pointerup', 100, 140);
      await flush();
      expect(posts).toEqual([]);
    });

    it('pointercancel and leaving the window (blur) clean up the same way', async () => {
      for (const end of [() => pointer(window, 'pointercancel', 100, 120), () => window.dispatchEvent(new Event('blur'))]) {
        pointer(bar('A-1'), 'pointerdown', 100, 100);
        pointer(window, 'pointermove', 100, 120);
        expect(frame().classList.contains('dragging')).toBe(true);
        end();
        expect(document.querySelectorAll('.tl-ghost, .tl-drop-lane, .lifted').length).toBe(0);
        expect(frame().classList.contains('dragging')).toBe(false);
        pointer(window, 'pointerup', 100, 120);
      }
      await flush();
      expect(posts).toEqual([]);
    });

    it('the hover words: a movable bar says how it moves; with projects as rows a bar says why it cannot', async () => {
      expect(bar('A-1').querySelector('title')?.textContent).toContain('Drag up or down to change its place in the step.');
      const sw = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Projects') as HTMLElement;
      sw.click();
      await flush();
      expect(bar('A-1').dataset.movable).toBeUndefined();
      expect(bar('A-1').querySelector('title')?.textContent).toContain('Cannot move here: show the rows as Focus steps');
      // A press on a bar that cannot move is left alone (text and click work as before).
      expect(pointer(bar('A-1'), 'pointerdown', 100, 100).defaultPrevented).toBe(false);
      pointer(window, 'pointerup', 100, 100);
      const back = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Focus steps') as HTMLElement;
      back.click();
      await flush();
    });
  });

  describe('the settings', () => {
    it('board.timelineDragPreview off: a drop saves at once, with Undo in the toast', async () => {
      timeline = { dragPreview: false };
      state = stateWith();
      await refetch();
      key(bar('A-2'), ' ');
      key(bar('A-2'), 'ArrowUp');
      key(bar('A-2'), 'Enter');
      await flush();
      expect(posts.map((p) => [p.path, p.body.dry === true])).toEqual([['/api/bulk', true], ['/api/bulk', false]]);
      expect(dialog() == null || (dialog()!.closest('.guard-background') as HTMLElement).hidden).toBe(true);
      expect(button($('undo-message'), 'Undo')).toBeTruthy();
    });

    it('board.timelineDrag off: nothing lifts, Space opens the card as before, no move buttons in the table', async () => {
      timeline = { drag: false };
      state = stateWith();
      await refetch();
      expect(bar('A-2').dataset.movable).toBeUndefined();
      key(bar('A-2'), ' ');
      expect($('panel').hidden).toBe(false);
      expect(posts).toEqual([]);
    });
  });

  describe('the table view', () => {
    it('Move up and Move down per planned task, the same preview (not mouse only)', async () => {
      timeline = {};
      state = stateWith();
      await refetch();
      const sw = [...document.querySelectorAll('.tl-switch .toggles-button')].find((b) => b.textContent === 'Table') as HTMLElement;
      sw.click();
      await flush();
      const up = document.querySelector('button[aria-label="Move A-2 up"]') as HTMLButtonElement;
      expect(up).toBeTruthy();
      expect((document.querySelector('button[aria-label="Move A-1 up"]') as HTMLButtonElement).disabled).toBe(true);
      up.click();
      await flush();
      expect(posts[0].body).toEqual({ action: 'rank', ids: ['A-2'], val: { space: 'over', ref: 'A-1' }, dry: true, plan_effect: true });
      expect(dialog()!.querySelector('.tl-plan-sentence')?.textContent).toBe(SENTENCE);
    });
  });

  describe('the CSS', () => {
    const css = readFileSync(join(CLIENT, 'board.css'), 'utf8');
    const part = css.slice(css.indexOf('/* ---- The Timeline tab'));
    it('the drag marks use tokens only', () => {
      expect(part).toContain('.tl-drop-line');
      expect(part).toContain('.tl-bar.lifted');
      expect(part).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });
    it('tbx: the chart is unselectable only while dragging (text stays selectable otherwise), with the ghost and lane styled', () => {
      expect(part).toMatch(/\.tl-frame\.dragging\s*\{[^}]*user-select:\s*none/);
      expect(part).toContain('.tl-ghost');
      expect(part).toContain('.tl-drop-lane');
      expect(part).not.toMatch(/\.tl-frame\s*\{[^}]*user-select/);
    });
  });
});

describe('queueBoardMotion', () => {
  // queueBoardMotion.test.ts: the board's card motion (queue-board/motion.js, BANIM-A): the off switch, reduced motion,
  // the cap and what kind of motion each card gets.
  beforeAll(() => resetBoardWindow());

  const M = require('../../../../plugin/scripts/orchestrator/queue-board/motion.js');

  type Box = { x: number; y: number; w: number; h: number; col: string } | null;
  const box = (x: number, y: number, col: string): Box => ({ x, y, w: 200, h: 60, col });
  const map = (pairs: [string, Box][]) => new Map<string, Box>(pairs);

  describe('the off switch and reduced motion', () => {
    it('on by default; only the stored value off turns it off', () => {
      expect(M.savedOn(null)).toBe(true);
      expect(M.savedOn('on')).toBe(true);
      expect(M.savedOn('off')).toBe(false);
      expect(M.STORAGE_KEY).toBe('queue-board-motion');
    });

    it('reduced motion always wins, also with the setting on', () => {
      expect(M.allowed({ saved: true, reduced: false, hidden: false })).toBe(true);
      expect(M.allowed({ saved: true, reduced: true, hidden: false })).toBe(false);
      expect(M.allowed({ saved: false, reduced: false, hidden: false })).toBe(false);
      expect(M.allowed({ saved: true, reduced: false, hidden: true })).toBe(false);
    });
  });

  describe('the plan', () => {
    it('a new column is a move, the same column a shift, a new id an enter', () => {
      const before = map([
        ['A', box(0, 0, 'queue')],
        ['B', box(0, 70, 'queue')],
        ['C', box(0, 140, 'queue')],
      ]);
      const after = map([
        ['A', box(220, 0, 'inProgress')],
        ['B', box(0, 0, 'queue')],
        ['C', box(0, 140, 'queue')],
        ['D', box(0, 70, 'queue')],
      ]);
      const { items, skipped } = M.plan(before, after);
      expect(skipped).toBeNull();
      expect(items).toEqual([
        { id: 'A', kind: 'move', dx: -220, dy: 0 },
        { id: 'B', kind: 'shift', dx: 0, dy: 70 },
        { id: 'D', kind: 'enter', dx: 0, dy: 0 },
      ]);
    });

    it('the first drawing (no before) animates nothing, not even new cards', () => {
      expect(M.plan(new Map(), map([['A', box(0, 0, 'queue')]])).items).toEqual([]);
    });

    it('cards out of view, hidden (zero size) or seen twice are left out', () => {
      const before = map([
        ['A', null],
        ['B', box(0, 0, 'queue')],
        ['C', box(0, 0, 'queue')],
      ]);
      const after = map([
        ['A', box(0, 0, 'queue')],
        ['B', { x: 0, y: 50, w: 0, h: 0, col: 'queue' }],
        ['C', null],
      ]);
      expect(M.plan(before, after).items).toEqual([]);
    });

    it('more than the cap animates nothing at all', () => {
      const before = new Map<string, Box>();
      const after = new Map<string, Box>();
      for (let i = 0; i < M.MAX + 1; i++) {
        before.set(`T${i}`, box(0, i * 70, 'queue'));
        after.set(`T${i}`, box(220, i * 70, 'review'));
      }
      expect(M.plan(before, after)).toEqual({ items: [], skipped: 'cap' });
      after.delete('T0');
      expect(M.plan(before, after).items).toHaveLength(M.MAX);
      expect(M.plan(before, after, { max: 3 }).skipped).toBe('cap');
    });

    it('only transform and opacity are animated; a move lifts (scale) and lands on none', () => {
      const f = M.frames({ id: 'A', kind: 'move', dx: 10, dy: 20 });
      expect(f[0].transform).toBe('translate(10px, 20px) scale(1)');
      expect(f.some((k: { transform: string }) => /scale\(1\.02\)/.test(k.transform))).toBe(true);
      expect(f[f.length - 1].transform).toBe('none');
      for (const kind of ['move', 'shift', 'enter'])
        for (const k of M.frames({ id: 'A', kind, dx: 1, dy: 1 }))
          for (const p of Object.keys(k)) expect(['transform', 'opacity', 'offset']).toContain(p);
    });
  });

  describe('capture and play on the DOM', () => {
    function card(id: string, col: string, r: { left: number; top: number }) {
      const li = document.createElement('li');
      li.className = 'summary';
      li.dataset.id = id;
      li.dataset.col = col;
      li.getBoundingClientRect = () =>
        ({ left: r.left, top: r.top, right: r.left + 200, bottom: r.top + 60, width: 200, height: 60 }) as DOMRect;
      const animation = { id: '', onfinish: null as null | (() => void), oncancel: null, cancel: vi.fn() };
      (li as unknown as { animate: unknown }).animate = vi.fn(() => animation);
      (li as unknown as { getAnimations: unknown }).getAnimations = () => [];
      return { li, animation };
    }

    it('keys on data-id across a redraw: the moved card animates with the lift class, then lands', () => {
      const root = document.createElement('main');
      root.append(card('A', 'queue', { left: 0, top: 0 }).li, card('B', 'queue', { left: 0, top: 70 }).li);
      const before = M.capture(root, '.summary[data-id]');
      // The redraw makes new nodes (the card buffer keys on column and id).
      const a = card('A', 'review', { left: 440, top: 0 });
      const b = card('B', 'queue', { left: 0, top: 0 });
      root.replaceChildren(a.li, b.li);
      const result = M.play(root, before, { selector: '.summary[data-id]' });
      expect(result.items.map((i: { id: string; kind: string }) => `${i.id}:${i.kind}`)).toEqual(['A:move', 'B:shift']);
      expect(typeof result.ms).toBe('number');
      expect(a.li.animate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ duration: 380, fill: 'none' }));
      expect(b.li.animate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ duration: 250 }));
      expect(a.li.classList.contains('motion-flying')).toBe(true);
      a.animation.onfinish!();
      expect(a.li.classList.contains('motion-flying')).toBe(false);
      expect(a.li.classList.contains('motion-landed')).toBe(true);
    });

    it('over the cap nothing is animated', () => {
      const root = document.createElement('main');
      // 30 cards inside jsdom's 1024 x 768 viewport (three rows of ten), all moving one column to the right.
      const at = (i: number, shift: number) => ({ left: Math.floor(i / 10) * 220 + shift, top: (i % 10) * 70 });
      for (let i = 0; i < 30; i++) root.append(card(`T${i}`, 'queue', at(i, 0)).li);
      const before = M.capture(root, '.summary[data-id]');
      const after = [...Array(30)].map((_, i) => card(`T${i}`, 'built', at(i, 220)));
      root.replaceChildren(...after.map((c) => c.li));
      expect(M.play(root, before, { selector: '.summary[data-id]' }).skipped).toBe('cap');
      for (const c of after) expect(c.li.animate).not.toHaveBeenCalled();
    });
  });
});

describe('queueBoardMascotFigure', () => {
  // =============================================================
  // queueBoardMascotFigure.test.ts: speech bubbles only with the mascot figure (track hdr, owner 21.11).
  //
  // The Ravenseat logo is the default figure in the top's corner and it never talks: no bubble on events, none on a
  // click, and the zone is a plain picture (no button role, no label, no tab stop). The mascot (the switch "Show the
  // mascot instead of the logo" in the gear) still talks as before, and board.mascot (chatty, events, off) decides how
  // much. mascot.js reads the figure from the zone's data-talker, which board/start.js sets in drawLogo().
  // The test runs lib/queueMascot.js and mascot.js in jsdom with a minimal top, as the board loads them.
  // =============================================================
  beforeAll(() => resetBoardWindow());

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };

  /** A state with one open owner question more each time (`questions` of them), which gives the event new-question. */
  const state = (questions: number) => ({
    mascot: { mode: 'chatty', file: false },
    columns: { queue: [], batch: [], inProgress: [], review: [], built: [] },
    inbox: { question: Array.from({ length: questions }, (_, i) => ({ sp: `Q-${i}` })) },
  });

  type View = {
    newState: (d: unknown) => Promise<void>;
    figureChanged: () => void;
    mode: () => string;
  };

  function load(talker: 'raven' | 'mascot'): { view: View; bubble: HTMLElement; zone: HTMLElement } {
    document.body.innerHTML =
      '<header class="top"><div id="mascot" class="mascot"></div><p id="bubble" class="bubble" role="note" hidden></p></header>';
    const zone = document.getElementById('mascot')!;
    zone.dataset.talker = talker;
    const w = window as any;
    w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); // reduced motion: no fade
    w.setInterval = () => 0;
    w.fetch = async () => ({ ok: true, json: async () => ({ phrases: null }) });
    localStorage.clear();
    delete w.QueueMascotView;
    (0, eval)(clientSource('../lib/queueMascot.js'));
    (0, eval)(clientSource('mascot.js'));
    return { view: w.QueueMascotView as View, bubble: document.getElementById('bubble')!, zone };
  }

  describe('the logo (the default figure) never talks', () => {
    let t: ReturnType<typeof load>;
    beforeEach(() => {
      t = load('raven');
    });

    it('no bubble on an event, even in Chatty', async () => {
      await t.view.newState(state(0));
      await t.view.newState(state(1)); // a new owner question: the event new-question
      await flush();
      expect(t.view.mode()).toBe('chatty'); // the choice itself is kept for when the mascot is turned on
      expect(t.bubble.hidden).toBe(true);
    });

    it('no bubble on a click or a key, and the zone is a plain picture (no button role, label or tab stop)', async () => {
      await t.view.newState(state(0));
      t.zone.click();
      t.zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(t.bubble.hidden).toBe(true);
      expect(t.zone.getAttribute('role')).toBeNull();
      expect(t.zone.getAttribute('aria-label')).toBeNull();
      expect(t.zone.hasAttribute('tabindex')).toBe(false);
      expect(t.zone.classList.contains('clickable')).toBe(false);
    });
  });

  describe('the mascot figure still talks', () => {
    let t: ReturnType<typeof load>;
    beforeEach(() => {
      t = load('mascot');
    });

    it('a bubble on an event', async () => {
      await t.view.newState(state(0));
      await t.view.newState(state(1));
      await flush();
      expect(t.bubble.hidden).toBe(false);
      expect(t.bubble.textContent).not.toBe('');
    });

    it('a click gives a line, and the zone is a button with a label', async () => {
      await t.view.newState(state(0));
      expect(t.zone.getAttribute('role')).toBe('button');
      expect(t.zone.getAttribute('aria-label')).toBe('The mascot: say something');
      t.zone.click();
      expect(t.bubble.hidden).toBe(false);
    });

    it('switching to the logo closes the bubble at once and makes the zone a plain picture again', async () => {
      await t.view.newState(state(0));
      t.zone.click();
      expect(t.bubble.hidden).toBe(false);
      t.zone.dataset.talker = 'raven';
      t.view.figureChanged();
      expect(t.bubble.hidden).toBe(true);
      expect(t.zone.getAttribute('role')).toBeNull();
      t.zone.click();
      expect(t.bubble.hidden).toBe(true);
      // And back: the mascot is a button again.
      t.zone.dataset.talker = 'mascot';
      t.view.figureChanged();
      expect(t.zone.getAttribute('role')).toBe('button');
    });
  });
});

describe('queueBoardEvents', () => {
  // queueBoardEvents.test.ts: the board's event effects (queue-board/motion.js, BANIM-B): the state diff between two
  // polls, the cap, the unseen failed gates, the one-shot classes and the CSS that guards them.
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const M = require('../../../../plugin/scripts/orchestrator/queue-board/motion.js');

  type Card = { id: string; gate_red?: boolean; age?: string; cost?: number };
  const cols = (c: Record<string, Card[]>) => c;
  const kinds = (r: { items: { id: string; kind: string }[] }) => r.items.map((x) => `${x.id}:${x.kind}`).sort();

  describe('the snapshot keeps only the column and the gate colour', () => {
    it('one entry per id, the first column wins, metadata is dropped', () => {
      const s = M.snapshot(
        cols({ queue: [{ id: 'A', age: '3m', cost: 2 }], review: [{ id: 'B', gate_red: true }], built: [{ id: 'A' }] }),
      );
      expect(s.get('A')).toEqual({ col: 'queue', gateRed: false });
      expect(s.get('B')).toEqual({ col: 'review', gateRed: true });
      expect(s.size).toBe(2);
    });

    it('no columns give an empty map', () => {
      expect(M.snapshot(null).size).toBe(0);
      expect(M.snapshot({}).size).toBe(0);
    });
  });

  describe('the events between two polls', () => {
    const before = M.snapshot(
      cols({
        queue: [{ id: 'Q' }, { id: 'M' }],
        inProgress: [{ id: 'P' }, { id: 'G' }],
        review: [{ id: 'R' }, { id: 'F' }],
      }),
    );

    it('status change, merge, fix round and a red gate', () => {
      const after = M.snapshot(
        cols({
          queue: [{ id: 'M', age: '9m', cost: 7 }],
          inProgress: [{ id: 'Q' }, { id: 'F' }, { id: 'G', gate_red: true }],
          built: [{ id: 'P' }, { id: 'R' }],
        }),
      );
      expect(kinds(M.events(before, after))).toEqual(['F:fixround', 'G:failed', 'P:merged', 'Q:changed', 'R:merged']);
    });

    it('metadata-only changes, new cards and gone cards give nothing', () => {
      const after = M.snapshot(
        cols({
          queue: [{ id: 'Q', age: '1h' }, { id: 'M', cost: 99 }, { id: 'NEW' }],
          inProgress: [{ id: 'P' }, { id: 'G' }],
          review: [{ id: 'R' }],
        }),
      );
      expect(M.events(before, after)).toEqual({ items: [], skipped: null });
    });

    it('the first poll gives nothing', () => {
      const after = M.snapshot(cols({ built: [{ id: 'P', gate_red: true }] }));
      expect(M.events(null, after).items).toEqual([]);
      expect(M.events(new Map(), after).items).toEqual([]);
    });

    it('a red gate wins over a column change on the same card, and a gate that was red already gives nothing', () => {
      const b = M.snapshot(cols({ review: [{ id: 'X' }, { id: 'Y', gate_red: true }] }));
      const a = M.snapshot(cols({ inProgress: [{ id: 'X', gate_red: true }], review: [{ id: 'Y', gate_red: true }] }));
      expect(kinds(M.events(b, a))).toEqual(['X:failed']);
    });

    it('Built from another column than Review or In progress is a status change, not a merge', () => {
      const b = M.snapshot(cols({ blocked: [{ id: 'X' }] }));
      const a = M.snapshot(cols({ built: [{ id: 'X' }] }));
      expect(kinds(M.events(b, a))).toEqual(['X:changed']);
    });

    it('over the cap the status events are dropped, a red gate is kept', () => {
      const ids = [...Array(30)].map((_, i) => `T${i}`);
      const b = M.snapshot(cols({ queue: [...ids.map((id) => ({ id })), { id: 'G' }] }));
      const a = M.snapshot(cols({ inProgress: ids.map((id) => ({ id })), queue: [{ id: 'G', gate_red: true }] }));
      const r = M.events(b, a);
      expect(r.skipped).toBe('cap');
      expect(kinds(r)).toEqual(['G:failed']);
      expect(M.events(b, a, { max: 40 }).items).toHaveLength(31);
    });
  });

  describe('waiting on you and unseen failed gates', () => {
    it('only a rise pulses, not the first poll or a fall', () => {
      expect(M.waitingRose(2, 3)).toBe(true);
      expect(M.waitingRose(3, 3)).toBe(false);
      expect(M.waitingRose(3, 1)).toBe(false);
      expect(M.waitingRose(null, 5)).toBe(false);
    });

    it('a failure stays unseen until the gate is green again or the card is gone', () => {
      const b = M.snapshot(cols({ review: [{ id: 'A' }, { id: 'B' }] }));
      const a = M.snapshot(cols({ review: [{ id: 'A', gate_red: true }, { id: 'B', gate_red: true }] }));
      let unseen = M.unseenFailed(new Set(), M.events(b, a), a);
      expect([...unseen].sort()).toEqual(['A', 'B']);
      // Next poll: A is green again, B is still red (no new event), C is gone.
      const a2 = M.snapshot(cols({ review: [{ id: 'A' }, { id: 'B', gate_red: true }] }));
      unseen = M.unseenFailed(new Set([...unseen, 'C']), M.events(a, a2), a2);
      expect([...unseen]).toEqual(['B']);
    });
  });

  describe('the one-shot classes', () => {
    afterEach(() => vi.useRealTimers());

    function li(id: string) {
      const e = document.createElement('li');
      e.className = 'summary';
      e.dataset.id = id;
      return e;
    }

    it('each kind puts its class on every node of that id and takes it off again', () => {
      vi.useFakeTimers();
      const root = document.createElement('main');
      const a1 = li('A');
      const a2 = li('A');
      const b = li('B');
      root.append(a1, a2, b);
      expect(M.markAll(root, '.summary[data-id]', [{ id: 'A', kind: 'merged' }])).toBe(2);
      expect(a1.classList.contains('motion-merged')).toBe(true);
      expect(a2.classList.contains('motion-merged')).toBe(true);
      expect(b.className).toBe('summary');
      vi.advanceTimersByTime(M.EVENT_MS.merged);
      expect(a1.classList.contains('motion-merged')).toBe(false);
    });

    it('a new event replaces the running one, and an unknown kind does nothing', () => {
      vi.useFakeTimers();
      const e = li('A');
      M.mark(e, 'changed');
      M.mark(e, 'failed');
      expect(e.classList.contains('motion-changed')).toBe(false);
      expect(e.classList.contains('motion-failed-flash')).toBe(true);
      M.mark(e, 'confetti');
      expect(e.classList.contains('motion-failed-flash')).toBe(true);
      vi.advanceTimersByTime(M.EVENT_MS.failed);
      expect(e.className).toBe('summary');
    });

    it('the failed edge is on exactly the unseen ids', () => {
      const root = document.createElement('main');
      const a = li('A');
      const b = li('B');
      b.classList.add(M.FAILED_EDGE);
      root.append(a, b);
      M.edges(root, '.summary[data-id]', new Set(['A']));
      expect(a.classList.contains('motion-failed')).toBe(true);
      expect(b.classList.contains('motion-failed')).toBe(false);
    });

    it('no effect lasts longer than its run: the longest is under 1.5 s', () => {
      for (const ms of Object.values(M.EVENT_MS) as number[]) expect(ms).toBeLessThan(1500);
    });
  });

  describe('board.css: tokens only, never a loop, off with the switch', () => {
    const css = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board.css'), 'utf8');
    const start = css.indexOf('/* Event effects (queue-board/motion.js, BANIM-B)');
    const block = css.slice(start, css.indexOf('@media (forced-colors: active)', start));

    it('the block exists and every class from motion.js has a rule', () => {
      expect(start).toBeGreaterThan(-1);
      for (const cls of Object.values(M.EVENT_CLASS) as string[]) expect(block).toContain(`.${cls}`);
      expect(block).toContain(`.${M.FAILED_EDGE}::after`);
    });

    it('colours come from the tokens only', () => {
      const without = block.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(without).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
      for (const token of ['tone-info', 'tone-warn', 'tone-danger', 'on-tone-ok', 'error', 'primary-container'])
        expect(without).toContain(`var(--color-${token})`);
    });

    it('every animation runs once, the waiting pulse twice, never infinite', () => {
      const without = block.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(without).not.toMatch(/infinite/);
      for (const m of without.matchAll(/animation:\s*([^;]+);/g)) {
        if (m[1].trim() === 'none') continue;
        for (const part of m[1].split(',')) expect(part.trim()).toMatch(/ [12]$/);
      }
    });

    it('data-motion off stops the washes, rings and pulse', () => {
      expect(block).toMatch(/html\[data-motion='off'\] \.summary:is\([^)]*motion-merged[^)]*\),\s*html\[data-motion='off'\] #inbox\.motion-waiting \{\s*animation: none;/);
    });

    it('M1: the failed edge is state, not motion: no motion setting hides it, and forced colors outline it always', () => {
      const without = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(without).not.toMatch(/data-motion[^{]*motion-failed(?!-flash)/);
      // The block's forced-colors part is the last one in the file.
      const fc = without.slice(without.lastIndexOf('@media (forced-colors: active)'));
      expect(fc).toContain('.summary.motion-failed::after');
      expect(fc).toMatch(/\n\s*\.summary\.motion-failed \{\s*outline: 2px solid Highlight;/);
    });

    it('L3: on a Blocked card (its own 3 px left stripe) the edge runs along the top', () => {
      expect(css).toMatch(/\.summary\.stuck\.motion-failed::after \{\s*inset: 0 0 auto;\s*width: auto;\s*height: 3px;/);
    });
  });

  describe('M2: a reload keeps the edges', () => {
    it('the first poll seeds the unseen set from gate_red; later polls do not re-add a seen card', () => {
      const first = M.snapshot(cols({ review: [{ id: 'A', gate_red: true }, { id: 'B' }], built: [{ id: 'C', gate_red: true }] }));
      const unseen = M.unseenFailed(new Set(), null, first, true);
      expect([...unseen].sort()).toEqual(['A', 'C']);
      // The owner opened A (the board deletes it); the next poll, with A still red and nothing new, keeps it seen.
      unseen.delete('A');
      expect([...M.unseenFailed(unseen, M.events(first, first), first, false)]).toEqual(['C']);
    });
  });

  describe('L2: a screen reader hears the edge', () => {
    it('the card button gets hidden text while the edge is on, and loses it when seen', () => {
      const root = document.createElement('main');
      const card = document.createElement('li');
      card.className = 'summary';
      card.dataset.id = 'A';
      const button = document.createElement('button');
      button.className = 'summary-button';
      button.textContent = 'Title';
      card.append(button);
      root.append(card);
      M.edges(root, '.summary[data-id]', new Set(['A']));
      M.edges(root, '.summary[data-id]', new Set(['A']));
      expect(button.textContent).toBe(`Title${M.FAILED_NOTE}`);
      expect(button.querySelector('.hidden-for-eye')).not.toBeNull();
      M.edges(root, '.summary[data-id]', new Set());
      expect(button.textContent).toBe('Title');
      expect(card.classList.contains('motion-failed')).toBe(false);
    });
  });
});

describe('queueBoardStale', () => {
  // =============================================================
  // queueBoardStale.test.ts: stale and error states (board step B29, UX review S-stale).
  //
  // What the tests prove:
  //   1. One banner under the top says in plain words what is wrong, what to do (a command with Copy, "Try again") and the
  //      time of the last successful update. Danger tone when something is broken (no server, an unreadable queue file, a
  //      server error), warn tone for data that is just old. The key case uses the key banner, never a second banner.
  //   2. The cards are dimmed while the data is stale (surface and text color, 4.5:1 from the palette), and writes are
  //      paused with the reason: a write call, a drag and a keyboard lift are refused with a toast, and nothing is posted.
  //   3. The relative times on the cards stop at the last update while stale, and count on again when it comes back.
  //   4. Error text is plain: never "Failed to fetch", "HTTP 503", the server's error code, or the key.
  //   5. Coming back hides the banner and draws the board again without a reload; going stale and coming back are said
  //      once each in a polite live region, and a retry that fails again is silent.
  // The rules (staleView, staleAnnouncement, plainError) are tested directly from a11y.js; the behaviour runs the whole
  // board in jsdom with a fetch the test controls. CSS rules are read from board.css (render tests do not work in jsdom).
  // =============================================================
  beforeAll(() => resetBoardWindow());

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown, option?: unknown) => any; PALETTE: any };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as any;

  const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const css = strip(readFileSync(join(CLIENT, 'board.css'), 'utf8'));
  const html = readFileSync(join(CLIENT, 'index.html'), 'utf8');
  const ROOT = join(__dirname, '..', '..', '..', '..');
  const KEY = 'secretTestKey';

  // ---- The pure rules ---------------------------------------------------------------------------------------------------

  describe('the rules in a11y.js', () => {
    const at = new Date(2026, 10, 18, 18, 54, 30).getTime();

    it('live data has no stale view', () => {
      expect(U.staleView({ keyInvalid: false, error: null, fetched: at, now: at + 30_000 })).toBeNull();
      expect(U.staleView({ keyInvalid: false, error: null, fetched: null, now: at })).toBeNull();
    });

    it('no server: danger, the time it lost contact, the start command and Try again', () => {
      const v = U.staleView({ keyInvalid: false, error: 'offline', fetched: at, now: at + 5_000 });
      expect(v).toMatchObject({ kind: 'offline', tone: 'danger', command: 'ravenseat board', retry: true });
      expect(v.title).toBe('The board lost contact with its server at 18:54.');
      expect(v.text).toContain('Showing the state from 18:54');
      expect(v.text).toContain('times on the cards are as of then');
      expect(v.text).toContain('Changes are paused');
    });

    it('no server and nothing read yet: no time is made up', () => {
      const v = U.staleView({ keyInvalid: false, error: 'offline', fetched: null, now: at });
      expect(v.title).toBe('The board cannot reach its server.');
      expect(v.text).not.toMatch(/\d\d:\d\d/);
    });

    it('an unreadable queue file, a server error and a changed key are danger; old data is warn', () => {
      expect(U.staleView({ error: 'queue', fetched: at, now: at })).toMatchObject({ kind: 'queue', tone: 'danger', command: null });
      expect(U.staleView({ error: 'server', fetched: at, now: at })).toMatchObject({ kind: 'server', tone: 'danger' });
      expect(U.staleView({ keyInvalid: true, error: 'key', fetched: at, now: at })).toMatchObject({
        kind: 'key',
        command: 'ravenseat board open',
        retry: false,
      });
      const old = U.staleView({ error: null, fetched: at, now: at + 61_000 });
      expect(old).toMatchObject({ kind: 'old', tone: 'warn', retry: true });
      expect(old.title).toBe('The board has not been updated since 18:54.');
    });

    it('errorKind: no answer, 401, 503 and the rest', () => {
      expect(U.errorKind(0)).toBe('offline');
      expect(U.errorKind(undefined)).toBe('offline');
      expect(U.errorKind(401)).toBe('key');
      expect(U.errorKind(503)).toBe('queue');
      expect(U.errorKind(500)).toBe('server');
    });

    it('plainError is a plain sentence: no code, no "HTTP", no "Failed to fetch"', () => {
      for (const status of [0, 401, 403, 404, 500, 502, 503]) {
        const text = U.plainError(status);
        expect(text).toMatch(/^[A-Z].*\.$/);
        expect(text).not.toMatch(/HTTP|\d{3}|Failed to fetch|Error:/);
      }
    });

    it('the announcement: going stale, another kind and coming back once each; the same kind is silent', () => {
      const offline = U.staleView({ error: 'offline', fetched: at, now: at });
      const queue = U.staleView({ error: 'queue', fetched: at, now: at });
      expect(U.staleAnnouncement(null, offline)).toBe(
        'The board lost contact with its server at 18:54. Showing the last state; changes are paused.',
      );
      expect(U.staleAnnouncement(offline, { ...offline })).toBeNull();
      expect(U.staleAnnouncement(offline, queue)).toContain('cannot read the queue file');
      expect(U.staleAnnouncement(queue, null)).toBe('The board is back in contact and up to date.');
      expect(U.staleAnnouncement(null, null)).toBeNull();
    });
  });

  // ---- CSS and markup ---------------------------------------------------------------------------------------------------

  function ruleFor(selector: string): string {
    const out: string[] = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(css)))
      if (
        m[1]
          .split(',')
          .map((s) => s.trim())
          .includes(selector)
      )
        out.push(m[2]);
    return out.join(';');
  }

  describe('the look: tones by meaning, dimmed cards that stay readable', () => {
    it('the banner uses the danger and warn tones (tokens, no hex)', () => {
      expect(ruleFor('.stale-banner.stale-danger')).toContain('var(--color-tone-danger)');
      expect(ruleFor('.stale-banner.stale-danger')).toContain('var(--color-on-tone-danger)');
      expect(ruleFor('.stale-banner.stale-warn')).toContain('var(--color-tone-warn)');
      expect(ruleFor('.stale-banner.stale-warn')).toContain('var(--color-on-tone-warn)');
      const b29 = css.slice(css.indexOf('.stale-banner {'), css.indexOf('body.stale .summary.stuck::before'));
      expect(b29).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });

    it('dimmed cards use the surface and text color (not opacity) and keep 4.5:1 in both modes', () => {
      const r = ruleFor('body.stale .summary');
      expect(r).toContain('background: var(--color-surface-container-high)');
      expect(r).toContain('color: var(--color-on-surface-variant)');
      expect(r).toContain('border-style: dashed');
      expect(r).not.toContain('opacity');
      for (const mode of ['light', 'dark']) {
        const p = T.PALETTE[mode];
        expect(U.contrast(p['on-surface-variant'], p['surface-container-high'])).toBeGreaterThanOrEqual(4.5);
        expect(U.contrast(p['on-surface'], p['surface-container-high'])).toBeGreaterThanOrEqual(4.5);
        expect(U.contrast(p['on-tone-danger'], p['tone-danger'])).toBeGreaterThanOrEqual(4.5);
        expect(U.contrast(p['on-tone-warn'], p['tone-warn'])).toBeGreaterThanOrEqual(4.5);
      }
    });

    it('one banner element, not a live region itself; the transitions go to one polite region', () => {
      expect(html.match(/id="stale-banner"/g)?.length).toBe(1);
      expect(html).toMatch(/<div id="stale-banner" class="stale-banner" hidden><\/div>/);
      expect(html).toMatch(/<p id="stale-live" class="hidden-for-eye" role="status" aria-live="polite"><\/p>/);
    });
  });

  // ---- The board in jsdom -----------------------------------------------------------------------------------------------

  const DAY_AGO = new Date(Date.now() - 86_400_000).toISOString();
  const START = Date.UTC(2026, 10, 18, 17, 0, 0);
  function makeQueue() {
    const task = (id: string, extra: object = {}) => ({
      id,
      title: `Task ${id}`,
      domain: 'ui',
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
      added_at: DAY_AGO,
      ...extra,
    });
    return {
      created: DAY_AGO,
      limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
      tasks: [
        task('EX-1'),
        task('EX-2'),
        task('EX-3', { status: 'picked', picked_by: 'Vegard', picked_at: new Date(START).toISOString() }),
      ],
      projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
      areas: {},
      question: [],
      resolutions: [],
      changelog: [],
    };
  }
  function makeState(version: string) {
    const data = { ...T.board(makeQueue()), gitError: null, logo: false, checksPanel: true };
    data.projects = data.projects.map((p: any) => (p.pid === 'ex' ? { ...p, movable: true } : p));
    return { version, data };
  }
  const state = makeState('v1');
  let mode: 'ok' | 'offline' | 'queue' | 'key' = 'ok';
  const posts: { url: string; body: any }[] = [];
  const logged: string[] = [];

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  /** A poll, as when the tab gets focus. */
  async function poll() {
    window.dispatchEvent(new (window as any).Event('focus'));
    await flush();
  }
  const ageText = () => (document.querySelector('[data-start]') as HTMLElement | null)?.textContent;
  const now = (ms: number) => vi.setSystemTime(new Date(ms));

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    now(START + 30 * 60_000); // EX-3 was picked 30 min ago
    const w = window as any;
    mountBoard({
      skip: ['key', 'matchMedia'],
      before() {
        sessionStorage.setItem('queue-board-key', KEY);
        w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
        for (const k of ['log', 'warn', 'error', 'info'] as const)
          vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')));
        w.fetch = async (filePath: string, init?: any) => {
          if (init?.method === 'POST') posts.push({ url: filePath, body: JSON.parse(init.body ?? '{}') });
          if (mode === 'offline') throw new TypeError('Failed to fetch');
          if (mode === 'queue' && filePath.startsWith('/api/state'))
            return { ok: false, status: 503, json: async () => ({ ok: false, message: 'Could not read the queue (ENOENT).' }) };
          if (mode === 'key') return { ok: false, status: 401, json: async () => ({ ok: false, message: 'The key is missing or old.' }) };
          return {
            ok: true,
            status: 200,
            json: async () => {
              if (filePath.startsWith('/api/state'))
                return filePath.includes(`version=${state.version}`) ? { version: state.version, unchanged: true } : state;
              if (filePath.startsWith('/api/checks')) return { report: { found: { kinds: [], ci: [] }, suggestions: [], categories: [] } };
              if (filePath.startsWith('/api/settings')) return { error: 'not in this test' };
              if (filePath.startsWith('/api/task')) return { ok: true, mission: { text: '', path: null }, branch: null };
              return { ok: true };
            },
          };
        };
      },
    });
    await flush();
    $('show-lanes').click();
    await flush();
  }, 60_000);

  afterAll(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Nothing secret and nothing raw anywhere a person or a log can read it. */
  function expectClean() {
    const text = document.body.innerHTML + '\n' + logged.join('\n');
    expect(text).not.toContain(KEY);
    expect(document.body.textContent).not.toMatch(/Failed to fetch|HTTP \d|ENOENT|TypeError/);
  }

  describe('the board going stale and coming back', () => {
    it('live: no banner, no dimming, the age counts', () => {
      expect($('stale-banner').hidden).toBe(true);
      expect(document.body.classList.contains('stale')).toBe(false);
      expect(ageText()).toBe('30 min');
      expect($('status').getAttribute('aria-live')).toBe('polite');
    });

    it('1, 4, 5: the server stops: one danger banner in plain words with the time, said once', async () => {
      now(START + 31 * 60_000);
      mode = 'offline';
      await poll();
      const banner = $('stale-banner');
      expect(banner.hidden).toBe(false);
      expect(banner.classList.contains('stale-danger')).toBe(true);
      expect(document.querySelectorAll('.stale-banner').length).toBe(1);
      const lastOk = new Date(START + 30 * 60_000);
      const hhmm = `${String(lastOk.getHours()).padStart(2, '0')}:${String(lastOk.getMinutes()).padStart(2, '0')}`;
      expect(banner.querySelector('.stale-banner-title')?.textContent).toBe(`The board lost contact with its server at ${hhmm}.`);
      expect(banner.querySelector('code')?.textContent).toBe('ravenseat board');
      expect(banner.querySelector('.stale-retry')?.textContent).toBe('Try again');
      expect($('key-banner').hidden).toBe(true);
      expect($('stale-live').textContent).toContain('lost contact');
      // The status line is quiet meanwhile and says only how old the data is.
      expect($('status').getAttribute('aria-live')).toBe('off');
      expect($('status').textContent).toBe(`Not updated since ${hhmm}`);
      expectClean();
    });

    it('5: a retry that fails again is silent and keeps the same banner', async () => {
      const title = $('stale-banner').querySelector('.stale-banner-title');
      $('stale-live').textContent = '';
      now(START + 32 * 60_000);
      await poll();
      ($('stale-banner').querySelector('.stale-retry') as HTMLButtonElement).click();
      await flush();
      expect($('stale-live').textContent).toBe('');
      expect($('stale-banner').querySelector('.stale-banner-title')).toBe(title);
      expect($('stale-banner').querySelector('.stale-retry')?.textContent).toBe('Try again');
    });

    it('2: the cards are dimmed (body.stale)', () => {
      expect(document.body.classList.contains('stale')).toBe(true);
    });

    it('3: the age stops at the last update, also when the board is drawn again', async () => {
      now(START + 45 * 60_000);
      expect(ageText()).toBe('30 min');
      $('show-flat').click();
      await flush();
      expect(ageText()).toBe('30 min');
    });

    it('2: a write is refused with the reason, and nothing is posted', async () => {
      const before = posts.length;
      // A drag start from old data is cancelled.
      const card = document.querySelector('.summary[draggable="true"]') as HTMLElement;
      expect(card).not.toBeNull();
      const drag = new (window as any).Event('dragstart', { bubbles: true, cancelable: true });
      drag.dataTransfer = { setData() {}, effectAllowed: '' };
      card.dispatchEvent(drag);
      expect(drag.defaultPrevented).toBe(true);
      expect(card.classList.contains('drags')).toBe(false);
      expect($('message').textContent).toBe(U.STALE_BLOCKED);
      $('message').textContent = '';
      // A keyboard lift (Space on the card's title button) is refused the same way.
      const title = card.querySelector('.summary-button') as HTMLElement;
      title.dispatchEvent(new (window as any).KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
      expect(card.classList.contains('boosted')).toBe(false);
      expect($('message').textContent).toBe(U.STALE_BLOCKED);
      // A write call (Pause in the lane header) does not reach the server.
      $('show-lanes').click();
      await flush();
      const pause = document.querySelector('[data-focus^="pause:"]') as HTMLButtonElement | null;
      expect(pause).not.toBeNull();
      pause!.click();
      await flush();
      expect(posts.length).toBe(before);
      expect($('message').textContent).toContain('Changes are paused');
      expectClean();
    });

    it('5: the server is back: the banner goes, the board is live and drawn again, said once', async () => {
      mode = 'ok';
      $('stale-live').textContent = '';
      // The refusal toast is up from the write that was tried; it is no longer true once the board is back.
      ($('message') as HTMLElement).textContent = U.STALE_BLOCKED;
      $('message').hidden = false;
      await poll();
      expect($('message').hidden).toBe(true);
      expect($('stale-banner').hidden).toBe(true);
      expect(document.body.classList.contains('stale')).toBe(false);
      expect($('stale-live').textContent).toBe('The board is back in contact and up to date.');
      expect($('status').getAttribute('aria-live')).toBe('polite');
      expect($('status').textContent).toMatch(/^Updated at /);
      expect(ageText()).toBe('45 min');
      // A further good poll says nothing more.
      $('stale-live').textContent = '';
      await poll();
      expect($('stale-live').textContent).toBe('');
    });

    it('1, 4: an unreadable queue file: its own plain banner, never the server code', async () => {
      mode = 'queue';
      await poll();
      const banner = $('stale-banner');
      expect(banner.hidden).toBe(false);
      expect(banner.querySelector('.stale-banner-title')?.textContent).toBe('The board cannot read the queue file.');
      expect(banner.querySelector('code')).toBeNull();
      expectClean();
      mode = 'ok';
      await poll();
      expect(banner.hidden).toBe(true);
    });

    it('1: a changed key uses the key banner with the time, not a second banner; the link brings it back', async () => {
      mode = 'key';
      $('stale-live').textContent = '';
      await poll();
      expect($('key-banner').hidden).toBe(false);
      expect($('stale-banner').hidden).toBe(true);
      expect(document.body.classList.contains('stale')).toBe(true);
      expect($('key-banner-time').hidden).toBe(false);
      expect($('key-banner-time').textContent).toContain('Showing the state from');
      // The key banner is an alert of its own: the live region does not say it again.
      expect($('stale-live').textContent).toBe('');
      expectClean();
      mode = 'ok';
      ($('key-link') as HTMLInputElement).value = 'http://127.0.0.1:1/#key=freshKey1';
      $('key-form').dispatchEvent(new (window as any).Event('submit', { cancelable: true }));
      await flush();
      expect($('key-banner').hidden).toBe(true);
      expect($('key-banner-time').hidden).toBe(true);
      expect(document.body.classList.contains('stale')).toBe(false);
      expect($('stale-live').textContent).toBe('The board is back in contact and up to date.');
      expect(document.body.innerHTML).not.toContain('freshKey1');
    });
  });

  describe('the docs', () => {
    it('board.md and the CHANGELOG describe the stale state', () => {
      const doc = readFileSync(join(ROOT, 'plugin', 'docs', 'board.md'), 'utf8');
      expect(doc).toMatch(/lost contact/);
      expect(doc).toMatch(/Changes are paused/);
      const log = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
      // The entry that describes it, wherever it is now: "## Unreleased" is empty right after a release, so reading only
      // that section failed on the release commit itself.
      const entry = log.split('\n- **').find((e) => /stale/i.test(e) && /lost contact|Changes are paused/i.test(e)) ?? '';
      expect(entry).toMatch(/stale/i);
      expect(entry).not.toMatch(/\u2014/);
    });
  });
});

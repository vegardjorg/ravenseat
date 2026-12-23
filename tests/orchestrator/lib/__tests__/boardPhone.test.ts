// @vitest-environment jsdom
// BOARD-PHONE-1: the board never slides sideways or gets covered on a phone (390 px) or in half a window (768 px).
// jsdom has no layout, so the widths are held as CSS rules here (the measured widths are in the task's report); the
// selection bar, the chain line and "Next up" run in the real board client with a small synthetic queue.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLIENT, mountBoard, resetBoardWindow } from './boardClient';

const require = createRequire(import.meta.url);

// ---- A small CSS reader: rules at the top level and inside @media (one level), without comments ----
type Rule = { media: string; selectors: string[]; decl: Record<string, string> };

function readRules(text: string): Rule[] {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  const read = (from: number, to: number, media: string) => {
    let i = from;
    while (i < to) {
      const open = css.indexOf('{', i);
      if (open < 0 || open >= to) return;
      let depth = 0;
      let end = open;
      for (; end < to; end++) {
        if (css[end] === '{') depth++;
        else if (css[end] === '}' && --depth === 0) break;
      }
      const head = css.slice(i, open).trim();
      if (head.startsWith('@media')) read(open + 1, end, head);
      else if (!head.startsWith('@')) {
        const decl: Record<string, string> = {};
        for (const d of css.slice(open + 1, end).split(';')) {
          const colon = d.indexOf(':');
          if (colon > 0) decl[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
        }
        rules.push({ media, selectors: head.split(',').map((s) => s.trim()), decl });
      }
      i = end + 1;
    }
  };
  read(0, css.length, '');
  return rules;
}

const PHONE = '@media (max-width: 720px)';
const HALF = '@media (max-width: 1199px)';
const rules = readRules(fs.readFileSync(path.join(CLIENT, 'board.css'), 'utf8'));
/** Every declaration of the selector under that media query, later rules over earlier ones. */
const css = (selector: string, media = '') =>
  Object.assign({}, ...rules.filter((r) => r.media === media && r.selectors.includes(selector)).map((r) => r.decl)) as Record<
    string,
    string
  >;

describe('the page is never wider than the screen (board.css)', () => {
  it('the rules that let Statistics widen the page are gone', () => {
    expect(css('.stat-attention-label').position).toBe('relative');
    expect(css('.graphs > *')['min-width']).toBe('0');
  });

  it('the rules that let a chosen chain widen the page are gone', () => {
    const line = css('.chain-line');
    expect(line.flex).toBe('0 1 auto');
    expect(line['white-space']).toBeUndefined();
    expect(line['flex-wrap']).toBe('wrap');
    expect(line['min-width']).toBe('0');
    expect(css('.stripe-row')['flex-wrap']).toBe('wrap');
    expect(css('.stripe-row').height).toBeUndefined();
    // Below 1200 px the chain gets a full row of its own.
    expect(css('.status-line:has(.chain-line) > .stripe', HALF).flex).toBe('1 1 100%');
    expect(css('.chain-line', HALF)['flex-basis']).toBe('100%');
  });

  it('a very long id or command wraps, the page does not widen', () => {
    expect(css('.chain-line')['overflow-wrap']).toBe('anywhere');
    expect(css('.summary-button')['overflow-wrap']).toBe('anywhere');
    expect(css('.graph-sweep-list li')['overflow-wrap']).toBe('anywhere');
    expect(css('.next-id')['text-overflow']).toBe('ellipsis');
  });

  it('from 721 to 1199 px the view tabs show whole and the tools move to a row of their own', () => {
    expect(css('.top', HALF)['grid-template-rows']).toBe('40px auto');
    expect(css('.top-row2', HALF)['flex-wrap']).toBe('wrap');
    expect(css('.top-row2 .toggles', HALF)['overflow-x']).toBeUndefined();
    expect(css('.top-row2 .toggles', HALF)['flex-wrap']).toBe('wrap');
  });

  it('on a phone the queue lock warning and the summary line in Dependencies wrap', () => {
    for (const s of ['.graph-sweep-text', '.graph-lead']) {
      expect(css(s, PHONE)['white-space'], s).toBe('normal');
      expect(css(s, PHONE)['overflow-wrap'], s).toBe('anywhere');
    }
  });

  it('on a phone the count on a tab stays inside the scrolling row', () => {
    expect(css('.room-option .toggles-button.has-marker[data-count]::after', PHONE)['margin-top']).toBe('0');
  });

  it('the folds in the task panel have a chevron that turns when they open', () => {
    const closed = css('.panel-details > summary::before');
    expect(closed['border-right']).toBe('2px solid currentColor');
    expect(css('.panel-details[open] > summary::before').transform).not.toBe(closed.transform);
  });

  it('the space under the board and the messages follow the height of the selection bar', () => {
    expect(css('body.with-option-line .board')['padding-bottom']).toContain('var(--option-line-height)');
    expect(css('body.with-option-line .toaster').bottom).toContain('var(--option-line-height)');
  });
});

describe('the board on a phone (jsdom)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const B = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as { board: (queue: unknown) => any };
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const iso = new Date(Date.now() - 86_400_000).toISOString();
  const LONG = 'EX-A-VERY-LONG-TASK-ID-THAT-GOES-ON-AND-ON-FOR-MORE-THAN-A-PHONE-1';
  const task = (id: string, over: Record<string, unknown> = {}) => ({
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
    ...over,
  });
  const queue = {
    created: iso,
    limits: { maxConcurrent: 1, maxDPlus: 2, maxPerDomain: 5, maxDb: 2 },
    tasks: [
      task('EX-0', { status: 'running', started: iso }),
      task('EX-1'),
      task(LONG, { depends_on: ['EX-1'] }),
      task('EX-3', { depends_on: [LONG] }),
      task('EX-4'),
      task('EX-5'),
    ],
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    areas: {},
    question: [],
    resolutions: [],
    changelog: [],
  };
  const data = B.board(queue);
  const state = { version: 'v1', data: { ...data, gitError: null, logo: false, features: KK.features(KK.STANDARD) } };
  let width = 390;
  const w = window as any;
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  };
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const click = async (e: Element | null) => {
    (e as HTMLElement).click();
    await flush();
  };
  const view = (name: string) => click($(`show-${name}`));
  const mark = async (id: string, on = true) => {
    const box = document.querySelector(`.summary[data-id="${id}"] .mark-box input`) as HTMLInputElement;
    box.checked = on;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
  };
  const resize = async (to: number) => {
    width = to;
    window.dispatchEvent(new Event('resize'));
    await flush();
  };
  const escape = async (from: Element = document.body) => {
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
  };
  const bar = () => $('optionLine');
  const inBar = (action: string) => bar().querySelector<HTMLElement>(`[data-action="${action}"]`);
  const actionsInBar = () => [...bar().querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action).sort();
  const noBar = () => {
    expect(bar().hidden).toBe(true);
    expect(bar().childElementCount).toBe(0);
    expect(document.body.classList.contains('with-option-line')).toBe(false);
    expect(document.body.style.getPropertyValue('--option-line-height')).toBe('');
  };

  beforeAll(async () => {
    resetBoardWindow();
    mountBoard({
      scripts: ['a11y.js', '../lib/queueGraph.js', 'graph.js', 'plan.js', 'performance.js', '../lib/queueDecisions.js', 'board/'],
      before() {
        w.matchMedia = (query: string) => ({
          get matches() {
            const max = /max-width: (\d+)px/.exec(query);
            return !!max && width <= Number(max[1]);
          },
          addEventListener() {},
          removeEventListener() {},
        });
        w.fetch = async (filePath: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            filePath.startsWith('/api/state')
              ? filePath.includes('version=v1')
                ? { version: 'v1', unchanged: true }
                : state
              : { ok: false, message: 'not in this test' },
        });
      },
    });
    await flush();
  }, 60_000);

  it('nothing selected: no bar and no extra space', () => {
    expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    noBar();
  });

  it('the selection bar shows only in views with tick boxes; a view change keeps the selection and the bar comes back', async () => {
    await mark('EX-1');
    expect(bar().hidden).toBe(false);
    expect(document.body.style.getPropertyValue('--option-line-height')).toMatch(/^\d+px$/);
    for (const name of ['graph', 'plan', 'statistics', 'decisions']) {
      await view(name);
      noBar();
    }
    // Esc in a view that does not show the selection leaves it alone.
    await view('graph');
    await escape();
    await view('lanes');
    expect(bar().hidden).toBe(false);
    await view('flat');
    expect(bar().hidden).toBe(false);
    expect(document.querySelector<HTMLInputElement>('.summary[data-id="EX-1"] .mark-box input')!.checked).toBe(true);
  });

  it('on a phone the bar is one row, and every action of the wide bar can still be reached', async () => {
    const row = [...bar().querySelectorAll<HTMLElement>('.option-buttons > button')];
    expect(row.map((b) => b.dataset.action)).toEqual(['project', 'park', 'more', 'clear']);
    expect(row.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Move to project',
      'Put on hold',
      'More',
      'Clear selection',
    ]);
    const phone = actionsInBar().filter((a) => a !== 'more');
    await resize(1440);
    expect(inBar('more')).toBeNull();
    expect(phone).toEqual(actionsInBar());
    expect(phone).toContain('batch-in');
    await resize(390);
  });

  it('More opens above the bar, stays open over a redraw, and Esc closes it but keeps the selection', async () => {
    const box = () => bar().querySelector<HTMLElement>('.option-more')!;
    expect(box().hidden).toBe(true);
    inBar('more')!.focus();
    await click(inBar('more'));
    expect(inBar('more')!.getAttribute('aria-expanded')).toBe('true');
    expect(box().hidden).toBe(false);
    await resize(389);
    expect(box().hidden).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.action).toBe('more');
    await escape(inBar('more')!);
    expect(box().hidden).toBe(true);
    expect(bar().hidden).toBe(false);
  });

  it('an action under More opens its dialog and closes More; a press outside closes it too', async () => {
    await click(inBar('more'));
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(bar().querySelector<HTMLElement>('.option-more')!.hidden).toBe(true);
    await click(inBar('more'));
    await click(inBar('label'));
    expect(document.getElementById('bulk-label')).not.toBeNull();
    expect(bar().querySelector<HTMLElement>('.option-more')!.hidden).toBe(true);
    await escape($('bulk-label'));
  });

  it('Clear selection empties the selection and takes the bar and its space away', async () => {
    await click(inBar('clear'));
    noBar();
    expect(document.querySelector('.summary.marked')).toBeNull();
  });

  it('a chosen chain says the id and the counts in short, with a Clear button', async () => {
    // Pressing a card opens its panel and chooses its chain.
    await click(document.querySelector(`.summary[data-id="${LONG}"] .summary-button`));
    const line = document.querySelector('.chain-line')!;
    expect(line.querySelector('.stripe-name')!.textContent).toBe(`Chain of ${LONG}: 1 before, 1 after`);
    expect(line.textContent).not.toMatch(/faded|Esc/);
    await click(line.querySelector('[aria-label="Clear chain"]'));
    expect(document.querySelector('.chain-line')).toBeNull();
  });

  it('When a slot frees up shows the first task whole and the rest behind "+N more"', async () => {
    const waiting = data.next.whenAvailable.length as number;
    expect(waiting).toBeGreaterThan(1);
    const shown = () => document.querySelectorAll('.stripe-next .next-summary').length;
    const more = () => document.querySelector('.next-more')!;
    expect(shown()).toBe(1);
    expect(more().textContent).toBe(`+${waiting - 1} more`);
    await click(more());
    expect(shown()).toBe(waiting);
    expect(more().getAttribute('aria-expanded')).toBe('true');
    await click(more());
    expect(shown()).toBe(1);
  });

  it('"How focus works" is a fold button with a chevron', async () => {
    await view('plan');
    const toggle = $('focus-how-toggle');
    expect(toggle.className).toBe('fold-button');
    expect(toggle.firstElementChild!.className).toBe('fold-chevron');
  });
});

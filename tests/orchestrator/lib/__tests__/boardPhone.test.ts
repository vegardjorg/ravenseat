// BOARD-PHONE-1: the board never slides sideways or gets covered on a phone (390 px) or in half a window (768 px).
//   - board.css: the rules that let the page grow past the screen are gone, and long ids and commands wrap (the measured
//     widths are in the task's report; a unit test has no layout),
//   - board/select.js: the selection bar shows only in views with tick boxes, and the selection outlives a view change.
// A pure unit test: select.js runs with small stand-ins for the page. The same in the whole board client (More on a
// phone, the chain line, "Next up") is in the E2E file queueBoardTips.test.ts, "The board on a phone".
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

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
    expect(css('.stripe-row').height).toBeUndefined();
    // Below 1200 px the chain gets a full row of its own.
    expect(css('.stripe-row', HALF)['flex-wrap']).toBe('wrap');
    expect(css('.status-line:has(.chain-line) > .stripe', HALF).flex).toBe('1 1 100%');
    expect(css('.chain-line', HALF)['flex-basis']).toBe('100%');
  });

  it('a very long id or command wraps, the page does not widen', () => {
    expect(css('.chain-line')['overflow-wrap']).toBe('anywhere');
    expect(css('.summary-button')['overflow-wrap']).toBe('anywhere');
    expect(css('.graph-sweep-list li')['overflow-wrap']).toBe('anywhere');
    expect(css('.graphs > *')['overflow-wrap']).toBe('break-word');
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
    // Under the modal task panel the bar is inert, and does not cover the panel.
    expect(css('.optionLine[inert]').visibility).toBe('hidden');
  });
});

describe('the selection bar (select.js without a page)', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  /** Just enough of an element for the bar on a wide screen: its children, classes and style properties. */
  const node = () => {
    const classes = new Set<string>();
    const style = new Map<string, string>();
    return {
      hidden: true,
      offsetHeight: 54,
      children: [] as any[],
      dataset: {},
      classes,
      vars: style,
      classList: {
        toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)),
        remove: (name: string) => void classes.delete(name),
        contains: (name: string) => classes.has(name),
      },
      style: {
        setProperty: (name: string, value: string) => void style.set(name, value),
        removeProperty: (name: string) => void style.delete(name),
      },
      replaceChildren(...list: any[]) {
        this.children = list;
      },
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    };
  };
  const source = fs.readFileSync(path.join(CLIENT, 'board', 'select.js'), 'utf8');
  let line: ReturnType<typeof node>;
  let body: ReturnType<typeof node>;
  let t: any;
  let bar: { drawOptionLine: () => void; emptyOption: () => void };

  beforeEach(() => {
    line = node();
    body = node();
    t = {
      view: 'flat',
      data: { columns: {} },
      marked: new Set<string>(),
      perId: new Map([['EX-1', { col: 'queue', k: { id: 'EX-1', estimate: 90 } }]]),
    };
    const page: Record<string, unknown> = {
      t,
      $: () => line,
      main: node(),
      document: { body, activeElement: null, addEventListener() {} },
      window: { addEventListener() {} },
      el: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => ({ tag, attrs, children }),
      visible: () => true,
      duration: (min: number) => `${min} min`,
      focusCover: () => ({ kind: 'none' }),
      draw: () => bar.drawOptionLine(),
      drag: null,
      boosted: null,
    };
    bar = new Function(...Object.keys(page), `${source}\nreturn { drawOptionLine, emptyOption };`)(...Object.values(page));
  });

  const shows = () => {
    bar.drawOptionLine();
    return { bar: !line.hidden, space: body.classes.has('with-option-line'), height: body.vars.get('--option-line-height') };
  };
  const NONE = { bar: false, space: false, height: undefined };

  it('nothing selected: no bar and no extra space', () => {
    expect(shows()).toEqual(NONE);
  });

  it('the bar shows only in views with tick boxes, and the space is its own height', () => {
    t.marked.add('EX-1');
    for (const view of ['flat', 'lanes']) {
      t.view = view;
      expect(shows(), view).toEqual({ bar: true, space: true, height: '54px' });
    }
    for (const view of ['graph', 'timeline', 'plan', 'cloud', 'checks', 'decisions', 'statistics']) {
      t.view = view;
      expect(shows(), view).toEqual(NONE);
    }
  });

  it('a view change keeps the selection, also after Esc there, and the bar comes back', () => {
    t.marked.add('EX-1');
    t.view = 'graph';
    bar.emptyOption();
    expect(shows()).toEqual(NONE);
    t.view = 'flat';
    expect(shows().bar).toBe(true);
    expect([...t.marked]).toEqual(['EX-1']);
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */
});

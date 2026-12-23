// BOARD-STATS-PHONE-1: Statistics shows whole sentences, and the checks that got slower first.
//   - Needs attention: every item is drawn, with its whole text, and no rule of board.css that holds at 960 or 1440 px cuts it,
//   - a tile's name wraps instead of being cut,
//   - Machine and health: a table of the slow checks (slower first, worst first), the rest folded under "N checks as usual".
// A unit file: statistics.js runs with a stub `el` (a plain tree) and board.css is read as text (a unit test has no layout).
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const source = readFileSync(join(root, 'board', 'statistics.js'), 'utf8');
const css = readFileSync(join(root, 'board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Whether an @media head holds on a screen `width` px wide (only the width conditions are read; print never holds). */
const holds = (head: string, width: number) =>
  !/print/.test(head) &&
  [...head.matchAll(/(min|max)-width:\s*(\d+)px/g)].every((m) => (m[1] === 'min' ? width >= Number(m[2]) : width <= Number(m[2])));

/** The declarations for exactly the selector at that width, later rules over earlier ones, @media blocks included. */
function styleAt(selector: string, width: number, text = css): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    let depth = 0;
    let end = open;
    for (; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && --depth === 0) break;
    }
    const head = text.slice(i, open).trim();
    const inner = text.slice(open + 1, end);
    if (head.startsWith('@media')) {
      if (holds(head, width)) Object.assign(out, styleAt(selector, width, inner));
    } else if (!head.startsWith('@') && head.split(',').some((s) => s.trim() === selector)) {
      for (const d of inner.split(';')) {
        const colon = d.indexOf(':');
        if (colon > 0) out[d.slice(0, colon).trim()] = d.slice(colon + 1).trim();
      }
    }
    i = end + 1;
  }
  return out;
}

/**
 * The rules at that width that cut the text of an element with this class, whatever stands before or beside the class in
 * the selector (".stat-attention .tile-name", ".tile-name.long"): "selector { declaration }".
 */
function cutsAt(cls: string, width: number, text = css): string[] {
  const out: string[] = [];
  const cut = /(?:^|;)\s*((?:white-space:\s*(?:nowrap|pre)\b|text-overflow:\s*ellipsis|-webkit-line-clamp:\s*\d|overflow(?:-[xy])?:\s*(?:hidden|clip)|(?:max-)?height:\s*[\d.]+(?:px|rem|em)\b)[^;]*)/;
  for (const m of text.matchAll(/(@media[^{]*)\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}|([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]) {
      if (holds(m[1], width)) out.push(...cutsAt(cls, width, m[2]));
      continue;
    }
    const hit = cut.exec(m[4]);
    const subject = (s: string) => s.trim().split(/[\s>+~]+/).at(-1) ?? '';
    if (hit) for (const s of m[3].split(',')) if (new RegExp(`\\.${cls}(?![\\w-])`).test(subject(s)) && !subject(s).includes('::')) out.push(`${s.trim()} { ${hit[1].trim()} }`);
  }
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Node = { tag: string; attr: Record<string, any>; children: (Node | string)[]; append: (...c: unknown[]) => void; addEventListener: () => void };
const flat = (children: unknown[]) => (children.flat(Infinity) as (Node | string)[]).filter((c) => c != null && (c as unknown) !== false);
const el = (tag: string, attr: Record<string, any> | null, ...children: unknown[]): Node => {
  const n: Node = { tag, attr: attr ?? {}, children: flat(children), append: (...c) => n.children.push(...flat(c)), addEventListener: () => {} };
  return n;
};
const all = (n: Node | string, ok: (x: Node) => boolean): Node[] =>
  typeof n === 'string' ? [] : [...(ok(n) ? [n] : []), ...n.children.flatMap((c) => all(c, ok))];
const byClass = (n: Node, c: string) => all(n, (x) => String(x.attr.class ?? '').split(' ').includes(c));
const text = (n: Node | string): string => (typeof n === 'string' ? n : String(n.attr.text ?? '') + n.children.map(text).join(''));

let S: Record<string, any>;
beforeEach(() => {
  // eslint-disable-next-line no-new-func
  S = new Function(
    'el', 'toggletip', 'store', 't', 'openDecisions', 'getStatistics', 'window', 'document', 'helpText',
    `${source}\nreturn { attentionStrip, attentionChip, attentionItems, machineSectionOf };`,
  )(
    el,
    (id: string) => el('button', { 'data-toggletip-id': id }),
    { getItem: () => null, setItem: () => {} },
    { stat: { data: null, version: 'v1', error: null } },
    () => {},
    () => {},
    { addEventListener: () => {} },
    { addEventListener: () => {}, getElementById: () => null },
    () => null,
  ) as Record<string, any>;
});

/** All six items fire. */
const loud = () => ({
  windowDays: 14,
  sections: {
    top: {
      costAllIn: { share_pct: 40, warn: true, warn_pct: 35 },
      waiting: { open: 2, oldest_min: 3000, oldest_warn: true, oldest_warn_min: 1440 },
      quota: { used_pct: 30, pace_pct: 130, warn: true },
      growing: true,
    },
    cost: { roles: { cache1h: { attention: true, read_after_5m_pct: 4 } } },
    machine: { turnCheck: { state: 'ok', days: 14, warnings: [{ type: 'track', metric: 'output', ratio: 3, version: '2.2.0' }] } },
  },
});

describe('Needs attention: whole sentences', () => {
  it('every item that fires is drawn with its whole text, and none is hidden or folded away', () => {
    const d = loud();
    const strip = S.attentionStrip(d);
    const labels = byClass(strip, 'stat-attention-label').map(text);
    expect(labels).toHaveLength(6);
    expect(labels).toEqual(S.attentionItems(d).map((x: { text: string }) => x.text));
    expect(all(strip, (x) => x.attr.hidden != null || x.tag === 'details' || x.attr['aria-expanded'] != null)).toEqual([]);
  });

  it('the per-turn item starts in plain words', () => {
    const labels = byClass(S.attentionStrip(loud()), 'stat-attention-label').map(text);
    expect(labels[5]).toBe(
      'Agents write more per turn than usual: track output is 3x its 14-day median on Claude Code 2.2.0. A model or Claude Code update may have changed it.',
    );
  });

  it('an item with only a long text is shown whole', () => {
    const long = `${'word '.repeat(60)}end`;
    expect(text(byClass(S.attentionChip({ text: long, tab: 'cost' }, null), 'stat-attention-label')[0])).toBe(long);
  });

  it.each([960, 1440])('at %i px no rule cuts a line or a tile name', (width) => {
    for (const sel of ['.stat-attention', '.stat-attention-list', '.stat-attention-chip', '.stat-attention-label', '.tile', '.tile-name']) {
      const s = styleAt(sel, width);
      expect(Object.keys(s).length, sel).toBeGreaterThan(0);
      expect(s['white-space'] ?? 'normal', sel).toBe('normal');
      expect(s['text-overflow'], sel).toBeUndefined();
      expect(s['-webkit-line-clamp'], sel).toBeUndefined();
      expect(s.overflow ?? 'visible', sel).toBe('visible');
      expect(s.height ?? s['max-height'], sel).toBeUndefined();
    }
    expect(styleAt('.stat-attention-list', width)['flex-wrap']).toBe('wrap');
    expect(styleAt('.stat-attention-chip', width)['max-width']).toBe('100%');
    expect(styleAt('.stat-attention-label', width)['overflow-wrap']).toBe('anywhere');
  });

  it.each([960, 1440])('at %i px no compound or descendant selector cuts one either', (width) => {
    for (const cls of ['stat-attention', 'stat-attention-list', 'stat-attention-chip', 'stat-attention-label', 'tile', 'tile-name'])
      expect(cutsAt(cls, width), cls).toEqual([]);
  });

  it('the search for cuts reads compound and descendant selectors, and @media at its width', () => {
    const sheet = '.a .b, .x { overflow: hidden; } .b.c { color: red; white-space: nowrap; } .b .d { overflow: hidden; } .b-e { overflow: hidden; } @media (max-width: 1199px) { .z { top: 0; } .a > .b { text-overflow: ellipsis; } }';
    expect(cutsAt('b', 1440, sheet)).toEqual(['.a .b { overflow: hidden }', '.b.c { white-space: nowrap }']);
    expect(cutsAt('b', 960, sheet)).toEqual(['.a .b { overflow: hidden }', '.b.c { white-space: nowrap }', '.a > .b { text-overflow: ellipsis }']);
  });

  it('the CSS reader takes a @media rule only at a width it holds for', () => {
    const sheet = '.a { top: 1px; } @media (max-width: 1199px) { .a { top: 2px; } } @media print { .a { top: 3px; } }';
    expect([styleAt('.a', 960, sheet).top, styleAt('.a', 1440, sheet).top]).toEqual(['2px', '1px']);
  });
});

describe('Machine and health: slower checks first', () => {
  const row = (command: string, loadNow: number, loadCalm: number | null, reading: string) => ({ command, loadNow, loadCalm, reading });
  const spread = { p50: 1, p95: 2, n: 5 };
  const draw = (gateLoad?: unknown): Node =>
    S.machineSectionOf({
      windowDays: 14,
      sections: { settings: {}, machine: { load: [], gateWait: [], waitAll: spread, gateAll: spread, byConcurrency: [], gateLoad } },
    });
  const fold = (n: Node) => all(n, (x) => x.attr.id === 'stat-section-load')[0];
  const cells = (n: Node) => all(n, (x) => x.tag === 'tr').map((r) => r.children.map(text));
  /** The load table's rows outside the fold. */
  const shown = (n: Node) => {
    const folded = fold(n) ? cells(fold(n)).length : 0;
    const rows = cells(n);
    return rows.slice(0, rows.length - folded);
  };

  it('the slower ones worst first, then the other slow ones; the rest folded, closed, with a count', () => {
    const n = draw({
      state: 'ok',
      rows: [row('lint', 1.1, null, 'ok'), row('small', 1.6, 1.6, 'slower'), row('busy', 9, 1, 'busy'), row('worst', 2, 3.5, 'slower'), row('types', 1, 1, 'ok'), row('new', 4, null, 'not measured')],
    });
    expect(shown(n)).toEqual([
      ['Command', 'Now', 'Calm', 'Reading'],
      ['worst', 'x 2', 'x 3.5', 'the check itself got slower'],
      ['small', 'x 1.6', 'x 1.6', 'the check itself got slower'],
      ['busy', 'x 9', 'x 1', 'a busy machine, not a slower check'],
      ['new', 'x 4', 'under 3 calm runs', 'not measured'],
    ]);
    expect(fold(n).attr.open).toBeNull();
    expect(text(all(fold(n), (x) => x.tag === 'summary')[0])).toBe('2 checks as usual');
    expect(cells(fold(n)).slice(1).map((r) => r[0])).toEqual(['lint', 'types']);
    expect(text(n)).not.toContain('No check got slower');
  });

  it('a reading that is not "as usual" is never folded, also one the board does not know', () => {
    const n = draw({ state: 'ok', rows: [row('odd', 2, 1, 'new word'), row('lint', 1, 1, 'ok')] });
    expect(shown(n).slice(1)).toEqual([['odd', 'x 2', 'x 1', 'new word']]);
    expect(text(n)).toContain('No check got slower on a calm machine. These were slow in their latest run:');
    expect(text(all(fold(n), (x) => x.tag === 'summary')[0])).toBe('1 check as usual');
  });

  it('no slower check: one line says so, and no table outside the fold', () => {
    const n = draw({ state: 'ok', rows: [row('lint', 1, 1, 'ok')] });
    expect(byClass(n, 'graph-remark').map(text)).toContain('No check got slower on a calm machine.');
    expect(shown(n)).toEqual([]);
  });

  it('no measured figures: the empty state; a failed build says so', () => {
    for (const none of [undefined, { state: 'empty', rows: [] }]) {
      const n = draw(none);
      expect(byClass(n, 'empty').map(text)).toContain('No check has enough timed green runs in the window yet.');
      expect(fold(n)).toBeUndefined();
    }
    expect(byClass(draw({ state: 'error' }), 'empty').map(text)).toContain('Could not build the check load; reload the board.');
  });
});

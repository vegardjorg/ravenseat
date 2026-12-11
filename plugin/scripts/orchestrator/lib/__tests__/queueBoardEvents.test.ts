/**
 * @vitest-environment jsdom
 */
// queueBoardEvents.test.ts: the board's event effects (queue-board/motion.js, BANIM-B): the state diff between two
// polls, the cap, the unseen failed gates, the one-shot classes and the CSS that guards them.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const M = require('../../queue-board/motion.js');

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
  const css = readFileSync(join(__dirname, '..', '..', 'queue-board', 'board.css'), 'utf8');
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

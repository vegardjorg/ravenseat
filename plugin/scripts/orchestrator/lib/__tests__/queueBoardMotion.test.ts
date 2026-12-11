/**
 * @vitest-environment jsdom
 */
// queueBoardMotion.test.ts: the board's card motion (queue-board/motion.js, BANIM-A): the off switch, reduced motion,
// the cap and what kind of motion each card gets.
import { describe, it, expect, vi } from 'vitest';

const M = require('../../queue-board/motion.js');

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

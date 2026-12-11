// =============================================================
// motion.js: card motion when the queue changes (FLIP: First, Last, Invert, Play).
//
// The file is both a CommonJS module (vitest, lib/__tests__/queueBoardMotion.test.ts) and a browser script
// (queue-board.mjs serves it as /motion.js, and it sets window.QueueMotion), like performance.js, so the board uses
// exactly the code the tests check.
//
// The board redraws its skeleton (main.replaceChildren() in board/draw.js) and a card that changes column is a new
// node (the card buffer keys on `${col}|${id}`), so motion keys on data-id, never on node identity:
//
//   const before = QueueMotion.capture(root, '.summary[data-id]');   // before the redraw
//   ... redraw ...
//   QueueMotion.play(root, before, { selector: '.summary[data-id]' }); // after focus and scroll are restored
//
// Only transform and opacity are animated, with fill 'none', so the DOM stays the truth and focus and scroll are not
// touched. A column move gets a small lift (the class motion-flying in board.css: shadow and z-index) and a short ring
// on landing (motion-landed, a --color-tone-ok ring); a shift inside a column only slides; a new card fades in. More
// than `max` cards to animate (a bulk edit, the first state after a sleep) animates nothing: too much at once is noise.
// prefers-reduced-motion always wins (the CSS reset in board.css does not stop Element.animate, so it is checked here).
// =============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QueueMotion = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** The browser storage key of the "Board animations" setting ('off' turns motion off; anything else is on). */
  const STORAGE_KEY = 'queue-board-motion';
  /** Durations in ms: a move between columns, a shift inside a column, a new card, the landing ring (board.css). */
  const DURATION = { move: 380, shift: 250, enter: 250, landed: 900 };
  /** Emphasised decelerate: reads quicker on a live board than the explainer video's ease-in-out. */
  const EASING = 'cubic-bezier(0.2, 0, 0, 1)';
  /** At most this many cards animate; more skips the motion for that redraw. */
  const MAX = 24;
  /** Movements under this many px are not animated (rounding, a 1 px border change). */
  const MIN_PX = 1;
  /** Cards this far outside the viewport (px) are left out: nobody sees them move. */
  const MARGIN = 200;

  /** The saved setting: on unless the stored value is 'off'. */
  function savedOn(value) {
    return value !== 'off';
  }

  /**
   * Whether motion runs: the setting is on, the system does not ask for reduced motion, and the page is visible.
   * Pure: the caller passes what it read (board/draw.js reads store, matchMedia and document.hidden).
   */
  function allowed({ saved = true, reduced = false, hidden = false } = {}) {
    return !!saved && !reduced && !hidden;
  }

  /**
   * What to animate. `before` and `after` are Map id → { x, y, w, h, col } (null for an id seen twice: it is left
   * out, one node per id is the only safe FLIP). Gives { items, skipped }: items is [{ id, kind, dx, dy }] with kind
   * 'move' (another column), 'shift' (same column, new place) or 'enter' (new id, only when there was a before at
   * all); skipped is 'cap' when more than `max` would animate (then items is empty), otherwise null.
   */
  function plan(before, after, opts) {
    const o = opts || {};
    const max = o.max ?? MAX;
    const minPx = o.minPx ?? MIN_PX;
    const items = [];
    if (!before || !after || before.size === 0) return { items, skipped: null };
    for (const [id, now] of after) {
      if (!now || !(now.w > 0 && now.h > 0)) continue;
      if (!before.has(id)) {
        items.push({ id, kind: 'enter', dx: 0, dy: 0 });
        continue;
      }
      const was = before.get(id);
      if (!was || !(was.w > 0 && was.h > 0)) continue;
      const dx = was.x - now.x;
      const dy = was.y - now.y;
      if (Math.abs(dx) < minPx && Math.abs(dy) < minPx) continue;
      items.push({ id, kind: was.col !== now.col ? 'move' : 'shift', dx, dy });
    }
    if (items.length > max) return { items: [], skipped: 'cap' };
    return { items, skipped: null };
  }

  /** The keyframes for one item (transform and opacity only). */
  function frames(item) {
    const from = `translate(${item.dx}px, ${item.dy}px)`;
    if (item.kind === 'enter')
      return [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' },
      ];
    if (item.kind === 'move')
      return [
        { transform: `${from} scale(1)` },
        { transform: `translate(${item.dx * 0.85}px, ${item.dy * 0.85}px) scale(1.02)`, offset: 0.15 },
        { transform: 'translate(0, 0) scale(1.02)', offset: 0.85 },
        { transform: 'none' },
      ];
    return [{ transform: from }, { transform: 'none' }];
  }

  // ---- The DOM part (browser only) ----

  function viewport() {
    const w = typeof window !== 'undefined' ? window : null;
    return { w: w?.innerWidth ?? Infinity, h: w?.innerHeight ?? Infinity };
  }

  function inView(r, v) {
    return r.bottom >= -MARGIN && r.top <= v.h + MARGIN && r.right >= -MARGIN && r.left <= v.w + MARGIN;
  }

  /** Map id → rect and column of the cards under root; running motion is finished first (and its classes removed). */
  function measure(root, selector) {
    const out = new Map();
    if (!root) return out;
    const v = viewport();
    for (const e of root.querySelectorAll(selector)) {
      const id = e.dataset?.id;
      if (!id) continue;
      if (out.has(id)) {
        out.set(id, null);
        continue;
      }
      const r = e.getBoundingClientRect();
      out.set(id, inView(r, v) ? { x: r.left, y: r.top, w: r.width, h: r.height, col: e.dataset.col ?? '' } : null);
    }
    return out;
  }

  /** Stops running motion under root, so the next measure sees the cards where they are. */
  function settle(root, selector) {
    if (!root) return;
    for (const e of root.querySelectorAll(selector)) {
      if (typeof e.getAnimations === 'function') for (const a of e.getAnimations()) if (a.id === 'queue-motion') a.cancel();
      e.classList?.remove('motion-flying', 'motion-landed');
    }
  }

  /** Before the redraw: where every visible card is now. */
  function capture(root, selector) {
    const rects = measure(root, selector);
    settle(root, selector);
    return rects;
  }

  /**
   * After the redraw: FLIP the difference. Gives the plan ({ items, skipped }) plus `ms`, the time measure and plan
   * took, so the cost on a large board can be read in the console (t.lastMotion in board/draw.js).
   */
  function play(root, before, opts) {
    const o = opts || {};
    const selector = o.selector || '[data-id]';
    const start = typeof performance !== 'undefined' ? performance.now() : 0;
    const after = measure(root, selector);
    const result = plan(before, after, o);
    result.ms = (typeof performance !== 'undefined' ? performance.now() : 0) - start;
    if (!result.items.length || !root) return result;
    const byId = new Map();
    for (const e of root.querySelectorAll(selector)) if (e.dataset?.id) byId.set(e.dataset.id, e);
    for (const item of result.items) {
      const e = byId.get(item.id);
      if (!e || typeof e.animate !== 'function') continue;
      const a = e.animate(frames(item), { duration: DURATION[item.kind], easing: EASING, fill: 'none' });
      a.id = 'queue-motion';
      if (item.kind === 'move') {
        e.classList.add('motion-flying');
        a.onfinish = () => {
          e.classList.remove('motion-flying');
          e.classList.add('motion-landed');
          setTimeout(() => e.classList.remove('motion-landed'), DURATION.landed);
        };
        a.oncancel = () => e.classList.remove('motion-flying');
      }
    }
    return result;
  }

  return { STORAGE_KEY, DURATION, EASING, MAX, savedOn, allowed, plan, frames, capture, play };
});

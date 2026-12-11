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
// The event effects (snapshot, events, mark; BANIM-B) are one-shot CSS classes on the cards and on "Waiting on you",
// found by a state diff between two polls; board/draw.js only applies them when motion is allowed.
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

  // ---- Event effects (BANIM-B): what changed between two polls, shown once ----
  // A small state diff between polls finds the few events that tell the owner something: a card changed status (a
  // tone-info wash), a merge landed in Built (a tone-ok ring), a gate turned red (a tone-danger flash and an error edge
  // that stays until the card is seen), a card went back from Review to In progress (a fix round: a tone-warn wash), and
  // "Waiting on you" rose (two calm pulses). Metadata (age, cost, review count) is never compared, so it never colours.

  /** The column keys in the order a card is looked up (an id seen in two columns keeps the first). */
  const COLUMNS = ['queue', 'proposed', 'batch', 'blocked', 'inProgress', 'review', 'built'];
  /** The class each event puts on the card (board.css) and how long it stays (ms, the CSS duration plus any delay). */
  const EVENT_CLASS = {
    changed: 'motion-changed',
    merged: 'motion-merged',
    failed: 'motion-failed-flash',
    fixround: 'motion-fixround',
    waiting: 'motion-waiting',
  };
  const EVENT_MS = { changed: 1200, merged: DURATION.move + 900, failed: 600, fixround: 1200, waiting: 1400 };
  /** The persistent edge of a failed gate (a state class, removed when the card is seen or the gate is green again). */
  const FAILED_EDGE = 'motion-failed';
  /** What a screen reader hears on a card with the edge (appended to the card button's name). */
  const FAILED_NOTE = ', gate failed, not yet seen';

  /**
   * Map id → { col, gateRed } from the server's columns ({ queue: [card], ... }). Pure. Only the column and the gate
   * colour are kept: everything else on a card is metadata and must not trigger an effect.
   */
  function snapshot(columns) {
    const out = new Map();
    if (!columns) return out;
    for (const col of COLUMNS)
      for (const k of columns[col] ?? []) {
        if (!k || k.id == null || out.has(String(k.id))) continue;
        out.set(String(k.id), { col, gateRed: k.gate_red === true });
      }
    return out;
  }

  /** The event for one card that is in both snapshots, or null (one per card: a red gate before a fix round, a merge). */
  function eventFor(was, now) {
    if (now.gateRed && !was.gateRed) return 'failed';
    if (was.col === now.col) return null;
    if (was.col === 'review' && now.col === 'inProgress') return 'fixround';
    if (now.col === 'built' && (was.col === 'review' || was.col === 'inProgress')) return 'merged';
    return 'changed';
  }

  /**
   * The events between two polls. `before` and `after` are snapshot() maps; no before (the first poll) gives nothing.
   * Gives { items: [{ id, kind }], skipped }: kind is 'failed', 'fixround', 'merged' or 'changed' (one per card, the
   * stronger wins); a new or gone id gives nothing (the enter fade is enough). More than `max` status events (a bulk
   * edit, the first poll after a sleep) drop the status events (skipped 'cap'); a failed gate is always kept.
   */
  function events(before, after, opts) {
    const max = (opts || {}).max ?? MAX;
    const items = [];
    if (!before || !after || before.size === 0) return { items, skipped: null };
    for (const [id, now] of after) {
      const was = before.get(id);
      if (!was || !now) continue;
      const kind = eventFor(was, now);
      if (kind) items.push({ id, kind });
    }
    const status = items.filter((x) => x.kind !== 'failed');
    if (status.length > max) return { items: items.filter((x) => x.kind === 'failed'), skipped: 'cap' };
    return { items, skipped: null };
  }

  /** Whether "Waiting on you" rose since the last poll (the first poll and a fall never pulse). */
  function waitingRose(before, after) {
    return typeof before === 'number' && typeof after === 'number' && after > before;
  }

  /**
   * The failed gates still not seen: the earlier set, plus the new failures, minus cards whose gate is green again or
   * that are gone. `first` (the first poll after a load, when there is no diff): every red gate counts as unseen, so a
   * reload does not lose the edges. Pure; the board removes an id itself when the owner opens or presses the card.
   */
  function unseenFailed(previous, evts, after, first) {
    const out = new Set();
    if (first) for (const [id, now] of after ?? []) if (now?.gateRed) out.add(id);
    for (const id of previous ?? []) if (after?.get(id)?.gateRed) out.add(id);
    for (const x of evts?.items ?? []) if (x.kind === 'failed') out.add(x.id);
    return out;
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

  /** The removal timer of each element's running event class. */
  const timers = new WeakMap();
  /**
   * One event effect on one element: the class from EVENT_CLASS, restarted when it is already there, and removed after
   * EVENT_MS (the CSS animation runs once; nothing loops). An unknown kind does nothing.
   */
  function mark(e, kind) {
    const cls = EVENT_CLASS[kind];
    if (!e || !cls || !e.classList) return;
    clearTimeout(timers.get(e));
    e.classList.remove(...Object.values(EVENT_CLASS));
    void e.offsetWidth; // restart the CSS animation when the same class comes back
    e.classList.add(cls);
    timers.set(e, setTimeout(() => e.classList.remove(cls), EVENT_MS[kind]));
  }

  /** The event effects on the cards under root (every node with that data-id: a card can show in two places). */
  function markAll(root, selector, items) {
    if (!root || !items?.length) return 0;
    const kinds = new Map(items.map((x) => [x.id, x.kind]));
    let n = 0;
    for (const e of root.querySelectorAll(selector)) {
      const kind = kinds.get(e.dataset?.id);
      if (!kind) continue;
      mark(e, kind);
      n++;
    }
    return n;
  }

  /**
   * The persistent failed-gate edge: on exactly the cards in `ids` (a Set), off on the rest. The edge is state, not
   * motion, so it is drawn with animations off too; a screen reader gets the same news as hidden text in the card's
   * button (FAILED_NOTE, class hidden-for-eye in board.css).
   */
  function edges(root, selector, ids) {
    if (!root) return;
    for (const e of root.querySelectorAll(selector)) {
      const on = !!ids?.has(e.dataset?.id);
      e.classList?.toggle(FAILED_EDGE, on);
      const host = e.querySelector?.('.summary-button') ?? e;
      const note = host.querySelector?.(`.${FAILED_EDGE}-note`);
      if (on && !note && typeof document !== 'undefined') {
        const s = document.createElement('span');
        s.className = `hidden-for-eye ${FAILED_EDGE}-note`;
        s.textContent = FAILED_NOTE;
        host.append(s);
      } else if (!on && note) note.remove();
    }
  }

  return {
    STORAGE_KEY,
    DURATION,
    EASING,
    MAX,
    COLUMNS,
    EVENT_CLASS,
    EVENT_MS,
    FAILED_EDGE,
    FAILED_NOTE,
    savedOn,
    allowed,
    plan,
    frames,
    capture,
    play,
    snapshot,
    events,
    waitingRose,
    unseenFailed,
    mark,
    markAll,
    edges,
  };
});

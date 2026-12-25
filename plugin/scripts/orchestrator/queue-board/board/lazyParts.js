// =============================================================
// lazyParts.js: the one client helper for a view that loads in parts (BOARD-LAZY-LOAD-1).
//
// Statistics (FIX-STATS-RACE-1, STATS-INSTANT-1), Settings (BOARD-SETTINGS-UX-1, BOARD-SETTINGS-SPEED-2) and the
// Timeline each had their own way of asking a route for its parts. lazyParts(o) is that once:
//   - the parts are asked in waves (o.order(): [[first parts], [the rest], ...]): a wave's parts at once, the next wave
//     as soon as this wave's LAST part has answered (put the part the first paint needs last in the first wave);
//   - each part is kept as { key, version, data, updating, stale, error } and drawn (o.draw(name, entry)) as it lands;
//   - the part's version is sent (&version= through o.url) and an "unchanged" answer draws nothing, unless its
//     updating or stale mark changed or an earlier error is gone;
//   - every answer carries the request key it was asked for (o.key(): the window, the open answer, ...): an answer for a key
//     that is no longer the current one is dropped, so old data never flickers in; get(name) gives only a current entry;
//   - a fetch asked while one runs is kept and runs once after it (coalesced, as statRefetch did), also when the key
//     changed meanwhile;
//   - a part that fails keeps only its own error (the other parts draw as usual); o.done(failed) ends a round.
// lazyPending(text) is the shared placeholder of a part on its way: a moving bar and the text (role status); with
// prefers-reduced-motion a still bar and "Loading: ". Styled from the theme tokens through the element's own style and
// the Web Animations API (the page's CSP allows no inline <style>, board.css is not needed).
// stateAnswer(ask, have, query) is the polled state's side: it asks for what changed and puts it on the state the page has.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); loaded before the views that use it.
// Tested in lib/__tests__/queueBoardLazyParts.test.ts.
// =============================================================
'use strict';

/**
 * One view's parts.
 * @param {{ api: (url: string) => Promise<any>, url: (part: string, version: string|null) => string,
 *   order: () => string[][], key: () => unknown, draw: (part: string, entry: object) => void,
 *   done?: (failed: string[]) => void, read?: (answer: any) => any, follow?: boolean }} o
 *   key: compared with ===, so an object works (Settings: the answer the parts belong to); read: the part's data from
 *   an answer (default answer.data); follow: false when a key change needs no new round here (the view starts one).
 */
function lazyParts(o) {
  const entries = {};
  let running = false;
  let again = false;
  const keyNow = () => o.key();
  const read = o.read ?? ((answer) => answer?.data ?? null);
  /** The entry of `name` for the current key, or null (none yet, or one from another key). */
  const get = (name) => {
    const e = entries[name];
    return e && e.key === keyNow() ? e : null;
  };
  /** Asks one part for `key`; gives the error text when it failed (for the current key), else null. */
  async function one(name, key) {
    const have = entries[name]?.key === key ? entries[name] : null;
    let answer;
    try {
      answer = await o.api(o.url(name, have?.version ?? null));
    } catch (e) {
      if (key !== keyNow()) return null;
      const error = String(e?.message ?? e);
      if (have?.error !== error) {
        entries[name] = { key, version: have?.version ?? null, data: have?.data ?? null, updating: false, stale: have?.stale ?? null, error };
        o.draw(name, entries[name]);
      }
      return error;
    }
    if (key !== keyNow()) return null;
    const updating = Boolean(answer?.updating);
    const stale = answer?.stale ?? null;
    if (!answer?.unchanged) {
      entries[name] = { key, version: answer?.version ?? null, data: read(answer), updating, stale, error: null };
      o.draw(name, entries[name]);
    } else if (have && (have.updating !== updating || have.stale?.error !== stale?.error || have.stale?.since !== stale?.since || have.error)) {
      have.updating = updating;
      have.stale = stale;
      have.error = null;
      o.draw(name, have);
    }
    return null;
  }
  /** One round over every part (or kept for after the running one). */
  async function fetchParts() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    again = false;
    const key = keyNow();
    const failed = [];
    const asked = [];
    const run = (name) => one(name, key).then((error) => (error ? failed.push(name) : null));
    const wave = (waves, i) => {
      const ps = (waves[i] ?? []).map(run);
      asked.push(...ps);
      const last = ps[ps.length - 1] ?? Promise.resolve();
      return last.then(() => (i + 1 < waves.length && key === keyNow() ? wave(waves, i + 1) : null));
    };
    try {
      await wave(o.order(), 0);
      // Every part asked in any wave has answered.
      for (let n = 0; n < asked.length; n++) await asked[n];
      if (key === keyNow()) o.done?.(failed);
    } finally {
      running = false;
      // A key change asks again for the new key, unless the view starts its own round then (follow: false).
      if (again || (o.follow !== false && key !== keyNow())) fetchParts();
    }
  }
  return { fetch: fetchParts, get, entries };
}

/**
 * BOARD-LAZY-LOAD-2: the state `base` with a delta from api/parts.mjs stateDelta put on it, as a new object (`base` and
 * its lists are left as they are), or null when the delta names a card `base` does not have.
 */
function applyStateDelta(base, delta) {
  const data = { ...base, ...delta.set };
  for (const k of delta.gone ?? []) delete data[k];
  if (delta.columns) {
    const cards = new Map(Object.values(base.columns ?? {}).flat().map((c) => [c.id, c]));
    for (const c of delta.columns.cards) cards.set(c.id, c);
    data.columns = {};
    for (const [name, list] of Object.entries(base.columns ?? {})) {
      const ids = delta.columns.ids[name] ?? list.map((c) => c.id);
      if (!ids.every((id) => cards.has(id))) return null;
      data.columns[name] = ids.map((id) => cards.get(id));
    }
  }
  return data;
}

/**
 * One poll of /api/state (board/api.js update). `query` is "?version=..." or "" (the whole state); with a version it asks
 * for a delta. Gives { version, unchanged } or { version, data }, as the route did before. A delta that is not from the
 * version the page has now (lost, late, or the key changed meanwhile), or that does not fit, is dropped and the whole
 * state is asked for. `have`: the page's { version, data }, read when the answer is in.
 */
async function stateAnswer(ask, have, query) {
  const answer = await ask(`/api/state${query ? `${query}&delta=1` : ''}`);
  if (!answer?.delta) return answer;
  const data = have.data && answer.from === have.version ? applyStateDelta(have.data, answer.delta) : null;
  return data ? { version: answer.version, data } : ask('/api/state');
}

/** True when the reader asked for less motion (the bar then stands still). */
function lazyStill() {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

/**
 * The placeholder of a part on its way: a thin bar that moves (an indeterminate progress line) above `text`, role
 * status (no aria-busy: a screen reader may hold back a busy live region's text). With reduced motion the bar stands still and the text starts with "Loading: ". o.class: an
 * extra class on the block (Statistics keeps its stat-state line).
 */
function lazyPending(text, o = {}) {
  const still = lazyStill();
  const bar = el('span', { class: 'lazy-bar' });
  const track = el('span', { class: 'lazy-track', 'aria-hidden': 'true' }, bar);
  // A stand-in el() without style (unit tests) gets the elements without the look.
  if (track.style && bar.style) lazyLook(track, bar, still);
  return el(
    'div',
    { class: o.class ? `lazy-pending ${o.class}` : 'lazy-pending', role: 'status' },
    track,
    el('p', { class: 'empty', text: still ? `Loading: ${text}` : text }),
  );
}

/** The bar's look from the theme tokens, and its movement (none with reduced motion). */
function lazyLook(track, bar, still) {
  Object.assign(track.style, {
    display: 'block',
    position: 'relative',
    overflow: 'hidden',
    height: '4px',
    maxWidth: '240px',
    margin: 'var(--distance-xs) 0',
    borderRadius: 'var(--radius)',
    background: 'var(--color-surface-container-high)',
  });
  Object.assign(bar.style, {
    position: 'absolute',
    top: '0',
    bottom: '0',
    left: '0',
    width: still ? '100%' : '40%',
    borderRadius: 'inherit',
    background: 'var(--color-primary)',
    opacity: still ? '0.5' : '1',
  });
  if (!still && typeof bar.animate === 'function')
    bar.animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(250%)' }], { duration: 1200, iterations: Infinity, easing: 'ease-in-out' });
}

/**
 * `node` (a part already drawn) marked as reloading: the placeholder bar on top and aria-busy, while a newer answer is
 * on its way (a window switch, a refresh). Returns the node.
 */
function lazyBusy(node, busy, text = 'Updating …') {
  if (!busy || !node || typeof node.prepend !== 'function') return node;
  node.setAttribute('aria-busy', 'true');
  node.prepend(lazyPending(text));
  return node;
}

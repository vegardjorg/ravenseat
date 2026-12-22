// =============================================================
// queue-board/api/parts.mjs: the one server helper for a GET route that answers in parts (?part=<name>).
//
// BOARD-LAZY-LOAD-1: Statistics (/api/statistics?part=), Settings (/api/settings?part=) and the Timeline
// (/api/schedule?part=) each declared their own parsing, refusal and answer. Here once:
//   - partOf: ?part= read against the route's known names: none, a known one, or a 400 that lists the known ones;
//   - partBody: one built part { version, data, updating?, stale? } as { part, version, updating, stale?, data }, or
//     { part, version, updating, stale?, unchanged: true } when the board already has that version (&version=);
//   - answerPart: a whole route in one call: parse, build (plain or a promise), answer, a 503 with the reason on a throw.
// A route declares only its part names, what it is called in the refusal and how one part is built.
// BOARD-LAZY-LOAD-2: stateDelta is what changed between two answers of the polled state (/api/state?version=&delta=1).
// The board's side is board/lazyParts.js.
//
// Used by: api/views.mjs (statistics, schedule, state) and api/settings.mjs (parse and refusal). Tested in
// lib/__tests__/queueBoardLazyParts.test.ts.
// =============================================================

/** Every card's JSON by id over all columns, or null when a card has no id or an id is there twice (no card delta then). */
function cardsById(columns) {
  const all = new Map();
  for (const list of Object.values(columns)) {
    if (!Array.isArray(list)) return null;
    for (const card of list) {
      if (typeof card?.id !== 'string' || all.has(card.id)) return null;
      all.set(card.id, JSON.stringify(card));
    }
  }
  return all;
}

/** The changed columns ({ <column>: [ids in order] }) and the cards that are new or changed, or null (send `columns` whole). */
function columnsDelta(before, after) {
  if (!before || !after || Object.keys(before).join('|') !== Object.keys(after).join('|')) return null;
  const old = cardsById(before);
  const now = cardsById(after);
  if (!old || !now) return null;
  const ids = {};
  for (const [name, list] of Object.entries(after)) {
    const order = list.map((c) => c.id);
    if (JSON.stringify(order) !== JSON.stringify(before[name].map((c) => c.id))) ids[name] = order;
  }
  const cards = Object.values(after).flat().filter((c) => old.get(c.id) !== now.get(c.id));
  return { ids, cards };
}

/**
 * The state `after` as a change to `before`: { set: { field: value }, gone: [fields], columns?: { ids, cards } }. The
 * columns (three quarters of the answer) go card by card, every other field whole. board/lazyParts.js applyStateDelta
 * is the other half.
 */
export function stateDelta(before, after) {
  const delta = { set: {}, gone: Object.keys(before).filter((k) => before[k] !== undefined && after[k] === undefined) };
  for (const [name, value] of Object.entries(after)) {
    if (value === undefined || value === before[name] || JSON.stringify(value) === JSON.stringify(before[name])) continue;
    const columns = name === 'columns' ? columnsDelta(before.columns, value) : null;
    if (columns) delta.columns = columns;
    else delta.set[name] = value;
  }
  return delta;
}

/** The 400 body for an unknown part: names the known ones (the asked name cut at 40 characters). */
export function unknownPartBody(what, part, known) {
  return { ok: false, message: `Unknown ${what} part "${String(part).slice(0, 40)}"; known parts: ${known.join(', ')}.` };
}

/**
 * The ?part= of `url` against `known`: { part: null } without one, { part } for a known one, otherwise
 * { part, error: { status: 400, body } } (nothing is built then).
 */
export function partOf(url, known, what) {
  const part = url?.searchParams?.get('part') ?? null;
  if (part === null) return { part: null };
  if (!known.includes(part)) return { part, error: { status: 400, body: unknownPartBody(what, part, known) } };
  return { part };
}

/** The answer for one built part `s` ({ version, data, updating?, stale? }): "unchanged" when &version= is its version. */
export function partBody(url, part, s) {
  const head = { part, version: s.version, updating: Boolean(s.updating) };
  // A refresh that failed: the last answer with the reason and its time (in "unchanged" too, so the page shows it).
  if (s.stale) head.stale = s.stale;
  if (url?.searchParams?.get('version') === s.version) return { ...head, unchanged: true };
  return { ...head, data: s.data };
}

/**
 * A parts route: `build(part)` gives the part (or a promise of it). Unknown part: 400 naming the known ones, nothing
 * built. A throw or a rejected promise: 503 "<failText> (<reason>)." for that part only.
 * @param {(res: unknown, status: number, body: unknown) => unknown} json the server's answer function
 * @param {{ known: readonly string[], what: string, build: (part: string) => any, failText: string }} route
 */
export function answerPart(json, res, url, { known, what, build, failText }) {
  const p = partOf(url, known, what);
  if (p.error) return json(res, p.error.status, p.error.body);
  const fail = (e) => json(res, 503, { ok: false, message: `${failText} (${e?.code ?? e?.message ?? 'unknown error'}).` });
  let s;
  try {
    s = build(p.part);
  } catch (e) {
    return fail(e);
  }
  if (s && typeof s.then === 'function') return s.then((v) => json(res, 200, partBody(url, p.part, v)), fail);
  return json(res, 200, partBody(url, p.part, s));
}

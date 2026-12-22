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
// The board's side is board/lazyParts.js.
//
// Used by: api/views.mjs (statistics, schedule) and api/settings.mjs (parse and refusal). Tested in
// lib/__tests__/queueBoardLazyParts.test.ts.
// =============================================================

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

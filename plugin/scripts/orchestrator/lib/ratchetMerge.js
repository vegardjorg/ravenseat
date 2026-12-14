// =============================================================
// lib/ratchetMerge.js: RATCHET-MERGE-1. A conflict in a ratchet baseline file (`*.baseline.json`: allowed counts per
// file, or a total `max`, that may only shrink) is resolved by a three-way merge of the values, never by hand.
// Pure logic, no git and no files.
//
// Why: on the night of 14.12 three tracks each lowered entries in the same baseline (rawQueueSeed.baseline.json); git
// saw edits on neighbouring lines as a conflict, so each merge stopped (6 conflicts, 2 guard overrides). The values
// themselves never disagree in a way a person has to decide:
//   - a key one side removed (a converted file) stays removed, also when the other side changed its value;
//   - a key one side added stays (that side's own change, as a clean git merge would keep it);
//   - a number both sides changed: both lowered gives the lower one (the stricter value, safe when both removed the
//     same hit); otherwise base plus both changes (a raise with a reason on one side and a lowering on the other are
//     both applied, so the count stays true);
//   - a list (reasons): what either side removed is removed, what either side added is added;
//   - a text both sides changed differently, or a key both sides added with different values: not a ratchet value,
//     resolved by hand ({ ok: false, reason }).
// The merged count is checked as before: the guard test that reads the baseline runs on the merged tree in the merge's
// test run, so a value that is too low there is red, never loosened here.
// Used by: merge-track.mjs resolveOne (WIRE). Tested in tests/orchestrator/lib/__tests__/ratchetMerge.test.ts.
// =============================================================

/** A ratchet baseline file: `<name>.baseline.json` anywhere in the tree. */
const RATCHET_FILE = /(^|[\\/])[^\\/]+\.baseline\.json$/;
const isRatchetBaseline = (file) => RATCHET_FILE.test(String(file ?? ''));

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObject(o) && Object.prototype.hasOwnProperty.call(o, k);

class Unresolved extends Error {}

function mergeNumber(b, o, t, at) {
  if (typeof b !== 'number') throw new Unresolved(`both sides added ${at} with different values`);
  const dO = o - b;
  const dT = t - b;
  return dO <= 0 && dT <= 0 ? Math.min(o, t) : b + dO + dT;
}

function mergeList(b, o, t) {
  const base = new Set((Array.isArray(b) ? b : []).map((x) => JSON.stringify(x)));
  const keyO = new Set(o.map((x) => JSON.stringify(x)));
  const keyT = new Set(t.map((x) => JSON.stringify(x)));
  const removed = (k) => base.has(k) && (!keyO.has(k) || !keyT.has(k));
  const out = o.filter((x) => !removed(JSON.stringify(x)));
  for (const x of t) {
    const k = JSON.stringify(x);
    if (!keyO.has(k) && !base.has(k)) out.push(x);
  }
  return out;
}

function mergeObject(b, o, t, at) {
  const out = {};
  const keys = [...Object.keys(o), ...Object.keys(t).filter((k) => !has(o, k))];
  for (const k of keys) {
    const inO = has(o, k);
    const inT = has(t, k);
    const where = at ? `${at}.${k}` : k;
    if (inO && inT) out[k] = mergeValue(has(b, k) ? b[k] : undefined, o[k], t[k], where);
    else if (!has(b, k)) out[k] = inO ? o[k] : t[k]; // added on one side
    // else: in the base and removed on one side: removal is the tighter value, it stays removed
  }
  return out;
}

function mergeValue(b, o, t, at) {
  if (same(o, t)) return o;
  if (b !== undefined && same(o, b)) return t;
  if (b !== undefined && same(t, b)) return o;
  if (typeof o === 'number' && typeof t === 'number') return mergeNumber(b, o, t, at);
  if (Array.isArray(o) && Array.isArray(t)) return mergeList(b, o, t);
  if (isObject(o) && isObject(t)) return mergeObject(isObject(b) ? b : {}, o, t, at);
  throw new Unresolved(`both sides changed ${at || 'the file'} differently`);
}

/**
 * The three versions of one ratchet baseline file (base, ours = the base branch, theirs = the track) as text.
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
function mergeRatchet(base, ours, theirs) {
  let B, O, T;
  try {
    [B, O, T] = [base, ours, theirs].map((s) => JSON.parse(String(s)));
  } catch (e) {
    return { ok: false, reason: `a ratchet baseline side does not parse: ${e.message}` };
  }
  if (!isObject(O) || !isObject(T)) return { ok: false, reason: 'a ratchet baseline is not a JSON object' };
  try {
    const merged = mergeObject(isObject(B) ? B : {}, O, T, '');
    const eol = /\r\n/.test(String(ours)) ? '\r\n' : '\n';
    return { ok: true, text: `${JSON.stringify(merged, null, 2)}\n`.replace(/\n/g, eol) };
  } catch (e) {
    if (e instanceof Unresolved) return { ok: false, reason: `ratchet baseline: ${e.message}` };
    throw e;
  }
}

module.exports = { isRatchetBaseline, mergeRatchet };

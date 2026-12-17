// =============================================================
// lib/ratchetMerge.js: RATCHET-MERGE-1. A conflict in a ratchet baseline file (`*.baseline.json`: allowed counts per
// file, or a total `max`, that may only shrink) is resolved by a three-way merge of the values, never by hand.
// Pure logic, no git and no files, except checkBaselinesAtMerge at the end (FRICTION-SMALL-1: the merge's check that a
// branch's baseline only lowers counts; it reads both versions with git).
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
// Used by: merge-track.mjs resolveOne and the guard step before the merge (WIRE). Tested in tests/orchestrator/lib/__tests__/ratchetMerge.test.ts.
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

// ---- FRICTION-SMALL-1: the merge checks that a branch's baseline only tightens -----------------------------------------
// Why: `edit --add-files` of a *.baseline.json was always asked (grantDecision.js rule baseline), so a track that lowered
// a count waited on the owner. The grant is now given to the task that owns the baseline's guard, and the merge is the
// check: a branch whose baseline only lowers counts (or removes entries) passes; one that raises any count stops for the
// owner (exit 4, --allow-guard overrides and is logged), whoever owns the file.

/** The numbers in a JSON value, each with its dotted path (a list item as `[i]`). */
function numbersIn(v, at, out = []) {
  if (typeof v === 'number') out.push({ at, n: v });
  else if (Array.isArray(v)) v.forEach((x, i) => numbersIn(x, `${at}[${i}]`, out));
  else if (isObject(v)) for (const k of Object.keys(v)) numbersIn(v[k], at ? `${at}.${k}` : k, out);
  return out;
}

/**
 * The counts a baseline's new version raises over its base version, as text lines ("files.a.js: 2 -> 3", "max: added
 * (4)"). A number at the same path that is lower or equal passes, a removed entry passes, a text change passes (a reason
 * is no count). A number where the base had none (a new entry, a new list item with a count) is a raise. No base (a new
 * baseline file): nothing to raise from, []. A version that does not parse: one line saying so (fail closed).
 * @param {string|null} base the file at the fork point (null when the branch adds it)
 * @param {string|null} tip the file on the branch (null when the branch deletes it: nothing raised)
 * @returns {string[]}
 */
function ratchetRaises(base, tip) {
  if (base == null || tip == null) return [];
  let B, T;
  try {
    [B, T] = [base, tip].map((s) => JSON.parse(String(s)));
  } catch (e) {
    return [`does not parse: ${e.message}`];
  }
  const before = new Map(numbersIn(B, '').map((x) => [x.at, x.n]));
  const out = [];
  for (const { at, n } of numbersIn(T, '')) {
    const key = at || '(value)';
    if (!before.has(at)) out.push(`${key}: added (${n})`);
    else if (n > before.get(at)) out.push(`${key}: ${before.get(at)} -> ${n}`);
  }
  return out;
}

/**
 * The baselines a branch raises: `entries` = [{ path, base, tip }] (texts, null when absent). Only ratchet baselines
 * count. Pure. @returns {{ path: string, raises: string[] }[]}
 */
function raisedBaselines(entries = []) {
  const out = [];
  for (const e of entries ?? []) {
    if (!e || !isRatchetBaseline(e.path)) continue;
    const raises = ratchetRaises(e.base, e.tip);
    if (raises.length) out.push({ path: e.path, raises });
  }
  return out;
}

/** The text of the stop (or the override line) for raised baselines. */
function raisedBaselinesText(branch, raised, { allowGuard = false } = {}) {
  const list = raised.map((r) => `  ${r.path}: ${r.raises.slice(0, 10).join('; ')}${r.raises.length > 10 ? `; … ${r.raises.length - 10} more` : ''}`).join('\n');
  if (allowGuard) return `RATCHET BASELINE RAISED, OVERRIDDEN (--allow-guard) for ${branch}:\n${list}`;
  return (
    `\nRATCHET BASELINE: ${branch} raises counts in a ratchet baseline (*.baseline.json, counts that may only shrink):\n${list}\n\n` +
    'A lowered count merges by itself; a raised one is the owner\'s call. Read the diff (git diff HEAD...' +
    `${branch} -- <path>). Not intended: a fix round that lowers or keeps the count. Intended: merge with --allow-guard ` +
    '(logged as "guard-overridden"). Nothing was merged.'
  );
}

/**
 * The merge step (merge-track.mjs, before the merge; WIRE): reads each changed *.baseline.json at the fork point and at
 * the tip with git, and stops with exit 4 when one raises a count, unless --allow-guard (then one logged line).
 * Git trouble reading a version: treated as absent at that side (a raise is still found when the tip reads).
 * `git` (tests): (...args) => { status, stdout }, default a git child process in `cwd`; `exit` (tests): default process.exit.
 * @param {{ branch: string, tip: string, allowGuard?: boolean, cwd?: string, base?: string, log?: (row: object) => void,
 *   git?: (...args: string[]) => { status: number|null, stdout: string }, exit?: (code: number) => void }} o
 * @returns {{ path: string, raises: string[] }[]} the raised baselines (only returned with allowGuard, or by a test exit)
 */
function checkBaselinesAtMerge({ branch, tip, allowGuard = false, cwd = process.cwd(), base = 'HEAD', log = null, git = null, exit = (c) => process.exit(c) }) {
  if (typeof git !== 'function') {
    const { spawnSync } = require('child_process');
    git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  }
  const names = git('diff', '--name-only', '-z', '--no-renames', `${base}...${tip}`);
  if (names.status !== 0) return [];
  const changed = String(names.stdout).split('\0').filter((p) => p && isRatchetBaseline(p));
  if (!changed.length) return [];
  const fork = git('merge-base', base, tip);
  const forkSha = fork.status === 0 ? String(fork.stdout).trim() : base;
  const show = (rev, p) => {
    const r = git('show', `${rev}:${p}`);
    return r.status === 0 ? String(r.stdout) : null;
  };
  const raised = raisedBaselines(changed.map((p) => ({ path: p, base: show(forkSha, p), tip: show(tip, p) })));
  if (!raised.length) return [];
  if (!allowGuard) {
    console.error(raisedBaselinesText(branch, raised));
    exit(4);
    return raised;
  }
  console.log(raisedBaselinesText(branch, raised, { allowGuard: true }));
  if (typeof log === 'function')
    try {
      log({ time: new Date().toISOString(), event: 'guard-overridden', branch, baselines: raised.map((r) => r.path) });
    } catch {
      /* error-ignored: the override line above is printed; a missing log row loses only the record */
    }
  return raised;
}

module.exports = { isRatchetBaseline, mergeRatchet, ratchetRaises, raisedBaselines, raisedBaselinesText, checkBaselinesAtMerge };

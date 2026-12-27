// =============================================================
// lib/ratchetMerge.js: RATCHET-MERGE-1. A conflict in a ratchet baseline file (`*.baseline.json`: allowed counts per
// file, or a total `max`, that may only shrink) is resolved by a three-way merge of the values, never by hand.
// Pure logic, no git and no files, except raises and checkBaselinesAtMerge at the end (FRICTION-SMALL-1: the merge's
// check that a branch's baseline only lowers counts; it reads both versions with git; raises is its non-exiting core,
// which merge --batch also runs, AUD-B6-3).
//
// Why: on the night of 14.12 three tracks each lowered entries in the same baseline (rawQueueSeed.baseline.json); git
// saw edits on neighbouring lines as a conflict, so each merge stopped (6 conflicts, 2 guard overrides). The values
// themselves never disagree in a way a person has to decide:
//   - a key one side removed (a converted file) stays removed, also when the other side changed its value;
//   - a key one side added stays (that side's own change, as a clean git merge would keep it);
//   - a number both sides changed: both lowered gives the lower one (the stricter value, safe when both removed the
//     same hit); otherwise base plus both changes (a raise with a reason on one side and a lowering on the other are
//     both applied, so the count stays true);
//   - a `max` both sides raised, with a `reasons` list beside it: each raise counts, one both sides carry counts once
//     (mergeRaises);
//   - a list (reasons): what either side removed is removed, what either side added is added;
//   - a text both sides changed differently, or a key both sides added with different values: not a ratchet value,
//     resolved by hand ({ ok: false, reason }).
// The merged count is checked as before: the guard test that reads the baseline runs on the merged tree in the merge's
// test run, so a value that is too low there is red, never loosened here.
// Used by: merge-track.mjs resolveOne and the guard step before the merge (WIRE). Tested in tests/orchestrator/lib/__tests__/ratchetMerge.test.ts.
// =============================================================

/** A ratchet baseline file: `<name>.baseline.json` anywhere in the tree. */
// Case-insensitive (FRICTION-SMALL-1 round 2): a case-only rename (X.Baseline.JSON) is still a baseline.
const RATCHET_FILE = /(^|[\\/])[^\\/]+\.baseline\.json$/i;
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

/**
 * A total `max` both sides raised, with a `reasons` list beside it (PL-FINDING-537): both raises count, less what the two have in
 * common, which their new reasons tell (an entry for the same file is the same raise, whatever its words). The same number on both
 * sides, with no reason of its own on one of them, is one raise (RATCHET-MAIN-1: main already carries it). Null: not that case.
 */
function mergeRaises(b, o, t) {
  if (![b.max, o.max, t.max].every(Number.isFinite) || o.max <= b.max || t.max <= b.max) return null;
  if (![b, o, t].every((x) => Array.isArray(x.reasons))) return null;
  const idOf = (r) => (typeof r?.file === 'string' ? r.file : JSON.stringify(r));
  const known = new Set(b.reasons.map(idOf));
  const [inO, inT] = [o, t].map((x) => new Set(x.reasons.map(idOf).filter((id) => !known.has(id))));
  const shared = [...inO].filter((id) => inT.has(id)).length;
  if (o.max === t.max && (inO.size === shared || inT.size === shared)) return o.max;
  return o.max + t.max - b.max - Math.min(shared, o.max - b.max, t.max - b.max);
}

function mergeObject(b, o, t, at) {
  const out = {};
  const keys = [...Object.keys(o), ...Object.keys(t).filter((k) => !has(o, k))];
  for (const k of keys) {
    const inO = has(o, k);
    const inT = has(t, k);
    const where = at ? `${at}.${k}` : k;
    if (inO && inT) out[k] = (k === 'max' ? mergeRaises(b, o, t) : null) ?? mergeValue(has(b, k) ? b[k] : undefined, o[k], t[k], where);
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
// Round 2 (owner design decision 17.12, "As recommend"), so the class is closed rather than each spelling:
//   1. canonical form: the tip text must equal JSON.stringify(parsed, null, 2) + "\n" (LF, no BOM, keys in the order
//      written: the repo's baselines are written by hand and by JSON.stringify(x, null, 2), neither sorts keys). Duplicate
//      keys, a BOM, CRLF, other spacing or trailing text stop ("baseline not in canonical form"); a base that is not
//      canonical is only noted, the tip decides;
//   2. no moves: an added, deleted, renamed, copied or type-changed baseline (any case) stops, whatever its content;
//   3. the count comparison below (provably lower or equal) on top.

/** A byte order mark at the start of a text (a base that has one is parsed without it; the tip may not have one). */
const BOM_START = new RegExp('^\\ufeff');

/** The canonical text of a baseline value: the repo's writer format (2-space JSON, keys in their order, LF, final newline). */
const canonicalText = (v) => `${JSON.stringify(v, null, 2)}\n`;

/**
 * Why a baseline text is not in canonical form, or null when it is. A text that does not parse: null here (ratchetRaises
 * names that). Pure.
 * @param {string} s
 * @returns {string|null}
 */
function canonicalProblem(s) {
  const t = String(s ?? '');
  if (t.charCodeAt(0) === 0xfeff) return 'baseline not in canonical form (a BOM)';
  let v;
  try {
    v = JSON.parse(t);
  } catch {
    return null;
  }
  if (t === canonicalText(v)) return null;
  const detail = /\r/.test(t) ? 'CRLF line ends' : 'not JSON.stringify(value, null, 2) plus a newline (spacing, duplicate keys, a non-finite number or trailing text)';
  return `baseline not in canonical form (${detail})`;
}

/** Does a JSON value hold a number anywhere (a counted value)? */
function hasNumber(v) {
  if (typeof v === 'number') return true;
  if (Array.isArray(v)) return v.some(hasNumber);
  if (isObject(v)) return Object.values(v).some(hasNumber);
  return false;
}

/** A short name of a JSON value's kind, for a reason line. */
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : isObject(v) ? 'an object' : typeof v === 'string' ? 'text' : typeof v);

/** The key field list items are matched by ({ file, n } entries): the first of these every item has, unique, or null. */
const ITEM_KEYS = ['file', 'path', 'id', 'name'];
function itemKey(...lists) {
  for (const k of ITEM_KEYS) {
    const ok = lists.every((l) => {
      const seen = new Set();
      for (const x of l) {
        if (!isObject(x) || typeof x[k] !== 'string' || seen.has(x[k])) return false;
        seen.add(x[k]);
      }
      return true;
    });
    if (ok) return k;
  }
  return null;
}

/**
 * The walk of ratchetRaises: compares the tip value `t` with the base value `b` at `at`, pushing one line per value it
 * cannot prove is lower or equal. `counted`: the parent object held a count in the base (a counted map), so a new
 * entry there must carry a count; a new entry with no number in it cannot be proved lower, so it stops too.
 */
function compareCounts(b, t, at, out, counted) {
  const where = at || '(the file)';
  if (t === undefined) return; // removed: the tighter value
  if (b === undefined) {
    if (hasNumber(t)) out.push(`${where}: added (${JSON.stringify(t).slice(0, 60)})`);
    else if (counted) out.push(`${where}: a new entry without a count (${kindOf(t)}) in a counted map`);
    return;
  }
  if (typeof b === 'number') {
    if (typeof t !== 'number' || !Number.isFinite(t)) out.push(`${where}: was the count ${b}, is now ${kindOf(t)}`);
    else if (t > b) out.push(`${where}: ${b} -> ${t}`);
    return;
  }
  if (Array.isArray(b)) {
    if (!Array.isArray(t)) {
      if (hasNumber(b) || hasNumber(t)) out.push(`${where}: was a list with counts, is now ${kindOf(t)}`);
      return;
    }
    if (!hasNumber(b) && !hasNumber(t)) return; // a list of reasons: text, no count
    if (same(b, t)) return;
    if (b.every((x) => typeof x === 'number') && t.every((x) => typeof x === 'number')) {
      t.forEach((x, i) => compareCounts(b[i], x, `${at}[${i}]`, out, true));
      return;
    }
    const k = itemKey(b, t);
    if (!k) {
      out.push(`${where}: a list with counts changed and its items cannot be matched by ${ITEM_KEYS.join('/')}`);
      return;
    }
    const before = new Map(b.map((x) => [x[k], x]));
    for (const x of t) compareCounts(before.get(x[k]), x, `${at}[${k}=${x[k]}]`, out, true);
    return;
  }
  if (isObject(b)) {
    if (!isObject(t)) {
      if (hasNumber(b) || hasNumber(t)) out.push(`${where}: was an entry with counts, is now ${kindOf(t)}`);
      return;
    }
    const inner = hasNumber(b);
    for (const key of Object.keys(t)) compareCounts(has(b, key) ? b[key] : undefined, t[key], at ? `${at}.${key}` : key, out, inner);
    return;
  }
  // The base held text, a boolean or null: a count there now is new.
  if (hasNumber(t)) out.push(`${where}: was ${kindOf(b)}, is now a count (${JSON.stringify(t).slice(0, 60)})`);
}

/**
 * The values a baseline's new version cannot prove lower than its base version, as text lines ("files.a.js: 2 -> 3",
 * "max: added (4)"). Passes only: a number at the same path that is lower or equal, a removed entry, a text change
 * outside the counts (a reason is no count). Fails closed (FRICTION-SMALL-1 fix round 1, the class, not the spelling):
 * a raised number; a new number anywhere (a new entry, a rename: the same count under a new key); a count that became
 * text, null, an object or a list; a new entry without a count in a counted map; a list with counts whose items cannot
 * be matched by key (file/path/id/name; a plain number list is compared by position); a version that does not parse.
 * No base (a new baseline file): nothing to raise from, []. No tip (deleted): [].
 * @param {string|null} base the file at the fork point (null when the branch adds it)
 * @param {string|null} tip the file on the branch (null when the branch deletes it: nothing raised)
 * @returns {string[]}
 */
function ratchetRaises(base, tip) {
  if (base == null || tip == null) return [];
  // Round 2: the tip must be in canonical form (duplicate keys, a BOM, CRLF or trailing text could hide a raise).
  const form = canonicalProblem(tip);
  if (form) return [form];
  let B, T;
  try {
    [B, T] = [base, tip].map((s) => JSON.parse(String(s).replace(BOM_START, '')));
  } catch (e) {
    return [`does not parse: ${e.message}`];
  }
  const out = [];
  compareCounts(B, T, '', out, true);
  return out;
}

/**
 * RATCHET-MAIN-1: the raises of a branch measured against the current base tip (`main`) instead of its own fork point.
 * Why: the owner approves a raise and the orchestrator commits it on main first (17.12, e2eFiles max 360 -> 362); the
 * branch still shows 361 -> 362 against its fork, so the guard stopped a raise main already carries. Now, when the
 * branch raises against its fork, the merged result (mergeRatchet of fork, main and tip, the value the merge lands) is
 * compared with main: only a merged count above main's is a raise. Kept fail closed: a tip that is not canonical or does
 * not parse, no main text, or a merge mergeRatchet cannot resolve keeps the fork raises. Pure.
 * @param {string|null} base the file at the fork point
 * @param {string|null} main the file on the current base tip (null: unknown, the fork raises stand)
 * @param {string|null} tip the file on the branch
 * @returns {string[]}
 */
function raisesOverMain(base, main, tip) {
  const own = ratchetRaises(base, tip);
  if (!own.length || main == null || canonicalProblem(tip)) return own;
  const strip = (s) => String(s).replace(BOM_START, '');
  const m = mergeRatchet(strip(base), strip(main), tip);
  if (!m.ok) return own;
  return ratchetRaises(strip(main), canonicalText(JSON.parse(m.text)));
}

/**
 * The baselines a branch raises: `entries` = [{ path, base, tip, main? }] (texts, null when absent). Only ratchet
 * baselines count. With `main` (the current base tip's text, RATCHET-MAIN-1) a raise main already carries is none.
 * Pure. @returns {{ path: string, raises: string[] }[]}
 */
function raisedBaselines(entries = []) {
  const out = [];
  for (const e of entries ?? []) {
    if (!e || !isRatchetBaseline(e.path)) continue;
    const raises = e.main === undefined ? ratchetRaises(e.base, e.tip) : raisesOverMain(e.base, e.main, e.tip);
    if (raises.length) out.push({ path: e.path, raises });
  }
  return out;
}

/** RATCHET-YES-1: the one baseline a new file of an approved task may raise by itself (scripts/lib/e2eFiles.mjs BASELINE_REL). */
const E2E_BASELINE = 'tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json';
const TEST_FILE = /\.test\.(ts|mjs)$/;

/**
 * RATCHET-YES-1 (owner yes 27.12, FR-261): true when the only raise of the E2E file count is the new test files the
 * approved task names: max goes up, over the fork and over main alike, by exactly the number of new reasons entries, and
 * each entry has a reason and names a test file the branch adds and the task lists in new_files. A branch that also
 * deletes a test file keeps the stop (a rename is no new file). An added test file without an entry is not counted here:
 * whether it is an E2E file is for the guard test on the merged tree. Anything unread is false (fails closed). Pure.
 * @param {{ path: string, base: string, main: string|null, tip: string }} e
 * @param {{ status: string, path: string }[]} changes the branch's changes (no renames)
 * @param {object|null} task the queue's record of the branch's task
 */
function raisedByNewFiles(e, changes, task) {
  if (e.path !== E2E_BASELINE || e.main == null || !task || task.status === 'proposed' || !Array.isArray(task.new_files)) return false;
  let B, M, T;
  try {
    [B, M, T] = [e.base, e.main, e.tip].map((s) => JSON.parse(String(s).replace(BOM_START, '')));
  } catch {
    return false; // error-ignored: not read, so the raise stands and stops
  }
  if (![B, M, T].every((v) => isObject(v) && Number.isInteger(v.max) && Array.isArray(v.reasons))) return false;
  if (changes.some((c) => c.status === 'D' && TEST_FILE.test(c.path))) return false;
  const known = new Set([...B.reasons, ...M.reasons].map((r) => r?.file));
  const fresh = T.reasons.filter((r) => !known.has(r?.file));
  const n = fresh.length;
  if (!n || new Set(fresh.map((r) => r?.file)).size !== n) return false;
  const only = (raises, from) => raises.length === 1 && raises[0] === `max: ${from} -> ${from + n}`;
  if (!only(ratchetRaises(e.base, e.tip), B.max) || !only(raisesOverMain(e.base, e.main, e.tip), M.max)) return false;
  const added = new Set(changes.filter((c) => c.status === 'A' && TEST_FILE.test(c.path)).map((c) => c.path));
  const listed = new Set(task.new_files.map((f) => String(f).trim().replace(/\\/g, '/').replace(/^\.\//, '')));
  return fresh.every((r) => added.has(r?.file) && listed.has(r.file) && typeof r.reason === 'string' && r.reason.trim() !== '');
}

/** The queue's record of the task on `branch` (or with `id`), as merge-track.mjs finds it; null when it cannot be read. `read`: tests. */
function queueTask({ branch = null, id = null }, read = require('fs').readFileSync) {
  try {
    const file = require('path').join(require('./queueConfig.js').dataFolder(), 'queue.json');
    const { tasks } = require('./stateFile.js').parseJson(read(file, 'utf8'));
    return (branch ? tasks.find((o) => o.branch === branch) : null) ?? (id ? tasks.find((o) => o.id === id) : null) ?? null;
  } catch {
    return null; // error-ignored: no task known, so a raise stops as before
  }
}

/** The text of the stop (or the override line) for raised baselines. */
function raisedBaselinesText(branch, raised, { allowGuard = false } = {}) {
  const list = raised.map((r) => `  ${r.path}: ${r.raises.slice(0, 10).join('; ')}${r.raises.length > 10 ? `; … ${r.raises.length - 10} more` : ''}`).join('\n');
  if (allowGuard) return `RATCHET BASELINE RAISED, OVERRIDDEN (--allow-guard) for ${branch}:\n${list}`;
  return (
    `\nRATCHET BASELINE: ${branch} raises counts in a ratchet baseline, or they cannot be proved lower (*.baseline.json, counts that may only shrink):\n${list}\n\n` +
    'A lowered count merges by itself; a raised one is the owner\'s call. Read the diff (git diff HEAD...' +
    `${branch} -- <path>). Not intended: a fix round that lowers or keeps the count. Intended: ask the owner in chat, and on a yes merge with ` +
    '--allow-guard --owner-said "<the owner\'s line>" (logged as "guard-overridden"). Nothing was merged.'
  );
}

/** git's name-status letters for a baseline that moved (round 2: each one stops). */
const MOVE_WORD = { A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' };

/** The spawn options of the merge step's git calls: a time limit, so a hung git stops the merge (fail closed). */
function gitSpawnOptions(cwd = process.cwd(), timeoutMs = 60_000) {
  return { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs };
}

/**
 * cicd-RV62 (review tests#3 L1): the default git of raises: `spawn` (child_process.spawnSync; a test passes a fake) with
 * gitSpawnOptions, so the time limit is pinned where it is used.
 */
function defaultGit(cwd = process.cwd(), timeoutMs = 60_000, spawn = null) {
  const run = typeof spawn === 'function' ? spawn : require('child_process').spawnSync;
  return (...args) => run('git', args, gitSpawnOptions(cwd, timeoutMs));
}

/**
 * The merge step (merge-track.mjs, before the merge; WIRE): reads each changed *.baseline.json at the fork point and at
 * the tip with git, and stops with exit 4 when one raises a count, unless --allow-guard (then one logged line).
 * Fails closed (fix round 1): a diff git cannot give (an error or the time limit), a merge base it cannot find, or a
 * version of a modified baseline it cannot read stops like a raise, with the reason. Round 2: an added, deleted,
 * renamed, copied or type-changed baseline stops whatever its content, and the tip must be in canonical form.
 * The override row goes to `logFile` (the queue's time log, through lib/timeLogArchive.js) or to `log` (tests), with
 * the `track` (the task id from the branch, with `branchPrefix`) and `wave` fields of the other guard rows; a failed
 * write prints its error.
 * `git` (tests): (...args) => { status, stdout, error? }, default a git child process in `cwd` with a time limit;
 * `exit` (tests): default process.exit.
 * @param {{ branch: string, tip: string, allowGuard?: boolean, cwd?: string, base?: string, branchPrefix?: string,
 *   logFile?: string, log?: (row: object) => void, timeoutMs?: number,
 *   git?: (...args: string[]) => { status: number|null, stdout: string, error?: Error }, exit?: (code: number) => void }} o
 * @returns {{ path: string, raises: string[] }[]} the baselines that stopped (returned with allowGuard, or by a test exit)
 */
function checkBaselinesAtMerge({
  branch,
  tip,
  allowGuard = false,
  cwd = process.cwd(),
  base = 'HEAD',
  branchPrefix,
  logFile = null,
  log = null,
  timeoutMs = 60_000,
  git = null,
  exit = (c) => process.exit(c),
  taskOf = queueTask,
}) {
  let track = branch;
  try {
    track = require('./mergeGuard.js').taskIdFromBranch(branch, branchPrefix) ?? branch;
  } catch {
    /* error-ignored: the branch name stands in for the task id in the row */
  }
  const stops = raises({ tip, cwd, base, timeoutMs, git, branch, id: track, taskOf });
  if (!stops.length) return [];
  if (!allowGuard) {
    console.error(raisedBaselinesText(branch, stops));
    exit(4);
    return stops;
  }
  console.log(raisedBaselinesText(branch, stops, { allowGuard: true }));
  const row = { time: new Date().toISOString(), wave: track !== branch ? 'queue' : null, track, event: 'guard-overridden', branch, baselines: stops.map((r) => r.path) };
  try {
    if (typeof log === 'function') log(row);
    else if (logFile) require('./timeLogArchive.js').appendText(logFile, `${JSON.stringify(row)}\n`);
  } catch (e) {
    console.error(`  (could not log guard-overridden: ${e?.message ?? e})`);
  }
  return stops;
}

/**
 * AUD-B6-3 (audit bolk 6, 2.2): the non-exiting core of checkBaselinesAtMerge: the baselines `tip` raises against
 * `base` (or cannot prove lower, fail closed with the reason), as [{ path, raises }]. It prints nothing (a base that is
 * not canonical is noted with one line, as before), never exits and never logs, so `merge --batch` (cli/merge.mjs
 * batchFacts) can send a task that raises one solo, where the solo merge's own check asks as today.
 * RATCHET-YES-1: `branch` or `id` names the task whose new test files may raise the E2E file count (raisedByNewFiles);
 * without one every raise is reported. `taskOf` (tests): ({ branch, id }) => task or null, default the queue's record.
 * `git` (tests): (...args) => { status, stdout, error? }, default a git child process in `cwd` with a time limit.
 * @param {{ tip: string, cwd?: string, base?: string, timeoutMs?: number, branch?: string|null, id?: string|null,
 *   taskOf?: (x: { branch: string|null, id: string|null }) => object|null,
 *   git?: (...args: string[]) => { status: number|null, stdout: string, error?: Error }|null }} o
 * @returns {{ path: string, raises: string[] }[]}
 */
function raises({ tip, cwd = process.cwd(), base = 'HEAD', timeoutMs = 60_000, git = null, branch = null, id = null, taskOf = queueTask }) {
  if (typeof git !== 'function') git = defaultGit(cwd, timeoutMs);
  const failed = (r) => !r || r.error || r.status !== 0;
  const why = (r) => (r?.error ? r.error.message : `exit ${r?.status ?? '?'}`);
  const stops = [];
  const names = git('diff', '--name-status', '-z', '--no-renames', `${base}...${tip}`);
  if (failed(names)) stops.push({ path: '(the branch diff)', raises: [`git diff ${base}...${tip} failed (${why(names)}): the baselines could not be checked`] });
  else {
    // -z --name-status: "<status>\0<path>\0" pairs (no renames, so one path each).
    const parts = String(names.stdout).split('\0');
    const all = [];
    for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) all.push({ status: parts[i][0], path: parts[i + 1] });
    const changed = all.filter((c) => isRatchetBaseline(c.path));
    if (changed.length) {
      const fork = git('merge-base', base, tip);
      if (failed(fork)) stops.push({ path: '(the merge base)', raises: [`git merge-base ${base} ${tip} failed (${why(fork)}): the baselines could not be checked`] });
      else {
        const forkSha = String(fork.stdout).trim();
        const entries = [];
        for (const c of changed) {
          // Round 2, no moves: only a modified baseline is compared; an add, delete, rename or copy (D + A with
          // --no-renames, any case) or a type change stops, whatever its content.
          if (c.status !== 'M') {
            stops.push({ path: c.path, raises: [`${MOVE_WORD[c.status] ?? `changed with git status ${c.status}`}: a ratchet baseline is not added, deleted, renamed or copied by a track`] });
            continue;
          }
          const read = (rev) => {
            const r = git('show', `${rev}:${c.path}`);
            return failed(r) ? { error: `git show ${rev}:${c.path} failed (${why(r)})` } : { text: String(r.stdout) };
          };
          const b = read(forkSha);
          const t = read(tip);
          if (b.error || t.error) stops.push({ path: c.path, raises: [`${b.error ?? t.error}: cannot prove the counts are lower`] });
          else {
            // A base that is not canonical is noted, never a stop on its own: only the tip decides.
            const baseForm = canonicalProblem(b.text);
            if (baseForm) console.log(`NOTE ${c.path}: the base version is ${baseForm.replace(/^baseline /, '')}; the tip decides.`);
            // RATCHET-MAIN-1: a raise against the fork is measured again against the current base tip (main may
            // already carry it, owner-approved); a base version git cannot read keeps the fork raises (fail closed).
            let main = null;
            if (ratchetRaises(b.text, t.text).length) {
              const m = read(base);
              main = m.error ? null : m.text;
            }
            entries.push({ path: c.path, base: b.text, tip: t.text, main });
          }
        }
        // RATCHET-YES-1: the task is read only when the E2E file count is raised.
        const byNewFiles = (path) => path === E2E_BASELINE && raisedByNewFiles(entries.find((e) => e.path === path), all, branch || id ? taskOf({ branch, id }) : null);
        stops.push(...raisedBaselines(entries).filter((r) => !byNewFiles(r.path)));
      }
    }
  }
  return stops;
}

module.exports = {
  isRatchetBaseline,
  mergeRatchet,
  canonicalText,
  canonicalProblem,
  ratchetRaises,
  raisesOverMain,
  raisedBaselines,
  raisedBaselinesText,
  queueTask,
  gitSpawnOptions,
  defaultGit,
  raises,
  checkBaselinesAtMerge,
};

// =============================================================
// logic/fold.js: the fold check: may a waiting item be folded into a waiting host task, and how well does it fit?
//
// Design: plans/token-and-load-review-2026-12-10.md section 11 (FOLD-1, step 1 of 3). Pure functions only, no queue
// writes: foldBlockers (any one means a task of its own, never a fold), foldScore (the band and the reasons) and
// foldSuggestions (the best host per waiting item over the whole queue, plus the count per band). The command that
// prints them is `ravenseat fold --suggest` (cli/fold.mjs); it changes nothing.
//
// Bands, best first: highest (the item's files are inside the host's owned files), high (files overlap and the
// item's test pick is inside the host's), medium (overlap without the same pick, or the same reviewers, project and
// feature), low (shared identifiers in title and mission: a hint only), none. Section 11.2: highest and high would fold
// by default, medium is a suggestion, low and none stay tasks of their own.
//
// The test pick comes from outside (opts.pickOf), so this module stays pure: the command builds it from
// scripts/test-changed.mjs selectTests when the repo has that script. lib/logic/batch.js (the existing packer) is
// reused for the size target and is not changed.
//
// Not re-exported by lib/queueLogic.js (a new module, used by cli/fold.mjs only).
// Tested in lib/__tests__/fold.test.ts.
// =============================================================
'use strict';

const { openQuestion, isExternalRow, isBatched, hasMigr } = require('./base.js');
const { BATCH_MEASURE } = require('./batch.js');
const { norm } = require('./conflicts.js');
const { projectFor, hasLabel } = require('./projects.js');
const { WITHOUT_PROJECT, WITHOUT_FEATURE } = require('./base.js');
const { clientOf } = require('../taskFields.js');

/** Owned files after a fold must stay under this (measured: 7 or more files gives 46 % fix rounds, 1 to 3 gives 16 %). */
const FOLD_MAX_FILES = 7;
/** The item is "far more urgent" than the host when its priority score is above this many times the host's. */
const PRIORITY_GAP = 2;
/** Review weight per class: an item may only go into a host of the same or a higher weight. D+ never folds. */
const CLASS_RANK = { K: 1, U: 2, D: 3 };
/** The bands, best first. */
const FOLD_BANDS = ['highest', 'high', 'medium', 'low', 'none'];
/** What each band means for the fold (section 11.2). */
const BAND_ACTION = { highest: 'fold', high: 'fold', medium: 'suggest', low: 'own task', none: 'own task' };
/** Requirements that keep a task out of a cloud session (logic/cloud.js CLOUD_CLOSED keys). */
const CLOUD_CLOSED = new Set(['db', 'web', 'sources', 'local-files', 'unit']);
/** Shared identifiers in title and mission needed for the low band. */
const HINT_MIN = 2;

const contentMin = (o) => Number(o?.content_min ?? 30) || 0;
const list = (x) => (Array.isArray(x) ? x : []);
const ownedOf = (o) => [...new Set(list(o?.owned_files).map(norm).filter(Boolean))];

/** Is the file inside the owned entry (the same path, or under an entry that ends in "/")? */
function within(file, entry) {
  return file === entry || (entry.endsWith('/') && file.startsWith(entry));
}

/** The owned files after a fold: the host's, plus the item's that no host entry already covers. */
function foldedFiles(item, host) {
  const h = ownedOf(host);
  return [...h, ...ownedOf(item).filter((f) => !h.some((e) => within(f, e)))];
}

/**
 * Can the task run in a cloud session, judged from its own fields only (class, migrations, requires, the not-cloud
 * label, owner_db, shared_patch)? The same rules as logic/cloud.js cloudSuitable without the queue state.
 */
function cloudFit(o) {
  if (o?.class !== 'K' && o?.class !== 'U') return false;
  if (hasMigr(o ?? {})) return false;
  if (list(o?.requires).some((k) => CLOUD_CLOSED.has(k))) return false;
  if (hasLabel(o, 'not-cloud')) return false;
  return !list(o?.owner_db).length && !list(o?.shared_patch).length;
}

/** The open tasks' dependency map (id -> depends_on), done and cancelled left out. */
function depMap(tasks) {
  const open = new Map(list(tasks).filter((t) => t && t.status !== 'done' && t.status !== 'cancelled').map((t) => [t.id, t]));
  const m = new Map();
  for (const [id, t] of open) m.set(id, list(t.depends_on).filter((d) => open.has(d)));
  return m;
}

/**
 * Would folding `item` into `host` make a dependency cycle? The two become one node; a path from it back to itself
 * through any other task is a cycle (the item depending on something that must wait for the host, or the reverse).
 * A direct dependency between the two is no cycle: the order then holds inside the one track.
 */
function foldCycle(item, host, tasks) {
  const deps = depMap(tasks);
  const pair = new Set([item.id, host.id]);
  const start = [...list(item.depends_on), ...list(host.depends_on)].filter((d) => !pair.has(d) && deps.has(d));
  const seen = new Set();
  const stack = [...start];
  while (stack.length) {
    const x = stack.pop();
    if (seen.has(x)) continue;
    seen.add(x);
    for (const d of deps.get(x) ?? []) {
      if (pair.has(d)) return x;
      stack.push(d);
    }
  }
  return null;
}

/**
 * The blockers for folding `item` into `host` (section 11.2): any one means a task of its own. Each is
 * { code, text }; an empty list means the fold is allowed. opts: resolved (the resolved question ids), scoreOf (task ->
 * priority score; without it the priority rule is skipped), defaultClient (the client a task without one runs in).
 * @returns {{ code: string, text: string }[]}
 */
function foldBlockers(item, host, tasks = [], { resolved = [], scoreOf = null, defaultClient = null } = {}) {
  const out = [];
  const add = (code, text) => out.push({ code, text });
  if (!item || !host || item.id === host.id) {
    add('same', 'an item cannot fold into itself');
    return out;
  }
  // Host state: waiting only (a running agent has read its mission; review and done are closed).
  if (host.status !== 'waiting') add('host-state', `host ${host.id} is ${host.status}, not waiting`);
  else if (isExternalRow(host)) add('host-state', `host ${host.id} is outside the queue`);
  else if (isBatched(host)) add('host-state', `host ${host.id} is in the batch queue (never started alone)`);
  if (item.status !== 'waiting' && item.status !== 'proposed') add('item-state', `${item.id} is ${item.status}`);
  // Class: never into or out of D+; the item's review weight must not be above the host's.
  if (item.class === 'D+' || host.class === 'D+') add('class', 'D+ never folds (into or out of)');
  else {
    const ri = CLASS_RANK[item.class];
    const rh = CLASS_RANK[host.class];
    if (!ri || !rh) add('class', `unknown class (${item.class} into ${host.class})`);
    else if (ri > rh) add('class', `class ${item.class} into ${host.class} would lower the review the item gets`);
  }
  const [ti, th] = [item, host].map(require('../taskTypes.js').typeName);
  if (ti !== th) add('type', `type ${ti ?? '(none)'} against ${th ?? '(none)'}`);
  // Dependencies: no cycle.
  const via = foldCycle(item, host, tasks);
  if (via) add('cycle', `folding makes a dependency cycle through ${via}`);
  // Owner questions: none open on the item unless the host waits on the same one.
  const hostQ = new Set(openQuestion(host, resolved));
  const own = openQuestion(item, resolved).filter((q) => !hostQ.has(q));
  if (own.length) add('question', `${item.id} waits on ${own.join(', ')}, the host does not`);
  // Size after the fold: within the host class target, owned files under FOLD_MAX_FILES.
  const target = BATCH_MEASURE[host.class]?.max;
  const minutes = contentMin(item) + contentMin(host);
  if (target && minutes > target) add('size', `${minutes} content min after the fold, over the ${host.class} target ${target}`);
  const files = foldedFiles(item, host).length;
  if (files >= FOLD_MAX_FILES) add('files', `${files} owned files after the fold (under ${FOLD_MAX_FILES} allowed)`);
  // Priority: the item must not be far more urgent than the host.
  if (typeof scoreOf === 'function') {
    const si = Number(scoreOf(item)) || 0;
    const sh = Number(scoreOf(host)) || 0;
    if (si > PRIORITY_GAP * Math.max(sh, 0)) add('priority', `${item.id} scores ${si}, over ${PRIORITY_GAP}x the host's ${sh}`);
  }
  // Runner: the same client, the same cloud suitability, no second migration, no second hotspot patch.
  const ci = clientOf(item) ?? defaultClient;
  const ch = clientOf(host) ?? defaultClient;
  if (ci !== ch) add('runner', `client ${ci ?? '(default)'} against ${ch ?? '(default)'}`);
  // client_routes names who gets this task's code for review, so it never covers another task's (ROUTE-HELPERS-1).
  for (const o of [item, host]) if (Object.keys(o.client_routes ?? {}).length) add('runner', `${o.id} names the clients of its own reviews`);
  if (cloudFit(item) !== cloudFit(host)) add('runner', 'one can run in the cloud, the other cannot');
  if (hasMigr(item) && hasMigr(host)) add('runner', 'both have migrations (a second migration)');
  if (list(item.hotspot_patch).length && list(host.hotspot_patch).length) add('runner', 'both patch a hotspot (a second hotspot patch)');
  return out;
}

/** Identifier-like words (file names, setting keys, command names): a dot, slash, dash, underscore or camelCase. */
function hintTokens(o) {
  const text = [o?.title, typeof o?.mission === 'string' ? o.mission : ''].filter((x) => typeof x === 'string').join(' ');
  const out = new Set();
  for (const m of text.matchAll(/[A-Za-z][\w./-]*[\w]/g)) {
    const w = m[0].replace(/[./-]+$/, '');
    if (w.length < 4) continue;
    if (/[./_-]/.test(w) || /[a-z][A-Z]/.test(w)) out.add(w.toLowerCase());
  }
  // The task's own id is no shared identifier.
  out.delete(String(o?.id ?? '').toLowerCase());
  return out;
}

/** The reviewers a task needs, as a key: its class and its labels. */
const reviewKey = (o) => `${o?.class}|${[...new Set(list(o?.labels))].sort().join(',')}`;

/**
 * How well `item` fits `host` (section 11.2 score), regardless of blockers. opts: pickOf (task -> { mode, tests } or
 * null, from scripts/test-changed.mjs), register (projects, for projectFor).
 * @returns {{ band: string, score: number, reasons: string[], overlap: number, subset: boolean, samePick: boolean|null }}
 */
function foldScore(item, host, { pickOf = null, register = null } = {}) {
  const fi = ownedOf(item);
  const fh = ownedOf(host);
  const reasons = [];
  const covered = fi.filter((f) => fh.some((e) => within(f, e)));
  const subset = fi.length > 0 && covered.length === fi.length;
  const shared = fi.filter((f) => fh.some((e) => within(f, e) || within(e, f))).length;
  const union = foldedFiles(item, host).length;
  const overlap = union ? shared / union : 0;
  let score = 0;
  if (subset) {
    score += 100;
    reasons.push(`files inside ${host.id}'s owned files`);
  } else if (shared) {
    score += Math.round(overlap * 40);
    reasons.push(`files overlap ${shared}/${union}`);
  }
  // Same test pick: only asked when the files overlap without a subset (a subset is the best band already).
  let samePick = null;
  if (!subset && shared && typeof pickOf === 'function') {
    const pi = pickOf(item);
    const ph = pickOf(host);
    if (pi && ph) {
      // A host whose pick is the whole suite already runs every test the item could pick; an item with a full pick
      // under a host with a partial one would widen the host's gate.
      const hs = new Set(ph.tests ?? []);
      samePick = ph.mode === 'full' || (pi.mode !== 'full' && (pi.tests ?? []).every((t) => hs.has(t)));
      if (samePick) {
        score += 30;
        reasons.push(
          ph.mode === 'full'
            ? `same test pick (${host.id} runs the full suite)`
            : `same test pick (${(pi.tests ?? []).length} of the host's ${hs.size} test files)`,
        );
      }
    }
  }
  const sameReview = reviewKey(item) === reviewKey(host);
  const pi = projectFor(item, register);
  const sameProject = pi !== WITHOUT_PROJECT && pi === projectFor(host, register);
  const sameFeature = !!item.feature && item.feature !== WITHOUT_FEATURE && item.feature === host.feature;
  const sameDomain = !!item.domain && item.domain === host.domain;
  if (sameReview) score += 10;
  if (sameProject) score += 10;
  if (sameFeature) score += 10;
  if (sameDomain) score += 5;
  const ti = hintTokens(item);
  const hints = [...hintTokens(host)].filter((w) => ti.has(w)).sort();
  score += Math.min(hints.length, 5) * 2;

  let band = 'none';
  if (subset) band = 'highest';
  else if (shared && samePick) band = 'high';
  else if (shared || (sameReview && sameProject && sameFeature)) band = 'medium';
  else if (hints.length >= HINT_MIN) band = 'low';
  if (band === 'medium' && !shared) reasons.push(`same reviewers, project ${pi} and feature ${item.feature}`);
  else {
    const same = [sameReview && 'reviewers', sameProject && 'project', sameFeature && 'feature'].filter(Boolean);
    if (same.length && band !== 'none') reasons.push(`same ${same.join(', ')}`);
  }
  if (band === 'low') reasons.push(`shared names: ${hints.slice(0, 4).join(', ')}`);
  return { band, score, reasons, overlap: Math.round(overlap * 100) / 100, subset, samePick };
}

const bandRank = (b) => FOLD_BANDS.indexOf(b);

/**
 * The best host per waiting item over the queue: every waiting task is an item, every other waiting task a possible
 * host; a host with a blocker is skipped, the rest are ranked by band and then score. Pure: reads `queue`, changes
 * nothing. opts as foldBlockers and foldScore.
 * @returns {{ rows: { id: string, host: string|null, band: string, score: number, reasons: string[],
 *   blocked: number, blockerCodes: Record<string, number> }[], counts: Record<string, number>, waiting: number }}
 */
function foldSuggestions(queue, opts = {}) {
  const tasks = list(queue?.tasks);
  const resolved = queue?.resolved ?? [];
  const waiting = tasks.filter((t) => t && t.status === 'waiting' && !isExternalRow(t));
  const rows = [];
  for (const item of waiting) {
    let best = null;
    let blocked = 0;
    const blockerCodes = {};
    for (const host of waiting) {
      if (host.id === item.id) continue;
      const s = foldScore(item, host, { ...opts, pickOf: null });
      // Blockers are checked only for a host with some fit, so the count stays readable.
      if (s.band === 'none') continue;
      const b = foldBlockers(item, host, tasks, { ...opts, resolved });
      if (b.length) {
        blocked += 1;
        for (const x of b) blockerCodes[x.code] = (blockerCodes[x.code] ?? 0) + 1;
        continue;
      }
      const full = opts.pickOf ? foldScore(item, host, opts) : s;
      if (!best || bandRank(full.band) < bandRank(best.band) || (full.band === best.band && full.score > best.score))
        best = { host: host.id, ...full };
    }
    rows.push({
      id: item.id,
      host: best?.host ?? null,
      band: best?.band ?? 'none',
      score: best?.score ?? 0,
      reasons: best?.reasons ?? [],
      samePick: best?.samePick ?? null,
      blocked,
      blockerCodes,
    });
  }
  const counts = Object.fromEntries(FOLD_BANDS.map((b) => [b, rows.filter((r) => r.band === b).length]));
  return { rows, counts, waiting: waiting.length };
}

module.exports = {
  FOLD_MAX_FILES,
  PRIORITY_GAP,
  CLASS_RANK,
  FOLD_BANDS,
  BAND_ACTION,
  cloudFit,
  foldedFiles,
  foldCycle,
  foldBlockers,
  foldScore,
  foldSuggestions,
};

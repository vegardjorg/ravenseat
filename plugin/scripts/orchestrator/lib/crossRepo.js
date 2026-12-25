// =============================================================
// crossRepo.js: depends_on entries that name a task in ANOTHER repo's queue, `<repo>:<id>` (XREPO-DEP-1, issue 12).
//
// A project split across several repos runs one queue per repo. The setting `repos` in queue.config.json maps short
// names to the other repos' folders, relative to this repo's root: { "repo-b": "../repo-b" }. A task may then list
// "repo-b:T-012" in depends_on next to plain ids (a plain id never holds a colon, logic/validate.js). The entry counts as
// met only when that task is done in repo-b's queue.
//
// READ ONLY: the other repo's queue.config.json is read for its dataFolder (default scripts/.queue, its .ravenseat/
// layout too, projectRoot.configHome), then <dataFolder>/queue.json and its archive (lib/queueArchive.js; done tasks
// move there). Only { id -> status } is kept, never a title or mission, so no text of the other repo reaches logs or
// the board. Nothing in the other repo is ever written, and no lock is taken (a half-written file is just unreadable
// for one round: the task waits). The `repos` paths are resolved from this repo's main tree, never from cwd.
// SAFE SIDE: a repo name not in `repos`, a missing folder, a missing or unreadable config or queue file, or an id the
// other queue does not know (neither as a task nor in its `archived` list) all keep the task waiting, with one reason
// line. Never "met" on doubt.
// CACHE: blockers are computed for every card on every board refresh, so a read is kept for CACHE_MS per queue file.
//
// Used by: logic/conflicts.js (blockerParts, blockerFromConfig), logic/validate.js (unknown repo name at add/edit,
// errorsFromConfig), cli/tasks.mjs (lite add --depends), queueDiagnose.js (no "unknown dependency" finding for a repo
// entry), queue-board/board/panel.js (a repo entry is a label, not a card button).
// Tested in: tests/orchestrator/lib/__tests__/crossRepo.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Strict syntax: a repo name is lower case, and the id after the colon must start with a letter or digit, so a Windows
// path such as C:\x never parses as an entry; local ids never hold a colon (logic/validate.js).
const REPO = '[a-z0-9][a-z0-9._-]{0,31}';
const ID = '[A-Za-z0-9][A-Za-z0-9._-]{0,40}';
const REPO_DEP = new RegExp(`^(${REPO}):(${ID})$`);
const CACHE_MS = 2000;
const cache = new Map();

/** `repo-b:T-012` -> { repo: 'repo-b', id: 'T-012' }; anything else (a plain id included) -> null. */
function parseRepoDep(dep) {
  const m = REPO_DEP.exec(String(dep ?? ''));
  return m ? { repo: m[1], id: m[2] } : null;
}

/**
 * Does this depends_on entry name another repo's task? Strict, the same rule as parseRepoDep (review r0 L2): a text
 * with a colon that does not parse (`C:\x`, `Repo:T-1`) is not a repo entry, so it stays a local id that no task has
 * and waits as "depends on unknown" (blockerParts), and add/edit refuse it (repoDepErrors, through looksLikeRepoDep).
 */
const isRepoDep = (dep) => parseRepoDep(dep) !== null;

/** Any text with a colon: the entries repoDepErrors checks, so a malformed `<repo>:<id>` gets its own error. */
const looksLikeRepoDep = (dep) => typeof dep === 'string' && dep.includes(':');

/** The `repos` map from a config, only string values; {} when unset or not an object. */
function reposOf(config) {
  const r = config?.repos;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return {};
  return Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === 'string' && v.trim()));
}

/** The known repo names as one text for an error: "a, b" or "none (set repos in queue.config.json)". */
function knownText(repos) {
  const names = Object.keys(repos);
  return names.length ? names.join(', ') : 'none (set repos in queue.config.json)';
}

/**
 * The add/edit errors for depends_on entries with a colon: a malformed one, or a repo name not in `repos` (with the
 * list of known names). [] when all are fine.
 * @param {{ depends_on?: unknown }} o the task
 * @param {Record<string,string>} repos reposOf(config)
 */
function repoDepErrors(o, repos) {
  const out = [];
  for (const dep of Array.isArray(o?.depends_on) ? o.depends_on : []) {
    if (!looksLikeRepoDep(dep)) continue;
    const p = parseRepoDep(dep);
    if (!p) out.push(`depends_on ${dep} is not <repo>:<id>`);
    else if (!Object.hasOwn(repos, p.repo))
      out.push(`depends_on ${dep} names unknown repo ${p.repo} (known repos: ${knownText(repos)})`);
  }
  return out;
}

function readJson(f, file) {
  return JSON.parse(String(f.readFileSync(file, 'utf8')).replace(/^\uFEFF/, ''));
}

/** mtime in ms, or null when the file is not there. */
function mtimeOf(f, file) {
  try {
    return f.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** Only { id -> status } from a task list: no title, mission or other text of the other repo is kept. */
function addStatuses(map, tasks) {
  for (const t of Array.isArray(tasks) ? tasks : [])
    if (t && typeof t.id === 'string' && typeof t.status === 'string' && !map.has(t.id)) map.set(t.id, t.status);
}

/**
 * Reads the other repo's task statuses (read-only): queue.json first, then its `archived` { id: status } list and
 * its archive (lib/queueArchive.js moves done tasks there after history.archiveDoneAfterDays, one file per month).
 * { statuses: Map<id, status> } or { error: '<why, one short phrase>' }. Cached per queue file while the mtimes of
 * queue.json and queue-archive.json are unchanged and for at most CACHE_MS (an archive step writes queue.json too).
 * @param {string} folder the other repo's root (absolute)
 */
function readOtherQueue(folder, { fs: f = fs, now = Date.now() } = {}) {
  let stat = null;
  try {
    stat = f.statSync(folder);
  } catch {
    stat = null;
  }
  if (!stat?.isDirectory?.()) return { error: `folder ${folder} not found` };
  const home = require('./projectRoot.js').configHome(folder, { fs: f });
  if (!home.exists) return { error: 'no queue.config.json there' };
  let config;
  try {
    config = readJson(f, home.configFile);
  } catch {
    return { error: 'its queue.config.json cannot be read' };
  }
  const data = typeof config?.dataFolder === 'string' && config.dataFolder.trim() ? config.dataFolder : 'scripts/.queue';
  const file = path.resolve(folder, data, 'queue.json');
  const QA = require('./queueArchive.js');
  const stamp = `${mtimeOf(f, file)}|${mtimeOf(f, QA.archiveFile(path.dirname(file)))}`;
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp && now - hit.at < CACHE_MS) return hit.value;
  let value;
  try {
    const queue = readJson(f, file);
    if (!queue || typeof queue !== 'object' || !Array.isArray(queue.tasks)) value = { error: 'its queue.json has no task list' };
    else {
      const statuses = new Map();
      addStatuses(statuses, queue.tasks);
      const archived = queue.archived && typeof queue.archived === 'object' ? queue.archived : {};
      for (const [id, s] of Object.entries(archived)) if (typeof s === 'string' && !statuses.has(id)) statuses.set(id, s);
      // The archive adds what the `archived` list lacks; a missing or broken archive only means fewer known ids (an id
      // found nowhere is "unknown", never "done"). readFresh keeps nothing, so none of the other repo's text stays here.
      addStatuses(statuses, QA.readFresh(path.dirname(file), { fsImpl: f }).tasks);
      value = { statuses };
    }
  } catch {
    value = { error: 'its queue.json cannot be read' };
  }
  cache.set(file, { at: now, stamp, value });
  return value;
}

/**
 * The folder a `repos` path points to, resolved from the MAIN tree of this repo (lib/projectRoot.js roots().main, the
 * same from every worktree), never from cwd or a worktree folder. `root` overrides (tests).
 */
function repoFolder(rel, root) {
  const base = root ?? require('./projectRoot.js').roots().main;
  return path.resolve(base, rel);
}

/** Forgets the cached reads (tests, and a caller that must see a change at once). */
function clearCache() {
  cache.clear();
}

/**
 * The blocker for one `<repo>:<id>` entry, or null when that task is done in the other repo's queue.
 * Shape as logic/conflicts.js blockerParts: { type: 'depends_on', id, repo, status, text }.
 * @param {string} dep the depends_on entry
 * @param {{ root?: string, repos?: Record<string,string>, fs?: typeof fs, now?: number }} o
 */
function repoDepBlocker(dep, { root, repos = {}, fs: f = fs, now } = {}) {
  const p = parseRepoDep(dep);
  const block = (status, why) => ({
    type: 'depends_on',
    id: dep,
    repo: p?.repo ?? null,
    status,
    text: `waiting on ${dep} (${why})`,
  });
  if (!p) return block(null, 'not <repo>:<id>');
  if (!Object.hasOwn(repos, p.repo)) return block(null, `${p.repo} is not in repos in queue.config.json`);
  const folder = repoFolder(repos[p.repo], root);
  const r = readOtherQueue(folder, { fs: f, now });
  if (r.error) return block(null, `cannot read ${p.repo}'s queue: ${r.error}`);
  const status = r.statuses.get(p.id);
  // Only done counts; cancelled, or any other status, waits.
  if (status === 'done') return null;
  if (typeof status !== 'string') return block(null, `unknown task in ${p.repo}`);
  return block(status, status);
}

/**
 * The lookup a pure caller (logic/conflicts.js blockerParts) takes instead of reading files itself: every `<repo>:<id>`
 * entry in the tasks' depends_on -> its blocker, or null when met. Read once per call (and cached across calls).
 * @param {{ depends_on?: unknown }[]} tasks
 * @param {{ root?: string, repos?: Record<string,string>, fs?: typeof fs, now?: number }} o as repoDepBlocker
 * @returns {Map<string, object|null>}
 */
function repoDepLookup(tasks, o = {}) {
  const out = new Map();
  for (const t of Array.isArray(tasks) ? tasks : [])
    for (const dep of Array.isArray(t?.depends_on) ? t.depends_on : [])
      if (isRepoDep(dep) && !out.has(dep)) out.set(dep, repoDepBlocker(dep, o));
  return out;
}

/**
 * The blocker for one `<repo>:<id>` entry with the repos and root taken from a config (queueConfig.config(), whose
 * `root` is the main tree): the one call logic/conflicts.js blockerParts makes. null when met.
 */
function blockerFromConfig(dep, config, o = {}) {
  return repoDepBlocker(dep, { ...o, root: o.root ?? config?.root, repos: reposOf(config) });
}

/** repoDepErrors with the repos from a config: the one call logic/validate.js validate makes. */
function errorsFromConfig(task, config) {
  return repoDepErrors(task, reposOf(config));
}

module.exports = {
  parseRepoDep,
  isRepoDep,
  looksLikeRepoDep,
  blockerFromConfig,
  errorsFromConfig,
  reposOf,
  repoDepErrors,
  readOtherQueue,
  repoFolder,
  repoDepBlocker,
  repoDepLookup,
  clearCache,
  CACHE_MS,
};

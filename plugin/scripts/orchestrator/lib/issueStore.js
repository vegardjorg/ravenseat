// =============================================================
// issueStore.js: the one local store of issues from every source (GitHub and plugins), issues/issue-store.json under the
// data folder. Never committed, and written only by cli/issues.mjs through updateStore.
//
// The file is DATA: every field is rebuilt and cleaned on read, a GitHub link is built from the repo and the number, and a
// failure is worded from a fixed table, so no text a reporter or a plugin wrote reaches the pulse. The body is never in it.
// GitHub's old file (issues/poll.json) is read while there is no usable store, and is never changed or removed.
// Pure except readStore and updateStore. Which sources are on, and how often: lib/issueSources.js.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const GI = require('./githubIssues.js');
const IL = require('./issueLink.js');
const { parseJson } = require('./stateFile.js');

const VERSION = 1;
const STORE_FILE = 'issue-store.json';
const GITHUB = 'github';
/** At most this many items are kept per source; closed ones go first. */
const ITEMS_MAX = 1000;
const URL_MAX = 500;
const AUTHOR_MAX = 80;
const PLACES_MAX = 5;

const STATES = Object.freeze(['new', 'later', 'dismissed', 'imported']);
const TYPES = Object.freeze(['security', 'bug', 'wish', 'question']);
const SEVERITIES = Object.freeze(['high', 'medium', 'low']);
const STATUSES = Object.freeze(['real', 'already-fixed', 'unclear', 'not-ours']);
const SUMMARY_MAX = 200;
const TASK_MAX = 600;
/** The title of an issue whose own title has nothing that can be shown: it is listed, not left out. */
const NO_TITLE = '(a title that cannot be shown)';
const VERDICTS = Object.freeze(['yes', 'maybe', 'no', 'no-direction']);
const SIZES = Object.freeze(['small', 'medium', 'large']);

/** A source's id: `github`, or the plugin's name (lib/pluginManifest.js NAME). */
const SOURCE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** An item's key at its source. It is an argument on the command line, so it never starts with "-". */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._#/-]{0,79}$/;
/**
 * A place in the code: a relative path and a line. The path has what real file names have (routes/+page.svelte, [...slug].ts, letters
 * of any language), no step up, and nothing that Windows refuses in a name, that shows nothing, or that ends a code span.
 */
const PLACE = /^(?!\/)(?!(?:[^:]*\/)?\.\.[/:])[^\p{C}\p{Zl}\p{Zp}\\:*?"<>|`]{1,200}:\d{1,7}$/u;
/** The main commit a check read the code at. */
const COMMIT = /^[0-9a-f]{7,40}$/i;
/** The sha256 of the text a check read. */
const HASH = /^[0-9a-f]{64}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = (v, list) => (list.includes(v) ? v : null);
const idOf = (source, key) => `${source}:${key}`;

/**
 * The sources whose issues are read directly, with no check (issues.check.trusted). A setting that is not a list trusts none.
 * Trust follows the id: another repo behind `origin`, or another plugin of the same name, has it too.
 */
function trustedSources(config) {
  const list = config?.issues?.check?.trusted;
  return Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === 'string' && SOURCE.test(id)))] : [];
}
/** Does the user trust this source? Everything that checks, marks or imports an issue asks this one function. */
const isTrusted = (config, source) => trustedSources(config).includes(source);
/** Those of these sources whose issues are checked. */
const checkedSources = (config, sources) => sources.filter((id) => !isTrusted(config, id));

/** A title as it is stored, never empty. Cleaned twice: a cut through an emoji leaves half of it, which only the next cleaning takes. */
const titleOf = (t) => GI.cleanTitle(GI.cleanTitle(t)) || NO_TITLE;

/** One line of someone else's text: no control or invisible characters, no secrets, cut at max. */
const text = (v, max) => (typeof v === 'string' ? GI.cleanLine(v, max) : '');

/** An http(s) link without a user name or password in it, or null. */
function cleanUrl(v) {
  if (typeof v !== 'string' || v.length > URL_MAX) return null;
  let u;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password && u.href.length <= URL_MAX ? u.href : null;
}

/**
 * What a check found (lib/issueCheck.js), or null for no check. Each value is measured before it is cleaned: one that is too
 * long, unknown or of another kind is left out and makes the item unclear, never cut without a word. A suspicious one keeps
 * nothing the model wrote, and what is not a plain true or false there counts as suspicious. titleChanged: the issue had another
 * title at its source when it was read; a check without the word has none.
 */
function cleanCheck(v) {
  if (!isObject(v)) return null;
  const read = {
    at: GI.isoOrNull(v.at),
    commit: typeof v.commit === 'string' && COMMIT.test(v.commit) ? v.commit : null,
    readAll: v.readAll === true,
    textHash: typeof v.textHash === 'string' && HASH.test(v.textHash) ? v.textHash : null,
    ...(v.titleChanged === true ? { titleChanged: true } : {}),
  };
  if (v.suspicious !== undefined && v.suspicious !== false) return { ...read, type: null, severity: null, suspicious: true, status: 'unclear', places: [], summary: '', task: '' };
  let ok = read.at !== null;
  const take = (good, value, none) => {
    if (good) return value;
    ok = false;
    return none;
  };
  const short = (t, max) => take(t === undefined || (typeof t === 'string' && t.length <= max), text(t, max), '');
  const all = Array.isArray(v.places) ? v.places : [];
  const places = all.filter((p) => typeof p === 'string' && PLACE.test(p)).slice(0, PLACES_MAX);
  take((v.places === undefined || Array.isArray(v.places)) && places.length === all.length);
  const out = {
    ...read,
    type: take(TYPES.includes(v.type), v.type, null),
    severity: take(v.severity == null || SEVERITIES.includes(v.severity), v.severity ?? null, null),
    suspicious: false,
    status: take(STATUSES.includes(v.status), v.status, 'unclear'),
    places,
    summary: short(v.summary, SUMMARY_MAX),
    task: short(v.task, TASK_MAX),
  };
  return ok && !(out.status === 'already-fixed' && !places.length) ? out : { ...out, status: 'unclear' };
}

/**
 * What an assessment (lib/issueAssess.js) said of an item with this check, or null. Only a wish has a verdict: a bug, a question
 * or a security item keeps at most the item it may be the same as, whatever the file says, so no answer can lower one. A
 * suspicious item has none, and a wish whose verdict is not one of the values is not assessed. A `why` that is too long is left out.
 */
function cleanAssess(v, check) {
  if (!isObject(v) || !check || check.suspicious) return null;
  const at = GI.isoOrNull(v.at);
  if (!at) return null;
  const [source, ...key] = typeof v.duplicateOf === 'string' ? v.duplicateOf.split(':') : [''];
  const duplicateOf = SOURCE.test(source) && KEY.test(key.join(':')) ? v.duplicateOf : null;
  if (check.type !== 'wish') return { at, verdict: null, why: '', size: null, duplicateOf, decision: null };
  const verdict = oneOf(v.verdict, VERDICTS);
  if (!verdict) return null;
  const why = typeof v.why === 'string' && v.why.length <= SUMMARY_MAX ? text(v.why, SUMMARY_MAX) : '';
  return { at, verdict, why, size: oneOf(v.size, SIZES), duplicateOf, decision: text(v.decision, 120) || null };
}

/** One item rebuilt field by field, or null. repo: the GitHub repo its link is built from. */
function cleanItem(v, repo = null) {
  if (!isObject(v) || !SOURCE.test(v.source ?? '') || typeof v.key !== 'string' || !KEY.test(v.key)) return null;
  const github = v.source === GITHUB;
  if (github && !/^[1-9]\d{0,8}$/.test(v.key)) return null;
  if (typeof v.title !== 'string') return null;
  const title = titleOf(v.title);
  const importedAs = typeof v.importedAs === 'string' && GI.IMPORTED_ID.test(v.importedAs) ? v.importedAs : null;
  const state = oneOf(v.state, STATES) ?? 'new';
  const check = cleanCheck(v.check);
  return {
    source: v.source,
    key: v.key,
    url: github ? (repo ? (IL.issueView({ repo, number: Number(v.key) })?.url ?? null) : null) : cleanUrl(v.url),
    title,
    labels: GI.cleanLabels(v.labels),
    author: github ? GI.cleanLogin(v.author) : text(v.author, AUTHOR_MAX) || null,
    createdAt: GI.isoOrNull(v.createdAt),
    updatedAt: GI.isoOrNull(v.updatedAt),
    open: v.open === true,
    firstSeenAt: GI.isoOrNull(v.firstSeenAt),
    state: state === 'imported' && !importedAs ? 'later' : state,
    importedAs: state === 'imported' ? importedAs : null,
    check,
    assess: cleanAssess(v.assess, check),
  };
}

const emptyStore = () => ({ version: VERSION, kickedAt: null, sources: {}, items: {} });
const emptySource = () => ({ repo: null, fetchedAt: null, lastTry: null, lastError: null, every: null, unread: 0 });

/** One source's row rebuilt. every: the interval the user chose for a plugin, or null. */
function cleanSource(id, v) {
  const e = isObject(v?.lastError) ? v.lastError : null;
  return {
    repo: id === GITHUB && IL.goodRepo(v?.repo) ? v.repo : null,
    fetchedAt: GI.isoOrNull(v?.fetchedAt),
    lastTry: GI.isoOrNull(v?.lastTry),
    lastError: e ? { kind: failureKind(id, e.kind), at: GI.isoOrNull(e.at), shown: e.shown === true } : null,
    every: id !== GITHUB && everyMinutes(v?.every) ? v.every : null,
    unread: Number.isInteger(v?.unread) && v.unread > 0 ? v.unread : 0,
  };
}

/** The store file's text as a store, or null when it is not one (then the caller falls back to GitHub's old file). */
function parseStore(raw) {
  let j;
  try {
    j = parseJson(String(raw ?? ''));
  } catch {
    return null;
  }
  if (!isObject(j) || !isObject(j.sources) || !isObject(j.items)) return null;
  const out = emptyStore();
  out.kickedAt = GI.isoOrNull(j.kickedAt);
  for (const [id, v] of Object.entries(j.sources)) if (SOURCE.test(id) && isObject(v)) out.sources[id] = cleanSource(id, v);
  for (const [id, v] of Object.entries(j.items)) {
    const one = cleanItem(v, out.sources[GITHUB]?.repo ?? null);
    if (one && idOf(one.source, one.key) === id) out.items[id] = one;
  }
  // A suspicious item is never named as the one another looks like, also when it was found so after the assessment.
  for (const x of Object.values(out.items)) {
    const other = x.assess?.duplicateOf;
    if (other && (!Object.hasOwn(out.items, other) || out.items[other].check?.suspicious)) x.assess.duplicateOf = null;
  }
  return out;
}

/** GitHub's old poll file as a store: dismissed and imported stay so, seen becomes later. */
function fromPollFile(raw) {
  const old = GI.parseStore(raw);
  const out = emptyStore();
  out.kickedAt = old.kickedAt ?? null;
  out.sources[GITHUB] = cleanSource(GITHUB, old);
  for (const x of Object.values(old.issues)) {
    const state = x.imported ? 'imported' : x.dismissed ? 'dismissed' : x.seen ? 'later' : 'new';
    const one = cleanItem({ ...x, source: GITHUB, key: String(x.number), state, importedAs: x.imported }, old.repo);
    if (one) out.items[idOf(GITHUB, one.key)] = one;
  }
  return out;
}

/** A file's text, null when it does not exist. Any other error is thrown: a file that is only locked is not an empty one. */
function textOf(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

/** The store of a data folder. A missing or broken file is rebuilt from GitHub's old one. Throws when a file cannot be read. */
function readStore(folder) {
  const dir = path.join(folder, GI.BODY_DIR);
  const own = textOf(path.join(dir, STORE_FILE));
  const store = own === null ? null : parseStore(own);
  if (store) return store;
  const old = textOf(path.join(dir, GI.POLL_FILE));
  return old === null ? emptyStore() : fromPollFile(old);
}

/**
 * One short read-change-write under the store lock. fn gets the store as it is then and returns the new one, or null to
 * write nothing. A fetch never runs inside: callers fetch first, so a mark made meanwhile is kept.
 */
function updateStore(folder, fn, { lockWaitMs } = {}) {
  return require('./store/index.js')
    .openStore({ folder, ...(lockWaitMs != null ? { lockWaitMs } : {}) })
    .withLock(() => {
      const next = fn(readStore(folder)) ?? null;
      if (next) require('./store/fileBackend.js').writeJson(path.join(folder, GI.BODY_DIR, STORE_FILE), next);
      return next;
    });
}

// ---- Intervals ---------------------------------------------------------------------------------------------------------

const EVERY_UNIT = Object.freeze({ m: 1, h: 60, d: 1440 });
/** "30m", "3h" or "2d" in minutes (1 minute to 30 days), or null. */
function everyMinutes(v) {
  const m = typeof v === 'string' ? /^([1-9]\d{0,3})([mhd])$/.exec(v) : null;
  const n = m ? Number(m[1]) * EVERY_UNIT[m[2]] : 0;
  return n >= 1 && n <= 43_200 ? n : null;
}

// ---- Failures ------------------------------------------------------------------------------------------------------------

/** What went wrong with a plugin, in our own words. */
const PLUGIN_FAILURES = Object.freeze({
  script: 'its script is missing, or is a link',
  timeout: 'it did not answer in time',
  exit: 'its script stopped with an error',
  answer: 'it answered something that is not an issue list',
  other: 'it could not be run',
});

/** A kind the source's table knows, else 'other'. */
function failureKind(id, kind) {
  if (id === GITHUB) return GI.failureKind(kind);
  return typeof kind === 'string' && Object.hasOwn(PLUGIN_FAILURES, kind) ? kind : 'other';
}

/** A source's last failure in our own words: { message, fix, at }, or null. */
function faultOf(store, id, cli = 'ravenseat') {
  const e = store.sources[id]?.lastError;
  if (!e) return null;
  if (id === GITHUB) return { ...GI.FAILURES[GI.failureKind(e.kind)](cli), at: e.at };
  return { message: PLUGIN_FAILURES[failureKind(id, e.kind)], fix: `run ${cli} issues poll --source ${id} to see why`, at: e.at };
}

/** The lines about failed fetches that were not said yet (once per kind and source). */
function failureLines(store, ids, cli = 'ravenseat') {
  return ids
    .filter((id) => store.sources[id]?.lastError?.shown === false)
    .map((id) => {
      const f = faultOf(store, id, cli);
      return `${id === GITHUB ? 'GitHub issues' : `Issues from ${id}`} not fetched: ${f.message}. Fix: ${f.fix}. (Said once; the timer keeps trying.)`;
    });
}

const withSource = (store, id, change) => ({ ...store, sources: { ...store.sources, [id]: { ...emptySource(), ...store.sources[id], ...change } } });

/** The store with every failure of these sources marked as said. */
function markShown(store, ids) {
  let next = store;
  for (const id of ids) {
    const e = store.sources[id]?.lastError;
    if (e && !e.shown) next = withSource(next, id, { lastError: { ...e, shown: true } });
  }
  return next;
}

/** The store after a failed fetch. The items stay; the same kind of failure is not said again. */
function markFailed(store, id, kind, now) {
  const before = store.sources[id]?.lastError;
  const k = failureKind(id, kind);
  return withSource(store, id, { lastTry: now, lastError: { kind: k, at: now, shown: before?.kind === k && before.shown === true } });
}

// ---- Fetches and marks ---------------------------------------------------------------------------------------------------

/** The items of one source, newest seen first and closed ones last, cut at ITEMS_MAX. */
function capped(list) {
  if (list.length <= ITEMS_MAX) return list;
  return [...list].sort((a, b) => Number(b.open) - Number(a.open) || String(b.firstSeenAt).localeCompare(String(a.firstSeenAt))).slice(0, ITEMS_MAX);
}

/**
 * The store after a good fetch of one source. An item in the answer is open and keeps the owner's mark, its check and its
 * assessment; one that is not there any more is closed, not removed. linked(key): the task or plan it was imported as.
 * Another GitHub repo starts GitHub's list over; the same one spelled with other capitals does not. given: how many issues
 * the source's answer had; those that could not be read are counted on the source (`unread`), so none is gone without a word.
 */
function mergeFetched(store, id, list, { now, repo = null, linked = () => null, given = list.length }) {
  const lower = (v) => String(v ?? '').toLowerCase();
  const sameRepo = id !== GITHUB || lower(store.sources[id]?.repo) === lower(repo);
  const mine = Object.values(store.items).filter((x) => x.source === id);
  const before = new Map(sameRepo ? mine.map((x) => [x.key, x]) : []);
  const fresh = new Map();
  for (const x of list) {
    const old = before.get(String(x.key));
    const as = linked(String(x.key));
    const one = cleanItem(
      {
        ...x,
        source: id,
        key: String(x.key),
        open: true,
        firstSeenAt: old?.firstSeenAt ?? now,
        state: as ? 'imported' : (old?.state ?? 'new'),
        importedAs: as ?? old?.importedAs ?? null,
        check: old?.check ?? null,
        assess: old?.assess ?? null,
      },
      repo,
    );
    if (one) fresh.set(one.key, one);
  }
  const closed = [...before.values()].filter((x) => !fresh.has(x.key)).map((x) => ({ ...x, open: false }));
  const items = Object.fromEntries(Object.entries(store.items).filter(([, x]) => x.source !== id));
  for (const x of capped([...fresh.values(), ...closed])) items[idOf(id, x.key)] = x;
  return { ...withSource(store, id, { repo, fetchedAt: now, lastTry: now, lastError: null, unread: Math.max(0, given - fresh.size) }), items };
}

/** The items with these ids set to later or dismissed. An imported one stays imported. Returns { store, done, unknown }. */
function markItems(store, ids, state) {
  const items = { ...store.items };
  const done = [];
  const unknown = [];
  for (const id of ids) {
    const x = Object.hasOwn(items, id) ? items[id] : null;
    if (!x) {
      unknown.push(id);
      continue;
    }
    if (x.state !== 'imported') items[id] = { ...x, state };
    done.push(id);
  }
  return { store: { ...store, items }, done, unknown };
}

/** The items the queue or the plan register links to, marked imported. linked(item): the id, or null. Returns { store, changed }. */
function markLinked(store, linked) {
  const items = { ...store.items };
  const changed = [];
  for (const [id, x] of Object.entries(items)) {
    if (x.state === 'imported') continue;
    let as = null;
    try {
      as = linked(x);
    } catch {
      as = null; // error-ignored: an unreadable queue links nothing
    }
    if (typeof as !== 'string' || !GI.IMPORTED_ID.test(as)) continue;
    items[id] = { ...x, state: 'imported', importedAs: as };
    changed.push(id);
  }
  return { store: { ...store, items }, changed };
}

/** The user's own interval for a plugin source; null takes it back. */
const setEvery = (store, id, every) => withSource(store, id, { every });

// ---- What is shown -------------------------------------------------------------------------------------------------------

const byKey = (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true });
const openIn = (store, ids, states) => Object.values(store.items).filter((x) => x.open && ids.includes(x.source) && states.includes(x.state)).sort(byKey);

/** The open items of these sources nobody has handled or put off. */
const newItems = (store, ids) => openIn(store, ids, ['new']);
/** The open items of these sources still to go through: new ones and those left for later. */
const reviewItems = (store, ids) => openIn(store, ids, ['new', 'later']);

/** "You have N new issues ...", or null when none is new. Information, not a question. */
function countLine(store, ids, cli = 'ravenseat') {
  const fresh = newItems(store, ids);
  if (!fresh.length) return null;
  const count = (id) => fresh.filter((x) => x.source === id).length;
  const from = ids.filter(count);
  const where = from.length === 1 && from[0] === GITHUB ? ' on GitHub' : ` (${from.map((id) => (id === GITHUB ? `${count(id)} on GitHub` : `${count(id)} from ${id}`)).join(', ')})`;
  return `You have ${fresh.length} new ${fresh.length === 1 ? 'issue' : 'issues'}${where}: ${cli} issues review`;
}

/** An item a check may lift to the top: nothing else a model says moves one. */
const isUrgent = (x) => x.check?.type === 'security' || x.check?.severity === 'high';

/** The groups of the page, in their order. */
const GROUPS = Object.freeze([
  { id: 'urgent', title: 'Security and high severity', has: isUrgent },
  { id: 'rest', title: 'By date', has: (x) => !isUrgent(x) },
]);

/** Newest first. */
const byDate = (a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || byKey(a, b);

/**
 * The open items of these sources in GROUPS, each by date. A check can lift an item, and never puts one below its date
 * place: the text of an issue can steer the answer about it. No empty group.
 */
function groupItems(store, ids) {
  const open = Object.values(store.items).filter((x) => x.open && ids.includes(x.source)).sort(byDate);
  return GROUPS.map((g) => ({ id: g.id, title: g.title, items: open.filter(g.has) })).filter((g) => g.items.length);
}

/** How many open items each source that is not on has: [{ source, count }]. They keep their marks and are not listed. */
function hiddenCounts(store, ids) {
  const counts = new Map();
  for (const x of Object.values(store.items)) if (x.open && !ids.includes(x.source)) counts.set(x.source, (counts.get(x.source) ?? 0) + 1);
  return [...counts].map(([source, count]) => ({ source, count })).sort((a, b) => a.source.localeCompare(b.source));
}

module.exports = {
  STORE_FILE,
  GITHUB,
  SOURCE,
  KEY,
  TYPES,
  SEVERITIES,
  STATUSES,
  SIZES,
  idOf,
  trustedSources,
  isTrusted,
  checkedSources,
  titleOf,
  text,
  byDate,
  cleanCheck,
  cleanAssess,
  cleanItem,
  emptyStore,
  parseStore,
  fromPollFile,
  readStore,
  updateStore,
  everyMinutes,
  faultOf,
  failureLines,
  markShown,
  markFailed,
  mergeFetched,
  markItems,
  markLinked,
  setEvery,
  withSource,
  newItems,
  reviewItems,
  countLine,
  groupItems,
  hiddenCounts,
};

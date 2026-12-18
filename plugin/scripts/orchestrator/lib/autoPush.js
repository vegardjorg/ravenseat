// =============================================================
// autoPush.js: the rules for push.mode "per-merge" (PPM-1): when a background push of the base branch may run.
//
// WHY: in push mode per-merge every merged task goes out at once, from a small background step (PPM-2) and not from the
// orchestrator model. This module is only the decision: no spawn, no git call, no file read. Its inputs are plain
// values the caller read (the merge holds, the base health, the secret scan of <remote>/<base>..HEAD, the behind and
// ahead counts), so every rule is a unit test.
//
//   shouldAutoPush  may the background push run now? { push, reason, text }; every no has its own reason
//   coalescePlan    one push at a time: take the lock, leave a pending tip for the running push, run one more round
//                   (at most MAX_ROUNDS), or stop
//   backoffDue      after a failure: wait BACKOFF_MS, and stop retrying after MAX_FAILURES failures in a row
//   statusLine      the one line push-check and the board show for push-async.json
//   pushArgs        the only git argv the background push runs: push <remote> <base>; never --force, --tags, --all,
//                   a delete or another branch
//   verifyPushArgs  the same argv read back by the push guard's own parser (lib/pushGuard.js pushTemplate), so the
//                   force, delete, tags and branch rules are not written twice here; fails closed without it
//
// The status file (STATUS_FILE, family push-async in lib/store/families.js) and the lock (LOCK_NAME, family locks) are
// separate from queue.json and .mergeLock: a push never holds a merge.
// per-merge is read only from queue.config.json, a protected path a track cannot change.
//
// Used by: PPM-2 (cli/autoPush.mjs, the background step), push-check and the board (statusLine).
// Tested in: tests/orchestrator/lib/__tests__/autoPush.test.ts.
// =============================================================
'use strict';

/** The push mode this module serves (lib/pushBatch.js MODES). */
const MODE = 'per-merge';
/** The status file in the data folder (lib/store/families.js family push-async). */
const STATUS_FILE = 'push-async.json';
/** The push lock, separate from .mergeLock (lib/store/families.js family locks). */
const LOCK_NAME = '.pushLock';
/** Push rounds per lock hold: the first push and at most two more for tips merged while it ran. */
const MAX_ROUNDS = 3;
/** The wait after a failed push before the next try. */
const BACKOFF_MS = 5 * 60 * 1000;
/** Failures in a row after which the background push stops trying until a push by hand. */
const MAX_FAILURES = 3;

/** The texts per reason (statusLine and shouldAutoPush say the same words). */
const TEXTS = Object.freeze({
  'not-per-merge': 'push mode is not per-merge',
  'merge-hold': 'a merge hold is open: answer it first (ravenseat decide)',
  'base-red': 'the base is red',
  'secret-scan-missing': 'no secret scan result for the commits to push',
  'secret-found': 'secret found',
  'remote-unknown': 'the remote state is unknown',
  'remote-ahead': 'remote is ahead, pull and push by hand',
  'nothing-to-push': 'nothing to push',
  'external-commits': 'commits not from the queue: push by hand',
  'external-unknown': 'the commits to push could not be read: push by hand',
  'git-surface': 'the git hooks or config differ from the accepted baseline (ravenseat surface shows each difference)',
  ready: 'ready to push',
});

/** Reasons that hold the push for a push by hand (never a stop for the queue: merges go on; owner 18.12). */
const HELD = new Set(['external-commits', 'external-unknown']);

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const no = (reason) => ({ push: false, reason, text: TEXTS[reason] });

/** The held line for n commits on the base the queue did not merge: "N commits not from the queue: push by hand". */
const externalText = (n) => `${n} ${n === 1 ? 'commit' : 'commits'} not from the queue: push by hand`;

/** A hit count from a number or a list (secretScan findings); null when the scan gave nothing usable. */
function hitCount(v) {
  if (Array.isArray(v)) return v.length;
  return count(v);
}

/** Is a merge hold on: true, or a non-empty list of hold ids (lib/pushBatch.js openMergeHolds)? */
const holdOn = (v) => (Array.isArray(v) ? v.length > 0 : v === true);

/**
 * May the background push run now? The checks in a fixed order, the first no wins. Unknown values fail closed: a scan
 * that did not run or a behind count that could not be read is a no with its own reason. productionIsBase never stops
 * the push (choosing per-merge in Settings shows the production warning); it is passed back so the caller can say so.
 * `external` = the commits ahead of the remote that the queue did not merge (lib/queueGit.js classify: neither a queue
 * merge nor an orchestrator commit). Any, or a count that could not be read, holds the push for a push by hand: the
 * background push never sends the owner's own or another session's commit along (AUTOPUSH-SAFE-1, review 18.12 H5).
 * @param {{ mode?: string, mergeHold?: boolean|string[], baseHealth?: string, secretHits?: number|unknown[]|null,
 *   behind?: number|null, ahead?: number|null, external?: number|null, productionIsBase?: boolean }} x
 * @returns {{ push: boolean, reason: string, text: string, production?: boolean }}
 */
function shouldAutoPush({ mode, mergeHold = false, baseHealth = 'unknown', secretHits = null, behind = null, ahead = null, external = null, productionIsBase = false } = {}) {
  if (mode !== MODE) return no('not-per-merge');
  if (holdOn(mergeHold)) return no('merge-hold');
  if (baseHealth === 'red') return no('base-red');
  const hits = hitCount(secretHits);
  if (hits == null) return no('secret-scan-missing');
  if (hits > 0) return no('secret-found');
  const b = count(behind);
  if (b == null) return no('remote-unknown');
  if (b > 0) return no('remote-ahead');
  if (!(count(ahead) > 0)) return no('nothing-to-push');
  const ext = count(external);
  if (ext == null) return no('external-unknown');
  if (ext > 0) return { push: false, reason: 'external-commits', text: externalText(ext) };
  return { push: true, reason: 'ready', text: TEXTS.ready, production: productionIsBase === true };
}

/**
 * One push at a time. Before a round (pushedSha null): the lock busy leaves the tip pending for the running push, else
 * take the lock. After a round (pushedSha the tip just pushed): a newer pending tip runs one more round while fewer than
 * MAX_ROUNDS ran, else stop (the pending tip stays for the next trigger); no newer tip is done.
 * @param {{ lockBusy?: boolean, pendingTip?: string|null, pushedSha?: string|null, rounds?: number }} x  rounds = push
 *   rounds already run under this lock hold
 * @returns {{ action: 'leave-pending'|'take-lock'|'run-again'|'stop'|'done', tip: string|null, reason: string }}
 */
function coalescePlan({ lockBusy = false, pendingTip = null, pushedSha = null, rounds = 0 } = {}) {
  const tip = pendingTip || null;
  if (!pushedSha) {
    if (lockBusy) return { action: 'leave-pending', tip, reason: 'a push is running; it takes this tip along' };
    return { action: 'take-lock', tip, reason: 'no push is running' };
  }
  if (!tip || tip === pushedSha) return { action: 'done', tip: null, reason: 'the newest tip is pushed' };
  const ran = count(rounds) ?? MAX_ROUNDS;
  if (ran < MAX_ROUNDS) return { action: 'run-again', tip, reason: `a newer tip was merged during the push (round ${ran + 1} of ${MAX_ROUNDS})` };
  return { action: 'stop', tip, reason: `${MAX_ROUNDS} rounds ran; the newer tip waits for the next merge` };
}

/** A time as ms: a number, or an ISO text; null when neither. */
function msOf(t) {
  if (Number.isFinite(t)) return t;
  const ms = typeof t === 'string' ? Date.parse(t) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Is a retry due? attempts = failed pushes in a row. None: due. MAX_FAILURES or more: paused until a push by hand.
 * Else due once BACKOFF_MS passed since lastAt (an unreadable lastAt is due: the wait cannot be measured).
 * @param {{ attempts?: number, lastAt?: number|string|null, now?: number }} x
 * @returns {{ due: boolean, paused: boolean, waitMs: number }}
 */
function backoffDue({ attempts = 0, lastAt = null, now = Date.now() } = {}) {
  const n = count(attempts) ?? 0;
  if (n === 0) return { due: true, paused: false, waitMs: 0 };
  if (n >= MAX_FAILURES) return { due: false, paused: true, waitMs: 0 };
  const at = msOf(lastAt);
  if (at == null) return { due: true, paused: false, waitMs: 0 };
  const waitMs = Math.max(0, at + BACKOFF_MS - now);
  return { due: waitMs === 0, paused: false, waitMs };
}

/**
 * The one status line for push-async.json, or null when there is no state. status: pushing | ok | failed | blocked.
 * @param {{ status?: string, reason?: string, sha?: string, attempts?: number }|null} state
 */
function statusLine(state) {
  if (!state || typeof state !== 'object') return null;
  const sha = typeof state.sha === 'string' ? state.sha.slice(0, 7) : '';
  if (state.status === 'pushing') return 'Push: pushing';
  if (state.status === 'ok') return `Push: pushed${sha ? ` ${sha}` : ''}`;
  if (state.reason === 'remote-ahead' || (state.status === 'failed' && (count(state.attempts) ?? 0) >= MAX_FAILURES))
    return 'Push: paused: remote is ahead, pull and push by hand';
  if (state.status === 'failed') return 'Push: failed, will retry';
  if (state.status === 'blocked' && HELD.has(state.reason))
    return `Push: held: ${typeof state.error === 'string' && state.error ? state.error : TEXTS[state.reason]}`;
  if (state.status === 'blocked') return `Push: blocked: ${TEXTS[state.reason] ?? 'see push-check'}`;
  return null;
}

/** A remote or branch name the argv may carry: plain, no option, refspec, force or source syntax. */
const SAFE_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;

/**
 * The git argv of the background push: ['push', remote, base]. Throws for a name that is not plain (so a config value
 * can never become an option or a refspec such as "+main" or ":main").
 */
function pushArgs({ remote = 'origin', base } = {}) {
  for (const [what, v] of [['remote', remote], ['base', base]])
    if (typeof v !== 'string' || !SAFE_NAME.test(v)) throw new Error(`autoPush: ${what} "${v}" is not a plain name`);
  return ['push', remote, base];
}

/** The push guard's parser, when lib/pushGuard.js exports it (null otherwise: verifyPushArgs then fails closed). */
function guardTemplate() {
  try {
    const t = require('./pushGuard.js').pushTemplate;
    return typeof t === 'function' ? t : null;
  } catch {
    return null; // error-ignored: no parser is a refusal below
  }
}

/**
 * The argv read back by the push guard's parser: ok only for a plain push of exactly the base, from HEAD, with no
 * force, --all, --tags or delete. `template` defaults to lib/pushGuard.js pushTemplate; without one it is a refusal.
 * @param {string[]} argv  git argv starting with 'push'
 * @param {{ base: string, template?: Function|null }} o
 * @returns {{ ok: boolean, reason: string }}
 */
function verifyPushArgs(argv, { base, template = guardTemplate() } = {}) {
  if (typeof template !== 'function') return { ok: false, reason: 'the push guard parser is not available' };
  if (!Array.isArray(argv) || argv[0] !== 'push') return { ok: false, reason: 'not a git push' };
  const t = template(argv.slice(1), base);
  if (t.force) return { ok: false, reason: 'a forced push' };
  if (t.all) return { ok: false, reason: 'a push of all branches' };
  if (t.tags) return { ok: false, reason: 'a tag push' };
  if (t.deletes?.length) return { ok: false, reason: 'a delete' };
  if (t.template?.length !== 1 || t.template[0] !== base) return { ok: false, reason: 'a branch other than the base' };
  if ((t.sources ?? []).some((s) => s !== 'HEAD' && s !== base)) return { ok: false, reason: 'another source than the base' };
  return { ok: true, reason: 'a plain push of the base' };
}

module.exports = {
  MODE,
  STATUS_FILE,
  LOCK_NAME,
  MAX_ROUNDS,
  BACKOFF_MS,
  MAX_FAILURES,
  TEXTS,
  HELD,
  externalText,
  shouldAutoPush,
  coalescePlan,
  backoffDue,
  statusLine,
  pushArgs,
  verifyPushArgs,
};

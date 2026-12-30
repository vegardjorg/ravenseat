// =============================================================
// autoPush.js: the rules for push.mode "per-merge" (PPM-1): when a background push of the base branch may run.
//
// WHY: in push mode per-merge every merged task goes out at once, from a small background step (PPM-2) and not from the
// orchestrator model. This module is only the decision: no spawn, no git call, no file read. Its inputs are plain
// values the caller read (the merge holds, the base health, the secret scan of <remote>/<base>..HEAD, the behind and
// ahead counts), so every rule is a unit test.
//
//   shouldAutoPush  may the background push run now? { push, reason, text }; every no has its own reason
//   heldExternal    the commits the queue did not merge that no gated merge on top takes along: they hold the push
//   heldCommits     those commits with who made each, and heldText, the line that says it (words only)
//   secretHeld      the text and the hold code of a push held on possible secrets
//   coalescePlan    one push at a time: take the lock, leave a pending tip for the running push, run one more round
//                   (at most MAX_ROUNDS), or stop
//   backoffDue      after a failure: a wait that doubles per failure in a row, up to MAX_BACKOFF_MS; never a permanent stop
//   rejectionOf     the remote's own words when it refused the push for good (a protected branch), else null
//   movedOn         git refused the push because the remote moved: read again, sync, try again
//   conflictTask    the task that resolves a conflict between the base and a remote that moved
//   gateTask        the task that fixes a quick gate that is red after a sync, when the base gate does not add one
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
/** Tries within one round: each sync, gate or moved base reads everything again from the start. */
const MAX_TRIES = 6;
/** The wait after a first failed push before the next try; it doubles for each further failure in a row. */
const BACKOFF_MS = 5 * 60 * 1000;
/** The longest wait: after an outage of any length the push goes out at most this long after it ends. */
const MAX_BACKOFF_MS = 60 * 60 * 1000;

/** The texts per reason (statusLine and shouldAutoPush say the same words). */
const TEXTS = Object.freeze({
  'not-per-merge': 'push mode is not per-merge',
  'merge-hold': 'a merge hold is open: answer it first (ravenseat decide)',
  'base-red': 'the base is red',
  'secret-scan-missing': 'no secret scan result for the commits to push',
  'secret-found': 'secret found',
  'remote-unknown': 'the remote state is unknown',
  'remote-ahead': 'remote is ahead: the next push syncs with it first',
  'remote-rewritten': 'the remote branch was rewritten (a forced push there): look at it by hand',
  'sync-conflict': 'the remote moved and conflicts with the base',
  'sync-gate': 'the quick gate is red after the sync with the remote: fix the base (it ran in a clean copy: name ignored files it needs in gates.clean.include), the next merge tries again',
  rejected: 'the remote rejected the push',
  'nothing-to-push': 'nothing to push',
  'external-commits': 'commits not from the queue: push by hand',
  'external-unknown': 'the commits to push could not be read: push by hand',
  'git-surface': 'the git hooks or config differ from the accepted baseline (ravenseat surface shows each difference)',
  ready: 'ready to push',
});

/** Reasons that hold the push for a later merge or a push by hand (never a stop for the queue: merges go on; owner 18.12). */
const HELD = new Set(['external-commits', 'external-unknown']);
/** Blocks whose own text (state.error) says more than TEXTS: the remote's message, the conflict and its task, the findings. */
const OWN_TEXT = new Set(['rejected', 'sync-conflict', 'sync-gate', 'secret-found']);

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const no = (reason) => ({ push: false, reason, text: TEXTS[reason] });

/**
 * The newest `held` commits the queue did not merge, oldest first, with who made each (lib/logic/external.js
 * commitAuthors). For the words only: git that cannot say, or throws, gives commits with no author, never another count.
 * @param {{ git: (args: string[]) => string|null, commits: object[], held: number, from: string, to: string }} x
 *   commits: newest first, with their source, as for heldExternal
 */
function heldCommits({ git, commits, held, from, to }) {
  const ones = commits.filter((c) => c.source === 'external').slice(0, held).reverse();
  if (!ones.length) return [];
  const { AUTHOR_FORMAT, commitAuthors } = require('./logic/external.js');
  const read = (args) => {
    try {
      return git(args);
    } catch {
      return null; // error-ignored: no author, so neutral words
    }
  };
  return commitAuthors(ones, { log: read(['log', '--first-parent', `--format=${AUTHOR_FORMAT}`, `${from}..${to}`, '--']), ident: read(['var', 'GIT_AUTHOR_IDENT']) });
}

/**
 * One line on the n commits that hold a push: whose they are and what they do (`does`, as for ownCommitLines), at most
 * three by name. `own`: heldCommits; without all n of them, only the count.
 */
function heldText(n, own, does) {
  if (own?.length !== n) return n === 1 ? `1 commit not from the queue ${does.one}` : `${n} commits not from the queue ${does.more}`;
  const [first, ...rest] = require('./logic/external.js').ownCommitLines(own, does, { max: 3 });
  return rest.length ? `${first} ${rest.map((l) => l.trim()).join(', ')}` : first;
}

/** What held commits wait for, per `why` of heldExternal; null: a push by hand. */
const HELD_FOR = Object.freeze({
  'on-top': { one: 'goes out with the next merge that passes its gate, or with a push by hand', more: 'go out with the next merge that passes its gate, or with a push by hand' },
  'no-green': {
    one: 'waits for the next merge that passes its gate, or for a push by hand (the merge on top has no green gate result)',
    more: 'wait for the next merge that passes its gate, or for a push by hand (the merge on top has no green gate result)',
  },
  'gate-off': {
    one: 'waits for a push by hand (the base gate is off, so no merge can take it along)',
    more: 'wait for a push by hand (the base gate is off, so no merge can take them along)',
  },
});

/** The held line for n commits on the base the queue did not merge: whose they are (`own`) and what they wait for (`why`). */
function externalText(n, why = null, own = []) {
  return heldText(n, own, HELD_FOR[why] ?? { one: 'waits for a push by hand', more: 'wait for a push by hand' });
}

/**
 * Which commits the queue did not merge hold the push (owner 26.12): one goes along once a queue merge on top of it
 * passed its gate, so what goes out was checked with it in. `commits`: the first-parent commits to push, newest first,
 * with their source (lib/queueGit.js classify), so all after a commit in the list are below it. `health`: the state of
 * base-health.json, where a merge records its gate; only the newest result of a commit counts. A green on any other commit
 * (a recheck or a CI green on the own commit) is no merge's, and an unreadable state has no green: both hold.
 * With `cfg`: the base gate off means no merge leaves a result, and `why` says that. The background push, push-check, the
 * push guard and the board all read this (PL-FINDING-480).
 * @returns {{ held: number, why: 'on-top'|'no-green'|'gate-off'|null }} why: is a queue merge on top of the newest held one?
 */
function heldExternal(commits, health, cfg = null) {
  const status = new Map();
  const history = Array.isArray(health?.history) ? health.history : [];
  for (const e of [health?.current, ...[...history].reverse()])
    if (typeof e?.tip === 'string' && !status.has(e.tip)) status.set(e.tip, e.status);
  const gated = commits.findIndex((c) => c.source === 'queue' && status.get(c.sha) === 'green');
  const above = gated < 0 ? commits : commits.slice(0, gated);
  const held = above.filter((c) => c.source === 'external').length;
  if (!held) return { held, why: null };
  if (cfg && !require('./baseHealth.js').baseGateSetup(cfg).enabled) return { held, why: 'gate-off' };
  const newest = above.findIndex((c) => c.source === 'external');
  return { held, why: above.slice(0, newest).some((c) => c.source === 'queue') ? 'no-green' : 'on-top' };
}

/** A hit count from a number or a list (secretScan findings); null when the scan gave nothing usable. */
function hitCount(v) {
  if (Array.isArray(v)) return v.length;
  return count(v);
}

/**
 * A push held on possible secrets: the first findings (file, line, rule, commit, never the value), their hold code and how
 * the owner's answer gets recorded. This text is no hold the owner can answer: only the push guard's own deny is, so it
 * names a dry run, which the guard judges as a push and which sends nothing.
 * @returns {{ text: string, code: string|null }} code null: too many to show, so no answer can pass them
 */
function secretHeld({ result, tip, remote, base }) {
  const SS = require('./secretScan.js');
  const code = SS.holdFound(result) === null ? null : SS.holdCode(result, tip);
  const more = result.hits.length > 5 ? ` and ${result.hits.length - 5} more` : '';
  const what = `${TEXTS['secret-found']}: ${result.hits.slice(0, 5).map(SS.hitText).join(', ')}${more}`;
  const next = code
    ? `If it may be a false alarm (${code}), run git push --dry-run ${remote} ${base}: the push guard holds it, shows every finding and takes the owner's answer in the chat (the one push step that is yours in this mode); the next pulse then pushes if its own scan finds the same`
    : 'More than can be shown, so no answer can pass them: fix them first';
  return { text: `${what}. ${next}`, code };
}

/** Is a merge hold on: true, or a non-empty list of hold ids (lib/pushBatch.js openMergeHolds)? */
const holdOn = (v) => (Array.isArray(v) ? v.length > 0 : v === true);

/**
 * May the background push run now? The checks in a fixed order, the first no wins. Unknown values fail closed: a scan
 * that did not run or a behind count that could not be read is a no with its own reason. productionIsBase never stops
 * the push (choosing per-merge in Settings shows the production warning); it is passed back so the caller can say so.
 * `external` = the commits ahead of the remote that the queue did not merge (lib/queueGit.js classify: neither a queue
 * merge nor an orchestrator commit) and no gated merge on top takes along (heldExternal; `externalWhy` its why). Any, or
 * a count that could not be read, holds the push: git sends the whole branch, and nothing unchecked goes out by itself.
 * @param {{ mode?: string, mergeHold?: boolean|string[], baseHealth?: string, secretHits?: number|unknown[]|null,
 *   behind?: number|null, ahead?: number|null, external?: number|null, externalWhy?: string|null, own?: object[], productionIsBase?: boolean }} x  own: heldCommits, for the words
 * @returns {{ push: boolean, reason: string, text: string, production?: boolean }}
 */
function shouldAutoPush({ mode, mergeHold = false, baseHealth = 'unknown', secretHits = null, behind = null, ahead = null, external = null, externalWhy = null, own = [], productionIsBase = false } = {}) {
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
  if (ext > 0) return { push: false, reason: 'external-commits', text: externalText(ext, externalWhy, own) };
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
 * Is a retry due? attempts = failed pushes in a row. None: due. Else due once the wait since lastAt passed: BACKOFF_MS,
 * doubled per further failure, at most MAX_BACKOFF_MS. Never a permanent stop: a longer outage would else hold every
 * later push until someone pushed by hand. An unreadable lastAt is due (the wait cannot be measured).
 * @param {{ attempts?: number, lastAt?: number|string|null, now?: number }} x
 * @returns {{ due: boolean, waitMs: number }}
 */
function backoffDue({ attempts = 0, lastAt = null, now = Date.now() } = {}) {
  const n = count(attempts) ?? 0;
  const at = msOf(lastAt);
  if (n === 0 || at == null) return { due: true, waitMs: 0 };
  const waitMs = Math.max(0, at + Math.min(BACKOFF_MS * 2 ** (n - 1), MAX_BACKOFF_MS) - now);
  return { due: waitMs === 0, waitMs };
}

/** A [remote rejected] reason that passes by itself (a lock or an error on the host): a failure to retry, no refusal. */
const PASSING = /cannot lock ref|failed to (?:update|lock)|internal|timed? ?out|unpacker error|try again/i;

/**
 * The remote's own words when it refused the push for good, or null for any other failure. Git marks that with
 * "[remote rejected] <refs> (<reason>)" and passes the host's message on as "remote:" lines (a protected branch, a
 * repository rule, a hook); the same push again gets the same answer. `text`: git's stderr, credentials masked.
 */
function rejectionOf(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim());
  const hit = lines.find((l) => l.includes('[remote rejected]'));
  if (!hit) return null;
  const why = /\((.*)\)$/.exec(hit)?.[1] ?? '';
  if (PASSING.test(why)) return null;
  const said = lines
    .filter((l) => l.startsWith('remote:'))
    .map((l) => l.replace(/^remote:\s*(?:error:\s*)?/, ''))
    .filter((l) => /\w/.test(l));
  return [...said.slice(0, 4), why].filter(Boolean).join(' | ').slice(0, 400) || 'no reason given';
}

/** Did git refuse the push because the remote has commits that are not here (it moved after the fetch)? */
const movedOn = (text) => /\[rejected\]|non-fast-forward|fetch first/i.test(String(text ?? ''));

/**
 * The task for a remote that moved and conflicts with the base (not yet validated or added): one per remote tip, its
 * owned files the conflicting paths. Its track merges the remote commit into its own branch, so the merge of the task
 * brings the remote's commits onto the base and the next push goes out.
 */
function conflictTask({ remote, base, remoteSha, files = [], project = null }) {
  const ref = `${remote}/${base}`;
  const sha7 = String(remoteSha).slice(0, 7);
  return {
    id: `SYNC-${sha7}`,
    title: `Resolve the conflict between ${base} and ${ref} at ${sha7}`,
    domain: 'general',
    class: 'K',
    ...(project ? { project } : {}),
    mission:
      `${ref} moved to ${remoteSha} while ${base} had merges that were not pushed, and the two conflict in: ` +
      `${files.slice(0, 30).join(', ')}${files.length > 30 ? ` and ${files.length - 30} more (all in owned_files)` : ''}. The automatic push of ${base} waits for this; ${base} is unchanged.\n\n` +
      `In your own branch, run \`git merge ${remoteSha}\`, resolve the conflicts so the intent of both sides stays, and commit ` +
      'the merge as a merge commit (no squash, no rebase). It also brings in the other files of the remote as they are: ' +
      'do not change them. When both sides cannot be kept, ask the owner which one counts.',
    value: 9,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [...files],
    owner_db: [],
    shared_patch: [],
    source: `auto push ${sha7}`,
    added_by: 'auto push',
  };
}

/**
 * The task for a quick gate that is red on the base after a sync (not yet validated or added), where the base gate has
 * other commands or is off and so adds no fix task of its own. Merges go on; only the push waits for it.
 */
function gateTask({ base, head, commands = [], project = null }) {
  const sha7 = String(head).slice(0, 7);
  return {
    id: `SYNC-GATE-${sha7}`,
    title: `Make the quick gate green on ${base} at ${sha7} after the sync`,
    domain: 'general',
    class: 'K',
    ...(project ? { project } : {}),
    mission:
      `${base} was synced with the remote, and the quick gate is red on the result ${head}: ${commands.map((c) => `\`${c}\``).join(', ')}. ` +
      `The automatic push of ${base} waits for this; other merges go on.\n\n` +
      `See it with \`ravenseat gates --quick --clean\` on ${base}. Fix it with the smallest change that keeps the intent of both ` +
      'sides. When it is red only in the clean copy because an ignored file is missing there, change nothing: say in the ' +
      'report which file the owner should name in gates.clean.include.',
    value: 9,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    source: `auto push ${sha7}`,
    added_by: 'auto push gate',
  };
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
  if (state.status === 'failed') return 'Push: failed, will retry';
  if (state.status === 'blocked' && HELD.has(state.reason))
    return `Push: held: ${typeof state.error === 'string' && state.error ? state.error : TEXTS[state.reason]}`;
  if (state.status === 'blocked' && OWN_TEXT.has(state.reason) && typeof state.error === 'string' && state.error) return `Push: blocked: ${state.error}`;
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

/**
 * The git argv that sends one task's branch for its pull request (merge.deliver pull-request): the checked commit by its
 * sha to that branch on the remote, so a commit that lands meanwhile is not sent. The two flags keep a user's git config
 * from adding tags or submodules. Throws for a name that is not plain.
 */
function branchPushArgs({ remote = 'origin', branch, sha } = {}) {
  for (const [what, v] of [['remote', remote], ['branch', branch]])
    if (typeof v !== 'string' || !SAFE_NAME.test(v)) throw new Error(`${what} "${v}" is not a plain name`);
  if (!/^[0-9a-f]{40,64}$/.test(String(sha ?? ''))) throw new Error(`"${sha}" is not a commit id`);
  return ['push', '--no-follow-tags', '--recurse-submodules=no', remote, `${sha}:refs/heads/${branch}`];
}

/**
 * That argv read back by the push guard's parser: ok only for exactly this commit to exactly this branch, a queue branch
 * (`prefix`) that is none of `never` (the base, the production branch), with no force, --all, --tags or delete.
 * @param {string[]} argv
 * @param {{ branch: string, sha: string, prefix: string, never?: (string|null|undefined)[], template?: Function|null }} o
 * @returns {{ ok: boolean, reason: string }}
 */
function verifyBranchPushArgs(argv, { branch, sha, prefix, never = [], template = guardTemplate() } = {}) {
  if (typeof template !== 'function') return { ok: false, reason: 'the push guard parser is not available' };
  if (!Array.isArray(argv) || argv[0] !== 'push') return { ok: false, reason: 'not a git push' };
  const lower = (v) => String(v ?? '').toLowerCase(); // one branch on Windows and macOS, whatever the case
  if (!prefix || !String(branch).startsWith(prefix) || branch.length === prefix.length) return { ok: false, reason: `not a ${prefix || 'queue'} branch` };
  if (never.filter(Boolean).some((b) => lower(b) === lower(branch))) return { ok: false, reason: 'the base branch' };
  const t = template(argv.slice(1), '');
  if (t.force) return { ok: false, reason: 'a forced push' };
  if (t.all) return { ok: false, reason: 'a push of all branches' };
  if (t.tags) return { ok: false, reason: 'a tag push' };
  if (t.deletes?.length) return { ok: false, reason: 'a delete' };
  if (t.template?.length !== 1 || t.template[0] !== branch) return { ok: false, reason: `another branch than ${branch}` };
  if (t.sources?.length !== 1 || t.sources[0] !== sha) return { ok: false, reason: 'another commit than the checked one' };
  return { ok: true, reason: 'a plain push of one queue branch' };
}

module.exports = {
  branchPushArgs,
  verifyBranchPushArgs,
  MODE,
  STATUS_FILE,
  LOCK_NAME,
  MAX_ROUNDS,
  MAX_TRIES,
  BACKOFF_MS,
  MAX_BACKOFF_MS,
  TEXTS,
  HELD,
  heldCommits,
  heldText,
  externalText,
  heldExternal,
  secretHeld,
  shouldAutoPush,
  coalescePlan,
  backoffDue,
  rejectionOf,
  movedOn,
  conflictTask,
  gateTask,
  statusLine,
  pushArgs,
  verifyPushArgs,
};

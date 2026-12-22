// =============================================================
// cli/autoPush.mjs: the background push of push mode per-merge (PPM-2). Internal, not a user command.
//
// WHY: in push mode per-merge every merged task goes out at once, but neither the merge nor the next track may wait on
// the network. So `ravenseat merge` (single, --resume, --batch and the pulse's auto batch, which runs the same code)
// calls triggerAutoPush() right after it gave the merge lock back: it starts this file detached (`node autoPush.mjs
// --run`) and returns. The rules are lib/autoPush.js (PPM-1); this file is only the I/O around them.
//
//   triggerAutoPush  after a merge: nothing in modes owner and threshold; the push lock busy leaves the tip pending in
//                    push-async.json for the running push; else one detached, hidden worker. Never throws.
//   runAutoPush      the worker: take .pushLock, read the real inputs (fetch, behind/ahead, secret scan of
//                    <remote>/<base>..<base>, base health, merge holds, and push-check's own verdict through
//                    localStops: JAM-2 CI red, the full gate, the pre-push run), the git surface check before the fetch
//                    and again before the push, only commits the queue merged (any other one holds the push for a push
//                    by hand; AUTOPUSH-SAFE-1), no file that must stay out of git (lib/queueShare.js denyReason,
//                    as merge and the push hook; review 18.12 H4), run exactly `git push <remote> <base>` (60 s cap),
//                    write push-async.json, one more round while the base moved (at most MAX_ROUNDS), release the lock,
//                    and with push.ciWatch github start the existing CI watch.
//   pulseAutoPush    the pulse's decision (pure): retry a failed push once its backoff is due, a 'pushing' left by a
//                    dead worker (lock free) and a block whose cause is gone, take a pending tip along, and the one line
//                    it prints (only on a failure, a block or a pause).
//
// Security (reviewer-security): the worker pushes only baseBranch, by lib/autoPush.js pushArgs, read back by the push
// guard's own parser (verifyPushArgs: never --force, --tags, --all or a delete); it runs only in the main tree, never in
// a linked worktree (a track's); remote messages are stored with any credentials in a URL masked. A push failure never
// stops the merge or the queue: it is a line in push-async.json, push-check and the pulse.
//
// Used by: cli/merge/afterMerge.mjs and cli/merge.mjs (triggerAutoPush), cli/pulseCheck.mjs (pulseRetry),
// push-check.mjs (readStatus). Tested in: tests/orchestrator/lib/__tests__/autoPushRun.test.ts (a local bare remote),
// tests/orchestrator/lib/__tests__/pulseCheck.test.ts (pulseAutoPush).
// =============================================================

import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const AP = require('../lib/autoPush.js');
const QL = require('../lib/queueLock.js');
const FB = require('../lib/store/fileBackend.js');

const SELF = fileURLToPath(import.meta.url);
/** The cap on `git push` and on the `git fetch` before it: a remote that does not answer fails the push, nothing more. */
export const PUSH_TIMEOUT_MS = 60_000;
/** Local git reads (rev-parse, rev-list): they end, but never without a cap. */
const LOCAL_TIMEOUT_MS = 30_000;
/** git never asks for a login in the background (a stored one still works). */
const QUIET_GIT = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

/** push-async.json in the data folder. */
export const statusFile = (folder) => path.join(folder, AP.STATUS_FILE);
const lockDir = (folder) => path.join(folder, AP.LOCK_NAME);

/** The background push state, or null (no file, or one that does not parse: display only, onCorrupt skip). */
export function readStatus(folder) {
  try {
    const s = FB.readJson(statusFile(folder), { onCorrupt: 'skip', fallback: null });
    return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
  } catch {
    return null; // error-ignored: no state to show
  }
}

/**
 * Merges `patch` into the state and writes it atomically, the read and the write under the store lock (lib/store
 * update): a trigger that leaves a pending tip while the worker records its round never loses either field (review
 * 18.12 M1). False when it could not be written.
 */
function writeStatus(folder, patch) {
  try {
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    require('../lib/store/index.js').openStore({ folder }).update('push-async', (prev) => ({ ...obj(prev), ...patch }));
    return true;
  } catch {
    return false; // error-ignored: display only; every push decision is read again
  }
}

/** A remote's answer with any user:password in a URL masked, cut to its last lines (never a token in a status file). */
export function cleanError(text) {
  const masked = String(text ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1***@');
  const lines = masked.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.slice(-3).join(' | ').slice(0, 400);
}

/** git in `root`, with a cap; { ok, out, err, timedOut }. */
function gitIn(root, args, timeout = LOCAL_TIMEOUT_MS) {
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout,
    env: { ...process.env, ...QUIET_GIT },
  });
  return {
    ok: !r.error && r.status === 0,
    out: String(r.stdout ?? '').trim(),
    err: r.error ? String(r.error.message ?? r.error) : String(r.stderr ?? '').trim(),
    timedOut: r.error?.code === 'ETIMEDOUT',
  };
}

const shaOf = (root, ref, git = gitIn) => {
  const r = git(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
  return r.ok && /^[0-9a-f]{40,64}$/.test(r.out) ? r.out : null;
};
const countOf = (root, range, git = gitIn) => {
  const r = git(root, ['rev-list', '--count', range]);
  return r.ok && /^\d+$/.test(r.out) ? Number(r.out) : null;
};

/** True only for the main checkout: its git dir is the common one (a linked worktree, a track's, has its own). */
export function isMainTree(root, git = gitIn) {
  const r = git(root, ['rev-parse', '--git-dir', '--git-common-dir']);
  if (!r.ok) return false;
  const [dir, common] = r.out.split(/\r?\n/).map((p) => path.resolve(root, p.trim()));
  return !!dir && !!common && path.relative(dir, common) === '';
}

/** Is the push lock held by a live process (this host), or by any holder on another host? Unreadable: not busy (the worker decides). */
function lockBusy(folder) {
  try {
    const tok = QL.holderToken(QL.readState(lockDir(folder)));
    if (!tok) return false;
    if (tok.owner.hostname !== os.hostname()) return true;
    return QL.tokenAlive(tok.owner.pid, tok.owner) === true;
  } catch {
    return false; // error-ignored: the worker's own acquire is the real check
  }
}

/** push.mode from the config (lib/pushBatch.js pushSetup: an unknown mode is owner). */
const modeOf = (cfg) => require('../lib/pushBatch.js').pushSetup(cfg).mode;

/**
 * After a merge gave its lock back. Modes owner and threshold: returns at once, spawns nothing. per-merge: the push
 * lock busy leaves the base tip pending in push-async.json (the running push takes it along); after MAX_FAILURES failures
 * in a row it waits for a push by hand (the remote-tracking ref moved); else one detached, hidden worker. Never throws.
 * @param {{ cfg: object, folder: string, root: string, spawnImpl?: Function, env?: object }} x
 * @returns {{ spawned: boolean, reason: string, line: string|null, pid?: number }}
 */
export function triggerAutoPush({ cfg, folder, root, spawnImpl = spawn, env = process.env }) {
  try {
    if (modeOf(cfg) !== AP.MODE) return { spawned: false, reason: 'not-per-merge', line: null };
    const base = cfg.baseBranch;
    const remote = cfg.remote || 'origin';
    if (lockBusy(folder)) {
      writeStatus(folder, { pending_tip: shaOf(root, `refs/heads/${base}`), pending_at: new Date().toISOString() });
      return { spawned: false, reason: 'leave-pending', line: 'PUSH: a background push is running; it takes this merge along (push-check shows its state).' };
    }
    const state = readStatus(folder);
    if (AP.backoffDue({ attempts: state?.attempts ?? 0, lastAt: state?.at }).paused) {
      const now = shaOf(root, `refs/remotes/${remote}/${base}`);
      if (now === (state?.remote_sha ?? null))
        return { spawned: false, reason: 'paused', line: `${AP.statusLine(state) ?? 'Push: paused'} (the background push waits for a push by hand).` };
      writeStatus(folder, { attempts: 0 }); // the remote moved since the last failure: a push by hand, so try again
    }
    const HW = require('../lib/hideWindows.cjs');
    const child = spawnImpl(process.execPath, [SELF, '--run'], HW.hiddenStart({ cwd: root, detached: true, stdio: 'ignore', env: { ...env, QUEUE_GIT: root } }));
    child?.on?.('error', () => {}); // error-ignored: a worker that did not start leaves the state as it was; the pulse retries
    child?.unref?.();
    return { spawned: true, reason: 'started', pid: child?.pid, line: `PUSH: ${base} goes to ${remote} in the background (push mode per-merge; push-check shows its state).` };
  } catch (e) {
    return { spawned: false, reason: 'error', line: `PUSH: the background push did not start (${String(e?.message ?? e).slice(0, 200)}); the merge stands.` };
  }
}

/** The state reason of a per-merge push that waits on push-check's own verdict (CI red, the full gate, the pre-push run). */
export const WAITS = 'push-check-blocked';
/** Block reasons the pulse retries once their cause is gone (a secret, a remote ahead or an unsafe push need a hand). */
const LIFTABLE = new Set(['merge-hold', 'base-red', WAITS]);

/** A git reader for lib/gateEvidence.js pushProof: stdout, or null on a failure. */
const gitReader = (root) => (args) => {
  const r = gitIn(root, args);
  return r.ok ? r.out : null;
};

/**
 * push-check's own blockers beyond the batch texts, in one place so push-check and the per-merge push cannot drift:
 * JAM-2's open CI red (lib/baseHealth.js ciPushBlockIn) and the pre-push run (lib/prepushEvidence.js check, on the same
 * push proof). Reads files only. Used by push-check.mjs and localStops.
 * @returns {{ ciBlock: object|null, prepush: { blocked: boolean, text: string|null }, texts: string[] }}
 */
export function pushCheckBlocks({ cfg, folder, sha, proof = null, prepush: given = null }) {
  const ciBlock = require('../lib/baseHealth.js').ciPushBlockIn(folder);
  // push-check hands in its own pre-push verdict (GATE-26 reads that call there); everyone else gets the same call here.
  const prepush = given ?? require('../lib/prepushEvidence.js').check({ cfg, folder, sha, proof });
  return { ciBlock, prepush, texts: [...(ciBlock ? [ciBlock.text] : []), ...(prepush.blocked ? [prepush.text] : [])] };
}

/**
 * The stops that need no network, first no wins: a merge hold, a red base (lib/autoPush.js shouldAutoPush), then
 * push-check's own verdict (lib/pushBatch.js batchVerdict on the full gate proof and pushCheckBlocks, as push-check
 * prints it): BLOCKED there is a wait with reason WAITS and the text "push per merge waits: <why>". The worker reads it
 * before the fetch, the pulse to see whether a block is lifted. An unreadable queue fails closed (merge-hold).
 * @returns {{ pre: object, stop: { push: false, reason: string, text: string }|null }}
 */
export function localStops({ cfg, folder, head, root }) {
  const PB = require('../lib/pushBatch.js');
  let mergeHold = true; // an unreadable queue fails closed
  try {
    // The shared reader: a leading BOM (an editor's save) is no parse error (review 18.12 M3); a missing queue holds.
    const q = FB.readJson(path.join(folder, 'queue.json'), { onCorrupt: 'fail', fallback: null });
    if (!q || typeof q !== 'object') throw new Error('no queue');
    const holds = PB.openMergeHolds(q);
    const paused = require('../lib/queueLogic.js').mergeHoldOf?.(q);
    mergeHold = paused ? [...holds, 'merge_hold'] : holds;
  } catch {
    mergeHold = true; // error-ignored: held, said as merge-hold
  }
  const BH = require('../lib/baseHealth.js');
  const health = BH.readState(path.join(folder, 'base-health.json'));
  // A red base recorded at any tip counts (fail closed); else the verdict for exactly this tip.
  const baseHealth = health?.current?.status === 'red' ? 'red' : BH.verdict(health, head);
  const pre = { mode: AP.MODE, mergeHold, baseHealth };
  const early = AP.shouldAutoPush({ ...pre, secretHits: 0, behind: 0, ahead: 1, external: 0 });
  if (!early.push) return { pre, stop: early };
  // No gh here: the background push never asks GitHub (a CI proof counts once push-check has read it).
  const proof = require('../lib/gateEvidence.js').pushProof({ folder, sha: head, cfg, git: gitReader(root) });
  const blocks = pushCheckBlocks({ cfg, folder, sha: head, proof });
  const v = PB.batchVerdict({
    batch: { taskCount: 1, firstParent: 1, tip: head },
    setup: PB.pushSetup(cfg),
    health: baseHealth,
    fullGate: proof?.verdict ?? 'missing',
    blocked: blocks.texts,
    deltaBase: proof?.deltaBase ?? null,
    failing: proof?.failing ?? null,
    ciProof: PB.ciProofOn(cfg),
  });
  if (v.verdict === 'BLOCKED') return { pre, stop: { push: false, reason: WAITS, text: `push per merge waits: ${v.reason}` } };
  return { pre, stop: null };
}

/** The one status line: lib/autoPush.js statusLine, and a WAITS block with its own reason (push-check and the pulse). */
export function statusLineOf(state) {
  if (state && typeof state === 'object' && state.status === 'blocked' && state.reason === WAITS)
    return `Push: ${typeof state.error === 'string' && state.error ? state.error : 'push per merge waits: see push-check'}`;
  if (state && typeof state === 'object' && state.status === 'blocked' && state.reason === SHARE)
    return `Push: ${typeof state.error === 'string' && state.error ? state.error : 'push per merge held: a commit tracks what must stay out of git'}`;
  return AP.statusLine(state);
}

/**
 * The git surface check (lib/gitSurfaceBaseline.js stopDetail, as push-check, receive, merge, sync and undo run it): a
 * planted hook or config key runs code at the next fetch or push, so a difference from the accepted baseline stops
 * before either (review 18.12 H4). A first use records the baseline (ensure) and has nothing to compare. Returns the
 * stop detail or null.
 */
function surfaceDetail(folder, root) {
  const GB = require('../lib/gitSurfaceBaseline.js');
  if (GB.ensure(folder, root)) return null;
  return GB.stopDetail(folder, root, { ravenseat: 'ravenseat' });
}

/** The surface check as a stop ({ push: false, reason: 'git-surface', text }) or null; a check that throws stops (fail closed). */
export function surfaceStop({ folder, root, check = surfaceDetail }) {
  let detail;
  try {
    detail = check(folder, root);
  } catch (e) {
    detail = { reason: `the git surface check failed (${String(e?.message ?? e).slice(0, 200)})` };
  }
  if (!detail) return null;
  const why = typeof detail.reason === 'string' && detail.reason ? `: ${detail.reason}` : '';
  return { push: false, reason: 'git-surface', text: `${AP.TEXTS['git-surface']}${why}` };
}

/**
 * How many commits in <tracking>..<head> the queue did not merge (lib/queueGit.js classify, the reading push-check
 * uses: a queue merge and an orchestrator commit are the queue's, everything else, also a merge that brings one in,
 * is external). null when git could not read the range (the caller holds the push).
 */
export function externalAhead({ root, from, to, git = null }) {
  const QG = require('../lib/queueGit.js');
  const run = git ?? QG.makeGit(root);
  const raw = QG.readFirstParents(run, { from, to });
  if (raw == null) return null;
  return QG.classify(run, raw, { from }).filter((c) => c.source === 'external').length;
}

/** The state reason of a push held because its commits track what must stay out of git (lib/queueShare.js). */
export const SHARE = 'queue-share';

/**
 * What must stay out of git (H3 share, H4 privatePaths; lib/queueShare.js denyReason, the rule merge and the push hook
 * apply; review 18.12 H4): the refusal text for the files the commits in <from>..<to> add or change, or null. The same
 * read as the push hook (git log -z --name-only --diff-filter=ACMR, every commit, so a file added and removed again
 * still counts) and the cached repo visibility (no network here). A list git could not read is a refusal too (fail
 * closed): this push would carry the file away for good.
 */
export function shareDetail({ root, folder, cfg, from, to, git = gitIn }) {
  // --diff-merges=first-parent (fix round 1, reviewer-security L1): a merge commit lists what it brings in against its
  // first parent, so a file added in a merge's conflict resolution is seen too (plain git log shows no merge diff).
  const r = git(root, ['-c', 'core.quotepath=off', 'log', '-z', '--format=', '--name-only', '--diff-merges=first-parent', '--diff-filter=ACMR', `${from}..${to}`, '--']);
  if (!r?.ok) return `The background push could not read the files the commits carry (${cleanError(r?.err || 'git failed')}), so it cannot rule out a private path or a queue data file.`;
  const files = [...new Set(String(r.out ?? '').split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean))];
  const cache = require('../lib/repoVisibility.js').readCache(folder, { any: true });
  return require('../lib/queueShare.js').denyReason({ files, cfg, cache });
}

/** The I/O of a push round; tests hand in their own (no git, no network). */
const IO = Object.freeze({ git: gitIn, surface: surfaceDetail, external: externalAhead, stops: localStops, share: shareDetail });
const ioOf = (io) => ({ ...IO, ...(io ?? {}) });

/** The facts shouldAutoPush reads, from git, the data folder and the scan. */
function readInputs({ root, folder, cfg, base, remote, head, scan, io }) {
  const { pre, stop } = io.stops({ cfg, folder, head, root });
  if (stop) return { ...pre, early: stop };
  const surface = surfaceStop({ folder, root, check: io.surface });
  if (surface) return { ...pre, early: surface };
  const fetch = io.git(root, ['fetch', '--quiet', '--no-tags', remote, base], PUSH_TIMEOUT_MS);
  if (!fetch.ok) return { ...pre, fetchError: cleanError(fetch.timedOut ? `git fetch took over ${PUSH_TIMEOUT_MS / 1000} s` : fetch.err) };
  const tracking = `refs/remotes/${remote}/${base}`;
  const remoteSha = shaOf(root, tracking, io.git);
  // No remote branch yet: unknown (the first push is the owner's).
  const behind = remoteSha ? countOf(root, `${head}..${tracking}`, io.git) : null;
  const ahead = remoteSha ? countOf(root, `${tracking}..${head}`, io.git) : null;
  // Only the queue's own commits go out (H5): one the queue did not merge holds the push for a push by hand.
  let external = null;
  if (remoteSha && ahead > 0) {
    try {
      external = io.external({ root, from: remoteSha, to: head });
    } catch {
      external = null; // error-ignored: an unread range holds the push (external-unknown)
    }
    // A data folder file that is not shared, or a private path, never goes out (the merge and push hook rule); a check
    // that throws holds the push too. Not liftable: the way out is to take the file out of the commits.
    let shared;
    try {
      shared = io.share({ root, folder, cfg, from: remoteSha, to: head, git: io.git });
    } catch (e) {
      shared = `The background push could not check the files the commits carry (${cleanError(String(e?.message ?? e))}).`;
    }
    if (shared) return { ...pre, early: { push: false, reason: SHARE, text: `push per merge held: ${shared} Nothing was pushed.` } };
  }
  let secretHits = 0;
  if (cfg.secretScan?.enabled !== false && remoteSha) {
    let r;
    try {
      r = scan({ cwd: root, remote, branch: base, source: head, setup: cfg.secretScan });
    } catch (e) {
      // A scan that throws is a failed push with its reason (retried by the pulse), never a 'pushing' left behind.
      return { ...pre, scanError: cleanError(`the secret scan failed: ${String(e?.message ?? e)}`) };
    }
    secretHits = r?.incomplete ? null : (r?.hits ?? null);
  }
  return { ...pre, behind, ahead, external, secretHits, remoteSha };
}

const defaultScan = (o) => require('../lib/secretScan.js').scanPush(o);

/**
 * One push round under the lock: read, decide, push, record. Returns the state written.
 * @returns {{ status: 'ok'|'failed'|'blocked', sha: string|null, reason?: string }}
 */
function pushRound({ root, folder, cfg, base, remote, scan, now, io, tries = 1 }) {
  const head = shaOf(root, `refs/heads/${base}`, io.git);
  const prev = readStatus(folder) ?? {};
  const at = new Date(now()).toISOString();
  if (!head) {
    const s = { status: 'failed', sha: null, at, error: `git cannot read ${base}`, attempts: (prev.attempts ?? 0) + 1 };
    writeStatus(folder, s);
    return s;
  }
  writeStatus(folder, { status: 'pushing', sha: head, at });
  const x = readInputs({ root, folder, cfg, base, remote, head, scan, io });
  const remoteSha = () => shaOf(root, `refs/remotes/${remote}/${base}`, io.git);
  if (x.fetchError || x.scanError) {
    const s = { status: 'failed', sha: head, at, reason: x.fetchError ? 'fetch' : 'scan', error: x.fetchError ?? x.scanError, attempts: (prev.attempts ?? 0) + 1, remote_sha: remoteSha() };
    writeStatus(folder, s);
    return s;
  }
  const d = x.early ?? AP.shouldAutoPush(x);
  if (!d.push) {
    // Nothing to push is a pushed state; every other no is a block with its reason (push-check and the board say it).
    const s = d.reason === 'nothing-to-push'
      ? { status: 'ok', sha: head, at, reason: d.reason, error: null, attempts: 0, pending_tip: null }
      : { status: 'blocked', sha: head, at, reason: d.reason, error: d.text, remote_sha: remoteSha() };
    writeStatus(folder, s);
    return s;
  }
  const argv = AP.pushArgs({ remote, base });
  const v = AP.verifyPushArgs(argv, { base });
  if (!v.ok) {
    const s = { status: 'blocked', sha: head, at, reason: 'unsafe-push', error: v.reason };
    writeStatus(folder, s);
    return s;
  }
  // The surface again right before the push (the fetch and the scan took time), and the base must still be the tip
  // that was checked: `git push <remote> <base>` sends the branch as it is now, so a commit that landed since would
  // go out unchecked. A moved base reads everything again (at most MAX_ROUNDS times).
  const late = surfaceStop({ folder, root, check: io.surface });
  if (late) {
    const s = { status: 'blocked', sha: head, at, reason: late.reason, error: late.text, remote_sha: remoteSha() };
    writeStatus(folder, s);
    return s;
  }
  if (shaOf(root, `refs/heads/${base}`, io.git) !== head) {
    if (tries < AP.MAX_ROUNDS) return pushRound({ root, folder, cfg, base, remote, scan, now, io, tries: tries + 1 });
    const s = { status: 'failed', sha: head, at, reason: 'base-moved', error: `${base} kept moving during the checks; nothing was pushed`, attempts: (prev.attempts ?? 0) + 1, remote_sha: remoteSha() };
    writeStatus(folder, s);
    return s;
  }
  const r = io.git(root, argv, PUSH_TIMEOUT_MS);
  if (!r.ok) {
    const s = {
      status: 'failed', sha: head, at, reason: 'push',
      error: cleanError(r.timedOut ? `git push took over ${PUSH_TIMEOUT_MS / 1000} s` : r.err),
      attempts: (prev.attempts ?? 0) + 1, remote_sha: remoteSha(),
    };
    writeStatus(folder, s);
    return s;
  }
  const s = { status: 'ok', sha: head, at, reason: null, error: null, attempts: 0, pending_tip: null };
  writeStatus(folder, s);
  return s;
}

/**
 * The worker. Takes the push lock (busy: the tip is left pending and the running push takes it along), runs rounds
 * while the base moved during a push (lib/autoPush.js coalescePlan, at most MAX_ROUNDS), releases the lock, then starts
 * the CI watch for the last pushed tip when push.ciWatch is github. Never throws.
 * `io` replaces parts of IO (git, surface, external, stops) in the unit tests; the worker uses the real ones.
 * @param {{ root: string, folder: string, cfg: object, scan?: Function, now?: Function, ciWatch?: Function, io?: object }} x
 * @returns {{ action: string, rounds: number, last: object|null }}
 */
export function runAutoPush({ root, folder, cfg, scan = defaultScan, now = Date.now, ciWatch = startCiWatch, io: given = null }) {
  if (modeOf(cfg) !== AP.MODE) return { action: 'not-per-merge', rounds: 0, last: null };
  const io = ioOf(given);
  const base = cfg.baseBranch;
  const remote = cfg.remote || 'origin';
  if (!isMainTree(root, io.git)) {
    const last = { status: 'blocked', sha: null, at: new Date(now()).toISOString(), reason: 'not-main-tree', error: 'the background push runs only in the main checkout' };
    writeStatus(folder, last);
    return { action: 'refused', rounds: 0, last };
  }
  let rounds = 0;
  let last = null;
  // The outer loop covers the moment between the last HEAD read and the lock release: a merge that saw the lock busy
  // then left its tip pending, so the base is read once more after the release.
  for (;;) {
    const got = QL.acquire(lockDir(folder), { waitMs: 0, meta: { command: 'auto-push' } });
    if (!got.ok) {
      const plan = AP.coalescePlan({ lockBusy: true, pendingTip: shaOf(root, `refs/heads/${base}`, io.git) });
      writeStatus(folder, { pending_tip: plan.tip, pending_at: new Date(now()).toISOString() });
      return { action: plan.action, rounds, last };
    }
    try {
      for (;;) {
        try {
          last = pushRound({ root, folder, cfg, base, remote, scan, now, io });
        } catch (e) {
          // Never a 'pushing' left behind: an unexpected error is a failed round the pulse retries after its backoff.
          const prev = readStatus(folder) ?? {};
          last = { status: 'failed', sha: prev.sha ?? null, at: new Date(now()).toISOString(), reason: 'error', error: cleanError(String(e?.message ?? e)), attempts: (prev.attempts ?? 0) + 1 };
          writeStatus(folder, last);
        }
        rounds += 1;
        if (last.status !== 'ok') break;
        const plan = AP.coalescePlan({ pendingTip: shaOf(root, `refs/heads/${base}`, io.git), pushedSha: last.sha, rounds });
        if (plan.action === 'run-again') continue;
        if (plan.action === 'stop') writeStatus(folder, { pending_tip: plan.tip, pending_at: new Date(now()).toISOString() });
        break;
      }
    } finally {
      QL.release(lockDir(folder), got.me);
    }
    const moved = last?.status === 'ok' && shaOf(root, `refs/heads/${base}`, io.git) !== last.sha;
    if (!moved || rounds >= AP.MAX_ROUNDS) break;
  }
  if (last?.status === 'ok' && last.reason !== 'nothing-to-push') {
    try {
      ciWatch({ cfg, root, sha: last.sha });
    } catch {
      // error-ignored: the CI watch is optional; push-check names its command
    }
  }
  return { action: 'done', rounds, last };
}

/** push.ciWatch github: the existing watch (`push-check --watch-ci <sha>`), detached and hidden, as after a batch push. */
function startCiWatch({ cfg, root, sha }) {
  if (!require('../lib/ciWatch.js').ciWatchSetup(cfg).enabled) return false;
  const HW = require('../lib/hideWindows.cjs');
  const child = spawn(process.execPath, [path.join(path.dirname(SELF), '..', 'push-check.mjs'), '--watch-ci', sha], HW.hiddenStart({ cwd: root, detached: true, stdio: 'ignore' }));
  child.on('error', () => {}); // error-ignored: no watch; push-check names the command
  child.unref();
  return true;
}

/**
 * The pulse's part (pure): retry a failed push once lib/autoPush.js backoffDue says so, take a pending tip along when no
 * push runs, retry a 'pushing' state with the push lock free (a worker that died mid-round: the worker holds the lock
 * whenever it writes 'pushing') and a block whose cause is gone (`lifted`, the pulse's localStops read; only merge-hold,
 * base-red and WAITS), and the one line to print, only on a failure, a block or a pause (an ok or a running push prints
 * nothing).
 * @param {{ mode: string, state: object|null, lockBusy?: boolean, lifted?: boolean, now?: number }} x
 * @returns {{ retry: boolean, line: string|null }}
 */
export function pulseAutoPush({ mode, state, lockBusy: busy = false, lifted = false, now = Date.now() }) {
  if (mode !== AP.MODE || !state || typeof state !== 'object') return { retry: false, line: null };
  if (busy) return { retry: false, line: null };
  if (state.status === 'pushing') return { retry: true, line: 'Push: the last background push stopped mid-round (no push lock held), retrying now.' };
  const pending = typeof state.pending_tip === 'string' && state.pending_tip !== state.sha;
  if (state.status === 'failed') {
    const b = AP.backoffDue({ attempts: state.attempts ?? 0, lastAt: state.at, now });
    if (b.paused) return { retry: false, line: AP.statusLine(state) };
    if (b.due) return { retry: true, line: `Push: failed (failure ${state.attempts ?? 1} of ${AP.MAX_FAILURES}), retrying now.` };
    return { retry: false, line: `${AP.statusLine(state)} in ${Math.ceil(b.waitMs / 60_000)} min.` };
  }
  if (state.status === 'blocked') {
    if (lifted === true && LIFTABLE.has(state.reason)) return { retry: true, line: `Push: the block (${state.reason}) is lifted, retrying now.` };
    return { retry: false, line: statusLineOf(state) };
  }
  return { retry: state.status === 'ok' && pending, line: null };
}

/** Is the cause of a liftable block gone? The same localStops the worker reads; false on any doubt. */
function blockLifted({ cfg, folder, root, state }) {
  if (state?.status !== 'blocked' || !LIFTABLE.has(state.reason)) return false;
  const head = shaOf(root, `refs/heads/${cfg.baseBranch}`);
  if (!head) return false;
  return localStops({ cfg, folder, head, root }).stop === null;
}

/** The pulse's call: read the state, decide, start the worker on a retry. Returns the line or null. Never throws. */
export function pulseRetry({ cfg, folder, root }) {
  try {
    const state = readStatus(folder);
    const mode = modeOf(cfg);
    const lifted = mode === AP.MODE && blockLifted({ cfg, folder, root, state });
    const d = pulseAutoPush({ mode, state, lockBusy: lockBusy(folder), lifted });
    if (d.retry) triggerAutoPush({ cfg, folder, root });
    return d.line;
  } catch {
    return null; // error-ignored: a display line only
  }
}

/** The worker's entry: `node autoPush.mjs --run`, started by triggerAutoPush in the main tree (QUEUE_GIT). */
function main() {
  const KK = require('../lib/queueConfig.js');
  const cfg = KK.config();
  const root = process.env.QUEUE_GIT ?? require('../lib/projectRoot.js').roots().main;
  runAutoPush({ root, folder: KK.dataFolder(), cfg });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--run')) main();

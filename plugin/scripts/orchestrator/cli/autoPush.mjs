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
//                    localStops: JAM-2 CI red, the full gate, the pre-push run, any other known red run and a check
//                    record it cannot read), the git surface check before the fetch
//                    and again before the push, only commits the queue merged or that a merge passed its gate on top of
//                    (any other one holds the push; externalAhead), no file that must stay out of git (lib/queueShare.js denyReason,
//                    as merge and the push hook; review 18.12 H4), run exactly `git push <remote> <base>` (60 s cap),
//                    write push-async.json, one more round while the base moved (at most MAX_ROUNDS), release the lock,
//                    and with push.ciWatch github start the existing CI watch.
//                    The remote moved: `ravenseat sync` (a clean merge or nothing), then the quick gate on the result in
//                    a clean copy (merges go on), and only a green gate goes out; a conflict becomes one task. A
//                    remote without the branch gets its first push. A remote that rejects the push stops the retries
//                    and its own message is the reason.
//   pulseAutoPush    the pulse's decision (pure): retry a failed push once its backoff is due, a 'pushing' left by a
//                    dead worker (lock free) and a block whose cause is gone, take a pending tip along, and the one line
//                    it prints (only on a failure or a block).
//
// AGY-WAIT-REST-1: a host that ends all a command started when the command ends (lib/waitMode.js endsWithCommand) would cut
// the push off. There triggerAutoPush runs the worker in the merge and waits for it, and the pulse starts nothing: it names
// PUSH_COMMAND. A push that is cut off stays `pending_tip` or `pushing` in push-async.json, so the pulse names it again. The
// worker waits for a push that runs (JOIN_WAIT_MS) and then sends only what that one left. The CI watch is a printed command.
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
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const AP = require('../lib/autoPush.js');
const QL = require('../lib/queueLock.js');
const FB = require('../lib/store/fileBackend.js');

const SELF = fileURLToPath(import.meta.url);
/** The cap on `git push` and on the `git fetch` before it: a remote that does not answer fails the push, nothing more. */
export const PUSH_TIMEOUT_MS = 60_000;
/** Local git reads (rev-parse, rev-list): they end, but never without a cap. */
const LOCAL_TIMEOUT_MS = 30_000;
/** A first push lists every file of the whole history: far over Node's 1 MB default, and slow in a large repo. */
const GIT_BUFFER = 256 * 1024 * 1024;
const HISTORY_TIMEOUT_MS = 10 * 60_000;
/** The cap on `ravenseat sync` (it may wait for a running batch merge) and on the quick gate after it (with its slot wait). */
const SYNC_TIMEOUT_MS = 10 * 60_000;
const GATE_TIMEOUT_MS = 2 * 60 * 60_000;
/** How long the worker waits for a push that runs already, on a host where nothing goes on after its command. */
const JOIN_WAIT_MS = 10 * 60_000;
/** The one command that runs the push, for such a host. Run in the main checkout. */
export const PUSH_COMMAND = `node "${SELF.replace(/\\/g, '/')}" --run`;
const endsHere = (folder) => require('../lib/waitMode.js').endsWithCommand(folder);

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

/** A text with any user:password in a URL masked (never a token in a status file). */
const maskUrls = (text) => String(text ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1***@');

/** A remote's answer, masked and cut to its last lines. */
export function cleanError(text) {
  const lines = maskUrls(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.slice(-3).join(' | ').slice(0, 400);
}

/** git in `root`, with a cap; { ok, status, out, err, timedOut }. */
export function gitIn(root, args, timeout = LOCAL_TIMEOUT_MS) {
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout,
    maxBuffer: GIT_BUFFER,
    // git never asks for a login in the background (a stored one still works). LANGUAGE: its "[rejected]" words are read.
    env: { ...require('../lib/gitSync.js').quietGitEnv(process.env), LANGUAGE: 'en' },
  });
  return {
    ok: !r.error && r.status === 0,
    status: r.error ? null : r.status,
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
 * lock busy leaves the base tip pending in push-async.json (the running push takes it along); else one detached, hidden
 * worker, also after failures (a new merge is always worth a try; the pulse waits between its own). Never throws.
 * On a host that ends a run with its command the worker runs here to its end instead (pushHere), and `line` is its result.
 * @param {{ cfg: object, folder: string, root: string, spawnImpl?: Function, runImpl?: Function, env?: object }} x
 * @returns {{ spawned: boolean, reason: string, line: string|null, pid?: number }}
 */
export function triggerAutoPush({ cfg, folder, root, spawnImpl = spawn, runImpl = spawnSync, env = process.env }) {
  try {
    if (modeOf(cfg) !== AP.MODE) return { spawned: false, reason: 'not-per-merge', line: null };
    const base = cfg.baseBranch;
    const remote = cfg.remote || 'origin';
    if (endsHere(folder)) return pushHere({ base, folder, root, runImpl, env });
    if (lockBusy(folder)) {
      writeStatus(folder, { pending_tip: shaOf(root, `refs/heads/${base}`), pending_at: new Date().toISOString() });
      return { spawned: false, reason: 'leave-pending', line: 'PUSH: a background push is running; it takes this merge along (push-check shows its state).' };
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

/**
 * The worker as a part of this command. No time limit of its own: each step of the worker has one. The tip is written as
 * pending first, so a command that is killed before the worker wrote anything leaves a push the pulse names.
 */
function pushHere({ base, folder, root, runImpl, env }) {
  writeStatus(folder, { pending_tip: shaOf(root, `refs/heads/${base}`), pending_at: new Date().toISOString() });
  const r = runImpl(process.execPath, [SELF, '--run'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...env, QUEUE_GIT: root },
  });
  const said = String(r.stdout ?? '').trim();
  if (!r.error && r.status === 0 && said) return { spawned: true, reason: 'ran', line: said };
  const why = cleanError(r.error?.message ?? r.stderr) || `exit ${r.status ?? r.signal ?? '?'}`;
  return { spawned: true, reason: 'cut-off', line: `PUSH: the push of ${base} ended without a result (${why}); the merge stands. Next: ${PUSH_COMMAND}` };
}

/**
 * What the worker says at its end, for the command that waited for it. `state`: push-async.json after the run.
 * @param {{ result: ReturnType<typeof runAutoPush>, state: object|null, base: string, remote: string }} x
 */
export function resultLines({ result, state, base, remote }) {
  const { action, last, ciCommand } = result;
  if (action === 'not-per-merge') return ['PUSH: push.mode is not per-merge, so nothing was pushed.'];
  if (action === 'leave-pending')
    return [`PUSH: another push still runs after ${JOIN_WAIT_MS / 60_000} min; ${base} waits for it and was not pushed here. Next, when that one has ended: ${PUSH_COMMAND}`];
  if (last?.status !== 'ok') {
    const why = String(last?.error || last?.reason || 'no reason given').replace(/\.$/, '');
    // A block needs its cause gone first: the pulse names the command then.
    return [`PUSH: ${base} was not pushed to ${remote} (${last?.status ?? 'no result'}): ${why}.${last?.status === 'blocked' ? '' : ` Next: ${PUSH_COMMAND}`}`];
  }
  const more = typeof state?.pending_tip === 'string' && state.pending_tip !== last.sha;
  return [
    (last.reason === 'nothing-to-push' ? `PUSH: ${remote} has all of ${base} already.` : `PUSH: ${base} is on ${remote} at ${String(last.sha).slice(0, 9)} (push mode per-merge).`) +
      (more ? ` A later merge is not pushed yet. Next: ${PUSH_COMMAND}` : ''),
    ...(ciCommand ? [`CI: to watch that commit, start this as a background command: ${ciCommand}`] : []),
  ];
}

/** The state reason of a per-merge push that waits on push-check's own verdict (CI red, the full gate, the pre-push run). */
export const WAITS = 'push-check-blocked';
/**
 * Block reasons the pulse retries once their cause is gone (a rejected or an unsafe push needs a hand).
 * remote-ahead: only an older version left it as a block; the worker syncs now. secret-found: only once the owner's yes to
 * exactly that hold is recorded (blockLifted).
 */
const LIFTABLE = new Set(['merge-hold', 'base-red', 'remote-ahead', 'secret-found', WAITS]);

/** A git reader for lib/gateEvidence.js pushProof: stdout, or null on a failure. */
const gitReader = (root) => (args) => {
  const r = gitIn(root, args);
  return r.ok ? r.out : null;
};

/**
 * push-check's own blockers beyond the batch texts, in one place so push-check and the per-merge push cannot drift:
 * JAM-2's open CI red (lib/baseHealth.js ciPushBlockIn), the pre-push run (lib/prepushEvidence.js check, on the same
 * push proof) and PUSH-RED-1's known red runs and unreadable check records in every mode (lib/pushBatch.js pushHolds).
 * Reads files only. Used by push-check.mjs and localStops.
 * @returns {{ ciBlock: object|null, prepush: { blocked: boolean, text: string|null }, texts: string[] }}
 */
export function pushCheckBlocks({ cfg, folder, sha, proof = null, prepush: given = null }) {
  const ciBlock = require('../lib/baseHealth.js').ciPushBlockIn(folder);
  // push-check hands in its own pre-push verdict (GATE-26 reads that call there); everyone else gets the same call here.
  const prepush = given ?? require('../lib/prepushEvidence.js').check({ cfg, folder, sha, proof });
  const holds = require('../lib/pushBatch.js').pushHolds({ cfg, folder, tip: sha, proof });
  return { ciBlock, prepush, texts: [...(ciBlock ? [ciBlock.text] : []), ...(prepush.blocked ? [prepush.text] : []), ...holds] };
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
 * Brings the remote's base here for merge.deliver pull-request (lib/pullRequest.js): null when it is up to date, else why
 * not, in one line. As sync fetches: the git surface is checked first, and rewritten history is never followed.
 */
export function fetchBase({ root, folder, cfg, git = gitIn, surface = surfaceStop }) {
  const planted = surface({ folder, root });
  if (planted) return planted.text;
  const remote = cfg.remote || 'origin';
  const r = git(root, ['fetch', '--no-tags', remote, `refs/heads/${cfg.baseBranch}:refs/remotes/${remote}/${cfg.baseBranch}`], PUSH_TIMEOUT_MS);
  if (r.ok) return null;
  return r.timedOut ? `${remote} did not answer in ${PUSH_TIMEOUT_MS / 1000} seconds` : cleanError(r.err) || 'git fetch failed';
}

/**
 * The commits in <from>..<to> the queue did not merge (lib/queueGit.js classify, the reading push-check uses: a queue
 * merge and an orchestrator commit are the queue's, everything else, also a merge that brings one in, is external) that
 * no gated merge on top takes along (lib/autoPush.js heldExternal, on the results the merges left in base-health.json).
 * With the base gate off no merge leaves one, and `why` says that. null when git could not read the range (the caller
 * holds the push).
 * @returns {{ held: number, why: string|null, own: object[] }|null} own: the held ones with who made each (heldCommits)
 */
export function externalAhead({ root, folder, cfg, from, to, git = null }) {
  const QG = require('../lib/queueGit.js');
  const BH = require('../lib/baseHealth.js');
  const run = git ?? QG.makeGit(root);
  const raw = QG.readFirstParents(run, { from, to });
  if (raw == null) return null;
  const commits = QG.classify(run, raw, { from });
  const outside = AP.heldExternal(commits, BH.readState(path.join(folder, 'base-health.json')), cfg);
  return { ...outside, own: AP.heldCommits({ git: run, commits, held: outside.held, from, to }) };
}

/** The state reason of a push held because its commits track what must stay out of git (lib/queueShare.js). */
export const SHARE = 'queue-share';

/**
 * What must stay out of git (H3 share, H4 privatePaths; lib/queueShare.js denyReason, the rule merge and the push hook
 * apply; review 18.12 H4): the refusal text for the files the commits in <from>..<to> add or change, or null. The same
 * read as the push hook (git log -z --name-only --diff-filter=ACMR, every commit, so a file added and removed again
 * still counts) and the cached repo visibility (no network here). A list git could not read is a refusal too (fail
 * closed): this push would carry the file away for good. `from` null (the first push of the branch): every commit no
 * branch of the remote has.
 */
export function shareDetail({ root, folder, cfg, from, to, git = gitIn }) {
  const range = from ? [`${from}..${to}`] : [to, '--not', `--remotes=${cfg.remote || 'origin'}`];
  // --diff-merges=first-parent (fix round 1, reviewer-security L1): a merge commit lists what it brings in against its
  // first parent, so a file added in a merge's conflict resolution is seen too (plain git log shows no merge diff).
  const r = git(root, ['-c', 'core.quotepath=off', 'log', '-z', '--format=', '--name-only', '--diff-merges=first-parent', '--diff-filter=ACMR', ...range, '--'], from ? LOCAL_TIMEOUT_MS : HISTORY_TIMEOUT_MS);
  if (!r?.ok) return `The background push could not read the files the commits carry (${cleanError(r?.err || 'git failed')}), so it cannot rule out a private path or a queue data file.`;
  const files = [...new Set(String(r.out ?? '').split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean))];
  const cache = require('../lib/repoVisibility.js').readCache(folder, { any: true });
  return require('../lib/queueShare.js').denyReason({ files, cfg, cache });
}

/** One queue script as a child in the main checkout, its output captured: { status, out, err }. */
function runScript(root, file, args, timeout) {
  const r = spawnSync(process.execPath, [path.join(path.dirname(SELF), '..', file), ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, QUEUE_GIT: root },
  });
  return { status: r.error ? null : r.status, out: String(r.stdout ?? ''), err: r.error ? String(r.error.message ?? r.error) : String(r.stderr ?? '') };
}

/**
 * `ravenseat sync` (cli/sync.mjs): under the merge lock, a clean merge of the remote into the base or nothing at all.
 * ok; or conflicts (exit 2, the base unchanged): every path, from the same trial merge again, since sync prints only the
 * first 30; or its error. `run` and `git`: a test's own.
 * @returns {{ ok: boolean, conflicts?: string[], error?: string }}
 */
export function syncBase({ root, base, remote, run = runScript, git = gitIn }) {
  const GS = require('../lib/gitSync.js');
  const r = run(root, 'queue.mjs', ['sync'], SYNC_TIMEOUT_MS);
  if (r.status === 0) return { ok: true };
  if (r.status !== GS.EXIT_CONFLICT) return { ok: false, error: cleanError(r.err || r.out) };
  const t = git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `refs/heads/${base}`, `refs/remotes/${remote}/${base}`]);
  const trial = GS.parseMergeTree(t.out, t.status);
  if (trial.ok && trial.conflicts.length) return { ok: false, conflicts: trial.conflicts };
  return { ok: false, error: trial.ok ? 'it found conflicts, and a new trial merge finds none' : trial.error };
}

/**
 * The quick gate on the base after a sync. It runs in a clean copy of the commit (`gates --quick --clean`), without the
 * merge lock, so merges go on meanwhile; the copy's own line says which commit it checked, and another one than `head`
 * is `moved`. A run that changed tracked files (NOT CLEAN) is never ok and gets no recheck: an error
 * when it was green or stopped at its time budget, and its red stands. Not green there otherwise:
 * `ravenseat base --recheck`, the check the merges use, decides in the main checkout when it runs the same commands. It holds the merge lock, so other merges wait while it runs, records the verdict and adds the fix task on red; only a green verdict
 * it gave now on exactly this tip is ok (a gate that timed out, or an older verdict, proves nothing). A base gate with
 * other commands says nothing about the quick gates: it runs after a green copy, as after a merge, and with a red one, or
 * with baseGate off, the copy's red stands. With no gate set up there is none to run, as for a merge. `reason`: the block
 * it gives when red; without one the gate did not finish and is tried again. `run` and `git`: a test's own.
 * A quick gate that picks its tests by the diff never starts from a green in the base health: that can be the sync itself
 * or a later merge, and the tests the sync broke are then not picked. It starts from `since`, the last tip pushed before
 * the sync, or runs them all. The recheck picks its own base from the health, so with the quick commands its green counts
 * only when `clear(tip)` says that base has no ungated sync in it. Else the block stays (fail closed), also at later tries,
 * until the copy is green: the fix task, or the file it misses named in gates.clean.include, ends it.
 * @returns {{ ok: boolean, moved?: boolean, reason?: string, error?: string }}
 */
export function gateBase({ root, folder, cfg, base, head, since = null, clear = () => false, run = runScript, git = gitIn }) {
  const BH = require('../lib/baseHealth.js');
  const health = () => BH.readState(path.join(folder, 'base-health.json'));
  const { enabled: recheck, sameAsQuick } = BH.baseGateSetup(cfg);
  let copyNo = null;
  if (cfg.gates?.quick?.length) {
    // The clean copy is made from what the main checkout stands on: never a long gate on another commit.
    if (git(root, ['symbolic-ref', '-q', 'HEAD']).out !== `refs/heads/${base}`) return { ok: false, error: `the main checkout is not on ${base}; check it out there` };
    if (shaOf(root, 'HEAD', git) !== head) return { ok: false, moved: true };
    const r = run(root, 'gates.mjs', ['--quick', '--clean', ...(since ? ['--track-base', since] : [])], GATE_TIMEOUT_MS);
    if (r.status !== 0 && r.status !== 1) return { ok: false, error: cleanError(r.err || r.out) };
    const checked = /^CLEAN COPY: ([0-9a-f]{12}) in /m.exec(r.out)?.[1] ?? null;
    if (checked && !head.startsWith(checked)) return { ok: false, moved: true };
    const BM = require('../lib/batchMerge.js');
    const unclean = BM.notCleanWhy(r.out);
    if (unclean) {
      if (BM.gateVerdict({ code: r.status, out: r.out }).notRun) return { ok: false, error: cleanError(unclean) };
      return { ok: false, reason: 'sync-gate', error: `${AP.TEXTS['sync-gate']} (${cleanError(unclean)})` };
    }
    if (r.status === 0) {
      if (!checked) return { ok: false, error: 'the quick gate did not say which commit it checked' };
      if (!recheck || sameAsQuick) return { ok: true };
    } else {
      const setup = r.out.split(/\r?\n/).find((l) => l.startsWith(require('../lib/gateClean.js').SETUP_RED));
      copyNo = setup ? { ok: false, error: cleanError(setup) } : { ok: false, reason: 'sync-gate', error: AP.TEXTS['sync-gate'] };
      if (!recheck || !sameAsQuick) return copyNo;
    }
  }
  if (!recheck) return { ok: true };
  const r = run(root, 'queue.mjs', ['base', '--recheck'], GATE_TIMEOUT_MS);
  const now = health();
  const verdict = BH.verdict(now, head);
  const from = now.current?.gate_base;
  if (verdict === 'green' && r.status === 0) return copyNo && from && !clear(from) ? copyNo : { ok: true };
  if (verdict === 'red') return { ok: false, reason: 'base-red', error: AP.TEXTS['base-red'] };
  return { ok: false, error: cleanError(r.err || r.out) };
}

/** The conflict task (lib/autoPush.js conflictTask), once per remote tip: see addOnce. */
export const addConflictTask = ({ edit, L, remote, base, remoteSha, files }) =>
  addOnce({ edit, L, make: (project) => AP.conflictTask({ remote, base, remoteSha, files, project }) });

/** The task for a red quick gate after a sync (lib/autoPush.js gateTask), once per base tip: see addOnce. */
export const addGateTask = ({ edit, L, cfg, base, head }) =>
  addOnce({ edit, L, make: (project) => AP.gateTask({ base, head, commands: require('../lib/baseHealth.js').baseGateSetup({ gates: cfg.gates }).commands, project }) });

/**
 * Adds a task of the background push once: an open one of the same kind from an earlier tip is kept, and a task of this
 * tip that was cancelled is not added again (`closed` says so: nothing resolves it now).
 * `edit`: cli/context.mjs, the queue write under its lock.
 * @returns {{ id: string|null, closed?: string, error?: string }}
 */
function addOnce({ edit, L, make }) {
  const exit = process.exit;
  // A busy queue lock ends the command (die): here it is an error in the status, never a worker that stops half way.
  process.exit = () => {
    throw new Error('the queue could not be written');
  };
  try {
    return edit((queue) => {
      const tasks = queue.tasks ?? (queue.tasks = []);
      const projects = Object.keys(queue.projects ?? {});
      const task = make(projects.length === 1 ? projects[0] : null);
      const isClosed = (t) => ['done', 'cancelled'].includes(t.status);
      const open = tasks.find((t) => t.added_by === task.added_by && !isClosed(t));
      const had = open ?? tasks.find((t) => t.id === task.id);
      if (had) return { id: had.id, ...(isClosed(had) ? { closed: had.status } : {}) };
      const errors = L.validate(task, tasks);
      if (errors.length) return { id: null, error: errors.join('; ') };
      task.status = L.statusAtAdd(task, tasks);
      task.added_at = new Date().toISOString();
      tasks.push(task);
      return { id: task.id };
    });
  } catch (e) {
    return { id: null, error: String(e?.message ?? e) };
  } finally {
    process.exit = exit;
  }
}

/** The I/O of a push round; tests hand in their own (no git, no network). main() hands in the two that write the queue. */
const IO = Object.freeze({
  git: gitIn, surface: surfaceDetail, external: externalAhead, stops: localStops, share: shareDetail, sync: syncBase, gate: gateBase,
  addTask: () => ({ id: null, error: 'no queue to write' }),
  addGate: () => ({ id: null, error: 'no queue to write' }),
});
const ioOf = (io) => ({ ...IO, ...(io ?? {}) });

/** The facts shouldAutoPush reads, from git, the data folder and the scan. */
function readInputs({ root, folder, cfg, base, remote, head, scan, io }) {
  const { pre, stop } = io.stops({ cfg, folder, head, root });
  if (stop) return { ...pre, early: stop };
  const surface = surfaceStop({ folder, root, check: io.surface });
  if (surface) return { ...pre, early: surface };
  const tracking = `refs/remotes/${remote}/${base}`;
  // As sync fetches: no "+", so git refuses a rewritten remote branch (its history is never merged back), and no
  // --quiet, which hides the line that says so.
  const fetch = io.git(root, ['fetch', '--no-tags', remote, `refs/heads/${base}:${tracking}`], PUSH_TIMEOUT_MS);
  let first = false;
  if (!fetch.ok) {
    if (AP.movedOn(fetch.err)) return { ...pre, early: { push: false, reason: 'remote-rewritten', text: AP.TEXTS['remote-rewritten'] } };
    // The branch was never seen here and the remote answers that it has none: its first push. A branch that was there
    // before and is gone was deleted by someone, so it is not made again: the failure stands.
    if (!shaOf(root, tracking, io.git)) {
      const there = io.git(root, ['ls-remote', '--heads', remote, `refs/heads/${base}`], PUSH_TIMEOUT_MS);
      first = there.ok && there.out === '';
    }
    if (!first) return { ...pre, fetchError: cleanError(fetch.timedOut ? `git fetch took over ${PUSH_TIMEOUT_MS / 1000} s` : fetch.err) };
  }
  const remoteSha = first ? null : shaOf(root, tracking, io.git);
  // A first push always has something to send: the branch itself.
  const behind = first ? 0 : remoteSha ? countOf(root, `${head}..${tracking}`, io.git) : null;
  const ahead = first ? 1 : remoteSha ? countOf(root, `${tracking}..${head}`, io.git) : null;
  // A commit the queue did not merge goes along under a merge that passed its gate on top of it; else it holds the push.
  // Not on a first push: it carries the branch's own history from before the queue too, and a hold on that would stop every one.
  let external = first ? 0 : null;
  let externalWhy = null;
  let own = [];
  if ((remoteSha || first) && ahead > 0) {
    try {
      if (!first) ({ held: external, why: externalWhy, own } = io.external({ root, folder, cfg, from: remoteSha, to: head }) ?? { held: null });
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
  let secret = null;
  if (cfg.secretScan?.enabled !== false && (remoteSha || first)) {
    let r;
    try {
      r = scan({ cwd: root, remote, branch: base, source: head, setup: cfg.secretScan });
    } catch (e) {
      // A scan that throws is a failed push with its reason (retried by the pulse), never a 'pushing' left behind.
      return { ...pre, scanError: cleanError(`the secret scan failed: ${String(e?.message ?? e)}`) };
    }
    secretHits = r?.incomplete ? null : (r?.hits ?? null);
    if (Array.isArray(secretHits) && secretHits.length) {
      // PUSH-AUTO-SECRET-1: only the owner's recorded yes to exactly these findings on exactly this tip lets them go out.
      if (require('../lib/pushBatch.js').secretYesRecorded({ folder, result: r, tip: head })) secretHits = 0;
      else secret = AP.secretHeld({ result: r, tip: head, remote, base });
    }
  }
  return { ...pre, behind, ahead, external, externalWhy, own, secretHits, secret, remoteSha };
}

const defaultScan = (o) => require('../lib/secretScan.js').scanPush(o);

/**
 * Does the push carry a sync merge (lib/gitSync.js mergeMessage), also under later merges? It joins two sides no gate has
 * seen together, so then one thing alone lets the tip out: the record in push-async.json (sync_gate) that gateBase passed
 * on exactly this tip with the gates set up now (gatesKey). The base health never counts here: it can be green from the
 * base gate's own commands alone, or from a track's run. Git that cannot say: the gate runs (fail closed).
 */
function carriesSync({ root, from, head, io }) {
  if (!from) return false;
  const r = io.git(root, ['log', '--first-parent', '--format=%P%x09%s', `${from}..${head}`, '--']);
  return !r.ok || r.out.split(/\r?\n/).some((l) => /^\S+ \S+.*\(ravenseat sync\)$/.test(l.trim()));
}

/** The gates a sync_gate record stands for: other commands need a new run. */
const gatesKey = (cfg) =>
  createHash('sha256').update(JSON.stringify([cfg.gates?.quick ?? null, cfg.baseGate?.commands ?? null, cfg.baseGate?.enabled !== false])).digest('hex').slice(0, 16);

/**
 * Did the remote drop commits it had at the last push (`was`) that the base still has? A forced push there, which a
 * `git fetch` by hand has taken in since: a sync or a push would bring back what someone removed.
 */
function rewritten({ root, was, remoteSha, head, io }) {
  const holds = (tip) => io.git(root, ['merge-base', '--is-ancestor', was, tip]).ok;
  return !!was && holds(head) && !holds(remoteSha);
}

/**
 * One push round under the lock: read, decide, push, record. Returns the state written. A remote that moved is synced
 * and gated here, and everything is then read again from the start (at most MAX_TRIES times).
 * @returns {{ status: 'ok'|'failed'|'blocked', sha: string|null, reason?: string }}
 */
function pushRound({ root, folder, cfg, base, remote, scan, now, io, tries = 1 }) {
  const head = shaOf(root, `refs/heads/${base}`, io.git);
  const prev = readStatus(folder) ?? {};
  // `at` is read at each write (a sync and its gate take minutes): the wait for a retry counts from the end of the work.
  const save = (s) => {
    const state = { sha: head, at: new Date(now()).toISOString(), ...s };
    writeStatus(folder, state);
    return state;
  };
  const failed = (reason, error) => save({ status: 'failed', reason, error, attempts: (prev.attempts ?? 0) + 1 });
  const blocked = (reason, error) => save({ status: 'blocked', reason, error });
  // remote_sha: the last tip known to be on the remote, for the rewritten check.
  const pushed = (reason) => save({ status: 'ok', reason, error: null, attempts: 0, pending_tip: null, remote_sha: head });
  const again = () => pushRound({ root, folder, cfg, base, remote, scan, now, io, tries: tries + 1 });
  if (!head) return failed('error', `git cannot read ${base}`);
  save({ status: 'pushing' });
  const x = readInputs({ root, folder, cfg, base, remote, head, scan, io });
  if (x.fetchError || x.scanError) return failed(x.fetchError ? 'fetch' : 'scan', x.fetchError ?? x.scanError);
  let d = x.early ?? AP.shouldAutoPush(x);
  const moved = d.reason === 'remote-ahead';
  // Synced only for a push that would go out else: another stop is said as it is, and a base with nothing to send is
  // brought up to date by the pulse (cli/sync.mjs pulseAutoSync).
  if (moved) d = AP.shouldAutoPush({ ...x, behind: 0 });
  // Asked before every push, not only before a sync: a remote forced back to an older commit is not ahead of the base.
  if (d.push && x.remoteSha && rewritten({ root, was: prev.remote_sha, remoteSha: x.remoteSha, head, io })) return blocked('remote-rewritten', AP.TEXTS['remote-rewritten']);
  if (moved && d.push) {
    if (tries >= AP.MAX_TRIES) return failed('sync', `${remote}/${base} kept moving during the sync; nothing was pushed`);
    const sync = io.sync({ root, base, remote });
    if (sync.ok) return again();
    if (!sync.conflicts) return failed('sync', `the sync with ${remote}/${base} did not run: ${sync.error}`);
    const files = sync.conflicts;
    const task = io.addTask({ remote, base, remoteSha: x.remoteSha, files });
    const some = `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
    const byHand = `merge ${remote}/${base} into ${base} by hand`;
    const next = !task.id ? `no task could be added (${task.error}): ${byHand}` : task.closed ? `task ${task.id} is ${task.closed}: ${byHand}` : `task ${task.id} resolves it`;
    return blocked('sync-conflict', `${remote}/${base} moved and conflicts with ${base} in ${some}; ${next}`);
  }
  if (d.reason === 'secret-found' && x.secret) return save({ status: 'blocked', reason: d.reason, error: x.secret.text, secret_code: x.secret.code });
  // Nothing to push is a pushed state; every other no is a block with its reason (push-check and the board say it).
  if (!d.push) return d.reason === 'nothing-to-push' ? pushed(d.reason) : blocked(d.reason, d.text);
  const passedOn = prev.sync_gate?.gates === gatesKey(cfg) ? prev.sync_gate.sha : null;
  if (passedOn !== head && carriesSync({ root, from: x.remoteSha, head, io })) {
    // remote_sha is on the remote, so it is from before every sync that is not pushed yet.
    const was = prev.remote_sha;
    const since = was && io.git(root, ['merge-base', '--is-ancestor', was, x.remoteSha]).ok ? was : null;
    const clear = (tip) => tip === passedOn || !carriesSync({ root, from: x.remoteSha, head: tip, io });
    const gate = io.gate({ root, folder, cfg, base, head, since, clear });
    if (gate.ok && !writeStatus(folder, { sync_gate: { sha: head, gates: gatesKey(cfg) } })) return failed('gate', 'the green gate after the sync could not be stored; nothing was pushed');
    const passed = gate.ok || gate.moved;
    if (passed && tries < AP.MAX_TRIES) return again();
    if (gate.reason === 'sync-gate') {
      const task = io.addGate({ cfg, base, head });
      const next = !task.id ? `no task could be added (${task.error})` : task.closed ? `task ${task.id} is ${task.closed}` : `task ${task.id} fixes it`;
      return blocked('sync-gate', `${gate.error}; ${next}`);
    }
    if (gate.reason) return blocked(gate.reason, gate.error);
    return failed('gate', passed ?`${base} or ${remote}/${base} kept moving; nothing was pushed` : `the quick gate after the sync gave no green answer: ${gate.error}`);
  }
  const argv = AP.pushArgs({ remote, base });
  const v = AP.verifyPushArgs(argv, { base });
  if (!v.ok) return blocked('unsafe-push', v.reason);
  // The surface again right before the push (the fetch and the scan took time), and the base must still be the tip
  // that was checked: `git push <remote> <base>` sends the branch as it is now, so a commit that landed since would
  // go out unchecked. A moved base reads everything again (at most MAX_TRIES times).
  const late = surfaceStop({ folder, root, check: io.surface });
  if (late) return blocked(late.reason, late.text);
  if (shaOf(root, `refs/heads/${base}`, io.git) !== head) {
    if (tries < AP.MAX_TRIES) return again();
    return failed('base-moved', `${base} kept moving during the checks; nothing was pushed`);
  }
  const r = io.git(root, argv, PUSH_TIMEOUT_MS);
  if (r.ok) return pushed(null);
  const says = AP.rejectionOf(maskUrls(r.err));
  // The same push gets the same answer, so the pulse never retries it; the next merge asks once more.
  if (says) return blocked('rejected', `${remote} rejected the push of ${base}: ${says}. If ${base} takes only pull requests, use ravenseat pr`);
  // The remote moved between the fetch and the push: read again, and the sync above takes it in.
  if (AP.movedOn(r.err) && tries < AP.MAX_TRIES) return again();
  return failed('push', cleanError(r.timedOut ? `git push took over ${PUSH_TIMEOUT_MS / 1000} s` : r.err));
}

/**
 * The worker. Takes the push lock (busy: the tip is left pending and the running push takes it along), runs rounds
 * while the base moved during a push (lib/autoPush.js coalescePlan, at most MAX_ROUNDS), releases the lock, then starts
 * the CI watch for the last pushed tip when push.ciWatch is github. Never throws.
 * `io` replaces parts of IO in the unit tests; the worker uses the real ones, with addTask from main().
 * `waitMs`: how long to wait for a push that runs already (0: leave the tip to it).
 * @param {{ root: string, folder: string, cfg: object, scan?: Function, now?: Function, ciWatch?: Function, io?: object, waitMs?: number }} x
 * @returns {{ action: string, rounds: number, last: object|null, ciCommand?: string }} ciCommand: the CI watch, not started here
 */
export function runAutoPush({ root, folder, cfg, scan = defaultScan, now = Date.now, ciWatch = startCiWatch, io: given = null, waitMs = 0 }) {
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
    const got = QL.acquire(lockDir(folder), { waitMs, meta: { command: 'auto-push' } });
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
  let watch = null;
  if (last?.status === 'ok' && last.reason !== 'nothing-to-push') {
    try {
      watch = ciWatch({ cfg, root, folder, sha: last.sha });
    } catch {
      // error-ignored: the CI watch is optional; push-check names its command
    }
  }
  return { action: 'done', rounds, last, ...(typeof watch === 'string' ? { ciCommand: watch } : {}) };
}

/**
 * push.ciWatch github: the existing watch (`push-check --watch-ci <sha>`), detached and hidden, as after a batch push. On a
 * host that ends a run with its command: its command as text, and nothing is started (a watch can take an hour).
 */
export function startCiWatch({ cfg, root, folder, sha }) {
  if (!require('../lib/ciWatch.js').ciWatchSetup(cfg).enabled) return false;
  if (endsHere(folder)) return `${require('../lib/projectRoot.js').cliCommand()} push-check --watch-ci ${sha}`;
  const HW = require('../lib/hideWindows.cjs');
  const child = spawn(process.execPath, [path.join(path.dirname(SELF), '..', 'push-check.mjs'), '--watch-ci', sha], HW.hiddenStart({ cwd: root, detached: true, stdio: 'ignore' }));
  child.on('error', () => {}); // error-ignored: no watch; push-check names the command
  child.unref();
  return true;
}

/**
 * The pulse's part (pure): retry a failed push once lib/autoPush.js backoffDue says so, take a pending tip along when no
 * push runs, retry a 'pushing' state with the push lock free (a worker that died mid-round: the worker holds the lock
 * whenever it writes 'pushing') and a block whose cause is gone (`lifted`, the pulse's localStops read; only LIFTABLE),
 * and the one line to print, only on a failure or a block (an ok or a running push prints nothing).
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
    // With the cause (push-check adds it to its own line): a lasting one is retried without end, so it must be seen here.
    const why = typeof state.error === 'string' && state.error ? `: ${state.error.replace(/\.$/, '')}` : '';
    if (b.due) return { retry: true, line: `Push: failed (${state.attempts ?? 1} in a row), retrying now${why}.` };
    return { retry: false, line: `${AP.statusLine(state)} in ${Math.ceil(b.waitMs / 60_000)} min${why}.` };
  }
  if (state.status === 'blocked') {
    if (lifted === true && LIFTABLE.has(state.reason)) return { retry: true, line: `Push: the block (${state.reason}) is lifted, retrying now.` };
    return { retry: false, line: statusLineOf(state) };
  }
  return { retry: state.status === 'ok' && pending, line: null };
}

/**
 * Is the cause of a liftable block gone? The same localStops the worker reads; false on any doubt. A secret hold also needs
 * the recorded yes to its code on this tip; the code in the state only starts a retry, the worker scans and checks again.
 */
export function blockLifted({ cfg, folder, root, state }) {
  if (state?.status !== 'blocked' || !LIFTABLE.has(state.reason)) return false;
  const head = shaOf(root, `refs/heads/${cfg.baseBranch}`);
  if (!head) return false;
  if (state.reason === 'secret-found' && !require('../lib/pushBatch.js').readSecretYes({ folder, code: state.secret_code, tip: head })) return false;
  return localStops({ cfg, folder, head, root }).stop === null;
}

/** Why a push is due, for the item of a host where the pulse starts none. */
const dueText = (state) =>
  ({
    pushing: 'the last push stopped before it was done',
    failed: `the last push failed${state.error ? ` (${String(state.error).replace(/\.$/, '')})` : ''}`,
    blocked: `what held the push (${state.reason}) is gone`,
  })[state.status] ?? 'a merge is not pushed yet';

/**
 * The pulse's call: read the state, decide, start the worker on a retry. Never throws. On a host that ends a run with its
 * command nothing is started: `item` is then the line the orchestrator acts on, on every pulse until the push has run.
 * @returns {{ item: string|null, line: string|null }} line: display only
 */
export function pulseRetry({ cfg, folder, root, trigger = triggerAutoPush }) {
  try {
    const state = readStatus(folder);
    const mode = modeOf(cfg);
    const busy = lockBusy(folder);
    const lifted = mode === AP.MODE && blockLifted({ cfg, folder, root, state });
    const d = pulseAutoPush({ mode, state, lockBusy: busy, lifted });
    if (endsHere(folder)) {
      // No status yet: the first merge of all was cut off before its worker wrote one (pushHere).
      const first = mode === AP.MODE && !busy && !state?.status && Boolean(state?.pending_tip);
      if (!d.retry && !first) return { item: null, line: d.line };
      const { NOT_DETACHED } = require('../lib/waitMode.js');
      return { item: `PUSH ${cfg.baseBranch}: ${dueText(state)}, and ${NOT_DETACHED}, so the pulse started nothing. Next: ${PUSH_COMMAND}`, line: null };
    }
    if (d.retry) trigger({ cfg, folder, root });
    return { item: null, line: d.line };
  } catch {
    return { item: null, line: null }; // error-ignored: a display line only
  }
}

/**
 * The worker's entry: `node autoPush.mjs --run`, started by triggerAutoPush in the main tree (QUEUE_GIT), or by hand
 * (PUSH_COMMAND). It always says how it ended; a detached one has no output.
 */
async function main() {
  const KK = require('../lib/queueConfig.js');
  const cfg = KK.config();
  const root = process.env.QUEUE_GIT ?? require('../lib/projectRoot.js').roots().main;
  // Imported here only: every importer of this file would load the whole CLI context else.
  const { edit, L } = await import('./context.mjs');
  const folder = KK.dataFolder();
  const result = runAutoPush({
    root, folder, cfg, waitMs: endsHere(folder) ? JOIN_WAIT_MS : 0,
    io: { addTask: (x) => addConflictTask({ edit, L, ...x }), addGate: (x) => addGateTask({ edit, L, ...x }) },
  });
  console.log(resultLines({ result, state: readStatus(folder), base: cfg.baseBranch, remote: cfg.remote || 'origin' }).join('\n'));
}

if (require('../lib/projectRoot.js').startedAs(import.meta.url) && process.argv.includes('--run')) main();

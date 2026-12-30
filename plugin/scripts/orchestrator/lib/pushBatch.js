// =============================================================
// pushBatch.js: the batch push threshold (config().push). When is the unpushed batch on the base branch big enough to
// push?
//
// Why: every push of the base branch runs the whole CI. Pushing per small change burns CI minutes quietly, and the rule
// "push in batches" used to live only as text. The batch is measured in MERGED TASKS, not commits: one track gives
// several commits plus a merge commit, so a commit count says little about how much work waits.
//
// How merged tasks are counted (cheap, and the same in push-check, the push guard and the board):
//   the first-parent line of <remote>/<baseBranch>..<baseBranch> (one `git log --first-parent`), where a commit with two
//   or more parents and the subject "Merge branch '<branchPrefix><id>' ..." is a merged task (the message `ravenseat merge`
//   writes with `git merge --no-ff --no-edit`; logic/commits.js queueIdFromMerge), or any commit with the trailer
//   "Queue-Task: <id>" (GITFLOW-1, taskIdFromCommit: also a squash merge with one parent). Distinct ids, so a task merged twice
//   counts once. The queue state (queue.json) is not read: the merge commits on the line ARE the tasks that are done
//   via ravenseat merge and not yet on the remote, and git answers that in one call without parsing the queue. Commits are the
//   secondary figure (`git rev-list --count`, everything the push sends, also the track commits under the merges).
//   The remote ref is the local <remote>/<baseBranch> (as of the last fetch); nothing here fetches.
//   The age is the committer time of the oldest commit on the first-parent line: when the oldest unpushed work landed
//   on the base branch (a track's own commits can be older; they were not on the base until the merge).
//
// The verdict (batchVerdict):
//   NOTHING  nothing to push.
//   BLOCKED  the base is red at the tip (base-health.json), the full gate is red there (`fullGate`, the gate evidence
//            store, lib/gateEvidence.js pushProof; DP-1: a delta proof on the tip counts as green), or a check in
//            `blocked` fails: a red run or an unreadable record (pushHolds), external commits, or the remote has commits
//            the base does not. A missing full gate blocks only when a pre-push run is required (missingGateIsFine).
//            Never push.
//   LARGE    merged tasks >= warnTasks (50, fixed since SETTINGS-CUT-B): the state only (a big batch makes a red CI
//            harder to bisect), never a push suggestion (PUSH-WORD-ONLY-1). Never a block.
//   READY    merged tasks >= minTasks (0 = no lower limit).
//   NOT_YET  below minTasks ("4 of 10").
//
// Owner mode (push.mode "owner", the default): ownerQuestion is the question the push guard asks before every
// plain push of the base by the main session, whatever the verdict; null in threshold mode or for an empty batch.
//
// Pure except readBatch (the two git calls through an injected runner).
// Tested in lib/__tests__/pushBatch.test.ts (temporary repos with a bare remote).
// =============================================================
'use strict';

/**
 * The task id from the merge message "Merge branch '<prefix><id>' ...", otherwise null. The same rule as
 * logic/commits.js queueIdFromMerge (a test holds them equal), kept here so the push guard hook does not load the queue
 * logic (ranking, conflicts) on every git push.
 */
function queueIdFromMerge(subject, prefix) {
  const p = prefix ?? require('./queueConfig.js').config().branchPrefix ?? 'queue/';
  const safe = String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^Merge branch '${safe}([^']+)'`).exec(String(subject ?? ''));
  return m ? m[1] : null;
}

// ---- GITFLOW-1: the Queue-Task trailer ------------------------------------------------------------------------------
// Every queue merge commit carries the trailer "Queue-Task: <id>" (merge-track.mjs, the batch merge). It is the stable
// carrier of the task id: a squash merge (one parent) or a conventional commit subject still names the task. The old
// subject rule (two parents and "Merge branch '<prefix><id>'") stays as the fallback for the merges made before it.
// The same rules as logic/commits.js (a test holds them equal), kept here so the push guard hook stays light.

/** The trailer key. */
const TASK_TRAILER_KEY = 'Queue-Task';
/** The git log placeholder for the trailer's values, comma separated on one line (git's own trailer parser). */
const TASK_TRAILER_FORMAT = '%(trailers:key=Queue-Task,valueonly,separator=%x2c)';
const TASK_ID_SAFE = /^[^\s',]+$/;
const TASK_TRAILER_LINE = /^Queue-Task:[ \t]*(\S+)[ \t]*$/i;

/**
 * The task id from the Queue-Task trailer, or null. `trailer` is the value of TASK_TRAILER_FORMAT (git parsed it; the
 * first value wins); without it, `body` (the full message, %B) is read: only its closing paragraph, never the subject.
 */
function taskIdFromTrailer(trailer, body) {
  if (trailer != null) {
    const first = String(trailer)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .find(Boolean);
    return first && TASK_ID_SAFE.test(first) ? first : null;
  }
  const para = String(body ?? '').replace(/\s+$/, '').split(/\r?\n[ \t]*\r?\n/);
  if (para.length < 2) return null;
  for (const line of para[para.length - 1].split(/\r?\n/)) {
    const m = TASK_TRAILER_LINE.exec(line.trim());
    if (m && TASK_ID_SAFE.test(m[1])) return m[1];
  }
  return null;
}

/**
 * The queue task a commit carries: the Queue-Task trailer first (any number of parents), then the old subject rule for
 * a commit with two or more parents. null for anything else.
 * @param {{ subject?: string, body?: string, trailer?: string, parents?: string[] }} c
 * @param {string} [prefix]
 */
function taskIdFromCommit(c, prefix) {
  const fromTrailer = taskIdFromTrailer(c?.trailer, c?.body);
  if (fromTrailer) return fromTrailer;
  return (c?.parents?.length ?? 0) >= 2 ? queueIdFromMerge(c?.subject, prefix) : null;
}

/** The message with "Queue-Task: <id>" in its closing trailer block (once; the subject untouched). No id: unchanged. */
function withTaskTrailer(message, id) {
  const text = String(message ?? '').replace(/\s+$/, '');
  if (!id || !TASK_ID_SAFE.test(String(id))) return text;
  const line = `${TASK_TRAILER_KEY}: ${id}`;
  if (taskIdFromTrailer(null, text) === String(id)) return text;
  const para = text.split(/\n\s*\n/);
  const last = para.length > 1 ? para[para.length - 1] : '';
  const isTrailers = last && last.split('\n').every((l) => /^[A-Za-z0-9-]+:[ \t]*\S/.test(l));
  return `${text}${isTrailers ? '\n' : '\n\n'}${line}`;
}

/** The defaults for config().push (lib/queueConfig.js STANDARD.push holds the same values). */
const DEFAULTS = Object.freeze({ mode: 'owner', minTasks: 10, warnTasks: 50 });
// PPM-1: per-merge = a background step pushes after each merge (lib/autoPush.js); opt-in, owner stays the default.
const MODES = ['owner', 'threshold', 'per-merge'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, standard) => (Number.isInteger(v) && v >= 0 ? v : standard);

/**
 * The push setup from the configuration, with the defaults for missing or invalid values (a wrong value never stops a
 * push; `ravenseat doctor` names it).
 * warnTasks is fixed at 50 since SETTINGS-CUT-B (push.warnTasks and push.maxAgeHours are retired settings).
 * localGate: push.prepush names a command and push.prepushRequired is not off; then a missing full gate blocks
 * (batchVerdict), in every mode.
 * @returns {{ mode: 'owner'|'threshold'|'per-merge', minTasks: number, warnTasks: number, localGate: boolean }}
 */
function pushSetup(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  const mode = MODES.includes(own.mode) ? own.mode : DEFAULTS.mode;
  const localGate = own.prepushRequired !== false && typeof own.prepush === 'string' && own.prepush.trim() !== '';
  return { mode, minTasks: count(own.minTasks, DEFAULTS.minTasks), warnTasks: DEFAULTS.warnTasks, localGate };
}

/**
 * The problems in config().push, for `ravenseat doctor` (texts, empty when valid).
 * @param {unknown} push the raw `push` value from queue.config.json
 */
function setupProblems(push) {
  if (push === undefined || push === null) return [];
  if (!isObject(push)) return ['push must be an object'];
  const out = [];
  if (push.mode !== undefined && !MODES.includes(push.mode)) out.push(`push.mode is "${push.mode}", expected owner, threshold or per-merge`);
  if (push.minTasks !== undefined && !(Number.isInteger(push.minTasks) && push.minTasks >= 0)) out.push('push.minTasks must be a whole number >= 0');
  if (push.proofNoteCommits !== undefined && !(Number.isInteger(push.proofNoteCommits) && push.proofNoteCommits >= 0)) out.push('push.proofNoteCommits must be a whole number >= 0');
  return out;
}

/**
 * The batch from the first-parent rows, NEWEST FIRST (as git log gives them).
 * @param {{ sha: string, parents: string[], subject: string, time: number }[]} rows  time = committer time in ms
 * @param {{ prefix?: string, commits?: number|null }} [o]  commits = the rev-list count (null = the rows' count)
 * @returns {{ tasks: string[], taskCount: number, commits: number, firstParent: number, tip: string|null,
 *   oldestAt: string|null }}
 */
function summarize(rows, { prefix, commits = null } = {}) {
  const list = rows ?? [];
  const ids = [];
  for (const r of list) {
    const id = taskIdFromCommit(r, prefix);
    if (id && !ids.includes(id)) ids.push(id);
  }
  // Oldest first in the result (the order they were merged).
  ids.reverse();
  const times = list.map((r) => r.time).filter((t) => Number.isFinite(t));
  return {
    tasks: ids,
    taskCount: ids.length,
    commits: commits ?? list.length,
    firstParent: list.length,
    tip: list[0]?.sha ?? null,
    oldestAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
  };
}

// Field and record separators in the git log format (made with fromCharCode, not as escapes in the source).
const US = String.fromCharCode(0x1f);
const RS = String.fromCharCode(0x1e);

/** The log format readBatch reads: sha, parents, committer time, subject and the Queue-Task trailer (GITFLOW-1). */
const BATCH_FORMAT = `${RS}%H${US}%P${US}%ct${US}%s${US}${TASK_TRAILER_FORMAT}`;

/** Parses `git log --format=BATCH_FORMAT` (the trailer field optional): rows newest first. */
function parseRows(out) {
  return String(out ?? '')
    .split(RS)
    .filter((r) => r.includes(US))
    .map((r) => {
      const [sha, parents = '', ct = '', subject = '', trailer] = r.split(US);
      const row = { sha: sha.trim(), parents: parents.trim().split(' ').filter(Boolean), time: Number(ct.trim()) * 1000, subject: subject.trim() };
      return trailer === undefined ? row : { ...row, trailer: trailer.trim() };
    });
}

/**
 * Reads the batch with at most two git calls: the first-parent log of from..to (subject, parents, committer time), and
 * the commit count when `withCommits` (the guard skips it). null when git fails (an unknown ref: no remote tip yet).
 * @param {(args: string[]) => string|null} git  a runner (queueGit.makeGit)
 * @param {{ from: string, to: string, prefix?: string, withCommits?: boolean }} o
 */
function readBatch(git, { from, to, prefix, withCommits = true }) {
  const out = git(['log', '--first-parent', `--format=${BATCH_FORMAT}`, `${from}..${to}`, '--']);
  if (out == null) return null;
  let commits = null;
  if (withCommits) {
    const n = Number(String(git(['rev-list', '--count', `${from}..${to}`, '--']) ?? '').trim());
    commits = Number.isFinite(n) ? n : null;
  }
  return summarize(parseRows(out), { prefix, commits });
}

/**
 * The hint for a missing or red full gate on the tip (push-check, the push guard and the board say the same).
 * `deltaBase` (dp1 r1 #9, lib/gateEvidence.js pushProof): only tests and docs changed since that full run, so only the
 * delta run is missing, and the hint names `gates --delta` (minutes) instead of `gates --full` (the whole suite).
 * `failing` (rf1): a red run's failing test files (pushProof). They were red twice (the full run reruns them once), so
 * the hint names them and the narrow next step: fix them; a fix in tests only is proven by `gates --delta`.
 */
function fullGateText(fullGate, tip, deltaBase = null, failing = null, ciProof = false) {
  const at = String(tip ?? '').slice(0, 7);
  const files = Array.isArray(failing) ? failing.filter((f) => typeof f === 'string' && f) : [];
  // CIPROOF-PREPUSH-1: with the CI proof on, a green CI run on exactly the tip stands in for the local full run (also a
  // red one), so the hint names it instead of a second local full run.
  // PUSH-WORD-ONLY-1: the state, never a push suggestion; the batch/ run starts only on the owner's push word.
  const ci = ciProof ? '; or a green CI run on exactly this tip (a batch/ branch run, only on the owner\'s push word)' : '';
  if (fullGate === 'red' && files.length)
    return (
      `the full gate is red at ${at} in ${files.length} test file(s): ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` (+${files.length - 10} more)` : ''} ` +
      `(fix them; a fix in tests or docs only is proven by ravenseat gates --delta on the new tip, any other change by ravenseat gates --full${ci})`
    );
  if (fullGate === 'red') return `the full gate is red at ${at} (ravenseat gates --full in the main checkout, then fix it${ci})`;
  if (fullGate === 'missing' && deltaBase)
    return `no green full gate recorded on ${at} (only tests and docs changed since the full run on ${String(deltaBase).slice(0, 7)}: run ravenseat gates --delta in the main checkout, on the tip, with no uncommitted changes)`;
  if (fullGate === 'missing' && ciProof)
    return `no green full gate recorded on ${at} (no green CI run on exactly this tip either: the CI proof is a batch/ branch run, only on the owner's push word; no local full run needed)`;
  if (fullGate === 'missing')
    return `no green full gate recorded on ${at} (run ravenseat gates --full in the main checkout, on the tip, with no uncommitted changes)`;
  return null;
}

/**
 * PUSH-PROOF-CMD-1: the branch names in `git ls-remote --heads` output (`<sha>\trefs/heads/<name>` per line), or null
 * when there is no output to read (the remote could not be read). Pure.
 */
function parseRemoteHeads(text) {
  if (typeof text !== 'string') return null;
  return text
    .split(/\r?\n/)
    .map((l) => /^[0-9a-f]{40,64}\trefs\/heads\/(\S+)$/i.exec(l.trim())?.[1])
    .filter(Boolean);
}

/**
 * PUSH-PROOF-CMD-1 (fix round 1, security L1): the git arguments that list the remote's batch/ heads, or null for a
 * remote name git could read as an option (empty, or starting with `-`, such as `--upload-pack=x`): the caller then
 * prints the placeholder. `--` ends the options before the remote as a second fence. Pure.
 */
function lsRemoteArgs(remote) {
  if (typeof remote !== 'string' || !remote || remote.startsWith('-')) return null;
  return ['--no-optional-locks', 'ls-remote', '--heads', '--', remote, 'refs/heads/batch/*'];
}

/**
 * cicd-RV47: the remote's batch/ heads as `git ls-remote` prints them (push-check.mjs), or null when the remote name is
 * refused (lsRemoteArgs: `exec` is never called) or the call fails (a time-out, no network, a login refused). `exec` is
 * execFileSync's shape (a test double in the tests); never a prompt, at most 15 s.
 */
function readRemoteHeads(remote, { exec, cwd, env = process.env } = {}) {
  const args = lsRemoteArgs(remote);
  if (!args || typeof exec !== 'function') return null;
  try {
    const out = exec('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
      windowsHide: true,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    return typeof out === 'string' ? out : null;
  } catch {
    return null; // error-ignored: an unreadable remote gives the placeholder name, never a guess
  }
}

/**
 * RELEASE-YES-1: the commit the tag `name` has on the remote (an annotated tag: the commit it points at), or null when it
 * is not there or the call fails. The same shape as readRemoteHeads: never a prompt, at most `timeout` ms.
 */
function remoteTagCommit(remote, name, { exec, cwd, env = process.env, timeout = 10_000 } = {}) {
  if (!lsRemoteArgs(remote) || !/^\w[\w./+@-]*$/.test(String(name ?? '')) || typeof exec !== 'function' || !(timeout > 0)) return null;
  const ref = `refs/tags/${name}`;
  try {
    const out = exec('git', ['--no-optional-locks', 'ls-remote', '--tags', '--', remote, ref, `${ref}^{}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
      windowsHide: true,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    const rows = new Map(String(out ?? '').split(/\r?\n/).map((l) => /^([0-9a-f]{40,64})\t(\S+)$/.exec(l)).filter(Boolean).map((m) => [m[2], m[1]]));
    return rows.has(ref) ? (rows.get(`${ref}^{}`) ?? rows.get(ref)) : null;
  } catch {
    return null; // error-ignored: not read, so the caller holds the release
  }
}

/**
 * cicd-RV47: is the next step the CI proof push? The one rule push-check and proofStep share (push-check reads the remote
 * at PROOF_NEXT, before the owner's word, and prints the command only at PROOF_DUE): the CI proof on, the full run missing or red, and not the case where only the delta run is missing.
 * Pure.
 */
function ciProofDue({ fullGate = 'off', deltaBase = null, ciProof = false } = {}) {
  if (!ciProof) return false;
  if (fullGate === 'missing' && deltaBase) return false;
  return fullGate === 'missing' || fullGate === 'red';
}

/**
 * PUSH-PROOF-CMD-1 (fix round 1, tests M1): does push-check's argv ask it to push (or run, execute, say yes, go)? Such a
 * request is refused, whoever asks: push-check only prints the command. Pure.
 */
function asksToPush(argv) {
  return (Array.isArray(argv) ? argv : []).some((x) => /^--(push|run|execute|yes|go)(=|$)/i.test(String(x)));
}

/**
 * PUSH-PROOF-CMD-1: the next free batch/<day>-<n> on the remote: one above the highest <n> for that day (1 when there is
 * none), so it never reuses a name. null when the heads are unknown (null): the caller prints a placeholder, never a
 * guess. Pure.
 */
function nextBatchName({ heads, day }) {
  if (!Array.isArray(heads) || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return null;
  const prefix = `batch/${day}-`;
  const taken = heads
    .filter((h) => typeof h === 'string' && h.startsWith(prefix))
    .map((h) => h.slice(prefix.length))
    .filter((n) => /^\d+$/.test(n))
    .map(Number);
  return `${prefix}${taken.length ? Math.max(...taken) + 1 : 1}`;
}

/**
 * PUSH-PROOF-CMD-1: the CI proof push as one command: `git push <remote> <src>:refs/heads/<branch>` (the HF2-PUSH src:dst
 * shape the push guard checks on <src>; the source is the tip push-check judged, else the base by name), and the CI
 * watch on that tip. `batchName` null gives the placeholder batch/<day>-<n> (free: false). Text only, never run. Pure.
 */
function proofPush({ now = Date.now(), remote = 'origin', base = 'main', tip = null, batchName = null, cli = 'ravenseat' } = {}) {
  const day = new Date(Number.isFinite(now) ? now : Date.now()).toISOString().slice(0, 10);
  const free = typeof batchName === 'string' && /^batch\/[\w.-]+$/.test(batchName);
  const branch = free ? batchName : `batch/${day}-<n>`;
  // cicd-RV47 (security#2 L1): a remote or base git could read as an option (`--receive-pack=x`) is never printed in a
  // command; the placeholder instead. Fix round 1 (L3): only git ref-name characters, no leading '-', no '..'.
  const name = (v, placeholder) => (typeof v === 'string' && /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/.test(v) && !v.includes('..') ? v : placeholder);
  const src = typeof tip === 'string' && /^[0-9a-f]{40,64}$/i.test(tip) ? tip : name(base, '<base>');
  return {
    branch,
    free,
    command: `git push ${name(remote, '<remote>')} ${src}:refs/heads/${branch}`,
    watch: src === tip ? `${cli} push-check --watch-ci ${tip}` : null,
  };
}

/**
 * CIPROOF-PREPUSH-1: the one proof step a tip still needs, cheapest first, or null when it has its proof (green full,
 * delta or CI: fullGate 'green') or needs none ('off'): only tests and docs since a full run (`deltaBase`) is the delta
 * run; the CI proof on (push.ciProof with push.ciProofWorkflows, `ciProof`) is a push of the tip to a batch/ branch,
 * where CI runs the whole suite (it needs the owner's push word, like any push); else the local full run. A red full
 * run with the CI proof on gets the batch push too: a green CI run on exactly the tip is the proof (lib/gateEvidence.js
 * pushProof). A red one without it has no proof step: fix it first (fullGateText says how). Pure.
 */
function proofStep({ fullGate = 'off', deltaBase = null, ciProof = false, cli = 'ravenseat', now = Date.now(), remote = 'origin', base = 'main', tip = null, batchName = null }) {
  if (fullGate === 'missing' && deltaBase) return `${cli} gates --delta in the main checkout (runs the delta gate on the tip, pushes nothing)`;
  if (ciProofDue({ fullGate, deltaBase, ciProof })) {
    const p = proofPush({ now, remote, base, tip, batchName, cli });
    // PUSH-PROOF-CMD-1: one ready command (the next free name and the exact tip when push-check read them), then the CI
    // watch on that tip. Printed only: push-check never runs it; the push stays the owner's word.
    const unread = p.free ? '' : '; the remote could not be read, so pick a free <n> first';
    return (
      `push the tip to a new ${p.branch} branch for the CI proof (${p.command}; ${base} itself is not pushed; it needs the owner's push word${unread}), ` +
      (p.watch ? `then watch CI there: ${p.watch} (run_in_background)` : 'wait for CI there')
    );
  }
  if (fullGate === 'missing') return `${cli} gates --full in the main checkout (runs the full gate on the tip, pushes nothing)`;
  return null;
}

/** CIPROOF-PREPUSH-1: is the CI proof usable (push.ciProof on and push.ciProofWorkflows not empty; lib/ciWatch.js)? */
function ciProofOn(cfg) {
  try {
    const s = require('./ciWatch.js').ciProofSetup(cfg);
    return Boolean(s?.enabled && s.workflows?.length);
  } catch {
    return false; // error-ignored: an unreadable setup is the CI proof off
  }
}

/**
 * A missing full gate stops nothing, in any mode, unless a pre-push run is required (pushSetup localGate): only red
 * stops a push (PPM-1, PUSH-HOLDS-CUT-2). A red gate still does, and so do the red runs in pushHolds. PUSH-DOCS-1 (owner
 * 28.12): in mode owner the owner's word decides, so there a required run that is missing holds nothing either; the push
 * guard says it in one line of the push.
 */
const missingGateIsFine = (setup, fullGate, agent = false) => fullGate === 'missing' && (setup?.localGate !== true || (setup.mode === 'owner' && !agent));

/**
 * PUSH-HOLDS-CUT-1: the first check record in the data folder that is there but cannot be read, or null: the evidence
 * store, its sealed list, a run file that list names (gateEvidence.js brokenSealed), the base health or the CI file. Its
 * readers take a broken record as an empty one, so a red run in it looks like a missing one: pushHolds then holds the
 * push. A record that does not exist is not broken, but a sealed run file that is gone is,
 * and so are run files with no sealed list (PUSH-RED-1: a gate run killed between the two writes; no reader sees them).
 * Read once more after a short pause before it says so: a gate run that ends folds the run files into the store and
 * removes them one by one, so a reader in the middle sees a list whose files are gone.
 */
function unreadState(folder, fsImpl = require('node:fs'), pause = () => require('./gateEvidence.js').pauseSync(100)) {
  const path = require('node:path');
  const GE = require('./gateEvidence.js');
  const store = GE.storeFile(folder);
  const list = path.join(GE.runDir(store), GE.SEALED_NAME);
  const files = [store, list, path.join(folder, 'base-health.json'), path.join(folder, require('./baseHealth.js').CI_FILE)];
  const runFiles = () => {
    try {
      return fsImpl.readdirSync(path.dirname(list)).some((n) => GE.isRunFileName(n));
    } catch (e) {
      return e?.code !== 'ENOENT';
    }
  };
  const look = () => {
    for (const file of files) {
      try {
        const s = JSON.parse(fsImpl.readFileSync(file, 'utf8')); // node-safety-ok: a BOM breaks these records' readers too, so it counts as broken here
        if (!isObject(s) || (file === store && !Array.isArray(s.entries))) return path.basename(file);
        const run = file === list ? GE.brokenSealed(s, (name) => fsImpl.readFileSync(path.join(path.dirname(list), path.basename(name)), 'utf8')) : null;
        if (run) return path.basename(run);
      } catch (e) {
        if (e?.code !== 'ENOENT' || (file === list && runFiles())) return path.basename(file);
      }
    }
    return null;
  };
  if (!look()) return null;
  pause();
  return look();
}

/** The words for a check record that could not be read (unreadState, pushProof's `unread`). */
const unreadText = (name) => `${name} could not be read, so a red check may be hidden`;

/**
 * PUSH-RED-1: what holds a push in every mode although no gate is required, as texts for batchVerdict's `blocked`: the
 * red runs known on the tip or before it (pushProof's redSignals), the newest base check red at another tip, and a check
 * record that could not be read. push-check and the background push get them through cli/autoPush.mjs pushCheckBlocks,
 * the board in queue-board/data/tracks.mjs, the push guard in hook-push-guard.mjs tipState. A red base at another tip
 * does not hold a tip with its own green proof, except in per-merge, where the background push waits for the base check.
 */
function pushHolds({ cfg, folder, tip, proof = null }) {
  const BH = require('./baseHealth.js');
  const base = BH.readState(require('node:path').join(folder, 'base-health.json'));
  const redBase = base.current?.status === 'red' && BH.verdict(base, tip) !== 'red' && (proof?.verdict !== 'green' || pushSetup(cfg).mode === 'per-merge');
  const unread = unreadState(folder) ?? proof?.unread;
  return [
    // A plain `gates --quick` on the base has no commit to compare with, so it runs everything and always clears.
    ...(proof?.redSignals ?? []).map((s) => `${s} (cleared by a green run of the same kind, or a green full or delta run, on the tip${s.startsWith('the quick gate') ? '; ravenseat gates --quick in the main checkout is one' : ''})`),
    ...(redBase ? [`the newest base check was red, at ${String(base.current.tip ?? '').slice(0, 7) || 'an unknown commit'} (the next green one clears it)`] : []),
    ...(unread ? [unreadText(unread)] : []),
  ];
}

/**
 * The verdict for the batch.
 * A missing full gate is not BLOCKED unless setup.localGate. PPM-1, mode per-merge: no minTasks (READY at once).
 * @param {{ batch: ReturnType<typeof summarize>|null, setup: ReturnType<typeof pushSetup>, health?: 'green'|'red'|'unknown',
 *   fullGate?: 'green'|'red'|'missing'|'off', blocked?: string[] }} x  blocked = push-check's own failing
 *   checks, as texts; fullGate = the trusted full-gate verdict for the tip (lib/gateEvidence.js; 'off' = not required);
 *   deltaBase = pushProof's base when only the delta run is missing (fullGateText); failing = a red full run's failing
 *   test files (rf1, fullGateText); docsBase (PUSH-DOCS-1) = the commit CI proved when only docs changed since (pushProof's
 *   base with docsOnly): in mode owner such a push is ready whatever minTasks says; agent = an agent pushes, so the owner's
 *   word does not stand in for a missing gate
 * @returns {{ verdict: 'NOTHING'|'BLOCKED'|'LARGE'|'READY'|'NOT_YET', reason: string }}
 */
function batchVerdict({ batch, setup, health = 'unknown', fullGate = 'off', blocked = [], deltaBase = null, failing = null, ciProof = false, docsBase = null, agent = false }) {
  const n = batch?.taskCount ?? 0;
  if (!batch || batch.firstParent === 0) return { verdict: 'NOTHING', reason: 'nothing to push' };
  const gateText = missingGateIsFine(setup, fullGate, agent) ? null : fullGateText(fullGate, batch.tip, deltaBase, failing, ciProof);
  const why = [
    ...(health === 'red' ? [`base is red at ${String(batch.tip ?? '').slice(0, 7)}`] : []),
    ...(gateText ? [gateText] : []),
    ...blocked,
  ];
  if (why.length) return { verdict: 'BLOCKED', reason: why.join('; ') };
  // LARGE never comes below minTasks: a batch under the threshold stays NOT_YET, so the push guard still asks
  // (batchQuestion asks only on NOT_YET) and threshold mode never pushes on its own below minTasks.
  const large = setup.warnTasks > 0 ? Math.max(setup.warnTasks, setup.minTasks) : 0;
  if (large > 0 && n >= large)
    return {
      verdict: 'LARGE',
      reason: `${n} merged tasks unpushed (${large} or more): a large batch makes a red CI harder to bisect`,
    };
  // PPM-1: per-merge has no batch size; anything unpushed is ready for the background push.
  if (setup.mode === 'per-merge') return { verdict: 'READY', reason: `${n} merged task(s) unpushed (push mode per-merge)` };
  if (docsBase && setup.mode === 'owner') return { verdict: 'READY', reason: `only docs changed since ${String(docsBase).slice(0, 7)}, which CI proved` };
  if (n >= setup.minTasks) return { verdict: 'READY', reason: `${n} of ${setup.minTasks} merged tasks` };
  return { verdict: 'NOT_YET', reason: `${n} of ${setup.minTasks} merged tasks` };
}

/**
 * FEEDBACK #68: the one next step after push-check's verdict, or null. Twice the owner said "push", push-check said
 * BLOCKED (no full gate on the tip), then NOT YET (the batch size), and NOT YET read as "do not push".
 * BLOCKED only by a missing full gate (no red base, no other blocker): the one command that runs it (gates --delta when
 * only the delta run is missing), which pushes nothing, then push-check again. NOT YET (only the batch size): the
 * owner's word overrides minTasks; a required gate proof still applies. Never runs a gate, never pushes.
 * Friction: none; one line, never a question. Always on (fixed since SETTINGS-CUT-B): it costs nothing and saves a round of guessing.
 * CIPROOF-PREPUSH-1 (owner 16.12): one Next line, cheapest proof first (proofStep: delta run, batch push for the CI
 * proof, else the full run), and a line also when several things block: the proof step first when one is due, then the
 * count of the other blocks the verdict names. One proof per tip: the pre-push run is never a second step beside it
 * (lib/prepushEvidence.js verdict 'after-proof').
 * @param {{ verdict: { verdict: string }, batch: object|null, setup: object, health?: string, fullGate?: string,
 *   blocked?: string[], deltaBase?: string|null, cli?: string, ciProof?: boolean, now?: number, remote?: string,
 *   base?: string, tip?: string|null, batchName?: string|null }} x  tip and batchName (PUSH-PROOF-CMD-1): the tip push-check
 *   judged and the next free batch/ name it read from the remote (null: the placeholder; proofPush)
 * @returns {string|null}
 */
function nextStep({ verdict, batch, setup, health = 'unknown', fullGate: gate = 'off', blocked = [], deltaBase = null, cli = 'ravenseat', ciProof = false, now = Date.now(), remote = 'origin', base = 'main', tip = null, batchName = null, pushWord = false }) {
  const v = verdict?.verdict;
  // A missing full gate that blocks nothing needs no step.
  const fullGate = missingGateIsFine(setup, gate) ? 'off' : gate;
  // PUSH-WORD-ONLY-1 (owner 17.12, "Only push on push. Dont recommend push."): without the owner's push word (pushWord,
  // ownerSaidPush) no step that is a push is printed: the CI proof push stays out (the verdict names the state), and
  // NOT YET gets no line. With the word, the steps are as before.
  const held = !pushWord && ciProofDue({ fullGate, deltaBase, ciProof });
  if (v === 'BLOCKED') {
    const step = held ? null : proofStep({ fullGate, deltaBase, ciProof, cli, now, remote, base, tip, batchName });
    const others = (health === 'red' ? 1 : 0) + (Array.isArray(blocked) ? blocked.length : 0) + (fullGate === 'red' && !step && !held ? 1 : 0);
    if (step && !others) return `Next: ${step}, then ${cli} push-check again.`;
    if (step) return `Next: ${step}; also clear the ${others} other block(s) the verdict names, then ${cli} push-check again.`;
    if (!others) return null;
    return `Next: clear the ${others} block(s) the verdict names (it says how for each), then ${cli} push-check again.`;
  }
  if (v !== 'NOT_YET' || !pushWord) return null;
  const count = `${batch?.taskCount ?? 0} of ${setup.minTasks}`;
  const proof = setup.localGate ? '; the full gate proof above still applies' : '';
  return setup.mode === 'threshold'
    ? `Next: the orchestrator does not push by itself below minTasks (${count}). When the owner has said "push", their word overrides it: push now (the push guard lets it through on that word)${proof}.`
    : `Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (${count}): push now.`;
}

/**
 * What stops a push beyond the base and the full gate; push-check and the board give the same texts. In mode "owner" a
 * commit outside the queue stops nothing: nothing is pushed before the owner's word, and it is usually the owner's commit.
 * In mode "threshold" the orchestrator pushes by itself, so it must not take such a commit along unasked. In mode
 * "per-merge" it waits for a gated merge on top and nobody is asked; `externalWhy` is what it waits for (lib/autoPush.js).
 * `own`: those commits with who made each (lib/autoPush.js heldCommits), for the words only; without it, the count.
 */
function blockedTexts({ external = 0, externalWhy = null, own = [], behind = 0, from = 'the remote', to = 'the base', mode = 'threshold', mergeHolds = [] }) {
  const AP = require('./autoPush.js');
  const outside =
    mode === 'per-merge' ? AP.externalText(external, externalWhy, own) : AP.heldText(external, own, { one: 'waits, ask the owner first', more: 'wait, ask the owner first' });
  return [
    ...(external && mode !== 'owner' ? [outside] : []),
    ...(behind ? [`${from} has ${behind} commit(s) not in ${to}`] : []),
    // SEAM-4: a postGate hold is on the base branch already; nothing is pushed until the owner answers it.
    ...(mergeHolds.length ? [`open merge hold(s) ${mergeHolds.join(', ')}: answer first (ravenseat decide)`] : []),
  ];
}

/** Open merge-hook holds in the queue (SEAM-4): unresolved `<id>.merge-hold-*` ids on unfinished tasks. Pure. */
function openMergeHolds(queue) {
  const resolved = new Set(queue?.resolved ?? []);
  const out = [];
  for (const o of queue?.tasks ?? []) {
    if (['done', 'cancelled', 'external'].includes(o?.status)) continue;
    for (const q of Array.isArray(o?.merge_waiting_on) ? o.merge_waiting_on : [])
      if (typeof q === 'string' && q.startsWith(`${o.id}.merge-hold`) && !resolved.has(q)) out.push(q);
  }
  return out;
}

/** The states of an approved task that is not merged yet (a proposal is not work yet). */
const OPEN_STATES = new Set(['waiting', 'picked', 'running', 'review']);

/**
 * FLOW-SHOW-1: the merged task `ids` (summarize) by feature, or by project for a task without one; an id `tasks` does
 * not hold, or one with neither, is in "other", last. The largest group first. `open`: the group's tasks still to merge.
 * `tasks` comes from the caller (push-check.mjs reads it): nothing here loads the queue. Pure, and no part of a verdict.
 * @returns {{ group: string, tasks: string[], open: string[] }[]}
 */
function groupMerged(ids, tasks) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const keyOf = (o) => (text(o?.feature) || text(o?.project) ? JSON.stringify([text(o.feature), text(o.project)]) : '');
  const byId = new Map((tasks ?? []).map((o) => [String(o?.id), o]));
  const groups = new Map();
  for (const id of ids ?? []) {
    const key = keyOf(byId.get(id));
    if (!groups.has(key)) groups.set(key, { tasks: [], open: [] });
    groups.get(key).tasks.push(id);
  }
  const merged = new Set(ids ?? []);
  for (const o of byId.values()) if (OPEN_STATES.has(o?.status) && !merged.has(o.id) && keyOf(o)) groups.get(keyOf(o))?.open.push(o.id);
  const named = [...groups].filter(([key]) => key).map(([key, g]) => ({ ...g, of: JSON.parse(key) }));
  const label = ([feature, project]) =>
    !feature ? project : named.some((g) => g.of[0] === feature && g.of[1] !== project) ? `${feature} (${project || 'no project'})` : feature;
  const out = named.sort((a, b) => b.tasks.length - a.tasks.length).map((g) => ({ group: label(g.of), tasks: g.tasks, open: g.open }));
  return groups.has('') ? [...out, { group: 'other', ...groups.get('') }] : out;
}

/** groupMerged as push-check's lines: at most 8 groups and 3 open tasks per group, with the number left out. */
function groupLines(groups) {
  if (!groups?.length) return [];
  const more = (n, max) => (n > max ? ` (+${n - max} more)` : '');
  return [
    'Merged tasks by feature:',
    ...groups.slice(0, 8).flatMap((g) => [
      `  ${g.group}: ${g.tasks.length} task(s): ${g.tasks.join(', ')}`,
      ...(g.open.length ? [`    still open: ${g.open.slice(0, 3).join(', ')}${more(g.open.length, 3)}`] : []),
    ]),
    ...(groups.length > 8 ? [`  +${groups.length - 8} more`] : []),
  ];
}

/** The verdict word as printed ("NOT YET" with a space). */
const verdictWord = (v) => (v === 'NOT_YET' ? 'NOT YET' : v);

/**
 * The push guard's question about the batch size for a plain push of the base branch by the orchestrator: a reason for
 * "ask", or null (no question). Only in mode threshold: in mode owner the owner's word decides (ownerQuestion), and
 * per-merge has no batch size. A red or unreadable check is batchVerdict's BLOCKED, never asked about here. `proofText`
 * (DP-1, lib/gateEvidence.js pushProof) is what a delta proof proved; the question names it, so the owner sees that the
 * tip itself had no full run.
 * @param {{ batch: object|null, setup: object, now?: number, proofText?: string|null }} x
 */
function guardQuestion({ batch, setup, now = Date.now(), proofText = null }) {
  if (setup.mode !== 'threshold' || batchVerdict({ batch, setup, now }).verdict !== 'NOT_YET') return null;
  return `${batch.taskCount} of ${setup.minTasks} merged tasks since the last push (${batch.firstParent} commit(s) on the first-parent line)${proofText ? `; ${proofText}` : ''}; push anyway?`;
}

/**
 * Does every push of the base branch by the main session need the owner's word (bolk 7, owner decision 16.11.2026)?
 * Exactly in push mode "owner": the question makes that rule true instead of an instruction the model may lose in a
 * compacted session. In mode "threshold" the orchestrator pushes a ready batch by itself.
 * @param {object} cfg the configuration
 */
const ownerAskOn = (cfg = {}) => pushSetup(cfg).mode === 'owner';

/**
 * The owner-mode question for a plain push of the base branch by the main session, or null: another mode, or a
 * batch known to be empty (git would send nothing). A batch that could not be read (a first push, a git error) asks
 * with the tip alone: in owner mode the question is the rule, so it does not fail open.
 * @param {{ cfg: object, batch?: object|null, base: string, tip?: string|null }} x
 */
function ownerQuestion({ cfg, batch = null, base, tip = null }) {
  if (!ownerAskOn(cfg)) return null;
  if (batch && batch.firstParent === 0) return null;
  const at = String(batch?.tip ?? tip ?? '').slice(0, 7);
  const ids = (batch?.tasks ?? []).slice(-5);
  const what = batch
    ? `${batch.taskCount} merged task(s)${ids.length ? ` (${ids.join(', ')}${batch.taskCount > ids.length ? ' ...' : ''})` : ''}, ${batch.firstParent} commit(s) on the first-parent line`
    : 'a batch the guard could not count (a first push?)';
  return `push.mode is owner: ${base}${at ? ` at ${at}` : ''} goes to the remote only on your word, ${what}. Say yes only if you asked for this push (push.mode).`;
}

/** The age, short (min / h / d). */
function ageText(at, now = Date.now()) {
  const ms = now - Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return '?';
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} d`;
}

/** The short form for the board's status line: { verdict, text } or null without a batch. */
function boardBatch({ batch, setup, health = 'unknown', fullGate = 'off', blocked = [], now = Date.now(), deltaBase = null }) {
  if (!batch) return null;
  const v = batchVerdict({ batch, setup, health, fullGate, blocked, now, deltaBase });
  const counts = setup.minTasks > 0 && setup.mode !== 'per-merge' ? `${batch.taskCount} of ${setup.minTasks}` : `${batch.taskCount}`;
  const text =
    v.verdict === 'NOTHING'
      ? 'nothing to push'
      : `${counts} tasks, ${verdictWord(v.verdict)}${v.verdict === 'BLOCKED' ? ` (${v.reason})` : ''}`;
  return { verdict: v.verdict, tasks: batch.taskCount, minTasks: setup.minTasks, text };
}

// ---- CI cost of the project's workflows (for `ravenseat doctor`) ------------------------------------------------------------
//
// A plain text scan of a GitHub Actions workflow, no YAML parser (the plugin has no dependencies). Limits, on purpose:
//   - the trigger block is the top-level `on:` key (also `"on":` and `true:`, how some YAML tools write it) up to the next
//     top-level key, or the inline forms `on: push` and `on: [push, pull_request]`; anchors, aliases and flow maps
//     spread over several lines are not followed;
//   - "has concurrency" means a `cancel-in-progress:` set to true or to an expression (`${{ ... }}`) anywhere in the file
//     (workflow or job level); it does not check that the group is per branch;
//   - "has a path filter" means `paths:` or `paths-ignore:` inside the trigger block (for push or for another event).
// A finding is a hint, never a failure: the scan can be wrong, and only the owner knows which runs are needed.

/** The trigger block of a workflow text: { inline: string|null, block: string }. */
function triggerBlock(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const i = lines.findIndex((l) => /^(on|"on"|'on'|true)\s*:/.test(l));
  if (i < 0) return { inline: null, block: '' };
  const inline = lines[i].replace(/^[^:]*:\s*/, '').replace(/\s+#.*$/, '').trim() || null;
  const block = [];
  for (const l of lines.slice(i + 1)) {
    if (/^\S/.test(l) && !l.startsWith('#')) break;
    block.push(l.replace(/\s+#.*$/, ''));
  }
  return { inline, block: block.join('\n') };
}

/**
 * The CI cost findings for one workflow text: { push, concurrency, pathFilter } (push = it triggers on push).
 * @param {string} text
 */
function workflowCost(text) {
  const { inline, block } = triggerBlock(text);
  const push =
    (inline != null && /(^|[\s[,'"])push([\s\],'"]|$)/.test(inline)) ||
    /^\s+push\s*:/m.test(block) ||
    /^\s+-\s*push\s*$/m.test(block);
  const concurrency = /^\s*cancel-in-progress\s*:\s*(true\b|\$\{\{)/m.test(String(text ?? ''));
  const pathFilter = /^\s+paths(-ignore)?\s*:/m.test(block);
  return { push, concurrency, pathFilter };
}



/**
 * The held-push line (IN-20 FL-4): "N commits held on <base>, not pushed", printed after a merge and by the pulse in
 * push mode owner: the state only, never a push suggestion (PUSH-WORD-ONLY-1, owner 17.12: "Dont recommend push"). null for 0 commits, in mode
 * threshold (the orchestrator pushes there). Always on (fixed since SETTINGS-CUT-B). Friction: none; one line, never a question,
 * no tokens beyond it, so it is on by default.
 * @param {{ commits: number, base: string, cfg?: object }} o
 */
function heldLine({ commits, base, cfg = {} }) {
  if (!(commits > 0) || pushSetup(cfg).mode !== 'owner') return null;
  return `${commits} ${commits === 1 ? 'commit' : 'commits'} held on ${base}, not pushed`;
}

// ---- PUSH-CHAT-1: the owner's "push" in chat is the push approval (push.chatWord) ------------------------------------
//
// Why (owner 16.12, "Push in chat, yes"): 21 of 55 dialogs from 10.12 to 16.12 were the owner-mode push question
// (ownerQuestion) asked right after the owner had written "push" in the chat. With push.chatWord on (the default, a
// hidden row) ownerQuestion is skipped, and only it, when ALL of these hold; anything else asks as before (fail closed):
//   - the code checks facts only (fix round 7, owner 17.12: "move intent to the LLM"): the owner's NEWEST line in the
//     main session's transcript holds the word "push" (any case, word boundary). Whether the owner meant a push now
//     ("push on green", "ingen push", "push in 2 days") is the orchestrator model's call before it runs the push;
//   - for a word not used yet: no newer owner line came after it, or the push line names each one as read
//     (PUSH-WORD-HOLD-1, pushReadingOf). A row the reader cannot tell from a hand-back (BLIND) always asks; one still
//     waiting in the input queue holds the push until it is read, with no question to the owner, or until it is over 10
//     minutes old and a later owner message has come in (PUSH-WAIT-STALE-1: its queue row was lost); loop prompts and
//     messages Claude Code queues itself are no owner lines;
//   - it is under 24 hours old (the outer limit: owner 16.12, it stays valid across long test runs);
//   - it is not spent: from its first push it also covers the re-pushes (the CI fixes) while CI on a tip it pushed is
//     red or pending, and it is spent once CI is green there (lib/ciWatch.js chatWordCi; acceptance 2 as written,
//     fix round 6). With the CI watch off nothing is green: the 24 h limit ends it.
// The owner rows are read as lib/approvalAsk.js ownerAnswerOf reads them (origin human, no sidechain, no compaction
// summary, no meta, task notification or scheduled turn; whole system reminder and system blocks are Claude Code's).
// The word itself is always read from the transcript, never taken from a file. Whether a word was used (its pushed
// tips) or spent is one marker file per word in the data folder's owner-said-spent/ (fix round 2: the folder the
// owner-record write guard already keeps the session from writing, lib/approvalAsk.js ownerRecordPlaces). CHAT_WORD_FILE
// only points at the active word's row for a re-push read; losing or editing it never makes a used word fresh again.
// Every other push check (other branches, a forced push, minTasks, BLOCKED, the secret scan, the CI proof, deploys) is
// untouched.

/** The data folder file that points at the active chat word's row (a read hint only, never trusted). */
const CHAT_WORD_FILE = 'push-chat-word.json';
/** The guarded folder in the data folder for the per-word markers (lib/approvalAsk.js SPENT_DIR). */
const CHAT_WORD_MARK_DIR = 'owner-said-spent';
/** A word's marker file name in CHAT_WORD_MARK_DIR. */
const chatWordMarkName = (key) => `push-chat-${require('node:crypto').createHash('sha256').update(String(key)).digest('hex').slice(0, 40)}.json`;
/** The safety net: a word older than this asks. */
const CHAT_WORD_MAX_MS = 24 * 3_600_000;
/**
 * The transcript tail read for a word. Fix round 3 (gap L2): 4 MB, so a long run between the word and its first push
 * does not lose it; cheap, as chatWordScan parses only rows that can be the owner's.
 */
const CHAT_WORD_TAIL = 4 * 1024 * 1024;
/** The most read from the word's row on (a re-push); more falls back to the tail, where the word is likely gone (asks). */
const CHAT_WORD_REGION_MAX = 16 * 1024 * 1024;
/** Spent keys kept. */
const CHAT_WORD_SPENT_MAX = 50;

/** push.chatWord: on unless false, 0, "off", "false" or "no". */
function chatWordOn(cfg = {}) {
  const v = isObject(cfg?.push) ? cfg.push.chatWord : undefined;
  if (v === undefined || v === null) return true;
  return !(v === false || v === 0 || /^(?:off|false|no|0)$/i.test(String(v)));
}

// Fix round 7 (owner 17.12, "move intent to the LLM"): a fact, no word lists. The owner line holds the word "push".
const PUSH_RE = /\bpush\b/i;
const linesOf = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trim());

/** Does this owner message hold the word "push" (any case, word boundary)? Intent is the model's call. Pure. */
function isPushWord(text) {
  return PUSH_RE.test(String(text ?? ''));
}

const BLIND = Symbol('blind');
const WHOLE_REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;
const WHOLE_SYSTEM = /^\s*<(task-notification|agent-message|teammate-message)\b[^>]*>[\s\S]*<\/\1\s*>\s*$/i;
const SYSTEM_TAG = /<\/?(?:task-notification|agent-message|teammate-message|system-reminder)\b/i;
const HANDBACK_TEXT = /^\s*(?:\[Subagent hand-back\]|Another Claude session sent a message)/i;

/**
 * A row's text blocks outside the system frames, loop prompts included: null when all of them are Claude Code's own
 * reminder or system blocks, BLIND when a system tag sits anywhere else.
 */
function chatRowBlocks(content) {
  const blocks =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text)
        : [];
  // PUSH-HOLD-FLOW-1 r1 (FR-200): a whole REPL event block is Claude Code's own too (approval/transcript.js isReplEvent).
  const { isReplEvent } = require('./approval/transcript.js');
  const kept = blocks.filter((b) => !WHOLE_REMINDER.test(b) && !WHOLE_SYSTEM.test(b) && !isReplEvent(b));
  if (!kept.length) return null;
  // Fix round 7: a pure system row is dropped above (WHOLE_SYSTEM); a system tag plus owner text is an owner line (BLIND
  // below: newer than the word, never a word itself).
  // PUSH-FRICTION-1 (AUD-B3-5 review L2): a block with system tags keeps the owner's words outside the frames (the text
  // before the first tag and after the last, lib/approvalAsk.js outsideFrames), so a "push" sent in the same message as
  // a notification is read; nothing left outside, or a frame the reader cannot trust, is BLIND as before.
  const own = kept.map((b) => (SYSTEM_TAG.test(b) ? require('./approvalAsk.js').ownerTextOutsideFrames(b) : b));
  return own.some((b) => b === null) ? BLIND : own;
}

/**
 * The owner's words of a row's content (the rule of lib/approvalAsk.js rowWords): null when the row is Claude Code's
 * own (only whole reminder, system or loop prompt blocks), BLIND when chatRowBlocks is or it opens like a hand-back.
 */
function chatRowWords(content) {
  const own = chatRowBlocks(content);
  if (own === null || own === BLIND) return own;
  // FAULT-PUSH-1: a block that is a Ravenseat loop prompt as a whole is no owner line, so it is never newer than the word
  // and never one. A block that only quotes one, or stands beside one, is the owner's words. Each block is judged alone:
  // joined, a "stop" after a prompt could read as its last flag's value.
  const { isLoopRow } = require('./approval/transcript.js');
  const words = own.filter((b) => b.trim() && !isLoopRow(b));
  if (!words.length && own.some(isLoopRow)) return null;
  const text = words.join(' ');
  return HANDBACK_TEXT.test(text) ? BLIND : text;
}

/**
 * FAULT-PUSH-1 r1: does the row name the loop's call outside the system frames (the loose rule, isLoopPrompt)? A model
 * may have written it, so it only holds a push back (chatWordScan holdOnly).
 */
function namesLoopCall(content) {
  const own = chatRowBlocks(content);
  return Array.isArray(own) && own.some(require('./clients/claude/entries.js').isLoopPrompt);
}

// ---- PUSH-WORD-HOLD-1: the model's reading of the owner lines after the word ------------------------------------------
//
// Why (the 0.34.0 push, 2026-12-22): the owner ordered the push, then asked how it was going, and the status question
// took the word away. No word list tells a question from a stop (owner 17.12: intent is the model's call), so the model
// states its reading, as --reading does for the other owner lines: a comment at the end of the push line,
//   git push origin main # reading: how is it going / ok thanks
// that names EVERY owner line after the word. The guard checks the fact (each line is named), the model answers for the
// meaning, and the command stays in the transcript. A stop is an owner line too: with no reading, or one that leaves it
// out, the push is held. A line the session has not read yet, or one the guard cannot tell from an agent's, can never be
// named. The same comment carries the owner's yes to a held secret check (secretYesCheck).

/** How much of an owner line the reading shows. Every line is named, however many: a count could hide a stop. */
const READING_CUT = 80;
/** A held secret check's code as a reading item. */
const SECRET_CODE_ITEM = /^secret [0-9a-f]{12}$/;
/** PUSH-HOLD-FLOW-1 r1: where a held check's code goes in the reading; the model writes the code there, never the guard. */
const SECRET_SLOT = '<the secret code, only if the owner called that hold a false alarm>';
const shortHash = (s, n) => require('node:crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, n);

/**
 * A text as plain lower-case words (lib/approval/ownerSaid.js plainWords), safe to repeat in a shell comment: a symbol
 * is written as its code ("ok u1f44e"), since "ok" and a thumbs down is not "ok".
 */
const pushWords = (s) =>
  require('./approval/ownerSaid.js')
    .plainWords(String(s ?? ''))
    .replace(/[\p{S}%]/gu, (c) => ` u${c.codePointAt(0).toString(16)} `)
    .replace(/ +/g, ' ')
    .trim();

/**
 * The shown form of one owner line ({ key, text: pushWords }): its words, or the first of them, "..." and a hash of the
 * whole line, so two long lines that start alike are two items.
 */
function shownLine({ key, text }) {
  if (!text) return `message ${shortHash(key, 6)}`; // "??" has no words
  const chars = Array.from(text);
  return chars.length <= READING_CUT ? text : `${chars.slice(0, READING_CUT).join('').trim()} ... ${shortHash(text, 6)}`;
}

const readingItems = (reading) => String(reading ?? '').split('/').map(pushWords).filter(Boolean);

/** Does the push's reading name every one of these owner lines (as shown, or the whole line)? Pure. */
function pushReadingCovers(reading, lines) {
  const said = new Set(readingItems(reading));
  return lines.every((l) => said.has(pushWords(shownLine(l))) || (l.text !== '' && said.has(l.text)));
}

/** The reading text that names these owner lines. */
const pushReadingText = (lines) => [...new Set(lines.map(shownLine))].join(' / ');

/**
 * The reading on a push line ({ push: the line without the comment, reading }), or null. Only a push alone on one line,
 * with the comment at its end. Everything before the # is from a fixed set of plain ASCII characters: no quote (PowerShell
 * reads curly ones as quotes too), escape, operator, substitution or odd space, so the # starts a comment in Bash and in
 * PowerShell alike, and dropping it hides nothing that runs. Widen that set only with that in mind.
 */
function pushReadingOf(command) {
  const m = /^(git[ \t][\w \t./:=@+~,-]*)[ \t]#[ \t]*reading:([^\r\n]*)$/.exec(String(command ?? '').trim());
  return m && /(?:^|[ \t])push(?:[ \t]|$)/.test(m[1]) && m[2].trim() ? { push: m[1].trim(), reading: m[2].trim() } : null;
}

/**
 * The way on for a held push, for the model, or null. The comment it gives is always the full one: the secret codes the
 * push already names (`said`, its reading), the held ones, and every owner line that must be named, so one hold after
 * another never drops what an earlier reading passed.
 * @param {{ word?: string|null, named?: string|null, said?: string|null, waiting?: boolean, secrets?: { code: string|null,
 *   found: string|null, named: string|null, answered: boolean }[] }} x  word: the reading that would let the push word
 *   count; named: the one that already did; waiting: an owner message is still in the input queue; secrets: the held
 *   checks (secretYesCheck), code and found null when the findings are too many to show
 */
function pushReadingWay({ word = null, named = null, said = null, waiting = false, secrets = [] } = {}) {
  const split = (r) => (r ? r.split(' / ') : []);
  const isCode = (x) => SECRET_CODE_ITEM.test(x);
  // PUSH-HOLD-FLOW-1 r1 (owner 26.12, a middle way): a held check's code is never in the reading to copy, only in the
  // prose with its findings; the reading has SECRET_SLOT, which the model replaces with the code only when the owner
  // called it a false alarm. A code the push's own reading already names (`said`) is the model's call made: it stays.
  // A held check's code goes out only with its findings (not in the waiting line): the row that shows it starts the hold.
  const saidCodes = readingItems(said).filter(isCode);
  const held = [...new Set([...split(word).filter(isCode), ...(waiting ? [] : secrets.map((s) => s.code).filter(Boolean))])].filter((c) => !saidCodes.includes(c));
  const slot = waiting || !held.length ? [] : [SECRET_SLOT];
  const items = [...saidCodes, ...slot, ...[...split(word), ...split(named), ...secrets.flatMap((s) => split(s.named))].filter((x) => !isCode(x))];
  const replace = slot.length ? ` Write ${held.length > 1 ? 'a code' : 'the code'} (${held.join(', ')}) in place of ${SECRET_SLOT} only if the owner called that hold a false alarm (or the unfinished check fine); with no such answer, leave the slot out and the push stays held.` : '';
  // The reading stands last in the text, so it is copied as it is.
  const again = (more = []) => `run the same push again, alone on its line, ending in: # reading: ${[...new Set([...items, ...more])].join(' / ')}`;
  const read = 'Read the owner\'s lines in the chat (one with ... is longer there)';
  if (waiting)
    return (
      'A message from the owner is on its way into this chat (the input queue), so this push was not run. Read it first; it is no question for the owner. ' +
      `If it does not stop or change the push, ${again(['<that message in plain words>'])}`
    );
  if (secrets.some((s) => !s.code))
    return 'The secret check found more than can be shown here, so no answer in the chat can pass it. Fix the findings, or tell the owner how many there are: they can push from their own terminal.';
  if (!secrets.length) {
    if (!word) return null;
    // PUSH-HOLD-FLOW-1: a secret check held a push after the word (chatWordDecision gives its code with the lines).
    const answer = slot.length ? ` The secret check held a push after the word (${held.join(', ')}), so one of those lines may answer it.${replace}` : '';
    return `The owner wrote more after the word "push". ${read}.${answer} If one of them stops or changes the push, it stays held. If none does, ${again()}`;
  }
  const found = `All that the secret check found (${secrets.map((s) => `${s.code}: ${s.found}`).join('; ')}).`;
  if (secrets.every((s) => s.answered))
    return `${found} The owner wrote in the chat after this hold. ${read}. If they have not answered it, show them all of it and wait.${replace} Only if they say that it is a false alarm (or that the unfinished check is fine), and no line stops the push, ${again()}`;
  return (
    `${found} Show the owner all of it in the chat; their yes counts for this commit and these findings only.${replace} ` +
    `When they have answered there that it is a false alarm (or that the unfinished check is fine), ${again(['<their answer in plain words>'])}`
  );
}

/** What a row chatWordScan parses holds: an owner row, a queued message, or a scheduled prompt (OWNER-LINE-AGE-1). */
const CHAT_SCAN_MARKS = ['human', 'queue-operation', 'queued_command', 'CronCreate', '"scheduled"'];

/** How the push guard's own deny starts when Claude Code writes it back as a refused tool call's result. */
const GUARD_DENY = /^\s*(?:PreToolUse:[^\n]{0,300}?: )?(?:Held \([^)\n]*\): )?push-guard: /;

/** The texts of the guard's own denies in this main session row; none for a report or a file that quotes one. */
function guardDenyTexts(e) {
  if (e.type !== 'user' || e.origin?.kind === 'human' || !Array.isArray(e.message?.content)) return [];
  const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '');
  return e.message.content.filter((c) => c?.type === 'tool_result' && c.is_error === true).map((c) => textOf(c.content)).filter((t) => GUARD_DENY.test(t));
}

/** Is this row the guard's own deny in the main session, with `mark` in it? Not a report or a file that quotes one. */
function showsMark(e, mark) {
  return guardDenyTexts(e).some((text) => text.includes(mark));
}

/** A held secret check's code (lib/secretScan.js holdCode) as the guard's deny shows it. */
const SECRET_CODE = /\bsecret [0-9a-f]{12}\b/g;

/**
 * PUSH-HOLD-FLOW-1 (FR-199): the secret check codes this guard's own denies in the row show (the row of a held push).
 * Only a code, never a grant: secretYesCheck still wants the owner's answer after that hold.
 */
function shownCodes(e) {
  return [...new Set(guardDenyTexts(e).flatMap((t) => t.match(SECRET_CODE) ?? []))];
}

/**
 * The owner's latest line with "push" in a transcript's JSONL text, and whether a newer owner line came after it (with
 * no word: whether there is any owner line). Rows in file order. A queued (enqueue) row is only a newer line, never a
 * word: the session has not read it yet. A BLIND row is a newer line too. `pos` is the word row's UTF-8 byte offset in
 * the text (exact when the text starts at a row). `earlier`: the scheduled prompts from before the text
 * (scheduledBefore). `now` ends the wait for a queue entry that lost its dequeue. Pure.
 * PUSH-WORD-HOLD-1: with a word and newer lines also `later`, those lines ({ key, text: pushWords, typed: when the owner
 * typed it, ms or NaN }), `unread`: one more cannot be named, and `waiting`: because it is still in the input queue, on
 * its way in, or just taken back to be edited (else BLIND). With `holdMark` (a secret hold's code) `hold` is the same for the owner lines after the first
 * deny of this guard that shows it, with `at`, that row's time, or null.
 * @returns {{ word: { key: string, at: string, line: string, pos: number }|null, newer: boolean,
 *   later?: { key: string, text: string, typed: number }[], unread?: boolean, waiting?: boolean,
 *   hold?: { later: object[], unread: boolean, waiting: boolean, at: number }|null }}
 */
function chatWordScan(jsonlText, earlier = [], holdMark = null, now = Date.now()) {
  const { scheduledPrompts } = require('./clients/claude/entries.js');
  const { isScheduledText } = require('./approval/transcript.js');
  const { QUEUED_MAX_MS, takeQueued } = require('./clients/claude/ownerPending.js');
  const scheduled = new Set(earlier); // OWNER-LINE-AGE-1: the scheduled prompts seen so far; a queued row with one is no owner line
  let word = null;
  let pos = 0;
  // The owner lines after the word, and (PUSH-HOLD-FLOW-1) the secret codes the guard's own denies showed after it.
  let since = { later: [], blind: false, holds: [] };
  let hold = null; // the same after the row with holdMark
  // The input queue, as lib/approval/transcript.js ownerAnswerOf keeps it: Claude Code's own entries are marked `system`,
  // and `taken` holds the owner's entries a dequeue or remove took whose message has not come in yet.
  const queued = [];
  const taken = [];
  // When the owner last took waiting messages back to edit them (popAll), ms, or null. Those were never sent, but one may
  // come back as a stop: the push waits until an owner message typed after it comes in, at most QUEUED_MAX_MS. On purpose
  // stricter than ownerAnswerOf, which only drops them: there a dropped entry frees an answer, here it would free a push.
  let tookBack = null;
  const isSystem = (text) => chatRowWords(text) === null || isScheduledText(text, scheduled);
  const hash = (line) => shortHash(line, 32);
  const dropOwner = (test) => {
    for (let i = queued.length - 1; i >= 0; i -= 1) if (!queued[i].system && test(queued[i], i)) queued.splice(i, 1);
  };
  const keyOf = (e, line) => (typeof e.uuid === 'string' && e.uuid ? `uuid:${e.uuid}` : `row:${hash(line)}`);
  const add = (s, e, line, words, typed) => {
    if (words === BLIND) s.blind = true;
    else s.later.push({ key: keyOf(e, line), text: pushWords(words), typed });
  };
  // `upTo`: when this message was queued, ms. It passes the entries queued at or before that, never a newer one, which is
  // still unread (NaN passes none). Infinity, all of them, when nothing says which entry was its own (PUSH-WAIT-NEWER-1).
  const take = (e, line, words, at, typed, start, upTo) => {
    if (words === null) return;
    if (words !== BLIND) for (const q of queued) if (q.at <= upTo) q.passed = true;
    if (typed >= tookBack) tookBack = null;
    if (hold) add(hold, e, line, words, typed);
    if (words !== BLIND && isPushWord(words)) {
      const pushLine = linesOf(words).find((l) => PUSH_RE.test(l)) ?? 'push';
      // full (PUSH-DOCS-1): the whole line when `line` is cut, for what the line names.
      word = { key: keyOf(e, line), at: String(at ?? ''), line: pushLine.slice(0, 60), pos: start, ...(pushLine.length > 60 ? { full: pushLine } : {}) };
      since = { later: [], blind: false, holds: [] };
    } else add(since, e, line, words, typed);
  };
  // FAULT-PUSH-1 r2: the one rule for a row that names the loop call (namesLoopCall), which a model may have written: it
  // only holds, so it never goes through take. It is a line to name after the word and after a hold, with no time, so it
  // answers no hold; it is never the word, and an owner message that waits, is on its way in or was taken back stays so.
  // The one entry it takes is its own (takeOwn).
  const holdOnly = (e, line, words, content, queuedAt = NaN) => {
    if (hold) add(hold, e, line, words, NaN);
    add(since, e, line, words, NaN);
    takeOwn(content, queuedAt);
  };
  // The queue entry of a row that names the loop call: the same text (also when the row is a block list, or has a reminder
  // block added), or (an owner's has none) the time a mid-turn row was queued.
  const takeOwn = (content, queuedAt = NaN) => {
    const isOwn = (q) => (q.noText ? Math.abs(q.at - queuedAt) <= 5 : typeof q.text === 'string' && isScheduledText(content, new Set([q.text.trim()])));
    for (const list of [taken, queued]) {
      const i = list.findIndex((q) => !q.system && isOwn(q));
      if (i >= 0) {
        list.splice(i, 1);
        return;
      }
    }
  };
  for (const line of String(jsonlText ?? '').split('\n')) {
    const start = pos;
    pos += Buffer.byteLength(line, 'utf8') + 1;
    if (!line || line[0] !== '{') continue;
    // Only rows that can be the owner's are parsed (a long tool output is skipped unread): an owner row names "human",
    // a queued message is a queue-operation or a queued_command. A scheduled prompt's row names CronCreate or "scheduled".
    const marked = holdMark !== null && !hold && line.includes(holdMark);
    const denied = word !== null && line.includes('push-guard: ') && /secret [0-9a-f]{12}/.test(line);
    if (!marked && !denied && !CHAT_SCAN_MARKS.some((m) => line.includes(m))) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
    if (!isObject(e) || e.isSidechain === true) continue;
    for (const p of scheduledPrompts(e)) scheduled.add(p.trim());
    if (e.type === 'queue-operation') {
      const known = typeof e.content === 'string'; // an owner message's enqueue row has no text
      if (e.operation === 'enqueue') {
        const at = Date.parse(e.timestamp ?? ''); // node-safety-ok: NaN keeps waiting (never at or before a row's time)
        queued.push({ at, text: known ? e.content : '[message]', noText: !known, system: known && isSystem(e.content), blind: known && chatRowWords(e.content) === BLIND });
      } else if (e.operation === 'dequeue' || e.operation === 'remove') {
        const q = takeQueued(queued, e.content, isSystem);
        if (q && !q.system && !q.blind) taken.push(q);
      } else if (e.operation === 'popAll') {
        // The owner's own go back into the input field; Claude Code's stay in the queue.
        if (queued.some((q) => !q.system)) tookBack = Date.parse(e.timestamp ?? ''); // node-safety-ok: NaN keeps waiting
        dropOwner(() => true);
      }
      continue;
    }
    if (marked && showsMark(e, holdMark)) hold = { later: [], blind: false, at: Date.parse(e.timestamp ?? '') }; // node-safety-ok: NaN means no line counts as an answer to it
    if (denied) for (const c of shownCodes(e)) if (!since.holds.includes(c)) since.holds.push(c);
    const meta = (x) => x.isMeta === true || x.turnOrigin === 'task_notification' || x.turnOrigin === 'scheduled';
    // A scheduled prompt that names the loop call, by its row's mark or word for word: no owner line, and neither is the
    // entry it was queued as, which may have come before anything showed the prompt as scheduled.
    if (e.type === 'user' && namesLoopCall(e.message?.content) && (e.turnOrigin === 'scheduled' || isScheduledText(e.message.content, scheduled))) {
      takeOwn(e.message.content);
      continue;
    }
    if (e.type === 'user' && e.origin?.kind === 'human' && e.isCompactSummary !== true) {
      const words = meta(e) ? null : chatRowWords(e.message?.content);
      if (words === null) continue;
      if (namesLoopCall(e.message?.content)) {
        holdOnly(e, line, words, e.message?.content);
        continue;
      }
      // The row's time is when it came in; a queued message was typed when it was queued (NaN when that is not known).
      const cameIn = Date.parse(e.timestamp ?? ''); // node-safety-ok: NaN means it is no answer to a hold
      // An owner message's enqueue row has no text, so with no dequeue of it (or one that took a system entry) this row is
      // read as the oldest such entry: an answer to a hold is never dated later than it can have been typed.
      const sameText = queued.findIndex((q) => !q.system && q.text === e.message?.content);
      const own = taken.length ? -1 : sameText >= 0 ? sameText : queued.findIndex((q) => !q.system && q.noText);
      const typed = Math.min(cameIn, ...taken.map((q) => q.at), ...(own >= 0 ? [queued[own].at] : []));
      take(e, line, words, e.timestamp, typed, start, taken.length || sameText >= 0 ? typed : Infinity);
      // It took its own entry and the older ones. An entry with no dequeue is still unread when this one had a dequeue, or
      // when it came after this one; else the message was typed at rest, and what is left has lost its dequeue. So has one
      // that waited longer than ownerPending's QUEUED_MAX_MS when this row took an entry with no text (a time that does not
      // parse keeps waiting).
      const lost = (q) => sameText < 0 && cameIn - q.at > QUEUED_MAX_MS;
      if (!taken.length) dropOwner((q, i) => own < 0 || i <= own || lost(q));
      taken.length = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment?.type === 'queued_command' &&
      (e.attachment.origin?.kind === 'human' || e.attachment.humanTurn === true)
    ) {
      const wasScheduled = isScheduledText(e.attachment.prompt, scheduled);
      // As for a scheduled prompt's own turn above: the entry it was queued as goes with it.
      if (namesLoopCall(e.attachment.prompt) && (e.attachment.turnOrigin === 'scheduled' || wasScheduled)) takeOwn(e.attachment.prompt);
      const words = meta(e.attachment) || wasScheduled ? null : chatRowWords(e.attachment.prompt);
      if (words === null) continue;
      if (namesLoopCall(e.attachment.prompt)) {
        holdOnly(e, line, words, e.attachment.prompt, Date.parse(e.attachment.timestamp ?? '')); // node-safety-ok: NaN matches no entry's time
        continue;
      }
      // Its own queue entry, then the older ones whose dequeue was lost. A newer one is still waiting (5 ms: Claude Code
      // can stamp the enqueue row just after the message). The attachment's own time is when it was queued, the row's is
      // when it came in, which says nothing about when it was typed.
      // PUSH-HOLD-FLOW-1 r1: Claude Code 2.1.352 writes the prompt as a list of text blocks; its text is the queue entry's.
      const raw = e.attachment.prompt;
      const prompt = typeof raw === 'string' ? raw : Array.isArray(raw) && raw.length > 0 && raw.every((c) => c?.type === 'text' && typeof c.text === 'string') ? raw.map((c) => c.text).join('\n') : undefined;
      const dequeued = taken.length > 0;
      const own = takeQueued(dequeued ? taken : queued, prompt, isSystem);
      const queuedAt = Date.parse(e.attachment.timestamp ?? ''); // node-safety-ok: both uses below check it with Number.isFinite
      const times = [queuedAt, own?.at].filter(Number.isFinite);
      const typed = times.length ? Math.min(...times) : NaN;
      const known = dequeued || (own && own.text === prompt) ? typed : Infinity;
      take(e, line, words, e.attachment.timestamp || e.timestamp, typed, start, Number.isFinite(queuedAt) ? queuedAt + 5 : known);
      dropOwner((q) => q.at <= typed + 5); // NaN drops nothing, so the entries keep waiting
    }
  }
  // PUSH-WAIT-STALE-1: an entry has lost its dequeue, and holds nothing, only when it is over QUEUED_MAX_MS old now AND an
  // owner message queued at or after it came in (`passed`, take above; also one that nothing ties to an entry). Age alone
  // never ends the wait: a stop typed during a long agent call is unread for as long as the call runs. An entry whose time
  // (or `now`) is no number keeps waiting.
  const left = queued.filter((q) => !q.system && !(q.passed && now - q.at > QUEUED_MAX_MS));
  const editing = tookBack !== null && !(now - tookBack > QUEUED_MAX_MS);
  const waiting = taken.length > 0 || editing || left.some((q) => !q.blind);
  const blind = left.some((q) => q.blind);
  const newer = since.later.length > 0 || since.blind || blind || waiting;
  const state = (s) => ({ later: s.later, unread: s.blind || blind || waiting, waiting });
  return {
    word,
    newer,
    ...(word && newer ? state(since) : {}),
    ...(word && newer && since.holds.length ? { holds: since.holds } : {}),
    ...(holdMark === null ? {} : { hold: hold ? { ...state(hold), at: hold.at } : null }),
  };
}

/**
 * The decision on one plain push of the base. `scan` is chatWordScan over the transcript (the tail, or from the active
 * word's own row on). The word always comes from the transcript, never from a file (fix round 1 H1: a forged file must
 * not stand in for the owner's row). `mark` is the word's marker in the guarded owner-said-spent/ folder (fix round 2
 * M1): null when the word was never used, CHAT_WORD_BAD_MARK when it cannot be read (asks), else { tips, firstPushAt,
 * spent }. `state` (CHAT_WORD_FILE) can only add spent keys, never take one away. Fix round 6 (acceptance 2 as
 * written): a used word re-pushes while `ci` (chatWordCi for the marker's tips) is not green, within the 24 h limit, and
 * is spent once it is green. Fix round 7: a word not used yet counts while it is the owner's newest line, or
 * (PUSH-WORD-HOLD-1) while `reading`, the model's, names every owner line after it; else `reading` in the answer is the
 * text that would. A line the session has not read, or the guard cannot, is never covered; `waiting` says the first of
 * the two is all that holds it now: the session reads the message and pushes again, with no question to the owner. Pure.
 * @returns {{ skip: true, word: object, repush: boolean, read?: string } |
 *   { skip: false, why: string, spend?: string, reading?: string, waiting?: true }}
 */
function chatWordDecision({ scan, state = null, mark = null, now = Date.now(), ci = () => 'open', reading = null, again = false }) {
  const spent = new Set(Array.isArray(state?.spent) ? state.spent : []);
  const word = scan?.word ?? null;
  if (!word || typeof word.key !== 'string') return { skip: false, why: 'no line of yours with "push" found in the chat' };
  const at = Date.parse(word.at ?? '');
  if (!Number.isFinite(at) || now - at > CHAT_WORD_MAX_MS) return { skip: false, why: 'your "push" is over 24 h old or has no readable time' };
  if (mark === CHAT_WORD_BAD_MARK || (mark !== null && !isObject(mark))) return { skip: false, why: 'the record of your "push" cannot be read' };
  // PUSH-DOCS-2 (`again`: a branch in push.allowBranches): a word that has opened any push goes on opening these.
  if (again && mark) return { skip: true, word, repush: true };
  if (mark?.spent === true && mark.spentBy === 'tag') return { skip: false, why: TAG_TOOK_WORD };
  if (mark?.spent === true && mark.spentBy === 'branch') return { skip: false, why: BRANCH_TOOK_WORD, branches: Array.isArray(mark.branches) ? mark.branches : [] };
  if (mark?.spent === true && mark.spentBy === 'override') return { skip: false, why: OVERRIDE_TOOK_WORD };
  if (spent.has(word.key) || mark?.spent === true) return { skip: false, why: 'your "push" is spent (CI went green on a tip it pushed)' };
  // A word used for allowed branches alone has not been used for the base yet.
  if (mark && mark.allowed !== true) {
    if (ci(mark) === 'green') return { skip: false, spend: word.key, why: 'your "push" is spent: CI is green on a tip it pushed' };
    return { skip: true, word, repush: true };
  }
  if (scan.newer) {
    const later = Array.isArray(scan.later) ? scan.later : [];
    if (scan.waiting) return { skip: false, why: 'a newer message of yours came after it that this session has not read yet', reading: pushReadingText(later), waiting: true };
    if (scan.unread || !later.length) return { skip: false, why: 'a newer message of yours came after it that the guard cannot read' };
    // PUSH-HOLD-FLOW-1 (FR-199): a secret check that held a push after the word goes with the lines, so the held line
    // names it at once. pushReadingWay shows its code in the prose only, never in the reading to copy (r1, owner 26.12).
    const holds = Array.isArray(scan.holds) ? scan.holds.filter((c) => SECRET_CODE_ITEM.test(c)) : [];
    if (!pushReadingCovers(reading, later)) return { skip: false, why: 'a newer message of yours came after it, and the push does not name it as read', reading: [...holds, pushReadingText(later)].join(' / ') };
    return { skip: true, word, repush: false, read: pushReadingText(later) };
  }
  return { skip: true, word, repush: false };
}

const TAG_TOOK_WORD = 'your "push" was the answer that let a tag through, and no earlier "push" counts after it: this push needs a new "push"';
const BRANCH_TOOK_WORD = 'your "push" let another branch through, and it counts for that push alone: this push needs a new "push"';
const OVERRIDE_TOOK_WORD = 'your "push" was for the push that your override word let through: this push needs a new "push"';
/** The marker that cannot be read: chatWordDecision asks. */
const CHAT_WORD_BAD_MARK = Symbol('bad-mark');

/** A word's marker after a decision: spent (spend), a re-push tip added, or the first use. Null: nothing to write. Pure. */
function chatWordMark({ mark = null, decision, tip, now = Date.now() }) {
  const old = isObject(mark) ? mark : null;
  const iso = new Date(now).toISOString();
  if (decision?.spend) return { ...(old ?? {}), key: decision.spend, spent: true, spentAt: iso };
  if (!decision?.skip) return null;
  const sha = typeof tip === 'string' && tip ? [tip] : [];
  if (decision.repush && old) return { ...old, tips: [...new Set([...(Array.isArray(old.tips) ? old.tips : []), ...sha])].slice(-20), lastPushAt: iso };
  return { key: decision.word.key, at: decision.word.at, tips: sha, firstPushAt: iso, lastPushAt: iso, spent: false };
}

/** The line printed when the question is skipped. `read`: the owner lines after the word the model named as read. */
function chatWordLine(word, cli = 'ravenseat', read = null) {
  const t = Date.parse(word?.at ?? '');
  const when = Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'time unknown';
  const intent = read
    ? `You wrote more after it, and I read none of it as a stop: ${read}. The code only checks that each of those lines is named; the model judges what you meant.`
    : CHAT_WORD_INTENT;
  return (
    `I pushed on your chat word "${word?.line ?? 'push'}" (${when}) by default (push.chatWord on). ${intent} ` +
    `To change it: ${cli} settings set push.chatWord off (every push asks again).`
  );
}

/**
 * PUSH-CHAT-2 (review M2): the sentence the model reads with the chat-word line. The code checks a fact only; the
 * owner's intent is the model's call (owner 17.12), so the model is told that, and that the re-push cover outlasts
 * newer lines.
 */
const CHAT_WORD_INTENT =
  'The code only checks that your newest owner line holds the word push; the model judges what you meant (a condition, ' +
  '"ingen push", "push on green", "wait") before it pushes, and a stop line from you after a push also holds CI-fix re-pushes.';

/**
 * PUSH-CHAT-2 (review L1), KS-S41: the line when the full record of the use failed (after one retry) but its marker was
 * written. This push goes on and the marker still spends the word on green; only the read hint is missing, so a re-push
 * of a word that has left the transcript tail asks.
 */
const CHAT_WORD_UNRECORDED =
  'The read hint for your chat "push" could not be saved (its use is recorded), so a CI-fix re-push after the word has left the recent chat asks.';

/**
 * The state after a decision: the word recorded with the tip (skip), or spent (spend). `wordOffset` is the byte offset
 * of the word's own row in `transcript`, where a re-push reads from (the row is read back, never trusted). Pure.
 */
function chatWordNext({ state, decision, tip, now = Date.now(), transcript = null, wordOffset = null }) {
  const old = isObject(state) ? state : {};
  const spent = (Array.isArray(old.spent) ? old.spent : []).filter((k) => typeof k === 'string');
  let active = isObject(old.active) ? old.active : null;
  const iso = new Date(now).toISOString();
  if (decision?.spend) return { active: active?.key === decision.spend ? null : active, spent: [...spent, decision.spend].slice(-CHAT_WORD_SPENT_MAX) };
  if (!decision?.skip) return { active, spent };
  const sha = typeof tip === 'string' && tip ? [tip] : [];
  if (decision.repush && active) return { active: { ...active, tips: [...new Set([...(active.tips ?? []), ...sha])].slice(-20), lastPushAt: iso }, spent };
  // A new word: the one it replaces is spent with it.
  if (active?.key && active.key !== decision.word.key) spent.push(active.key);
  active = { key: decision.word.key, at: decision.word.at, line: decision.word.line, tips: sha, firstPushAt: iso, lastPushAt: iso, transcript, wordOffset };
  return { active, spent: spent.slice(-CHAT_WORD_SPENT_MAX) };
}

/** Bytes [from, to) of a file. */
function readBytes(fs, file, from, to) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.max(0, to - from));
    fs.readSync(fd, buf, 0, buf.length, from);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

/** Bytes [from, to) of a file as text. */
function readRange(fs, file, from, to) {
  return readBytes(fs, file, from, to).toString('utf8');
}

/**
 * The whole rows of a file from byte `from` to `to` as text, and the byte offset the text starts at: a read that starts
 * inside a row drops that row's rest, so chatWordScan's `pos` plus `start` is the exact byte offset of a row.
 */
function rowsFrom(fs, file, from, to) {
  let buf = readBytes(fs, file, Math.max(0, from - 1), to);
  let start = Math.max(0, from - 1);
  if (from > 0) {
    const nl = buf.indexOf(0x0a);
    if (nl < 0) return { text: '', start: to };
    buf = buf.subarray(nl + 1);
    start += nl + 1;
  }
  return { text: buf.toString('utf8'), start };
}

/**
 * The rows of a Codex or Antigravity session file as Claude Code writes them (clients/<client>/session.js, the readers
 * approval/hostOwner.js uses too), or null for Claude Code's own transcript. There a row or its turn says who wrote it, so no
 * older part is searched for scheduled prompts. Throws for a session no person writes in (codex exec, a subagent): no word counts there.
 */
function clientRows(file) {
  const reader = [require('./clients/antigravity/session.js'), require('./clients/codex/session.js')].find((r) => r.isSession(file));
  if (!reader) return null;
  const tail = reader.readTail(file);
  if (!tail) throw new Error('no person writes in this session');
  return { text: tail.text, start: 0 };
}

/** How much of the transcript scheduledBefore holds in memory at a time. */
const SCHEDULE_STEP = 8 * 1024 * 1024;

/**
 * The scheduled prompts (trimmed) in the rows of a transcript before byte `to`, the start of a row. Without them a prompt
 * scheduled long ago reads as the owner's own message once its CronCreate row is out of the tail. The whole part is
 * searched as bytes and only a row with a mark is parsed. A failed read throws (chatWordCheck asks).
 */
function scheduledBefore(fs, file, to) {
  const { scheduledPrompts } = require('./clients/claude/entries.js');
  const found = new Set();
  let rest = Buffer.alloc(0);
  for (let at = 0; at < to; at += SCHEDULE_STEP) {
    const buf = Buffer.concat([rest, readBytes(fs, file, at, Math.min(to, at + SCHEDULE_STEP))]);
    const end = buf.lastIndexOf(0x0a) + 1; // the rows that are whole; the last one ends at `to`
    for (const mark of ['CronCreate', '"scheduled"']) {
      for (let i = buf.indexOf(mark); i >= 0 && i < end; ) {
        const stop = buf.indexOf(0x0a, i);
        try {
          const row = JSON.parse(buf.subarray(buf.lastIndexOf(0x0a, i) + 1, stop).toString('utf8'));
          if (row?.isSidechain !== true) for (const p of scheduledPrompts(row)) found.add(p.trim());
        } catch {
          // error-ignored: a row that is not JSON holds no prompt, as in chatWordScan
        }
        i = buf.indexOf(mark, stop);
      }
    }
    rest = buf.subarray(end);
  }
  return found;
}

/** The longest owner row read back to check a recorded word (a long pasted message still fits). */
const CHAT_WORD_ROW_MAX = 512 * 1024;

/**
 * Fix round 1 H1: is the row at `offset` in `file` the owner's own push word `active` names (the same key, so the same
 * uuid or row text, and the same push line)? Read from the transcript, so a forged state file only says where to look.
 */
function wordRowAt(fs, file, offset, size, active) {
  if (!Number.isInteger(offset) || offset < 0 || offset >= size) return null;
  if (offset > 0 && readBytes(fs, file, offset - 1, offset)[0] !== 0x0a) return null; // not the start of a row
  const buf = readBytes(fs, file, offset, Math.min(size, offset + CHAT_WORD_ROW_MAX));
  const nl = buf.indexOf(0x0a);
  if (nl < 0) return null;
  const word = chatWordScan(buf.subarray(0, nl).toString('utf8')).word;
  return word && word.key === active.key && word.line === active.line ? word : null;
}

/**
 * PUSH-CHAT-1: may the owner-mode question for this push be skipped on the owner's chat word? Reads the transcript, the
 * word's marker in `folder`/owner-said-spent/, the read hint file in `folder`, and (for a re-push only) the CI file and
 * the time log's tail. Never throws: any error, a missing transcript or folder asks (fail closed).
 * PUSH-DOCS-2 (`again`): for a branch in push.allowBranches the word counts by its time and form alone, whatever it was used
 * for and however often. Its first use is recorded as `allowed`, which opens and spends nothing for any other push.
 * @param {{ cfg: object, transcript?: string|null, folder?: string|null, tip?: string|null, timeLog?: string|null,
 *   now?: number, cli?: string, fsImpl?: object, reading?: string|null, again?: boolean }} x  reading: pushReadingOf the push line
 * @returns {{ skip: true, repush: boolean, line: string, at: string, said: string, commit: () => true|string|false, read?: string } |
 *   { skip: false, why: string, reading?: string, waiting?: true }}
 *   `repush`: the word has let a push go before. `reading`: the text that would let the word count, when only that is
 *   missing (chatWordDecision). `read`: the owner lines after the word that the push named. `commit` records the use (call it only
 *   when the push goes on): true when recorded; after a failed write and one retry, the line to print when the marker
 *   alone was written (the push goes on), or false when not even the marker was (ask).
 */
function chatWordCheck({ cfg, transcript = null, folder = null, tip = null, timeLog = null, now = Date.now(), cli = 'ravenseat', fsImpl = null, reading = null, again = false }) {
  if (!chatWordOn(cfg)) return { skip: false, why: 'push.chatWord is off' };
  if (typeof transcript !== 'string' || !transcript || typeof folder !== 'string' || !folder) return { skip: false, why: 'no chat transcript to read' };
  try {
    const fs = fsImpl ?? require('node:fs'); // fsImpl: a test's failing writes
    const path = require('node:path');
    const file = path.join(folder, CHAT_WORD_FILE);
    // The read hint only (fix round 2): a missing or broken one means the tail is read, and the marker still decides.
    let state = null;
    try {
      state = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      state = null; // error-ignored: no hint; the marker in owner-said-spent/ decides used or spent
    }
    const own = path.resolve(transcript);
    const size = fs.statSync(own).size;
    const active = isObject(state?.active) ? state.active : null;
    // The tail, or (a re-push of a word now out of the tail) from the word's own row on, once that row is read back from
    // the transcript and found to be the owner's word the file names. The word itself is always the scan's.
    let from = Math.max(0, size - CHAT_WORD_TAIL);
    const at = active?.wordOffset;
    if (active && active.transcript === own && Number.isInteger(at) && at < from && size - at <= CHAT_WORD_REGION_MAX && wordRowAt(fs, own, at, size, active)) from = at;
    const rows = clientRows(own) ?? rowsFrom(fs, own, from, size);
    let scan = chatWordScan(rows.text, [], null, now);
    // The rest of the file is read only when there is a word it could change.
    const earlier = scan.word && rows.start > 0 ? scheduledBefore(fs, own, rows.start) : null;
    if (earlier?.size) scan = chatWordScan(rows.text, earlier, null, now);
    // Fix round 2 M1: whether the word was used or spent is its marker in the guarded owner-said-spent/ folder.
    const markDir = path.join(folder, CHAT_WORD_MARK_DIR);
    const markFile = scan.word ? path.join(markDir, chatWordMarkName(scan.word.key)) : null;
    let mark = null;
    if (markFile) {
      try {
        const m = JSON.parse(fs.readFileSync(markFile, 'utf8'));
        mark = isObject(m) && m.key === scan.word.key ? m : CHAT_WORD_BAD_MARK;
      } catch (e) {
        mark = e?.code === 'ENOENT' ? null : CHAT_WORD_BAD_MARK;
      }
    }
    // OWNER-RECORD-PROTECT-1 r1 (gap H1): no marker means "never used" only while the spent store's log holds no row for
    // the word and the store is whole; a lost store counts every word said at or before the loss as spent (spend.js).
    const spendLib = require('./approval/spend.js');
    const ledgerKey = scan.word ? chatWordMarkName(scan.word.key) : null;
    if (ledgerKey && mark === null && spendLib.spentKeyUsed(folder, ledgerKey, Date.parse(scan.word.at), { now })) {
      return { skip: false, why: 'your "push" counts as used: its record in owner-said-spent/ was lost' };
    }
    const ci = (a) => {
      const ciState = require('./baseHealth.js').readCiState(folder);
      let rows = [];
      try {
        const logSize = timeLog ? fs.statSync(timeLog).size : 0;
        rows = readRange(fs, timeLog, Math.max(0, logSize - 512 * 1024), logSize)
          .split('\n')
          .filter((l) => l.includes('"ciWatch"'))
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null; // a cut first line
            }
          });
      } catch {
        rows = []; // no time log: the CI file alone
      }
      // PUSH-FRICTION-1 (P0-2): only a green on the base branch since the word's first push spends it.
      const base = typeof cfg?.baseBranch === 'string' && cfg.baseBranch ? cfg.baseBranch : 'main';
      return require('./ciWatch.js').chatWordCi({ tips: a.tips, ciState, ciRows: rows, since: a.firstPushAt ?? null, base });
    };
    const decision = chatWordDecision({ scan, state, mark, now, ci, reading, again });
    const nextMark = () => ({ ...chatWordMark({ mark, decision, tip, now }), ...(again ? { allowed: true, tips: [] } : {}) });
    // The read hint first, then the marker (what the decision trusts): fix round 4, a use whose hint write fails leaves
    // no marker behind, so the push that is then asked does not count as the word's first push.
    const write = () => {
      const next = chatWordNext({ state, decision, tip, now, transcript: own, wordOffset: rows.start + (decision.word?.pos ?? 0) });
      fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
      fs.mkdirSync(markDir, { recursive: true });
      fs.writeFileSync(markFile, `${JSON.stringify(nextMark(), null, 2)}\n`);
      spendLib.recordSpentKey(folder, ledgerKey, { now }); // OWNER-RECORD-PROTECT-1 r1: the log row shows a lost marker
    };
    // A spend only makes the guard stricter: written at once. A use is written by `commit` (fix round 1 M2), which the
    // hook calls only when the push goes on with no other question or deny, so an asked or refused push uses nothing.
    if (decision.spend) write();
    // spend: for a push the owner's override word opens: this "push" was for that push, so it opens no later one.
    const spend = () => spendChatWord(folder, scan.word.key, now, 'override');
    if (!decision.skip) return { skip: false, why: decision.why, ...(decision.reading ? { reading: decision.reading, spend } : {}), ...(decision.waiting ? { waiting: true } : {}), ...(decision.branches ? { branches: decision.branches } : {}) };
    // PUSH-CHAT-2 (review L1): true when the use is recorded. A failed write (EBUSY or EPERM on Windows) is tried once
    // more. KS-S41 (HOOK-CHATWORD-1 review security L1): then the marker alone is written, since it is what spends the
    // word once CI is green; with it the push goes on and commit returns the one line to print (CHAT_WORD_UNRECORDED: the
    // read hint is missing, so a re-push of a word no longer in the chat tail asks). With no marker the word could never
    // be spent and would cover every later push for 24 h, so commit returns false and the hook asks (fail closed).
    const commit = () => {
      if (again && mark) return true; // recorded before; the record of the other pushes stays as it is
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          write();
          return true;
        } catch {
          // error-ignored: tried once more, then the marker alone below
        }
      }
      try {
        fs.mkdirSync(markDir, { recursive: true });
        fs.writeFileSync(markFile, `${JSON.stringify(nextMark(), null, 2)}\n`);
        spendLib.recordSpentKey(folder, ledgerKey, { now });
        return CHAT_WORD_UNRECORDED;
      } catch {
        return false; // error-ignored: no marker, so the hook asks the owner question (fail closed)
      }
    };
    return { skip: true, repush: decision.repush, line: chatWordLine(decision.word, cli, decision.read), at:decision.word.at, commit, said: decision.word.full ?? decision.word.line, ...(decision.read ? { read: decision.read } : {}) };
  } catch (e) {
    return { skip: false, why: `the chat word could not be checked (${e?.code ?? e?.message ?? 'error'})` };
  }
}

/**
 * PUSH-WORD-HOLD-1: may a held secret check go through on the owner's chat yes? `code` is lib/secretScan.js holdCode (the
 * exact tip and findings). Yes only when the push line's `reading` holds the code and names every owner line the main
 * session's transcript has after the hold that showed the code, at least one of them typed after it (by its own time: a
 * message typed before the hold can come in after it, and one with no time is no answer). A sidechain row, an agent's
 * message or a loop prompt is no owner line (chatWordScan). Whether the line says yes is the model's call; without an
 * answer there is nothing to call. Never throws: anything it cannot read keeps the hold.
 * @returns {{ ok: true, said: string, named: string } | { ok: false, named: string|null, answered: boolean, waiting?: true }}
 *   said: the lines typed after the hold; named: every owner line the reading must name; waiting: the push names the
 *   code, and an owner message is still in the input queue
 */
function secretYesCheck({ transcript = null, code, reading = null, now = Date.now(), fsImpl = null }) {
  const no = { ok: false, named: null, answered: false };
  if (typeof transcript !== 'string' || !transcript || typeof code !== 'string' || !code) return no;
  try {
    const fs = fsImpl ?? require('node:fs');
    const own = require('node:path').resolve(transcript);
    const size = fs.statSync(own).size;
    const rows = rowsFrom(fs, own, Math.max(0, size - CHAT_WORD_REGION_MAX), size);
    if (!rows.text.includes(code)) return no;
    const hold = chatWordScan(rows.text, rows.start > 0 ? scheduledBefore(fs, own, rows.start) : [], code, now).hold;
    if (!hold) return no;
    const named = pushReadingText(hold.later) || null;
    const answers = hold.later.filter((l) => l.typed > hold.at); // false when either time is missing
    const codeNamed = readingItems(reading).includes(code);
    if (hold.waiting && codeNamed) return { ...no, named, waiting: true };
    if (hold.unread) return { ...no, named };
    if (answers.length && codeNamed && pushReadingCovers(reading, hold.later)) return { ok: true, said: pushReadingText(answers), named };
    return { ...no, named, answered: answers.length > 0 };
  } catch {
    return no; // error-ignored: the secret question stays (fail closed)
  }
}

// ---- PUSH-DOCS-1: a red check asks once in push mode owner -----------------------------------------------------------------
//
// Why: the held line said "say yes only if you mean to push past it", and no yes in the chat could count for it, so the owner
// had to push by hand. The push guard now shows a code for this commit and these checks; the owner's plain yes after that
// hold lets the same command through. A new commit or another red check is another code, so it asks again.

/** The code of a red hold: the commit and what push-check says is red on it. Pure. */
const redCode = (tip, reason) => `red ${shortHash(`${tip}\n${reason}`, 12)}`;

/** What a push question or order may say about the check, beside the push itself (pushQuestionOf knows no such words). */
const PAST_CHECK = /[ \t]+(?:(?:past|forbi)[ \t]+(?:the|this|den|denne)[ \t]+(?:(?:red|unread|røde)[ \t]+)?(?:checks?|sjekken)|anyway|likevel)(?=[ \t?.!,]|$)/giu;
const pastCheckOff = (text) => String(text ?? '').replace(PAST_CHECK, '');
/** Does the message with the question name the check? */
const NAMES_CHECK = /(?<!\p{L})(?:red|unread|checks?|røde?|sjekk(?:en)?)(?!\p{L})/iu;

/**
 * Is this owner line an order to push the base and nothing else ("push main", "push main at 1234567 anyway", "ok, push")?
 * Every word must be known (namesPush, BARE_PUSH), so another branch, a tag, a "not" or a "wait" is no such order. A bare
 * "push" is none when it answers a question about another push (`asked`). Pure.
 */
function ordersBase(text, asked, target) {
  const words = askWords(pastCheckOff(text));
  const lead = words.join(' ').toLowerCase().match(ORDER_OPENING);
  const order = words.slice(lead ? lead[0].trim().split(' ').length : 0);
  if (!PUSH_ORDER.has(String(order[0] ?? '').toLowerCase())) return false;
  if (order.some((w) => w === target.base || w === `${target.remote}/${target.base}`)) return namesPush(order, target).ok;
  if (!BARE_PUSH.test(order.join(' ').toLowerCase()) || order.some((w) => TAG_WORDS.has(w.toLowerCase()))) return false;
  return !/\bpush/i.test(require('./approval/ownerCall.js').askedQuestions(String(asked ?? '')));
}

/**
 * Did the owner say yes to this red hold? Only their newest line counts, typed after the guard's own line that showed
 * `code`, within 24 hours: a plain yes to the one question that names the push of the base, in a message that names the
 * check, or a new order to push the base (ordersBase). A question mark, or a message still on its way, holds. `named`:
 * every owner line since the hold, which the yes answers for, so the push word before it still counts. Never throws (fail closed).
 * @returns {{ ok: true, named: string, said: string } | { ok: false }}
 */
function redYesCheck({ cfg = {}, transcript = null, code, tip, now = Date.now(), fsImpl = null }) {
  const no = { ok: false };
  if (!chatWordOn(cfg) || typeof transcript !== 'string' || !transcript) return no;
  try {
    const fs = fsImpl ?? require('node:fs');
    const own = require('node:path').resolve(transcript);
    const size = fs.statSync(own).size;
    const rows = clientRows(own) ?? rowsFrom(fs, own, Math.max(0, size - CHAT_WORD_REGION_MAX), size);
    if (!rows.text.includes(code)) return no;
    const hold = chatWordScan(rows.text, rows.start > 0 ? scheduledBefore(fs, own, rows.start) : [], code, now).hold;
    if (!hold || hold.waiting || hold.unread || !(hold.later.at(-1)?.typed > hold.at)) return no;
    const { answer = null, asked = null } = newestAnswer(cfg, own) ?? {};
    if (!answer || !(answer.at > hold.at) || !(now - answer.at <= CHAT_WORD_MAX_MS) || /[?？]/.test(answer.text)) return no;
    const base = cfg.baseBranch || 'main';
    const target = { kind: 'base', name: base, base, remote: cfg.remote || 'origin', tip };
    const words = askWords(answer.text).map((w) => w.toLowerCase());
    const plain = YES_LINE.test(words.join(' ')) && !words.some((w) => TAG_WORDS.has(w));
    const yes = plain && NAMES_CHECK.test(String(asked ?? '')) && pushQuestionOf(pastCheckOff(asked), target) !== null;
    if (!yes && !ordersBase(answer.text, asked, target)) return no;
    return { ok: true, named: pushReadingText(hold.later), said: String(answer.text).replace(/\s+/g, ' ').trim().slice(0, 60) };
  } catch {
    return no; // error-ignored: the red check keeps holding the push (fail closed)
  }
}

/**
 * The way on in the held line of a red check, for the model. `wordToo`: the push lacks the owner's word as well, and the
 * line before this one says when to ask for it: then this is the one question for both. Pure.
 */
const redWay = ({ code, base, tip }, wordToo = false) =>
  `${wordToo ? 'A check holds this push too' : 'This check holds the push once'} (${code}). ${wordToo ? 'If you ask, ask for both at once: tell' : 'Tell'} the owner in the chat what it says, and end that message with one question on a line of its own, in these words: ` +
  `"Push ${base} at ${String(tip).slice(0, 7)} past the red check", with a question mark. After a plain yes, run the same command again. The yes counts for this commit and these checks.`;

/**
 * PUSH-DOCS-1: why the owner's "push" line (`said`) lets no push of the base through, or null when it does. A line that names
 * another branch and not the base is about that branch (batch/ sends the base's own commit, so it stays). A commit that is
 * not on the local base (`src`: the source the push names) goes only when the line names it: by that source, by its sha,
 * or by a branch that stands on it. A bare "push" means the local base. Git that gives no answer: a reason (fail closed).
 */
function baseWordWhy({ said, base, remote, src = null, tip, git }) {
  const words = askWords(said);
  const heads = (more) => {
    const out = git(['for-each-ref', ...more, '--format=%(refname:lstrip=2)', 'refs/heads/']);
    return typeof out === 'string' ? out.split(/\r?\n/).filter(Boolean) : null;
  };
  const known = [PUSH_FILLER, TAG_WORDS, SEND_VERBS, REMOTE_WORDS];
  const other = words.filter((w) => !w.startsWith('batch/') && !known.some((set) => set.has(w.toLowerCase())));
  if (other.length && !words.some((w) => w === base || w === `${remote}/${base}`)) {
    const all = heads([]);
    if (!all) return 'git could not list the branches, and that line may name one';
    const named = other.find((w) => all.includes(w));
    if (named) return `that line names ${named}, not ${base}`;
  }
  if (!src || git(['merge-base', '--is-ancestor', tip, `refs/heads/${base}`]) !== null) return null;
  const names = [src, ...(heads(['--points-at', tip]) ?? [])];
  return names.some((n) => lineNames(said, n)) || namesCommit(words, tip) ? null : `${String(tip).slice(0, 7)} is not on the local ${base}, and that line does not name it`;
}

/**
 * PUSH-DOCS-1: does the owner's "push" that names the branch `name` let this one push of it go? The word is read as for the
 * base (chatWordDecision: under 24 hours, and each newer owner line named as read), but never as one used before. A word
 * sends each branch it names once, by a record of its own for each `layer` (pushYesCheck). `commit` writes that record and
 * marks the word as used for the base too, unless it names the base as a push of its own ("push main and docs-fix").
 * The same answer as chatWordCheck, plus `names`: the line names this branch. Never throws (fail closed).
 */
function branchWordCheck({ cfg = {}, transcript = null, folder = null, name, src, tip, git, reading = null, layer = 'push', now = Date.now(), cli = 'ravenseat' }) {
  const no = (why, more = {}) => ({ skip: false, why, names: false, ...more });
  if (!chatWordOn(cfg) || typeof transcript !== 'string' || !transcript) return no('no line of yours can be read');
  try {
    const fs = require('node:fs');
    const own = require('node:path').resolve(transcript);
    const size = fs.statSync(own).size;
    const rows = clientRows(own) ?? rowsFrom(fs, own, Math.max(0, size - CHAT_WORD_TAIL), size);
    const scan = chatWordScan(rows.text, rows.start > 0 ? scheduledBefore(fs, own, rows.start) : [], null, now);
    const said = scan.word ? (scan.word.full ?? scan.word.line) : '';
    // What goes out is the branch's own newest commit, or the line names that other commit too.
    const isTip = src === name || String(git(['rev-parse', '-q', '--verify', `refs/heads/${name}^{commit}`]) ?? '').trim() === tip;
    if (!scan.word || !lineNames(said, name, isTip ? null : { src, tip })) return no(`no "push" of yours names ${name}`);
    const word = chatWordDecision({ scan, now, reading });
    if (!word.skip) return no(word.why, { names: true, reading: word.reading ?? null, waiting: word.waiting === true });
    const at = Date.parse(word.word.at);
    if (!Number.isFinite(at)) return no('that "push" has no readable time', { names: true });
    const key = `${word.word.key}\u0000branch\u0000${name}\u0000${layer}`;
    const spend = require('./approval/spend.js');
    if (spend.ownerLineUnspentWhy(folder, key, { atOf: () => at, now }) !== true) return no('that "push" has already sent this branch, or its record cannot be read', { names: true });
    const base = cfg.baseBranch || 'main';
    const forBase = pushesBase(askWords(said), { name, base, remote: cfg.remote || 'origin' });
    return {
      skip: true,
      names: true,
      line: `${chatWordLine(word.word, cli, word.read)} It sends ${name} once.`,
      at: word.word.at,
      ...(word.read ? { read: word.read } : {}),
      commit: () => (forBase || spendChatWord(folder, word.word.key, now, 'branch', name)) && spend.spendOwnerLineWhy(folder, key, { atOf: () => at }) === true,
    };
  } catch (e) {
    return no(`the chat word could not be checked (${e?.code ?? e?.message ?? 'error'})`); // error-ignored: the push asks (fail closed)
  }
}

// ---- PUSH-AUTO-SECRET-1: the accepted yes, kept for the background push of push mode per-merge -----------------------
//
// Why: the background push (cli/autoPush.mjs) has no chat to read, so a finding the owner had called a false alarm held it
// for good. The push guard writes one file per answered hold, only after secretYesCheck said ok, into owner-said-spent/,
// where neither a track nor the main session may write (approval/spend.js ownerRecordWriteFinding). It is named by the hold
// code and holds the code, the tip and the findings as shown, never a value or the owner's words. A new commit or another
// finding is another code, so it is asked again. The guard removes every such file at the start of each push
// line of the main session (dropSecretYes) and writes it again only when that run accepts the yes, so an answer the owner
// took back is gone after the next push line, for example the dry run without the reading. With merge.deliver pull-request
// (PR-FLOW-1) there is no background push: `merge <id> --allow-secret` records the owner's yes and reads it, for that commit.

/** What a yes to this scan of `tip` stands for; null for a clean or unfinished scan and for too many findings to show. */
function secretYesOf(result, tip) {
  const SS = require('./secretScan.js');
  if (!isObject(result) || result.incomplete || !Array.isArray(result.hits) || !result.hits.length) return null;
  if (typeof tip !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tip)) return null;
  const found = SS.holdFound(result);
  return found === null ? null : { code: SS.holdCode(result, tip), tip, found };
}

const secretYesFile = (folder, code) => require('node:path').join(folder, CHAT_WORD_MARK_DIR, `${code.replace(' ', '-')}.json`);

/**
 * Records an accepted yes: the push guard's (secretYesCheck), or with merge.deliver pull-request the one given on
 * `merge <id> --allow-secret` (cli/merge/pullRequest.mjs takeSecretYes). True when written; the push guard's push never
 * waits on it, a pull request does.
 */
function recordSecretYes({ cfg, folderOf, result, tip, now = Date.now() }) {
  try {
    const kept = pushSetup(cfg).mode === 'per-merge' || require('./pullRequest.js').isOn(cfg);
    const yes = kept ? secretYesOf(result, tip) : null;
    const folder = yes && folderOf?.();
    if (!folder) return false;
    const file = secretYesFile(folder, yes.code);
    require('node:fs').mkdirSync(require('node:path').dirname(file), { recursive: true });
    require('node:fs').writeFileSync(file, `${JSON.stringify({ ...yes, at: new Date(now).toISOString() }, null, 2)}\n`);
    return true;
  } catch {
    return false; // error-ignored: no record, so the background push stays held
  }
}

/**
 * Takes back every recorded yes (the push guard only, before it assesses a push line). A file that cannot be removed is
 * emptied, which reads as no yes. False when that failed too, or the folder cannot be read.
 */
function dropSecretYes({ folderOf, fsImpl = require('node:fs') }) {
  const drop = (file) => {
    try {
      fsImpl.rmSync(file, { force: true });
      return true;
    } catch {
      // error-ignored: emptied instead
    }
    try {
      fsImpl.writeFileSync(file, '');
      return true;
    } catch {
      return false; // error-ignored: the caller says it
    }
  };
  try {
    const dir = require('node:path').join(folderOf(), CHAT_WORD_MARK_DIR);
    const files = fsImpl.readdirSync(dir).filter((n) => /^secret-[0-9a-f]{12}\.json$/.test(n)).map((n) => require('node:path').join(dir, n));
    return files.map(drop).every(Boolean);
  } catch (e) {
    return e?.code === 'ENOENT'; // error-ignored: no folder, so no answer is kept; else the caller says it
  }
}

/** The recorded yes to hold `code` on `tip`, or null: none, one that cannot be read, or one for something else. */
function readSecretYes({ folder, code, tip }) {
  try {
    if (!SECRET_CODE_ITEM.test(code)) return null;
    const yes = require('./stateFile.js').parseJson(require('node:fs').readFileSync(secretYesFile(folder, code), 'utf8'));
    return isObject(yes) && yes.code === code && yes.tip === tip ? yes : null;
  } catch {
    return null; // error-ignored: no yes, so the push stays held (fail closed)
  }
}

/**
 * Has the owner answered exactly this scan result on exactly this tip? The code is made from the findings in a fixed
 * order (lib/secretScan.js holdCode), so it alone says they are the same; `found` is text in the scanner's own order.
 */
function secretYesRecorded({ folder, result, tip }) {
  const want = secretYesOf(result, tip);
  return want !== null && readSecretYes({ folder, code: want.code, tip }) !== null;
}

// ---- PUSH-WORD-ONLY-1: only the owner's "push" starts a push, the batch/ CI proof push included -------------------
//
// Why (owner 17.12, "No push. Only push on push. Dont recommend push."): the owner answered "As recommend" to a message
// that ended with "push main now?", push-check's Next line held the batch/ proof push command, and the batch/ branch
// was pushed. Now, in push mode owner: push-check prints a push command or a push step only after the owner's word
// (ownerSaidPush), and the push guard denies a batch/ push without it, with one text line, never a dialog
// (proofWordCheck). Both reuse PUSH-CHAT-1's reading of the word (chatWordCheck): the owner's newest line holds "push",
// under 24 h, and a used word keeps covering the CI-fix re-pushes (main and batch/) until CI is green on the base
// branch for a tip it pushed; then the word is spent and the next push needs a new one. In mode threshold the mode is
// the owner's standing word, as for the base branch.

/** Does a push need the owner's word (push mode owner, the default)? */
function wordNeeded(cfg) {
  return pushSetup(isObject(cfg) ? cfg : {}).mode === 'owner';
}

/** cfg with push.chatWord on: the batch/ rule reads the word whatever that setting says (it only skips a question). */
function wordCfg(cfg) {
  const own = isObject(cfg) ? cfg : {};
  return { ...own, push: { ...(isObject(own.push) ? own.push : {}), chatWord: true } };
}

/**
 * The deny line for a batch/ push without the owner's word (`why`, `reading`, `waiting` from chatWordCheck; `said`: the
 * push's own reading; `ask`: a yes to one question can count, TAG-YES-1, so the line says how to ask).
 */
function proofWordDenyText(why, { reading = null, waiting = false, said = null, ask = false } = {}) {
  return (
    `a push to a batch/ branch is a push, and only the owner's "push" starts one (${why}). ` +
    `Nothing was pushed. ${pushReadingWay({ word: reading, waiting, said }) ?? (ask ? require('./noDialog.js').PUSH_ASK : 'Do not ask the owner about a push; wait for their word.')}`
  );
}

/**
 * PUSH-WORD-ONLY-1: the push guard's check for the main session's push to a batch/ branch. { deny: null } lets it go on
 * (mode threshold, or the owner's word counts: then `line` and `commit` as chatWordCheck gives them, so the hook records
 * the use exactly as for the base branch and the CI-fix re-push cover holds for both); { deny } is the one text line.
 * A batch/ push records the word's use with no tip: the CI watch records every run as the base branch's, so a batch/
 * tip in the marker would let the green proof run spend the word before the base push of that round. The base push
 * adds its tip, and a green CI there spends the word (lib/ciWatch.js chatWordCi). Never throws (chatWordCheck fails
 * closed: deny).
 * @param {{ cfg: object, transcript?: string|null, folder?: string|null, timeLog?: string|null, now?: number,
 *   cli?: string, fsImpl?: object, reading?: string|null }} x
 * @returns {{ deny: null, line?: string, commit?: () => true|string|false, read?: string } | { deny: string }}
 */
function proofWordCheck({ cfg = {}, transcript = null, folder = null, timeLog = null, now = Date.now(), cli = 'ravenseat', fsImpl = null, reading = null } = {}) {
  if (!wordNeeded(cfg)) return { deny: null };
  const w = chatWordCheck({ cfg: wordCfg(cfg), transcript, folder, tip: null, timeLog, now, cli, fsImpl, reading });
  if (w.skip) return { deny: null, line: w.line, commit: w.commit, ...(w.read ? { read: w.read } : {}) };
  return { deny: proofWordDenyText(w.why, { reading: w.reading, waiting: w.waiting, said: reading, ask: Boolean(transcript) && chatWordOn(cfg) }) };
}

// ---- TAG-YES-1 (FR-204, owner 26.12): a yes to a question that names the push -----------------------------------------
//
// Why: asked "create the tag v0.35.0, push the tag, publish a release?", the owner answered "Yes", then "Oppdater tag på
// github", and the tag push was refused both times for the missing word "push". The owner's rule: a plain yes right after a
// question that names the push, or a clear order of the one tag in question, lets that ONE push through, once.
// The line and the question it answers come from the transcript as for every other owner step (approval/transcript.js
// ownerAnswerOf: the newest owner line only, none while a message waits), and the use is recorded where theirs are
// (approval/spend.js). Every word of the question and of the line must be known (allow-lists): a "not", an "or", an "if"
// or another branch is not in them, so such a question holds, and the held text gives the form that counts.

/** The words of a text as written, without the marks around them and without refs/heads/ and refs/tags/. */
const askWords = (text) =>
  String(text ?? '')
    .normalize('NFC')
    .replace(/refs\/(?:heads|tags)\//g, '')
    .split(/[\s,;:!?()[\]{}"'“”‘’«»*`—–]+/)
    .map((w) => w.replace(/[.…]+$/, ''))
    .filter(Boolean);
/** A version, the usual tag name: v0.35.0, 1.2.3-rc.1. */
const VERSION_NAME = /^v?\d+(?:\.\d+)+(?:[.+-][\w.+-]*)?$/i;
const sameVersion = (a, b) => a.replace(/^v/i, '').toLowerCase() === b.replace(/^v/i, '').toLowerCase();
const COMMIT_NAME = /^(?=.*\d)[0-9a-f]{7,40}$/i;
/**
 * PUSH-DOCS-1: does this owner line name the branch `name` as a word of its own? `other`: what goes out is not that branch's
 * own newest commit, so the line must name it too, by its source or its commit. Pure.
 */
function lineNames(line, name, other = null) {
  const words = askWords(line);
  return words.includes(name) && (!other || words.includes(other.src) || namesCommit(words, other.tip));
}
const namesCommit = (words, tip) => words.some((w) => COMMIT_NAME.test(w) && tip.startsWith(w.toLowerCase()));
const TAG_WORDS = new Set(['tag', 'taggen', 'tagen']);
const PUSH_ORDER = new Set(['push', 'pushe', 'pusher', 'pushing']);
const REMOTE_WORDS = new Set(['github', 'remote', 'origin']);
const SEND_VERBS = new Set([...PUSH_ORDER, 'update', 'send', 'publish', 'oppdater', 'oppdatere', 'sende', 'publiser', 'publisere', 'legg', 'legge']);
/** The other words a push question or a tag order may hold, English and Norwegian. */
const PUSH_FILLER = new Set(
  ('go ahead and then also the a an this that it its of for at on to in up out now please thanks create make new release branch commit tip base ci proof run git gh ' +
    'lag lage opprett opprette ny nye en et den det denne og så også av på til i for nå ut opp releasen github-release github-releasen utgivelse utgivelsen commiten grenen branchen takk kjør kjøre').split(' '),
);
/** Of those, the ones that can name another source than the base ("push the release branch to main", "push it to main"). */
const OTHER_SOURCE = new Set(
  'it its this that den det denne new ny nye release releasen github-release github-releasen utgivelse utgivelsen create make lag lage opprett opprette'.split(' '),
);
const RELEASE_WORDS = new Set(['release', 'releasen', 'github-release', 'github-releasen', 'utgivelse', 'utgivelsen']);
const BRANCH_WORDS = new Set(['branch', 'branchen', 'grenen']);
const COMMIT_WORDS = new Set(['commit', 'commiten']);
/** How a question to the owner opens; without one it starts with the step itself ("create the tag v1, push the tag?"). */
const ASK_OPENING =
  /^(?:did you mean(?: to)?|do you want me to|should (?:i|we)|shall (?:i|we)|may i|can i|is it ok to|mente du(?: at jeg skal)?|mener du(?: at jeg skal)?|vil du at jeg skal|skal (?:jeg|vi)|kan jeg|er det ok at jeg)(?= )/;
/** "as recommended" is left out: a recommendation is no push question (owner 17.12, PUSH-WORD-ONLY-1). */
const YES_LINE =
  /^(?:yes|yep|yeah|ok|okay|sure|agreed|go ahead|do it|ja|jepp|japp|greit|gjør det|kjør|push)(?: (?:yes|please|thanks|takk|go ahead|do it|gjør det|push|pushe|it|den|det|now|nå|the tag|tag|taggen))*$/;
const ORDER_OPENING = /^(?:(?:yes|ok|okay|please|ja|takk|and|then|og|så|now|nå) )+/;

/**
 * The words of the one question in an assistant text, or null when it asks nothing or more than one thing (askedQuestions
 * and asksQuestion, as for every owner step). A name or a command in inline code is part of the question it stands in.
 * Fix round 2, one rule: the message ends with the question, on one line, and the text before it is empty or ends a
 * sentence (endsSentence). Anything else may be a condition or another choice that belongs to the question: null.
 * REVIEW-2612-REST-2: with text before it, the question also starts its own line. Beside it on the line, any word with a
 * full stop can be a marker ("Option two. Push main?"), and no list of markers is complete.
 */
function onePushQuestion(text) {
  const { askedQuestions } = require('./approval/ownerCall.js');
  const { asksQuestion, quotesQuestion } = require('./approval/ownerLine.js');
  const plain = String(text ?? '').replace(/`([\w ./:@+-]+)`/g, '$1').trim();
  const asked = askedQuestions(plain).trim();
  if (!asked || asked.includes('\n') || !plain.endsWith(asked)) return null;
  const lead = plain.slice(0, plain.length - asked.length);
  const before = lead.trim();
  if (before && !/[\r\n][ \t]*$/.test(lead)) return null;
  // It opens with a letter (no list marker), a capital one after other text: a lower-case one goes on from that text.
  if (!(before ? /^[*_]*\p{Lu}/u : /^[*_]*\p{L}/u).test(asked) || (before && !endsSentence(before))) return null;
  if (asksQuestion(before) || quotesQuestion(before.replace(/^/gm, '> '))) return null;
  return { text: asked, words: askWords(asked) };
}

/**
 * Does the text end with "." or "!" after a real word (bold marks around it allowed)? Not after "...", and not after a list
 * marker or a short form: a number, one letter, a small roman number, "vs.", "e.g.", "f.eks.". Pure.
 */
function endsSentence(text) {
  const word = /(\S+)[.!][*_]*$/u.exec(text)?.[1].replace(/^[^\p{L}\p{N}]+/u, '') ?? '';
  return /[\p{L}\p{N}]$/u.test(word) && !/^(?:\d+|\p{L}(?:\.\p{L}+)*|[ivx]+|vs)$/iu.test(word);
}

/**
 * Do these words name exactly the push of `target` ({ kind: 'tag'|'batch'|'base'|'branch', name, base, remote, tip }) and hold no
 * unknown word? One target per question, the most specific one named: a tag, then batch/, then the base. A commit named must
 * be the one that goes out. For the base and batch/, what is sent is the base: a word that can mean another source holds
 * (OTHER_SOURCE, a branch word not beside the name, a commit word with no commit). Pure. { ok, shas } (shas: a commit is named).
 */
function namesPush(words, { kind, name, base, remote, tip }) {
  const versions = words.filter((w) => VERSION_NAME.test(w));
  const isBatch = (w) => w.startsWith('batch/') || w.startsWith(`${remote}/batch/`);
  const batches = words.filter(isBatch).map((w) => w.replace(`${remote}/`, ''));
  const shas = words.filter((w) => COMMIT_NAME.test(w));
  const tagged = words.some((w) => TAG_WORDS.has(w.toLowerCase()));
  const isBase = (w) => w === base || w === `${remote}/${base}`;
  const otherSource = (l, i) =>
    OTHER_SOURCE.has(l) ||
    (BRANCH_WORDS.has(l) && ![words[i - 1], words[i + 1]].some((w) => w && (w === name || isBase(w) || isBatch(w)))) ||
    (COMMIT_WORDS.has(l) && !shas.length);
  const known = (w, i) => {
    const l = w.toLowerCase();
    if (w === name || w === remote || isBase(w) || versions.includes(w) || shas.includes(w) || isBatch(w)) return true;
    if (kind !== 'tag' && otherSource(l, i)) return false;
    return PUSH_FILLER.has(l) || TAG_WORDS.has(l) || SEND_VERBS.has(l) || REMOTE_WORDS.has(l);
  };
  const right =
    kind === 'tag'
      ? words.includes(name) && versions.every((v) => sameVersion(v, name)) && (tagged || VERSION_NAME.test(name)) && !batches.length
      : kind === 'branch'
        ? words.includes(name) && versions.every((v) => v === name) && !tagged && !batches.length && !words.some(isBase)
        : !versions.length && !tagged && (kind === 'batch' ? batches.length > 0 && batches.every((b) => b === 'batch/' || b === name) : !batches.length && words.some(isBase));
  return { ok: right && words.every(known) && shas.every((s) => String(tip ?? '').startsWith(s.toLowerCase())), shas: shas.length > 0 };
}

/**
 * REVIEW-2612-REST-2: do these words name the base as something to push itself ("push main and tag v1", "push tag v1 and
 * main"), not as a place ("push tag v1 on main")? Each word becomes one letter (x: any other word), and between the push
 * verb and the base only the tag and an "and" may stand; after it the text ends ("now" and "please" may close it) or goes
 * on with "and". The push opens the text or a new step in it: "tag v1 for the push of main" is no push of main. Else
 * false. Pure.
 */
function pushesBase(all, { name, base, remote }) {
  const low = all.join(' ').toLowerCase();
  const opened = low.match(ASK_OPENING) ?? low.match(ORDER_OPENING);
  const words = all.slice(opened ? opened[0].trim().split(' ').length : 0);
  const letter = (w) => {
    const l = w.toLowerCase();
    if (w === name) return 'N';
    if (w === base || w === `${remote}/${base}`) return 'B';
    if (PUSH_ORDER.has(l)) return 'P';
    if (TAG_WORDS.has(l)) return 'T';
    if (BRANCH_WORDS.has(l)) return 'R';
    if (COMMIT_NAME.test(w)) return 'S';
    if (['now', 'nå', 'please', 'takk', 'thanks'].includes(l)) return 'W';
    if (['go', 'ahead', 'run', 'git', 'kjør', 'kjøre'].includes(l)) return 'G';
    return { of: 'O', av: 'O', the: 'D', den: 'D', and: 'A', og: 'A', then: 'H', also: 'H', så: 'H', også: 'H', at: '@' }[l] ?? 'x';
  };
  return /(?:(?:^|[AHWG])PO?|[TN]P)(?:D?(?:TN?|N)(?:@S)?AH?P?)*D?BR?(?:@S)?W*(?:A|$)/.test(words.map(letter).join(''));
}

/** The push question an assistant text asks when it names exactly this push (namesPush), else null. */
function pushQuestionOf(text, target) {
  const q = onePushQuestion(text);
  if (!q) return null;
  const opened = q.words.join(' ').toLowerCase().match(ASK_OPENING);
  const words = q.words.slice(opened ? opened[0].split(' ').length : 0);
  const named = namesPush(words, target);
  return named.ok && words.some((w) => PUSH_ORDER.has(w.toLowerCase())) ? { text: q.text, shas: named.shas } : null;
}

/**
 * Is this owner line a clear order to send the tag out ("push tag v0.35.0", "Oppdater tag på github")? It opens with the
 * verb, says push, or says tag and names the remote with no word of a release (updating the GitHub release pushes no
 * tag), and holds only known words. `inQuestion`: the texts the owner answered lately; a line
 * that only says "tag" counts when they name this version and no other. { shas } (shas: it names the commit), or null.
 */
function ordersTag(line, target, inQuestion) {
  const words = askWords(line);
  const lead = words.join(' ').toLowerCase().match(ORDER_OPENING);
  const order = words.slice(lead ? lead[0].trim().split(' ').length : 0);
  const low = order.map((w) => w.toLowerCase());
  const says = (set) => low.some((w) => set.has(w));
  if (!SEND_VERBS.has(low[0]) || !(says(PUSH_ORDER) || (says(TAG_WORDS) && says(REMOTE_WORDS) && !says(RELEASE_WORDS)))) return null;
  const named = namesPush(order.includes(target.name) ? order : [...order, target.name], target);
  if (!named.ok) return null;
  if (order.includes(target.name)) return { shas: named.shas };
  return low.some((w) => TAG_WORDS.has(w)) && onlyVersionIn(inQuestion, target.name) ? { shas: named.shas } : null;
}

/** Is `name` a version, and do these texts (the ones the owner answered lately) name it and no other version? Pure. */
function onlyVersionIn(texts, name) {
  if (!VERSION_NAME.test(name)) return false;
  const seen = texts.flatMap((t) => askWords(onePushQuestion(t)?.text ?? t)).filter((w) => VERSION_NAME.test(w));
  return seen.includes(name) && seen.every((v) => sameVersion(v, name));
}

/**
 * TAG-GUARD-EASE-1 (FR-224, owner 26.12): the owner's own "push" and nothing that names a target, a condition or a stop
 * ("Push", "ok, push it now", "push the tag"). It lets one tag through with no question before it: the guard asks here only
 * about a tag whose commit is on the remote base already, so the tag is all that goes out. An allow-list, as above.
 */
const BARE_PUSH = /^(?:(?:yes|yep|ok|okay|sure|please|ja|jepp|greit|and|then|og|så|now|nå) )*push(?: (?:it|den|det|please|thanks|takk|now|nå|the tag|tag|taggen))*$/;

/**
 * Is this owner message a push order and nothing else ("push", "ok, push it now", "push main")? An allow-list: a question
 * mark, a "wait", a "not" or a condition makes it none. For hook-owner-first.mjs: such a message is not waiting for an
 * answer before the push. Whether the word counts for the push is still the push guard's to judge. Pure.
 */
function isPushOrder(text, cfg = {}) {
  const line = String(text ?? '');
  if (line.includes('?')) return false;
  const base = cfg?.baseBranch || 'main';
  return BARE_PUSH.test(askWords(line).join(' ').toLowerCase()) || ordersBase(line, '', { kind: 'base', name: base, base, remote: cfg?.remote || 'origin', tip: null });
}

/**
 * Is a bare "push" (`answer`) the answer to a question about something else than this tag? Only when the text it answers
 * asks something and not every question in it names this push and nothing else (pushQuestionOf). Then it is, when the text
 * names another of the repo's own tags anywhere, or when a question in it names another version or commit, or a push of the
 * base or batch/ while neither it nor the answer says tag ("push the tag" picks the tag). A question in quotes or code
 * counts as any other: the marks are taken off first. Tags git cannot list: true.
 */
function asksOther(asked, answer, target, git) {
  const text = String(asked ?? '').replace(/^[ \t>]+|["“”`~]/gm, '');
  if (!require('./approval/ownerLine.js').asksQuestion(text)) return false;
  const questions = require('./approval/ownerCall.js').askedQuestions(text);
  if (questions.split('\n').every((q) => pushQuestionOf(q, target))) return false;
  const { name, base, remote, tip } = target;
  const plainName = (w) => (VERSION_NAME.test(w) ? w.replace(/^v/i, '').toLowerCase() : w);
  const listed = git(['for-each-ref', '--format=%(refname)', 'refs/tags/']);
  if (typeof listed !== 'string') return true;
  const tags = new Set(listed.split(/\r?\n/).filter(Boolean).map((r) => plainName(r.replace(/^refs\/tags\//, ''))));
  if (askWords(text).some((w) => plainName(w) !== plainName(name) && tags.has(plainName(w)))) return true;
  const words = askWords(questions);
  const branch = words.some((w) => [base, `${remote}/${base}`].includes(w) || w.replace(`${remote}/`, '').startsWith('batch/'));
  const saysTag = [...words, ...askWords(answer)].some((w) => w === name || TAG_WORDS.has(w.toLowerCase()));
  return (
    (branch && words.some((w) => PUSH_ORDER.has(w.toLowerCase())) && !saysTag) ||
    words.some((w) => (VERSION_NAME.test(w) ? !sameVersion(w, name) : COMMIT_NAME.test(w) && !String(tip ?? '').startsWith(w.toLowerCase())))
  );
}

/**
 * TAG-GUARD-EASE-1: the push of `cd <main folder> && <push>`, else the command as it is (which pushAlone then refuses). The
 * main folder is the one whose .git is the shared git folder of the repo the guard read the tag in, so the push sends what
 * was read. One absolute path as written, with nothing the shell would change in it (a backslash without quotes only in
 * PowerShell: Bash drops it); only &&, so a cd that fails pushes nothing.
 */
const afterMainCd = (command, git, powershell) => mainCdOf(command, git, powershell)?.rest ?? command;

/**
 * afterMainCd's reading, { rest, folder } (folder: the main folder, where rest runs), or null when the command is not that.
 * RELEASE-YES-1: also in front of a gh command, whose quoted notes may hold line breaks (lib/pushGuard.js releaseCreateOf
 * reads the rest).
 */
function mainCdOf(command, git, powershell) {
  const m = /^cd[ \t]+(?:"(?![^"]*\\\\)([^"$`\r\n]+)"|'([^'\r\n]+)'|([\p{L}\p{N}_./:@+\\-]+))[ \t]*&&[ \t]*(git[ \t][^\r\n]*|gh[ \t][\s\S]*)$/u.exec(String(command ?? '').trim());
  if (!powershell && m?.[3]?.includes('\\')) return null;
  const common = m && gitCommonDir(git);
  if (!common) return null;
  const path = require('node:path');
  const PK = require('./pathKey.js');
  const folder = m[1] ?? m[2] ?? m[3];
  // On Windows with its drive: Git Bash reads /tmp/x and the like as a folder of its own.
  if (!(process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(PK.localPath(folder)) : path.isAbsolute(folder))) return null;
  // On Windows /c/x can also be the folder c on this drive (PowerShell reads it so): when both are there, neither counts.
  const at = PK.localPaths(folder, common).filter((p) => require('node:fs').existsSync(p));
  return at.length === 1 && PK.key(path.join(at[0], '.git')) === PK.key(common) ? { rest: m[4], folder: at[0] } : null;
}

/** The remote, the source and the target of a command that is one plain push of one named target and nothing else (no option, second refspec or command), else null. */
function pushAlone(command) {
  const m = /^git[ \t]+push[ \t]+([\w.-]+)[ \t]+(?:tag[ \t]+)?(\w[\w./+@-]*)(?::(\w[\w./+@-]*))?(?:[ \t]+2>&1)?$/.exec(String(command ?? '').trim());
  return m ? { remote: m[1], src: m[2], dst: m[3] ?? m[2] } : null;
}

/** When the session asked `question` before `until` (ms), from the transcript's own rows; NaN when it is not found. */
function askedAt(transcript, question, until) {
  const fs = require('node:fs');
  const size = fs.statSync(transcript).size;
  const lines = (clientRows(transcript) ?? rowsFrom(fs, transcript, Math.max(0, size - CHAT_WORD_TAIL), size)).text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"assistant"')) continue;
    let e;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue; // error-ignored: a cut row asks nothing
    }
    if (e?.type !== 'assistant' || e.isSidechain === true || !Array.isArray(e.message?.content)) continue;
    const at = Date.parse(e.timestamp ?? '');
    if (!Number.isFinite(at) || at > until) continue;
    if (e.message.content.some((c) => c?.type === 'text' && onePushQuestion(c.text)?.text === question)) return at;
  }
  return NaN;
}

/** The repo's shared git folder, or null. */
function gitCommonDir(git) {
  const dir = String(git(['rev-parse', '--path-format=absolute', '--git-common-dir']) ?? '').trim();
  return require('node:path').isAbsolute(dir) ? dir : null;
}

/**
 * Has the base stood at `tip` since `at` (ms)? Its newest reflog row says since when, and so must the time the reflog file
 * was last written: a row's own time is the committer's (GIT_COMMITTER_DATE sets it). No reflog, or no answer: false.
 */
function baseStoodAt(git, base, tip, at) {
  const m = /^([0-9a-f]{40,64}) \S*@\{(\d+)\}$/.exec(String(git(['log', '-g', '-1', '--no-show-signature', '--format=%H %gd', '--date=unix', `refs/heads/${base}`, '--']) ?? '').trim());
  if (m === null || m[1] !== tip || !((Number(m[2]) + 1) * 1000 <= at)) return false; // the reflog has whole seconds
  const dir = gitCommonDir(git);
  const log = dir && require('node:fs').statSync(require('node:path').join(dir, 'logs', 'refs', 'heads', base), { throwIfNoEntry: false });
  return Boolean(log?.isFile()) && log.mtimeMs <= at;
}

/**
 * Has the tag stood where it is since `at` (ms)? A tag has no reflog, so this reads when git last wrote its file, or
 * packed-refs when it is packed (any later write there counts as a move). No such file (another ref store): false.
 */
function tagStoodAt(git, name, at) {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = gitCommonDir(git);
  if (!dir) return false;
  const own = fs.statSync(path.join(dir, 'refs', 'tags', name), { throwIfNoEntry: false });
  const file = own?.isFile() ? own : fs.statSync(path.join(dir, 'packed-refs'), { throwIfNoEntry: false });
  return file !== undefined && file.mtimeMs <= at;
}

/**
 * REVIEW-2612-REST-2: a line that let a tag through and says "push" is the chat word of a base or batch/ push too
 * (chatWordCheck, under a key of its own). This marks that word as spent, so the one answer sends one thing out. False
 * when it could not be recorded. answerKey: ownerAnswerOf's key; a row without a uuid has a shorter hash as chat word.
 * The same for the "push" behind a push the owner's override word opened (`by` 'override').
 * PUSH-DOCS-1: the same for a line that let another branch through (`by` 'branch'). EXT-GUARDS-1: with each branch it was
 * used for (`name`), which git's own pre-push compares with what is pushed (chatLetsPush).
 */
function spendChatWord(folder, answerKey, now, by, name) {
  if (typeof folder !== 'string' || !folder) return false;
  const fs = require('node:fs');
  const path = require('node:path');
  const key = answerKey.startsWith('row:') ? answerKey.slice(0, 'row:'.length + 32) : answerKey;
  const markName = chatWordMarkName(key);
  const file = path.join(folder, CHAT_WORD_MARK_DIR, markName);
  try {
    let old = null;
    try {
      old = require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    } catch {
      old = null; // error-ignored: no marker, or a broken one, which the spent one replaces
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const branches = by === 'branch' ? { branches: [...new Set([...(Array.isArray(old?.branches) ? old.branches : []), name])] } : {};
    fs.writeFileSync(file, `${JSON.stringify({ ...(isObject(old) ? old : {}), key, spent: true, spentBy: by, ...branches, spentAt: new Date(now).toISOString() }, null, 2)}\n`);
    return require('./approval/spend.js').recordSpentKey(folder, markName, { now }) !== false;
  } catch {
    return false; // error-ignored: not recorded, so the caller holds the push
  }
}

/**
 * The owner's newest chat line ({ text, at, key }), the text it answers, and the texts they answered lately; null when there
 * is no such line, or a newer message waits. As for the other owner steps (approval/assent.js): loose, the default, keeps
 * the question across a hand-back.
 */
function newestAnswer(cfg, transcript) {
  const answer = require('./approval/transcript.js').ownerAnswerOfTranscript(transcript);
  if (!answer) return null;
  const loose = require('./approval/assent.js').assentMode(cfg.approvals?.assent ?? 'loose') === 'loose';
  const asked = (loose ? answer.loose?.asked : null) ?? answer.asked ?? null;
  const lately = [asked, ...(loose ? (answer.loose?.earlier ?? []).map((l) => l.looseAsked) : [])].filter(Boolean);
  return { answer, asked, lately };
}

/** The end of the line that says what an owner line let through: the line itself and the question it answers. */
const onChatLine = (text, question) =>
  `on your chat line "${String(text).replace(/\s+/g, ' ').trim().slice(0, 60)}"${question ? `, your answer to "${question.replace(/\s+/g, ' ').slice(0, 160)}"` : ''}`;

/**
 * TAG-YES-1: does the owner's newest chat line let this one push through without the word "push"? A plain yes, English or
 * Norwegian, right after the session's one question that names the push; for a tag also a clear order of it (ordersTag).
 * The line counts for 30 minutes, as every short yes (approval/assent.js ASSENT_KEEP_MS), and only for the tip of then: the
 * question or order names the commit, or the base or tag has not moved since the question (for an order: since the order).
 * A line lets one push through, once: `commit` records the use (false: not recorded, so the push asks). Only a plain push
 * of that one target alone on its line. The other checks of the push are not touched. Never throws (fail closed).
 * TAG-GUARD-EASE-1: for a tag (the hook asks only about one whose commit is on the remote base) the bare word "push" counts
 * with no question before it (BARE_PUSH), for as long as the word does for the base and for the tag as it is now, since it
 * names neither tag nor commit; and a cd into the main folder may stand in front of the push (afterMainCd).
 * `ask`: a yes to a question can let this push through, so the held line may say how to ask (lib/noDialog.js).
 * @param {{ cfg?: object, transcript?: string|null, folderOf?: () => string|null, command?: string, powershell?: boolean,
 *   kind: 'tag'|'batch'|'base'|'branch', name: string, tip?: string|null, git?: (args: string[]) => string|null, now?: number }} x
 *   tip: the commit that goes out; powershell: the line is for the PowerShell tool; layer: who checks (saidPush), each once
 * @returns {{ ok: true, line: string, at: number, commit: () => boolean } | { ok: false, why: string|null, ask: boolean }}  why null: no such line
 */
function pushYesCheck({ cfg = {}, transcript = null, folderOf = null, command = '', powershell = false, kind, name, tip = null, git = () => null, now = Date.now(), layer = 'push' }) {
  let ask = false;
  const no = (why = null) => ({ ok: false, why, ask });
  try {
    if (!chatWordOn(cfg)) return no();
    const base = cfg.baseBranch || 'main';
    const remote = cfg.remote || 'origin';
    const alone = pushAlone(kind === 'tag' ? afterMainCd(command, git, powershell) : command);
    // PUSH-DOCS-1: a push of one named commit to the base fits too, when it is the commit that goes out (`tip`).
    const plain = (ref) => ref.replace(/^refs\/heads\//, '');
    const sends = (ref) => plain(ref) === name || (plain(alone.dst) === name && tip !== null && String(git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]) ?? '').trim() === tip);
    const fits = alone !== null && alone.remote === remote && (!['base', 'branch'].includes(kind) || sends(alone.src));
    const { ASSENT_KEEP_MS } = require('./approval/assent.js');
    const { answer = null, asked = null, lately = [] } = newestAnswer(cfg, transcript) ?? {};
    // No owner line to read (none, or a newer message waits: read that one first), another remote or source: no yes can count.
    ask = Boolean(answer) && (fits || alone === null);
    if (!answer || /[?？]/.test(answer.text)) return no();
    const target = { kind, name, base, remote, tip };
    const saysYes = YES_LINE.test(askWords(answer.text).filter((w) => kind !== 'tag' || w !== name).join(' ').toLowerCase());
    // PUSH-DOCS-1: the question of a red hold (redWay) names the push too, so one yes answers both.
    const question = saysYes ? pushQuestionOf(kind === 'base' ? pastCheckOff(asked) : asked, target) : null;
    const bare = kind === 'tag' && BARE_PUSH.test(askWords(answer.text).join(' ').toLowerCase());
    if (bare && asksOther(asked, answer.text, target, git)) return no(`the question your "push" answers is about another tag or commit, or about a push of ${base}`);
    const named = question ?? (bare ? { shas: false } : kind === 'tag' ? ordersTag(answer.text, target, lately) : null);
    if (!named) return no(saysYes ? 'your yes was not to one question that names this push and nothing else, alone in its message, or last in it on a line of its own after a full sentence' : null);
    if (!(Math.abs(now - answer.at) <= (bare ? CHAT_WORD_MAX_MS : ASSENT_KEEP_MS))) return no(`that line is over ${bare ? '24 hours' : '30 minutes'} old`);
    if (!fits)
      return no(kind === 'tag' ? "your line counts only for a plain push of that one tag, alone on its line or right after `cd <the project's main folder> &&`" : 'a yes counts only for a plain push of that one target, alone on its line');
    if (!named.shas && !bare) {
      const at = question ? askedAt(transcript, question.text, answer.at) : answer.at;
      const byName = !['base', 'branch'].includes(kind) || plain(alone.src) === name;
      if (!byName || !(kind === 'tag' ? tagStoodAt(git, name, at) : baseStoodAt(git, kind === 'branch' ? name : base, tip, at)))
        return no('it named no commit, and what goes out may have moved since; ask again with the commit named');
    }
    const spend = require('./approval/spend.js');
    const key = `${answer.key}\u0000${layer}`;
    if (spend.ownerLineUnspentWhy(folderOf?.() ?? null, key, { atOf: () => answer.at, now }) !== true) return no('that line has already let one push through, or its record cannot be read');
    const what = kind === 'tag' ? `tag ${name}` : name;
    // "push main and tag v1" names the base itself, so there the word still counts for it. So does a bare "push" to a
    // question that names both; "push the tag" to it picks the tag alone, and the tag uses the word.
    // The base as a place ("push tag v1 on main"), or unclear, keeps nothing (pushesBase).
    const answerWords = askWords(answer.text);
    const onlyTag = answerWords.some((w) => w === name || TAG_WORDS.has(w.toLowerCase()));
    const forBase = pushesBase(answerWords, target) || (question !== null && !onlyTag && pushesBase(askWords(question.text), target));
    const wordToo = ['tag', 'branch'].includes(kind) && isPushWord(answer.text) && !forBase;
    return {
      ok: true,
      line: `I pushed ${what} (${String(tip ?? '').slice(0, 7)}) ${onChatLine(answer.text, question?.text)}. It counts for this one push only.`,
      at: answer.at,
      commit: () => (!wordToo || spendChatWord(folderOf?.() ?? null, answer.key, now, kind, name)) && spend.ownerAnswerOptions(transcript, folderOf).ownerSpend(key) === true,
    };
  } catch {
    return no('the owner line could not be checked'); // error-ignored: the push asks (fail closed)
  }
}

/** gh for modeLetsPush, its answer as cli/ghRun.mjs gives it (an ES module, so not to be loaded here), with the push guard's 4 s limit. */
function askGh(args) {
  const r = require('node:child_process').spawnSync('gh', args, { encoding: 'utf8', timeout: 4000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return { missing: r.error?.code === 'ENOENT', code: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? ''), timedOut: r.error?.code === 'ETIMEDOUT' || (r.status === null && r.signal != null) };
}

/**
 * SELF-AUTOPUSH-1: does push.mode itself let commit `sha` go to branch `to` of the configured remote? In threshold and per-merge
 * the mode is the owner's standing word (wordNeeded). For the places that see a push beside the push guard, with Codex as the
 * orchestrator: its approval event (saidPush) and git's own pre-push (hostPush.cjs).
 * The rules are the push guard's, in the order hook-push-guard.mjs tipState, pushVerdict and batchQuestion ask them, on the same
 * functions: nothing goes on a BLOCKED verdict, on one that cannot be read, or below minTasks. A batch/ branch goes while the CI
 * proof is on, and no other branch or tag on the mode alone. agentPushBlock.test.ts compares the answers of the two. A first push has no batch to count, but is held on red.
 * @param {{ cfg: object, folder: string, git: (args: string[]) => string|null, sha: string|null, to: string, was?: string|null,
 *   gh?: Function }} x  to: without refs/heads/; was: the commit the remote has there (all zeros: none, a first push), when git
 *   said it, and then everything is compared with it; without it, with the tracking ref, as in the push guard
 * @returns {{ ok: true } | { ok: false, why: string|null }}  why null: the mode is owner, or the settings could not be read
 */
function modeLetsPush({ cfg, folder, git, sha, to, was = null, gh = askGh }) {
  const no = (why) => ({ ok: false, why });
  try {
    if (cfg.configError || wordNeeded(cfg)) return no(null);
    const none = /^0+$/;
    const base = cfg.baseBranch || 'main';
    const run = (args) => git(args)?.trim() ?? null;
    if (!/^[0-9a-f]{40,64}$/.test(sha ?? '') || none.test(sha)) return no('it does not send a commit');
    if (was && !none.test(was) && run(['merge-base', '--is-ancestor', was, sha]) === null) return no(`it is not a fast-forward of ${to}`);
    const proofOn = ciProofOn(cfg);
    if (to !== base) return to.startsWith('batch/') && proofOn ? { ok: true } : no(`it opens a push of ${base} alone`);
    const from = `${cfg.remote || 'origin'}/${base}`;
    const tracking = `refs/remotes/${from}`;
    const isTip = run(['rev-parse', '-q', '--verify', `refs/heads/${base}`]) === sha;
    if (!isTip && run(['merge-base', '--is-ancestor', sha, `refs/heads/${base}`]) === null) return no(`${sha.slice(0, 7)} is not on the local ${base}`);
    const setup = pushSetup(cfg);
    // What git says the remote has goes before the tracking ref, which anyone who can run git here can move or delete.
    const first = was ? none.test(was) : !run(['rev-parse', '-q', '--verify', tracking]);
    const fromRef = was && !first ? was : tracking;
    const asRemote = (args) => (first && args.includes(tracking) ? null : run(args.map((a) => (a === tracking ? fromRef : a))));
    if (first && !(isTip && run(['rev-parse', '--git-dir']))) return no(`there is no ${from} to compare with`);
    const batch = first ? { taskCount: 0, firstParent: 1, tip: sha } : readBatch(run, { from: fromRef, to: sha, prefix: cfg.branchPrefix, withCommits: false });
    if (!batch) return no(`git could not read what ${from} lacks`);
    if (batch.firstParent === 0) return isTip ? { ok: true } : no(`it has nothing that ${from} does not have`);
    const BH = require('./baseHealth.js');
    const checks = BH.readState(require('node:path').join(folder, 'base-health.json'));
    const proof = require('./gateEvidence.js').pushProof({ folder, sha, cfg, git: asRemote, gh: cfg.push.ciProof === true ? gh : null });
    let sides = {};
    if (!first) {
      const G = require('./queueGit.js');
      const behind = Number(run(['rev-list', '--count', `${sha}..${fromRef}`]) || NaN);
      const raw = G.readFirstParents(run, { from: fromRef, to: sha });
      if (!Number.isFinite(behind) || raw === null) return no(`git could not compare it with ${from}`);
      const commits = G.classify(run, raw, { from: fromRef });
      const AP = require('./autoPush.js');
      const { held, why } = setup.mode === 'per-merge' ? AP.heldExternal(commits, checks, cfg) : { held: commits.filter((c) => c.source === 'external').length, why: null };
      sides = { behind, external: held, externalWhy: why, own: AP.heldCommits({ git: run, commits, held, from: fromRef, to: sha }) };
    }
    const blocked = [...blockedTexts({ ...sides, from, to: base, mode: setup.mode }), ...require('./prepushEvidence.js').blockedTexts({ cfg, folder, sha, proof }), ...pushHolds({ cfg, folder, tip: sha, proof })];
    const health = BH.ciPushBlockIn(folder) ? 'red' : BH.verdict(checks, sha);
    const v = batchVerdict({ batch, setup, health, fullGate: proof.verdict, blocked, deltaBase: proof.deltaBase ?? null, failing: proof.failing ?? null, ciProof: proofOn });
    if (v.verdict === 'BLOCKED' || (v.verdict === 'NOT_YET' && !first)) return no(v.reason);
    return isTip || proof.verdict === 'green' ? { ok: true } : no(`${sha.slice(0, 7)} is not the newest commit of ${base}, and has no green proof of its own`);
  } catch (e) {
    return no(`it could not be checked (${e?.code ?? e?.message ?? 'error'})`); // error-ignored: the owner's word is needed (fail closed)
  }
}

/**
 * May this push go in Codex's approval event (policyAntigravity.js), which comes after the push guard: does push.mode let it
 * (modeLetsPush), or else the owner's words in the chat (chatSaysPush, the same arguments and answer)?
 */
function saidPush(x) {
  const { cfg, folder, command, git, now = Date.now() } = x;
  const alone = pushAlone(pushReadingOf(command)?.push ?? command);
  const sha = alone?.remote === (cfg.remote || 'origin') ? git(['rev-parse', '-q', '--verify', `${alone.src}^{commit}`])?.trim() : null;
  const mode = sha ? modeLetsPush({ cfg, folder, git, sha, to: alone.dst.replace(/^refs\/heads\//, '') }) : { ok: false, why: null };
  if (mode.ok) return { ok: true, at: now, commit: () => true };
  const said = chatSaysPush(x);
  return said.ok || !mode.why ? said : { ok: false, why: `${said.why}; push.mode ${pushSetup(cfg).mode} does not let it through: ${mode.why}` };
}

/**
 * SELF-REST-1: did the owner say "push", or yes to the question that names this push, in the Codex session `transcript`? For the
 * places that see a push beside the push guard: Codex's approval event (saidPush) and git's own pre-push
 * (chatLetsPush). They come after the guard has used the yes up, so each has a `layer` of its own to read it on.
 * A line reads and counts as for Claude Code (chatWordCheck, pushYesCheck); approvals.ask on: no yes in a chat counts.
 * @param {{ cfg: object, transcript: string, folder: string, command: string, git: (args: string[]) => string|null,
 *   layer: string, timeLog?: string|null, now?: number }} x  layer: who reads the yes; each uses it up on its own
 * @returns {{ ok: true, at: number, commit: () => true|string|false } | { ok: false, why: string }}  at: when the owner said it
 */
function chatSaysPush({ cfg, transcript, folder, command, git, layer, timeLog = null, now = Date.now() }) {
  const no = (why) => ({ ok: false, why });
  if (require('./approvalAsk.js').setupOf(cfg).ask) return no('approvals.ask is on, so a yes in the chat does not count');
  const read = pushReadingOf(command);
  const line = read?.push ?? command;
  const alone = pushAlone(line);
  if (!alone) return no('it is not one plain "git push <remote> <branch or tag>", alone on its line');
  const to = alone.dst.replace(/^refs\/heads\//, '');
  const base = cfg.baseBranch || 'main';
  const kind = to === base ? 'base' : to.startsWith('batch/') ? 'batch' : git(['rev-parse', '-q', '--verify', `refs/tags/${alone.src}`]) ? 'tag' : 'branch';
  const tip = git(['rev-parse', '-q', '--verify', `${alone.src}^{commit}`])?.trim() || null;
  // A tag goes on its own reading of the line, as in the push guard, so one "push" never sends a tag and the base.
  // PUSH-DOCS-1: another branch goes on the word that names it, once here too; with the CI proof off a batch/ branch is such a one
  // to the push guard. PUSH-DOCS-2: one in push.allowBranches goes on any word, as often as needed (Claude Code asks none for it).
  const allowed = kind !== 'tag' && allowedByList(cfg, to);
  const named = (kind === 'branch' || (kind === 'batch' && !ciProofOn(cfg))) && !allowed;
  const branch = named && tip ? branchWordCheck({ cfg, transcript, folder, name: to, src: alone.src, tip, git, reading: read?.reading ?? null, layer, now }) : null;
  const word =
    kind === 'tag'
      ? { skip: false, why: 'no line of yours lets this tag through' }
      : branch?.names
        ? branch
        : chatWordCheck({ cfg, transcript, folder, tip, timeLog, now, reading: read?.reading ?? null, again: allowed });
  // The pre-push does not see what is pushed (chatLetsPush), so what the line names is judged in the approval event alone.
  const other = word.skip && kind === 'base' && layer !== 'pre-push' ? baseWordWhy({ said: word.said, base, remote: alone.remote, src: alone.src === base ? null : alone.src, tip, git }) : null;
  if (word.skip && !other) {
    const at = Date.parse(word.at);
    return Number.isFinite(at) ? { ok: true, at, commit: word.commit } : no('your "push" has no readable time');
  }
  const yes = pushYesCheck({ cfg, transcript, folderOf: () => folder, command: line, kind, name: to, tip, git, now, layer });
  return yes.ok ? { ok: true, at: yes.at, commit: yes.commit } : no(yes.why ?? other ?? word.why);
}

/** PUSH-DOCS-2: is this branch in push.allowBranches? Never the base, whatever the list holds. */
const allowedByList = (cfg, name) => name !== (cfg.baseBranch || 'main') && require('./pushGuard.js').allowedBranch(name, cfg.push?.allowBranches);

/**
 * EXT-GUARDS-1: the branches a "push" not used yet is about: those the line names, else those the push question it answers
 * names (the base with them, when it stands there too). null: no other branch than the base, or batch/ (the base's own
 * commit). Git that cannot list the branches: none (fail closed).
 */
function pushWordBranches({ answer, asked }, { base, remote, git }) {
  const known = [PUSH_FILLER, TAG_WORDS, SEND_VERBS, REMOTE_WORDS];
  const all = git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])?.split(/\r?\n/) ?? null;
  const questions = require('./approval/ownerCall.js').askedQuestions(String(asked ?? '').replace(/`/g, '')).split('\n');
  for (const text of [answer.text, questions.filter((q) => askWords(q).some((w) => PUSH_ORDER.has(w.toLowerCase()))).join(' ')]) {
    const words = askWords(text).map((w) => w.replace(`${remote}/`, ''));
    if (words.some((w) => w.startsWith('batch/'))) return null;
    const other = words.filter((w) => w !== base && !known.some((set) => set.has(w.toLowerCase())));
    if (!all && other.length) return [];
    if (other.some((w) => all.includes(w))) return words.filter((w) => w === base || all.includes(w));
    if (words.includes(base)) return null;
  }
  return null;
}

/**
 * SELF-REST-1: do the owner's newest words in the Codex session `transcript` let a push go? For git's own pre-push
 * (hostPush.cjs): it is enough that they let the base go, or a tag or a batch/ branch that they or the question before them
 * name. What is pushed (`refs`) is looked at for another branch alone: a word for one opens that branch and nothing else
 * (EXT-GUARDS-1), beside the branches in push.allowBranches, which any word opens (PUSH-DOCS-2). The push guard has judged the
 * push itself and used the yes up, so nothing is counted here but the `allowed` use (chatWordCheck `again`), which spends
 * nothing. Never throws for what it reads in the session (fail closed).
 * @param {{ cfg: object, transcript: string, folder: string, git: (args: string[]) => string|null, now?: number,
 *   refs?: { sha: string, ref: string }[]|null, to?: string|null }} x  refs, to: what git says is pushed, and to which remote;
 *   null: not known
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
function chatLetsPush({ cfg, transcript, folder, git, refs: sent = null, to = null, now = Date.now() }) {
  const base = cfg.baseBranch || 'main';
  const remote = cfg.remote || 'origin';
  const reads = (refs) => chatSaysPush({ cfg, transcript, folder, git, now, layer: 'pre-push', command: `git push ${remote} ${refs}` });
  const asks = require('./approvalAsk.js').setupOf(cfg).ask;
  // PUSH-DOCS-2: the rule of chatSaysPush for a branch in push.allowBranches; what else is pushed is judged below without it.
  const all = sent?.map((r) => /^refs\/heads\/(.+)$/.exec(r.ref)?.[1] ?? null) ?? null;
  const free = (h) => h !== null && allowedByList(cfg, h);
  const any = !asks && all?.some(free) ? chatWordCheck({ cfg, transcript, folder, now, again: true }) : null;
  const heads = any?.skip ? all.filter((h) => !free(h)) : all;
  if (any?.skip && !heads.length) {
    any.commit(); // error-ignored: Antigravity has no approval event that records it; unrecorded, a push after a newer line needs a new word
    return { ok: true };
  }
  const first = reads(base);
  const newest = asks ? null : newestAnswer(cfg, transcript);
  if (!newest) return first.ok ? { ok: true } : first;
  // The guard let a tag or another branch go on this very line, and marked its "push" as used for the base.
  const pushWord = isPushWord(newest.answer.text);
  const took = pushWord ? chatWordCheck({ cfg, transcript, folder, now }) : null;
  // EXT-GUARDS-1: a "push" for another branch opens what it was used for, or what it or its question names, and nothing else.
  // One the guard has used for the base (repush) opens the base too: its question may only tell that a branch is merged.
  const only = took?.why === BRANCH_TOOK_WORD ? took.branches : pushWord && first.ok ? pushWordBranches(newest, { base, remote, git }) : null;
  // PUSH-DOCS-2: not when the line itself names another branch. A batch/ branch holds the base's own commit, so a word that opens
  // the base opens it too (PL-FINDING-573), beside the word that was used for it by name (the CI proof off).
  if (only && took.repush && baseWordWhy({ said: newest.answer.text, base, remote, git }) === null) only.push(base);
  if (only && heads) {
    if (heads.every((h) => h !== null && (only.includes(h) || (h.startsWith('batch/') && only.includes(base))))) return { ok: true };
    return { ok: false, why: took?.why ?? (only.length ? `your "push" is about ${only.join(' and ')} alone` : 'git could not list the branches, and your "push" may be about one') };
  }
  if (first.ok || [TAG_TOOK_WORD, BRANCH_TOOK_WORD].includes(took?.why)) return { ok: true };
  const tags = new Set(String(git(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/tags/']) ?? '').split(/\r?\n/).filter(Boolean));
  const named = new Set([newest.answer.text, ...newest.lately].flatMap(askWords).map((w) => w.replace(`${remote}/`, '')));
  // EXT-GUARDS-1: on a yes another branch goes only when it is named and alone in the push.
  if (to === remote && sent?.length === 1 && heads[0] !== null && heads[0] !== base && named.has(heads[0])) {
    const [name, tip] = [heads[0], sent[0].sha];
    const src = git(['rev-parse', '-q', '--verify', `refs/heads/${name}^{commit}`])?.trim() === tip ? name : tip;
    if (pushYesCheck({ cfg, transcript, folderOf: () => folder, command: `git push ${remote} ${src}:${name}`, kind: 'branch', name, tip, git, now, layer: 'pre-push' }).ok) return { ok: true };
  }
  // A question may say only "batch/": the branch gets its name at the push.
  const refs = [...named].flatMap((w) => (w.startsWith('batch/') ? [`${base}:${w === 'batch/' ? 'batch/proof' : w}`] : tags.has(w) ? [w] : []));
  return refs.some((r) => reads(r).ok) ? { ok: true } : first;
}

// ---- RELEASE-YES-1 (owner 26.12): a yes to a question that names the GitHub release of a tag that is out -----------------
//
// Why: the tag went out on the owner's yes, and `gh release create` for that same tag was still held as any GitHub post. The
// owner's rule: a yes in the chat is enough for it too; every other GitHub write is held as before. The reading of the owner's
// line, the once and the 30 minutes are pushYesCheck's; the words must all be known, as there.

const PUBLISH_VERBS = new Set('publish publiser publisere create make lag lage opprett opprette legg legge'.split(' '));
/** What may stand between the verb and the release word ("create a new draft GitHub release", "legg ut den nye releasen"). */
const RELEASE_BETWEEN = new Set('a an the this new en et den det denne ny nye github out ut draft'.split(' '));
/** After the release word these make it a part of another thing ("the release tag v1", "the release branch"). */
const RELEASE_PART = new Set([...TAG_WORDS, ...BRANCH_WORDS, ...COMMIT_WORDS]);
const DRAFT_WORDS = new Set(['draft', '--draft']);
/** A yes that says publish itself ("Yes, publish it", "ja, publiser den"); it counts as YES_LINE does, to the same question. */
const PUBLISH_YES = /^(?:(?:yes|yep|ok|okay|sure|please|ja|jepp|greit|and|then|og|så|now|nå) )*(?:publish|publiser)(?: (?:it|den|det|please|thanks|takk|now|nå))*$/;

/**
 * Do these words name publishing the release of the tag `name`, with no unknown word and no other version? { shas, draft }
 * (the commits named; it says draft), or null. Pure.
 */
function namesRelease(words, { name, base, remote }) {
  const low = words.map((w) => w.toLowerCase());
  const shas = low.filter((w) => COMMIT_NAME.test(w));
  const known = (w, i) =>
    w === name || w === base || w === remote || w === `${remote}/${base}` || VERSION_NAME.test(w) || shas.includes(low[i]) || DRAFT_WORDS.has(low[i]) || w === '--verify-tag' ||
    [PUSH_FILLER, TAG_WORDS, SEND_VERBS, REMOTE_WORDS, RELEASE_WORDS].some((set) => set.has(low[i]));
  const publishes = low.some((w, i) => {
    if (w === 'create' && low[i - 1] === 'release' && low[i - 2] === 'gh') return words[i + 1] === name; // the command itself
    if (!PUBLISH_VERBS.has(w)) return false;
    let j = i + 1;
    while (j < words.length && (RELEASE_BETWEEN.has(low[j]) || words[j] === name)) j += 1;
    if (!RELEASE_WORDS.has(low[j])) return false;
    while (words[j + 1] === name) j += 1;
    return !RELEASE_PART.has(low[j + 1]);
  });
  const right = words.includes(name) && words.every((w) => !VERSION_NAME.test(w) || sameVersion(w, name));
  return right && publishes && words.every(known) ? { shas, draft: low.some((w) => DRAFT_WORDS.has(w)) } : null;
}

/**
 * The owner's newest chat line, read for the release of `name`: a plain yes to one question that names it, or an order to
 * publish it. `named`: { shas, draft, question }, or null with `why`; `answer`: null when no line can count.
 */
function releaseLine({ cfg, transcript, folderOf, name, now }) {
  if (!chatWordOn(cfg)) return { answer: null, named: null, why: null };
  const { answer = null, asked = null, lately = [] } = newestAnswer(cfg, transcript) ?? {};
  const no = (why = null) => ({ answer, named: null, why });
  if (!answer || /[?？]/.test(answer.text)) return no();
  const target = { name, base: cfg.baseBranch || 'main', remote: cfg.remote || 'origin' };
  const words = askWords(answer.text);
  const low = words.map((w) => w.toLowerCase());
  let named = null;
  // "push" and "push the tag" pick the push out of a question that names both.
  const plain = words.filter((w) => w !== name).join(' ').toLowerCase();
  const saysYes = PUBLISH_YES.test(plain) || (YES_LINE.test(plain) && !low.some((w) => PUSH_ORDER.has(w) || TAG_WORDS.has(w)));
  if (saysYes) {
    const q = onePushQuestion(asked);
    const opened = q?.words.join(' ').toLowerCase().match(ASK_OPENING);
    const found = q && namesRelease(q.words.slice(opened ? opened[0].split(' ').length : 0), target);
    if (!found) return no('your yes was not to one question that names the release of this tag and nothing else, alone in its message, or last in it on a line of its own after a full sentence');
    named = { ...found, question: q.text };
  } else {
    const lead = low.join(' ').match(ORDER_OPENING);
    const order = words.slice(lead ? lead[0].trim().split(' ').length : 0);
    const opens = [SEND_VERBS, PUBLISH_VERBS].some((set) => set.has(String(order[0] ?? '').toLowerCase()));
    const inIt = order.includes(name);
    const found = opens && (inIt || onlyVersionIn(lately, name)) ? namesRelease(inIt ? order : [...order, name], target) : null;
    if (!found) return no();
    named = { ...found, question: null };
  }
  const { ASSENT_KEEP_MS } = require('./approval/assent.js');
  if (!(Math.abs(now - answer.at) <= ASSENT_KEEP_MS)) return no('that line is over 30 minutes old');
  // A key of its own: one yes to "push the tag, publish a release" covers each of the two steps once.
  const key = `${answer.key}\u0000release`;
  const unspent = require('./approval/spend.js').ownerLineUnspentWhy(folderOf?.() ?? null, key, { atOf: () => answer.at, now });
  return unspent === true ? { answer, named, key, why: null } : no('that line has already let one release through, or its record cannot be read');
}

/** Why gh could post to another repo than the project's own remote, or null when it cannot. git: (folder, args) => text|null. */
function releaseRepoWhy({ cfg, repo, cwd, env, git }) {
  const { repoOf } = require('./ciWatch.js');
  const rowsOf = (folder) => {
    const text = git(folder, ['remote', '-v']);
    if (typeof text !== 'string' || !text.trim()) return null;
    const rows = text.trim().split(/\r?\n/).map((l) => /^(\S+)\t(\S+) \((?:fetch|push)\)(?: \[[^\]]*\])?$/.exec(l));
    return rows.every(Boolean) ? rows.map((m) => ({ name: m[1], repo: repoOf(m[2])?.toLowerCase() ?? null })) : null;
  };
  const same = (rows) => (rows?.length && rows.every((r) => r.repo !== null && r.repo === rows[0].repo) ? rows[0].repo : null);
  const own = same(rowsOf(cfg.root ?? cwd)?.filter((r) => r.name === (cfg.remote || 'origin')));
  if (!own) return "the project's own GitHub remote could not be read";
  const host = own.split('/')[0];
  if (env.GH_HOST && String(env.GH_HOST).toLowerCase() !== host) return "GH_HOST names another host than the project's own remote";
  const full = (r) => {
    const s = String(r).toLowerCase();
    if (s.includes('://')) return repoOf(s);
    return s.split('/').length === 2 ? `github.com/${s}` : s;
  };
  if (repo !== null) return full(repo) === own ? null : "--repo is not the project's own remote";
  if (env.GH_REPO && full(env.GH_REPO) !== own) return "GH_REPO names another repo than the project's own remote";
  const choice = String(git(cwd, ['config', '--get-regexp', '^remote\\.']) ?? '').trim().split(/\r?\n/);
  const sure = choice[0] !== '' && choice.every((l) => !/^remote\.\S*\.gh-resolved(?: |$)/i.test(l) || / base$/.test(l)) && same(rowsOf(cwd)) === own;
  return sure ? null : `gh could pick another repo here; name the project's own with --repo ${own}`;
}

/** The text of the notes file, { text }, or { why } when it is no plain UTF-8 text file the check can read in full. */
function releaseNotesFile(file, { cfg, cwd }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const PK = require('./pathKey.js');
  const unread = { why: 'the notes file could not be read as plain text (UTF-8, at most 1 MB)' };
  // On Windows only a drive path or a relative one: Git Bash gives gh another file for /tmp/x than this reads.
  if (process.platform === 'win32' && !/^(?:[a-z]:[\\/])?[^:\\/][^:]*$/i.test(file)) return unread;
  try {
    const abs = path.resolve(cwd, file);
    const st = fs.statSync(abs);
    if (!st.isFile() || !(st.size > 0 && st.size <= 1024 * 1024)) return unread;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(abs));
    if (text.includes('\0')) return unread;
    const fold = (s) => (PK.folds(process.platform) ? s.toLowerCase() : s);
    const at = PK.rels(abs, cfg.root ?? cwd).map((r) => r.replace(/^\.claude\/worktrees\/[^/]+\//, ''));
    const hidden = require('./privatePaths.js').entries(cfg).some((e) => at.some((r) => r === fold(e.path) || r.startsWith(`${fold(e.path)}/`)));
    return hidden ? { why: 'the notes file lies under a private path (privatePaths)' } : { text };
  } catch {
    return unread; // error-ignored: not read, so not posted (fail closed)
  }
}

/**
 * RELEASE-YES-1: does the owner's newest chat line let this one `gh release create` through? Only the release of a tag that is
 * on the project's own remote, in that remote's repo, with a title and notes that pass the outbound check every --post gets
 * (lib/ghOutbound.js check: secrets, private paths, a home path). `release` is the line as lib/pushGuard.js releaseCreateOf
 * read it: anything else on the line never comes here. The remote is asked last. Never throws (fail closed).
 * `ask`: a yes is all that is missing, so the held line may say how to ask (lib/noDialog.js).
 * Known limit: the notes file is read here and again by gh, so what writes it in between is not seen.
 * @param {{ cfg?: object, transcript?: string|null, folderOf?: () => string|null, cwd: string, env?: object, now?: number,
 *   release: { tag: string, title: string|null, notes: string|null, notesFile: string|null, repo: string|null, draft: boolean },
 *   git: (folder: string, args: string[]) => string|null, remoteTag: (name: string) => string|null }} x
 * @returns {{ ok: true, line: string, commit: () => boolean } | { ok: false, why: string|null, ask: boolean }}
 */
function releaseYesCheck({ cfg = {}, transcript = null, folderOf = null, cwd, env = {}, now = Date.now(), release, git, remoteTag }) {
  const no = (why = null, ask = false) => ({ ok: false, why, ask });
  try {
    const { tag, title, notes, notesFile, repo, draft } = release;
    const { answer, named, key, why } = releaseLine({ cfg, transcript, folderOf, name: tag, now });
    if (!answer) return no();
    const elsewhere = releaseRepoWhy({ cfg, repo, cwd, env, git });
    if (elsewhere) return no(elsewhere);
    const file = notesFile === null ? null : releaseNotesFile(notesFile, { cfg, cwd });
    if (file?.why) return no(file.why);
    const texts = [notes, file?.text ?? null].filter((t) => t !== null);
    for (const body of texts.length ? texts : [title ?? tag]) {
      const checked = require('./ghOutbound.js').check({ body, title, cfg });
      if (!checked.ok) return no(`the title or notes hold ${checked.problems.join('; ')}`);
    }
    const tip = remoteTag(tag);
    if (typeof tip !== 'string' || !tip) return no(`the tag ${tag} is not on the remote, or the remote could not be read`);
    if (!named) return no(why, true);
    if (!named.shas.every((s) => tip.startsWith(s))) return no('the tag on the remote is another commit than the one your line or its question names', true);
    if (named.draft && !draft) return no('your line was about a draft, and this line has no --draft', true);
    const spend = require('./approval/spend.js');
    return {
      ok: true,
      line: `I ${draft ? 'made the draft' : 'published the'} release ${tag} (${tip.slice(0, 7)}) ${onChatLine(answer.text, named.question)}. It counts for this one release only.`,
      commit: () => spend.ownerAnswerOptions(transcript, folderOf).ownerSpend(key) === true,
    };
  } catch {
    return no('the owner line or the release could not be checked'); // error-ignored: held (fail closed)
  }
}

/** The newest main session transcript (a .jsonl file directly in `dir`), or null. */
function newestMainTranscript(dir, fsImpl = null) {
  const fs = fsImpl ?? require('node:fs');
  const path = require('node:path');
  let best = null;
  let bestMs = -Infinity;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null; // error-ignored: no transcripts folder, so no word
  }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
    const file = path.join(dir, e.name);
    let ms = -Infinity;
    try {
      ms = fs.statSync(file).mtimeMs;
    } catch {
      continue; // a file that went away
    }
    if (ms > bestMs) [best, bestMs] = [file, ms];
  }
  return best;
}

/**
 * PUSH-WORD-ONLY-1: may push-check print push commands and push steps? True in mode threshold, else only when the
 * owner's word counts in the main session's transcript (the newest .jsonl in `dir`, the project's transcripts folder;
 * `transcript` names one instead). Display only: it never records a use (the push guard does, at the push), and the
 * guard checks the word again on its own. In a Codex or Antigravity session its own file is read (`env`, `home`: clients/<client>/session.js ownFile).
 */
function ownerSaidPush({ cfg = {}, dir = null, transcript = null, folder = null, timeLog = null, now = Date.now(), fsImpl = null, env, home } = {}) {
  if (!wordNeeded(cfg)) return true;
  const file = transcript ?? require('./clients/codex/session.js').ownFile({ env, home }) ?? require('./clients/antigravity/session.js').ownFile({ env, home }) ?? (dir ? newestMainTranscript(dir, fsImpl) : null);
  return proofWordCheck({ cfg, transcript: file, folder, timeLog, now, fsImpl }).deny === null;
}

// ---- PUSH-HOLD-FLOW-1 (FR-198): push-check runs the push guard's secret scan and names what it found ----------------
//
// Why (the 0.35.0 push, 2026-12-25): the scan held the batch/ push only after the owner's "push", on made-up test values,
// so the owner had to answer twice for one push. push-check now runs the same scan (lib/secretScan.js scanPush) on what
// a push of the base sends and prints every finding (file, line, rule, commit, never the value) with the verdict, so a
// false alarm is seen, and can be fixed, before the push. Display only: the guard scans again at the push.

/** How many findings the line names when all of them are too many to show (no code then: no yes can pass them). */
const TOO_MANY_SHOWN = 20;

/**
 * push-check's secret scan line and JSON for a scanPush result on `tip`, or nulls when there is no result. Never the
 * value: only file, line, rule and commit (lib/secretScan.js hitText). `range`: what was scanned, as the line names it. Pure.
 * @returns {{ line: string|null, json: { scanner: string, hits: object[], incomplete: string|null, code: string|null }|null }}
 */
function secretScanReport(result, tip = null, { range = null } = {}) {
  if (!isObject(result)) return { line: null, json: null };
  // r1 (review L2): the range scanned, named; a batch/ push sends what no remote branch has, which the guard scans then.
  const of = range ? ` (${range}; a batch/ push is scanned on its own range at the push)` : '';
  const SS = require('./secretScan.js');
  const hits = (Array.isArray(result.hits) ? result.hits : []).map((h) => ({
    file: String(h?.file ?? '?'),
    line: Number(h?.line) || 0,
    rule: String(h?.rule ?? '?'),
    ...(h?.commit ? { commit: String(h.commit) } : {}),
  }));
  const incomplete = result.incomplete ? String(result.incomplete) : null;
  const scanner = String(result.scanner ?? 'none');
  if (!hits.length && !incomplete) return { line: `Secret scan: nothing found in what a push of this tip sends${of} (${scanner} scan, the push guard's own check).`, json: { scanner, hits, incomplete, code: null } };
  const found = SS.holdFound(result);
  const code = found !== null && typeof tip === 'string' && tip ? SS.holdCode(result, tip) : null;
  const what = hits.length ? `${hits.length} possible secret(s) (${scanner} scan)` : 'an unfinished check';
  // r1 (review L1): too many for one line still names the first of them, file, line and rule.
  const first = hits.slice(0, TOO_MANY_SHOWN).map((h) => `${h.file}:${h.line} (${h.rule})${h.commit ? ` in ${h.commit}` : ''}`).join(', ');
  const shown = found ?? `more than can be shown here (${hits.length} findings); the first ${Math.min(TOO_MANY_SHOWN, hits.length)}: ${first}`;
  const line =
    `Secret scan: the push guard will hold a push of this tip${of} on ${what}: ${shown}.` +
    (code ? ` Show the owner all of it now, with this verdict: a false alarm can be fixed first, or answered in the chat when the guard holds the push (${code}).` : ' Fix the findings first: no answer in the chat can pass this many.');
  return { line, json: { scanner, hits, incomplete, code } };
}

/**
 * r2 (review M1): push-check's scan step, the scanner passed in: `scan()` (push-check: lib/secretScan.js scanPush) and its
 * report. A scan that throws is an unfinished check, never a clean one.
 * @param {() => object} scan
 * @param {string|null} tip
 * @param {{ range?: string|null }} [opts]
 */
function secretScanOf(scan, tip, opts = {}) {
  let result;
  try {
    result = scan();
  } catch {
    result = { hits: [], scanner: 'none', incomplete: 'the scan failed' }; // error-ignored: shown as an unfinished check, never as clean
  }
  return secretScanReport(result, tip, opts);
}

module.exports = {
  secretScanReport,
  secretScanOf,
  wordNeeded,
  proofWordCheck,
  proofWordDenyText,
  pushYesCheck,
  pushAlone,
  isPushOrder,
  modeLetsPush,
  saidPush,
  chatLetsPush,
  mainCdOf,
  releaseYesCheck,
  remoteTagCommit,
  newestMainTranscript,
  ownerSaidPush,
  heldLine,
  DEFAULTS,
  MODES,
  pushSetup,
  setupProblems,
  summarize,
  parseRows,
  readBatch,
  unreadState,
  pushHolds,
  batchVerdict,
  nextStep,
  proofStep,
  proofPush,
  parseRemoteHeads,
  nextBatchName,
  lsRemoteArgs,
  readRemoteHeads,
  ciProofDue,
  missingGateIsFine,
  asksToPush,
  ciProofOn,
  blockedTexts,
  openMergeHolds,
  OPEN_STATES,
  groupMerged,
  groupLines,
  verdictWord,
  queueIdFromMerge,
  TASK_TRAILER_KEY,
  TASK_TRAILER_FORMAT,
  BATCH_FORMAT,
  taskIdFromTrailer,
  taskIdFromCommit,
  withTaskTrailer,
  guardQuestion,
  ownerAskOn,
  ownerQuestion,
  fullGateText,
  ageText,
  boardBatch,
  triggerBlock,
  workflowCost,
  CHAT_WORD_FILE,
  CHAT_WORD_MARK_DIR,
  CHAT_WORD_BAD_MARK,
  chatWordMarkName,
  chatWordMark,
  chatWordOn,
  isPushWord,
  chatWordScan,
  pushReadingOf,
  pushReadingCovers,
  pushReadingWay,
  SECRET_SLOT,
  secretYesCheck,
  lineNames,
  baseWordWhy,
  branchWordCheck,
  redCode,
  redYesCheck,
  redWay,
  recordSecretYes,
  dropSecretYes,
  readSecretYes,
  secretYesRecorded,
  chatWordDecision,
  chatWordNext,
  chatWordLine,
  chatWordCheck,
  CHAT_WORD_INTENT,
  CHAT_WORD_UNRECORDED,
};

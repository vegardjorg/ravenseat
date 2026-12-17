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
//   writes with `git merge --no-ff --no-edit`; logic/commits.js queueIdFromMerge). Distinct ids, so a task merged twice
//   counts once. The queue state (queue.json) is not read: the merge commits on the line ARE the tasks that are done
//   via ravenseat merge and not yet on the remote, and git answers that in one call without parsing the queue. Commits are the
//   secondary figure (`git rev-list --count`, everything the push sends, also the track commits under the merges).
//   The remote ref is the local <remote>/<baseBranch> (as of the last fetch); nothing here fetches.
//   The age is the committer time of the oldest commit on the first-parent line: when the oldest unpushed work landed
//   on the base branch (a track's own commits can be older; they were not on the base until the merge).
//
// The verdict (batchVerdict):
//   NOTHING  nothing to push.
//   BLOCKED  the base is red at the tip (base-health.json), the full gate has no green, clean run recorded on exactly
//            the tip (`fullGate`, the gate evidence store, lib/gateEvidence.js pushProof; only when gates.full has
//            commands; DP-1: a delta proof on the tip counts as green, and its words go along as `proofText`), or
//            push-check's own checks fail (external commits, or the remote has commits the base does not). Never push.
//   LARGE    merged tasks >= warnTasks (50, fixed since SETTINGS-CUT-B): push recommended (a big batch makes a red CI
//            harder to bisect). Never a block.
//   READY    merged tasks >= minTasks (0 = no lower limit).
//   NOT_YET  below minTasks ("4 of 10").
//
// Owner mode (push.mode "owner", push.ownerAsk on): ownerQuestion is the question the push guard asks before every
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

/** The defaults for config().push (lib/queueConfig.js STANDARD.push holds the same values). */
const DEFAULTS = Object.freeze({ mode: 'owner', minTasks: 10, warnTasks: 50 });
const MODES = ['owner', 'threshold'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, standard) => (Number.isInteger(v) && v >= 0 ? v : standard);

/**
 * The push setup from the configuration, with the defaults for missing or invalid values (a wrong value never stops a
 * push; `ravenseat doctor` names it).
 * warnTasks is fixed at 50 since SETTINGS-CUT-B (push.warnTasks and push.maxAgeHours are retired settings).
 * @returns {{ mode: 'owner'|'threshold', minTasks: number, warnTasks: number }}
 */
function pushSetup(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  return {
    mode: MODES.includes(own.mode) ? own.mode : DEFAULTS.mode,
    minTasks: count(own.minTasks, DEFAULTS.minTasks),
    warnTasks: DEFAULTS.warnTasks,
  };
}

/**
 * The problems in config().push, for `ravenseat doctor` (texts, empty when valid).
 * @param {unknown} push the raw `push` value from queue.config.json
 */
function setupProblems(push) {
  if (push === undefined || push === null) return [];
  if (!isObject(push)) return ['push must be an object'];
  const out = [];
  if (push.mode !== undefined && !MODES.includes(push.mode)) out.push(`push.mode is "${push.mode}", expected owner or threshold`);
  if (push.minTasks !== undefined && !(Number.isInteger(push.minTasks) && push.minTasks >= 0)) out.push('push.minTasks must be a whole number >= 0');
  if (push.ownerAsk !== undefined && typeof push.ownerAsk !== 'boolean') out.push('push.ownerAsk must be true or false');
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
    if ((r?.parents?.length ?? 0) < 2) continue;
    const id = queueIdFromMerge(r.subject, prefix);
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

/** Parses `git log --format=%x1e%H%x1f%P%x1f%ct%x1f%s`: rows newest first. */
function parseRows(out) {
  return String(out ?? '')
    .split(RS)
    .filter((r) => r.includes(US))
    .map((r) => {
      const [sha, parents = '', ct = '', subject = ''] = r.split(US);
      return { sha: sha.trim(), parents: parents.trim().split(' ').filter(Boolean), time: Number(ct.trim()) * 1000, subject: subject.trim() };
    });
}

/**
 * Reads the batch with at most two git calls: the first-parent log of from..to (subject, parents, committer time), and
 * the commit count when `withCommits` (the guard skips it). null when git fails (an unknown ref: no remote tip yet).
 * @param {(args: string[]) => string|null} git  a runner (queueGit.makeGit)
 * @param {{ from: string, to: string, prefix?: string, withCommits?: boolean }} o
 */
function readBatch(git, { from, to, prefix, withCommits = true }) {
  const out = git(['log', '--first-parent', `--format=${RS}%H${US}%P${US}%ct${US}%s`, `${from}..${to}`, '--']);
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
  const ci = ciProof ? '; or a green CI run on exactly this tip (push it to a batch/ branch)' : '';
  if (fullGate === 'red' && files.length)
    return (
      `the full gate is red at ${at} in ${files.length} test file(s): ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` (+${files.length - 10} more)` : ''} ` +
      `(fix them; a fix in tests or docs only is proven by ravenseat gates --delta on the new tip, any other change by ravenseat gates --full${ci})`
    );
  if (fullGate === 'red') return `the full gate is red at ${at} (ravenseat gates --full in the main checkout, then fix it${ci})`;
  if (fullGate === 'missing' && deltaBase)
    return `no green full gate recorded on ${at} (only tests and docs changed since the full run on ${String(deltaBase).slice(0, 7)}: run ravenseat gates --delta in the main checkout, on the tip, with no uncommitted changes)`;
  if (fullGate === 'missing' && ciProof)
    return `no green full gate recorded on ${at} (no green CI run on exactly this tip either: push it to a batch/ branch for the CI proof, no local full run needed)`;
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
 * cicd-RV47: is the next step the CI proof push? The one rule push-check (PROOF_DUE: it reads the remote only then) and
 * proofStep share: the CI proof on, the full run missing or red, and not the case where only the delta run is missing.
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
 * The verdict for the batch.
 * @param {{ batch: ReturnType<typeof summarize>|null, setup: ReturnType<typeof pushSetup>, health?: 'green'|'red'|'unknown',
 *   fullGate?: 'green'|'red'|'missing'|'off', blocked?: string[] }} x  blocked = push-check's own failing
 *   checks, as texts; fullGate = the trusted full-gate verdict for the tip (lib/gateEvidence.js; 'off' = not required);
 *   deltaBase = pushProof's base when only the delta run is missing (fullGateText); failing = a red full run's failing
 *   test files (rf1, fullGateText)
 * @returns {{ verdict: 'NOTHING'|'BLOCKED'|'LARGE'|'READY'|'NOT_YET', reason: string }}
 */
function batchVerdict({ batch, setup, health = 'unknown', fullGate = 'off', blocked = [], deltaBase = null, failing = null, ciProof = false }) {
  const n = batch?.taskCount ?? 0;
  if (!batch || batch.firstParent === 0) return { verdict: 'NOTHING', reason: 'nothing to push' };
  const gateText = fullGateText(fullGate, batch.tip, deltaBase, failing, ciProof);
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
      reason: `${n} merged tasks unpushed (${large} or more): push recommended, a large batch makes a red CI harder to bisect`,
    };
  if (n >= setup.minTasks) return { verdict: 'READY', reason: `${n} of ${setup.minTasks} merged tasks` };
  return { verdict: 'NOT_YET', reason: `${n} of ${setup.minTasks} merged tasks` };
}

/**
 * FEEDBACK #68: the one next step after push-check's verdict, or null. Twice the owner said "push", push-check said
 * BLOCKED (no full gate on the tip), then NOT YET (the batch size), and NOT YET read as "do not push".
 * BLOCKED only by a missing full gate (no red base, no other blocker): the one command that runs it (gates --delta when
 * only the delta run is missing), which pushes nothing, then push-check again. NOT YET (only the batch size): the
 * owner's word overrides minTasks; the gate proof still applies. Never runs a gate, never pushes.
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
function nextStep({ verdict, batch, setup, health = 'unknown', fullGate = 'off', blocked = [], deltaBase = null, cli = 'ravenseat', ciProof = false, now = Date.now(), remote = 'origin', base = 'main', tip = null, batchName = null }) {
  const v = verdict?.verdict;
  if (v === 'BLOCKED') {
    const step = proofStep({ fullGate, deltaBase, ciProof, cli, now, remote, base, tip, batchName });
    const others = (health === 'red' ? 1 : 0) + (Array.isArray(blocked) ? blocked.length : 0) + (fullGate === 'red' && !step ? 1 : 0);
    if (step && !others) return `Next: ${step}, then ${cli} push-check again.`;
    if (step) return `Next: ${step}; also clear the ${others} other block(s) the verdict names, then ${cli} push-check again.`;
    if (!others) return null;
    return `Next: clear the ${others} block(s) the verdict names (it says how for each), then ${cli} push-check again.`;
  }
  if (v !== 'NOT_YET') return null;
  const count = `${batch?.taskCount ?? 0} of ${setup.minTasks}`;
  return setup.mode === 'threshold'
    ? `Next: the orchestrator does not push by itself below minTasks (${count}). When the owner has said "push", their word overrides it: push now (the push guard asks once); the full gate proof above still applies.`
    : `Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (${count}): push now; the full gate proof above still applies.`;
}

/**
 * What stops a push beyond the base and the full gate; push-check and the board give the same texts. In mode "owner" a
 * commit outside the queue stops nothing: nothing is pushed before the owner's word, and it is usually the owner's commit.
 * In mode "threshold" the orchestrator pushes by itself, so it must not take such a commit along unasked.
 */
function blockedTexts({ external = 0, behind = 0, from = 'the remote', to = 'the base', mode = 'threshold', mergeHolds = [] }) {
  return [
    ...(external && mode !== 'owner' ? [`${external} external commit(s): ask the owner first`] : []),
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

/** The verdict word as printed ("NOT YET" with a space). */
const verdictWord = (v) => (v === 'NOT_YET' ? 'NOT YET' : v);

/**
 * The push guard's question for a plain push of the base branch by the orchestrator: a reason for "ask", or null (no
 * question). Both modes: in owner mode the owner pushes, and a reminder dialog is cheap. Never deny: the owner can
 * always push. External commits are not asked about here (push-check handles them before a batch push). A missing or
 * red full gate on the tip (`fullGate`, lib/gateEvidence.js) asks too, with the hint to run it. `proofText` (DP-1,
 * lib/gateEvidence.js pushProof) is what a delta proof proved; a question asked anyway names it, so the owner sees that
 * the tip itself had no full run.
 * `deltaBase` (dp1 r1 #9): only the delta run is missing, so the hint names `gates --delta`.
 * @param {{ batch: object|null, setup: object, health?: string, fullGate?: string, now?: number, proofText?: string|null,
 *   deltaBase?: string|null, ciProof?: boolean }} x
 */
function guardQuestion({ batch, setup, health = 'unknown', fullGate = 'off', fullGateAsk = true, now = Date.now(), proofText = null, deltaBase = null, ciProof = false }) {
  if (!batch || batch.firstParent === 0) return null;
  if (health === 'red') return `base is red at ${String(batch.tip ?? '').slice(0, 7)}; push anyway?`;
  // push.fullGateAsk false (fullGateAskOn): no question for a missing or red full gate; the red base and count stay.
  const gateText = fullGateAsk === false ? null : fullGateText(fullGate, batch.tip, deltaBase, null, ciProof);
  if (gateText) return `${gateText}; push anyway?`;
  if (setup.minTasks === 0) return null;
  const v = batchVerdict({ batch, setup, health, now });
  if (v.verdict !== 'NOT_YET') return null;
  return `${batch.taskCount} of ${setup.minTasks} merged tasks since the last push (${batch.firstParent} commit(s) on the first-parent line)${proofText ? `; ${proofText}` : ''}; push anyway?`;
}

/**
 * Does a plain push of the base branch ask when no green full gate is recorded on the tip (push.fullGateAsk, default
 * true)? Friction: one question per push until `ravenseat gates --full` ran on the tip. Off switch by the owner's request of
 * 02.12.2026: false drops only that question (a weakened guard); the red base and the batch count still ask, and
 * gateEvidence.mode off already makes the full gate not required (lib/gateEvidence.js verdictFor gives 'off').
 * @param {object} cfg the configuration
 */
function fullGateAskOn(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  return own.fullGateAsk !== false;
}

/**
 * Does every push of the base branch by the main session ask (bolk 7, owner decision 16.11.2026)? Only in push mode
 * "owner", where the rule is "push only on the owner's word": the question makes that rule true instead of an
 * instruction the model may lose in a compacted session. push.ownerAsk false turns it off (a weakened guard). In mode
 * "threshold" the orchestrator pushes a ready batch by itself, as before.
 * @param {object} cfg the configuration
 */
function ownerAskOn(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  return pushSetup(cfg).mode === 'owner' && own.ownerAsk !== false;
}

/**
 * The owner-mode question for a plain push of the base branch by the main session, or null: off, threshold mode, or a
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
  return `push.mode is owner: ${base}${at ? ` at ${at}` : ''} goes to the remote only on your word, ${what}. Say yes only if you asked for this push (push.ownerAsk).`;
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
  const counts = setup.minTasks > 0 ? `${batch.taskCount} of ${setup.minTasks}` : `${batch.taskCount}`;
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
 * The held-push line (IN-20 FL-4): "N commits held on <base>, not pushed (say "push" when ready)", printed after a merge
 * and by the pulse in push mode owner, so the owner sees what waits without being asked. null for 0 commits, in mode
 * threshold (the orchestrator pushes there). Always on (fixed since SETTINGS-CUT-B). Friction: none; one line, never a question,
 * no tokens beyond it, so it is on by default.
 * @param {{ commits: number, base: string, cfg?: object }} o
 */
function heldLine({ commits, base, cfg = {} }) {
  if (!(commits > 0) || pushSetup(cfg).mode !== 'owner') return null;
  return `${commits} ${commits === 1 ? 'commit' : 'commits'} held on ${base}, not pushed (say "push" when ready)`;
}

module.exports = {
  heldLine,
  DEFAULTS,
  MODES,
  pushSetup,
  setupProblems,
  summarize,
  parseRows,
  readBatch,
  batchVerdict,
  nextStep,
  proofStep,
  proofPush,
  parseRemoteHeads,
  nextBatchName,
  lsRemoteArgs,
  readRemoteHeads,
  ciProofDue,
  asksToPush,
  ciProofOn,
  blockedTexts,
  openMergeHolds,
  verdictWord,
  queueIdFromMerge,
  guardQuestion,
  ownerAskOn,
  ownerQuestion,
  fullGateText,
  fullGateAskOn,
  ageText,
  boardBatch,
  triggerBlock,
  workflowCost,
};

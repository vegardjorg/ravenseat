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
//   LARGE    merged tasks >= warnTasks: push recommended (a big batch makes a red CI harder to bisect). Never a block.
//   READY    merged tasks >= minTasks (0 = no lower limit), or the oldest work is older than maxAgeHours.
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
const DEFAULTS = Object.freeze({ mode: 'owner', minTasks: 10, warnTasks: 50, maxAgeHours: null });
const MODES = ['owner', 'threshold'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, standard) => (Number.isInteger(v) && v >= 0 ? v : standard);

/**
 * The push setup from the configuration, with the defaults for missing or invalid values (a wrong value never stops a
 * push; `ravenseat doctor` names it).
 * @returns {{ mode: 'owner'|'threshold', minTasks: number, warnTasks: number, maxAgeHours: number|null }}
 */
function pushSetup(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  return {
    mode: MODES.includes(own.mode) ? own.mode : DEFAULTS.mode,
    minTasks: count(own.minTasks, DEFAULTS.minTasks),
    warnTasks: count(own.warnTasks, DEFAULTS.warnTasks),
    maxAgeHours: typeof own.maxAgeHours === 'number' && own.maxAgeHours > 0 ? own.maxAgeHours : null,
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
  for (const k of ['minTasks', 'warnTasks'])
    if (push[k] !== undefined && !(Number.isInteger(push[k]) && push[k] >= 0)) out.push(`push.${k} must be a whole number >= 0`);
  if (push.maxAgeHours !== undefined && push.maxAgeHours !== null && !(typeof push.maxAgeHours === 'number' && push.maxAgeHours > 0))
    out.push('push.maxAgeHours must be a number > 0 or null');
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

/** Hours since an ISO time (NaN when unknown). */
const hoursSince = (at, now) => (now - Date.parse(at ?? '')) / 3_600_000;

/**
 * The hint for a missing or red full gate on the tip (push-check, the push guard and the board say the same).
 * `deltaBase` (dp1 r1 #9, lib/gateEvidence.js pushProof): only tests and docs changed since that full run, so only the
 * delta run is missing, and the hint names `gates --delta` (minutes) instead of `gates --full` (the whole suite).
 * `failing` (rf1): a red run's failing test files (pushProof). They were red twice (the full run reruns them once), so
 * the hint names them and the narrow next step: fix them; a fix in tests only is proven by `gates --delta`.
 */
function fullGateText(fullGate, tip, deltaBase = null, failing = null) {
  const at = String(tip ?? '').slice(0, 7);
  const files = Array.isArray(failing) ? failing.filter((f) => typeof f === 'string' && f) : [];
  if (fullGate === 'red' && files.length)
    return (
      `the full gate is red at ${at} in ${files.length} test file(s): ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` (+${files.length - 10} more)` : ''} ` +
      '(fix them; a fix in tests or docs only is proven by ravenseat gates --delta on the new tip, any other change by ravenseat gates --full)'
    );
  if (fullGate === 'red') return `the full gate is red at ${at} (ravenseat gates --full in the main checkout, then fix it)`;
  if (fullGate === 'missing' && deltaBase)
    return `no green full gate recorded on ${at} (only tests and docs changed since the full run on ${String(deltaBase).slice(0, 7)}: run ravenseat gates --delta in the main checkout, on the tip, with no uncommitted changes)`;
  if (fullGate === 'missing')
    return `no green full gate recorded on ${at} (run ravenseat gates --full in the main checkout, on the tip, with no uncommitted changes)`;
  return null;
}

/**
 * The verdict for the batch.
 * @param {{ batch: ReturnType<typeof summarize>|null, setup: ReturnType<typeof pushSetup>, health?: 'green'|'red'|'unknown',
 *   fullGate?: 'green'|'red'|'missing'|'off', blocked?: string[], now?: number }} x  blocked = push-check's own failing
 *   checks, as texts; fullGate = the trusted full-gate verdict for the tip (lib/gateEvidence.js; 'off' = not required);
 *   deltaBase = pushProof's base when only the delta run is missing (fullGateText); failing = a red full run's failing
 *   test files (rf1, fullGateText)
 * @returns {{ verdict: 'NOTHING'|'BLOCKED'|'LARGE'|'READY'|'NOT_YET', reason: string, aged: boolean }}
 */
function batchVerdict({ batch, setup, health = 'unknown', fullGate = 'off', blocked = [], now = Date.now(), deltaBase = null, failing = null }) {
  const n = batch?.taskCount ?? 0;
  const age = hoursSince(batch?.oldestAt, now);
  const aged = setup.maxAgeHours != null && Number.isFinite(age) && age >= setup.maxAgeHours;
  if (!batch || batch.firstParent === 0) return { verdict: 'NOTHING', reason: 'nothing to push', aged: false };
  const gateText = fullGateText(fullGate, batch.tip, deltaBase, failing);
  const why = [
    ...(health === 'red' ? [`base is red at ${String(batch.tip ?? '').slice(0, 7)}`] : []),
    ...(gateText ? [gateText] : []),
    ...blocked,
  ];
  if (why.length) return { verdict: 'BLOCKED', reason: why.join('; '), aged };
  if (setup.warnTasks > 0 && n >= setup.warnTasks)
    return {
      verdict: 'LARGE',
      reason: `${n} merged tasks unpushed (warnTasks ${setup.warnTasks}): push recommended, a large batch makes a red CI harder to bisect`,
      aged,
    };
  if (n >= setup.minTasks) return { verdict: 'READY', reason: `${n} of ${setup.minTasks} merged tasks`, aged };
  if (aged)
    return {
      verdict: 'READY',
      reason: `${n} of ${setup.minTasks} merged tasks, but the oldest unpushed work is ${Math.floor(age)} h old (maxAgeHours ${setup.maxAgeHours})`,
      aged,
    };
  return { verdict: 'NOT_YET', reason: `${n} of ${setup.minTasks} merged tasks`, aged };
}

/**
 * FEEDBACK #68: the one next step after push-check's verdict, or null. Twice the owner said "push", push-check said
 * BLOCKED (no full gate on the tip), then NOT YET (the batch size), and NOT YET read as "do not push".
 * BLOCKED only by a missing full gate (no red base, no other blocker): the one command that runs it (gates --delta when
 * only the delta run is missing), which pushes nothing, then push-check again. NOT YET (only the batch size): the
 * owner's word overrides minTasks; the gate proof still applies. Never runs a gate, never pushes.
 * Friction: none; one line, never a question. Default on (push.nextStep): it costs nothing and saves a round of guessing.
 * @param {{ verdict: { verdict: string }, batch: object|null, setup: object, health?: string, fullGate?: string,
 *   blocked?: string[], deltaBase?: string|null, cli?: string }} x
 * @returns {string|null}
 */
function nextStep({ verdict, batch, setup, health = 'unknown', fullGate = 'off', blocked = [], deltaBase = null, cli = 'ravenseat' }) {
  const v = verdict?.verdict;
  if (v === 'BLOCKED' && fullGate === 'missing' && health !== 'red' && !blocked.length)
    return `Next: ${cli} gates ${deltaBase ? '--delta' : '--full'} in the main checkout (runs the ${deltaBase ? 'delta' : 'full'} gate on the tip, pushes nothing), then ${cli} push-check again.`;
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
 *   deltaBase?: string|null }} x
 */
function guardQuestion({ batch, setup, health = 'unknown', fullGate = 'off', fullGateAsk = true, now = Date.now(), proofText = null, deltaBase = null }) {
  if (!batch || batch.firstParent === 0) return null;
  if (health === 'red') return `base is red at ${String(batch.tip ?? '').slice(0, 7)}; push anyway?`;
  // push.fullGateAsk false (fullGateAskOn): no question for a missing or red full gate; the red base and count stay.
  const gateText = fullGateAsk === false ? null : fullGateText(fullGate, batch.tip, deltaBase);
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
 * threshold (the orchestrator pushes there) and with push.heldLine false. Friction: none; one line, never a question,
 * no tokens beyond it, so it is on by default.
 * @param {{ commits: number, base: string, cfg?: object }} o
 */
function heldLine({ commits, base, cfg = {} }) {
  if (!(commits > 0) || cfg?.push?.heldLine === false || pushSetup(cfg).mode !== 'owner') return null;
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

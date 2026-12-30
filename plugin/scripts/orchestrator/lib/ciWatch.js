// =============================================================
// ciWatch.js: the pure parts of the CI watch (`ravenseat push-check --watch-ci <sha>`, cli/ciWatch.mjs).
//
// Why: the local gates are the primary rule (a push needs a green `ravenseat gates --full` on the tip), but the project's CI
// can still go red on what the batch push sent (another OS, a service the local run mocks, a secret only CI has).
// Nothing in the queue noticed that until someone opened GitHub. The CI watch is an OPTIONAL safety net
// (config().push.ciWatch: "off" by default, "github" to turn it on): after a batch push the orchestrator starts it in the
// background, it polls the runs for exactly the pushed commit and exits when they are done.
//
// The verdict (cli/ciWatch.mjs acts on it):
//   green  every run completed with success, skipped or neutral.
//   check  a run failed because a check failed: one fix task CI-<sha7> (value 10, class K, added_by "ci watch", so
//          waiting, as the base fix task), and the next push of the base stops until it is fixed. With
//          push.ciRedBlocksMerge the base is also marked red at that tip, so ravenseat merge refuses other tracks too.
//   infra  every red run failed for a reason outside the code (cancelled, timed out, a runner that never started or
//          went away, billing): an owner question ci-<sha7>-infra (rerun or ignore). Nothing is frozen.
// Never twice: the task id and the question id are derived from the sha, so a rerun that is red again finds them.
//
// Secrets: only the TAIL of the failed jobs' log is kept (logTail: the last bytes and lines), redacted with the secret
// patterns of lib/secretScan.js (through lib/askBundle.js redact), and it goes only into a report file in the data
// folder. The task's mission and the question name that file and never hold the log itself.
//
// DP-5 reuses the run list call (runListArgs, ciProofSetup, ghProblem) for the CI proof before a push
// (lib/gateEvidence.js pushProof, push.ciProof): one read of runs that already finished, never a wait.
//
// Pure, no I/O, except scheduledStore (the state of the scheduled runs, CI-SCHEDULED-1). Tested in lib/__tests__/ciWatch.test.ts; the loop in __tests__/queueCiWatch.test.ts.
// =============================================================
'use strict';

const { redact } = require('./askBundle.js');

/** The defaults for config().push.ciWatch* (lib/queueConfig.js STANDARD.push holds the same values). */
const DEFAULTS = Object.freeze({ mode: 'off', intervalSec: 60, timeoutMin: 90 });
const MODES = ['off', 'github'];
/** Minutes without any run for the commit before the watch gives up (no CI for this push). */
const NO_RUNS_MIN = 10;
/**
 * dp5b (re-review L1): the most runs one `gh run list` for a commit returns (gh pages for it). 50 could cut off an older
 * red run of a required workflow on a commit with many runs (several workflows, events and reruns); 200 is four times
 * that at the cost of up to two more API pages in the one call. A list of exactly this many may still be cut off, so
 * the CI proof (lib/gateEvidence.js ciProof) gives no proof then. Friction: none added (no wait, no new setting).
 */
const RUN_LIMIT = 200;
/** The log tail kept per red run. */
const LOG_BYTES = 8000;
const LOG_LINES = 60;
const LINE_MAX = 400;
/** The fields `gh run list --json` is asked for. */
const RUN_FIELDS = 'databaseId,name,workflowName,status,conclusion,url,attempt,event';
/** Conclusions that are not red. */
const GREEN = new Set(['success', 'skipped', 'neutral']);
/** Conclusions that are infrastructure by themselves. */
const INFRA_CONCLUSION = { cancelled: 'cancelled', timed_out: 'timeout', startup_failure: 'runner', stale: 'cancelled' };
/** Log text that means the failure is not the code's. The order matters: the first hit names the reason. */
const INFRA_LOG = [
  { reason: 'billing', re: /billing|spending limit|account payments have failed|account is locked/i },
  {
    reason: 'runner',
    re: /runner has received a shutdown signal|lost communication with the server|not acquired by runner|no space left on device|hosted runner .*(?:unavailable|failed)|runner .* (?:offline|unavailable)/i,
  },
  { reason: 'timeout', re: /exceeded the maximum execution time|has timed out/i },
  { reason: 'cancelled', re: /the operation was canceled|the run was canceled|was cancelled/i },
];

/** A line that names a failed test: vitest, jest and go (FAIL), pytest (FAILED file::test), go's own line, node --test (✖, or `not ok` that is no TODO or SKIP). */
const FAILED_TEST = /^\s*(?:FAIL\s+\S|FAILED\s+\S+::|--- FAIL:|✖\s|not ok \d+(?!.*# (?:TODO|SKIP)))/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const short = (sha) => String(sha ?? '').slice(0, 7);
const positive = (v, standard) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : standard);

/**
 * The CI watch setup from config().push.
 * @returns {{ mode: 'off'|'github', enabled: boolean, intervalSec: number, timeoutMin: number, noRunsMin: number }}
 */
function ciWatchSetup(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  const mode = MODES.includes(own.ciWatch) ? own.ciWatch : DEFAULTS.mode;
  return {
    mode,
    enabled: mode !== 'off',
    intervalSec: positive(own.ciWatchIntervalSec, DEFAULTS.intervalSec),
    timeoutMin: positive(own.ciWatchTimeoutMin, DEFAULTS.timeoutMin),
    noRunsMin: NO_RUNS_MIN,
  };
}

/**
 * PUSH-CHAT-1 (owner 16.12: the chat word "should be valid until ci green"): is CI green on one of the tips one owner
 * push word pushed (lib/pushBatch.js chatWordCheck)? From what the CI watch already records; no gh call, no wait.
 *   green  a green entry in the CI file (lib/baseHealth.js CI_FILE, `ciState`) or a green ciWatch row in the time log
 *          (`ciRows`) names one of the tips: the word is spent.
 *   open   anything else (red, pending, infra or nothing recorded): the word keeps covering re-pushes, up to its
 *          24 h net. Green only ends it, so a forged green can only make the guard stricter.
 * PUSH-FRICTION-1 (P0-2): a green counts only when it was recorded at or after `since` (the word's first push,
 * firstPushAt) and for the base branch `base`. A green from before the push (the push.ciProof run on a batch/ branch
 * of the same commit) never spends a word that has pushed nothing yet. An entry with no readable time, or a `since`
 * that cannot be read, does not count (open is the lenient side here). An entry with a `branch` field counts only on
 * `base`; one without it is the CI watch's own record, which only ever watches the base branch.
 * Pure.
 * @param {{ tips: string[], ciState?: object|null, ciRows?: object[], since?: string|null, base?: string|null }} x
 * @returns {'green'|'open'}
 */
function chatWordCi({ tips, ciState = null, ciRows = [], since = null, base = null }) {
  const set = new Set((Array.isArray(tips) ? tips : []).filter((t) => typeof t === 'string' && t));
  const from = Date.parse(String(since ?? ''));
  if (!set.size || !Number.isFinite(from)) return 'open';
  const counts = (e, time) => {
    const at = Date.parse(String(time ?? ''));
    if (!Number.isFinite(at) || at < from) return false;
    return e.branch === undefined || (typeof base === 'string' && base !== '' && e.branch === base);
  };
  const entries = [ciState?.current, ...(Array.isArray(ciState?.history) ? ciState.history : [])].filter(isObject);
  const rows = (Array.isArray(ciRows) ? ciRows : []).filter((r) => isObject(r) && r.event === 'ciWatch' && set.has(r.sha));
  const green = entries.some((e) => e.status === 'green' && set.has(e.sha) && counts(e, e.at)) || rows.some((r) => r.verdict === 'green' && counts(r, r.time));
  return green ? 'green' : 'open';
}

/** The problems in the ciWatch keys of config().push, for `ravenseat doctor` (texts, empty when valid). */
function setupProblems(push) {
  if (!isObject(push)) return [];
  const out = [];
  if (push.ciWatch !== undefined && !MODES.includes(push.ciWatch)) out.push(`push.ciWatch is "${push.ciWatch}", expected off or github`);
  for (const k of ['ciWatchIntervalSec', 'ciWatchTimeoutMin'])
    if (push[k] !== undefined && !(typeof push[k] === 'number' && push[k] > 0)) out.push(`push.${k} must be a number > 0`);
  return out;
}

/**
 * DP-5, the CI proof (push.ciProof, off by default; lib/gateEvidence.js pushProof reads it): may a green CI run on
 * exactly the tip stand in for the local full gate, and which workflows must have one. Names trimmed, empty ones left out.
 * @returns {{ enabled: boolean, workflows: string[] }}
 */
function ciProofSetup(cfg = {}) {
  const own = isObject(cfg?.push) ? cfg.push : {};
  const list = Array.isArray(own.ciProofWorkflows) ? own.ciProofWorkflows : [];
  return {
    enabled: own.ciProof === true,
    workflows: list.filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim()),
  };
}

/**
 * The gh call for the runs of one commit, as the watch makes it (RUN_FIELDS), with headSha so the exact sha is checked
 * and workflowDatabaseId so two workflow files with the same name stay apart (dp5 fix round 1 M3). `repo` (L1,
 * repoOf): the push remote's repo, so gh never picks another one (a set default, GH_REPO, an upstream remote).
 * headBranch (dp5b L3) names a pull_request run's head branch in the CI proof's reason; gh run list has no field for a
 * PR's target branch, so the proof never counts a pull_request run.
 */
function runListArgs(sha, repo = null) {
  const fields = `${RUN_FIELDS},headSha,workflowDatabaseId,headBranch`;
  const args = ['run', 'list', '--commit', String(sha), '--json', fields, '--limit', String(RUN_LIMIT)];
  return repo ? [...args, '--repo', String(repo)] : args;
}

/** A host, owner or repo name: letters, digits, dot, dash and underscore, never starting with a dash or dot. */
const REPO_PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/**
 * The repo for gh's --repo ("HOST/OWNER/REPO") from a remote URL: https://host/owner/repo(.git), git@host:owner/repo(.git)
 * or ssh://git@host(:port)/owner/repo(.git). null for anything else (a local path, more or fewer path parts, a part
 * that starts with a dash), so a remote that is not plainly a GitHub repo gives no CI proof. Pure.
 */
function repoOf(url) {
  const s = String(url ?? '').trim();
  const m = /^(?:https?:\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/|ssh:\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/|[^@/\s]+@([^/:\s]+):)(\S+?)(?:\.git)?\/?$/.exec(s);
  if (!m) return null;
  const host = m[1] ?? m[2] ?? m[3];
  const parts = m[4].split('/');
  if (parts.length !== 2 || ![host, ...parts].every((p) => REPO_PART.test(p))) return null;
  return `${host}/${parts[0]}/${parts[1]}`;
}

/**
 * Why a gh answer ({ missing, code, out, timedOut }, cli/ghRun.mjs) cannot be read, or null when it can. gh exits 4
 * when it needs a login.
 */
function ghProblem(r) {
  if (!isObject(r)) return 'gh run list failed (no answer)';
  if (r.missing) return 'gh (the GitHub CLI) was not found';
  if (r.timedOut) return 'gh run list did not answer in time';
  if (r.code === 4) return 'gh is not logged in (gh auth login)';
  if (r.code !== 0) return `gh run list failed (exit ${r.code ?? '?'})`;
  return null;
}

/** The runs from `gh run list --json`, or null when the answer is not a list of runs (PUSH-RED-1: unread, never "no run"). */
function readRuns(text) {
  try {
    const v = JSON.parse(String(text ?? ''));
    return Array.isArray(v) && v.every(isObject) ? v : null;
  } catch {
    return null;
  }
}

/** readRuns for the watch, which asks again anyway: an answer it cannot read is no run yet. */
function parseRuns(text) {
  return readRuns(text) ?? [];
}

/**
 * Where the runs for the commit stand: "none" (no run yet), "pending" (one is not completed) or "done", with the red runs.
 * @returns {{ phase: 'none'|'pending'|'done', red: object[], total: number }}
 */
function summarize(runs) {
  const list = (runs ?? []).filter(isObject);
  if (!list.length) return { phase: 'none', red: [], total: 0 };
  if (list.some((r) => r.status !== 'completed')) return { phase: 'pending', red: [], total: list.length };
  return { phase: 'done', red: list.filter((r) => !GREEN.has(String(r.conclusion ?? ''))), total: list.length };
}

/** CIPROOF-PREPUSH-1: the fields the watch asks for, with the head branch so a green batch/ run can be told apart. */
const WATCH_FIELDS = `${RUN_FIELDS},headBranch`;

/**
 * CIPROOF-PREPUSH-1: the newest run per workflow (`newest`, lib/baseHealth.js newestPerWorkflow) with a run that is not
 * done yet replaced by the newest push run of the same workflow on a batch/ branch when that run is green, from `all` (every run of the
 * commit: gh run list --commit looks runs up by commit sha on every branch). The exact tip went green on its batch/
 * branch (the CI proof), and ci.yml's dedupe skips the heavy jobs of the main push of that same sha, so the watch does
 * not wait for it. A red or cancelled newest run is never replaced: it stays red. Pure.
 */
function preferBatchGreen(newest, all) {
  const name = (r) => String(r?.workflowName ?? r?.name ?? '');
  const runs = (Array.isArray(all) ? all : []).filter(isObject);
  return (Array.isArray(newest) ? newest : []).map((r) => {
    if (!isObject(r) || r.status === 'completed') return r;
    // AUD-B2-1 (audit claim 7d): only the NEWEST batch/ push run of the workflow counts. An older green one does not
    // stand in when a newer batch/ run of the same commit failed, was cancelled or still runs.
    const newestBatch = runs
      .filter((x) => name(x) === name(r) && x.event === 'push' && /^batch\//.test(String(x.headBranch ?? '')))
      .sort((a, b) => (Number(b.databaseId) || 0) - (Number(a.databaseId) || 0))[0];
    return newestBatch && newestBatch.status === 'completed' && newestBatch.conclusion === 'success' ? newestBatch : r;
  });
}

/**
 * Why one red run is red: { kind: "check"|"infra", reason }. Infra: a conclusion that is infra by itself, a failed job
 * that never ran a step (no runner), log text that names the infrastructure while no line names a failed test, or no failed
 * log at all. Otherwise a check.
 * @param {{ run: object, log?: string, jobs?: object[]|null }} x
 */
function classify({ run, log = '', jobs = null }) {
  const c = String(run?.conclusion ?? '');
  if (INFRA_CONCLUSION[c]) return { kind: 'infra', reason: INFRA_CONCLUSION[c] };
  if (c === 'action_required') return { kind: 'infra', reason: 'approval' };
  const text = String(log ?? '');
  // Before the words below: a test's name, its file or the app's own output can hold any of them.
  if (logLines(text).body.some((l) => FAILED_TEST.test(l))) return { kind: 'check', reason: 'a check failed' };
  for (const p of INFRA_LOG) if (p.re.test(text)) return { kind: 'infra', reason: p.reason };
  const failedJobs = (jobs ?? []).filter((j) => isObject(j) && j.conclusion && !GREEN.has(String(j.conclusion)));
  if (failedJobs.length && failedJobs.every((j) => !Array.isArray(j.steps) || j.steps.length === 0))
    return { kind: 'infra', reason: 'runner' };
  if (!text.trim()) return { kind: 'infra', reason: 'no failed log' };
  return { kind: 'check', reason: 'a check failed' };
}

/** The verdict over the classified red runs: a failed check wins over infrastructure. */
function verdictOf(items) {
  return (items ?? []).some((x) => x?.kind === 'check') ? 'check' : 'infra';
}

/** The fix task id for a commit. */
const taskId = (sha) => `CI-${short(sha)}`;
/** The owner question id for an infrastructure failure on a commit. */
const questionId = (sha) => `ci-${short(sha)}-infra`;

/** The last lines of a log, capped in bytes and lines, each line cut, secrets redacted. */
function logTail(text, { bytes = LOG_BYTES, lines = LOG_LINES } = {}) {
  const s = String(text ?? '');
  const end = s.length > bytes ? s.slice(-bytes) : s;
  const list = end.split(/\r?\n/);
  if (s.length > bytes) list.shift(); // the first line is cut in the middle
  const kept = list.filter((l) => l.trim()).slice(-lines).map((l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)}…` : l));
  return kept.length ? redact(kept.join('\n')).text.split('\n') : [];
}

const runName = (r) => `${r?.workflowName ?? r?.name ?? 'workflow'} #${r?.databaseId ?? '?'}${Number(r?.attempt) > 1 ? ` (attempt ${r.attempt})` : ''}`;

/** At most this many earlier commits are named in a fix task. */
const EARLIER_SHOWN = 10;

/**
 * INSP-REMOVE-1: the earlier commits (newest first) whose CI failed on the same check in the same way: the same signature
 * (lib/failureSignature.js) in the time log's ciWatch rows. A passing line, a failure that does not say which one it is and
 * a rollup job (ci-ok) never count. Pure.
 * @param {{ rows: object[], failures: { name: string, excerpt: string }[], sha: string }} x
 * @returns {string[]} shas
 */
function earlierSame({ rows, failures, sha }) {
  const FS = require('./failureSignature.js');
  const { namesFailure } = require('./inspection.js');
  const ids = (row) => FS.fromCiRow(row).filter((o) => namesFailure(o) && !FS.isRollup(o.name)).map((o) => o.id);
  const now = new Set(ids({ event: 'ciWatch', sha, failures }));
  const same = (rows ?? []).filter((r) => typeof r?.sha === 'string' && r.sha !== sha && ids(r).some((id) => now.has(id)));
  return [...new Set(same.map((r) => r.sha).reverse())];
}

/** The fix task's line about earlier commits with the same failure, '' without any. */
function earlierLine(shas) {
  const n = shas?.length ?? 0;
  if (!n) return '';
  const named = shas.slice(0, EARLIER_SHOWN).map(short).join(', ') + (n > EARLIER_SHOWN ? ` and ${n - EARLIER_SHOWN} more` : '');
  return (
    `This check failed the same way in ${n} earlier commit${n === 1 ? '' : 's'} (${named}). Fix the cause, and add or move a ` +
    'check so it is red locally before the push.\n\n'
  );
}

/**
 * The fix task for a failed CI check (not yet validated or added): K without a type (`type` and `klass` are
 * lib/taskTypes.js ciFixType's), value 10 (as the base fix task: the queue waits on
 * it), `added_by` "ci watch" (so waiting, not proposed), a mission that names the commit, the red runs and the report
 * file, and never the log. `earlier`: earlierSame's commits. `gatesGreen`: a green full run on this commit is recorded.
 * `blocksMerge`: this red also marks the base red (push.ciRedBlocksMerge), so merge refuses too and not only the push.
 */
function fixTask({ sha, branch, runs, reportFile, project = null, type = null, klass = 'K', earlier = [], gatesGreen = false, blocksMerge = false }) {
  const names = (runs ?? []).map(runName).join(', ') || 'the CI run';
  return {
    id: taskId(sha),
    title: `Make CI green again on ${branch} at ${short(sha)}`,
    domain: 'general',
    class: klass,
    ...(type ? { type } : {}),
    ...(project ? { project } : {}),
    mission:
      `CI is red on ${branch} at ${sha} after a batch push: ${names} failed on a check (not the infrastructure).` +
      (gatesGreen ? ' The local gates were green on that commit, so the difference is in what CI runs or where it runs.' : '') +
      `\n\n${earlierLine(earlier)}` +
      `The tail of the failed jobs' log (redacted) is in ${reportFile} (read it first; the runs are linked there).\n\n` +
      `Make CI green on top of ${branch} as it is now with the smallest change. When the cause is the CI setup and not ` +
      'the code, say so in the report. ' +
      (blocksMerge
        ? 'ravenseat merge refuses every other track until this task is merged and the base is green.'
        : `The next push of ${branch} stops until this task is merged or CI is green again; ravenseat merge goes on.`),
    value: 10,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    source: `ci watch ${short(sha)}`,
    added_by: 'ci watch',
  };
}

/** The owner question for an infrastructure failure: { id, question } (setQuestion input). Never the log. */
function infraQuestion({ sha, branch, items, reportFile }) {
  const what = (items ?? []).map((x) => `${runName(x.run)}: ${x.reason}`).join('; ') || 'a CI run';
  const first = (items ?? [])[0]?.run?.databaseId;
  return {
    id: questionId(sha),
    question: {
      type: 'question',
      text:
        `CI on ${branch} at ${short(sha)} failed for a reason outside the code (${what}). Nothing was frozen: ravenseat merge ` +
        `goes on. Details: ${reportFile}. Rerun the failed jobs${first ? ` (gh run rerun ${first} --failed, then ravenseat push-check --watch-ci ${sha})` : ''}, or ignore this run?`,
      recommendation: 'Rerun the failed jobs',
      source: 'ci watch',
      choices: ['Rerun the failed jobs', 'Ignore this run'],
      // The card (audit gap 3): the board's "Why" block and the two consequence lines.
      category: 'technical',
      context:
        `The CI watch after a batch push saw a red run on ${String(branch).slice(0, 80)} at ${short(sha)} that failed ` +
        'outside the code (a cancelled or timed out job, a runner or billing problem). The code was not judged, so ' +
        'nothing is frozen and merging goes on.',
      if_yes: 'The failed jobs run again: a green rerun confirms the commit; a red one on a check makes a fix task.',
      if_no: 'The run stays red in the CI history and the commit is not checked on CI again; merging goes on as now.',
    },
  };
}

/** The report file: markdown with the verdict, the runs (linked) and each red run's redacted log tail. */
function report({ sha, branch, verdict, items, total }) {
  const head = { check: 'RED (a check failed)', infra: 'RED (infrastructure)', green: 'GREEN' }[verdict] ?? verdict;
  const out = [`# CI for ${branch} at ${short(sha)}: ${head}`, '', `- Commit: ${sha}`, `- Runs: ${total}, red: ${(items ?? []).length}`, ''];
  for (const x of items ?? []) {
    out.push(`## ${runName(x.run)}: ${x.kind} (${x.reason})`, '', `- ${x.run?.url ?? '(no url)'}`, '');
    out.push(`The last ${x.tail.length} line(s) of the failed jobs' log (redacted; only the tail is kept):`, '', '~~~~', ...x.tail, '~~~~', '');
  }
  return out.join('\n');
}

/**
 * GATE-AUTO-CIFILE (PL-AUTONOMY-1 step 4, #8): the compact failure file a red watch writes beside the report, so a fix
 * starts from one short file instead of several turns of log reading. The name holds the short sha (as ci-<sha7>.md).
 */
const RED_FILE_ERRORS = 20;
const RED_FILE_TESTS = 30;
const redFileName = (sha) => `ci-red-${short(sha)}.md`;
/** `gh run view --log-failed` prefixes every line with "<job>\t<step>\t<timestamp> ". */
const GH_LOG_LINE = /^([^\t]*)\t[^\t]*\t(.*)$/;
const GH_STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;

/** A failed log's job names and its lines, without gh's prefix, its time and the colour codes. */
function logLines(log) {
  const names = [];
  const body = [];
  // CI-RED-NAMES-1: gh writes a colour code as the two characters `^[`, which hid every FAIL line from the readers.
  const { ANSI } = require('./failureSignature.js');
  for (const raw of String(log ?? '').replace(ANSI, '').split(/\r?\n/)) {
    const m = GH_LOG_LINE.exec(raw);
    if (m) {
      if (m[1].trim() && !names.includes(m[1].trim())) names.push(m[1].trim());
      body.push(m[2].replace(GH_STAMP, ''));
    } else body.push(raw);
  }
  return { names, body };
}

/**
 * The digest of one failed log: the failed job names (from the log prefix, else the failed jobs in `jobs`), the failed
 * test names and the unique error lines, both from lib/outputTrim.js trim (the same digest the heavy runner prints).
 * Not redacted here: redFile redacts the whole file. Pure.
 * @returns {{ jobs: string[], tests: string[], errors: { line: string, count: number }[] }}
 */
function logDigest(log, jobs = null) {
  const { names, body } = logLines(log);
  if (!names.length)
    for (const j of jobs ?? [])
      if (isObject(j) && j.conclusion && !GREEN.has(String(j.conclusion)) && j.name && !names.includes(String(j.name))) names.push(String(j.name));
  // Lazy: outputTrim is only needed on a red watch.
  const { trim } = require('./outputTrim.js');
  const t = trim(body.join('\n'));
  return { jobs: names, tests: [...new Set(t.failNames)], errors: t.errors };
}

/**
 * The compact failure file: per red run the job(s), the failed test names, at most RED_FILE_ERRORS unique error lines in
 * all, and the gh command for the full log; the whole text redacted (lib/askBundle.js redact). `items`: the watch's
 * classified red runs, each { run, kind, reason, digest } (digest from logDigest). Pure.
 */
function redFile({ sha, branch, verdict, items }) {
  const head = { check: 'a check failed', infra: 'infrastructure' }[verdict] ?? String(verdict);
  const out = [`# CI red on ${branch} at ${short(sha)} (${head})`, '', `- Commit: ${sha}`, ''];
  let budget = RED_FILE_ERRORS;
  for (const x of items ?? []) {
    const d = x.digest ?? { jobs: [], tests: [], errors: [] };
    const id = x.run?.databaseId;
    out.push(`## ${runName(x.run)}: ${x.kind} (${x.reason})`, '');
    out.push(`- Job: ${d.jobs.length ? d.jobs.join(', ') : '(unknown)'}`);
    out.push(`- Full log: ${id ? `gh run view ${id} --log-failed` : '(no run id)'}`);
    const tests = d.tests.slice(0, RED_FILE_TESTS);
    out.push(`- Failed tests (${d.tests.length}):${tests.length ? '' : ' none named in the log'}`);
    for (const t of tests) out.push(`  - ${t}`);
    if (d.tests.length > tests.length) out.push(`  - ... ${d.tests.length - tests.length} more in the full log`);
    const errors = d.errors.slice(0, Math.max(0, budget));
    budget -= errors.length;
    out.push(`- Error lines (${errors.length} of ${d.errors.length} unique):`);
    for (const e of errors) out.push(`  ${e.count > 1 ? `${e.count}x ` : ''}${e.line}`);
    out.push('');
  }
  return redact(out.join('\n')).text;
}

// ---- The scheduled runs of the base branch (CI-SCHEDULED-1) ----
//
// The watch reads runs by the commit that was pushed, so a scheduled run that goes red was never seen. This state is its own
// file and never CI_FILE (lib/baseHealth.js): a red there stops the push, and a scheduled red is only told.

/** { askedAt, red: [{ workflow, id, conclusion, reason, at, url, count, tests, said? }] }; tests null: the log could not be read. */
const SCHEDULED_FILE = 'ci-scheduled.json';
/** How long the pulse waits between two reads, also after one that failed. */
const SCHEDULED_EVERY_MS = 4 * 3_600_000;
const SCHEDULED_NAMES = 10;
/** One page of GitHub's API: enough for a weekly run unless other schedules run more than about 100 times in between. */
const SCHEDULED_LIMIT = 100;
const SCHEDULED_WHY = {
  cancelled: 'it was cancelled (a run stopped by its time limit ends this way too)',
  timed_out: 'it ran out of time',
  startup_failure: 'it could not start',
};

/** Text from GitHub as one short line without secrets: the notice goes into the session. */
const plainLine = (s, max = 200) => redact(String(s ?? '').replace(/\p{Cc}+/gu, ' ').trim()).text.slice(0, max);

/** The state from the file's text; missing or unreadable gives an empty one, so the runs are read again. */
function parseScheduled(text) {
  const { parseJson } = require('./stateFile.js');
  let v = null;
  try {
    v = parseJson(text);
  } catch {
    v = null; // error-ignored: read again from GitHub
  }
  const red = Array.isArray(v?.red) ? v.red.filter((x) => isObject(x) && typeof x.workflow === 'string' && Number.isFinite(x.id)) : [];
  return { askedAt: typeof v?.askedAt === 'string' ? v.askedAt : null, red };
}

/** Is it time to ask GitHub again? A time that cannot be read, or one in the future, counts as never asked. */
function scheduledDue(state, now) {
  const at = Date.parse(state?.askedAt ?? '');
  return !Number.isFinite(at) || at > now || now - at >= SCHEDULED_EVERY_MS;
}

/** The recorded reds against a run list: `kept` stay, `fresh` are red runs not recorded yet. A run list without a workflow changes nothing for it. */
function scheduledStep({ red, runs, base }) {
  const { newestPerWorkflow } = require('./baseHealth.js');
  const mine = (runs ?? []).filter((r) => isObject(r) && r.event === 'schedule' && r.headBranch === base && r.status === 'completed' && Number.isFinite(r.databaseId));
  let kept = [...(red ?? [])];
  const fresh = [];
  for (const run of newestPerWorkflow(mine)) {
    const workflow = plainLine(run.workflowName ?? run.name);
    const had = kept.find((x) => x.workflow === workflow);
    const green = GREEN.has(String(run.conclusion ?? ''));
    // An older run than the recorded one (that one was deleted) says nothing about it.
    if (had && (run.databaseId < had.id || (run.databaseId === had.id && !green))) continue;
    kept = kept.filter((x) => x !== had);
    if (!green) fresh.push(run);
  }
  return { kept, fresh };
}

/** The record of one red scheduled run. `log`: its failed log, or null when it could not be read. */
function scheduledEntry(run, log) {
  const names = log === null ? null : logDigest(log).tests;
  const c = classify({ run, log: log ?? '' });
  const reason = SCHEDULED_WHY[run.conclusion] ?? (c.kind === 'check' || log === null ? 'it failed' : `it failed outside the code (${c.reason})`);
  return {
    workflow: plainLine(run.workflowName ?? run.name),
    id: run.databaseId,
    conclusion: plainLine(run.conclusion, 40),
    reason,
    at: plainLine(run.createdAt, 40),
    url: plainLine(run.url),
    count: names?.length ?? 0,
    tests: names?.slice(0, SCHEDULED_NAMES).map((t) => plainLine(t)) ?? null,
  };
}

/** The one notice of a red scheduled run, on one line. */
function scheduledLine(x, base) {
  const when = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(x.at ?? '') ? ` of ${x.at.slice(0, 16).replace('T', ' ')} UTC` : '';
  const more = x.count > (x.tests?.length ?? 0) ? `; and ${x.count - x.tests.length} more` : '';
  let tests = 'The names of the failing tests are not known: the log could not be read.';
  if (x.tests) tests = x.tests.length ? `Failing tests (${x.count}): ${x.tests.join('; ')}${more}.` : 'The log names no failing test.';
  return (
    `SCHEDULED CI RED: ${x.workflow} on ${base}, the run${when}: ${x.reason}. ${tests} ${x.url} ` +
    'It stops no merge and no push. Next: tell the owner, and propose a task for the fix.'
  );
}

/**
 * Reads the newest finished scheduled run of each workflow with `gh` (args => { code, out }) and records the red ones; a
 * newer green run takes its red away. Only `gh run list` and `gh run view`. An answer that cannot be read changes nothing.
 * `load` and `save`: the state. The time is saved first, so a read that is cut off is not repeated on every pulse.
 */
async function readScheduled({ makeGh, base, repoArgs = [], load, save, now = Date.now() }) {
  const askedAt = new Date(now).toISOString();
  save({ ...load(), askedAt });
  const gh = await makeGh();
  if (!gh) return;
  const r = gh([
    'run', 'list', '--branch', base, '--event', 'schedule', '--status', 'completed',
    '--json', `${WATCH_FIELDS},createdAt`, '--limit', String(SCHEDULED_LIMIT), ...repoArgs,
  ]);
  const runs = r?.code === 0 ? readRuns(r.out) : null;
  if (!runs) return;
  const found = scheduledStep({ red: load().red, runs, base }).fresh.map((run) => {
    const log = gh(['run', 'view', String(run.databaseId), '--log-failed', ...repoArgs]);
    return scheduledEntry(run, log?.code === 0 ? String(log.out ?? '') : null);
  });
  // The state is read again: a pulse may have marked a notice as told while the logs were read.
  const { kept, fresh } = scheduledStep({ red: load().red, runs, base });
  save({ askedAt, red: [...kept, ...found.filter((x) => fresh.some((run) => run.databaseId === x.id))] });
}

/** The notices not told yet, and `mark`, which the caller runs once they are printed. */
function scheduledNews({ load, save, base, now = Date.now() }) {
  const news = load().red.filter((x) => !x.said);
  const mark = () => {
    if (!news.length) return;
    const state = load();
    const said = new Date(now).toISOString();
    save({ ...state, red: state.red.map((x) => (news.some((n) => n.workflow === x.workflow && n.id === x.id) ? { ...x, said } : x)) });
  };
  return { items: news.map((x) => scheduledLine(x, base)), mark };
}

/** load and save for the state file in the data folder. */
function scheduledStore(folder) {
  const file = require('node:path').join(folder, SCHEDULED_FILE);
  return {
    load: () => {
      try {
        return parseScheduled(require('node:fs').readFileSync(file, 'utf8'));
      } catch {
        return parseScheduled(''); // error-ignored: no file yet
      }
    },
    save: (state) => require('./store/fileBackend.js').writeJson(file, state),
  };
}

module.exports = {
  SCHEDULED_FILE,
  SCHEDULED_EVERY_MS,
  parseScheduled,
  scheduledDue,
  readScheduled,
  scheduledNews,
  scheduledStore,
  DEFAULTS,
  RED_FILE_ERRORS,
  redFileName,
  logDigest,
  redFile,
  NO_RUNS_MIN,
  RUN_LIMIT,
  RUN_FIELDS,
  WATCH_FIELDS,
  preferBatchGreen,
  ciWatchSetup,
  chatWordCi,
  setupProblems,
  ciProofSetup,
  runListArgs,
  repoOf,
  ghProblem,
  readRuns,
  parseRuns,
  summarize,
  classify,
  verdictOf,
  taskId,
  questionId,
  logTail,
  earlierSame,
  fixTask,
  infraQuestion,
  report,
};

// =============================================================
// cli/ciWatch.mjs: `ravenseat push-check --watch-ci <sha>`, the optional CI watch after a batch push (lib/ciWatch.js holds the
// pure parts and the why), and `ravenseat push-check --ci-recheck`, the one-read recheck of an open CI red (JAM-2).
//
// Off by default (config().push.ciWatch "off"); "github" turns it on and needs the gh CLI. The orchestrator starts it in
// the background right after a batch push (run_in_background), as with `ravenseat wait`: it polls `gh run list --commit <sha>`
// every --interval seconds (config().push.ciWatchIntervalSec) and exits when the runs are done.
//
// JAM-2 (owner 07.12, FR-28): a red CI stops the next PUSH, not the merges. The watch records its verdict in its own
// file (lib/baseHealth.js CI_FILE, ci-health.json), not as a red base verdict, so `ravenseat merge` goes on; push-check
// and the push guard read that file and stop the push until the CI fix task is merged or CI is green again. With
// push.ciRedBlocksMerge true the watch also marks the base red, as before (merges refused until it clears).
// Newest run wins (as HMS scripts/lib/ciVakt.js): only the newest run per workflow counts, a cancelled run alone is not
// red, and recheckCiRed (on every push-check and every pulse while a CI red is open) reads `gh run list` for the red
// sha once and clears the red when the newest run of each workflow is green: no second watch command, no GitHub write.
//
// Exit codes of --watch-ci (as ravenseat wait where they overlap):
//   0  green, an infrastructure failure (an owner question, nothing frozen), off, or no CI run for the commit at all
//   9  a check failed: the fix task CI-<sha7> and a CI red (the push stops; with push.ciRedBlocksMerge also a red base)
//   10 timeout (--timeout minutes, config().push.ciWatchTimeoutMin): the runs were not done in time
//   1  error (no gh, unknown sha)
// --ci-recheck always exits 0 (it says what it found).
// Never twice: a second watch of the same sha (a rerun) finds the task or the question and adds nothing.
//
// QUEUE_CI_GH: a module whose default export (args) => { code, out } replaces gh (the tests; never set it otherwise).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { a, BASE, CONFIG, die, edit, FOLDER, GIT_ROOT, L, require, TIME_LOG, val } from './context.mjs';
import { BASE_SETUP, baseTip, readHealth, recordVerdict } from './baseHealth.mjs';

const CW = require('./lib/ciWatch.js');
const BH = require('./lib/baseHealth.js');
const TL = require('./lib/timeLogRows.js');
const FSRC = require('./lib/findingSources.js');
const ER = require('./lib/eventRows.js');

const EXIT_RED = BH.EXIT_RED_BASE ?? 9;
const EXIT_TIMEOUT = 10;

const SETUP = CW.ciWatchSetup(CONFIG);
const CI_HEALTH_FILE = path.join(FOLDER, BH.CI_FILE);
const BLOCKS_MERGE = BH.ciRedBlocksMerge(CONFIG);

/**
 * gh: the test module (QUEUE_CI_GH) or the real CLI through cli/ghRun.mjs (every call has a 20 s limit, so one that
 * does not answer counts as a failed poll instead of holding the watch past its own --timeout, ARK-1 T3). Without gh:
 * die when `required`, else null.
 */
async function makeGh({ required = true } = {}) {
  if (process.env.QUEUE_CI_GH) {
    const mod = await import(pathToFileURL(path.resolve(process.env.QUEUE_CI_GH)).href);
    return (args) => mod.default(args);
  }
  const { ghSpawn } = await import('./ghRun.mjs');
  const r = ghSpawn(['--version'], { cwd: GIT_ROOT });
  if (r.missing || r.timedOut || r.code !== 0) {
    if (required) die('CI WATCH: gh (the GitHub CLI) was not found; install it and run gh auth login. Nothing watched.');
    return null;
  }
  return (args) => {
    const x = ghSpawn(args, { cwd: GIT_ROOT });
    return { code: x.code ?? 1, out: x.out };
  };
}

const isAncestor = (older, newer) =>
  older === newer || spawnSync('git', ['-C', GIT_ROOT, 'merge-base', '--is-ancestor', older, newer]).status === 0;

/** The CI verdict as recorded (lib/baseHealth.js CI_FILE). */
const readCi = () => BH.readState(CI_HEALTH_FILE);
const writeCi = (entry) => BH.writeState(CI_HEALTH_FILE, BH.record(readCi(), entry));

/**
 * What the fix task says of the failure's history (INSP-REMOVE-1): the earlier commits in the time log, within
 * inspection.windowDays, whose CI failed the same way, and whether a green full run on this commit is recorded. A log that
 * cannot be read gives no line, never a stop. Read before this watch writes its own row.
 */
function failureHistory(sha, failures) {
  let earlier = [];
  try {
    const from = new Date(Date.now() - require('./lib/inspection.js').setupOf(CONFIG).windowDays * 86_400_000).toISOString();
    const rows = require('./lib/failureSignature.js').rowsFromText(require('./lib/timeLogArchive.js').readText(TIME_LOG, { from }));
    earlier = CW.earlierSame({ rows: rows.filter((r) => String(r.time ?? '') >= from), failures, sha });
  } catch (e) {
    if (e?.code !== 'ENOENT') console.log(`NOTE: the time log could not be read (${e?.code ?? 'error'}); the fix task does not say whether this failed before.`);
  }
  return { earlier, gatesGreen: require('./lib/gateEvidence.js').fullGateVerdict({ folder: FOLDER, sha, cfg: CONFIG }) === 'green' };
}

/**
 * The waiting CI task after CI is green again: cancelled when no agent has started on it (as recordVerdict settles a
 * base fix task), else left open with a line saying so.
 */
function settleCiTask(id, sha7, why) {
  const at = new Date().toISOString();
  const r = edit((queue) => {
    const t = (queue.tasks ?? []).find((x) => x.id === id);
    if (!t || ['done', 'cancelled'].includes(t.status)) return { state: 'gone' };
    if (t.added_by !== 'ci watch' || t.started || !['waiting', 'proposed'].includes(t.status)) return { state: 'open' };
    const s = L.setStatus(t, 'cancelled', at);
    if (s?.error) return { state: 'open' };
    t.remarks = [...(t.remarks ?? []), `${at} ci watch: CI green at ${sha7} (${why}): nothing left to fix`];
    return { state: 'cancelled' };
  });
  if (r.state === 'cancelled') console.log(`${id}: cancelled, CI is green again at ${sha7} and it has nothing left to fix.`);
  else if (r.state === 'open') console.log(`${id} is still open although CI is green again at ${sha7}: cancel it if it is obsolete.`);
  return r.state;
}

/**
 * The red base the watch itself set for `redSha` (push.ciRedBlocksMerge true, or a record from before JAM-2: note
 * "ci watch: ...", fix task CI-<sha7>) is cleared with a green verdict at that tip. A red set by the local base gate or a
 * merge is never cleared here: that one needs a local green run.
 */
function clearOwnBaseRed(redSha, why) {
  const current = readHealth().current;
  const id = CW.taskId(redSha);
  if (current?.status !== 'red' || current.fix_task !== id || !String(current.note ?? '').startsWith('ci watch:')) return false;
  recordVerdict({ tip: current.tip, ok: true, wasRed: current, note: `ci watch: CI green at ${redSha.slice(0, 7)} (${why})` });
  console.log(`BASE GREEN: the red the CI watch set at ${redSha.slice(0, 7)} is cleared (${why}); ravenseat merge lets tracks through again.`);
  return true;
}

/**
 * HF2-PUSH B3d: gh's `--repo <host/owner/repo>` for the push remote (config remote, default origin), as the CI proof asks
 * (lib/gateEvidence.js ciProof), so a repo with several remotes or a set gh default never reads another repo's runs (a
 * silent "no CI run"). [] when the URL is not plainly a GitHub repo (lib/ciWatch.js repoOf null) or git cannot read
 * it: gh picks, as before.
 */
function ghRepoArgs() {
  try {
    const remote = typeof CONFIG?.remote === 'string' && CONFIG.remote ? CONFIG.remote : 'origin';
    const url = spawnSync('git', ['-C', GIT_ROOT, 'remote', 'get-url', '--push', remote], { encoding: 'utf8', windowsHide: true });
    const repo = url.status === 0 ? CW.repoOf(String(url.stdout ?? '').trim()) : null;
    return repo ? ['--repo', repo] : [];
  } catch {
    return []; // error-ignored: gh picks the repo, as before
  }
}

/**
 * Green after the watch's own red (FR-28, CIW-1; JAM-2): the CI red for `redSha` is cleared in the CI file, the red base
 * the watch set for it (if any) is cleared, and the waiting CI task is settled. `greenSha`: the commit CI was green on
 * (the red sha after a rerun, or a newer commit that contains it).
 */
function clearCiRed({ red, greenSha, why }) {
  const sha7 = greenSha.slice(0, 7);
  writeCi({ sha: greenSha, status: 'green', at: new Date().toISOString(), cleared: red.sha, note: `ci watch: CI green at ${sha7} (${why})` });
  console.log(`CI GREEN AGAIN: the CI red at ${red.sha.slice(0, 7)} is cleared (${why}); the next push may go out.`);
  clearOwnBaseRed(red.sha, why);
  settleCiTask(red.fix_task ?? CW.taskId(red.sha), sha7, why);
}

/**
 * JAM-2, newest run wins: one `gh run list` for the open CI red's sha (a read; no rerun, no GitHub write). When the
 * newest run of each workflow there is green, the red clears (clearCiRed). Called by push-check before its verdict and
 * by `push-check --ci-recheck` (the pulse). Never throws; `gh` may be given (else made, null when gh is missing).
 * @returns {Promise<{ state: 'none'|'no-gh'|'unknown'|'cleared'|'none-runs'|'pending'|'red'|'cancelled', sha?: string }>}
 */
export async function recheckCiRed({ gh = null } = {}) {
  try {
    const red = BH.ciRedOpen(readCi());
    if (!red) return { state: 'none' };
    const run = gh ?? (await makeGh({ required: false }));
    if (!run) return { state: 'no-gh', sha: red.sha };
    const r = run(['run', 'list', '--commit', red.sha, '--json', CW.RUN_FIELDS, '--limit', '50', ...ghRepoArgs()]);
    if (r?.code !== 0) return { state: 'unknown', sha: red.sha };
    const v = BH.ciRunsVerdict(CW.parseRuns(r.out));
    if (v.verdict !== 'green') return { state: v.verdict === 'none' ? 'none-runs' : v.verdict, sha: red.sha };
    clearCiRed({ red, greenSha: red.sha, why: 'the newest run of each workflow is green' });
    return { state: 'cleared', sha: red.sha };
  } catch (e) {
    console.log(`CI RECHECK: could not recheck the CI red (${e?.message ?? e}); it stays as recorded.`);
    return { state: 'unknown' };
  }
}

/** --watch-ci <sha>: the watch itself. Ends with process.exit. */
async function watch() {
  if (!SETUP.enabled) {
    console.log('CI WATCH: off (push.ciWatch is off); nothing watched. Turn it on with push.ciWatch "github" in queue.config.json.');
    process.exit(0);
  }
  const gh = await makeGh({ required: true });

  const given = val('--watch-ci');
  if (!given || given.startsWith('--')) die('Use: ravenseat push-check --watch-ci <sha> [--interval <sec>] [--timeout <min>]');
  const resolved = spawnSync('git', ['-C', GIT_ROOT, 'rev-parse', '-q', '--verify', `${given}^{commit}`], { encoding: 'utf8' });
  const sha = String(resolved.stdout ?? '').trim();
  if (resolved.status !== 0 || !sha) die(`CI WATCH: unknown commit ${given} (git rev-parse). Nothing watched.`);
  const sha7 = sha.slice(0, 7);
  const repoArgs = ghRepoArgs();

  const num = (name, standard) => {
    const v = Number(val(name));
    return a.includes(name) && Number.isFinite(v) && v > 0 ? v : standard;
  };
  const intervalMs = num('--interval', SETUP.intervalSec) * 1000;
  const timeoutMs = num('--timeout', SETUP.timeoutMin) * 60_000;
  const noRunsMs = Math.min(SETUP.noRunsMin * 60_000, timeoutMs);

  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const logRow = (row) => {
    let built = null;
    try {
      built = ER.ciWatchRow({ time: new Date().toISOString(), sha, ...row });
      TL.appendRows(TIME_LOG, built);
    } catch {
      // error-ignored: measurement only
    }
    // The finding log (lib/findingSources.js): one row per failed job of a failed check, from the same row (no extra gh
    // call). Green, timeout and infrastructure rows give nothing; a failed write is at most one warning. `once`: a second
    // watch of the same sha sees the same failed runs (as the CI task, it adds nothing).
    if (built) FSRC.record(() => FSRC.fromTimeRow(built), { once: true });
  };

  console.log(`CI WATCH: ${BASE} at ${sha7}, polling every ${intervalMs / 1000}s for at most ${timeoutMs / 60_000} min.`);

  /**
   * Green after an unverified base (JAM-1b): the base check at current.tip stopped at its time budget with no failed test
   * (status "unverified", lib/baseHealth.js), and "the next green run or CI decides". A green CI on that tip, or on a newer
   * commit that contains it, records green at the watched commit (note "ci watch: CI green"). A newer unverified tip
   * (the watched commit does not contain it) is left alone: this CI says nothing about it.
   */
  function settleUnverified() {
    const current = readHealth().current;
    if (current?.status !== 'unverified' || !current.tip) return false;
    if (!isAncestor(current.tip, sha)) return false;
    recordVerdict({ tip: sha, ok: true, note: `ci watch: CI green at ${sha7}` });
    console.log(
      `BASE GREEN: ${BASE} was unverified at ${current.tip.slice(0, 7)} (its check stopped at the time budget); CI is green at ${sha7}, so it is green now.`,
    );
    return true;
  }

  require('./lib/lifecycle.js').pushed(sha, BASE); // HOOKS-1 after.push, once per sha, fail-open
  // The poll loop. Newest run wins (JAM-2): a rerun of a workflow replaces its older run before the runs are judged.
  const started = Date.now();
  let summary = null;
  for (;;) {
    // CIPROOF-PREPUSH-1: runs by commit sha on every branch; a green batch/ run of the same sha stands for a main run
    // that is not done yet (ci.yml skips the main push's heavy jobs when that batch/ run is green).
    const r = gh(['run', 'list', '--commit', sha, '--json', CW.WATCH_FIELDS, '--limit', '50', ...repoArgs]);
    const all = r.code === 0 ? CW.parseRuns(r.out) : [];
    const runs = CW.preferBatchGreen(BH.newestPerWorkflow(all), all);
    summary = CW.summarize(runs);
    if (summary.phase === 'done') break;
    const waited = Date.now() - started;
    if (summary.phase === 'none' && waited >= noRunsMs) {
      console.log(`CI WATCH: no CI run for ${sha7} after ${Math.round(waited / 1000)}s; nothing to watch (no CI for this push?).`);
      logRow({ verdict: 'none' });
      process.exit(0);
    }
    if (waited >= timeoutMs) {
      console.log(`TIMEOUT: CI for ${sha7} was not done after ${timeoutMs / 60_000} min (${summary.total} run(s)). Start the watch again later.`);
      logRow({ verdict: 'timeout', runs: summary.total });
      process.exit(EXIT_TIMEOUT);
    }
    sleep(intervalMs);
  }

  if (!summary.red.length) {
    console.log(`CI GREEN: ${summary.total} run(s) for ${sha7} on ${BASE} are green.`);
    // The open CI red, when this commit is it (a rerun) or contains it (a newer push), is cleared; else the base red
    // the watch set for this very sha (a record from before JAM-2) still clears through clearOwnBaseRed.
    const red = BH.ciRedOpen(readCi());
    if (red && isAncestor(red.sha, sha)) clearCiRed({ red, greenSha: sha, why: red.sha === sha ? 'rerun' : `green at the newer ${sha7}` });
    else if (!settleUnverified() && clearOwnBaseRed(sha, 'rerun')) settleCiTask(CW.taskId(sha), sha7, 'rerun');
    logRow({ verdict: 'green', runs: summary.total });
    process.exit(0);
  }

  // Red: only the failed jobs' log tail per red run, redacted, into the report file.
  const items = summary.red.map((run) => {
    const id = String(run.databaseId ?? '');
    const log = id ? gh(['run', 'view', id, '--log-failed', ...repoArgs]) : { code: 1, out: '' };
    let jobs = null;
    if (id) {
      const j = gh(['run', 'view', id, '--json', 'jobs', ...repoArgs]);
      try {
        jobs = j.code === 0 ? (JSON.parse(j.out)?.jobs ?? null) : null;
      } catch {
        jobs = null;
      }
    }
    const text = log.code === 0 ? log.out : '';
    const c = CW.classify({ run, log: text, jobs });
    // The failed jobs with a short, redacted excerpt each, for the inspection queue (lib/failureSignature.js). Only for a
    // check failure: an infra failure says nothing about the code.
    let failures = [];
    if (c.kind === 'check') {
      try {
        failures = require('./lib/failureSignature.js').ciFailures({ run, jobs, log: text });
      } catch {
        failures = []; // error-ignored: measurement only
      }
    }
    let digest = null;
    try {
      digest = CW.logDigest(text, jobs);
    } catch {
      digest = null; // error-ignored: the failure file then says the job is unknown
    }
    return { run, kind: c.kind, reason: c.reason, tail: CW.logTail(text), failures, digest };
  });
  const verdict = CW.verdictOf(items);
  fs.mkdirSync(FOLDER, { recursive: true });
  const reportFile = path.join(FOLDER, `ci-${sha7}.md`);
  fs.writeFileSync(reportFile, CW.report({ sha, branch: BASE, verdict, items, total: summary.total }));
  // GATE-AUTO-CIFILE: the compact failure file (job, test names, at most 20 error lines, the gh command), redacted.
  // The watch's last line names it; a failed write is a note, never a stop.
  const redFile = path.join(FOLDER, CW.redFileName(sha));
  let redSaid = `Failure file: ${redFile}`;
  try {
    fs.writeFileSync(redFile, CW.redFile({ sha, branch: BASE, verdict, items }));
  } catch (e) {
    redSaid = `Failure file not written (${e?.message ?? e}); read ${reportFile}`;
  }

  if (verdict === 'infra') {
    const q = CW.infraQuestion({ sha, branch: BASE, items, reportFile });
    const r = edit((queue) => {
      if (queue.question?.[q.id]) return { existed: true };
      const s = L.setQuestion(queue, { [q.id]: q.question });
      return { existed: false, error: s.error };
    });
    if (r.existed) console.log(`${q.id} is already asked; nothing added.`);
    else if (r.error?.length) console.log(`WARNING: the owner question ${q.id} could not be set: ${r.error.join('; ')}.`);
    else console.log(`Owner question ${q.id} set.`);
    console.log(`CI INFRA: ${items.map((x) => `${x.run.workflowName ?? x.run.name} #${x.run.databaseId}: ${x.reason}`).join('; ')}. Nothing was frozen. Report: ${reportFile}`);
    logRow({ verdict: 'infra', runs: summary.total, red: items.length, question: q.id });
    console.log(redSaid);
    process.exit(0);
  }

  // A failed check: one fix task, and the CI red at that commit (the push stops); the base red only with
  // push.ciRedBlocksMerge.
  const checks = items.filter((x) => x.kind === 'check').map((x) => x.run);
  const history = failureHistory(sha, items.flatMap((x) => x.failures ?? []));
  const added = edit((queue) => {
    const tasks = queue.tasks ?? (queue.tasks = []);
    const id = CW.taskId(sha);
    const open = tasks.find((t) => t.id === id);
    if (open) {
      open.remarks = [...(open.remarks ?? []), `${new Date().toISOString()} ci watch: still red at ${sha7} (report ${reportFile})`];
      return { id, existed: true };
    }
    const projects = Object.keys(queue.projects ?? {});
    const { type, klass, problem } = require('./lib/taskTypes.js').ciFixType({ cfg: CONFIG, queue });
    const task = CW.fixTask({ sha, branch: BASE, runs: checks, reportFile, project: projects.length === 1 ? projects[0] : null, type, klass, blocksMerge: BLOCKS_MERGE && BASE_SETUP.enabled, ...history });
    const errors = L.validate(task, tasks);
    if (errors.length) return { id, error: errors };
    task.status = L.statusAtAdd(task, tasks);
    task.added_at = new Date().toISOString();
    tasks.push(task);
    return { id, existed: false, said: type ? `, type ${type}, class ${klass}` : klass === 'K' ? '' : `, class ${klass}`, problem };
  });
  if (added.existed) console.log(`${added.id} already exists; a remark was added, no second task.`);
  else if (added.error?.length) console.log(`WARNING: the fix task ${added.id} could not be added: ${added.error.join('; ')}. Add one by hand.`);
  else console.log(`Fix task ${added.id} added (value 10, waiting${added.said}).`);
  if (added.problem) console.log(`WARNING: ${added.problem}`);

  // The watched commit must be on the base (the tip or an ancestor) for a CI red or a red base.
  const tip = baseTip();
  const onBase = Boolean(tip) && isAncestor(sha, tip);
  const workflows = [...new Set(checks.map((r) => r.workflowName ?? r.name).filter(Boolean))];
  if (!onBase) console.log(`NOTE: ${sha7} is not on ${BASE}; no CI red is recorded and the base is not marked red.`);
  else {
    const open = BH.ciRedOpen(readCi());
    if (!(open && open.sha === sha && open.fix_task === added.id))
      writeCi({
        sha,
        status: 'red',
        at: new Date().toISOString(),
        fix_task: added.error?.length ? null : added.id,
        report: reportFile,
        workflows,
        note: `ci watch: CI red at ${sha7}`,
      });
  }
  if (BLOCKS_MERGE && onBase && !added.error?.length) {
    if (!BASE_SETUP.enabled) console.log('NOTE: the base gate is off, so the base is not marked red; the CI red and the fix task are the record.');
    else {
      const current = readHealth().current;
      const already = current?.tip === tip && current.status === 'red' && current.fix_task === added.id;
      if (!already)
        recordVerdict({
          tip,
          ok: false,
          file: reportFile,
          fixTask: added.id,
          run: { failed: `CI: ${workflows.join(', ')}` },
          wasRed: current?.tip === tip && current.status === 'red' ? current : null,
          note: `ci watch: CI red at ${sha7}`,
        });
    }
  }
  const stops = BLOCKS_MERGE
    ? `ravenseat merge lets only it through (push.ciRedBlocksMerge)`
    : `the next push of ${BASE} stops until it is merged or CI is green again; ravenseat merge goes on`;
  console.log(`CI RED: a check failed on ${BASE} at ${sha7} (${checks.length} run(s)). Fix task ${added.id}; ${stops}. Report: ${reportFile}`);
  logRow({ verdict: 'check', runs: summary.total, red: items.length, task: added.id, failures: items.flatMap((x) => x.failures ?? []) });
  console.log(redSaid);
  process.exit(EXIT_RED);
}

/** `--scheduled`, started by the pulse (cli/pulse/collect.mjs scheduledCi): the scheduled runs into their state file. Reads only. */
async function scheduled() {
  if (!SETUP.enabled) return;
  try {
    await CW.readScheduled({ makeGh: () => makeGh({ required: false }), base: BASE, repoArgs: ghRepoArgs(), ...CW.scheduledStore(FOLDER) });
  } catch (e) {
    console.log(`CI SCHEDULED: the scheduled runs could not be read (${e?.message ?? e}); the next read tries again.`);
  }
}

if (process.argv.includes('--scheduled')) await scheduled();
else if (process.argv.includes('--watch-ci')) await watch();
else if (process.argv.includes('--ci-recheck')) {
  const r = await recheckCiRed();
  const said = {
    none: 'CI RECHECK: no CI red is open.',
    'no-gh': 'CI RECHECK: gh was not found; the CI red stays as recorded.',
    unknown: 'CI RECHECK: gh gave no answer; the CI red stays as recorded.',
    cleared: null,
    'none-runs': `CI RECHECK: no CI run found for ${String(r.sha ?? '').slice(0, 7)}; the CI red stays.`,
    pending: `CI RECHECK: CI is still running at ${String(r.sha ?? '').slice(0, 7)}; the CI red stays until it is done.`,
    red: `CI RECHECK: the newest CI run at ${String(r.sha ?? '').slice(0, 7)} is still red; the next push stops.`,
    cancelled: `CI RECHECK: the newest CI run at ${String(r.sha ?? '').slice(0, 7)} was cancelled; the CI red stays until a green run.`,
  }[r.state];
  if (said) console.log(said);
  process.exit(0);
}

#!/usr/bin/env node
// =============================================================
// push-check.mjs: what goes into the next `git push <remote> <baseBranch>`? See docs/orchestration.md.
//
// Classifies <remote>/<baseBranch>..<baseBranch> (the first-parent line) as queue (merge of <branchPrefix><id>),
// orchestrator (the trailer "Queue: orchestrator") or external (other sessions, the owner, hotfixes). A push must never include
// anything the owner does not know about: the orchestrator runs this BEFORE every batch push and asks the owner on exit 2.
// The base branch and remote come from queue.config.json (config().baseBranch, config().remote).
//
// It also prints the batch status (lib/pushBatch.js, config().push): merged tasks and commits not pushed, the oldest
// unpushed work, the base health of the tip (base-health.json, the base gate), the full gate on the tip (the gate
// evidence store, lib/gateEvidence.js: a green, clean `ravenseat gates --full` run in the main checkout on exactly that commit,
// or DP-1's delta proof, pushProof: full green on an ancestor, only tests and docs since, `ravenseat gates --delta` green on the tip,
// or DP-5's CI proof with push.ciProof on: every workflow in push.ciProofWorkflows already finished green on exactly the tip,
// read with one `gh run list`, never waited for; QUEUE_CI_GH replaces gh in the tests, as for --watch-ci)
// and a verdict line: READY, NOT YET (n of minTasks), BLOCKED (base red, a red run known on the
// tip or on a commit before it, a check record that cannot be read, external commits, or the remote is ahead; with
// push.prepush set and required also a missing full gate while gates.full is set up), LARGE (over warnTasks: the state only)
// or NOTHING. In push mode "threshold" the orchestrator may push on READY or LARGE by itself, never on BLOCKED; in mode
// "owner" (the default) only on the owner's word. The verdict does not change the exit code.
// Under the batch line: the merged tasks by feature and what is still open there (FLOW-SHOW-1; JSON: batch.groups).
//
// Read only: it never pushes, does not fetch and does not rewrite history (--watch-ci, the CI watch, is the exception
// that writes: the fix task or the owner question, the CI verdict and the base health). JAM-2: an open CI red
// (ci-health.json) is rechecked first with one gh read, and cleared (a write) when the newest run of each workflow is
// green; while it stays open the verdict is BLOCKED with the CI line. --ci-recheck does only that recheck (the pulse).
// PUSH-PROOF-CMD-1: when the next step is the CI proof push, one `git ls-remote --heads` (read-only) finds the next free
// batch/<day>-<n>, and the Next line holds the one ready command and the --watch-ci follow-up. It is printed, never
// run: --push (or any such flag) is refused. PUSH-WORD-ONLY-1: in push mode owner, every push command and push step
// (the proof push, the cut point, the first push, the NOT YET override) is printed only after the owner's "push".
// PUSH-HOLD-FLOW-1: a "Secret scan:" line after the verdict (JSON: secret_scan) runs the push guard's own scan on what
// a push of the tip sends and names every finding (file, line, rule, commit, never the value).
// ADV-TRIGGERS-2: with push in adversarialReview.starts (off by default), the external review of those commits starts
// after the report, and push-check waits for it for at most 30 minutes (reviewPush). It changes no verdict and no exit code.
//
// Use: node scripts/orchestrator/push-check.mjs [--feature <name>] [--from <remote>/<baseBranch>] [--to <baseBranch>] [--json]
//      node scripts/orchestrator/push-check.mjs --watch-ci <sha> [--interval <sec>] [--timeout <min>]
//      node scripts/orchestrator/push-check.mjs --help   (prints the usage and runs nothing)
// --watch-ci is the optional CI watch after a batch push (config().push.ciWatch, off by default; cli/ciWatch.mjs):
// started in the background, it exits 0 green or infrastructure (an owner question), 9 on a failed check (the fix task
// CI-<sha7>, the base red), 10 on timeout. When it is on, the verdict below names the command to start.
// In push mode "owner" commits outside the queue are one neutral line and exit 0: nothing goes out before the owner's word.
// Exit: 0 = no external commits (or nothing to push); in mode threshold 2 = external commits (the list, and a safe cut point when one
// exists), or the git hooks and config differ from the accepted baseline (lib/gitSurfaceBaseline.js: said first, before
// any other git command, because `git status` below can start a planted core.fsmonitor); 1 = error (e.g. unknown ref).
// QUEUE_GIT overrides the repo (smoke test against a temporary repo), as in queue.mjs.
// =============================================================

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
// FR-195: the usage, before the config, git, GitHub or any state file is read.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    [
      'ravenseat push-check: what the next push of the base branch sends, and whether it is ready. It never pushes.',
      '',
      'Usage: ravenseat push-check [--feature <name>] [--from <remote>/<branch>] [--to <branch>] [--json]',
      '       ravenseat push-check --watch-ci <sha> [--interval <sec>] [--timeout <min>]',
      '       ravenseat push-check --ci-recheck',
      '',
      '  --feature      also say if this feature is done, what is open in it and what else the push sends (never the verdict)',
      '  --from, --to   the range to check (default: the remote base branch to the local one)',
      '  --json         the same facts as JSON',
      '  --watch-ci     watch CI on a pushed commit: exit 0 green or an owner question, 9 a failed check, 10 timeout',
      '  --ci-recheck   only recheck an open CI red',
      '',
      'With push in adversarialReview.starts, the text form also starts an external review of these commits and waits for',
      'it, at most 30 minutes, after the report is printed. What it finds stops nothing.',
      '',
      'Exit: 0 checked, 1 error, 2 the owner decides first (commits not from the queue in mode threshold, changed git hooks',
      'or config, or a pre-push stop).',
    ].join('\n'),
  );
  process.exit(0);
}
const L = require('./lib/queueLogic.js');
const G = require('./lib/queueGit.js');
const { config, dataFolder } = require('./lib/queueConfig.js');
const PB = require('./lib/pushBatch.js');
const BH = require('./lib/baseHealth.js');
const GE = require('./lib/gateEvidence.js');
// queue.config.json exists but does not parse: stop (H3); the default base branch and remote may be the wrong ones.
require('./lib/queueConfig.js').stopIfConfigUnreadable();
const CW = require('./lib/ciWatch.js');

if (process.argv.includes('--watch-ci') || process.argv.includes('--ci-recheck')) {
  // The CI watch is its own flow (it writes the queue); the read-only push check below does not run. So is the
  // recheck of an open CI red (JAM-2; the pulse starts it while one is open).
  // Both end with process.exit; the line after it only guards a module that returns.
  await import('./cli/ciWatch.mjs');
  process.exit(process.exitCode ?? 0);
}
// PUSH-PROOF-CMD-1: push-check prints the proof push command and never runs it. A push is the owner's word, said to the
// main session; a flag here that pushed (or a "push word on record" it read) could be set by any agent. So a request to
// push through push-check is refused, whoever asks.
if (PB.asksToPush(process.argv.slice(2))) {
  console.error(
    'push-check: refused: push-check never pushes. It prints the one push command; the main session runs it only on ' +
      "the owner's word, and the push guard checks it then. An agent never pushes.",
  );
  process.exit(1);
}

const K = config();
const CI = CW.ciWatchSetup(K);
// Main tree (config().root): baseBranch and the uncommitted files that matter are there (also when the script runs from
// a worktree).
const git = G.makeGit(process.env.QUEUE_GIT ?? K.root);
const a = process.argv.slice(2);
const val = (name) => {
  const i = a.indexOf(name);
  return i >= 0 ? a[i + 1] : undefined;
};
const FROM = val('--from') ?? `${K.remote}/${K.baseBranch}`;
const TO = val('--to') ?? K.baseBranch;
const AS_JSON = a.includes('--json');

// What runs at the next git command, against what was accepted. The push itself would run a planted pre-push hook. No
// baseline yet means nothing to compare (ravenseat fill, start, resume, receive and merge record it). Not read-only: a
// known default (lib/gitSurfaceBaseline.js KNOWN_DEFAULTS, FR-13) is taken into an existing baseline here, with an INFO line.
const GB = require('./lib/gitSurfaceBaseline.js');
const surfaceDrift = GB.stopDetail(dataFolder(), process.env.QUEUE_GIT ?? K.root, { ravenseat: require('./lib/projectRoot.js').cliCommand() });
if (surfaceDrift) {
  const message = GB.driftMessage({ ...surfaceDrift, ravenseat: require('./lib/projectRoot.js').cliCommand() });
  console.log(AS_JSON ? JSON.stringify({ surface_drift: surfaceDrift.reason, message }, null, 2) : message);
  process.exit(2);
}

// FLOW-SHIP-1: --feature <name> adds the answer for one feature above the report (lib/shipState.js). It is read here, so a
// wrong name stops before anything is checked; the verdict and the exit code never read it.
const SS = require('./lib/shipState.js');
const FEATURE = a.includes('--feature') ? askedFeature(val('--feature')) : null;

/** The asked name and the queue's tasks (null when the queue cannot be read), or a stop with the names that exist. */
function askedFeature(name) {
  const stop = (why) => {
    console.error(`push-check: ${why} Nothing was checked.`);
    process.exit(1);
  };
  if (!name?.trim() || name.startsWith('--')) stop('--feature needs a name, for example --feature login.');
  let tasks = null;
  try {
    const queue = require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(dataFolder(), 'queue.json'), 'utf8'));
    if (Array.isArray(queue?.tasks)) tasks = require('./lib/queueArchive.js').withArchive(queue, dataFolder()).tasks;
  } catch {
    tasks = null; // said in the feature's own line; the push is checked as without --feature
  }
  if (tasks && !SS.featureShip({ name, tasks }))
    stop(`no task has the feature "${name}". The features: ${SS.featureNames(tasks).join(', ') || 'none yet'}.`);
  return { name, tasks };
}

/** The answer (featureShip) for what this push sends, and its lines. `sends` null: there is no remote base yet. */
function featureAnswer(sends) {
  const ship = FEATURE.tasks && SS.featureShip({ name: FEATURE.name, tasks: FEATURE.tasks, ...sends });
  return {
    json: ship ?? { name: FEATURE.name, error: 'the queue could not be read' },
    lines: ship ? SS.featureLines(ship, TO) : [`Feature ${FEATURE.name}: not known, the queue could not be read.`],
  };
}

// JAM-2: an open CI red (lib/baseHealth.js CI_FILE) is rechecked once here, newest run per workflow (one gh read, no
// write to GitHub): green clears it. Only imported while one is open, so a normal push-check never asks GitHub for it.
if (BH.ciRedOpenIn(dataFolder())) {
  try {
    const { recheckCiRed } = await import('./cli/ciWatch.mjs');
    await recheckCiRed();
  } catch {
    // error-ignored: the CI red stays as recorded, and the verdict below says so
  }
}

const sha = (ref) =>
  String(git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]) ?? '').trim() || null;

const fromSha = sha(FROM);
const toSha = sha(TO);
// PUSH-WORD-ONLY-1 (owner 17.12, "Only push on push. Dont recommend push."): a push command or a push step is printed
// only after the owner's "push" (lib/pushBatch.js ownerSaidPush: the main session's newest transcript, the reading the
// push guard uses; mode threshold always). Without it the output is the state only. Display only: the guard checks the
// word again at the push.
let pushWordValue = null;
const pushWord = () =>
  (pushWordValue ??= PB.ownerSaidPush({
    cfg: K,
    dir: require('./lib/clients/claude/transcript.js').transcriptsDir(K.root),
    folder: dataFolder(),
    timeLog: require('./lib/queueConfig.js').timeLog(),
  }));
// Before the first push there is no remote branch to compare with, and that is normal, not a failure.
if (!fromSha && toSha && val('--from') == null) {
  const hasRemote = String(git(['remote']) ?? '').split(/\r?\n/).includes(K.remote);
  const next = !pushWord()
    ? `${hasRemote ? '' : `Next: add the remote (git remote add ${K.remote} <url>). `}The first push is the owner's word.`
    : hasRemote
    ? `Next: git push -u ${K.remote} ${K.baseBranch} (when the owner says push). The check has something to compare with after that.`
    : `Next: add the remote (git remote add ${K.remote} <url>), then git push -u ${K.remote} ${K.baseBranch} when the owner says push.`;
  const message = `push-check: nothing to compare with yet: ${FROM} does not exist, which is normal before the first push. ${next}`;
  const asked = FEATURE && featureAnswer(null);
  console.log(AS_JSON ? JSON.stringify({ first_push: true, message, ...(asked ? { feature: asked.json } : {}) }, null, 2) : [...(asked?.lines ?? []), message].join('\n'));
  process.exit(0);
}
if (!fromSha || !toSha) {
  console.error(
    `push-check: could not find ${!fromSha ? FROM : TO} (git rev-parse). Nothing was checked.`,
  );
  process.exit(1);
}

// Oldest first, as pushPlan wants them.
const raw = G.readFirstParents(git, { from: FROM, to: TO });
if (raw == null) {
  console.error(`push-check: could not read ${FROM}..${TO}.`);
  process.exit(1);
}
const commits = G.classify(git, raw, { from: FROM }).reverse();
const plan = L.pushPlan(commits);
const uncommitted = G.readUncommitted(git) ?? [];
const theTrack = uncommitted.filter((u) => !u.untracked);
const untracked = uncommitted.filter((u) => u.untracked);
// Commits not on the first-parent line but brought in by a merge (the queue branches' commits and what an external merge
// brings in), counted to show the whole scope.
// null: git could not count (said below, never shown as 0).
const total = G.countCommits(git, `${FROM}..${TO}`);
// If the remote branch has commits not in the local one (local ref after fetch), the push is rejected: say so. null: git
// could not count them, and the verdict is BLOCKED, as in the push guard (hook-push-guard.mjs tipState).
const back = G.countCommits(git, `${TO}..${FROM}`);

// The batch: merged tasks on the first-parent line (the queue merge commits), the commit count and the oldest work.
const SETUP = PB.pushSetup(K);
const batch = PB.summarize(
  raw.map((c) => ({ sha: c.sha, parents: c.parents, subject: c.subject, body: c.message, time: Date.parse(c.date) })),
  { prefix: K.branchPrefix, commits: total },
);
// The base health of the tip, as the base gate recorded it ('unknown' when the gate is off or has not checked this tip).
const health = BH.verdict(BH.readState(path.join(dataFolder(), 'base-health.json')), toSha);
// The full gate on exactly the tip, from the trusted gate evidence (lib/gateEvidence.js: the orchestrator's own runs,
// never a track's rows in the time log). 'off' when gates.full has no commands. DP-1: or the delta proof (pushProof:
// a green full run on an ancestor, only tests and docs since by git's own diff, and a green delta run on the tip).
// DP-5: or a green CI run on exactly the tip (push.ciProof, off by default): one gh call, never a wait.
const PROOF = GE.pushProof({ folder: dataFolder(), sha: toSha, cfg: K, git, gh: await ciGh() });
const fullGate = PROOF.verdict;
// GATE-COUNT-2 (W1): count a push-check verdict that leaned on CI proof as a gateLayer row (layer ciProof).
if (PROOF.proof === 'ci') require('./lib/timeLogRows.js').logLayer(require('./lib/queueConfig.js').timeLog(), { layer: 'ciProof', source: 'push-check', sha: PROOF.docsOnly ? PROOF.base : toSha, reason: String(PROOF.text ?? '') });
let mergeHolds = [];
let queueRead = null;
try {
  queueRead = require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(dataFolder(), 'queue.json'), 'utf8'));
  mergeHolds = PB.openMergeHolds(queueRead);
} catch {
  mergeHolds = []; // no queue: nothing held
}
// FLOW-SHOW-1: which tasks the push holds, by feature, and what is still open there. Information only: the verdict and
// the exit code never read it. null without a readable queue: no list, everything else as before.
let groups = null;
try {
  if (Array.isArray(queueRead?.tasks)) groups = PB.groupMerged(batch.tasks, require('./lib/queueArchive.js').withArchive(queueRead, dataFolder()).tasks);
} catch {
  groups = null; // error-ignored: a list for the reader, never a reason to stop the check
}
// CIPROOF-PREPUSH-1: the same PROOF the push guard passes, so a green full or CI proof covers the pre-push run and a
// missing one is the only next step (never two proofs of one tip).
// PPM-2 r1: JAM-2's CI red and the pre-push run come from cli/autoPush.mjs pushCheckBlocks, the list the per-merge
// background push also reads (localStops), so the two can never drift.
const AUTO_PUSH = await import('./cli/autoPush.mjs');
const PREPUSH = require('./lib/prepushEvidence.js').check({ cfg: K, folder: dataFolder(), sha: toSha, proof: PROOF });
const STOPS = AUTO_PUSH.pushCheckBlocks({ cfg: K, folder: dataFolder(), sha: toSha, proof: PROOF, prepush: PREPUSH });
const ciBlock = STOPS.ciBlock;
// PPM-2: the background push of push mode per-merge (push-async.json, statusLineOf: a wait on this verdict says
// "push per merge waits: <why>"): one line, display only; the board's Push: line reads this verdict.
const AUTO_PUSH_STATE = AUTO_PUSH.readStatus(dataFolder());
const AUTO_PUSH_LINE = AUTO_PUSH.statusLineOf(AUTO_PUSH_STATE);
// In mode per-merge only the commits no gated merge on top takes along hold the push, as for the background push itself.
const OWN_AHEAD = SETUP.mode === 'per-merge' ? AUTO_PUSH.externalAhead({ root: K.root, folder: dataFolder(), cfg: K, from: FROM, to: TO, git }) : null;
// Whose the commits are changes the words only: the verdict and the exit code count plan.externalOnes.
const OWN = require('./lib/autoPush.js').heldCommits({ git, commits: [...commits].reverse(), held: plan.externalOnes.length, from: fromSha, to: toSha });
const OUTSIDE = OWN_AHEAD ?? { held: plan.externalOnes.length, own: OWN };
const blocked = [
  ...PB.blockedTexts({ external: OUTSIDE.held, externalWhy: OUTSIDE.why, own: OUTSIDE.own, behind: back, from: FROM, to: TO, mode: SETUP.mode, mergeHolds }),
  ...(back === null ? [G.behindUncounted(FROM, TO)] : []),
  // JAM-2: a red CI stops the push (not the merges) until its fix task is merged or a newer run is green. PUSH-RED-1: so
  // does every other known red run, in every mode.
  ...STOPS.texts,
];
// dp1 r1 #9: when only the delta run is missing, BLOCKED names `gates --delta` (PROOF.deltaBase).
// rf1: a red full run's failing test files go into the hint, with the narrow next step.
const CI_PROOF = PB.ciProofOn(K);
const verdict = PB.batchVerdict({ batch, setup: SETUP, health, fullGate, blocked, deltaBase: PROOF.deltaBase ?? null, failing: PROOF.failing ?? null, ciProof: CI_PROOF, docsBase: PROOF.docsOnly ? PROOF.base : null });
// FEEDBACK #68: the one next step (always on since SETTINGS-CUT-B): the gate command when only it is missing, or that the
// owner's word overrides the batch size. It never runs a gate and never pushes.
// PUSH-PROOF-CMD-1: when the next step is the CI proof push, the next free batch/<day>-<n> on the remote (one read-only
// `git ls-remote --heads`, only then); an unreadable remote gives the placeholder, never a guessed name.
const NOW = Date.now();
// cicd-RV47: the same rule as proofStep's (lib/pushBatch.js ciProofDue), so the remote is read exactly when the step needs it.
// PUSH-WORD-ONLY-1: the proof push command only after the owner's word. FR-195: before it, the verdict names the next free
// batch/ branch as a fact (BRANCH_LINE), with no command and no step.
// A missing full gate that blocks nothing needs no proof (missingGateIsFine), whatever else blocks.
const PROOF_NEXT = verdict.verdict === 'BLOCKED' && !PB.missingGateIsFine(SETUP, fullGate) && PB.ciProofDue({ fullGate, deltaBase: PROOF.deltaBase ?? null, ciProof: CI_PROOF });
const PROOF_DUE = PROOF_NEXT && pushWord();
const BATCH_NAME = PROOF_NEXT ? PB.nextBatchName({ heads: PB.parseRemoteHeads(remoteHeads()), day: new Date(NOW).toISOString().slice(0, 10) }) : null;
const NEXT = PB.nextStep({ verdict, batch, setup: SETUP, health, fullGate, blocked, deltaBase: PROOF.deltaBase ?? null, ciProof: CI_PROOF, remote: K.remote || 'origin', base: K.baseBranch || 'main', now: NOW, tip: toSha, batchName: BATCH_NAME, pushWord: pushWord() });
const BRANCH_LINE = !PROOF_NEXT || PROOF_DUE
  ? null
  : BATCH_NAME
    ? `CI proof branch: the next free name is ${BATCH_NAME} (for information; only the owner's word starts a push).`
    : `CI proof branch: batch/<day>-<n>; the remote could not be read, so the next free <n> is not known (for information; only the owner's word starts a push).`;
// CI-PROOF-CADENCE-1: many unpushed commits with no full run or CI proof give one note (lib/pushCheck.js), display only.
const PROOF_NOTE = require('./lib/pushCheck.js').proofNote({
  git, folder: dataFolder(), cfg: K, from: FROM, to: TO, verdict: fullGate,
  readLog: (from) => require('./lib/timeLogArchive.js').readText(require('./lib/queueConfig.js').timeLog(), { from }),
  cli: require('./lib/projectRoot.js').cliCommand(),
});
const PROOF_PUSH = PROOF_DUE ? PB.proofPush({ now: NOW, remote: K.remote || 'origin', base: K.baseBranch || 'main', tip: toSha, batchName: BATCH_NAME }) : null;
// PUSH-HOLD-FLOW-1 (FR-198): the push guard's own secret scan on what a push of the tip sends, with every finding in the
// verdict (lib/pushBatch.js secretScanReport: file, line, rule, never the value), so a false alarm is seen before the push.
const SECRET = plan.total && K.secretScan?.enabled !== false ? secretScanNow() : { line: null, json: null };

/** The scan (lib/secretScan.js scanPush, as hook-push-guard.mjs runs it) as push-check shows it; a scan that throws is unfinished. */
function secretScanNow() {
  const scan = () => require('./lib/secretScan.js').scanPush({ cwd: process.env.QUEUE_GIT ?? K.root, remote: K.remote, branch: K.baseBranch, source: toSha, setup: K.secretScan });
  return PB.secretScanOf(scan, toSha, { range: `${K.remote}/${K.baseBranch}..${String(toSha).slice(0, 8)}` });
}

/**
 * PUSH-PROOF-CMD-1: `git ls-remote --heads <remote> refs/heads/batch/*` (read-only: no fetch, no ref written), or null
 * when it fails or takes over 15 s. Never a prompt: GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never (a stored login
 * still works). QUEUE_REMOTE_HEADS (tests) names a file with that output instead; a missing file reads as unreadable.
 */
function remoteHeads() {
  if (process.env.QUEUE_REMOTE_HEADS) {
    try {
      return fs.readFileSync(process.env.QUEUE_REMOTE_HEADS, 'utf8');
    } catch {
      return null; // error-ignored: no stand-in output is an unreadable remote (the placeholder name)
    }
  }
  // A remote name git could read as an option (`--upload-pack=x`) is never passed, and a failed call is null: the
  // placeholder instead (lib/pushBatch.js readRemoteHeads, unit tested with a failing exec).
  return PB.readRemoteHeads(K.remote || 'origin', { exec: execFileSync, cwd: process.env.QUEUE_GIT ?? K.root });
}
// No CI config or no gates (lib/controls.js): said here too, since the orchestrator reads this before a push.
const missingControls = require('./lib/controls.js').missing(K, K.root);
// Dismissed for this project (`ravenseat controls dismiss`) while nothing new is missing: the fact stays as a quiet line.
const controlsDismissed = require('./lib/controls.js').covers(require('./lib/controls.js').readDismissal(dataFolder()), missingControls);

/**
 * DP-5: the gh runner for the CI proof, only while push.ciProof is on (else null: GitHub is never asked). The real gh
 * through cli/ghRun.mjs (20 s limit), or the QUEUE_CI_GH test module, as for the CI watch and gates.mjs.
 */
async function ciGh() {
  if (!CW.ciProofSetup(K).enabled) return null;
  if (process.env.QUEUE_CI_GH) {
    const { pathToFileURL } = await import('node:url');
    const mod = await import(pathToFileURL(path.resolve(process.env.QUEUE_CI_GH)).href);
    return (args) => mod.default(args);
  }
  const { ghSpawn } = await import('./cli/ghRun.mjs');
  return (args) => ghSpawn(args, { cwd: K.root });
}

const summary = (s) => String(s).slice(0, 8);
const fileText = (files, max = 6) =>
  files.length
    ? `${files.slice(0, max).join(', ')}${files.length > max ? ` (+${files.length - max})` : ''}`
    : '(no files)';

const ASKED = FEATURE && featureAnswer({ merged: batch.tasks, outside: plan.externalOnes.length, orchestrator: plan.orchestrator });

if (AS_JSON) {
  console.log(
    JSON.stringify(
      {
        ...(ASKED ? { feature: ASKED.json } : {}),
        from: FROM,
        from_sha: fromSha,
        to: TO,
        to_sha: toSha,
        commits_total: total,
        back_origin: back,
        first_parent: plan.total,
        queue: plan.queue,
        orchestrator: plan.orchestrator,
        externalOnes: plan.externalOnes.map((c) => ({
          sha: c.sha,
          subject: c.subject,
          date: c.date,
          files: c.files,
          side: c.side.map((s) => ({ sha: s.sha, subject: s.subject, source: s.source })),
        })),
        cutPoint: plan.cutPoint,
        merged: plan.merged,
        uncommitted: theTrack.map((u) => `${u.xy} ${u.path}`),
        untracked: untracked.length,
        batch: {
          mode: SETUP.mode,
          minTasks: SETUP.minTasks,
          warnTasks: SETUP.warnTasks,
          tasks: batch.tasks,
          task_count: batch.taskCount,
          ...(groups ? { groups } : {}),
          commits: total,
          oldest_at: batch.oldestAt,
          base_health: health,
          full_gate: fullGate,
          full_gate_proof: PROOF.proof,
          ...(PROOF.flaky?.length ? { full_gate_flaky: PROOF.flaky } : {}),
          ...(PROOF.failing?.length ? { full_gate_failing: PROOF.failing } : {}),
          ...(PROOF.proof === 'delta' ? { delta_base: PROOF.base, delta_tests: PROOF.tests, proof_text: PROOF.text } : {}),
          ...(PROOF.why ? { delta_not_proven: PROOF.why } : {}),
          ...(PROOF.deltaBase ? { delta_ready_base: PROOF.deltaBase } : {}),
          // RP-1: the repair proof (a red full run fixed by a tests/docs-only change), done or only its delta run missing.
          ...(PROOF.repaired ? { repaired: { base: PROOF.repaired.base, files: PROOF.repaired.files } } : {}),
          ...(PROOF.repairable ? { repairable: PROOF.repairable } : {}),
          ...(PROOF.proof === 'ci' ? { proof_text: PROOF.text, ci_runs: PROOF.checks, ...(PROOF.docsOnly ? { docs_since: PROOF.base } : {}) } : {}),
          ...(PROOF.ciWhy ? { ci_not_proven: PROOF.ciWhy } : {}),
          ...(ciBlock ? { ci_red: { sha: ciBlock.sha, fix_task: ciBlock.fixTask, text: ciBlock.text } } : {}),
          verdict: verdict.verdict,
          reason: verdict.reason,
          ...(NEXT ? { next_step: NEXT } : {}),
          ...(PROOF_NOTE ? { proof_note: PROOF_NOTE } : {}),
          // PPM-2: the background push's state (push mode per-merge), with its one line.
          ...(AUTO_PUSH_LINE ? { auto_push: { status: AUTO_PUSH_STATE.status ?? null, sha: AUTO_PUSH_STATE.sha ?? null, at: AUTO_PUSH_STATE.at ?? null, attempts: AUTO_PUSH_STATE.attempts ?? 0, reason: AUTO_PUSH_STATE.reason ?? null, error: AUTO_PUSH_STATE.error ?? null, line: AUTO_PUSH_LINE } } : {}),
          // PUSH-PROOF-CMD-1: the CI proof push as data (never run here); free false = the remote was not read.
          ...(PROOF_PUSH ? { proof_push: PROOF_PUSH } : {}),
          // FR-195: the next free batch/ name before the owner's word (null = the remote was not read).
          ...(BRANCH_LINE ? { proof_branch: BATCH_NAME } : {}),
        },
        ...(SECRET.json ? { secret_scan: SECRET.json } : {}),
        controls_missing: missingControls,
        controls_dismissed: controlsDismissed,
        ci_watch: CI.enabled ? { mode: CI.mode, command: `ravenseat push-check --watch-ci ${toSha}` } : null,
      },
      null,
      2,
    ),
  );
} else {
  console.log(textReport().join('\n'));
}
// exitCode (not process.exit), so the output in a pipe is always written in full.
process.exitCode = (OUTSIDE.held && SETUP.mode !== 'owner') || PREPUSH.blocked ? 2 : 0;
// Last, so the report above is out before the wait. Not with --json, which programs read.
if (plan.total && !AS_JSON && require('./lib/advReview.js').startOn(K, 'push')) await reviewPush();

/**
 * ADV-TRIGGERS-2 (adversarialReview.starts has push): starts the external review of what the push sends and waits for it,
 * for at most 30 minutes (lib/advReview.js pushReview). It prints its lines and changes no verdict and no exit code.
 */
async function reviewPush() {
  try {
    // The commits only the local branch has: from where the two split, also when the remote is ahead.
    const from = back === 0 ? fromSha : String(git(['merge-base', fromSha, toSha]) ?? '').trim();
    if (!from) return console.log('XREVIEW commits to push: git could not say where they begin, so no review was started.');
    const { advReviewBegin, advReviewStep } = await import('./cli/advReview.mjs');
    await require('./lib/advReview.js').pushReview(
      { folder: dataFolder(), now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), begin: advReviewBegin, step: advReviewStep, say: (l) => console.log(l) },
      { from, to: toSha },
    );
  } catch (e) {
    console.log(`XREVIEW commits to push: the review could not be started (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}).`);
  }
}

function textReport() {
  const out = ASKED ? [...ASKED.lines, ''] : [];
  const { commitWords, ownCommitLines } = require('./lib/logic/external.js');
  const own = OWN;
  const words = commitWords(own);
  if (PREPUSH.text) out.push(PREPUSH.text);
  out.push(
    `Push-check ${FROM} (${summary(fromSha)})..${TO} (${summary(toSha)}): ${plan.total} commit(s) on the first-parent line ` +
      `(${total === null ? 'could not count the total' : `${total} in total`}): ${plan.queue} from the queue, ${plan.orchestrator} from the orchestrator, ${words.count}.`,
  );
  if (back === null) out.push(`NB: ${G.behindUncounted(FROM, TO)}.`);
  if (back)
    out.push(
      `NB: ${FROM} has ${back} commit(s) not in ${TO}; the push will be rejected until they are merged in (do not rewrite).` +
        // GIT-SYNC-1: the command that does it (only for the default range: sync brings in <remote>/<baseBranch>).
        (FROM === `${K.remote}/${K.baseBranch}` && TO === K.baseBranch
          ? ` ${require('./lib/projectRoot.js').cliCommand()} sync fetches and brings them in under the merge lock, or stops with the conflicting paths.`
          : ''),
    );
  if (!plan.total) out.push('Nothing to push.');
  else if (!plan.externalOnes.length)
    out.push(
      SETUP.mode === 'threshold'
        ? 'Everything belongs to the queue and the orchestrator. Push mode threshold: push when the verdict below is READY or LARGE, never BLOCKED.'
        : 'Everything belongs to the queue and the orchestrator. Push only when the owner has said "push". A plain yes to the one question that names this push counts too.',
    );
  else if (SETUP.mode === 'owner') {
    out.push(...ownCommitLines(own, { one: 'goes along with the next push', more: 'go along with the next push' }));
    if (plan.cutPoint && pushWord()) out.push(`To leave them out: git push ${K.remote} ${plan.cutPoint}:${K.baseBranch}`);
    out.push('Push only when the owner has said "push". A plain yes to the one question that names this push counts too.');
  } else if (SETUP.mode === 'per-merge') {
    // One held commit holds the whole push, so then they all wait.
    out.push(...ownCommitLines(own, OUTSIDE.held ? { one: 'waits before it is pushed', more: 'wait before they are pushed' } : { one: 'goes along with this push', more: 'go along with this push' }));
    out.push(OUTSIDE.held ? `${OUTSIDE.held} of them hold the push, the verdict below says what for.` : 'A later merge passed its gate with them in, so they go out with it.');
  } else {
    out.push('');
    out.push(`${words.who} ${own.length === 1 ? 'is in this push and waits for your answer:' : 'are in this push and wait for your answer, oldest first:'}`);
    for (const c of own) {
      out.push(`  ${summary(c.sha)}  ${c.date.slice(0, 16).replace('T', ' ')}  ${c.subject}${own.length > 1 ? words.tag(c) : ''}`);
      out.push(`            files: ${fileText(c.files)}`);
      const side = c.side.filter((s) => s.source === 'external');
      if (side.length)
        out.push(
          `            merge that brings in ${side.length} commit(s): ${side
            .slice(0, 3)
            .map((s) => `${summary(s.sha)} "${s.subject.slice(0, 50)}"`)
            .join(', ')}${side.length > 3 ? ' …' : ''}`,
        );
    }
    out.push('');
    if (plan.cutPoint) {
      out.push(`safe cut point: ${summary(plan.cutPoint)} (${plan.cutPoint})`);
      out.push(
        `  After the cut point come ${words.they}. The queue's part (${plan.ownForCut} commit(s) on the first-parent line) can ` +
          `be pushed alone with: git push ${K.remote} ${plan.cutPoint}:${K.baseBranch}`,
      );
    } else if (plan.merged) {
      out.push(
        `No safe cut point: ${words.they} lie between the queue commits, and cannot be held back without rewriting.`,
      );
      out.push('  History is never rewritten. The choices are to include everything or to wait.');
    } else {
      out.push(
        `No safe cut point: only ${words.they} are not pushed (the queue has nothing to push alone).`,
      );
    }
    out.push('');
    out.push(
      'Before pushing, ask the owner one numbered question in chat: "Include everything" / "Push only the queue part" (only with a cut point) / "Wait".',
    );
  }
  out.push('');
  out.push(...batchLines());
  if (theTrack.length || untracked.length) {
    out.push('');
    out.push(
      `Info: uncommitted in ${TO === K.baseBranch ? 'mainTree' : 'repo'} (not pushed): ${theTrack.length} changed, ${untracked.length} untracked.`,
    );
    for (const u of theTrack.slice(0, 10)) out.push(`  ${u.xy} ${u.path}`);
    if (theTrack.length > 10) out.push(`  … and ${theTrack.length - 10} more`);
  }
  return out;
}

/** The batch status and the verdict line (lib/pushBatch.js). */
function batchLines() {
  const healthText = { green: 'GREEN', red: 'RED', unknown: 'not checked at this tip' }[health];
  const gateText = { green: 'GREEN', red: 'RED', missing: 'not run on this tip', off: 'not set up' }[fullGate];
  // DP-1: a delta proof says what was proven, never just GREEN. DP-5: so does a CI proof.
  const gatePart =
    PROOF.proof === 'delta' ? `full gate by delta proof: ${PROOF.text}`
    : PROOF.proof === 'ci' ? `full gate by CI proof: ${PROOF.text}`
    : `full gate ${gateText} at ${summary(toSha)}`;
  const limits = `mode ${SETUP.mode}, minTasks ${SETUP.minTasks}, large at ${SETUP.warnTasks}`;
  return [
    `Batch: ${batch.taskCount} merged task(s) / ${total === null ? 'could not count the commits' : `${total} commit(s)`} unpushed` +
      (batch.oldestAt ? `, oldest ${PB.ageText(batch.oldestAt)} old` : '') +
      `; base ${healthText}, ${gatePart} (${limits}).`,
    ...PB.groupLines(groups),
    // rf1: a full run that was green only after a rerun of its red test files says so, naming them (that run filed a
    // finding per file): accepted, never hidden. SEC-M2: a red full run (or a delta proof's red base) whose rerun found
    // some files flaky names them as well.
    ...(PROOF.flaky?.length
      ? [
          PROOF.verdict === 'green' && PROOF.proof === 'full'
            ? `FLAKY: the full gate at ${toSha.slice(0, 7)} was green only after a rerun of ${PROOF.flaky.length} red test file(s) on the same commit: ` +
              `${require('./lib/trackFlaky.js').filesText(PROOF.flaky)}. Counted as green; make them deterministic.`
            : `FLAKY: ${PROOF.flaky.length} test file(s) of the full gate at ${String(PROOF.base ?? toSha).slice(0, 7)} were red, then green on a rerun of only the red files: ` +
              `${require('./lib/trackFlaky.js').filesText(PROOF.flaky)}. Make them deterministic.`,
        ]
      : []),
    // RP-1 (FR-52): a red full run repaired by a tests/docs-only change is named as such; before its delta run, the
    // line says that run is all it takes (BLOCKED's Next line names `gates --delta`, deltaBase).
    ...(PROOF.repaired?.line ? [`Repair: ${PROOF.repaired.line}.`] : []),
    ...(PROOF.repairable?.files?.length ? [`Repair: ${GE.repairableText(PROOF.repairable)}.`] : []),
    // A delta run that exists but does not count says why (no line when there simply is none).
    ...(PROOF.why && !/^no (delta run|quick gates)/.test(PROOF.why) ? [`Delta proof: not counted (${PROOF.why}).`] : []),
    // DP-5: the CI proof reads runs that already finished and never waits, so it fits a commit CI already ran on a
    // pushed branch (a PR branch); on a fresh local commit it says so here.
    // PUSH-DOCS-1: only docs since a commit CI proved is in the batch line, with that commit.
    ...(PROOF.docsOnly
      ? []
      : PROOF.proof === 'ci'
      ? [`CI proof: CI already finished green on ${summary(toSha)} (push.ciProof); push-check never waits for CI.`]
      : PROOF.ciWhy
        ? [`CI proof: not counted (${PROOF.ciWhy}). It only counts runs that already finished on exactly ${summary(toSha)}, such as on a pushed PR branch; push-check never waits for CI.`]
        : []),
    // JAM-2: the CI red stops the push, never the merges (push.ciRedBlocksMerge false, the default).
    ...(ciBlock ? [`CI RED: ${ciBlock.text}. Merges go on; only the push waits.`] : []),
    `Verdict: ${PB.verdictWord(verdict.verdict)} (${verdict.reason}).`,
    ...(SECRET.line ? [SECRET.line] : []),
    ...(AUTO_PUSH_LINE ? [`${AUTO_PUSH_LINE}${AUTO_PUSH_STATE?.error && AUTO_PUSH_STATE.status === 'failed' ? ` (${AUTO_PUSH_STATE.error})` : ''}.`] : []),
    ...(NEXT ? [NEXT] : []),
    ...(BRANCH_LINE ? [BRANCH_LINE] : []),
    ...(PROOF_NOTE ? [PROOF_NOTE.line] : []),
    ...(missingControls.length && K.push?.controlsWarning !== false && !require('./lib/guidance.js').readQuiet(dataFolder())
      ? [
          controlsDismissed
            ? require('./lib/controls.js').dismissedLine(missingControls, require('./lib/projectRoot.js').cliCommand())
            : `Controls: ${missingControls.join(', ')}, so nothing automatic checks this push. ${require('./lib/controls.js').addChecks(require('./lib/projectRoot.js').cliCommand())}.`,
        ]
      : []),
    ...(CI.enabled
      ? [`CI watch (${CI.mode}): after the push, start ravenseat push-check --watch-ci ${toSha} in the background (run_in_background); exit 9 = a check failed (fix task CI-${toSha.slice(0, 7)}), 0 = green or an owner question, 10 = timeout.`]
      : []),
    // The optional GitHub writes after the push (cli/ghWrite.mjs; issues.onPush and push.pr, both off by default).
    ...ghWriteLines(),
  ];
}

/** One hint line per GitHub write that is on: the preview command, then --post, which asks first. */
function ghWriteLines() {
  const GO = require('./lib/ghOutbound.js');
  const out = [];
  const onPush = GO.onPushOf(K);
  if (onPush !== 'off')
    out.push(`Issues (${onPush}): after the push, run ravenseat issues report (a preview), then ravenseat issues report --post (asks you first).`);
  if (GO.prModeOf(K) === 'draft')
    out.push('PR (draft): ravenseat pr moves the batch branch to this tip and prints its push; then ravenseat pr --post opens one draft pull request (asks you first).');
  return out;
}

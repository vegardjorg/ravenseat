#!/usr/bin/env node
// =============================================================
// queue-takeover.mjs: status picture for a new orchestrator session that takes over the work queue (the /queue skill).
// See docs/orchestration.md.
//
// Writes nothing. Gathers what a new orchestrator must know before it starts the loop:
//   0. At the top: the wind-down flag in the orchestrator cursor (the previous session passed about 350k context and must be rotated)
//      and the newest handover note (<dataFolder>/handover-*.md) with its first lines.
//   1. Is the previous orchestrator still alive? (when queue.json was last changed)
//   2. Git state in mainTree (branch, HEAD, ahead/behind <remote>/<baseBranch>, leftover index.lock) and, when
//      config().migrations.environmentFile is set, which environment the migrations are linked to.
//   3. Each active task (running/review): commits on the branch ahead of baseBranch, age of the last commit, uncommitted in
//      the worktree, and a classification: DELIVERED (ready for intake), WORKING (a new round or a live run under way), EMPTY (nothing completed), NO AGENT or UNCERTAIN.
//      Adoption: track-result.md in the track folder with the RESULT line on top is the safe signal (DELIVERED with the status
//      from the line); the heuristic is the fallback. Running tracks are adopted: `queue.mjs orchestrator pulse` reports
//      new reports, and `queue.mjs resume <id>` makes the mission for a new agent on the same branch (fix round or
//      continuation).
//      A merge of a review task that was cut off or stopped is named with its next command, and a review that is not
//      complete names the reviewer that has not reported (lib/cutOff.js).
//   4. How many slots can be filled now, and the owner questions that unlock the most tasks.
//   5. Picked tasks (a person or session is doing them): who, age, commits on the branch, and "OLD" when it has been
//      picked for over 72 h without commits (never released automatically; ask the owner). Plus the count in the QA list.
//   6. Orchestrator cursor (<dataFolder>/orchestrator.json): who was last orchestrator and when; expired after 2 h
//      without an update.
//   6d. GONE: a running attempt whose agent is gone (quiet for limits.silentMin, its session ended or replaced), one line
//      per task under the active tasks, with `resume <id> --reason context` (IN-16; read only). UNKNOWN: a running attempt
//      of a client without transcripts and without a launch record, one line too (HN-2).
//   7. Work outside the queue (the short version of `queue.mjs external`): external commits that are not pushed, branches
//      outside the queue's branchPrefix, uncommitted in mainTree, registrations (external add), consistency and collisions.
//
// Use: node scripts/orchestrator/queue-takeover.mjs [--json]
// QUEUE_FOLDER (the folder with queue.json) and QUEUE_GIT (the repo the branches are counted in) override, as in queue.mjs (smoke tests).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { runOfTrack } from './cli/runStop.mjs';

const require = createRequire(import.meta.url);
const L = require('./lib/queueLogic.js');
const G = require('./lib/queueGit.js');
const TK = require('./lib/timeCost.js');
const { config, dataFolder, timeLog } = require('./lib/queueConfig.js');

const K = config();
const BASE = K.baseBranch;
const REMOVE = `${K.remote}/${BASE}`;
// Main tree (config().root is always mainTree, also when the script is run from a worktree).
const MAIN_TREE = K.root;
const QUEUE_FOLDER = dataFolder();
const QUEUE_FILE = path.join(QUEUE_FOLDER, 'queue.json');
const GIT_ROOT = process.env.QUEUE_GIT ?? MAIN_TREE;
const AS_JSON = process.argv.includes('--json');
const NOW = Date.now();

// Runs git in mainTree (or a given worktree) and returns trimmed stdout, or null on error.
// --no-optional-locks: `git status` in a track's worktree must not take index.lock while the track commits.
function git(args, cwd = GIT_ROOT) {
  try {
    return execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** The commits on `branch` that the base does not have, or null when git could not count them (never read as 0). */
function commitsAhead(branch) {
  const n = git(['rev-list', '--count', `${BASE}..${branch}`]);
  return /^\d+$/.test(n ?? '') ? Number(n) : null;
}

// "3 h 12 min" / "14 min" from milliseconds (shared with queue.mjs).
const age = L.ageText;

// worktree path per branch, from `git worktree list --porcelain`.
function worktreePerBranch() {
  const out = git(['worktree', 'list', '--porcelain']) ?? '';
  const map = new Map();
  let filePath = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) filePath = line.slice(9);
    else if (line.startsWith('branch refs/heads/') && filePath) map.set(line.slice(18), filePath);
  }
  return map;
}

if (!fs.existsSync(QUEUE_FILE)) {
  console.error(`The queue does not exist. Run: ${require('./lib/projectRoot.js').cliCommand()} init`);
  process.exit(1);
}
const queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
const tasks = queue.tasks ?? [];

// ---- 1. Previous orchestrator ----
const queueChangedMs = queue.changed ? NOW - Date.parse(queue.changed) : null;
// (the possibleLive check needs the cursor: see below, where it is read)

// ---- 2. Git and (optional) the migration environment ----
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
const head = git(['rev-parse', '--short', 'HEAD']);
const aheadBack = git(['rev-list', '--left-right', '--count', `${REMOVE}...${BASE}`]);
const [back, ahead] = (aheadBack ?? '? ?').split(/\s+/);
const lockPath = path.join(MAIN_TREE, '.git', 'index.lock');
const indexLock = fs.existsSync(lockPath) ? age(NOW - fs.statSync(lockPath).mtimeMs) : null;
// The environment file (config().migrations.environmentFile) says which environment the migrations are pushed to; the push guard
// checks it against migrations.allowedEnvironment. null = not set up or the file does not exist.
const environmentFile = K.migrations?.environmentFile ?? null;
let environment = null;
if (environmentFile) {
  try {
    environment = fs.readFileSync(path.resolve(MAIN_TREE, environmentFile), 'utf8').trim();
  } catch {
    /* not linked */
  }
}
const allowedEnvironment = Array.isArray(K.migrations?.allowedEnvironment) ? K.migrations.allowedEnvironment : [];

// ---- 3. Active tasks ----
// The queue's command modules stop the process on a config that cannot be read: not loaded then.
const tracks = !K.configError && tasks.some((o) => ['running', 'review'].includes(o.status)) ? await import('./cli/tracks.mjs') : null;
// TAKEOVER-ATTEMPT-1: the lookup of `ravenseat deliveries` (cli/tracks.mjs trackReport), so a report in an attempt's own
// folder (T1/a2/) counts here too. With a config that cannot be read: its core, without the copy kept in the data folder.
const reportOf = (o) =>
  tracks
    ? tracks.trackReport(o).report
    : L.findTrackReport(o.id, require('./lib/scratchRoots.js').withWorkRoot([process.env.QUEUE_SCRATCHPAD, o.scratchpad], { folder: QUEUE_FOLDER, gitRoot: GIT_ROOT }), undefined, undefined, o.attempts?.at(-1)).report;
const wt = worktreePerBranch();
// The tracks no agent works on: the same rule as ravenseat show.
const noAgent = new Map(
  L.noAgentTracks(queue, {
    worktreeBranches: new Set(wt.keys()),
    reportOf,
    rows: () => {
      try {
        return TK.readRows(require('./lib/timeLogArchive.js').readText(timeLog()));
      } catch {
        return [];
      }
    },
    lastCommitMs: (o) => {
      const s = git(['log', '-1', '--format=%ct', `refs/heads/${o.branch}`, '--']) ?? '';
      return /^\d+$/.test(s) ? Number(s) * 1000 : null;
    },
    now: NOW,
  }).map((x) => [x.id, x]),
);
// TAKEOVER-LIVE-RUN-1: the gate and test runs alive now. A runs folder that cannot be read gives none, and a quiet track is
// then UNCERTAIN, never delivered.
const W = require('./lib/waitMode.js');
const live = W.liveRuns(W.runsFolder(QUEUE_FOLDER), { now: NOW });
// RESUME-NAMES-1 (lib/cutOff.js): a review task's merge that was cut off, and the reviewer that has not reported.
const CO = require('./lib/cutOff.js');
const CLI_WORD = require('./lib/projectRoot.js').cliCommand();
const ML = require('./lib/mergeLock.js');
const mergeStates = new Map(
  tasks.filter((o) => o.status === 'review').map((o) => [o.id, ML.readState(QUEUE_FOLDER, o.id)]).filter(([, s]) => s),
);
// These load the queue's command modules, which stop the process on a config that cannot be read: not asked then.
const mergeRules = mergeStates.size > 0 && !K.configError;
const { stillFinishing } = mergeRules ? await import('./cli/merge/afterMerge.mjs') : { stillFinishing: () => null };
const { containsCommit } = mergeRules
  ? await import('./cli/merge/lock.mjs')
  : { containsCommit: (sha, ref) => git(['merge-base', '--is-ancestor', sha, ref]) != null };
// A task held back from merge gets the hold's reason, as in the pulse.
const { heldCutOff } = mergeRules ? await import('./cli/pulseCheck.mjs') : { heldCutOff: (_queue, _task, cut) => cut };
const mergeHolder = mergeStates.size ? ML.heldBy(QUEUE_FOLDER) : null;
let timeRows = null;
const logRows = () => {
  if (timeRows) return timeRows;
  try {
    timeRows = TK.readRows(require('./lib/timeLogArchive.js').readText(timeLog()));
  } catch {
    timeRows = []; // error-ignored: no time log yet, so no reviewer has reported
  }
  return timeRows;
};
let findTranscript = null;
function reviewOf(o, tip) {
  if (!CO.awaitsReview(o)) return null;
  try {
    findTranscript ??= require('./lib/trackActivity.js').transcriptFinder(MAIN_TREE);
    const reports = CO.readReports(o, {
      rows: logRows(),
      find: findTranscript,
      files: tracks?.reviewFiles(o) ?? [],
      clients: tracks?.fileReportClients() ?? [],
    });
    return CO.missingReviewers(o, { reports, rows: logRows(), tipOf: () => tip, exists: fs.existsSync, now: NOW, cli: CLI_WORD });
  } catch (e) {
    return { short: 'the reviewer reports could not be read', line: `REVIEW ${o.id}: the reviewer reports could not be read (${String(e?.message ?? e).split('\n')[0].slice(0, 200)})` };
  }
}
const activeOnes = tasks
  .filter((o) => ['running', 'review'].includes(o.status))
  .map((o) => {
    const g = o.branch ?? `${K.branchPrefix}${o.id}`;
    const exists = git(['rev-parse', '-q', '--verify', g]) != null;
    const commits = exists ? commitsAhead(g) : 0;
    const lastIso = exists ? git(['log', '-1', '--format=%cI', g]) : null;
    const lastMs = lastIso ? NOW - Date.parse(lastIso) : null;
    const wtPath = wt.get(g);
    const uncommitted = wtPath
      ? (git(['status', '--porcelain'], wtPath) ?? '').split('\n').filter(Boolean).length
      : null;
    const startedMs = o.started ? NOW - Date.parse(o.started) : null;
    // Adoption: the safe signal first (track-result.md with the RESULT line on top, newer than the start and the last receive,
    // where the current attempt names it, else in the task's or the QUEUE_SCRATCHPAD scratchpad); the heuristic (a live run, commits, clean worktree) is the fallback.
    // A builder of our own runner that is gone left no delivery, as in cli/tracks.mjs findDeliveries: its GONE line says resume.
    const reported = L.assessDelivery(o, reportOf(o));
    const delivery = reported && require('./lib/clientRunner.js').endedWithoutDelivery(o, { limits: queue.limits }) ? null : reported;
    const assessment = L.assessActive({
      status: o.status,
      commits,
      uncommitted,
      lastMs,
      startedMs,
      delivery,
      noAgent: noAgent.get(o.id) ?? null,
      workingRound: L.roundOpen(o) ? (o.attempts.at(-1).round ?? 0) : null,
      liveRun: live.find((x) => runOfTrack(x.meta, { id: o.id, tree: wtPath ?? null }))?.what ?? null,
      // The work may be on another branch (e.g. hotfix/<id>): look for commits that mention the id.
      anotherBranch: () =>
        git(['log', '--all', '-1', '--format=%h', `--grep=${o.id}\\b`, '--extended-regexp']) || null,
    });
    const tip = exists ? git(['rev-parse', g]) : null;
    const state = mergeStates.get(o.id) ?? null;
    const cut = heldCutOff(queue, o, CO.cutOffMerge(o, {
      state,
      running: Boolean(state) && (mergeHolder?.task === o.id || Boolean(stillFinishing(state))),
      branchTip: tip,
      inBase: (sha) => containsCommit(sha, BASE),
      cli: CLI_WORD,
    }));
    const review = cut || delivery ? null : reviewOf(o, tip);
    return {
      id: o.id,
      status: o.status,
      class: o.class,
      migr: Number(o.migr_tens ?? 0) > 0,
      branch: g,
      commits,
      last_commit: age(lastMs),
      started: age(startedMs),
      uncommitted,
      worktree: wtPath ?? null,
      assessment: cut?.short ?? (review ? `${assessment}; ${review.short}` : assessment),
      next_step: cut?.line ?? review?.line ?? null,
      report: delivery ? { line: delivery.line, path: delivery.path } : null,
    };
  });

// ---- 4. What can be started, and what blocks (as in `next`: tasks whose owned files are uncommitted in mainTree are skipped) ----
const gitRead = G.makeGit(GIT_ROOT);
const uncommitted = (G.readUncommitted(gitRead) ?? []).map((u) => u.path);
const t = L.state(queue, undefined, { uncommitted });
const canStart = L.selectNext(queue, NOW, { uncommitted }).map((o) => o.id);

// ---- 5. Picked tasks ----
const picked = tasks
  .filter((o) => o.status === 'picked')
  .map((o) => {
    const g = o.branch ?? `${K.branchPrefix}${o.id}`;
    const exists = git(['rev-parse', '-q', '--verify', `refs/heads/${g}`]) != null;
    const commits = exists ? commitsAhead(g) : 0;
    const lastCommit = commits > 0 ? git(['log', '-1', '--format=%cI', g]) : null;
    return {
      id: o.id,
      class: o.class,
      by: o.picked_by ?? null,
      picked: age(o.picked_at ? NOW - Date.parse(o.picked_at) : null),
      branch: g,
      commits,
      last_commit: lastCommit ? age(NOW - Date.parse(lastCommit)) : null,
      migr_block: o.migr_block ?? null,
      old: L.isOldPick(o, { commits, lastCommit }, NOW),
    };
  });

// ---- 6. Orchestrator cursor ----
let cursor = null;
try {
  cursor = JSON.parse(fs.readFileSync(path.join(QUEUE_FOLDER, 'orchestrator.json'), 'utf8'));
} catch {
  /* no cursor */
}
const orchestrator = L.orchestratorStatus(cursor, NOW);

// ---- 6d. Agents that are gone (IN-16, lib/logic/attempt.js goneAgent): a running attempt quiet for limits.silentMin
// whose session ended or was replaced (the app closed or restarted). One line per task with the command; read only.
let gone = [];
let unknown = [];
try {
  // HN-2: each attempt's transcript through its own client (transcriptFinder over transcriptsOf); a client without
  // transcripts is unknown, never gone. HN-8: the cursor's session belongs to its recorded `host`, and goneAgent compares
  // it (and the ended sessions) only with attempts of the same client.
  const ACT = require('./lib/trackActivity.js');
  let rows = [];
  try {
    rows = TK.readRows(require('./lib/timeLogArchive.js').readText(timeLog()));
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e; // no time log yet (no Claude hook has run): no rows; one that cannot be read says nothing
  }
  ({ gone, unknown } = ACT.goneReading({
    tasks,
    rows,
    cursor,
    find: ACT.transcriptFinder(MAIN_TREE),
    now: NOW,
    quietMin: L.silentMinFor(queue),
  }));
} catch {
  gone = []; // error-ignored: no time log or transcripts, nothing to say
}
// HN-2: an attempt nothing can judge is named once, here and not in the pulse (it would be a line each round). One with a
// launch record is left out: its process or heartbeat was read, and it is not gone.
const launched = (x) => tasks.find((o) => o.id === x.id)?.attempts?.find((t) => t.id === x.attempt)?.launched;
const unknownLines = unknown
  .filter((x) => !launched(x))
  .map((x) => `UNKNOWN ${x.id}: ${x.client} keeps no transcript to read, so whether attempt ${x.attempt}'s agent still runs is not known; look in ${x.client} or for its report`);
const goneLines = gone.map((x) => require('./lib/logic/attempt.js').goneLine(x.id, x, CLI_WORD, age));
// Under 15 min since the last change, and an orchestrator has checked in within its 2 hours or a task is running: another
// orchestrator is probably alive. The queue lock keeps two from starting or merging a task twice, but a message can be shown in
// the wrong chat, a question can get two answers and reviewers can be paid for twice, so the skill stops then and asks the owner. Without
// either one, the change was setup or someone adding tasks, as on the first run in a new project.
const possibleLive =
  queueChangedMs != null &&
  queueChangedMs < 15 * 60_000 &&
  (orchestrator.active || tasks.some((o) => o.status === 'running'));
// The wind-down flag (hook-context at about 350k) and the newest handover note are shown at the top.
const windDown = L.windDownGuard(cursor, NOW);

// ---- 6c. Handover note (<dataFolder>/handover-<time>.md, written by the previous orchestrator) ----
// HANDOVER-LOG-RETIRE-1: the retired free-text note handover-ongoing.md is never read (handover.json is the handover).
let note = null;
try {
  const files = fs
    .readdirSync(QUEUE_FOLDER)
    .filter((f) => /^handover-.*\.md$/.test(f) && f !== 'handover-ongoing.md')
    .map((f) => ({ f, ms: fs.statSync(path.join(QUEUE_FOLDER, f)).mtimeMs }))
    .sort((a, b) => b.ms - a.ms);
  if (files.length) {
    const filePath = path.join(QUEUE_FOLDER, files[0].f);
    note = {
      path: filePath,
      age: age(NOW - files[0].ms),
      // First lines: heading and status. The whole note is read with Read.
      excerpt: fs.readFileSync(filePath, 'utf8').split('\n').slice(0, 12).join('\n'),
    };
  }
} catch {
  /* no note */
}

// ---- 6b. The session's thinking level (hook-effort.mjs): medium is the default for the orchestrator ----
let effort = null;
try {
  effort = JSON.parse(fs.readFileSync(path.join(QUEUE_FOLDER, 'effort.json'), 'utf8'));
} catch {
  /* no marker yet (written on the next message) */
}

// ---- 7. Work outside the queue (details: queue.mjs external) ----
const hasOrigin = git(['rev-parse', '-q', '--verify', `refs/remotes/${REMOVE}`]) != null;
const eb = G.externalImage(gitRead, queue, {
  window: hasOrigin
    ? { from: REMOVE }
    : { since: new Date(NOW - 86_400_000).toISOString() },
});
// IN-12 #2: a new repo has no remote yet; that is normal, so the window says so instead of reading like a warning.
const remoteYet = hasOrigin || G.hasRemote(gitRead, K.remote);
const outside = {
  window: hasOrigin ? 'not pushed' : remoteYet ? 'last 24 h' : 'no remote yet, last 24 h',
  remote: remoteYet,
  baseline: eb.baseline,
  external_commits: eb.externalOnes.map((c) => `${c.summary} ${c.subject}`),
  branches: eb.branches.map((g) => `${g.name} (${g.count ?? 'commits not counted'})`),
  uncommitted_changed: eb.uncommitted.filter((u) => !u.untracked).length,
  uncommitted_untracked: eb.uncommitted.filter((u) => u.untracked).length,
  registered: eb.registered.map((o) => `${o.id} "${o.external_name}"`),
  consistency: eb.consistency.filter((s) => s.proposed).map((s) => s.proposed),
  collisions_active: eb.collisions
    .filter((k) => k.status !== 'waiting')
    .map((k) => L.collisionText(k)),
  collisions_pending: eb.collisions.filter((k) => k.status === 'waiting').length,
  error: eb.error,
};

const report = {
  windDown: windDown.stop ? { ...cursor.windDown, message: windDown.message } : null,
  handoverNote: note ? { path: note.path, age: note.age } : null,
  queue_last_changed: age(queueChangedMs),
  possible_live_orchestrator: possibleLive,
  orchestrator_cursor: {
    active: orchestrator.active,
    session: orchestrator.session,
    updated_ago: age(orchestrator.age_ms),
    event: orchestrator.event ?? null,
  },
  outside_queue: outside,
  git: { branch, head, ahead_origin: ahead, back_origin: back, index_lock_age: indexLock },
  migrationEnvironment: environmentFile ? { file: environmentFile, environment, allowed: environment != null && allowedEnvironment.includes(environment) } : null,
  activeOnes,
  gone: goneLines,
  unknown: unknownLines,
  picked,
  qa_list: t.qa,
  waiting: t.waiting,
  can_start_now: canStart,
  ownerQuestion: t.ownerQuestion.slice(0, 8),
  limits: queue.limits,
};

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const out = [];
  if (windDown.stop) {
    out.push(`⚠ ${windDown.message}`);
    out.push(
      '  If you take over as the new orchestrator: `ravenseat orchestrator pulse --session "<new name>"` resets the wind-down.',
    );
    out.push('');
  }
  if (note) {
    out.push(`Handover note (${note.age} old, read whole): ${note.path}`);
    for (const l of note.excerpt.split('\n')) out.push(`  | ${l}`);
    out.push('');
  }
  // What the warning rests on: the owner's own ravenseat start or ravenseat fill looks the same, so they can tell from this.
  const liveSeen = orchestrator.active
    ? `${orchestrator.event ?? 'a pulse'}, session "${orchestrator.session}"`
    : `running: ${tasks.filter((o) => o.status === 'running').map((o) => o.id).join(', ')}`;
  out.push(
    `The queue last changed: ${report.queue_last_changed} ago${possibleLive ? `  ⚠ another orchestrator may be alive (seen: ${liveSeen}; if that was you, carry on)` : ''}`,
  );
  out.push(
    orchestrator.session
      ? `Orchestrator cursor: "${orchestrator.session}", updated ${age(orchestrator.age_ms)} ago` +
          `${orchestrator.event ? ` (${orchestrator.event})` : ''} → ${orchestrator.active ? 'marker is fresh (under 2 h), but takeover cannot see whether that session still runs' : 'expired (over 2 h)'}`
      : 'Orchestrator cursor: none (no orchestrator has checked in with ravenseat orchestrator pulse)',
  );
  out.push(
    `Git: ${branch} @ ${head}, ${ahead} ahead / ${back} behind ${REMOVE}` +
      (indexLock ? `, ⚠ .git/index.lock ${indexLock} old` : ''),
  );
  if (environmentFile)
    out.push(
      `Migration environment (${environmentFile}): ${environment ?? 'not linked'}` +
        (environment != null && !allowedEnvironment.includes(environment) ? '  ⚠ not in migrations.allowedEnvironment' : ''),
    );
  out.push(
    effort?.level
      ? `Thinking level (orchestrator): ${effort.level}` +
          (effort.level === 'medium'
            ? ''
            : '  ⚠ not medium: ask the owner to confirm the level before the loop starts')
      : 'Thinking level (orchestrator): unknown (marker written on the next message)',
  );
  out.push('');
  out.push('Active tasks:');
  for (const a of activeOnes) {
    out.push(
      `  ${a.id.padEnd(12)} ${a.status.padEnd(7)} ${String(a.class).padEnd(3)} ${a.migr ? 'migr' : '    '} ` +
        `${a.commits === null ? 'commits not counted' : `${String(a.commits).padStart(2)} commits`}, last ${a.last_commit}, started ${a.started}, ` +
        `uncommitted ${a.uncommitted ?? '-'}  → ${a.assessment}`,
    );
    if (a.next_step) out.push(`    ${a.next_step}`);
  }
  if (!activeOnes.length) out.push('  (none)');
  for (const l of [...goneLines, ...unknownLines]) out.push(`  ${l}`);
  out.push('');
  // Picked tasks take no agent slot, but own their files; an "old" one is never released automatically (ask the owner).
  out.push('Picked (a person/session is doing them; no agent slot):');
  for (const p of picked) {
    out.push(
      `  ${p.id.padEnd(12)} ${String(p.class).padEnd(3)} by ${p.by ?? '?'}, picked ${p.picked} ago, ` +
        `${p.commits === null ? 'commits not counted' : `${p.commits} commit(s)`}${p.last_commit ? `, last ${p.last_commit}` : ''}` +
        (p.old ? '  → OLD (over 72 h without commits; never released automatically)' : ''),
    );
  }
  if (!picked.length) out.push('  (none)');
  out.push(`QA list: ${t.qa} done task(s) waiting for the owner (ravenseat qa).`);
  out.push('');
  out.push(
    `Waiting: ${t.waiting}. Can start now (${canStart.length}): ${canStart.join(', ') || '-'}`,
  );
  out.push('Owner questions that unlock the most:');
  for (const e of report.ownerQuestion) out.push(`  ${e.sp}: ${e.tasks} task(s)`);
  if (!report.ownerQuestion.length) out.push('  (none)');
  out.push('');
  out.push(`Work outside the queue (${outside.window}; details: ravenseat external):`);
  for (const f of outside.error) out.push(`  ⚠ ${f}`);
  out.push(
    `  ${outside.external_commits.length} external commit(s) on ${BASE}, ${outside.branches.length} branch(es) outside ${K.branchPrefix}*, ` +
      `${outside.uncommitted_changed} uncommitted changed (+${outside.uncommitted_untracked} untracked) in mainTree, ` +
      `${outside.registered.length} registered (external add)`,
  );
  for (const c of outside.external_commits.slice(0, 5)) out.push(`    ${c.slice(0, 100)}`);
  if (outside.baseline)
    out.push(`    ${outside.baseline} commit(s) from before the queue was set up count as the baseline, not as external work`);
  if (outside.branches.length) out.push(`    branches: ${outside.branches.join(', ')}`);
  for (const r of outside.registered) out.push(`    registered: ${r}`);
  for (const s of outside.consistency) out.push(`    consistency: ${s}`);
  for (const k of outside.collisions_active.slice(0, 5))
    out.push(`    collision: ${k.slice(0, 110)}`);
  if (outside.collisions_pending)
    out.push(
      `    ${outside.collisions_pending} collision(s) with pending tasks (ravenseat external)`,
    );
  out.push(
    outside.remote
      ? '  Push: run push-check.mjs first; it names commits outside the queue, and nothing goes out without the owner.'
      : `  Push: no remote yet, so nothing to push to (git remote add ${K.remote} <url> when you want one).`,
  );
  console.log(out.join('\n'));
}

// =============================================================
// cli/merge.mjs: the commands that finish work: receive, merge, block, unblock, blockers, deliver, release, deliveries, next-migr, migr.
//
// receive (take in a finished track), merge (merge-track.mjs, the gates and the migration push, with the merge guard
// and the base gate of cli/baseHealth.mjs: a red base branch refuses the merge, a merge that makes it red adds a fix task),
// the merge blocks, deliver/release of a picked task, deliveries (a track-result.md that has not been received yet), and the
// migration number blocks (next-migr, migr). merge holds the merge lock, refuses while git has a merge (or rebase,
// cherry-pick, revert) in progress, checks that the track tip is in base before done, records each step in the merge
// state and continues a cut-off merge with --resume (lib/mergeLock.js).
//
// The map (SPLIT-1): this file is the entry point; the code lives in cli/merge/, one module per step of the flow.
//   receive: receiveIntake (merge/receive.mjs: the task, the stops, the delivery read)
//            -> receiveEvidence (merge/receiveChecks.mjs: the quick gates on the tip and the done command; red = a fix round)
//            -> receivePackage (merge/receive.mjs: the checks' lines, the review package, the reviewer prompts)
//            -> receiveRecord (merge/receiveRecord.mjs: the record on the task, the finding log, the closing lines)
//   merge:   mergeChecks (merge/mergeChecks.mjs: the lock, the status and resume cases, the stops before the merge)
//            -> mergeSteps (merge/mergeSteps.mjs: the plan, the merge state, the steps, executeMerge)
//            -> afterMerge (merge/afterMerge.mjs: the stop reports, the bookkeeping, the cleanup, the exit code)
//   shared:  merge/evidence.mjs (the git surface stop, the owner rows, the gate evidence, the done command),
//            merge/lock.mjs (the merge lock, the in-progress markers, the merge commit of a tip),
//            merge/receiveChecks.mjs (red on base, the secret scan, the scope and catalog notes, the control files).
//   others:  merge/blocks.mjs (block, unblock, blockers, next-migr, migr, deliver, release, deliveries).
// Each step returns what the next one reads, so nothing is shared at module level; null from a merge step ends the
// command where it ended before the split. The code was moved as it was: same output, exit codes and files.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueOrchestrator.test.ts, mergeGuard.test.ts, queueBlockers.test.ts, queueMigrBlock.test.ts,
//   queueExternal.test.ts, __tests__/queueAdopt.test.ts, __tests__/queueBaseGate.test.ts, __tests__/queueMergeResume.test.ts,
//   __tests__/queueDispatch.test.ts (the dispatch reaches the functions below). Each module in cli/merge/ names its own.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { a, BASE, CLI, CONFIG, die, edit, FOLDER, GIT_ROOT, HERE, L, branchFor, positional, read, require, val } from './context.mjs';
import { logTime, scratchpadFor } from './tracks.mjs';
import { BASE_SETUP, guardBeforeMerge, recordVerdict } from './baseHealth.mjs';
import { registerReviewItems, reviewReports } from './reviewItem.mjs';
import { receiveIntake, receivePackage } from './merge/receive.mjs';
import { catalogRulesFor, receiveEvidence } from './merge/receiveChecks.mjs';
import { receiveRecord } from './merge/receiveRecord.mjs';
import { mergeChecks } from './merge/mergeChecks.mjs';
import { mergeSteps } from './merge/mergeSteps.mjs';
import { afterMerge, tidyAfterMerge } from './merge/afterMerge.mjs';
import { GE_MODE, stopOnDrift } from './merge/evidence.mjs';
import { gitPathOf, ML, takeMergeLock } from './merge/lock.mjs';
import * as BLOCKS from './merge/blocks.mjs';

const BM = require('./lib/batchMerge.js');

// Exported from here before the split; kept so the import path stays.
export { controlFileLines, outsideCliLines } from './merge/receiveChecks.mjs';

/** `ravenseat receive` (the usage is at the top of queue.mjs). */
export function cmdReceive() {
  const intake = receiveIntake();
  const evidence = receiveEvidence(intake);
  const pkg = receivePackage({ ...intake, ...evidence });
  receiveRecord({ ...intake, ...evidence, ...pkg });
}

/** `ravenseat merge` (the usage is at the top of queue.mjs). */
export async function cmdMerge() {
  // ---- merge-track -> migrationPush (only with a migration flow, with the environment guard) -> gates --quick -> set done -> fill,
  // in one call. The steps, the stop rules and the environment check are in queueLogic (mergePlan, executeMerge, environmentCheck); here is only
  // the I/O. With --resume: the steps after the merge that have not run yet (the merge state, lib/mergeLock.js). ----
  // --batch (BM-2): several review-ready tasks with one gate run (cmdMergeBatch below, the rules in lib/batchMerge.js).
  if (a.includes('--batch')) return cmdMergeBatch();
  const checked = await mergeChecks();
  if (!checked) return;
  const ran = await mergeSteps(checked);
  if (!ran) return;
  afterMerge(ran);
}

// The smaller commands (merge/blocks.mjs), named here so queue.mjs's dispatch finds them in this file.

/** `ravenseat block` (the usage is at the top of queue.mjs). */
export function cmdBlock() {
  BLOCKS.cmdBlock();
}

/** `ravenseat unblock` (the usage is at the top of queue.mjs). */
export function cmdUnblock() {
  BLOCKS.cmdUnblock();
}

/** `ravenseat blockers` (the usage is at the top of queue.mjs). */
export function cmdBlockers() {
  BLOCKS.cmdBlockers();
}

/** `ravenseat next-migr` (the usage is at the top of queue.mjs). */
export function cmdNextMigr() {
  BLOCKS.cmdNextMigr();
}

/** `ravenseat migr` (the usage is at the top of queue.mjs). */
export function cmdMigr() {
  BLOCKS.cmdMigr();
}

/** `ravenseat deliver` (the usage is at the top of queue.mjs). */
export function cmdDeliver() {
  BLOCKS.cmdDeliver();
}

/** `ravenseat release` (the usage is at the top of queue.mjs). */
export function cmdRelease() {
  BLOCKS.cmdRelease();
}

/** `ravenseat deliveries` (the usage is at the top of queue.mjs). */
export function cmdDeliveries() {
  BLOCKS.cmdDeliveries();
}

// ---- ravenseat merge --batch (BM-2) ------------------------------------------------------------------------------------
//
// merge --batch [<id> ...] [--plan] [--max <n>]: the review-ready tasks (the ids given, else every task in review, oldest
// delivery first) that may go together (lib/batchMerge.js eligibility; the rest is named SOLO with why, and merges with
// `ravenseat merge <id>`) are packed onto the base head as one chain of ordinary merge commits, gated ONCE with the full
// gate (gates.mjs, recording evidence) in a copy of the chain tip, and on green the base is fast-forwarded to the tip
// under the merge lock (only when the base has not moved: else nothing lands and the next run packs on the new base; the
// base is never merged into a batch). Each task is set done in one queue edit with its own merge commit, so pushBatch,
// push-check, undo and doctor see N ordinary merges. Red: the culprit is isolated (lib/batchMerge.js findCulprit), gets an
// open gate-red block for its fix round, and the rest is gated again without it. --plan: the eligibility and the packing
// only. The tests inject the gate and the file runs (QUEUE_MERGE_RUNNING, steps batch-gate and batch-files), as for merge.

/** git in the main repo with an exit code, stdin and extra env (the packing needs all three). */
function gitRun(args, { input = null, env = null } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    input: input ?? undefined,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? String(r.error?.message ?? '') };
}
const gitOut = (args) => {
  const r = gitRun(args);
  return r.code === 0 ? r.out.trim() : null;
};
const short = (sha) => String(sha ?? '').slice(0, 12);

/** The facts lib/batchMerge.js eligibility reads, for one task (no writes unless `register`: the review items, as merge). */
function batchFacts(o, tasks, { register }) {
  const branch = o.branch ?? branchFor(o.id);
  const tip = gitOut(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  const f = { branch, tip };
  if (!tip) return f;
  f.ahead = Number(gitOut(['rev-list', '--count', `refs/heads/${BASE}..${tip}`]) ?? 0);
  // The merge guard on the task's OWN diff (base...tip), as merge-track.mjs runs it.
  const MG = require('./lib/mergeGuard.js');
  const nameStatus = gitRun(['diff', '--name-status', '-z', '-M', `refs/heads/${BASE}...${tip}`]);
  const changes = nameStatus.code === 0 ? MG.readDiff(nameStatus.out) : [];
  const files = [...new Set(changes.flatMap((c) => c.paths))];
  f.files = files;
  const guard = MG.assessGuard({
    changes,
    ownedFiles: o.owned_files ?? [],
    sharedPatch: o.shared_patch ?? [],
    migrBlock: o.migr_block ?? null,
    migrations: CONFIG.migrations,
    protectedPaths: Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined,
    dependencyFiles: CONFIG.dependencyFiles,
    mode: CONFIG.mergeGuard?.mode === 'warn' ? 'warn' : 'stop',
  });
  if (nameStatus.code !== 0) f.guardStop = 'its diff could not be read';
  else if (guard.stop) f.guardStop = guard.violations.slice(0, 3).map((v) => v.path).join(', ');
  f.foreign = MG.foreignOwners(files, o, tasks).map((x) => (typeof x === 'string' ? x : (x.path ?? JSON.stringify(x))));
  f.migration = o.migr_block ? null : (files.find((p) => MG.isMigrationPath(p, CONFIG.migrations)) ?? null);
  const MH = require('./lib/mergeHooks.js');
  f.mergeHooks = MH.HOOK_STEPS.some((s) => MH.hasHook(CONFIG, s));
  f.blockCode = L.openBlockOf(o)?.code ?? null;
  f.ownerWaits = require('./lib/logic/conflicts.js').mergeWaitingOn(o, read().resolved);
  // The quick gates on the tip: ravenseat's own evidence (gateEvidence own/external), else receive's gate_check (off).
  const GE = require('./lib/gateEvidence.js');
  const commands = require('./lib/controls.js').commandsOf(CONFIG.gates?.quick);
  if (GE_MODE === 'off') f.gate = GE.mergeStop(o.gate_check, tip) ? 'red' : 'green';
  else if (!commands.length) f.gate = 'off';
  else {
    const known = GE.latest(GE.readStore(GE.storeFile(FOLDER)).entries, {
      sha: tip, kinds: ['quick', 'full'], commands, setupHash: GE.setupHash(CONFIG.gates), legacy: false,
    });
    f.gate = !known ? 'missing' : known.ok === true ? 'green' : 'red';
  }
  const doneWhen = typeof o.done_when === 'string' ? o.done_when.trim() : '';
  if (!doneWhen) f.done = 'off';
  else if (GE_MODE === 'off') {
    const last = o.done_check;
    f.done = last?.tip === tip && last.command === doneWhen ? (last.ok ? 'green' : 'red') : 'missing';
  } else {
    const known = GE.latestDone(GE.readStore(GE.storeFile(FOLDER)).entries, { sha: tip, command: doneWhen, task: o.id });
    f.done = !known ? 'missing' : known.ok === true ? 'green' : 'red';
  }
  // The review gate and the review items, as merge reads them (mergeChecks).
  const RI = require('./lib/reviewItems.js');
  const reports = reviewReports(o);
  if (register) registerReviewItems(o.id, reports);
  const fresh = read().tasks.find((x) => x.id === o.id) ?? o;
  if (RI.requireOn(CONFIG)) {
    const gate = RI.reviewGate({ required: o.review_reviewers, since: o.review_at ?? o.t_receive ?? null, reports });
    if (RI.gateLines(o.id, gate, { cli: CLI })) f.reviewStop = 'the review gate is not met (a reviewer missing or a high finding)';
  }
  if (!f.reviewStop && RI.stopOn(CONFIG) && RI.refusalLines(fresh, { cli: CLI })) f.reviewStop = 'open review items';
  const WI = require('./lib/wiringItems.js');
  if (WI.stopOn(CONFIG) && WI.refusalLines(fresh, { cli: CLI, base: BASE }))
    f.wiringOpen = Math.max(1, (fresh.wiring ?? []).filter((x) => x?.status === 'open').length);
  const diff = gitRun(['diff', `refs/heads/${BASE}...${tip}`]).out;
  if (CONFIG.testWeakening?.enabled !== false && CONFIG.testWeakening?.focusStop !== false) {
    const TW = require('./lib/testWeakening.js');
    f.focus = TW.focusHits(TW.assess(diff, CONFIG.testWeakening)).length;
  }
  f.noTest = Boolean(require('./lib/fixTests.js').mergeStop(o, { config: CONFIG, cli: CLI }));
  if (require('./lib/catalog.js').setupOf(CONFIG).checkStop)
    f.catalogStop = Boolean(require('./lib/catalogChecks.js').mergeStop(catalogRulesFor(o.id, diff).result, { id: o.id, cli: CLI }));
  const QS = require('./lib/queueShare.js');
  if (QS.shareOf(CONFIG).on && files.some((p) => QS.sharedFile(p, CONFIG)))
    f.shareStop = 'it changes a shared queue file (the tracking guard runs in a solo merge)';
  return f;
}

/** The copy of the repo the batch gate and the file runs use: one worktree, its dependencies linked (lib/gateClean.js). */
function stagingCopy() {
  const GC = require('./lib/gateClean.js');
  const base = path.join(FOLDER, GC.FOLDER);
  const noHooks = path.join(base, '.no-hooks');
  let copy = null;
  const at = (sha) => {
    if (!copy) {
      const made = GC.make({ base, cwd: GIT_ROOT, sha, copy: 'worktree' });
      if (made.name) copy = { name: made.name, folder: made.folder };
      if (!made.ok) throw new Error(`the batch copy could not be made: ${made.error}`);
      const links = require('./lib/orchestratorHelp.js').trackLinks(CONFIG.sharedLinks);
      const linked = GC.linkShared({ base, name: made.name, folder: made.folder, links, from: [GIT_ROOT, CONFIG.root].filter(Boolean) });
      if (!linked.ok) throw new Error(`the batch copy's dependencies could not be linked: ${linked.error}`);
      return copy.folder;
    }
    const r = spawnSync('git', ['-c', `core.hooksPath=${noHooks}`, '-C', copy.folder, 'checkout', '-q', '--force', '--detach', sha], {
      encoding: 'utf8', windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`the batch copy could not check out ${short(sha)}: ${(r.stderr ?? '').trim()}`);
    return copy.folder;
  };
  const remove = () => {
    if (!copy) return;
    const r = GC.removeCopy({ base, name: copy.name, gitCwd: GIT_ROOT });
    if (r && r.ok === false) console.log(`The batch copy ${copy.folder} stays (${r.error ?? 'not removed'}); the doctor sweeps it.`);
    copy = null;
  };
  return { at, remove };
}

/** `ravenseat merge --batch` (the usage is at the top of queue.mjs). */
async function cmdMergeBatch() {
  const plan = a.includes('--plan');
  const setup = BM.setupOf(CONFIG);
  const max = val('--max') != null ? Number(val('--max')) : null;
  if (max != null && !(Number.isInteger(max) && max >= 2 && max <= BM.MAX_SIZE_CAP))
    die(`merge --batch --max takes a whole number from 2 to ${BM.MAX_SIZE_CAP}.`);
  if (max != null) setup.maxSize = max;
  const ids = positional(1, ['--max', '--scratchpad']);
  stopOnDrift(`${CLI} merge --batch`);
  const lockCtl = plan ? null : takeMergeLock('batch', { resume: false });
  if (!plan) {
    const busy = ML.gitInProgress(gitPathOf);
    if (busy.length)
      die(`git has an unfinished ${busy.map((b) => b.kind).join(', ')} in ${GIT_ROOT}: settle it first. Nothing was done.`);
  }
  const folder = scratchpadFor(null) ?? FOLDER;
  if (!plan) guardBeforeMerge({ id: 'batch', force: false, folder });
  const tasks = read().tasks;
  for (const id of ids) if (!tasks.some((x) => x.id === id)) die(`Unknown task ${id}`);
  const chosen = ids.length
    ? ids.map((id) => tasks.find((x) => x.id === id))
    : tasks.filter((x) => x.status === 'review').sort((x, y) => String(x.delivered ?? '').localeCompare(String(y.delivered ?? '')));
  const candidates = [];
  const solo = [];
  for (const o of chosen) {
    const f = batchFacts(o, tasks, { register: !plan });
    const e = BM.eligibility(o, f);
    if (e.ok) candidates.push({ id: o.id, branch: f.branch, tip: f.tip, files: f.files ?? [], head_start: o.head_start ?? null });
    else solo.push({ id: o.id, reason: e.reason });
  }
  for (const s of solo) console.log(`SOLO ${s.id}: ${s.reason} (${CLI} merge ${s.id})`);
  if (candidates.length < setup.minSize) {
    console.log(
      `No batch: ${candidates.length} task(s) may go in one, and a batch needs ${setup.minSize}. ` +
        `${candidates.length ? `Merge ${candidates.map((c) => c.id).join(', ')} with ${CLI} merge <id>.` : ''}`.trim(),
    );
    if (lockCtl) lockCtl.release();
    process.exitCode = plan ? 0 : 1;
    return;
  }
  const mainHead = gitOut(['rev-parse', '--verify', `refs/heads/${BASE}`]);
  if (!mainHead) die(`${BASE} has no commit. Nothing was done.`);
  if (plan) {
    const p = BM.pack({ git: gitRun, base: mainHead, into: BASE, candidates, maxSize: setup.maxSize, unionFiles: setup.unionFiles });
    console.log(`BATCH ${p.chain.map((c) => c.id).join(' ') || '(none)'} on ${BASE} ${short(mainHead)}: one gate run for ${p.chain.length} merge(s).`);
    for (const c of p.chain) if (c.union.length) console.log(`UNION ${c.id}: ${c.union.join(', ')} (append-only, both sides kept)`);
    for (const w of p.waiting) console.log(`NEXT BATCH ${w.id}: ${w.reason}`);
    console.log(`Nothing was changed. Run it: ${CLI} merge --batch ${p.chain.map((c) => c.id).join(' ')}`);
    return;
  }
  const result = await runBatchGated({ candidates, setup, mainHead, folder });
  landBatch({ result, mainHead });
}

/**
 * The batch through lib/batchMerge.js runBatch with the real gate: the full gate in the staging copy, recording ravenseat's
 * own evidence on the tip (QUEUE_GATE_BASE = the base head), and the red files' own command for the search. The tests
 * inject both (QUEUE_MERGE_RUNNING: steps batch-gate and batch-files).
 */
async function runBatchGated({ candidates, setup, mainHead, folder }) {
  const injected = process.env.QUEUE_MERGE_RUNNING
    ? (await import(pathToFileURL(path.resolve(process.env.QUEUE_MERGE_RUNNING)).href)).default
    : null;
  const copy = stagingCopy();
  let gateNo = 0;
  const gate = (sha) => {
    gateNo++;
    const logFile = path.join(folder, `merge-batch-gates-${gateNo}.log`);
    const args = [path.join(HERE, 'gates.mjs'), '--full', '--evidence', '--log', logFile, '--track-base', mainHead, '--track-tip', sha];
    const env = { ...process.env, QUEUE_GATE_BASE: mainHead };
    let code;
    let out;
    if (injected) ({ code, out } = injected({ step: 'batch-gate', cmd: process.execPath, args, tip: sha, base: mainHead, env }));
    else {
      const cwd = copy.at(sha);
      const r = spawnSync(process.execPath, [...args, '--cwd', cwd], { cwd, env, stdio: 'inherit', windowsHide: true });
      code = r.status;
      try {
        out = fs.readFileSync(logFile, 'utf8');
      } catch {
        out = '';
      }
    }
    if (code === 0) return { ok: true };
    if (code === 3 || code === 4) return { ok: false, notRun: `gates.mjs exit ${code} (no verdict)` };
    return { ok: false, ...BM.parseRed(out) };
  };
  const filesRun = (sha, commands) => {
    if (injected) return injected({ step: 'batch-files', cmd: commands.join(' ; '), args: [], tip: sha, base: mainHead }).code !== 0;
    const cwd = copy.at(sha);
    const { env } = require('./lib/gateEnv.js').gateEnv(process.env);
    return commands.some((c) => spawnSync(c, { cwd, env, shell: true, stdio: 'inherit', windowsHide: true }).status !== 0);
  };
  try {
    return BM.runBatch({
      git: gitRun, base: mainHead, into: BASE, candidates, setup, gate, filesRun, filesOf: (c) => c.files, log: (l) => console.log(l),
    });
  } finally {
    copy.remove();
  }
}

/** After the gate: the culprits' blocks, then (green part only) the fast-forward, the base verdict, done, the cleanup. */
function landBatch({ result, mainHead }) {
  console.log(`Gate runs: ${result.gateRuns} full, ${result.fileRuns} with only the red files.`);
  const now = new Date().toISOString();
  // The culprits: an open gate-red block each, so the fix round is the next step (they stay in review, unmerged).
  if (result.culprits.length)
    edit((queue) => {
      for (const c of result.culprits) {
        const x = queue.tasks.find((y) => y.id === c.id);
        if (x) L.openBlock(x, 'gate-red', { note: `merge --batch: ${c.how}${c.files.length ? ` (${c.files.slice(0, 5).join(', ')})` : ''}` });
      }
      return null;
    });
  for (const c of result.culprits) {
    logTime(c.id, 'batch-culprit', `tip ${short(c.tip)}: ${c.how}`);
    console.log(`CULPRIT ${c.id}: not merged; ${c.how}. Fix round: ${CLI} resume ${c.id} --reason fix, then ${CLI} receive ${c.id}.`);
  }
  for (const w of result.waiting) console.log(`NEXT BATCH ${w.id}: ${w.reason} (still in review)`);
  if (!result.landed.length) {
    console.log(`NOT MERGED: ${result.stop ?? 'nothing landed'}. ${BASE} is untouched at ${short(mainHead)}.`);
    process.exitCode = 1;
    return;
  }
  // The base must still be where the batch was packed. It is never merged into the batch (BM-1 6.1): run again instead.
  const nowHead = gitOut(['rev-parse', '--verify', `refs/heads/${BASE}`]);
  if (nowHead !== mainHead) {
    console.log(
      `NOT MERGED: ${BASE} moved during the batch (${short(mainHead)} -> ${short(nowHead)}). The batch is not merged into it ` +
        `and it is not merged into the batch: run ${CLI} merge --batch again, which packs on the new ${BASE}.`,
    );
    process.exitCode = 1;
    return;
  }
  const checkedOut = gitOut(['rev-parse', '--abbrev-ref', 'HEAD']);
  const ff = checkedOut === BASE
    ? gitRun(['merge', '--ff-only', '-q', result.tip])
    : gitRun(['update-ref', `refs/heads/${BASE}`, result.tip, mainHead]);
  if (ff.code !== 0) {
    console.log(`NOT MERGED: the fast-forward of ${BASE} to ${short(result.tip)} failed: ${(ff.err || ff.out).trim().split('\n')[0]}. ${BASE} is untouched.`);
    process.exitCode = 1;
    return;
  }
  const landedIds = result.landed.map((c) => c.id);
  if (BASE_SETUP.enabled)
    recordVerdict({ tip: result.tip, ok: true, causeId: landedIds[0], skipped: `the batch's full gate ran on this commit (${landedIds.join(', ')})` });
  edit((queue) => {
    for (const c of result.landed) {
      const x = queue.tasks.find((y) => y.id === c.id);
      if (!x) continue;
      L.setStatus(x, 'done', now);
      x.merge_commit = c.commit;
      x.merge_batch = { tip: result.tip, base: mainHead, tasks: landedIds, at: now };
      x.remarks = [...(x.remarks ?? []), `${now} merged with ravenseat merge --batch (${landedIds.length} task(s), one gate on ${short(result.tip)})`];
    }
    return null;
  });
  for (const c of result.landed) {
    logTime(c.id, 'done', `merged with ravenseat merge --batch (${landedIds.length} task(s), gate on ${short(result.tip)})`);
    console.log(`MERGED ${c.id}: ${short(c.commit)} ${BM.subjectFor(c.branch, BASE)}`);
  }
  for (const c of result.landed) {
    try {
      tidyAfterMerge(c.branch, { resume: true, start: c.head_start });
    } catch (e) {
      console.log(`Tidy ${c.id}: the cleanup failed, the merge stands: ${e?.message ?? e}`);
    }
  }
  console.log(
    `BATCH DONE: ${landedIds.length} task(s) on ${BASE} at ${short(result.tip)} with ${result.gateRuns} full gate run(s). Next: ${CLI} fill.`,
  );
}

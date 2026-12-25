// =============================================================
// cli/tidy.mjs: `ravenseat tidy`, the list of merged worktrees and branches left behind, and their removal on request
// (roadmap 1b, owner decision 2026-11-20). The rules are in lib/tidy.js; this file prints and asks.
//
//   ravenseat tidy                     read only (the default): every worktree git knows, wherever it lives, with merged
//                                      or not, clean or not, locked, and the active task that uses it; the merged
//                                      queue branches with no worktree; the demo folders; counts and sizes per group
//   ravenseat tidy --execute           removes ONLY the worktrees that are merged, clean, not locked, not used by an
//                                      active task and older than tidy.minAgeHours, and the merged branches with no
//                                      worktree. Asks y/N first; --yes skips the question. Without a terminal and
//                                      without --yes nothing is deleted (it says so)
//   ravenseat tidy --demo [--execute]  the demo folders (*-demo, *-shots next to the worktrees); deleted only with both
//                                      flags, after the same question
//   ravenseat tidy --worktree <path> [--execute]
//                                      ONE named worktree now (FR-18): the same rules without the age rule; read only
//                                      without --execute; with it, no question, and the merged branch goes too
//   --json                             the read-only picture as JSON
//   --sizes                            also the folder sizes (off by default: it walks every file of every worktree)
//   --unlock-agent-locked              TIDY-LOCK-1: Claude Code's own agent lock ("claude agent agent-<id>") no longer keeps
//                                      a merged, clean worktree; it is unlocked, removed, and locked again if removal fails
//                                      (never for an active task's agent or a transcript changed within 3 h)
//   ravenseat tidy --scratch [--apply] TIDY-SCRATCH-1: the recorded scratch entries of tasks done or cancelled over
//                                      7 days ago, with sizes; removed only with --apply
//   ravenseat tidy --idle-agents [--apply]
//                                      TIDY-SCRATCH-1: clean agent worktrees under .claude/worktrees/ idle for 48 h;
//                                      removed only with --apply
//   ravenseat tidy --auto-sweep      the detached sweep a merge starts at most every 6 h (<dataFolder>/tidy-auto.json)
//
// Never touches the main checkout or the worktree it runs in, never `git worktree remove`. `git branch -D` only for a
// done or cancelled task's branch whose every commit is on the base as a patch (CANCEL-BRANCH-1, lib/tidy.js).
// The push guard denies the command to queue agents (it is not in lib/pushGuard.js AGENT_QUEUE_COMMANDS): deleting is
// the owner's call.
//
// Used by: queue.mjs. Tested in: lib/__tests__/tidy.test.ts.
// =============================================================

import fs from 'node:fs';
import readline from 'node:readline/promises';
import { a, BASE, CLI, CONFIG, FILE, FOLDER, GIT_ROOT, PREFIX, require } from './context.mjs';

const T = require('./lib/tidy.js');

/** The active tasks come from queue.json; a missing or broken file means none (the list still works). */
function tasks() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8')).tasks ?? [];
  } catch {
    return [];
  }
}

/**
 * TIDY-STALE-1: the tasks a merge-state file is judged by: the queue and its archive (a task done long ago is archived;
 * its leftover file is still a leftover). A broken archive means the queue alone (the file of an unknown task stays).
 */
function stateTasks(list = tasks()) {
  try {
    return require('./lib/queueArchive.js').withArchive({ tasks: list }, FOLDER).tasks ?? [];
  } catch {
    return list;
  }
}

/** The scan options from the config, shared with doctor, the board and tidy.afterMerge. */
export function tidyOptions(extra = {}) {
  const minAge = Number(CONFIG.tidy?.minAgeHours);
  return {
    main: GIT_ROOT,
    base: BASE,
    prefix: PREFIX,
    tasks: tasks(),
    cwd: process.cwd(),
    minAgeHours: Number.isFinite(minAge) && minAge >= 0 ? minAge : 3,
    sharedLinks: CONFIG.sharedLinks,
    production: CONFIG.productionBranch ?? null,
    exclude: CONFIG.excludeBranches ?? [],
    dataFolder: FOLDER,
    ...extra,
  };
}

/** The facts of one worktree in plain words. */
function facts(w) {
  const out = [w.merged ? 'merged' : 'not merged'];
  out.push(w.dirty == null ? 'state unknown' : w.dirty < 0 ? 'state unknown' : w.dirty ? `${w.dirty} uncommitted change(s)` : 'clean');
  if (w.locked) out.push('locked');
  if (w.activeTask) out.push(`task ${w.activeTask} is active`);
  return out.join(', ');
}

function printPicture(p, { demo, sizes = true }) {
  const others = p.worktrees.filter((w) => !w.isMain);
  // TIDY-FAST-1: without --sizes nothing was measured, so no "0 B" is printed.
  const st = (bytes, capped) => (sizes ? T.sizeText(bytes, capped) : 'size not measured, --sizes');
  console.log(`Worktrees git knows about (besides the main checkout): ${others.length}`);
  for (const w of others) {
    const what = w.removable ? 'can go' : 'stays ';
    const size = w.missing || !sizes ? '' : `, ${T.sizeText(w.bytes, w.capped)}`;
    console.log(`  ${what}  ${w.path}${w.branch ? ` (${w.branch})` : ' (detached)'}`);
    console.log(`          ${w.missing ? 'folder gone' : facts(w)}${size}${w.removable ? '' : `; stays because: ${w.reason}`}`);
  }
  const t = p.totals;
  console.log(`\nWorktrees that can be removed: ${t.worktrees} (${st(t.worktreeBytes, t.capped)})`);
  console.log(`Merged branches with no worktree (${PREFIX}*): ${t.branches}`);
  for (const b of p.branches) console.log(`  ${b.name}${b.why ? ` (${b.why}; git branch -D)` : ''}`);
  // CANCEL-BRANCH-1: a done or cancelled task's branch with commits the base lacks stays; the owner decides.
  const kept = p.finishedKept ?? [];
  if (kept.length) {
    console.log(`Branches of done or cancelled tasks with commits ${BASE} lacks (kept, the owner decides): ${kept.length}`);
    for (const b of kept) console.log(`  ${b.name}: ${b.status}, unmerged commits: ${b.unique}`);
  }
  console.log(`Demo folders: ${t.demos} (${st(t.demoBytes)}), not worktrees; removed only with --demo --execute`);
  if (demo) for (const d of p.demos) console.log(`  ${d.path} (${st(d.bytes, d.capped)})`);
  // TIDY-STALE-1: leftovers in the data folder (merge state of a finished task, an empty lock folder).
  const states = p.stateFiles ?? [];
  console.log(`Leftover state files and empty lock folders in the data folder: ${states.length}`);
  for (const x of states) console.log(`  ${x.name} (${x.kind}: ${x.why})`);
  // HF2-GATE (B2c): a cut-off batch merge blocks every merge; name it with the step that clears it (a stale one is
  // listed above already). Display only: never throws.
  try {
    const line = T.batchStateLine(FOLDER, stateTasks(), { cli: CLI });
    if (line && !states.some((x) => x.name === `merge-state-${T.BATCH_STATE_KEY}.json`)) console.log(line);
  } catch {
    // error-ignored: the listing stands without the line
  }
  const c = p.cleanCopies;
  console.log(
    c.count
      ? `Clean-gate copies: ${c.count} in ${c.folder} (${st(c.bytes)}). Tidy leaves them alone: the clean gate's own sweep and the cleanup sweep remove a copy once its run is gone.`
      : 'Clean-gate copies: none.',
  );
}

/** y/N on a terminal. Returns true only for y or yes. */
async function askYes(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/**
 * --worktree <path> [--execute]: one named worktree (FR-18, lib/tidy.js tidyWorktree). No y/N question: naming the
 * folder and --execute is the choice, and the orchestrator runs it with no terminal. Exit 1 when it stays.
 */
function tidyOne(target, execute, unlockAgentLocked = false) {
  if (!target || target.startsWith('--')) {
    console.error(`Usage: ${CLI} tidy --worktree <path> [--execute]`);
    process.exit(2);
  }
  const r = T.tidyWorktree(target, tidyOptions({ execute, unlockAgentLocked }));
  const name = `${r.path}${r.branchName ? ` (${r.branchName})` : ''}`;
  if (r.status === 'would-remove') {
    console.log(`${name} can go: ${r.reason} (the age rule tidy.minAgeHours is skipped for a named worktree).`);
    console.log(`Nothing was changed. To remove it and its merged branch: ${CLI} tidy --worktree "${r.path}" --execute`);
    return;
  }
  if (r.status === 'removed') {
    console.log(`Removed: worktree ${r.path}`);
    if (r.branch) console.log(r.branch === 'deleted' ? `Removed: branch ${r.branchName}` : `Branch ${r.branchName} ${r.branch}`);
    return;
  }
  console.log(`${name} stays: ${r.reason}.`);
  if (r.status === 'error') console.log(`STOPPED. Check the shared folders (${(CONFIG.sharedLinks ?? ['node_modules']).join(', ')}) in the main checkout.`);
  process.exit(1);
}

/**
 * TIDY-SCRATCH-1: --scratch [--apply]. Read only by default: the recorded scratch entries of tasks done or cancelled
 * more than 7 days ago and not changed since then, with sizes (lib/tidy.js scratchCandidates). --apply removes them, no
 * question: the list is rule-bound and the flag is the choice. TEMP-ROOT-1: without a readable queue.json the open tasks
 * are not known, and the archive alone would give their folders away, so nothing is listed or removed (exit 1).
 */
function tidyScratch(apply) {
  let queue;
  try {
    queue = require('./lib/stateFile.js').parseJson(fs.readFileSync(FILE, 'utf8'));
    if (!Array.isArray(queue?.tasks)) throw new Error('it has no task list');
  } catch (e) {
    console.error(`Nothing was removed: ${FILE} cannot be read (${e?.code ?? e?.message ?? e}), so the tasks that still use a folder are not known.`);
    process.exitCode = 1;
    return;
  }
  const since = queue.terminal_since;
  const found = T.scratchCandidates({ tasks: stateTasks(queue.tasks), terminalSince: since && typeof since === 'object' ? since : {}, note: (line) => console.log(line) });
  const total = found.reduce((n, x) => n + x.bytes, 0);
  console.log(`Scratch entries of tasks done or cancelled more than ${T.SCRATCH_MIN_AGE_DAYS} days ago: ${found.length} (${T.sizeText(total, found.some((x) => x.capped))})`);
  for (const x of found) console.log(`  ${x.path} (${x.kind}, ${T.sizeText(x.bytes, x.capped)}; task ${x.task} ${x.status} ${x.finishedAt.slice(0, 10)})`);
  if (!apply) {
    if (found.length) console.log(`\nNothing was changed. To remove them: ${CLI} tidy --scratch --apply`);
    return;
  }
  const r = T.removeScratch(found);
  console.log(`\nRemoved: ${r.removed.length}`);
  console.log(`Kept: ${r.skipped.length}`);
  for (const x of r.skipped) console.log(`  ${x.path}: ${x.reason}`);
}

/**
 * TIDY-SCRATCH-1: --idle-agents [--apply]. Read only by default: the agent worktrees under .claude/worktrees/ with no
 * commit beyond the base, no change, no live agent, no active task and nothing changed in 48 h (lib/tidy.js
 * idleAgentWorktrees). --apply removes them through the tidy remove path (links as links first).
 */
function tidyIdleAgents(apply) {
  const opts = tidyOptions({ stateTasks: stateTasks() });
  const list = T.idleAgentWorktrees(opts);
  const can = list.filter((w) => w.removable);
  console.log(`Agent worktrees under .claude/worktrees/: ${list.length}; idle for ${T.AGENT_IDLE_HOURS} h and can go: ${can.length}`);
  for (const w of list) console.log(`  ${w.removable ? 'can go' : 'stays '}  ${w.path}${w.removable ? '' : `; stays because: ${w.reason}`}`);
  if (!apply) {
    if (can.length) console.log(`\nNothing was changed. To remove them: ${CLI} tidy --idle-agents --apply`);
    return;
  }
  const r = T.removeIdleAgentWorktrees(opts);
  console.log(`\nRemoved: ${r.removed.length}`);
  for (const x of r.removed) console.log(`  ${x.kind}: ${x.name}`);
  if (r.stopped) {
    console.log(`\nSTOPPED: ${r.stopped}. Check the shared folders (${(CONFIG.sharedLinks ?? ['node_modules']).join(', ')}) in the main checkout.`);
    process.exit(1);
  }
}

export async function cmdTidy() {
  if (a.includes('--scratch')) return tidyScratch(a.includes('--apply'));
  if (a.includes('--idle-agents')) return tidyIdleAgents(a.includes('--apply'));
  // TIDY-LOCK-1: the detached child a merge starts (lib/tidy.js startAutoSweep); its marker was written by the parent.
  if (a.includes('--auto-sweep')) {
    for (const line of T.runAutoSweep(tidyOptions({ unlockAgentLocked: true, stateTasks: stateTasks() }))) console.log(line);
    return;
  }
  const execute = a.includes('--execute');
  // TIDY-LOCK-1: a worktree kept only by Claude Code's agent lock may go (a manual lock always stays).
  const unlockAgentLocked = a.includes('--unlock-agent-locked');
  if (a.includes('--worktree')) return tidyOne(a[a.indexOf('--worktree') + 1], execute, unlockAgentLocked);
  const demo = a.includes('--demo');
  const yes = a.includes('--yes');
  // TIDY-FAST-1: no folder sizes by default (a walk of up to 400k files per worktree); --sizes asks for them.
  // CANCEL-BRANCH-1: finished also looks at the branches of done and cancelled tasks.
  const picture = T.scan(tidyOptions({ sizes: a.includes('--sizes'), unlockAgentLocked, stateTasks: stateTasks(), finished: true }));
  if (a.includes('--json')) {
    console.log(JSON.stringify(picture, null, 2));
    return;
  }
  printPicture(picture, { demo, sizes: a.includes('--sizes') });
  if (!execute) {
    console.log(`\nNothing was changed. To remove what can go: ${CLI} tidy --execute${picture.totals.demos ? ` (demo folders: ${CLI} tidy --demo --execute)` : ''}`);
    return;
  }
  const count = demo ? picture.totals.demos : picture.totals.worktrees + picture.totals.branches + (picture.totals.stateFiles ?? 0);
  if (!count) {
    console.log('\nNothing to remove.');
    return;
  }
  const what = demo
    ? `${picture.totals.demos} demo folder(s)`
    : `${picture.totals.worktrees} worktree(s) and ${picture.totals.branches} branch(es) with no worktree, plus the branches of the removed worktrees (git branch -d; -D only for a done or cancelled task's branch whose commits are all on ${BASE})` +
      `${picture.totals.stateFiles ? `, and ${picture.totals.stateFiles} leftover state file(s) or empty lock folder(s)` : ''}`;
  if (!yes) {
    if (!process.stdin.isTTY) {
      console.log(`\nNothing was deleted: there is no terminal to ask in. Add --yes to remove ${what}.`);
      return;
    }
    if (!(await askYes(`\nRemove ${what}? This cannot be undone.`))) {
      console.log('Nothing was deleted.');
      return;
    }
  }
  const r = T.execute(tidyOptions({ demo, unlockAgentLocked, stateTasks: stateTasks(), finished: true }));
  console.log(`\nRemoved: ${r.removed.length}`);
  for (const x of r.removed) console.log(`  ${x.kind}: ${x.name}`);
  console.log(`Kept: ${r.skipped.length}`);
  for (const x of r.skipped) console.log(`  ${x.kind}: ${x.name}: ${x.reason}`);
  if (r.stopped) {
    console.log(`\nSTOPPED: ${r.stopped}. Check the shared folders (${(CONFIG.sharedLinks ?? ['node_modules']).join(', ')}) in the main checkout.`);
    process.exit(1);
  }
}

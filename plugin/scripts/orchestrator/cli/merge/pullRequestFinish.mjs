// =============================================================
// cli/merge/pullRequestFinish.mjs: `ravenseat merge <id>` on a task that has a pull request. GitHub is asked once, by its
// number: open and closed are one line each, and a merged one finishes the task (the record, done, the cleanup, fill).
//
// The proof of a merge is two things: GitHub says merged, and the base fetched just now holds the merge commit. Ancestry
// of the branch is none, since a squash or a rebase leaves its commits outside. Without both, nothing is changed. A run
// that was cut off is finished by running it again.
//
// Used by: cli/merge.mjs (cmdMerge). Tested in tests/orchestrator/__tests__/prFlowFinish.test.ts.
// =============================================================

import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { a, BASE, branchFor, CLI, CONFIG, die, FOLDER, edit, git, GIT_ROOT, HERE, L, positional, read, require, TK, TRACK_BASE } from '../context.mjs';
import { fetchBase } from '../autoPush.mjs';
import { ghRunner } from '../ghRun.mjs';
import { refuseOutside } from '../ghWrite.mjs';
import { followFetched } from '../sync.mjs';
import { logTime, namedScratch, reviewerFindingsLines, reviewReportsFor } from '../tracks.mjs';
import { editWithReviewStart, qaAfterMergeStep, tidyAfterMerge } from './afterMerge.mjs';
import { STEP_CAP_SEC, stopOnDrift } from './evidence.mjs';
import { takeMergeLock } from './lock.mjs';
import { bringWiringHome, ghTrouble, LABEL } from './pullRequest.mjs';

const CONTROLS = require('./lib/controls.js');
const PRF = require('./lib/pullRequest.js');

const taskOf = (id) => read().tasks.find((x) => x.id === id);

/** One ravenseat step as a child with an end, as the local merge runs done and fill. */
function step(args) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'queue.mjs'), ...args], {
    cwd: GIT_ROOT, encoding: 'utf8', windowsHide: true, timeout: STEP_CAP_SEC * 1000, maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: !r.error && r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n(${r.error.message})` : ''}`.trim() };
}

/** What the pull request changed: { name, diffLines }, null where git can not tell (GitHub's own head may not be here). */
function changedBy(pr, mergeCommit) {
  const head = [pr.head, pr.delivered].find((s) => s && git(['rev-parse', '-q', '--verify', `${s}^{commit}`]));
  if (!head) return { name: null, diffLines: null };
  const range = `${mergeCommit}^1...${head}`;
  return { name: git(['diff', '--name-only', range, '--']), diffLines: TK.diffLinesFromShortstat(git(['diff', '--shortstat', range, '--'])) };
}

/** What the delivered work was checked by before it was sent (lib/controls.js). */
function verificationOf(o) {
  const gate = o.pr.gate;
  return CONTROLS.verification({
    noVerdict: gate === 'unfinished' ? 'they stopped at the time limit before the pull request was sent' : null,
    quickGates: !['red', 'off'].includes(gate) && CONTROLS.commandsOf(CONFIG.gates?.quick).length > 0,
    doneCommand: !!o.done_when,
    reviewed: require('./lib/queueHelpers.js').agentReviewed(o, reviewerFindingsLines(o), { tip: o.pr.delivered ?? o.pr.head, reports: () => reviewReportsFor(o) }),
  });
}

/** Merged on GitHub: the proof on the fetched base, then the record, done, the cleanup and fill. */
function finishMerged({ id, branch, view }) {
  const lock = takeMergeLock(id, { resume: false });
  // The answer was read before the lock: another run may have finished the task meanwhile.
  const o = taskOf(id);
  if (o?.status !== 'review' || !o.pr?.number) {
    lock.release();
    return void console.log(`${LABEL}: ${id} is ${o?.status ?? 'gone'} now, so there is nothing left to finish.`);
  }
  const url = o.pr.url;
  const baseName = PRF.baseName(CONFIG);
  if (view.base !== BASE) die(`${LABEL}: ${id}: ${url} was merged into ${view.base}, not ${BASE}, so ${id} is not done. Nothing was changed.`);
  const offline = fetchBase({ root: GIT_ROOT, folder: FOLDER, cfg: CONFIG });
  if (offline) die(`${LABEL}: ${id}: GitHub says ${url} is merged, but ${baseName} could not be fetched: ${offline}. ${id} stays in review; run ${CLI} merge ${id} again. Nothing was changed.`);
  if (git(['merge-base', '--is-ancestor', view.mergeCommit, TRACK_BASE]) === null)
    die(`${LABEL}: ${id}: GitHub says ${url} is merged, but ${baseName} does not hold its merge commit ${view.mergeCommit.slice(0, 12)}. ${id} stays in review; run ${CLI} merge ${id} again in a moment. Nothing was changed.`);

  const again = o.pr.state === 'merged';
  const followed = followFetched();
  if (followed) console.log(followed);
  const pr = PRF.seenRecord(o.pr, view, new Date().toISOString());
  const changed = changedBy({ ...pr, delivered: o.pr.delivered }, view.mergeCommit);
  const verified = verificationOf(o);
  editWithReviewStart(id, o, (queue, reviewStart) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (!t) return null;
    require('./lib/batchMerge.js').writeDoneRecord(t, { verified, commit: view.mergeCommit, resume: again, ...changed, reviewStart });
    t.pr = pr;
    return t;
  });
  if (!again) {
    logTime(id, 'pr-merged', `#${pr.number}, ${view.mergeCommit.slice(0, 12)}`);
    require('./lib/lifecycle.js').emit('after.merge', { task: { id, title: o.title, class: o.class, branch, mergeSha: view.mergeCommit, files: o.owned_files ?? [] } });
  }
  const done = step(['set', id, 'done', '--remark', `merged on GitHub as #${pr.number} (${view.mergeCommit.slice(0, 12)})`, ...reviewerFindingsLines(o).flatMap((l) => ['--findings', l])]);
  if (!done.ok) {
    const { MERGED_ACTION_EXIT } = require('./lib/mergedExit.js');
    if (done.out) console.log(done.out.split('\n').map((l) => `  | ${l}`).join('\n'));
    console.log(
      `MERGED ON GITHUB ${id}: ${url} is in ${baseName}; open items stop done (exit ${MERGED_ACTION_EXIT}, action needed, not a failed merge). ` +
        `Close them, then ${CLI} merge ${id} finishes it.`,
    );
    process.exit(MERGED_ACTION_EXIT);
  }
  lock.release();
  console.log(`MERGED ON GITHUB ${id}: ${url} is in ${baseName} as ${view.mergeCommit.slice(0, 12)}; ${id} is done.`);
  tidyAfterMerge(branch, { resume: true, start: o.head_start });
  console.log(CONTROLS.verificationLine(verified, { quiet: require('./lib/guidance.js').isQuiet(read()), cli: CLI }));
  qaAfterMergeStep();
  if (a.includes('--without-fill')) return;
  const fill = step(['fill', ...(namedScratch() ? ['--scratchpad', namedScratch()] : [])]);
  if (fill.out) console.log(fill.out);
  if (!fill.ok) {
    console.log(`${id} is done; only fill did not start new tracks. Next: ${CLI} fill, when its cause is fixed.`);
    process.exit(1);
  }
  const reminder = L.startReminderLine(L.filledSummary(fill.out));
  if (reminder) console.log(reminder);
}

/**
 * The step before the checks of `merge <id>`. True when it handled the call: the pull request is merged, or it is open or
 * closed and the branch has nothing new. False: the task has none, or a fix round has new commits to send.
 */
export async function finishPullRequest() {
  const id = positional(1, ['--scratchpad', '--done-cwd', '--by', '--session', '--owner-said', '--reading'])[0];
  const o = id ? taskOf(id) : null;
  if (o?.status !== 'review' || !o.pr?.number || PRF.configStop(CONFIG, CLI)) return false;
  refuseOutside(LABEL);
  stopOnDrift(`${CLI} merge ${id}`);
  const r = (await ghRunner())(['pr', 'view', String(o.pr.number), '--repo', o.pr.repo, '--json', PRF.VIEW_FIELDS]);
  const view = r.code === 0 ? PRF.viewOf(r.out, o.pr.number) : null;
  if (!view) {
    const why = r.code === 0 ? `GitHub's answer about ${o.pr.url} could not be read` : ghTrouble(r, o.pr.repo);
    die(`${LABEL}: ${id}: ${why}, then ${CLI} merge ${id} again. ${PRF.lastKnown(o.pr)}`);
  }
  const branch = o.branch || branchFor(id);
  bringWiringHome({ branch, pr: o.pr });
  if (view.state === 'merged') {
    finishMerged({ id, branch, view });
    return true;
  }
  edit((queue) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t?.pr?.number === o.pr.number) t.pr = PRF.seenRecord(t.pr, view, new Date().toISOString());
  });
  const tip = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  if (tip && !PRF.isSent({ pr: { ...o.pr, state: view.state } }, tip)) return false;
  if (view.state === 'closed') die(PRF.closedLine(o, CLI));
  console.log(PRF.openLine(o, view));
  return true;
}

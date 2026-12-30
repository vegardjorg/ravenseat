// =============================================================
// machineHold.js: work built on another machine is merged only after the owner's own yes (MACH-MERGE-1).
//
// Why: an agent on another machine runs without Ravenseat's guards, so the owner decided that its merge is the owner's
// call, whatever tracks.autoMerge says. A task counts as built elsewhere when any of its attempts has launched.machine,
// also after fix rounds here: the first round's commits are still in the branch.
//
// The rule: receive opens one question, <task id>.machine-merge, with the choices Merge and Do not merge. Only the
// answer Merge, recorded as the owner's, lets a merge through. No question, no answer, another answer or an answer
// somebody else recorded all stop it, so a queue that lost the question never merges by accident.
//
// The question carries `opened_by`, which only receive writes: `ravenseat question` rebuilds a question from its own
// fields and drops it. So an answer to a text somebody else wrote under this id is never the yes; receive asks again.
//
// The hold follows the commits: tipStop stops a merge that brings in such a task's tip under any other name.
//
// Used by: cli/merge/receive.mjs (openIn), cli/merge/mergeChecks.mjs and cli/merge.mjs (mergeStop: merge, --dry,
//   --resume and --batch; tipStop: --batch), merge-track.mjs (both, the merge itself), lib/trackLauncher.js launcherHold (the automatic merges), cli/runOnce.mjs, cli/pulse/act.mjs.
// Pure. Tested in: lib/__tests__/machineHold.test.ts, __tests__/queueAttemptReceive.test.ts.
// =============================================================
'use strict';

const MERGE = 'Merge';
const DO_NOT_MERGE = 'Do not merge';
const OPENED_BY = 'receive';
/** The names `start --machine` takes; anything else in the field is not printed. */
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * The machine a round of this task ran on (the newest one), or null when every round ran here. A start that was cut off
 * counts too: MACH-START-1 writes launched.machine on the attempt before the launch, in the same edit as launcher_started,
 * so the attempt's state is not asked.
 */
function machineOf(task) {
  const list = Array.isArray(task?.attempts) ? task.attempts : [];
  const name = list.map((x) => x?.launched?.machine).filter(Boolean).at(-1);
  if (!name) return null;
  return NAME.test(String(name)) ? String(name) : 'another machine';
}

/** The id of the task's merge question. */
const questionId = (taskId) => `${taskId}.machine-merge`;

/** The question as receive writes it (the shape of the merge hook's hold in cli/merge/afterMerge.mjs). */
function questionFor(task, now) {
  return {
    type: 'question',
    text: `Merge ${task.id}? It was built on another machine (${machineOf(task)}).`,
    recommendation: MERGE,
    context:
      `The agent there ran without Ravenseat's guards, so the merge is yours to decide. The gates and the review run here, ` +
      `on the branch that came home. Read what they say about ${task.id} before you answer.`,
    category: 'security',
    choices: [MERGE, DO_NOT_MERGE],
    if_yes: `${task.id} is merged like any other task once its gates and review are done.`,
    if_no: `${task.id} stays in review and nothing merges it until you change the answer.`,
    opened_by: OPENED_BY,
    added_at: now,
  };
}

/**
 * Is this resolution recorded as the owner's own? The exact names, as the owner log reads them (lib/ownerLog.js): a row
 * under another spelling is not checked there. Never one whose owner line the guard did not find in the chat, or that has
 * a text in brackets for a line nobody knows (lib/doneCheck.js lineUnknown): that is an agent's word.
 */
function byOwner(resolution) {
  if (!require('./ownerLog.js').OWNER_BY.has(resolution?.by)) return false;
  return !resolution.owner_said_unverified && !/^\s*\[/.test(String(resolution.owner_said ?? ''));
}

/**
 * Is this resolution the owner's yes: the choice Merge, recorded as the owner's? A note may take the yes back, so with one
 * it counts only when the note is a plain yes, as for every merge question (logic/conflicts.js answerHold).
 */
function ownerYes(resolution) {
  const said = String(resolution?.answer ?? '').trim();
  const [, main, note] = /^(.+?) \(note: (.*)\)$/s.exec(said) ?? [null, said, null];
  return byOwner(resolution) && main.toLowerCase() === MERGE.toLowerCase() && (note === null || require('./doneCheck.js').plainYes(note));
}

/**
 * Opens the question for a task built elsewhere and puts it on merge_waiting_on (both changed in place). One that is
 * there stays, with its answer. One that is gone, or that receive did not write, is written anew without its old answer:
 * that answer was to a text nobody can see now.
 * @returns {boolean} true when the task is built elsewhere
 */
function openIn(queue, task, now = new Date().toISOString()) {
  if (!machineOf(task)) return false;
  const id = questionId(task.id);
  if (queue.question?.[id]?.opened_by !== OPENED_BY) {
    queue.question = { ...(queue.question ?? {}), [id]: questionFor(task, now) };
    queue.resolved = (queue.resolved ?? []).filter((x) => x !== id);
    if (queue.resolutions?.[id]) {
      queue.resolutions = { ...queue.resolutions };
      delete queue.resolutions[id];
    }
  }
  task.merge_waiting_on = [...new Set([...(task.merge_waiting_on ?? []), id])];
  return true;
}

/**
 * Why this task may not be merged, or null: it was built here, or the owner said yes. One line, with the way on.
 * @param {object|null} task @param {{ question?: object, resolved?: string[], resolutions?: object }|null} queue none
 *   given: no yes can be read, so a task built elsewhere is stopped
 */
function mergeStop(task, queue, { cli = 'ravenseat' } = {}) {
  const machine = machineOf(task);
  if (!machine) return null;
  const id = questionId(task.id);
  const built = `${task.id} was built on another machine (${machine})`;
  if (queue?.question?.[id]?.opened_by !== OPENED_BY)
    return `${built}, and the question that asks the owner about the merge (${id}) is missing. Run ${cli} receive ${task.id} again: it asks`;
  const resolution = (queue.resolved ?? []).includes(id) ? queue.resolutions?.[id] : null;
  if (ownerYes(resolution)) return null;
  const say = `${cli} resolve ${id} --choice 1 --by owner ${require('./ownedFilesAdd.js').OWNER_SAID}`;
  if (resolution?.answer == null) return `${built} and waits for the owner's answer to ${id}. On the owner's yes: ${say}`;
  const answer = String(resolution.answer).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!byOwner(resolution))
    return `${built}, and the answer to ${id} ("${answer}") is not recorded as the owner's own, so it does not count. On the owner's yes: ${say}`;
  return `${built}, and the owner's answer to ${id} is "${answer}". If the owner changes it to Merge: ${say}`;
}

/**
 * mergeStop for the commits themselves: why `tip` may not be merged into `base`, or null. It stops when the commits the
 * merge brings in hold the tip of a task that mergeStop stops: its branch as it is now, or a tip receive took. So the
 * name the merge was given (a sha, another spelling, another task's branch) does not matter, and what the base has
 * already stops nothing. Git is asked only when such a task exists; a git that fails stops the merge.
 * @param {string} tip a commit @param {{ tasks?: object[] }|null} queue
 * @param {{ git: (args: string[]) => { code: number, out: string }, base: string, branchOf: (task: object) => string, cli?: string }} x
 */
function tipStop(tip, queue, { git, base, branchOf, cli = 'ravenseat' }) {
  const held = (queue?.tasks ?? []).map((task) => ({ task, stop: mergeStop(task, queue, { cli }) })).filter((x) => x.stop);
  if (!held.length) return null;
  const refOf = (task) => `refs/heads/${branchOf(task)}`;
  const refs = git(['for-each-ref', '--format=%(objectname) %(refname)', ...held.map((x) => refOf(x.task))]);
  const list = refs.code === 0 ? git(['rev-list', `${base}..${tip}`]) : refs;
  if (list.code !== 0)
    return `git could not say whether the commits to merge hold the work of ${held.map((x) => x.task.id).join(', ')}, built on another machine and without the owner's yes`;
  const incoming = new Set(String(list.out).split(/\r?\n/).filter(Boolean));
  const tipOf = new Map(String(refs.out).split(/\r?\n/).filter(Boolean).map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]));
  const hit = held.find(({ task }) => [tipOf.get(refOf(task)), ...(task.attempts ?? []).map((x) => x?.delivered_sha)].some((sha) => incoming.has(sha)));
  return hit ? `the commits to merge hold the work of ${hit.task.id}. ${hit.stop}` : null;
}

module.exports = { MERGE, DO_NOT_MERGE, machineOf, questionId, questionFor, ownerYes, openIn, mergeStop, tipStop };

// =============================================================
// trackClock.js: the line a track sees from its own ravenseat calls, "Time: 42 of about 90 min".
//
// Why: an agent has no clock of its own, so it cannot tell a short task from one that has run long. Information only:
// never a stop, a warning or a question, and an error gives no line.
//
// Used by: cli/gates/precheck.mjs, cli/heavy.mjs, cli/view.mjs, prepare-track.mjs.
// =============================================================
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/**
 * The line for a running task, or null when its start or its estimate is unknown. A later round counts from its own
 * start (the newest `resumed` time). A task without content_min has no estimate here: estimate() would guess 30. Pure.
 */
function timeLine(task, now = Date.now()) {
  if (task?.status !== 'running' || !(Number(task.content_min) > 0)) return null;
  const { resumedMs } = require('./logic/resume.js');
  const starts = [Date.parse(task.started ?? ''), resumedMs(task)].filter(Number.isFinite);
  if (!starts.length) return null;
  const used = Math.max(0, Math.floor((now - Math.max(...starts)) / 60_000));
  return `Time: ${used} of about ${require('./logic/base.js').estimate(task)} min`;
}

/** The branch checked out in `cwd`, or null. */
function branchOf(cwd) {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The tasks in the queue file. */
function readTasks() {
  const file = path.join(require('./queueConfig.js').dataFolder(), 'queue.json');
  return require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8')).tasks;
}

/** timeLine for the task whose queue branch is checked out in `cwd`; null on any other branch and on any error. */
function timeLineHere({ cwd, prefix, now = Date.now(), branch = branchOf, tasks = readTasks }) {
  try {
    const id = require('./timeLogRows.js').trackFromBranch(branch(cwd), prefix);
    return id ? timeLine(tasks().find((o) => o.id === id), now) : null;
  } catch {
    return null; // error-ignored: the line is only information
  }
}

module.exports = { timeLine, timeLineHere };

// =============================================================
// cli/bisect.mjs: `ravenseat bisect --cmd "<command>" [--good <rev>] [--bad <rev>] [--timeout <sec>] [--no-link] [--json]`
// (GIT-BISECT-1). First-parent bisect of the base branch in a staging copy, naming the queue task whose merge broke
// the command and printing its `ravenseat undo <id>` line. The rules and the git work are in lib/bisect.js; here the
// arguments, the queue's tasks (with the archive) and the output. The main checkout is only read.
// Exit: 0 a culprit named, 1 no culprit (the reason is printed).
// Used by: queue.mjs (dispatch `bisect`). Tested in: __tests__/queueUndoMerge.test.ts, lib/__tests__/bisect.test.ts.
// =============================================================

import { a, BASE, CLI, die, GIT_ROOT, PREFIX, readQueueForPlan, require, val } from './context.mjs';

const B = require('./lib/bisect.js');

export function cmdBisect() {
  const cmd = val('--cmd');
  if (!cmd)
    die(
      `Usage: ${CLI} bisect --cmd "<command>" [--good <rev>] [--bad <rev>] [--timeout <sec>] [--no-link] [--json]\n` +
        `Runs git bisect --first-parent on ${BASE} in a staging copy (never the main checkout): the command must be green ` +
        `(exit 0) on the good end and red on the bad end; exit 125 skips a commit. Default bad end: ${BASE}; default good ` +
        `end: ${B.DEFAULT_BACK} first-parent commits back. Names the task whose merge broke it and prints ${CLI} undo <id>.`,
    );
  const json = a.includes('--json');
  const timeout = Number(val('--timeout'));
  let tasks = [];
  try {
    tasks = readQueueForPlan()?.tasks ?? [];
  } catch {
    tasks = []; // error-ignored: without the queue the culprit is still named by its merge subject
  }
  const r = B.runBisect({
    gitRoot: GIT_ROOT,
    cmd,
    base: BASE,
    good: val('--good') ?? null,
    bad: val('--bad') ?? null,
    tasks,
    prefix: PREFIX,
    link: a.includes('--no-link') ? [] : ['node_modules'],
    timeoutSec: Number.isFinite(timeout) && timeout > 0 ? timeout : 1800,
    onStep: json ? () => {} : (line) => console.log(line),
  });
  if (json) console.log(JSON.stringify({ ...r, undo: r.ok && r.culprit ? `${CLI} undo ${r.culprit.id}` : null }));
  else for (const line of B.resultLines(r, { cli: CLI })) console.log(line);
  process.exitCode = r.ok ? 0 : 1;
}

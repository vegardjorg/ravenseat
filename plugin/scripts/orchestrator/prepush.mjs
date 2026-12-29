// =============================================================
// prepush.mjs (`ravenseat prepush`): runs the project's pre-push command (push.prepush in queue.config.json) on the
// committed tip and records the result for the push verdict (lib/prepushEvidence.js; PREPUSH-1, owner 15.12).
//
//   ravenseat prepush        run push.prepush in the main tree, at most push.prepushTimeoutSec (default 600 s)
//
// Exit: the command's exit code (0 green); 2 when push.prepush is not set, the tree is dirty, or HEAD moved during the
// run (nothing is recorded then). A time-out ends the command's whole process tree and is recorded red. push-check stays read-only: it only reads the record.
// =============================================================
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { config, dataFolder } = require('./lib/queueConfig.js');
require('./lib/queueConfig.js').stopIfConfigUnreadable();
const PE = require('./lib/prepushEvidence.js');

const K = config();
const root = process.env.QUEUE_GIT ?? K.root;
const git = (args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};
const head = () => git(['rev-parse', 'HEAD'])?.trim() || null;
const dirty = () => {
  const out = git(['status', '--porcelain', '--untracked-files=all']);
  return out === null ? null : PE.dirtyPaths(out);
};

function main() {
  const command = PE.commandOf(K);
  if (!command) {
    console.error('pre-push: not set up: push.prepush in queue.config.json names the command to run (for example "npm run prepush")');
    return 2;
  }
  const sha = head();
  const before = dirty();
  if (!sha || before === null) {
    console.error(`pre-push: git cannot read the tip or the status of ${root}`);
    return 2;
  }
  if (before.length) {
    console.error(PE.dirtyLine(before));
    return 2;
  }
  const limit = PE.timeoutSecOf(K);
  const startedAt = new Date().toISOString();
  console.log(`pre-push: ${command} on ${sha.slice(0, 8)} (time limit ${limit} s)`);
  const t0 = Date.now();
  // At the limit the whole process tree ends (lib/treeRun.js): spawnSync's own time-out ends only the shell, and the tests
  // under it ran on beside the next try. The output still goes straight to the terminal.
  const live = (file, args, o) => spawnSync(file, args, { ...o, stdio: ['ignore', 'inherit', 'inherit', 'pipe'] });
  const r = require('./lib/treeRun.js').runBounded(command, { cwd: root, timeoutMs: limit * 1000, spawn: live });
  const sec = Math.round((Date.now() - t0) / 100) / 10;
  const timedOut = r.timedOut;
  const exit = timedOut ? null : r.error ? r.status || 1 : r.status ?? 1;
  // The run must have tested exactly this tip: a commit or a file change during it makes the record worthless.
  const after = dirty();
  if (head() !== sha || after === null || after.length) {
    console.error(`pre-push: the tip or the tree changed during the run; nothing recorded. ${after?.length ? PE.dirtyLine(after) : ''}`.trim());
    return 2;
  }
  const ok = !timedOut && exit === 0;
  PE.write(dataFolder(), { sha, ok, exit, timedOut, command, startedAt, sec });
  console.log(ok ? `pre-push: GREEN on ${sha.slice(0, 8)} in ${sec} s (recorded)` : `pre-push: RED on ${sha.slice(0, 8)} (${timedOut ? `timed out after ${limit} s` : `exit ${exit}`}; recorded)`);
  return ok ? 0 : exit || 1;
}

process.exitCode = main();

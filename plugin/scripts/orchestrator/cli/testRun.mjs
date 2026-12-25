// =============================================================
// cli/testRun.mjs: `ravenseat test <id> <files...>`: runs the project's test runner on named test files in a task's
// worktree, through the heavy slot, from any folder of the project. Also the worktree lookup `gates.mjs --in <id>` uses.
//
// Why (PERM-2, plans/orchestrator-permissions-2026-12-07.md section 7, layer B): the orchestrator checked a track with
// `cd <worktree> && ravenseat heavy -- npx vitest run <files>` (61 `cd` outside the working folders and 140 raw vitest
// calls in three transcripts). Such a line never matches a safe permission rule, and `ravenseat heavy` runs any command,
// so it must never get an allow rule. A narrow command can: this one runs only the configured runner, only on files that
// exist inside the task's worktree, and only names a shell cannot read as anything else.
//
//   ravenseat test <id> a.test.ts [b.test.ts ...]
//
// The runner is config().tests.runFiles, a shell line such as `npx vitest run {files}`: {files} is replaced by the files
// (space separated), and without {files} they are appended. Not set: exit 1 with the setting to set; nothing runs.
// Each file is relative to the worktree root (on Windows a backslash counts as a slash), must match [A-Za-z0-9._/@-]+,
// must not start with / or hold a `..` part, must resolve (links followed) inside the worktree, and must be a file.
// No files: refused, because the whole suite is the quick gate's job (`ravenseat gates --quick --in <id>`).
// The worktree is found the way receive finds it (cli/merge/evidence.mjs trackCwd, lib/doneCheck.js trackWorktree):
// the task's branch (its `branch`, else <branchPrefix><id>) checked out, else a worktree detached at the branch's tip.
// The main checkout is refused even when it has the branch checked out (no track evidence from the main tree).
// A file name may not start with "-" (it would reach the runner as an option).
// The run is `queue.mjs heavy -- <line>` with the worktree as its folder, so it waits for a slot of the machine queue
// (lib/gateQueue.js), gets its own temp folder and the short output, exactly as `ravenseat heavy` does by hand.
// From a track's worktree a long run waits in steps, as heavy does: RUNNING with the next command, then the run's own
// exit code (lib/waitMode.js; this file runs in the detached runner and sees no difference).
// Exit codes: the runner's (through heavy); 1 refused (unknown task, no worktree, a bad file, no runner set); 2 usage.
// Used by: queue.mjs (dispatch `test`) and gates.mjs (--in). Tested in: lib/__tests__/testRun.test.ts and
// __tests__/gateInFlow.test.ts.
// =============================================================

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
/** The orchestrator scripts' folder (queue.mjs, lib/). */
const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The setting that names the runner. */
export const RUN_FILES_KEY = 'tests.runFiles';
/** The characters a test file name may hold. */
export const SAFE_FILE = /^[A-Za-z0-9._/@-]+$/;
/** A task id as the queue writes them. */
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

/**
 * The worktree of task `id`, pure. `tasks` = queue.json's tasks, `porcelain` = `git worktree list --porcelain`,
 * `tipOf(branch)` = the branch's tip sha or null. { folder, branch } or { error } (one line why).
 * @param {{ tasks: Array<{ id?: string, branch?: string }>, id: string, prefix?: string, porcelain: string, tipOf: (b: string) => string|null }} o
 */
export function findTrackWorktree({ tasks, id, prefix = 'queue/', porcelain, tipOf }) {
  const key = String(id ?? '').trim();
  if (!key || !SAFE_ID.test(key)) return { error: `"${key}" is not a task id.` };
  const task = (Array.isArray(tasks) ? tasks : []).find((t) => t && t.id === key);
  if (!task) return { error: `Unknown task ${key}: it is not in the queue.` };
  const branch = typeof task.branch === 'string' && task.branch ? task.branch : `${prefix}${key}`;
  const found = require('../lib/doneCheck.js').trackWorktree(porcelain, branch, tipOf(branch));
  if (!found) return { error: `Task ${key} has no worktree: no worktree has ${branch} checked out or sits at its tip.` };
  const folder = path.resolve(found.path);
  // The main checkout (the first porcelain block) is never a track's worktree: a run there with --in would count as the
  // main tree's run and write gate evidence without --evidence (review PERM-2 M1).
  const main = mainCheckout(porcelain);
  if (main && sameFolder(main, folder))
    return { error: `Task ${key}'s branch ${branch} is checked out in the main checkout ${folder}, not in a track worktree; refused.` };
  return { folder, branch, detached: found.detached };
}

/** The main checkout's folder: the `worktree` line of the first porcelain block, or null. */
function mainCheckout(porcelain) {
  const first = String(porcelain ?? '').split(/\r?\n/).find((l) => l.startsWith('worktree '));
  return first ? path.resolve(first.slice('worktree '.length)) : null;
}

/** Whether two resolved folders are the same (case-insensitive on Windows). */
function sameFolder(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The real path of `p`, or null when it does not exist. */
function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * The files checked against the worktree `folder`: { files } (repo-relative, forward slashes) or { error } (the first
 * bad one and why). `platform` decides whether a backslash counts as a slash.
 * @param {string} folder
 * @param {string[]} files
 * @param {{ platform?: string }} [o]
 */
export function checkFiles(folder, files, { platform = process.platform } = {}) {
  const root = realOrNull(folder);
  if (!root) return { error: `The worktree ${folder} does not exist.` };
  const out = [];
  for (const raw of files) {
    const f = platform === 'win32' ? String(raw).replace(/\\/g, '/') : String(raw);
    if (!SAFE_FILE.test(f)) return { error: `Refused "${raw}": a test file name may only hold letters, digits and . _ / @ -.` };
    // A leading "-" would reach the runner as an option (review PERM-2 L2).
    if (f.startsWith('-')) return { error: `Refused "${raw}": a test file name may not start with "-" (the runner would read it as an option).` };
    if (f.startsWith('/') || f.split('/').includes('..')) return { error: `Refused "${raw}": give the path relative to the worktree root, without "..".` };
    const real = realOrNull(path.resolve(root, f));
    if (!real) return { error: `Refused "${raw}": no such file in ${root}.` };
    const rel = path.relative(root, real);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return { error: `Refused "${raw}": it resolves outside the worktree ${root}.` };
    if (!fs.statSync(real).isFile()) return { error: `Refused "${raw}": not a file.` };
    out.push(f);
  }
  return { files: out };
}

/** The shell line: {files} replaced by the files, or the files appended. Null when the runner is not set. */
export function runLine(runner, files) {
  const r = typeof runner === 'string' ? runner.trim() : '';
  if (!r) return null;
  const list = files.join(' ');
  return r.includes('{files}') ? r.split('{files}').join(list) : `${r} ${list}`;
}

/** The argv that runs `line` through the heavy slot (queue.mjs heavy -- <line>). */
export function heavyArgv(line, here = HERE) {
  return [path.join(here, 'queue.mjs'), 'heavy', '--', line];
}

/**
 * Task `id`'s worktree from the real queue and git: { folder, branch } or { error }. `config` = lib/queueConfig.js
 * config(); the queue is <dataFolder>/queue.json, git runs in QUEUE_GIT or the project root.
 */
export function trackFolder(id, config = require('../lib/queueConfig.js').config()) {
  const KK = require('../lib/queueConfig.js');
  const file = path.join(KK.dataFolder(), 'queue.json');
  let tasks;
  try {
    tasks = JSON.parse(fs.readFileSync(file, 'utf8')).tasks;
  } catch (e) {
    return { error: `The queue cannot be read (${file}): ${e?.code ?? e?.message ?? e}.` };
  }
  const gitRoot = process.env.QUEUE_GIT ?? config.root;
  const git = (args) => {
    const r = spawnSync('git', ['-C', gitRoot, ...args], { encoding: 'utf8', windowsHide: true });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  return findTrackWorktree({
    tasks,
    id,
    prefix: config.branchPrefix ?? 'queue/',
    porcelain: git(['worktree', 'list', '--porcelain']) ?? '',
    tipOf: (b) => git(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]),
  });
}

/** `ravenseat test <id> <files...>`. */
export async function cmdTest(argv = process.argv.slice(3)) {
  const cli = require('../lib/projectRoot.js').cliCommand();
  const [id, ...files] = argv;
  if (!id || id.startsWith('-')) {
    console.error(`Use: ${cli} test <id> <test files...>   (runs ${RUN_FILES_KEY} on the files in the task's worktree, in a heavy slot)`);
    process.exit(2);
  }
  const KK = require('../lib/queueConfig.js');
  const config = KK.config();
  KK.stopIfConfigUnreadable(config);
  const runner = config.tests?.runFiles;
  if (typeof runner !== 'string' || !runner.trim()) {
    console.error(
      `No test runner is set: set ${RUN_FILES_KEY} in queue.config.json to the command that runs named test files, ` +
        'for example "npx vitest run {files}" ({files} = the files; without it they are appended). Nothing ran.',
    );
    process.exit(1);
  }
  if (!files.length) {
    console.error(`Refused: name the test files. The whole suite runs through the quick gate: ${cli} gates --quick --in ${id}`);
    process.exit(1);
  }
  const where = trackFolder(id, config);
  if (where.error) {
    console.error(where.error);
    process.exit(1);
  }
  const checked = checkFiles(where.folder, files);
  if (checked.error) {
    console.error(checked.error);
    process.exit(1);
  }
  const line = runLine(runner, checked.files);
  console.log(`test ${id}: ${line}   (in ${where.folder}${where.detached ? ', detached at the branch tip' : ''})`);
  const child = spawn(process.execPath, heavyArgv(line), { cwd: where.folder, stdio: 'inherit', env: process.env, windowsHide: true });
  const code = await new Promise((resolve) => {
    child.on('error', (e) => {
      console.error(`The test run could not start: ${e?.message ?? e}`);
      resolve(1);
    });
    child.on('exit', (c, signal) => resolve(c ?? (signal ? 130 : 1)));
  });
  process.exit(code);
}

// Started as a file of its own (`node cli/testRun.mjs <id> <files...>`, the tests): the same command.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await cmdTest(process.argv.slice(2));

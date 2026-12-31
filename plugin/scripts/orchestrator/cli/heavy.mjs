// =============================================================
// cli/heavy.mjs: `ravenseat heavy -- <command>`: runs a heavy command (a test suite, vitest, a red team run) in a slot
// of the machine queue (lib/gateQueue.js), so parallel tracks take turns instead of slowing each other into timeouts.
// Roadmap 0s V10; idea A in plans/coral-tester-ressurser-2026-11-17.md.
//
//   ravenseat heavy -- npm test
//   ravenseat heavy -- npx vitest run lib/__tests__/x.test.ts
//   ravenseat heavy -- "npm run test:changed -- main"
//
// What it does: waits for a free slot (one line says who it waits for and its place in line, as a gate run does), holds
// it with a heartbeat (gateQueue.staleMin), runs the command through the shell with its output passed through, frees
// the slot and exits with the command's exit code. Always heavy: unlike a gate run it does not look at the time log,
// the person or agent who wrapped the command already said it is heavy. Its class is base in the main checkout and
// track elsewhere (a receive run is never a heavy wrap), so a track's run never goes before the orchestrator's.
//   - The command gets QUEUE_GATE_QUEUE=off: a `ravenseat gates` inside it must not wait for the slot its parent holds.
//   - It runs under the guard of lib/treeRun.js: when this process dies without warning, the whole tree goes with it, and
//     the slot is taken over by the next run (the process is gone, or the heartbeat stops).
//   - Ctrl-C or a signal ends the command's tree, frees the slot and exits as the signal asks (130 on Windows).
//   - The gate queue off (gateQueue.enabled false, QUEUE_GATE_QUEUE=off), or a queue folder that cannot be used: the
//     command just runs, with one line saying so. Never a stuck command because of the queue.
//   - From a track, `ravenseat heavy` runs this command in the wait mode's detached runner and waits in slices
//     (lib/waitMode.js, HEAVY-WAIT-SLICES-1; ravenseat.mjs decides): this file sees no difference.
//   - No time budget of its own: the caller's (the Bash tool's timeout, or the wait mode's hard cap) applies. A command that is denied when run bare
//     is denied wrapped too: the push guard reads the words after `--` as a command of their own.
// The slot names the command (the first words, environment values masked) so doctor and the pulse check can show it.
// FR-22: the command gets its own temp folder (TEMP, TMP, TMPDIR; lib/gateTemp.js, as a gate run), removed when the run
// ends, so what tests leave there goes with it (06.12: tens of thousands of test folders filled the disk).
//
// FR-27: several words whose first is `node` run as argv without a shell; a line over the Windows limit (cmd.exe 8191,
// without a shell 32767) is refused before start with one line (length, limit, fix); a run cmd.exe rejected never ends 0.
// HEAVY-EXIT (10.12: `ravenseat heavy ./node_modules/.bin/vitest run ...` waited 53 minutes for a slot, then cmd.exe read
// `./node_modules/...` as the program `.` and nothing ran): a shell line whose first word is a program path (./x, ../x,
// a/b, C:/x) is checked before the slot. A path that does not exist is refused with exit 127 and one line; on Windows an
// existing one is passed to cmd.exe with backslashes (resolved, still through the shell: the .cmd shims in
// node_modules/.bin need cmd.exe, and cmd.exe finds them by PATHEXT). After the run, a first output line (stderr, or
// stdout when the line piped it) that is the shell's own "cannot start <program>" line (lib/gateBroken.js patterns) or
// its syntax error (lib/heavyCommand.js shellRejected) gets one line saying nothing ran, and such a run never ends 0.
// Exit codes: the command's, unchanged; 2 for a usage error (no `--` or no command) or a line too long to start; 127 for
// a program path that does not exist; 1 when the shell could not start the command yet the line ended 0.
// TOKEN-16: `ravenseat heavy --now -- npx vitest run <files>` (a targeted run: 1 to HC.TARGETED_MAX test files, the rule
// of lib/gateQueue.js isTargetedRun) takes no slot and no place in line (no fast lane), is ended after 20 min (NOW_LANE) and starts at once,
// with the same temp folder, tree guard, short output (lib/outputTrim.js) and exit code as any heavy run. --now on any
// other line is refused with exit 2 before anything starts (lib/heavyCommand.js nowPlan).
// SMALL8-REST-1: it leaves a row in <root>/now while it runs, a folder no lane reads, so it takes no place in anyone's line
// and only the cleanup of worktrees sees it (lib/tidy.js liveRuns). A row that cannot be written stops nothing. The row of
// a killed run goes when the next --now run starts.
// Used by: queue.mjs (dispatch). Tested in: __tests__/heavyFlow.test.ts and lib/__tests__/heavyCommand.test.ts.
// =============================================================

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, CONFIG, MAIN_TREE, PREFIX, require, ROOT } from './context.mjs';

const GQ = require('./lib/gateQueue.js');
const TR = require('./lib/treeRun.js');
const HC = require('./lib/heavyCommand.js');
const GT = require('./lib/gateTemp.js');
const GB = require('./lib/gateBroken.js');
const OT = require('./lib/outputTrim.js');
const { shownCommand } = require('./lib/waitMode.js');
const { hiddenWindowsEnv } = require('./lib/hideWindows.cjs');

const USE =
  'Use: ravenseat heavy [--verbose] [--now] -- <command>   (for example: ravenseat heavy -- npm test; default output is short, the full log is named on the last line; ' +
  '--now: a targeted run, npx vitest run <1 to 10 test files>, starts at once without a slot)';
/** The running command's output sink, so a signal can still print the short form (W8). */
let activeSink = null;

/**
 * A word as the shell reads it back as the same one word (the push guard read it as one), or null when the shell cannot
 * be given it safely. AUD-B3-6F (sec M2): it used to escape only the double quote as \", which cmd.exe does not read
 * as an escape, so a value with a " in it ended the quoted span there and its & or > ran. Now:
 *   - sh (not Windows): in '…', an apostrophe as '\'' (sh reads nothing inside '…');
 *   - cmd.exe (Windows): in "…", trailing backslashes doubled (so the program's argv parser does not read \" at the
 *     end); a word with a " of its own has no safe cmd.exe form and gives null (the caller refuses the line).
 */
export function shellWord(w, platform = process.platform) {
  const s = String(w);
  const win = platform === 'win32';
  // A backslash is plain only for cmd.exe; sh reads it as an escape. autonomi-RV12 (sec M2): a % is never plain for
  // cmd.exe, and has no safe form there either.
  if (win ? /^[\w@+=:,./\\-]+$/.test(s) : /^[\w@%+=:,./-]+$/.test(s)) return s;
  if (!win) return `'${s.replace(/'/g, "'\\''")}'`;
  // cmd.exe ends the line at a line break, even inside "…". H5 (review 17.12 21:38): it expands %VAR% and %VAR:~m,n%
  // before it reads quotes, bare or in "…", so a cut of a value that holds a " (NODE_OPTIONS) closed the span: no safe form.
  if (/["%\r\n]/.test(s)) return null;
  return `"${s.replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * The words after `--` as the one line heavy starts (pure). One word: a whole command line in quotes, run as it is.
 * Several through a shell: each word through shellWord; a word without a safe form gives { unsafe: word } (the caller
 * refuses the line with exit 2). Several without a shell (a `node` argv start): the words JSON-quoted, only for the
 * slot's display and the length check, since the argv goes to the program as it is.
 * @returns {{ line: string } | { unsafe: string }}
 */
export function heavyLine(words, { shell = true, platform = process.platform } = {}) {
  if (words.length === 1) return { line: String(words[0]) };
  const quoted = words.map((w) => shellWord(w, platform));
  const bad = shell ? words.findIndex((w, i) => quoted[i] === null) : -1;
  if (bad >= 0) return { unsafe: String(words[bad]) };
  return { line: quoted.map((q, i) => q ?? JSON.stringify(words[i])).join(' ') };
}

/**
 * WT-BUSY-1: the .claude/worktrees/ paths a whole command names, each from .claude on and once. The row's `command` is
 * cut (lib/waitMode.js shownCommand), so a path late in a long command is only here.
 */
export function worktreePaths(command) {
  return [...new Set(String(command).match(/\.claude[\\/]+worktrees[\\/]+[^\s"'`;|&<>()]+/gi) ?? [])];
}

/** The track of the current branch (queue/<id>), or null. */
function trackHere() {
  const r = spawnSync('git', ['-C', ROOT, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  const branch = r.status === 0 ? r.stdout.trim() : null;
  try {
    return require('./lib/timeLogRows.js').trackFromBranch(branch, PREFIX);
  } catch {
    return null;
  }
}

/** Is this a file (not a folder, not missing)? */
function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * HEAVY-EXIT: the shell line to start, its first program checked. A first word that is a program path (a slash, or on
 * Windows a backslash, in it) must name a file: on Windows the path itself or with a PATHEXT extension, as cmd.exe looks.
 * { command } with, on Windows, that word's slashes as backslashes (cmd.exe reads `./x` as the program `.`), or
 * { refused: { code: 127, line } } when the file is not there. Any other line comes back unchanged.
 * @param {string} command the shell line
 * @param {{ cwd?: string, platform?: string, env?: Record<string, string|undefined>, exists?: (p: string) => boolean }} [o]
 */
export function startLine(command, { cwd = process.cwd(), platform = process.platform, env = process.env, exists = isFile } = {}) {
  const line = String(command);
  const m = /^(\s*)(?:"([^"]+)"|([^\s"|;&<>()]+))/.exec(line);
  const word = m ? (m[2] ?? m[3]) : '';
  const win = platform === 'win32';
  // A word the shell expands (~, $VAR, %VAR%) or an env prefix (FOO=a/b) is not a literal path: leave it as typed (review M1).
  if (/^~|[$%=]/.test(word)) return { command: line };
  if (!word || !(win ? /[\\/]/ : /\//).test(word) || word.includes('://')) return { command: line };
  const pathApi = win ? path.win32 : path.posix;
  const file = pathApi.resolve(cwd, word);
  const exts = win ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [];
  if (![file, ...exts.map((e) => file + e.toLowerCase())].some((p) => exists(p))) {
    const tried = win ? ` (also with ${exts.map((e) => e.toLowerCase()).join(', ')})` : '';
    return {
      refused: {
        code: 127,
        line:
          `ravenseat heavy: ${word} is not there: no file ${file}${tried}, so nothing ran and no slot was taken. ` +
          'Check the path from the folder you run in, or start the runner by name (npx vitest run <files>).',
      },
    };
  }
  if (!win) return { command: line };
  const fixed = word.replace(/\//g, '\\');
  const start = m[1].length;
  const end = start + m[0].length - m[1].length;
  return { command: `${line.slice(0, start)}${m[2] != null ? `"${fixed}"` : fixed}${line.slice(end)}` };
}

/**
 * HEAVY-EXIT: did the shell fail to start the command? Read from the first line of the child's stderr, then of its
 * stdout (a line that piped 2>&1 into another program). The shell's syntax error (FR-27) or its "cannot start
 * <program>" line (sh not found, cmd.exe not recognized, PowerShell, spawn ENOENT: lib/gateBroken.js). Null when it ran.
 * Only the first line counts: a test run that prints such a line later did start.
 * @param {{ errHead?: string, outHead?: string }} heads the first few hundred characters of each stream
 * @returns {{ what: string, first: string } | null}
 */
export function notStarted({ errHead = '', outHead = '' } = {}) {
  for (const head of [errHead, outHead]) {
    const first = String(head ?? '').replace(/^\s+/, '').split(/\r?\n/)[0].trim();
    if (!first) continue;
    if (HC.shellRejected(first)) return { what: 'the command line', first };
    const [program] = GB.missingPrograms(`${first}\n`);
    if (program) return { what: program, first };
  }
  return null;
}

/**
 * Runs the command under the tree guard (guardArgs: TR.guardShellArgs or TR.guardExecArgs), output passed through.
 * Resolves to its exit code, unchanged (1 without one, and 1 when the shell could not start it or rejected the line
 * yet ended 0: FR-27, HEAVY-EXIT). `onOutput()` is called at each piece of output.
 */
function runCommand(guardArgs, onChild, tempDir, onOutput) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, guardArgs, {
      // DRIVE-CASE-1: an upper-case drive letter, so `ravenseat heavy -- npx vitest run` works from a c:\ folder.
      cwd: process.platform === 'win32' && /^[a-z]:/.test(process.cwd()) ? process.cwd()[0].toUpperCase() + process.cwd().slice(1) : process.cwd(),
      // Its own process group on POSIX (one killTree ends the guard and the command), outside this job on Windows.
      detached: true,
      windowsHide: true,
      // FR-22: TEMP, TMP and TMPDIR point at this run's own folder (lib/gateTemp.js), removed when the run ends.
      env: hiddenWindowsEnv(GT.withTemp({ ...process.env, QUEUE_GATE_QUEUE: 'off' }, tempDir)),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    onChild(child);
    const sink = OT.sink({ verbose: OT.verboseFlag(a.slice(1)) });
    activeSink = sink;
    let outStart = '';
    child.stdout.on('data', (d) => {
      onOutput();
      if (outStart.length < 400) outStart += String(d);
      sink.out(d);
    });
    let errStart = '';
    child.stderr.on('data', (d) => {
      onOutput();
      if (errStart.length < 400) errStart += String(d);
      sink.err(d);
    });
    child.on('error', (e) => {
      sink.end(1);
      process.stderr.write(`ravenseat heavy: ${e.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => {
      sink.end(code ?? 1);
      const failed = notStarted({ errHead: errStart, outHead: outStart });
      const exit = code ?? 1;
      if (!failed) return resolve(exit);
      const how = exit === 0 ? 'the line still ended 0, so this run is not green (exit 1)' : `exit ${exit}`;
      const what = failed.what === 'the command line' ? 'the shell rejected the command line' : `the shell could not start ${failed.what}`;
      process.stderr.write(`ravenseat heavy: ${what} ("${failed.first}"), so nothing ran: ${how}.\n`);
      resolve(exit === 0 ? 1 : exit);
    });
  });
}

/** `ravenseat heavy -- <command>` (the usage is at the top of queue.mjs and of this file). */
export async function cmdHeavy() {
  const args = a.slice(1);
  const at = args.indexOf('--');
  const words = at >= 0 ? args.slice(at + 1) : [];
  if (at < 0 || !words.length || !words.join('').trim()) {
    console.error(`ravenseat heavy: no command. ${USE}`);
    process.exit(2);
  }
  // Plain `node ...` argv starts without a shell; anything else through it. A line too long to start is refused
  // before a slot is taken, with its length, the limit and the fix (FR-27).
  const plan = HC.runPlan(words);
  // One word: a whole command line in quotes, run as it is. Several: joined back as the shell would read them.
  // AUD-B3-6F (sec M2): a word the shell cannot be given as the same one word is refused before anything starts.
  const joined = heavyLine(words, { shell: plan.shell });
  if ('unsafe' in joined) {
    console.error(
      `ravenseat heavy: the word ${JSON.stringify(joined.unsafe.slice(0, 60))} holds a double quote, a % or a line break, which cmd.exe ` +
        'cannot be given as one word, so nothing ran. Fix: drop the quote or % from the value, or pass the whole command as one quoted word.',
    );
    process.exit(2);
  }
  const asTyped = joined.line;
  // HEAVY-EXIT: a program path that is not there is refused before the slot; on Windows the path goes to cmd.exe with
  // backslashes. A `node` argv start has no shell to misread it.
  const start = plan.shell ? startLine(asTyped) : { command: asTyped };
  if (start.refused) {
    console.error(start.refused.line);
    process.exit(start.refused.code);
  }
  const { command } = start;
  const guardArgs = plan.shell ? TR.guardShellArgs(command) : TR.guardExecArgs(plan.args);
  const tooLong = plan.shell
    ? HC.lineCheck(command, { shell: true })
    : HC.lineCheck([process.execPath, ...guardArgs].join(' '), { shell: false });
  if (tooLong) {
    console.error(tooLong.line);
    process.exit(tooLong.code);
  }
  // TOKEN-16: --now starts a targeted run at once, without a slot; on any other line it is refused before the queue.
  const stop = GQ.targetedStop(words, HC.TARGETED_MAX);
  const now = HC.nowPlan({ now: HC.nowFlag(args), targeted: stop === null, stop });
  if (now.refused) {
    console.error(now.refused.line);
    process.exit(now.refused.code);
  }
  // On stderr as heavy's other lines: stdout is the command's own output.
  const time = require('./lib/trackClock.js').timeLineHere({ cwd: ROOT, prefix: PREFIX });
  if (time) console.error(time);

  const setup = GQ.setupFrom(CONFIG);
  const lane = GQ.heavyLane(words, setup);
  let slot = null;
  let beat = null;
  // REDTEAM-RETRY-1: the slot declares after how long without progress it is STUCK, so it notes its progress as a gate run does.
  let progress = null;
  let nowRow = null;
  let child = null;
  let tempDir = null;
  // FR-22: this run's temp folder goes with the slot (on exit and on a signal too). A link inside keeps it (gateTemp).
  const dropTemp = () => {
    if (!tempDir) return;
    const dir = tempDir;
    tempDir = null;
    if (GT.remove(dir).link) console.error(`TEMP: ${dir} was left in place: it holds a link, and removing through one can delete what it points at.`);
  };
  const release = () => {
    beat?.stop();
    beat = null;
    progress?.stop();
    progress = null;
    if (slot) GQ.release(slot);
    slot = null;
    GQ.leaveLine(nowRow);
    nowRow = null;
    dropTemp();
  };
  process.on('exit', release);
  const onSignal = (sig) => {
    if (child) TR.killTree(child.pid);
    activeSink?.end(130);
    release();
    if (process.platform === 'win32') process.exit(130);
    process.removeAllListeners(sig);
    process.kill(process.pid, sig);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => onSignal(sig));
    } catch {
      /* a signal this platform does not have */
    }
  }

  const who = () => ({
    project: CONFIG.projectName ?? path.basename(CONFIG.root ?? ROOT),
    kind: now.now ? 'heavy --now' : 'heavy',
    track: trackHere(),
    command: shownCommand(command),
    // WT-BUSY-1: the cleanup after a merge keeps a folder this run works in or names (lib/tidy.js busyRun).
    cwd: process.cwd(),
    worktrees: worktreePaths(command),
  });
  if (now.now) {
    console.error(now.line);
    if (setup.enabled) {
      const root = require('./lib/tidy.js').nowRoot(setup);
      GQ.readLine(root); // takes away the rows of killed runs (their process is gone); no other reader does
      nowRow = GQ.joinLine(root, { ...who(), pid: process.pid, arrived: new Date().toISOString() });
      // A row without a beat stops counting, as a waiter's does; the timer never keeps this process alive.
      if (nowRow) setInterval(() => nowRow && GQ.heartbeat(nowRow), GQ.HOLD_BEAT_MS).unref();
    }
  } else if (setup.enabled) {
    if (lane.fast) console.error(lane.line);
    const mainTree = path.resolve(ROOT) === path.resolve(MAIN_TREE);
    const got = await GQ.acquireWait({
      root: lane.root,
      slots: lane.fast ? lane.slots : GQ.slotsReader(require('./lib/queueConfig.js').configFile(), lane.slots),
      who: { ...who(), ...GQ.beatFields(setup) },
      order: { cls: GQ.priorityClass({ mainTree, evidence: false }), agingMs: setup.agingMin * 60_000, prio: setup.priority },
      // heavy gives its wait no deadline, so waitLine's words for a gate run (it ends at gateQueue.maxWaitMin) are not true here.
      onWait: (holders, info) =>
        console.error(
          GQ.waitLine(holders, { slots: lane.slots, ...info, prio: setup.priority }).replace(
            /The wait counts against the time budget of this run and ends at gateQueue\.maxWaitMin\./,
            'The wait has no time limit of its own: the command starts when a slot is free, or stop it yourself.',
          ),
        ),
    });
    slot = got.slot;
    if (got.failedOpen) console.error(`GATE QUEUE: ${setup.root} cannot be used, so this command runs without the queue.`);
    else if (got.waitSec >= 1) console.error(`GATE QUEUE: waited ${Math.round(got.waitSec)} s for a slot.`);
    if (slot && setup.staleMin > 0) beat = GQ.startBeat(slot);
    if (slot && setup.stuckMin > 0) progress = GQ.startProgress(slot);
  } else console.error('GATE QUEUE: off (gateQueue.enabled false or QUEUE_GATE_QUEUE=off), so the command runs at once.');

  const cap = GQ.startLaneCap(now.now ? GQ.NOW_LANE : setup.enabled ? lane : null, { onOver: () => child && TR.killTree(child.pid) });
  // FR-22: made after the wait, so a run in line holds no folder; gateTemp.enabled false keeps the shared temp folder.
  tempDir = CONFIG?.gateTemp?.enabled === false ? null : GT.create();
  const life = GQ.runLife();
  const code = await runCommand(
    guardArgs,
    (c) => {
      child = c;
      progress?.command(shownCommand(command), c.pid);
    },
    tempDir,
    () => {
      progress?.output();
      life();
    },
  );
  child = null;
  release();
  process.exit(cap.overran() ? 124 : code);
}

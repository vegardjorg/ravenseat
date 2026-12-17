// =============================================================
// cli/gates/runner.mjs: how one gate command runs: under the tree guard (lib/treeRun.js) in its own process group, with
// the time limit, the no-progress watchdog (GATE-WD, RV-GWD), the "still running" lines (DP-4), the pick line of a
// dynamic budget (GT-1) and the output cap; killTree ends a command and everything it started.
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output, exit codes and processes. The command's environment (scrubbed, the
// process guard's meta, hidden windows) is still built in gates.mjs and handed in as `envFor`.
//
// Used by: gates.mjs.
// =============================================================

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { cpuProgress, lastTestFileIn, progressMinuteMs } from './output.mjs';

const require = createRequire(import.meta.url);
const TR = require('../../lib/treeRun.js');
const GQ = require('../../lib/gateQueue.js');

/** A gate command that prints more than this is stopped and red (the limit spawnSync's maxBuffer used to give). */
export const MAX_OUTPUT = 256 << 20;

/** GT-1: how much of a command's first output is read for its pick line (a pick line comes before any test runs). */
const PICK_SCAN_CHARS = 64 * 1024;

/**
 * Ends a gate command and everything it started: its guard (lib/treeRun.js) and the command share one process group on
 * POSIX, and on Windows taskkill /T takes the tree.
 * AUD-B2-3 (claim 8a): once the guard has exited (exitCode or signalCode set; 'close' can come much later while a
 * grandchild holds the pipes), its pid may already belong to another process. Windows: no kill at all (taskkill /T /F on
 * a reused pid would end a stranger's tree; what is left of ours gets its pipes destroyed by the caller's grace timer).
 * POSIX: only the group signal, never the bare-pid fallback: a group id is not reused while a member of the group lives.
 */
export function killTree(child) {
  if (child.exitCode != null || child.signalCode != null) {
    if (process.platform === 'win32') return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // error-ignored: the group is gone too
    }
    return;
  }
  TR.killTree(child.pid);
}

/**
 * The runShell of one gate run. `baseCommand(command)`: the command with its {base} filled (lib/deltaClass.js fillBase);
 * `envFor(command, { rowOut, timeoutMs, onPick })`: the command's environment; `runCwd()`: where the commands run;
 * `setRunningChild(child|null)`: the command running now, for the signal handlers; `slotProgress()`: the held slot's
 * progress note or null.
 */
export function makeRunShell({ baseCommand, envFor, runCwd, setRunningChild, slotProgress }) {
  /**
   * Runs one shell command, with a time limit when `timeoutMs` is given. Resolves to { status, out, timedOut }.
   * Async, so the event loop stays free for the memory sampling and the signal handlers. GT-1: `onPick(pick)` is called
   * once, at the command's first pick line, and gives the new time left in ms (or null to keep the limit).
   */
  return function runShell(command, { timeoutMs = null, progressMs = null, stallMs = null, rowOut = null, onPick = null } = {}) {
    const filled = baseCommand(command);
    if (filled.command == null) return Promise.resolve({ status: 1, out: `GATE SETUP: ${filled.error}.`, timedOut: false, stalled: false, lastTestFile: null });
    const shellCommand = filled.command;
    return new Promise((resolve) => {
      let out = '';
      let timedOut = false;
      let full = false;
      let grace = null;
      let timer = null;
      let settled = false;
      // GATE-WD: the no-progress watchdog (gates.noProgressMin). Every chunk of output re-arms it; a command silent for
      // stallMs is stopped as STALLED (not completed, never red), so a hung run frees the gate slot long before its budget.
      // RV-GWD: rising child CPU is progress too (a silent step that computes is not hung). At half the limit of silence
      // the CPU of the command's process tree is sampled (lib/gateQueue.js treeCpuMs), at the limit once more; a tree that
      // used at least STALL_CPU_SHARE of one core in between re-arms the watchdog as output does. No reading (the tree is
      // gone, the listing failed) is no progress: the stall stands.
      let stalled = false;
      let watchdog = null;
      let probe = null;
      let armed = 0; // bumped by every re-arm, so a sample or a check from before newer progress is dropped
      let baseline = null; // Promise of the sample at half the limit ({ ms, at } or null), for the current `armed`
      let lastTestFile = null;
      // DP-4: one "still running" line every progressMs while the command runs (null: none, as for --precheck).
      // The minutes come from the tick count, not from Date.now(): a timer can fire a few ms early, and floor() of the
      // elapsed time then said "4 min" on the 5-minute tick (CI-bfc0945).
      const minute = progressMinuteMs();
      let ticks = 0;
      const ticker = progressMs
        ? setInterval(() => console.log(`  still running, ${Math.round((++ticks * progressMs) / minute)} min: ${command}`), progressMs)
        : null;
      // Under a guard (lib/treeRun.js): it runs the command through the shell in its own process group and ends that whole
      // tree when this process dies without warning (a crash, SIGKILL, a closed terminal), since this budget dies with it.
      // Detached: its own group on POSIX (so killTree ends the guard and the command together), and outside this process's
      // job object on Windows (which would end the guard with this process, but never what the shell started).
      const child = spawn(process.execPath, TR.guardShellArgs(shellCommand), {
        cwd: runCwd(), // the gate folder, or the clean copy (lib/gateClean.js)
        detached: true,
        // gates.mjs envFor: hidden windows, the process guard's meta, the scrubbed environment with its own temp folder.
        env: envFor(command, { rowOut, timeoutMs, onPick }),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'], // no stdin: a command that reads it gets end of file instead of hanging
      });
      setRunningChild(child);
      // GQ-1 item 3: the command and its process tree, so a silent one is judged by its child CPU too.
      slotProgress()?.command(command, child.pid);
      const finish = (status) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        clearTimeout(watchdog);
        clearTimeout(probe);
        if (ticker) clearInterval(ticker);
        setRunningChild(null);
        resolve({ status, out, timedOut, stalled, overflow: full, lastTestFile });
      };
      const stop = () => {
        killTree(child);
        // A process outside the tree can keep the pipes open: the run must still end.
        grace = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(null);
        }, 5000);
      };
      const sampleCpu = async () => {
        const ms = await GQ.treeCpuMs(child.pid);
        return Number.isFinite(ms) ? { ms, at: Date.now() } : null;
      };
      const arm = () => {
        if (stallMs == null || settled || timedOut || stalled) return;
        const mine = ++armed;
        baseline = null;
        clearTimeout(watchdog);
        clearTimeout(probe);
        probe = setTimeout(() => {
          if (mine === armed && !settled) baseline = sampleCpu();
        }, Math.max(1, Math.floor(stallMs / 2)));
        watchdog = setTimeout(() => void judge(mine), Math.max(1, stallMs));
      };
      // The limit of silence is reached: busy (CPU rose since the half-way sample) re-arms, otherwise STALLED.
      const judge = async (mine) => {
        const moved = () => mine !== armed || settled || timedOut || stalled;
        if (moved()) return;
        const before = baseline ? await baseline : null;
        if (moved()) return;
        const after = before ? await sampleCpu() : null;
        if (moved()) return;
        if (cpuProgress(before, after)) return arm();
        stalled = true;
        stop();
      };
      // GT-1: the first pick line of the command's output (lib/gateBudget.js pickFromLine), read only in its first
      // PICK_SCAN_CHARS; onPick gives the new time left (ms) or null, and the time-out timer is set again to it.
      let pickText = onPick ? '' : null;
      const scanPick = (d) => {
        pickText += d;
        const lines = pickText.split(/\r?\n/);
        const whole = pickText.length > PICK_SCAN_CHARS ? lines : lines.slice(0, -1);
        for (const line of whole) {
          const pick = require('../../lib/gateBudget.js').pickFromLine(line);
          if (!pick) continue;
          pickText = null;
          const left = onPick(pick);
          if (left != null && timer && !timedOut && !stalled && !settled) {
            clearTimeout(timer);
            timer = setTimeout(onTime, Math.max(1, left));
          }
          return;
        }
        if (pickText.length > PICK_SCAN_CHARS) pickText = null;
        else pickText = lines[lines.length - 1];
      };
      const add = (d) => {
        slotProgress()?.output();
        arm();
        if (pickText != null) scanPick(d);
        const seen = lastTestFileIn(d);
        if (seen) lastTestFile = seen;
        if (full) return;
        out += d;
        if (out.length <= MAX_OUTPUT) return;
        full = true;
        out += `\n(stopped: more than ${MAX_OUTPUT >> 20} MB of output)`;
        killTree(child);
      };
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      function onTime() {
        if (stalled) return;
        timedOut = true;
        clearTimeout(watchdog);
        clearTimeout(probe);
        stop();
      }
      if (timeoutMs != null) timer = setTimeout(onTime, Math.max(1, timeoutMs));
      arm();
      child.on('error', (e) => add(`\n${e.message}`));
      child.on('close', (status) => finish(status));
    });
  };
}

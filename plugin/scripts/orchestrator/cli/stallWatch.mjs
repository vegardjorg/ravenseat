// =============================================================
// cli/stallWatch.mjs: `ravenseat pulse-check --stale <min> [--tick | --schedule [--every <min>]]` (STALL-1).
//
//   pulse-check --stale <min>             read-only: FRESH (exit 0), STALE (exit 17) or NO PULSE (exit 0), one line;
//                                         reads <dataFolder>/orchestrator.json and never writes it (no pulseCursor)
//   pulse-check --stale <min> --tick      the stale path for an OS scheduled task: on a stale pulse one alert per stale
//                                         period (notify.command, exec form, the text last) and one `run --once
//                                         --live-min <min>` without --auto-merge; a drained queue starts nothing
//   pulse-check --stale <min> --schedule  prints the Task Scheduler and cron lines; installs nothing
//
// The rules are in lib/stallWatch.js (pure); this file only reads the marker, the queue and the watch file, sends the
// alert and starts the tick. queue.mjs sends `pulse-check` here when --stale is given.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { a, CLI, CONFIG, FOLDER, HERE, MAIN_TREE, read, readCursor, require } from './context.mjs';

const SW = require('./lib/stallWatch.js');
const DA = require('./lib/dialogAlert.js');
const { orNull } = require('./lib/smallHelpers.js');

/** The exit code of a usage error (as pulse-check's own). */
const EXIT_USAGE = 2;
const USE =
  'Use: ravenseat pulse-check --stale <min> [--tick | --schedule [--every <min>]] ' +
  '(read-only check: exit 17 when the orchestrator pulse is older than <min> minutes, else 0)';

/** The arguments after the command word, or the reason they are wrong. */
export function parseStaleArgs(args) {
  const out = { staleMin: null, tick: false, schedule: false, everyMin: SW.DEFAULT_EVERY_MIN };
  let every = null;
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    if (x === '--stale' || x === '--every') {
      const v = args[i + 1];
      if (v == null || v.startsWith('--')) return { error: `${x} needs a number of minutes` };
      if (x === '--stale') out.staleMin = SW.parseMinutes(v);
      else every = v;
      if (x === '--stale' && out.staleMin == null) return { error: '--stale takes minutes above 0, at most a week' };
      i += 1;
    } else if (x === '--tick') out.tick = true;
    else if (x === '--schedule') out.schedule = true;
    else return { error: x.startsWith('-') ? `unknown flag ${x} with --stale` : `unexpected argument "${x}"` };
  }
  if (out.staleMin == null) return { error: '--stale needs a number of minutes' };
  if (out.tick && out.schedule) return { error: '--tick and --schedule are two commands: give one' };
  if (every != null) {
    if (!out.schedule) return { error: '--every goes with --schedule' };
    if (!/^[1-9]\d*$/.test(every) || Number(every) > 59) return { error: '--every is a whole number of minutes from 1 to 59' };
    out.everyMin = Number(every);
  }
  return out;
}

/** The watch's memory, or null. */
const readWatch = (file) => orNull(() => JSON.parse(fs.readFileSync(file, 'utf8'))); // node-safety-ok: a file with a BOM reads as null

/** The alert: notify.command (exec form, no shell, the text last) when set and notify is not off. Says what it did. */
function sendAlert(text) {
  const s = DA.settings(CONFIG);
  if (!s.enabled || !s.command) return `not sent (notify.command is not set or notify is off): ${text}`;
  const r = spawnSync(s.command[0], [...s.command.slice(1), text], { stdio: 'ignore', windowsHide: true, timeout: 20_000 });
  return r.error || r.status !== 0 ? `failed (notify.command exit ${r.status ?? 'none'}): ${text}` : 'sent through notify.command';
}

/** The outer bound of one run --once tick (a generous sum of its steps' budgets). */
const TICK_TIMEOUT_MS = 30 * 60_000;

/**
 * One run --once tick in the main tree, with exactly the arguments the rules gave. KS-S7 security review L3: the outer
 * bound (STALL-1 review L4: each step inside has its own budget, this only ends a tick that hangs past all of them) ends
 * the tick's WHOLE tree through lib/treeRun.js runBounded (taskkill /T on Windows, the process group on POSIX), so a
 * gates.mjs or git under it does not live on; a lock the killed tick held is freed by the queue's stale-lock recovery.
 */
function runTick(args) {
  const command = SW.tickCommand(process.execPath, path.join(HERE, 'queue.mjs'), args);
  const r = require('./lib/treeRun.js').runBounded(command, { cwd: MAIN_TREE, timeoutMs: TICK_TIMEOUT_MS });
  if (r.timedOut) return { code: 124, out: `run --once timed out after ${TICK_TIMEOUT_MS / 60_000} min and was ended with its process tree` };
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}` };
}

export function cmdStallWatch(args = a.slice(1)) {
  const o = parseStaleArgs(args);
  if (o.error) {
    console.error(`ravenseat pulse-check: ${o.error}. ${USE}`);
    process.exitCode = EXIT_USAGE;
    return;
  }
  if (o.schedule) {
    for (const l of SW.scheduleLines({ cli: CLI, root: MAIN_TREE, staleMin: o.staleMin, everyMin: o.everyMin })) console.log(l);
    process.exitCode = 0;
    return;
  }
  const now = Date.now();
  const cursor = readCursor();
  if (!o.tick) {
    const s = SW.staleState(cursor, { now, staleMin: o.staleMin });
    console.log(SW.staleLine(s, o.staleMin));
    process.exitCode = SW.staleExit(s);
    return;
  }
  const watchFile = path.join(FOLDER, SW.WATCH_FILE);
  const r = SW.staleTick(
    { cursor, queue: read(), watch: readWatch(watchFile), now, staleMin: o.staleMin },
    {
      notify: sendAlert,
      runOnce: runTick,
      // A failed write must not crash the tick after the alert went out (STALL-1 review L3): say so and go on.
      saveWatch: (w) => {
        try {
          require('./lib/store/fileBackend.js').writeText(watchFile, JSON.stringify(w, null, 2) + '\n', { mkdir: true });
        } catch (e) {
          console.log(`watch not saved (${watchFile}): ${e?.message ?? e}; the next tick may send the alert again.`);
        }
      },
    },
  );
  for (const l of r.lines) console.log(l);
  process.exitCode = r.exit;
}

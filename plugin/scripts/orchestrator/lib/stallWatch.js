// =============================================================
// stallWatch.js: the stall watch (STALL-1, owner 13.12 on XAGENT-1: alert plus run --once without auto-merge).
//
// Why: an orchestrator session that stops pulsing (a dialog, a crash, a closed app) used to leave the queue standing
// with nobody told. An OS scheduled task now runs `ravenseat pulse-check --stale <min> [--tick]` every few minutes:
//   - `--stale <min>` alone is read-only: it reads the orchestrator marker (<dataFolder>/orchestrator.json, `updated`)
//     and says FRESH (exit 0), STALE (exit 17) or NO PULSE (no marker, exit 0). It never writes the marker.
//   - `--tick` is the stale path: on a stale pulse it sends notify.command ONCE per stale period (a period is one
//     marker `updated` value, remembered in <dataFolder>/stall-watch.json) and runs exactly `run --once --live-min <min>`
//     (tickArgs): never --auto-merge, --force, --allow-partial or --by owner. Merge and push stay attended.
//   - A drained queue (`pause --drain`, logic/guards.js drainOf) stays stopped: no alert, no tick, nothing written.
// `run --once` itself refuses (exit 18, "another orchestrator is active") while the marker shows a bound session
// (session_id, set by hook-context.mjs) that pulsed within --live-min minutes (liveOrchestrator), so a scheduled tick
// and a live orchestrator never work the queue at the same time.
// `--schedule` prints the Task Scheduler and cron lines (scheduleLines); Ravenseat installs nothing itself.
//
// Pure: no file, clock, process or channel access here; cli/stallWatch.mjs and cli/runOnce.mjs do the IO.
// Tests: tests/orchestrator/lib/__tests__/stallWatch.test.ts (rules), stallWatch.e2e.test.ts (CLI smoke).
// =============================================================
'use strict';

/** Exit code of a stale pulse (0-7, 9-16 and 75 are taken; 13 is pulse-check's ACTION, 15 the drain). */
const EXIT_STALE = 17;
/** Exit code of run --once while another (live, bound) orchestrator pulses. */
const EXIT_OTHER_ORCHESTRATOR = 18;
/** The live window of run --once when --live-min is not given (minutes). */
const DEFAULT_LIVE_MIN = 30;
/** How often the printed scheduled task runs when --every is not given (minutes). */
const DEFAULT_EVERY_MIN = 10;
/** The watch's memory in the data folder: { period, alertedAt }. */
const WATCH_FILE = 'stall-watch.json';
/** The scheduled task's name in Task Scheduler. */
const TASK_NAME = 'Ravenseat stall watch';
/** Flags the stale path never passes: they are the owner's word or an attended step. */
const OWNER_ONLY_FLAGS = Object.freeze(['--auto-merge', '--force', '--allow-partial', '--by']);
/** One week: a longer window is a typo. */
const MAX_MIN = 7 * 24 * 60;

/** A positive number of minutes (at most a week) from a flag value, or null. */
function parseMinutes(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= MAX_MIN ? n : null;
}

/** Whole minutes of a duration, never below 0. */
const minutes = (ms) => Math.max(0, Math.round(ms / 60_000));

/** A short, one-line session name for a printed line. */
function nameOf(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}

/**
 * The marker's pulse: when it was written, how long ago, and whether a session is bound to it.
 * @param {object|null} cursor the parsed orchestrator.json
 * @param {number} now
 */
function pulseOf(cursor, now) {
  const empty = { known: false, updated: null, ageMs: null, session: null, event: null, bound: false };
  if (!cursor || typeof cursor !== 'object' || !cursor.updated) return empty;
  const t = Date.parse(cursor.updated);
  if (!Number.isFinite(t)) return empty;
  return {
    known: true,
    updated: String(cursor.updated),
    ageMs: now - t,
    session: cursor.session ?? null,
    event: cursor.event ?? null,
    bound: Boolean(cursor.session_id),
  };
}

/**
 * Is the orchestrator's pulse older than staleMin minutes? state: 'none' (no readable marker), 'fresh' or 'stale'.
 * @param {object|null} cursor
 * @param {{ now: number, staleMin: number }} o
 */
function staleState(cursor, { now, staleMin }) {
  const p = pulseOf(cursor, now);
  if (!p.known) return { ...p, stale: false, state: 'none', staleMin };
  const stale = p.ageMs > staleMin * 60_000;
  return { ...p, stale, state: stale ? 'stale' : 'fresh', staleMin };
}

/** The one line of `pulse-check --stale <min>`. */
function staleLine(s, staleMin = s.staleMin) {
  if (s.state === 'none') return 'NO PULSE: no orchestrator marker (orchestrator.json); nothing to watch.';
  const who = s.session ? ` (session "${nameOf(s.session)}"${s.event ? `, last event "${nameOf(s.event)}"` : ''})` : '';
  if (s.state === 'fresh') return `FRESH: the orchestrator pulsed ${minutes(s.ageMs)} min ago${who}; the limit is ${staleMin} min.`;
  return `STALE: the orchestrator's last pulse was ${minutes(s.ageMs)} min ago${who}, over the ${staleMin} min limit.`;
}

/** The exit code of `pulse-check --stale`: 17 when stale, else 0. */
function staleExit(s) {
  return s.stale ? EXIT_STALE : 0;
}

/**
 * The live orchestrator run --once must not race: a bound session (session_id) whose pulse is at most liveMin minutes
 * old (a marker from the future, a clock skew, counts as live). Null when there is none.
 * @param {object|null} cursor
 * @param {{ now: number, liveMin: number }} o
 */
function liveOrchestrator(cursor, { now, liveMin }) {
  const p = pulseOf(cursor, now);
  if (!p.known || !p.bound) return null;
  if (p.ageMs > liveMin * 60_000) return null;
  return { session: p.session, ageMs: p.ageMs, updated: p.updated };
}

/** The STOP text of run --once while another orchestrator is active. */
function refusalText(live, { cli = 'ravenseat', liveMin = DEFAULT_LIVE_MIN } = {}) {
  const who = live.session ? ` (session "${nameOf(live.session)}")` : '';
  return (
    `STOP: another orchestrator is active${who}: it pulsed ${minutes(live.ageMs)} min ago, within the ${liveMin} min ` +
    `window. ${cli} run --once works the queue only while no orchestrator pulses; let that session work, or run the ` +
    `tick once its pulse is over ${liveMin} min old.`
  );
}

/** Throws when the arguments hold an owner-only flag; the stale path calls it before it runs anything. */
function assertSafeArgs(args) {
  for (const x of args) {
    const flag = String(x).split('=')[0];
    if (OWNER_ONLY_FLAGS.includes(flag)) throw new Error(`stall watch: the stale path never passes ${flag}`);
  }
  return args;
}

/**
 * The shell command line of one tick (cli/stallWatch.mjs runTick, run through lib/treeRun.js runBounded so a time-out
 * ends the whole tree): node and queue.mjs quoted, then the arguments, each a plain word (letters, digits, `-`, `.`,
 * `=`), so the line holds nothing a shell would read. Throws on an owner-only flag, any other argument, or a path with a
 * quote, a `%` or a line break, or a `$` or a backtick (cicd-RV49, KS-S7-REST-1 security L1: a POSIX shell, guardShellArgs
 * `shell` under treeRun.runBounded, still expands both inside double quotes). Pure.
 */
function tickCommand(execPath, script, args) {
  assertSafeArgs(args);
  for (const x of [execPath, script]) if (/["%$`\r\n]/.test(String(x))) throw new Error(`stall watch: a path the tick cannot quote: ${x}`);
  for (const x of args) if (!/^[\w.=-]+$/.test(String(x))) throw new Error(`stall watch: an argument that is not a plain word: ${x}`);
  return [`"${execPath}"`, `"${script}"`, ...args].join(' ');
}

/** The exact tick the stale path runs: run --once with the same window, nothing owner-only. */
function tickArgs(liveMin) {
  return assertSafeArgs(['run', '--once', '--live-min', String(liveMin)]);
}

/** The alert text: fixed words and minutes, nothing from the queue. */
function alertText(ageMs) {
  return `Ravenseat: the orchestrator has not pulsed for ${minutes(ageMs)} min; one run --once tick (no merge) runs until it is back.`;
}

/**
 * The stale path (`pulse-check --stale <min> --tick`): on a stale pulse, one alert per stale period, then one tick.
 * A drained queue starts nothing: no alert, no tick, no state written.
 * @param {{ cursor: object|null, queue: object, watch: object|null, now: number, staleMin: number }} input
 * @param {{ notify: (text: string) => void, runOnce: (args: string[]) => { code: number|null, out?: string }, saveWatch: (w: object) => void }} io
 * @returns {{ exit: number, lines: string[] }}
 */
function staleTick({ cursor, queue, watch, now, staleMin }, io) {
  const s = staleState(cursor, { now, staleMin });
  const lines = [staleLine(s, staleMin)];
  if (!s.stale) return { exit: staleExit(s), lines };
  const { drainOf } = require('./logic/guards.js');
  const d = drainOf(queue);
  if (d) {
    const at = String(d.since).slice(0, 16).replace('T', ' ');
    lines.push(`The queue is drained (since ${at} UTC): no alert and no tick; a stopped queue stays stopped.`);
    return { exit: EXIT_STALE, lines };
  }
  if (watch && watch.period === s.updated) {
    lines.push(`ALERT already sent for this stale period (pulse ${s.updated}).`);
  } else {
    const how = io.notify(alertText(s.ageMs));
    io.saveWatch({ period: s.updated, alertedAt: new Date(now).toISOString() });
    lines.push(`ALERT ${typeof how === 'string' && how ? how : 'sent'} (once for this stale period).`);
  }
  const args = tickArgs(staleMin);
  lines.push(`TICK: run ${args.slice(1).join(' ')} (no --auto-merge; merge and push stay attended).`);
  const r = io.runOnce(args);
  const out = String(r?.out ?? '').trim();
  if (out) lines.push(...out.split(/\r?\n/).map((l) => `  ${l}`));
  lines.push(`TICK exit ${r?.code ?? 'unknown'}.`);
  return { exit: EXIT_STALE, lines };
}

/** A string in single quotes for sh (cron). */
const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/**
 * The scheduled-task lines, printed by `pulse-check --stale <min> --schedule`: Task Scheduler (Windows) and cron.
 * Ravenseat runs neither; the owner copies the one for their machine.
 * @param {{ cli: string, root: string, staleMin: number, everyMin?: number }} o
 */
function scheduleLines({ cli, root, staleMin, everyMin = DEFAULT_EVERY_MIN }) {
  const tick = `${cli} pulse-check --stale ${staleMin} --tick`;
  const win = String(root).replace(/\//g, '\\');
  const posix = String(root).replace(/\\/g, '/');
  return [
    `Stall watch (printed only; Ravenseat installs nothing). Every ${everyMin} min one stale check runs; when the`,
    `orchestrator has not pulsed for ${staleMin} min it alerts once (notify.command) and runs one run --once tick`,
    'that never merges. A drained queue stays stopped. Merge and push stay attended.',
    'Windows (Task Scheduler; run once in cmd):',
    `  schtasks /Create /SC MINUTE /MO ${everyMin} /TN "${TASK_NAME}" /TR "cmd /c cd /d \\"${win}\\" && ${tick}"`,
    `  remove: schtasks /Delete /TN "${TASK_NAME}" /F`,
    'cron (add the line with crontab -e):',
    `  */${everyMin} * * * * cd ${shQuote(posix)} && ${tick}`,
    '  remove: delete that line with crontab -e',
    `${cli} must be on the PATH of the user the task runs as.`,
  ];
}

module.exports = {
  EXIT_STALE,
  EXIT_OTHER_ORCHESTRATOR,
  DEFAULT_LIVE_MIN,
  DEFAULT_EVERY_MIN,
  WATCH_FILE,
  OWNER_ONLY_FLAGS,
  parseMinutes,
  pulseOf,
  staleState,
  staleLine,
  staleExit,
  liveOrchestrator,
  refusalText,
  assertSafeArgs,
  tickCommand,
  tickArgs,
  alertText,
  staleTick,
  scheduleLines,
};

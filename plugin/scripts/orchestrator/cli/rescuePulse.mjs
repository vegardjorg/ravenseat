// =============================================================
// cli/rescuePulse.mjs: `ravenseat rescue`, the rescue pulse (RESCUE-1).
//
//   ravenseat rescue on [--every 5m] [--hours <n>] [--scratchpad <dir>]
//   ravenseat rescue off
//   ravenseat rescue status
//
// Why: when the queue stalls, a checklist pulse every few minutes (docs/pulse-checklist.md) keeps it moving. The
// schedule is Claude Code's own /loop or CronCreate, never a timer of ours: `rescue on` only PRINTS the /loop line and
// the CronCreate prompt (both run `pulse-check --until <end>`, so the loop ends itself, lib/ownerWait.js awayLoopTick)
// and writes the marker <dataFolder>/rescue-pulse.json, so the owner-back rule of the away loop leaves it running. The
// orchestrator session starts the loop; this command starts nothing. `rescue off` prints how to stop it (CronDelete or
// ending the /loop) and marks it ended, so its next tick says LOOP END. `rescue status` says whether it runs.
// Defaults: --every rescue.everyMin (5), --hours rescue.maxHours (10). The offer line that names this command comes
// from pulse-check and the after-compact text (lib/rescuePulse.js).
// Exit codes: 0, 2 on a usage error (nothing is written then).
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/rescuePulse.test.ts (the logic).
// =============================================================

import { a, CLI, CONFIG, FOLDER, require } from './context.mjs';

const R = require('./lib/rescuePulse.js');

const USE = 'Use: ravenseat rescue on [--every 5m] [--hours <n>] [--scratchpad <dir>] | off | status';

/** The arguments of `rescue on`, or the reason they are wrong. */
function parseOn(args, setup) {
  const out = { everyMin: setup.everyMin, hours: setup.maxHours, scratch: process.env.QUEUE_SCRATCHPAD ?? null };
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    const v = args[i + 1];
    if (!['--every', '--hours', '--scratchpad'].includes(x)) return { error: x.startsWith('-') ? `unknown flag ${x}` : `unexpected argument "${x}"` };
    if (v == null || v.startsWith('--')) return { error: `${x} needs a value` };
    i += 1;
    if (x === '--every') {
      out.everyMin = R.parseEvery(v);
      if (out.everyMin == null) return { error: '--every is 1m to 59m, or 1h to 24h' };
    } else if (x === '--hours') {
      if (!/^\d+(\.\d+)?$/.test(v) || !(Number(v) > 0) || Number(v) > 168) return { error: '--hours is a number above 0, at most 168' };
      out.hours = Number(v);
    } else out.scratch = v;
  }
  // rescue.everyMin from the settings must also fit /loop and cron (1 to 59 minutes, or whole hours).
  if (R.parseEvery(`${out.everyMin}m`) == null && R.parseEvery(`${out.everyMin / 60}h`) == null) out.everyMin = R.DEFAULTS.everyMin;
  return out;
}

function usage(text) {
  console.error(`ravenseat rescue: ${text}. ${USE}`);
  process.exit(2);
}

/** `ravenseat rescue` (the usage is at the top of this file). */
export function cmdRescue() {
  const sub = a[1];
  const rest = a.slice(2);
  const setup = R.setupFrom(CONFIG);
  if (sub === 'on') {
    const o = parseOn(rest, setup);
    if (o.error) usage(o.error);
    const l = R.loopLines({ everyMin: o.everyMin, hours: o.hours, cli: CLI, scratch: o.scratch });
    R.markOn(FOLDER, { until: l.until, everyMin: o.everyMin });
    console.log(
      [
        `Rescue pulse: every ${o.everyMin} min until ${l.until} (${o.hours} h); it ends itself then. This command starts nothing.`,
        'Start it in the orchestrator session with Claude Code\'s /loop:',
        `  ${l.loop}`,
        `Without /loop: CronCreate, cron "${l.cron}", recurring, with this prompt:`,
        `  ${l.prompt}`,
        `Checklist: ${R.CHECKLIST}. Stop: ${CLI} rescue off.`,
      ].join('\n'),
    );
    return;
  }
  if (sub === 'off') {
    if (rest.length) usage(`unexpected argument "${rest[0]}"`);
    const had = R.markOff(FOLDER);
    console.log(
      had
        ? 'Rescue pulse marked off: its next tick prints LOOP END. Stop it now: CronDelete the job (CronList shows its id), or end the /loop.'
        : 'No rescue pulse recorded. A loop you started by hand stops with CronDelete (CronList shows its id) or by ending the /loop.',
    );
    return;
  }
  if (sub === 'status') {
    if (rest.length) usage(`unexpected argument "${rest[0]}"`);
    const s = R.status(FOLDER, { cfg: CONFIG });
    const lines = [
      s.on
        ? `Rescue pulse: on, every ${s.loop.every_min} min until ${s.loop.until}, ${s.ticks} tick(s) so far.`
        : `Rescue pulse: off.${s.loop ? ` The last one ran until ${s.loop.until}.` : ''} Start: ${CLI} rescue on`,
      `Offer when the queue stalls (rescue.offer): ${s.setup.offer ? 'on' : 'off'}.`,
    ];
    if (s.stall?.reasons?.length) lines.push(`Last stall seen by pulse-check (${s.stall.at}): ${s.stall.reasons.map((r) => r.text).join('; ')}.`);
    console.log(lines.join('\n'));
    return;
  }
  usage(sub ? `unknown subcommand "${sub}"` : 'on, off or status is needed');
}

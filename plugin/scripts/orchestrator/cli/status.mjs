// =============================================================
// cli/status.mjs: `ravenseat status [--gates] [--runs] [--agents] [--all] [--json]` (TOKEN-6): what runs, where it waits and
// why, from the queue's own data, so nobody tails Claude Code's task-output files to find out.
//
// --gates   every gate run in the machine queue's lanes (running and queued) with its task, kind, test file count,
//           elapsed time, slot or position, planned versus actually running test level, the full suite and the evidence
//           lock (lib/pulseRuns.js gateLanes, lib/gateQueueView.js snapshot);
// --runs    the wait-mode runs (receive, merge, gates) with their run id, state and next command (lib/pulseRuns.js
//           runList: meta, done and pid files and the output SIZE only);
// --agents  the active tasks (queue.json) and where each one is now (slot, line, lock, run, delivered or its builder
//           ended, with the next command), and one SLOTS line with the count fill uses.
// No flag or --all: every part (--all also lists the finished runs already read). --json: the same object the lines come
// from (lib/statusView.js), for the board. Read-only: it never takes a slot, removes a ticket or marks a run as read.
//
// --bar (DX-1): one short line for tmux, Starship or an editor status bar, e.g. "rs 3 run 2 review 1 owner", from
// <dataFolder>/queue-counts.json only (cli/context.mjs writeCounts leaves it after every queue write). It never opens
// queue.json and never writes; no counts file (no queue) prints nothing and exits 0.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { a, CLI, FILE, FOLDER, L, read, require } from './context.mjs';

/** Only the agents part needs it, so the status bar line stays cheap. */
const TR = a.includes('--bar') ? null : await import('./tracks.mjs');

const count = (x) => (Number.isInteger(x) && x >= 0 ? x : null);

/**
 * The status bar line from <folder>/queue-counts.json, or '' when there is no counts file or it cannot be read.
 * Reads that one file only (`readFile` is injectable for the test). The `owner` part ("1 owner") is the open owner
 * questions as pulse-check's FOR THE OWNER line counts them (queue.question less queue.resolved); writeCounts in
 * cli/context.mjs writes it (cicd-RV78 wiring). A counts file without it, or 0, shows no owner part.
 */
export function barLine(folder, { readFile = fs.readFileSync } = {}) {
  let c;
  try {
    c = JSON.parse(readFile(path.join(folder, 'queue-counts.json'), 'utf8'));
  } catch {
    return ''; // error-ignored: no queue (or a broken counts file), so the bar shows nothing
  }
  const running = count(c?.running);
  const review = count(c?.review);
  if (running === null || review === null) return '';
  const owner = count(c?.owner);
  return `rs ${running} run ${review} review${owner ? ` ${owner} owner` : ''}`;
}

/**
 * CDX-STATUS-1: what the agents part says besides the gates and runs, each from the function pulse-check, wait and fill
 * use: the deliveries not received yet, the builders of our own runner that have ended, and the slots in use. A part that
 * cannot be read goes to `onError` and is left out, so the lines are then as without it. The readers are for tests.
 */
export function agentFacts(queue, { onError = () => {}, deliveries = TR?.findDeliveries, builders = endedBuilders, slots = (q) => L.spaceUse(q) } = {}) {
  const part = (what, fn, none) => {
    try {
      return fn(queue);
    } catch (e) {
      onError(`${what}: ${e?.message ?? e}`);
      return none;
    }
  };
  return { delivered: part('deliveries', deliveries, []), ended: part('builder runs', builders, []), slots: part('slots', slots, null) };
}

function endedBuilders(queue) {
  const CR = require('./lib/clientRunner.js');
  return CR.builderItems(CR.builderRuns(queue), { cli: CLI });
}

/** `ravenseat status`: see the top of the file. Exit 0; a part that cannot be read says so in its own lines. */
export function cmdStatus() {
  if (a.includes('--bar')) {
    const line = barLine(FOLDER);
    if (line) console.log(line);
    return;
  }
  const SV = require('./lib/statusView.js');
  const PR = require('./lib/pulseRuns.js');
  const parts = SV.partsOf(a);
  const now = Date.now();
  const errors = [];
  const gates = parts.gates || parts.agents ? SV.gatesView(PR.gateLanes({ now, onError: (e) => errors.push(`gate queue: ${e?.message ?? e}`) })) : null;
  const runs = parts.runs || parts.agents ? SV.runsView(PR.runList(FOLDER, { now }), { all: a.includes('--all'), cli: CLI }) : null;
  const queue = parts.agents ? (fs.existsSync(FILE) ? read() : { tasks: [] }) : null;
  const agents = queue ? SV.agentsView(queue, gates, runs, { now, cli: CLI, ...agentFacts(queue, { onError: (e) => errors.push(e) }) }) : null;
  if (a.includes('--json')) {
    const out = { at: new Date(now).toISOString() };
    if (parts.gates) out.gates = gates;
    if (parts.runs) out.runs = runs;
    if (parts.agents) out.agents = agents;
    if (errors.length) out.errors = errors;
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  const lines = [];
  if (parts.gates) lines.push(...SV.gatesText(gates), '');
  if (parts.runs) lines.push(...SV.runsText(runs), '');
  if (parts.agents) lines.push(...SV.agentsText(agents), '');
  for (const e of errors) lines.push(`NOTE ${e}`);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  console.log(lines.join('\n'));
}

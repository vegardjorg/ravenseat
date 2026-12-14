// =============================================================
// cli/status.mjs: `ravenseat status [--gates] [--runs] [--agents] [--all] [--json]` (TOKEN-6): what runs, where it waits and
// why, from the queue's own data, so nobody tails Claude Code's task-output files to find out.
//
// --gates   every gate run in the machine queue's lanes (running and queued) with its task, kind, test file count,
//           elapsed time, slot or position, planned versus actually running test level, the full suite and the evidence
//           lock (lib/pulseRuns.js gateLanes, lib/gateQueueView.js snapshot);
// --runs    the wait-mode runs (receive, merge, gates) with their run id, state and next command (lib/pulseRuns.js
//           runList: meta, done and pid files and the output SIZE only);
// --agents  the active tasks (queue.json) and where each one is now (slot, line, lock, run).
// No flag or --all: every part (--all also lists the finished runs already read). --json: the same object the lines come
// from (lib/statusView.js), for the board. Read-only: it never takes a slot, removes a ticket or marks a run as read.
// =============================================================
import fs from 'node:fs';
import { a, CLI, FILE, FOLDER, read, require } from './context.mjs';

/** `ravenseat status`: see the top of the file. Exit 0; a part that cannot be read says so in its own lines. */
export function cmdStatus() {
  const SV = require('./lib/statusView.js');
  const PR = require('./lib/pulseRuns.js');
  const parts = SV.partsOf(a);
  const now = Date.now();
  const errors = [];
  const gates = parts.gates || parts.agents ? SV.gatesView(PR.gateLanes({ now, onError: (e) => errors.push(`gate queue: ${e?.message ?? e}`) })) : null;
  const runs = parts.runs || parts.agents ? SV.runsView(PR.runList(FOLDER, { now }), { all: a.includes('--all'), cli: CLI }) : null;
  const agents = parts.agents ? SV.agentsView(fs.existsSync(FILE) ? read() : { tasks: [] }, gates, runs, { now }) : null;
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

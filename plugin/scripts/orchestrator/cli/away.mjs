// =============================================================
// cli/away.mjs: `ravenseat away [status|on|off|apply [ask-<n> ...] --by <who>]` (AUTO-2, lib/awayMode.js).
//
// Why: while the owner is away no guard may ask (a dialog nobody sees holds the orchestrator, and every track behind
// it). With away on, the push guard and the write guard deny the main session's asks and queue each exact line as owner
// question ask-<n>. This command is the switch, the list, and the one morning round that runs the approved lines.
//
//   away [status]      the mode (approvals.mode), the switch, and the queued asks
//   away on | off      the switch in <dataFolder>/away.json (approvals.mode queue or night works without it). Neither asks.
//   away apply [ids] --by owner|theBoard
//                      runs every queued line whose question the owner answered "Run it", once, outside Claude Code, in
//                      the folder it was queued from; marks it applied (or failed), and "Leave it" as skipped. One line
//                      each. In the main session `--by owner` is itself an override, so the round costs ONE dialog; the
//                      board runs it with --by theBoard. A write (the write guard's ask) is never run: it is marked
//                      approved and the line says to make it now.
//
// Used by: queue.mjs (`away`), skills/decide/SKILL.md, the board. Tested in: lib/__tests__/awayMode.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';

import { a, CLI, CONFIG, die, FOLDER, positional, read, require, val } from './context.mjs';

const AW = require('./lib/awayMode.js');

function status() {
  const s = AW.summary(CONFIG, FOLDER);
  console.log(`Away mode: ${s.text}.`);
  const asks = AW.readAsks(FOLDER);
  for (const [id, r] of Object.entries(asks)) {
    if (r?.status !== 'queued' && !a.includes('--all')) continue;
    console.log(`  ${id.padEnd(8)} ${String(r.status).padEnd(8)} ${r.at?.slice(0, 16) ?? ''}  ${r.rule}  ${r.command}`);
  }
  if (s.open) console.log(`Answer them (${CLI} decide, or the board), then: ${CLI} away apply --by owner`);
}

function apply() {
  const by = val('--by');
  if (!by || !String(by).trim()) die(`away apply runs the lines you approved, so it needs --by: ${CLI} away apply [ask-<n> ...] --by owner`);
  const only = positional(2, ['--by']);
  const plan = AW.applyPlan(AW.readAsks(FOLDER), read(), only);
  const done = {};
  for (const id of plan.skip) {
    done[id] = 'skipped';
    console.log(`${id}: skipped (answered "${AW.LEAVE}").`);
  }
  for (const r of plan.refuse) console.log(`${r.id}: not run: ${r.why}.`);
  for (const id of plan.wait) console.log(`${id}: not answered yet.`);
  const asks = AW.readAsks(FOLDER);
  for (const id of plan.run) {
    const rec = asks[id];
    if (rec.tool === 'Write') {
      done[id] = 'approved';
      console.log(`${id}: approved write, make it now: ${rec.command}`);
      continue;
    }
    const sh = AW.shellFor(rec.tool);
    const r = spawnSync(sh.file, [...sh.args, rec.command], { cwd: rec.cwd || process.cwd(), stdio: 'inherit', timeout: 600_000, windowsHide: true });
    done[id] = r.status === 0 ? 'applied' : 'failed';
    console.log(`${id}: ${done[id]} (exit ${r.status ?? r.error?.code ?? '?'}): ${rec.command}`);
  }
  // The statuses are written at the end, on a fresh read, so an ask queued meanwhile is kept.
  const fresh = AW.readAsks(FOLDER);
  for (const [id, s] of Object.entries(done))
    if (fresh[id]) fresh[id] = { ...fresh[id], status: s, done_at: new Date().toISOString(), done_by: String(by).trim().slice(0, 40) };
  if (Object.keys(done).length) AW.writeAsks(FOLDER, fresh);
  if (!plan.run.length && !plan.skip.length && !plan.refuse.length && !plan.wait.length) console.log('No queued asks.');
  if (Object.values(done).includes('failed')) process.exitCode = 1;
}

export function cmdAway() {
  const sub = positional(1, ['--by'])[0] ?? 'status';
  if (sub === 'status' || sub === 'list') return status();
  if (sub === 'on' || sub === 'off') {
    AW.writeState(FOLDER, { on: sub === 'on', by: val('--by') ?? null });
    const s = AW.summary(CONFIG, FOLDER);
    console.log(`Away ${sub}. ${s.text}.`);
    if (sub === 'off' && s.open) console.log(`${s.open} line(s) wait for you: ${CLI} decide, then ${CLI} away apply --by owner`);
    return;
  }
  if (sub === 'apply') return apply();
  die(`away [status|on|off|apply [ask-<n> ...] --by owner]`);
}

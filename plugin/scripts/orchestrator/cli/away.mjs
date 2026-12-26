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
//                      each. Before each line runs: the record must still match its check and its question (lib/awayMode.js
//                      applyPlan), no track branch it names may have moved, and the push guard must give the same answer
//                      as when it was queued (reassess); otherwise it is refused and not run. Only --by owner or theBoard:
//                      in the main session `--by owner` is itself an override, so the round costs ONE dialog; the board
//                      runs it with --by theBoard. A write (the write guard's ask) is never run: it is marked approved and
//                      the line says to make it now.
//
// Used by: queue.mjs (`away`), skills/decide/SKILL.md, the board. Tested in: lib/__tests__/awayMode.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';

import { a, CLI, CONFIG, die, FOLDER, positional, read, require, val } from './context.mjs';

const { OWNER_SAID } = require('./lib/ownedFilesAdd.js');

const AW = require('./lib/awayMode.js');

function status() {
  const s = AW.summary(CONFIG, FOLDER);
  console.log(`Away mode: ${s.text}.`);
  const asks = AW.readAsks(FOLDER);
  for (const [id, r] of Object.entries(asks)) {
    if (r?.status !== 'queued' && !a.includes('--all')) continue;
    const q = r?.status === 'queued' && r?.question !== true ? ' (no owner question yet)' : '';
    console.log(`  ${id.padEnd(8)} ${String(r.status).padEnd(8)} ${r.at?.slice(0, 16) ?? ''}  ${r.rule}  ${r.command}${q}`);
  }
  if (s.open) console.log(`Answer them (${CLI} decide, or the board), then: ${CLI} away apply --by owner ${OWNER_SAID}`);
}

function apply() {
  const by = String(val('--by') ?? '').trim();
  if (!AW.isOwnerBy(by))
    die(`away apply runs the lines the owner approved, so only the owner or the board runs it: ${CLI} away apply [ask-<n> ...] --by owner ${OWNER_SAID}`);
  const only = positional(2, ['--by']);
  const plan = AW.applyPlan(AW.readAsks(FOLDER), read(), only);
  let failed = false;
  for (const id of plan.skip) {
    AW.finish(FOLDER, id, 'skipped', by);
    console.log(`${id}: skipped (answered "${AW.LEAVE}").`);
  }
  for (const r of plan.refuse) console.log(`${r.id}: not run: ${r.why}.`);
  for (const id of plan.wait) console.log(`${id}: not answered yet.`);
  for (const id of plan.run) {
    // Claimed under the lock first: two rounds (the board and the CLI) never run the same line.
    // REV-H1: claim checks the record it returns again under the lock (the same checks as the plan, on a fresh queue).
    const { rec, why } = AW.claim(FOLDER, id, by, { queue: read() });
    if (!rec) {
      console.log(`${id}: not run: ${why ?? 'another round has it'}.`);
      continue;
    }
    if (rec.tool === 'Write') {
      AW.finish(FOLDER, id, 'approved', by);
      console.log(`${id}: approved write, make it now: ${rec.command}`);
      continue;
    }
    const moved = AW.movedTip(rec, { prefix: CONFIG.branchPrefix ?? 'queue/' });
    const check = moved ? { ok: false, why: `the branch of ${moved} moved since the line was queued` } : AW.reassess(rec);
    if (!check.ok) {
      AW.finish(FOLDER, id, 'refused', by, check.why);
      console.log(`${id}: not run: ${check.why}. Run the line again to queue it with what is true now.`);
      continue;
    }
    const sh = AW.shellFor(rec.tool);
    const r = spawnSync(sh.file, [...sh.args, rec.command], { cwd: rec.cwd || process.cwd(), stdio: 'inherit', timeout: 600_000, windowsHide: true });
    const s = r.status === 0 ? 'applied' : 'failed';
    if (s === 'failed') failed = true;
    AW.finish(FOLDER, id, s, by);
    console.log(`${id}: ${s} (exit ${r.status ?? r.error?.code ?? '?'}): ${rec.command}`);
  }
  if (!plan.run.length && !plan.skip.length && !plan.refuse.length && !plan.wait.length) console.log('No queued asks.');
  if (failed) process.exitCode = 1;
}

export function cmdAway() {
  const sub = positional(1, ['--by'])[0] ?? 'status';
  if (sub === 'status' || sub === 'list') return status();
  if (sub === 'on' || sub === 'off') {
    AW.writeState(FOLDER, { on: sub === 'on', by: val('--by') ?? null });
    const s = AW.summary(CONFIG, FOLDER);
    console.log(`Away ${sub}. ${s.text}.`);
    if (sub === 'off' && s.open) console.log(`${s.open} line(s) wait for you: ${CLI} decide, then ${CLI} away apply --by owner ${OWNER_SAID}`);
    return;
  }
  if (sub === 'apply') return apply();
  die(`away [status|on|off|apply [ask-<n> ...] --by owner]`);
}

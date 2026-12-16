#!/usr/bin/env node
// =============================================================
// hook-prompt-shape.mjs: PreToolUse (Bash, PowerShell) deny for command shapes that open an approval dialog (DIALOG-1).
// Shipped installs run it through plugin/hooks/hooks.json: the push guard (matcher Bash|PowerShell|Monitor) folds it in.
//
// lib/promptShape.js lists the shapes and the way around each. A deny goes back to the agent at once with that way;
// the dialog it replaces would wait for the owner. QUEUE_PROMPT_SHAPE=off turns it off. Never in the way otherwise:
// a parse error or a missing command lets the call through.
//
// HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the check is promptShapeDeny below, and hook-push-guard.mjs runs it in its own
// process for every Bash call, so a Bash call no longer starts a node process for this hook alone. Run as a script, this
// file is still the whole hook (the same decision and message), for an install whose settings still list it.
//
// Smoke test: echo '{"tool_name":"Bash","tool_input":{"command":"echo $(date)"}}' | node hook-prompt-shape.mjs
// =============================================================

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * The DIALOG-1 deny reason for one hook payload in the core's names (hookInput.js read), or null for no decision.
 * The Bash and PowerShell tools (in PowerShell only the shapes marked for it, lib/promptShape.js shells); off with
 * QUEUE_PROMPT_SHAPE=off, the shape denials also with guards.promptShape false; only in a project with a queue
 * (lib/projectRoot.js hasQueue, asked last and only when a shape is found, so a plain line costs no file read).
 * Every shape deny ends with OFF_LINE (DIALOG-SHAPE-2).
 * @param {{ tool?: { name?: string, input?: { command?: unknown } } } | null} p
 * PERM-12C: also a main-session owner call that would ask only for a missing --owner-said (ownerSaidDeny below).
 * @param {{ env?: NodeJS.ProcessEnv, hasQueue?: () => boolean, shapeOn?: () => boolean, approvals?: () => { ask: boolean, queueWork: unknown } }} [o]
 *   shapeOn: guards.promptShape (read from the config by default, only when a shape is found)
 *   approvals: the approval setup (approvals.ask and the Permission prompts groups); read from the config by default
 * @returns {{ reason: string, rule: string } | null}
 */
export function promptShapeDeny(p, o = {}) {
  const env = o.env ?? process.env;
  if (env.QUEUE_PROMPT_SHAPE === 'off') return null;
  const tool = p?.tool;
  const hasQueue = o.hasQueue ?? (() => require('./lib/projectRoot.js').hasQueue());
  // PERM-12C: the owner call's dialog comes from the push guard in either shell, so its deny reads PowerShell too.
  // DIALOG-SHAPE-2: the shapes marked for PowerShell (a hand kill, a redirect into a file) are read there too.
  if (tool?.name !== 'Bash' && tool?.name !== 'PowerShell') return null;
  const main = !(typeof p?.agent?.id === 'string' && p.agent.id !== '');
  const shell = tool.name === 'PowerShell' ? 'powershell' : 'bash';
  const shape = require('./lib/promptShape.js').shapeOf(tool.input?.command, { shell, main });
  if (!shape) return ownerSaidDeny(p, o, hasQueue);
  if (!hasQueue()) return null;
  // DIALOG-SHAPE-2: guards.promptShape false (a hidden row) turns the shape denials off; read only when a shape is found.
  if (!(o.shapeOn ?? shapeOnInConfig)()) return null;
  return {
    reason:
      `DIALOG GUARD: a ${shape.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${shape.fix}.\n` +
      OFF_LINE,
    // GUARD-LOG-2: the rule on the guard row is the shape's kind as a word ("command-substitution", "heredoc").
    rule: require('./lib/guardLog.js').promptShapeRule(shape.kind),
  };
}

/** DIALOG-SHAPE-2 (owner 16.12): the last line of every shape deny, the default and the hidden switch that changes it. */
export const OFF_LINE =
  'I stopped this by default (it opens a permission dialog that waits for the owner). To change it: ravenseat settings set guards.promptShape off.';

/** guards.promptShape from the config: on unless it is false. Fails open to on (an unreadable config keeps the default). */
function shapeOnInConfig() {
  try {
    return require('./lib/queueConfig.js').config()?.guards?.promptShape !== false;
  } catch {
    return true; // error-ignored: the default (on) stands
  }
}

/** A line that may hold an owner call: the only lines ownerSaidDeny reads on (a plain line costs no config read). */
const OWNER_CALL_SHAPED = /--(?:set-)?by[\s=]+["']?owner\b|--apply-recommended\b/i;

/**
 * PERM-12C (owner 14.12: a dialog at night stops the queue until morning, and that time does not come back): a
 * main-session `resolve|decide|plan|catalog ... --by owner` (plan: --set-by owner) that the push guard would ask about
 * only because it has no readable --owner-said is denied at once with the fix line (lib/approvalAsk.js ownerSaidMissing,
 * the push guard's own reading). Only while approvals.ask is off and a Permission prompts group that covers the command
 * is in force; approvals.ask on keeps its dialog (the dialog is the yes there). A subagent is never read here: the agent
 * guard denies its --by owner anyway. Fails open: an error or an unreadable setup is no decision.
 */
function ownerSaidDeny(p, o, hasQueue) {
  const command = p?.tool?.input?.command;
  if (typeof command !== 'string' || !OWNER_CALL_SHAPED.test(command)) return null;
  if (typeof p?.agent?.id === 'string' && p.agent.id !== '') return null;
  try {
    if (!hasQueue()) return null;
    const setup = (o.approvals ?? approvalSetup)();
    if (!setup) return null;
    const fix = require('./lib/approvalAsk.js').ownerSaidMissing(command, setup);
    return fix ? { reason: fix, rule: 'owner-said-missing' } : null;
  } catch {
    return null; // error-ignored: no decision; the push guard's own question stays
  }
}

/**
 * The approval setup as the push guard reads it: approvals.ask, and the groups from the config, queue.json and the
 * permissions-managed.json record (KS-S30, EX-S18 review L1: approvalAsk.js queueWorkInFolder, the push guard's reading).
 * Exported for the tests; `qc` (tests) the queueConfig module to use.
 */
export function approvalSetup(qc = null) {
  const AA = require('./lib/approvalAsk.js');
  const QC = qc ?? require('./lib/queueConfig.js');
  const k = QC.config();
  let queue = null;
  let folder = null;
  try {
    folder = QC.dataFolder();
    queue = require('./lib/hookQueueRead.js').queueOf(folder);
  } catch {
    queue = null; // error-ignored: no data folder; the config's switches alone
  }
  return { ask: AA.setupOf(k).ask, queueWork: AA.queueWorkInFolder(k, queue, folder) };
}

/** True when this file is the process's own script (not imported by the push guard or a test). */
function runAsHook() {
  try {
    const self = fileURLToPath(import.meta.url);
    const arg = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : '';
    return path.resolve(arg).toLowerCase() === fs.realpathSync(self).toLowerCase();
  } catch {
    return false; // error-ignored: not sure, so no stdin read and no exit (an import never runs the hook)
  }
}

if (runAsHook()) {
  if (process.env.QUEUE_PROMPT_SHAPE === 'off') process.exit(0);
  // Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only): exit at once.
  try {
    if (require('./lib/outsideProject.js').outside()) process.exit(0);
  } catch {
    // error-ignored: not sure, so the full check below decides
  }
  // Not a queue project (no queue.config.json, or no queue.json yet; U3): do nothing. A plugin's hooks run in every
  // project the user opens.
  if (!require('./lib/projectRoot.js').hasQueue()) process.exit(0);

  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    // error-ignored: unreadable input lets the call through
    process.exit(0);
  }
  const HK = require('./lib/clients/index.js').clientFor().hooks;
  const p = HK.read(input);
  const d = promptShapeDeny(p, { hasQueue: () => true });
  if (d) {
    // GUARD-LOG-2: one guard-deny row (lib/guardLog.js, guardLog.enabled): the guard and the shape's kind, never the
    // command. The push guard writes the same row when it runs this check for a Bash call (HOOK-MERGE-1).
    logDeny(p, d.rule);
    process.stdout.write(JSON.stringify(HK.deny('PreToolUse', d.reason)));
  }
}

/** The deny's row in the time log. Never throws: the row is measurement only. */
function logDeny(p, rule) {
  try {
    const GL = require('./lib/guardLog.js');
    GL.recordHook({ guard: 'prompt-shape', rule, decision: 'deny', input: p, ms: GL.elapsedMs() });
  } catch {
    // error-ignored: the decision stands without its row
  }
}

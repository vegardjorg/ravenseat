#!/usr/bin/env node
// =============================================================
// hook-prompt-shape.mjs: PreToolUse (Bash, PowerShell) deny for command shapes that open an approval dialog (DIALOG-1).
// Shipped installs run it through plugin/hooks/hooks.json: the push guard (matcher Bash|PowerShell|Monitor) folds it in.
//
// lib/promptShape.js lists the shapes and the way around each. A deny goes back to the agent at once with that way;
// the dialog it replaces would wait for the owner. QUEUE_PROMPT_SHAPE=off turns it off. Never in the way otherwise:
// a parse error or a missing command lets the call through.
//
// QUEUE-LOCK-1: it also denies a reader (grep, rg, findstr, Select-String, cat, Get-Content ...) on a path inside the
// data folder (lib/storeHolder.js dataReadDeny), with the way to the same data (ravenseat info, show --filter, the Read
// tool): a long read held queue.json open and stopped every queue write. Only paths that resolve into the data folder.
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
  // DIALOG-SHAPE-2: the shapes marked for PowerShell (a hand kill, a redirect into a file) are read there too.
  if (tool?.name !== 'Bash' && tool?.name !== 'PowerShell') return null;
  const main = !(typeof p?.agent?.id === 'string' && p.agent.id !== '');
  const shell = tool.name === 'PowerShell' ? 'powershell' : 'bash';
  // QUEUE-LOCK-1: a reader (grep, cat, Get-Content ...) on a file in the data folder holds it open while it runs, and a
  // long one stopped every queue write (18.12). Denied with the way to the same data; only paths inside the data folder.
  const dataRead = dataReadOf(tool.input?.command, { shell, cwd: p?.cwd, hasQueue, dataFolder: o.dataFolder });
  if (dataRead) return dataRead;
  const shape = require('./lib/promptShape.js').shapeOf(tool.input?.command, { shell, main });
  if (!shape) return null;
  if (!hasQueue()) return null;
  // DIALOG-SHAPE-2: guards.promptShape false (a hidden row) turns the shape denials off; read only when a shape is found.
  if (!(o.shapeOn ?? shapeOnInConfig)()) return null;
  return {
    // refusal: dialog-shape
    reason:
      `DIALOG GUARD: a ${shape.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${shape.fix}.\n` +
      OFF_LINE,
    // GUARD-LOG-2: the rule on the guard row is the shape's kind as a word ("command-substitution", "heredoc").
    rule: require('./lib/guardLog.js').promptShapeRule(shape.kind),
  };
}

/**
 * The data folder read deny (lib/storeHolder.js dataReadDeny), or null. The data folder comes from the config
 * (queueConfig dataFolder) and is read only when the line has a reader word on a path; fails open on any error.
 * o.dataFolder (tests): the data folder's absolute path, or a function that gives it.
 */
function dataReadOf(command, o) {
  try {
    if (typeof command !== 'string' || !command) return null;
    const SH = require('./lib/storeHolder.js');
    const folder = () => (typeof o.dataFolder === 'function' ? o.dataFolder() : (o.dataFolder ?? require('./lib/queueConfig.js').dataFolder()));
    // The cheap look first (no config read); the queue check and the data folder only for a line that may match.
    const probe = SH.dataReadDeny(command, { dataFolder: '/', cwd: '/', shell: o.shell, platform: 'linux' });
    if (!probe || !o.hasQueue()) return null;
    return SH.dataReadDeny(command, { dataFolder: folder(), cwd: typeof o.cwd === 'string' && o.cwd ? o.cwd : process.cwd(), shell: o.shell });
  } catch {
    return null; // error-ignored: the read check fails open, as the shape check does
  }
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

// PERM-12C's OWNER-SAID GUARD (a deny for an owner call with no --owner-said) is gone (LOCK-GUARD-1, owner 17.12): the
// push guard takes the owner's newest chat line itself for such a call (lib/approvalAsk.js findingOf, autoSaid) and
// records it with the call, so the call no longer costs a turn.

/**
 * The approval setup as the push guard reads it: approvals.ask, and the groups from the config, queue.json and the
 * permissions-managed.json record (KS-S30, EX-S18 review L1: approvalAsk.js queueWorkInFolder, the push guard's reading).
 * Exported for the tests; `qc` (tests) the queueConfig module to use.
 */
export function approvalSetup(qc = null) {
  const AA = require('./lib/approval/setup.js');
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
    process.stdout.write(JSON.stringify(HK.deny('PreToolUse', d.reason))); // refusal-emit: promptShapeDeny's reason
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

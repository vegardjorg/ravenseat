#!/usr/bin/env node
// =============================================================
// hook-prompt-shape.mjs: PreToolUse (Bash) deny for command shapes that open an approval dialog (DIALOG-1).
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
 * Only the Bash tool; off with QUEUE_PROMPT_SHAPE=off; only in a project with a queue (lib/projectRoot.js hasQueue,
 * asked last and only when a shape is found, so a plain line costs no file read).
 * @param {{ tool?: { name?: string, input?: { command?: unknown } } } | null} p
 * @param {{ env?: NodeJS.ProcessEnv, hasQueue?: () => boolean }} [o]
 * @returns {{ reason: string, rule: string } | null}
 */
export function promptShapeDeny(p, o = {}) {
  const env = o.env ?? process.env;
  if (env.QUEUE_PROMPT_SHAPE === 'off') return null;
  const tool = p?.tool;
  if (tool?.name !== 'Bash') return null;
  const shape = require('./lib/promptShape.js').shapeOf(tool.input?.command);
  if (!shape) return null;
  const hasQueue = o.hasQueue ?? (() => require('./lib/projectRoot.js').hasQueue());
  if (!hasQueue()) return null;
  return {
    reason: `DIALOG GUARD: a ${shape.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${shape.fix}.`,
    // GUARD-LOG-2: the rule on the guard row is the shape's kind as a word ("command-substitution", "heredoc").
    rule: require('./lib/guardLog.js').promptShapeRule(shape.kind),
  };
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

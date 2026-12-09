// =============================================================
// clients/antigravity/work.js: which Antigravity tool calls are real work (the SPINNING detector, lib/trackSpin.js).
//
// The same kinds as lib/clients/claude/work.js ('bookkeeping', 'wait', 'read' with a key, 'work'), with Antigravity's
// tool names from ./facts.js: update_focus and update_steps are bookkeeping, schedule and ask_question wait, a
// manage_task list/status or a manage_subagents list waits, a run_command that only sleeps waits. The sleep rule is
// the Claude adapter's onlySleeps (the shells are the same), so the two never drift apart.
// Not wired: trackSpin still asks the default client (build plan B7). Pure.
// Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

const { TOOLS } = require('./facts.js');
const { onlySleeps } = require('../claude/work.js');

const BOOKKEEPING = new Set(TOOLS.bookkeeping);
const WAIT_TOOLS = new Set(TOOLS.wait);
const READ_TOOLS = new Set(TOOLS.read);
const SHELLS = new Set(TOOLS.shell);

/**
 * Classify one Antigravity tool call.
 * @param {{ name?: string, input?: Record<string, unknown>, args?: Record<string, unknown> }} call
 * @param {{ readOnlyBash?: (cmd: string) => boolean }} [opts] readOnlyBash: lib/turnTools.js, so a reading command
 *   (git status, cat ...) counts as a read
 * @returns {{ kind: 'bookkeeping'|'wait'|'read'|'work', key?: string }}
 */
function callKind(call, opts = {}) {
  const name = String(call?.name ?? '');
  const input =
    call?.input && typeof call.input === 'object' ? call.input : call?.args && typeof call.args === 'object' ? call.args : {};

  if (BOOKKEEPING.has(name)) return { kind: 'bookkeeping' };
  if (WAIT_TOOLS.has(name)) return { kind: 'wait' };
  if (name === 'manage_task' && ['list', 'status'].includes(String(input.Action ?? ''))) return { kind: 'wait' };
  if (name === 'manage_subagents' && String(input.Action ?? '') === 'list') return { kind: 'wait' };
  if (READ_TOOLS.has(name)) return { kind: 'read', key: `${name}:${JSON.stringify(input)}` };

  if (SHELLS.has(name)) {
    const command = String(input.CommandLine ?? input.command ?? '');
    if (onlySleeps(command)) return { kind: 'wait' };
    if (typeof opts.readOnlyBash === 'function') {
      try {
        if (opts.readOnlyBash(command)) return { kind: 'read', key: `${name}:${command.trim()}` };
      } catch {
        // A command the reader cannot judge counts as work.
      }
    }
  }
  return { kind: 'work' };
}

module.exports = { callKind, onlySleeps };

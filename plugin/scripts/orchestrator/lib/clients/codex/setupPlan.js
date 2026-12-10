// =============================================================
// clients/codex/setupPlan.js: the Codex hook registration as DATA for the owner to review (CX-INT-1, from
// plans/codex-adapter-prototype/setup-plan.js, read line by line). Build plan B2, B6 and B9.
//
// buildHookPlan({ node, bridge, policy, platform }) returns { installed: false, verified: false, hooks, requiredChecks }:
// one command per event that runs ./bridge.cjs with the trusted policy, quoted for the platform's shell. It writes
// nothing and registers nothing; a later setup step shows the plan, merges it with the user's own Codex settings and
// asks before it writes. The plan registers SessionStart (compact re-injection runs there) and not PostCompact, so the
// context is not injected twice. requiredChecks lists what must be tried on a real Codex before the plan is trusted.
//
// NOT VERIFIED (build plan A4, B6): the config shape (`hooks.<Event>[].hooks[] { type, command, timeout,
// additionalContextLimit }`) and the event names come from the prototype's reading of the Codex hook docs (7 Dec 2026).
// Pure, no I/O. Tested in lib/__tests__/clientCodexBridge.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/** The events the plan registers. */
const PLAN_EVENTS = Object.freeze([
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'SessionStart',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'PreCompact',
  'UserPromptSubmit',
]);
/** The hook timeout in seconds; ./bridge.cjs DEADLINE_MS stays under it. */
const HOOK_TIMEOUT_SEC = 5;
const REQUIRED_CHECKS = Object.freeze([
  'policy session binding',
  'hook trust',
  'tool coverage',
  'failure behavior',
  'worktree permissions',
  'policy event idempotency',
]);

/** One absolute path quoted for the platform's shell; throws when it cannot be quoted safely. */
function quote(value, platform) {
  // Judge the path by the TARGET platform's rules, not the host's: a Windows plan built on Linux CI is still absolute.
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  if (typeof value !== 'string' || !pathApi.isAbsolute(value) || /[\r\n\0]/.test(value))
    throw new Error('Absolute local path required');
  if (platform === 'win32') {
    if (/["%!&|<>^]/.test(value)) throw new Error('Path cannot be safely used in a Windows hook command');
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Returns data only. The caller must review, merge and install it later. */
function buildHookPlan({ node, bridge, policy, platform = process.platform }) {
  const command = `${quote(node, platform)} ${quote(bridge, platform)} --policy ${quote(policy, platform)}`;
  const hooks = Object.fromEntries(
    PLAN_EVENTS.map((event) => [
      event,
      [{ hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SEC, additionalContextLimit: 2000 }] }],
    ]),
  );
  return { installed: false, verified: false, hooks, requiredChecks: [...REQUIRED_CHECKS] };
}

module.exports = { buildHookPlan, PLAN_EVENTS, HOOK_TIMEOUT_SEC };

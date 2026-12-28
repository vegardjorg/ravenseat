// =============================================================
// clients/codex/setupPlan.js: the Codex hook registration as DATA for the owner to review (CX-INT-1, from
// plans/codex-adapter-prototype/setup-plan.js, read line by line). Build plan B2, B6 and B9.
//
// buildHookPlan({ node, bridge, policy, platform, worktrees }) returns { installed: false, verified: false, hooks, requiredChecks }:
// one command per event that runs ./bridge.cjs with the trusted policy, quoted for the platform's shell. It writes
// nothing and registers nothing; ./setupApply.js (`ravenseat setup --client codex [--apply]`) shows the plan, merges it
// with the user's own Codex hook file and writes only with --apply. The plan registers SessionStart (compact re-injection runs there) and not PostCompact, so the
// context is not injected twice. requiredChecks lists what must be tried on a real Codex before the plan is trusted.
//
// The config shape (`hooks.<Event>[].hooks[] { type, command, timeout, additionalContextLimit }`) and the event names come
// from the Codex hook docs (7 Dec 2026). What a real Codex has run since, and what not: ./setupApply.js UNVERIFIED.
// CX-INT-1b: a Windows path with $ or backtick is refused (PowerShell), and so is a bridge or policy path inside one
// of the listed worktrees (./bridge.cjs judges its policy by real path, but cannot tell that it runs from a worktree).
// CX-SEC-1: a Windows UNC or device path and a path with a trailing backslash are refused too.
// CDX-HOOK-PS-1: on Windows the command starts with PowerShell's call operator (`& `), measured with codex-cli 0.179.0:
// without it every hook failed and no guard ran. ./setupApply.js OUR_COMMANDS knows the line with and without it.
// Pure, no I/O. Tested in lib/__tests__/clientCodexBridge.test.ts and clientCodexHardening.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

/**
 * The events the plan registers: only those ./policyCodex.js decide answers, since the user approves each hook (CODEX-COMPACT-1).
 * One taken out here is removed from the user's file at the next apply (./setupApply.js mergeHooks).
 */
const PLAN_EVENTS = Object.freeze(['PreToolUse', 'PermissionRequest', 'SessionStart']);
/**
 * The events that can give the model no context: Codex 0.179.0 warns at every start when such a hook has a limit for it. A hook
 * has no name or description there (its fields are command, commandWindows, timeout, async, statusMessage, onFailure,
 * includeWorkspaceRoots and additionalContextLimit), so /hooks says "Unnamed hook".
 */
const NO_CONTEXT = new Set(['PermissionRequest']);
/**
 * The hook timeout in seconds. ./bridge.cjs DEADLINE_MS stays under it, and so does the policy's budget: a git call in the
 * guards blocks the bridge's own timer until then (antigravity/policyAntigravity.js BUDGET_MS, 11 s), and what Codex does
 * with a hook that is too slow is not known. A new value reaches an installed hook only at the next setup, so the budget
 * cannot simply grow with it.
 */
const HOOK_TIMEOUT_SEC = 15;
const REQUIRED_CHECKS = Object.freeze([
  'policy session binding',
  'hook trust',
  'tool coverage',
  'failure behavior',
  'worktree permissions',
  'policy event idempotency',
]);

/**
 * What a Windows hook command cannot hold inside double quotes. cmd.exe: " % ! & | < > ^. PowerShell (CX-INT-1b,
 * review L2): $ and backtick expand inside double quotes, and the typographic quotes U+2018 to U+201E end a quoted
 * string there as " and ' do.
 */
const WINDOWS_UNSAFE = /["%!&|<>^$`‘-„]/;

/** The path API of the TARGET platform, not the host's: a Windows plan built on Linux CI is still absolute. */
function pathApiFor(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** One absolute path quoted for the platform's shell; throws when it cannot be quoted safely. */
function quote(value, platform) {
  const pathApi = pathApiFor(platform);
  if (typeof value !== 'string' || !pathApi.isAbsolute(value) || /[\r\n\0]/.test(value))
    throw new Error('Absolute local path required');
  if (platform === 'win32') {
    // CX-SEC-1 (audit 12.12): a UNC or device path (\\host\share, //host/share, \\?\) runs code from another machine or
    // namespace, and a trailing backslash escapes the closing quote ("C:\a\" reads as C:\a" plus the rest).
    if (/^[\\/]{2}/.test(value)) throw new Error('A network (UNC) or device path cannot be used in a hook command');
    if (value.endsWith('\\')) throw new Error('Path cannot end with a backslash in a Windows hook command');
    if (WINDOWS_UNSAFE.test(value)) throw new Error('Path cannot be safely used in a Windows hook command');
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Throws when file lies inside one of the worktrees (absolute roots, as `git worktree list` gives them). CX-INT-1b
 * (review L1): a bridge in a worktree trusts the policy files of that worktree, and a worker can write them. Windows
 * paths compare without case. Pure: the caller lists the worktrees, so a worktree outside the main tree is covered too.
 */
function refuseInWorktree(file, worktrees, platform) {
  const pathApi = pathApiFor(platform);
  const fold = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  for (const root of worktrees) {
    const rel = pathApi.relative(fold(pathApi.resolve(root)), fold(pathApi.resolve(file)));
    if (rel === '' || (rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel)))
      throw new Error('The bridge and the policy cannot be registered from inside a worktree');
  }
}

/** The worktree roots as a checked list of absolute paths. */
function worktreeRoots(worktrees, platform) {
  if (!Array.isArray(worktrees)) throw new Error('worktrees must be a list of absolute worktree paths');
  const pathApi = pathApiFor(platform);
  for (const root of worktrees) {
    if (typeof root !== 'string' || !pathApi.isAbsolute(root) || /[\r\n\0]/.test(root))
      throw new Error('worktrees must be a list of absolute worktree paths');
  }
  return worktrees;
}

/**
 * Returns data only. The caller must review, merge and install it later. worktrees: the absolute roots of the repo's
 * worktrees (`git worktree list`); a bridge or policy inside one is refused.
 */
function buildHookPlan({ node, bridge, policy, platform = process.platform, worktrees = [] }) {
  const roots = worktreeRoots(worktrees, platform);
  // Codex runs a hook in PowerShell on Windows, where a line that starts with a quoted path is a text: & makes it a call.
  const call = platform === 'win32' ? '& ' : '';
  const command = `${call}${quote(node, platform)} ${quote(bridge, platform)} --policy ${quote(policy, platform)}`;
  for (const file of [bridge, policy]) refuseInWorktree(file, roots, platform);
  const hooks = Object.fromEntries(
    PLAN_EVENTS.map((event) => [
      event,
      [{ hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SEC, ...(NO_CONTEXT.has(event) ? {} : { additionalContextLimit: 2000 }) }] }],
    ]),
  );
  return { installed: false, verified: false, hooks, requiredChecks: [...REQUIRED_CHECKS] };
}

/**
 * COMPACT-CLIENTS-1: where Codex compacts a session of a project that has a queue, as the one line setup adds to the project's
 * .codex/config.toml. Seen with codex-cli 0.179.0 (28 Dec 2026, a limit of 25000): it compacted when the project is trusted, did
 * not when it is not, and a key Codex does not know stopped nothing.
 */
const COMPACT_TOKENS = 200_000;
const COMPACT_KEY = 'model_auto_compact_token_limit';
const COMPACT_LINE = `${COMPACT_KEY} = ${COMPACT_TOKENS} # added by ravenseat setup; change the number as you like`;
/** The key with a value on a line that is no comment, in any table (a profile too): then the user has chosen. */
const HAS_LIMIT = new RegExp(`^(?![ \\t]*#).*\\b${COMPACT_KEY}["']?[ \\t]*=`, 'm');

/** Does this TOML text set the limit? A mention that only looks like it counts too: then nothing is written. */
const setsCompactLimit = (text) => HAS_LIMIT.test(text);

/** The text with our line first, since a key after a table's header would belong to that table. Every other byte stays. */
function withCompactLine(text) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  return `${bom}${COMPACT_LINE}${eol}${text.slice(bom.length)}`;
}

/** The text without our line, or null when it is not there as setup wrote it (the user changed or removed it). */
function withoutCompactLine(text) {
  const at = text.indexOf(COMPACT_LINE);
  if (at < 0 || !/^(?:\uFEFF|\u00EF\u00BB\u00BF)?$/.test(text.slice(text.lastIndexOf('\n', at) + 1, at))) return null; // nothing but a BOM before it, read as utf8 or latin1
  const rest = text.slice(at + COMPACT_LINE.length);
  const eol = rest.match(/^(?:\r?\n|$)/);
  return eol ? text.slice(0, at) + rest.slice(eol[0].length) : null;
}

module.exports = { buildHookPlan, PLAN_EVENTS, HOOK_TIMEOUT_SEC, COMPACT_TOKENS, COMPACT_LINE, setsCompactLimit, withCompactLine, withoutCompactLine };

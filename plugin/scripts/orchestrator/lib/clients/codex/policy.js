// =============================================================
// clients/codex/policy.js: binds the existing Ravenseat rules to the Codex hook codec (CX-INT-1, from
// plans/codex-adapter-prototype/policy.js, read line by line). Build plan B6.
//
// createPolicy({ lookupRun, assessWrite, assessShell, assessOtherTool, onEvent }) returns { resolveContext, decide } for
// ./bridge.cjs. Every rule is injected by the host integration (for example lib/writeGuard.js assessWrite); this module
// imports no rule and never touches the registry. A patch sends every target to assessWrite, and a denial of any target
// wins over an earlier owner question. Tools that are neither a patch nor the shell go to assessOtherTool, which the
// integration must decide on explicitly (MCP, spawn, stdin): there is no default pass. A shell call that runs
// apply_patch is a patch (CX-INT-1b, review L3): ./patchPaths.js fromShell gives its targets to assessWrite, and a form
// it cannot read is denied.
//
// NOT VERIFIED (build plan A3): the shell tool's name in a Codex hook payload. SHELL_TOOLS holds the prototype's guess;
// a shell call under another name goes to assessOtherTool, so a wrong guess is refused there, not let through.
//
// The shipped host is ./policyCodex.js. A patch in a shell call is read from every folder the call can run in (shellDirs).
// Pure. Tested in lib/__tests__/clientCodexHooks.test.ts and policyCodex.test.ts.
// =============================================================
'use strict';

const PATCH = require('./patchPaths.js');

/** The tool names treated as a shell command (tool_input.command is the command line). */
const SHELL_TOOLS = new Set(['Bash']);
const WRITE_KINDS = new Set(['pass', 'deny', 'ask']);

/**
 * @param {{ lookupRun: Function, assessWrite: Function, assessShell: Function, assessOtherTool: Function,
 *   onEvent?: Function, shellDirs?: (input: object) => string[] }} rules
 */
function createPolicy({ lookupRun, assessWrite, assessShell, assessOtherTool, onEvent, shellDirs = (input) => [input.cwd] } = {}) {
  for (const [name, callback] of Object.entries({ lookupRun, assessWrite, assessShell, assessOtherTool })) {
    if (typeof callback !== 'function') throw new TypeError(`${name} callback required`);
  }
  return {
    /** The trusted run for a payload's session and agent; an unknown run throws. */
    async resolveContext(raw) {
      const context = await lookupRun({ session: raw?.session_id, agent: raw?.agent_id ?? null, cwd: raw?.cwd });
      if (!context) throw new Error('Unknown Codex run');
      return context;
    },
    async decide(input, context) {
      if (!['PreToolUse', 'PermissionRequest'].includes(input.event)) {
        return onEvent ? onEvent(input, context) : { kind: 'pass' };
      }
      /** Check every target; any denial wins over an earlier owner question. */
      const assessTargets = async (paths) => {
        let question = null;
        for (const filePath of paths) {
          const result = await assessWrite({ input, context, filePath });
          if (!result || !WRITE_KINDS.has(result.kind)) throw new Error('Invalid write policy result');
          if (result.kind === 'deny') return result;
          if (result.kind === 'ask') question = result;
        }
        return question ?? { kind: 'pass' };
      };
      if (input.tool.name === 'apply_patch') return assessTargets(input.tool.paths);
      if (SHELL_TOOLS.has(input.tool.name)) {
        if (typeof input.tool.input?.command !== 'string') throw new Error('Missing shell command');
        // CX-INT-1b (review L3): Codex runs `apply_patch <<'EOF'` from the shell as a patch, so its targets go to the
        // write rule like an apply_patch call's; a form the reader cannot follow is denied, never left to the shell rule.
        const patches = shellDirs(input).map((dir) => PATCH.fromShell(input.tool.input.command, dir)).filter(Boolean);
        const refused = patches.find((patch) => patch.refused)?.refused;
        if (refused) return { kind: 'deny', reason: refused };
        if (patches.length) return assessTargets(new Set(patches.flatMap((patch) => patch.paths)));
        return assessShell(input, context);
      }
      return assessOtherTool(input, context);
    },
  };
}

module.exports = { createPolicy, SHELL_TOOLS };

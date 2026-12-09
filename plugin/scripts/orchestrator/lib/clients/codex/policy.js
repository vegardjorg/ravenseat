// =============================================================
// clients/codex/policy.js: binds the existing Ravenseat rules to the Codex hook codec (CX-INT-1, from
// plans/codex-adapter-prototype/policy.js, read line by line). Build plan B6.
//
// createPolicy({ lookupRun, assessWrite, assessShell, assessOtherTool, onEvent }) returns { resolveContext, decide } for
// ./bridge.cjs. Every rule is injected by the host integration (for example lib/writeGuard.js assessWrite); this module
// imports no rule and never touches the registry. A patch sends every target to assessWrite, and a denial of any target
// wins over an earlier owner question. Tools that are neither a patch nor the shell go to assessOtherTool, which the
// integration must decide on explicitly (MCP, spawn, stdin): there is no default pass.
//
// NOT VERIFIED (build plan A3): the shell tool's name in a Codex hook payload. SHELL_TOOLS holds the prototype's guess;
// a shell call under another name goes to assessOtherTool, so a wrong guess is refused there, not let through.
//
// INERT: nothing outside the tests calls it. Pure. Tested in lib/__tests__/clientCodexHooks.test.ts.
// =============================================================
'use strict';

/** The tool names treated as a shell command (tool_input.command is the command line). */
const SHELL_TOOLS = new Set(['Bash']);
const WRITE_KINDS = new Set(['pass', 'deny', 'ask']);

/**
 * @param {{ lookupRun: Function, assessWrite: Function, assessShell: Function, assessOtherTool: Function,
 *   onEvent?: Function }} rules
 */
function createPolicy({ lookupRun, assessWrite, assessShell, assessOtherTool, onEvent } = {}) {
  for (const [name, callback] of Object.entries({ lookupRun, assessWrite, assessShell, assessOtherTool })) {
    if (typeof callback !== 'function') throw new TypeError(`${name} callback required`);
  }
  return {
    /** The trusted run for a payload's session and agent; an unknown run throws. */
    async resolveContext(raw) {
      const context = await lookupRun({ session: raw?.session_id, agent: raw?.agent_id ?? null });
      if (!context) throw new Error('Unknown Codex run');
      return context;
    },
    async decide(input, context) {
      if (!['PreToolUse', 'PermissionRequest'].includes(input.event)) {
        return onEvent ? onEvent(input, context) : { kind: 'pass' };
      }
      if (input.tool.name === 'apply_patch') {
        // Check every target; any denial wins over an earlier owner question.
        let question = null;
        for (const filePath of input.tool.paths) {
          const result = await assessWrite({ input, context, filePath });
          if (!result || !WRITE_KINDS.has(result.kind)) throw new Error('Invalid write policy result');
          if (result.kind === 'deny') return result;
          if (result.kind === 'ask') question = result;
        }
        return question ?? { kind: 'pass' };
      }
      if (SHELL_TOOLS.has(input.tool.name)) {
        if (typeof input.tool.input?.command !== 'string') throw new Error('Missing shell command');
        return assessShell(input, context);
      }
      return assessOtherTool(input, context);
    },
  };
}

module.exports = { createPolicy, SHELL_TOOLS };

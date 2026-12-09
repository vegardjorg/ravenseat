// =============================================================
// clients/antigravity/policy.js: binds the queue's own guard rules to the normalized Antigravity hook input.
//
// createPolicy takes the rules as callbacks (the host wiring passes lib/writeGuard.js assessWrite, lib/pushGuard.js
// assess and so on, build plan B6) and returns { resolveContext, decide } for ./bridge.cjs:
//   resolveContext   the trusted run context for a conversationId (lookupRun); an unknown conversation throws, so it
//                    never gets a role by default (fail closed, open question A3)
//   decide           PreToolUse only: every write target through assessWrite (strictest answer wins: deny > force_ask
//                    > ask > pass); run_command and manage_task send_input through assessShell; BypassSandbox=true
//                    from any role but the orchestrator is denied before assessShell runs; reads through assessRead
//                    when given; subagent tools are denied for every role but the orchestrator unless assessSubagent
//                    decides; everything else through assessOtherTool. Other events go to onEvent (default: pass).
// No defaults that allow: the four required callbacks must be given, and a callback answer outside pass, ask,
// force_ask and deny throws. Pure (no I/O of its own). Tested in lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const { TOOLS } = require('./facts.js');
const { WRITE_TOOLS, READ_TOOLS } = require('./toolPaths.js');

const SUBAGENT_TOOLS = new Set(TOOLS.subagent);
const PRECEDENCE = Object.freeze({ pass: 0, ask: 1, force_ask: 2, deny: 3 });

function checkResult(result, label) {
  if (!result || !['pass', 'ask', 'force_ask', 'deny'].includes(result.kind)) throw new Error(`Invalid ${label} policy result`);
  return result;
}

/** The strictest answer over a list of paths; stops at the first deny. */
async function strictest(paths, assess, label) {
  let worst = { kind: 'pass' };
  for (const filePath of paths) {
    const result = checkResult(await assess(filePath), label);
    if (PRECEDENCE[result.kind] > PRECEDENCE[worst.kind]) worst = result;
    if (worst.kind === 'deny') return worst;
  }
  return worst;
}

/**
 * @param {{ lookupRun: Function, assessWrite: Function, assessShell: Function, assessOtherTool: Function,
 *   assessRead?: Function|null, assessSubagent?: Function|null, onEvent?: Function|null }} o
 */
function createPolicy({ lookupRun, assessWrite, assessShell, assessOtherTool, assessRead = null, assessSubagent = null, onEvent = null }) {
  for (const [name, fn] of Object.entries({ lookupRun, assessWrite, assessShell, assessOtherTool })) {
    if (typeof fn !== 'function') throw new TypeError(`${name} callback required`);
  }
  for (const [name, fn] of Object.entries({ assessRead, assessSubagent, onEvent })) {
    if (fn !== null && typeof fn !== 'function') throw new TypeError(`${name} must be a function`);
  }

  return {
    async resolveContext(raw) {
      const conversationId = raw?.conversationId;
      if (typeof conversationId !== 'string' || !conversationId.trim()) throw new Error('Missing Antigravity conversationId');
      const context = await lookupRun({ conversationId, cwd: raw.cwd ?? null });
      if (!context) throw new Error('Unknown Antigravity conversation (fail-closed)');
      return context;
    },

    async decide(input, context) {
      if (input.event !== 'PreToolUse') return onEvent ? onEvent(input, context) : { kind: 'pass' };
      const name = input.tool.name;

      if (WRITE_TOOLS.has(name)) {
        return strictest(input.tool.paths, (filePath) => assessWrite({ input, context, filePath }), 'write');
      }

      if (name === 'run_command') {
        if (typeof input.tool.input?.CommandLine !== 'string') throw new Error('Missing run_command CommandLine');
        if (input.tool.bypassSandbox && context.role !== 'orchestrator') {
          return { kind: 'deny', reason: `Sandbox guard: role "${context.role}" may not run commands with BypassSandbox=true.` };
        }
        return checkResult(await assessShell(input, context), 'shell');
      }

      if (name === 'manage_task' && input.tool.input?.Action === 'send_input') {
        if (typeof input.tool.input?.Input !== 'string') throw new Error('Missing manage_task send_input Input');
        return checkResult(await assessShell(input, context), 'shell');
      }

      if (READ_TOOLS.has(name)) {
        if (!assessRead) return checkResult(await assessOtherTool(input, context), 'other-tool');
        if (input.tool.paths.length === 0) return checkResult(await assessRead({ input, context, filePath: null }), 'read');
        return strictest(input.tool.paths, (filePath) => assessRead({ input, context, filePath }), 'read');
      }

      if (SUBAGENT_TOOLS.has(name)) {
        if (assessSubagent) return checkResult(await assessSubagent(input, context), 'subagent');
        if (context.role !== 'orchestrator') {
          return { kind: 'deny', reason: `Delegation guard: role "${context.role}" may not invoke ${name}.` };
        }
        return checkResult(await assessOtherTool(input, context), 'other-tool');
      }

      // schedule, ask_question, search_web, MCP tools and tools this file does not know.
      return checkResult(await assessOtherTool(input, context), 'other-tool');
    },
  };
}

module.exports = { createPolicy };

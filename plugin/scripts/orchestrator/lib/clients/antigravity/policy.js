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
// The hook guard (AG-INT-1b, review L2) comes first: a write into a `.agents` or `.gemini` folder or into this folder
// (bridge.cjs, the policy) is denied for every role but the orchestrator, who gets force_ask (a deny from assessWrite
// still wins); a shell line or send_input that names `.agents` or `.gemini` is denied the same way before assessShell.
// The shell part reads text only, so like lib/writeGuard.js it stops mistakes and casual tampering, not a determined
// script; the write part checks the real path (lib/pathKey.js), so a link into a protected folder counts.
// No defaults that allow: the four required callbacks must be given, and a callback answer outside pass, ask,
// force_ask and deny throws. Pure apart from the real path lookup (no writes). Tested in
// lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const { TOOLS } = require('./facts.js');
const { WRITE_TOOLS, READ_TOOLS } = require('./toolPaths.js');
const PK = require('../../pathKey.js');

const SUBAGENT_TOOLS = new Set(TOOLS.subagent);
const PRECEDENCE = Object.freeze({ pass: 0, ask: 1, force_ask: 2, deny: 3 });

/**
 * The hook guard's own files (AG-INT-1b, review L2): Antigravity reads hooks.json, plugins and rules from a `.agents`
 * folder in the workspace and from `.gemini` (the global config), and the hook command names this folder's bridge.cjs
 * and a policy path. An agent that could write any of them could point the hook at a policy of its own. Folder names
 * compare case folded on every platform (stricter than the file system needs, never looser).
 */
const HOOK_FOLDERS = Object.freeze(['.agents', '.gemini']);
/** The same folder names in a shell line, as a whole path part (so `my.agents` or `.agentsx` is not one). */
const HOOK_FOLDER_IN_SHELL = /(?:^|[\s"'`=\\/(;,|&<>])\.(?:agents|gemini)(?=$|[\s"'`\\/);,|&<>])/i;

/** What the hook guard protects at this path (a label), or null. Real paths through lib/pathKey.js, so a link counts. */
function hookFileOf(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  for (const k of PK.keys(filePath)) {
    const parts = k.toLowerCase().split('/');
    const folder = HOOK_FOLDERS.find((f) => parts.includes(f));
    if (folder) return `${folder}/`;
  }
  return PK.rels(filePath, __dirname).length > 0 ? 'the Antigravity bridge and policy folder' : null;
}

const hookGuard = (what, role) => {
  const reason = `Hook guard: ${what} holds the Antigravity hook setup (hooks.json, the bridge, the policy).`;
  return role === 'orchestrator'
    ? { kind: 'force_ask', reason: `${reason} Owner approval needed.` }
    : { kind: 'deny', reason: `${reason} Role "${role}" may not change it.` };
};

/** A shell line that names a hook folder: denied for every role but the orchestrator (a mistake guard; see the header). */
function shellHookGuard(text, context) {
  return context.role !== 'orchestrator' && HOOK_FOLDER_IN_SHELL.test(text) ? hookGuard('.agents/ or .gemini/', context.role) : null;
}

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
        return strictest(
          input.tool.paths,
          async (filePath) => {
            const what = hookFileOf(filePath);
            const guard = what ? hookGuard(what, context.role) : null;
            if (guard?.kind === 'deny') return guard;
            const rule = checkResult(await assessWrite({ input, context, filePath }), 'write');
            return guard && PRECEDENCE[guard.kind] > PRECEDENCE[rule.kind] ? guard : rule;
          },
          'write',
        );
      }

      if (name === 'run_command') {
        if (typeof input.tool.input?.CommandLine !== 'string') throw new Error('Missing run_command CommandLine');
        if (input.tool.bypassSandbox && context.role !== 'orchestrator') {
          return { kind: 'deny', reason: `Sandbox guard: role "${context.role}" may not run commands with BypassSandbox=true.` };
        }
        return shellHookGuard(input.tool.input.CommandLine, context) ?? checkResult(await assessShell(input, context), 'shell');
      }

      if (name === 'manage_task' && input.tool.input?.Action === 'send_input') {
        if (typeof input.tool.input?.Input !== 'string') throw new Error('Missing manage_task send_input Input');
        return shellHookGuard(input.tool.input.Input, context) ?? checkResult(await assessShell(input, context), 'shell');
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

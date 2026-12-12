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
// The hook guard (AG-INT-1b, review L2) comes first: a write into a `.agents` or `.gemini` folder (not Antigravity's
// app data under `.gemini/antigravity`, see GEMINI_APP_DATA) or into this folder (bridge.cjs, the policy) is denied for
// every role but the orchestrator, who gets force_ask (a deny from assessWrite still wins). A shell call (run_command,
// send_input) is treated the same way before assessShell when its working folder (the hook's cwd or a `Cwd` argument)
// is such a folder or its line names `.agents` or `.gemini`. The line check reads text only, so like lib/writeGuard.js
// it stops mistakes and casual tampering, not a determined script; paths (write targets, working folders) are checked
// as real paths (lib/pathKey.js), so a link into a protected folder counts.
// No defaults that allow: the four required callbacks must be given, and a callback answer outside pass, ask,
// force_ask and deny throws. Pure apart from the real path lookup (no writes). Tested in
// lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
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
/**
 * Antigravity's own app data under `.gemini` (fix round 1, reviewer M1): conversation artifacts and transcripts
 * (`antigravity/brain/<id>`, the artifactDirectoryPath) and playground workspaces. Not hook files, so a track may write
 * there; everything else under `.gemini` (config, plugins, settings, mcp_config.json, a folder this file does not know)
 * stays guarded, and a `.agents` or `.gemini` folder inside the app data is guarded again.
 */
const GEMINI_APP_DATA = Object.freeze(['antigravity/brain', 'antigravity/playground']);
/** The folder names in a shell line, as a whole path part (so `my.agents` or `.agentsx` is not one). */
const HOOK_FOLDER_IN_SHELL = /(?:^|[\s"'`=\\/(;,|&<>])\.(?:agents|gemini)(?=$|[\s"'`\\/);,|&<>])/i;
/** AG-INT-1c: AGENTS.md or GEMINI.md named in a shell line, as a whole file name. */
const INSTRUCTION_FILE_IN_SHELL = /(?:^|[\s"'`=\\/(;,|&<>])(?:agents|gemini)\.md(?=$|[\s"'`\\/);,|&<>:])/i;

/** A path part as Windows reads it: no `:stream` suffix, no trailing dots or spaces (`.agents.` is `.agents`). */
const asWindowsReads = (part) => part.replace(/:.*$/, '').replace(/[. ]+$/, '');

/** What the hook guard protects at this path (a label), or null. Real paths through lib/pathKey.js, so a link counts. */
function hookFileOf(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  for (const k of PK.keys(filePath)) {
    const parts = k.toLowerCase().split('/').map(asWindowsReads);
    if (parts.includes('.agents')) return '.agents/';
    // AG-INT-1c: AGENTS.md and GEMINI.md are instructions Antigravity loads by itself, at any folder level; a track
    // that rewrites them steers every later run (protected at the merge too since TTM-3).
    const last = parts[parts.length - 1];
    if (last === 'agents.md' || last === 'gemini.md') return `${last === 'agents.md' ? 'AGENTS.md' : 'GEMINI.md'} (instructions Antigravity loads by itself)`;
    const appData = (i) => GEMINI_APP_DATA.includes(parts.slice(i + 1, i + 3).join('/'));
    if (parts.some((p, i) => p === '.gemini' && !appData(i))) return '.gemini/';
  }
  return PK.rels(filePath, __dirname).length > 0 ? 'the Antigravity bridge and policy folder' : null;
}

const hookGuard = (what, role) => {
  const reason = /^(AGENTS|GEMINI)\.md/.test(what)
    ? `Hook guard: ${what}.`
    : `Hook guard: ${what} holds the Antigravity hook setup (hooks.json, the bridge, the policy).`;
  return role === 'orchestrator'
    ? { kind: 'force_ask', reason: `${reason} Owner approval needed.` }
    : { kind: 'deny', reason: `${reason} Role "${role}" may not change it.` };
};

/**
 * The folders a shell call runs in (fix round 1, security M1): the hook's cwd and a `Cwd` argument (run_command's
 * working folder; relative: from the hook's cwd). A Cwd that is not a usable string throws, fail closed.
 */
function shellDirs(input) {
  const dirs = [input.cwd];
  const cwdArg = input.tool.input?.Cwd;
  if (cwdArg !== undefined && cwdArg !== null) {
    if (typeof cwdArg !== 'string' || !cwdArg.trim() || /[\0\r\n]/.test(cwdArg)) {
      throw new Error('run_command Cwd must be a non-empty string without NUL bytes or line breaks');
    }
    dirs.push(path.resolve(input.cwd, cwdArg));
  }
  return dirs;
}

/**
 * The hook guard for a shell call: a working folder in a hook folder, or a line that names `.agents` or `.gemini` (a
 * mistake guard; see the header). Denied for every role but the orchestrator, who gets force_ask (fix round 1, L1).
 */
function shellHookGuard(text, input, context) {
  for (const dir of shellDirs(input)) {
    const what = hookFileOf(dir);
    if (what) return hookGuard(`${what} (the command's working folder)`, context.role);
  }
  if (HOOK_FOLDER_IN_SHELL.test(text)) return hookGuard('.agents/ or .gemini/', context.role);
  return INSTRUCTION_FILE_IN_SHELL.test(text) ? hookGuard('AGENTS.md or GEMINI.md', context.role) : null;
}

/** A guard deny wins at once; otherwise the stricter of the guard and the queue's own rule (a rule deny still wins). */
async function guarded(guard, assessRule) {
  if (guard?.kind === 'deny') return guard;
  const rule = await assessRule();
  return guard && PRECEDENCE[guard.kind] > PRECEDENCE[rule.kind] ? guard : rule;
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
          (filePath) => {
            const what = hookFileOf(filePath);
            return guarded(what ? hookGuard(what, context.role) : null, async () =>
              checkResult(await assessWrite({ input, context, filePath }), 'write'),
            );
          },
          'write',
        );
      }

      const shell = (text) => guarded(shellHookGuard(text, input, context), async () => checkResult(await assessShell(input, context), 'shell'));

      if (name === 'run_command') {
        if (typeof input.tool.input?.CommandLine !== 'string') throw new Error('Missing run_command CommandLine');
        if (input.tool.bypassSandbox && context.role !== 'orchestrator') {
          return { kind: 'deny', reason: `Sandbox guard: role "${context.role}" may not run commands with BypassSandbox=true.` };
        }
        return shell(input.tool.input.CommandLine);
      }

      if (name === 'manage_task' && input.tool.input?.Action === 'send_input') {
        if (typeof input.tool.input?.Input !== 'string') throw new Error('Missing manage_task send_input Input');
        return shell(input.tool.input.Input);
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

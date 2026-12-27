// =============================================================
// clients/antigravity/policy.js: binds the queue's own guard rules to the normalized Antigravity hook input.
//
// createPolicy takes the rules as callbacks (the shipped host, ./policyAntigravity.js, passes the decisions of Claude's
// write and push guards) and returns { resolveContext, decide } for ./bridge.cjs:
//   resolveContext   the trusted run context for a conversationId (lookupRun); a conversation lookupRun gives nothing for
//                    throws, so it never gets a role by default (fail closed); the host names the user's own session itself.
//                    lookupRun also gets the payload's rootConversationId (null at the top level), which tells a subagent
//   decide           PreToolUse only: every write target through assessWrite (strictest answer wins: deny > force_ask
//                    > ask > pass); run_command, manage_task send_input and every text in a send_command_input through
//                    assessShell, which gets that text (BypassSandbox changes nothing: owner 27.12); reads through assessRead
//                    when given; subagent tools are denied for every role but the orchestrator unless assessSubagent
//                    decides; everything else through assessOtherTool. Other events go to onEvent (default: pass).
// The hook guard (AG-INT-1b, review L2) comes first: a write into a `.agents` or `.gemini` folder (not Antigravity's
// app data under `.gemini/antigravity` or `.gemini/antigravity-cli`, see GEMINI_APP_DATA) or into this folder (bridge.cjs, the policy) is denied for
// every role but the orchestrator, who gets force_ask (a deny from assessWrite still wins). A shell call (run_command,
// send_input, send_command_input) is treated the same way before assessShell when its working folder (the hook's cwd or a `Cwd` argument)
// is such a folder or its line names `.agents` or `.gemini`. The line check reads text only, so like lib/writeGuard.js
// it stops mistakes and casual tampering, not a determined script; paths (write targets, working folders) are checked
// as real paths (lib/pathKey.js), so a link into a protected folder counts. AG-SEC-1 (audit 12.12, example-RV25): the
// line check reads trailing dots, spaces and `:stream` as Windows does, a line that only reads (onlyReads) may name the
// files, every working-folder argument counts and a blank one is the hook's cwd, and of the brain folders only the
// caller's own is exempt (none for a shell working folder).
// No defaults that allow: the four required callbacks must be given, and a callback answer outside pass, ask,
// force_ask and deny throws. Pure apart from the real path lookup (no writes). Tested in
// lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const os = require('node:os');
const path = require('node:path');
const { TOOLS } = require('./facts.js');
const { WRITE_TOOLS, READ_TOOLS } = require('./toolPaths.js');
const { READ_ONLY_ROLES, rootOf } = require('./hooks.js');
const PK = require('../../pathKey.js');
const TT = require('../../turnTools.js');
const SC = require('../../shellCommands.js');
const CF = require('../../controlFiles.js');
const { localPath, localPaths } = PK;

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
 * stays guarded, and a `.agents` or `.gemini` folder inside the app data is guarded again. AG-BRAIN-PATH-1: the agy CLI
 * keeps the same two folders under `antigravity-cli` (agy 1.6.0, AGW-3 hand run 2026-12-19), so both roots count.
 */
const APP_DATA_ROOTS = Object.freeze(['antigravity', 'antigravity-cli']);
const BRAIN_AREAS = Object.freeze(APP_DATA_ROOTS.map((r) => `${r}/brain`));
const GEMINI_APP_DATA = Object.freeze([...BRAIN_AREAS, ...APP_DATA_ROOTS.map((r) => `${r}/playground`)]);
/**
 * The folder names in a shell line, as a whole path part (so `my.agents` or `.agentsx` is not one). AG-SEC-1
 * (example-RV25 reviewer#2 L2): trailing dots and spaces and a `:stream` suffix count, as Windows reads the part
 * (`.agents./hooks.json` and `.agents:s/hooks.json` are `.agents`), the same as asWindowsReads does for paths.
 */
const HOOK_FOLDER_IN_SHELL = /(?:^|[\s"'`=\\/(;,|&<>])\.(?:agents|gemini)[. ]*(?=$|[\s"'`\\/);,|&<>:])/i;
/** AG-INT-1c: AGENTS.md or GEMINI.md named in a shell line, as a whole file name (`AGENTS.md.` too, AG-SEC-1). */
const INSTRUCTION_FILE_IN_SHELL = /(?:^|[\s"'`=\\/(;,|&<>])(?:agents|gemini)\.md[. ]*(?=$|[\s"'`\\/);,|&<>:])/i;

/**
 * AG-SEC-1 (audit A P1, the false deny): a line that only reads may name AGENTS.md or `.agents` (git diff AGENTS.md,
 * cat .agents/hooks.json). Only reads means lib/turnTools.js readOnlyBash says so (no redirection, nothing unreadable)
 * AND every command is a plain read by the ONE read allow-list, lib/controlFiles.js readCommand (FR-8): its reading
 * words, git only with its reading subcommands and allow-listed options (no -c, -O, --output, --ext-diff, --textconv),
 * rg, sort and uniq only with allow-listed options. CLIENT-TRUST-SHARE-1 replaced the deny list of writing flags that
 * stood here (CLW-1 review L1), so the two read checks cannot drift. cd and pwd are neutral words beside it.
 * Fix round 1 (security L1, L2): the allow-list only narrows the old check, never widens it. A command word must also be
 * one the old check took (ANTIGRAVITY_READ_WORDS: no sort, which runs a PowerShell script block or writes with cmd /O,
 * no uniq, diff, ...), and git must have a reading subcommand as its FIRST word (GIT_ONLY_READS): no global option
 * before it (`-p` forces core.pager, `-C`, `--git-dir`), which readCommand lets through for the control-file guard.
 */
const NEUTRAL_WORDS = new Set(['cd', 'pwd']);
const ANTIGRAVITY_READ_WORDS = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'wc', 'stat', 'git', 'echo', 'true', 'cut', 'tr']);
const GIT_ONLY_READS = new Set(['diff', 'log', 'show', 'status', 'blame', 'grep', 'ls-files']);
/**
 * KS-S30 (CLIENT-TRUST-SHARE-1 review L1): the old check's writing flags, on every word after the command word, also
 * after `--` (`git diff -- --output=x`, `rg -- --pre=x`) and as a prefix (`-Ox`). readCommand's allow-list lets some
 * of them through (an option after `--` reads as a path there), so this keeps the check never wider than the old one.
 */
const WRITING_FLAG = /^(?:--output|--out\b|--pre(?:=|$)|--pre-glob|--hostname-bin|-O|--open-files-in-pager|--ext-diff|--textconv|--search-zip)/;

/**
 * Fix round 1 (security M2): an output redirection left after the harmless ones are taken out, read here and not only
 * in turnTools: the null target must END the token (`> nul/../AGENTS.md` is a real redirect into AGENTS.md).
 */
function redirects(text) {
  // Fix round 2 (security M1): the test runs on the raw line, quotes not taken out: the shell reads `\"` as a literal
  // quote, so a `>` between two of them is a real redirect. A `>` inside a real quoted argument is refused too (a false
  // deny, fail closed).
  const plain = String(text)
    .replace(/\d?>&\d(?=\s|$|[;&|)])/g, '')
    .replace(/(?:\d|&)?>>?\s*(?:\/dev\/null|nul)(?=\s|$|[;&|)])/gi, '');
  return />/.test(plain);
}

/**
 * PL-FINDING-530: a whole line of PowerShell reads, `(Get-FileHash AGENTS.md,docs/x.md).Hash` or `Get-Item GEMINI.md | Select-Object
 * Length`. It is not known which shell runs the line, so only what neither can write with is listed: every place a command can stand
 * (line start, after ; | or a new line, with or without a parenthesis) holds one of these names, which bash does not know, and an
 * argument is a plain word or a quoted text. No variable, block, call, redirection, & or backtick, and no backslash right before a
 * quote, which ends the text in one shell and not in the other. GUARD-REST-1: no > < or & in single quotes, which cmd does not
 * know as quotes. Anything else is judged word by word below.
 */
const PS_READS = (() => {
  const command = '(?:get-(?:filehash|content|item|childitem)|test-path|resolve-path|select-(?:object|string)|sort-object|measure-object|format-(?:list|table)|out-string|convertto-json)';
  const quoted = '(?:\'(?:[^\'\\\\<>&\\r\\n\\u2018-\\u201f]|\\\\(?!\'))*\'|"(?:[^"\\\\$`\\r\\n\\u2018-\\u201f]|\\\\(?!"))*")';
  const call = `${command}(?:[ \\t]+(?:[\\w.:*?/~-]|\\\\(?=[\\w.*?])|${quoted}|,[ \\t]*(?=[\\w.'"/~\\\\]))+)*`;
  const one = `(?:${call}|\\([ \\t]*${call}[ \\t]*\\)(?:\\[\\d+\\])?(?:\\.\\w+)?)`;
  return new RegExp(`^\\s*${one}(?:[ \\t]*(?:\\||;|\\r?\\n)[ \\t]*${one})*(?:[ \\t]*;)?\\s*$`, 'i');
})();

function onlyReads(text) {
  if (PS_READS.test(text)) return true;
  try {
    if (redirects(text) || !TT.readOnlyBash(text)) return false;
    return SC.commandList(text).commands.every((c) => {
      // Fix round 1 (security M1): an assignment or any other word before the command word (GIT_EXTERNAL_DIFF=...,
      // GIT_PAGER=..., env, command) can run a program, so the line is no read.
      if (c.i0 > 0) return false;
      if (c.opaque || c.built) return false;
      if (NEUTRAL_WORDS.has(c.word)) return true;
      if (!ANTIGRAVITY_READ_WORDS.has(c.word)) return false;
      if (c.word === 'git' && !GIT_ONLY_READS.has(String(c.t[c.i0 + 1]))) return false;
      if (c.t.slice(c.i0 + 1).some((a) => WRITING_FLAG.test(String(a)))) return false;
      return CF.readCommand(c);
    });
  } catch {
    return false; // A line the reader cannot judge is no read.
  }
}

/** A path part as Windows reads it: no `:stream` suffix, no trailing dots or spaces (`.agents.` is `.agents`). */
const asWindowsReads = (part) => part.replace(/:.*$/, '').replace(/[. ]+$/, '');

/**
 * What the hook guard protects at this path (a label), or null. Real paths through lib/pathKey.js, so a link counts.
 * The app data exemption (AG-SEC-1, example-RV25 reviewer-security#2 L1, L2): a brain folder is exempt only for its own
 * conversation (`brain/<own>`, own = the caller's conversationId; another conversation's brain, the orchestrator's
 * too, stays guarded), and with appData false (a shell call's working folder, where a relative path in the line can
 * climb out) nothing under `.gemini` is exempt.
 * @param {string} filePath
 * @param {{ own?: string|null, appData?: boolean }} [o]
 */
function hookFileOf(filePath, { own = null, appData = true } = {}) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const ownPart = typeof own === 'string' && own ? asWindowsReads(own.toLowerCase()) : null;
  for (const k of PK.keys(filePath)) {
    const parts = k.toLowerCase().split('/').map(asWindowsReads);
    if (parts.includes('.agents')) return '.agents/';
    // AG-INT-1c: AGENTS.md and GEMINI.md are instructions Antigravity loads by itself, at any folder level; a track
    // that rewrites them steers every later run (protected at the merge too since TTM-3).
    const last = parts[parts.length - 1];
    if (last === 'agents.md' || last === 'gemini.md') return `${last === 'agents.md' ? 'AGENTS.md' : 'GEMINI.md'} (instructions Antigravity loads by itself)`;
    const exempt = (i) => {
      if (!appData) return false;
      const area = parts.slice(i + 1, i + 3).join('/');
      if (!GEMINI_APP_DATA.includes(area)) return false;
      return !BRAIN_AREAS.includes(area) || (!!ownPart && parts[i + 3] === ownPart);
    };
    if (parts.some((p, i) => p === '.gemini' && !exempt(i))) return '.gemini/';
  }
  return PK.rels(filePath, __dirname).length > 0 ? 'the Antigravity bridge and policy folder' : null;
}

/**
 * True when every form of filePath (lib/pathKey.js keys, the real path included, so a junction out is judged by where
 * it leads) lies strictly below `<home>/.gemini/<APP_DATA_ROOTS>/brain/<own>` (own = the caller's conversationId): the
 * read-only roles' artifact folder (fix round 1, reviewer L3). Fix round 2 (L1): anchored to the home folder, so a
 * `.gemini/antigravity/brain/<own>` copy inside the repo does not count; an own id that is no plain word never matches.
 */
function inOwnBrain(filePath, own, home) {
  if (typeof filePath !== 'string' || !filePath || typeof home !== 'string' || !home) return false;
  if (typeof own !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(own)) return false;
  const keys = PK.keys(filePath);
  return APP_DATA_ROOTS.some((appData) => {
    const below = PK.rels(filePath, path.join(home, '.gemini', appData, 'brain', own));
    return keys.length > 0 && below.length === keys.length && below.every((r) => r !== '');
  });
}

const hookGuard = (what, role) => {
  const reason = /^(AGENTS|GEMINI)\.md/.test(what)
    ? `Hook guard: ${what}.`
    : `Hook guard: ${what} holds the Antigravity hook setup (hooks.json, the bridge, the policy).`;
  return role === 'orchestrator'
    ? { kind: 'force_ask', reason: `${reason} Owner approval needed.` }
    : { kind: 'deny', reason: `${reason} Role "${role}" may not change it.` };
};

/** An argument that names a working folder (Cwd, WorkingDirectory, Dir, folder ...): agy's name is not verified (B2). */
const DIR_ARG = /(?:cwd|dir|directory|folder)$/i;

/**
 * The folders a shell call runs in (fix round 1, security M1): the hook's cwd and every working-folder argument
 * (relative: from the hook's cwd). AG-SEC-1 (example-RV25): every argument whose name looks like one counts, not only
 * `Cwd` (reviewer-security#2 L3), and a blank one is the hook's cwd (reviewer#2 L1: `Cwd: ""` was exit 2 for every
 * role). A Cwd that is no string, and any such argument with a NUL byte or a line break, throws (fail closed). A folder
 * with two readings (localPaths) counts as both; `cwds` holds those of the hook's cwd when the host gives them.
 * `readings`: localPaths, or the host's own (./policyAntigravity.js createHost).
 */
function shellDirs(input, readings = localPaths) {
  const cwds = input.cwds ?? [input.cwd];
  const dirs = [...cwds];
  const args = input.tool.input && typeof input.tool.input === 'object' ? input.tool.input : {};
  for (const [key, value] of Object.entries(args)) {
    if (!DIR_ARG.test(key) || value === undefined || value === null) continue;
    // Fix round 1 (security L2): a value that is no string fails closed for every working-folder key, not only Cwd.
    if (typeof value !== 'string' || /[\0\r\n]/.test(value)) {
      throw new Error(`run_command ${key} must be a string without NUL bytes or line breaks`);
    }
    if (value.trim()) dirs.push(...cwds.flatMap((cwd) => readings(value, cwd)));
  }
  return dirs;
}

/**
 * The hook guard for a shell call: a working folder in a hook folder (app data under `.gemini` included, AG-SEC-1), or
 * a line that names `.agents`, `.gemini`, AGENTS.md or GEMINI.md and does more than read (onlyReads; a mistake guard,
 * see the header). Denied for every role but the orchestrator, who gets force_ask (fix round 1, L1).
 */
function shellHookGuard(text, input, context) {
  for (const dir of shellDirs(input)) {
    const what = hookFileOf(dir, { appData: false });
    if (what) return hookGuard(`${what} (the command's working folder)`, context.role);
  }
  const folder = HOOK_FOLDER_IN_SHELL.test(text);
  const instructions = INSTRUCTION_FILE_IN_SHELL.test(text);
  if ((!folder && !instructions) || onlyReads(text)) return null;
  return folder ? hookGuard('.agents/ or .gemini/', context.role) : hookGuard('AGENTS.md or GEMINI.md', context.role);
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

/** Every text in a value, the names in it left out. */
const textsOf = (v) => (typeof v === 'string' ? (v.trim() ? [v] : []) : v && typeof v === 'object' ? Object.values(v).flatMap(textsOf) : []);

/**
 * The texts a call types into a running program, or null for a call that types none. No recorded run shows how
 * send_command_input names its text, so every text in it counts; one with none (a key press, say) gives an empty list.
 */
function typedTexts({ name, input }) {
  if (name === 'send_command_input') return textsOf(input);
  if (name !== 'manage_task' || input?.Action !== 'send_input') return null;
  if (typeof input.Input !== 'string') throw new Error('Missing manage_task send_input Input');
  return [input.Input];
}

/** The strictest answer over a list of paths (or texts); stops at the first deny. */
async function strictest(paths, assess, label) {
  let worst = { kind: 'pass' };
  for (const [i, filePath] of paths.entries()) {
    const result = checkResult(await assess(filePath, i), label);
    if (PRECEDENCE[result.kind] > PRECEDENCE[worst.kind]) worst = result;
    if (worst.kind === 'deny') return worst;
  }
  return worst;
}

/**
 * @param {{ lookupRun: Function, assessWrite: Function, assessShell: Function, assessOtherTool: Function,
 *   assessRead?: Function|null, assessSubagent?: Function|null, onEvent?: Function|null, home?: string }} o
 *   home: the user's home folder (default os.homedir()), the anchor of the read-only roles' brain folder (inOwnBrain)
 */
function createPolicy({
  lookupRun,
  assessWrite,
  assessShell,
  assessOtherTool,
  assessRead = null,
  assessSubagent = null,
  onEvent = null,
  home = os.homedir(),
}) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new TypeError('home must be an absolute path');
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
      const context = await lookupRun({ conversationId, rootConversationId: rootOf(raw), cwd: raw.cwd ?? null, workspacePaths: raw.workspacePaths ?? [] });
      if (!context) throw new Error('Unknown Antigravity conversation (fail-closed)');
      return context;
    },

    async decide(input, context) {
      if (input.event !== 'PreToolUse') return onEvent ? onEvent(input, context) : { kind: 'pass' };
      const name = input.tool.name;

      if (WRITE_TOOLS.has(name)) {
        // AG-SEC-1: the read-only roles now pass the hook's role check (they threw before), so a write tool is denied
        // for them here, whatever the client gives them (index.js dispatches them without write tools; unverified, A2).
        // Fix round 1 (reviewer L3): their own brain folder (Antigravity's artifacts for this conversation) stays open to
        // them, as to the writing roles; every other path, and a call with no path, is denied.
        const paths = input.tool.paths;
        if (READ_ONLY_ROLES.has(context.role) && (paths.length === 0 || !paths.every((p) => inOwnBrain(p, input.conversationId, home)))) {
          return { kind: 'deny', reason: `Read-only guard: role "${context.role}" may not use ${name}; deliver the report as the final reply.` };
        }
        return strictest(
          input.tool.paths,
          (filePath) => {
            const what = hookFileOf(filePath, { own: input.conversationId });
            return guarded(what ? hookGuard(what, context.role) : null, async () =>
              checkResult(await assessWrite({ input, context, filePath }), 'write'),
            );
          },
          'write',
        );
      }

      const shell = (text) => guarded(shellHookGuard(text, input, context), async () => checkResult(await assessShell(input, context, text), 'shell'));

      if (name === 'run_command') {
        if (typeof input.tool.input?.CommandLine !== 'string') throw new Error('Missing run_command CommandLine');
        return shell(input.tool.input.CommandLine);
      }

      const typed = typedTexts(input.tool);
      if (typed?.length) return strictest(typed, shell, 'shell');

      if (READ_TOOLS.has(name)) {
        if (!assessRead) return checkResult(await assessOtherTool(input, context), 'other-tool');
        if (input.tool.paths.length === 0) return checkResult(await assessRead({ input, context, filePath: null }), 'read');
        // again: a later path of the same call, so a rule about the whole call is checked once.
        return strictest(input.tool.paths, (filePath, i) => assessRead({ input, context, filePath, again: i > 0 }), 'read');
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

module.exports = { createPolicy, shellDirs, typedTexts, localPath, localPaths };

// =============================================================
// clients/codex/policyCodex.js: the policy host ./bridge.cjs loads (`--policy`, named by ./setupApply.js cli):
// { resolveContext, decide } for one Codex hook call, answered by the rules Claude's hooks use (CDX-HOST-1).
//
// No queue rule lives here. A Codex call is written as the Antigravity call it matches and judged by that policy host
// (../antigravity/policyAntigravity.js), which runs Claude's own write, push and read guards and holds what they leave to
// a dialog. So a Codex session may what an Antigravity one may, and who it is, which project it is in, the time budget
// and the accepted limits are told in that file's header.
//   apply_patch               a write of every target (./policy.js, ./patchPaths.js)
//   Bash, and any argument that holds a command line (command, cmd, script, chars)   a shell line, from every folder it names
//   spawn_agent               a subagent call: an agent that was started starts none
//   any other tool            its texts are tried as paths to read, and to write unless the tool's name says it only reads
// PreToolUse and PermissionRequest get the same answer; the other events pass without a look at the queue.
// Who is it? A payload with an agent_id is an agent the session started, so never the orchestrator. A Codex run the queue
// launched works in its worktree, and is known by that.
// On top of the shared rules, what only holds for Codex:
//   - it reads files through the shell, so a shell line that names a path the owner closed (privatePaths, read: false) is
//     refused (closedIn). A bare word that is the folder's name counts; a text with a space in it, in a commit or a
//     ravenseat call, does not;
//   - its hooks, rules and instructions (.codex, CODEX_HOME, AGENTS.override.md) and this folder are not written by an
//     agent, and a shell line that names them only reads (ownSetup, SETUP_IN_SHELL);
//   - setup --apply for a client is the owner's, since it can take these hooks away.
// Limits, beside the shared ones: a path that is built when the line runs (a variable) is not seen; a tool whose argument is
// a program text of its own (JavaScript) is not read; a tool Codex sends no hook for is never seen.
// A failure is a deny in the answer. What hangs is ended by the bridge (exit 2). Loading this file has no side effect.
// NOT VERIFIED in a real Codex run: the payloads and the tool names (./hooks.js). Tested in policyCodex.test.ts.
// =============================================================
'use strict';

const os = require('node:os');
const path = require('node:path');
const AG = require('../antigravity/policyAntigravity.js');
const { read: asAntigravity } = require('../antigravity/hooks.js');
const { shellDirs } = require('../antigravity/policy.js');
const { createPolicy } = require('./policy.js');
const PK = require('../../pathKey.js');
const PP = require('../../privatePaths.js');
const SC = require('../../shellCommands.js');
const CALLS = require('../../approval/calls.js');

const PASS = Object.freeze({ kind: 'pass' });
const TOOL_CALLS = new Set(['PreToolUse', 'PermissionRequest']);
const deny = (reason) => ({ kind: 'deny', reason });
const FAILED = 'Ravenseat: the checks of this call failed, so it was not run. Run it again; if it keeps failing, the owner looks at the queue in their own terminal (ravenseat doctor).';
const LATE = deny('Ravenseat: the checks of this call ran out of time, so it was not run. Run it again, in smaller parts if the line is long.');
const SETUP_DENY = deny(
  "Hook guard: this call changes, or can change, Codex's own setup (its hooks, rules and instructions in .codex or CODEX_HOME, AGENTS.override.md) or the files the hooks run. " +
    'The owner changes it from their own terminal. To read one, run the read as one plain command.',
);
const APPLY_DENY = deny('Hook guard: setup --apply changes the hooks that guard this session. The owner runs it from their own terminal; without --apply it only shows the plan.');

/** Codex's own login, in its folder. */
const LOGIN = /auth\.json/i;
const LOGIN_DENY = deny("read-guard: this call names Codex's own login (auth.json), and its values would land in the transcript. No agent reads it.");

/** The arguments that hold a command line, as a text or as a list of words. */
const LINE_ARG = /^(?:command|cmd|script|chars)$/i;
const SPAWN = /(?:^|[._])spawn_agents?(?:_|$)/i;
const PUSH_TOOL = /(?:^|_)push|Push/;
/** A client's setup that writes, also inside a line another command runs (ravenseat heavy). */
const SETUP_APPLY = /\bsetup\b(?=[^;&|\n]*\s--client\b)(?=[^;&|\n]*\s--apply\b)/i;
/** The last part of a tool name (mcp__server__tool) that starts with one of these verbs only reads. */
const READS = /^(?:get|list|read|search|find|fetch|view|show|describe|query|grep|glob|ls|stat|tree|wait|open)(?![a-z])/;
/** Codex's own tools whose texts are for a person, an agent or the web, never a file. */
const TALK = new Set(['update_plan', 'request_user_input', 'send_message', 'send_input', 'followup_task', 'wait_agent', 'close_agent', 'resume_agent', 'web_search']);

/** Codex's setup in a shell line, however the folder is named; its worktrees are ordinary folders. */
const SETUP_IN_SHELL = /(^|[\s"'`=\\/(;,|&<>])(?:\.codex(?![\w-]|[\\/]+worktrees[\\/])|(?:\$(?:env:)?\{?codex_home\b\}?|%codex_home%)|agents\.override\.md)/gi;
const CHANGE_DIR = new Set(['cd', 'chdir', 'pushd', 'set-location', 'push-location', 'sl', '-C']);
const TEXT_CALLS = new Set(['add', 'edit', 'question', 'finding', 'block', 'resume']);

const wordsOf = (command, escapes) => SC.segments(command, escapes).map((seg) => SC.stripRedirects(SC.tokens(seg.text, escapes)));
/** A list of words as the line it runs. */
const lineOf = (words) => words.map((w) => (/^[\w./:=@,+\\-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`)).join(' ');
/** The shared answer says Antigravity where it means the client it answers. */
const inCodex = (reason) => reason.replace(/\b(an) Antigravity/gi, (_, an) => `${an[0]} Codex`).replace(/Antigravity/g, 'Codex');

/** Every text in a tool argument. */
const textsIn = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []);

/** The command lines in a tool call's arguments, at any depth. */
function linesIn(args) {
  return Object.entries(args).flatMap(([key, value]) => {
    if (LINE_ARG.test(key) && typeof value === 'string') return [value];
    if (LINE_ARG.test(key) && Array.isArray(value)) return [lineOf(value.map(String))];
    return value && typeof value === 'object' ? linesIn(value) : [];
  });
}

/** Is this path part of Codex's setup, or of the folder the hook runs from? As written and with links resolved. */
function ownSetup(file, home) {
  const keys = PK.keys(file).map((k) => k.toLowerCase().split('/').map((part) => part.replace(/:.*$/, '').replace(/[. ]+$/, '')));
  if (keys.some((parts) => parts.at(-1) === 'agents.override.md' || parts.some((p, i) => p === '.codex' && parts[i + 1] !== 'worktrees'))) return true;
  return PK.rels(file, home).some((rel) => !rel.startsWith('worktrees/')) || PK.rels(file, __dirname).length > 0;
}

/** The line without the quoted texts of a commit or of a ravenseat call that takes one, when it runs nothing else. */
function withoutTexts(command) {
  const { commands } = SC.commandList(command);
  const takesText = (c) => String(SC.gitInvocation(c.t, c.i0)?.sub) === 'commit' || TEXT_CALLS.has(CALLS.callAt(c.t, c.i0)?.name);
  if (!commands.length || !commands.every(takesText)) return command;
  return command.replace(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g, (q) => (/\s/.test(q) && !/\$\(|`/.test(q) ? ' ' : q));
}

/** The folders the line runs in: `dirs`, and every folder it changes to on the way. */
function foldersOf(lines, dirs) {
  const found = new Set(dirs);
  for (const t of lines)
    for (const [i, word] of t.entries())
      if (t[i + 1] && CHANGE_DIR.has(word === '-C' ? word : word.toLowerCase()) && found.size < 32)
        for (const dir of [...found]) found.add(path.resolve(dir, t[i + 1].replace(/\\/g, '/')));
  return found;
}

/**
 * The closed path (privatePaths, read: false) the line names, or null; undefined when `late` says the time is up. Each word,
 * and each piece of one between quotes, operators and `=`, is a path from every folder of the line, with a backslash as bash
 * and as PowerShell read it.
 */
function closedIn(command, dirs, cfg, late) {
  if (!PP.entries(cfg).some((e) => !e.read)) return null;
  const text = withoutTexts(command);
  const lines = [true, false].flatMap((escapes) => wordsOf(text, escapes));
  const pieces = [...lines.flat(), ...text.split(/[\s"'`=(),;|&<>{}[\]@]+/), ...text.split(/[\s"'`=(),;|&<>{}[\]@:]+/)];
  const words = new Set(pieces.filter(Boolean).flatMap((p) => [p, p.replace(/[\^`]/g, ''), p.replace(/\\/g, '/')]).map((p) => p.replace(/^(?:~|\$HOME)(?=[\\/])/, () => os.homedir())));
  for (const dir of foldersOf(lines, dirs))
    for (const word of words) {
      if (late()) return undefined;
      if (word.includes('\0')) continue;
      const at = { root: cfg.root, cfg };
      const hit = PP.readDenied(path.resolve(dir, word), at) ?? (/[*?[{]/.test(word) ? PP.globDenied(word, { ...at, abs: dir }) : null);
      if (hit) return hit;
    }
  return null;
}

/** A text as the file a tool would write there, as Windows reads the name, or null when it is no path. */
function pathIn(text) {
  const plain = text.trim().replace(/^file:\/*(?=[a-z]:)|^file:\/\/(?=\/)/i, '');
  if (!plain || plain.length > 1024 || /[\0\r\n]|^[a-z][\w+.-]+:\/\//i.test(plain)) return null;
  const drive = /^[a-z]:(?=[\\/])/i.exec(plain)?.[0] ?? '';
  return drive + plain.slice(drive.length).replace(/:[^\\/]*/g, '').replace(/[. ]+$/, (end) => (/^\.+$/.test(plain) ? end : '')) || null;
}

/**
 * The host. The options are those of the Antigravity host's createHost, for the tests; the bridge uses the defaults.
 */
function createHost(opts = {}) {
  const shared = AG.createHost(opts);
  const elapsed = opts.elapsed ?? (() => performance.now());
  const late = () => elapsed() >= AG.BUDGET_MS;
  const config = () => (opts.reads?.config ?? require('../../queueConfig.js').config)();
  const home = () => require('./setupApply.js').codexHome({ env: opts.env ?? process.env });

  /** The call in Antigravity's words. An agent's root is never its own id, so it is never read as the top-level session. */
  const rawOf = ({ session, agent, cwd }, name, args) => ({
    hookEventName: 'PreToolUse',
    conversationId: agent ?? session,
    rootConversationId: agent === null ? null : `root:${session}`,
    cwd,
    workspacePaths: [],
    toolCall: { id: null, name, args },
  });
  const ask = async (input, context, name, args) => {
    const raw = rawOf({ session: input.session, agent: input.agent.id, cwd: input.cwd }, name, args);
    const answer = await shared.decide(asAntigravity(raw), context.shared);
    return answer.kind === 'pass' ? PASS : deny(inCodex(answer.reason));
  };
  const write = async (input, context, file) => (ownSetup(file, home()) ? SETUP_DENY : ask(input, context, 'write_file', { TargetFile: file }));

  const shell = async (input, context) => {
    const { command, ...args } = input.tool.input;
    const answer = await ask(input, context, 'run_command', { ...args, CommandLine: command });
    if (answer.kind !== 'pass') return answer;
    const dirs = shellDirs(input);
    if (dirs.some((dir) => ownSetup(dir, home()))) return SETUP_DENY;
    // The same line with Codex's setup named as Antigravity's: that host lets it be read and nothing else.
    const homes = [home(), home().replace(/\\/g, '/')];
    const named = homes.reduce((line, dir) => line.replaceAll(dir, '.agents'), command).replace(SETUP_IN_SHELL, '$1.agents');
    if (named !== command && LOGIN.test(command)) return LOGIN_DENY;
    if (named !== command && (await ask(input, context, 'run_command', { ...args, CommandLine: named })).kind !== 'pass') return SETUP_DENY;
    if (SETUP_APPLY.test(withoutTexts(command).replace(/\\\r?\n/g, ' ').replace(/[\\^`'"]/g, ''))) return APPLY_DENY;
    const closed = closedIn(command, dirs, config(), late);
    if (closed === undefined) return LATE;
    return closed ? deny(`read-guard: ${closed.line} is private, and the owner has closed it to the queue's agents (privatePaths, "read": false). Do not read it another way either; if the task needs something from it, say so and the owner decides.`) : PASS;
  };

  const other = async (input, context) => {
    const { name, input: args } = input.tool;
    if (SPAWN.test(name)) return ask(input, context, 'invoke_subagent', { Role: 'agent' });
    if (TALK.has(name)) return PASS;
    const tool = name.split(/__|\./).at(-1);
    if (PUSH_TOOL.test(tool)) return deny('push-guard: this tool pushes. A Codex session never pushes: the owner does it from their own terminal.');
    const files = new Set(textsIn(args).map(pathIn).filter(Boolean).map((file) => path.resolve(input.cwd, file)));
    if ([...files].some((file) => LOGIN.test(file) && ownSetup(file, home()))) return LOGIN_DENY;
    const read = await ask(input, context, 'read_resource', args);
    if (read.kind !== 'pass' || READS.test(tool)) return read;
    for (const file of files) {
      const answer = late() ? LATE : await write(input, context, file);
      if (answer.kind !== 'pass') return answer;
    }
    return PASS;
  };

  const policy = createPolicy({
    lookupRun: async ({ session, agent, cwd }) => {
      const found = await shared.resolveContext(rawOf({ session, agent, cwd }, 'none', {}));
      const role = ['orchestrator', 'reviewer'].includes(found.role) ? found.role : 'track';
      return { client: 'codex', session, agent, role, shared: found };
    },
    assessWrite: ({ input, context, filePath }) => write(input, context, filePath),
    assessShell: shell,
    assessOtherTool: other,
    shellDirs,
  });

  return {
    async resolveContext(raw) {
      const own = { client: 'codex', session: raw?.session_id, agent: raw?.agent_id ?? null };
      if (!TOOL_CALLS.has(raw?.hook_event_name)) return { ...own, role: 'track', shared: null };
      try {
        return await policy.resolveContext(raw);
      } catch {
        return { ...own, role: 'track', shared: null, failed: true }; // error-ignored: decide() answers the call with a deny
      }
    },
    async decide(input, context) {
      if (!TOOL_CALLS.has(input.event)) return PASS;
      if (context.failed) return deny(FAILED);
      if (!context.shared.inQueue) return PASS;
      if (context.shared.refusal) return deny(inCodex(context.shared.refusal));
      try {
        if (input.tool.name === 'apply_patch') return await policy.decide(input, context);
        // The shell under any name: each command line in the arguments, then the rest of an unknown tool's arguments.
        for (const command of linesIn(input.tool.input)) {
          const args = Object.fromEntries(Object.entries(input.tool.input).filter(([key]) => !LINE_ARG.test(key)));
          const answer = await policy.decide({ ...input, tool: { ...input.tool, name: 'Bash', input: { ...args, command } } }, context);
          if (answer.kind !== 'pass') return answer;
        }
        return input.tool.name === 'Bash' && linesIn(input.tool.input).length ? PASS : await policy.decide(input, context);
      } catch {
        return deny(FAILED); // error-ignored: the error text can hold a secret; the call is not run
      }
    },
  };
}

module.exports = { ...createHost(), createHost };

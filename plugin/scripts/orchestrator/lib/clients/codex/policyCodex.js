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
//   any other tool            its texts are tried as paths to read, and to write unless it is a known read tool (READS)
// PreToolUse and PermissionRequest get the same answer. SessionStart with source `compact` gives the leading session the line
// about `ravenseat takeover` (../antigravity/takeoverReminder.js TEXT); a payload or a lookup that fails gives nothing
// (CODEX-COMPACT-1). Every other event passes without a look at the queue.
// Who is it? A payload with an agent_id is an agent the session started, so never the orchestrator. A Codex run the queue
// started is known by its worktree, or by the mark in its environment (isMarked): the helper mark of cli/advReview.mjs, or
// the task id a launched track gets. It is a helper, also in a folder outside the project.
// The owner's yes in the chat opens a held step, as in Claude Code (SELF-ACCESS-1): the session file says who wrote it (./session.js),
// approval/hostOwner.js saidYes says whether it names the step, and one yes is used up by the PreToolUse of the call.
// On top of the shared rules, what only holds for Codex, each with the harm it stops (Claude Code has the same limit by its Read,
// Edit and Agent tools, which Codex does not have):
//   - namedIn: it reads files through the shell, so a shell line that names a path the owner closed (privatePaths, read: false)
//     is refused: private text in the transcript. A bare word that is the folder's name counts; the text of a commit or a
//     ravenseat call does not (withoutTexts), unless bash and PowerShell end the quotes of the line in different places, or can
//     (sameQuotes). FOLDERS_DENY: a line whose folders cannot be followed could read one unseen;
//   - SETUP_DENY: its hooks, rules and instructions (.codex, CODEX_HOME, AGENTS.override.md) and this folder are not written by an
//     agent: it would take its own guards away. A shell line that names one, judged by the path it leads to (setupIn), only
//     reads, one named file at a time; LOGIN_DENY: the folder itself or a glob in it would print the login;
//   - spawn_agent from an agent that was started: runs nobody counts. The session itself starts as many as it likes;
//   - PUSH_TOOL: a push through a tool that is no shell: work leaves the machine without a check of the owner's word, which only
//     a plain `git push` in the shell gets (policyAntigravity.js ownerPush, SELF-REST-1);
//   - MARKED_DENY: a run the queue started outside the project has no owner to ask, so it runs no queue command;
//   - the paths in an unknown tool are tried as writes: a protected file changed by a tool the guards do not know by name.
// Limits, beside the shared ones: a path that is built when the line runs (a variable) is not seen, and neither is a file name
// the shell puts together from parts (`~/.code{x,y}/auth.json`, `.co{d..d}ex`, `.co$'dex'`) or a write through a part that is only
// a wildcard (`~/.?????/hooks.json`): the guard is there to stop mistakes, not somebody who tries to fool it; the text of a
// commit that opens in a comment (`# -m "`) hides the lines up to its end; a folder a program changes to by a flag of its own
// (`env --chdir=docs`, `tar --directory docs`), or glued to the command or the flag (`tar -Cdocs`, `cd/d docs`, `cd\docs`), is not
// followed, only cd and its like and `-C` as words of their own; a line in an unknown tool that is one path with a space in it,
// or a list of two or more paths under a command key (`script: ["CLAUDE.md", ...]`), is judged as a line, not as paths to
// write; a list under such a key whose first item is one word is read as one command, unless the key is a plural (linesOf); a
// glob of only dots and stars, and a recursive read from a folder above a closed one (`grep -r x .`), are not seen as a read of
// what is in it; a push or a command line in an unknown tool is found by the names of the tool and its arguments (PUSH_TOOL,
// LINE_ARG, ARGS_ARG), so not under another key, or split over two calls; a program and its args under keys of their own are
// joined with spaces (programLines), so a program path with a space in it is read as several words, and with no program that can
// be read a shell's flag is looked for only in the first args key and only when it is a list; a tool whose argument is a program text of its own
// (JavaScript) is not read; a tool Codex sends no hook for is never seen.
// Refused though harmless: a commit message in a heredoc or a here-string that names a closed folder or Codex's setup (write
// it to a file and use `git commit -F`), and a heredoc with several lines of prose after the word cd, each a folder change.
// A failure is a deny in the answer. What hangs is ended by the bridge (exit 2). Loading this file has no side effect.
// NOT VERIFIED in a real Codex run: the payloads and the tool names (./hooks.js). Tested in policyCodex.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AG = require('../antigravity/policyAntigravity.js');
const { read: asAntigravity } = require('../antigravity/hooks.js');
const { shellDirs } = require('../antigravity/policy.js');
const { createPolicy } = require('./policy.js');
const PK = require('../../pathKey.js');
const PP = require('../../privatePaths.js');
const SR = require('../../secretReads.js');
const OW = require('../../ownerWait.js');
const SC = require('../../shellCommands.js');
const CALLS = require('../../approval/calls.js');

const PASS = Object.freeze({ kind: 'pass' });
const TOOL_CALLS = new Set(['PreToolUse', 'PermissionRequest']);
/** Is this the start of a session after a compaction? */
const isCompacted = (event, source) => event === 'SessionStart' && source === 'compact';
const deny = (reason) => ({ kind: 'deny', reason });
const FAILED = 'Ravenseat: the checks of this call failed, so it was not run. Run it again; if it keeps failing, the owner looks at the queue in their own terminal (ravenseat doctor).';
const LATE = deny('Ravenseat: the checks of this call ran out of time, so it was not run. Run it again, in smaller parts if the line is long.');
const SETUP_DENY = deny(
  "Hook guard: this call changes, or can change, Codex's own setup (its hooks, rules and instructions in .codex or CODEX_HOME, AGENTS.override.md) or the files the hooks run. " +
    'The owner changes it from their own terminal. To read one, name that one file in one plain command, never the folder or a glob.',
);
const MARKED_DENY = deny('push-guard: the queue started this run itself, so it runs no ravenseat command and no push. It gives its answer as its last message.');

/** Codex's own login and the ones it keeps for MCP servers, in its folder. */
const LOGIN = /auth\.json|\.credentials\.json/i;
const LOGIN_DENY = deny("read-guard: this call names a login Codex keeps (auth.json or .credentials.json), and its values would land in the transcript. No agent reads it.");

/** More folders than this in one line are not followed (foldersOf). */
const MAX_FOLDERS = 32;
const FOLDERS_DENY = deny('read-guard: this line changes folder too many times for its paths to be checked, so it was not run. Split it into several calls.');

/** The arguments that hold a command line, as a text or as a list (linesOf), and those with a program and its words apart. */
const LINE_ARG = /^(?:commands?|cmds?|script|chars|(?:command|cmd)[_-]?lines?)$/i;
const ARGS_ARG = /^(?:args|argv|arguments)$/i;
const PROGRAM_ARG = /^(?:program|executable|exe|binary)$/i;
const SPAWN = /(?:^|[._])spawn_agents?(?:_|$)/i;
/** "push" at the start of a word of the name, or in any case at the end of one (Gitpush, forcepush). */
const PUSH_TOOL = /(?:^|[_-]|git)push|(?:^|[_-]|GIT)PUSH|Push|[pP][uU][sS][hH](?![a-zA-Z0-9])/;
/**
 * The known tools that only read, by the last part of the name (mcp__server__tool): exact names, so a tool that is not here
 * (search_and_replace) is judged as one that writes.
 */
const READS = new Set(
  ('read_file read_text_file read_media_file read_multiple_files read_resource read_mcp_resource list_mcp_resources list_mcp_resource_templates ' +
    'list_directory list_directory_with_sizes directory_tree list_dir list_files search_files find_files get_file_info get_file_contents search grep glob fetch view_image').split(' '),
);
/** Codex's own tools whose texts are for a person, an agent or the web, never a file. */
const TALK = new Set(['update_plan', 'request_user_input', 'send_message', 'send_input', 'followup_task', 'wait_agent', 'close_agent', 'resume_agent', 'web_search']);

/**
 * Codex's setup in a shell line where the path is not known (a variable before it); setupIn judges the rest. Its worktrees are
 * ordinary folders.
 */
const SETUP_IN_SHELL = /(^|[\s"'`=\\/(;,|&<>])(?:\.codex(?![\w-]|[\\/]+worktrees[\\/](?!\S*\.\.))|(?:\$(?:env:)?\{?codex_home\b\}?|%codex_home%)|agents\.override\.md)/i;
const HOME_VAR = /^(?:\$(?:env:)?codex_home\b|\$\{(?:env:)?codex_home\}|%codex_home%)/i;
/** The flags of a commit and of the queue's CLI whose value is a text, never a file, and the calls that begin with one. */
const TEXT_FLAG = /^(?:-[asnqve]*m|--(?:message|title|detail|text|context|note|answer|description|accept|choice|recommendation|if-yes|if-no|why-now|risk-first)|ravenseat\s.*)$/;
const CHANGE_DIR = new Set(['cd', 'chdir', 'pushd', 'set-location', 'push-location', 'sl', '-C']);
const TEXT_CALLS = new Set(['add', 'edit', 'question', 'finding', 'block', 'resume']);

const wordsOf = (command, escapes) => SC.segments(command, escapes).map((seg) => SC.stripRedirects(SC.tokens(seg.text, escapes)));
/** A list of words as the line it runs. */
const lineOf = (words) => words.map((w) => (/^[\w./:=@,+\\-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`)).join(' ');
/** Does the line run the queue's CLI, also behind npx and the like, or push? */
const runsQueue = (line) => SC.looksLikePush(line) || SC.commandList(line).commands.some((c) => CALLS.callAt(c.t, c.i0));
/** The shared answer says Antigravity where it means the client it answers. */
const inCodex = (reason) => reason.replace(/\b(an) Antigravity/gi, (_, an) => `${an[0]} Codex`).replace(/Antigravity/g, 'Codex');

const isObject = (value) => value !== null && typeof value === 'object';
/** The plain items of a list as words. */
const plainIn = (list) => list.filter((item) => typeof item !== 'object').map(String);

/**
 * The command lines the value of a command key holds. A list is the words of one command; when its first word has a space in it,
 * or the key is a plural, it can also be a list of whole lines, which run in order. The lists and objects in it are looked into.
 */
function linesOf(key, value) {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return isObject(value) ? linesIn(value) : [];
  const words = plainIn(value);
  const areLines = /\s/.test((words[0] ?? '').trim()) || (/s$/i.test(key) && words.length > 1);
  return [...(words.length ? [lineOf(words)] : []), ...(areLines ? [words.join('\n')] : []), ...value.filter(isObject).flatMap((item) => linesOf(key, item))];
}

/** A shell's flag with a line after it. */
const SHELL_FLAG = /^(?:-[a-z]*c|\/c|-command)$/i;
/** Would git push with this line, or can it? By its verb, `lfs push` or an alias on the line (one whose value is in the environment counts). */
function gitPushes(line) {
  const git = SC.commandList(line).commands.map((c) => SC.gitInvocation(c.t, c.i0)).filter(Boolean);
  return SC.looksLikePush(line) || git.some((g) => SC.isGitPush(g) || g.aliasFromEnv || (g.sub === 'lfs' && g.args.find((w) => !w.startsWith('-')) === 'push'));
}
/**
 * The lines of a program whose arguments stand under a key of their own (`command: "bash", args: ["-lc", "..."]`, or the program as
 * a list). With no program that can be read, the words can be git's or a shell's: they count when git would push with them, or when
 * they hold a shell's flag for a line, so that the line is judged. Any other words are left to the check of the paths in them.
 */
function programLines(args) {
  const [, value] = Object.entries(args).find(([key]) => ARGS_ARG.test(key)) ?? [];
  const words = Array.isArray(value) ? lineOf(plainIn(value)) : typeof value === 'string' ? value : '';
  if (!words) return [];
  const programs = Object.entries(args)
    .filter(([key]) => PROGRAM_ARG.test(key) || LINE_ARG.test(key))
    .map(([, named]) => (Array.isArray(named) ? plainIn(named) : typeof named === 'string' ? [named] : []))
    .map((parts) => (parts.length === 1 ? parts[0].trim() : /\s/.test(parts[0] ?? '') ? '' : lineOf(parts))) // whole lines are no program
    .filter(Boolean);
  if (programs.length) return programs.map((program) => `${program} ${words}`);
  const inShell = Array.isArray(value) ? plainIn(value).filter((w, i, all) => SHELL_FLAG.test(all[i - 1] ?? '') && /\s/.test(w)) : [];
  return [...(gitPushes(`git ${words}`) ? [`git ${words}`] : []), ...inShell];
}

/** The command lines in a tool call's arguments, at any depth. */
function linesIn(args) {
  const inside = Object.entries(args).flatMap(([key, value]) => (LINE_ARG.test(key) ? linesOf(key, value) : isObject(value) ? linesIn(value) : []));
  return Array.isArray(args) ? inside : [...inside, ...programLines(args)];
}

/** The arguments without those command lines: what is left can be a path. A line of one word stays, since it can be one too. */
function withoutLines(args) {
  const inner = (value) => (isObject(value) ? withoutLines(value) : value);
  if (Array.isArray(args)) return args.map(inner);
  const isLine = (words) => /\s/.test(words.join(' ').trim());
  const strip = (value) => {
    if (typeof value === 'string') return isLine([value]) ? [] : [value];
    if (!Array.isArray(value)) return [inner(value)];
    const hasLine = isLine(plainIn(value));
    return [value.flatMap((item) => (isObject(item) ? strip(item) : hasLine ? [] : [item]))];
  };
  return Object.fromEntries(Object.entries(args).flatMap(([key, value]) => (LINE_ARG.test(key) ? strip(value) : [inner(value)]).map((left) => [key, left])));
}

/** The parts of a path in key form (pathKey.js), as Windows reads each name. */
const partsOf = (key) => key.toLowerCase().split('/').map((part) => part.replace(/:.*$/, '').replace(/(?<![. ])[. ]+$/, ''));
const GLOB = /[*?[]/;
/** Is this part of a path the name, or a glob for it? One of only dots, stars and classes is too broad to count. */
const isName = (part, name) => part === name || (GLOB.test(part) && /[a-z]/.test(part.replace(/\[[^\]]*\]/g, '')) && SR.globBaseToRegex(part).test(name));

/**
 * What a path (its key forms, pathKey.js keys) is in Codex's setup: 'login', 'folder' (a Codex folder itself, or a glob
 * there), 'file' (another file in it, an instruction file, or one of the folder the hook runs from), or null.
 */
function setupIn(home) {
  const [codex, here] = [home, __dirname].map((dir) => partsOf(PK.key(dir)));
  const below = (parts, dir) => (parts.length >= dir.length && dir.every((name, i) => isName(parts[i], name)) ? parts.slice(dir.length) : null);
  const inFolder = (rest, exact) => {
    if (rest[0] === 'worktrees') return null;
    if (rest.some((part) => LOGIN.test(part))) return 'login';
    return !exact || rest.length === 0 || rest.some((part) => GLOB.test(part)) ? 'folder' : 'file';
  };
  const kindOf = (parts) => {
    const named = parts.flatMap((part, i) => (isName(part, '.codex') ? [inFolder(parts.slice(i + 1), part === '.codex')] : []));
    const rest = below(parts, codex);
    if (rest) named.push(inFolder(rest, codex.every((name, i) => parts[i] === name)));
    if (parts.at(-1) === 'agents.override.md' || below(parts, here)) named.push('file');
    return named;
  };
  return (keys) => {
    const found = keys.flatMap((key) => kindOf(partsOf(key)));
    return ['login', 'folder', 'file'].find((kind) => found.includes(kind)) ?? null;
  };
}

/** Where the quoted texts of the line start and end: as bash reads it (a backslash escapes a quote), or as PowerShell does. */
const BASH_QUOTED = /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g;
const PS_QUOTED = /"[^"]*"|'[^']*'/g;
const quotesAt = (line, re) => [...line.matchAll(re)].filter((m) => m[0][0] !== '\\').map((m) => `${m.index}+${m[0].length}`).join();
/**
 * Do the two end the quotes in the same places? Not known, so no: with a curly quote (one to PowerShell only), $'..' (bash
 * lets a backslash escape a quote in it), a backtick (PowerShell's escape), << or a PowerShell here-string (@' or @" at the end
 * of a line): a body follows, where a quote is text.
 */
const sameQuotes = (line) => !/[\u2018-\u201f`]|\$'|<<|@['"]\s*[\r\n]/.test(line) && quotesAt(line, BASH_QUOTED) === quotesAt(line, PS_QUOTED);

/**
 * The line without the texts of a commit or of a ravenseat call that takes one, when it runs nothing else: the quoted value of
 * a text flag, and the title right after `ravenseat finding` or `add`. The value of any other flag can be a file.
 * The whole line when its quotes are not the same to bash and PowerShell: what is a text to one is then live to the other.
 */
function withoutTexts(command) {
  if (!sameQuotes(command)) return command;
  const { commands } = SC.commandList(command);
  const isCommit = (c) => String(SC.gitInvocation(c.t, c.i0)?.sub) === 'commit';
  if (!commands.length || !commands.every((c) => isCommit(c) || TEXT_CALLS.has(CALLS.callAt(c.t, c.i0)?.name))) return command;
  return command.replace(/(?:(?<=^|\s)(-[\w-]+|ravenseat\s+(?:finding|add))(?:\s+|=)?)?("(?:[^"\\]|\\[\s\S])*"|'[^']*')/g, (all, flag, text) => (TEXT_FLAG.test(flag ?? '') && /\s/.test(text) && !text.includes('$(') ? ' ' : all));
}

/** A word with the home folder, or Codex's, in place of its short name. */
const expand = (word, home) => word.replace(/^(?:~|\$HOME)(?=[\\/]|$)/, () => os.homedir()).replace(HOME_VAR, () => home);

/**
 * The folders the line, in one reading, runs in: `dirs`, and every folder it changes to on the way; null when it changes folder
 * again after MAX_FOLDERS, since a later path could then not be followed.
 */
function foldersOf(lines, dirs, home) {
  const found = new Set(dirs);
  for (const t of lines)
    for (const [i, word] of t.entries()) {
      if (!CHANGE_DIR.has(word === '-C' ? word : word.toLowerCase())) continue;
      // After -C the next word is the folder; after cd any later one can be (`cd -P docs`, `Set-Location -Path:docs`).
      const next = word === '-C' ? t.slice(i + 1, i + 2) : t.slice(i + 1).map((w) => w.replace(/^-[\w-]*[:=]?/, ''));
      const targets = next.filter(Boolean);
      if (!targets.length) continue;
      if (found.size >= MAX_FOLDERS) return null;
      for (const dir of [...found]) for (const target of targets) for (const to of PK.localPaths(expand(target, home).replace(/\\/g, '/'), dir)) found.add(to);
    }
  return found;
}

/**
 * What the paths in the line (its text, without the texts of a commit) lead to: { setup: the kinds of setupIn, closed: the
 * closed path (privatePaths, read: false) or null }, or { refused: the deny } when the time is up (`late`) or the line
 * changes folder too many times. Each word, and each piece of one between quotes, operators and `=`, is a path from every folder of the line, with a backslash as bash and as PowerShell read it.
 */
function namedIn(text, { dirs, cfg, home, late }) {
  const readings = [true, false].map((escapes) => wordsOf(text, escapes));
  // commandList also reads the lines inside a shell call (`bash -lc "cd docs && ..."`), each of its readings on its own.
  const inner = SC.commandList(text).readings.map((commands) => commands.map((c) => c.t));
  const folders = [...readings, ...inner].map((lines) => foldersOf(lines, dirs, home));
  if (folders.includes(null)) return { refused: FOLDERS_DENY };
  const pieces = [...readings.flat(2), ...text.split(/[\s"'`=(),;|&<>{}[\]@]+/), ...text.split(/[\s"'`=(),;|&<>{}[\]@:]+/)];
  const words = new Set(pieces.filter(Boolean).flatMap((p) => [p, p.replace(/[\^`]/g, ''), p.replace(/\\/g, '/')]).map((p) => expand(p, home)));
  const kindOf = setupIn(home);
  const seen = new Map();
  /** Is the first part of the word there? A path under a name that is not there has no link in it, and a line can have thousands. */
  const isThere = (word, dir) => {
    const first = path.resolve(dir, word.split(/[\\/]/)[0] || '/');
    if (!seen.has(first)) seen.set(first, fs.existsSync(first));
    return seen.get(first);
  };
  const at = { root: cfg.root, cfg };
  const closes = PP.entries(cfg).some((e) => !e.read);
  const setup = new Set();
  let closed = null;
  for (const dir of new Set(folders.flatMap((found) => [...found])))
    for (const word of words) {
      if (late()) return { refused: LATE };
      if (word.includes('\0')) continue;
      for (const file of PK.localPaths(word, dir)) {
        setup.add(kindOf(isThere(word, dir) ? PK.keys(file) : [PK.abs(file)]));
        if (closes) closed ??= PP.readDenied(file, at);
      }
      if (closes && GLOB.test(word.replace('{', '['))) closed ??= PP.globDenied(word, { ...at, abs: dir });
    }
  return { setup, closed };
}

/** A text as the file a tool would write there, as Windows reads the name, or null when it is no path. */
function pathIn(text) {
  const plain = text.trim();
  if (!plain || plain.length > 1024 || /[\0\r\n]|^[a-z][\w+.-]+:\/\//i.test(plain)) return null;
  const drive = /^[a-z]:(?=[\\/])/i.exec(plain)?.[0] ?? '';
  return drive + plain.slice(drive.length).replace(/:[^\\/]*/g, '').replace(/[. ]+$/, (end) => (/^\.+$/.test(plain) ? end : '')) || null;
}

/**
 * The host. The options are those of the Antigravity host's createHost, for the tests; the bridge uses the defaults.
 */
function createHost(opts = {}) {
  /** Every form of a text the shared read check tries as a path (its pathForms: a file: URL as written and decoded), while it is a set. */
  let forms = null;
  const readings = (p, base) => {
    forms?.add(p);
    return (opts.readings ?? PK.localPaths)(p, base);
  };
  /** The line about a push this call lets go on although the chat could not be read (CDX-HOOK-UNREAD-1), or ''. */
  let note = '';
  // The long budget: every Codex hook was installed with 15 s (./setupPlan.js HOOK_TIMEOUT_SEC).
  const shared = AG.createHost({ ...opts, budgetMs: AG.BUDGET_MS, readings, ownerChat: 'codex', onNote: (line) => (note = line) });
  const env = opts.env ?? process.env;
  /** Did the queue start this run itself? */
  const isMarked = () => OW.isHelperRun(env) || Boolean(env.RAVENSEAT_TASK_ID);
  const elapsed = opts.elapsed ?? (() => performance.now());
  const late = () => elapsed() >= AG.BUDGET_MS;
  const config = () => (opts.reads?.config ?? require('../../queueConfig.js').config)();
  const home = () => require('./setupApply.js').codexHome({ env });

  /** The call in Antigravity's words. An agent's or a marked run's root is never its own id, so it is never read as the top-level session. */
  const rawOf = ({ session, agent, cwd, transcript = null }, name, args) => ({
    hookEventName: 'PreToolUse',
    transcriptPath: agent === null && !isMarked() ? transcript : null, // the owner's yes is said to the session itself
    conversationId: agent ?? session,
    rootConversationId: agent === null && !isMarked() ? null : `root:${session}`,
    cwd,
    workspacePaths: [],
    toolCall: { id: null, name, args },
  });
  const ask = async (input, context, name, args) => {
    const raw = rawOf({ session: input.session, agent: input.agent.id, cwd: input.cwd, transcript: input.transcript }, name, args);
    // One call gives both events: the first uses the owner's yes up, the second only looks.
    const answer = await shared.decide({ ...asAntigravity(raw), useYes: input.event === 'PreToolUse' }, context.shared);
    return answer.kind === 'pass' ? PASS : deny(inCodex(answer.reason));
  };
  const write = async (input, context, file) => (setupIn(home())(PK.keys(file)) ? SETUP_DENY : ask(input, context, 'write_file', { TargetFile: file }));

  const shell = async (input, context) => {
    const { command, ...args } = input.tool.input;
    const answer = await ask(input, context, 'run_command', { ...args, CommandLine: command });
    if (answer.kind !== 'pass') return answer;
    const dirs = shellDirs(input);
    const kindOf = setupIn(home());
    if (dirs.some((dir) => kindOf(PK.keys(dir)))) return SETUP_DENY;
    const text = withoutTexts(command);
    const plain = text.replace(/[\\^`'"]/g, '');
    const named = namedIn(text, { dirs, cfg: config(), home: home(), late });
    if (named.refused) return named.refused;
    const inText = SETUP_IN_SHELL.test(text);
    if (named.setup.has('login') || (inText && LOGIN.test(plain))) return LOGIN_DENY;
    if (named.setup.has('folder')) return SETUP_DENY;
    // With Antigravity's setup named beside it, that host lets the line read and nothing else.
    if ((inText || named.setup.has('file')) && (await ask(input, context, 'run_command', { ...args, CommandLine: `ls .agents ; ${text}` })).kind !== 'pass') return SETUP_DENY;
    const { closed } = named;
    return closed ? deny(`read-guard: ${closed.line} is private, and the owner has closed it to the queue's agents (privatePaths, "read": false). Do not read it another way either; if the task needs something from it, say so and the owner decides.`) : PASS;
  };

  const other = async (input, context) => {
    const { name, input: args } = input.tool;
    if (SPAWN.test(name)) return ask(input, context, 'invoke_subagent', { Role: 'agent' });
    if (TALK.has(name)) return PASS;
    const tool = name.split(/__|\./).at(-1);
    if (PUSH_TOOL.test(tool)) return deny('push-guard: this tool pushes, and the owner\'s word for a push is checked only for one plain "git push <remote> <branch or tag>" in the shell. Push that way, or the owner does it from their own terminal.');
    forms = new Set();
    const read = await ask(input, context, 'read_resource', args);
    const files = new Set([...forms].map(pathIn).filter(Boolean).flatMap((file) => PK.localPaths(file, input.cwd)));
    forms = null;
    files.delete(path.resolve(input.cwd)); // the shared check tries the call's own folder too
    const kindOf = setupIn(home());
    const kinds = new Set([...files].map((file) => kindOf(PK.keys(file))));
    if (kinds.has('login')) return LOGIN_DENY;
    if (kinds.has('folder')) return SETUP_DENY;
    if (read.kind !== 'pass' || READS.has(tool)) return read;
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

  /** The answer to one tool call. */
  const judge = async (input, context) => {
    if (context.failed) return deny(FAILED);
    if (context.shared.refusal) return deny(inCodex(context.shared.refusal));
    try {
      // A marked run can start outside the project: an outside reviewer works in its package folder.
      if (!context.shared.inQueue) return isMarked() && linesIn(input.tool.input).some(runsQueue) ? MARKED_DENY : PASS;
      if (input.tool.name === 'apply_patch') return await policy.decide(input, context);
      // The shell under any name: each command line in the arguments, then the rest of an unknown tool's arguments.
      for (const command of linesIn(input.tool.input)) {
        const args = Object.fromEntries(Object.entries(input.tool.input).filter(([key]) => !LINE_ARG.test(key)));
        const answer = await policy.decide({ ...input, tool: { ...input.tool, name: 'Bash', input: { ...args, command } } }, context);
        if (answer.kind !== 'pass') return answer;
      }
      if (input.tool.name === 'Bash' && linesIn(input.tool.input).length) return PASS;
      return await policy.decide({ ...input, tool: { ...input.tool, input: withoutLines(input.tool.input) } }, context);
    } catch {
      return deny(FAILED); // error-ignored: the error text can hold a secret; the call is not run
    }
  };

  return {
    async resolveContext(raw) {
      const own = { client: 'codex', session: raw?.session_id, agent: raw?.agent_id ?? null };
      if (!TOOL_CALLS.has(raw?.hook_event_name) && !isCompacted(raw?.hook_event_name, raw?.source)) return { ...own, role: 'track', shared: null };
      try {
        return await policy.resolveContext(raw);
      } catch {
        return { ...own, role: 'track', shared: null, failed: true }; // error-ignored: decide() answers the call with a deny
      }
    },
    async decide(input, context) {
      if (isCompacted(input.event, input.source)) {
        const leads = context.role === 'orchestrator' && context.shared?.inQueue && !context.shared.refusal;
        return leads ? { kind: 'context', text: require('../antigravity/takeoverReminder.js').TEXT.compaction } : PASS;
      }
      if (!TOOL_CALLS.has(input.event)) return PASS;
      note = '';
      const answer = await judge(input, context);
      require('../../approvalAsk.js').settleOwnerSpends(answer.kind === 'pass' ? 'allow' : 'deny'); // a refused call gives the yes back
      if (note && answer.kind === 'pass' && input.event === 'PreToolUse') return { kind: 'context', text: note };
      return answer;
    },
  };
}

module.exports = { ...createHost(), createHost };

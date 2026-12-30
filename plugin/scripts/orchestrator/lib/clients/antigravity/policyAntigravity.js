// =============================================================
// clients/antigravity/policyAntigravity.js: the policy host ./bridge.cjs loads (`--policy`, named by packageBuild.js cli):
// { resolveContext, decide } for one Antigravity hook call, answered by the rules Claude's hooks use.
//
// No rule lives here. ./policy.js createPolicy gets its callbacks from the guards themselves, loaded as libraries:
//   assessWrite      hook-write-guard.mjs decideWrite (lib/writeGuard.js, lib/controlFiles.js, away mode); the main
//                    session's control file ask is built from the same lib/approvalAsk.js calls (mainControlAsk)
//   assessShell      hook-push-guard.mjs decideShell, once per folder the call may run in; the board key check also
//                    reads the line as PowerShell does (backslash paths), since agy's shell on Windows is not known
//   assessRead       hook-read-guard.mjs decideRead: privatePaths, the stored board key and guards.secretReads
//   assessOtherTool  read_resource as a read; the rest pass: Claude's guards have no rule for these tools either
// Which session is it (runOf)? The queue's launch record comes first (the run's id in its output file, else the task's
// worktree), then a row in the time log (HN-8b), which a run could write itself. Any other conversation in a folder under
// .claude/worktrees is a helper (owner decision 22.12), launched or not, never the main session; so is one in a worktree
// elsewhere on a queue branch or detached (isHelperTree), and so is a conversation with a rootConversationId that is not its
// own (a subagent), and one whose environment says that Ravenseat started it (typeOf). The guards see a helper as a track, the type they always guard. What is left is the user's own session,
// the orchestrator (AGY-HOST-1), which gets the answers Claude's main session gets.
// Outside a queue project every call passes, as Claude's hooks do nothing there. The project is found from the payload's
// cwd and workspacePaths, never from process.cwd(): Antigravity starts a hook in the folder that holds hooks.json. Under
// .claude/worktrees it is the folder above, read from the path and never from the worktree's .git, which a run can rewrite.
// A call whose folders name two queue projects is denied before anything is read from either, except in the user's own
// session with both open (projectsOf).
//
// SELF-ACCESS-1 (owner 27.12): this session has no more limits than Claude Code has. What is refused on top of Claude's own
// answers, each with the harm it stops, and nothing else:
//   canPush        a push in any push.mode: work leaves the machine without the owner's word. One plain push of this session gets the push
//                  guard's own answer for the main session instead (ownerPush): the owner's "push" or yes in the chat, push.mode, or
//                  one line of information when that chat cannot be read. An agent's push is always refused
//   stateWrite     a shell write of the queue's own files, by the rule Claude's queue agents have (gateEvidence.js tamperReason),
//                  and a redirect into one: a forged queue, evidence or owner log. A read passes, by any program
//   changesSetup   a `ravenseat setup` that installs, undoes or replaces the hooks and rules (approval/hostOwner.js setupChanges):
//                  protected files. Only a call that is written out; setup.mjs itself asks the programs above it
//   RECORD_DENY    a file tool's write in the folder of a conversation's transcript (./session.js inRecords), for every role: the
//                  owner's yes is read there, so a row written into it would be a made-up answer. Claude Code asks for its own
//   FILE_RULES     the control files, the owner's records, the board key and secret files, as for an agent
// Gone with that decision: the list of known readers for a state file.
// Not refused in the user's own session (a builder, reviewer or subagent is refused the first, and every command that records a
// host, by Claude's rules for queue agents):
//   --by $W        an owner value that is only known when the line runs. A written-out one is found by Claude's own rule. The
//                  command itself sees the real word and refuses it while it finds Antigravity above it or as the recorded host
//                  (approval/hostOwner.js whyRefused)
//   --host, RAVENSEAT_HOST   a line that says another client is the host
// So when agy's own sandbox hides the programs above a command and Antigravity is not the recorded host (it can be one
// since SELF-LIVE-AGY: `orchestrator pulse --host antigravity`), the user's own session could record an owner's answer itself. This guards against mistakes; it does not prove who answered.
//
// An ask is a deny here, worded by lib/noDialog.js as with approvals.dialog off: that a dialog reaches a person is not tried in
// a real run. The owner's yes in the session's chat opens the step (`ownerChat`) by Claude Code's own check (approval/hostOwner.js
// saidYes, which the CLI asks again itself), and a call that is refused after all gives the yes back. A GitHub post (`--post`) goes
// the same way, one post per yes; the yes used up here is what tells cli/ghWrite.mjs that a hook has checked it. ownerChat
// is the client whose chat it is (lib/hostPush.cjs CHATS). This host reads only the transcript of the call's own conversation
// (./session.js, with its limits). The Codex host (../codex/policyCodex.js) names its file and keeps track of the uses itself.
// The line `ravenseat heavy` runs is judged as a line of its own (heavyLines).
// Accepted limits, for every session here: a push or a write that is built from variables, or in a line that hands its command
// to another program or a script file, can pass, as it does in Claude Code. Text typed into
// a running program (manage_task send_input, send_command_input) is read as a shell line of its own; a send_command_input with
// no text in it passes, and a line typed in pieces is not put together. In a builder's worktree these hooks
// apply only when that folder has .agents too (measured with agy 1.6.4, SELF-LIVE-AGY); the takeover says so (index.js takeoverLines).
// PreInvocation: the line about `ravenseat takeover`, once per conversation and compaction (./takeoverReminder.js). Any
// error there is no line, since a refusal on that event ends the conversation.
// Not carried over: the prompt shape and owner-first checks (Claude Code's own dialogs and chat), and the soft write warnings
// (PreToolUse takes no context here).
// An error is thrown on purpose: the bridge turns it into a deny. Time: the push guard's git calls block the bridge's own
// timers, and Antigravity lets a hook that is too slow through, so the budget here is below the bridge's own, and a
// write or a shell line that is not decided by then is a deny. A hook installed before AGY-PUSH-BUDGET-1 is stopped after
// 10 s, so it keeps the old budget (limitsOf) until setup runs again.
// Loading this file has no side effect (setup loads it to check it, packageBuild.js policyHostReady).
// Tested in antigravityHooks.test.ts, and as the real child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { createPolicy, shellDirs, typedTexts, localPath, localPaths } = require('./policy.js');
const { ALLOWED_ROLES } = require('./hooks.js');
const { WRITE_TOOLS, targets } = require('./toolPaths.js');
const { HOOK_TIMEOUT_SEC } = require('./setupPlan.js');
const PR = require('../../projectRoot.js');
const PK = require('../../pathKey.js');
const SC = require('../../shellCommands.js');
const SR = require('../../secretReads.js');
const CALLS = require('../../approval/calls.js');

const CLIENT = 'antigravity';
const SCRIPTS = path.resolve(__dirname, '..', '..', '..');
/**
 * Milliseconds from the start of the process: the push guard's git calls and secret scan end by then, and a later answer
 * is a deny. On a busy PC the git calls alone took over 6 s, and the scan takes 3 s more. Codex uses it too, under its 15 s
 * hook timeout, which also has to hold the start of PowerShell and node: so not higher.
 */
const BUDGET_MS = 11_000;
/** The budget and the bridge's total for a hook that is stopped after 10 s. */
const SHORT = Object.freeze({ budgetMs: 6000, totalMs: 8000 });
/** The limits of this run, from the bridge's command line: the long budget only when the hook says it has the time for it. */
const limitsOf = (argv) => (argv[4] === '--timeout' && Number(argv[5]) >= HOOK_TIMEOUT_SEC ? { budgetMs: BUDGET_MS } : SHORT);
const LIMITS = limitsOf(process.argv);
const OLD_HOOK = 'This hook was installed with a short time limit. The owner can give the checks more time: `ravenseat setup --client antigravity --apply`.';
const PASS = Object.freeze({ kind: 'pass' });
const LATE = Object.freeze({
  kind: 'deny',
  rule: 'time-budget',
  reason: 'Ravenseat: the checks of this call ran out of time, so it was not run. Run it again; if it keeps happening, the machine is busy or git is slow in this checkout.',
});
const UNDECODED = Object.freeze({
  kind: 'deny',
  rule: 'file-url',
  reason: 'read-guard: a file: URL in this call cannot be decoded, so the file it names is not known. Give the file as a plain path.',
});
const CONFIG_UNREAD = Object.freeze({
  kind: 'deny',
  rule: 'private-path',
  guard: 'read',
  reason: 'read-guard: queue.config.json does not parse, so which files are private (privatePaths) is not known and this was not read. The config file itself can be read: tell the owner what to repair in it (`ravenseat doctor` names the place), then read again.',
});
/** Added to a held ask no yes opens, or whose chat cannot be read: the way on it names for Claude Code (--owner-said) does not hold here. */
const OWNER_ONLY = 'In an Antigravity session a yes in chat does not open it: the owner does it from their own terminal or on the board.';
/** The held rules a yes can open where the chat is read (with approvals.ask off): the queue's owner calls (approval/calls.js overrideOf). */
const CHAT_RULES = new Set(['override-by-owner', 'override-flag', 'override-weaken', 'override-owner-command']);
/** A GitHub post (`--post`): a yes opens it too, by approval/hostOwner.js saidPost, and it has no step id to ask with. */
const POST_RULE = 'outbound-github';
const POST_CHAT = "The owner's own yes in this chat opens it, for one post: run it without --post first, show the owner the preview, and ask one question with the whole command in it. After a plain yes, run that command alone on its line. When it is still held after that, the owner runs it in their own terminal, which asks y/N there.";
/** The words added to those. */
const OWNER_CHAT = "The owner's own yes in this chat opens it, for one step alone on its line: ask with the step's id and command word, wait for the answer, then run the call again. A merge override also needs --owner-said \"<their line>\". For a yes in another language or in other words, add --reading \"<ID>: <choice> because '<the owner's words>'\". When it is still held after that, this session's file does not show who wrote the line: the owner then does it from their own terminal or on the board.";
/** The answer hook-push-guard.mjs gives an agent that reads the stored board key. */
const KEY_DENY = Object.freeze({ kind: 'deny', reason: `push-guard: ${SR.boardKeyReason()}`, rule: 'key-file-read', guard: 'secrets' });

/** The agent type the user's own session is judged as, on top of the main session's rules, for the files no agent touches. */
const AS_AGENT = 'reviewer';
/**
 * The agent type its shell line gets the main session's rules as: one the agent guard leaves out has them all but the shell
 * shapes (hook-push-guard.mjs decideShell), which are there for Claude Code's dialogs and stop an ordinary `echo x > notes.txt`.
 */
const AS_USER = 'antigravity-orchestrator';
/** The push guard's agent rules that hold for the orchestrator too; the others (the queue's CLI, the network) are its work. */
const FILE_RULES = new Set(['control-file', 'owner-record-write', 'away-file', 'key-file-read', ...SR.RULES]);
const STATE_DENY = Object.freeze({
  kind: 'deny',
  rule: 'state-file',
  guard: 'push',
  reason:
    'push-guard: this line writes a file the queue keeps its state in (queue.json, gate-evidence.json, the owner log and the like), and only the ravenseat commands write them. ' +
    'Reading one is fine, in a line of its own. For a file of your own, name another path.',
});
const RECORD_DENY = Object.freeze({
  kind: 'deny',
  rule: 'owner-record-write',
  guard: 'write',
  reason:
    'write-guard: this file lies in .system_generated, where Antigravity keeps its record of a conversation. Ravenseat reads the owner\'s answers there, so only Antigravity writes it. ' +
    "The rest of this conversation's own folder is free: put the file there or in the project.",
});
/** For an agent; the user's own session gets PUSH_CHAT_DENY. */
const PUSH_DENY = Object.freeze({
  kind: 'deny',
  rule: 'agent-push',
  guard: 'push',
  reason: 'push-guard: this line pushes, or runs a git command the guard cannot read (an alias?). An agent never pushes: the owner does it from their own terminal.',
});
/** The way on for a held push of the user's own session. */
const PUSH_CHAT = 'The owner\'s own "push" in this chat, or their yes to your one question that names this push, lets one plain "git push <remote> <name>" alone on its line through, for the base branch, a tag whose commit is on it, or a batch/ branch of the CI proof. Every other push, and one without their word, the owner makes from their own terminal.';
/** The same with approvals.ask on: there no yes in a chat counts (lib/pushBatch.js chatSaysPush), so another "push" would change nothing. */
const PUSH_ASK = 'approvals.ask is on, so no word in this chat opens it: the owner makes this push from their own terminal.';
/** The line (onNote) for a push that goes on by the owner's word in a project with no gates (lib/controls.js), where Claude Code asks. */
const NO_GATES = 'ravenseat: this push goes on. This project has no gates, so no gate has checked this code.';
/** The same for a branch that is none of those: Claude Code asks in a dialog there (push.otherBranches), and here no dialog reaches a person. */
const PUSH_BRANCH = 'No word in this chat opens it: the owner pushes this branch from their own terminal, or names it in push.allowBranches in queue.config.json, and then their "push" lets it through.';
/** PUSH-DOCS-1: the same in push mode owner, where a word that names the branch counts (decideShell's branchWord). */
const PUSH_BRANCH_WORD = 'The owner\'s own "push" that names this branch in this chat, or their yes to your one question that names it, lets it through. Without that they push it from their own terminal.';
const PUSH_CHAT_DENY = Object.freeze({ ...PUSH_DENY, reason: `push-guard: this line pushes, or runs a git command the guard cannot read (an alias?), and it is not one plain push that can be checked against the owner's word. ${PUSH_CHAT}` });
const PUSH_ASK_DENY = Object.freeze({ ...PUSH_CHAT_DENY, reason: PUSH_CHAT_DENY.reason.replace(PUSH_CHAT, () => PUSH_ASK) });
const PUSH_ELSEWHERE_DENY = Object.freeze({ ...PUSH_DENY, reason: "push-guard: the workdir of this push is not in this project's repository, and the owner's word here is for this project alone. The owner pushes the other repository from their own terminal." });
const SETUP_DENY = Object.freeze({
  kind: 'deny',
  rule: 'setup-change',
  guard: 'host',
  reason:
    'setup-guard: setup --apply (also with --undo), --settings, --claude-md, --overwrite, --update and --upgrade change the hooks and rules that guard this session. An Antigravity session never runs them: the owner does it from their own terminal. A plain ravenseat setup --dry only shows the plan.',
});

/** Does the line push, or can it (a git alias, or git with the push verb behind a wrapper)? Text for the queue's CLI is no push. */
function canPush(command) {
  const line = SC.commandList(command);
  const git = line.commands.map((c) => SC.gitInvocation(c.t, c.i0)).filter(Boolean);
  const pushes = (g) => SC.isGitPush(g) || (String(g.sub).toLowerCase() === 'lfs' && g.args.find((x) => !x.startsWith('-')) === 'push');
  if (git.some((g) => pushes(g) || g.aliasFromEnv || !SC.GIT_SUBCOMMANDS.has(String(g.sub).toLowerCase()))) return true;
  return !onlyQueue(line) && SC.looksLikePush(command);
}

/** Is every command of the line a call of the queue's own CLI? */
const onlyQueue = ({ commands }) => commands.length > 0 && commands.every((c) => SC.queueCall(c.t, c.i0));

/** The state files gateEvidence.js tamperReason refuses to an agent by name alone, also when they are only read. */
const CLOSED_BY_NAME = /\b(?:gate-evidence|prepush-evidence|owner-log|git-surface(?:-watched)?|catalog-accepted|catalog-index|claim-cache)(?:\.json|\.d\b)?/gi;
/** The flags of a gate run that records evidence, which only an agent is refused. A longer flag (`--in-place`) is another one. */
const GATE_FLAGS = /(^|\s)["']?--(?:evidence|cwd|in)(?=["'=\s]|$)["']?/g;
/**
 * Does the text write a queue state file, by the rule a queue agent has? That rule also refuses an agent a gate run with
 * evidence and any mention of the files above, so those are read as the queue file, which it lets be read.
 */
const writesState = (text) => require('../../gateEvidence.js').tamperReason(text.replace(GATE_FLAGS, '$1').replace(CLOSED_BY_NAME, 'queue.json')) !== null;
/**
 * A redirect outside quotes and its target. First how bash reads a quoted text, with escapes; then PowerShell and cmd, by
 * line, so a quote in a comment does not hide the next line.
 */
const REDIRECTS = [`\\\\[\\s\\S]|"(?:[^"\\\\]|\\\\[\\s\\S])*"|'[^']*'`, `"[^"\\n]*"|'[^'\\n]*'`].map(
  (quoted) => new RegExp(`${quoted}|>>?[|&]?\\s*((?:"[^"]*"|'[^']*'|\\\\[\\s\\S]|[^\\s;&|<>()"'\\\\])+)`, 'g'),
);
/**
 * Does the line write a queue state file from the shell? A redirect into one always counts. In a line of only the queue's own
 * calls the other words are the CLI's, which writes its files itself. The agents' rule reads a line as a whole, so a read beside
 * a write of another file (`cat queue.json > copy.txt`) is asked again per pipeline, without the redirects judged above.
 */
function stateWrite(command) {
  if (REDIRECTS.some((re) => [...command.matchAll(re)].some((m) => m[1] && writesState(`echo > ${m[1]}`)))) return true;
  const line = SC.commandList(command);
  if ((onlyQueue(line) && !line.commands.some((c) => c.nested)) || !writesState(command)) return false;
  const pipelines = [];
  for (const { text, afterPipe } of SC.segments(command, true)) {
    if (afterPipe && pipelines.length) pipelines.push(`${pipelines.pop()} | ${text}`);
    else pipelines.push(text);
  }
  const [bash] = REDIRECTS;
  return pipelines.some((text) => writesState(text.replace(bash, (all, target) => (target ? '' : all))));
}

/** Does the line change the session's own hooks and rules by a `ravenseat setup` (HOST-UNDO-1)? */
const changesSetup = (command) =>
  SC.commandList(command).commands.some((c) => {
    const call = CALLS.callAt(c.t, c.i0);
    return call?.name === 'setup' && require('../../approval/hostOwner.js').setupChanges(call.args).length > 0;
  });

/**
 * The line and every line `ravenseat heavy -- <command>` in it runs: one word is a whole command line, several are the words of
 * one (cli/heavy.mjs heavyLine), with the quotes back on a word that needs them.
 */
function heavyLines(command) {
  const word = (w) => (/^[\w./:=@,+-]+$/.test(w) ? w : w.includes("'") ? `"${w.replace(/"/g, '')}"` : `'${w}'`);
  const inner = (escapes) =>
    SC.segments(command, escapes).flatMap((seg) => {
      const t = SC.stripRedirects(SC.tokens(seg.text, escapes));
      const i0 = SC.firstWordIndex(t);
      const call = i0 < t.length ? CALLS.callAt(t, i0) : null;
      const at = call?.name === 'heavy' ? call.args.indexOf('--') : -1;
      const words = at < 0 ? [] : call.args.slice(at + 1);
      return words.length ? [words.length === 1 ? words[0] : words.map(word).join(' ')] : [];
    });
  const found = new Set(/\\/.test(command) ? [...inner(false), ...inner(true)] : inner(false));
  return [command, ...[...found].flatMap(heavyLines)];
}

/** The line without cmd's and PowerShell's escapes, which can stand in any word (`--set-b^y`). */
const withoutEscapes = (line) => line.replace(/[\^`]/g, '');

/** Every text in a tool argument, the names in an object too. */
function textsIn(value) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, v]) => [...(Array.isArray(value) ? [] : [name]), ...textsIn(v)]);
}

/**
 * The path in a file: URL, whatever its slashes: with a drive that path, else as a relative path (`file://data/x`, where
 * the host is a folder) and as an absolute one, last.
 */
function pathsIn(url) {
  const rest = url.slice('file:'.length).replace(/\\/g, '/').replace(/^\/\/(?:localhost|\.)(?=\/|$)/i, '');
  const bare = rest.replace(/^\/+/, '');
  return /^[a-z][:|]/i.test(bare) ? [`${bare[0]}:${bare.slice(2)}`] : [bare, rest.replace(/^\/+/, '/')];
}

/**
 * A text as the paths it can name: itself, and for a file: URL the paths in it, as written and decoded, with and without
 * a query, the best reading last. The URL is read as a URL parser does: control characters before it, and tabs and line
 * breaks in it, do not count. Null for a file: URL that cannot be decoded: what it names is not known.
 */
function pathForms(text) {
  const url = text.replace(/[\t\r\n]/g, '').replace(/^[\p{Cc}\s]+/u, '');
  if (!/^file:/i.test(url)) return [text];
  const forms = [text, ...pathsIn(url)];
  try {
    forms.push(...pathsIn(decodeURIComponent(url)), ...pathsIn(decodeURIComponent(url.replace(/[?#].*$/s, ''))));
  } catch {
    return null;
  }
  try {
    forms.push(fileURLToPath(url));
  } catch {
    // error-ignored: no URL of a local file; the forms above are still tried
  }
  return forms;
}

let guardsLoading = null;
/** Claude's guards as libraries (as lib/userHookPowers.js decideWithGuard loads one), with this hook's time budget. */
function loadGuards(budgetMs) {
  guardsLoading ??= (async () => {
    globalThis.RAVENSEAT_HOOK_LIBRARY = true;
    const before = process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
    process.env.QUEUE_PUSH_GUARD_BUDGET_MS = String(budgetMs); // the push guard reads it once, while it loads
    try {
      const { decideWrite } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-write-guard.mjs')).href);
      const { decideShell, pushVerdict } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-push-guard.mjs')).href);
      const { decideRead } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-read-guard.mjs')).href);
      return { decideWrite, decideShell, decideRead, pushVerdict };
    } finally {
      if (before === undefined) delete process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
      else process.env.QUEUE_PUSH_GUARD_BUDGET_MS = before;
    }
  })();
  return guardsLoading;
}

/**
 * A file's text when it names the conversation, else ''. Every tool call asks this of the whole time log and of the runs'
 * output streams, inside the time budget, so the bytes are searched first and only a file with the id is decoded and
 * parsed. An id that JSON may write in another way is never searched for: the text is given.
 */
function textNaming(file, id) {
  const bytes = fs.readFileSync(file);
  return /^[\w.:-]+$/.test(id) && !bytes.includes(id) ? '' : bytes.toString('utf8');
}

/** What the host reads from the project (the tests pass their own). A file that is there but unreadable throws. */
const projectReads = {
  config: () => require('../../queueConfig.js').config(),
  configFile: (root) => require('../../queueConfig.js').configFile(root),
  dataFolder: () => require('../../queueConfig.js').dataFolder(),
  queue: () => {
    const folder = projectReads.dataFolder();
    const queue = require('../../hookQueueRead.js').queueOf(folder);
    // Null is both "no queue yet" and "broken"; a broken one could hide a running queue agent.
    if (!queue && fs.existsSync(path.join(folder, require('../../store/families.js').family('queue').file))) {
      throw new Error('The queue file cannot be read');
    }
    return queue;
  },
  // Not timeLogArchive.js readText: that one skips a current file it cannot read once an archive exists. The current file
  // first, so a rotation in between shows its rows twice, never not at all. Only the files that name the conversation.
  logText: (id) => {
    const textOf = (file) => {
      try {
        return textNaming(file, id);
      } catch (e) {
        if (e?.code === 'ENOENT') return ''; // no row was ever written, or it was rotated just now
        throw e;
      }
    };
    const log = require('../../queueConfig.js').timeLog();
    const current = textOf(log);
    return [...require('../../timeLogArchive.js').archives(log).map((a) => textOf(a.file)), current].join('\n');
  },
};

/**
 * The linked worktrees a folder lies in, outermost first, as { top, above }: every `.claude/worktrees/<name>` in its path
 * (as written and with links resolved), `above` the folder that holds `.claude`. The path alone answers there, since a
 * run can rewrite the `.git` and the branch in its worktree. Only a folder outside `.claude/worktrees` is looked up in
 * git (above: null).
 */
function worktreesAt(dir) {
  const found = formsOf(dir).flatMap(worktreesIn);
  if (found.length) return found;
  const tree = PR.gitTree(dir);
  return tree && tree.top !== tree.main ? [{ top: PK.abs(tree.top), above: null }] : [];
}

/**
 * The folder as written and with links resolved. A drive root as itself: lib/pathKey.js reads `C:/` as `C:`, which is
 * the process's own folder.
 */
function formsOf(dir) {
  const { root } = path.parse(dir);
  if (root === dir) return [PK.folds() ? root.replace(/\\/g, '/').toLowerCase() : root];
  return [PK.abs(dir), PK.key(dir)];
}
const worktreesIn = (form) =>
  [...form.matchAll(/\/\.claude\/worktrees\/[^/]+/gi)].map((m) => ({
    top: form.slice(0, m.index + m[0].length),
    above: path.resolve(form.slice(0, m.index + 1)),
  }));

/**
 * The queue projects (lib/projectRoot.js queueActive) the call's folders name, each once, as its main folder. A
 * folder under a `.claude/worktrees` names the outermost project above it, as written and with links resolved, and never
 * a repository of its own there; any other folder names the project it lies in. More than one means that a run may have
 * made one of them, and nothing here can tell which, so the call is denied (lookupRun).
 * Two exceptions. A QUEUE_* variable makes every repository active: then only one with a queue config of its own counts
 * beside another, or one a worktree of the call belongs to. And the user's own session with two projects open (owner
 * decision 22.12) has the project of its cwd: no folder lies in a worktree or leads into another project, and
 * the workspace names that project too.
 */
function projectsOf({ cwd, workspacePaths }, env, from) {
  const mainOf = (dir) => {
    const tree = PR.gitTree(dir);
    return tree !== null && PR.queueActive({ env, main: tree.main }) ? tree.main : null;
  };
  const keyOf = (main) => formsOf(path.resolve(env.QUEUE_ROOT || main)).at(-1); // QUEUE_ROOT is the project wherever a call runs
  const aboveOf = (dir) => formsOf(dir).flatMap((form) => worktreesIn(form).find((t) => mainOf(t.above))?.above ?? []);
  const dirs = foldersOf({ cwd, workspacePaths }, from);
  const above = dirs.map(aboveOf);
  const active = new Map();
  for (const dir of [...above.flat(), ...dirs.filter((_, i) => !above[i].length)]) {
    const main = mainOf(dir);
    if (main && !active.has(keyOf(main))) active.set(keyOf(main), main);
  }
  // The project of a worktree counts without a config too, wherever the worktree is.
  const linked = dirs.flatMap(worktreesAt).filter((t) => t.above === null).map((t) => t.top);
  const kept = new Set([...above.flat(), ...linked].map(mainOf).filter(Boolean).map(keyOf));
  const own = [...active].filter(([key, main]) => kept.has(key) || PR.configHome(main).exists);
  if (own.length < 2) return [own[0]?.[1] ?? [...active.values()][0]].filter(Boolean);

  const keysOf = (dir) => new Set(formsOf(dir).map(mainOf).filter(Boolean).map(keyOf));
  const plain = (dir) => keysOf(dir).size < 2 && !formsOf(dir).some((form) => worktreesAt(form).length);
  const [here, other] = new Set(foldersOf({ cwd }, from).flatMap((dir) => [...keysOf(dir)])); // a cwd with two readings can name two
  const opened = foldersOf({ workspacePaths }, from).some((dir) => keysOf(dir).has(here));
  if (opened && !other && dirs.every(plain) && own.some(([key]) => key === here)) return [active.get(here)]; // what was checked, not the raw cwd
  return own.map(([, main]) => main);
}

const twoProjects = (projects) =>
  `Ravenseat: the folders of this call name more than one queue project (${projects.join(' and ')}), so it is not clear whose rules apply and it was not run. Run it from a folder in your own project, with only that project open.`;

const UNREAD_FOLDER =
  'Ravenseat: a folder of this call (its cwd or a workspace folder) cannot be read as a path, so it is not clear whose rules apply and it was not run. Open the project by its full path.';

/**
 * How a call's folders are read, one for the whole host: `readings` (localPaths), and `startedIn`, the folder of this
 * process before it enters the project. A cwd without a drive is on that folder's drive, so it names the same folder
 * before and after enter().
 */
const HERE = { readings: localPaths, startedIn: process.cwd() };

/** The absolute paths one folder of the call can name (localPaths): a plain path, a file: URL, or relative to `base`. [null] when it names none. */
function folderPaths(text, base, { readings, startedIn }) {
  const form = pathForms(text)?.at(-1);
  if (form === undefined) return [null];
  const local = localPath(form);
  // `D:x` is relative to a folder of that drive only the client knows.
  if (!path.isAbsolute(local) && (base === null || /^[a-z]:/i.test(local))) return [null];
  return readings(form, base ?? startedIn);
}

/** Every folder the call names, cwd first, null for one that cannot be read. */
function namedFolders({ cwd, workspacePaths }, from) {
  const text = (d) => typeof d === 'string';
  const own = text(cwd) ? folderPaths(cwd, null, from) : [];
  const open = (Array.isArray(workspacePaths) ? workspacePaths : []).filter(text);
  return [...new Set([...own, ...open.flatMap((d) => (own.length ? own : [null]).flatMap((base) => folderPaths(d, base, from)))])];
}

/** The folders that can be read, each in the form that is checked. */
const foldersOf = (call, from) => namedFolders(call, from).filter((d) => d !== null);

/**
 * The input with its cwd and paths in the form the folders are checked in, so a guard never resolves from another one:
 * `cwds` every place the cwd can name, `cwd` the first, and the tool's paths from each of them. `o`: the host's HERE, for the tests.
 */
function localInput(input, o) {
  const from = { ...HERE, ...o };
  const read = folderPaths(input.cwd, null, from);
  const cwds = read[0] === null ? [input.cwd] : read;
  const { tool } = input;
  const paths = cwds.flatMap((cwd) => targets(tool.name, tool.input, cwd).flatMap((p) => from.readings(p, cwd)));
  return { ...input, cwd: cwds[0], cwds, tool: { ...tool, paths: [...new Set(paths)] } };
}

/**
 * The worktrees among the call's folders, as { folder, branch } in lower case (Windows and macOS take any case): the
 * name of a folder under `.claude/worktrees` (null for a worktree elsewhere) and the checked-out branch, 'head' when
 * detached or when lib/gitHead.js is not sure.
 */
function treesOf(dirs, env) {
  const tops = new Map(dirs.flatMap(worktreesAt).map((t) => [t.top, t.above]));
  return [...tops].map(([top, above]) => ({
    folder: above === null ? null : path.posix.basename(top).toLowerCase(),
    branch: require('../../gitHead.js').headBranch(top, env)?.toLowerCase() ?? 'head',
  }));
}

/**
 * Is a run in this worktree a helper, whatever else is known? Under `.claude/worktrees` always (owner decision 22.12).
 * Elsewhere on a `<branchPrefix><id>` branch or detached, as in lib/autonomy.js trackWorktreeVerdict: there only a
 * worktree known to be on another branch is the user's own.
 */
const isHelperTree = (t, prefix) => t.folder !== null || t.branch === 'head' || t.branch.startsWith(prefix);

/**
 * The task whose worktree one of these is: by the folder's name (lib/trackLauncher.js worktreePathFor), else by its
 * branch, which the run can switch, else by that name with a `-<n>`.
 */
function taskIn(trees, tasks, prefix) {
  const matches = [
    (t, task) => t.folder === `queue-${task.id}`.toLowerCase(),
    (t, task) => t.branch === String(task.branch ?? `${prefix}${task.id}`).toLowerCase(),
    (t, task) => t.folder?.replace(/-\d+$/, '') === `queue-${task.id}`.toLowerCase(),
  ];
  for (const match of matches) {
    const task = tasks.find((x) => trees.some((t) => match(t, x)));
    if (task) return task;
  }
  return null;
}

/** The agent type of the queue run this conversation is, or null for the user's own session (see the header). */
function runOf(conversationId, dirs, reads, env) {
  const isRun = (r) => r?.client === CLIENT && r.agent_id === conversationId;
  const { current } = require('../../logic/attempt.js');
  const launched = (reads.queue()?.tasks ?? []).filter((task) => {
    const x = current(task);
    return x?.launched && x.client === CLIENT && x.state !== 'ended';
  });
  // launchedRows skips an output file it cannot read. One that is there could be this conversation's, so it is kept.
  let unread = null;
  const noted = (read) => (file) => {
    try {
      return read(file);
    } catch (e) {
      if (e?.code !== 'ENOENT') unread = e;
      throw e;
    }
  };
  const files = { readText: noted((f) => textNaming(f, conversationId)), statOf: noted((f) => fs.statSync(f)) };
  const prefix = String(reads.config().branchPrefix || 'queue/').toLowerCase();
  const trees = treesOf(dirs, env);
  const here = taskIn(trees, launched, prefix); // its output file first: most often the only one that has to be read
  const byId = [...new Set(here ? [here, ...launched] : launched)].find((task) => require('../../trackActivity.js').launchedRows([task], [], files).some(isRun));
  const run = byId ?? here;
  if (run) return current(run).launched.role || 'track';

  const lines = reads.logText(conversationId).split('\n').filter((l) => l.includes(conversationId));
  const row = require('../../timeCost.js').readRows(lines.join('\n')).findLast(isRun);
  if (row) return row.agent_type || 'track';
  if (trees.some((t) => isHelperTree(t, prefix))) return 'helper';
  if (unread) throw unread;
  return null;
}

/** The run role for an agent type: a type ./hooks.js does not know is a helper, never the orchestrator. */
function roleOf(agentType) {
  const bare = PR.bareAgentType(agentType);
  return ALLOWED_ROLES.has(bare) && bare !== 'orchestrator' ? bare : 'helper';
}

/**
 * The hook call in the guards' names (lib/clients/claude/hookInput.js read). A queue agent has an agent id and type; the
 * user's own session has neither, which is how the guards know the main session.
 */
function payloadOf(input, context, tool, cwd = input.cwd) {
  const agent = context.agentType ? { id: input.conversationId, type: context.agentType } : { id: null, type: null };
  return { ...input, cwd, permissionMode: null, transcript: null, agent: { ...agent, transcript: null }, tool };
}

/**
 * A guard's answer ({ decision, reason, rule, guard }) as a policy answer; rule and guard go on the guard log row. No
 * decision, 'allow' and 'log' pass; a word this file does not know throws, so it is a deny.
 */
function answerOf(r, guard) {
  const kind = { deny: 'deny', ask: 'force_ask' }[r?.decision];
  if (!kind && ![undefined, null, 'allow', 'log'].includes(r?.decision)) throw new Error(`Unknown decision of the ${guard} guard`);
  return kind ? { kind, reason: r.reason, rule: r.rule, guard: r.guard ?? guard } : PASS;
}

/**
 * The config with approvals.ask on, and push.unreadAsk too: what asks there is the owner's to answer, and here a deny (see the
 * header). The spread loses the configError of a file that does not parse, which is not enumerable: ownerLine asks that rule first.
 */
const asking = (cfg) => ({ ...cfg, approvals: { ...cfg.approvals, ask: true }, push: { ...cfg.push, unreadAsk: 'ask' } });

/**
 * The main session's write of a control file, as hook-write-guard.mjs mainSessionAsk decides it (that one also answers),
 * whatever approvals.ask says.
 */
function mainControlAsk(p, reads) {
  const AA = require('../../approvalAsk.js');
  const cfg = asking(reads.config());
  const filePath = p.tool.input.file_path;
  const finding = AA.controlWriteFinding({ filePath, mainTree: cfg.root, scriptsDir: SCRIPTS, configFile: reads.configFile(cfg.root) });
  if (!finding) return null;
  const command = `${p.tool.name} ${filePath} (proposed write)`;
  const away = require('../../awayMode.js').hookAway({ cfg, folder: reads.dataFolder(), finding, command, tool: 'Write', cwd: p.cwd });
  const { decision, reason, rule } = AA.forMode(finding, p.permissionMode, { away });
  return { decision, reason: `Write guard: ${reason}`, rule };
}

/**
 * The host. Every option is for the tests; the bridge uses the defaults.
 * @param {{ reads?: object, guards?: () => Promise<object>, shellContext?: object, env?: object, enter?: (dir: string) => void,
 *   elapsed?: () => number, record?: (row: object) => void, readings?: (p: string, base: string) => string[], startedIn?: string }} [o]
 *   enter: makes the project the process's own, so the config and the guards read that one; elapsed: ms since the start; budgetMs: see BUDGET_MS;
 *   readings, startedIn: see HERE; ownerChat ('antigravity' or 'codex'): the client whose chat holds the owner's words (see the header);
 *   onNote: gets the one line about a push that goes on with that chat unread or with no gates (ownerPush). Antigravity's answer to
 *   a tool call has no place for a text beside a pass, so there it goes to stderr; git's own pre-push prints it too
 */
function createHost({
  reads = projectReads,
  budgetMs = LIMITS.budgetMs,
  guards = () => loadGuards(budgetMs),
  shellContext = {},
  env = process.env,
  enter = (dir) => process.chdir(dir),
  elapsed = () => performance.now(),
  record = (row) => require('../../guardLog.js').recordHook(row),
  readings = HERE.readings,
  startedIn = HERE.startedIn,
  ownerChat = CLIENT,
  onNote = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  /** The line for onNote about the call that is judged now, or ''. */
  let goesLine = '';
  const from = { readings, startedIn };
  /**
   * The agent type of a call in this project, or null for the user's own session: a subagent never is that one, nor is a run
   * Ravenseat started itself, which its environment marks (a reviewer works in the main checkout, as the user's session does).
   * The root goes first: the Codex host marks its own started runs with one (../codex/policyCodex.js rawOf).
   */
  const typeOf = ({ conversationId, rootConversationId }, dirs) =>
    runOf(conversationId, dirs, reads, env) ??
    (rootConversationId ? 'helper' : require('../../ownerWait.js').isHelperRun(env) ? 'reviewer' : env.RAVENSEAT_TASK_ID ? 'helper' : null);

  /** Are all these folders, links resolved too, in the repository of the call's project (a worktree of it counts)? */
  const inProject = ({ cwd, workspacePaths }, dirs) => {
    const [project] = projectsOf({ cwd, workspacePaths }, env, from);
    return Boolean(project) && dirs.flatMap(formsOf).every((dir) => {
      const tree = PR.gitTree(dir);
      return tree !== null && PR.samePath(tree.main, project);
    });
  };

  /**
   * A push of the user's own session (SELF-REST-1). One plain push, where the chat is read, gets the push guard's answer for
   * Claude Code's main session: the owner's word or yes, the secret scan, the tag rules. It uses the yes up, so it is asked
   * once a call (opened), for the folder the push runs in (runsIn); the approval event after it asks lib/pushBatch.js saidPush.
   * An ask is a deny here, as every other.
   * CDX-HOOK-UNREAD-1: a chat that cannot be read (hostPush.cjs chatRead) holds no word, and git's own pre-push has the
   * rule for it (hostPush.cjs unreadSays): with push.mode owner a push to the configured remote goes on with one line (onNote)
   * when the word is all it lacks (`free`). The secret scan, the private files, the branch rules and a red check hold it as before. In the other modes
   * only what the mode lets through goes.
   */
  const ownerPush = (decideShell, input, command, cwd, { logSecretRead, opened, runsIn, pushVerdict }) => {
    const PB = require('../../pushBatch.js');
    const HP = require('../../hostPush.cjs');
    const line = command.trim();
    const alone = PB.pushAlone(PB.pushReadingOf(line)?.push ?? line);
    const cfg = shellContext.k ?? reads.config();
    const asks = require('../../approvalAsk.js').setupOf(cfg).ask;
    // A text typed into a running program: which program reads it, and in which folder, is not known.
    if (!alone || typedTexts(input.tool)) return asks ? PUSH_ASK_DENY : PUSH_CHAT_DENY;
    if (!runsIn.has(cwd)) return PASS; // judged in the folder it runs in, which is one of the others
    const key = `${cwd}\0${line}`;
    if (opened.has(key)) return opened.get(key);
    const git = shellContext.git ? (args) => shellContext.git(cwd, args) : require('../../queueGit.js').makeGit(cwd);
    const unread = !HP.chatRead(ownerChat, input.chat);
    const free = unread && !cfg.configError && PB.wordNeeded(cfg) && HP.wordCounts(cfg) && alone.remote === (cfg.remote || 'origin');
    // Only a push that lacks the owner's word is told how to get it; a secret or a private file in it is not theirs to wave on.
    const wayOn = (why, rule) => {
      if (rule === 'push-branch') {
        const byWord = !unread &&PB.ownerAskOn(cfg) && HP.wordCounts(cfg);
        return `${require('../../noDialog.js').heldStep(why)} ${byWord ? PUSH_BRANCH_WORD : PUSH_BRANCH}`; // without the dialog's "Say yes"
      }
      return !free && ['push-questions', 'push-tag'].includes(rule) ? `${why} ${asks ? PUSH_ASK : PUSH_CHAT}` : why;
    };
    const held = (why, rule = 'push-questions') => ({ kind: 'deny', rule, guard: 'push', reason: wayOn(why, rule) });
    let note = '';
    /** The push guard without its question about the word: a red check of the base holds the push, a missing pre-push run is said. */
    const withoutWord = () => {
      const verdict = (at, k, info, ...rest) => {
        if (info.otherSource) return (shellContext.questions?.pushVerdict ?? pushVerdict)(at, k, info, ...rest);
        const sha = git(['rev-parse', '-q', '--verify', `refs/heads/${k.baseBranch}`])?.trim();
        if (!sha) return `git could not read ${k.baseBranch}, so its checks are not known.`;
        const checks = HP.baseChecks({ cfg: k, folder: reads.dataFolder(), sha, git });
        note = checks.note;
        return checks.red && `${checks.red}.`;
      };
      // A batch/ branch of the CI proof needs only the word too: as an allowed branch it keeps the scan and the private files.
      const to = alone.dst.replace(/^refs\/heads\//, '');
      const allowed = Array.isArray(cfg.push?.allowBranches) ? cfg.push.allowBranches : [];
      const k = to.startsWith('batch/') && PB.ciProofOn(cfg) ? { ...cfg, push: { ...cfg.push, allowBranches: [...allowed, to] } } : cfg;
      return { k, questions: { ...shellContext.questions, ownerPushQuestion: () => null, pushVerdict: verdict } };
    };
    let answer = PASS;
    let noGates = false; // the owner's word covers the push, so missing gates are said and hold nothing (hook-push-guard.mjs decideShell)
    if (free || input.useYes) {
      const p = { ...payloadOf(input, { agentType: null }, { name: 'Bash', input: { command: line } }, cwd), transcript: input.transcript };
      // With approvals.ask on no yes in the chat counts (lib/pushBatch.js chatSaysPush), so the missing gates hold the push there.
      const sayNoGates = asks ? {} : { noGates: () => (noGates = true) };
      const r = decideShell(p, { ...shellContext, k: cfg, logSecretRead, ...sayNoGates, ...(free ? withoutWord() : {}) });
      // A lone tag whose commit is on the remote base: that question is about the word and nothing else.
      const onlyWord = free && r.decision === 'ask' && r.rule === 'push-tag';
      if (!onlyWord && answerOf(r, 'push').kind !== 'pass') answer = held([r.reason, r.push?.way].filter(Boolean).join(' '), r.rule);
      else if (free) goesLine = HP.uncheckedLine(note, ownerChat);
    }
    // Codex asks saidPush in its approval event, which Antigravity has none of; with approvals.ask on it is asked here (PL-FINDING-513).
    if (!free && answer === PASS && (unread || !input.useYes || require('../../approvalAsk.js').setupOf(cfg).ask)) {
      const yes = PB.saidPush({ cfg, transcript: input.transcript, folder: reads.dataFolder(), command: line, git, layer: 'approval' });
      if (!yes.ok) answer = held(`push-guard: ${yes.why}.`);
      else if (yes.commit() === false) answer = held('push-guard: the use of the owner\'s answer could not be recorded.');
    }
    if (noGates && answer === PASS) goesLine = NO_GATES; // said when the whole call has passed (decide)
    opened.set(key, answer);
    return answer;
  };

  /**
   * One reading of the orchestrator's shell line: the main session's rules, then what holds for every session here (see the
   * header). opened: per line (withoutEscapes), did the owner say yes to it? Asked once a call, since asking uses the yes up.
   */
  const ownerLine = (decideShell, input, command, cwd, { logSecretRead, opened, runsIn, pushVerdict }) => {
    if (changesSetup(command)) return SETUP_DENY;
    if (canPush(command)) return ownerPush(decideShell, input, command, cwd, { logSecretRead, opened, runsIn, pushVerdict });
    const tool = { name: 'Bash', input: { command } };
    const cfg = shellContext.k ?? reads.config();
    const k = asking(cfg);
    const ask = (settings, agentType, guardedTypes) =>
      decideShell(payloadOf(input, { agentType }, tool, cwd), { ...shellContext, k: settings, guardedTypes: () => new Set(guardedTypes), logSecretRead });
    const asUser = { ...k, agentGuard: { enabled: false, except: [] } };
    // A broken config: the guard's answer to a deploy or a migration, after which it reads no other rule. So the rules
    // are asked again with the defaults (asUser has no configError).
    const broken = cfg.configError ? [Object.defineProperty({ ...asUser }, 'configError', { value: cfg.configError })] : [];
    for (const settings of [...broken, asUser]) {
      const r = ask(settings, AS_USER, []);
      const main = answerOf(r, 'push');
      // The push guard reads a line it cannot follow more narrowly in the main session (lib/pushGuard.js mainOnly): `.on.push` in
      // a loop is no push there. AS_USER is not that session to it, so that session's own answer to this rule counts.
      if (r?.rule === 'unread-push' && answerOf(ask(settings, null, []), 'push').kind === 'pass') continue;
      if (main.kind === 'pass') continue;
      // owner-flag-line: a merge past a found secret is refused, not asked, and the owner's yes opens that too (saidYes below).
      if (!input.transcript || (main.kind !== 'force_ask' && main.rule !== 'owner-flag-line')) return main;
      // A held step alone on its line: the owner's yes to it opens it. Beside another command, that one could be what is held.
      if (!SC.commandList(command).readings.every((commands) => commands.length === 1)) return main;
      const line = withoutEscapes(command);
      const said = { transcript: input.transcript, folder: reads.dataFolder(), config: cfg, use: input.useYes };
      if (!opened.has(line)) opened.set(line, require('../../approval/hostOwner.js').saidYes(line, said));
      if (!opened.get(line)) return main;
    }
    if (stateWrite(command)) return STATE_DENY;
    // queueRules off: its gate runs are its own, and stateWrite has judged the state files.
    const r = ask({ ...k, agentGuard: { enabled: true, except: [], queueRules: false } }, AS_AGENT, [AS_AGENT]);
    return FILE_RULES.has(r?.rule) ? answerOf(r, 'push') : PASS;
  };

  /**
   * One reading of a queue agent's shell line: the guard's answer, a push that one does not know (git lfs push), and the rule
   * for the queue's state files, so a subagent never may more than the orchestrator.
   */
  const agentLine = (decideShell, input, context, command, cwd) => {
    const answer = answerOf(decideShell(payloadOf(input, context, { name: 'Bash', input: { command } }, cwd), shellContext), 'push');
    if (answer.kind !== 'pass') return answer;
    if (canPush(command)) return PUSH_DENY;
    if (heavyLines(command).some(changesSetup)) return SETUP_DENY;
    return heavyLines(command).some(stateWrite) ? STATE_DENY : answer;
  };

  /** The line a model call of the orchestrator is due, or PASS. */
  const remind = (input) => {
    try {
      const folders = { cwd: input.cwd, workspacePaths: input.workspacePaths };
      const projects = input.rootConversationId ? [] : projectsOf(folders, env, from);
      if (projects.length !== 1 || namedFolders(folders, from).includes(null) || elapsed() >= budgetMs / 2) return PASS;
      enter(projects[0]);
      const text = require('./takeoverReminder.js').takeoverLine({
        conversationId: input.conversationId,
        transcript: input.transcript,
        folder: reads.dataFolder(),
        isRun: () => typeOf(input, foldersOf(folders, from)) !== null,
      });
      return text ? { kind: 'context', text } : PASS;
    } catch {
      return PASS; // error-ignored: a refusal here ends the conversation; the next model call tries again
    }
  };

  // A call can name its file in an argument ./toolPaths.js does not know, so every text in the arguments is tried too.
  // The first question of a call covers all its paths and arguments, so the ones after it (again) have nothing left.
  const readFile = async ({ input, context, again = false }) => {
    if (again) return PASS;
    const { decideRead } = await guards();
    const forms = [...input.tool.paths, ...textsIn(Object.values(input.tool.input))].filter(Boolean).map(pathForms);
    if (forms.includes(null)) return UNDECODED;
    const named = new Set(forms.flat().flatMap((p) => input.cwds.flatMap((cwd) => readings(p, cwd))));
    const cfg = reads.config();
    // The defaults of a file that does not parse hold no privatePaths, so only that file itself is read, to repair it. Its
    // file: URL counts as the path it names (the last form), not also as a relative path with the text of the URL. A URL with
    // a ? or # does not: one reader drops what follows, another reads it as a part of the path (`?/../ops/plan.md`).
    if (cfg.configError) {
      if (forms.some(([text, ...inUrl]) => inUrl.length && /[?#]/.test(text))) return CONFIG_UNREAD;
      const meant = forms.flatMap((all) => input.cwds.flatMap((cwd) => readings(all.at(-1), cwd)));
      if (!meant.every((p) => PK.key(p) === PK.key(cfg.configError.file))) return CONFIG_UNREAD;
    }
    const ctx = { config: () => cfg, dataFolder: reads.dataFolder };
    let tried = 0;
    let noted = null;
    for (const p of named) {
      if (tried++ && elapsed() >= budgetMs) return LATE; // a list made long enough would else end in the bridge's kill
      const r = decideRead({ cwd: input.cwd, tool: { name: 'Read', input: { file_path: p } } }, ctx);
      const answer = answerOf(r, 'read');
      if (answer.kind !== 'pass') return answer;
      noted ??= r;
    }
    // guards.secretReads "log": the read goes on, with one row for the call.
    if (noted) record({ guard: noted.guard, rule: noted.rule, decision: noted.decision, input: payloadOf(input, context, input.tool) });
    return PASS;
  };

  const policy = createPolicy({
    lookupRun: ({ conversationId, rootConversationId, cwd, workspacePaths }) => {
      const base = { client: CLIENT, session: conversationId };
      const dirs = foldersOf({ cwd, workspacePaths }, from);
      const projects = projectsOf({ cwd, workspacePaths }, env, from);
      if (!projects.length) return { ...base, role: 'orchestrator', agentType: null, inQueue: false };
      // Before enter: no config, queue or log is read from either one. decide() answers every call with the refusal.
      if (projects.length > 1) return { ...base, role: 'helper', agentType: 'track', inQueue: true, refusal: twoProjects(projects) };
      if (namedFolders({ cwd, workspacePaths }, from).includes(null)) return { ...base, role: 'helper', agentType: 'track', inQueue: true, refusal: UNREAD_FOLDER };
      // What was checked, never a folder of the call: a link in the project can lead out of it.
      enter(projects[0]);
      const type = typeOf({ conversationId, rootConversationId }, dirs);
      const role = type ? roleOf(type) : 'orchestrator';
      // By default the guards leave a type they do not know unguarded (lib/agentGuard.js), so a helper is a track there.
      return { ...base, role, agentType: role === 'helper' ? 'track' : type, inQueue: true };
    },

    assessWrite: async ({ input, context, filePath }) => {
      if (require('./session.js').inRecords(filePath)) return RECORD_DENY; // payloadOf gives the guards no transcript, so their own rule never sees it
      const { decideWrite } = await guards();
      let asked = null;
      const { config, configFile, dataFolder } = reads;
      const p = payloadOf(input, context, { name: input.tool.name === 'edit_file' ? 'Edit' : 'Write', input: { file_path: filePath } });
      const ctx = { config, configFile, dataFolder, mainAsk: (i) => (asked = mainControlAsk(i, reads)) !== null };
      const own = answerOf(decideWrite(p, ctx), 'write');
      const answer = asked ? answerOf(asked, 'write') : own;
      if (context.agentType || answer.kind !== 'pass') return answer;
      // The queue's state files are no agent's to write, and the main session's rules leave them to its own prompts.
      const asAgent = { ...ctx, config: () => ({ ...config(), agentGuard: { enabled: true, except: [] } }), guardedTypes: () => new Set([AS_AGENT]) };
      return answerOf(decideWrite({ ...p, agent: { ...p.agent, id: input.conversationId, type: AS_AGENT } }, asAgent), 'write');
    },

    assessShell: async (input, context, written) => {
      const { decideShell, pushVerdict } = await guards();
      // Bash's `>|` writes the file as `>` does, and the guards read it as a pipe; after an escape it is a pipe.
      const command = written.replace(/(?<![\\^`])>\|/g, '>');
      let worst = PASS;
      let noted = null; // guards.secretReads "log" in the orchestrator's line: one row, when the line goes on
      const own = context.agentType ? [command] : heavyLines(command);
      const lines = new Set(own.flatMap((line) => [line, withoutEscapes(line)]));
      const dirs = shellDirs(input, readings);
      // The line runs in the folder the call names (Antigravity's Cwd, Codex's workdir), when it names one; the other rules still
      // read it from every folder it can name.
      const named = dirs.slice(input.cwds.length);
      const runsIn = new Set(named.length ? named : dirs); // never empty: a push no folder judges would pass
      if (named.length && !context.agentType && !inProject(input, named) && [...lines].some(canPush)) return PUSH_ELSEWHERE_DENY;
      const asOwner = { opened: new Map(), runsIn, pushVerdict, logSecretRead: (_p, _k, rule) => (noted = rule) };
      for (const cwd of new Set(dirs)) {
        let answer = PASS;
        for (const line of lines) {
          const next = context.agentType ? agentLine(decideShell, input, context, line, cwd) : ownerLine(decideShell, input, line, cwd, asOwner);
          if (next.kind === 'deny') return next;
          if (next.kind !== 'pass') answer = next;
        }
        if (SR.shellReadsBoardKey(command, { folder: reads.dataFolder(), cwd, shell: 'powershell' })) return KEY_DENY;
        if (answer.kind !== 'pass') worst = answer;
        if (elapsed() >= budgetMs) break; // decide() makes it a deny
      }
      if (noted && worst.kind === 'pass') record({ guard: 'secrets', rule: noted, decision: 'log', input: payloadOf(input, context, input.tool) });
      return worst;
    },

    assessRead: readFile,

    // A resource can be a file: URL, so it is read as a file is.
    assessOtherTool: (input, context) => (input.tool.name === 'read_resource' ? readFile({ input, context }) : PASS),
  });

  return {
    // Only a tool call is decided here. The other events skip the lookup, so an unreadable queue or log never ends the
    // conversation (the bridge's block on PreInvocation) and costs no time there.
    resolveContext: async (raw) =>
      raw?.hookEventName === 'PreToolUse'
        ? policy.resolveContext(raw)
        : { client: CLIENT, session: raw?.conversationId, role: 'orchestrator', agentType: null, inQueue: false },
    async decide(raw, context) {
      if (raw.event === 'PreInvocation') return remind(raw);
      if (!context.inQueue) return PASS;
      if (context.refusal) return { kind: 'deny', reason: context.refusal }; // no log row: it would go to one of the two
      const input = localInput(raw, from);
      const own = ownerChat === CLIENT;
      goesLine = '';
      input.chat = raw.transcript; // the file of another conversation can be read, and holds no word for this call
      // Only the chat of the conversation this call runs in; the owner's yes is used up here, before the call runs.
      if (own) Object.assign(input, { useYes: true, transcript: require('./session.js').isOwn(raw.transcript, raw.conversationId) ? raw.transcript : null });
      let answer = await policy.decide(input, context);
      const { name } = input.tool;
      const acts = WRITE_TOOLS.has(name) || name === 'run_command' || Boolean(typedTexts(input.tool)?.length);
      if (acts && answer.kind !== 'deny' && elapsed() >= budgetMs) answer = LATE;
      if (own && answer.kind === 'pass') require('../../approvalAsk.js').settleOwnerSpends('allow'); // the call runs: a yes it used stays used
      if (answer.kind === 'pass') {
        if (goesLine) onNote(goesLine);
        return answer;
      }
      require('../../approvalAsk.js').settleOwnerSpends('deny'); // the call does not run, so a yes it used is given back
      const asks = answer.kind !== 'deny';
      // policy.js's own answers carry no rule: its ask is always about an agent control file.
      const rule = answer.rule ?? (asks ? 'control-file' : 'role');
      const { held, heldStep } = require('../../noDialog.js');
      const { decision, reason } = held(asks ? 'ask' : 'deny', answer.reason, { cfg: {}, env: {}, rule }); // no dialog, see the header
      record({ guard: answer.guard ?? CLIENT, rule, decision, input: payloadOf(input, context, input.tool) });
      const way = rule === POST_RULE ? POST_CHAT : CHAT_RULES.has(rule) ? OWNER_CHAT : null;
      const byChat = way && (!own || input.transcript) && (shellContext.k ?? reads.config()).approvals?.ask !== true;
      // The shared words for a held post say that no yes in chat can open it, which holds for Claude Code.
      if (asks && byChat && rule === POST_RULE) return { kind: 'deny', reason: `Held (${rule}): ${heldStep(answer.reason)} ${way}` };
      const old = own && budgetMs < BUDGET_MS && elapsed() >= budgetMs ? ` ${OLD_HOOK}` : '';
      return { kind: 'deny', reason: `${reason}${asks ? ` ${byChat ? way : OWNER_ONLY}` : ''}${old}` };
    },
  };
}

module.exports = { ...createHost(), limits: { totalMs: LIMITS.totalMs }, createHost, limitsOf, textNaming, localInput, BUDGET_MS };

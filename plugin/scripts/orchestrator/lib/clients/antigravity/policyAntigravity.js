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
// own (a subagent). The guards see a helper as a track, the type they always guard. What is left is the user's own session,
// the orchestrator (AGY-HOST-1): the answers Claude's main session gets, and on top of them a deny for what is the owner's
// or the queue's own: a push in any push.mode, an owner value or override whatever approvals.ask says, a write of a state
// or control file, the board key, and the reads decideRead closes (assessWrite, ownerShell, assessRead).
// Outside a queue project every call passes, as Claude's hooks do nothing there. The project is found from the payload's
// cwd and workspacePaths, never from process.cwd(): Antigravity starts a hook in the folder that holds hooks.json. Under
// .claude/worktrees it is the folder above, read from the path and never from the worktree's .git, which a run can rewrite.
// A call whose folders name two queue projects is denied before anything is read from either, except in the user's own
// session with both open (projectsOf).
// Ordinary lines of the orchestrator pass (owner decision 24.12): stopped are a push, an owner value or override, and a write of
// the queue's own files, beside the closed reads above and what asks in Claude's main session (a deploy, a GitHub write).
// A line that names one of the queue's state files passes only as a plain read (stateWrite): known readers (READERS), each a
// command of its own, piped only to FILTERS, and nothing sent into the file. Every other form is a deny, also when it only reads.
// A `ravenseat setup` that installs, undoes or replaces the session's own hooks and rules is the owner's, for the orchestrator and
// its subagents, also in the Codex host made here (HOST-UNDO-1, changesSetup). It is a guard against mistakes, no wall (owner
// decision 26.12: no more rules for new shell spellings). The gap that is left:
//   - this hook reads the text of a command, so unusual shell spelling, a script file, or text a program builds can pass it
//   - the check in setup itself (approval/hostOwner.js checkSetup) looks at the program that started the command. When a sandbox
//     hides that program it cannot refuse, unless the queue has recorded Codex or Antigravity as its host
// The line `ravenseat heavy` runs is judged as a line of its own (heavyLines).
// So the shell shape rule (lib/orchShellRule.js, Claude Code's dialogs) does not hold here, guards.unreadCommand is followed as set,
// and its gate run may record evidence. A word of a ravenseat call that is only known when the line runs is a deny (hidesBy).
// While Antigravity is not the recorded host, a line of the main session that names the queue's CLI anywhere passes only as plain
// reads or as `orchestrator pulse` with `--host antigravity` (HOST-CLAIM-1, claimsOtherHost), so it never records another client,
// whatever the process list says. Its accepted limits, for no more parsing:
//   - a script file that runs the CLI, or words a program gets from a file or in pieces
//   - a program or script name hidden by a glob (`que*.mjs`), a brace list, a variable with other words before the queue command
//     (`$run --flag x fill`) or after a runner RUNS_LATER does not list, or a path with an extra part after the file name
//     (`ravenseat.mjs/.`)
//   - a subagent's line: agentLine does not ask this rule, since workers need `ravenseat gates` and `test`. The agent guard stops
//     their recording commands, but not with agentGuard off or for a type it leaves out.
// To close before Antigravity may host (HN-9): with it recorded, LEAVES_RECORD knows cd but not a program's own folder option
// (Start-Process -WorkingDirectory, pwsh -wd, npm -C or --prefix), so such a line can reach another queue's record.
// Accepted limits, for every session here: a push written in an unusual way (built from variables, or in a line that hands
// its command to another program or a script file: xargs, npx or Start-Process with a variable, git for-each-repo) can pass.
// So can a write of a state file in the body of a commit heredoc that opens in a comment COMMIT_HEREDOC does not see as one: a #
// right after a closing bracket or brace, or a PowerShell block comment.
// An ask is always a deny here, worded by lib/noDialog.js as with approvals.dialog off: that a dialog reaches a person is
// not tried in a real run, and there is no owner's chat word to read.
// PreInvocation: the line about `ravenseat takeover`, once per conversation and compaction (./takeoverReminder.js). Any
// error there is no line, since a refusal on that event ends the conversation.
// Not carried over: the prompt shape and owner-first checks (Claude Code's own dialogs and chat), the soft write warnings
// (PreToolUse takes no context here), and the owner's chat word (the transcript is Antigravity's format, so none is read).
// An error is thrown on purpose: the bridge turns it into a deny. Time: the push guard's git calls block the bridge's own
// timers, and Antigravity lets a hook that is too slow through, so the budget here is below the bridge's 8 s, and a
// write or a shell line that is not decided by then is a deny.
// Loading this file has no side effect (setup loads it to check it, packageBuild.js policyHostReady).
// Tested in antigravityHooks.test.ts, and as the real child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { createPolicy, shellDirs, localPath, localPaths } = require('./policy.js');
const { ALLOWED_ROLES } = require('./hooks.js');
const { WRITE_TOOLS, targets } = require('./toolPaths.js');
const PR = require('../../projectRoot.js');
const PK = require('../../pathKey.js');
const SC = require('../../shellCommands.js');
const SR = require('../../secretReads.js');
const CALLS = require('../../approval/calls.js');

const CLIENT = 'antigravity';
const SCRIPTS = path.resolve(__dirname, '..', '..', '..');
/** Milliseconds from the start of the process: the push guard's git calls end by then, and a later answer is a deny. */
const BUDGET_MS = 6000;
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
/** Added to a held ask: the way on it names for Claude Code (--owner-said after a yes in chat) does not open the step here. */
const OWNER_ONLY = 'In an Antigravity session a yes in chat does not open it: the owner does it from their own terminal or on the board.';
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
    'push-guard: this line names a file the queue keeps its state in (queue.json, gate-evidence.json, the owner log and the like), and only the ravenseat commands write them. ' +
    'To read one, run the read as one plain command: cat, head, tail, wc, ls, grep, rg, jq, git diff, log or show, Get-Content or Select-String, piped only to a filter ' +
    '(head, tail, wc, grep, sort, uniq, jq, Select-Object), with no variable, substitution, parenthesis, block, loop or comment on the line. ' +
    'A text that names one goes in single quotes. For a file of your own, name another path.',
});
const PUSH_DENY = Object.freeze({
  kind: 'deny',
  rule: 'agent-push',
  guard: 'push',
  reason: 'push-guard: this line pushes, or runs a git command the guard cannot read (an alias?). An Antigravity session never pushes: the owner does it from their own terminal.',
});
const BY_DENY = Object.freeze({
  kind: 'deny',
  rule: 'override-unread',
  guard: 'push',
  reason:
    'push-guard: a word of this ravenseat call is only known when it runs (a variable, a substitution, a bracket or a brace list), so it could be --by or name the owner. ' +
    'Write every word of the call as a plain word; a text with a $ in it goes in single quotes.',
});

/** Is every command of the line a call of the queue's own CLI? */
const onlyQueue = ({ commands }) => commands.length > 0 && commands.every((c) => SC.queueCall(c.t, c.i0));

/** Does the line push, or can it (a git alias, or git with the push verb behind a wrapper)? Text for the queue's CLI is no push. */
function canPush(command) {
  const line = SC.commandList(command);
  const git = line.commands.map((c) => SC.gitInvocation(c.t, c.i0)).filter(Boolean);
  const pushes = (g) => SC.isGitPush(g) || (String(g.sub).toLowerCase() === 'lfs' && g.args.find((x) => !x.startsWith('-')) === 'push');
  if (git.some((g) => pushes(g) || g.aliasFromEnv || !SC.GIT_SUBCOMMANDS.has(String(g.sub).toLowerCase()))) return true;
  return !onlyQueue(line) && SC.looksLikePush(command);
}

/** The state files gateEvidence.js tamperReason refuses to an agent by name alone, also when they are only read. */
const CLOSED_BY_NAME = /\b(?:(?:gate-evidence|prepush-evidence|owner-log|git-surface(?:-watched)?|catalog-accepted|catalog-index|claim-cache)\.json|gate-evidence\.d\b)/gi;
/** The flags of a gate run that records evidence, which only an agent is refused. A longer flag (`--in-place`) is another one. */
const GATE_FLAGS = /(^|\s)["']?--(?:evidence|cwd|in)(?=["'=\s]|$)["']?/g;
/**
 * tamperReason's answer to the text. It also refuses an agent a gate run with evidence and any mention of the files above, so
 * those are read as the queue file, which it lets be read.
 */
const agentAnswer = (text) => require('../../gateEvidence.js').tamperReason(text.replace(GATE_FLAGS, '$1').replace(CLOSED_BY_NAME, 'queue.json'));
/** Does the text write a queue state file, by the rule a queue agent has? */
const writesState = (text) => agentAnswer(text) !== null;
/**
 * Does the text name a queue state file or folder at all? The same rule, asked of the text beside a writing command, so the
 * names are the register's, and a search pattern or a commit message is no name. The owner's config is no state file, and
 * neither is a path in the data folder that only has a variable or a glob in it. `anywhere`: in a pattern or a message too
 * (tamperReason leaves no text out of a line with a `$(`).
 */
function namesState(text, anywhere = false) {
  const names = (t) => {
    const reason = agentAnswer(`${t.replace(/queue\.config\.json/gi, 'config')} ${anywhere ? '$(' : ''} ; tee`);
    return reason !== null && !reason.includes('a path part the guard cannot read');
  };
  // A name in a list in braces (`-g{queue.json,x}`) stands between other signs than a word does, so it is asked for apart too.
  return names(text) || (anywhere && /[{},]/.test(text) && names(text.replace(/[{},]/g, ' ')));
}

/** The names of the state files in the register (lib/store/families.js) that namesState knows, read once. */
let stateNames = null;
const stateFileNames = () => (stateNames ??= require('../../store/families.js').all().filter((f) => f.file).map((f) => path.basename(f.file)).filter((name) => namesState(`data/${name}`, true)));
/** The globs a search takes its files by: `-g x`, `-gx`, `-0g=x`, `--glob=x`, `--iglob x`, `--include=x`; a `!` one leaves files out. */
const SEARCH_GLOB = /\s(?:-(?!-)[^\s=]*?g=?\s*|--(?:i?glob|include)(?:=|\s+))(?!!)([^\s;|&<>()]+)/gi;
const MAX_ALTERNATIVES = 200;
/** A glob without its brace lists: every text they stand for, or null when they are too many. */
function alternatives(glob) {
  let list = [glob];
  while (list.some((g) => /\{[^{}]*\}/.test(g))) {
    list = list.flatMap((g) => {
      const m = /\{([^{}]*)\}/.exec(g);
      return m ? m[1].split(',').map((part) => g.slice(0, m.index) + part + g.slice(m.index + m[0].length)) : [g];
    });
    if (list.length > MAX_ALTERNATIVES) return null;
  }
  return list;
}
/**
 * Does a glob of a search match a state file without spelling its name (`-g '[q]ueue.json'`, `-g '{queue,x}.json'`, `-g '?????.json'`)?
 * One with only stars before the extension (`*.json`, `data/**`) is any file and does not count.
 */
function globsState(text) {
  if (!/\b(?:rg|grep)\b/i.test(text)) return false;
  return [...text.replace(/["']/g, '').matchAll(SEARCH_GLOB)].some(([, glob]) => {
    if (!/[*?[{]/.test(glob)) return false;
    const all = alternatives(glob);
    if (!all) return true;
    return all.map((g) => g.split('/').at(-1)).some((g) => {
      const isBroad = /^[*.]*$/.test(g.replace(/\.[^.]*$/, ''));
      return !isBroad && stateFileNames().some((name) => SR.globBaseToRegex(g).test(name));
    });
  });
}

/**
 * A redirect outside quotes and its target. First how bash reads a quoted text, with escapes; then PowerShell and cmd, by
 * line, so a quote in a comment does not hide the next line.
 */
const REDIRECTS = [`\\\\[\\s\\S]|"(?:[^"\\\\]|\\\\[\\s\\S])*"|'[^']*'`, `"[^"\\n]*"|'[^'\\n]*'`].map(
  (quoted) => new RegExp(`${quoted}|>>?[|&]?\\s*((?:"[^"]*"|'[^']*'|\\\\[\\s\\S]|[^\\s;&|<>()"'\\\\])+)`, 'g'),
);
/** The commands that may name a queue state file, with PowerShell's short names for them; git: only GIT_READERS. */
const READERS = new Set(
  'cat type head tail less wc ls dir stat grep egrep fgrep rg findstr jq get-content gc select-string sls get-item gi get-childitem gci test-path'.split(' '),
);
const GIT_READERS = new Set(['diff', 'log', 'show', 'status']);
/** What the output of a command that names one may go through, with the short names. */
const FILTERS = new Set(
  'head tail wc grep egrep fgrep sort uniq jq select-object select select-string sls measure-object measure convertfrom-json format-list fl format-table ft'.split(' '),
);
/** The words that make one of them write a file or run a program, also cut short where the program takes that (uniq: a second file). */
const NOT_READING = {
  git: /^--(?:o(?!nel)|ext(?!en)|textc)/, rg: /^--(?:pre(?:=|$)|hostname-bin)/, less: /^-[^-]*o|^--log|^\+/i, jq: /^-i|^--in-?p/, sort: /^-[^-]*o|^--(?:o|co)/, uniq: /^(?!-|\d+$)/,
};
/** First words that start a loop or a branch, or can give a name on the line another meaning. */
const NOT_PLAIN = new Set(
  ('for foreach while until if then elif else do done fi case esac select function alias unalias export declare typeset local readonly set setx eval source . trap hash enable doskey ' +
    'set-alias new-alias sal nal set-variable new-variable sv nv set-item si new-item ni').split(' '),
);
/**
 * What no plain line has outside its quotes (a quoted text is written §): an open quote, a substitution, a variable, a block, a
 * comment, a heredoc or here-string, a curly quote (one to PowerShell), a backslash that can be an escape, a redirect to a
 * pattern, and PowerShell's --% and its drives of names.
 */
const NOT_PLAIN_TEXT = /\$(?!null\b)|["'`(){}#\u2018-\u201f]|<<|@§|--%|\\[^\w.\\/]|>\s*[^\s;&|]*[*?[]|\b(?:alias|function|env|variable):/i;
const BASH_QUOTED = /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g;
const bashOutside = (text) => text.replace(BASH_QUOTED, (m) => (m[0] === '\\' ? m : '§'));
const psOutside = (text) => text.replace(/"[^"]*"|'[^']*'/g, '§');

/** The git subcommand, or '' after any global option but a folder and no pager: `-c` and the like can make git run a program. */
function plainGitSub(t) {
  let i = 1;
  while (['-C', '--no-pager', '-P'].includes(t[i])) i += t[i] === '-C' ? 2 : 1;
  return t[0] === 'git' ? String(t[i] ?? '').toLowerCase() : '';
}
const onlyReads = (t, word) => !t.slice(1).some((w) => NOT_READING[word]?.test(w));
/** Is this statement a known reader, by its plain name as the first word? */
const isReader = (t, word) => (READERS.has(word) || GIT_READERS.has(plainGitSub(t))) && onlyReads(t, word);
/**
 * A commit, or a call of the queue's CLI: a state file in its words is text. Not after a variable or another program, and not in
 * a --log it writes or a --cmd it runs (ravenseat bisect).
 */
function isOwnText(t) {
  if (plainGitSub(t) === 'commit') return true;
  if (!t.length || SC.firstWordIndex(t) !== 0 || !CALLS.callAt(t, 0)) return false;
  const value = (flag) => CALLS.valuesOf(t.slice(1), flag);
  return !['--log', '--out', '--output', '--fix-file'].some((flag) => value(flag).some((v) => writesState(`echo > ${v}`))) && !value('--cmd').some((v) => namesState(v, true));
}

const isTestProgram = (word) => /^(?:vitest|jest)(?:\.mjs)?$/.test(SC.commandWord(word));
/**
 * The package runners: their flags with a value of its own (and yarn's `workspace <name>`), those that have one only in some
 * versions or under some verbs (`npm exec -p` is --parseable), those that never have one, and the verbs that start a program.
 */
const NPM_PLAIN = ['--', '-y', '--yes', '--no', '-q', '--quiet', '-s', '--silent', '--if-present', '--ignore-scripts', '--offline', '--prefer-offline', '--workspaces', '-ws', '--include-workspace-root'];
const NPX = { values: ['-p', '--package', '-w', '--workspace', '--prefix'], plain: [...NPM_PLAIN, '--no-install'], verbs: [] };
const PACKAGE = ['-p', '--package'];
const PNPM = { values: ['-F', '--filter', '-C', '--dir'], either: PACKAGE, plain: ['--', '-r', '--recursive', '-w', '--workspace-root', '-s', '--silent', '--parallel', '--stream', '--no-bail'], verbs: ['exec', 'run', 'dlx'] };
/** Flags of any runner that pass as `--flag=value`. Another one can pick what runs (`--script-shell=./w.sh`, `--userconfig=x`). */
const EQUALS_FLAGS = ['--loglevel', '--reporter', '--color', '--cache'];
const RUNNERS = {
  npx: NPX,
  pnpx: { ...PNPM, verbs: [] }, // pnpm dlx, so its -w has no value
  bunx: { ...NPX, plain: [...NPX.plain, '--bun'] },
  npm: { values: ['-w', '--workspace', '-C', '--prefix', '--package'], either: ['-p'], plain: NPM_PLAIN, verbs: ['exec', 'x', 'run'] },
  pnpm: PNPM,
  yarn: { values: ['--cwd', 'workspace'], either: PACKAGE, plain: ['--', '-s', '--silent'], verbs: ['exec', 'run', 'dlx'] },
  bun: { values: ['-F', '--filter', '--cwd'], either: PACKAGE, plain: ['--', '-b', '--bun', '--silent'], verbs: ['run', 'x'] },
};
/**
 * Take the flags off the front of the words, each with its value when it is one of `values`. False at a flag that may leave its
 * value as the program, or pick the program itself: one that is on no list here (with `=`: EQUALS_FLAGS too), or one of
 * `either` before a word that is no test program.
 */
function dropFlags(t, { values, either = [], plain }) {
  const equals = [...values, ...either, ...EQUALS_FLAGS];
  for (;;) {
    const flag = t[0] ?? '';
    const valued = values.includes(flag) || either.includes(flag);
    if (!valued && !flag.startsWith('-')) return true;
    if (either.includes(flag) && !isTestProgram(t[1])) return false;
    if (!valued && plain && !plain.includes(flag) && !equals.some((name) => flag.startsWith(`${name}=`))) return false;
    t.splice(0, valued ? 2 : 1);
  }
}
/**
 * Is the program of these words vitest or jest itself, also started by node or a package runner, with cross-env? Not when it is
 * only a later word: one verb at most, as written, so a script called x (`npm run x -- vitest`) is the program.
 */
function isTestRun(words) {
  const t = [...words];
  const first = SC.commandWord(t[0]);
  let verb = '';
  if (first === 'node' || Object.hasOwn(RUNNERS, first)) t.shift();
  if (first === 'node') while (/^--max-/.test(t[0] ?? '')) t.shift();
  if (Object.hasOwn(RUNNERS, first)) {
    const runner = RUNNERS[first];
    if (!dropFlags(t, runner)) return false;
    if (runner.verbs.includes(t[0])) verb = t.shift();
    if (!dropFlags(t, { ...runner, values: runner.values.filter((v) => v !== 'workspace') })) return false;
  }
  if (t[0] === 'cross-env' && first !== 'node' && verb !== 'run') {
    const set = t.splice(0, 1 + t.slice(1).findIndex((w) => !/^\w+=/.test(w)));
    if (!onlyHarmlessEnv(set)) return false;
  }
  return isTestProgram(t[0]);
}
/**
 * The variables a line may set before a program and still be read as that program. Another one can pick what runs (PATH,
 * NODE_OPTIONS, npm_config_script_shell, GIT_EXEC_PATH), so the list is short on purpose.
 */
const HARMLESS_ENV = /^(?:CI|DEBUG|FORCE_COLOR|NO_COLOR|NODE_ENV|TZ|LANG|LC_[A-Z]+|QUEUE_\w+|GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE))=/;
const onlyHarmlessEnv = (words) => words.every((w) => !/^\w+=/.test(w) || HARMLESS_ENV.test(w));
/**
 * May namesState leave the text flags of this statement out (a git message, a ravenseat text, a test name)? It goes by any word
 * of the statement, so the program itself is asked here, after a variable or `timeout`, whose own words are still read.
 */
function hasTextFlags(words) {
  const t = SC.stripRedirects(words);
  if (!onlyHarmlessEnv(t.splice(0, SC.firstWordIndex(t)))) return false;
  if (t[0] === 'timeout') {
    t.shift();
    dropFlags(t, { values: ['-s', '--signal', '-k', '--kill-after'] }); // its other flags take no value
    if (/^\d/.test(t[0] ?? '')) t.shift();
  }
  if (!t.length) return false;
  return ['commit', 'tag', 'merge', 'stash'].includes(SC.gitInvocation(t, 0)?.sub.toLowerCase()) || isOwnText(t) || isTestRun(t);
}

const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
/**
 * Per search program, the flags that take no value and leave the pattern the first other word. A short list on purpose: any
 * other flag can give the pattern (-e, --file, /c:) or hold a file, so it makes every word count. One that takes a value goes in
 * VALUE_FLAGS.
 */
const GREP_FLAGS = /^(?:-[nilcwrRsvoEFPhH]+|--files-with-matches)$/;
const SLS_FLAGS = /^-(?:SimpleMatch|CaseSensitive|List)$/i;
const PLAIN_FLAGS = { rg: /^(?:-[nilcwsvoFPH]+|--files-with-matches)$/, findstr: /^\/[silmnrvxbe]$/i, 'select-string': SLS_FLAGS, sls: SLS_FLAGS };
/**
 * The flags that always take a value and never the pattern or a file with patterns, with the value when it is in the same word:
 * a number (all but Windows' own), and a text. git grep has no text one: it reads --exclude as --exclude-standard.
 */
const NUMBER_FLAG = /^-[mABC](\d+)?$/;
const GREP_TEXT_FLAG = /^--(?:include|exclude)(?:=(.*))?$/s;
const VALUE_FLAGS = { grep: GREP_TEXT_FLAG, egrep: GREP_TEXT_FLAG, fgrep: GREP_TEXT_FLAG, rg: /^(?:-[gt](?:=?(.+))?|--(?:glob|type)(?:=(.*))?)$/s };
/**
 * namesState for every word. It reads no name glued to a flag letter (`rg -gqueue.json`, `RG "-lgqueue.json"`), so a line with rg
 * in it, however it is written, is asked again without quotes and with such a value apart: what stands after the first g or t
 * of a short flag word, whatever flags stand before it (`-0g`, `-.g`).
 */
function mentionsState(text) {
  if (namesState(text, true) || globsState(text)) return true;
  const bare = text.replace(/["']/g, '');
  return /\brg\b/i.test(bare) && namesState(bare.replace(/(\s-(?!-)[^\s=]*?[gt])=?(?=[^\s=-])/gi, '$1 '), true);
}
/** Is the word a redirect, which the shell takes off the line? */
const isRedirect = (w) => /^(?:\d*|&|\*)[<>]/.test(w);
/** The words of a search that count,all but its pattern, or null when a flag is on no list or no pattern is found. */
function wordsBesidePattern(args, word) {
  const plain = PLAIN_FLAGS[word] ?? GREP_FLAGS;
  const windows = plain === SLS_FLAGS || word === 'findstr';
  const rest = [];
  let pattern = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    // Only grep, git grep and rg end their flags at a `--`; before the pattern it makes every word count too.
    if (w === '--' && !windows && pattern) return [...rest, ...args.slice(i)];
    const number = windows ? null : NUMBER_FLAG.exec(w);
    const text = VALUE_FLAGS[word]?.exec(w);
    if (number || text) {
      const value = number?.[1] ?? text?.[1] ?? text?.[2] ?? args[++i] ?? '';
      // A redirect or an empty word is no sure value: the real one could be the next word, and pass for the pattern.
      if (number ? !/^\d+$/.test(value) : !value || isRedirect(value)) return null;
      rest.push(value);
    } else if (plain.test(w)) rest.push(w);
    else if (/^-/.test(w) || (word === 'findstr' && w.startsWith('/'))) return null;
    else if (pattern) rest.push(w);
    else if (isRedirect(w)) return null;
    else pattern = true;
  }
  return pattern ? rest : null;
}
/**
 * Does the statement name a state file? tamperReason leaves a whole search out, its files too, so every word counts here but
 * text (hasTextFlags) and the pattern of a search by its plain name with only known flags (PLAIN_FLAGS, VALUE_FLAGS): the first
 * other word. t: its words, with the redirects.
 */
function namesFile(text, t) {
  if (hasTextFlags(t)) return namesState(text);
  let i = 0;
  while (['do', 'then', 'else', 'if', 'while'].includes(t[i])) i++;
  const word = String(t[i] ?? '').toLowerCase();
  if (plainGitSub(t.slice(i)) === 'grep') i = t.indexOf('grep', i);
  else if (!SEARCHES.has(word)) return mentionsState(text);
  const rest = wordsBesidePattern(t.slice(i + 1), word);
  return rest ? namesState(rest.join(' '), true) || globsState(text) : mentionsState(text);
}

/** The line's statements in one reading (escapes: a backslash as bash reads it): its words, and whether it names a state file. */
const statements = (text, escapes) =>
  SC.segments(text, escapes).map((seg) => {
    const words = SC.tokens(seg.text, escapes);
    const t = SC.stripRedirects(words);
    return { ...seg, t, word: String(t[0] ?? '').toLowerCase(), named: namesFile(seg.text, words) };
  });

const textOf = (list) => list.map((s) => s.text).join(' ; ');

/** Is each statement that names a state file a reader or own text, its output only to filters, and no other one a shell word? */
function plainStatements(list) {
  let filtered = false;
  return list.every(({ t, word, named, afterPipe }) => {
    if (NOT_PLAIN.has(word) || /^\w+\+?=/.test(word)) return false;
    if (named && !isReader(t, word) && !isOwnText(t)) return false;
    if (afterPipe && filtered) return FILTERS.has(word) && onlyReads(t, word);
    filtered = named;
    return true;
  });
}

/** A quoted heredoc that is a commit message, with nothing after it on its line. One in a comment starts no heredoc. */
const COMMIT_HEREDOC = /(?:^|[;&\n])(?<!(?:^|[\s;&|(])#[^\n]*)\s*git\s+commit\s[^;&|\n<]*<<-?\s*(['"])[\w-]+\1\s*(?=\n)/g;

/**
 * Does the line write a queue state file from the shell, or name one in any other way than a plain read? A redirect into one
 * always counts. A line that names one passes only when it is plain (NOT_PLAIN_TEXT, plainStatements); what is not plain is
 * refused and never read further, so add no parsing here. Bash and PowerShell must end its quotes in the same places, except
 * when only a commit message or a ravenseat text names the file (escaped --json text). A name that is only in a search pattern
 * is no use of the file. All other lines, and what is left beside a reader, are judged by writesState.
 */
function stateWrite(command) {
  if (REDIRECTS.some((re) => [...command.matchAll(re)].some((m) => m[1] && writesState(`echo > ${m[1]}`)))) return true;
  const line = SC.commandList(command);
  // In a line of only the queue's own calls the words are the CLI's, which writes its files itself.
  const rest = (text) => (!onlyQueue(line) || line.commands.some((c) => c.nested)) && writesState(text);
  if (!mentionsState(command)) return rest(command); // most lines
  const heredocs = (command.match(/<<(?!<)/g) ?? []).length;
  const text = heredocs && heredocs === (command.match(COMMIT_HEREDOC) ?? []).length ? SC.withoutHeredocBodies(command) : command;
  if (!mentionsState(text)) return rest(command);
  const [bash, ps] = [true, false].map((escapes) => statements(text, escapes));
  const outside = bashOutside(text);
  const inQuotes = (re) => (text.match(BASH_QUOTED) ?? []).some((q) => q[0] === '"' && re.test(q));
  if (inQuotes(/`|\$\(/)) return true;
  const curly = /[\u2018-\u201f]/.test(text); // PowerShell reads one as a quote
  if (![...bash, ...ps].some((s) => s.named) && !curly && !/["'#]|<</.test(outside)) {
    const searches = bash.filter((s, i) => isReader(s.t, s.word) && !bash[i + 1]?.afterPipe);
    return rest(searches.length ? textOf(bash.filter((s) => !searches.includes(s))) : command);
  }
  if (NOT_PLAIN_TEXT.test(outside) || inQuotes(/\$/)) return true;
  const mentions = bash.filter((s) => mentionsState(s.text));
  if (mentions.length && mentions.every((s) => isOwnText(s.t))) return !plainStatements(bash) || rest(command);
  if (outside !== psOutside(text) || curly || !plainStatements(bash) || !plainStatements(ps)) return true;
  return writesState(textOf(bash.filter((s) => !(s.named && isReader(s.t, s.word)))));
}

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

/**
 * Can a call of the queue's CLI in the line name the owner without the main session's rules seeing it? Then a word of it is
 * built when it runs (any word: it can be the flag itself), or the value of --by or --set-by is no plain word. A word in
 * single quotes is as written, but not in a string another shell reads (nested). Brackets and brace lists: SHELL_BUILT. No
 * owner's name is looked for here: the main session's rules do that.
 */
const hidesBy = (command) =>
  SC.commandList(command).commands.some((c) => {
    if (!CALLS.callAt(c.t, c.i0)) return false;
    const words = c.t.slice(c.i0 + 1);
    const values = ['--by', '--set-by'].flatMap((flag) => CALLS.valuesOf(words, flag));
    const built = (w) => SC.isBuiltWord(w) && (c.nested || !CALLS.singleQuotedLiteral(w, command));
    return words.some(built) || values.some((v) => !/^[\w.:@-]+$/.test(v));
  });

/** The queue's CLI named in a text (`ravenseat/` with more after it is only a folder), and as a file or program name. */
const CLI_NAMED = /ravenseat(?![\w.-]*[\\/]+[\w.])|\b(?:queue|merge-track)\.mjs/i;
const CLI_FILE = /^(?:ravenseat(?:\.\w+)?|(?:queue|merge-track)\.mjs)$/i;
/** The CLI's read commands, each with the arguments it may have: none of them records a host or starts a command that does. */
const HOST_READS = {
  ...Object.fromEntries(['show', 'info', 'status', 'takeover', 'blockers', 'help'].map((name) => [name, /^/])),
  orchestrator: /^(?:programs|--json|2>&1)$/,
  decide: /^(?:--json|--full|--today|--max|\d+|2>&1)$/,
  resolutions: /^(?:--unlogged|--json|2>&1)$/,
};
/** Programs that start the script or program in their first word that is no flag. */
const STARTS = new Set('node nodejs bun deno tsx npx pnpx bunx start-process saps start bash sh zsh pwsh powershell cmd'.split(' '));
/** Programs that start the one in a later word of theirs. Any other program (cp, git, eslint) only gets its words as text. */
const RUNS_LATER = new Set(
  [...STARTS, ...'xargs parallel watch timeout nice ionice wsl stdbuf chronic unbuffer caffeinate winpty chroot runas invoke-command icm start-job sajb find ssh cross-env dotenv nodemon ts-node corepack call gsudo flock strace busybox'.split(' ')],
);
const PACKAGE_EXEC = ['exec', 'x', 'dlx'];
/** A move to one plain folder: its words start nothing, so a folder named ravenseat there does not name the CLI. */
const MOVES = /^(?:cd|chdir|pushd|sl|set-location|push-location)$/;
const isMove = (words) => MOVES.test(String(words[0]).toLowerCase()) && (words.length === 2 || (words.length === 3 && /^\/d$/i.test(words[1]))) && /^[\p{L}\p{N} _.:~\\/-]+$/u.test(words.at(-1));
/** What can make the CLI read another record than this project's live one, or record another: a claim, a folder, a stop with more after it. */
const LEAVES_RECORD = new RegExp(
  [
    '--host', '--session', 'RAVENSEAT_HOST', 'QUEUE_(?:ROOT|FOLDER|FILE|CONFIG|SESSION)', '(?:RAVENSEAT|CLAUDE)_PROJECT_DIR', '--chdir', String.raw`\benv\b.*\s-\w*C`,
    String.raw`orchestrator\s[\s\S]*\bstop\b[\s\S]*\S`,
    // A cd to anything but a plain folder below this one.
    String.raw`(?<![\w-])(?:cd|chdir|pushd|popd|sl|(?:set|push|pop)-location)(?![\w-])(?!\s+(?![^\s;&|]*\.\.)\w[\w.\\/-]*(?=[\s;&|]|$))`,
  ].join('|'),
  'i',
);
const hostDeny = (id) => ({
  kind: 'deny',
  rule: 'host-claim',
  guard: 'host',
  reason:
    `host-guard: this line names a queue command, or hides one, while the orchestrator's host is not recorded as ${id}, so it could record another client. Run instead: ravenseat orchestrator pulse --session "<name>" --host ${id} (alone, in these words). ` +
    'Before that only plain reads pass (ravenseat show, info, status, takeover, blockers, decide). After it the queue commands pass from the project folder, with no --host, --session, QUEUE_ variable or cd to another folder.',
});

/** The line's statements in one reading (escapes: a backslash as bash reads it), each with whether it names the queue's CLI. */
const cliStatements = (text, escapes) =>
  SC.segments(text, escapes).map((seg) => {
    const words = SC.tokens(seg.text, escapes);
    const t = SC.stripRedirects(words);
    const move = isMove(words);
    // The joined words are the text without its quotes. Not with escapes: there a Windows path loses its backslashes.
    const named = !move && (CLI_NAMED.test(seg.text) || (!escapes && CLI_NAMED.test(words.join(' '))) || words.some((w) => CLI_FILE.test(w.split(/[\\/]/).pop())));
    return { ...seg, words, t, word: String(t[0] ?? '').toLowerCase(), named, move };
  });

const cliNames = (text) => [...text.matchAll(new RegExp(CLI_NAMED, 'gi'))].length;
/** Does the line name the CLI in either reading: in a statement, or anywhere in its text beside the folders it moves to? */
const namesCli = (command) =>
  [true, false].some((escapes) => {
    const list = cliStatements(command, escapes);
    return list.some((s) => s.named) || cliNames(command) > cliNames(textOf(list.filter((s) => s.move)));
  });

/** Is it `ravenseat` (or `node <path>/ravenseat.mjs`) with a read command, or `orchestrator pulse` with one `--host <id>`? */
function isPlainCall(all, id) {
  const words = all.at(-1) === '2>&1' ? all.slice(0, -1) : all; // the error stream beside the output, no word of the call
  const at = words[0] === 'ravenseat' ? 1 : words[0] === 'node' && /^ravenseat\.mjs$/i.test(String(words[1]).split(/[\\/]/).pop()) ? 2 : 0;
  if (!at) return false;
  const [name = '--help', ...args] = words.slice(at);
  if (/^(?:--help|-h|--version|-v)$/.test(name)) return !args.length;
  if (/^[a-z][a-z-]*$/.test(name) && args.length === 1 && /^(?:--help|-h)$/.test(args[0])) return true;
  if (name === 'orchestrator' && args[0] === 'pulse') {
    const flags = args.filter((_, i) => i % 2 === 1);
    const values = args.filter((_, i) => i > 0 && i % 2 === 0);
    if (flags.length !== values.length || new Set(flags).size !== flags.length || !flags.every((f) => ['--session', '--host', '--event'].includes(f))) return false;
    return values[flags.indexOf('--host')] === id && values.every((v) => /^[\p{L}\p{N}][\p{L}\p{N} _.:-]*$/u.test(v));
  }
  return Object.hasOwn(HOST_READS, name) && args.every((w) => HOST_READS[name].test(w));
}

/**
 * A Windows path to the CLI without quotes, as bash reads it: a drive and no separator left (`C:xravenseat.mjs`). It names no other
 * queue script, and PowerShell and cmd read the path as written.
 */
const LOST_SEPARATORS = /^[a-z]:[^\\/]*ravenseat\.mjs$/i;
const withScript = (s) => {
  const mend = (words) => words.map((w) => (LOST_SEPARATORS.test(w) ? 'ravenseat.mjs' : w));
  return { ...s, words: mend(s.words), t: mend(s.t) };
};

/**
 * Is every statement that names the CLI a plain call, a known reader or a commit, on a line both shells read alike? The same plain
 * line as for a state file (stateWrite): what is not plain is refused and never read further, so add no parsing here.
 */
function isPlainQueueLine(command, id) {
  const outside = bashOutside(command);
  if (NOT_PLAIN_TEXT.test(outside) || outside !== psOutside(command) || /[\u2018-\u201f]/.test(command)) return false;
  if ((command.match(BASH_QUOTED) ?? []).some((q) => q[0] === '"' && /[$`]/.test(q))) return false;
  return [true, false].every((escapes) => {
    const list = cliStatements(command, escapes).map(withScript);
    return plainStatements(list) && list.every((s) => !s.named || isReader(s.t, s.word) || plainGitSub(s.t) === 'commit' || isPlainCall(s.words, id));
  });
}

/**
 * Can the command run the CLI by a word only the shell knows: the program or script itself, or one before a queue command's name?
 * Asked only of words that can start a program: the first one, and the later ones of a program or shell word that runs them.
 */
function hidesCli({ t: words, i0 }) {
  const t = SC.stripRedirects(words.slice(i0));
  if (!t.some(SC.isBuiltWord)) return false;
  const word = SC.commandWord(t[0]);
  const first = STARTS.has(word) ? t.slice(1).find((w) => !w.startsWith('-')) : null;
  if (first && SC.isBuiltWord(first) && !/[\\/][\w.-]+$/.test(first)) return true;
  const runsLater = SC.isBuiltWord(t[0]) || RUNS_LATER.has(word) || NOT_PLAIN.has(word) || (/^(?:npm|pnpm|yarn)$/.test(word) && t.some((w) => PACKAGE_EXEC.includes(w)));
  if (!runsLater) return false;
  const names = require('../../cliHelp.js').QUEUE_COMMANDS;
  return t.some((w, i) => SC.isBuiltWord(w) && names.includes(t.slice(i + 1).flatMap((x) => x.split(/[\s,]+/)).find((x) => x && !x.startsWith('-'))));
}

/** Is this client the host of the live orchestrator the queue in `folder` has recorded, in the session the CLI goes by? */
function isRecordedHost(folder, id, session) {
  let cursor = null;
  try {
    cursor = require('../../stateFile.js').parseJson(fs.readFileSync(path.join(folder, 'orchestrator.json'), 'utf8'));
  } catch {
    return false; // error-ignored: no record, or a broken one, is not this client's, and the closed rule holds
  }
  const own = String(session ?? '').trim();
  return require('../../logic/commits.js').orchestratorStatus(cursor).active && cursor.host === id && (!own || own === cursor.session);
}

/**
 * Can the line record another host than `id` (HOST-CLAIM-1)? The hook knows which client it runs in, and the CLI may not: agy's
 * sandbox hides the programs above a command. While this client is the live recorded host the CLI keeps it, also in a command that
 * another one starts (lib/clients/index.js cursorHost), so only a line that leaves that record is asked further. Else a line that
 * names the CLI anywhere, or can hide it, passes only as plain reads and the plain pulse: the rule lists what passes, never what
 * is refused.
 */
function claimsOtherHost(command, cwd, { id, reads, env }) {
  const names = namesCli(command);
  if (!names && !/(?:^|[\s;|{(=])[&.]\s*\(/.test(command) && !SC.commandList(command).commands.some(hidesCli)) return false;
  const tree = PR.gitTree(cwd);
  const isHere = tree === null || PK.key(tree.main) === PK.key(reads.config().root);
  const leaves = LEAVES_RECORD.test(command) || LEAVES_RECORD.test(command.replace(/["'\\]/g, ''));
  if (isHere && !leaves && isRecordedHost(reads.dataFolder(), id, env.QUEUE_SESSION)) return false;
  return !names || !isPlainQueueLine(command, id);
}

/** The push guard's answer to an agent whose queue call has a `$`, a bracket or a brace outside single quotes (queueCallUnread). */
const SHELL_BUILT = /is evaluated by the shell, so the guard cannot read the call/;

const SETUP_DENY = Object.freeze({
  kind: 'deny',
  rule: 'setup-change',
  guard: 'host',
  reason:
    "setup-guard: setup --apply (also with --undo), --settings, --claude-md, --overwrite, --update and --upgrade change the hooks and rules that guard this session. An Antigravity session never runs them: the owner does it from their own terminal. A plain ravenseat setup --dry only shows the plan. Another program with such a flag passes when its name is written out, not a variable or a pattern.",
});
/** The setup command, or a script that sets up (scripts/install.mjs too), and the CLI or such a script: in a text without its quotes. */
const SETUP_NAMED = /(?<![\w-])setup(?![\w.-])|(?<![\w.-])(?:setup|install)\.mjs/i;
const CLI_OR_SCRIPT = /ravenseat|(?<![\w.-])(?:queue|setup|install)\.mjs/i;
/** The same as one whole word. */
const SETUP_WORD = /^(?:setup|(?:.*[\\/])?(?:setup|install)\.mjs)$/i;
/** A word the shell fills in, also in quotes, since another shell can read those: a variable, a pattern, a list, brackets, a splat. */
const FILLED_IN = /[$%*?[\]{}()\u2018-\u201f]|^@(?![\w.-]+\/)/;
/** Where one statement ends and the next begins, in a text without its quotes; a pipe does not end one. */
const STATEMENT_END = /[;\n]|\)\s*\{\s|\|\||(?<!>)&+(?!>)/;
/** Does the word start the program, script or queue command in a later word? */
const startsNext = (w) => NOT_PLAIN.has(w.toLowerCase()) || PACKAGE_EXEC.includes(w) || /^(?:ravenseat|queue)(?:\.mjs)?$/.test(SC.commandWord(w)) || RUNS_LATER.has(SC.commandWord(w.replace(/^.*[({,]/, '')));
/** A plain setup call that only shows its plan: nothing in it is quoted, filled in or sent anywhere. */
const DRY_CALL = /^[\w\s.:=\\/-]+?(?:\s2>&1)?\s*$/;
/** Can a part of the text run a command of its own, or end in another place than it seems to? Asked in bash's and PowerShell's reading. */
const runsAPart = (text) =>
  /[\u2018-\u201f]/.test(text) ||
  [BASH_QUOTED, /"[^"]*"|'[^']*'/g].some((quoted) => /["'#(`]/.test(text.replace(quoted, '§')) || /`|\$\(/.test(text.replace(quoted, (m) => (m[0] === "'" ? '§' : m))));
/** The line without the bodies of its commit messages, when each of its heredocs is one that `cat` or git itself reads. */
function withoutMessages(command) {
  const messages = command.match(COMMIT_HEREDOC) ?? [];
  const isMessage = (m) => !/[$`(]/.test(m.replace(/"\$\(cat\s+(?=<<)/, ''));
  return messages.length && messages.length === command.match(/<<(?!<)/g).length && messages.every(isMessage) ? SC.withoutHeredocBodies(command) : command;
}
/**
 * Does a statement hide what it runs? The word that says it is the first one, or the first after a word that starts another
 * (startsNext), past its flags. Filled in, with a setup flag in the statement (hasFlag), it can be the setup. Written out, it is
 * known, and what is filled in after it matters only when it is the setup itself. A `.` is the source command only where a command
 * starts, and a folder after find or any other program. A lone `{` and the value of xargs -I are no program.
 */
function hidesSetup(statement, hasFlag) {
  return statement.split('|').some((part) => {
    const words = part.replace(/^[\s({!]+|\d?>\s*\$null/g, ' ').trim().split(/\s+/);
    const isFolder = (i) => {
      const before = words.slice(0, i).filter((w) => !w.startsWith('-')).at(-1) ?? '{';
      return words[i] === '.' && before !== '{' && (!startsNext(before) || SC.commandWord(before) === 'find');
    };
    const from = [SC.firstWordIndex(words), ...words.flatMap((w, i) => (startsNext(w) && !isFolder(i) ? [i + 1] : []))];
    return from.some((start) => {
      const isReplaced = (i) => words[i - 1] === '-I' && SC.commandWord(words[start - 1]) === 'xargs';
      const at = words.findIndex((w, i) => i >= start && !/^(?:[-\d]|\/\w$|\w+=|\{$|[)}\]]+$)/.test(w) && !/^--(?:import|require|loader)$/.test(words[i - 1]) && !isReplaced(i));
      const word = words[at] ?? '';
      if (startsNext(word)) return false;
      return FILLED_IN.test(word) ? hasFlag : SETUP_WORD.test(word) && words.slice(at + 1).some((w) => FILLED_IN.test(w));
    });
  });
}
/**
 * Can the line change the session's own setup (HOST-UNDO-1; approval/hostOwner.js SETUP_FLAGS)? By its text, since a sandbox can
 * hide the programs above the command from the CLI's own check. On a line where no part runs a command (runsAPart), three kinds of
 * statement are left out unless the next step of their pipe is something else than FILTERS (only that step is looked at): a reader,
 * a commit or a call of another queue command by its written name, and a DRY_CALL. In the rest, a flag, setup and the CLI anywhere are a deny, and so is a statement that hides
 * what it runs (hidesSetup). What it does not see is in the header, and is accepted (owner decision 26.12): add no parsing here.
 */
function changesSetup(command) {
  const flag = new RegExp(`(?:${require('../../approval/hostOwner.js').SETUP_FLAGS.join('|')})(?![\\w-])`, 'i');
  const line = withoutMessages(command);
  const isWhole = runsAPart(line);
  return [true, false].some((escapes) => {
    const list = SC.segments(line, escapes).map((seg) => ({ ...seg, t: SC.stripRedirects(SC.tokens(seg.text, escapes)) }));
    const isLeftOut = ({ text, t }, i) => {
      const next = list[i + 1];
      if (isWhole || (next?.afterPipe && !(FILTERS.has(String(next.t[0]).toLowerCase()) && onlyReads(next.t, next.t[0])))) return false;
      const call = t.length && SC.firstWordIndex(t) === 0 ? CALLS.callAt(t, 0) : null;
      if (call?.name === 'setup') return call.args.includes('--dry') && DRY_CALL.test(text);
      const isOther = call && /^[a-z][a-z-]*$/.test(call.name) && !t.some((w) => /^--cmd(?:=|$)/.test(w));
      return isOther || isReader(t, String(t[0] ?? '').toLowerCase()) || plainGitSub(t) === 'commit';
    };
    let rest = ''; // the line as written, without the statements left out
    let from = 0;
    for (const [i, seg] of list.entries()) {
      const at = line.indexOf(seg.text, from);
      if (at < 0) continue; // the text of a statement is not as in the line: it stays
      rest += line.slice(from, isLeftOut(seg, i) ? at : at + seg.text.length);
      from = at + seg.text.length;
    }
    rest += line.slice(from);
    const bare = rest.replace(/["'^`]|\\\r?\n/g, '');
    const both = [bare, bare.replace(/\\/g, '')]; // a backslash as a separator, and as an escape
    if ([flag, SETUP_NAMED, CLI_OR_SCRIPT].every((re) => both.some((b) => re.test(b)))) return true;
    return both.some((b) => b.split(STATEMENT_END).some((statement) => hidesSetup(statement, flag.test(statement))));
  });
}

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
function loadGuards() {
  guardsLoading ??= (async () => {
    globalThis.RAVENSEAT_HOOK_LIBRARY = true;
    const before = process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
    process.env.QUEUE_PUSH_GUARD_BUDGET_MS = String(BUDGET_MS); // the push guard reads it once, while it loads
    try {
      const { decideWrite } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-write-guard.mjs')).href);
      const { decideShell } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-push-guard.mjs')).href);
      const { decideRead } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-read-guard.mjs')).href);
      return { decideWrite, decideShell, decideRead };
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
 *   enter: makes the project the process's own, so the config and the guards read that one; elapsed: ms since the start;
 *   readings, startedIn: see HERE; onlyHost (string): the one client the session may record as the orchestrator's host
 *   (claimsOtherHost). No rule by default: the Codex host (../codex/policyCodex.js) is made here too, and names none yet
 */
function createHost({
  reads = projectReads,
  guards = loadGuards,
  shellContext = {},
  env = process.env,
  enter = (dir) => process.chdir(dir),
  elapsed = () => performance.now(),
  record = (row) => require('../../guardLog.js').recordHook(row),
  readings = HERE.readings,
  startedIn = HERE.startedIn,
  onlyHost = null,
} = {}) {
  const from = { readings, startedIn };
  /** The agent type of a call in this project, or null for the user's own session: a subagent never is that one. */
  const typeOf = ({ conversationId, rootConversationId }, dirs) => runOf(conversationId, dirs, reads, env) ?? (rootConversationId ? 'helper' : null);

  /** One reading of the orchestrator's shell line: the main session's rules, then what holds for every session here (see the header). */
  const ownerLine = (decideShell, input, command, cwd, logSecretRead) => {
    // First, so a question from another rule is never what lets the claim through.
    if (changesSetup(command)) return SETUP_DENY;
    if (onlyHost && claimsOtherHost(command, cwd, { id: onlyHost, reads, env })) return hostDeny(onlyHost);
    const tool = { name: 'Bash', input: { command } };
    const cfg = shellContext.k ?? reads.config();
    const k = asking(cfg);
    const ask = (settings, agentType, guardedTypes) => decideShell(payloadOf(input, { agentType }, tool, cwd), { ...shellContext, k: settings, guardedTypes: () => new Set(guardedTypes), logSecretRead });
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
      if (main.kind !== 'pass') return main;
    }
    if (canPush(command)) return PUSH_DENY;
    if (hidesBy(command)) return BY_DENY;
    if (stateWrite(command)) return STATE_DENY;
    // queueRules off: its gate runs are its own, and stateWrite has judged the state files.
    const r = ask({ ...k, agentGuard: { enabled: true, except: [], queueRules: false } }, AS_AGENT, [AS_AGENT]);
    if (r?.rule === 'queue-command' && SHELL_BUILT.test(r.reason)) return BY_DENY;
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
      if (projects.length !== 1 || namedFolders(folders, from).includes(null) || elapsed() >= BUDGET_MS / 2) return PASS;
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
      if (tried++ && elapsed() >= BUDGET_MS) return LATE; // a list made long enough would else end in the bridge's kill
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

    assessShell: async (input, context) => {
      const { decideShell } = await guards();
      const written = input.tool.name === 'run_command' ? input.tool.input.CommandLine : input.tool.input.Input;
      // Bash's `>|` writes the file as `>` does, and the guards read it as a pipe; after an escape it is a pipe.
      const command = written.replace(/(?<![\\^`])>\|/g, '>');
      let worst = PASS;
      let noted = null; // guards.secretReads "log" in the orchestrator's line: one row, when the line goes on
      // Asked once more without cmd's and PowerShell's escapes, which can stand in any word (`--set-b^y`).
      const own = context.agentType ? [command] : heavyLines(command);
      const lines = new Set(own.flatMap((line) => [line, line.replace(/[\^`]/g, '')]));
      for (const cwd of new Set(shellDirs(input, readings))) {
        let answer = PASS;
        for (const line of lines) {
          const next = context.agentType ? agentLine(decideShell, input, context, line, cwd) : ownerLine(decideShell, input, line, cwd, (_p, _k, rule) => (noted = rule));
          if (next.kind === 'deny') return next;
          if (next.kind !== 'pass') answer = next;
        }
        if (SR.shellReadsBoardKey(command, { folder: reads.dataFolder(), cwd, shell: 'powershell' })) return KEY_DENY;
        if (answer.kind !== 'pass') worst = answer;
        if (elapsed() >= BUDGET_MS) break; // decide() makes it a deny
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
      let answer = await policy.decide(input, context);
      const { name, input: args } = input.tool;
      const acts = WRITE_TOOLS.has(name) || name === 'run_command' || (name === 'manage_task' && args.Action === 'send_input');
      if (acts && answer.kind !== 'deny' && elapsed() >= BUDGET_MS) answer = LATE;
      if (answer.kind === 'pass') return answer;
      const asks = answer.kind !== 'deny';
      // policy.js's own answers carry no rule: its ask is always about an agent control file.
      const rule = answer.rule ?? (asks ? 'control-file' : 'role');
      const { decision, reason } = require('../../noDialog.js').held(asks ? 'ask' : 'deny', answer.reason, { cfg: {}, env: {}, rule }); // no dialog, see the header
      record({ guard: answer.guard ?? CLIENT, rule, decision, input: payloadOf(input, context, input.tool) });
      return { kind: 'deny', reason: asks ? `${reason} ${OWNER_ONLY}` : reason };
    },
  };
}

module.exports = { ...createHost({ onlyHost: CLIENT }), createHost, textNaming, localInput, BUDGET_MS };

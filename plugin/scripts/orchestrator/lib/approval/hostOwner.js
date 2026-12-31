// =============================================================
// approval/hostOwner.js: an owner call from a Codex or Antigravity session needs the owner's yes, in one place (HOST-OWNER-1).
//
// Why: a command takes --by owner as typed, so an agent could write the owner's yes itself. Claude Code's hooks compare such a
// call with the owner's chat. This file does the same with the chat of a Codex session (SELF-ACCESS-1) and of an Antigravity
// conversation, in the desktop app and the terminal (AGY-OWNER-APP-1): saidInChat, with the reader of each client (CHATS).
//
//   ownerCallOf(call)       what in the call is the owner's to say, as words for the refusal, or null (calls.js knows the forms)
//   whyRefused(list, o)     why the programs above the command do not let it through, or null
//   saidYes(line, o)        did the owner say yes to this line in the chat? The hooks of both clients ask it too, and use the yes up there
//   check(call, o)          all three: the refusal text or null. The process list is read only for an owner call
//   postRefusal(list, c)    after check, for cli/ghWrite.mjs: may a GitHub post under these clients go out now (CLIENT-GH-POST-1)?
//   startRefusal(o)         the same for the board's own start
//
// The rule: another client anywhere above the command refuses it. While another client is the recorded host, only the owner's
// own terminal (a terminal or the desktop above, and no client) and the running board pass, so a Claude Code builder that
// host's runner started is refused too. With Claude Code as the host and no other client above, nothing changes.
//
// The board runs queue.mjs as its child, so a call is the board's when the chain above it passes the process noted in
// board-port.json, that process runs queue-board.mjs, and no client stands between. RAVENSEAT_SURFACE=board proves nothing.
//
// Limits: a layer, not a wall. An agent with an open shell can still get round a local check: it can edit the recorded host
// or board-port.json, write queue.json itself, or start a command detached while Claude Code is the recorded host. With
// QUEUE_FOLDER set to another folder the recorded host reads as Claude Code, so an unclear chain passes. An agent that can
// read the board key (board.key in the data folder) can post to the running board as a click. The limits of hostProcess.js
// apply too. An owner call takes about 0.8 seconds longer on Windows (the process query).
// The yes in a chat has the limits of clients/codex/session.js and clients/antigravity/session.js. That it is used once is kept by
// the hook, so with the client's hooks off it opens the same step again until it is 30 minutes old. A --reading that names what was
// asked is believed, also when the owner's words were a no in a language the check does not read, as in Claude Code.
//
// After "orchestrator stop" no host is recorded. An unclear chain is then refused while the marker in the git folder says that
// another client was the last host (clients/index.js otherHostMarker, with its limit); without it nothing changes.
//
// A `setup` that installs, undoes or replaces what guards a session (SETUP_FLAGS) is the owner's too. The hooks of both clients
// refuse a written-out one as well (policyAntigravity.js changesSetup), since a sandbox can hide the programs above the command.
//
// Every owner call reads the process list itself, also the child a `decide` or `apply` starts: an answer handed over by the
// parent (a variable, a file, a pipe) is one any caller could write. The child's own words are not in the chat, so it passes when
// the program right above it is that owner call of this install (stepOf), which was let through before it started anything.
//
// Routine work, so it passes: a plain `add --approved`, `resume --answer`, `secrets unignore`, every other `private add` and
// `checks turn-on`. JSON that names the owner as the one who did it makes any command an owner call.
//
// A paired chat's answer runs as the owner from a detached reader, so while another client is the recorded host it is refused
// too: queue.mjs then exits with pluginInbox.js EXIT_REFUSED, so the message is settled once and not tried again.
//
// Used by: queue.mjs (every queue command, also from the board), cli/ghWrite.mjs, merge-track.mjs, setup.mjs, queue-board.mjs, and
// scripts/install.mjs in the Ravenseat repo.
// Tested in: tests/orchestrator/lib/__tests__/hostOwner.test.ts and hostOwner.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const HP = require('../hostProcess.js');
const { callAt, overrideOf, pluginPowerOf } = require('./calls.js');

/** The process start time and the note's time may differ by this much and still be the same board. */
const NOTE_SLACK_MS = 5_000;
/**
 * `node [path]queue-board.mjs`: no flag and no other script before it. A quoted path (Windows) may hold anything but a quote.
 * ps prints no quotes, so there a path with " -" in it reads as a flag and is not the board.
 */
const BOARD_LINE = new RegExp(
  String.raw`^(?:"(?:[^"]*[\\/])?(?:node|nodejs|bun)(?:\.exe)?"|(?:(?:(?!\s-)[^"])*[\\/])?(?:node|nodejs|bun)(?:\.exe)?)\s+` +
    String.raw`(?!"?-)(?:"(?:[^"]*[\\/])?queue-board\.mjs"|(?:(?:(?!\s-|\.[cm]?js\s)[^"])*[\\/])?queue-board\.mjs)(?=\s|$)`,
  'i',
);

/**
 * Does `settings set <key> <value>` weaken a guard? The row's own rule with the values cli/settings.mjs guardWeakening uses.
 * Every other command that writes a setting stops a weakening without --i-understand, which overrideOf knows. A value the
 * command refuses itself is no weakening; a queue.json that cannot be read counts as one.
 */
function weakensGuard(args, { config = {}, queue = () => ({}) }) {
  const [sub, key, raw] = args;
  if (sub !== 'set' || key == null || raw == null) return false;
  const SV = require('../settingsView.js');
  const row = require('../settingsRegistry.js').rowFor(key);
  if (!row?.weakens) return false;
  let q = {};
  try {
    q = row.store === 'queue' ? (queue() ?? {}) : {};
  } catch {
    return true; // error-ignored: the value now is not known, so the owner decides
  }
  const parsed = SV.parseValue(row, SV.choiceAlias(row, raw), { limits: q.limits });
  if ('error' in parsed) return false;
  const standard = SV.standardOf(row, { config, mode: config.mode === 'lite' ? 'lite' : 'full' });
  return SV.needsConfirm(row, parsed.value, { now: SV.valueOf(row, { config, queue: q }), standard });
}

/**
 * Does `checks turn-on <key>` share the queue files? Asked of the card, not of its name: a project's own card can have that
 * setting too. The same catalog as cli/checks.mjs reads; one that cannot be read counts as sharing.
 */
function sharesQueue(key, root) {
  try {
    const own = path.join(require('../projectRoot.js').configHome(root ?? require('../projectRoot.js').roots().main).docsDir, 'checks');
    const { templates } = require('../checksCatalog.js').loadCatalog({ builtin: path.join(__dirname, '..', '..', 'checks-catalog'), own });
    return templates.some((card) => card.key === key && card.setting === 'share.queueData');
  } catch {
    return true; // error-ignored: not known what the card turns on, so the owner decides
  }
}

/**
 * Does `private add` let agents read a path they may not read now? Without --no-read it replaces that path's entry
 * (privatePaths.js addEntry). A list that cannot be read counts as one that has it.
 */
function liftsNoRead(args, config) {
  if (args.includes('--no-read')) return false;
  if (config.configError || (config.privatePaths != null && !Array.isArray(config.privatePaths))) return true;
  const PP = require('../privatePaths.js');
  // The first word that is no flag, as cli/private.mjs reads it.
  const target = PP.projectPath(args.slice(1).find((x) => !x.startsWith('--')));
  return target != null && PP.entries(config).some((e) => !e.read && e.path === target);
}

/**
 * The flags of `ravenseat setup` that install, undo or replace what guards a session: the hooks, the rules and the project's
 * copies of them. The others pass: a plain setup adds missing files, and it and --record bring a copy nobody edited up to the
 * plugin's own text (setup.mjs refreshCopy; --record also notes the version and refreshes the queue's status line). --undo
 * without --apply is a preview.
 */
const SETUP_FLAGS = Object.freeze(['--apply', '--settings', '--claude-md', '--overwrite', '--update', '--upgrade']);
/** The SETUP_FLAGS of a setup call that writes, with --undo beside its --apply; none with --dry, which writes nothing. */
function setupChanges(args) {
  const found = args.includes('--dry') ? [] : SETUP_FLAGS.filter((flag) => args.includes(flag));
  return found.includes('--apply') && args.includes('--undo') ? ['--undo', ...found] : found;
}

/** The owner named in the JSON of a call (pluginActions.js ownerInJson), as words for the refusal, or null. */
function namesOwner(name, args) {
  let field = '--file';
  try {
    field = require('../pluginActions.js').ownerInJson([name, ...args], process.cwd(), { strict: true });
  } catch {
    // error-ignored: JSON that cannot be looked through counts as one that names the owner
  }
  if (!field) return null;
  return field === '--file' ? `${name} with a --file that cannot be checked first` : `${name} with JSON that names the owner in "${/^\w{1,40}$/.test(field) ? field : 'by'}"`;
}

/**
 * Does `plugins enable` ask in the terminal about a power that is the owner's to give (as the same power in --may would be)? Not
 * when an option is its answer already. One that cannot be looked up counts as one that asks.
 */
function asksForPower([, plugin = '', ...rest], config) {
  if (!plugin || rest.some((x) => ['--may', '--decides', '--help', '-h'].includes(x))) return false;
  try {
    const asked = require('../pluginFetch.js').askedAtEnable(plugin, config, config.root);
    return pluginPowerOf(['plugins', 'enable', plugin, '--may', asked.join(',')]) !== null;
  } catch {
    return true; // error-ignored: fail closed
  }
}

/**
 * What in one call is the owner's to say, as words for the refusal (never a value's free text), or null.
 * @param {{ name?: string, args?: string[], config?: object, queue?: () => object,
 *   interactive?: boolean }} call name: the command word; args: the words after it, without --owner-said; config: the
 *   project's settings in force; interactive: the command can ask in a terminal
 */
function ownerCallOf({ name = '', args = [], config = {}, queue, interactive = false }) {
  const o = overrideOf({ name, args });
  if (o) return [name, ...o.flags].join(' ');
  const setup = name === 'setup' ? setupChanges(args) : [];
  if (setup.length) return [name, ...setup].join(' ');
  // Always recorded as the owner's, with no --by (pluginActions.js). `secrets clean --dry-run` only lists.
  const { OWNER_HARM } = require('../pluginActions.js');
  if (Object.hasOwn(OWNER_HARM, name) && OWNER_HARM[name].includes(args[0]) && !(name === 'secrets' && args.includes('--dry-run'))) return `${name} ${args[0]}`;
  // One form each of a command that is routine otherwise.
  if (name === 'secrets' && args[0] === 'ignore') return 'secrets ignore';
  if (name === 'checks' && args[0] === 'turn-on' && sharesQueue(args[1], config.root)) return 'checks turn-on for the card that shares the queue files';
  if (name === 'private' && args[0] === 'add' && liftsNoRead(args, config)) return 'private add without --no-read, for a path agents may not read now';
  // As the push guard reads them (hook-push-guard.mjs pluginMay): `plugins update --yes` keeps the powers a plugin has.
  const held = (plugin) => require('../pluginFetch.js').powersNow(config, plugin, config.root);
  const power = pluginPowerOf([name, ...args], { held });
  if (power) return `${name} ${power.sub} with ${power.powers.join(', ') || 'a power that cannot be read'}`;
  // Without --yes, add and update ask for the powers in the terminal, which an agent can also have.
  if (interactive && ['plugins', 'hooks'].includes(name) && ['add', 'update'].includes(args[0]) && !args.includes('--yes')) return `${name} ${args[0]}, which asks for the plugin's powers`;
  if (interactive && ['plugins', 'hooks'].includes(name) && args[0] === 'enable' && asksForPower(args, config)) return `${name} enable, which asks for the plugin's powers`;
  if (name === 'settings' && weakensGuard(args, { config, queue })) return `settings set ${args[1]}, which weakens a guard`;
  return namesOwner(name, args);
}

/** The running board as it noted itself ({ pid, started }), or null when none runs. */
function boardNow(folder) {
  let note = null;
  const { portNow } = require('../projectsGlance.js');
  const { holderAlive } = require('../pidIdentity.js');
  const port = portNow(folder, { alive: (d) => holderAlive((note = d)) });
  return port == null ? null : { pid: Number(note.pid), started: note.started };
}

/** Does the chain above `pid` pass the running board, with no client nearer than it? */
function passesBoard(list, board, pid) {
  if (!board) return false;
  // programLines leaves out what stands above a reused process number; chainAbove has the command lines.
  const real = new Set((HP.programLines(list, { pid }) ?? []).map((l) => Number(l.split(' ')[0])));
  const chain = HP.chainAbove(list, pid).filter((p) => real.has(Number(p.pid)));
  const at = chain.findIndex((p) => Number(p.pid) === board.pid);
  if (at < 0 || !BOARD_LINE.test(String(chain[at].cmd ?? ''))) return false;
  const noted = Date.parse(board.started);
  if (chain[at].started != null && !(Number.isFinite(noted) && Number(chain[at].started) <= noted + NOTE_SLACK_MS)) return false;
  return !chain.slice(0, at).some((p) => HP.clientOfProcess(p));
}

/**
 * Why the programs above the command refuse an owner call, or null.
 * @param {object[]|null} list hostProcess.js readProcesses()
 * @param {{ host: string, claim: string, board?: () => ({ pid: number, started: string }|null), pid?: number }} o host: the
 *   recorded host; claim: the default client, the one whose hooks check the owner's word; board: boardNow, asked last;
 *   last: with no recorded host, clients/index.js otherHostMarker; asked only for an unclear chain
 */
function whyRefused(list, { host, claim, board = () => null, last = () => null, pid = process.ppid }) {
  const above = HP.programsAbove(list, { pid });
  const other = above.clients.find((x) => x !== claim);
  if (other) return `this command runs under "${other}"`;
  if (above.complete && (host === claim || !above.clients.length)) return null;
  const before = host === claim ? last() : null;
  if (host === claim && !before) return null;
  if (Array.isArray(list) && passesBoard(list, board(), pid)) return null;
  if (before) return `${before.why}, and the programs above this command do not show who started it`;
  return `the recorded host is "${host}" and the programs above this command are neither your own terminal nor the running board`;
}

/**
 * whyRefused with this machine's process list, the recorded or last host and the running board; each can be passed in (tests).
 * folder, cwd: the data folder and the checkout of another project than the one this command stands in.
 */
function whyNow({ folder, cwd, list = HP.readProcesses, host = null, last = null, board = null, pid } = {}) {
  const CL = require('../clients/index.js');
  const dir = () => folder ?? require('../queueConfig.js').dataFolder();
  const lastNow = () => (host || CL.recordedHost(folder) ? null : CL.otherHostMarker({ folder, cwd }));
  return whyRefused(list(), { host: host ?? CL.currentHost({ folder }), claim: CL.clientIds()[0], last: last ?? lastNow, board: board ?? (() => boardNow(dir())), pid });
}

/**
 * Did the owner say yes to this line in the chat `transcript`? Claude Code's own check (approval/findings.js overrideFinding),
 * but a call it lets run with a note, since no owner line names it, has no yes here: a check that looks up a yes (ownerSpend)
 * has found a line that names the call. Another plugin's power has no such step, so there the yes is what ends the question.
 * @param {string} command one shell line
 * @param {{ transcript: string, folder: string, config?: object, use?: boolean, tool?: string }} o use: uses the yes up, as the
 *   hook does before the call runs; the command itself only looks. tool: 'Bash' or 'PowerShell', whose quotes the line has;
 *   left out by the Codex hook, which does not know the shell, so an owner flag that either of them sees counts.
 *   post: this is the GitHub post itself, about to go out (postRefusal), which ends its yes
 */
function saidYes(command, { transcript, folder, config = {}, use = false, tool, post = false }) {
  const AA = require('../approvalAsk.js');
  if (AA.setupOf(config).ask) return false; // approvals.ask on: a yes in the chat does not count, and there is no dialog here
  const chat =AA.ownerAnswerOptions(transcript, () => folder);
  let named = false;
  const spend = (real) => (...args) => {
    named = true;
    return use ? real(...args) : true;
  };
  const ownerSpend = Object.assign(spend(chat.ownerSpend), { all: spend(chat.ownerSpend.all) });
  const rules = {
    ask: false,
    queueWork: true,
    deliver: config.merge?.deliver ?? null, // not known: as pull-request, where a merge past a found secret needs the owner's line
    ownerLineMode: 'strict',
    ownerAssent: config.approvals?.assent ?? 'loose',
    protectedGrantDialog: config.approvals?.protectedGrantDialog,
    protectedPaths: Array.isArray(config.protectedPaths) ? config.protectedPaths : [],
    pluginMay: (name) => require('../pluginFetch.js').powersNow(config, name, config.root),
    // The task branch's commit, as hook-push-guard.mjs reads it: a short yes after a merge guard stop counts for that commit only.
    tipOf: (id) => require('../queueGit.js').makeGit(config.root ?? process.cwd())(['rev-parse', '-q', '--verify', '--short=7', `refs/heads/${config.branchPrefix || 'queue/'}${id}`]),
  };
  const found = AA.overrideFinding(command, { ...rules, tool, ...chat, ownerSpend, ...(use ? {} : { ownerRecord: () => false, onChatApply: null }) });
  AA.takeOwnerLineNotes(); // they are Claude Code's words about a call that ran with no yes
  if (found?.rule === 'outbound-github') return saidPost(command, chat, { folder, use, post });
  if ((found && found.decision !== 'allow') || !readingFits(chat.ownerLine(), command)) return false;
  return named || AA.overrideFinding(command, { ...rules, tool })?.rule === 'plugin-power' || yesToAll(chat.ownerLine(), command);
}

/**
 * The yes to a GitHub post (CLIENT-GH-POST-1). Claude Code asks for one in its own dialog whatever the chat says; these clients have
 * no such dialog, so here a plain yes to a question with the whole command in it (yesToPost) opens it. One yes is one post, in two marks beside
 * the used owner lines (./spend.js): the hook makes the first before the call runs, and the post makes the second as it goes out.
 * So with no hook installed there is no first mark and no post, and a call the hook did not see gets no second post.
 */
function saidPost(command, chat, { folder, use, post }) {
  const line = chat.ownerLine();
  const { commands, unsure } = require('../shellCommands.js').commandList(command);
  // Nothing before the command either: a variable there can name another project's queue or config.
  if (unsure.length || commands[0]?.i0 !== 0 || !yesToPost(line, command)) return false;
  const { ownerLineUnspentWhy, SPENT_ALREADY } = require('./spend.js');
  const [checked, posted] = ['post', 'posted'].map((mark) => `${line.key}\u0000${mark}`);
  if (use) return chat.ownerSpend(checked) === true;
  // Lost records count as used up, which must not read as the hook's mark: with this time only the mark itself does.
  if (ownerLineUnspentWhy(folder, checked, { atOf: () => Number.MAX_VALUE }) !== SPENT_ALREADY) return false;
  return post ? chat.ownerSpend(posted) === true : ownerLineUnspentWhy(folder, posted, { atOf: () => line.at }) === true;
}

/** The one word that stands for the whole command in a question. */
const THIS_POST = 'the-post-asked-about';

/**
 * Is the owner's line a fresh plain yes to a question that holds this very command, its words in their own order and nothing
 * between them? The command becomes one word first, and ./assent.js then reads the question for that word. A flag beside it
 * makes it another post ("`pr --post` with --name b?").
 */
function yesToPost(line, command) {
  const { ASSENT_KEEP_MS, yesCovers } = require('./assent.js');
  const call = onlyCall(command);
  const text = line?.loose?.asked ?? line?.asked;
  if (!call || typeof text !== 'string' || !(Date.now() - line.at <= ASSENT_KEEP_MS)) return false;
  const asked = withPostAsWord(text, call);
  const questions = require('./ownerCall.js').askedQuestions(asked).split('\n');
  if (questions.some((q) => q.includes(THIS_POST) && /(?<![\w-])--[a-z]/i.test(q))) return false;
  return yesCovers({ ...line, asked, loose: null }, { name: THIS_POST, args: [] }, { trusted: true });
}

/**
 * The text with this call as THIS_POST, with or without `ravenseat` before it: a span in backticks or double quotes that is the
 * call and nothing more, or the same words in plain text. A word after plain text that can be a tag (v1) makes it another
 * command; a tag of letters only cannot be told from prose, and what is posted must still match the preview.
 */
function withPostAsWord(text, call) {
  const wordsOf = (c) => [c.name, ...noOwnerFlags(require('./ownerSaid.js').splitSaid(c.args).args)];
  const words = wordsOf(call);
  const isCall = (inside) =>
    [inside, `ravenseat ${inside}`].some((x) => {
      const c = require('../shellCommands.js').commandList(x).commands[0]?.i0 === 0 ? onlyCall(x) : null;
      return c !== null && JSON.stringify(wordsOf(c)) === JSON.stringify(words);
    });
  const spans = text
    .replaceAll(THIS_POST, ' ')
    .replace(/(?<!`)`([^`\n]+)`(?!`)|"([^"\n]+)"|“([^”\n]+)”/g, (span, ...inside) => (isCall(inside.slice(0, 3).find(Boolean)) ? ` ${THIS_POST} ` : span));
  if (!words.every((w) => /^[\w./:=@,+-]+$/.test(w))) return spans; // a word the shell reads in quotes: only a span shows where it ends
  const plain = words.map((w) => w.replace(/[.+]/g, '\\$&')).join('\\s+');
  // Before it no part of a longer word and no variable (X=1); after it no part of a longer word and no tag.
  return spans.replace(new RegExp(`(?<![\\w./:=@,+$\\\\-])(?<!\\w=\\S*\\s+(?:ravenseat\\s+)?)${plain}(?![./:=@,+-]*\\w|[=@+/-]|\\s+["'(]?\\w*(?:\\d|[._-]\\w))`, 'g'), ` ${THIS_POST} `);
}

/** The queue call of a line that is one command, or null. The text the call is given (shellCommands givenCommand) is no second one. */
function onlyCall(command) {
  const commands = require('../shellCommands.js').commandList(command).commands.filter((c) => !c.given);
  return commands.length === 1 ? callAt(commands[0].t, commands[0].i0) : null;
}

/**
 * A --reading is the session's own word for what the owner meant ("ja" to "Skal jeg godkjenne A-1?"). It counts only for ids that
 * stand in an owner line of the last 30 minutes or in the question that line answers. A line without a --reading always fits.
 */
function readingFits(line, command) {
  const call = onlyCall(command);
  if (!call?.args.some((x) => /^--reading(?:=|$)/.test(x))) return true;
  const { callIds, lineTokens, namesId } = require('./ownerLine.js');
  const { ids, unreadable } = callIds(call);
  const said = [line, ...(line?.loose?.earlier ?? [])].flatMap((x) => [x?.text, x?.asked, x?.looseAsked]);
  const words = lineTokens([...said, line?.loose?.asked].filter(Boolean).join('\n'), call, ids);
  return !unreadable && ids.length > 0 && ids.every((id) => namesId(words, id));
}

/**
 * Is the owner's line a fresh plain yes to a question that has every word of this one queue call but the owner's own flags? For a
 * step with no task id ("May I run away on?"), which Claude Code lets run with only a note.
 */
function yesToAll(line, command) {
  const call = onlyCall(command);
  const { ASSENT_KEEP_MS, yesCovers } = require('./assent.js');
  if (!call || !line || !(Date.now() - line.at <= ASSENT_KEEP_MS)) return false;
  return yesCovers(line, { ...call, args: noOwnerFlags(call.args) }, { trusted: true });
}

/** The words of a call without the flags that only say it is the owner's. */
const noOwnerFlags = (args) => args.filter((x, i) => !/^--(?:by|set-by|i-understand)(?:=|$)/.test(x) && !/^--(?:by|set-by)$/.test(args[i - 1] ?? ''));

/** The program name of a node or bun process; a newer node names its main thread, which ps then prints. */
const RUNTIME_NAME = /(?:^|[\\/])(?:node|nodejs|bun)(?:\.exe)?$|MainThread$/i;
/** `node <whole path>/queue.mjs <words>` with its quotes taken out: no flag and no other script before it. */
const STEP_LINE = /^(?:(?:(?!\s-).)*[\\/])?(?:node|nodejs|bun)(?:\.exe)?\s+((?:[a-z]:)?[\\/](?:(?!\s-|\.[cm]?js\s).)*[\\/](queue|ravenseat)\.mjs)\s+(.+)$/i;

/** Is the program right above this command a `decide` or a `merge` of this install, which was let through itself and runs this step? */
function stepOf(call, list, pid = process.ppid) {
  const [parent] = Array.isArray(list) ? HP.chainAbove(list, pid) : [];
  // The program itself, not only its line: a shell's line can hold the text of such a call.
  if (!RUNTIME_NAME.test(String(parent?.name ?? ''))) return false;
  const [, script, file, words] = STEP_LINE.exec(String(parent.cmd ?? '').replace(/"/g, '')) ?? [];
  if (!script) return false;
  try {
    // The real path: plugin/bin/ravenseat starts <bin>/../scripts/orchestrator/ravenseat.mjs, and the install can be a link.
    const real = fs.realpathSync.native;
    if (real(script) !== real(path.join(__dirname, '..', '..', `${file.toLowerCase()}.mjs`))) return false;
  } catch {
    return false; // error-ignored: no such script, so not this install's
  }
  const [name, ...args] = words.trim().split(/\s+/);
  return (call.name === 'merge-track' ? name === 'merge' : name === 'decide') && ownerCallOf({ name, args }) !== null;
}

/** The clients whose chat is read: the reader of its session file, and the words for it in the refusal. */
const CHATS = Object.freeze({
  codex: { reader: () => require('../clients/codex/session.js'), name: 'a Codex' },
  antigravity: { reader: () => require('../clients/antigravity/session.js'), name: 'an Antigravity' },
});

/** The chat file of the session this command stands in, and the owner's newest line in it: each null when there is none. */
function ownChat(client, { env, home, cwd }) {
  const transcript = CHATS[client].reader().ownFile({ env, home, cwd }) ?? null;
  return { transcript, answer: (transcript && require('./transcript.js').ownerAnswerOfTranscript(transcript)) || null };
}

/**
 * Did the owner say yes to this call in the chat of this client that runs it? The call must stand in that session after the
 * owner's line, so naming another session opens nothing. Never for setup: what guards a session is not changed from inside
 * it. argv: the command's own words, with --owner-said; cwd: the folder the command stands in.
 */
function saidInChat(client, call, { folder, argv = process.argv.slice(2), env, home, cwd, post = false }) {
  if (call.name === 'setup') return false;
  try {
    const { transcript, answer } = ownChat(client, { env, home, cwd });
    if (!answer || !CHATS[client].reader().ranHere(transcript, argv, answer.at)) return false;
    const line = ['ravenseat', ...argv].map((w) => (/^[\w./:=@,+-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`)).join(' ');
    return saidYes(line, { transcript, folder: folder ?? require('../queueConfig.js').dataFolder(), config: call.config, tool: 'Bash', post });
  } catch {
    return false; // error-ignored: no yes known, so the refusal stands
  }
}

const OWN_TERMINAL = 'your own terminal (one the check knows, such as Windows Terminal, the macOS Terminal or the one in VS Code)';

/** The client above the command whose chat is read, or undefined when none can be seen. */
const chatClientAbove = (list, pid) => HP.programsAbove(list, { pid }).clients.find((id) => Object.hasOwn(CHATS, id));

/** The refusal of one call, or null when it is no owner call or may go through. */
function check(call, o = {}) {
  const what = ownerCallOf(call);
  if (!what) return null;
  let list = null;
  const why = whyNow({ ...o, list: () => (list = (o.list ?? HP.readProcesses)()) });
  const isPost = overrideOf(call)?.rule === 'outbound-github';
  // A post leaves the machine, so its yes counts only where the client that asked can be seen (postRefusal has the same rule).
  const chatCounts = !isPost || chatClientAbove(list, o.pid) !== undefined;
  if (!why || stepOf(call, list, o.pid) || (chatCounts && Object.keys(CHATS).some((client) => saidInChat(client, call, o)))) return null;
  const { name } = CHATS[Object.keys(CHATS).find((client) => why.includes(`"${client}"`))] ?? CHATS.codex;
  const where = isPost ? `in ${OWN_TERMINAL}` : `on the board or in ${OWN_TERMINAL}`;
  const step = isPost
    ? "yes to this very post opens it too, once, where Ravenseat's hooks are installed: show the preview, ask with the whole command in the question, wait for the answer, then run that command alone on its line."
    : 'yes to this very step opens it too: ask, wait for the answer, then run it again.';
  const chat = call.config?.approvals?.ask === true || !chatCounts ? '' : ` In ${name} chat of the desktop app or the terminal the owner's own ${step}`;
  return `Refused: "${what}" is the owner's to say, and ${why}. The owner does it ${where}.${chat} Nothing was changed.`;
}

/** --post as a word of its own in a command line. */
const LITERAL_POST = /(?<![\w-])--post(?![\w-])/i;

/** What the owner can do about a refused post: with a yes that a new question can get, and where no yes can be checked. */
const ASK_FOR_POST =
  'Show the owner the preview, ask one question with the whole command in backticks in it, and after a plain yes run that command alone on its line, or the owner runs it in their own terminal (it asks y/N there).';
const POST_IN_TERMINAL = 'Run it in your own terminal (it asks y/N there).';

/**
 * Why a GitHub post under Codex or Antigravity does not go out and what to do, null when it may (its yes is then used up), and
 * undefined for cli/ghWrite.mjs to judge as it always has: with neither above the command, unless whyNow still refuses. That is when
 * another client is the recorded or the last host and a sandbox hides it: there the y in a terminal can be the session's own.
 * The line is the one the outermost client ran: a line can start a program named codex below it, never above it. With that client
 * right above the command there is no such line: on macOS and Linux bash -c gives its own process to the last command. The
 * hook's mark, which saidPost asks for, then shows that a hook has read the line of this very post.
 * @param {object[]|null} list hostProcess.js readProcesses()
 * @param {{ shown?: number }} o shown: when what is posted now was first previewed (ghOutbound.js `since`), which must be before the yes
 */
function postRefusal(list, call, o = {}) {
  const pid = o.pid ?? process.ppid;
  const { clients } = HP.programsAbove(list, { pid });
  const client = chatClientAbove(list, pid);
  if (!client) {
    const why = whyNow({ ...o, list: () => list, pid });
    return why ?`${why}, so a yes to this post cannot be checked here. ${POST_IN_TERMINAL}` : undefined;
  }
  if (clients.length > 1) return `another client stands above this command too, so it is not the session you talk to. ${POST_IN_TERMINAL}`;
  const chain = HP.realChain(list, pid);
  let at = chain.findLastIndex((p) => HP.clientOfProcess(p) === client);
  // Its own programs one below the other (npm's node, codex.exe, its command runner) are one client.
  while (at >= 0 && HP.clientOfProcess(chain[at]) === client) at -= 1;
  if (at >= 0) {
    const ran = String(chain[at].cmd ?? '');
    if (!ran) return `the command line "${client}" ran could not be read. ${POST_IN_TERMINAL}`;
    if (!LITERAL_POST.test(ran)) return `--post was not written as one literal word in the command line "${client}" ran. ${ASK_FOR_POST}`;
  }
  if (madeAfterYes(client, o)) return `what would be posted was first previewed after your newest line in the chat. ${ASK_FOR_POST}`;
  return saidInChat(client, call, { ...o, post: true }) ? null : `no unused yes of yours to this post was found that the session's hook has checked. ${ASK_FOR_POST}`;
}

/** Is there an owner line in the chat, and no preview of this post from before it? A chat that cannot be read has no yes either. */
function madeAfterYes(client, { shown, env, home, cwd }) {
  try {
    const { answer } = ownChat(client, { env, home, cwd });
    return answer !== null && !(Number.isFinite(shown) && shown <= answer.at);
  } catch {
    return false; // error-ignored: saidInChat reads the same file and refuses
  }
}

/**
 * check for `ravenseat setup`: the project it stands in and the one --target names each have a recorded host, and either one
 * refuses. target: { folder, cwd } of the second, or null. One process list serves both.
 */
function checkSetup(args, target = null, { list = HP.readProcesses, ...o } = {}) {
  let read = null;
  const once = () => (read ??= { list: list() }).list;
  for (const project of [{}, target])
    if (project) {
      const refused = check({ name: 'setup', args }, { ...o, ...project, list: once });
      if (refused) return refused;
    }
  return null;
}

/** The refusal of a board start, or null: a board an agent started would make the agent's clicks the owner's. */
function startRefusal(o = {}) {
  const why = whyNow({ ...o, board: () => null });
  return why ? `The board was not started: ${why}, and a click on the board counts as the owner's. The owner starts it in ${OWN_TERMINAL}.` : null;
}

module.exports = { SETUP_FLAGS, setupChanges, ownerCallOf, whyRefused, saidYes, check, checkSetup, postRefusal, startRefusal, boardNow };

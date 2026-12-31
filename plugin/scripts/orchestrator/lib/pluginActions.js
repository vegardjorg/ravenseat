// =============================================================
// pluginActions.js: a plugin acts back (PLUGIN-ACT-1). It returns "actions", a list of ravenseat commands, or starts
// ravenseat itself with the path in RAVENSEAT_CLI. The user-facing reference is plugin/docs/queue/plugins.md.
//
// WHO MAY: only the power "queue" or "all" in the plugin's own "may" list in the project's queue.config.json, which only the
// user writes. The variables a plugin gets (userHooks.js chainEnv) name it, and never open anything: with the name a command
// can do less than without it, never more. So a track agent gains nothing by setting them, and in a linked worktree (a
// track's tree) the name of a plugin is refused.
// RECORDED: as hook:<plugin>. Any other --by is replaced, and an owner's yes in the environment is taken away, so a step that
// needs the owner's own word still refuses a plugin. Refused as well: the commands that always write the owner (OWNER_ONLY),
// a bare "--" outside heavy, and JSON with an author field that names the owner. A task it adds gets it in added_by.
// NOT ALLOWED WITH ANY POWER: to add, update or turn on a plugin. That would let one give itself powers or lift its pause.
// THE LIMIT: LIMIT commands in LIMIT_MS per plugin, returned ones and those it starts itself counted together (one line per
// command in <data folder>/plugin-events/<name>.actions). One more pauses the plugin (<name>.paused) until the user turns it
// on again. A command that cannot be counted is refused.
// WHEN: each list runs in its own detached process, one list of a plugin at a time, each command when no merge holds the merge
// lock. A failed command is logged and the next one runs. The list goes to that process as a file in <data folder>/hooks-pending/,
// sealed with a secret the process gets on stdin, so a file an agent puts or changes there is never run.
// WHAT A COMMAND STARTS (heavy, the steps of a merge) is judged the same way, but not counted again. The gate commands of a
// merge do not get the plugin's name (lib/gateEnv.js).
//
// LIMITS: a program that runs as the user can drop the variables and then is a plain caller, as before, or set COUNTED_ENV and
// be neither counted nor logged here: this is a recorded way for a plugin to act, not a wall around it. Scripts that are no
// queue command (gates, setup, board) do not come by here when the plugin starts them itself.
//
// Used by: userHookPowers.js (start), cli/context.mjs (atCli), pluginPump.js and hookCatalog.js (the pause). Tested in
// tests/orchestrator/lib/__tests__/pluginActions.test.ts and tests/orchestrator/__tests__/statusCli.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const UH = require('./userHooks.js');
const { parseJson } = require('./stateFile.js');

const LIMIT = 60;
const LIMIT_MS = 60_000;
const COUNT_DIR = 'plugin-events';
const COUNT_TRIM_BYTES = 64 * 1024;
/** How often the merge lock is looked at, and how long a command waits for it. An older list is not run either. */
const LOOK_MS = 5_000;
const WAIT_MAX_MS = 60 * 60_000;
/** The most lists of one plugin that wait: each has a process of its own. */
const LISTS_MAX = 10;
/** One command's time limit: a merge with its gates can be long. */
const RUN_MS = 3 * 60 * 60_000;
const KEEP_BYTES = 8 * 1024;

/**
 * COUNTED_ENV below a command that has its row in hooks.log, so its own steps (a merge sets the task done) get none. RETURNED:
 * for a command of a returned list, which gets its row when it has ended.
 */
const RECORDED = 'recorded';
const RETURNED = 'returned';

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const minutes = (ms) => Math.round(ms / 60_000);

// ---- The limit -----------------------------------------------------------------------------------------------------------

const countFile = (folder, name) => path.join(folder, COUNT_DIR, `${name}.actions`);
const pauseFile = (folder, name) => path.join(folder, COUNT_DIR, `${name}.paused`);

/** Why the limit paused a plugin: { at, reason }, or null. A pause that cannot be read is still a pause. */
function pauseOf(folder, name) {
  let text;
  try {
    text = fs.readFileSync(pauseFile(folder, name), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? null : { at: null, reason: `its pause could not be read (${e?.code ?? 'error'})` };
  }
  try {
    const p = parseJson(text);
    if (typeof p?.reason === 'string') return p;
  } catch {
    // error-ignored: named below
  }
  return { at: null, reason: 'its pause could not be read' };
}

/** Lifts the pause and starts the count again: the user turned the plugin on. */
function clearPause(folder, name) {
  for (const file of [pauseFile(folder, name), countFile(folder, name)]) fs.rmSync(file, { force: true });
}

/** Counts one command. Returns why it may not run, or null. Throws when it cannot be counted. */
function count(folder, name, now) {
  const file = countFile(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // One append per command: two commands at the same time are both counted.
  fs.appendFileSync(file, `${now}\n`);
  const text = fs.readFileSync(file, 'utf8');
  const recent = text.split('\n').filter((l) => l && Math.abs(now - Number(l)) < LIMIT_MS);
  if (text.length > COUNT_TRIM_BYTES) require('./store/fileBackend.js').writeText(file, recent.map((l) => `${l}\n`).join(''));
  if (recent.length <= LIMIT) return null;
  const pause = { at: new Date(now).toISOString(), reason: `more than ${LIMIT} commands in a minute` };
  require('./store/fileBackend.js').writeText(pauseFile(folder, name), `${JSON.stringify(pause)}\n`);
  return pause.reason;
}

// ---- One command ----------------------------------------------------------------------------------------------------------

/** The words a command reads as its own. Only heavy has others: the line it runs, after a `--`. */
const ownWords = (args) => (args[0] === 'heavy' && args.includes('--') ? args.slice(0, args.indexOf('--')) : args);

/** The arguments with every `--by` as `by`, and a plan set by the owner as set by an agent. The line heavy runs is not changed. */
function recordedArgs(args, by) {
  const own = ownWords(args);
  const out = [];
  for (let i = 0; i < own.length; i++) {
    const x = own[i];
    if (x === '--by') {
      out.push(x, by);
      i += 1;
    } else if (x.startsWith('--by=')) out.push(`--by=${by}`);
    else if (x === '--set-by') {
      out.push(x, 'agent');
      i += 1;
    } else if (x.startsWith('--set-by=')) out.push('--set-by=agent');
    else out.push(x);
  }
  // cli/settings.mjs reads --by from the arguments itself.
  if (args[0] === 'settings' && args.includes('set') && !out.includes('--by')) out.push('--by', by);
  return [...out, ...args.slice(own.length)];
}

/** The values of `--by`. */
function byValues(args) {
  const own = ownWords(args);
  return own.flatMap((x, i) => (x === '--by' ? [String(own[i + 1] ?? '')] : x.startsWith('--by=') ? [x.slice(5)] : []));
}

/**
 * Free text a command writes into a task or a hold (a remark, a bonus, a reason, a note). A plugin's (`by` is hook:<plugin>)
 * says who wrote it, so it never reads as the owner's or the queue's, and is one line: a new line would stand there without
 * that mark. Anyone else's text, and one with nothing in it, comes back as it was.
 */
function signedText(by, text) {
  const line = String(text ?? '').replace(/[\s\u0085]+/g, ' ').trim();
  return line && /^hook:/.test(by ?? '') ? `(from ${by}) ${line}` : text;
}

/**
 * The `parked` field of `edit --json`: a plugin's (`by` is hook:<plugin>) is built as park and edit-many build it, so its author
 * and time are never what the JSON says. Anyone else's, and one the task has already (`had`), comes back as it was.
 * @returns {{ val?: object|null, error?: string }}
 */
function pluginParked(by, parked, { had = null, now }) {
  const { parkedValue, equalValue } = require('./logic/edit.js');
  if (!/^hook:/.test(by ?? '') || equalValue(parked, had)) return { val: parked };
  if (!parked || typeof parked !== 'object' || Array.isArray(parked)) return parkedValue(parked, { by, now });
  const { by: _by, at: _at, ...own } = parked;
  return parkedValue(own, { by, now });
}

const AUTHOR_KEY = /^(by|.+_by|.+By)$/;
const OWNER_NAME = /^\s*(owner|theBoard)\b/i;

/** The author field in `value` that names the owner, or null. In a task's remarks "(by owner)" at a file grant is one too. */
function ownerField(key, value) {
  if (typeof value === 'string') return (AUTHOR_KEY.test(key) && OWNER_NAME.test(value)) || (key === 'remarks' && /\(by\s+(owner|theBoard)\b/i.test(value)) ? key : null;
  if (!value || typeof value !== 'object') return null;
  for (const [k, v] of Object.entries(value)) {
    const hit = ownerField(Array.isArray(value) ? key : k, v);
    if (hit) return hit;
  }
  return null;
}

/**
 * The same for the JSON a command is given: in an argument, in `--field name=value`, or in the file after `--file`.
 *
 * A byte order mark is read past, as the commands do (stateFile.js parseJson), so it never hides a name from this check.
 *
 * strict: for a caller that is no plugin (approval/hostOwner.js). added_by at add counts too, since add keeps the one in the
 * JSON there. A --file that is there and cannot be read here, or is no plain file, gives '--file': a pipe is never read,
 * since the command would then find it empty.
 */
function ownerInJson(args, cwd, { strict = false } = {}) {
  const own = ownWords(args);
  const parsed = (text) => {
    try {
      return parseJson(text);
    } catch {
      return text; // error-ignored: plain text, or something the command itself refuses
    }
  };
  for (const [i, x] of own.entries()) {
    const at = x.indexOf('=');
    let file = null;
    // At finding, --file is the place of the finding, not JSON the command reads.
    if (own[i - 1] === '--file' && args[0] !== 'finding')
      try {
        const given = path.resolve(cwd, x);
        if (strict && !fs.statSync(given).isFile()) return '--file';
        file = fs.readFileSync(given, 'utf8');
      } catch (e) {
        // error-ignored: the command reads the same file, and says what is wrong
        if (strict && e?.code !== 'ENOENT') return '--file';
      }
    // add writes a plugin's added_by itself (cli/tasks.mjs).
    const drop = (v) => (args[0] === 'add' && !strict ? JSON.parse(JSON.stringify(v), (k, w) => (k === 'added_by' ? undefined : w)) : v);
    const hit = ownerField('', drop(parsed(x))) ?? (at > 0 ? ownerField(x.slice(0, at).trim(), parsed(x.slice(at + 1))) : null) ?? (file === null ? null : ownerField('', drop(parsed(file))));
    if (hit) return hit;
  }
  return null;
}

/** May an agent without any power run this (pushGuard.js, the list the push guard holds agents to)? */
function agentMay(args) {
  const { AGENT_QUEUE_COMMANDS } = require('./pushGuard.js');
  const [command = '', ...rest] = args;
  const rule = Object.hasOwn(AGENT_QUEUE_COMMANDS, command) ? AGENT_QUEUE_COMMANDS[command] : false;
  if (typeof rule === 'function') return rule(rest) === true;
  return Array.isArray(rule) ? rule.includes(rest[0]) : rule === true;
}

/** What a command such as show starts itself when its note of the newest version is old. It takes no power. */
const isRefresh = (args) => args[0] === 'update' && args[1] === 'refresh';

/** Flags that go past a check or an approval. */
const STRONG_FLAG = /^--(allow-|force|approved|i-understand|owner-said)/;

/**
 * Commands that write the user as the one who ran them, whoever did: a plugin's would not be recorded as the plugin's. A new
 * place in cli/ or lib/ that writes the owner fails the scan in pluginActions.test.ts until it is here or explained there.
 */
const OWNER_ONLY = Object.freeze({
  share: ['on', 'off'],
  backup: ['on', 'off', 'restore', 'folders'],
  team: ['folders'],
  private: ['add', 'remove'],
  secrets: ['clean', 'scan'],
  qa: ['deviation'],
  checks: ['turn-on'],
  plan: ['capture'],
  issues: ['import'],
  resume: ['--answer'],
});

/**
 * The ones of OWNER_ONLY that publish something (share on, backup on, backup folders, team folders), write over the queue (backup restore), take a protection away (private remove) or rewrite the owner's
 * files (secrets clean removes permission rules): approval/hostOwner.js refuses them under another client. The rest is
 * routine work there, but for one form of private add and of checks turn-on (hostOwner.js ownerCallOf). A new entry in
 * OWNER_ONLY fails hostOwner.test.ts until it is here or named as routine in that test.
 */
const OWNER_HARM = Object.freeze({ share: ['on'], backup: ['on', 'restore', 'folders'], team: ['folders'], private: ['remove'], secrets: ['clean'] });

/** The powers a plugin has now: every word on any entry of it. */
function mayOf(hooks, name) {
  const { hooks: direct } = UH.readHooks({ hooks });
  const entries = [...Object.values(direct).flat().filter((e) => e.plugin === name), ...UH.readWatchers({ hooks }).watchers.filter((w) => w.name === name)];
  return entries.flatMap((e) => e.may ?? []);
}

/**
 * May this command run, and as whom?
 * @param {{ args: string[], name: string|null, cwd: string, root: string, main: string, folder: string, hooks: object,
 *   counted?: boolean, now?: number }} o name: the plugin the environment names; root: the tree the command runs in; main: the
 *   main tree; hooks: the main tree's config; counted: started by a command that was counted, so only the count and the pause
 *   are skipped, never what the plugin may do
 * @returns {{ refuse: string|null, by?: string|null, args?: string[], power?: boolean, paused?: boolean, quiet?: boolean }} by:
 *   hook:<plugin>, or null for a caller that is no plugin; power: it needed the power; paused: the limit; quiet: it was
 *   already paused, so it is not logged again
 */
function admit({ args, name, cwd, root, main, folder, hooks, counted = false, now = Date.now() }) {
  const plain = { refuse: null, by: null, args };
  // As ravenseat.mjs reads it: one "queue" in front is only another way to write the command after it.
  const lead = args[0] === 'queue' ? 1 : 0;
  const own = args.slice(lead);
  const shown = `ravenseat ${own[0] ?? ''}`.trim();
  const { inWorktree, realPath } = require('./clients/trust.cjs');
  const here = realPath(cwd);
  // inWorktree looks from a file's folder. A folder that cannot be read counts as a worktree.
  if (path.resolve(root) !== path.resolve(main) || !here || inWorktree(path.join(here, 'x'))) {
    const claimed = byValues(own).find((v) => /^hook:/i.test(v.trim()) || (name && /^(owner|theBoard)$/i.test(v.trim())));
    if (claimed !== undefined) return { refuse: `"${shown}" cannot be recorded as ${claimed} from a track worktree. Nothing was changed.` };
    if (name && !agentMay(own) && own[0] !== 'add' && !(own[0] === 'edit' && own.includes('--add-files')))
      return { refuse: `"${shown}" is refused: a track worktree gets no power from a plugin. A plugin acts from the project's main folder, or returns "actions". Nothing was changed.` };
    return plain;
  }
  if (!name) return plain;
  if (!NAME.test(name)) return { refuse: `"${shown}" is refused: the environment names a plugin that cannot exist. Nothing was changed.` };
  const by = require('./userHookPowers.js').byOf(name);
  const go = (list, power) => ({ refuse: null, by, args: [...args.slice(0, lead), ...recordedArgs(list, by)], power });

  if (!counted) {
    const pausedText = (why) => `${name} is paused: ${why}. "${shown}" was not run. Start it again with: ravenseat plugins enable ${name}`;
    const paused = pauseOf(folder, name);
    if (paused) return { refuse: pausedText(paused.reason), paused: true, quiet: true };
    try {
      const why = count(folder, name, now);
      if (why) return { refuse: pausedText(why), paused: true };
    } catch (e) {
      return { refuse: `"${shown}" of ${name} could not be counted (${e?.code ?? 'error'}), so it was not run.` };
    }
  }
  if (/^(plugins|hooks)$/.test(own[0]) && own.some((x) => /^(add|update|enable|pair)$/i.test(x)))
    return { refuse: `${name} may not run "${shown}" to add, update, turn on or pair a plugin: only you can. Nothing was changed.` };
  if (Object.hasOwn(OWNER_ONLY, own[0] ?? '') && own.some((x) => OWNER_ONLY[own[0]].includes(x)))
    return { refuse: `${name} may not run "${shown} ${OWNER_ONLY[own[0]].join('|')}": it is always recorded as you. Nothing was changed.` };
  // The commands read their flags after a "--" too, so one there would be read and not be seen above.
  if (own[0] !== 'heavy' && own.includes('--'))
    return { refuse: `${name} may not run "${shown}" with a bare "--": only heavy takes one, before the line it runs. Nothing was changed.` };
  const named = ownerInJson(own, cwd);
  if (named) return { refuse: `${name} may not run "${shown}": its "${named}" names you as the one who did it. Nothing was changed.` };
  const free = agentMay(own) || own[0] === 'status' || own[0] === 'add' || isRefresh(own);
  const strong = own.some((x) => STRONG_FLAG.test(x));
  const waits = own[0] !== 'add' || own.includes('--proposed');
  if (require('./userHookPowers.js').hasPower(mayOf(hooks, name), 'queue')) return go(own, !free || strong || !waits);
  if (!free || strong)
    return { refuse: `${name} may not run "${shown}"${free ? ' with these flags' : ''}: its may list has no "queue" (add "may": ["queue"] to the plugin's entry in queue.config.json to allow it). Nothing was changed.` };
  return go(waits ? own : [...own, '--proposed'], false);
}

/**
 * A queue command's own question, before it reads its arguments (cli/context.mjs). What it starts is judged like any other
 * command, and not counted again. Prints the refusal and ends the process, else gives { args, by, step }. step: a command that
 * took a power started this one, so a label such as "base gate" on what it adds is the queue's own.
 */
function atCli({ args, cwd = process.cwd(), root, main, folder, hooks, env = process.env }) {
  const name = env[UH.ACTOR_ENV] || null;
  const r = admit({ args, name, cwd, root, main, folder, hooks, counted: Boolean(env[UH.COUNTED_ENV]) });
  if (r.refuse) {
    if (name && NAME.test(name) && !r.quiet) logRow({ folder, name, event: env.RAVENSEAT_HOOK_EVENT || 'command', result: 'power-refused', detail: r.refuse });
    console.error(r.refuse);
    process.exit(1);
  }
  // Not every command writes who ran it (merge does not), so one that took a power is in hooks.log too, like a returned one.
  const step = Boolean(r.by) && env[UH.COUNTED_ENV] === RECORDED;
  if (r.power && !step && env[UH.COUNTED_ENV] !== RETURNED)
    logRow({ folder, name, event: env.RAVENSEAT_HOOK_EVENT || 'command', result: 'power', detail: `ravenseat ${args.slice(0, 2).join(' ')}, started by the plugin itself` });
  if (name) {
    // CHAT_ENV: only the core sets it, on a command of its own (lib/pluginInbox.js run), so a plugin's is never the owner's chat.
    for (const k of [UH.CLI_ENV, UH.DIR_ENV, 'RAVENSEAT_OWNER_SAID', require('./pluginInbox.js').CHAT_ENV, ...(r.by ? [] : [UH.ACTOR_ENV, UH.COUNTED_ENV])]) delete env[k];
    if (r.by) env[UH.COUNTED_ENV] = r.power ? RECORDED : '1';
  }
  return { args: r.args, by: r.by, step };
}

function logRow({ folder, name, event, result, detail, now = Date.now() }) {
  UH.appendLog(folder, require('./userHookPowers.js').powerRow({ event, hook: name, power: 'queue', result, detail: UH.cleanNote(detail), now }));
}

// ---- A returned list --------------------------------------------------------------------------------------------------------

/** How many lists of one plugin wait. One that is too old to be run, left by a process that was ended, is deleted. */
function waitingOf(folder, name, now) {
  const mine = new RegExp(`^actions-${name}-(\\d+)-\\d+-[a-z0-9]+\\.json$`);
  const dir = path.join(folder, UH.PENDING_DIR);
  const lists = fs.readdirSync(dir).filter((f) => mine.test(f));
  const old = lists.filter((f) => now - Number(mine.exec(f)[1]) >= WAIT_MAX_MS);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return lists.length - old.length;
}

const sealOf = (text, secret) => require('node:crypto').createHmac('sha256', secret).update(text).digest('hex');

/**
 * Puts a plugin's list in the waiting folder and starts the process that runs it. Never waits and never throws.
 * @param {{ name: string, event: string, actions: string[][], root: string, folder: string }} job
 * @param {{ env?: object, spawn?: Function, now?: number }} [o] env: its RAVENSEAT_PLUGIN_CHAIN is what led to this run
 * @returns {boolean} started; false also when LISTS_MAX lists of the plugin wait
 */
function start({ name, event, actions, root, folder }, { env = process.env, spawn = null, now = Date.now() } = {}) {
  try {
    const PE = require('./pluginEvents.js');
    const dir = path.join(folder, UH.PENDING_DIR);
    fs.mkdirSync(dir, { recursive: true });
    if (waitingOf(folder, name, now) >= LISTS_MAX) return false;
    const file = path.join(dir, `actions-${name}-${now}-${process.pid}-${Math.random().toString(36).slice(2, 8) || '0'}.json`);
    const text = JSON.stringify({ event, actions, at: now });
    const secret = require('node:crypto').randomBytes(32).toString('hex');
    fs.writeFileSync(file, text);
    const { RAVENSEAT_OWNER_SAID: _said, ...own } = require('./pluginPump.js').readerEnv(env);
    const child = (spawn ?? require('node:child_process').spawn)(
      process.execPath,
      // The folder can be written by an agent, so the process runs only the text this one sealed. The secret goes on stdin.
      [__filename, 'run', file, sealOf(text, secret)],
      require('./hideWindows.cjs').hiddenStart({
        cwd: root,
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        // QUEUE_WAIT off: a merge is done when its command ends, so the next command of the list comes after it.
        env: { ...own, QUEUE_WAIT: 'off', [PE.CHAIN_ENV]: PE.nextChain(env[PE.CHAIN_ENV], name), [UH.ACTOR_ENV]: name, [UH.COUNTED_ENV]: RETURNED },
      }),
    );
    for (const x of [child, child?.stdin])
      x?.on?.('error', () => {
        /* error-ignored: the list is not run */
      });
    child?.stdin?.end(secret);
    child?.unref?.();
    return true;
  } catch {
    return false; // error-ignored: the caller logs it
  }
}

/**
 * Why a returned command is not run, or null: the board runs until it is stopped, and `wait`, the CI watch and `--wait <run>`
 * of gates, receive, merge and heavy (lib/waitMode.js) only wait for something else, so the plugin's other commands would
 * wait with them. Their other forms are run: they end at once, or do work of their own. What `heavy` runs, after its `--`,
 * cannot be known here: it is stopped after RUN_MS, as any command is.
 */
function endless(args, name) {
  const [command, ...rest] = args[0] === 'queue' ? args.slice(1) : args;
  const no = (what, why) => `${name} may not return "ravenseat ${what}": ${why}. Nothing was started.`;
  const help = (a) => a === '--help' || a === '-h';
  if (command === 'board' || command === 'queue-board')
    return rest[0] === 'open' || rest.some(help) ? null : no(command, "the board runs until it is stopped, and the plugin's next commands would wait for it");
  const watch = rest.indexOf('--watch-ci');
  let waits = null;
  if (command === 'wait') waits = !help(rest[0]) && !rest.includes('--pulse-step') ? command : null;
  else if (command === 'push-check') waits = watch >= 0 && !(rest[watch + 1] ?? '--').startsWith('--') ? 'push-check --watch-ci' : null;
  else if (require('./waitMode.js').COMMANDS.includes(command) && ownWords([command, ...rest]).includes('--wait')) waits = `${command} --wait`;
  return waits ? no(waits, "it only waits, and the plugin's next commands would wait with it") : null;
}

/**
 * Runs one list, one hooks.log row per command. The powers are read again before each command.
 * @param {{ name: string, event: string, actions: string[][], root: string, folder: string }} job
 * @param {{ hooks: () => object|null, held?: () => object|null, run?: Function, sleep?: Function, now?: () => number, cwd?: string }} deps
 */
async function runActions({ name, event, actions, root, folder }, deps) {
  const { hooks, cwd = root, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  const held = deps.held ?? (() => require('./mergeLock.js').heldBy(folder));
  const run = deps.run ?? require('./pluginPump.js').runProgram;
  const log = (result, detail) => logRow({ folder, name, event, result, detail, now: now() });
  for (const [i, wanted] of actions.entries()) {
    const left = `${actions.length - i} command${actions.length - i === 1 ? ' was' : 's were'} not run`;
    const began = now();
    while (held()) {
      if (now() - began >= WAIT_MAX_MS) return log('power-failed', `a merge held the lock for ${minutes(WAIT_MAX_MS)} minutes: ${left}`);
      await sleep(LOOK_MS);
    }
    const v = admit({ args: wanted, name, cwd, root, main: root, folder, hooks: hooks() ?? {}, now: now() });
    if (v.paused) return log('power-refused', `${v.refuse}. ${left}`);
    const refuse = v.refuse ?? endless(wanted, name);
    if (refuse) {
      log('power-refused', refuse);
      continue;
    }
    const shown = `ravenseat ${wanted.slice(0, 2).join(' ')}`;
    const r = await run({ argv: [process.execPath, UH.CLI_FILE, ...v.args], input: '', cwd: root, env: process.env, timeoutMs: RUN_MS, keepOut: KEEP_BYTES });
    if (r.exit === 0 && !r.timedOut && !r.refused) log('power', shown);
    else log('power-failed', `${shown} failed: ${r.refused ?? (r.timedOut ? `stopped after ${minutes(RUN_MS)} minutes` : String(r.stderr ?? '').trim() || String(r.stdout ?? '').trim() || `exit ${r.exit}`)}`);
  }
  return undefined;
}

/**
 * The detached process (`node pluginActions.js run <file> <seal>`, the secret on stdin): runs that one list, after the plugin's
 * list before it. Never a list it only finds in the folder. The project, its data folder and so the powers are those of the
 * folder this process was started in, never what the file says: a track agent that starts this in its worktree runs nothing.
 * @param {{ secret: string, cwd?: string, root?: string, folder?: string, acquire?: Function }} o acquire: takes the lock. It waits
 *   for the list before it and stops this process while it does, so a test gives one that tries once; and the deps of runActions
 */
async function runMain(file, seal, { secret, cwd = process.cwd(), root = require('./projectRoot.js').roots().main, folder = require('./queueConfig.js').dataFolder(), acquire = require('./queueLock.js').acquire, ...deps }) {
  const name = /^actions-(.+)-\d+-\d+-[a-z0-9]+\.json$/.exec(path.basename(file))?.[1];
  if (!name || !NAME.test(name) || path.dirname(path.resolve(file)) !== path.resolve(folder, UH.PENDING_DIR)) return;
  const text = fs.readFileSync(file, 'utf8');
  if (!secret || sealOf(text, secret) !== seal) {
    fs.rmSync(file, { force: true });
    return logRow({ folder, name, event: 'command', result: 'power-refused', detail: 'a list of commands is not the one the plugin returned: none was run' });
  }
  const job = parseJson(text);
  const QL = require('./queueLock.js');
  const lock = path.join(folder, `plugin-actions-${name}.lock`);
  const got = acquire(lock, { waitMs: WAIT_MAX_MS, meta: { command: 'plugin actions' } });
  fs.rmSync(file, { force: true });
  try {
    if (!got.ok || !(Date.now() - job.at < WAIT_MAX_MS))
      return logRow({ folder, name, event: job.event, result: 'power-failed', detail: `the list waited for more than ${minutes(WAIT_MAX_MS)} minutes: ${job.actions.length} command(s) were not run` });
    const hooks = () => {
      const c = require('./queueConfig.js').config({ root });
      return c.configError ? null : c.hooks;
    };
    return await runActions({ event: job.event, actions: job.actions, name, root, folder }, { hooks, cwd, ...deps });
  } finally {
    if (got.ok) QL.release(lock, got.me);
  }
}

module.exports = { LIMIT, LIMIT_MS, WAIT_MAX_MS, OWNER_ONLY, OWNER_HARM, ownerInJson, pauseOf, clearPause, admit, atCli, start, runActions, runMain, signedText, pluginParked };

// After the exports: lib/pluginPump.js requires this file while the list runs, and must not get an empty module.
if (require.main === module && process.argv[2] === 'run' && process.argv[3]) {
  let secret = '';
  try {
    secret = fs.readFileSync(0, 'utf8');
  } catch {
    // error-ignored: without the secret nothing is run
  }
  runMain(process.argv[3], process.argv[4], { secret }).then(
    () => process.exit(0),
    () => process.exit(1),
  );
}

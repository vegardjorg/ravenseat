// =============================================================
// cli/hooks.mjs: `ravenseat hooks`, also named `ravenseat plugins` (HOOKS-1, lib/userHooks.js; PLUGIN-FORMAT-1).
//
//   ravenseat hooks                          what is set: one line per hook (event, command, timeout), config errors, and
//                                            the installed plugins (title, version, events, env names not set)
//   ravenseat hooks test <event> [--task X]  runs the event's hooks now with a sample payload (or task X's real one)
//                                            and prints per hook: exit code, time, the note (quoted) and the stderr tail
//   ravenseat plugins test <name>            runs one plugin with a sample, also when it is off (PLUGIN-CREATE-1,
//                                            lib/pluginCreate.js); says first that it is a real run; refused from
//                                            a track worktree
//   ravenseat plugins new <name> --event <e> writes a plugin that works as it is, and a text to give Claude
//   ravenseat hooks enable <name> [--block]  copies a sample hook to .ravenseat/hooks/ and wires it, or wires a plugin
//   ravenseat hooks disable <name>           folder (lib/hookCatalog.js); disable removes the entry and keeps the files.
//                                            Both are refused from a track worktree; nothing runs at enable. A power or a
//                                            place the plugin does not have is asked about, or named with --may and --decides.
//   ravenseat plugins add <link or folder>   shows the plugin and asks once (PLUGIN-FETCH-1, lib/pluginFetch.js); update
//   ravenseat plugins update <name>          shows the changed files and asks; remove turns it off and removes its folder.
//   ravenseat plugins remove <name>          Refused from a track worktree too. Without a terminal, --yes is the yes.
//   ravenseat hooks help | --help            usage/hooks.txt (usage/plugins.txt is the same text)
//
// The test run is synchronous (the hook's own timeout bounds it) and writes no log row: it is the owner trying a hook.
// A note is shown quoted and never acted on. Exit codes: 0 all green (or nothing set), 1 a hook failed, 2 a usage error.
// Used by: queue.mjs (dispatch, a WIRE line). Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (hooksMain, stubbed
// runner), hookCatalog.test.ts and pluginFetch.test.ts.
// =============================================================

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const UH = require('../lib/userHooks.js');

const HC = require('../lib/hookCatalog.js');
const PF = require('../lib/pluginFetch.js');
const PC = require('../lib/pluginCreate.js');

const USE =
  'Use: ravenseat hooks | ravenseat hooks test <event> [--task <id>] | ravenseat plugins test <name> [--event <event>] [--task <id>] | ravenseat plugins new <name> --event <event> [--want "<text>"] | ravenseat hooks enable <name> [--block] [--may <power>] [--decides order|slots [--yes]] | ravenseat hooks disable <name> | ravenseat plugins add <link or folder> | ravenseat plugins update <name> | ravenseat plugins remove <name> | ravenseat plugins pair <name> | ravenseat plugins unpair <name> (hooks and plugins are the same command; ravenseat plugins --help has the options)';
/** A plugin's name; no event has this shape (each has a dot). */
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** The subcommands that change what runs: all of them are refused from a track worktree. */
const SWITCH = ['enable', 'disable'];
const FETCH = ['add', 'update', 'remove'];
/** The ones that change a plugin's folder. */
const FOLDER = [...FETCH, 'new'];
/** The ones that say which chat user counts as the owner (lib/pluginInbox.js). */
const PAIR = ['pair', 'unpair'];
const PAIR_POWER = require('../lib/pluginInbox.js').WORD;
/** The options of each fetch subcommand. --off, --may and --discard-edits on an update say more about a --yes. */
// --by owner changes nothing here: the push guard reads it on a command Claude runs (lib/approval/findings.js powerYes).
const FETCH_OPTIONS = { add: ['--yes', '--off', '--may', '--by'], update: ['--yes', '--may', '--discard-edits', '--by'], remove: ['--discard-edits'] };

const MAY_NEEDS = '--may needs the powers, such as --may approve,push';
/** The powers in the word after a --may, or null when there is none. --may can stand more than once. */
const mayWords = (word) => {
  const words = !word || word.startsWith('-') ? [] : word.split(',').map((w) => w.trim()).filter(Boolean);
  return words.length ? words : null;
};

/** add|update|remove <target> [options]: { mode, target, yes, off, may, discardEdits } or { error }. */
function parseFetchArgs([mode, target, ...rest]) {
  if (!target || target.startsWith('-')) return { error: mode === 'add' ? 'plugins add needs a GitHub link or a folder' : `plugins ${mode} needs the name of a plugin` };
  const p = { mode, target, yes: false, off: false, may: [], discardEdits: false };
  for (let i = 0; i < rest.length; i += 1) {
    const x = rest[i];
    if (!FETCH_OPTIONS[mode].includes(x)) return { error: `unexpected argument "${x}"` };
    if (x === '--yes') p.yes = true;
    else if (x === '--off') p.off = true;
    else if (x === '--discard-edits') p.discardEdits = true;
    else if (x === '--by') {
      if (rest[i + 1] !== 'owner') return { error: '--by takes only owner here' };
      i += 1;
    } else {
      const words = mayWords(rest[i + 1]);
      if (!words) return { error: MAY_NEEDS };
      p.may.push(...words);
      i += 1;
    }
  }
  if (mode !== 'remove' && !p.yes && (p.off || p.may.length || p.discardEdits)) return { error: '--off, --may and --discard-edits go with --yes; without it you are asked' };
  if (p.off && p.may.length) return { error: '--off gives no powers, so --may does not go with it' };
  return p;
}

/** The options that each take one value, from `args`: { <key>: value|null } or { error }. known: option to key. */
function parseValues(args, known) {
  const out = Object.fromEntries(Object.values(known).map((k) => [k, null]));
  for (let i = 0; i < args.length; i += 2) {
    const key = Object.hasOwn(known, args[i]) ? known[args[i]] : null;
    if (!key || out[key] !== null) return { error: `unexpected argument "${args[i]}"` };
    if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: `${args[i]} needs ${key === 'task' ? 'an id' : 'a value'}` };
    out[key] = args[i + 1];
  }
  return out;
}

/** new <name> --event <event> [--want "<text>"]: { mode, name, event, want } | { error }. */
function parseNewArgs([, name, ...rest]) {
  if (!name || name.startsWith('-')) return { error: 'plugins new needs a name' };
  const v = parseValues(rest, { '--event': 'event', '--want': 'want' });
  if (v.error) return v;
  if (!v.event) return { error: `plugins new needs --event with the event it runs on (${UH.EVENTS.join(', ')}, or one to watch, such as gate.finished)` };
  return { mode: 'new', name, event: v.event, want: v.want ?? '' };
}

/**
 * enable|disable <name> [--block] [--may <power>] [--decides <place> [--yes]] [--by owner]: { mode, name, block, may, decides,
 * yes } | { error }. The options only on enable. --by owner is for the push guard, as in FETCH_OPTIONS.
 */
function parseSampleArgs([mode, name, ...rest]) {
  if (!name || name.startsWith('-')) return { error: `hooks ${mode} needs the name of a plugin or a sample (${HC.SAMPLES.map((s) => s.name).join(', ')})` };
  const p = { mode, name, block: false, may: [], decides: null, yes: false };
  const places = require('../lib/pluginDecide.js').QUEUE_POINTS;
  for (let i = 0; i < rest.length; i += 1) {
    const x = rest[i];
    if (mode !== 'enable') return { error: `unexpected argument "${x}"` };
    if (x === '--block' && !p.block) p.block = true;
    else if (x === '--yes' && !p.yes) p.yes = true;
    else if (x === '--may') {
      const words = mayWords(rest[(i += 1)]);
      if (!words) return { error: MAY_NEEDS };
      p.may.push(...words);
    } else if (x === '--decides' && !p.decides) {
      p.decides = rest[(i += 1)];
      if (!places.includes(p.decides)) return { error: `--decides takes ${places.join(' or ')}` };
    } else if (x === '--by') {
      if (rest[(i += 1)] !== 'owner') return { error: '--by takes only owner here' };
    } else return { error: `unexpected argument "${x}"` };
  }
  if (p.yes && !p.decides) return { error: '--yes goes with --decides: it takes the place from the plugin that has it' };
  return p;
}

/** pair|unpair <name> [--may owner-answer] [--by owner]: { mode, name, may } | { error }. --by owner is for the push guard, as in FETCH_OPTIONS. */
function parsePairArgs([mode, name, ...rest]) {
  if (!name || name.startsWith('-')) return { error: `plugins ${mode} needs the name of a plugin` };
  const v = parseValues(rest, { '--by': 'by', ...(mode === 'pair' ? { '--may': 'may' } : {}) });
  if (v.error) return v;
  if (v.by !== null && v.by !== 'owner') return { error: '--by takes only owner here' };
  if (v.may != null && v.may !== PAIR_POWER) return { error: `--may takes only ${PAIR_POWER} here` };
  return { mode, name, may: v.may != null };
}

/** One installed plugin as lines: what it is, then what the user has to know. Never an env value. */
function pluginLines(p, record) {
  const events = [...p.events, ...p.laterEvents].join(', ') || 'none';
  const onFor = p.on.filter((e) => e !== UH.NO_EVENT).join(', ');
  const state = p.on.length ? `on${onFor && ` for ${onFor}`}` : 'off';
  const from = typeof record?.source === 'string' && p.source !== 'sample' ? [`    From ${record.source}${record.commit ? ` at ${record.commit}` : ''}`] : [];
  return [`  ${p.name} ${p.version}: ${p.title} (${p.source === 'sample' ? 'sample; ' : ''}events ${events}; ${state})`, ...from, ...HC.noticeLines(p).map((l) => `    ${l}`)];
}

/**
 * The arguments: { mode: 'help' } | { mode: 'list' } | { mode: 'test', event, task } |
 * { mode: 'testPlugin', name, event, task } | parseNewArgs' answer | { mode: 'enable'|'disable', name, block } | parseFetchArgs' answer | { mode: 'pair'|'unpair', name } | { error }.
 */
export function parseHooksArgs(args) {
  if (args[0] === 'help' || args.includes('--help') || args.includes('-h')) return { mode: 'help' };
  if (!args.length || args[0] === 'list') return args.length > 1 ? { error: `unexpected argument "${args[1]}"` } : { mode: 'list' };
  if (SWITCH.includes(args[0])) return parseSampleArgs(args);
  if (FETCH.includes(args[0])) return parseFetchArgs(args);
  if (args[0] === 'new') return parseNewArgs(args);
  if (PAIR.includes(args[0])) return parsePairArgs(args);
  if (args[0] === 'test' && PLUGIN_NAME.test(args[1] ?? '')) {
    const v = parseValues(args.slice(2), { '--event': 'event', '--task': 'task' });
    return v.error ? v : { mode: 'testPlugin', name: args[1], ...v };
  }
  if (args[0] !== 'test') return { error: `unknown subcommand "${args[0]}"` };
  const event = args[1];
  if (!event || event.startsWith('-')) return { error: 'hooks test needs an event' };
  if (!UH.EVENTS.includes(event)) return { error: `unknown event "${event}" (known: ${UH.EVENTS.join(', ')})` };
  let task = null;
  for (let i = 2; i < args.length; i += 1) {
    if (args[i] === '--task' && args[i + 1] && !args[i + 1].startsWith('-')) {
      task = args[i + 1];
      i += 1;
    } else return { error: args[i] === '--task' ? '--task needs an id' : `unexpected argument "${args[i]}"` };
  }
  return { mode: 'test', event, task };
}

/**
 * One line from the terminal. The end of the input (also Ctrl+C) counts as an empty answer, or as `closed`: where Enter alone
 * is a yes, the caller has to tell the two apart.
 */
async function askLine(question, { closed = '' } = {}) {
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await Promise.race([rl.question(question), new Promise((done) => rl.once('close', () => done(closed)))]);
  } finally {
    rl.close();
  }
}

const isYes = (answer) => /^(y|yes)$/i.test(answer.trim());

/**
 * The ticked powers after the user's answer. A number unticks, and Enter keeps the ticks. push-force and owner-answer are not
 * ticked, and only a "+" before the number ticks one: whoever writes every number to give nothing must not give those. null: not
 * understood, or no answer at all (`ask` gave null).
 */
async function askPowers(powers, ask) {
  const known = powers.filter((p) => p.known);
  if (!known.length) return [];
  const open = known.map((p, i) => (PF.isTicked(p) ? null : `+${i + 1} ticks ${p.power}`)).filter(Boolean).join(', ');
  const answer = (await ask(`Numbers to untick, with commas between (Enter keeps ${open ? `the ticks as shown, ${open}` : 'every tick'}): `))?.trim();
  if (answer === undefined) return null;
  const named = answer ? answer.split(',').map((x) => x.trim()) : [];
  if (named.some((x) => !/^\+?\d+$/.test(x) || Number(x) < 1 || Number(x) > known.length)) return null;
  const has = (sign, i) => named.some((x) => x.startsWith('+') === sign && Number(x) === i + 1);
  return known.filter((p, i) => (PF.isTicked(p) || has(true, i)) && !has(false, i)).map((p) => p.power);
}

const powersText = (may) => `Powers: ${may.join(', ') || 'none'}.`;

/**
 * `plugins enable`. In a terminal, a plugin that asks for a power or a place it does not have gives one question; an option that
 * names one is the answer already. Without a question the answer is a number, not a promise.
 */
function enableMain(p, { root, configFile, out, ask, interactive }) {
  const at = { root, configFile };
  const finish = (yes) => {
    const r = PF.turnOn(p.name, yes, at);
    for (const l of r.lines) out(l);
    return r.code;
  };
  const named = { block: p.block, may: p.may, decides: p.decides, over: p.yes || null };
  if (!interactive || p.may.length || p.decides) return finish(named);
  let open = null;
  try {
    open = PF.openAt(p.name, at);
  } catch {
    open = null; // error-ignored: turnOn reads the same config and says what is wrong with it
  }
  const rows = open ? PF.enableRows(open) : [];
  if (!rows.some((x) => x.known)) return finish(named);
  out(`${open.plugin.title} (${p.name}) asks for:`);
  for (const l of PF.powerLines(rows)) out(l);
  return askPowers(rows, (q) => ask(q, { closed: null })).then((ticked) => {
    if (ticked === null) {
      out('No answer, or one with a number that is not in the list. Nothing was changed.');
      return 1;
    }
    const place = rows.find((x) => x.place && ticked.includes(x.power))?.place ?? null;
    return finish({ block: p.block, may: ticked.filter((w) => w !== place?.point), decides: place?.point ?? null, over: place?.by ?? null });
  });
}

/** `plugins add`: the look, the one dialog, then the fetch. */
async function addMain(p, o) {
  const { out, ask, interactive, env } = o;
  const seen = await PF.lookUp(p.target, o);
  if (!seen.ok) {
    out(seen.line);
    return 1;
  }
  const { look } = seen;
  for (const l of PF.dialogLines(look, { env })) out(l);
  let choice = p.yes ? { on: !p.off, may: p.may } : null;
  if (!choice && !interactive) {
    out(`Nothing was added. There is no terminal to ask in: if you trust this source, add --yes${look.powers.some((x) => x.known) ? ', and name each power you give with --may' : ''} (--off adds it without turning it on).`);
    return 2;
  }
  if (!choice) {
    const may = look.cannotTurnOn ? [] : await askPowers(look.powers, ask);
    const on = look.cannotTurnOn ? '' : 'a = add and turn on, ';
    const answer = may === null ? '' : (await ask(`Do you trust this source? ${on}o = add only, Enter = no: `)).trim().toLowerCase();
    // Only an answer to the dialog approves its agent files. With --yes nobody was asked: helpers approve is the owner's click there.
    if (answer === 'a' && on) choice = { on: true, may, agents: true };
    else if (answer === 'o') choice = { on: false, may: [] };
    else {
      out(may === null ? 'That is no number in the list. Nothing was added.' : 'Nothing was added.');
      return 0;
    }
  }
  const r = await PF.addPlugin(look, choice, o);
  if (r.ok) for (const l of PF.leftOutLines(r.leftOut)) out(l);
  out(r.ok ? `Added ${r.name}. ${r.on ? `It is on. ${powersText(r.may)}` : `It is off and has no powers. Turn it on with: ravenseat plugins enable ${r.name}`}` : r.line);
  for (const l of r.reviewers ?? []) out(l);
  return r.ok ? 0 : 1;
}

/** `plugins update`: what is different, the new powers, then the yes. */
async function updateMain(p, o) {
  const { out, ask, interactive } = o;
  const plan = await PF.planUpdate(p.target, o);
  if (!plan.ok) {
    out(plan.line);
    return 1;
  }
  const unused = PF.unusedOptions(plan, p);
  if (plan.upToDate) {
    out(`${p.target} is up to date (${plan.look.source}${plan.look.commit ? ` at ${plan.look.commit}` : ''}).`);
    for (const l of unused.lines) out(l);
    return unused.missed ? 1 : 0;
  }
  for (const l of [...PF.updateLines(plan), ...unused.lines]) out(l);
  let { may, discardEdits } = p;
  if (!p.yes) {
    if (!interactive) {
      out('Nothing was updated. There is no terminal to ask in: add --yes, and name each new power you give with --may.');
      return 2;
    }
    may = await askPowers(plan.fresh, ask);
    if (may === null || !isYes(await ask(`Update ${p.target}${plan.edited ? ' and overwrite your changes' : ''}? [y/N] `))) {
      out('Nothing was updated.');
      return 0;
    }
    discardEdits = plan.edited; // the question named it
  }
  const r = await PF.applyUpdate(plan, { may, discardEdits, agents: !p.yes }, o);
  out(r.ok ? `Updated ${r.name} to ${plan.look.plugin.version}. It is ${r.on ? 'on' : 'off'}. ${powersText(r.may)}` : r.line);
  for (const l of r.reviewers ?? []) out(l);
  return r.ok ? 0 : 1;
}

/** `plugins remove`: asks only about an edited copy. */
async function removeMain(p, o) {
  const { out, ask, interactive } = o;
  const state = await PF.removeState(p.target, o);
  if (!state.ok) {
    out(state.line);
    return 1;
  }
  let { discardEdits } = p;
  if (state.edited && !discardEdits && interactive) discardEdits = isYes(await ask(`The files of ${p.target} are not as they were added. Delete them too? [y/N] `));
  const r = await PF.removePlugin(p.target, { discardEdits }, o);
  if (!r.ok) {
    out(r.line);
    return 1;
  }
  const folder = `${HC.HOOK_DIR}/${r.name}`;
  const files = r.stuck ? `Its folder could not be removed now: delete ${folder} yourself.` : r.kept ? `The files in ${folder} are not as they were added, so they are kept (--discard-edits deletes them).` : 'Its folder is removed.';
  out(`${r.name} is off and has no powers. ${files}`);
  for (const l of r.reviewers) out(l);
  return r.stuck ? 1 : 0;
}

/** `plugins new`: the files, then what to do next and the text for Claude. */
async function newMain(p, o) {
  const { out } = o;
  const r = await PC.createPlugin(p, o);
  if (!r.ok) {
    out(r.line);
    return 1;
  }
  out(`Made ${r.name} in ${r.folder} (${r.files.join(', ')}). It works as it is, and it is off.`);
  out(`Try it: ravenseat plugins test ${r.name}`);
  out(`Turn it on: ravenseat plugins enable ${r.name}`);
  for (const l of ['', 'To have Claude write the rest, give it this text:', '', ...r.claude.split('\n')]) out(l);
  return 0;
}

/** `plugins test <name>`: says that it is a real run, then runs it. */
async function testPluginMain(p, { out, cfg, root, env, queue }) {
  let task = null;
  if (p.task) {
    task = (queue?.tasks ?? []).find((t) => t.id === p.task) ?? null;
    if (!task) {
      out(`Unknown task ${p.task}.`);
      return 2;
    }
  }
  const plan = await PC.planTest(p.name, p, { root, hooks: cfg.hooks, env });
  if (plan.ok) out(plan.warning);
  const r = plan.ok ? await PC.testPlugin(p.name, { event: p.event, task }, { root, cfg, env }) : plan;
  for (const l of r.ok ? PC.testLines(r) : [r.line]) out(l);
  return r.ok && r.green ? 0 : 1;
}

/**
 * The command, testable without the CLI context.
 * @param {string[]} args the arguments after `hooks`
 * @param {{ cfg: object, root: string, queue?: object|null, out?: (line: string) => void, run?: Function,
 *   configFile?: string, trackHere?: string|null, env?: object, ask?: (question: string) => Promise<string>,
 *   interactive?: boolean, cwd?: string, io?: object }} o configFile and trackHere (the track branch the cwd is on) are
 *   read by the subcommands that change something, trackHere by a plugin's test too; env by the list and add (which names are set); ask, interactive (is
 *   there a terminal) by enable and pair too, cwd and io (pluginFetch.js: fetchImpl, fsImpl, write, limits) by add, update and remove
 * @returns {number | Promise<number>} the exit code (a promise for add, update, remove, new, pair, unpair, test with a plugin's
 *   name, and an enable that asks)
 */
export function hooksMain(args, { cfg, root, queue = null, out = (l) => console.log(l), run = null, configFile = null, folder = null, trackHere = null, env = process.env, ask = askLine, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY), cwd = process.cwd(), io = {} }) {
  const p = parseHooksArgs(args);
  if (p.error) {
    out(`${p.error}. ${USE}`);
    return 2;
  }
  if (p.mode === 'help') {
    for (const l of require('../usage/index.js').commandLines('hooks') ?? [USE]) out(l);
    return 0;
  }
  if (p.mode === 'testPlugin') {
    // A plugin's files are the agent's to write in a worktree, so its run is the owner's, as turning it on is.
    if (trackHere) {
      out(`ravenseat plugins test cannot be run from inside a track worktree (branch ${trackHere}); ask the owner (ravenseat question). Nothing was run.`);
      return 1;
    }
    return testPluginMain(p, { out, cfg, root, env, queue });
  }
  if (SWITCH.includes(p.mode) || FOLDER.includes(p.mode) || PAIR.includes(p.mode)) {
    // HOOKS-4: an agent never wires its own hooks; the owner does, from the main tree.
    if (trackHere) {
      out(`ravenseat ${SWITCH.includes(p.mode) ? 'hooks' : 'plugins'} ${p.mode} cannot be run from inside a track worktree (branch ${trackHere}); ask the owner (ravenseat question). Nothing was changed.`);
      return 1;
    }
    const file = configFile ?? path.join(root, 'queue.config.json');
    if (PAIR.includes(p.mode))
      return import('./pluginCommand.mjs').then((m) => m.pairMain(p, { root, folder: folder ?? require('../lib/queueConfig.js').dataFolder(), cfg, out, configFile: file, ask, interactive, named: interactive || p.may }));
    if (FOLDER.includes(p.mode)) return { add: addMain, update: updateMain, remove: removeMain, new: newMain }[p.mode](p, { root, configFile: file, folder, out, ask, interactive, cwd, io, env });
    if (p.mode === 'enable') return enableMain(p, { root, configFile: file, out, ask, interactive });
    const r = HC.disableSample(p.name, { root, configFile: file, write: PF.switchWriter(p.name, false, { root, configFile: file }).write });
    for (const l of r.lines) out(l);
    return r.code;
  }
  const { hooks, errors } = UH.readHooks(cfg);
  for (const e of errors) out(`CONFIG: ${e}`);
  if (p.mode === 'list') {
    const set = Object.entries(hooks).filter(([event]) => event !== UH.NO_EVENT); // no event runs those: they are listed as plugins
    if (!set.length) out('No user hooks set (hooks in queue.config.json). The contract: plugin/docs/queue/user-hooks.md.');
    for (const [event, list] of set)
      for (const h of list) out(`${event}: ${h.cmd.join(' ')} (timeout ${h.timeoutSec} s${UH.ASYNC_EVENTS.includes(event) ? ', async' : ''})`);
    const { plugins, problems } = HC.installedPlugins({ root, hooks: cfg.hooks, records: cfg.plugins, env });
    if (plugins.length) out('Installed plugins:');
    for (const x of plugins) for (const l of pluginLines(x, cfg.plugins?.[x.name])) out(l);
    for (const x of problems) out(`PLUGIN: ${x.line}`);
    // A folder without a manifest is no error: a hook set up by hand may keep its files in one.
    return errors.length || problems.some((x) => !x.missing) ? 1 : 0;
  }
  const list = hooks[p.event] ?? [];
  if (!list.length) {
    out(`No hook set for ${p.event}. Add one under hooks.${p.event} in queue.config.json.`);
    return 0;
  }
  let task = null;
  if (p.task) {
    task = (queue?.tasks ?? []).find((t) => t.id === p.task) ?? null;
    if (!task) {
      out(`Unknown task ${p.task}.`);
      return 2;
    }
  }
  const payload = UH.buildPayload(p.event, {
    projectRoot: root,
    baseBranch: cfg.baseBranch,
    ...PC.sampleData(p.event, { baseBranch: cfg.baseBranch, task, prefix: cfg.branchPrefix ?? 'queue/' }),
  });
  out(`Payload (${UH.SCHEMA}, ${task ? `task ${task.id}` : 'sample'}): ${JSON.stringify(payload)}`);
  let failed = 0;
  for (const r of UH.runAll(p.event, payload, { hooks, root, run })) {
    if (!r.ok) failed += 1;
    const state = r.refused ? 'REFUSED' : r.timedOut ? 'TIMEOUT' : r.junk ? 'JUNK OUTPUT (not one JSON object; ignored)' : `exit ${r.exit ?? '?'}`;
    out(`hook ${r.hook}: ${state} in ${r.durationSec} s`);
    if (r.refused) out(`  reason: ${r.refused}`);
    if (r.note) out(`  note: "${r.note}"`);
    if (r.ignored.length) out(`  ignored answer keys: ${r.ignored.join(', ')}`);
    for (const l of r.tail.slice(-10)) out(`  stderr | ${l}`);
  }
  return failed ? 1 : 0;
}

/**
 * `ravenseat hooks ...` from queue.mjs. The arguments are for a test: context (cli/context.mjs), trackBranchHere
 * (cli/settings.mjs), spawnReader (what starts the background reader) and anything hooksMain takes.
 * @returns {Promise<number>} the exit code, also set on the process
 */
export async function cmdHooks({ context = null, trackBranchHere = null, spawnReader = null, ...more } = {}) {
  const { a, CONFIG, KK, MAIN_TREE, read } = context ?? (await import('./context.mjs'));
  const args = a.slice(1);
  const branchHere = async () => (trackBranchHere ?? (await import('./settings.mjs')).trackBranchHere)();
  if (SWITCH.includes(args[0]) || FOLDER.includes(args[0]) || PAIR.includes(args[0])) {
    const trackHere = await branchHere();
    const code = await hooksMain(args, { cfg: CONFIG, root: path.resolve(MAIN_TREE), configFile: KK.configFile(), ...(!trackHere && [...PAIR, 'add', 'update', 'remove'].includes(args[0]) ? { folder: KK.dataFolder() } : {}), trackHere, ...more });
    // The first plugin that watches: the background reader starts now, not at the next queue command. queue.mjs does the
    // same after enable. One that already runs, or a plugin that does not watch, starts nothing.
    if (code === 0 && ['add', 'update', 'pair'].includes(args[0])) {
      const now = KK.config({ fresh: true });
      require('../lib/pluginPump.js').ensureReader({ root: now.root, folder: KK.dataFolder(), log: KK.timeLog(process.env, now), configFile: KK.configFile(), hooks: now.hooks, spawn: spawnReader });
    }
    process.exitCode = code;
    return code;
  }
  let queue = null;
  if (args.includes('--task')) {
    try {
      queue = read();
    } catch {
      queue = null;
    }
  }
  const trackHere = args[0] === 'test' ? await branchHere() : null;
  const code = await hooksMain(args, { cfg: CONFIG, root: path.resolve(MAIN_TREE), queue, trackHere, ...more });
  process.exitCode = code;
  return code;
}

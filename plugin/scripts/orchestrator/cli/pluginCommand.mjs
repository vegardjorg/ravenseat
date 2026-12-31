// =============================================================
// cli/pluginCommand.mjs: `ravenseat <plugin> <command> [args]`, a plugin's own commands (PLUGIN-CMD-1).
//
// A plugin lists them under `commands` in its ravenseat-plugin.json (lib/pluginManifest.js; the user's page is
// plugin/docs/queue/plugins.md). queue.mjs comes here from its one fallback, when no built-in word matched, so a built-in
// command never waits for the plugin list and never changes because of a plugin. A plugin that is off has no commands.
//
// The command is the user's own program in the foreground: it gets this terminal (stdin, output, Ctrl+C), the folder it was
// typed in and the arguments as typed, and its exit code is ours. So there is no time limit (wait-bounds.json). The
// environment is the user's own plus the plugin chain, as for a hook, so a plugin that watches is not sent what it caused.
// Used by: queue.mjs (the fallback), ravenseat.mjs (the help). Tested in
// tests/orchestrator/lib/__tests__/pluginCommand.test.ts and tests/orchestrator/__tests__/queueDispatch.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PM = require('../lib/pluginManifest.js');
const HELP = require('../lib/cliHelp.js');

/** Every plugin folder with its state, and the lines of those that could not be read. */
const readFolders = ({ root, hooks }) => {
  const { plugins, problems } = require('../lib/hookCatalog.js').installedPlugins({ root, hooks });
  return { plugins: plugins.filter((p) => p.source === 'folder'), problems };
};

/** The plugins that are on and have commands, for the help: [{ name, commands }]. */
export function pluginsWithCommands({ root, hooks }) {
  return readFolders({ root, hooks }).plugins.filter((p) => p.on.length && p.commands.length);
}

/** The command's process, with this terminal. The exit code, or 1 with a line when it could not start. */
function runCommand(plugin, command, args, { root, env, err, start }) {
  const at = `${plugin.name} ${command.name}`;
  const problem = PM.scriptProblem(root, plugin.name, command.script);
  if (problem) {
    err(`${at}: ${problem}`);
    return 1;
  }
  const [program, , ...own] = command.run;
  const script = path.join(root, ...PM.PLUGIN_DIR.split('/'), plugin.name, ...command.script.split('/'));
  const r = start(program, [script, ...own, ...args], { stdio: 'inherit', env: require('../lib/userHooks.js').chainEnv({ plugin: plugin.name }, env, root) });
  if (r.error) {
    err(`${at}: could not start ${program} (${r.error.code ?? r.error.message}). Is it installed and on your PATH?`);
    return 1;
  }
  // Ended by a signal: 128 and its number, as a shell says it.
  return r.status ?? 128 + (os.constants.signals[r.signal] ?? 0);
}

/**
 * `ravenseat <plugin> [<command> [args]]`, testable without a process.
 * @param {string[]} args the words as typed, the plugin's name first
 * @param {{ root: string, hooks?: object, cli?: string, env?: object, out?: (line: string) => void,
 *   err?: (line: string) => void, start?: Function }} o hooks: the config's hooks object; start: spawnSync (tests swap it)
 * @returns {number|null} the exit code; null when the first word is a built-in command or no plugin's name
 */
export function pluginMain([name, word, ...rest], o) {
  if (PM.builtInNames().has(name)) return null; // before o.root is read: a built-in name always wins
  const { root, hooks = {}, cli = 'ravenseat', env = process.env, out = (l) => console.log(l), err = (l) => console.error(l) } = o;
  // Fixed: no time limit, see the top of the file.
  const start = o.start ?? ((program, argv, options) => spawnSync(program, argv, options));
  const { plugins, problems } = readFolders({ root, hooks });
  const plugin = plugins.find((p) => p.name === name);
  if (!plugin) {
    const bad = problems.find((p) => p.folder === name && !p.missing);
    if (!bad) return null;
    err(bad.line);
    return 1;
  }
  if (!plugin.on.length) {
    err(`${name} is a plugin that is off, so it has no commands. Turn it on: ${cli} plugins enable ${name}`);
    return 1;
  }
  if (!plugin.commands.length) {
    err(`${name} is a plugin without commands.`);
    return 1;
  }
  const command = plugin.commands.find((c) => c.name === word);
  if (command) return runCommand(plugin, command, rest, { root, env, err, start });
  const asked = word === undefined || ['help', '--help', '-h'].includes(word);
  if (!asked) err(`${name} has no command "${word}".`);
  for (const l of [`${name} (${plugin.title}) has these commands:`, ...HELP.pluginLines([plugin], cli)]) (asked ? out : err)(l);
  return asked ? 0 : 1;
}

/**
 * `ravenseat plugins pair <name>` and `unpair <name>` (from cli/hooks.mjs, which refuses them in a track worktree; a plugin is
 * refused in lib/pluginActions.js). pair prints the code the owner sends to the bot; the core takes the sender as the paired user.
 * A plugin that asks for the power and does not have it gets it on a yes in the terminal; without one, the command is printed.
 * @param {{ mode: 'pair'|'unpair', name: string }} p
 * @param {{ root: string, folder: string, cfg: object, out: (line: string) => void, configFile?: string,
 *   ask?: (question: string) => Promise<string>, interactive?: boolean, named?: boolean }} o folder: the data folder; named:
 *   the power is on the line, or there is a terminal
 * @returns {number | Promise<number>} the exit code (a promise when it asks)
 */
export function pairMain({ mode, name }, { root, folder, cfg, out, configFile, ask, interactive = false, named = true }) {
  const IB = require('../lib/pluginInbox.js');
  const busy = 'Another process has the inbox now. Nothing was changed: try again.';
  if (mode === 'unpair') {
    const r = IB.unpair(folder, name);
    out(r.ok ? (r.was ? `${name} has no paired user now. Messages through it change nothing.` : `${name} had no paired user.`) : busy);
    return r.ok ? 0 : 1;
  }
  const plugin = readFolders({ root, hooks: cfg.hooks }).plugins.find((x) => x.name === name);
  if (!plugin) {
    out(`There is no plugin named ${name}. Nothing was changed.`);
    return 1;
  }
  const canTake = (hooks) => require('../lib/userHooks.js').readWatchers({ hooks }).watchers.some((w) => w.name === name && require('../lib/userHookPowers.js').hasPower(w.may, IB.WORD));
  const showCode = () => {
    const r = IB.pair(folder, name);
    out(r.ok ? `Send this code to the bot of ${name} within ${IB.PAIR_MS / 60_000} minutes, from your own account in a private chat: ${r.code}` : busy);
    if (r.ok) out('Whoever sends it can answer your questions and approve proposed tasks as you. Do not share it.');
    return r.ok ? 0 : 1;
  };
  const without = `${name} does not have the power ${IB.WORD} on a watched event, so it cannot take your messages.`;
  if (canTake(cfg.hooks)) {
    if (named) return showCode();
    // With no terminal the power is named on the line, and the push guard asks the owner about a line that names it.
    out(`Without a terminal, plugins pair needs --may ${IB.WORD}: whoever sends the code can answer as the owner, so Claude asks the owner first. Nothing was changed.`);
    return 2;
  }
  if (!plugin.wants.some((w) => w.power === IB.WORD)) {
    out(`${without} It does not ask for it either. Nothing was changed.`);
    return 1;
  }
  if (!interactive) {
    out(`${without} Nothing was changed. Give it with: ravenseat plugins enable ${name} --may ${IB.WORD}`);
    out(`Then run: ravenseat plugins pair ${name} --may ${IB.WORD}`);
    return 1;
  }
  const PF = require('../lib/pluginFetch.js');
  for (const l of PF.tryOpen(name, { root, configFile })?.warning ?? []) out(l);
  out(`${without} ${IB.WORD}: ${PF.POWER_TEXT[IB.WORD]}.`);
  return ask(`Give ${name} the power ${IB.WORD}${plugin.on.length ? '' : ' and turn it on'}? [y/N] `).then((answer) => {
    if (!/^(y|yes)$/i.test(answer.trim())) {
      out('Nothing was changed.');
      return 1;
    }
    const given = PF.turnOn(name, { may: [IB.WORD] }, { root, configFile });
    for (const l of given.lines) out(l);
    if (given.code !== 0) return given.code;
    if (canTake(require('../lib/stateFile.js').parseJson(fs.readFileSync(configFile, 'utf8')).hooks)) return showCode();
    out(`${name} watches no event the power counts on, so it cannot take your messages.`);
    return 1;
  });
}

/** Where the plugins of this project are and which are on: the main tree and its config, also from a track worktree. */
function here() {
  const roots = require('../lib/projectRoot.js');
  return { root: path.resolve(roots.roots().main), hooks: require('../lib/queueConfig.js').config().hooks, cli: roots.cliCommand() };
}

/** The plugins the help lists. Never throws: the help is shown without them. */
export function pluginsForHelp() {
  try {
    return pluginsWithCommands(here());
  } catch {
    return []; // error-ignored: `ravenseat plugins` says what is wrong
  }
}

/** `ravenseat help <plugin>` and `ravenseat <plugin> --help`: the exit code, or null when it is no plugin. */
export function pluginHelp(name) {
  return pluginMain([name, 'help'], here());
}

/**
 * The fallback in queue.mjs: runs the plugin command and ends with its exit code. Returns when the word is no plugin's name.
 * The words are read from process.argv, so a flag Ravenseat itself takes out (--owner-said) reaches the plugin too.
 */
export function cmdPlugin() {
  const code = pluginMain(process.argv.slice(2), here());
  if (code !== null) process.exit(code);
}

// machines 1.4.0: a Ravenseat plugin (plugin/docs/queue/plugins.md). Tasks on another machine of yours, over SSH.
//
// The one entry, but for the panels on the board (panel.mjs, run by the board itself). It only picks the file that does the work, and loads no other:
//   add, list, remove        setup.mjs
//   status, stop, sync, limit  control.mjs
//   a launch                 launch.mjs (RAVENSEAT_HOOK_EVENT=launch, for `ravenseat start <id> --machine <name>`)
//   the timer, machine.slept control.mjs sync, quiet: follows again what lost its follower. The cursor is printed here
// Each answers with an exit code and prints its own lines. The user's page: plugin/docs/machines.md.
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const COMMANDS = { add: 'setup.mjs', list: 'setup.mjs', remove: 'setup.mjs', status: 'control.mjs', stop: 'control.mjs', sync: 'control.mjs', limit: 'control.mjs' };

/** A file of this plugin, or null when this version does not have it. */
async function loadFile(name) {
  const file = new URL(name, import.meta.url);
  return fs.existsSync(fileURLToPath(file)) ? import(file.href) : null;
}

/**
 * @param {string[]} words the command and its arguments; none for a launch, an event or the timer
 * @param {{ env?: object, load?: (name: string) => Promise<object|null>, out?: (line: string) => void, err?: (line: string) => void }} [o]
 * @returns {Promise<number>} the exit code
 */
export async function main([command, ...args], { env = process.env, load = loadFile, out = (l) => console.log(l), err = (l) => console.error(l) } = {}) {
  const missing = (what) => {
    err(`machines: this version cannot ${what} yet. Update Ravenseat, then turn the plugin on again.`);
    return 1;
  };
  if (command !== undefined) {
    if (!Object.hasOwn(COMMANDS, command)) {
      err(`machines has no command "${command}". It has: ${Object.keys(COMMANDS).join(', ')}.`);
      return 2;
    }
    const file = await load(COMMANDS[command]);
    if (!file) return missing(`run "${command}"`);
    try {
      return await file[command](args);
    } catch (e) {
      err(`machines: ${e.message}`); // such as a damaged machine.json: one line that says what to do, no stack trace
      return 1;
    }
  }
  if (env.RAVENSEAT_HOOK_EVENT === 'launch') {
    const file = await load('launch.mjs');
    return file ? file.launch() : missing('start a task on another machine');
  }
  if (env.RAVENSEAT_HOOK_EVENT === 'decide') {
    err('machines: it does not decide the order or the number of tasks. It is only used by: ravenseat start <id> --machine <name>');
    return 1;
  }
  const file = await load('control.mjs');
  const code = file ? await file.sync([], { quiet: true }) : 0; // without it no task was ever sent: nothing to follow
  if (code === 0) out('{"cursor":0}'); // the place is not used: sync finds what to do in its own files
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));

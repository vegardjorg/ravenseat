#!/usr/bin/env node
// =============================================================
// ravenseat.mjs: one entry point for all the queue's scripts, so skills, agents and missions can say `ravenseat <...>` and work the
// same whether the scripts live in the project (vendored install) or in Claude Code's plugin folder (plugin install).
//
// Usage:
//   ravenseat <queue command> [args]     same as queue.mjs <queue command>, e.g. `ravenseat show`, `ravenseat fill --scratchpad <dir>`
//   ravenseat queue <command> [args]     the same, written out
//   ravenseat board [args]               queue-board.mjs
//   ravenseat takeover [args]            queue-takeover.mjs
//   ravenseat <script> [args]            <script>.mjs, e.g. `ravenseat prepare-track EX-1 --branch queue/EX-1 --scratchpad <dir>`
//   ravenseat <plugin> <command> [args]  a plugin's own command (cli/pluginCommand.mjs); a built-in name always wins
//   ravenseat help                       the key commands in groups (lib/cliHelp.js); in lite mode only the core loop
//   ravenseat help all                   every command
//   ravenseat help <command>             one queue command in full (usage/<command>.txt), or a script's header
//   ravenseat <command> --help           the same; nothing is started (the board prints its own help)
//   ravenseat help <topic>               a note that belongs to no single command (usage/topics/<topic>.txt)
//   ravenseat --version                  the plugin's version ("unknown" in a vendored copy without the plugin manifest)
//
// In a plugin, bin/ravenseat (and bin/ravenseat.cmd on Windows) calls this file; the plugin's bin/ folder is on the Bash tool's PATH.
// In a vendored install there is no `ravenseat` on PATH; there the command is `node scripts/orchestrator/ravenseat.mjs <...>`
// (install.mjs rewrites the skills and docs to that form). The project is found by lib/projectRoot.js, not by where
// this file lives.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELP = createRequire(import.meta.url)('./lib/cliHelp.js');
// WINHIDE-1: every process call from here on (a queue command runs in this process) defaults to windowsHide.
createRequire(import.meta.url)('./lib/hideWindows.cjs').installHideDefault();
// CDX-WAKE-1: the token of the local Codex server leaves the environment before anything is started (the wait mode's runner and
// the scripts below too). Only `wait` uses it, in this process.
createRequire(import.meta.url)('./lib/clients/codex/wake.js').takeAuth(process.env);

// Short names for scripts whose file name is long or starts with "queue-".
const ALIASES = HELP.ALIASES;
/** The wait runner's STALLED line (lib/waitMode.js stalledLine), the whole chunk: one line, run id, "Not green." at the end. */
const STALL_MARK = /^STALLED: [^\n]* \(run [a-z]+-[a-z0-9]+\) printed nothing for \d+ min; [^\n]*Not green\.\r?\n$/;

/** The scripts a user or agent may start (hooks are started by Claude Code, not by hand). */
function scripts() {
  return fs
    .readdirSync(HERE)
    .filter((f) => f.endsWith('.mjs') && !f.startsWith('hook-') && f !== 'ravenseat.mjs')
    .map((f) => f.slice(0, -'.mjs'.length))
    .sort();
}

/** Is the project in lite mode ("mode": "lite" in queue.config.json)? Any error reading it = full (the default). */
function liteMode() {
  try {
    const require = createRequire(import.meta.url);
    return require('./lib/liteMode.js').isLite(require('./lib/queueConfig.js').config());
  } catch {
    return false;
  }
}

let [first, ...rest] = process.argv.slice(2);
if (first === '--version' || first === '-v') {
  let version = 'unknown';
  try {
    version = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).version ?? version;
  } catch {
    /* a vendored copy has no plugin manifest */
  }
  console.log(`ravenseat ${version}`);
  process.exit(0);
}
// `ravenseat decide --help` asks about decide; running the command instead would answer something else, or change something.
// `ravenseat queue decide --help` is the same question about decide: `queue` is unwrapped first (B8-4). FRIC-CARDS-1: as
// the last word too (`ravenseat plan cleanup --help`), but only for a queue command, and never where the words belong to
// something else: heavy's command, relay's chat line, and anything after `--`.
// A script (prepush, takeover, setup) does not know --help and would do its work, so --help or -h anywhere before `--`
// prints its header, as `ravenseat help <script>` does. The ones in ANSWERS_HELP answer it themselves.
const ANSWERS_HELP = ['queue', 'queue-board'];
const scriptOf = (word) => ALIASES[word] ?? (scripts().includes(word) ? word : null);
const PASSES_WORDS_ON = ['heavy', 'relay'];
const isHelp = (word) => word === '--help' || word === '-h';
const asksHelp = (command, words) =>
  isHelp(words[0]) || (HELP.QUEUE_COMMANDS.includes(command) && !PASSES_WORDS_ON.includes(command) && !words.includes('--') && isHelp(words.at(-1)));
if (first === 'queue' && rest.length >= 2 && asksHelp(rest[0], rest.slice(1))) [first, ...rest] = rest;
if (first && first !== 'help') {
  const script = scriptOf(first);
  const own = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest;
  if (script ? !ANSWERS_HELP.includes(script) && own.some(isHelp) : asksHelp(first, rest)) [first, rest] = ['help', [first]];
}

if (!first || first === 'help' || first === '--help' || first === '-h') {
  // The short help and the suggestion are in lib/cliHelp.js; the usage text is one file per command in usage/
  // (usage/index.js), and the notes that belong to no single command are the topics in usage/topics/.
  // The plugins' own commands (PLUGIN-CMD-1) are in cli/pluginCommand.mjs.
  const USAGE = createRequire(import.meta.url)('./usage/index.js');
  const pluginCommands = () => import('./cli/pluginCommand.mjs');
  const what = rest[0];
  let lines;
  if (!what) lines = HELP.shortHelp('ravenseat', { lite: liteMode(), plugins: (await pluginCommands()).pluginsForHelp() });
  else if (what === 'all') {
    lines = HELP.fullHelp(USAGE.usageSource(), scripts(), 'ravenseat', { plugins: (await pluginCommands()).pluginsForHelp() });
    // The topics go before the last line (the internal scripts).
    lines.splice(lines.length - 1, 0, `Topics (ravenseat help <topic>): ${USAGE.topics().join(', ')}`, '');
  } else if (scriptOf(what)) {
    const source = fs.readFileSync(path.join(HERE, `${scriptOf(what)}.mjs`), 'utf8');
    lines = HELP.scriptHeader(source);
    // A header without the `// ===` line (cloud-go) is the comment at the top of the file.
    if (!lines.length) lines = HELP.scriptHeader(`// =\n${source.replace(/^#!.*\r?\n/, '')}`);
  } else lines = USAGE.commandLines(what) ?? USAGE.topicLines(what);
  if (!lines) {
    const code = (await pluginCommands()).pluginHelp(what);
    if (code !== null) process.exit(code);
    console.error(HELP.unknownCommandMessage(what, [...HELP.knownCommands(scripts()), ...USAGE.topics()]));
    process.exit(1);
  }
  console.log(lines.join('\n'));
  process.exit(0);
}

// A script name (or alias) runs that script; everything else is a queue.mjs command.
const name = scriptOf(first);
const file = path.join(HERE, `${name ?? 'queue'}.mjs`);
const args = name ? rest : [first, ...rest];

// PROJ-DIR-1: RAVENSEAT_PROJECT_DIR names another project than the one in use: one line on stderr, so --json stays JSON.
// A ravenseat command inside another one (the wait mode starts this file again) says nothing: the outer one did.
{
  const require = createRequire(import.meta.url);
  const note = process.env.RAVENSEAT_PROJECT_DIR && !require('./lib/waitMode.js').insideRun(process.env) ? require('./lib/projectRoot.js').projectDirNote() : null;
  if (note) console.error(note);
}

// queue.config.json exists but does not parse: a script stops here instead of running on the defaults (H3). A queue
// command is checked by queue.mjs itself (where `doctor` is exempt), also when it is named (`ravenseat queue doctor`,
// B8-4); `setup` is exempt (it never replaces the file).
if (name && name !== 'setup' && name !== 'queue') createRequire(import.meta.url)('./lib/queueConfig.js').stopIfConfigUnreadable();

// The wait mode for long calls (lib/waitMode.js): `gates`, `receive` and `merge` block for at most wait.blockSec (default
// 280 s, 170 s for a track, under the prompt cache's 5 minutes), and so does `heavy` from a track's worktree
// (HEAVY-WAIT-SLICES-1); a run not done by then goes on in a detached runner, and the call prints one RUNNING line with the exact next command (`<command> --wait <id>`) and the Bash timeout for it. Off for a terminal, with
// wait.blockSec 0 or QUEUE_WAIT=off (the runner sets it for the command it runs). `--wait <id>` always waits.
{
  const command = name === 'queue' ? args[0] : name ?? args[0];
  const commandArgs = name === 'queue' || !name ? args.slice(1) : args;
  const require = createRequire(import.meta.url);
  const W = require('./lib/waitMode.js');
  if (W.COMMANDS.includes(command)) {
    const QC = require('./lib/queueConfig.js');
    let cfg = {};
    let folder = null;
    try {
      cfg = QC.config();
      folder = QC.dataFolder();
    } catch {
      // error-ignored: the defaults, and the runs in the temp folder (lib/waitMode.js runsFolder)
    }
    // Only gates and heavy are a track's to run; receive and merge are the orchestrator's.
    const mainTree = command === 'gates' || command === 'heavy' ? W.mainTreeOf(process.cwd()) : null;
    const setup = W.setupFrom(cfg, process.env, { mainTree });
    if (W.wanted({ command, args: commandArgs, isTTY: !!process.stdout.isTTY, setup, track: mainTree !== null, inside: W.insideRun(process.env) })) {
      // WAIT-EXIT-1: a run that is still going is progress, not a failure (the app showed every exit 75 as a failed job).
      // The call prints RUNNING with the Next line and exits 0; QUEUE_WAIT_EXIT75=1 keeps the old code 75 for scripts that
      // loop on it. A stall (STALLED line) keeps 75: that one is not green and needs a look. (waitMode.js still returns 75.)
      const keep75 = process.env.QUEUE_WAIT_EXIT75 === '1';
      let stalled = false;
      const status = { running: false };
      const plainWrite = process.stdout.write;
      const write = plainWrite.bind(process.stdout);
      process.stdout.write = (chunk, ...rest) => {
        // AUD-B2-3 (claim 11a): only the runner's own line (lib/waitMode.js stalledLine, written as one chunk), never a
        // STALLED line in the run's output (gates.mjs prints its own, and a gate command can print anything).
        if (STALL_MARK.test(String(chunk))) stalled = true;
        return write(chunk, ...rest);
      };
      const code = await W.main({
        command,
        args: commandArgs,
        // GATE-WRAPPERS-1: a script (gates.mjs) is started by the runner itself; through this file again it only had one more
        // node process above it, waiting. An absolute path: lib/evidenceWitness.js reads the writer's script from it.
        childArgv: name && name !== 'queue' ? [file, ...args] : [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
        setup,
        cwd: process.cwd(),
        dataFolder: folder,
        cli: require('./lib/projectRoot.js').cliCommand(),
        status,
      });
      // status.running, not the code alone: a heavy command's own exit 75 is a red run and stays 75.
      if (code !== null) process.exit(status.running && !keep75 && !stalled ? 0 : code);
      process.stdout.write = plainWrite; // the heavy run could not start detached: it runs here, below
    }
  }
  process.env[W.INSIDE_ENV] = '1';
}

// A queue command runs in THIS process (review 2026-11-11, E2): a second node start cost about 100 ms or more on every
// command, and the orchestrator runs many per round. process.argv is set to what queue.mjs had as its own process
// ([node, queue.mjs, command, ...]), so every argv read in queue.mjs and cli/ sees the same as before. env, cwd and the
// stdio handles were inherited by the child, so they are the same here. The exit code is queue.mjs's own (process.exit,
// or 0 at the end), and an error that escapes it prints and exits 1, as the child did.
// The other scripts (board, prepare-track, gates, ...) still start as their own process: each is a separate program with
// its own exit handlers, signal handling and isMain check, and some run for a long time (the board server, gates).
if (file === path.join(HERE, 'queue.mjs')) {
  process.argv = [process.execPath, file, ...args];
  await import('./queue.mjs');
} else {
  // No outer timeout on purpose (LH-T6, wait-bounds.json): the command runs in the foreground and owns its budget
  // (gates.mjs its gate budget; the board server and `ravenseat wait` run for hours by design).
  const r = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' });
  if (r.error) {
    console.error(`ravenseat: could not start ${path.basename(file)}: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

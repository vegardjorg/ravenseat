// =============================================================
// clientPresence.js: is another client's program (codex, agy) installed? (SHELL-READ-FP-1, FR-168)
//
// Why: a long-running session keeps the PATH it started with, so a client installed after that looked missing though it
// is on the saved user PATH. A program that is not on this process's PATH is looked for on the saved user PATH (Windows:
// HKCU\Environment, read with reg.exe) and in the client's known install folder before it counts as missing. A saved
// PATH that cannot be read adds nothing: the answer is then as without it.
//
// CLIENTS-UI-1: clientRows gives the board one row per client (Settings > Other clients and the client choice on a task):
// its hooks, its open tasks, what its adapter says it can do (factsOf), the setup commands as text, and why a launch
// cannot work yet. presenceStates adds installed, restart, missing or unknown without blocking the server.
//
// Used by: cli/doctor.mjs (row `clients`), queue-board/api/settings.mjs, setup.mjs clientSetup (hostSetupHold),
// cli/orchestrator.mjs hostTakeoverLines (hooksSetUp).
// Tested in: tests/orchestrator/lib/__tests__/clientPresence.test.ts and boardClients.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { parseJson } = require('./stateFile.js');
const { onPath } = require('./userHooks.js');

/** The commands in the user's Codex hook file that run Ravenseat's bridge. */
function bridgeCommands({ env, home }) {
  const file = path.join(require('./clients/codex/setupApply.js').codexHome({ env, home }), require('./clients/codex/facts.js').HOOKS.file);
  if (!fs.existsSync(file)) return [];
  const list = (x) => (Array.isArray(x) ? x : []);
  return Object.values(parseJson(fs.readFileSync(file, 'utf8'))?.hooks ?? {})
    .flatMap(list)
    .flatMap((group) => list(group?.hooks))
    .map((h) => String(h?.command ?? ''))
    .filter((c) => c.replace(/\\+/g, '/').includes('/clients/codex/bridge.cjs'));
}

/**
 * Does the user's Codex hook file run Ravenseat's bridge? On Windows a line that starts with a quoted path is a text in
 * PowerShell and starts nothing (clients/codex/setupPlan.js buildHookPlan), so one such line means the guards are not set up.
 */
function codexHooks({ env, home, platform = process.platform }) {
  const commands = bridgeCommands({ env, home });
  return commands.length > 0 && !(platform === 'win32' && commands.some((c) => /^\s*["']/.test(c)));
}

/**
 * Is a part of the Codex setup still there: a hook line of ours that starts nothing, its rule file, or its block in an
 * instruction file? An undo puts the hook file back first (setupApply.js undoApply), so one that stopped halfway leaves
 * the last two without the hooks.
 */
function codexLeft({ env, home }) {
  if (bridgeCommands({ env, home }).length) return true;
  const { codexHome, RULES, INSTRUCTIONS, BLOCK } = require('./clients/codex/setupApply.js');
  const dir = codexHome({ env, home });
  if (fs.existsSync(path.join(dir, ...RULES.file))) return true;
  return Object.values(INSTRUCTIONS).map((n) => path.join(dir, n)).some((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(BLOCK.begin));
}

/** Is Ravenseat's plugin, with its hook file, in one of the two folders the Antigravity setup installs to? */
function antigravityHooks({ home, projectRoot }) {
  const bases = Object.values(require('./clients/antigravity/packageBuild.js').installBases({ projectRoot, home }));
  const { hooks } = require('./clients/antigravity/facts.js').PLUGIN_LAYOUT;
  return bases.some((base) => fs.existsSync(path.join(base, 'ravenseat', hooks)));
}

/**
 * Per hand-run client: its program, and where its installer puts it on Windows (an environment variable and a folder).
 * For the board: its name, the provider its work is sent to, whether Ravenseat's hooks are set up, and (`left`) whether
 * another part of a setup is there without them. `hostSwitch`: setting it up as the orchestrator waits for clients.hostSetup.
 */
const PROGRAMS = {
  codex: {
    bin: require('./clients/codex/facts.js').FLAGS.bin,
    folder: ['APPDATA', 'npm'],
    name: 'Codex',
    provider: 'OpenAI',
    hooks: codexHooks,
    left: codexLeft,
    fault: (o) => require('./clients/codex/index.js').sandboxFault(o),
  },
  antigravity: {
    bin: require('./clients/antigravity/facts.js').CLI_FLAGS.bin,
    folder: ['LOCALAPPDATA', 'agy', 'bin'],
    name: 'Antigravity',
    provider: 'Google',
    hooks: antigravityHooks,
    hostSwitch: true,
  },
};

/** An environment variable by its name in any case (Windows). */
const envOf = (env, name) => env[name] ?? env[Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())];

/** The Path value in `reg query` output with its %NAMES% filled in, or null. */
function parseSavedPath(text, env) {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(\S.*?)\s*$/im.exec(String(text ?? ''));
  return m ? m[1].replace(/%([^%;]+)%/g, (all, name) => envOf(env, name) ?? all) : null;
}

/** The reg.exe that Windows itself has, and the arguments that print the saved user PATH. */
function regQuery(env) {
  const root = envOf(env, 'SystemRoot');
  return [root ? path.join(root, 'System32', 'reg.exe') : 'reg.exe', ['query', 'HKCU\\Environment', '/v', 'Path']];
}

/** The user PATH saved in the registry, which a new session gets; null when it cannot be read or is not Windows. */
function savedUserPath(env = process.env, platform = process.platform, runFile = execFileSync) {
  if (platform !== 'win32') return null;
  try {
    return parseSavedPath(runFile(...regQuery(env), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }), env);
  } catch {
    return null; // error-ignored: no saved PATH to look in, so the check answers as it did without one
  }
}

/**
 * savedUserPath without blocking, for the board's server. It rejects when reg.exe cannot run or is too slow, so the
 * caller can say "unknown"; exit code 1 is reg's answer for a user with no saved PATH, which is null.
 * @returns {Promise<string|null>}
 */
function readSavedPath(env = process.env, platform = process.platform, runFile = execFile) {
  if (platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    runFile(...regQuery(env), { encoding: 'utf8', timeout: 5000, windowsHide: true }, (e, text) => {
      if (!e) resolve(parseSavedPath(text, env));
      else if (e.code === 1) resolve(null);
      else reject(e);
    });
  });
}

/**
 * Where a client's program is: `path` (this session's PATH), `saved` (only the saved user PATH), `folder` (only the known
 * install folder) or `missing`.
 * @param {'codex'|'antigravity'} client
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, savedPath?: () => string | null }} [o]
 * @returns {{ bin: string, where: 'path'|'saved'|'folder'|'missing', dir: string | null }}
 */
function presence(client, { env = process.env, platform = process.platform, savedPath = () => savedUserPath(env, platform) } = {}) {
  const { bin, folder } = PROGRAMS[client];
  if (onPath(bin, env, platform)) return { bin, where: 'path', dir: null };
  const inDir = (dir) => onPath(bin, { ...env, PATH: dir }, platform);
  const saved = String(savedPath() ?? '').split(path.delimiter).filter(Boolean).find(inDir);
  if (saved) return { bin, where: 'saved', dir: saved };
  const root = platform === 'win32' ? envOf(env, folder[0]) : null;
  const known = root ? path.join(root, ...folder.slice(1)) : null;
  if (known && inDir(known)) return { bin, where: 'folder', dir: known };
  return { bin, where: 'missing', dir: null };
}

/**
 * doctor's row for one client (never WARN or FAIL: another client is optional). `fault` is what its adapter says is wrong
 * with an installed one, with what helps, in one line (CDX-REVIEW-SANDBOX-1: Codex's sandbox does not start). `o.fault`:
 * that answer when doctorRows has it already, since asking can start the program.
 */
function doctorRow(client, o = {}) {
  const p = presence(client, o);
  const row = (status, message, fix = null) => ({ status, name: 'clients', message, fix });
  if (p.where === 'path') {
    const on = `${p.bin} is on PATH (client ${client})`;
    const fault = o.fault ?? PROGRAMS[client].fault?.(o);
    return fault ? row('INFO', `${on}, but ${fault}`) : row('OK', on);
  }
  if (p.where === 'saved') return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir}, on the saved user PATH)`, 'restart Claude Code and its terminal');
  if (p.where === 'folder')
    return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir})`, 'restart Claude Code and its terminal; if it is still not found, put that folder on your PATH');
  return row('INFO', `${p.bin} (client ${client}) is not found on PATH, and tasks name that client`, `install ${client}, or give the tasks another client`);
}

/** How many unfinished tasks are the client's: they name it, or name none while it is the host. */
function openTasks(client, tasks) {
  const { clientOf } = require('./taskFields.js');
  const host = require('./clients/index.js').currentHost();
  return (tasks ?? []).filter((o) => o && o.status !== 'done' && o.status !== 'cancelled' && (clientOf(o) ?? host) === client).length;
}

/** The hand-run clients in use: an unfinished task names it, or its autoLaunch is on. */
function clientsInUse(tasks, config) {
  return Object.keys(PROGRAMS).filter((c) => openTasks(c, tasks) > 0 || config?.clients?.[c]?.autoLaunch === true);
}

/**
 * doctor's rows: one per client in use, and for a client that only a route names (the setting clientRoutes, or an open
 * task's client_routes), or that leads the queue (`host`), one when it has a fault: its reviewers meet that fault too.
 */
function doctorRows(tasks, config, { host = require('./clients/index.js').currentHost(), ...o } = {}) {
  const used = clientsInUse(tasks, config);
  const maps = [config?.clientRoutes, ...(tasks ?? []).filter((t) => t && t.status !== 'done' && t.status !== 'cancelled').map((t) => t.client_routes)];
  const routed = new Set([host, ...maps.flatMap((m) => Object.values(m ?? {})).map((v) => String(v?.client ?? v).trim().toLowerCase())]);
  const only = Object.keys(PROGRAMS)
    .filter((c) => routed.has(c) && !used.includes(c))
    .map((c) => [c, PROGRAMS[c].fault?.(o)])
    .filter(([, fault]) => fault);
  return [...used.map((c) => doctorRow(c, o)), ...only.map(([c, fault]) => doctorRow(c, { ...o, fault }))];
}

/**
 * Per client: `installed`, `restart` (installed, but not on this process's PATH), `missing`, or `unknown` when it was not
 * found and the saved PATH could not be read.
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, readSaved?: () => Promise<string|null> }} [o]
 * @returns {Promise<Record<string, { state: string, dir: string|null }>>}
 */
async function presenceStates({ env = process.env, platform = process.platform, readSaved = () => readSavedPath(env, platform) } = {}) {
  let saved = null;
  let failed = false;
  try {
    saved = await readSaved();
  } catch {
    failed = true; // a client that is not found elsewhere is then unknown, never "not installed"
  }
  const stateOf = { path: 'installed', saved: 'restart', folder: 'restart', missing: failed ? 'unknown' : 'missing' };
  return Object.fromEntries(
    Object.keys(PROGRAMS).map((client) => {
      const p = presence(client, { env, platform, savedPath: () => saved });
      return [client, { state: stateOf[p.where], dir: p.dir }];
    }),
  );
}

/**
 * What a client can do now, in words, from its adapter alone. `status` is the line that must stay in sight: null once
 * the adapter is not read-only and every `...Verified` flag in its readiness is true (no such flag: not tested).
 * @returns {{ status: string|null, limits: string[] }}
 */
function factsOf(adapter) {
  const readOnly = adapter.readOnlyOnly === true;
  const flags = Object.entries(adapter.readiness ?? {}).filter(([k]) => k.endsWith('Verified'));
  const tested = flags.length > 0 && flags.every(([, v]) => v === true);
  const status = [readOnly ? 'read-only' : null, tested ? null : 'not tested in a real session'].filter(Boolean).join(', ');
  return {
    status: status ? status[0].toUpperCase() + status.slice(1) : null,
    limits: [
      readOnly ? 'Read-only tasks only: it hands in a report and changes no files.' : null,
      adapter.capabilities?.resume ? null : 'No fix rounds: a follow-up is a new run.',
      adapter.capabilities?.usage ? null : 'No cost figures: its token use is not measured.',
    ].filter(Boolean),
  };
}

/** Why the client cannot take a task, per class and per delivery (a task's own delivery wins); a missing key: it can. */
function refusalsOf(client) {
  const { canDeliver } = require('./clients/index.js');
  const { deliveryOf, DELIVERIES } = require('./taskFields.js');
  const { name } = PROGRAMS[client];
  const pick = (field, keys, what) =>
    Object.fromEntries(
      keys
        .filter((k) => !canDeliver(client, deliveryOf({ [field]: k })))
        .map((k) => [k, `${name} is read-only here, so it cannot take ${what(k)}: it would write a report and change no files.`]),
    );
  return {
    byClass: pick('class', Object.keys(require('./queueLogic.js').WEIGHT), (k) => `class ${k}, which changes files`),
    byDelivery: pick('delivery', DELIVERIES, (k) => `a task that delivers ${k}`),
  };
}

/** Are Ravenseat's hooks set up for the client: true, false, or null when that cannot be read. */
function hooksSetUp(client, { env = process.env, home = os.homedir(), projectRoot, platform }) {
  try {
    return PROGRAMS[client].hooks({ env, home, projectRoot, platform });
  } catch {
    return null; // error-ignored: a broken hook file; the board says it could not be read
  }
}

/** May an earlier setup be there to undo: its hooks, or a part a halfway undo left? A file that cannot be read may be one. */
function setupLeft(client, hooks, { env = process.env, home = os.homedir() }) {
  if (hooks !== false) return true;
  try {
    return PROGRAMS[client].left?.({ env, home }) ?? false;
  } catch {
    return true; // error-ignored: not known, so the undo command is shown
  }
}

/**
 * May the client be set up as the orchestrator? Codex always (SELF-SETUP-1). One with `hostSwitch` only when
 * clients.hostSetup is an explicit true, as for autoLaunch.
 */
const hostSetupOn = (client, config) => !PROGRAMS[client].hostSwitch || config?.clients?.hostSetup === true;

/**
 * HOST-SETUP-OFF-1: what `ravenseat setup --client <id>` says while clients.hostSetup holds that client, and whether it stops
 * there. Null when it may be set up, for an undo (the owner can always take a setup away) and for a client that is not one of
 * these (a usage error). Who may --apply or undo is not asked here: approval/hostOwner.js refuses both under another client.
 * @param {string[]} args  the setup arguments
 * @returns {{ line: string, stop: boolean } | null} stop: an --apply that must write nothing
 */
function hostSetupHold(args, config) {
  const client = args[args.indexOf('--client') + 1];
  if (!Object.hasOwn(PROGRAMS, client ?? '') || hostSetupOn(client, config) || args.includes('--undo')) return null;
  return {
    line: `setup --client ${client}: ${PROGRAMS[client].name} as the orchestrator is not finished and has not been tried in a real run yet, so --apply writes nothing. To turn it on, set clients.hostSetup to true in queue.config.json. An earlier setup stays as it is and is not refreshed after a plugin update; to take it away, add --undo <id> --apply, with the id it printed.`,
    stop: args.includes('--apply') && !args.includes('--dry'),
  };
}

/**
 * The board's rows, one per client. Reads a few small files and starts nothing; `states` (presenceStates) adds whether
 * each one is installed. The commands are text to copy: nothing here or on the board runs them. For a client that
 * clients.hostSetup holds, only the undo is sent.
 * @param {{ tasks: object[], config: object, projectRoot: string, cli: string, configFile: string, states?: object|null,
 *   env?: NodeJS.ProcessEnv, home?: string, platform?: string }} o
 */
function clientRows({ tasks, config, projectRoot, cli, configFile, states = null, env, home, platform }) {
  const inUse = clientsInUse(tasks, config);
  return Object.entries(PROGRAMS).map(([id, p]) => {
    const on = { ...config, clients: { ...config?.clients, [id]: { ...config?.clients?.[id], autoLaunch: true } } };
    const setup = `${cli} setup --client ${id}`;
    const hooks = hooksSetUp(id, { env, home, projectRoot, platform });
    return {
      id,
      name: p.name,
      provider: p.provider,
      bin: p.bin,
      state: states?.[id]?.state ?? null,
      dir: states?.[id]?.dir ?? null,
      hooks,
      setupLeft: setupLeft(id, hooks, { env, home }),
      openTasks: openTasks(id, tasks),
      used: inUse.includes(id),
      facts: factsOf(require('./clients/index.js').clientFor(id)),
      refuses: refusalsOf(id),
      // Asked as if the switch were on, with the class a read-only client takes: what is left is the launcher.
      launchBlock: require('./clientLaunch.js').launchable({ client: id, class: 'U' }, on).why,
      configFile,
      hostSetup: hostSetupOn(id, config),
      commands: { ...(hostSetupOn(id, config) ? { dry: setup, apply: `${setup} --apply` } : {}), undo: `${setup} --undo <id> --apply` },
    };
  });
}

module.exports = { presence, savedUserPath, readSavedPath, parseSavedPath, doctorRow, doctorRows, clientsInUse, presenceStates, factsOf, hooksSetUp, hostSetupHold, clientRows };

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
// CLIENT-SIGNIN-1: signInRows says for doctor whether each client in use is signed in.
//
// Used by: cli/doctor.mjs (rows `clients` and `sign-in`), queue-board/api/settings.mjs, cli/orchestrator.mjs hostTakeoverLines (hooksSetUp),
// cli/tasks.mjs (initNext), and the setup of each client in clients/ (setupNext).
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

/** Is Ravenseat's plugin, with its hook file, in one of the two folders the Antigravity setup installs to? */
function antigravityHooks({ home, projectRoot }) {
  const bases = Object.values(require('./clients/antigravity/packageBuild.js').installBases({ projectRoot, home }));
  const { hooks } = require('./clients/antigravity/facts.js').PLUGIN_LAYOUT;
  return bases.some((base) => fs.existsSync(path.join(base, 'ravenseat', hooks)));
}

/**
 * Per hand-run client: its program, and where its installer puts it on Windows (an environment variable and a folder).
 * For the board: its name, the provider its work is sent to, and whether Ravenseat's hooks are set up. `start`: how a session
 * that leads the queue is started (setupNext, initNext).
 */
const PROGRAMS = {
  codex: {
    bin: require('./clients/codex/facts.js').FLAGS.bin,
    folder: ['APPDATA', 'npm'],
    name: 'Codex',
    start: 'start Codex with ravenseat open-codex',
    provider: 'OpenAI',
    hooks: codexHooks,
    fault: (o) => require('./clients/codex/index.js').sandboxFault(o),
  },
  antigravity: {
    bin: require('./clients/antigravity/facts.js').CLI_FLAGS.bin,
    folder: ['LOCALAPPDATA', 'agy', 'bin'],
    name: 'Antigravity',
    start: 'start agy in the project',
    provider: 'Google',
    hooks: antigravityHooks,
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

/** The folder a client's installer puts its program in (Windows), or null. */
function knownFolder({ folder }, env, platform) {
  const root = platform === 'win32' ? envOf(env, folder[0]) : null;
  return root ? path.join(root, ...folder.slice(1)) : null;
}
const foldersOf = (saved) => String(saved ?? '').split(path.delimiter).filter(Boolean);

/**
 * ROUTE-RESTART-1: the folders outside this process's PATH where a client's program can be, in the order of presence: those of
 * the saved user PATH, then its installer's. [] for a program that is no client's here.
 * @param {string} bin the program's name @param {Parameters<typeof presence>[1]} [o]
 */
function foldersOutsidePath(bin, { env = process.env, platform = process.platform, savedPath = () => savedUserPath(env, platform) } = {}) {
  const program = Object.values(PROGRAMS).find((p) => p.bin === bin);
  return program ? [...foldersOf(savedPath()), knownFolder(program, env, platform)].filter(Boolean) : [];
}

/**
 * Where a client's program is: `path` (this session's PATH), `saved` (only the saved user PATH), `folder` (only the known
 * install folder) or `missing`.
 * @param {'codex'|'antigravity'} client
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, savedPath?: () => string | null }} [o]
 * @returns {{ bin: string, where: 'path'|'saved'|'folder'|'missing', dir: string | null }}
 */
function presence(client, { env = process.env, platform = process.platform, savedPath = () => savedUserPath(env, platform) } = {}) {
  const { bin } = PROGRAMS[client];
  if (onPath(bin, env, platform)) return { bin, where: 'path', dir: null };
  const inDir = (dir) => onPath(bin, { ...env, PATH: dir }, platform);
  const saved = foldersOf(savedPath()).find(inDir);
  if (saved) return { bin, where: 'saved', dir: saved };
  const known = knownFolder(PROGRAMS[client], env, platform);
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
  if (p.where === 'saved') return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir}, on the saved user PATH)`, 'restart the program you run the queue from, and its terminal');
  if (p.where === 'folder')
    return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir})`, 'restart the program you run the queue from, and its terminal; if it is still not found, put that folder on your PATH');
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

/** The clients a route names: the setting clientRoutes, or an open task's client_routes. */
function routedClients(tasks, config) {
  const maps = [config?.clientRoutes, ...(tasks ?? []).filter((t) => t && t.status !== 'done' && t.status !== 'cancelled').map((t) => t.client_routes)];
  return maps.flatMap((m) => Object.values(m ?? {})).map((v) => String(v?.client ?? v).trim().toLowerCase());
}

/** The command that signs each client in, and its name in doctor's sign-in row. */
const SIGN_IN_WITH = { claude: ['Claude Code', 'claude auth login'], codex: ['Codex', 'codex login'], antigravity: ['Antigravity', 'agy login'] };

/**
 * doctor's sign-in rows (CLIENT-SIGNIN-1): one per client in use, one a route names, and the one that leads (`host`), asked
 * with Routing's own check (lib/routeTable.js askSignedIn). WARN only for a client that leads or has an open task. The row
 * never holds what the client answered. The other options are for tests.
 */
async function signInRows(tasks, config, {
  clients = require('./clients/index.js'),
  host = clients.currentHost(),
  find = (bin, o) => require('./advReview.js').findProgram(bin, o),
  signedIn = require('./routeTable.js').askSignedIn,
} = {}) {
  const needed = (id) => id === host || openTasks(id, tasks) > 0;
  const used = new Set([...clientsInUse(tasks, config), ...routedClients(tasks, config)]);
  const rowOf = async (id) => {
    const [name, command] = SIGN_IN_WITH[id];
    const row = (status, message, fix = null) => ({ status, name: 'sign-in', message, fix });
    const unsure = (why) => row('INFO', `cannot tell if ${name} is signed in: ${why}`);
    let answer = null;
    try {
      const { program, script } = clients.clientFor(id).helper;
      const found = find(program, { script });
      if (!found) return unsure('its program was not found');
      answer = await signedIn(id, found);
    } catch {
      answer = null; // error-ignored: the row says that it cannot be told
    }
    if (answer === true) return row('OK', `${name} is signed in`);
    if (answer === false) return row(needed(id) ? 'WARN' : 'INFO', `${name} is not signed in, so work it is given stops at once`, `run this in your own terminal: ${command}`);
    return { ...unsure('it gave no clear answer in time, or a key in a variable is set'), fix: `if its work stops at once, run this in your own terminal: ${command}` };
  };
  return Promise.all(Object.keys(SIGN_IN_WITH).filter((id) => needed(id) || used.has(id)).map(rowOf));
}

/**
 * doctor's rows: one per client in use, and for a client that only a route names, or that leads the queue (`host`), one when
 * it has a fault: its reviewers meet that fault too.
 */
function doctorRows(tasks, config, { host = require('./clients/index.js').currentHost(), ...o } = {}) {
  const used = clientsInUse(tasks, config);
  const routed = new Set([host, ...routedClients(tasks, config)]);
  const only = Object.keys(PROGRAMS)
    .filter((c) => routed.has(c) && !used.includes(c))
    .map((c) => [c, PROGRAMS[c].fault?.(o)])
    .filter(([, fault]) => fault);
  return [...used.map((c) => doctorRow(c, o)), ...only.map(([c, fault]) => doctorRow(c, { ...o, fault }))];
}

/**
 * Per client: `installed`, `restart` (installed, but not on this process's PATH: lib/advReview.js findProgram looks in `dir` too), `missing`, or `unknown` when it was not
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

/** Does presenceStates look for this client's program? */
const looksFor = (client) => Object.hasOwn(PROGRAMS, client);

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

/** "start Codex with ..., or start agy ..., and ask it to take over the queue", for the clients given. */
const startWith = (clients) => `${clients.map((c) => PROGRAMS[c].start).join(', or ')}${clients.length > 1 ? ',' : ''} and ask it to take over the queue.`;

/**
 * The last line of a `setup --client <client> --apply` that worked. `files`: it wrote the project's queue files; `data`: the
 * project's data folder, where ravenseat init makes the queue.
 */
function setupNext(client, { data, files = false }) {
  const steps = [
    files ? 'commit the new project files, ' : '',
    fs.existsSync(path.join(data, 'queue.json')) ? '' : 'run ravenseat init (the project has no queue yet) and commit what it changes, then ',
  ].join('');
  return `Next: ${steps}${startWith([client])}`;
}

/** Is the project set up for Claude Code: a CLAUDE file imports the queue's rules, or its settings name Ravenseat? */
function claudeSetUp(projectRoot) {
  const read = (...rel) => {
    try {
      return fs.readFileSync(path.join(projectRoot, ...rel), 'utf8');
    } catch {
      return ''; // error-ignored: no such file, so it sets nothing up
    }
  };
  const line = require('./projectRoot.js').importLine(projectRoot);
  return (
    ['CLAUDE.md', 'CLAUDE.local.md'].some((f) => read(f).split(/\r?\n/).some((l) => l.trim() === line)) ||
    ['settings.json', 'settings.local.json'].some((f) => /ravenseat|scripts\/orchestrator\//.test(read('.claude', f)))
  );
}

/**
 * The next step `ravenseat init` prints, by what is set up: no host is recorded before the first takeover. Null in full mode
 * when no other client is set up, as before.
 */
function initNext({ cli, lite, projectRoot, env, home, platform }) {
  const others = Object.keys(PROGRAMS).filter((c) => hooksSetUp(c, { env, home, projectRoot, platform }) === true);
  const add = lite ? `${cli} add "<what you want done>", then ` : '';
  if (others.length && !claudeSetUp(projectRoot)) return `Next: ${add}${startWith(others)}`;
  if (!lite) return null;
  return `Next: ${add}/ravenseat:queue (or ${cli} fill) to start it.${others.length ? ` Or ${startWith(others)}` : ''}`;
}

/**
 * The board's rows, one per client. Reads a few small files and starts nothing; `states` (presenceStates) adds whether
 * each one is installed. The commands are text to copy: nothing here or on the board runs them.
 * @param {{ tasks: object[], config: object, projectRoot: string, cli: string, configFile: string, states?: object|null,
 *   env?: NodeJS.ProcessEnv, home?: string, platform?: string }} o
 */
function clientRows({ tasks, config, projectRoot, cli, configFile, states = null, env, home, platform }) {
  const inUse = clientsInUse(tasks, config);
  return Object.entries(PROGRAMS).map(([id, p]) => {
    const on = { ...config, clients: { ...config?.clients, [id]: { ...config?.clients?.[id], autoLaunch: true } } };
    const setup = `${cli} setup --client ${id}`;
    return {
      id,
      name: p.name,
      provider: p.provider,
      bin: p.bin,
      state: states?.[id]?.state ?? null,
      dir: states?.[id]?.dir ?? null,
      hooks: hooksSetUp(id, { env, home, projectRoot, platform }),
      openTasks: openTasks(id, tasks),
      used: inUse.includes(id),
      facts: factsOf(require('./clients/index.js').clientFor(id)),
      refuses: refusalsOf(id),
      // Asked as if the switch were on, with the class a read-only client takes: what is left is the launcher.
      launchBlock: require('./clientLaunch.js').launchable({ client: id, class: 'U' }, on).why,
      configFile,
      commands: { dry: setup, apply: `${setup} --apply`, undo: `${setup} --undo <id> --apply` },
    };
  });
}

module.exports = { presence, foldersOutsidePath, savedUserPath, readSavedPath, parseSavedPath, doctorRow, doctorRows, signInRows, clientsInUse, presenceStates, looksFor, factsOf, hooksSetUp, setupNext, initNext, clientRows };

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
const { onPath } = require('./userHooks.js');
const { CLIENTS } = require('./clients/table.js');

/**
 * The clients whose program is looked for (clients/table.js `program`), each with its bin and folder beside its other facts.
 * Made on every call: the user's own agents (clients.<id>.acp) can change while the board's server runs.
 */
const programs = () =>
  Object.fromEntries(
    Object.entries(CLIENTS)
      .filter(([, c]) => c.program)
      .map(([id, c]) => [id, { ...c, ...c.program }]),
  );

const adapterOf = (client) => require('./clients/index.js').clientFor(client);
/** What the client's adapter says is wrong with an installed one, or nothing. It can start the program. */
const faultOf = (client, o) => adapterOf(client).sandboxFault?.(o);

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

/** The folder a client's installer puts its program in (Windows), or null. None is known for an agent the user added. */
function knownFolder({ folder }, env, platform) {
  const root = folder && platform === 'win32' ? envOf(env, folder[0]) : null;
  return root ? path.join(root, ...folder.slice(1)) : null;
}
const foldersOf = (saved) => String(saved ?? '').split(path.delimiter).filter(Boolean);

/**
 * ROUTE-RESTART-1: the folders outside this process's PATH where a client's program can be, in the order of presence: those of
 * the saved user PATH, then its installer's. [] for a program that is no client's here.
 * @param {string} bin the program's name @param {Parameters<typeof presence>[1]} [o]
 */
function foldersOutsidePath(bin, { env = process.env, platform = process.platform, savedPath = () => savedUserPath(env, platform) } = {}) {
  const program = Object.values(programs()).find((p) => p.bin === bin);
  return program ? [...foldersOf(savedPath()), knownFolder(program, env, platform)].filter(Boolean) : [];
}

/**
 * Where a client's program is: `path` (this session's PATH), `saved` (only the saved user PATH), `folder` (only the known
 * install folder) or `missing`.
 * @param {string} client one of programs()
 * @param {{ env?: NodeJS.ProcessEnv, platform?: string, savedPath?: () => string | null }} [o]
 * @returns {{ bin: string, where: 'path'|'saved'|'folder'|'missing', dir: string | null }}
 */
function presence(client, { env = process.env, platform = process.platform, savedPath = () => savedUserPath(env, platform) } = {}) {
  const program = programs()[client];
  const { bin } = program;
  if (onPath(bin, env, platform)) return { bin, where: 'path', dir: null };
  const inDir = (dir) => onPath(bin, { ...env, PATH: dir }, platform);
  const saved = foldersOf(savedPath()).find(inDir);
  if (saved) return { bin, where: 'saved', dir: saved };
  const known = knownFolder(program, env, platform);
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
    const fault = o.fault ?? faultOf(client, o);
    return fault ? row('INFO', `${on}, but ${fault}`) : row('OK', on);
  }
  if (p.dir) {
    // Ravenseat finds it there by itself (foldersOutsidePath), so nothing has to be done for a task.
    const fix = `only needed to type ${p.bin} in a terminal: restart the program you run the queue from, and its terminal`;
    return row('INFO', `${p.bin} (client ${client}): installed, and Ravenseat starts it from ${p.dir}, which is not on this PATH`, p.where === 'saved' ? fix : `${fix}; if it is still not found, put that folder on your PATH`);
  }
  const install = CLIENTS[client].install ? `install it with ${CLIENTS[client].install}` : `install ${client}`;
  return row('INFO', `${p.bin} (client ${client}) is not found on PATH, and tasks name that client`, `${install}, or give the tasks another client`);
}

/** How many unfinished tasks are the client's: they name it, or name none while it is the host. */
function openTasks(client, tasks) {
  const { clientOf } = require('./taskFields.js');
  const host = require('./clients/index.js').currentHost();
  return (tasks ?? []).filter((o) => o && o.status !== 'done' && o.status !== 'cancelled' && (clientOf(o) ?? host) === client).length;
}

/** The hand-run clients in use: an unfinished task names it, or its autoLaunch is on. */
function clientsInUse(tasks, config) {
  return Object.keys(programs()).filter((c) => openTasks(c, tasks) > 0 || config?.clients?.[c]?.autoLaunch === true);
}

/** The clients a route names: the setting clientRoutes, or an open task's client_routes. */
function routedClients(tasks, config) {
  const maps = [config?.clientRoutes, ...(tasks ?? []).filter((t) => t && t.status !== 'done' && t.status !== 'cancelled').map((t) => t.client_routes)];
  return maps.flatMap((m) => Object.values(m ?? {})).map((v) => String(v?.client ?? v).trim().toLowerCase());
}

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
    const command = CLIENTS[id].signIn?.command ?? CLIENTS[id].signInWith;
    const name = CLIENTS[id].fullName ?? CLIENTS[id].name;
    const row = (status, message, fix = null) => ({ status, name: 'sign-in', message, fix });
    const unsure = (why) => row('INFO', `cannot tell if ${name} is signed in: ${why}`);
    const ifItStops = `if its work stops at once, run this in your own terminal: ${command}`;
    if (!CLIENTS[id].signIn) return { ...unsure('it has no command that says so, and Ravenseat reads no sign-in file'), fix: `${ifItStops}. With a key in a variable instead, name that variable in tracks.launchEnvPass` };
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
    return { ...unsure('it gave no clear answer in time, or a key in a variable is set'), fix: ifItStops };
  };
  return Promise.all(Object.keys(CLIENTS).filter((id) => (CLIENTS[id].signIn || CLIENTS[id].signInWith) && (needed(id) || used.has(id))).map(rowOf));
}

/**
 * doctor's rows: one per client in use, and for a client that only a route names, or that leads the queue (`host`), one when
 * it has a fault: its reviewers meet that fault too. Last, one for each clients.<id>.acp that cannot be used (clients/acp/own.js).
 */
function doctorRows(tasks, config, { host = require('./clients/index.js').currentHost(), ...o } = {}) {
  const used = clientsInUse(tasks, config);
  const routed = new Set([host, ...routedClients(tasks, config)]);
  const only = Object.keys(programs())
    .filter((c) => routed.has(c) && !used.includes(c))
    .map((c) => [c, faultOf(c, o)])
    .filter(([, fault]) => fault);
  const left = faultsOf(config).map(({ line }) => ({ status: 'WARN', name: 'clients', message: line, fix: 'change or remove it on the board (Settings > Other clients) or in queue.config.json. The queue runs on without it' }));
  return [...used.map((c) => doctorRow(c, o)), ...only.map(([c, fault]) => doctorRow(c, { ...o, fault })), ...left];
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
    Object.keys(programs()).map((client) => {
      const p = presence(client, { env, platform, savedPath: () => saved });
      return [client, { state: stateOf[p.where], dir: p.dir }];
    }),
  );
}

/** Does presenceStates look for this client's program? */
const looksFor = (client) => Object.hasOwn(programs(), client);

/** The entries clients.<id>.acp that cannot be used: [{ id, line }]. */
const faultsOf = (config) => require('./clients/acp/own.js').ownOf(config).faults;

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
      adapter.capabilities?.usage ? null : adapter.costNote ?? 'No cost figures: its token use is not measured.',
    ].filter(Boolean),
  };
}

/** Why the client cannot take a task, per class and per delivery (a task's own delivery wins); a missing key: it can. */
function refusalsOf(client) {
  const { canDeliver } = require('./clients/index.js');
  const { deliveryOf, DELIVERIES } = require('./taskFields.js');
  const { name } = CLIENTS[client];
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

/**
 * Are Ravenseat's hooks set up for the client: true, false, or null when that cannot be read. False for one whose adapter has no
 * hooksSetUp: Ravenseat sets up no hooks for it.
 */
function hooksSetUp(client, { env = process.env, home = os.homedir(), projectRoot, platform }) {
  try {
    return adapterOf(client).hooksSetUp?.({ env, home, projectRoot, platform }) ?? false;
  } catch {
    return null; // error-ignored: a broken hook file; the board says it could not be read
  }
}

/** "start Codex with ..., or start agy ..., and ask it to take over the queue", for the clients given. */
const startWith = (clients) => `${clients.map((c) => CLIENTS[c].start ?? `start ${CLIENTS[c].name}`).join(', or ')}${clients.length > 1 ? ',' : ''} and ask it to take over the queue.`;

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
  const others = Object.keys(programs()).filter((c) => hooksSetUp(c, { env, home, projectRoot, platform }) === true);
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
  return Object.entries(programs()).map(([id, p]) => {
    const on = { ...config, clients: { ...config?.clients, [id]: { ...config?.clients?.[id], autoLaunch: true } } };
    const setup = `${cli} setup --client ${id}`;
    return {
      id,
      name: p.name,
      provider: p.company,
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
      // One that cannot lead the queue has nothing to set up: it is installed and signed in to, and that is all.
      // An agent the user added: its entry as the file has it, for the form that changes it.
      ...(p.own
        ? { commands: null, own: { ...config?.clients?.[id]?.acp, autoLaunch: config?.clients?.[id]?.autoLaunch === true } }
        : p.install ? { commands: null, install: p.install, signInWith: p.signInWith } : { commands: { dry: setup, apply: `${setup} --apply`, undo: `${setup} --undo <id> --apply` } }),
    };
  });
}

module.exports = { presence, foldersOutsidePath, savedUserPath, readSavedPath, parseSavedPath, doctorRow, doctorRows, signInRows, clientsInUse, presenceStates, looksFor, factsOf, hooksSetUp, setupNext, initNext, clientRows, faultsOf };

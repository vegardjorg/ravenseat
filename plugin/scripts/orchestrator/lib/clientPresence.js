// =============================================================
// clientPresence.js: is another client's program (codex, agy) installed? (SHELL-READ-FP-1, FR-168)
//
// Why: a long-running session keeps the PATH it started with, so a client installed after that looked missing though it
// is on the saved user PATH. A program that is not on this process's PATH is looked for on the saved user PATH (Windows:
// HKCU\Environment, read with reg.exe) and in the client's known install folder before it counts as missing. A saved
// PATH that cannot be read adds nothing: the answer is then as without it.
//
// Used by: cli/doctor.mjs (row `clients`). Tested in: tests/orchestrator/lib/__tests__/clientPresence.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { onPath } = require('./userHooks.js');

/** Per hand-run client: its program, and where its installer puts it on Windows (an environment variable and a folder). */
const PROGRAMS = {
  codex: { bin: require('./clients/codex/facts.js').FLAGS.bin, folder: ['APPDATA', 'npm'] },
  antigravity: { bin: require('./clients/antigravity/facts.js').CLI_FLAGS.bin, folder: ['LOCALAPPDATA', 'agy', 'bin'] },
};

/** An environment variable by its name in any case (Windows). */
const envOf = (env, name) => env[name] ?? env[Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())];

/** The Path value in `reg query` output with its %NAMES% filled in, or null. */
function parseSavedPath(text, env) {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(\S.*?)\s*$/im.exec(String(text ?? ''));
  return m ? m[1].replace(/%([^%;]+)%/g, (all, name) => envOf(env, name) ?? all) : null;
}

/** The user PATH saved in the registry, which a new session gets; null when it cannot be read or is not Windows. */
function savedUserPath(env = process.env, platform = process.platform, runFile = execFileSync) {
  if (platform !== 'win32') return null;
  try {
    const root = envOf(env, 'SystemRoot');
    const reg = root ? path.join(root, 'System32', 'reg.exe') : 'reg.exe';
    return parseSavedPath(runFile(reg, ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }), env);
  } catch {
    return null; // error-ignored: no saved PATH to look in, so the check answers as it did without one
  }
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

/** doctor's row for one client (never WARN or FAIL: another client is optional). */
function doctorRow(client, o = {}) {
  const p = presence(client, o);
  const row = (status, message, fix = null) => ({ status, name: 'clients', message, fix });
  if (p.where === 'path') return row('OK', `${p.bin} is on PATH (client ${client})`);
  if (p.where === 'saved') return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir}, on the saved user PATH)`, 'restart Claude Code and its terminal');
  if (p.where === 'folder')
    return row('INFO', `${p.bin} (client ${client}): installed, restart to load PATH (it is in ${p.dir})`, 'restart Claude Code and its terminal; if it is still not found, put that folder on your PATH');
  return row('INFO', `${p.bin} (client ${client}) is not found on PATH, and tasks name that client`, `install ${client}, or give the tasks another client`);
}

/** The hand-run clients in use: an unfinished task names it, or its autoLaunch is on. */
function clientsInUse(tasks, config) {
  const { clientOf } = require('./taskFields.js');
  const named = new Set((tasks ?? []).filter((o) => o && o.status !== 'done' && o.status !== 'cancelled').map((o) => clientOf(o)));
  return Object.keys(PROGRAMS).filter((c) => named.has(c) || config?.clients?.[c]?.autoLaunch === true);
}

module.exports = { presence, savedUserPath, parseSavedPath, doctorRow, clientsInUse };

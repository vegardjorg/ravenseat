// =============================================================
// outsideEnv.js: named environment allowlist and argv-only validation for external commands (HL-0, SEAM-4, SEAM-5).
//
// Architecture rules (owner 07.12):
//   - Outside commands (merge.hooks, tracks.launch, capacity.providerCommand, events.onEventCommand) NEVER inherit
//     the full process.env (no tokens, no RAVENSEAT_TRACK, no RAVENSEAT_GUARD_META, no QUEUE_*).
//   - Commands are argv lists (string[]), never shell strings (no shell: true, no Windows cmd.exe pipe holds).
//
// Pure functions, no I/O. Used by lib/mergeHooks.js, lib/trackLauncher.js, lib/capacityProvider.js, lib/eventStream.js.
// =============================================================
'use strict';

/** Platform OS basics needed for binaries, TLS certs, temp dirs and proxies to run. */
const OS_BASIC_ALLOWLIST = Object.freeze([
  'PATH', 'Path',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'TEMP', 'TMP', 'TMPDIR',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  // POSIX
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  // Windows
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'ComSpec', 'PATHEXT',
  'NUMBER_OF_PROCESSORS', 'PROGRAMFILES', 'ProgramFiles', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
]);

/**
 * Plain names a build or test tool looks for, no secret (CDX-AUTO-RECEIVE-1): a builder, and the receive its runner starts,
 * run the gates in this environment, so without them a gate could be red only there. The gates keep them too (gateEnv.js).
 * A project's own names go through tracks.launchEnvPass. Not here: FORCE_COLOR (colours in output we read) and
 * XDG_RUNTIME_DIR (where the user's sockets are).
 */
const TOOL_ALLOWLIST = Object.freeze([
  'CI', 'TERM', 'NO_COLOR', 'OS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'SYSTEMDRIVE',
  'PROGRAMDATA', 'PROGRAMW6432', 'COMMONPROGRAMFILES(X86)',
  'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GOROOT', 'GOPATH', 'CARGO_HOME', 'RUSTUP_HOME', 'DOTNET_ROOT',
]);

const PLAIN_UPPER = new Set([...OS_BASIC_ALLOWLIST, ...TOOL_ALLOWLIST].map((k) => k.toUpperCase()));

/**
 * Passed on when it is set (PLUGIN-EVENTS-1): the names of the plugins that led to this command (lib/pluginEvents.js), so
 * rows written below it say so and no plugin is sent what it caused. Plugin names only, no secret.
 */
const { CHAIN_ENV: PLUGIN_CHAIN } = require('./pluginEvents.js');

/** Prefixes and exact names that are ALWAYS stripped, even if listed in allowPass. */
function isAlwaysStripped(name) {
  const up = String(name ?? '').toUpperCase();
  if (!up) return true;
  if (up.startsWith('RAVENSEAT_CLOUD_TOKEN')) return true;
  if (up === 'RAVENSEAT_TRACK' || up === 'RAVENSEAT_GUARD_META' || up === 'RAVENSEAT_GATE_PARENT') return true;
  if (up.startsWith('QUEUE_')) return true;
  if (up === 'GIT_DIR' || up === 'GIT_WORK_TREE' || up === 'GIT_INDEX_FILE' || up === 'GIT_COMMON_DIR') return true;
  return false;
}

/**
 * Builds a clean environment for an external command:
 *   - Platform OS basics and plain tool names from `from`, and RAVENSEAT_PLUGIN_CHAIN when it is set there
 *   - Optional opt-in names in `allowPass` (for tracks.launchEnvPass), minus always-stripped keys
 *   - Explicit seam scalar vars in `extra` (null/undefined values are omitted)
 */
function outsideEnv({ extra = {}, allowPass = [], from = process.env } = {}) {
  const passUpper = new Set(
    (Array.isArray(allowPass) ? allowPass : [])
      .filter((k) => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(k.trim()))
      .map((k) => k.trim().toUpperCase()),
  );
  const env = {};
  for (const [k, v] of Object.entries(from ?? {})) {
    if (v === undefined) continue;
    if (isAlwaysStripped(k)) continue;
    const up = k.toUpperCase();
    if (PLAIN_UPPER.has(up) || up === PLUGIN_CHAIN || passUpper.has(up)) env[k] = v;
  }
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (v === undefined || v === null) continue;
    env[k] = String(v);
  }
  return env;
}

/**
 * Validates an argv-only command config value: must be null/undefined (disabled) or a non-empty string[]
 * where element 0 is a non-empty program name/path. Rejects plain strings (no shell: true).
 * @returns {{ ok: boolean, argv: string[]|null, error: string|null }}
 */
function parseArgvCommand(value, name = 'command') {
  if (value == null) return { ok: true, argv: null, error: null };
  if (typeof value === 'string') {
    return {
      ok: false,
      argv: null,
      error: `${name} must be an argv list (e.g. ["node", "script.mjs"]), not a shell string (shell: true is not allowed)`,
    };
  }
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, argv: null, error: `${name} must be null or a non-empty list of strings` };
  }
  const argv = [];
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string') {
      return { ok: false, argv: null, error: `${name}[${i}] must be a string` };
    }
    if (i === 0 && !value[i].trim()) {
      return { ok: false, argv: null, error: `${name}[0] (the program) must not be empty` };
    }
    argv.push(value[i]);
  }
  return { ok: true, argv, error: null };
}

module.exports = {
  OS_BASIC_ALLOWLIST,
  TOOL_ALLOWLIST,
  isAlwaysStripped,
  outsideEnv,
  parseArgvCommand,
};

// =============================================================
// hideWindows.cjs: windowsHide as the default for every process call, and the env that passes it on.
//
// Why: on Windows a process started with `detached: true` has no console. `windowsHide` on that start hides only that
// one process; every console program it or its children start later (git, cmd, npm, gh) opens a console window of its
// own unless that call passes windowsHide too. A test run that makes git repos calls git hundreds of times, so a gate
// or a wait run behind a detached start made the screen blink once per call.
//
// What it does:
//   installHideDefault(cp)  wraps spawn, spawnSync, execFile, execFileSync, exec, execSync and fork so a call without
//                           windowsHide gets windowsHide: true. An explicit value (false included) is kept, and the
//                           caller's options object is never changed (a copy is passed on). Installing twice wraps once.
//                           On Windows a spawn or fork with detached: true also gets hiddenStart (WINHIDE-3).
//   hiddenWindowsEnv(env)   a copy of env whose NODE_OPTIONS also loads the preload (hideWindowsPreload.cjs), so every
//                           node process below a detached start installs the default too, children and grandchildren
//                           alike. Only on Windows (the flag means nothing elsewhere, so other platforms get env as is),
//                           and not with RAVENSEAT_HIDE_WINDOWS=off
//                           (escape hatches: hiding a window has no friction, so it is on by default).
//   hiddenStart(opts)       the options of a detached start: windowsHide plus hiddenWindowsEnv on its env (WINHIDE-1).
//
// windowsHide changes nothing for the user beyond the missing window: output, exit codes and stdio are the same.
// =============================================================
'use strict';

const path = require('node:path');

/** The preload file, with forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape. */
const PRELOAD = path.join(__dirname, 'hideWindowsPreload.cjs').replace(/\\/g, '/');

const MARK = 'ravenseatHidesWindows';
const PROMISIFY = require('node:util').promisify.custom;

/** A plain options object (not an argument list, not a callback, not null). */
function isOptions(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Sets windowsHide at index i of the argument list a, as a copy of the options there; inserts options when there are none. */
function hideAt(a, i) {
  if (isOptions(a[i])) {
    if (a[i].windowsHide === undefined) a[i] = { ...a[i], windowsHide: true };
  } else if (a[i] === undefined) {
    a[i] = { windowsHide: true };
  } else {
    a.splice(i, 0, { windowsHide: true }); // a callback sits there: options go before it
  }
  return a;
}

/** (file, args?, options?, callback?): spawn, spawnSync, execFile, execFileSync, fork. */
function fileForm(a) {
  if (Array.isArray(a[1]) || a[1] === null) return hideAt(a, 2);
  if (isOptions(a[1])) return hideAt(a, 1);
  if (a[1] === undefined) {
    a[1] = [];
    return hideAt(a, 2);
  }
  return hideAt(a, 1); // (file, callback)
}

/** (command, options?, callback?): exec, execSync. */
function commandForm(a) {
  return hideAt(a, 1);
}

const FORMS = {
  spawn: fileForm,
  spawnSync: fileForm,
  execFile: fileForm,
  execFileSync: fileForm,
  fork: fileForm,
  exec: commandForm,
  execSync: commandForm,
};

/**
 * WINHIDE-3: a detached spawn or fork has no console, so the options get hiddenStart (windowsHide plus the preload in
 * its env) and nothing it starts opens a window either. a is the argument list after form(): its options are a copy.
 */
function hideDetached(a, platform) {
  const i = a.findIndex((v, k) => k > 0 && isOptions(v));
  if (i > 0 && a[i].detached === true) a[i] = hiddenStart(a[i], platform);
  return a;
}

/**
 * Wraps the process calls of cp (node:child_process by default) so windowsHide defaults to true.
 * @param {object} [cp]
 * @returns {object} cp
 */
function installHideDefault(cp = require('node:child_process'), platform = process.platform) {
  let changed = false;
  for (const [name, form] of Object.entries(FORMS)) {
    const original = cp[name];
    if (typeof original !== 'function' || original[MARK]) continue;
    const detachable = platform === 'win32' && (name === 'spawn' || name === 'fork');
    const wrapped = function (...a) {
      return original.apply(this, detachable ? hideDetached(form(a), platform) : form(a));
    };
    Object.defineProperty(wrapped, MARK, { value: true });
    // H1 (review 17.12 21:38): exec and execFile carry util.promisify.custom (it resolves { stdout, stderr }); without
    // it on the wrapper, util.promisify(exec) resolved a bare string. The custom form gets the same windowsHide default.
    const custom = original[PROMISIFY];
    if (typeof custom === 'function')
      Object.defineProperty(wrapped, PROMISIFY, {
        value: function (...a) {
          return custom.apply(this, form(a));
        },
        configurable: true,
      });
    cp[name] = wrapped;
    changed = true;
  }
  // WINHIDE-1: an ESM `import { spawnSync } from 'node:child_process'` binding keeps the original until the builtin's ESM
  // exports are synced (checked with node: false before, true after). Entry scripts install after their imports ran, so
  // the sync is what makes the default reach them. A CJS `const { x } = require(...)` taken earlier stays a copy: the
  // shared git wrappers pass windowsHide themselves for that reason.
  if (changed && cp === require('node:child_process')) require('node:module').syncBuiltinESMExports();
  return cp;
}

/**
 * The options for a detached start (no console of its own): windowsHide on that start, and an env that passes the
 * preload on (hiddenWindowsEnv), so nothing below it opens a window either. env defaults to process.env; the caller's
 * object is not changed. windowsHide is always true here: a detached start that shows a window is never wanted.
 * @param {object} opts spawn options
 * @param {string} [platform]
 */
function hiddenStart(opts = {}, platform = process.platform) {
  return { ...opts, windowsHide: true, env: hiddenWindowsEnv(opts.env ?? process.env, platform) };
}

/**
 * A copy of env whose NODE_OPTIONS also loads the preload, on Windows only. Existing NODE_OPTIONS are kept, and a
 * preload already there is not added twice.
 * @param {Record<string, string | undefined>} env
 * @param {string} [platform]
 * @param {boolean} [enabled] on unless a caller passes false (windows.hideConsoles is retired since SETTINGS-CUT-B)
 */
function hiddenWindowsEnv(env, platform = process.platform, enabled = true) {
  const out = { ...env };
  if (!enabled) return out;
  // RAVENSEAT_HIDE_WINDOWS=off: the escape hatch if the preload ever gets in a project's way (windows show again).
  if (platform !== 'win32' || /^(off|0|false|no)$/i.test(String(out.RAVENSEAT_HIDE_WINDOWS ?? ''))) return out;
  const part = `--require "${PRELOAD}"`;
  const now = out.NODE_OPTIONS ?? '';
  if (now.includes(part)) return out;
  out.NODE_OPTIONS = now ? `${now} ${part}` : part;
  return out;
}

module.exports = { installHideDefault, hiddenWindowsEnv, hiddenStart, PRELOAD, MARK };

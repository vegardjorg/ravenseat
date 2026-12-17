// =============================================================
// hookFailure.js: what Claude Code does when the push guard or the write guard ITSELF fails (C2 of the Code Mode
// candidates, owner 23.11; setting guards.onHookFailure).
//
// Why: Claude Code's command hooks take `onFailure` ("continue" or "block", v2.1.295+; docs: code.claude.com/docs/en/
// hooks, "Block the action when a hook fails"). Unset, the action goes ahead on most events when the hook fails or
// times out. Since v2.1.329 that also holds for a call made from Code Mode (code.claude.com/docs/en/code-mode, "Tool
// call refused by a hook"), and the docs say to set "block" on a hook that guards calls. With "block" on a PreToolUse
// hook a failure does what exit code 2 does: the call is refused, with the reason shown to Claude.
//
// A failure here is Claude Code's notion of it: the hook could not start (node missing gives 127), was killed, exited
// with a code other than 0 or 2, timed out (10 s for both guards) or printed invalid output. Both guards already fail
// OPEN on their own internal errors (exit 0, the push guard keeps a no-require fallback deny for forced pushes), so
// "block" changes only the case where the guard process itself breaks. That is the case a guard must not wave through.
//
// The setting: guards.onHookFailure "block" (default) or "allow" ("continue" in the hook). Only the guards get it (push,
// write and, since HOOK-FAILCLOSED-1, the read guard for its privatePaths deny; SEC-EASE-3A: the read guard always
// gets "block", FAIL_CLOSED); the measurement hooks (track context, time, effort, ...) keep no onFailure: a broken measurement
// hook must not stop work. The plugin's hooks/hooks.json and settings.queue.json ship "block". A vendored install gets
// the project's value written by setup (setup.mjs mergeSettings). A plugin's hooks.json cannot be changed per project,
// so "allow" in a plugin install has no effect there; doctor says so (doctorLine).
//
// Friction: a broken guard (node missing, a crash before its own catch, a 10 s timeout) now stops Bash, PowerShell,
// Monitor, Write, Edit and NotebookEdit calls with the hook's error instead of letting them run, until the guard is
// fixed. Owner exception to "can stop work = off" (23.11): a guard that fails open guards nothing.
//
// The failure text (failureText, IN-0): when the write guard cannot load its libraries it prints one short line on
// stderr before it exits 1, so the block Claude Code shows says it is Ravenseat's guard, names it, and gives the way past
// (`ravenseat doctor`, and guards.onHookFailure "allow" or, in a plugin install, disabling the plugin). Before, the block
// showed only Node's stack trace. No new behavior: the exit code and the block or allow choice are unchanged.
//
// Pure functions, no I/O. Tested in lib/__tests__/hookFailure.test.ts and __tests__/setup.test.ts.
// =============================================================
'use strict';

/** The hook scripts that guard calls: they get onFailure. */
// HOOK-FAILCLOSED-1 (c): the read guard too, for its privatePaths deny (a private file must not reach an agent
// because the guard broke).
const GUARD_SCRIPTS = Object.freeze(['hook-push-guard.mjs', 'hook-write-guard.mjs', 'hook-read-guard.mjs']);
// SEC-EASE-3A (owner 17.12, "As recommend" on SEC-EASE-3): the guards that fail closed whatever guards.onHookFailure
// says. The read guard: if it breaks, a private file (privatePaths) could reach an agent. The push and write guards
// follow the setting (the push guard keeps its no-require fallback deny for forced pushes either way).
const FAIL_CLOSED = Object.freeze(['hook-read-guard.mjs']);
/** The setting's values, strongest first. */
const VALUES = Object.freeze(['block', 'allow']);
const DEFAULT = 'block';

/** The queue hook script a hook runs (shell form or exec form), or null. */
function scriptOf(h) {
  const line = [h?.command ?? '', ...(Array.isArray(h?.args) ? h.args : [])].join(' ').replace(/\\/g, '/');
  return /scripts\/orchestrator\/(hook-[\w-]+\.mjs)/.exec(line)?.[1] ?? null;
}

/** guards.onHookFailure from a config object: "allow" or "block" (anything else, or nothing, is block). */
function settingOf(cfg) {
  return cfg?.guards?.onHookFailure === 'allow' ? 'allow' : DEFAULT;
}

/** The hook field value for a setting value: block -> "block", allow -> "continue" (the documented values). */
function onFailureFor(setting) {
  return setting === 'allow' ? 'continue' : 'block';
}

/** The setting that holds for one guard script: "block" for a fail-closed guard, else the setting as given. */
function settingForScript(script, setting) {
  return FAIL_CLOSED.includes(script) ? 'block' : setting === 'allow' ? 'allow' : DEFAULT;
}

/**
 * guards.onHookFailure for one guard script, from a config object (SEC-EASE-3A): the read guard always reads "block",
 * the push and write guards read the setting (settingOf). A guard's own internal-error and timer paths use this.
 */
function settingFor(script, cfg) {
  return settingForScript(script, settingOf(cfg));
}

/** Each guard hook in a hooks object ({ Event: [{ hooks: [...] }] }), with its script. */
function* guardHooks(hooks) {
  for (const groups of Object.values(hooks ?? {}))
    for (const g of Array.isArray(groups) ? groups : [])
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const s = scriptOf(h);
        if (s && GUARD_SCRIPTS.includes(s)) yield [h, s];
      }
}

/** The onFailure value one guard script should carry under a setting (a fail-closed guard: always "block"). */
function wantFor(script, setting) {
  return onFailureFor(settingForScript(script, setting));
}

/**
 * Sets onFailure on the guard hooks to the value the setting gives each (wantFor). Changes the object in place; returns
 * the scripts whose value changed (sorted, once each), so a second run returns []. A fail-closed guard whose value
 * differs from the setting's is named with it, as "hook-read-guard.mjs (block)", so a note that prints the setting's
 * value before the list stays true.
 */
function applyOnFailure(hooks, setting) {
  const plain = onFailureFor(setting);
  const changed = new Set();
  for (const [h, s] of guardHooks(hooks)) {
    const want = wantFor(s, setting);
    if (h.onFailure !== want) {
      h.onFailure = want;
      changed.add(want === plain ? s : `${s} (${want})`);
    }
  }
  return [...changed].sort();
}

/** The guard scripts whose onFailure is not the value the setting gives them (or that are missing it), sorted, once each. */
function mismatches(hooks, setting) {
  const out = new Set();
  for (const [h, s] of guardHooks(hooks)) if (h.onFailure !== wantFor(s, setting)) out.add(s);
  return [...out].sort();
}

/**
 * The doctor row, or null when the hooks match the setting.
 *   plugin + allow   INFO: the plugin's hooks.json blocks; allow only takes effect in a vendored install
 *   other mismatch   WARN: the named guards do not block (or continue) as the setting says, with the fix
 * @param {{ hooks: object, setting: string, mode: 'plugin'|'vendored' }} x
 */
function doctorLine({ hooks, setting, mode }) {
  const off = mismatches(hooks, setting);
  if (!off.length) return null;
  if (mode === 'plugin' && setting === 'allow')
    return {
      status: 'INFO',
      message:
        'guards.onHookFailure is allow, but the plugin\'s hooks/hooks.json always blocks a call when the push or write ' +
        'guard itself fails (a plugin cannot change its hooks per project)',
      fix: 'nothing to do; allow only takes effect in a vendored install',
    };
  return {
    status: 'WARN',
    message: `onFailure does not match guards.onHookFailure ${setting} on: ${off.map((s) => `${s} (want "${wantFor(s, setting)}")`).join(', ')}`,
    fix:
      mode === 'plugin'
        ? 'reinstall or update the plugin'
        : 'run node scripts/install.mjs again (setup writes onFailure on the guard hooks in .claude/settings.json)',
  };
}

/** The guards' short names in the failure text. */
const LABELS = Object.freeze({ 'hook-push-guard.mjs': 'push guard', 'hook-write-guard.mjs': 'write guard', 'hook-read-guard.mjs': 'read guard' });

/**
 * The line a guard prints on stderr when it fails before it can decide (a library that does not load). Claude Code
 * shows it with the block. Says it is Ravenseat's guard, names the script, gives the first line of the cause and the
 * way past for the install mode: the doctor command, and the setting (vendored) or disabling the plugin (a plugin's
 * hooks.json always blocks, see doctorLine).
 * @param {{ script: string, cause?: unknown, mode: 'plugin'|'vendored' }} x
 */
function failureText({ script, cause, mode }) {
  const name = LABELS[script] ?? 'hook';
  const raw = cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause;
  const first = String(raw ?? 'unknown error').split('\n')[0].trim().slice(0, 120);
  const doctor = mode === 'plugin' ? 'ravenseat doctor' : 'node scripts/orchestrator/ravenseat.mjs doctor';
  const pass = FAIL_CLOSED.includes(script)
    ? 'fix the guard or disable Ravenseat (this guard always blocks when it fails, whatever guards.onHookFailure says)'
    : mode === 'plugin'
      ? 'disable the Ravenseat plugin (a plugin install always blocks when this guard fails)'
      : 'set guards.onHookFailure to "allow" in queue.config.json';
  return (
    `Ravenseat's ${name} (${script}) failed: ${first}. Claude Code stops the call when this guard fails. ` +
    `Run \`${doctor}\` to find the cause. To let calls through while it is broken, ${pass}.`
  );
}

module.exports = {
  GUARD_SCRIPTS,
  FAIL_CLOSED,
  VALUES,
  DEFAULT,
  scriptOf,
  settingOf,
  settingFor,
  onFailureFor,
  wantFor,
  applyOnFailure,
  mismatches,
  doctorLine,
  failureText,
};

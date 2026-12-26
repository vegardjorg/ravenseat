// =============================================================
// lib/setupSources.js: where the queue system's hooks and skills live, and whether its hooks are set up.
//
// WHY its own file (PICK-GATEWAY-4): the update and doctor commands need only setupSources, hooksCoverage and
// QUEUE_HOOKS. They loaded the 3000-line board logic for them, so the test picker sent every board change to every
// test that reaches the update command. The board logic re-exports all three, so its users keep working. File names
// are left out of these comments on purpose: the test picker reads text, and a named file is an edge.
//
// No I/O here, except localHookDuplicates (it reads the three settings files it names): the callers pass in the file
// check and the parsed settings. Tested through the board's re-export and in setupSources.test.ts.
// =============================================================

const path = require('path');

/**
 * The queue system's own hooks in .claude/settings.json (see docs/orchestration.md): the script under scripts/orchestrator/, the
 * events it must be listed under, and (for the time log) that the matcher must cover all agent types.
 */
const QUEUE_HOOKS = [
  {
    file: 'hook-time.mjs',
    events: ['SubagentStart', 'SubagentStop'],
    allMatchers: true,
    what: 'time log for all agents',
  },
  { file: 'hook-push-guard.mjs', events: ['PreToolUse'], what: 'push guard' },
  { file: 'hook-read-guard.mjs', events: ['PreToolUse'], what: 'read guard' },
  { file: 'hook-write-guard.mjs', events: ['PreToolUse'], what: 'write guard' },
  { file: 'hook-track-context.mjs', events: ['PostToolUse'], what: 'context measurement in tracks' },
  { file: 'hook-track-end.mjs', events: ['SubagentStop'], what: 'end gate for tracks' },
  {
    file: 'hook-after-compact.mjs',
    // CLEAR-WINDOW-1/3: also PostToolUse (the clear window after a push) and SessionEnd (who typed /clear).
    events: ['PostToolUse', 'PreCompact', 'SessionEnd', 'SessionStart'],
    what: 'recovery after compaction and the clear window',
  },
  { file: 'hook-session-start.mjs', events: ['SessionStart'], what: 'queue status in a new session' },
  { file: 'hook-session-end.mjs', events: ['SessionEnd'], what: 'session cost at session end' },
  // HOOK-MERGE-1: the context hook also records the thinking level (its former own hook is folded in).
  { file: 'hook-context.mjs', events: ['UserPromptSubmit'], what: 'context warning and thinking level' },
  // B7-UPGRADE-HOOKS: the four hooks the plugin's hooks file ships that this list missed (audit finding 1.1).
  { file: 'hook-owner-first.mjs', events: ['PreToolUse'], what: 'owner answers before the next queue step' },
  { file: 'hook-dialog-alert.mjs', events: ['Notification', 'SessionEnd'], what: 'alert when a dialog waits' },
  { file: 'hook-tool-trouble.mjs', events: ['PermissionDenied', 'PostToolUseFailure'], what: 'denied and failed tool calls' },
  { file: 'hook-usage-limit.mjs', events: ['StopFailure'], what: 'usage limit stop' },
  { file: 'hook-skill-guard.mjs', events: ['PreToolUse'], what: 'large outside skills go to a helper agent' },
];

/** A queue hook script named in a hook's command or args (shell or exec form, either slash). */
const LOCAL_HOOK = /scripts[\\/]orchestrator[\\/](hook-[\w-]+\.mjs)/;

/** The queue hook script one hook entry runs, or null. */
function localHookScript(h) {
  const line = [String(h?.command ?? ''), ...(Array.isArray(h?.args) ? h.args.map(String) : [])].join(' ');
  return LOCAL_HOOK.exec(line)?.[1] ?? null;
}

/**
 * B7-UPGRADE-HOOKS (audit 1.1): the queue hook entries in one parsed settings object, as { event, script, matcher }.
 * In a plugin install these run next to the plugin's own hooks file, so every hook runs twice.
 */
function hookEntries(settings) {
  const out = [];
  for (const [event, groups] of Object.entries(settings?.hooks ?? {}))
    for (const g of Array.isArray(groups) ? groups : [])
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const script = localHookScript(h);
        if (script) out.push({ event, script, matcher: g.matcher ?? null });
      }
  return out;
}

/**
 * Takes the queue hook entries (scripts/orchestrator/hook-*.mjs) out of a settings object, in place. The project's own
 * hooks in the same group stay; a group or event left empty is dropped. Returns what was taken out ({ event, script }).
 */
function stripLocalHooks(settings) {
  const removed = [];
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return removed;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    let changed = false;
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const out = g.hooks.filter((h) => {
        const script = localHookScript(h);
        if (script) removed.push({ event, script });
        return !script;
      });
      if (out.length === g.hooks.length) kept.push(g);
      else {
        changed = true;
        if (out.length) kept.push({ ...g, hooks: out });
      }
    }
    if (!changed) continue;
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (removed.length && !Object.keys(hooks).length) delete settings.hooks;
  return removed;
}

/** The settings files a plugin install's duplicates can sit in: [{ file, where, user }]. */
function duplicateHookFiles(root, home, env) {
  const files = [];
  if (root) {
    files.push({ file: path.join(root, '.claude', 'settings.json'), where: '.claude/settings.json', user: false });
    files.push({ file: path.join(root, '.claude', 'settings.local.json'), where: '.claude/settings.local.json', user: false });
  }
  if (home) {
    // The user's Claude folder follows CLAUDE_CONFIG_DIR (issue #6); named ~/.claude when it is the default.
    const { claudeDir } = require('./clients/claude/folder.js');
    const dir = claudeDir(env ?? {}, home);
    const file = path.join(dir, 'settings.json');
    const plain = path.resolve(dir) === path.resolve(home, '.claude'); // claude-folder-ok: only to name the default as ~/.claude
    files.push({ file, where: plain ? '~/.claude/settings.json' : file.split(path.sep).join('/'), user: true });
  }
  return files;
}

/**
 * B7-UPGRADE-HOOKS (audit 1.1): the queue hooks that local settings still run in a plugin install (a project moved from
 * the vendored install to the plugin keeps them, so every hook ran twice while doctor said OK). Reads
 * <root>/.claude/settings.json, <root>/.claude/settings.local.json and the user's Claude settings (<home>/.claude, or
 * CLAUDE_CONFIG_DIR / RAVENSEAT_CLAUDE_DIR in `env`); a missing or unreadable file gives nothing. The one function here
 * that reads files (the callers only need the answer).
 * @returns {{ file: string, where: string, user: boolean, event: string, script: string, matcher: string|null }[]}
 */
function localHookDuplicates(root, home, env = process.env) {
  const fs = require('fs');
  const out = [];
  for (const f of duplicateHookFiles(root, home, env)) {
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync(f.file, 'utf8').trimStart()); // trimStart also drops a byte order mark
    } catch {
      continue; // error-ignored: a missing or broken file runs no hooks of ours here; doctor names a broken one elsewhere
    }
    for (const e of hookEntries(settings)) out.push({ ...f, ...e });
  }
  return out;
}

/**
 * The doctor row for localHookDuplicates, or null when there are none: { message, fix } with the exact command.
 * @param {string} cli the command name (ravenseat)
 */
function duplicateHooksWarning(root, home, cli = 'ravenseat', env = process.env) {
  const dups = localHookDuplicates(root, home, env);
  if (!dups.length) return null;
  const list = [...new Set(dups.map((d) => `${d.where} ${d.event} ${d.script}`))].join(', ');
  const user = dups.some((d) => d.user);
  const project = dups.some((d) => !d.user);
  const fix = [
    project ? `${cli} setup --settings (removes them from the project's .claude settings files)` : null,
    user ? `remove the scripts/orchestrator/hook-*.mjs entries from ${dups.find((d) => d.user).where} by hand` : null,
  ].filter(Boolean).join('; ');
  return { message: `local settings run queue hooks the plugin already runs, so they run twice: ${list}`, fix };
}

/**
 * Are the queue system's hooks set up? Reads `hooks.<event>` in .claude/settings.json and looks for entries where a
 * command (shell form) or one of its args (exec form) points to scripts/orchestrator/<file>. Matcher "*" or no
 * matcher counts as "all".
 * @returns {{ all: boolean, hooks: { file: string, what: string, ok: boolean,
 *   events: { event: string, matchers: string[], ok: boolean }[] }[], missing: string[] }}
 *   `all` = every hook is listed under all its events; `missing` = "file (event)" for what is missing.
 */
function hooksCoverage(settings, expected = QUEUE_HOOKS) {
  const matchers = (event, file) =>
    (settings?.hooks?.[event] ?? [])
      .filter(
        (e) =>
          Array.isArray(e?.hooks) &&
          // Shell form has the script in `command`; exec form has command "node" and the script in `args`.
          e.hooks.some((h) =>
            [String(h?.command ?? ''), ...(Array.isArray(h?.args) ? h.args.map(String) : [])]
              .join(' ')
              .replace(/\\/g, '/')
              .includes(`scripts/orchestrator/${file}`),
          ),
      )
      .map((e) => (e.matcher == null || e.matcher === '' ? '*' : String(e.matcher)));
  const missing = [];
  const hooks = expected.map((h) => {
    const events = h.events.map((event) => {
      const m = matchers(event, h.file);
      const ok = h.allMatchers ? m.includes('*') : m.length > 0;
      if (!ok) missing.push(`${h.file} (${event})`);
      return { event, matchers: m, ok };
    });
    return { file: h.file, what: h.what, ok: events.every((x) => x.ok), events };
  });
  return { all: missing.length === 0, hooks, missing };
}

/**
 * Where the setup check looks for the queue system's hooks and skills. Two ways to install:
 *   - plugin: the board runs from <plugin>/scripts/orchestrator/, next to <plugin>/.claude-plugin/plugin.json. The hooks are
 *     in <plugin>/hooks/hooks.json (same `hooks` shape as settings.json) and the skills in <plugin>/skills/.
 *   - vendored: the scripts are copied into the project, the hooks are in .claude/settings.json and the skills in
 *     .claude/skills/.
 * `exists(filePath)` is the file check from the server, so the function does no I/O itself.
 * @param {string} here the scripts/orchestrator/ folder the caller runs from
 * @param {string} gitRoot the project's main tree
 * @returns {{ mode: 'plugin'|'vendored', pluginRoot: string|null, manifest: string|null, hooksFile: string, skillsFolder: string }}
 */
function setupSources(here, gitRoot, exists) {
  const pluginRoot = path.resolve(here, '..', '..');
  const manifest = path.join(pluginRoot, '.claude-plugin', 'plugin.json');
  let plugin = false;
  try {
    plugin = !!exists(manifest);
  } catch {
    plugin = false;
  }
  if (plugin)
    return {
      mode: 'plugin',
      pluginRoot,
      manifest,
      hooksFile: path.join(pluginRoot, 'hooks', 'hooks.json'),
      skillsFolder: path.join(pluginRoot, 'skills'),
    };
  return {
    mode: 'vendored',
    pluginRoot: null,
    manifest: null,
    hooksFile: path.join(gitRoot, '.claude', 'settings.json'),
    skillsFolder: path.join(gitRoot, '.claude', 'skills'),
  };
}

module.exports = { QUEUE_HOOKS, hooksCoverage, setupSources, hookEntries, stripLocalHooks, localHookDuplicates, duplicateHooksWarning };

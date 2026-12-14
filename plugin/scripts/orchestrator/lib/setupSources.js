// =============================================================
// lib/setupSources.js: where the queue system's hooks and skills live, and whether its hooks are set up.
//
// WHY its own file (PICK-GATEWAY-4): the update and doctor commands need only setupSources, hooksCoverage and
// QUEUE_HOOKS. They loaded the 3000-line board logic for them, so the test picker sent every board change to every
// test that reaches the update command. The board logic re-exports all three, so its users keep working. File names
// are left out of these comments on purpose: the test picker reads text, and a named file is an edge.
//
// No I/O here: the callers pass in the file check and the parsed settings. Tested through the board's re-export.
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
    events: ['PreCompact', 'SessionStart'],
    what: 'recovery after compaction',
  },
  { file: 'hook-session-end.mjs', events: ['SessionEnd'], what: 'session cost at session end' },
  // HOOK-MERGE-1: the context hook also records the thinking level (its former own hook is folded in).
  { file: 'hook-context.mjs', events: ['UserPromptSubmit'], what: 'context warning and thinking level' },
];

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

module.exports = { QUEUE_HOOKS, hooksCoverage, setupSources };

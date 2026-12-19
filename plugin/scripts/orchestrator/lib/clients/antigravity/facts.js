// =============================================================
// clients/antigravity/facts.js: the Antigravity facts the adapter builds on (hook events, tool names, models,
// workspace modes, the `agy` CLI flags, the plugin layout), each with source and date.
//
// Checked: CLI_FLAGS against `agy --help` of agy 1.6.0 on 2026-12-19 (AGW-2); every flag there is in the help.
// TO BE CHECKED: HOOK_EVENTS, TOOLS, MODELS, WORKSPACE_MODES and PLUGIN_LAYOUT. `agy --help` does not list them, so
// they still come from the docs only; check them against a running Antigravity (AGW-3, open questions A1-A5 in
// plans/antigravity-orchestrator-build-plan-2026-12-07.md) before anything is registered or installed.
//
// Source: plans/antigravity-orchestrator-research-2026-12-07.md and the prototype in plans/antigravity-adapter-prototype/
// (facts.js, 2026-12-07), which read Antigravity's built-in docs and the web docs listed in SOURCE. The URLs are
// sources only: nothing here opens the network.
// Pure data, no I/O. Used by the other files in this folder. Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

/** Where the facts come from and when they were last checked against an installed agy (null: not yet). */
const SOURCE = Object.freeze({
  date: '2026-12-07',
  docs: 'plans/antigravity-orchestrator-research-2026-12-07.md (prototype facts, 2026-12-07)',
  builtinDocs: Object.freeze([
    'agy-customizations/SKILL.md',
    'agy-customizations/docs/hooks.md',
    'agy-customizations/docs/plugins.md',
    'agy-customizations/docs/rules.md',
    'agy-customizations/docs/skills.md',
    'agy-customizations/docs/mcp_servers.md',
    'antigravity_guide/SKILL.md',
    'plugin/SKILL.md',
  ]),
  webDocs: Object.freeze([
    'https://antigravity.google/docs/cli/reference.md',
    'https://antigravity.google/docs/hooks.md',
    'https://antigravity.google/docs/sandbox.md',
    'https://antigravity.google/docs/permissions.md',
  ]),
  checkedAgainstHelp: 'agy 1.6.0, 2026-12-19 (CLI_FLAGS only)',
});

/** The hook events Antigravity documents (no PreCompact, no SubagentStart: see the build plan, B3). */
const HOOK_EVENTS = Object.freeze(['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop']);

/** Antigravity's tool names, grouped by what the queue cares about. */
const TOOLS = Object.freeze({
  shell: Object.freeze(['run_command']),
  taskControl: Object.freeze(['manage_task']),
  write: Object.freeze(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']),
  read: Object.freeze([
    'read_file',
    'view_file',
    'view_file_outline',
    'view_code_item',
    'grep_search',
    'find_by_name',
    'list_dir',
  ]),
  subagent: Object.freeze(['define_subagent', 'invoke_subagent', 'send_message', 'manage_subagents', 'run_workflow']),
  bookkeeping: Object.freeze(['update_focus', 'update_steps', 'list_plugin_accounts', 'search_marketplace']),
  wait: Object.freeze(['schedule', 'ask_question']),
});

/** The model tiers invoke_subagent takes. */
const MODELS = Object.freeze(['inherit', 'flash_lite', 'flash', 'pro']);

/** invoke_subagent's Workspace modes (what each does in practice is open question A1). */
const WORKSPACE_MODES = Object.freeze(['inherit', 'share', 'branch']);

/**
 * The `agy` headless flags, checked against `agy --help` (agy 1.6.0, 2026-12-19): `-p` is the short alias for
 * `--print`; `--output-format` takes text, json or stream-json; `--sandbox` runs with terminal restrictions;
 * `--agent` picks the agent for the session.
 */
const CLI_FLAGS = Object.freeze({
  bin: 'agy',
  prompt: '-p',
  outputFormat: '--output-format',
  streamJson: 'stream-json',
  sandbox: '--sandbox',
  agent: '--agent',
});

/** The plugin folder layout. A native plugin has hooks.json at the plugin root; a rule file is capped at 24 KB. */
const PLUGIN_LAYOUT = Object.freeze({
  manifest: 'plugin.json',
  hooks: 'hooks.json',
  rules: 'rules/AGENTS.md',
  skillsDir: 'skills',
  agentsDir: 'agents',
  mcpConfig: 'mcp_config.json',
  maxRuleBytes: 24000,
});

module.exports = { SOURCE, HOOK_EVENTS, TOOLS, MODELS, WORKSPACE_MODES, CLI_FLAGS, PLUGIN_LAYOUT };

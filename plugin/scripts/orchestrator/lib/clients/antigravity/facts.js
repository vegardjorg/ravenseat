// =============================================================
// clients/antigravity/facts.js: the Antigravity facts the adapter builds on (hook events, tool names, models,
// workspace modes, the `agy` CLI flags, the plugin layout), each with source and date.
//
// Checked: CLI_FLAGS against `agy --help` of agy 1.6.1 on 2026-12-19 (AGW-2, AGW-3); every flag there is in the help.
// TOOLS against the tools agy 1.6.1 declares (AGW-3 hand run, 2026-12-19) and the ones a run of 1.6.4 named (2026-12-27).
// WAKE.finishedCommand: seen in runs of 1.6.4 (SELF-AGY-1, 2026-12-27).
// TO BE CHECKED: HOOK_EVENTS, MODELS, WORKSPACE_MODES and PLUGIN_LAYOUT. `agy --help` does not list them, so
// they still come from the docs only; check them against a running Antigravity (AGW-3, open questions A1-A5 in
// plans/antigravity-orchestrator-build-plan-2026-12-07.md) before anything is registered or installed.
// The web docs were read again on 2026-12-24 (they describe CLI 1.6.3) for HOOK_RULES and WAKE.
//
// Source: plans/orchestrator-hosts-docs-2026-12-24.md, plans/antigravity-orchestrator-research-2026-12-07.md and the prototype in plans/antigravity-adapter-prototype/
// (facts.js, 2026-12-07), which read Antigravity's built-in docs and the web docs listed in SOURCE. The URLs are
// sources only: nothing here opens the network.
// Pure data, no I/O. Used by the other files in this folder. Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

/** Where the facts come from and when they were last checked against an installed agy (null: not yet). */
const SOURCE = Object.freeze({
  date: '2026-12-24',
  docs: 'plans/orchestrator-hosts-docs-2026-12-24.md (web docs for CLI 1.6.3); plans/antigravity-orchestrator-research-2026-12-07.md (prototype facts, 2026-12-07)',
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
  checkedAgainstHelp: 'agy 1.6.1, 2026-12-19 (CLI_FLAGS only)',
  toolsCheckedAgainst: 'agy 1.6.1, 2026-12-19 (AGW-3 hand run: the tools the client declares)',
  seenInRuns: 'agy 1.6.4, 2026-12-27 (recorded runs: the tool list, denied_actions, the cache tokens, the wake-up after a background command)',
});

/** The hook events Antigravity documents (no PreCompact, no SubagentStart: see the build plan, B3). */
const HOOK_EVENTS = Object.freeze(['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop']);

/**
 * What the hooks doc says about a hook (web docs, 2026-12-24; the doc agy 1.6.2 ships does not name rootConversationId).
 * Hooks fail open: a crash, another exit code or a time-out lets the tool run, so ./bridge.cjs answers every error with a
 * deny and exit 0. In a subagent, rootConversationId is the ID of the top-level conversation it belongs to.
 */
const HOOK_RULES = Object.freeze({ failOpen: true, defaultTimeoutSec: 30, subagentField: 'rootConversationId', compactionEvent: null });

/**
 * What wakes an idle conversation: a timer from the schedule tool and a message (a subagent that finishes), both from the web
 * docs (2026-12-24, not tried in a run), and a finished background command (seen 1 to 3 seconds after it ended, 2026-12-27).
 */
const WAKE = Object.freeze({ timer: true, message: true, finishedCommand: true });

/**
 * A command's end is the end of everything it started, a detached process too: run_command ends the whole process group
 * (measured on Windows, 2026-12-27, with and without --sandbox). So a builder or reviewer lives only as long as its command.
 */
const RUNS_END_WITH_COMMAND = true;

/**
 * Antigravity's tool names, grouped by what the queue cares about: the 17 tools agy 1.6.1 declares (AGW-3 hand run,
 * 2026-12-19) and the file, search and wait tools the start event of a 1.6.4 run lists (2026-12-27). The two versions name
 * their file tools differently, so both sets are here and no text for the agent names one. swarm starts subagents, so it is a
 * subagent tool (delegation guard); send_command_input types into a running command, so it is not harmless.
 */
const TOOLS = Object.freeze({
  shell: Object.freeze(['run_command']),
  taskControl: Object.freeze(['manage_task', 'send_command_input']),
  write: Object.freeze(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit']),
  read: Object.freeze(['read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name']),
  subagent: Object.freeze(['define_subagent', 'invoke_subagent', 'send_message', 'manage_subagents', 'run_workflow', 'swarm']),
  bookkeeping: Object.freeze(['update_steps']),
  wait: Object.freeze(['schedule', 'ask_question', 'wait', 'wait_5_seconds', 'command_status']),
  other: Object.freeze(['search_web', 'list_resources', 'read_resource']),
});

/**
 * AG-READONLY-TOOLS-1: the tools an invoke_subagent child with write tools off had in the hand run. No search, list or
 * shell tool, so it reads files by path only. read_file also read files outside the active workspace (the scratchpad, the
 * main tree, .git), so workspace isolation keeps no private path closed: policy.js assessRead has to. generate_image is
 * not among the 17 tools 1.6.1 declares (TOOLS); not seen again on 1.6.1.
 */
const READ_ONLY_SUBAGENT_TOOLS = Object.freeze({
  observed: 'agy 1.6.0, 2026-12-19 (AGW-3 hand run)',
  tools: Object.freeze(['read_file', 'search_web', 'generate_image', 'list_resources', 'read_resource', 'send_message', 'manage_task', 'schedule']),
});

/** The model tiers invoke_subagent takes. */
const MODELS = Object.freeze(['inherit', 'flash_lite', 'flash', 'pro']);

/** invoke_subagent's Workspace modes (what each does in practice is open question A1). */
const WORKSPACE_MODES = Object.freeze(['inherit', 'share', 'branch']);

/**
 * The `agy` headless flags, checked against `agy --help` (agy 1.6.1, 2026-12-19, AGW-3): `-p` is the short alias for
 * `--print`; `--output-format` takes text, json or stream-json; `--dangerously-skip-permissions` asks no permission
 * question, which a run nobody watches needs (owner 27.12: the access a Claude Code builder has); `--model` names the model;
 * `--agent` picks the agent for the session. New in 1.6.1: `--add-dir` (one more folder in the workspace),
 * `--json-schema` (structured final answer), `--mode`, `--effort`, `--settings`, and `agy plugin validate --strict
 * --json` (pluginValidate, the check a built package must pass). ./index.js cliArgs is what uses them.
 */
const CLI_FLAGS = Object.freeze({
  bin: 'agy',
  prompt: '-p',
  outputFormat: '--output-format',
  streamJson: 'stream-json',
  skipPermissions: '--dangerously-skip-permissions',
  model: '--model',
  agent: '--agent',
  addDir: '--add-dir',
  jsonSchema: '--json-schema',
  mode: '--mode',
  effort: '--effort',
  settings: '--settings',
  pluginValidate: Object.freeze(['plugin', 'validate', '--strict', '--json']),
});

/**
 * Flags `agy --help` also lists (AGW-2, 2026-12-19) that the queue never passes: the print timeout, and the terminal
 * restrictions, which a builder does not have. Facts only, kept out of CLI_FLAGS so no dispatch can pick one up.
 */
const CLI_FLAGS_NOT_USED = Object.freeze(['--print-timeout', '--sandbox']);

/**
 * What a failed run's own words say, in the order they are tried: the reason, and the texts that mean it. Not seen in a
 * run: no agy that was signed out or had no quota left is recorded, so these are the words Google's services use for it.
 */
const FAILURES = Object.freeze([
  ['not-signed-in', /\b401\b|unauthenticated|unauthorized|not (?:logged|signed) in|(?:log|sign) in again/i],
  ['quota', /resource_exhausted|quota|usage limit|\b429\b/i],
]);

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

module.exports = { SOURCE, HOOK_EVENTS, HOOK_RULES, WAKE, RUNS_END_WITH_COMMAND, TOOLS, READ_ONLY_SUBAGENT_TOOLS, MODELS, WORKSPACE_MODES, CLI_FLAGS, CLI_FLAGS_NOT_USED, FAILURES, PLUGIN_LAYOUT };

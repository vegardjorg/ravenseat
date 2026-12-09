// =============================================================
// clients/antigravity/setupPlan.js: the proposed Antigravity hooks.json and plugin bundle, as data only.
//
// Nothing here writes a file, registers a hook or reads the user's settings: both functions return plain objects with
// `installed: false`, for a later installer (build plan B2) to show as a preview and write only after the owner says so
// (open question A4: workspace or global plugin).
//   buildHookPlan    hooks.json in Antigravity's named-group form (per agy-customizations/docs/hooks.md, as the
//                    prototype read it on 2026-12-07): PreToolUse/PostToolUse as { matcher, hooks }, SessionStart,
//                    PreInvocation and Stop as flat handler lists; every handler runs ./bridge.cjs with a timeout
//   buildPluginPlan  plugin.json (only documented keys), the hooks, the rule file source (./ORCHESTRATOR.md) and the
//                    skill and agent names to port
// Paths in the hook command are quoted for the platform; a Windows path with a character cmd would read (" % ! & | < >
// ^) is refused rather than quoted. Pure. Tested in lib/__tests__/antigravityAdapter.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const { PLUGIN_LAYOUT } = require('./facts.js');

/** The skills and agents the plugin would carry (the queue's own, renamed to Antigravity's tools in B2). */
const SKILLS = Object.freeze([
  'setup', 'queue', 'parallel-wave', 'add-to-queue', 'decide', 'pick',
  'review', 'ask', 'board', 'plans', 'add-helper', 'kickstart', 'start',
]);
const AGENTS = Object.freeze([
  'track', 'track-d', 'researcher', 'triage', 'ask',
  'reviewer', 'reviewer-security', 'reviewer-tests', 'reviewer-gap',
  'reviewer-design', 'reviewer-docs', 'reviewer-challenger', 'reviewer-area', 'reviewer-light',
]);

function quote(value, platform) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) throw new Error('Absolute local path required');
  if (platform === 'win32') {
    if (/["%!&|<>^]/.test(value)) throw new Error('Path cannot be safely quoted for a Windows cmd /c hook command');
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * @param {{ node: string, bridge: string, policy: string, groupName?: string, timeout?: number, platform?: string }} o
 *   node, bridge, policy: absolute paths; timeout: seconds per hook run (1-120, default 10, above bridge.cjs's own cap)
 */
function buildHookPlan({ node, bridge, policy, groupName = 'ravenseat-guards', timeout = 10, platform = process.platform }) {
  if (typeof groupName !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(groupName)) throw new Error('Invalid hook groupName');
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120) {
    throw new Error('timeout must be an integer between 1 and 120 seconds');
  }
  const command = `${quote(node, platform)} ${quote(bridge, platform)} --policy ${quote(policy, platform)}`;
  const handler = Object.freeze({ type: 'command', command, timeout });
  // Fix round 1 (security M3): every tool reaches the hook, so MCP and unknown tools meet policy.js assessOtherTool
  // instead of passing unseen. A fixed list of names would let any tool not on it through.
  const preToolMatcher = '*';

  return {
    installed: false,
    targetFile: PLUGIN_LAYOUT.hooks,
    hooksJson: {
      [groupName]: {
        SessionStart: [handler],
        PreToolUse: [{ matcher: preToolMatcher, hooks: [handler] }],
        PostToolUse: [{ matcher: '*', hooks: [handler] }],
        PreInvocation: [handler],
        Stop: [handler],
      },
    },
    requiredChecks: [
      'conversationId binding without subagent startup race (A3)',
      'confirm hooks fire inside invoke_subagent children (A2)',
      'verify BypassSandbox=true denial for non-orchestrator roles (A2)',
      'verify PreToolUse deny, ask and force_ask behavior, and what a bridge exit 2 does',
      'verify Stop continuationActive loop guard',
      'ensure hooks are not double-registered in both .agents/hooks.json and plugin/hooks.json (A4)',
    ],
  };
}

/**
 * @param {{ pluginName?: string, displayName?: string, version: string, description?: string,
 *   hookPlan: ReturnType<typeof buildHookPlan>, cliPath: string }} o version: the Ravenseat version to stamp (the
 *   caller reads it from the plugin's manifest, so it never goes stale here); cliPath: absolute path to ravenseat.mjs
 */
function buildPluginPlan({
  pluginName = 'ravenseat',
  displayName = 'Ravenseat',
  version,
  description = 'Local multi-agent work queue orchestrator for Antigravity: structured tasks, reviews, gates, and owner decisions.',
  hookPlan,
  cliPath,
}) {
  if (!/^[a-z][a-z0-9-]*$/.test(pluginName)) throw new Error('pluginName must be lowercase kebab-case');
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('version must be a semver string from the plugin manifest');
  }
  if (!hookPlan || typeof hookPlan.hooksJson !== 'object') throw new Error('hookPlan from buildHookPlan() is required');
  if (typeof cliPath !== 'string' || !path.isAbsolute(cliPath)) throw new Error('Absolute cliPath to ravenseat.mjs is required');

  return {
    installed: false,
    installLocations: { workspace: `.agents/plugins/${pluginName}`, global: `~/.gemini/config/plugins/${pluginName}` },
    files: {
      [PLUGIN_LAYOUT.manifest]: {
        name: pluginName,
        displayName,
        version,
        description,
        suggestedPrompts: [
          'Take over the Ravenseat queue and show current status',
          'Run the next parallel wave of ready Ravenseat tasks',
          'Show open Ravenseat owner decisions waiting in the inbox',
        ],
      },
      [PLUGIN_LAYOUT.hooks]: hookPlan.hooksJson,
      [PLUGIN_LAYOUT.rules]: { source: 'ORCHESTRATOR.md', maxBytes: PLUGIN_LAYOUT.maxRuleBytes, cliPath },
      [PLUGIN_LAYOUT.skillsDir]: [...SKILLS],
      [PLUGIN_LAYOUT.agentsDir]: [...AGENTS],
    },
  };
}

module.exports = { buildHookPlan, buildPluginPlan, SKILLS, AGENTS };

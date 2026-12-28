// =============================================================
// clients/antigravity/setupPlan.js: the proposed Antigravity hooks.json and plugin bundle, as data only.
//
// Nothing here writes a file, registers a hook or reads the user's settings: both functions return plain objects with
// `installed: false`. ./packageBuild.js builds the plugin folder from them, and `ravenseat setup --client antigravity` shows it
// as a preview and writes it only with --apply.
//   buildHookPlan    hooks.json in Antigravity's named-group form (per agy-customizations/docs/hooks.md, as the
//                    prototype read it on 2026-12-07): PreToolUse/PostToolUse as { matcher, hooks }, SessionStart,
//                    PreInvocation and Stop as flat handler lists; every handler runs ./bridge.cjs with a timeout
//   buildPluginPlan  plugin.json (only documented keys), the hooks, the rule file source (./ORCHESTRATOR.md) and the
//                    skill and agent names to port
// Paths in the hook command are quoted for the platform; a Windows path with a character cmd or PowerShell would read
// (" % ! & | < > ^ $ ` and the typographic quotes) is refused rather than quoted, and the plan names the shell it
// assumes (cmd, or powershell with the & call operator; AG-INT-1b, review L3). The files the plan proposes (hooks.json,
// the bridge, the policy) sit where policy.js denies agent writes (.agents/, .gemini/; review L2). AG-SEC-1 (audit
// 12.12): a bridge or policy in a worktree, a policy that is no policy host (fixtures/policyPass.cjs), a network path
// and a trailing backslash are refused, and a cmd command starts with `call` so cmd /c strips no quote. Pure. Tested in
// lib/__tests__/antigravityAdapter.test.ts and antigravitySecurity.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const { PLUGIN_LAYOUT } =require('./facts.js');
const { isPolicyHost } = require('../trust.cjs');

/**
 * The skills and agents the plugin would carry (the queue's own). ./packageBuild.js ports every one in the plugin and writes
 * a PORT-NOTES line for a name missing here or missing on disk (AG-HOST-SETUP-1). In a project with copied files the lists
 * tell Ravenseat's from the project's own, so every shipped name must be here (hostSetupText.test.ts).
 */
const SKILLS = Object.freeze([
  'setup', 'queue', 'parallel-wave', 'add-to-queue', 'decide', 'pick',
  'review', 'ask', 'board', 'plans', 'add-helper', 'kickstart', 'start', 'tune',
]);
const AGENTS = Object.freeze([
  'track', 'track-d', 'researcher', 'triage', 'ask',
  'reviewer', 'reviewer-security', 'reviewer-tests', 'reviewer-gap',
  'reviewer-design', 'reviewer-docs', 'reviewer-challenger', 'reviewer-area', 'reviewer-light',
]);

/**
 * The hook timeout in seconds. Antigravity lets a hook that is too slow through, so everything ends before it:
 * ./policyAntigravity.js BUDGET_MS, then ./bridge.cjs TOTAL_TIMEOUT_MS and HARD_EXIT_MS. The command carries it too
 * (`--timeout`): a hook installed before that has 10 s and no such flag, and the policy keeps the old, shorter budget there.
 */
const HOOK_TIMEOUT_SEC = 20;

/** The shells a Windows hook command can be written for; the plan names the one it assumes (AG-INT-1b, review L3). */
const WIN_SHELLS = Object.freeze(['cmd', 'powershell']);
/**
 * What either Windows shell would read inside a double-quoted path: cmd's " % ! & | < > ^, and PowerShell's $ (a
 * variable or $(...)), the backtick (its escape) and the typographic quotes it reads as quote marks. One set for both,
 * so a path the plan accepts is literal whichever shell runs it.
 */
const WIN_UNSAFE = /["%!&|<>^$`\u2018\u2019\u201A\u201B\u201C\u201D\u201E]/;

/** The path API of the TARGET platform, not the host's: a win32 plan built on Linux (CI) still takes C:\ paths. */
const pathApiFor = (platform) => (platform === 'win32' ? path.win32 : path.posix);

/**
 * An absolute local path for the target platform, else it throws. On win32 also no network path (UNC `\\host\share`
 * or `//host/share`: a hook would load code from another machine) and no trailing backslash (`"C:\a\"` escapes the
 * closing quote when the command line is split into arguments). AG-SEC-1, as the Codex audit asked.
 */
function localPath(value, platform) {
  if (typeof value !== 'string' || !pathApiFor(platform).isAbsolute(value) || /[\r\n\0]/.test(value)) throw new Error('Absolute local path required');
  if (platform === 'win32') {
    if (/^[\\/]{2}/.test(value)) throw new Error('A network (UNC) path cannot be used in a hook command');
    if (value.endsWith('\\')) throw new Error('A path with a trailing backslash cannot be quoted for a Windows hook command');
  }
  return value;
}

function quote(value, platform) {
  localPath(value, platform);
  if (platform === 'win32') {
    if (WIN_UNSAFE.test(value)) throw new Error('Path cannot be safely quoted for a Windows hook command (cmd or PowerShell)');
    return `"${value}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Throws when file lies inside one of the worktrees (absolute roots, as `git worktree list` gives them) or under a
 * `.claude/worktrees/` folder (the queue's own layout), as codex/setupPlan.js does (CX-INT-1b, review L1): a bridge in
 * a worktree trusts the policy files of that worktree, and a worker can write them. Windows and macOS paths compare
 * without case. Pure: ./bridge.cjs checks the real path again when it runs.
 */
function refuseInWorktree(file, worktrees, platform) {
  const pathApi = pathApiFor(platform);
  const fold = (p) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);
  const refuse = () => {
    throw new Error('The bridge and the policy cannot be registered from inside a worktree');
  };
  const parts = fold(file).split(/[\\/]+/);
  if (parts.some((p, i) => p === '.claude' && parts[i + 1] === 'worktrees')) refuse();
  for (const root of worktrees) {
    const rel = pathApi.relative(fold(pathApi.resolve(root)), fold(pathApi.resolve(file)));
    if (rel === '' || (rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel))) refuse();
  }
}

/** The worktree roots as a checked list of absolute paths. */
function worktreeRoots(worktrees, platform) {
  if (!Array.isArray(worktrees)) throw new Error('worktrees must be a list of absolute worktree paths');
  for (const root of worktrees) {
    if (typeof root !== 'string' || !pathApiFor(platform).isAbsolute(root) || /[\r\n\0]/.test(root))
      throw new Error('worktrees must be a list of absolute worktree paths');
  }
  return worktrees;
}

/**
 * The policy must be a policy host by ./bridge.cjs's own rule (isPolicyHost: the POLICY_HOST name, no fixtures/ or
 * __tests__/ folder on the way), else the bridge would refuse it at every hook run; a plan that names one fails here.
 */
function checkPolicyHost(policy) {
  if (!isPolicyHost(policy)) throw new Error('The policy must be a policy host (policy*.js or .cjs), not a fixture or a test file');
}

/** The shell for the plan: on win32 cmd (default) or powershell, elsewhere sh; anything else throws. */
function shellFor(platform, shell) {
  if (platform === 'win32') {
    const chosen = shell ?? 'cmd';
    if (!WIN_SHELLS.includes(chosen)) throw new Error(`Hook shell on Windows must be one of ${WIN_SHELLS.join(', ')}`);
    return chosen;
  }
  if (shell !== undefined && shell !== 'sh') throw new Error('Hook shell outside Windows is sh');
  return 'sh';
}

/**
 * @param {{ node: string, bridge: string, policy: string, groupName?: string, timeout?: number, platform?: string,
 *   shell?: string }} o
 *   node, bridge, policy: absolute paths (setup passes ./policyAntigravity.js as the policy); timeout: seconds per hook run (1-120, default HOOK_TIMEOUT_SEC; a shorter one gets the old budget);
 *   shell: the shell Antigravity runs the hook command with. On win32 'cmd' (default, as the prototype read the hooks
 *   doc) or 'powershell' (the command then starts with the call operator `&`: a quoted path alone is only a string
 *   there); elsewhere 'sh'. Which one Antigravity really uses is a required check before B2 installs anything.
 *   worktrees: the absolute roots of the repo's worktrees (`git worktree list`); a bridge or policy inside one, or under
 *   `.claude/worktrees/`, is refused, and the policy must be a policy host by ./bridge.cjs's rule (AG-SEC-1).
 */
function buildHookPlan({ node, bridge, policy, groupName = 'ravenseat-guards', timeout = HOOK_TIMEOUT_SEC, platform = process.platform, shell, worktrees = [] }) {
  if (typeof groupName !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(groupName)) throw new Error('Invalid hook groupName');
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120) {
    throw new Error('timeout must be an integer between 1 and 120 seconds');
  }
  const roots = worktreeRoots(worktrees, platform);
  const hookShell = shellFor(platform, shell);
  // PowerShell: a quoted path alone is only a string, so the call operator. cmd (AG-SEC-1, audit P1): `cmd /c` strips
  // the first and the last quote of a line that starts with one and holds more than two, which breaks
  // `"node" "bridge" --policy "policy"`; a line that starts with `call` keeps every quote (WIN_UNSAFE already refuses the
  // % and ^ that call would read again).
  const call = hookShell === 'powershell' ? '& ' : hookShell === 'cmd' ? 'call ' : '';
  const command = `${call}${quote(node, platform)} ${quote(bridge, platform)} --policy ${quote(policy, platform)} --timeout ${timeout}`;
  checkPolicyHost(policy);
  for (const file of [bridge, policy]) refuseInWorktree(file, roots, platform);
  const handler = Object.freeze({ type: 'command', command, timeout });
  // Fix round 1 (security M3): every tool reaches the hook, so MCP and unknown tools meet policy.js assessOtherTool
  // instead of passing unseen. A fixed list of names would let any tool not on it through.
  const preToolMatcher = '*';

  return {
    installed: false,
    targetFile: PLUGIN_LAYOUT.hooks,
    shell: hookShell,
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
      'verify PreToolUse deny, ask and force_ask behavior, and what a bridge exit 2 does',
      'verify Stop continuationActive loop guard',
      'ensure hooks are not double-registered in both .agents/hooks.json and plugin/hooks.json (A4)',
      `confirm the shell Antigravity runs a hook command with (this plan assumes ${hookShell})`,
      'confirm the policy.js hook guard covers the install folder (.agents/ or ~/.gemini/) before B2 writes hooks.json there',
    ],
  };
}

/**
 * COMPACT-CLIENTS-1: where Antigravity compacts a session of the queue. agy reads it from this variable only (its own changelog names
 * it; settings.json has no key for it), and a hook cannot set a variable of the agy that runs it. So the runs Ravenseat starts
 * get it (./index.js PROGRAM.envDefaults), and setup prints the line for the session the user starts. Seen with agy 1.6.4
 * (28 Dec 2026, a limit of 25000): it compacted, and did not without the variable.
 */
const COMPACT = Object.freeze({ env: 'AGY_CLI_AUTO_COMPACT_OVERRIDE', tokens: 300_000 });

/** What setup says about it. A value the user has set is theirs, and the runs Ravenseat starts get that one. */
function compactLine({ env = process.env, platform = process.platform } = {}) {
  if (env[COMPACT.env]) return `Automatic compaction: your own ${COMPACT.env} is kept.`;
  const start = platform === 'win32' ? `$env:${COMPACT.env}="${COMPACT.tokens}"; agy   (PowerShell)` : `${COMPACT.env}=${COMPACT.tokens} agy`;
  return `Automatic compaction: setup cannot set it for a session you start yourself. To have the one that runs the queue compact at ${COMPACT.tokens} tokens, start it with: ${start}. Builders and reviewers that Ravenseat starts get it by themselves.`;
}

/** Is this a version the plugin manifest can have (semver)? */
const isVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v);

/**
 * @param {{ pluginName?: string, displayName?: string, version: string|null, description?: string,
 *   hookPlan: ReturnType<typeof buildHookPlan>, cliPath: string }} o version: the Ravenseat version to stamp (the
 *   caller reads it from the install, so it never goes stale here), or null when it is unknown: the manifest then has
 *   none; cliPath: absolute path to ravenseat.mjs
 */
function buildPluginPlan({
  pluginName = 'ravenseat',
  displayName = 'Ravenseat',
  version,
  description = 'Local multi-agent work queue orchestrator for Antigravity: structured tasks, reviews, gates, and owner decisions.',
  hookPlan,
  cliPath,
  platform = process.platform,
}) {
  if (!/^[a-z][a-z0-9-]*$/.test(pluginName)) throw new Error('pluginName must be lowercase kebab-case');
  if (version !== null && !isVersion(version)) {
    throw new Error('version must be a semver string from the install, or null when it is unknown');
  }
  if (!hookPlan || typeof hookPlan.hooksJson !== 'object') throw new Error('hookPlan from buildHookPlan() is required');
  // By the target platform's rules, as the hook paths (AG-SEC-1, audit P1: this used the host's path.isAbsolute).
  if (typeof cliPath !== 'string' || !pathApiFor(platform).isAbsolute(cliPath) || /[\r\n\0]/.test(cliPath)) {
    throw new Error('Absolute cliPath to ravenseat.mjs is required');
  }

  return {
    installed: false,
    installLocations: { workspace: `.agents/plugins/${pluginName}`, global: `~/.gemini/config/plugins/${pluginName}` },
    files: {
      [PLUGIN_LAYOUT.manifest]: {
        name: pluginName,
        displayName,
        ...(version === null ? {} : { version }),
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

module.exports = { buildHookPlan, buildPluginPlan, isVersion, COMPACT, compactLine,SKILLS, AGENTS, HOOK_TIMEOUT_SEC };

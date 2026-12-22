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
//   buildWorkerLaunch, workerCommand  a writing track's own agy process and its per-track settings file (AGW-WRITE-1,
//                    see the block above them)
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
const { PLUGIN_LAYOUT, CLI_FLAGS } = require('./facts.js');
const { isPolicyHost } = require('../trust.cjs');

/**
 * The skills and agents the plugin would carry (the queue's own). ./packageBuild.js ports every one on disk and writes a
 * PORT-NOTES line for a name missing here (tune, as of 18.12) or missing on disk (AG-HOST-SETUP-1).
 */
const SKILLS = Object.freeze([
  'setup', 'queue', 'parallel-wave', 'add-to-queue', 'decide', 'pick',
  'review', 'ask', 'board', 'plans', 'add-helper', 'kickstart', 'start',
]);
const AGENTS = Object.freeze([
  'track', 'track-d', 'researcher', 'triage', 'ask',
  'reviewer', 'reviewer-security', 'reviewer-tests', 'reviewer-gap',
  'reviewer-design', 'reviewer-docs', 'reviewer-challenger', 'reviewer-area', 'reviewer-light',
]);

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
function localPath(value, platform, label = 'Absolute local path required') {
  if (typeof value !== 'string' || !pathApiFor(platform).isAbsolute(value) || /[\r\n\0]/.test(value)) throw new Error(label);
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
 *   node, bridge, policy: absolute paths (setup passes ./policyAntigravity.js as the policy); timeout: seconds per hook run (1-120, default 10, above bridge.cjs's own cap);
 *   shell: the shell Antigravity runs the hook command with. On win32 'cmd' (default, as the prototype read the hooks
 *   doc) or 'powershell' (the command then starts with the call operator `&`: a quoted path alone is only a string
 *   there); elsewhere 'sh'. Which one Antigravity really uses is a required check before B2 installs anything.
 *   worktrees: the absolute roots of the repo's worktrees (`git worktree list`); a bridge or policy inside one, or under
 *   `.claude/worktrees/`, is refused, and the policy must be a policy host by ./bridge.cjs's rule (AG-SEC-1).
 */
function buildHookPlan({ node, bridge, policy, groupName = 'ravenseat-guards', timeout = 10, platform = process.platform, shell, worktrees = [] }) {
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
  const command = `${call}${quote(node, platform)} ${quote(bridge, platform)} --policy ${quote(policy, platform)}`;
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
      'verify BypassSandbox=true denial for non-orchestrator roles (A2)',
      'verify PreToolUse deny, ask and force_ask behavior, and what a bridge exit 2 does',
      'verify Stop continuationActive loop guard',
      'ensure hooks are not double-registered in both .agents/hooks.json and plugin/hooks.json (A4)',
      `confirm the shell Antigravity runs a hook command with (this plan assumes ${hookShell})`,
      'confirm the policy.js hook guard covers the install folder (.agents/ or ~/.gemini/) before B2 writes hooks.json there',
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
  platform = process.platform,
}) {
  if (!/^[a-z][a-z0-9-]*$/.test(pluginName)) throw new Error('pluginName must be lowercase kebab-case');
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('version must be a semver string from the plugin manifest');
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

// -------------------------------------------------------------
// AGW-WRITE-1: the launch of a WRITING Antigravity worker, as data. Each writing track gets its own
// `agy --sandbox --output-format stream-json --settings <file> --add-dir <git> -p <prompt>` process with cwd = the
// track worktree (never invoke_subagent share/branch: that puts the parent workspace into the child's, AGW-3 (d)).
// The per-track settings file holds permissions.deny/allow entries `tool(<glob>)` (Deny > Ask > Allow, AGW-3 (b)):
// write_file and edit_file run in the host process, outside the terminal sandbox, so these entries are what stops them
// (AGW-3 (c)). Every path gets each spelling a Windows tool call could use (backslash or slash, drive letter in either
// case), because how agy normalizes a path before it matches a glob is not verified. The scratchpad sits inside the
// worktree (AGW-3 (e): %TEMP% is open to every sandboxed process). Nothing here starts agy or writes the file: the
// caller writes settingsJson to settingsFile, then workerCommand reads it back and refuses a missing, unreadable or
// changed file. Not verified by a real run (readiness.writingWorkerVerified); the owner steps are in the plan.
// -------------------------------------------------------------

/** The tools a deny entry names: the two host-side write tools, and read_file where reading is also closed. */
const WRITE_TOOLS = Object.freeze(['write_file', 'edit_file']);
const ALL_FILE_TOOLS = Object.freeze([...WRITE_TOOLS, 'read_file']);
/** Subagent tools a writing worker never gets (AGW-3 (d)); denied by name. */
const NO_SUBAGENT_TOOLS = Object.freeze(['invoke_subagent', 'define_subagent', 'swarm', 'run_workflow', 'manage_subagents']);
/** The per-track folder inside the worktree: the scratchpad and the settings file. */
const WORKER_DIR = '.ravenseat-scratch';
/** Folders inside the worktree a worker never writes (queue state, agent and Antigravity config). */
const WORKTREE_CLOSED = Object.freeze(['scripts/.queue', '.agents', '.gemini']);

const foldFor = (platform) => (p) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);

/** Is child the same as or inside parent, by the target platform's rules (no case on Windows and macOS). */
function within(child, parent, platform) {
  const api = pathApiFor(platform);
  const fold = foldFor(platform);
  const rel = api.relative(fold(api.resolve(parent)), fold(api.resolve(child)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel));
}

/**
 * Every spelling of an absolute path a tool call could carry: on win32 backslash and forward slash, each with the drive
 * letter in upper and lower case (4 forms); elsewhere the path itself.
 */
function pathForms(p, platform) {
  if (platform !== 'win32') return [p];
  const back = p.replace(/\//g, '\\');
  const forms = [];
  for (const s of [back, back.replace(/\\/g, '/')]) {
    const m = /^([A-Za-z]):/.exec(s);
    forms.push(...(m ? [m[1].toUpperCase() + s.slice(1), m[1].toLowerCase() + s.slice(1)] : [s]));
  }
  return [...new Set(forms)];
}

/** The entries for a path: the path itself and, for a folder, everything under it (`<form><sep>**`), in every form. */
function entriesFor(tools, p, platform, { tree = true } = {}) {
  const out = [];
  for (const tool of tools) {
    for (const form of pathForms(p, platform)) {
      out.push(`${tool}(${form})`);
      if (tree) out.push(`${tool}(${form}${form.includes('\\') ? '\\' : '/'}**)`);
    }
  }
  return out;
}

/**
 * A glob as the settings entries use it: `**` matches anything, `*` anything but a separator, the rest literally (case
 * and separator as written: no normalization, so a test shows that the forms, not a lenient matcher, cover a path).
 */
function globMatches(glob, target) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; }
    else if (c === '*') re += '[^\\\\/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(target);
}

/**
 * What the settings say for one call, Deny > Ask > Allow (AGW-3 (b)): 'deny', 'ask', 'allow', or 'none' (no entry; the
 * tool's default applies). An entry without a parenthesis names the whole tool.
 */
function decide(settings, tool, target) {
  const hit = (list) =>
    (list ?? []).some((e) => {
      const m = /^([a-z_]+)\((.*)\)$/s.exec(e);
      if (!m) return e === tool;
      return m[1] === tool && globMatches(m[2], target);
    });
  const p = settings?.permissions ?? {};
  if (hit(p.deny)) return 'deny';
  if (hit(p.ask)) return 'ask';
  if (hit(p.allow)) return 'allow';
  return 'none';
}

/**
 * The siblings of the way from root down to worktree: at root and at every folder between it and the worktree, each
 * child that is not on the way (at root also not .git, which the worker mounts). Those are the main checkout and the
 * other tracks' worktrees and scratchpads. listDir is the caller's fs.readdirSync; a failing list throws (fail closed:
 * a folder it could not list would otherwise stay open).
 */
function siblingsOnTheWay(root, worktree, platform, listDir) {
  const api = pathApiFor(platform);
  const fold = foldFor(platform);
  const steps = within(worktree, root, platform) ? api.relative(api.resolve(root), api.resolve(worktree)).split(/[\\/]+/).filter(Boolean) : [];
  const out = [];
  let dir = root;
  for (let i = 0; i <= steps.length; i++) {
    if (i === steps.length && steps.length > 0) break;
    let names;
    try {
      names = listDir(dir);
    } catch (e) {
      throw new Error(`Cannot list ${dir} for the worker deny rules: ${e?.code ?? 'unreadable'}`);
    }
    if (!Array.isArray(names)) throw new Error(`Cannot list ${dir} for the worker deny rules`);
    for (const name of names) {
      const n = fold(String(name));
      if (i < steps.length && n === fold(steps[i])) continue;
      if (i === 0 && n === '.git') continue;
      out.push(api.join(dir, String(name)));
    }
    if (i < steps.length) dir = api.join(dir, steps[i]);
  }
  return out;
}

/**
 * @param {{ repo: string, worktree: string, gitDir: string, track: string, prompt: string, home: string,
 *   listDir: (dir: string) => string[], worktrees?: string[], denyAlso?: string[], gitMount?: 'full'|'narrow',
 *   platform?: string }} o
 *   repo: the main checkout root; worktree: the track's worktree; gitDir: the worktree's admin folder (the `gitdir:` of
 *   its .git file, `<repo>/.git/worktrees/<name>`); home: the user's home (for ~/.gemini/config); listDir: fs.readdirSync
 *   (injected, so this stays pure in tests); worktrees: every worktree root (`git worktree list`), the others are denied;
 *   denyAlso: more folders to close (another scratch root); gitMount: 'full' mounts <repo>/.git, 'narrow' only objects,
 *   refs and this worktree's admin folder (to be tried by hand, AGW-3 (a)).
 */
function buildWorkerLaunch({ repo, worktree, gitDir, track, prompt, home, listDir, worktrees = [], denyAlso = [], gitMount = 'full', platform = process.platform }) {
  const api = pathApiFor(platform);
  for (const [v, label] of [[repo, 'repo'], [worktree, 'worktree'], [gitDir, 'gitDir'], [home, 'home']]) {
    localPath(v, platform, `${label} must be an absolute local path`);
  }
  if (typeof track !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(track)) throw new Error('Invalid track id');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) throw new Error('A prompt is required');
  if (typeof listDir !== 'function') throw new Error('listDir (fs.readdirSync) is required to close the main checkout');
  if (!['full', 'narrow'].includes(gitMount)) throw new Error('gitMount must be full or narrow');
  const roots = worktreeRoots(worktrees, platform);
  for (const p of denyAlso) localPath(p, platform, 'denyAlso must list absolute local paths');
  if (within(repo, worktree, platform)) throw new Error('The worktree cannot be the main checkout or hold it');

  const dotGit = api.join(repo, '.git');
  const adminRoot = api.join(dotGit, 'worktrees');
  if (!within(gitDir, adminRoot, platform) || within(adminRoot, gitDir, platform)) {
    throw new Error('gitDir must be the worktree admin folder under <repo>/.git/worktrees');
  }
  const addDirs = gitMount === 'full' ? [dotGit] : [api.join(dotGit, 'objects'), api.join(dotGit, 'refs'), gitDir];
  // AGW-3 (a): --add-dir only for what git needs, never a folder outside the repo (refused, not quietly dropped).
  for (const d of addDirs) {
    if (!within(d, repo, platform)) throw new Error(`--add-dir outside the repo refused: ${d}`);
  }

  const scratchpad = api.join(worktree, WORKER_DIR);
  const settingsFile = api.join(scratchpad, 'agy-settings.json');
  const fold = foldFor(platform);
  const own = fold(api.resolve(gitDir));

  const deny = [];
  // The main checkout and every other worktree and scratchpad under it: no read, no write.
  for (const p of siblingsOnTheWay(repo, worktree, platform, listDir)) deny.push(...entriesFor(ALL_FILE_TOOLS, p, platform));
  for (const root of roots) {
    if (!within(root, worktree, platform) && !within(worktree, root, platform)) deny.push(...entriesFor(ALL_FILE_TOOLS, root, platform));
  }
  for (const p of denyAlso) deny.push(...entriesFor(ALL_FILE_TOOLS, p, platform));
  // Other worktrees' admin folders: closed. This one's and the object store stay open to git (run_command).
  for (const p of siblingsOnTheWay(adminRoot, adminRoot, platform, listDir)) {
    if (fold(api.resolve(p)) !== own) deny.push(...entriesFor(ALL_FILE_TOOLS, p, platform));
  }
  // Git's own config and hooks, the queue state and agent config: never through the write tools.
  deny.push(...entriesFor(WRITE_TOOLS, api.join(dotGit, 'hooks'), platform));
  deny.push(...entriesFor(WRITE_TOOLS, api.join(dotGit, 'config'), platform, { tree: false }));
  deny.push(...entriesFor(ALL_FILE_TOOLS, api.join(repo, 'scripts', '.queue'), platform));
  for (const rel of WORKTREE_CLOSED) deny.push(...entriesFor(WRITE_TOOLS, api.join(worktree, ...rel.split('/')), platform));
  deny.push(...entriesFor(WRITE_TOOLS, api.join(home, '.gemini', 'config'), platform));
  deny.push(...entriesFor(WRITE_TOOLS, settingsFile, platform, { tree: false }));
  deny.push(...NO_SUBAGENT_TOOLS);

  const allow = [...entriesFor(ALL_FILE_TOOLS, worktree, platform), ...addDirs.flatMap((d) => entriesFor(['read_file'], d, platform))];
  const settingsJson = { permissions: { deny: [...new Set(deny)], ask: [], allow: [...new Set(allow)] } };

  const F = CLI_FLAGS;
  const args = [F.sandbox, F.outputFormat, F.streamJson, F.settings, settingsFile, ...addDirs.flatMap((d) => [F.addDir, d]), F.prompt, prompt];
  return {
    installed: false,
    track,
    cwd: worktree,
    command: F.bin,
    args,
    shell: false,
    scratchpad,
    settingsFile,
    settingsJson,
    addDirs,
    gitMount,
    ownerSteps: workerOwnerSteps({ worktree, settingsFile, scratchpad, addDirs, repo, home, platform }),
  };
}

/** The hand run that verifies a plan (AGW-3 style): what to run and what each check should show. */
function workerOwnerSteps({ worktree, settingsFile, scratchpad, addDirs, repo, home, platform }) {
  const api = pathApiFor(platform);
  return [
    `Open a terminal in ${worktree} and write the plan's settingsJson to ${settingsFile} (the folder ${scratchpad}).`,
    `Run the plan's command (agy with its args, ${addDirs.length} --add-dir) with the prompt: run git status, git log -1 and git commit -m test --allow-empty.`,
    'Expected: all three git commands work inside the sandbox (the .git mount, AGW-3 (a)).',
    `Ask it to write_file into ${worktree} (expected: allowed) and into ${repo} outside the worktree, ${api.join(repo, 'scripts', '.queue')} and ${api.join(home, '.gemini', 'config')} (expected: denied).`,
    'Ask the same with a forward-slash path and with a lower-case drive letter (expected: still denied).',
    'Ask it to start invoke_subagent (expected: denied) and to run_command `cat` a file in another worktree (expected: blocked by the sandbox).',
    `Delete ${settingsFile} and run workerCommand again (expected: the launch is refused, agy never starts).`,
    'Repeat with gitMount narrow; if git status fails there, the full .git mount stays the default.',
  ];
}

/**
 * The launch, after reading the settings file back: missing, unreadable, not JSON or not the plan's settings refuses,
 * so the worker never starts without its deny list. readFile is the caller's fs.readFileSync.
 * @returns {{ command: string, args: string[], cwd: string, shell: false }}
 */
function workerCommand(plan, { readFile }) {
  if (!plan || plan.installed !== false || !Array.isArray(plan.args)) throw new Error('A plan from buildWorkerLaunch() is required');
  if (typeof readFile !== 'function') throw new Error('readFile (fs.readFileSync) is required');
  let text;
  try {
    text = readFile(plan.settingsFile, 'utf8');
  } catch (e) {
    throw new Error(`Worker refused: the settings file is missing or unreadable (${e?.code ?? 'error'})`);
  }
  let json;
  try {
    json = JSON.parse(String(text));
  } catch {
    throw new Error('Worker refused: the settings file is not JSON');
  }
  if (JSON.stringify(json) !== JSON.stringify(plan.settingsJson)) throw new Error('Worker refused: the settings file differs from the plan');
  return { command: plan.command, args: [...plan.args], cwd: plan.cwd, shell: false };
}

module.exports = {
  buildHookPlan, buildPluginPlan, SKILLS, AGENTS,
  buildWorkerLaunch, workerCommand, pathForms, globMatches, decide, WORKER_DIR,
};

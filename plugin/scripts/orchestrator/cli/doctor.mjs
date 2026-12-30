// =============================================================
// cli/doctor.mjs: `ravenseat doctor`, a read-only health check of the queue setup.
//
// Each check prints one line OK, WARN or FAIL with what it saw, and a one-line fix hint when it is not OK:
//   node        the Node version (>= 20, package.json engines), and that `node` is found on PATH the way the hooks
//               start it (exec form: command "node" spawned without a shell)
//   hooks       the hooks file (plugin: <plugin>/hooks/hooks.json, vendored: .claude/settings.json) parses, lists every
//               queue hook under its events (setupSources.hooksCoverage) and every hook script it names exists; the push
//               and write guard's onFailure against guards.onHookFailure (lib/hookFailure.js: WARN on a mismatch, INFO
//               for allow in a plugin install, whose hooks.json always blocks)
//   config      queue.config.json parses, has no unknown keys (WARN) and no value of the wrong type (FAIL)
//   issues      only when issues.labelMap is set and wrong: one WARN with the expected shape (never FAIL)
//   queue       queue.json (and plans.json, follow.json when they exist) parse
//   surface     the git hooks and config that run code against the accepted baseline (lib/gitSurfaceBaseline.js): WARN on
//               a difference; no baseline yet is OK (the first command that runs code records it, doctor never does)
//   lock        a lock (<dataFolder>/.lockState) older than 60 s: a process died holding it
//   worktrees   folders under <mainTree>/.claude/worktrees without .git (a half-deleted worktree blocks agent starts),
//               and git worktrees whose folder is gone (`git worktree list --porcelain`)
//   branches    queue branches of done or cancelled tasks, and merged agent branches, still there (WARN only)
//   disk        FR-22: INFO with free disk on the worktree drive and the count of Ravenseat temp folders; WARN under
//               loadGuard.minFreeDiskGb, with the tidy command
//   pnpm        TTM-6: only with pnpm-lock.yaml: INFO with the worktree tip (virtualStoreType: global, sharedLinks for
//               packages/*/node_modules); WARN when the worktree folder and the pnpm store are on different drives
//   tidy        only when there is something: one INFO row with how many merged, clean worktrees (anywhere on disk) and
//               merged queue branches with no worktree `ravenseat tidy --execute` would remove, and their size
//               (lib/tidy.js). Never WARN or FAIL; off with tidy.doctor false
//   cleanup     only when there is something: one INFO row with what the cleanup sweep (CLEANUP-1, cli/cleanupSweep.mjs,
//               run by pulse-check at most every 15 min) would remove per kind, from a dry run. Never WARN or FAIL
//   machine     cores and memory against maxConcurrent (lib/machineAdvice.js, an estimate): OK, or WARN when maxConcurrent
//               is above the suggestion; never FAIL
//   processes   the process guard (lib/processGuard.js): WARN per process Ravenseat started that outlived its starter or
//               its time budget, with the stop command; INFO for long heavy runs without a track; OK otherwise. It
//               removes the register files of dead pids, and stops processes only with processGuard.autoKill on
//   overtime    only when there is one: WARN for running tracks over tracks.overtimeFactor x their estimate
//   budget      WARN when no daily budget is set (`ravenseat limit dailyBudget <usd>`); never FAIL, quiet guidance
//               hides it
//   git         FAIL when `git` is not found on PATH at all (red team scenario 14).
//               INFO when git is older than 2.38: no `git merge-tree --write-tree`, so the conflict prediction
//               (lib/conflictPredict.js) falls back to file overlap (QUEUE_GIT_VERSION overrides the version, tests)
//   ci-cost     only with --all: .github/workflows/*.yml that run on push: INFO without concurrency cancel-in-progress or a
//               paths/paths-ignore filter (a text scan, lib/pushBatch.js workflowCost)
//   settings    one WARN line naming every guard weaker than its default (the registry's weakens, lib/settingsView.js
//               doctorRows), INFO for what lite softens and for each protectedPaths.remove entry; quiet guidance keeps it.
//               One INFO line names the internal settings queue.config.json still sets, old value next to the default
//               (SETTINGS-HIDE-1, lib/settingsView.js internalLine; `settings prune` removes them), and one INFO line the
//               retired settings it still sets, which are ignored (SETTINGS-CUT-A, retiredLine). One INFO line names the
//               always-on guards it still sets off, which are ignored and never counted as weakened (SAFETY-ALWAYS-ON-1,
//               lib/alwaysOn.js infoLine)
//   merge, hooks-off, managed, permission-hook, in-base (cli/doctorRepo.mjs): a lingering MERGE_HEAD in the main checkout,
//               disableAllHooks in a Claude Code settings file, company settings that switch off the hooks or the
//               permission rules (no row when there are none), done tasks whose merge commit or branch is not in
//               baseBranch (all WARN); a PermissionRequest hook in the project settings that can answer the guards'
//               approval questions (INFO, never changed)
//   taxonomy    only when something is wrong: one WARN naming what a project's docs/queue/failure-classes.json or
//               failure-rules.json has that was ignored (lib/failureRules.js projectWarnings); the core list applies
//   briefs      only when something is wrong: one WARN per path in docs/queue/briefs/ that matches no tracked file
//               (lib/briefs.js stalePaths)
//   canary      the client format canary on the tail of the project's newest transcript (lib/clientCanary.js): OK when
//               it reads as expected, INFO for a Claude Code version newer than the fixtures (only with --all: it
//               reads as expected, so it is no gap), WARN for rows read differently (unknown row types, turns without
//               usage, unknown API errors); never FAIL, no row without a transcript or with client.canary off. Type
//               names and counts only, never content
//   plugin      the Ravenseat installs Claude Code lists (lib/pluginInstall.js, IN-2, read only and offline): the running
//               copy (WARN when older than its marketplace clone, with the update commands for that copy; FX-3: WARN
//               "running X, installed Y: restart Claude Code" when older than the install it belongs to, INFO when the
//               install is older than the repo's plugin/.claude-plugin/plugin.json), every install
//               marked active here, other project or turned off here, a WARN when two are on for this folder (with the
//               enabledPlugins line, never written), an INFO for files that cannot be read; never FAIL; always on
//               (fixed since SETTINGS-CUT-B)
//   code mode   only while Claude Code's Code Mode is on (CLAUDE_CODE_EXPERIMENTAL_CODE_MODE in the environment or in
//               ~/.claude/settings.json, read only, lib/codeMode.js): one INFO row on what it means for the guards and
//               the cost figures; never WARN or FAIL, none with codeMode.policy off
//   mcp-instructions the MCP servers whose instructions load into every agent turn (TOK-2, read only): the configured ones
//               (.mcp.json, the user's .claude.json) and the measured size in the newest transcript's head; one INFO row,
//               OK when there are none, names and sizes only, never the text; off with instructionSize.mode off
//   session rows only when no settings file Claude Code reads runs the queue's statusline.mjs: one INFO row with the
//               exact statusLine setting (the orchestrator's own cost needs it); read only, never WARN, never writes
//   cloud rows  only with features.cloud on: what cloud tracks need (lib/cloudSetup.js), read locally; the setup itself is
//               `ravenseat cloud setup`
//   links       only when there is a finding: one INFO row with counts over the open tasks' links (cli/taskLinksCheck.mjs):
//               dead links, anchors without a heading, gitignored sources, private links and tasks that link somewhere
//               but have nothing to read. Counts only, never a path or an id; off with links.doctor false
//   update      only when a newer ravenseat is out and not dismissed: one INFO row with the update command (cli/update.mjs).
//               Never WARN or FAIL. With a cache older than 24 h it checks GitHub first (3 s timeout); none in --json,
//               an agent or CI; off with updates.check false
//   terminal    only in a plugin install: OK with the full node command that runs ravenseat in the user's own terminal,
//               where the plugin's bin folder is not on PATH (OWNER-SHELL-1); PATH is never changed
//   clients     only when a task or clients.<id>.autoLaunch uses codex or antigravity: is its program on PATH, installed
//               but not on this session's PATH, or not found (lib/clientPresence.js); never WARN or FAIL
//   sign-in     per client in use, and the one that leads: OK signed in, WARN not signed in, with the command (INFO when no
//               task uses it), or INFO when it cannot be told. It asks the client's own status command and never prints
//               what that answered (lib/clientPresence.js signInRows); never FAIL. The tests ask no client unless
//               QUEUE_DOCTOR_CHECKS names this row
//   the safety baseline (cli/doctorBaseline.mjs, offline): secrets (a tracked .env or private key is FAIL), gates,
//               ci, lockfile, prod (productionBranch vs baseBranch), largefile
// Exit code 1 when any check FAILs, otherwise 0. It never changes anything: no lock, no write, no git command that
// writes (git runs read-only, as in cli/context.mjs). The exceptions are leftovers only: the clean gate copies past
// their age, the process register's files of dead pids, and (processGuard.autoKill, off by default) confirmed leftovers.
// QUEUE_HOOKS overrides the path to the hooks file (tests).
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueDoctor.test.ts.
// =============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { a, branchFor, CONFIG, CLI, FILE, FOLDER, FOLLOW_FILE, git, GIT_ROOT, HERE, KK, L, LOCK, MAIN_TREE, planCount, require, SF } from './context.mjs';
import { storeDoctorRows, storeJournalFix, storeJournalRows } from './store.mjs';
import { cloudSetupFacts } from './cloudParts.mjs';
import { BASELINE_CHECKS } from './doctorBaseline.mjs';
import { detachedWorktreeState, REPO_CHECKS } from './doctorRepo.mjs';
import { fixtureDoctorLine, idleGuardLines } from './inspection.mjs';
import { checkTree, trackedFiles } from './catalog.mjs';
import { doctorNotBuilding } from './notBuilding.mjs';
import { doctorDepsAudit } from './depsAudit.mjs';
import { doctorUpdateRows } from './update.mjs';
import { checkLinks } from './taskLinksCheck.mjs';
import { tidyOptions } from './tidy.mjs';
import { doctorRow as cleanupDoctorRow } from './cleanupSweep.mjs';
// keyscan: the last `secrets scan` from its file (roadmap 6b); never a scan here.
import { doctorKeyScan } from './secrets.mjs';

const SETUP = require('./lib/setupSources.js'); // setupSources, hooksCoverage, QUEUE_HOOKS (PICK-GATEWAY-4: not the whole board)
const QL = require('./lib/queueLock.js');
const PB = require('./lib/pushBatch.js');
const TW = require('./lib/testWeakening.js');
const RB = require('./lib/redOnBase.js');
const CP = require('./lib/conflictPredict.js');
const CW = require('./lib/ciWatch.js');
const GB = require('./lib/gitSurfaceBaseline.js');
const MG = require('./lib/mergeGuard.js');
const { escapeRe } = require('./lib/escapeRe.js');
const SV = require('./lib/settingsView.js');

/** The lowest Node major version the scripts support (package.json "engines"). */
const MIN_NODE = 20;
/** A lock older than this was left by a process that died (the same limit as withLock in cli/context.mjs). */
const STALE_LOCK_MS = 60_000;
/** The config objects whose keys are fixed: an unknown key in them is a typo. The others are open maps. */
const CLOSED = ['identity', 'cloud', 'gates', 'migrations', 'readGuard', 'loadGuard', 'qa', 'capacity', 'board', 'contextGuard', 'features', 'documents', 'proposals', 'push', 'secretScan', 'gitignoreCheck', 'permissionsCheck', 'dbGuard', 'testWeakening', 'gateQueue', 'gateTemp', 'usageLimit', 'stateSnapshots', 'reads', 'agentGuard', 'agentPushBlock', 'controlFiles', 'guardLog', 'gateEvidence', 'ownership', 'history', 'share', 'client', 'updates', 'deps', 'tidy', 'issues', 'codeMode', 'processGuard', 'tracks', 'doctor'];

const ok = (name, message) => ({ status: 'OK', name, message, fix: null });
const warn = (name, message, fix) => ({ status: 'WARN', name, message, fix });
const fail = (name, message, fix) => ({ status: 'FAIL', name, message, fix });
/** A hint that is not a problem on its own (counted, never an exit code). */
const info = (name, message, fix) => ({ status: 'INFO', name, message, fix });

/**
 * The value rules of the safety baseline keys beyond the type check (productionBranch has the default null, so the
 * type check cannot see a wrong type there).
 */
export function baselineProblems(own) {
  const out = [];
  const p = own.productionBranch;
  if (p !== undefined && p !== null && !(typeof p === 'string' && /^[^\s]+$/.test(p)))
    out.push('productionBranch must be a branch name or null');
  const d = own.deployCommands;
  if (Array.isArray(d) && d.some((x) => typeof x !== 'string' || !x.trim())) out.push('deployCommands must hold non-empty strings');
  const s = own.secretScan;
  if (s && typeof s === 'object' && !Array.isArray(s))
    for (const k of ['maxBytes', 'timeoutMs'])
      if (s[k] !== undefined && !(Number.isInteger(s[k]) && s[k] > 0)) out.push(`secretScan.${k} must be a whole number > 0`);
  out.push(...require('./lib/repoSecretScan.js').setupProblems(s)); // historyDepth, rescanDays (roadmap 6b)
  const rm = own.reads?.mode;
  if (rm !== undefined && !['wait', 'warn'].includes(rm)) out.push('reads.mode must be "wait" or "warn"');
  out.push(...RB.setupProblems(own.gates?.redOnBase));
  // The strict mode for fixes (lib/fixTests.js) reads the red on base verdict. Without the command there is none, so
  // every fix task would stop at merge: said here, where the setup is checked, not first at a merge.
  if (own.gates?.redOnBaseStrict === true && !RB.setup(own.gates))
    out.push('gates.redOnBaseStrict is on but gates.redOnBase is not set, so every fix task stops at merge: set gates.redOnBase to the test command');
  const gt = own.gates?.timeoutSec;
  if (gt !== undefined && gt !== null && !(Number.isInteger(gt) && gt >= 0))
    out.push('gates.timeoutSec must be a whole number >= 0 or null');
  const mb = own.largeFileMb;
  if (mb !== undefined && !(typeof mb === 'number' && mb > 0)) out.push('largeFileMb must be a number > 0');
  // instructionSize (lib/instructionSize.js): a broken value reads as its default, so it is named here.
  const is = own.instructionSize;
  if (is !== undefined) {
    if (!is || typeof is !== 'object' || Array.isArray(is)) out.push('instructionSize must be an object { mode, maxLines, maxChars }');
    else {
      if (is.mode !== undefined && !['warn', 'off'].includes(is.mode)) out.push('instructionSize.mode must be "warn" or "off"');
      for (const k of ['maxLines', 'maxChars'])
        if (is[k] !== undefined && !(Number.isInteger(is[k]) && is[k] > 0)) out.push(`instructionSize.${k} must be a whole number > 0`);
    }
  }
  // gateEvidence (owner decision B2): an unknown mode reads as own, so it is named here rather than silently ignored.
  // gates.runner and gates.clean (lib/gateClean.js): a broken value reads as its default, so it is named here.
  out.push(...require('./lib/gateClean.js').problems(own));
  const gm = own.gateEvidence?.mode;
  if (gm !== undefined && !['own', 'external', 'off'].includes(gm)) out.push('gateEvidence.mode must be "own", "external" or "off"');
  const ge = own.gateEvidence?.external;
  if (ge !== undefined && !(Array.isArray(ge) && ge.every((x) => typeof x === 'string' && x.trim())))
    out.push('gateEvidence.external must be a list of check names');
  // history (owner decision B5): an unknown value reads as the default, so it is named here.
  const hr = own.history?.rotateTimeLog;
  if (hr !== undefined && !['monthly', 'off'].includes(hr)) out.push('history.rotateTimeLog must be "monthly" or "off" (treated as monthly)');
  const hd = own.history?.archiveDoneAfterDays;
  if (hd !== undefined && hd !== null && !(Number.isInteger(hd) && hd >= 0))
    out.push('history.archiveDoneAfterDays must be a whole number >= 0 or null (treated as null: nothing is archived)');
  // queue.missionInlineMax is retired (SETTINGS-CUT-B1R): a leftover key is the retired-settings INFO line, not a check here.
  return out;
}

/** The kind of a JSON value for the type check: array, object, null or the typeof. */
const kind = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

/** The major version of a "v24.1.0" string, or NaN. */
const major = (v) => Number(String(v ?? '').replace(/^v/, '').split('.')[0]);

/** Node: this process's version, and the `node` the hooks spawn (PATH lookup, no shell). */
function checkNode() {
  const out = [];
  const own = process.versions.node;
  if (major(own) < MIN_NODE)
    out.push(fail('node', `Node ${own} is older than ${MIN_NODE}`, `install Node ${MIN_NODE} or newer`));
  else out.push(ok('node', `Node ${own}`));
  let hookNode = null;
  try {
    hookNode = execFileSync('node', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, windowsHide: true }).trim();
  } catch {
    /* not found on PATH */
  }
  if (!hookNode)
    out.push(
      fail('node', '`node` is not found on PATH; the hooks start it as "node" without a shell', 'put the Node folder on PATH, then restart the program you run the queue from'),
    );
  else if (major(hookNode) < MIN_NODE)
    out.push(fail('node', `the hooks get ${hookNode} from PATH, older than ${MIN_NODE}`, 'put a newer Node first on PATH'));
  else if (hookNode !== `v${own}`)
    out.push(warn('node', `the hooks get ${hookNode} from PATH, this command runs ${own}`, 'fine if both work; otherwise keep one Node on PATH'));
  else out.push(ok('node', `the hooks find ${hookNode} on PATH`));
  return out;
}

/** The hook scripts a hooks file names: [{ event, script }] with the script path as written. */
function hookScripts(settings) {
  const out = [];
  for (const [event, entries] of Object.entries(settings?.hooks ?? {}))
    for (const e of Array.isArray(entries) ? entries : [])
      for (const h of Array.isArray(e?.hooks) ? e.hooks : []) {
        const parts = [String(h?.command ?? ''), ...(Array.isArray(h?.args) ? h.args.map(String) : [])].join(' ');
        // The .mjs path, with or without quotes; the queue's scripts all live in scripts/orchestrator/. An unquoted
        // Windows path may hold a space (C:\Users\First Last\...): from the drive letter to the first .mjs is one path.
        for (const m of parts.matchAll(/"([^"]+\.mjs)"|'([^']+\.mjs)'|((?<!\S)[A-Za-z]:[\\/][^"'\r\n]*?\.mjs)|(\S+\.mjs)/g)) {
          const script = m[1] ?? m[2] ?? m[3] ?? m[4];
          if (/scripts[\\/]orchestrator[\\/]/.test(script)) out.push({ event, script });
        }
      }
  return out;
}

/** A hook path with the Claude Code variables filled in; relative paths are taken from the main tree. */
function expandHookPath(script, pluginRoot) {
  let p = script;
  for (const [name, value] of [
    ['CLAUDE_PLUGIN_ROOT', pluginRoot],
    ['CLAUDE_PROJECT_DIR', MAIN_TREE],
  ]) {
    if (value == null) continue;
    p = p.split(`\${${name}}`).join(value).split(`$${name}`).join(value).split(`%${name}%`).join(value);
  }
  return path.isAbsolute(p) ? p : path.resolve(MAIN_TREE, p);
}

/** Hooks: the file parses, every queue hook is listed, and every script it names exists. */
function checkHooks() {
  const src = SETUP.setupSources(HERE, MAIN_TREE, (p) => fs.existsSync(p));
  const file = process.env.QUEUE_HOOKS ?? src.hooksFile;
  const where = src.mode === 'plugin' ? 'the plugin' : 'the project';
  const reinstall = src.mode === 'plugin' ? 'reinstall or update the plugin' : `run ${CLI} setup again (vendored: node scripts/install.mjs)`;
  let settings;
  try {
    settings = SF.parseJson(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e?.code === 'ENOENT') return [fail('hooks', `no hooks file for ${where}: ${file}`, reinstall)];
    return [fail('hooks', `${file} does not parse: ${e.message}`, 'fix the JSON (a trailing comma is the usual cause)')];
  }
  const out = [];
  const cover = SETUP.hooksCoverage(settings);
  if (!cover.all) out.push(fail('hooks', `missing in ${file}: ${cover.missing.join(', ')}`, reinstall));
  const missing = hookScripts(settings).filter((h) => !fs.existsSync(expandHookPath(h.script, src.pluginRoot)));
  if (missing.length)
    out.push(
      fail(
        'hooks',
        `hook script(s) not found: ${[...new Set(missing.map((h) => `${h.script} (${h.event})`))].join(', ')}`,
        reinstall,
      ),
    );
  if (!out.length) out.push(ok('hooks', `${SETUP.QUEUE_HOOKS.length} queue hooks listed in ${file}, all scripts exist`));
  if (src.mode === 'plugin') { const dup = SETUP.duplicateHooksWarning(MAIN_TREE, os.homedir(), CLI); if (dup) out.push(warn('hooks', dup.message, dup.fix)); }
  // C2 (lib/hookFailure.js): the push and write guard's onFailure against guards.onHookFailure; no row when they match.
  const HF = require('./lib/hookFailure.js');
  const fl = HF.doctorLine({ hooks: settings.hooks, setting: HF.settingOf(CONFIG), mode: src.mode === 'plugin' ? 'plugin' : 'vendored' });
  if (fl) out.push((fl.status === 'WARN' ? warn : info)('hooks', fl.message, fl.fix));
  return out;
}

/** Config: parses, no unknown keys, the right types (compared with the defaults in lib/queueConfig.js). */
function checkConfig() {
  const file = KK.configFile(MAIN_TREE);
  let own;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    own = KK.parseConfigText(text);
  } catch (e) {
    if (e?.code === 'ENOENT')
      return [warn('config', `no ${path.basename(file)}: the defaults apply and the hooks stay off`, `run ${CLI} setup`), ...taskTypeRows({})];
    // The same reading as config() (lib/queueConfig.js readConfigFile): the queue commands stop on it, and the push
    // guard asks (main session) or denies (queue agents) every push, migration and deploy command until it is fixed.
    const at = KK.parseErrorPosition(e?.message, text);
    const where = at ? ` (line ${at.line}, column ${at.column})` : '';
    return [
      fail(
        'config',
        `${file} does not parse${where}: ${e.message}`,
        'fix the JSON (a trailing comma is the usual cause); until then the queue commands stop and the push guard asks before every push, migration and deploy',
      ),
    ];
  }
  if (kind(own) !== 'object') return [fail('config', `${file} must hold one JSON object`, 'wrap the settings in { }')];
  const S = KK.STANDARD;
  const unknown = [];
  const wrong = [];
  const skip = (k) => k.startsWith('$') || k.startsWith('_');
  // A retired setting (lib/queueConfig.js RETIRED_SETTINGS) is ignored and named in one INFO line by the settings
  // check, so it is no unknown key here; a top-level object that only held retired keys (zones) neither.
  const retired = Object.keys(KK.RETIRED_SETTINGS ?? {});
  const retiredTop = (k) => retired.some((r) => r.startsWith(`${k}.`));
  for (const [k, v] of Object.entries(own)) {
    if (skip(k)) continue;
    if (k === 'locks') { if (kind(v) !== 'object' || (v.mode != null && !['soft', 'hard'].includes(v.mode))) wrong.push('locks must be an object with mode soft or hard'); continue; } // DOCTOR-LOCKS-KEY-1: read by lib/logic/conflicts.js locksMode and hardLocks (LOCK-SOFT-1)
    if (!Object.hasOwn(S, k)) {
      if (!retiredTop(k)) unknown.push(k);
      // cicd-RV8 (review of SETTINGS-CUT-A2, L2): such an object (focus, zones, add, ...) is closed: a key in it that is
      // not itself retired is a typo or a stray key (zones.requireYes), named as unknown; one that is not an object too.
      else if (kind(v) !== 'object') unknown.push(k);
      // wait.cacheTtlSec and wait.stallSec are read (lib/waitMode.js setupFrom) and documented, with no row in STANDARD.
      else for (const n of Object.keys(v)) if (!skip(n) && !retired.includes(`${k}.${n}`) && !['wait.cacheTtlSec', 'wait.stallSec'].includes(`${k}.${n}`)) unknown.push(`${k}.${n}`);
      continue;
    }
    if (k === 'taskTypes') continue; // a fault in one stops nothing: a WARN row each below (lib/taskTypes.js)
    // protectedPaths: a list, or { add: [...], remove: [...] } (lib/mergeGuard.js resolveProtectedPaths).
    if (k === 'protectedPaths' && kind(v) === 'object') {
      if (MG.resolveProtectedPaths(v, S.protectedPaths).invalid)
        wrong.push('protectedPaths must be a list of paths or { "add": [...], "remove": [...] }');
      continue;
    }
    const want = kind(S[k]);
    if (v !== null && want !== 'null' && kind(v) !== want) wrong.push(`${k} is ${kind(v)}, expected ${want}`);
    if (want !== 'object' || kind(v) !== 'object') continue;
    for (const [n, w] of Object.entries(v)) {
      if (skip(n)) continue;
      if (!Object.hasOwn(S[k], n)) {
        if (CLOSED.includes(k) && !retired.includes(`${k}.${n}`)) unknown.push(`${k}.${n}`);
        continue;
      }
      // issues.labelMap's shape is checked by checkIssues (a WARN with the fix, never a FAIL): a broken map only turns
      // the routing off, it stops nothing.
      if (k === 'issues' && n === 'labelMap') continue;
      const wantN = kind(S[k][n]);
      // A default of "auto" also takes true or false (baseGate.enabled: false is the documented way to turn it off).
      if (S[k][n] === 'auto' && typeof w === 'boolean') continue;
      if (w !== null && wantN !== 'null' && kind(w) !== wantN) wrong.push(`${k}.${n} is ${kind(w)}, expected ${wantN}`);
    }
  }
  if (own.mode != null && !['lite', 'full'].includes(own.mode)) wrong.push(`mode is "${own.mode}", expected lite or full`);
  // EM-2: the writing style picks the style lines of CLAUDE.queue.md (lib/projectFiles.js forMode); another value
  // would silently act as coworker.
  const comm = own.communication?.mode;
  if (comm != null && !require('./lib/projectFiles.js').MODES.includes(comm))
    wrong.push(`communication.mode is "${comm}", expected default, coworker or engineer`);
  if (own.dependencyFiles != null && !['stop', 'warn'].includes(own.dependencyFiles)) wrong.push(`dependencyFiles is "${own.dependencyFiles}", expected stop or warn`);
  if (own.gitSurface != null && !GB.MODES.includes(own.gitSurface)) wrong.push(`gitSurface is "${own.gitSurface}", expected ${GB.MODES.join(', ')} (treated as stop)`);
  // SEAM-4 & SEAM-5: external commands must be argv lists (no shell strings) with bounded timeouts.
  wrong.push(...require('./lib/mergeHooks.js').setupProblems(own.merge?.hooks));
  wrong.push(...require('./lib/trackLauncher.js').setupProblems(own.tracks));
  wrong.push(...require('./lib/clientLaunch.js').setupProblems(own.clients));
  wrong.push(...require('./lib/clientRoutes.js').setupProblems(own.clientRoutes));
  wrong.push(...require('./lib/capacityProvider.js').setupProblems(own.capacity));
  wrong.push(...require('./lib/eventStream.js').setupProblems(own.events));
  // The push keys have value rules beyond the type (lib/pushBatch.js setupProblems).
  wrong.push(...PB.setupProblems(own.push).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The CI watch keys (lib/ciWatch.js setupProblems): off or github, positive interval and timeout.
  wrong.push(...CW.setupProblems(own.push).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The test-weakening markers must be valid regular expressions (lib/testWeakening.js setupProblems).
  wrong.push(...TW.setupProblems(own.testWeakening).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The inspection queue (lib/inspection.js setupProblems): mode on or off, whole numbers of 1 or more.
  wrong.push(...require('./lib/inspection.js').setupProblems(own.inspection).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The repeat count on class and area (lib/findingRepeats.js setupProblems): on/off as true or false, whole numbers.
  wrong.push(...require('./lib/findingRepeats.js').setupProblems(own.learning).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The reuse and scope facts (lib/scopeNotes.js setupProblems): on/off as true or false, names, the gap numbers.
  wrong.push(...require('./lib/scopeNotes.js').setupProblems(own.scopeNotes).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The project catalog's settings (lib/catalog.js setupProblems): index, checks, checkStop and captureAnswers.
  wrong.push(...require('./lib/catalog.js').setupProblems(own.catalog).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  // The dependency audit (lib/osv.js setupProblems): audit manual|off, privateScopes a list, auditStop true or false.
  wrong.push(...require('./lib/osv.js').setupProblems(own.deps).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  wrong.push(...baselineProblems(own).filter((p) => !wrong.some((w) => w.startsWith(p.split(' ')[0]))));
  const out = [];
  if (wrong.length) out.push(fail('config', `wrong type in ${path.basename(file)}: ${wrong.join('; ')}`, 'compare with queue.config.example.json'));
  if (unknown.length)
    out.push(warn('config', `unknown key(s) ignored: ${unknown.join(', ')}`, 'check the spelling against queue.config.example.json'));
  out.push(...taskTypeRows(own));
  // IN-12 #1: a top-level key written twice. JSON keeps the last one in silence, so an edit to the first did nothing.
  for (const d of KK.duplicateTopLevelKeys(text)) {
    const lines = d.lines.length === 2 ? `${d.lines[0]} and ${d.lines[1]}` : `${d.lines.slice(0, -1).join(', ')} and ${d.lines.at(-1)}`;
    out.push(
      warn(
        'config',
        `"${d.key}" is written ${d.lines.length === 2 ? 'twice' : `${d.lines.length} times`} (lines ${lines}) in ${path.basename(file)}; only the last one (line ${d.lines.at(-1)}) is used`,
        `merge them into one and delete the other; to change one value in place use ${CLI} settings set <key> <value>`,
      ),
    );
  }
  // IN-5 item 4: a timeLog left at the old default after dataFolder moved. WARN stops nothing and costs no tokens.
  // Review M1: also an unset timeLog whose old file is still there (the log split when the default started to follow).
  const leftBehind = KK.timeLogLeftBehind(own, MAIN_TREE);
  if (leftBehind)
    out.push(
      warn(
        'config',
        leftBehind,
        own.timeLog === undefined
          ? `set "timeLog": "${KK.STANDARD.timeLog}" in ${path.basename(file)} to keep the old file, or move it to ${KK.timeLogIn(own.dataFolder)}`
          : `delete the timeLog key in ${path.basename(file)} (it then follows dataFolder), or set it yourself`,
      ),
    );
  // IN-5 item 6: both layouts at once. The root file wins (projectRoot.configHome); the folder one is ignored.
  if (require('./lib/projectRoot.js').configHome(MAIN_TREE).both)
    out.push(
      warn(
        'config',
        'queue.config.json and .ravenseat/queue.config.json both exist; the root one wins and .ravenseat/queue.config.json is ignored',
        'keep one: delete or move the other',
      ),
    );
  if (!out.length) out.push(ok('config', `${path.basename(file)} parses, keys and types valid`));
  // IN-8 (finding #25): `modules` and `projectModuleSuggestion` are the old names of `areas` and projectAreaSuggestion.
  // Still read, so only an INFO row that names the new key; never WARN, it stops nothing.
  const oldNames = [
    ['modules', 'areas'],
    ['projectModuleSuggestion', 'projectAreaSuggestion'],
  ].filter(([old, now]) => own[old] !== undefined && own[now] === undefined);
  if (oldNames.length)
    out.push(
      info(
        'config',
        `old key name(s) still read: ${oldNames.map(([old, now]) => `${old} (now ${now})`).join(', ')}`,
        `rename the key(s) in ${path.basename(file)}; the value stays the same`,
      ),
    );
  return out;
}

/** The faults of the project's task types (lib/taskTypes.js), one WARN row each. A queue that does not parse has its own row. */
const taskTypeRows = (own) =>
  require('./lib/taskTypes.js')
    .setupLines({ cfg: own, queue: readJson(FILE)?.value })
    .map((line) => warn('config', line, `${CLI} types shows every type and what is wrong`));

/**
 * issues.labelMap (lib/githubIssues.js labelMapSetup): an object of label to task, plan, K, U, D, D+ or a type of the
 * project's own. A wrong shape or an unknown target is one WARN row with the fix, never a FAIL: the import then leaves that label unmapped (an
 * issue becomes a plan in the Inbox), which stops nothing. No row while the map is fine or not set.
 */
function checkIssues() {
  const file = KK.configFile(MAIN_TREE);
  let own;
  try {
    own = KK.parseConfigText(fs.readFileSync(file, 'utf8'));
  } catch {
    return []; // checkConfig names a missing or broken file
  }
  if (kind(own) !== 'object' || kind(own.issues) !== 'object' || !Object.hasOwn(own.issues, 'labelMap')) return [];
  const { problems } = require('./lib/githubIssues.js').labelMapSetup(own, readJson(FILE)?.value);
  if (!problems.length) return [];
  return [
    warn(
      'issues',
      `${problems.join('; ')} (the import leaves such a label unmapped, so the issue becomes a plan in the Inbox)`,
      `write it as "issues": { "labelMap": { "<label>": "task" } } with one of task, plan, K, U, D, D+ or a type of your own per label, or remove it`,
    ),
  ];
}

/** One JSON state file: OK, missing (null), or the parse error. */
function readJson(file) {
  try {
    return { value: SF.parseJson(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return e?.code === 'ENOENT' ? null : { error: e.message };
  }
}

const SS = require('./lib/stateSnapshots.js');
/** The rolling copies of queue.json that parse (lib/stateSnapshots.js), as one hint line, or null when there are none. */
function snapshotHint() {
  const copies = SS.list(FILE, SS.tiersFrom(CONFIG.stateSnapshots)).filter((c) => c.tasks != null);
  if (!copies.length) return null;
  return `Older copies: ${copies.map((c) => `${c.path} (${c.tasks} task(s), ${c.at})`).join('; ')}.`;
}

/** The state files in the data folder parse. */
function checkState() {
  const out = [];
  const q = readJson(FILE);
  if (!q) out.push(warn('queue', `no queue at ${FILE}`, `run ${CLI} init in a terminal, or type /ravenseat:setup in Claude Code`));
  else if (q.error)
    out.push(
      fail(
        'queue',
        `queue.json does not parse: ${q.error}`,
        // queue.json.prev (lib/stateFile.js) is the previous good state when it parses.
        [SF.recoveryHint(FILE) ?? 'restore it from queue.json.*.tmp or a backup; never edit it while the queue runs', snapshotHint()]
          .filter(Boolean)
          .join(' '),
      ),
    );
  else if (!Array.isArray(q.value?.tasks))
    out.push(fail('queue', 'queue.json has no tasks list', [`restore it from a backup, or ${CLI} init in a fresh data folder`, snapshotHint()].filter(Boolean).join(' ')));
  else {
    out.push(ok('queue', `queue.json parses (${q.value.tasks.length} task(s))`));
    const tierProblem = SS.tierProblem(CONFIG.stateSnapshots);
    if (tierProblem) out.push(warn('snapshots', `${tierProblem}; the default tiers are used`, 'fix stateSnapshots.tiers in queue.config.json'));
    // A dependency cycle among open tasks: add and edit refuse a new one, but a hand edit or an older queue can hold one.
    for (const c of L.dependencyCycles(q.value.tasks))
      out.push(
        warn(
          'queue',
          `dependency cycle: ${c.join(' -> ')} (none of these tasks can ever start)`,
          `remove one dependency: ${CLI} edit ${c[0]} --json '{"depends_on":[...]}'`,
        ),
      );
    // A temporary file of a process that is gone (lib/store/fileBackend.js writes queue.json.<pid>.<hex>.tmp, older
    // versions queue.json.<pid>.tmp, and renames it): a crash in the middle of a write. The queue above is fine and never
    // read it; the file is only left over (red team RT-21). The other families' leftovers are in the store row.
    let left = [];
    try {
      left = fs
        .readdirSync(path.dirname(FILE))
        .filter((n) => new RegExp(`^${escapeRe(path.basename(FILE))}(\\.prev)?\\.(\\d+)(\\.[0-9a-f]+)?\\.tmp$`).test(n))
        .filter((n) => !QL.pidAlive(Number(n.match(/\.(\d+)(?:\.[0-9a-f]+)?\.tmp$/)[1])));
    } catch {
      left = []; // error-ignored: an unreadable folder is reported by the checks that need it
    }
    if (left.length)
      out.push(
        info(
          'queue',
          `left over from an interrupted write: ${left.join(', ')} (queue.json itself is fine and never read it)`,
          `delete it when no ravenseat command is running: ${left.map((n) => path.join(path.dirname(FILE), n)).join(' ')} (or ${CLI} store sweep --tmp once it is 10 min old)`,
        ),
      );
  }
  for (const [name, file] of [
    ['plans.json', path.join(FOLDER, 'plans.json')],
    ['follow.json', FOLLOW_FILE],
  ]) {
    const r = readJson(file);
    // plans.json keeps plans.json.prev since LAGRING-1a: the hint names it when it parses.
    const prev = name === 'plans.json' ? SF.recoveryHint(file, { describe: planCount }) : null;
    if (r?.error) out.push(fail('queue', `${name} does not parse: ${r.error}`, prev ?? `restore ${name} from a backup`));
  }
  return out;
}

/** The storage layer (lib/store/, cli/store.mjs): unknown data folder entries and orphaned tmp files. INFO only. */
function checkStore() {
  // A store commit that stopped part way (a journal left in .journal) is a WARN row of its own, naming the journal.
  return [...storeDoctorRows(info), ...storeJournalRows(warn)];
}

/** The git hooks and config that run code against the accepted baseline. Reads only: no ensure here. */
function checkSurface() {
  if (GB.mode() === 'off') return [ok('surface', 'not compared: gitSurface is off in queue.config.json, so a changed git hook or setting goes unnoticed')];
  if (!GB.read(FOLDER)) return [ok('surface', 'no accepted git baseline yet (the next fill, start, resume, receive or merge records it)')];
  // write: false keeps doctor read-only: a known default (FR-13) is compared as taken, but only a stop path writes it.
  const reason = GB.driftDetail(FOLDER, GIT_ROOT, { write: false })?.reason;
  if (!reason) return [ok('surface', 'the git hooks and config that run code match the accepted baseline')];
  return [warn('surface', reason, `${CLI} surface shows where; ${CLI} surface accept --by owner if you made the change, otherwise remove it`)];
}

/** The agent push block in the main checkout's hooks folder (lib/agentPushBlock.js, owner decision B1). Reads only. */
function checkPushBlock() {
  const r = require('./lib/agentPushBlock.js').doctorRow(GIT_ROOT, CONFIG, CLI);
  return [{ status: r.status, name: 'pushblock', message: r.message, fix: r.fix }];
}

/** A lock left behind by a process that died. */
function checkLock() {
  const state = QL.readState(LOCK);
  if (!state) return [ok('lock', 'no lock held')];
  const seconds = Math.round(state.ageMs / 1000);
  // The same rule withLock uses: a live holder on this machine is never taken over, however old its lock is.
  // The first token with a usable owner, never simply the first: a newer unreadable token would hide the live holder (GATE-5).
  const holder = QL.holderToken(state);
  const owner = holder?.owner ?? null;
  const verdict = QL.assessLock({ owner, ageMs: state.ageMs, hostname: os.hostname(), isAlive: QL.pidAlive });
  if (verdict.action === 'take_over')
    return [warn('lock', `stale lock ${LOCK} (${seconds} s old)`, 'the next writing command takes it over')];
  if (state.ageMs <= STALE_LOCK_MS) return [ok('lock', 'a command holds the lock right now')];
  return [
    warn(
      'lock',
      `lock ${LOCK} held for ${seconds} s by a live process (${owner ? QL.holderText(holder) : 'unknown'})`,
      `${CLI} unlock shows the holder; if it hangs, stop it, or release the lock with ${CLI} unlock --force --by owner`,
    ),
  ];
}

/** The git worktrees from `git worktree list --porcelain`: [{ path, branch, prunable }]. */
function gitWorktrees() {
  const text = git(['worktree', 'list', '--porcelain']);
  if (text == null) return null;
  const out = [];
  let cur = null;
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('worktree ')) {
      cur = { path: l.slice('worktree '.length), branch: null, prunable: false };
      out.push(cur);
    } else if (cur && l.startsWith('branch ')) cur.branch = l.slice('branch '.length).replace(/^refs\/heads\//, '');
    else if (cur && l.startsWith('prunable')) cur.prunable = true;
  }
  return out;
}

/** Half-deleted worktree folders and git worktrees whose folder is gone. */
function checkWorktrees() {
  const out = [];
  const root = path.join(MAIN_TREE, '.claude', 'worktrees');
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    /* no worktree folder yet */
  }
  const broken = dirs.filter((d) => !fs.existsSync(path.join(root, d.name, '.git'))).map((d) => d.name);
  if (broken.length)
    out.push(
      fail(
        'worktrees',
        `folder(s) without .git under ${root}: ${broken.join(', ')} (a half-deleted worktree blocks agent starts)`,
        'move the folder(s) out of .claude/worktrees (check for uncommitted work first), then git worktree prune',
      ),
    );
  const list = gitWorktrees();
  if (list == null) out.push(warn('worktrees', 'could not run git worktree list', 'check that git is on PATH and the project is a git repo'));
  else {
    const gone = list.filter((w) => w.prunable || !fs.existsSync(w.path));
    if (gone.length)
      out.push(
        warn(
          'worktrees',
          `git worktree(s) whose folder is gone: ${gone.map((w) => `${w.path}${w.branch ? ` (${w.branch})` : ''}`).join(', ')}`,
          'git worktree prune (the branch stays; it frees the branch for a new worktree)',
        ),
      );
  }
  if (!out.length) out.push(ok('worktrees', `${dirs.length} agent worktree folder(s), all intact`));
  return out;
}

/** What a plugin update leaves behind: the project's own copies of the docs and mission template, and the status line path. */
function checkProjectFiles() {
  const PF = require('./lib/projectFiles.js');
  const plugin = path.resolve(HERE, '..', '..');
  const out = [];
  const stale = PF.staleFiles(plugin, MAIN_TREE);
  const message = PF.staleMessage(stale);
  // Only the mission template changes what agents do; the rest is reading matter, and a file that is merely new is added by ravenseat setup.
  if (message) out.push((stale.mission ? warn : info)('project files', message, stale.changed.length ? PF.STALE_FIX : 'ravenseat setup adds the new files and keeps the rest'));
  // IN-21: the imported CLAUDE.queue.md has no orchestrator rule block (lib/projectFiles.js rulesMissing).
  const noRules = PF.rulesMissing(MAIN_TREE);
  if (noRules)
    out.push(warn('project files', `CLAUDE.queue.md (imported by ${noRules.importer}) has no "Orchestrator rules" section, so the orchestrator starts without those rules until the first compaction`, PF.RULES_FIX));
  for (const s of PF.staleStatusLines(plugin, MAIN_TREE))
    out.push(warn('project files', `the status line in ${s.file} runs plugin version ${s.version}, not ${PF.pluginVersion(plugin)}`, 'ravenseat setup --settings'));
  return out;
}

/**
 * EFF-0a: the session rows (the orchestrator's own cost) need the queue's status line. One INFO row with the exact
 * setting when no settings file Claude Code reads runs statusline.mjs (lib/eventRows.js statusLineCheck); nothing
 * when one does. Read only: it never writes a settings file (`setup --settings` offers the setting). The user folder
 * follows RAVENSEAT_CLAUDE_DIR (tests), then CLAUDE_CONFIG_DIR, then ~/.claude, like lib/claudeFingerprint.js.
 */
function checkSessionRows() {
  const ER = require('./lib/eventRows.js');
  const userDir = require('./lib/clients/claude/folder.js').claudeDir();
  const files = [
    { file: '~/.claude/settings.json', full: path.join(userDir, 'settings.json') },
    { file: '.claude/settings.json', full: path.join(MAIN_TREE, '.claude', 'settings.json') },
    { file: '.claude/settings.local.json', full: path.join(MAIN_TREE, '.claude', 'settings.local.json') },
  ];
  const settings = [];
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f.full, 'utf8');
    } catch {
      settings.push({ file: f.file, statusLine: undefined }); // no file: no setting there
      continue;
    }
    try {
      settings.push({ file: f.file, statusLine: SF.parseJson(text)?.statusLine });
    } catch {
      // error-ignored: an unreadable settings file is the settings check's finding, not this one; left out
    }
  }
  const command = `node "${path.join(HERE, 'statusline.mjs').split(path.sep).join('/')}"`;
  const row = ER.statusLineCheck(settings, { command, cli: CLI });
  return row ? [info('session rows', row.message, row.fix)] : [];
}

/** Queue branches of done or cancelled tasks that are still there. */
function checkBranches() {
  const q = readJson(FILE);
  if (!q || q.error || !Array.isArray(q.value?.tasks)) return [];
  const refs = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  if (refs == null) return [];
  const have = new Set(refs.split(/\r?\n/).filter(Boolean));
  const left = q.value.tasks
    .filter((o) => ['done', 'cancelled'].includes(o?.status))
    .map((o) => o.branch ?? branchFor(o.id))
    .filter((b) => have.has(b) && b !== CONFIG.baseBranch);
  // Claude Code's own agent branches: only merged ones with no worktree left (a running agent's new branch also counts
  // as merged, but it has a worktree).
  const QG = require('./lib/queueGit.js');
  const agents = QG.mergedAgentBranches(git, CONFIG.baseBranch);
  // A worktree detached by an agent when it delivered has no branch name, so nothing above sees it.
  const DW = detachedWorktreeState({ git, base: CONFIG.baseBranch, left, root: path.resolve(GIT_ROOT, '.claude', 'worktrees') });
  const { merged, abandoned } = DW;
  // One worktree list, one rev-list and one for-each-ref per unmerged detached head (cli/doctorRepo.mjs detachedWorktreeState),
  // instead of a merge-base per worktree and per branch pair (B7-DOCTOR-PERF-WIN).
  // A detached head the base lacks is abandoned work of every finished or cancelled branch that contains it.
  const detachedLines = [
    ...(merged.length
      ? [warn('branches', `${merged.length} detached worktree(s) hold nothing the base lacks: ${merged.map((w) => path.basename(w.path)).join(' ')}`,
          'ravenseat cleanup-worktree --all --execute removes them once they are 3 hours old and clean (without --execute it ' +
            'only lists them; it also removes folders git does not list, but only when they hold no repository or live ' +
            'worktree and git status shows nothing)')]
      : []),
    ...(abandoned.length
      ? [warn('branches', `detached worktree(s) still hold the work of finished or cancelled: ${abandoned.join(' ')}`,
          `ravenseat cleanup-worktree ${abandoned[0]} --abandon --execute (the branch stays; the same for each)`)]
      : []),
  ];
  if (!left.length && !agents.length && !detachedLines.length) return [ok('branches', 'no branches of finished tasks left')];
  // git refuses to delete a branch a worktree has checked out, so those need the worktree cleaned up first.
  const checkedOut = new Set(DW.worktrees.map((w) => w.branch).filter(Boolean));
  const held = left.filter((b) => checkedOut.has(b));
  const free = left.filter((b) => !checkedOut.has(b));
  const line = (what, list) => {
    const shown = list.join(' ');
    return warn('branches', `${list.length} ${what}: ${shown}`, `git branch -d ${shown} (-d refuses unmerged work; check those by hand)`);
  };
  return [
    ...(held.length
      ? [
          warn(
            'branches',
            `${held.length} branch(es) of done or cancelled tasks still have a worktree: ${held.join(' ')}`,
            `ravenseat cleanup-worktree --all --execute removes the merged ones (without --execute it only lists them), then git branch -d ${held.join(' ')}. ` +
              'A cancelled task with commits: ravenseat cleanup-worktree <branch> --abandon --execute (the branch stays).',
          ),
        ]
      : []),
    ...(free.length ? [line('branch(es) of done or cancelled tasks still exist', free)] : []),
    ...(agents.length ? [line('merged agent branch(es) with no worktree left', agents)] : []),
    ...detachedLines,
  ];
}

/**
 * CI cost: the project's GitHub Actions workflows that run on push. Every push of the base branch runs them, so a
 * workflow without `concurrency` + `cancel-in-progress: true` runs every push to the end even when a newer one already
 * replaced it (WARN), and one without a path filter runs for a docs-only push too (INFO). A text scan
 * (lib/pushBatch.js workflowCost, its limits are listed there); no workflows folder = nothing to say.
 */
function checkCiCost() {
  const dir = path.join(MAIN_TREE, '.github', 'workflows');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort();
  } catch {
    return [];
  }
  const out = [];
  let onPush = 0;
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, f), 'utf8');
    } catch {
      continue;
    }
    const c = PB.workflowCost(text);
    if (!c.push) continue;
    onPush++;
    if (!c.concurrency)
      out.push(
        info(
          'ci-cost',
          `${f} runs on push without concurrency cancel-in-progress: an older run is not stopped when a newer push replaces it`,
          'add `concurrency: { group: ${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: true }` at the top level',
        ),
      );
    if (!c.pathFilter)
      out.push(
        info(
          'ci-cost',
          `${f} runs on push without a paths/paths-ignore filter: a docs-only push runs it too`,
          'add `paths-ignore: ["**/*.md", "docs/**"]` under on.push (or `paths:` for what it really tests); not under pull_request when the check is required for merges, a skipped workflow leaves it waiting',
        ),
      );
  }
  if (!onPush) return files.length ? [ok('ci-cost', `${files.length} workflow(s), none runs on push`)] : [];
  if (!out.length) out.push(ok('ci-cost', `${onPush} workflow(s) on push, all with cancel-in-progress and a path filter`));
  return out;
}

/**
 * git: on PATH at all (a FAIL when not), and new enough for `git merge-tree --write-tree` (the conflict prediction)?
 * Only an INFO line when it is old.
 */
function checkGit() {
  // git not found at all (red team scenario 14): every queue command needs it, and the other rows would only show the
  // symptoms ("the repo has no commits", "version unknown"). Without a cwd, so a missing folder is not taken for it.
  try {
    execFileSync('git', ['--version'], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 10_000, windowsHide: true });
  } catch (e) {
    if (e?.code === 'ENOENT')
      return [
        fail(
          'git',
          '`git` is not found on PATH; the queue runs every git command through it (worktrees, merges, the checks)',
          'install git and put it on PATH, then restart the program you run the queue from',
        ),
      ];
  }
  const v = CP.gitVersion(CP.makeRunner(MAIN_TREE));
  if (v && CP.supportsMergeTree(v)) return [];
  return [
    info(
      'git',
      `git ${v ?? '(version unknown)'} is older than ${CP.MIN_GIT_TEXT}: the conflict prediction (pulse, ${CLI} conflicts) uses file overlap instead of git merge-tree --write-tree`,
      `update git to ${CP.MIN_GIT_TEXT} or newer`,
    ),
  ];
}

/** The machine against maxConcurrent: one line, an estimate. It suggests and changes nothing. */
function checkMachine() {
  const M = require('./lib/machineAdvice.js');
  const q = readJson(FILE);
  // The limit the user set: the one L.spaceUse gives can be a plugin's number (lib/pluginDecide.js), which is not theirs to change here.
  const maxConcurrent = require('./lib/pluginDecide.js').userLimit(q?.value && !q.error ? q.value : {});
  // With the gate queue off, checks run side by side, so the cap is one track per 1.5 cores instead of one per core.
  const gateQueue = require('./lib/gateQueue.js').setupFrom(CONFIG).enabled;
  const r = M.doctorAdvice({ ...M.readMachine(), maxConcurrent, gateQueue, gateSlots: require('./lib/gateQueue.js').setupFrom(CONFIG).slots, measured: M.readMeasured(FOLDER), ravenseat: CLI });
  return [r.status === 'WARN' ? warn('machine', r.message, r.fix) : ok('machine', r.message)];
}

/**
 * The machine queue (lib/gateQueueView.js, roadmap 0s V12): who holds a slot and who waits, as one INFO row. Display
 * only: nothing when nothing is held or waited for, or with the queue off; it never takes a slot over or removes a ticket.
 */
function checkGateQueue() {
  const setup = require('./lib/gateQueue.js').setupFrom(CONFIG);
  const V = require('./lib/gateQueueView.js');
  const snap = setup.enabled ? V.snapshot({ root: setup.root, slots: setup.slots, agingMin: setup.agingMin }) : null;
  const rows = V.doctorRows(snap, { enabled: setup.enabled, slots: setup.slots }).map((r) => info(r.name, r.message, r.fix));
  // GQ-PRIO: the order in line (gateQueue.priority) is always shown while the queue is on.
  if (setup.enabled) rows.push(info('gate queue order', require('./lib/gateQueue.js').priorityText(setup)));
  return rows;
}

/**
 * The daily budget (`limits.dailyBudget` in queue.json, logic/guards.js budgetGuard): WARN when none is set, so the
 * queue starts tasks whatever the day costs. A recommendation, never a FAIL: no budget is a valid choice. No
 * readable queue: nothing to say (the queue line reports it).
 */
function checkBudget() {
  const q = readJson(FILE);
  if (!q?.value || q.error || !Array.isArray(q.value.tasks)) return [];
  const b = L.budgetGuard(q.value, 0);
  if (b.active) return [ok('budget', `daily budget ${b.limit.toFixed(2)} USD (API equivalent, local day)`)];
  return [
    warn(
      'budget',
      'no daily spending limit set',
      `optional: ${CLI} limit dailyBudget <usd> stops new tasks when the day's measured spend reaches it ` +
        '(running ones finish)',
    ),
  ];
}

/**
 * The process guard (lib/processGuard.js, roadmap 0s): processes Ravenseat started that outlived their starter or their
 * time budget (WARN with the stop command), long heavy runs without a track (INFO) and running tracks over
 * tracks.overtimeFactor x their estimate (WARN). Removes the register files of dead pids; stops a process only with
 * processGuard.autoKill on (off by default). Never FAIL.
 */
function checkProcesses() {
  return require('./lib/processGuard.js').rowsFor({ folder: FOLDER, cfg: CONFIG, tasks: readJson(FILE)?.value?.tasks ?? [] });
}

/** The temp folder: entries per prefix, without sizes, so it stays fast with tens of thousands. It changes nothing. */
function checkTemp() {
  const T = require('./lib/gateTemp.js');
  const names = T.readNames();
  if (!names) return [ok('temp', 'the temp folder cannot be read')];
  const line = T.doctorLine(names);
  return [line.status === 'INFO' ? info('temp', line.message, line.fix) : ok('temp', line.message)];
}

/**
 * FR-22: free disk on the worktree drive and how many Ravenseat folders the temp folder holds. INFO, or WARN under the
 * free-disk floor (loadGuard.minFreeDiskGb) with the tidy command. QUEUE_LOAD disk=<GB> replaces the reading (tests).
 * It reads only and changes nothing; an unreadable disk says so.
 */
function checkDisk() {
  const LS = require('./lib/loadSlots.js');
  const T = require('./lib/gateTemp.js');
  const override = LS.parseOverride(process.env.QUEUE_LOAD)?.freeDiskGb;
  const real = override == null ? LS.freeDisk(GIT_ROOT) : null;
  const free = override ?? real?.freeGb ?? null;
  const root = real?.root ?? path.parse(path.resolve(GIT_ROOT)).root;
  let min = LS.DEFAULTS.minFreeDiskGb;
  try {
    min = LS.settingsFrom(CONFIG?.loadGuard ?? {}, {}).minFreeDiskGb;
  } catch {
    min = LS.DEFAULTS.minFreeDiskGb; // error-ignored: a broken config is the config row's finding
  }
  const names = T.readNames();
  const own = names ? `Ravenseat temp folders: ${T.usage(names).own}.` : 'The temp folder cannot be read.';
  const floor = min ? `floor ${min} GB` : 'floor off';
  const fix = 'display only; under the floor no new tracks start, and ravenseat tidy --execute frees merged worktrees';
  if (free == null) return [info('disk', `free disk on the worktree drive ${root} cannot be read (${floor}, loadGuard.minFreeDiskGb). ${own}`, fix)];
  const message = `${free} GB free on the worktree drive ${root} (${floor}, loadGuard.minFreeDiskGb). ${own}`;
  if (LS.diskHold({ freeDiskGb: free, minFreeDiskGb: min })) return [warn('disk', message, 'no new tracks start under the floor. Free space: ravenseat tidy --execute')];
  return [info('disk', message, fix)];
}

/**
 * TTM-6: pnpm projects (pnpm-lock.yaml in the main tree). One INFO row with the worktree tip, and a WARN when the worktree
 * folder (<main tree>/.claude/worktrees) and the pnpm store are on different drives (lib/orchestratorHelp.js pnpmRows).
 * The store: npm_config_store_dir, else store-dir in the project's .npmrc, else pnpm's default under the home folder.
 * Read only; it never runs pnpm.
 */
function checkPnpm() {
  const root = CONFIG.root ?? MAIN_TREE ?? GIT_ROOT;
  const lockFile = fs.existsSync(path.join(root, 'pnpm-lock.yaml'));
  if (!lockFile) return [];
  const worktreeDir = path.join(root, '.claude', 'worktrees');
  const storeDir = pnpmStoreDir(root);
  const sameDisk = storeDir ? sameDrive(worktreeDir, storeDir) : null;
  return require('./lib/orchestratorHelp.js')
    .pnpmRows({ lockFile, worktreeDir, storeDir, sameDisk })
    .map((r) => (r.status === 'WARN' ? warn : info)(r.name, r.message, r.fix));
}

/** Where pnpm keeps its store for this project, without running pnpm. */
function pnpmStoreDir(root) {
  const fromEnv = Object.entries(process.env).find(([k, v]) => k.toLowerCase() === 'npm_config_store_dir' && v)?.[1];
  if (fromEnv) return path.resolve(root, fromEnv);
  try {
    const m = fs.readFileSync(path.join(root, '.npmrc'), 'utf8').match(/^\s*store-dir\s*=\s*(.+?)\s*$/m);
    if (m) return path.resolve(root, m[1].replace(/^["']|["']$/g, '').replace(/^~(?=[\\/])/, os.homedir()));
  } catch {
    // error-ignored: no .npmrc, so pnpm's default store
  }
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'pnpm', 'store');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'pnpm', 'store');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'pnpm', 'store');
}

/** Same drive: the drive root on Windows; elsewhere the device of the nearest folder that exists. null when unknown. */
function sameDrive(a, b) {
  if (process.platform === 'win32') return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase();
  const dev = (p) => {
    let at = path.resolve(p);
    for (;;) {
      try {
        return fs.statSync(at).dev;
      } catch {
        const up = path.dirname(at);
        if (up === at) return null;
        at = up;
      }
    }
  };
  const da = dev(a);
  const db = dev(b);
  return da == null || db == null ? null : da === db;
}

/**
 * Clean gate copies (gates.runner clean, lib/gateClean.js): sweeps what a killed or kept run left under
 * <dataFolder>/clean-gate after gates.clean.sweepAfterHours, links first. Nothing while the folder does not exist, so a
 * project that never used the clean copy gets no new line.
 */
function checkCleanCopies() {
  const GC = require('./lib/gateClean.js');
  const base = path.join(FOLDER, GC.FOLDER);
  if (!fs.existsSync(base)) return [];
  let result;
  try {
    result = GC.sweep({ base, gitCwd: GIT_ROOT, afterHours: GC.setup(CONFIG).sweepAfterHours });
  } catch (e) {
    return [warn('clean-gate', `the clean gate copies cannot be swept: ${e.message}`, `look in ${base}`)];
  }
  const line = GC.doctorLine(result, { cli: CLI });
  return [line.status === 'WARN' ? warn('clean-gate', line.message, line.fix) : ok('clean-gate', line.message)];
}

/**
 * The project's failure classes and rules (docs/queue/failure-classes.json, failure-rules.json): nothing while they are
 * fine or absent, so a healthy doctor run prints no new line. A broken or invalid entry never stops a row (the core list
 * applies), so without this line nobody would learn that the project's own rules are not used.
 */
function checkTaxonomy() {
  const warnings = require('./lib/failureRules.js').projectWarnings(MAIN_TREE);
  if (!warnings.length) return [];
  return [warn('taxonomy', warnings.join('; '), 'fix the file; until then the core rules apply to what it got wrong')];
}

/**
 * The project catalog (docs/queue/catalog/, lib/catalog.js): one WARN row when `ravenseat catalog check` finds an error,
 * such as a design choice set to accepted without the owner. Nothing without the folder or without an error (always on
 * since SETTINGS-CUT-B2: catalog.doctor is retired). Never FAIL: the catalog guides the tracks, it does not stop them.
 */
function checkCatalog() {
  const r = checkTree(MAIN_TREE);
  if (!r.cat.exists || !r.errors.length) return [];
  const more = r.errors.length > 2 ? ` And ${r.errors.length - 2} more.` : '';
  return [warn('catalog', `${r.errors.length} error(s) in ${path.relative(MAIN_TREE, require('./lib/catalog.js').dirIn(MAIN_TREE)).split(path.sep).join('/')}/: ${r.errors.slice(0, 2).join(' ')}${more}`, `${CLI} catalog check`)];
}

/**
 * The category briefs (docs/queue/briefs/, lib/briefs.js): one WARN row per path that matches no tracked file. git is asked
 * only when a brief has paths. Never FAIL, and nothing else reads it: a stale path stops no start, merge or gate.
 */
function checkBriefs() {
  const B = require('./lib/briefs.js');
  const briefs = B.readBriefs(B.dirIn(MAIN_TREE)).filter((b) => b.paths.length);
  if (!briefs.length) return [];
  return B.stalePaths(briefs, trackedFiles(MAIN_TREE)).map((line) => warn('briefs', line, 'name where the file is now, or take the path out of the brief: it chooses the brief for no task'));
}

/**
 * The client format canary (lib/clientCanary.js): one row about the tail of the project's newest transcript. Read only
 * (doctor never writes, so the shape log is left to `ravenseat checks`), never FAIL, nothing with client.canary off or
 * without a transcript.
 */
/**
 * A gate guard with 0 runs after learning.idleGuardDays (0 is off, lib/quickGate.js idle): one INFO row per
 * guard, nothing while every gate guard has run (or there is none). INFO only: it never stops anything.
 */
function checkGuards() {
  try {
    return idleGuardLines({ tree: MAIN_TREE }).map((l) => info('guards', l.replace(/^INFO: /, ''), `${CLI} guards`));
  } catch {
    return []; // error-ignored: a registry or time log that cannot be read gives no row here (ravenseat guards shows it)
  }
}

/**
 * Gate guards with no red fixture that shows they fire (GF-4, learning.fixtureCheck; cli/inspection.mjs
 * fixtureDoctorLine): one INFO row with the count, a few ids and the command, nothing while each has one. Only checks
 * that the fixture file exists, never runs it. INFO only: it never stops anything.
 */
function checkGuardFixtures() {
  try {
    const line = fixtureDoctorLine({ tree: MAIN_TREE });
    return line ? [info('fixtures', line.message, line.fix)] : [];
  } catch {
    return []; // error-ignored: a registry that cannot be read gives no row here (ravenseat guards shows it)
  }
}

/**
 * The guards' own decisions (lib/guardLog.js): deny and ask per track in the last 7 days, and the overrides. And a
 * weakened setting no setting-weakened row explains (queue.config.json edited outside the CLI): shown here, logged by
 * receive. Reads only.
 */
function checkGuardDecisions() {
  const GL = require('./lib/guardLog.js');
  const TC = require('./lib/timeCost.js');
  const DAYS = 7;
  let rows = [];
  try {
    rows = TC.readRows(require('./lib/timeLogArchive.js').readText(KK.timeLog(), { from: Date.now() - DAYS * 86_400_000 }));
  } catch {
    rows = []; // no time log yet
  }
  const out = [];
  if (!GL.enabled(CONFIG)) out.push(warn('decisions', 'guardLog.enabled is off: the guards still decide, but their decisions are not logged', `${CLI} settings set guardLog.enabled on`));
  else {
    const c = GL.counts(rows, { from: Date.now() - DAYS * 86_400_000 });
    const over = c.overrides.filter((x) => x.event !== 'setting-weakened').map((x) => `${x.event} ${x.count}`);
    out.push(ok('decisions', `${GL.doctorText(c, DAYS)}${over.length ? `; overrides: ${over.join(', ')}` : ''}`));
    // tc1 item 5 (learning.packageSuggestAt): a package agents keep asking for is a suggestion to install, never an
    // install; one the main tree already has (package.json or .bin, the push guard's lookup) is left out.
    const known = require('./lib/pushGuard.js').knownPackageIn(CONFIG.root);
    for (const s of GL.packageSuggestions(rows, { from: Date.now() - DAYS * 86_400_000, min: GL.packageSuggestAt(CONFIG), known }))
      out.push(info('packages', GL.packageSuggestionText(s, DAYS), null));
  }
  try {
    const SV = require('./lib/settingsView.js');
    let queue = { tasks: [] };
    try {
      queue = SF.parseJson(fs.readFileSync(FILE, 'utf8'));
    } catch {
      queue = { tasks: [] };
    }
    // The six always-on guards are never weakened, whatever the file says (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js).
    const view = SV.settingsView({ config: require('./lib/alwaysOn.js').inForce(CONFIG), queue, migrations: !!CONFIG.migrations?.folder });
    const weakened = view.categories.flatMap((x) => x.rows).filter((r) => r.weakened).map((r) => ({ key: r.key, value: r.value }));
    const all = TC.readRows(require('./lib/timeLogArchive.js').readText(KK.timeLog()));
    const keys = GL.outsideCliFindings({ weakened, cfg: CONFIG, own: (() => { try { return KK.readConfigFile(KK.configFile(MAIN_TREE)).own; } catch { return {}; } })(), rows: all }).map((f) => f.key);
    if (keys.length)
      out.push(
        warn(
          'config-cli',
          `${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} weakened with no setting-weakened row: queue.config.json was edited outside the CLI (receive logs it as config-changed-outside-cli)`,
          `look at queue.config.json; ${GL.outsideCliFix(keys, CLI)}`,
        ),
      );
  } catch {
    // error-ignored: no time log or settings view, no row
  }
  return out;
}

/**
 * Code Mode (lib/codeMode.js, C3): one INFO row while CLAUDE_CODE_EXPERIMENTAL_CODE_MODE is on in the environment or in
 * ~/.claude/settings.json, saying what it means for the guards and the cost figures. Read only; codeMode.policy off
 * hides it. Never WARN or FAIL.
 */
function checkCodeMode() {
  const CM = require('./lib/codeMode.js');
  return CM.doctorRows({ state: CM.readState({ projectRoot: MAIN_TREE }), policy: CM.policyOf(CONFIG) }).map((r) =>
    (r.status === 'WARN' ? warn : info)(r.name, r.message, r.fix),
  );
}

/** How much of the newest transcript's head mcpInstructionsMeasured reads: the instruction block comes in the first turn. */
const MCP_HEAD_BYTES = 4 * 1024 * 1024;

/** The keys of an mcpServers object, or [] for anything else. */
const serverNames = (o) => (o && typeof o === 'object' && !Array.isArray(o) && kind(o.mcpServers) === 'object' ? Object.keys(o.mcpServers) : []);

/**
 * The MCP servers configured for this project, read only: the project's .mcp.json and the user's Claude config
 * (.claude.json: its top-level mcpServers and the entry for this project). [{ name, where }]; a missing or broken file
 * counts as none. The user file sits next to the Claude folder (~/.claude.json), or inside it when RAVENSEAT_CLAUDE_DIR
 * or CLAUDE_CONFIG_DIR moves the folder (Claude Code keeps it there then).
 */
function mcpConfigured() {
  const out = [];
  const add = (names, where) => {
    for (const name of names) if (!out.some((s) => s.name === name)) out.push({ name, where });
  };
  add(serverNames(readJson(path.join(MAIN_TREE, '.mcp.json'))?.value), '.mcp.json');
  const dir = require('./lib/clients/claude/folder.js').claudeDir();
  const moved = Boolean(process.env.RAVENSEAT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR);
  const user = readJson(path.join(moved ? dir : path.dirname(dir), '.claude.json'))?.value;
  add(serverNames(user), 'user config');
  if (user && kind(user.projects) === 'object') {
    const same = (p) => {
      const norm = (x) => path.resolve(String(x)).replace(/[\\/]+$/, '');
      return process.platform === 'win32' ? norm(p).toLowerCase() === norm(MAIN_TREE).toLowerCase() : norm(p) === norm(MAIN_TREE);
    };
    for (const [p, entry] of Object.entries(user.projects)) if (same(p)) add(serverNames(entry), 'user config, this project');
  }
  return out;
}

/**
 * The MCP instruction block in the newest transcript (its head only): Claude Code writes it as attachment rows of type
 * mcp_instructions_delta (addedNames with addedBlocks, removedNames). { names, chars } of what was loaded at the end of
 * the head, or null without a transcript or such a row. Sizes and server names only, never the text.
 */
function mcpInstructionsMeasured() {
  try {
    // The host session's transcripts (lib/hostSession.js, HN-3b); a host without them is not measured (null).
    const T = require('./lib/hostSession.js').hostPart('transcripts');
    if (!T) return null;
    const file = T.newestTranscript(T.transcriptsDir(MAIN_TREE));
    if (!file) return null;
    const head = T.readSlice(file, 0, MCP_HEAD_BYTES);
    if (!head) return null;
    const blocks = new Map();
    let seen = false;
    for (const line of head.split('\n')) {
      if (!line.includes('mcp_instructions_delta')) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue; // error-ignored: a line cut by the head limit or another format; the rest still counts
      }
      const att = row?.attachment;
      if (row?.type !== 'attachment' || att?.type !== 'mcp_instructions_delta') continue;
      seen = true;
      for (const name of Array.isArray(att.removedNames) ? att.removedNames : []) blocks.delete(String(name));
      const names = Array.isArray(att.addedNames) ? att.addedNames : [];
      const added = Array.isArray(att.addedBlocks) ? att.addedBlocks : [];
      names.forEach((name, i) => blocks.set(String(name), typeof added[i] === 'string' ? added[i].length : 0));
    }
    if (!seen) return null;
    return { names: [...blocks.keys()], chars: [...blocks.values()].reduce((s, c) => s + c, 0) };
  } catch {
    return null; // error-ignored: the size is display only
  }
}

/**
 * TOK-2: the MCP servers whose instructions load into every agent turn (each track, reviewer and helper pays them as
 * input on every call), so the owner can turn off the ones the tracks never use. One INFO row naming the configured
 * servers and, from the newest transcript, the measured size; OK when there are none. Read only, never WARN or FAIL;
 * off with instructionSize.mode off, as the instructions row.
 */
function checkMcpInstructions() {
  const n = (x) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (require('./lib/instructionSize.js').limitsOf(CONFIG).mode === 'off') return [];
  const configured = mcpConfigured();
  const measured = mcpInstructionsMeasured();
  if (!configured.length && !measured?.names.length) return [ok('mcp-instructions', 'no MCP server adds instructions to the agents')];
  const parts = [];
  if (configured.length)
    parts.push(`${configured.length} MCP server(s) configured: ${configured.map((s) => `${s.name} (${s.where})`).join(', ')}`);
  if (measured?.names.length)
    parts.push(
      `the newest transcript carries the instructions of ${measured.names.length} server(s): ${measured.names.join(', ')}, ${n(measured.chars)} chars, about ${n(measured.chars / 4)} tokens`,
    );
  return [
    info(
      'mcp-instructions',
      `${parts.join('; ')}. A server's instructions load into every agent turn, whether the agent uses it or not`,
      'turn off a server the tracks never use: /mcp in Claude Code, remove it from .mcp.json (or list it in disabledMcpjsonServers in .claude/settings.json), or disconnect the connector in claude.ai; nothing is changed here',
    ),
  ];
}

/**
 * The plugin install facts (lib/pluginInstall.js, IN-2), read once per run: the section below and the fix texts of the
 * canary and update rows, which follow the copy that actually runs here. null on any error (the fix texts then use the
 * plain command).
 */
let installFacts;
function pluginFacts() {
  if (installFacts !== undefined) return installFacts;
  try {
    const src = SETUP.setupSources(HERE, MAIN_TREE, (p) => fs.existsSync(p));
    installFacts = require('./lib/pluginInstall.js').readFacts({ env: process.env, projectDir: MAIN_TREE, codeRoot: src.pluginRoot ?? HERE });
  } catch {
    installFacts = null; // error-ignored: no facts, the plain update command
  }
  return installFacts;
}

/** The plugin install section (always on; doctor.installCheck retired). Read only and offline; never FAIL. */
function checkPluginInstall() {
  const PI = require('./lib/pluginInstall.js');
  const f = pluginFacts();
  return f ? PI.doctorRows(f, { cli: CLI }) : [];
}

function checkCanary() {
  const CC = require('./lib/clientCanary.js');
  // The fix names the update of the copy that runs here (finding #18), not always ravenseat@ravenseat.
  const pinned = require('./lib/pluginInstall.js').pinnedUpdate(pluginFacts());
  const row = CC.doctorRow(CC.readLatest(MAIN_TREE), { cli: CLI, ...(pinned ? { update: pinned } : {}) });
  return row ? [row] : [];
}

/** What cloud tracks need, only while they are on. The rows that are not problems stay in `ravenseat cloud setup`. */
/**
 * Settings: the guards weaker than their default, in one line (lib/settingsView.js doctorRows). Not an advice row, so
 * quiet guidance shows it. Reads the file itself as well, for the protectedPaths.remove lines.
 */
function checkSettings() {
  let own = {};
  try {
    own = KK.parseConfigText(fs.readFileSync(KK.configFile(MAIN_TREE), 'utf8'));
  } catch {
    own = {}; // a missing or broken file is the config row's finding
  }
  let queue = { tasks: [] };
  let queueBytes = 0;
  try {
    const text = fs.readFileSync(FILE, 'utf8');
    queueBytes = Buffer.byteLength(text);
    queue = SF.parseJson(text);
  } catch {
    /* no queue yet: only the file's settings count */
  }
  // The facts for the history lines (owner decision B5): the sizes only matter when a setting is off.
  const TA = require('./lib/timeLogArchive.js');
  const history = {
    timeLog: CONFIG.history?.rotateTimeLog === 'off' ? TA.stats(KK.timeLog()) : null,
    queue: {
      bytes: queueBytes,
      finished: (queue.tasks ?? []).filter((o) => o?.status === 'done' || o?.status === 'cancelled').length,
    },
    archive: require('./lib/queueArchive.js').stats(FOLDER),
  };
  // ST-1 (lib/settingsAdvise.js): one INFO row when settings differ from the advice for this machine and project.
  let advised = null;
  try {
    const SA = require('./lib/settingsAdvise.js');
    let tl = '';
    try {
      tl = fs.readFileSync(KK.timeLog(), 'utf8');
    } catch {
      tl = ''; // error-ignored: no time log yet, so no gate times or usage to advise from
    }
    const facts = SA.readFacts({ root: MAIN_TREE, config: CONFIG, timeLogText: tl });
    // SETTINGS-HIDE-1: advice only for the public rows, as `settings advise` gives it.
    const rows = require('./lib/settingsRegistry.js').ADVISED_SETTINGS;
    advised = SA.doctorRow(SA.differences({ facts, config: CONFIG, queue, cli: CLI, rows }), { cli: CLI });
  } catch {
    advised = null; // error-ignored: the advice row is display only and never stops doctor
  }
  // QUEUE-ARCHIVE-2: when the next archive pass moves something (the N-day clock starts when the archive first sees a
  // task finished, queue.terminal_since), so "why did nothing move" has an answer. Display only; no row when it is off
  // (the settings rows above say so) or nothing is finished.
  let nextArchive = null;
  try {
    const QA = require('./lib/queueArchive.js');
    const days = QA.daysOf(CONFIG);
    const np = QA.nextPass(queue, { days });
    if (!np.off && (np.now || np.count)) nextArchive = info('history', QA.nextPassText(np, CLI), `${CLI} archive --dry-run lists them`);
  } catch {
    nextArchive = null; // error-ignored: the line is display only and never stops doctor
  }
  // SAFETY-ALWAYS-ON-1 (lib/alwaysOn.js): six guards are always on in the code. A config that still sets one off is no
  // weakened guard (the WARN lines read a copy without those values) but one INFO line that names the keys.
  const AO = require('./lib/alwaysOn.js');
  const alwaysOn = AO.infoLine(CONFIG, CLI);
  return [
    ...SV.doctorRows({ config: AO.inForce(CONFIG), queue, own: kind(own) === 'object' ? AO.withoutOff(own) : {}, cli: CLI, history }),
    ...(alwaysOn ? [info('settings', alwaysOn.message, alwaysOn.fix)] : []),
    ...(nextArchive ? [nextArchive] : []),
    // The settings advice is advice, not a guard (U4): quiet guidance hides it, though it shares the settings name.
    ...(advised ? [{ ...advised, advice: true }] : []),
  ];
}

function checkCloud() {
  if (!KK.featureOn('cloud', CONFIG)) return [];
  const rows = require('./lib/cloudSetup.js').cloudSetupRows(cloudSetupFacts());
  return rows
    .filter((r) => r.status !== 'INFO' || r.name === 'github app')
    .map((r) => ({ ...r, name: `cloud ${r.name}` }));
}

/**
 * The "Not building" entries (roadmap 0f, cli/notBuilding.mjs): one INFO row when an entry's revisit date has passed
 * (always shown) or entries are old (shown with --all only). Never WARN or FAIL.
 */
function checkNotBuilding() {
  return doctorNotBuilding();
}

/**
 * The dependency audit (roadmap 0å KD-4, cli/depsAudit.mjs): from the cache only, never the network. The last audit is
 * an INFO row with --all; a risk acceptance whose review date has passed is an INFO row always. Nothing before the first
 * audit or with deps.audit off.
 */
function checkDepsAudit() {
  return doctorDepsAudit();
}

/**
 * Tidy (lib/tidy.js, roadmap 1b): one INFO row with what `ravenseat tidy --execute` would remove, only when there is
 * something. Never WARN or FAIL. Reads only (git with GIT_OPTIONAL_LOCKS=0); the size walks only the removable folders.
 */
function checkTidy() {
  const T = require('./lib/tidy.js');
  const d = T.doctorText(T.scan(tidyOptions({ sizes: 'removable' })).totals, CLI);
  return d ? [info('tidy', d.message, d.fix)] : [];
}

/**
 * Cleanup (CLEANUP-1, cli/cleanupSweep.mjs): one INFO row with what the cleanup sweep would remove per kind (a dry run:
 * reads only), only when there is something. Never WARN or FAIL.
 */
function checkCleanup() {
  const d = cleanupDoctorRow({ main: MAIN_TREE, cli: CLI });
  return d ? [info('cleanup', d.message, d.fix)] : [];
}

/**
 * OWNER-SHELL-1: how to run ravenseat from the user's own terminal, where the plugin's bin folder is not on PATH. The full
 * node command works in PowerShell, cmd and bash; PATH is never changed. Its folder is this copy's, so an update moves it.
 */
function checkTerminal() {
  return terminalRows();
}

/** The row of checkTerminal for the command name `cli` (a test passes its own). */
export function terminalRows(cli = CLI) {
  if (cli.startsWith('node ')) return []; // a vendored install: every hint already prints the node command
  return [ok('terminal', `if your own terminal does not find \`${cli}\`, run this from the project folder: node "${path.join(HERE, 'ravenseat.mjs')}" <command> (after a plugin update, run doctor again for the new path)`)];
}

/** SHELL-READ-FP-1: the program of each other client in use, and its fault (lib/clientPresence.js). INFO at most; no row without one. */
function checkClients() {
  return require('./lib/clientPresence.js').doctorRows(readJson(FILE)?.value?.tasks, CONFIG);
}

/** The sign-in rows (lib/clientPresence.js signInRows). A crash is one INFO row without its text: it could quote a client. */
async function doctorSignInRows() {
  try {
    return await require('./lib/clientPresence.js').signInRows(readJson(FILE)?.value?.tasks, CONFIG);
  } catch {
    return [info('sign-in', 'cannot tell if the clients in use are signed in: the check failed', null)];
  }
}

/**
 * The gh row (TH-1, lib/ghStatus.js): whether gh is missing, not signed in, or a GH_TOKEN / GITHUB_TOKEN is the one
 * GitHub rejects. Zero rows, and no gh call at all, when no gh feature is in use. A crash is no row: gh is optional.
 */
async function doctorGhRows() {
  try {
    const GS = require('./lib/ghStatus.js');
    let issueLinks = 0;
    try {
      issueLinks += (SF.parseJson(fs.readFileSync(FILE, 'utf8')).tasks ?? []).filter((o) => o?.issue).length;
    } catch {
      // error-ignored: no queue yet
    }
    try {
      issueLinks += (SF.parseJson(fs.readFileSync(path.join(FOLDER, 'plans.json'), 'utf8')).entries ?? []).filter((p) => p?.issue).length;
    } catch {
      // error-ignored: no plan register yet
    }
    const features = GS.featuresInUse(CONFIG, {
      branchProtectionCache: fs.existsSync(path.join(FOLDER, require('./lib/branchProtection.js').CACHE_FILE ?? 'branch-protection.json')),
      issueLinks,
    });
    if (!features.length) return [];
    const { ghRunner } = await import('./ghRun.mjs');
    const run = await ghRunner();
    return GS.doctorRows({ features, run: (args, o) => run(args, { ...o, timeoutMs: 8000 }), env: process.env });
  } catch {
    return [];
  }
}

/**
 * `ravenseat doctor [--json] [--all] [--fix]` (the usage is at the top of queue.mjs).
 * --fix: what doctor repairs itself, before the checks run: the project's .gitignore (setup.mjs writeGitignore: the fixed
 * lines, the data folder or its share pattern, the time log and the private paths), and a store commit that stopped part
 * way (cli/store.mjs storeJournalFix, lib/store/index.js recover). Nothing else changes.
 */
export async function cmdDoctor() {
  let fixed = null;
  let journalFixed = [];
  if (a.includes('--fix')) {
    // A config that does not parse leaves CONFIG on the defaults: writeGitignore would then write the standard lines and
    // drop what the real config asks for (share.queueData's exceptions, private paths). So .gitignore waits for the fix.
    if (CONFIG.configError) fixed = '.gitignore left as it is: queue.config.json does not parse (its config row names the error); fix it, then run doctor --fix again';
    else {
      const { gitignoreNote, writeGitignore } = await import('../setup.mjs');
      fixed = gitignoreNote(writeGitignore(CONFIG.root, CONFIG));
    }
    if (!a.includes('--json')) console.log(`doctor --fix: ${fixed}\n`);
    // The other repair: a store commit that stopped part way is finished (or put back) where it can be; one that cannot
    // stays, with its doctor row. --json runs it too, and says what it did in `journal`.
    journalFixed = storeJournalFix();
    if (journalFixed.length && !a.includes('--json')) console.log(`doctor --fix: ${journalFixed.join('; ')}\n`);
  }
  const allChecks = [
    ['node', checkNode], ['hooks', checkHooks], ['config', checkConfig], ['issues', checkIssues], ['queue', checkState],
    ['store', checkStore], ['surface', checkSurface], ['push', checkPushBlock], ['lock', checkLock], ['worktrees', checkWorktrees],
    ['branches', checkBranches], ['tidy', checkTidy], ['cleanup', checkCleanup], ['files', checkProjectFiles], ['session rows', checkSessionRows], ['plugin', checkPluginInstall],
    ['settings', checkSettings], ['taxonomy', checkTaxonomy], ['catalog', checkCatalog], ['briefs', checkBriefs], ['not-building', checkNotBuilding],
    ['deps', checkDepsAudit], ['links', checkLinks], ['guards', checkGuards], ['guard-decisions', checkGuardDecisions],
    // AUTO-MERGE-1: merge.autoAgreed in one INFO row (lib/autoAgreed.js doctorRow); neither value is a weakened guard.
    ['auto-agreed', () => [require('./lib/autoAgreed.js').doctorRow(CONFIG)]],
    ['user-hooks', () => require('./lib/userHooks.js').doctorRows(CONFIG, MAIN_TREE)], // HOOKS-1
    ['canary', checkCanary], ['code mode', checkCodeMode], ['mcp-instructions', checkMcpInstructions],
    // BOARD-KEY-1: board.key off is one WARN (any local process, an agent too, can act as the owner on the board).
    ['board key', () => require('./lib/boardKey.js').doctorRows(CONFIG).map((r) => warn(r.name, r.message, r.fix))],
    ['unused-context', () => require('./lib/doctorSummary.js').unusedContextRows(require('./lib/doctorSummary.js').readContextFacts({ root: MAIN_TREE }), { cli: CLI }).map((r) => info(r.name, r.message, r.fix))],
    ...REPO_CHECKS.map((fn) => [fn.name, fn]),
    ['cloud', checkCloud], ['machine', checkMachine],
    ['limit', () => require('./lib/limitHint.js').doctorRows({ config: CONFIG, queue: readJson(FILE)?.value })],
    ['gateQueue', checkGateQueue], ['processes', checkProcesses], ['budget', checkBudget], ['temp', checkTemp], ['disk', checkDisk],
    ['cleanCopies', checkCleanCopies], ['git', checkGit], ['ci-cost', checkCiCost], ['pnpm', checkPnpm],
    ...BASELINE_CHECKS.map((fn) => [fn.name, fn]),
    ['keyscan', doctorKeyScan], ['fixtures', checkGuardFixtures],
    ['terminal', checkTerminal], ['clients', checkClients],
    ['external-terms', () => {
      const w = require('./lib/capacityProvider.js').multiAccountTermsWarning(CONFIG);
      if (!w) return [];
      return [(w.status === 'WARN' ? warn : info)(w.name, w.message, w.fix)];
    }],
  ];
  // QUEUE_DOCTOR_CHECKS (tests only, TSP-3): comma-separated row or check names to run only those checks instead of all ~40.
  const ONLY_MAP = {
    base: 'checkBaseBranch', identity: 'checkIdentity', secrets: 'checkSecrets', allowlist: 'checkAllowlistSecrets',
    mcp: 'checkMcpSecrets', permissions: 'checkBroadPermissions', gitignore: 'checkGitignore', share: 'checkShare',
    gates: 'checkGates', ci: 'checkCi', lockfile: 'checkLockfile', dockerignore: 'checkDockerignore',
    prod: 'checkProductionBranch', largefile: 'checkLargeFiles', instructions: 'checkInstructions',
    'instructions-cut': 'checkInstructions', 'instructions-memory': 'checkInstructions', 'agents-md': 'checkAgentsMd',
    merge: 'checkMergeHead', 'hooks-off': 'checkDisableAllHooks', 'permission-hook': 'checkPermissionHooks', 'in-base': 'checkDoneInBase',
    'away-mode': 'checkAwayMode', managed: 'checkManagedSettings',
  };
  const onlyRaw = process.env.QUEUE_DOCTOR_CHECKS;
  const onlySet = onlyRaw
    ? new Set(onlyRaw.split(',').map((s) => s.trim()).filter(Boolean).flatMap((k) => [k, ONLY_MAP[k]].filter(Boolean)))
    : null;
  const selected = onlySet ? allChecks.filter(([k, fn]) => onlySet.has(k) || onlySet.has(fn.name)) : allChecks;
  const every = selected.flatMap(([, f]) => {
    try {
      return f();
    } catch (e) {
      // A check that crashes is a finding of its own, never the end of the run. The fix speaks to the owner, never as a
      // task: a session took "report ... at <url>" as one and posted on the user's login (GitHub #4).
      const fix =
        'a bug in Ravenseat. The owner can report it: open https://github.com/vegardjorg/ravenseat/issues yourself, remove local paths and names from this row first, then paste it. Claude: do not post this for the owner';
      return [fail(f.name.replace(/^check/, '').toLowerCase(), `the check failed: ${e?.message ?? e}`, fix)];
    }
  });
  // CLIENT-SIGNIN-1: is each client in use signed in. Here, not in allChecks: the clients are asked side by side.
  if (onlySet ? onlySet.has('sign-in') : !process.env.VITEST) every.push(...(await doctorSignInRows()));
  // A newer ravenseat (cli/update.mjs): one INFO row, never WARN or FAIL. It may check GitHub with a 3 s timeout when
  // the cache is old; quiet in --json and in agent or CI context.
  // A pinned copy gets its own update command in the row (finding #18); the global install keeps the plain one.
  if (!onlySet || onlySet.has('update'))
    every.push(...(await doctorUpdateRows({ how: require('./lib/pluginInstall.js').pinnedUpdate(pluginFacts()) ?? undefined })));
  // The GitHub CLI (TH-1, lib/ghStatus.js): only when a gh feature is in use; never FAIL.
  if (!onlySet || onlySet.has('gh')) every.push(...(await doctorGhRows()));
  // Quiet guidance (lib/guidance.js) drops the advice rows, never a FAIL, and says how many went. --all shows everything.
  const { rows: checks, hidden } = require('./lib/guidance.js').filterDoctor(every, require('./lib/guidance.js').readQuiet(FOLDER), {
    all: a.includes('--all'),
  });
  if (a.includes('--bundle')) return (await import('./doctorBundle.mjs')).cmdDoctorBundle(checks);
  const failed = checks.some((c) => c.status === 'FAIL');
  if (a.includes('--json')) console.log(JSON.stringify({ ok: !failed, checks, advice_hidden: hidden, ...(fixed ? { fixed } : {}), ...(journalFixed.length ? { journal: journalFixed } : {}) }, null, 2));
  else {
    // A fix line only under its own row, never under an OK row (lib/guidance.js doctorLines, finding #29).
    for (const l of require('./lib/guidance.js').doctorLines(checks)) console.log(l);
    const n = (s) => checks.filter((c) => c.status === s).length;
    console.log(`\n${n('OK')} OK, ${n('WARN')} WARN, ${n('INFO')} INFO, ${n('FAIL')} FAIL${failed ? ' (exit 1)' : ''}. ${fixed && !CONFIG.configError ? `Changed: ${fixed}.` : fixed ? `${fixed}.` : 'Nothing was changed.'}`);
    if (hidden) console.log(`${hidden} advice line(s) not shown: guidance is quiet (${CLI} doctor --all shows them).`);
    for (const l of require('./lib/doctorSummary.js').summaryLines(checks, { cli: CLI })) console.log(l);
  }
  if (failed) process.exit(1);
}

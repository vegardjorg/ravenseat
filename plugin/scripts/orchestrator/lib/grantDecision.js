// =============================================================
// grantDecision.js: one decision for every owned-files grant: grant, ask the owner, or refuse (GRANT-FILTER-1).
//
// Why: owner 13.12, "a better filter on file-change permissions; let almost everything that looks reasonable through".
// Before this, almost every owned-files question stopped on the owner: Q-<id>-FILES at add (cli/tasks.mjs), the
// --add-files refusals in a track (lib/ownedFilesAdd.js addFilesPlan) and receive's missing-protected lines. Tonight
// HOOK-FAILCLOSED-1, PERM-10, INSP-28/29 and BATCH-S19 all waited for a yes that was obviously fine, and a folder word in
// a mission ("Plugin", "docs", "migrations") became a question for a whole folder.
//
// grantDecision(task, path, ctx) -> { decision: 'grant' | 'ask' | 'refuse', reason, rule }:
//   refuse  (never granted, never asked; as before): not a repo-relative path, a hotspot, a file another active task owns.
//   ask     (the owner adds it): a folder entry, and the short HARD list (hardReason): the guard and hook core, the
//           permission and settings files, CI workflows, secrets and env files, migrations, the queue config, the
//           agent and editor setup, the modules that carry the grant, guard and config rules, the code that runs or
//           reads the gates and reviews (GATE_MODULE), red team tests, and
//           every protected bare name or glob (manifests and lockfiles, test/lint/type configs, CLAUDE.md ...). An
//           owner-approved task (`approve --by owner` on record, never a JSON field) whose mission names exactly that
//           hard-list file, outside a "do not touch" sentence, is granted instead, with the reason logged.
//   grant   everything else that is plausible for agreed work (a proposal is asked): a free file, a new file in the
//           code folder, a file the title or mission names, a test file, a doc, a usage or help text, the CHANGELOG, a
//           file next to an owned file, or any non-guard file under plugin/ or scripts/. merge.autoAgreed off:
//           protected paths are asked.
// Callers: lib/autoAgreed.js grantReason (the autoGrant of addFilesPlan, missingProtected and receiveLines, used by
// `edit --add-files` and receive), lib/startChecks.js warningLines (the start and fill question) and cli/tasks.mjs
// registerFilesQuestions (add). Every automatic grant is logged (time log "files-auto-granted", the remark
// grantedRemark with by=auto-grant) and listed at receive (ownedFilesAdd.receiveLines AUTO-GRANTED).
// The push guard and the write guard are not touched: this only decides ownership.
// Pure: no file or process access. Tested in tests/orchestrator/lib/__tests__/grantDecision.test.ts.
// =============================================================
'use strict';

const OFA = require('./ownedFilesAdd.js');
const G = require('./mergeGuard.js');
const AA = require('./autoAgreed.js');

const GRANT = 'grant';
const ASK = 'ask';
const REFUSE = 'refuse';
/** Who an automatic grant is logged as. */
const GRANT_BY = 'auto-grant';

/**
 * Secrets and env files: asked even when the path is not protected (a free .env is still a secret). Exact names only:
 * a source file about secrets (secretScan.js) is decided by GUARD_NAME inside a protected path, and is free outside.
 */
const SECRET_FILE =
  /(^|\/)(\.env(\.[^/]*)?|\.envrc|[^/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.netrc|\.pypirc|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|credentials?(\.[a-z0-9]+)?|secrets?(\.[a-z0-9]+)*)$/i;
/** Settings and permission files by name, protected or not (.claude/settings*.json, plugin/settings*.json, hooks.json). */
const SETTINGS_FILE = /(^|\/)(settings([.-][^/]*)?\.json|hooks\.json|permissionRules\.js)$/i;
/** CI workflows and repo automation. */
const CI_PATH = /(^|\/)(\.github|\.circleci|\.gitlab)\/|(^|\/)(\.gitlab-ci\.yml|azure-pipelines\.yml|\.travis\.yml|jenkinsfile)$/i;
/** Hook, agent, skill and editor setup folders (inside a protected path). */
const SETUP_FOLDER = /(^|\/)(hooks|agents|skills|\.claude|\.claude-plugin|\.husky|\.githooks|\.agents|\.cursor|\.codex|\.vscode|eslint-rules)\//i;
/** A guard, hook, permission, settings, secret or sandbox file by its name (inside a protected path). */
const GUARD_NAME = /(guard|hook|permission|settings|secret|sandbox|approvalask)/i;
/** The modules that carry the grant, guard, merge and config rules themselves (AUTO-MERGE-1 review M1, OF-1 H2). */
const RULE_MODULE =
  /(^|\/)(lib\/(settings\/|ownedFilesAdd\.js$|autoAgreed\.js$|grantDecision\.js$|queueConfig\.js$|mergeGuard\.js$|hotspots\.js$|pushGuard[^/]*$|trackGuard\.js$|approvalAsk\.js$|permissionRules\.js$|shellCommands\.js$|ownerMark\.js$)|merge-track\.mjs$)/i;
/** Red team tests check the guards themselves. */
const RED_TEAM = /(^|\/)redteam\//i;
/** The project catalog: the design choices a track works under. */
const CATALOG = /(^|\/)(docs\/queue\/catalog|\.ravenseat\/queue\/catalog)\//i;
/** The queue's own config files (also on the floor, lib/mergeGuard.js CORE_PROTECTED). */
const QUEUE_CONFIG = /(^|\/)(queue\.config\.json|settings\.queue\.json|claude\.queue\.md)$/i;

/**
 * The code that runs or reads the gates and the reviews (GRANT-FILTER-1 review L1/L2): a track that could change it
 * could weaken the checks its own delivery passes. The quick gate, the gate runner and precheck, the test-weakening
 * and review-signal checks, the gate evidence, the review items and the merge checks, receive, the test runners and
 * the shipped CI template.
 */
const GATE_MODULE =
  /(^|\/)(lib\/(quickGate|gateRun|gatePrecheck|gateEvidence|knownBugGate|testWeakening|reviewSignals|reviewItems)\.js$|(gates|receive|test-changed|test-phases|precheck-guards)\.mjs$|merge\/mergeChecks\.mjs$|templates\/ci-[^/]*$)/i;

/** The protected bare name or glob (not a folder entry) that matches the path, or null. */
function protectedName(s, protectedPaths) {
  for (const e of [...G.CORE_PROTECTED, ...OFA.protectedList(protectedPaths)]) {
    const n = OFA.norm(e);
    if (!n || n.endsWith('/')) continue;
    if (G.inList(s, [n])) return n;
  }
  return null;
}

/**
 * Why the path is on the HARD list (the owner adds it), or null. Secrets and env files always; the rest only inside a
 * protected path (src/hooks/useAuth.ts is an ordinary file).
 * @param {string} p a normalised path (not a folder)
 * @param {string[]|undefined} protectedPaths
 */
function hardReason(p, protectedPaths) {
  const s = OFA.norm(p);
  const low = s.toLowerCase();
  const name = low.split('/').pop();
  if (SECRET_FILE.test(low)) return 'a secrets, env or package-manager credentials file';
  if (G.isMigrationPath(s)) return 'a migration';
  if (SETTINGS_FILE.test(low)) return 'a settings or permission file';
  if (!OFA.isProtected(s, protectedPaths)) return null;
  if (QUEUE_CONFIG.test(low)) return 'the queue config';
  if (CI_PATH.test(low)) return 'a CI workflow or repo automation';
  if (RED_TEAM.test(low)) return 'a red team test (it checks the guards)';
  if (RULE_MODULE.test(low)) return 'a module that carries the grant, guard, merge or config rules';
  if (GATE_MODULE.test(low)) return 'code that runs or reads the gates and reviews';
  if (GUARD_NAME.test(name)) return 'the guard, hook, permission or settings core';
  if (SETUP_FOLDER.test(low)) return 'hook, agent, skill or editor setup';
  if (CATALOG.test(low)) return 'the project catalog (the rules a track works under)';
  const bare = protectedName(s, protectedPaths);
  if (bare) return `a protected config, manifest or instruction file (${bare})`;
  return null;
}

/**
 * Did the owner approve the task (and it is past the proposal)? Only the record `ravenseat approve --by owner` writes
 * counts (cli/owner.mjs cmdApprove: approved_by and the `approved` time together; the push guard denies a queue agent
 * both `approve` and `--by owner`). Never the free-text `added_by` (review M1, round 2): a task added with
 * {"added_by":"owner"} in its JSON is not an owner approval, and `add` drops an approved_by in the JSON
 * (cli/tasks.mjs cmdAdd).
 */
function ownerApproved(task) {
  if (!AA.agreed(task)) return false;
  return /^owner$/i.test(String(task.approved_by ?? '').trim()) && typeof task.approved === 'string' && !!task.approved.trim();
}

/**
 * Does the task text name the path only in a sentence that forbids a change ("do not touch X";
 * lib/startChecks.js forbiddenPaths)? Read over the shortest form the mission names it in (a path named as
 * "lib/x.js" is found in every sentence that names it in a longer form too), with the bonus lines (review M1, round 2).
 */
function forbidsChange(task, s) {
  const low = s.toLowerCase();
  let key = low;
  for (const n of AA.namedFiles(task)) if (n.includes('/') && low.endsWith(`/${n}`) && n.length < key.length) key = n;
  const text = { ...task, mission: AA.missionText({ mission: task?.mission, bonus: task?.bonus }) };
  return require('./startChecks.js').forbiddenPaths(text, [key]).length > 0;
}

/**
 * Why a protected, non-hard path is plausible for the task, or null.
 * @param {object} task
 * @param {string} s a normalised path
 */
function plausibleReason(task, s) {
  const low = s.toLowerCase();
  const name = low.split('/').pop();
  // A name only in a "do not touch X" sentence is no reason (the other reasons below still are).
  if (AA.missionNames(task, s) && !forbidsChange(task, s)) return 'named in the mission';
  if (AA.isTrackTest(s)) return 'a test file of the track';
  if (/^changelog(\.[a-z]+)?$/.test(name)) return 'the CHANGELOG';
  if (/(^|\/)docs?\//.test(low) || /\.(md|mdx|markdown|txt|rst|adoc)$/.test(name)) return 'a doc';
  if (/(usage|help)/.test(name)) return 'a usage or help text';
  const near = (task?.owned_files ?? []).map((e) => OFA.norm(e)).find((e) => e && !e.endsWith('/') && OFA.dirOf(e) === OFA.dirOf(s));
  if (near) return `next to the owned file ${near}`;
  if (/^(plugin|scripts)\//.test(low)) return 'a non-guard file under plugin/ or scripts/';
  return null;
}

/**
 * The one decision: grant, ask the owner, or refuse, with one reason line.
 * @param {object} task the task (id, status, title, mission, bonus, owned_files, shared_patch, approved_by, added_by)
 * @param {string} path a repo-relative path (normalised here)
 * @param {{ tasks?: object[], protectedPaths?: string[], isHotspot?: (p: string) => boolean, config?: object, existsAtBase?: (p: string) => boolean }} ctx
 *   tasks: the queue's tasks (another active task's files are refused); existsAtBase: as ownedFilesAdd.mustConfirm
 *   (default: every file exists, so a new file in the code folder is decided by the rules below, never as free).
 * @returns {{ decision: 'grant'|'ask'|'refuse', reason: string, rule: string }}
 */
function grantDecision(task, path, { tasks = [], protectedPaths, isHotspot = () => false, config, existsAtBase = () => true } = {}) {
  const s = OFA.norm(path);
  const bad = OFA.pathError(s);
  if (bad) return { decision: REFUSE, reason: bad, rule: 'path' };
  if (OFA.covered(s, [...(task?.owned_files ?? []), ...(task?.shared_patch ?? [])])) return { decision: GRANT, reason: 'already owned by the task', rule: 'owned' };
  if (isHotspot(s)) return { decision: REFUSE, reason: 'a hotspot: no task owns one (hotspot_patch, or a WIRE line in the report)', rule: 'hotspot' };
  const holder = (tasks ?? []).find(
    (x) => x && x.id !== task?.id && G.ACTIVE_OWNER_STATUSES.includes(x.status) && [...(x.owned_files ?? []), ...(x.shared_patch ?? [])].some((e) => OFA.overlap(e, s)),
  );
  if (holder) return { decision: REFUSE, reason: `owned by the active task ${holder.id}: only the owner changes another task's ownership`, rule: 'other-task' };
  if (s.endsWith('/')) return { decision: ASK, reason: 'a folder: a track adds files only, the owner adds a folder', rule: 'folder' };
  const hard = hardReason(s, protectedPaths);
  if (hard) {
    // The exception needs an owner approval on record and a mission that names the file in a sentence that does not
    // forbid changing it (review M1, round 2: "do not touch X" names X to keep it out).
    if (AA.on(config) && ownerApproved(task) && AA.missionNames(task, s) && !forbidsChange(task, s))
      return { decision: GRANT, reason: `named in the mission of an owner-approved task (${hard})`, rule: 'owner-approved' };
    return { decision: ASK, reason: `${hard}: the owner adds it`, rule: 'hard' };
  }
  if (!OFA.mustConfirm(s, OFA.protectedList(protectedPaths), { existsAtBase }))
    return { decision: GRANT, reason: OFA.isProtected(s, protectedPaths) ? 'a new file in the code folder' : 'not protected', rule: 'free' };
  if (!AA.on(config)) return { decision: ASK, reason: 'merge.autoAgreed off: the owner adds a protected path', rule: 'setting-off' };
  // A proposal (or a cancelled task) is not agreed work: its protected files wait for the owner (review M2, round 2), so
  // a track's own proposal gets no plugin/ file before the owner approves it.
  if (!AA.agreed(task)) return { decision: ASK, reason: 'a proposal, not agreed work yet: the owner adds a protected path', rule: 'not-agreed' };
  const why = plausibleReason(task, s);
  if (why) return { decision: GRANT, reason: why, rule: 'plausible' };
  return { decision: ASK, reason: 'a protected path the task does not name, test or sit next to: the owner adds it', rule: 'not-plausible' };
}

/** Is this a grant the owner did not give (an automatic grant that must be logged)? */
function isAutoGrant(d) {
  return !!d && d.decision === GRANT && d.rule !== 'owned' && d.rule !== 'free';
}

/**
 * The paths a mission names, split by decision, for the owned-files question at add and start: `grant` and `refuse`
 * never become a question, only `ask` does. A folder never reaches here (lib/startChecks.js protectedNamedPaths keeps
 * files only).
 * @returns {{ grant: {path: string, reason: string}[], ask: string[], refuse: {path: string, reason: string}[] }}
 */
function splitNamed(task, files, ctx = {}) {
  const out = { grant: [], ask: [], refuse: [] };
  for (const f of files ?? []) {
    const d = grantDecision(task, f, ctx);
    if (d.decision === REFUSE) out.refuse.push({ path: f, reason: d.reason });
    else if (d.decision === ASK) out.ask.push(f);
    else if (isAutoGrant(d)) out.grant.push({ path: f, reason: d.reason });
  }
  return out;
}

module.exports = {
  GRANT,
  ASK,
  REFUSE,
  GRANT_BY,
  hardReason,
  ownerApproved,
  forbidsChange,
  plausibleReason,
  grantDecision,
  isAutoGrant,
  splitNamed,
};

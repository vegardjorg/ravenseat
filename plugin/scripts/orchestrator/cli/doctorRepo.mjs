// =============================================================
// cli/doctorRepo.mjs: the repo-state checks of `ravenseat doctor` (read-only). Review 2026-11-02, section 4.
//
// Three ways the queue breaks quietly, each a WARN with a one-line fix hint (never a FAIL: none of them is certain to be
// wrong, and the doctor must not block on a judgement call):
//   merge     a lingering MERGE_HEAD in the main checkout: a merge (often from an interrupted `ravenseat merge`) was never
//             finished or aborted, and the next merge fails in a confusing way. Counts the unresolved files too.
//   hooks-off `disableAllHooks: true` in a Claude Code settings file (project .claude/settings.json and
//             settings.local.json, user ~/.claude/settings.json, the managed settings file): every queue guard (push,
//             read, context, end gate) is off without a word. A file that does not parse is skipped (not this check's
//             business; Claude Code reports it).
//   in-base   done tasks whose work is not contained in the base branch (e.g. after `git reset --hard` on base). Uses
//             what the task stores: the merge commit (merge_commit, set by `ravenseat merge`; merge_sha as an older name) when it resolves, otherwise the branch
//             (o.branch, or the branch prefix + id) when it exists. A task with neither is counted as "not checked".
//             A squash merge also shows up here (its branch is not an ancestor); the hint says so.
//   permission-hook  INFO when a settings file (the same four as hooks-off, each named with its scope: project local,
//             project, user, managed; DH-1) has a PermissionRequest hook
//             whose matcher takes Bash, PowerShell, Write or Edit (none, "*" or a pattern that matches one): such a hook
//             can answer the guards' approval questions (approvals.ask, push.ownerAsk) without you. Only named, never
//             changed: the hook may be yours on purpose (lib/approvalAsk.js permissionHookFindings).
//   away-mode INFO with approvals.mode, whether the owner is away now, and the open queued asks (lib/awayMode.js).
//   node-modules  WARN when package.json lists dependencies and the main checkout's node_modules is missing, empty, or has
//             no .bin and none of the packages (FR-51: a worktree removal through a junction emptied it); INFO when the
//             folder cannot be read. Tested in lib/__tests__/doctorMainModules.test.ts.
//   commit-signing  INFO with commit.gpgsign / gpg.format and what happens to ravenseat's commits in a hidden shell, and
//             the commits.trailers count; WARN for ssh signing without a key or a bad trailer line (lib/commitSign.js).
// Git runs read-only (rev-parse, diff --name-only, merge-base --is-ancestor). Nothing is written.
//
// Kept apart from cli/doctor.mjs so other doctor changes merge cleanly. Used by: cli/doctor.mjs (REPO_CHECKS).
// Tested in: lib/__tests__/doctorRepo.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { BASE, branchFor, CLI, CONFIG, FILE, FOLDER, GIT_ROOT, MAIN_TREE, require } from './context.mjs';

const ok = (name, message) => ({ status: 'OK', name, message, fix: null });
const warn = (name, message, fix) => ({ status: 'WARN', name, message, fix });
const info = (name, message, fix) => ({ status: 'INFO', name, message, fix });

/** git in the main checkout: { code, out } (code null when git could not start). Read-only commands only. */
function gitRun(args) {
  const r = spawnSync('git', args, {
    cwd: GIT_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 30_000,
  });
  return { code: r.status, out: String(r.stdout ?? '').trim() };
}

const short = (sha) => String(sha).slice(0, 9);
const quote = (p) => `"${p}"`;

/** merge: a MERGE_HEAD left in the main checkout. */
export function checkMergeHead() {
  const p = gitRun(['rev-parse', '--git-path', 'MERGE_HEAD']);
  if (p.code !== 0 || !p.out) return [];
  const file = path.resolve(GIT_ROOT, p.out);
  if (!fs.existsSync(file)) return [ok('merge', 'no unfinished merge in the main checkout')];
  const u = gitRun(['diff', '--name-only', '--diff-filter=U']);
  const unresolved = u.code === 0 ? u.out.split(/\r?\n/).filter(Boolean).length : null;
  let head = '';
  try {
    head = short(fs.readFileSync(file, 'utf8').trim().split(/\s+/)[0] ?? '');
  } catch {
    /* only shown when readable */
  }
  return [
    warn(
      'merge',
      `unfinished merge in the main checkout ${GIT_ROOT} (MERGE_HEAD${head ? ` ${head}` : ''}` +
        `${unresolved == null ? '' : `, ${unresolved} unresolved file(s)`}): the next merge will fail`,
      `finish it (resolve, git add, git commit) or undo it: git -C ${quote(GIT_ROOT)} merge --abort`,
    ),
  ];
}

/** The managed settings file for the platform (Claude Code settings docs). */
export function managedSettingsFile(platform = process.platform, env = process.env) {
  return platform === 'win32'
    ? path.join(env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode', 'managed-settings.json')
    : platform === 'darwin'
      ? '/Library/Application Support/ClaudeCode/managed-settings.json'
      : '/etc/claude-code/managed-settings.json';
}

/** The scope of each settingsFiles() entry, in the same order. */
export const SETTINGS_SCOPES = ['project local', 'project', 'user', 'managed'];

/** The Claude Code settings files that can hold disableAllHooks or hooks, most specific first (scopes: SETTINGS_SCOPES). */
export function settingsFiles({
  root = MAIN_TREE,
  claude = require('./lib/clients/claude/folder.js').claudeDir(),
  platform = process.platform,
  managed = managedSettingsFile(platform),
} = {}) {
  return [
    path.join(root, '.claude', 'settings.local.json'),
    path.join(root, '.claude', 'settings.json'),
    path.join(claude, 'settings.json'),
    managed,
  ];
}

/** hooks-off: disableAllHooks set in any Claude Code settings file. */
export function checkDisableAllHooks() {
  const files = settingsFiles();
  const off = [];
  for (const f of files) {
    let s;
    try {
      s = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue; // missing or unparsable: nothing to say here
    }
    if (s && s.disableAllHooks === true) off.push(f);
  }
  if (!off.length) return [ok('hooks-off', 'no Claude Code settings file sets disableAllHooks')];
  return [
    warn(
      'hooks-off',
      `disableAllHooks is true in ${off.join(', ')}: every queue guard (push, read, context, end gate) is off`,
      'remove "disableAllHooks" from that file (or set it to false), then restart Claude Code',
    ),
  ];
}

/**
 * permission-hook: a PermissionRequest hook in a Claude Code settings file (project, project local, user or managed;
 * DH-1) that can answer the guards' questions. `files` are settingsFiles() paths, in its order (SETTINGS_SCOPES).
 */
export function checkPermissionHooks({ root = MAIN_TREE, files = settingsFiles({ root }) } = {}) {
  const read = files.map((f, i) => {
    const file = `${SETTINGS_SCOPES[i] ?? 'other'} settings ${f}`;
    try {
      return { file, settings: JSON.parse(fs.readFileSync(f, 'utf8')) };
    } catch {
      return { file, settings: null }; // missing or unparsable: nothing to say here
    }
  });
  const found = require('./lib/approvalAsk.js').permissionHookFindings(read);
  if (!found.length) return [ok('permission-hook', 'no PermissionRequest hook in the project, user or managed settings answers for Bash, PowerShell, Write or Edit')];
  return [
    info(
      'permission-hook',
      `a PermissionRequest hook in ${found.join(', ')} can answer the guards' approval questions (approvals.ask, push.ownerAsk) without you`,
      'if it is not yours on purpose, narrow its matcher or remove it; nothing was changed',
    ),
  ];
}

/** The commit to check for a done task: the stored merge commit when it resolves, else the branch when it exists. */
function workRef(o) {
  for (const sha of [o?.merge_commit, o?.merge_sha]) {
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) continue;
    if (gitRun(['rev-parse', '-q', '--verify', `${sha}^{commit}`]).code === 0) return { ref: sha, label: short(sha) };
  }
  const branch = typeof o?.branch === 'string' && o.branch ? o.branch : branchFor(o?.id);
  if (gitRun(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).code === 0) return { ref: `refs/heads/${branch}`, label: branch };
  return null;
}

/** in-base: done tasks whose merge or branch is not contained in the base branch. */
export function checkDoneInBase() {
  let q;
  try {
    q = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return []; // the queue check reports a missing or broken queue.json
  }
  const done = (Array.isArray(q?.tasks) ? q.tasks : []).filter((o) => o?.status === 'done' && o.id);
  if (!done.length) return [];
  if (gitRun(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]).code !== 0) return [];
  const missing = [];
  let unknown = 0;
  let checked = 0;
  for (const o of done) {
    const w = workRef(o);
    if (!w) {
      unknown++;
      continue;
    }
    const r = gitRun(['merge-base', '--is-ancestor', w.ref, `refs/heads/${BASE}`]);
    if (r.code === 0) checked++;
    else if (r.code === 1) missing.push(`${o.id} (${w.label})`);
    else unknown++;
  }
  const notChecked = unknown ? `; ${unknown} not checked (no branch or stored merge commit left)` : '';
  if (!missing.length) return [ok('in-base', `${checked} done task(s) contained in ${BASE}${notChecked}`)];
  const shown = missing.slice(0, 5).join(', ');
  return [
    warn(
      'in-base',
      `${missing.length} done task(s) whose work is not in ${BASE}: ${shown}${missing.length > 5 ? ' ...' : ''}${notChecked}`,
      `if ${BASE} was reset, merge the branch or the stored merge_commit again (git merge --no-ff <ref>); a squash merge also shows here and is fine`,
    ),
  ];
}

/**
 * away-mode (AUTO-2, lib/awayMode.js): INFO with approvals.mode, whether the owner is away now (the switch, queue, or
 * the night window), and the queued asks still open. Read only.
 */
export function checkAwayMode({ cfg = CONFIG, folder = FOLDER } = {}) {
  const s = require('./lib/awayMode.js').summary(cfg, folder);
  if (s.broken) return [warn('away-mode', s.text, `the owner restores queued-asks.json from queued-asks.json.prev in the data folder (or fixes it by hand), then ${CLI} away status`)];
  const fix = s.open ? `answer them (${CLI} decide or the board), then ${CLI} away apply --by owner` : `${CLI} away on|off switches it by hand`;
  // REV-L2: the main-session prompt rows (PL-FINDING-9, hook-approval-wait.mjs) read the guard log's guard-ask rows.
  const note = require('./lib/guardLog.js').enabled(cfg) ? '' : '; guardLog.enabled is false, so a main-session guard prompt is not told apart from an agent wait (PL-FINDING-9)';
  return [info('away-mode', `${s.text}${note}`, fix)];
}

/**
 * node-modules (DOCTOR-NM, FR-18 and FR-51): the main checkout's node_modules is missing or emptied. Twice a worktree
 * removal on Windows went through a node_modules junction and emptied the main tree's folder; tidy --worktree and
 * WT-FREE-B made that rarer, but nothing told the user afterwards, and every gate then fails in a confusing way.
 * Only when package.json lists dependencies. WARN when node_modules is missing or empty, or has no .bin and none of the
 * listed packages; fix: npm ci (npm install without a lockfile). Fails open: a folder that cannot be read is INFO, and a
 * missing or unreadable package.json gives no row. Read only.
 */
export function checkMainNodeModules({ root = MAIN_TREE } = {}) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return []; // no package.json (or a broken one): not a node project, or another check's business
  }
  const names = [
    ...new Set(
      ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((k) =>
        pkg?.[k] && typeof pkg[k] === 'object' && !Array.isArray(pkg[k]) ? Object.keys(pkg[k]) : [],
      ),
    ),
  ];
  if (!names.length) return [];
  const folder = path.join(root, 'node_modules');
  const lock = ['package-lock.json', 'npm-shrinkwrap.json'].some((f) => fs.existsSync(path.join(root, f)));
  const fix = `in the main checkout: cd ${quote(root)} && ${lock ? 'npm ci' : 'npm install'} (a worktree removal through a node_modules link can empty it, FR-51)`;
  let entries;
  try {
    entries = fs.readdirSync(folder);
  } catch (e) {
    if (e?.code === 'ENOENT') return [warn('node-modules', `the main checkout's node_modules is missing (${names.length} dependencies in package.json)`, fix)];
    return [info('node-modules', `could not read the main checkout's node_modules (${e?.code ?? 'error'}); not checked`, null)];
  }
  if (!entries.length) return [warn('node-modules', `the main checkout's node_modules is empty (${names.length} dependencies in package.json)`, fix)];
  if (entries.includes('.bin')) return [ok('node-modules', `the main checkout's node_modules has ${entries.length} entries and .bin`)];
  // No .bin: fine when the packages are there (a project whose dependencies have no commands has no .bin).
  const present = names.filter((n) => fs.existsSync(path.join(folder, ...n.split('/'), 'package.json'))).length;
  if (present) return [ok('node-modules', `the main checkout's node_modules has ${present} of ${names.length} listed packages (no .bin)`)];
  return [warn('node-modules', `the main checkout's node_modules has no .bin and none of the ${names.length} packages in package.json`, fix)];
}

/**
 * cost-guard (COST-OPT, owner 10.12): INFO with costGuard.mode and costGuard.factor (lib/costGuard.js settings), so the
 * owner sees whether the orchestrator gets cost notices and at what multiple. Read only.
 */
export function checkCostGuard({ cfg = CONFIG } = {}) {
  const s = require('./lib/costGuard.js').settings(cfg);
  return s.mode === 'off'
    ? [info('cost-guard', 'costGuard.mode off: no cost measurement, no notice and no log row', `${CLI} settings set costGuard.mode notify turns it on`)]
    : [info('cost-guard', `costGuard.mode notify: a running track that passes ${s.factor}x its baseline (class average or own estimate) gives the orchestrator one notice`, `nothing to do; ${CLI} settings set costGuard.factor <n> changes the multiple`)];
}

/**
 * commit-signing (GIT-SIGN-1): commit.gpgsign and gpg.format in the main checkout, what that means for ravenseat's
 * commits in a hidden shell, and the configured commits.trailers (lib/commitSign.js doctorRow). INFO, or WARN for ssh
 * signing without a key or a bad trailer line. Read only.
 */
export function checkCommitSigning({ cfg = CONFIG, setup = null } = {}) {
  const CS = require('./lib/commitSign.js');
  const r = CS.doctorRow(setup ?? CS.readSigning({ cwd: GIT_ROOT }), cfg);
  return [(r.status === 'WARN' ? warn : info)('commit-signing', r.message, r.fix)];
}

/** The checks in the order cmdDoctor prints them. */
export const REPO_CHECKS = [checkMergeHead, checkDisableAllHooks, checkPermissionHooks, checkDoneInBase, checkAwayMode, checkMainNodeModules, checkCostGuard, checkCommitSigning];

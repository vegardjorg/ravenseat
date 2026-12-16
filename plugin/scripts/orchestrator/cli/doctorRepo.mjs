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
//   permissions  PERM-8: OK when Ravenseat's managed rules in .claude/settings.local.json match the Permission prompts
//             switches; INFO before setup --settings wrote them; WARN per rule removed or changed by hand, or still there
//             while its switch is off (checkPermissionRules). Tested in lib/__tests__/doctorPermissions.test.ts. The
//             name is the one the PERM-8 mission set; doctorBaseline.mjs checkBroadPermissions (the shared
//             .claude/settings.json) uses it too, and its messages name settings.json, these settings.local.json.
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

/**
 * The Claude Code settings files that can hold disableAllHooks or hooks, most specific first, each paired with its
 * scope ({ scope, file }), so a label never depends on a position in a separate list (EX-S18).
 */
export function settingsFileEntries({
  root = MAIN_TREE,
  claude = require('./lib/clients/claude/folder.js').claudeDir(),
  platform = process.platform,
  managed = managedSettingsFile(platform),
} = {}) {
  return [
    { scope: 'project local', file: path.join(root, '.claude', 'settings.local.json') },
    { scope: 'project', file: path.join(root, '.claude', 'settings.json') },
    { scope: 'user', file: path.join(claude, 'settings.json') },
    { scope: 'managed', file: managed },
  ];
}

/** The scope of each settingsFiles() entry, in the same order (taken from settingsFileEntries, never typed twice). */
export const SETTINGS_SCOPES = Object.freeze(settingsFileEntries({ root: '', claude: '', managed: '' }).map((e) => e.scope));

/** The paths of settingsFileEntries(), most specific first (scopes: SETTINGS_SCOPES). */
export function settingsFiles(opts = {}) {
  return settingsFileEntries(opts).map((e) => e.file);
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
 * DH-1) that can answer the guards' questions. `files` are settingsFileEntries() ({ scope, file }) by default; a bare
 * path (tests, older callers) takes its scope from its place in SETTINGS_SCOPES.
 */
export function checkPermissionHooks({ root = MAIN_TREE, files = settingsFileEntries({ root }) } = {}) {
  const read = files.map((entry, i) => {
    const f = typeof entry === 'string' ? entry : entry.file;
    const scope = typeof entry === 'string' ? SETTINGS_SCOPES[i] : entry.scope;
    const file = `${scope ?? 'other'} settings ${f}`;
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

/**
 * The Permission prompts groups, each one switch under the master permissions.enabled. Taken from the settings rows
 * (lib/settings/permissions.js ROWS, the list the board and `ravenseat settings` show), so a new group row is checked
 * here without a second list to keep in step.
 */
export const PERMISSION_GROUPS = Object.freeze(
  require('./lib/settings/permissions.js')
    .ROWS.map((r) => String(r.key))
    .filter((k) => k.startsWith('permissions.') && k !== 'permissions.enabled')
    .map((k) => k.slice('permissions.'.length)),
);
const PERMISSION_KINDS = Object.freeze({ allow: 'allow rule', ask: 'ask rule', additionalDirectories: 'working folder' });
/**
 * WARN rows the permissions row shows before one "and N more" row. Kept on purpose (PERM-8 review): with the master
 * switch off after setup every managed rule is a row (30 and more), which buries the other doctor rows; the first rows
 * name the cause and `setup --settings` fixes them all at once.
 */
const PERMISSION_ROWS_MAX = 8;

/** A JSON file: { value } | { missing: true } | { error }. */
function readJsonFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? { missing: true } : { error: e?.code ?? e?.message ?? 'error' };
  }
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: `does not parse (${e.message})` };
  }
}

// Local on purpose: no lib module exports these (checksCatalog.js and permissionSync.js keep their own unexported
// copies, and deltaClass.js `strings` is another function that pulls quoted words from source text).
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const strings =(v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/**
 * permissions (PERM-8, plans/orchestrator-permissions-2026-12-07.md section 7 layer C): do the rules Ravenseat keeps in
 * .claude/settings.local.json still match the Permission prompts switches? Prevents: a managed rule removed or changed
 * by hand (or by "Yes, and don't ask again" or /fewer-permission-prompts) without anyone noticing, and a switch that is
 * off while its rule still allows. Reads the record (<data folder>/permissions-managed.json, lib/permissionSync.js),
 * the settings file and the switches (queue.config.json permissions, queue.json on top); the wanted rules come from the
 * same generator setup uses (lib/permissionRules.js rulesFor), so the row and `setup --settings` never disagree.
 *   OK    n rules in settings.local.json match the switches
 *   INFO  no record: setup --settings has not written the rules yet (with the command); also when the switches are unknown
 *   WARN  one row per rule: wanted but missing (removed or changed by hand, or never written), or still there while its
 *         switch is off (written by Ravenseat: setup removes it; added by hand: setup leaves it), and a record or
 *         settings file that does not parse. A rule the broad-permissions check (lib/broadPermissions.js) would flag
 *         gets its words, so the two checks agree.
 * Read only: nothing is written. Remove when: with the permission rules feature.
 */
export function checkPermissionRules({ root = GIT_ROOT, folder = FOLDER, cfg = CONFIG, queueFile = FILE, queue } = {}) {
  const PS = require('./lib/permissionSync.js');
  const PRL = require('./lib/permissionRules.js');
  const BP = require('./lib/broadPermissions.js');
  const name = 'permissions';
  const file = PS.FILE_REL;
  const setup = `${CLI} setup --settings`;
  if (cfg?.configError) return [info(name, `the permission switches are unknown (queue.config.json does not parse); ${file} not checked`, 'fix queue.config.json (its own doctor row names the error), then run doctor again')];
  const q = queue !== undefined ? { value: queue } : readJsonFile(queueFile); // `queue`: the parsed queue.json (tests)
  if (q.error) return [info(name, `the permission switches are unknown (queue.json: ${q.error}); ${file} not checked`, 'fix queue.json (its own doctor row names the error), then run doctor again')];

  const recordPath = PS.recordFile(folder);
  const rec = readJsonFile(recordPath);
  if (rec.missing)
    return [info(name, `${setup} has not written permission rules yet, so the Permission prompts switches change nothing in ${file}`, `${setup} --dry shows the rules; ${setup} writes them`)];
  if (rec.error || !isPlain(rec.value))
    return [warn(name, `${recordPath} ${rec.error ?? 'is not a JSON object'}: Ravenseat no longer knows which rules in ${file} it wrote`, `fix or delete it (deleting means no rule is removed), then ${setup}`)];
  const cur = readJsonFile(path.join(root, '.claude', 'settings.local.json'));
  const perms = cur.missing ? {} : isPlain(cur.value) ? cur.value.permissions ?? {} : null;
  if (cur.error || !isPlain(perms))
    return [warn(name, `${file} ${cur.error ?? 'has no permissions object'}: Ravenseat's permission rules cannot be checked`, `fix it, then ${setup}`)];

  const switches = PS.switchesFor(cfg, q.value ?? null);
  const base = { projectRoot: root, worktreeRoots: [], dataFolder: folder, gates: cfg?.gates };
  const want = PRL.rulesFor({ ...base, switches });
  const groups = PERMISSION_GROUPS.map((g) => [g, PRL.rulesFor({ ...base, switches: { enabled: true, [g]: true } })]);
  const groupOf = (k, e) => groups.find(([, r]) => r[k].includes(e))?.[0] ?? null;
  const masterOn = switches.enabled === true;
  const found = [];
  for (const k of Object.keys(PERMISSION_KINDS)) {
    const inFile = strings(perms[k]);
    const mine = strings(rec.value[k]);
    const label = PERMISSION_KINDS[k];
    for (const e of want[k]) {
      if (inFile.includes(e)) continue;
      const g = groupOf(k, e);
      found.push(
        mine.includes(e)
          ? [`${label} ${e} (permissions.${g}) is missing from ${file}: removed or changed by hand`, `${setup} writes it again`]
          : [`${label} ${e} is not in ${file}: permissions.${g} is on but the rule is not there (never written by setup, or an own entry of yours removed by hand)`, `${setup} writes it`],
      );
    }
    for (const e of [...new Set(inFile)]) {
      if (want[k].includes(e)) continue;
      const g = groupOf(k, e);
      const off = !masterOn ? 'permissions.enabled is off' : g ? `permissions.${g} is off` : 'no switch writes it now';
      const kind = k === 'allow' ? BP.kindOf(e) : null;
      const broad = kind ? ` (the broad-permissions check: ${BP.KINDS[kind]})` : '';
      if (mine.includes(e) && (k !== 'ask' || g))
        found.push([`${label} ${e} is still in ${file} while ${off}${broad}`, `${setup} removes it (it is recorded as Ravenseat's)`]);
      else if (mine.includes(e))
        found.push([`${label} ${e} is still in ${file} while ${off}; it is not an ask rule Ravenseat writes, so setup leaves it`, `remove it from ${file} by hand if you do not want it`]);
      else if (g && k !== 'ask') {
        // Every switch that must be on for the rule to be wanted: the master and its group (both when both are off).
        const needed = [!masterOn ? 'permissions.enabled' : null, switches[g] !== true ? `permissions.${g}` : null].filter(Boolean);
        const turnOn = needed.map((s) => `${CLI} settings set ${s} true`).join(' and ');
        found.push([
          `${label} ${e} is still in ${file} while ${off}${broad}; Ravenseat did not write it (a hand edit, "Yes, and don't ask again" or /fewer-permission-prompts), so ${setup} leaves it`,
          `remove it from ${file} by hand, or turn ${needed.length > 1 ? 'both switches' : 'the switch'} on (${turnOn})`,
        ]);
      }
    }
  }
  if (!found.length) {
    const n = want.allow.length + want.ask.length + want.additionalDirectories.length;
    return [ok(name, masterOn ? `${n} rules in ${file} match your switches` : `permissions.enabled is off and no Ravenseat rule is left in ${file}`)];
  }
  const rows = found.slice(0, PERMISSION_ROWS_MAX).map(([m, f]) => warn(name, m, f));
  if (found.length > PERMISSION_ROWS_MAX) rows.push(warn(name, `and ${found.length - PERMISSION_ROWS_MAX} more rule(s) in ${file} that do not match your switches`, setup));
  return rows;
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
export const REPO_CHECKS = [checkMergeHead, checkDisableAllHooks, checkPermissionHooks, checkPermissionRules, checkDoneInBase, checkAwayMode, checkMainNodeModules, checkCostGuard, checkCommitSigning];

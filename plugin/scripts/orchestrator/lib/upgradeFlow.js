// =============================================================
// lib/upgradeFlow.js: `ravenseat setup --upgrade`, the one command after a plugin update, the two update steps
// `ravenseat update` prints, and the status line command that names no plugin version (B7-UPGRADE-SIMPLIFY, audit
// bolk 7 section 4.2 points 1 to 3).
//
//   staleSession({ facts, runningVersion, recordedVersion })  why this copy must not record its version, or null
//   runUpgrade({ target, dry, pluginRoot, steps, facts })      the whole flow; returns { exit, lines, changed }
//   autoUpgrade({ target, dataDir, pluginRoot, steps, refused })  the same by itself, under a lock; one line or null
//   cli({ args, pluginRoot, steps })                          the --upgrade entry setup.mjs calls; returns the exit code
//   upgradeSteps(facts, { cli })                              the two numbered update steps (exact key and scope)
//   pickInstallRoot(installed, enabled, projectDir, exists, caseless)  the install the status line runs from (pure)
//   trampolineSource({ projectDir, fallbackRoot })            the text of <dataFolder>/statusline-run.mjs
//   stableStatusCommand({ dataDir, projectDir, pluginRoot, dry })  writes that file when it differs; returns the command
//
// Why: a plugin update took 5 to 7 hand steps (claude plugin update, reload, setup --settings, setup --update --dry,
// setup --update, settings prune, git commit), mostly because .claude/settings.local.json named the status line by
// its versioned cache path. Now: `claude plugin update <key> --scope <scope>`, restart, `ravenseat setup --upgrade`.
//
// The flow, in this order (each step is the existing setup step, passed in from setup.mjs as `steps`, so nothing here
// copies setup's rules):
//   0. guard: a plugin install, an existing queue.config.json, and no stale session (staleSession: the running copy is
//      older than the install Claude Code lists, or older than the version setup.json records). A stale session never
//      writes, so an older version is never recorded over a newer one.
//   1. mergeSettings (the file settingsChoice picks), 2. syncPermissions, 3. removeLocalHookDuplicates,
//   4. setupProject with update: unedited copies follow the plugin, edited ones are merged three ways (lib/setupMerge.js),
//      a conflict is saved and the copy kept,
//   5. the stable status line (the trampoline below), 6. one prune line when queue.config.json repeats defaults,
//   7. setup.json last, and only when the version, the settings file or a project file changed,
//   8. one git commit line naming the changed files git would commit.
// Run twice, the second run changes nothing and says so.
//
// The status line trampoline: Claude Code runs the statusLine command with no plugin variables, so the command held an
// absolute path into ~/.claude/plugins/cache/<marketplace>/ravenseat/<version>/, and every update broke it until setup
// ran again. The command is now `node "<dataFolder>/statusline-run.mjs" scripts/orchestrator/statusline.mjs`: a small
// file in the gitignored data folder that reads installed_plugins.json (and enabledPlugins) on each run and starts the
// named script from the install active for this project, falling back to the copy that wrote it. The argument keeps
// the text scripts/orchestrator/statusline.mjs in the command, so every check that knows the queue's status line by that
// text (setup isOurStatusLine, lib/eventRows.js statusLineCheck) still does, and an old versioned path is still ours.
// The file runs as code in the owner's session, so it is a track-denied data folder family (statusline-run in
// lib/store/families.js, denied in lib/writeGuard.js PROTECTED and lib/gateEvidence.js STATE_NAME): only setup writes it.
//
// Friction: none; it replaces steps the owner ran by hand and refuses only in a stale session, with the restart named.
// No setting: a setup flag, like --update and --record.
//
// Used by: setup.mjs (--upgrade; the status line command), cli/update.mjs (upgradeSteps, autoUpgrade).
// Tested in: tests/orchestrator/lib/__tests__/upgradeFlow.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const U = require('./queueUpdate.js');

/** The trampoline's file name in the data folder. */
const TRAMPOLINE = 'statusline-run.mjs';
/** The plugin script the status line runs, relative to the plugin root (the trampoline's argument). */
const STATUS_SCRIPT = 'scripts/orchestrator/statusline.mjs';
const RESTART = 'restart Claude Code (claude --continue keeps the session)';

/** Is this status line the queue's own? The same test as setup.mjs isOurStatusLine (backslashes count as slashes). */
const isOurs = (s) => String(s?.command ?? '').replace(/\\/g, '/').includes(STATUS_SCRIPT);

/** The text without a leading byte order mark (code 0xFEFF). */
const noBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

const readJson = (file) => JSON.parse(noBom(fs.readFileSync(file, 'utf8')));

/** The version in <pluginRoot>/.claude-plugin/plugin.json, or null. */
function versionAt(pluginRoot) {
  try {
    const v = readJson(path.join(pluginRoot, '.claude-plugin', 'plugin.json')).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null; // error-ignored: no manifest, not a plugin install
  }
}

/**
 * Why this run must not write (a stale session), or null. `facts` is lib/pluginInstall.js readFacts.
 *   - Claude Code has a newer version installed than the copy that runs (the session started before the update);
 *   - setup.json records a newer version than the copy that runs (a newer setup already ran).
 * @returns {{ reason: string, fix: string } | null}
 */
function staleSession({ facts = null, runningVersion = null, recordedVersion = null } = {}) {
  let drift = null;
  try {
    drift = require('./pluginInstall.js').versionDrift(facts).find((d) => d.kind === 'restart') ?? null;
  } catch {
    drift = null; // error-ignored: facts that do not read say nothing about drift
  }
  const fix = `${RESTART}, then run ravenseat setup --upgrade again`;
  if (drift) return { reason: `this session runs ravenseat ${drift.running}, but Claude Code has ${drift.installed} installed`, fix };
  if (runningVersion && U.parse(recordedVersion) && U.compare(runningVersion, recordedVersion) === -1)
    return { reason: `the setup record names ravenseat ${recordedVersion}, newer than the copy that runs (${runningVersion})`, fix };
  return null;
}

/**
 * The install the status line runs from: of the ravenseat installs in installed_plugins.json that apply to `projectDir`
 * (user scope, or a project or local install made there) and whose folder exists, the one turned on wins, then the most
 * specific scope (local, project, user). Null when none. Self-contained (no outer names): trampolineSource copies its
 * text into the trampoline.
 */
function pickInstallRoot(installed, enabled, projectDir, exists, caseless) {
  const norm = (p) => {
    const s = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return caseless ? s.toLowerCase() : s;
  };
  const rank = { local: 0, project: 1, user: 2 };
  const plugins = installed && typeof installed === 'object' && installed.plugins && typeof installed.plugins === 'object' ? installed.plugins : {};
  const found = [];
  for (const key of Object.keys(plugins)) {
    const list = plugins[key];
    if (key.split('@')[0] !== 'ravenseat' || !Array.isArray(list)) continue;
    for (const e of list) {
      if (!e || typeof e.installPath !== 'string' || !Object.prototype.hasOwnProperty.call(rank, e.scope)) continue;
      const here = e.scope === 'user' || (typeof e.projectPath === 'string' && norm(e.projectPath) === norm(projectDir));
      if (here && exists(e.installPath)) found.push({ root: e.installPath, off: enabled && enabled[key] === true ? 0 : 1, rank: rank[e.scope] });
    }
  }
  found.sort((a, b) => a.off - b.off || a.rank - b.rank);
  return found.length ? found[0].root : null;
}

/** The trampoline's body (after its constants): reads the install list, picks the root, runs the named script. */
const TRAMPOLINE_BODY = String.raw`const claude = process.env.RAVENSEAT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const read = (f) => {
  try {
    const t = fs.readFileSync(f, 'utf8');
    return JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
  } catch {
    return null;
  }
};
const enabled = {};
for (const f of [path.join(claude, 'settings.json'), path.join(PROJECT, '.claude', 'settings.json'), path.join(PROJECT, '.claude', 'settings.local.json')]) {
  const map = read(f)?.enabledPlugins;
  if (map && typeof map === 'object') Object.assign(enabled, map);
}
const rel = String(process.argv[2] ?? '');
const installed = read(path.join(claude, 'plugins', 'installed_plugins.json'));
const root = pickInstallRoot(installed, enabled, PROJECT, (p) => fs.existsSync(p), process.platform === 'win32') ?? (fs.existsSync(FALLBACK) ? FALLBACK : null);
let script = null;
if (root && /^scripts\/orchestrator\/[\w-]+\.mjs$/.test(rel)) {
  try {
    script = fs.realpathSync(path.join(root, ...rel.split('/')));
  } catch {
    script = null;
  }
}
if (!script) process.stdout.write('statusline: -\n');
else {
  process.argv = [process.argv[0], script, ...process.argv.slice(3)];
  await import(pathToFileURL(script).href);
}
`;

/**
 * The text of the trampoline (an ES module): the project folder and the fallback plugin root as constants,
 * pickInstallRoot's own text, and the body. The same inputs give the same text, so a rewrite happens only on a change.
 */
function trampolineSource({ projectDir, fallbackRoot }) {
  return [
    '// Written by ravenseat setup (lib/upgradeFlow.js); setup rewrites it, so do not edit it.',
    '// The statusLine setting runs this file, so the setting names no plugin version: it runs the script in its first',
    '// argument from the Ravenseat install Claude Code lists for this project, else from the copy that wrote it.',
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    '',
    `const PROJECT = ${JSON.stringify(String(projectDir))};`,
    `const FALLBACK = ${JSON.stringify(String(fallbackRoot))};`,
    `const pickInstallRoot = ${pickInstallRoot.toString()};`,
    TRAMPOLINE_BODY,
  ].join('\n');
}

/**
 * The stable status line command. Writes <dataDir>/statusline-run.mjs when it is missing or differs (not with dry), and
 * returns `node "<that file>" scripts/orchestrator/statusline.mjs` (forward slashes).
 */
function stableStatusCommand({ dataDir, projectDir, pluginRoot, dry = false }) {
  const file = path.join(dataDir, TRAMPOLINE);
  const text = trampolineSource({ projectDir, fallbackRoot: pluginRoot });
  if (!dry) {
    let before = null;
    try {
      before = fs.readFileSync(file, 'utf8');
    } catch {
      before = null; // error-ignored: not written yet
    }
    if (before !== text) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, text);
    }
  }
  return `node "${file.split(path.sep).join('/')}" ${STATUS_SCRIPT}`;
}

/** Does this status line hide the cost (statusline.mjs --no-cost)? */
const hasNoCost = (s) => /(^|\s)--no-cost(\s|$)/.test(String(s?.command ?? ''));

/**
 * Is this upgrade line a note that the status line was written (mergeSettings' "statusLine=..." or step 5's "statusLine
 * runs ...")? Not the "kept your own" or "not changed" lines, which change nothing anyway.
 */
function isStatusLineChangeNote(line) {
  const s = String(line);
  return /statusLine(=| runs )/.test(s) && !/kept your own|not changed/.test(s);
}

/** Did the queue's status line in either project settings file hide the cost before this run? */
function hadNoCost(target) {
  for (const name of ['settings.local.json', 'settings.json']) {
    try {
      const s = readJson(path.join(target, '.claude', name))?.statusLine;
      if (isOurs(s) && hasNoCost(s)) return true;
    } catch {
      // error-ignored: a missing or broken file holds no status line
    }
  }
  return false;
}

/**
 * Points the queue's status line in .claude/settings.local.json at the stable command (a --no-cost flag is kept: the
 * one in the file, or `noCost` when an earlier step of this run rewrote the line without it).
 * Someone else's status line, or none, is left alone; mergeSettings adds a missing one. Returns a note, or null.
 */
function applyStableStatusLine(target, command, dry, { noCost = false } = {}) {
  const file = path.join(target, '.claude', 'settings.local.json');
  let raw;
  let settings;
  try {
    raw = fs.readFileSync(file, 'utf8');
    settings = JSON.parse(noBom(raw));
  } catch {
    return null; // error-ignored: no file holds no status line; mergeSettings names a broken one
  }
  const s = settings?.statusLine;
  if (!isOurs(s)) return null;
  const want = noCost || hasNoCost(s) ? `${command} --no-cost` : command;
  if (s.command === want) return null;
  settings.statusLine = { ...s, command: want };
  if (!dry) {
    const next = JSON.stringify(settings, null, 2) + '\n';
    fs.writeFileSync(file, raw.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
  }
  return `.claude/settings.local.json: statusLine ${dry ? 'would run' : 'runs'} the active install through ${TRAMPOLINE} (no version in the path)`;
}

/** One line when queue.config.json sets keys `settings prune` removes (they repeat their default, or are retired), else null. */
function pruneLine(target, cli = 'ravenseat') {
  try {
    const home = require('./projectRoot.js').configHome(target);
    const own = require('./stateFile.js').parseJson(fs.readFileSync(home.configFile, 'utf8'));
    const config = require('./queueConfig.js').config({ root: target });
    const n = require('./settingsView.js').internalSet({ config, own }).filter((s) => !s.keep).length;
    return n ? `prune: ${n} setting(s) in queue.config.json repeat their default or are retired: ${cli} settings prune --yes removes them` : null;
  } catch {
    return null; // error-ignored: the prune line is a hint; doctor names a config that does not read
  }
}

/** Of `rels`, the files git would commit (tracked, or new and not ignored). Never throws: no git gives none. */
function committable(target, rels) {
  if (!rels.length) return [];
  try {
    const out = require('node:child_process').execFileSync('git', ['-C', target, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...rels], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const listed = new Set(out.split('\0').filter(Boolean));
    return rels.filter((r) => listed.has(r));
  } catch {
    return []; // error-ignored: not a git repo, or git is missing: no commit line
  }
}

/** The project files setup --upgrade may change, project-relative with forward slashes. */
function watchedFiles(target, steps) {
  const rel = (p) => path.relative(target, p).split(path.sep).join('/');
  const out = new Set(['.gitignore', 'CLAUDE.md', 'CLAUDE.local.md', '.claude/settings.json', '.claude/settings.local.json']);
  try {
    out.add(rel(require('./projectRoot.js').configHome(target).configFile));
  } catch {
    out.add('queue.config.json'); // error-ignored: the root layout's name
  }
  try {
    for (const [, to] of steps.copyPairs(target)) out.add(rel(to));
  } catch {
    // error-ignored: without the list only the fixed files are compared
  }
  return [...out];
}

/** The content of each watched file (null when missing). */
function snapshot(target, rels) {
  const out = {};
  for (const r of rels) {
    try {
      out[r] = fs.readFileSync(path.join(target, ...r.split('/')), 'utf8');
    } catch {
      out[r] = null;
    }
  }
  return out;
}

/** The setup record object (<dataFolder>/setup.json), or {}. */
function readRecord(file) {
  try {
    const r = readJson(file);
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {}; // error-ignored: no record yet
  }
}

/** The notes of setupProject's own (read-only) settings pass and the "nothing to do" notes, which the flow says itself. */
const quietNote = (n) => /^\.claude\/settings(\.local)?\.json: /.test(n) || /: nothing to add$/.test(n) || /already imports CLAUDE\.queue\.md$/.test(n);

/**
 * The whole of `ravenseat setup --upgrade`.
 * @param {object} o
 * @param {string} o.target       the project's main tree
 * @param {boolean} [o.dry]       say what would change, write nothing
 * @param {string} o.pluginRoot   the plugin root of the running copy (setup.mjs PLUGIN_ROOT)
 * @param {object} o.steps        setup.mjs's functions: setupProject, mergeSettings, removeLocalHookDuplicates,
 *                                syncPermissions, settingsChoice, recordSetupVersion, setupRecordFile, copyPairs; and
 *                                optionally committable(target, rels) (default: git ls-files)
 * @param {object|null} [o.facts] lib/pluginInstall.js readFacts (read from disk when undefined)
 * @param {string} [o.home]       the user's home folder (tests)
 * @param {object} [o.env]        the environment (tests)
 * @param {string} [o.cli]        the command name in the lines
 * @returns {{ exit: number, lines: string[], changed: string[], stale?: object, conflicts?: string[], noBase?: string[], commitFiles?: string[] }}
 *   stale: staleSession's answer when it stopped the run; the last three only when the flow ran
 */
function runUpgrade(o) {
  const { target, dry = false, pluginRoot, steps, env = process.env, cli = 'ravenseat' } = o;
  const lines = [];
  const pre = dry ? '[DRY] ' : '';
  const runningVersion = versionAt(pluginRoot);
  if (!runningVersion)
    return { exit: 2, lines: ['setup: --upgrade needs a plugin install (no plugin manifest here); a vendored copy updates with scripts/install.mjs --overwrite.'], changed: [] };
  let configExists = false;
  try {
    configExists = require('./projectRoot.js').configHome(target).exists;
  } catch {
    configExists = false;
  }
  if (!configExists)
    return { exit: 2, lines: [`setup: --upgrade updates a project that is set up; this one has no queue.config.json yet: run ${cli} setup (in Claude Code: /ravenseat:setup) first.`], changed: [] };
  const recordFile = steps.setupRecordFile(target);
  const record = readRecord(recordFile);
  let facts = o.facts;
  if (facts === undefined) {
    try {
      facts = require('./pluginInstall.js').readFacts({ env, projectDir: target, codeRoot: pluginRoot });
    } catch {
      facts = null; // error-ignored: without facts only the record is compared
    }
  }
  const stale = staleSession({ facts, runningVersion, recordedVersion: record.pluginVersion ?? null });
  if (stale) return { exit: 2, lines: [`setup: --upgrade stopped, nothing was changed: ${stale.reason}. Next: ${stale.fix}.`], changed: [], stale };

  const watched = watchedFiles(target, steps);
  const before = snapshot(target, watched);
  const dataDir = path.dirname(recordFile);
  // mergeSettings may rewrite the status line command whole, so a --no-cost on it is read first (step 5 keeps it).
  const noCost = hadNoCost(target);
  lines.push(`${pre}Upgrade the work queue setup in ${target} to ravenseat ${runningVersion}`);

  // 1. settings, in the file an earlier setup chose (settingsChoice: local stays local).
  const local = steps.settingsChoice(target).local === true;
  const settingsNotes = steps.mergeSettings(target, { dry, keys: true, local });
  lines.push(...settingsNotes.filter((n) => !/: nothing to add$/.test(n)).map((n) => `  ${n}`));
  // 2. the managed permission rules.
  let permissionsOk = true;
  let config = null;
  try {
    config = require('./queueConfig.js').config({ root: target });
  } catch {
    config = null; // error-ignored: syncPermissions fails closed without a config
  }
  const perm = steps.syncPermissions(target, { dataDir, config, dry });
  permissionsOk = perm?.ok !== false;
  // The count line only: the rule by rule list (hundreds on a first run) is in ravenseat settings permissions.
  const permLines = (perm?.lines ?? []).filter((l) => !/nothing to (add|change)|unchanged|up to date/i.test(l) && !/^\s+[+-] (allow|deny|ask) /.test(l));
  lines.push(...permLines.map((l) => `  ${l}`));
  // 3. queue hooks an earlier vendored install left in the project's settings.
  lines.push(...steps.removeLocalHookDuplicates(target, { dry, home: o.home, env }).map((l) => `  ${l}`));
  // 4. the project copies: unedited ones follow the plugin, edited ones are merged three ways.
  const log = steps.setupProject({ target, update: true, dry, home: o.home, env });
  const would = dry ? 'would be ' : '';
  if (log.copied.length) lines.push(`  ${would}added: ${log.copied.join(', ')}`);
  if (log.updated.length) lines.push(`  ${would}updated (you had not edited them): ${log.updated.join(', ')}`);
  if (log.merged.length) lines.push(`  ${would}merged (your edits and the plugin's): ${log.merged.join(', ')}`);
  if (log.refreshed?.length) lines.push(`  ${would}refreshed: ${log.refreshed.join(', ')}`);
  if (log.conflicts.length) {
    const where = path.relative(target, path.join(dataDir, 'setup-merge')).split(path.sep).join('/');
    lines.push(`  CONFLICT (your edit and the plugin's in the same place; the copy is unchanged): ${log.conflicts.join(', ')}. Resolve the merge in ${where}/, copy it over your copy, then run ${cli} setup --upgrade again.`);
  }
  if (log.noBase.length) lines.push(`  not merged (no record of what setup wrote): ${log.noBase.join(', ')}. Compare them with the plugin, or replace them with ${cli} setup --overwrite.`);
  lines.push(...log.notes.filter((n) => !quietNote(n)).map((n) => `  ${n}`));
  lines.push(...(log.tips ?? []).map((n) => `  ${n}`));
  // 5. the status line without a version in its path.
  try {
    const command = stableStatusCommand({ dataDir, projectDir: target, pluginRoot, dry });
    const note = applyStableStatusLine(target, command, dry, { noCost });
    if (note) lines.push(`  ${note}`);
  } catch (e) {
    lines.push(`  statusLine: not changed (${e.message})`);
  }
  // 6. one prune line.
  const prune = pruneLine(target, cli);
  if (prune) lines.push(`  ${prune}`);

  const after = dry ? before : snapshot(target, watched);
  const changed = watched.filter((r) => before[r] !== after[r]);
  // cicd-RV74 (review L3): with --no-cost, mergeSettings drops the flag and step 5 puts it back, so the settings files
  // can end byte for byte as they were. Their statusLine notes then describe no change, so they go.
  if (!dry && !changed.some((r) => r.startsWith('.claude/settings'))) {
    for (let n = lines.length - 1; n >= 1; n--) if (isStatusLineChangeNote(lines[n])) lines.splice(n, 1);
  }
  // 7. setup.json last: only when something is new, so a second run writes nothing.
  const settings = local ? 'local' : 'shared';
  if (record.pluginVersion !== runningVersion || record.settings !== settings || changed.length) {
    const note = steps.recordSetupVersion(target, { dry, settings });
    if (note) lines.push(`  ${note}`);
  }
  // 8. one commit line for the files git would commit.
  const commitFiles = dry ? [] : (steps.committable ?? committable)(target, changed);
  if (commitFiles.length) lines.push(`  commit: git add -- ${commitFiles.join(' ')} then git commit -m "chore: update the Ravenseat setup" -- ${commitFiles.join(' ')}`);
  if (!dry && !changed.length && record.pluginVersion === runningVersion && record.settings === settings)
    lines.push(`  Nothing to change: the project is up to date with ravenseat ${runningVersion}.`);
  if (!permissionsOk) lines.push(`setup: permission rules not written: ${perm.error}`);
  return { exit: permissionsOk ? 0 : 1, lines, changed, conflicts: log.conflicts, noBase: log.noBase, commitFiles };
}

/** The lock of autoUpgrade in the data folder (lib/queueLock.js; the family `locks`). */
const AUTO_LOCK = 'setup-upgrade.lock';

/**
 * Do the skills differ between version `from` and the copy that runs? The plugin cache keeps each version in its own
 * folder beside the others. True, false, or null when it cannot be told (another layout, the old folder is gone).
 */
function skillsChanged(pluginRoot, from) {
  const texts = (root) => {
    const dir = path.join(root, 'skills');
    const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(dir, f)).isFile());
    return JSON.stringify(files.sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  };
  try {
    return U.parse(from) ? texts(path.join(path.dirname(pluginRoot), String(from))) !== texts(pluginRoot) : null;
  } catch {
    return null; // error-ignored: autoLine then says the sentence anyway
  }
}

/** The one line about an automatic upgrade that ran: what changed, what needs the user, the commit command. */
function autoLine(r, { from, to, dataRel, cli, skills = null }) {
  const parts = [`Setup upgraded to ravenseat ${to} (was ${from}): ${r.changed.length} file(s) changed.`];
  if (r.conflicts.length)
    parts.push(`CONFLICT, left unchanged: ${r.conflicts.join(', ')} (your edit and the plugin's are in the same place; resolve the merge in ${dataRel}/setup-merge/, copy it over your copy, then run ${cli} setup --upgrade).`);
  if (r.noBase.length) parts.push(`Not merged (no record of what setup wrote): ${r.noBase.join(', ')}; compare with the plugin, or run ${cli} setup --overwrite.`);
  // A settings file that does not read or write: runUpgrade says so in its lines and goes on.
  const problems = r.lines.filter((l) => /could not|: not changed/.test(l) && !l.startsWith('setup: ')).map((l) => l.trim().replace(/\.$/, ''));
  if (problems.length) parts.push(`Not done: ${problems.join('; ')}. Fix it, then run ${cli} setup --upgrade.`);
  // START-RULES-1: Claude Code loads a skill's text once per session, so only skills known to be the same leave this out.
  if (skills !== false) parts.push('A session already running keeps the old skill text until /ravenseat:queue is run again.');
  const files = r.commitFiles.join(' ');
  if (files) parts.push(`Commit: git add -- ${files} then git commit -m "chore: update the Ravenseat setup" -- ${files}`);
  return parts.join(' ').replace(/\s+/g, ' ');
}

/**
 * UPGRADE-AUTO-1: runUpgrade by itself, for the first queue command that finds setup behind (cli/update.mjs
 * upgradeSetupAtExit). Returns the one line to print, or null when there is nothing to say: not behind, no
 * queue.config.json, or another session is doing it. Never throws: an upgrade that did not run gives the "Setup is
 * behind" line with the reason, and the next command tries again.
 * WHY: the line was printed and nobody ran the command. Friction: none; it stops nothing and asks nothing.
 * @param {object} o  as runUpgrade (target, pluginRoot, steps, facts, home, env, cli), and:
 * @param {string} o.dataDir             the queue's data folder (setup.json is in it)
 * @param {() => string|null} [o.refused] why this host may not run setup, or null (lib/approval/hostOwner.js)
 * @param {() => void} [o.onLocked]      called once the lock is held (tests)
 */
function autoUpgrade(o) {
  const { target, dataDir, pluginRoot, cli = 'ravenseat' } = o;
  const to = versionAt(pluginRoot);
  const recorded = () => U.readSetupRecord(fs, path.join(dataDir, 'setup.json'));
  const behind = (why = null) => U.setupBehindLine({ mode: 'plugin', installed: to, setupVersion: recorded(), why });
  const QL = require('./queueLock.js');
  const lock = path.join(dataDir, AUTO_LOCK);
  let me = null;
  try {
    if (!behind() || !require('./projectRoot.js').configHome(target).exists) return null;
    const no = o.refused?.();
    if (no) return behind({ reason: no });
    const got = QL.acquire(lock, { waitMs: 0 });
    if (!got.ok) return null; // another session is upgrading this project
    me = got.me;
    o.onLocked?.();
    const from = recorded();
    if (!behind()) return null; // it finished while this one was on its way
    const r = runUpgrade({ ...o, dry: false });
    if (r.stale) return behind({ reason: r.stale.reason, next: RESTART });
    if (behind()) return behind({ reason: r.lines.find((l) => /could not write/.test(l)) ?? r.lines.at(-1) });
    return autoLine(r, { from, to, dataRel: path.relative(target, dataDir).split(path.sep).join('/'), cli, skills: skillsChanged(pluginRoot, from) });
  } catch (e) {
    return behind({ reason: e?.message ?? String(e) });
  } finally {
    if (me) QL.release(lock, me);
  }
}

/**
 * `ravenseat setup --upgrade [--dry] [--target <dir>]`, from setup.mjs. Prints the lines and returns the exit code.
 */
function cli({ args, pluginRoot, steps, env = process.env, out = console.log, err = console.error }) {
  const flags = new Set(args.filter((x) => x.startsWith('--')));
  const other = [...flags].filter((f) => !['--upgrade', '--dry', '--target'].includes(f));
  if (other.length) {
    err(`setup: --upgrade does the settings, permissions and copies itself; run it without ${other.join(' ')}.`);
    return 2;
  }
  const i = args.indexOf('--target');
  if (i >= 0 && (!args[i + 1] || args[i + 1].startsWith('--'))) {
    err('setup: --target needs the project folder, e.g. --target ../my-project');
    return 2;
  }
  const PR = require('./projectRoot.js');
  if (i < 0 && PR.noProjectFolder()) {
    err('setup: this folder is not under git yet, so there is no project to upgrade.');
    return 2;
  }
  const target = i >= 0 ? path.resolve(args[i + 1]) : PR.roots().main;
  const r = runUpgrade({ target, dry: flags.has('--dry'), pluginRoot, steps, env });
  for (const l of r.lines) (r.exit === 2 ? err : out)(l);
  return r.exit;
}

/**
 * The two update steps for the copy that runs here (`facts` from lib/pluginInstall.js readFacts), numbered:
 *   1. the exact `claude plugin update <key> --scope <scope>` (a pin-local copy: the marketplace update, the refresh and
 *      its local update in one line; a copy read from inside the project: update that copy),
 *   2. restart Claude Code, then `ravenseat setup --upgrade`.
 * The copy install.mjs --user made (no Claude Code plugin): its installer again, then the same setup command.
 * @returns {string[]}
 */
function upgradeSteps(facts, { cli = 'ravenseat' } = {}) {
  const r = facts?.running ?? {};
  let how = null;
  try {
    how = require('./pluginInstall.js').updateHow(facts);
  } catch {
    how = null; // error-ignored: the plain install's step
  }
  if (how?.kind === 'user-folder') return [`1. git pull in your Ravenseat folder, then ${U.USER_INSTALL} there`, `2. run ${cli} setup --upgrade in this project`];
  let first;
  if (how?.kind === 'pin-local') first = `claude plugin marketplace update ${U.MARKETPLACE}, then ${how.refresh}, then ${how.update}`;
  else if (r.inProject && !r.marketplace && r.root) first = `update the copy in ${r.root} (it is read from inside the project)`;
  else {
    const key = r.key ?? `${U.PLUGIN}@${U.MARKETPLACE}`;
    const scope = r.scope ?? r.installed?.scope ?? 'user';
    first = `claude plugin update ${key} --scope ${scope}`;
  }
  return [`1. ${first}`, `2. ${RESTART}, then run ${cli} setup --upgrade`];
}

module.exports = {
  TRAMPOLINE,
  STATUS_SCRIPT,
  staleSession,
  pickInstallRoot,
  trampolineSource,
  stableStatusCommand,
  applyStableStatusLine,
  pruneLine,
  runUpgrade,
  AUTO_LOCK,
  autoUpgrade,
  cli,
  upgradeSteps,
};

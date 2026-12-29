// =============================================================
// lib/pluginInstall.js: which Ravenseat installs Claude Code knows of, which one runs here, and how to update it
// (IN-2). Read only and offline: it reads files in the Claude folder and the project's settings, and writes nothing
// (pulseVersionLines alone writes its own state file, the versions the pulse has named).
//
//   readFacts({ env, projectDir, codeRoot })  the facts (below); never throws
//   doctorRows(facts, { cli })                the doctor section "plugin": the running version, every install, two active
//                                             installs, the same name at user and project or local scope (IN-4), files
//                                             that could not be read
//   updateCommand(facts)                      how to update the copy that actually runs here (fix texts follow it)
//   updateHow(facts)                          the same as data for the board's update steps: pin-local, user-folder, scope
//                                             or null
//   installedCopy(here, mainTree)             the running install: { mode, version, pluginRoot }
//   scopeLines(facts)                         setup's PRECHECK line on the scope, and from user scope one INFO line
//   setupOf(config)                           { on: true } (fixed since SETTINGS-CUT-B)
//   versionDrift(facts)                       FX-3: the running copy older than the installed one (restart), or the
//                                             install older than the repo's plugin/.claude-plugin/plugin.json (update)
//   pulseLines(facts, { seen })               the pulse's lines for that drift, once per installed version (pure)
//   pulseVersionLines({ stateFile, ... })     the same read from disk, with the shown versions kept in stateFile; the
//                                             only function here that writes, and only that file; never throws
//
// What it reads, all under the Claude folder (lib/claudeFingerprint.js claudeDir: RAVENSEAT_CLAUDE_DIR for tests, then
// CLAUDE_CONFIG_DIR, then ~/.claude) unless named otherwise:
//   plugins/installed_plugins.json   version 2: plugins["<name>@<marketplace>"] = [{ scope, version, installPath, projectPath? }]
//   plugins/known_marketplaces.json  { "<marketplace>": { source, installLocation } }
//   <installLocation>/.claude-plugin/marketplace.json and the plugin's .claude-plugin/plugin.json in that clone; a
//   marketplace added by URL has no clone, so its version is the entry's `version` or the newest plugins/cache copy
//   enabledPlugins in settings.json (user), <project>/.claude/settings.json and <project>/.claude/settings.local.json
//
// Why: Claude Code can hold several Ravenseat installs at once (an old project install made in another folder, a
// pinned local copy under another marketplace name next to the global one), and nothing said which one runs, that an
// old one belongs elsewhere, or that two are on together (their ravenseat:* skills and agents then collide).
// Friction: none. It reads local files only, costs 0 tokens and stops nothing; a WARN never changes the exit code.
// Always on for that reason (fixed since SETTINGS-CUT-B; the doctor.installCheck switch is retired).
//
// Used by: cli/doctor.mjs (checkPluginInstall, and the fix texts of the canary and update rows).
// Tested in: lib/__tests__/pluginInstall.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { claudeDir } = require('./claudeFingerprint.js');
const { compare, MARKETPLACE, PLUGIN, USER_INSTALL } = require('./queueUpdate.js');

/** The scopes from the most specific to the least: a more specific install of the same name is the one used. */
const SCOPES = ['local', 'project', 'user'];

/** HN-7: the variables that name the running plugin folder, in the order they are read (host-neutral name first). */
const PLUGIN_ROOT_VARS = ['RAVENSEAT_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT'];

/** The setup: always on since SETTINGS-CUT-B (doctor.installCheck retired). */
function setupOf(_config) {
  return { on: true }; // SETTINGS-CUT-B: doctor.installCheck retired, always on
}

/**
 * A path made comparable: resolved, the real path when it exists (B7-UPGRADE-HOOKS, audit 1.2: Windows 8.3 short names
 * and junctions named one folder two ways), without a trailing separator, lower case on Windows.
 */
function norm(p) {
  if (!p || typeof p !== 'string') return null;
  let full = path.resolve(p);
  try {
    full = fs.realpathSync.native(full);
  } catch {
    // error-ignored: a path that does not exist (yet) is compared as written
  }
  const r = full.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

/** Is `child` the folder `parent` or inside it? */
function within(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  return !!c && !!p && (c === p || c.startsWith(p + path.sep));
}

/** One JSON file: { value } or { missing: true } or { error }. */
function readJson(file) {
  try {
    return { value: require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return e?.code === 'ENOENT' ? { missing: true } : { error: e?.code ?? 'does not parse' };
  }
}

/** The version in a plugin folder's .claude-plugin/plugin.json, or null. */
function versionAt(root) {
  const r = readJson(path.join(root, '.claude-plugin', 'plugin.json'));
  return typeof r.value?.version === 'string' ? r.value.version : null;
}

/**
 * The ravenseat entry in a marketplace's .claude-plugin/marketplace.json (installLocation may also name the file itself),
 * or null. Named apart from lib/findingRepeats.js entryOf, which builds a repeat entry (KS-S23, review KS-S10 L1).
 */
function marketplaceEntryOf(loc) {
  const file = /\.json$/i.test(loc) ? loc : path.join(loc, '.claude-plugin', 'marketplace.json');
  const mr = readJson(file);
  return Array.isArray(mr.value?.plugins) ? mr.value.plugins.find((x) => x?.name === PLUGIN) ?? null : null;
}

/**
 * SZ-5: the newest version in Claude Code's plugin cache for a marketplace (<dir>/plugins/cache/<marketplace>/ravenseat/
 * <version>), or null. Only a folder whose name is a version and whose plugin.json says the same version counts.
 */
function cachedVersion(dir, marketplace) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, 'plugins', 'cache', marketplace, PLUGIN));
  } catch {
    return null; // error-ignored: no cache folder is no cached version
  }
  let best = null;
  for (const n of names) {
    if (compare(n, n) !== 0 || versionAt(path.join(dir, 'plugins', 'cache', marketplace, PLUGIN, n)) !== n) continue;
    if (!best || compare(n, best) === 1) best = n;
  }
  return best;
}

/**
 * The running install: { mode: 'plugin'|'vendored', version, pluginRoot } (version null when it cannot be read).
 * @param {string} here the scripts/orchestrator/ folder the caller runs from
 */
function installedCopy(here, mainTree) {
  try {
    const src = require('./setupSources.js').setupSources(here, mainTree, (f) => fs.existsSync(f));
    const { value } = readJson(src.manifest ?? path.join(here, 'ravenseat-version.json'));
    return { mode: src.mode, version: value?.version ?? null, pluginRoot: src.pluginRoot };
  } catch {
    return { mode: 'plugin', version: null }; // error-ignored: an unknown version is never compared
  }
}

/**
 * The facts, read from disk. `codeRoot` is the plugin folder this code runs from (or, vendored, the scripts folder);
 * RAVENSEAT_PLUGIN_ROOT, then CLAUDE_PLUGIN_ROOT wins over it, since that is where the host read the plugin from.
 * @returns {{ dir, projectDir, running, installs, offered, unread }}
 */
function readFacts({ env = process.env, projectDir, codeRoot } = {}) {
  const dir = claudeDir(env);
  const unread = [];
  const note = (file, r) => {
    if (r.missing) unread.push({ file, why: 'missing' });
    else if (r.error) unread.push({ file, why: r.error === 'does not parse' ? 'does not parse' : `unreadable (${r.error})` });
  };

  // enabledPlugins: user, then project, then local; the last file that names a key decides.
  const enabled = {};
  // #80: the scope whose settings file turned each key on (Claude Code's --scope local writes .claude/settings.local.json).
  const enabledScope = {};
  const settingsFiles = [
    path.join(dir, 'settings.json'),
    ...(projectDir ? [path.join(projectDir, '.claude', 'settings.json'), path.join(projectDir, '.claude', 'settings.local.json')] : []),
  ];
  for (const file of settingsFiles) {
    const r = readJson(file);
    if (r.error) note(file, r); // a missing settings file is normal: no row
    const map = r.value?.enabledPlugins;
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      Object.assign(enabled, map);
      const scope = file === settingsFiles[0] ? 'user' : file.endsWith('settings.local.json') ? 'local' : 'project';
      for (const [k, v] of Object.entries(map)) if (v === true) enabledScope[k] = scope;
    }
  }

  const installedFile = path.join(dir, 'plugins', 'installed_plugins.json');
  const ir = readJson(installedFile);
  note(installedFile, ir);
  const installs = [];
  for (const [key, list] of Object.entries(ir.value?.plugins ?? {})) {
    const [name, marketplace] = key.split('@');
    if (name !== PLUGIN || !Array.isArray(list)) continue;
    for (const x of list)
      if (x && typeof x === 'object')
        installs.push({
          key,
          marketplace: marketplace ?? null,
          scope: SCOPES.includes(x.scope) ? x.scope : String(x.scope ?? 'user'),
          version: typeof x.version === 'string' ? x.version : null,
          installPath: typeof x.installPath === 'string' ? x.installPath : null,
          projectPath: typeof x.projectPath === 'string' ? x.projectPath : null,
        });
  }

  // Where each install stands for this folder. A user install counts everywhere; a project or local one only in its
  // own folder. Of two of the same name here, the more specific scope is the one used.
  const appliesHere = (i) => i.scope === 'user' || (!!projectDir && !!i.projectPath && norm(i.projectPath) === norm(projectDir));
  for (const i of installs) {
    if (!appliesHere(i)) i.mark = 'other project';
    else if (enabled[i.key] !== true) i.mark = 'turned off here';
    else {
      // Only known scopes rank (B7-UPGRADE-HOOKS): an unknown one (managed) has index -1, which counted as the most specific.
      const better = installs.find((o) => o !== i && o.key === i.key && appliesHere(o) && SCOPES.includes(o.scope) && SCOPES.includes(i.scope) && SCOPES.indexOf(o.scope) < SCOPES.indexOf(i.scope));
      i.mark = better ? 'turned off here' : 'active here';
      if (better) i.shadowedBy = better.scope;
    }
  }

  const knownFile = path.join(dir, 'plugins', 'known_marketplaces.json');
  const kr = readJson(knownFile);
  note(knownFile, kr);
  /** The plugin folder in a marketplace clone (its marketplace.json names the source: a relative path, or a git-subdir
   *  object whose `path` is the folder in the same repo; ./plugin when it names neither). */
  const pluginDirOf = (loc) => {
    const src = marketplaceEntryOf(loc)?.source;
    const sub = src?.source === 'git-subdir' && typeof src.path === 'string' ? src.path : null;
    return path.resolve(loc, typeof src === 'string' ? src : sub ?? 'plugin');
  };

  // The copy that runs: RAVENSEAT_PLUGIN_ROOT (host-neutral, HN-7), then CLAUDE_PLUGIN_ROOT, then the folder this code
  // runs from. An empty or blank value falls back to the next one.
  const rootVar = PLUGIN_ROOT_VARS.find((k) => typeof env[k] === 'string' && env[k].trim() !== '') ?? null;
  const root = (rootVar && env[rootVar]) || codeRoot || null;
  // B7-UPGRADE-HOOKS (audit 1.2): user, project and local installs of one version share one cache folder, so the first
  // entry with this path was often the user install or another project's. Of those, the one active here wins, then
  // one that is not another project's, then the first.
  const samePath = root ? installs.filter((i) => i.installPath && norm(i.installPath) === norm(root)) : [];
  let match = samePath.find((i) => i.mark === 'active here') ?? samePath.find((i) => i.mark !== 'other project') ?? samePath[0] ?? null;
  // A copy in the plugin cache without an entry still names its marketplace: <dir>/plugins/cache/<marketplace>/<name>/<version>.
  const cache = path.join(dir, 'plugins', 'cache');
  let marketplace = match?.marketplace ?? null;
  if (!marketplace && root && within(root, cache)) marketplace = path.relative(cache, root).split(/[\\/]/)[0] || null;
  // FEEDBACK #80: a local copy (<project>/.ravenseat/plugin) behind a directory marketplace. `ravenseat setup` from a
  // shell runs that folder, while installed_plugins.json names the cache copy Claude Code made of it (or has no entry),
  // so the install path never matched and setup said "not from an install Claude Code lists". When the folder is the
  // plugin folder of a directory marketplace whose key is installed or turned on here, that install is the one; its
  // scope comes from the entry, or else from the settings file that turned the key on.
  let dirScope = null;
  if (!marketplace && root)
    for (const [name, e] of Object.entries(kr.value ?? {})) {
      if (e?.source?.source !== 'directory' || typeof e.installLocation !== 'string' || norm(pluginDirOf(e.installLocation)) !== norm(root)) continue;
      const key = `${PLUGIN}@${name}`;
      if (!installs.some((i) => i.key === key) && enabled[key] !== true) continue;
      marketplace = name;
      match = installs.find((i) => i.key === key && i.mark === 'active here') ?? installs.find((i) => i.key === key && i.mark !== 'other project') ?? null;
      dirScope = match ? null : enabledScope[key] ?? null;
      break;
    }
  const running = {
    root,
    rootVar,
    version: root ? versionAt(root) : null,
    key: match?.key ?? (marketplace ? `${PLUGIN}@${marketplace}` : null),
    marketplace,
    scope: match?.scope ?? dirScope,
    inProject: !!root && !marketplace && !!projectDir && within(root, projectDir),
  };

  // What the running copy's marketplace clone offers (the global one when the copy names none).
  let offered = null;
  const mk = marketplace ?? MARKETPLACE;
  const entry = kr.value?.[mk];
  if (entry && typeof entry.installLocation === 'string') {
    const loc = entry.installLocation;
    const manifest = path.join(pluginDirOf(loc), '.claude-plugin', 'plugin.json');
    const pr = readJson(manifest);
    // SZ-5: a marketplace added by URL (source "url") has the marketplace file and no clone with the plugin folder, so
    // its version is the plugin entry's `version` in marketplace.json, or else the newest copy in the plugin cache. Its
    // missing plugin.json is then not an unreadable file.
    const byUrl = pr.missing && entry.source?.source === 'url';
    if (!byUrl) note(manifest, pr);
    const entryVersion = marketplaceEntryOf(loc)?.version;
    offered = {
      marketplace: mk,
      version: typeof pr.value?.version === 'string' ? pr.value.version
        : byUrl ? (typeof entryVersion === 'string' ? entryVersion : cachedVersion(dir, mk))
        : null,
      directory: entry.source?.source === 'directory' ? loc : null,
    };
  }
  // A copy `ravenseat pin-local` made (IN-4): pin-local.json next to the plugin folder, read straight from the project
  // (CLAUDE_PLUGIN_ROOT is <dir>/plugin) or through its directory marketplace (<dir> itself).
  const pinDirs = [root ? path.dirname(root) : null, offered?.directory ?? null].filter(Boolean);
  const pinDir = pinDirs.find((d) => !!projectDir && within(d, projectDir) && fs.existsSync(path.join(d, 'pin-local.json')));
  running.pinLocal = pinDir ? path.relative(projectDir, pinDir).split(path.sep).join('/') : null;
  // The pinned copy's own marketplace (pin-local.json names it; else the one it runs through): Claude Code's cached
  // copy of it is updated with `claude plugin update ravenseat@<it> --scope local` after a refresh.
  if (pinDir) {
    const named = readJson(path.join(pinDir, 'pin-local.json')).value?.marketplace;
    running.pinMarketplace = typeof named === 'string' && named ? named : marketplace && marketplace !== MARKETPLACE ? marketplace : null;
  }
  // The copy `node scripts/install.mjs --user` made (Codex or Antigravity alone): its install.json lies beside the plugin
  // folder. Claude Code knows nothing of it, so no claude command updates it.
  running.userFolder = !!root && !marketplace && !pinDir && readJson(path.join(path.dirname(root), 'install.json')).value?.name === PLUGIN;
  // The plugin folder in the user's ravenseat marketplace clone: the newer copy a pinned one is refreshed from.
  const global = kr.value?.[MARKETPLACE];
  // SZ-5: only a folder that exists; a URL-added marketplace has none, and updateHow then names the placeholder.
  const globalDir = global && typeof global.installLocation === 'string' ? pluginDirOf(global.installLocation) : null;
  const globalPlugin = globalDir && fs.existsSync(globalDir) ? globalDir : null;
  // FX-3 (FR-43): the version Claude Code has installed for the key that runs here. A session keeps the plugin folder
  // it started with (CLAUDE_PLUGIN_ROOT and the bin folder on PATH name the old cache folder), so after an update the
  // running copy can be older than the install until Claude Code restarts.
  const own = running.key ? installs.filter((i) => i.key === running.key && i.mark !== 'other project' && i.version) : [];
  const inst = own.find((i) => i.mark === 'active here') ?? own.find((i) => i.scope === running.scope) ?? own[0] ?? null;
  running.installed = inst ? { version: inst.version, scope: inst.scope, installPath: inst.installPath } : null;
  // FR-48: in the Ravenseat repo itself, the plugin manifest on the base branch (only when it names this plugin).
  let repo = null;
  if (projectDir) {
    const file = path.join(projectDir, 'plugin', '.claude-plugin', 'plugin.json');
    const rr = readJson(file);
    if (rr.value?.name === PLUGIN && typeof rr.value.version === 'string') repo = { version: rr.value.version, file };
  }
  return { dir, projectDir, running, installs, offered, unread, globalPlugin, repo };
}

/** The restart text (FX-3): a new session is not needed, claude --continue keeps this one. */
const RESTART = 'restart Claude Code (claude --continue keeps the session)';

/**
 * FX-3: what is older than it should be, as data (an empty list when nothing is):
 *   { kind: 'restart', running, installed }   the running copy is older than the install Claude Code lists for its key
 *   { kind: 'repo', installed, repo }          the install (or the running copy without one) is older than the repo's
 *                                              plugin/.claude-plugin/plugin.json: the fixes on the base branch do not run
 * Equal versions, an unknown version or one that does not parse give nothing.
 */
function versionDrift(f) {
  const r = f?.running;
  const out = [];
  if (!r?.root || !r.version) return out;
  const installed = r.installed?.version ?? null;
  if (installed && compare(r.version, installed) === -1) out.push({ kind: 'restart', running: r.version, installed });
  const have = installed && compare(r.version, installed) === -1 ? installed : r.version;
  if (f.repo?.version && compare(have, f.repo.version) === -1) out.push({ kind: 'repo', installed: have, repo: f.repo.version });
  return out;
}

/** One drift as { key, text, fix }: key says which installed version a pulse line was shown for. */
function driftText(d, f) {
  if (d.kind === 'restart')
    return { key: `installed:${d.installed}`, text: `running ravenseat ${d.running}, installed ${d.installed}: ${RESTART}`, fix: RESTART };
  return {
    key: `repo:${d.repo}`,
    text: `the repo's plugin/.claude-plugin/plugin.json is ${d.repo}, the installed ravenseat ${d.installed}: the fixes on the base branch do not run yet`,
    fix: `${updateCommand(f)}, then ${RESTART}; a broken queue is repaired on one branch, not through itself (see "Repair mode" in docs/orchestration.md)`,
  };
}

/**
 * The pulse's lines (FX-3), once per installed version: `seen` holds the keys already shown, the answer the keys to keep.
 * Friction: one line per new version, 0 tokens otherwise; it stops nothing. Under doctor.installCheck with the section.
 * @returns {{ lines: string[], seen: string[] }}
 */
function pulseLines(f, { seen = [] } = {}) {
  const shown = new Set(seen);
  const lines = [];
  for (const d of versionDrift(f)) {
    const t = driftText(d, f);
    if (shown.has(t.key)) continue;
    shown.add(t.key);
    lines.push(d.kind === 'restart' ? `RAVENSEAT VERSION: ${t.text}.` : `RAVENSEAT VERSION: ${t.text}. Next: ${t.fix}.`);
  }
  return { lines, seen: [...shown] };
}

/**
 * pulseLines read from disk: the facts for this project and the keys shown before (stateFile, JSON { shown: [] }),
 * written back only when a line is new. codeRoot defaults to the plugin folder this file lies in. Never throws.
 */
function pulseVersionLines({ env = process.env, projectDir, codeRoot = path.resolve(__dirname, '..', '..', '..'), stateFile, config = {} } = {}) {
  try {
    if (!setupOf(config).on) return [];
    const f = readFacts({ env, projectDir, codeRoot });
    const before = stateFile ? readJson(stateFile).value?.shown : null;
    const seen = Array.isArray(before) ? before.filter((x) => typeof x === 'string') : [];
    const r = pulseLines(f, { seen });
    if (r.lines.length && stateFile) {
      // Atomic (U2, audit P0-5.5): a torn file read as "nothing shown" and named the drift again.
      require('./store/fileBackend.js').writeText(stateFile, JSON.stringify({ shown: r.seen }, null, 2) + '\n');
    }
    return r.lines;
  } catch {
    return []; // error-ignored: a hint only, the pulse goes on without it
  }
}

/**
 * How to update the copy that runs here. A pinned copy (another marketplace, or a copy inside the project) is never
 * told to update ravenseat@ravenseat: that updates the global install, which may be off here (finding #18).
 */
function updateCommand(f) {
  const r = f?.running;
  // IN-4 item 4: a pin-local copy is refreshed from the newer Ravenseat; a project or local install updates at its own
  // scope (without --scope, Claude Code's update guesses the scope); a user install keeps the plain command.
  const how = updateHow(f);
  if (how?.kind === 'pin-local')
    return `claude plugin marketplace update ${MARKETPLACE} (or git pull in your Ravenseat clone), then ${how.refresh}, then ${how.update}, then /reload-plugins ` +
      `(this folder runs the pinned copy in ${r.pinLocal}; claude plugin update ${PLUGIN}@${MARKETPLACE} updates the global install instead)`;
  if (how?.kind === 'user-folder') return `git pull in your Ravenseat folder, then ${USER_INSTALL} there`;
  if (how?.kind === 'scope') return `claude plugin update ${how.key} --scope ${how.scope}, then /reload-plugins`;
  if (r?.marketplace && r.marketplace !== MARKETPLACE) {
    const dirNote = f.offered?.marketplace === r.marketplace && f.offered.directory ? `update the copy in ${f.offered.directory}, then ` : '';
    return `${dirNote}claude plugin update ${PLUGIN}@${r.marketplace}, then /reload-plugins (this folder runs the pinned copy ${r.key}; ` +
      `claude plugin update ${PLUGIN}@${MARKETPLACE} updates the global install instead)`;
  }
  if (r?.inProject)
    return `update the copy in ${r.root}, which is read from inside the project (claude plugin update ${PLUGIN}@${MARKETPLACE} updates the global install instead)`;
  return `claude plugin update ${PLUGIN}@${MARKETPLACE}, then /reload-plugins`;
}

/**
 * The update command for the fix texts of other rows (canary, update) when the copy that runs here is pinned, or null:
 * the global install keeps those rows' own wording.
 */
// IN-4: also for a project or local install, whose command carries its scope; only a user install keeps the plain text.
function pinnedUpdate(f) {
  const r = f?.running;
  return (r?.marketplace && r.marketplace !== MARKETPLACE) || r?.inProject || r?.pinLocal || updateHow(f) ? updateCommand(f) : null;
}

/**
 * Where the plugin was read from, for the board's update steps (lib/queueUpdate.js steps), or null for a user install
 * and anything unknown (the steps keep today's text):
 *   { kind: 'pin-local', refresh, update }   a copy `ravenseat pin-local` made; refresh is the command run from the
 *                                    newer copy, update the `claude plugin update ... --scope local` that follows it
 *   { kind: 'user-folder' }          the copy `node scripts/install.mjs --user` made, on a machine without the plugin
 *   { kind: 'scope', key, scope }    a project or local install of the ravenseat marketplace
 * Friction: none, text only. No setting: it follows the install, as the doctor rows do.
 */
function updateHow(f) {
  const r = f?.running;
  if (!r) return null;
  if (r.pinLocal) {
    const script = f.globalPlugin
      ? path.join(f.globalPlugin, 'scripts', 'orchestrator', 'ravenseat.mjs')
      : '<your Ravenseat clone>/plugin/scripts/orchestrator/ravenseat.mjs';
    // B7-UPGRADE-HOOKS (audit 1.3): the refresh changes the folder, not Claude Code's cached copy of it, so the local
    // install is updated before /reload-plugins.
    return {
      kind: 'pin-local',
      refresh: `node "${script}" pin-local --refresh${r.pinLocal === '.ravenseat' ? '' : ` --dir ${r.pinLocal}`}`,
      update: `claude plugin update ${PLUGIN}@${r.pinMarketplace ?? '<pinned marketplace>'} --scope local`,
    };
  }
  if (r.userFolder) return { kind: 'user-folder' };
  // Only the ravenseat marketplace: a copy pinned under another name keeps updateCommand's own text (its folder first).
  if ((r.scope === 'project' || r.scope === 'local') && r.marketplace === MARKETPLACE) return { kind: 'scope', key: r.key, scope: r.scope };
  return null;
}

/**
 * Setup's lines on where Ravenseat runs from (IN-4 item 1): one PRECHECK line that names the scope, and, from user scope,
 * one INFO line that project scope is the recommended default (owner decision 2026-12-02: each project keeps its own
 * version, and a project without a queue loads nothing) with the guide's section.
 * Friction: none. Two lines of setup output: they cost 0 tokens, stop nothing and change nothing, so they are on, and
 * there is no settings row (setup output, like the git prechecks).
 * @returns {string[]}
 */
function scopeLines(f) {
  const r = f?.running;
  if (!r?.root) return [];
  if (r.pinLocal) return [`PRECHECK: Ravenseat runs from the pinned copy in ${r.pinLocal} (ravenseat pin-local), only in this project.`];
  if (!r.scope) return [`PRECHECK: Ravenseat runs from ${r.root}, not from an install Claude Code lists (for example --plugin-dir).`];
  const line = `PRECHECK: Ravenseat runs from the ${r.scope}-scope install (${r.key})${r.scope === 'user' ? ', so it loads in every project' : ''}.`;
  if (r.scope !== 'user') return [line];
  return [
    line,
    'INFO: project scope is recommended: each project keeps its own version and a project without a queue loads nothing. ' +
      'See "Which scope?" in the plugin\'s docs/guide.md for the commands. This stops nothing; setup goes on.',
  ];
}

/** The settings line that turns one install off for this folder only. */
const offLine = (key) => `"enabledPlugins": { "${key}": false } in .claude/settings.local.json`;

/** One install as text: name, version, scope, folder and where it lives. */
const installText = (i) =>
  `${i.key} ${i.version ?? '(no version)'} (scope ${i.scope}${i.projectPath ? `, ${i.projectPath}` : ''}) at ${i.installPath ?? '(no path)'}`;

/** The doctor rows (name "plugin"). Never FAIL. */
function doctorRows(f, { cli = 'ravenseat' } = {}) {
  const row = (status, message, fix = null) => ({ status, name: 'plugin', message, fix });
  const out = [];
  const r = f.running;
  if (r.root) {
    const what = r.key ? `${r.key}${r.scope ? `, scope ${r.scope}` : ''}` : r.inProject ? 'a copy inside the project' : 'not from an install Claude Code lists';
    const text = `running ravenseat ${r.version ?? '(version unknown)'} from ${r.root} (${what})`;
    // FX-3: an install that already has the offered version needs a restart, not an update (the WARN below says so).
    const installedHasIt = !!r.installed?.version && !!f.offered?.version && [0, 1].includes(compare(r.installed.version, f.offered.version));
    const older = r.version && f.offered?.version && !installedHasIt ? compare(r.version, f.offered.version) === -1 : false;
    if (older)
      out.push(row('WARN', `${text}; the ${f.offered.marketplace} marketplace clone offers ${f.offered.version}`,
        `${updateCommand(f)}; then ${cli} setup --settings`));
    else out.push(row('OK', text));
    // FX-3: the running copy older than the install (WARN: restart), the install older than the repo (INFO: update).
    for (const d of versionDrift(f)) {
      const t = driftText(d, f);
      out.push(row(d.kind === 'restart' ? 'WARN' : 'INFO', t.text, t.fix));
    }
  }
  for (const i of f.installs) {
    // A same-name install at a more specific scope: which of the two Claude Code loads is not claimed here (IN-4); the
    // WARN on two scopes below says how to find out and how to keep one.
    const mark = i.shadowedBy ? `also installed at scope ${i.shadowedBy} for this folder (see the WARN on two scopes)` : i.mark;
    // Every row that is not OK has a fix (the doctor contract); here it says that nothing needs doing in this folder.
    const fix =
      i.mark === 'other project'
        ? `nothing to do here; if that folder no longer uses it, run claude plugin uninstall ${i.key} there`
        : i.shadowedBy
          ? 'see the WARN on two scopes'
          : 'nothing to do: Claude Code does not load it in this folder';
    out.push(i.mark === 'active here' ? row('OK', `${installText(i)}: ${mark}`) : row('INFO', `${installText(i)}: ${mark}`, fix));
  }
  // IN-4 item 2: the uninstall line for a user install that is on here next to a project or local one. Moving to
  // project scope means taking the user install away (or turning it off here, the enabledPlugins line).
  const userOn = f.installs.filter((i) => i.scope === 'user' && (i.mark === 'active here' || i.shadowedBy));
  const ownOn = f.installs.filter((i) => (i.scope === 'project' || i.scope === 'local') && i.mark === 'active here');
  const active = [...new Set(f.installs.filter((i) => i.mark === 'active here').map((i) => i.key))];
  if (active.length > 1) {
    const off = r.key && active.includes(r.key) ? active.filter((k) => k !== r.key) : active;
    const userKeys = ownOn.length ? [...new Set(userOn.filter((i) => off.includes(i.key)).map((i) => i.key))] : [];
    const uninstall = userKeys.map((k) => `, or remove the user install: claude plugin uninstall ${k} --scope user (every folder loses it)`).join('');
    out.push(
      row('WARN', `${active.length} Ravenseat installs are on for this folder (${active.join(', ')}): their ravenseat:* skills and agents collide`,
        `turn one off for this folder: ${off.map(offLine).join(', or ')}, then /reload-plugins (${cli} doctor never writes it)${uninstall}`),
    );
  }
  // The same name at user scope and at project or local scope for this folder (IN-4 item 2). One enabledPlugins key
  // covers both, so only an uninstall keeps one. Which one this session runs is known only when the running root
  // (RAVENSEAT_PLUGIN_ROOT, CLAUDE_PLUGIN_ROOT or the code's own folder) names one install path; otherwise /plugin shows it (the precedence rule of Claude Code is not verified here).
  // Friction: none, a WARN that stops nothing and costs 0 tokens, under doctor.installCheck like the rest of the section.
  for (const own of ownOn) {
    const u = userOn.find((i) => i.key === own.key);
    if (!u) continue;
    const here = [u, own];
    const byRoot = r.root ? here.filter((i) => i.installPath && norm(i.installPath) === norm(r.root)) : [];
    const from = r.rootVar ?? 'the folder this code runs from';
    const which = byRoot.length === 1 ? `this session runs the ${byRoot[0].scope} one (${from})` : 'check which one is loaded with /plugin';
    out.push(
      row('WARN',
        `${own.key} is installed at scope user and at scope ${own.scope} for this folder (${u.version ?? '(no version)'} at ${u.installPath ?? '(no path)'}, ` +
          `${own.version ?? '(no version)'} at ${own.installPath ?? '(no path)'}): ${which}`,
        `keep one: claude plugin uninstall ${own.key} --scope user (every folder loses it), or claude plugin uninstall ${own.key} --scope ${own.scope} ` +
          `in this folder; an enabledPlugins line cannot turn off only one of them (they share the name), then /reload-plugins`),
    );
  }
  if (f.unread.length)
    out.push(row('INFO', `could not read ${f.unread.map((u) => `${u.file} (${u.why})`).join(', ')}: the rows that need it are left out`,
      'Claude Code writes these files when a plugin is installed; nothing to do when Ravenseat runs from a copy'));
  return out;
}

module.exports = { SCOPES, setupOf, installedCopy, readFacts, updateCommand, pinnedUpdate, updateHow, scopeLines, doctorRows, versionDrift, pulseLines, pulseVersionLines };

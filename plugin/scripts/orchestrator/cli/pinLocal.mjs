// =============================================================
// cli/pinLocal.mjs: `ravenseat pin-local [--dir .ravenseat] [--refresh] [--yes]` (IN-4 item 3), a pinned copy of the
// plugin kept inside one project, at the version that runs this command.
//
// Why (owner's test install, findings #5, #6, #28): a project that wants its own Ravenseat version had no supported
// recipe. The one that worked was found by hand: a copy of plugin/ in .ravenseat/plugin/, a marketplace.json with a
// name of its own (the name `ravenseat` is taken by the user's marketplace), a local-scope install, and the global copy
// turned off in that folder. A plain copy also brought Ravenseat's own tests into the project, where the project's
// vitest, eslint and tsc picked them up (vitest hung on about a thousand test files).
//
// What it does, in the project's main tree:
//   1. copies the plugin this command runs from to <dir>/plugin/, WITHOUT __tests__/, __snapshots__/, fixtures/ and
//      *.test.* / *.spec.* files, and WITH scripts/orchestrator/package.json (the commonjs marker: without it the
//      CommonJS libraries break in a project whose package.json says "type": "module", and the hooks stop every write);
//   2. writes <dir>/.claude-plugin/marketplace.json named `ravenseat-<folder>` (the project folder's name, cleaned),
//      never `ravenseat`, and <dir>/pin-local.json (the version and when; doctor and the update banner read it, so a
//      pinned copy is told to refresh with this command, not to update the global install);
//   3. adds `/<dir>/plugin/`, `/<dir>/.claude-plugin/` and `/<dir>/pin-local.json` to .git/info/exclude only with
//      --yes (only this clone); without it, prints the lines and names .gitignore as the alternative (everyone who
//      clones). Never `/<dir>/` as a whole (IN-5 item 2): that hid a tracked `<dir>/guards.json`. An old `/<dir>/` line
//      from an earlier run is named with the narrow lines on every run, never rewritten;
//   4. prints the Claude Code commands to run (Ravenseat never runs Claude Code's own CLI for the user):
//      `claude plugin marketplace add ./<dir> --scope local`, `claude plugin install ravenseat@ravenseat-<folder>
//      --scope local`, and the enabledPlugins line that turns a global copy off in this folder.
// --refresh: replaces <dir>/plugin/ as a whole with the running version. The local edits rule is simple: edits made
//   inside <dir>/plugin/ are lost on a refresh; keep your own changes outside that folder. Without --refresh an
//   existing copy is never touched (exit 1). A pinned copy cannot refresh itself: run the command from the newer
//   Ravenseat (a clone of the repo or the marketplace clone, `node <that>/plugin/scripts/orchestrator/ravenseat.mjs`).
//
// Friction: none at run time; it is a manual command, so no settings row (plugin/docs/queue.md says so). It writes
// only under <dir> and, with --yes, up to three lines in .git/info/exclude.
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/pinLocal.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { a, HERE, MAIN_TREE, require } from './context.mjs';

/** The plugin folder this command runs from: two folders above scripts/orchestrator/. */
const PLUGIN_ROOT = path.resolve(HERE, '..', '..');

/** Folders and files that only Ravenseat's own tests use. */
const TEST_FOLDERS = new Set(['__tests__', '__snapshots__', 'fixtures']);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** The marketplace name: `ravenseat-<folder>`, lower case, letters, digits and dashes only. */
export function marketplaceName(folder) {
  const clean = String(folder ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `ravenseat-${clean || 'project'}`;
}

/** After pin-local --refresh: the command that updates Claude Code's cached copy of the pinned plugin (audit 1.3). */
export function refreshUpdateCommand(marketplace) {
  return `claude plugin update ravenseat@${marketplace} --scope local`;
}

/** Is `child` the folder `parent` or inside it? (case is ignored on Windows) */
function within(child, parent) {
  const n = (p) => {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  const c = n(child);
  const p = n(parent);
  return c === p || c.startsWith(p + path.sep);
}

/** Copies a folder, leaving out the test-only folders and files. Returns the number of files copied. */
function copyPlugin(from, to) {
  let n = 0;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) {
      if (TEST_FOLDERS.has(e.name) || e.name === 'node_modules') continue;
      n += copyPlugin(src, dst);
    } else if (e.isFile() && !TEST_FILE.test(e.name)) {
      fs.copyFileSync(src, dst);
      n++;
    }
  }
  return n;
}

/** The version in a plugin folder's manifest, or null. */
function versionAt(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

/** .git/info/exclude of this clone (also from a linked worktree), or null outside git. */
function excludeFile(root) {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  return path.resolve(root, r.stdout.trim());
}

/** Does git already ignore this repo-relative file? (any rule: .gitignore, info/exclude or the global file) */
function ignored(root, file) {
  return spawnSync('git', ['-C', root, 'check-ignore', '-q', '--no-index', file], { windowsHide: true }).status === 0;
}

/**
 * The exclude lines for a pinned copy in `rel`, each with a file it must ignore (IN-5 item 2, IN-3 owner question 3):
 * the copy, its marketplace and its record. Never the whole `/<rel>/`: that also hid a tracked `<rel>/guards.json`
 * (the guard registry, inspection.registryFile), and with IN-5's one root folder the config and the rules live there.
 */
const excludeLines = (rel) => [
  [`/${rel}/plugin/`, `${rel}/plugin/.claude-plugin/plugin.json`],
  [`/${rel}/.claude-plugin/`, `${rel}/.claude-plugin/marketplace.json`],
  [`/${rel}/pin-local.json`, `${rel}/pin-local.json`],
];

const fail = (message) => {
  console.error(`pin-local: ${message}`);
  process.exit(1);
};

/** `ravenseat pin-local [--dir <dir>] [--refresh] [--yes]` */
export function cmdPinLocal() {
  const known = ['--dir', '--refresh', '--yes'];
  const unknown = a.slice(1).filter((x) => x.startsWith('--') && !known.includes(x));
  if (unknown.length) fail(`unknown option ${unknown.join(' ')}. Use: ravenseat pin-local [--dir .ravenseat] [--refresh] [--yes]`);
  const d = a.indexOf('--dir');
  const raw = d >= 0 ? a[d + 1] : '.ravenseat';
  const rel = require('./lib/privatePaths.js').projectPath(raw);
  if (!rel || raw.startsWith('--')) fail(`--dir needs a folder inside the project, for example --dir .ravenseat (got ${raw ?? 'nothing'})`);
  const refresh = a.includes('--refresh');
  const yes = a.includes('--yes');

  const version = versionAt(PLUGIN_ROOT);
  if (!version) fail(`${PLUGIN_ROOT} is not a plugin folder (no .claude-plugin/plugin.json); run pin-local from a plugin install or a clone of the repo`);
  const dir = path.join(MAIN_TREE, rel);
  const dest = path.join(dir, 'plugin');
  if (within(PLUGIN_ROOT, dest))
    fail(`this command runs from the pinned copy itself (${PLUGIN_ROOT}). To refresh it, run pin-local --refresh from the newer Ravenseat: ` +
      `node <your Ravenseat clone>/plugin/scripts/orchestrator/ravenseat.mjs pin-local --refresh`);
  if (within(dest, PLUGIN_ROOT)) fail(`${rel} is inside the plugin folder this command runs from; pick another --dir`);
  if (fs.existsSync(dest)) {
    if (!refresh)
      fail(`${rel}/plugin already holds ravenseat ${versionAt(dest) ?? '(version unknown)'}. --refresh replaces it with the running version ${version} ` +
        `(edits inside ${rel}/plugin are lost; keep your own changes outside it).`);
    // Only a plugin copy is replaced: never a folder that does not look like one.
    if (!fs.existsSync(path.join(dest, '.claude-plugin', 'plugin.json'))) fail(`${rel}/plugin is not a plugin copy (no .claude-plugin/plugin.json); move it away first`);
    fs.rmSync(dest, { recursive: true, force: true });
  }

  const files = copyPlugin(PLUGIN_ROOT, dest);
  const name = marketplaceName(path.basename(MAIN_TREE));
  const description = 'Ravenseat pinned for this project (ravenseat pin-local)';
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name, owner: { name: 'local copy' }, description, plugins: [{ name: 'ravenseat', source: './plugin', description }] }, null, 2) + '\n',
  );
  fs.writeFileSync(path.join(dir, 'pin-local.json'), JSON.stringify({ version, pinnedAt: new Date().toISOString(), marketplace: name }, null, 2) + '\n');

  console.log(`${refresh ? 'Replaced' : 'Pinned'} ravenseat ${version} in ${rel}/plugin (${files} files, without Ravenseat's own tests and fixtures).`);
  console.log(`Marketplace: ${rel}/.claude-plugin/marketplace.json, named ${name} (not ravenseat, which your own marketplace uses).`);

  // .git/info/exclude: only with --yes (only this clone). .gitignore is the alternative for everyone who clones.
  const exclude = excludeFile(MAIN_TREE);
  const text = exclude && fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  const narrow = excludeLines(rel);
  // An older pin-local wrote the whole folder. It is named, never rewritten: the exclude file is the user's.
  const wide = `/${rel}/`;
  if (text.split(/\r?\n/).some((l) => l.trim() === wide))
    console.log(`NOTE: ${wide} in .git/info/exclude also hides files in ${rel}/ that belong in git (the guard registry ${rel}/guards.json). ` +
      `Replace that line with ${narrow.map(([l]) => l).join(' ')} yourself; pin-local does not change it.`);
  const missing = narrow.filter(([, file]) => !ignored(MAIN_TREE, file)).map(([l]) => l);
  if (!missing.length) console.log(`git already ignores the pinned copy in ${rel}/.`);
  else if (yes && exclude) {
    const add = missing.filter((line) => !text.split(/\r?\n/).some((l) => l.trim() === line));
    if (add.length) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.writeFileSync(exclude, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
    }
    console.log(`Added ${missing.join(' ')} to .git/info/exclude (only this clone ignores them).`);
  } else
    console.log(`Not ignored yet: add the lines ${missing.join(' ')} to .git/info/exclude (only this clone), or to .gitignore (everyone who clones), ` +
      'or run again with --yes to add them to .git/info/exclude.');

  console.log('');
  // B7-UPGRADE-HOOKS (audit 1.3): a refresh changes the folder, not Claude Code's cached copy of it, so the local
  // install is updated before /reload-plugins.
  if (refresh) {
    console.log('Then run this in a terminal in this project (Ravenseat does not run it for you):');
    console.log(`  ${refreshUpdateCommand(name)}`);
    console.log('Then, in Claude Code, run /reload-plugins (or start a new session).');
  } else console.log('Then run these in a terminal in this project (Ravenseat does not run them for you):');
  if (!refresh) {
    console.log(`  claude plugin marketplace add ./${rel} --scope local`);
    console.log(`  claude plugin install ravenseat@${name} --scope local`);
    console.log('With a global copy installed too, turn it off in this folder only (both are named ravenseat, so their skills and agents collide):');
    console.log('  "enabledPlugins": { "ravenseat@ravenseat": false } in .claude/settings.local.json');
    console.log(`Then restart Claude Code (desktop app: a new session). ravenseat doctor shows which installs are on here. Keep ${rel}/ out of your own vitest, jest, eslint and tsc if they walk every folder.`);
  }
  console.log(`To refresh later, run from the newer Ravenseat: node <its plugin folder>/scripts/orchestrator/ravenseat.mjs pin-local --refresh${d >= 0 ? ` --dir ${rel}` : ''}, ` +
    `then ${refreshUpdateCommand(name)}, then /reload-plugins`);
}

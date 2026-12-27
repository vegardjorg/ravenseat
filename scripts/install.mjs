#!/usr/bin/env node
// =============================================================
// install.mjs: installs the queue system (Ravenseat) into an existing project as plain files ("vendored"),
// for when you do not want it as a Claude Code plugin. The plugin is the recommended way: see README.md.
//
// Usage:
//   node scripts/install.mjs <target-project> [--overwrite] [--dry]
//   node scripts/install.mjs --user [--undo] [--dry]
//      the ravenseat command for your user account, for a machine without Claude Code (./userInstall.mjs); the rest of this
//      text is about the first form
//
// What it does (everything is "add to", nothing is deleted):
//   1. Copies plugin/scripts/orchestrator/ -> <target>/scripts/orchestrator/. Ravenseat's own tests are not part of it:
//      they live in this repo's tests/orchestrator/ (owner 11.12), for anyone who clones the repo.
//      If a file already exists, it is skipped (with --overwrite it is replaced).
//   2. Copies the skills (plugin/skills/*, except setup, which is this script's job) to <target>/.claude/skills/ and the
//      agents (plugin/agents/*) to <target>/.claude/agents/ the same way, and the docs they point to (plugin/docs/) to
//      <target>/scripts/orchestrator/docs/.
//   3. The project files, through setup.mjs (the same code /ravenseat:setup runs): queue.config.json, docs/queue/,
//      CLAUDE.queue.md, .gitignore, and plugin/settings.queue.json merged into <target>/.claude/settings.json, here
//      WITH the hooks (a plugin brings its own hooks/hooks.json; a vendored install needs them in the settings).
// The Markdown is written for the plugin: `ravenseat <...>` becomes `node scripts/orchestrator/ravenseat.mjs <...>` and
// ${CLAUDE_PLUGIN_ROOT}/skills/ becomes .claude/skills/ on the way, and the paths to the docs and to the project copies of
// step 3 follow the same way.
// --dry shows what would happen, without writing anything. Without it a Codex or Antigravity session is refused: the owner runs it.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { copyPairs, ownerTarget, setupProject } from '../plugin/scripts/orchestrator/setup.mjs';
import { userInstall } from './userInstall.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const PLUGIN = path.join(REPO, 'plugin');
// Where the plugin's docs go in the target: beside the scripts, so they never mix with the project's own docs/.
const DOCS = 'scripts/orchestrator/docs';

const args = process.argv.slice(2);
const flag = new Set(args.filter((a) => a.startsWith('--')));
const targetArg = args.find((a) => !a.startsWith('--'));
const USAGE = 'usage: node scripts/install.mjs <target-project> [--overwrite] [--dry], or node scripts/install.mjs --user [--undo] [--dry]';
if (flag.has('--user')) {
  const other = [...flag].filter((f) => !['--user', '--undo', '--dry'].includes(f));
  if (targetArg || other.length) {
    console.error(`--user takes no ${targetArg ? 'project folder' : other.join(' ')}. ${USAGE}`);
    process.exit(2);
  }
  refuseUnderClient();
  process.exit(userInstall({ source: PLUGIN, home: os.homedir(), dry: flag.has('--dry'), undo: flag.has('--undo') }));
}
if (!targetArg || flag.has('--undo')) {
  console.error(USAGE);
  process.exit(2);
}
const TARGET = path.resolve(targetArg);
const OVERWRITE = flag.has('--overwrite');
if (flag.has('--with-tester'))
  console.log("--with-tester is gone: Ravenseat's tests live in the repo's tests/orchestrator/ and run there (npm test).");
const DRY = flag.has('--dry');

if (!fs.existsSync(TARGET) || !fs.statSync(TARGET).isDirectory()) {
  console.error(`Could not find the target folder: ${TARGET}`);
  process.exit(2);
}
if (TARGET === REPO) {
  console.error('The target cannot be the Ravenseat repo itself.');
  process.exit(2);
}

/** Both installs put the hooks in place, as setup --settings does, so they are the owner's too (lib/approval/hostOwner.js). */
function refuseUnderClient(target = null) {
  const { checkSetup } = createRequire(import.meta.url)('../plugin/scripts/orchestrator/lib/approval/hostOwner.js');
  const refused = checkSetup(['--settings', ...flag], target);
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
}
refuseUnderClient(ownerTarget(['--target', TARGET]));

// Counters for the summary at the end.
const log = { copied: [], skippedOver: [], replaced: [] };

/** Creates the folder (recursively) when we are not doing a dry run. */
function makeFolder(dir) {
  if (!DRY) fs.mkdirSync(dir, { recursive: true });
}

/**
 * The skills, agents and docs are written for the plugin, where `ravenseat` is on PATH and the skills live under
 * ${CLAUDE_PLUGIN_ROOT}. A vendored install has neither: `ravenseat <...>` becomes `node scripts/orchestrator/ravenseat.mjs <...>`
 * (the same entry point) and ${CLAUDE_PLUGIN_ROOT}/skills/ becomes .claude/skills/. CLAUDE.queue.md and the docs setup
 * copies (copyPairs) become the project's copies; the other docs are in DOCS. `<plugin root>` is the skills' other name
 * for ${CLAUDE_PLUGIN_ROOT}. A bare docs/ path is changed only when the plugin has that doc: the rest are the project's.
 */
function vendoredCommands(text) {
  const slash = (p) => p.split(path.sep).join('/');
  let out = text
    .replace(/(?<![\w./@-])ravenseat(?= )/g, 'node scripts/orchestrator/ravenseat.mjs')
    .replace(/(?:\$\{CLAUDE_PLUGIN_ROOT\}|<plugin root>)\/skills\//g, '.claude/skills/');
  for (const [from, to] of copyPairs(TARGET))
    out = out.replaceAll(`\${CLAUDE_PLUGIN_ROOT}/${slash(path.relative(PLUGIN, from))}`, () => slash(path.relative(TARGET, to)));
  return out
    .replace(/(?:\$\{CLAUDE_PLUGIN_ROOT\}|<plugin root>)\/docs\//g, `${DOCS}/`)
    .replace(/(?<![\w./-])docs\/([\w./-]*\w)/g, (all, doc) => (fs.existsSync(path.join(PLUGIN, 'docs', doc)) ? `${DOCS}/${doc}` : all));
}

/** Copies one file, but respects existing files unless --overwrite. Markdown goes through vendoredCommands. */
function copyFile(from, to) {
  const rel = path.relative(TARGET, to);
  if (fs.existsSync(to)) {
    if (!OVERWRITE) {
      log.skippedOver.push(rel);
      return;
    }
    log.replaced.push(rel);
  } else {
    log.copied.push(rel);
  }
  if (DRY) return;
  makeFolder(path.dirname(to));
  if (from.endsWith('.md')) fs.writeFileSync(to, vendoredCommands(fs.readFileSync(from, 'utf8')));
  else fs.copyFileSync(from, to);
}

/** Copies a folder recursively. `skip(name)` can leave out folders. */
function copyFolder(from, to, skip = () => false) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const f = path.join(from, e.name);
    const t = path.join(to, e.name);
    if (e.isDirectory()) copyFolder(f, t, skip);
    else copyFile(f, t);
  }
}

// ---- 1-2: scripts, skills, agents ----
copyFolder(
  path.join(PLUGIN, 'scripts', 'orchestrator'),
  path.join(TARGET, 'scripts', 'orchestrator'),
);
// The libraries are CommonJS (.js with require). The folder's own package.json ("type": "commonjs") comes with the copy
// above, so they work also when the target project itself has "type": "module" (__tests__/esmProject.test.ts).
// The installed version (the board compares it with the published one, lib/queueUpdate.js). A vendored install has no
// .claude-plugin/plugin.json, so the version is written next to the scripts. Same rule as the other files: kept
// unless --overwrite, so it always matches the scripts that are there.
{
  const vf = path.join(TARGET, 'scripts', 'orchestrator', 'ravenseat-version.json');
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
  const exists = fs.existsSync(vf);
  if (exists && !OVERWRITE) log.skippedOver.push(path.relative(TARGET, vf));
  else {
    (exists ? log.replaced : log.copied).push(path.relative(TARGET, vf));
    if (!DRY) {
      makeFolder(path.dirname(vf));
      fs.writeFileSync(vf, JSON.stringify({ name: manifest.name, version: manifest.version }, null, 2) + '\n');
    }
  }
}
copyFolder(path.join(PLUGIN, 'skills'), path.join(TARGET, '.claude', 'skills'), (name) => name === 'setup');
copyFolder(path.join(PLUGIN, 'agents'), path.join(TARGET, '.claude', 'agents'));
copyFolder(path.join(PLUGIN, 'docs'), path.join(TARGET, DOCS));

// ---- 3: project files and settings (setup.mjs) ----
const project = setupProject({
  target: TARGET,
  dry: DRY,
  overwrite: OVERWRITE,
  settings: true,
  hooks: true,
  transformMd: vendoredCommands,
});
log.copied.push(...project.copied);
log.replaced.push(...project.replaced, ...project.refreshed);
log.skippedOver.push(...project.skipped);

// ---- Summary ----
console.log(`${DRY ? '[DRY] ' : ''}Installed Ravenseat (vendored) in ${TARGET}`);
console.log(`  copied: ${log.copied.length}, replaced: ${log.replaced.length}, skipped (already existed): ${log.skippedOver.length}`);
if (log.skippedOver.length) console.log(`  skipped: ${log.skippedOver.slice(0, 15).join(', ')}${log.skippedOver.length > 15 ? ' ...' : ''}`);
for (const n of project.notes) console.log(`  ${n}`);
console.log('');
console.log('Next steps:');
console.log('  1. Edit queue.config.json (baseBranch, gates, modules).');
console.log("  2. Add the line @CLAUDE.queue.md to the project's CLAUDE.md.");
console.log('  3. node scripts/orchestrator/ravenseat.mjs init');
console.log('  4. node scripts/orchestrator/ravenseat.mjs show');

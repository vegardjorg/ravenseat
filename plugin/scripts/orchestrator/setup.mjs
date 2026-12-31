#!/usr/bin/env node
// =============================================================
// setup.mjs: sets a project up for the work queue. Run by the /ravenseat:setup skill as `ravenseat setup`, and reused by
// scripts/install.mjs (vendored install), so both install paths write the same project files.
//
// Usage:
//   ravenseat setup [--dry] [--update | --overwrite] [--claude-md] [--settings [--adopt-permissions]] [--ci] [--data-folder <dir>] [--root .ravenseat] [--target <dir>]
//   ravenseat setup --record [--dry] [--target <dir>]   only the setup record (step 7), nothing else (IN-13)
//   ravenseat setup --preset <solo|team|unattended> [--dry] [--i-understand --by owner] [--target <dir>]
//      one answer that fills existing settings for the project's shape (lib/setupPresets.js, presetRun), each key
//      through `settings set`; a value that weakens a guard is skipped unless the owner confirm is given
//   ravenseat setup --push [owner|threshold|per-merge] [--by owner --owner-said "<line>"] [--dry] [--target <dir>]
//      no mode: the question "how do you push?" with a suggestion from the local reflog (pushQuestionFor); a new project
//      gets it from a plain setup too. With a mode: writes it (pushRun)
//   ravenseat setup --undo [--apply] [--target <dir>]
//      takes Claude Code's setup away again; only a list without --apply (lib/setupUndo.js)
//   ravenseat setup --client codex|antigravity [--apply | --undo <id> [--apply]]
//      another client as the orchestrator, also with no Claude Code on the machine (clientSetup); it writes nothing without
//      --apply. The command itself is put on PATH by `node scripts/install.mjs --user` in the Ravenseat repo
//
// First, the git prechecks (gitPrechecks): a missing repo, first commit or identity is named in one PRECHECK line that
// asks the owner once; setup itself never runs git init, git config or git commit.
// What it does (everything is "add to"; existing files are kept unless --overwrite, and queue.config.json is never replaced):
//   --update merges the docs and CLAUDE.queue.md three ways instead (your edits kept, the plugin's changes taken, a
//   conflict saved for you and the copy left as it is; lib/setupMerge.js). Every copy setup writes records its base in
//   <dataFolder>/setup-base/.
//   1. queue.config.json from <plugin>/queue.config.example.json, when missing, with the current branch and the checks
//      the project's files show (fillConfigFromProject), and --data-folder <dir> as its dataFolder (also used for
//      .gitignore and setup-base in the same run). An existing one keeps every field the owner changed; projectName,
//      the gates and the areas still on the example's values get the project's own (fillExampleFields).
//      A new config gets "$schema" (editor autocomplete and checks, lib/configSchema.js); an existing one only with
//      --settings and only when the key is missing. An existing "$schema" is never replaced.
//   --root .ravenseat (IN-5, opt-in): steps 1 to 3 write into .ravenseat/ instead (.ravenseat/queue.config.json with
//      dataFolder .ravenseat/data, .ravenseat/CLAUDE.queue.md, .ravenseat/queue/ for the docs), and step 5 writes
//      @.ravenseat/CLAUDE.queue.md. lib/projectRoot.js configHome decides; an existing root config wins (setupHome).
//   2. <plugin>/docs/mission-template.md -> docs/queue/ (the project's own copy, may be edited); the other docs stay in the plugin (SETUP-SRC-2, lib/projectFiles.js COPIED_DOCS).
//   3. CLAUDE.queue.md (the queue's rules for Claude), when missing.
//   2-3: skipped in the plugin source repo (it holds plugin/.claude-plugin/plugin.json): one note line, no copies
//   (isPluginSource, SETUP-SRC). An existing copy that still equals its base (nobody edited it) gets the plugin's new text, one line per file;
//   an edited copy, or one with no base, is kept and named with --update (refreshCopy, IN-21). --record does the same.
//   4. .gitignore: the data folder (the configured dataFolder and timeLog too), the agents' worktrees, the personal
//      settings and local secret files (requiredIgnores). A line whose path the project's own rules already ignore is
//      not added (alreadyIgnored, git check-ignore).
//   5. --claude-md: adds the line @CLAUDE.queue.md to CLAUDE.md (creates the file when missing); --claude-md local
//      to CLAUDE.local.md instead. --settings local below writes to .claude/settings.local.json the same way.
//   6. --settings: adds the recommended settings to .claude/settings.json (5 min prompt cache for subagents, compaction
//      at 300k, worktrees from HEAD, the status line statusline.mjs). A plugin cannot set these itself; without the flag
//      they are only listed. A plugin install writes the status line with the plugin's absolute (versioned) path, so
//      run --settings again after a plugin update; a status line of your own is kept. Plain --settings writes the
//      personal settings.local.json instead when the owner chose local earlier or the values are already there
//      (settingsChoice, IN-13), and says which file it used.
//   6b. --settings (plain and local, not the vendored install): the permission rules of the Permission prompts switches
//      (lib/permissionRules.js) go into .claude/settings.local.json, always the personal file (lib/permissionSync.js,
//      PERM-5). Only the rules Ravenseat recorded in <dataFolder>/permissions-managed.json are ever removed; the owner's
//      own rules, deny and ask stay. --dry prints what it would add and remove. Old `Bash(ravenseat <sub>:*)` hand rules
//      are offered for adoption and taken only with --adopt-permissions. A file that does not parse: exit 1.
//   7. A plugin install records the plugin version in <dataFolder>/setup.json, so the board and the automatic upgrade see
//      that setup is behind after an update (lib/queueUpdate.js). Without --settings an existing record is kept.
//   8. --ci: writes the GitHub Actions template <plugin>/templates/ci-github.yml to .github/workflows/ravenseat-gates.yml (it
//      runs the project's own gates.quick, with baseBranch and the config's path filled in, so a .ravenseat/ project
//      works too). An existing file is NEVER replaced, also not
//      with --overwrite. Opt-in only: /ravenseat:setup asks first.
//      On a GitHub remote it also writes templates/ci-full-github.yml to .github/workflows/ravenseat-full.yml (gates.full
//      on a push to batch/**) and names it in an empty push.ciProofWorkflows; push.ciProof stays the owner's (writeCiProof).
//   9. One TIP line for the backup and the opt-in checks that are off, then one line each (lib/optInChecks.js tipLines: the
//      backup as recommended, keys in approved commands, the project's own .gitignore, the secret scan at receive and the rest), so the setup skill
//      asks one question for all; each check only once: <dataFolder>/setup-tips.json keeps the keys tipped.
//      /ravenseat:setup asks the user, who may decline; nothing is turned on here. setup --client --apply prints the same.
//   Hooks (install.mjs only, a plugin brings hooks/hooks.json): every hook in settings.queue.json is added next to the
//   project's own, also hooks added in a later version (e.g. hook-track-end.mjs on SubagentStop). The two files must
//   list the same scripts (__tests__/setup.test.ts checks it).
// The target is the project's main tree (lib/projectRoot.js), or --target.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The plugin root: two folders above scripts/orchestrator/. */
export const PLUGIN_ROOT = path.resolve(HERE, '..', '..');

/** Where --ci writes the GitHub Actions template (relative to the target). */
export const CI_WORKFLOW = '.github/workflows/ravenseat-gates.yml';
/** Where --ci writes the full-gate workflow for the CI proof, and that workflow's name (push.ciProofWorkflows). */
export const CI_FULL_WORKFLOW = '.github/workflows/ravenseat-full.yml';
export const CI_FULL_NAME = 'ravenseat-full';

/**
 * The lines .gitignore needs: the queue's data, the agents' worktrees, the personal settings (an absolute path) and
 * rules, what the Linear and Jira sample hooks remember, and local secret files, so one `git add .` does not commit them.
 * A file git already tracks stays tracked; ravenseat doctor names it.
 */
export const GITIGNORE_LINES = [
  'scripts/.queue/',
  '.claude/worktrees/',
  '.claude/settings.local.json',
  'CLAUDE.local.md',
  '.ravenseat/hooks/*-sync.json*',
  '.env',
  '.env.*',
  '!.env.example',
];

/** A project-relative path in gitignore form, or null (lib/privatePaths.js projectPath, shared with the guards). */
const projectPath = (p) => require('./lib/privatePaths.js').projectPath(p);

/**
 * The lines the project's .gitignore must hold: GITIGNORE_LINES, plus the configured dataFolder (as `<folder>/`) and the
 * timeLog when no folder line covers it. WHY: dataFolder and timeLog can be moved in queue.config.json, and the fixed
 * `scripts/.queue/` line then ignores nothing; the queue, the time log and the transcripts' extracts would be one
 * `git add .` from the repo. The fixed line stays too, so a later move back is covered. Setup writes these lines and
 * `ravenseat doctor` (cli/doctorBaseline.mjs checkGitignore) checks them against the project's own rules.
 * With share on (lib/queueShare.js) the data folder's line is `<folder>/*` with `!<folder>/<file>` per shared file
 * instead of `<folder>/` (git cannot re-include a file in an ignored folder). Every private path (lib/privatePaths.js)
 * is added in its own form.
 * @param {{ dataFolder?: string, timeLog?: string, share?: object, privatePaths?: unknown[] }} [cfg]  the project's configuration (lib/queueConfig.js config())
 * @returns {string[]}
 */
export function requiredIgnores(cfg = {}) {
  const share = require('./lib/queueShare.js').ignoreLines(cfg);
  const data = projectPath(cfg?.dataFolder);
  let lines = [...GITIGNORE_LINES];
  // The plain folder line would hide the exceptions, so it goes while share is on.
  if (share.length && data) lines = lines.filter((l) => l !== `${data}/`);
  const folders = () => lines.filter((l) => l.endsWith('/') || l.endsWith('/*')).map((l) => l.replace(/\*$/, ''));
  if (data && !share.length && !lines.includes(`${data}/`)) lines.push(`${data}/`);
  lines.push(...share.filter((l) => !lines.includes(l)));
  const log = projectPath(cfg?.timeLog);
  if (log && !lines.includes(log) && !folders().some((f) => log.startsWith(f))) lines.push(log);
  for (const e of require('./lib/privatePaths.js').entries(cfg)) if (!lines.includes(e.line)) lines.push(e.line);
  return lines;
}

/**
 * The project's .gitignore text with what requiredIgnores says: the missing lines added, and, for the share setting,
 * the plain data folder line removed while share is on and every exception for a file that is not shared removed.
 * Other lines are never touched. Setup, `ravenseat share on|off`, `ravenseat private add` and `doctor --fix` all write
 * through this, so they never disagree. Returns lib/queueShare.js editGitignore's { text, added, removed }.
 * @param {string} text  the file now ('' when missing)
 * @param {object} cfg   the project's configuration
 */
export function gitignoreEdit(text, cfg, { skip = () => false } = {}) {
  const QS = require('./lib/queueShare.js');
  const s = QS.shareOf(cfg);
  const data = projectPath(cfg?.dataFolder);
  const present = new Set(String(text ?? '').split(/\r?\n/).map((l) => l.trim()));
  return QS.editGitignore(text, {
    // A line already in the file stays required (so it is never taken out); a missing one the project's rules already
    // cover is not added (`skip`, writeGitignore).
    required: requiredIgnores(cfg).filter((l) => present.has(l) || !skip(l)),
    remove: s.on && data ? [`${data}/`, data] : [],
    keepExceptions: s.on ? s.include : [],
    dataFolder: data,
  });
}

/**
 * The required lines (plain paths, no pattern or negation) whose path the project's own rules already ignore, by
 * `git check-ignore` with the global excludes file switched off (as doctor's gitignore check does). WHY (IN-2b #19):
 * setup added `.ravenseat/data/` although `.ravenseat/` was ignored, as it compared the file's text. A path only the
 * global gitignore ignores still gets its line: a teammate's clone or CI has no global file.
 * Friction: none; not a git repo, or git failing, skips nothing (the line is added as before). No setting.
 * @returns {Set<string>}
 */
export function alreadyIgnored(target, lines) {
  const plain = lines.filter((l) => !l.startsWith('!') && !/[*?[\]]/.test(l));
  // A folder line is tested with a file in it, as doctor's probes do.
  const probe = (l) => (l.endsWith('/') ? `${l}probe` : l);
  if (!plain.length) return new Set();
  const noGlobal = path.join(target, '.git', 'ravenseat-no-global-excludes');
  const r = spawnSync('git', ['-C', target, '-c', `core.excludesFile=${noGlobal}`, 'check-ignore', '--no-index', '-z', '--stdin'], {
    input: `${plain.map(probe).join('\0')}\0`,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  // Exit 0: some are ignored; 1: none; anything else (not a repo): none counted.
  if (r.status !== 0) return new Set();
  const hit = new Set(String(r.stdout).split('\0').filter(Boolean));
  return new Set(plain.filter((l) => hit.has(probe(l))));
}

/**
 * Does a change to this file need a commit? True when git tracks it, or when the project's rules would let git track
 * it (alreadyIgnored, the same check-ignore as above). False outside a git repo. WHY (finding #20): `settings set`
 * said "remember to commit" for a queue.config.json git ignores. Friction: none, a text only; no setting.
 * @param {string} target the folder the file is in (or a parent of it)
 * @param {string} rel the file, relative to `target`, with forward slashes
 */
export function gitWouldCommit(target, rel) {
  const run = (args) => spawnSync('git', ['-C', target, ...args], { stdio: 'ignore', windowsHide: true }).status === 0;
  if (!run(['rev-parse', '--is-inside-work-tree'])) return false;
  if (run(['ls-files', '--error-unmatch', '--', rel])) return true;
  return !alreadyIgnored(target, [rel]).has(rel);
}

/** Writes the project's .gitignore through gitignoreEdit (unless dry), skipping lines git already ignores. Returns the edit. */
export function writeGitignore(target, cfg, { dry = false } = {}) {
  const file = path.join(target, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const covered = alreadyIgnored(target, requiredIgnores(cfg));
  const r = gitignoreEdit(text, cfg, { skip: (l) => covered.has(l) });
  if (!dry && r.text !== text) fs.writeFileSync(file, r.text);
  return r;
}

/** The note for a .gitignore edit: what was added and removed, or unchanged. */
export function gitignoreNote(r) {
  const parts = [];
  if (r.added.length) parts.push(`added ${r.added.join(' ')}`);
  if (r.removed.length) parts.push(`removed ${r.removed.join(' ')}`);
  return `.gitignore: ${parts.length ? parts.join('; ') : 'unchanged'}`;
}

/** writeGitignore that never throws: { added, removed, note }, and `failed` with the lines to add by hand in the note. */
function tryGitignore(target, cfg, { dry = false } = {}) {
  try {
    const r = writeGitignore(target, cfg, { dry });
    return { ...r, note: gitignoreNote(r) };
  } catch (e) {
    return { added: [], removed: [], failed: true, note: `.gitignore: could not be written (${e.message}). Add these lines to it yourself: ${requiredIgnores(cfg).join(' ')}` };
  }
}

/**
 * The same lines for the ways in that are not a plain setup: init and Antigravity's setup (IGNORE-LINES-1). `folder` is
 * the data folder in use, which QUEUE_FOLDER can put elsewhere than the config says. Null outside a git repo. A config
 * that does not parse leaves .gitignore as it is, as doctor --fix does: the defaults could undo what the real one asks.
 * @returns {{ added: string[], removed: string[], note: string, failed?: boolean } | null}
 */
export function ignoreQueueFiles(target, cfg, folder, { dry = false } = {}) {
  if (gitRead(target)(['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  if (cfg?.configError) return { added: [], removed: [], failed: true, note: '.gitignore: left as it is, because queue.config.json does not parse. Fix it, then run ravenseat doctor --fix' };
  // Real paths: one side can be a Windows 8.3 short name or go through a link, and the folder would look outside.
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p); // error-ignored: not made yet (a dry run)
    }
  };
  // A folder that is not there yet is resolved from the project it is written under.
  const rel = fs.existsSync(folder) ? path.relative(real(target), real(folder)) : path.relative(target, folder);
  return tryGitignore(target, { ...cfg, dataFolder: rel.split(path.sep).join('/') }, { dry });
}

/**
 * The git prechecks (IN-2b): is `target` a git repo, does HEAD exist, and do user.name and user.email resolve (local,
 * global or system config). WHY: a project without a repo, a first commit or an identity set up fine, and the first
 * commit then failed with "Author identity unknown"; the agents' worktrees need a commit too.
 * Friction: none. It is one PRECHECK line that names what is missing and asks once (git init, a local identity, a first
 * commit); setup runs none of these steps and goes on, so the line stops nothing and costs 0 tokens. On by default and
 * no settings row: it is part of setup's own output, not a guard that runs later.
 * @param {string} target
 * @returns {{ missing: ('repo'|'commit'|'identity')[], line: string|null }}
 */
export function gitPrechecks(target) {
  const git = (...a) => spawnSync('git', ['-C', target, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const inside = git('rev-parse', '--is-inside-work-tree');
  const missing = [];
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') missing.push('repo', 'commit');
  else if (git('rev-parse', '--verify', '-q', 'HEAD').status !== 0) missing.push('commit');
  const set = (key) => git('config', '--get', key).stdout?.trim();
  if (!set('user.name') || !set('user.email')) missing.push('identity');
  if (!missing.length) return { missing, line: null };
  const what = {
    repo: ['no git repo', '`git init`'],
    commit: ['no commit yet', 'a first commit (the agents work in worktrees made from it)'],
    identity: [
      'no git identity (user.name and user.email)',
      '`git config user.name "<name>"` and `git config user.email "<email>"` in this repo only, never --global',
    ],
  };
  return {
    missing,
    line:
      `PRECHECK: ${missing.map((m) => what[m][0]).join(', ')}. Ask the owner once before going on: may Claude run ` +
      // The steps in the order they must run: the first commit needs the identity.
      `${['repo', 'identity', 'commit'].filter((m) => missing.includes(m)).map((m) => what[m][1]).join(', then ')}? ` +
      'Setup does none of this itself.',
  };
}

/**
 * The project copies setup manages, as [plugin file, project file]: docs/*.md to the docs folder, then CLAUDE.queue.md.
 * Where they go (docs/queue/ and the root, or .ravenseat/queue/ and .ravenseat/) is lib/projectRoot.js configHome's
 * answer; `home` overrides it for a first --root run, when the folder's config is not written yet.
 */
export function copyPairs(target, home = require('./lib/projectRoot.js').configHome(target)) {
  // docs/*.md and one folder down (docs/queue/*.md, queue.md's topic files), as lib/projectFiles.js compares them.
  const docs = require('./lib/projectFiles.js').pluginDocFiles(PLUGIN_ROOT);
  return [
    ...docs.map((f) => [path.join(PLUGIN_ROOT, 'docs', ...f.split('/')), path.join(home.docsDir, ...f.split('/'))]),
    [path.join(PLUGIN_ROOT, 'CLAUDE.queue.md'), home.rulesFile],
  ];
}

/**
 * SETUP-SRC (FR-44, FEEDBACK #22): true when `t` is the plugin's own source repo (it holds
 * plugin/.claude-plugin/plugin.json). There the plugin's docs and CLAUDE.queue.md are the originals, so steps 2 and 3
 * copy nothing: a copy next to its original only goes stale, and agents read the stale one.
 */
export function isPluginSource(t) {
  return fs.existsSync(path.join(t, 'plugin', '.claude-plugin', 'plugin.json'));
}

/** The one line setup prints instead of steps 2 and 3 in the plugin source repo. */
export const PLUGIN_SOURCE_NOTE =
  'docs and CLAUDE.queue.md: not copied (this is the plugin source repo, plugin/.claude-plugin/plugin.json; the originals are in plugin/)';

/**
 * IN-5 item 6: the layout this setup run writes. Without --root it is configHome's (an existing folder layout stays a
 * folder layout); --root .ravenseat on a project with no config yet gives the folder layout's paths before its config
 * exists. An existing root config always wins (an existing project never moves), and a note says so.
 * Friction: opt-in, nothing changes for existing projects; costs 0 tokens.
 * @param {string} t  the project's main tree
 * @param {string|undefined} root  the --root value
 * @param {string[]} notes  setup's notes
 */
export function setupHome(t, root, notes) {
  const PR = require('./lib/projectRoot.js');
  const home = PR.configHome(t);
  if (root == null) return home;
  if (String(root).replace(/[\\/]+$/, '').replace(/^\.[\\/]/, '') !== PR.ROOT_FOLDER)
    throw new Error(`setup: --root takes ${PR.ROOT_FOLDER} (the one folder the queue looks in), not "${root}"`);
  if (home.layout === 'root' && home.exists) {
    notes.push('--root not used: queue.config.json already lies at the project root (it wins; move it by hand to change the layout)');
    return home;
  }
  // No config yet, or one in the folder already: the folder layout's paths, the same rule configHome uses.
  const dir = path.join(t, PR.ROOT_FOLDER);
  return { ...home, layout: 'folder', dir, configFile: path.join(dir, 'queue.config.json'), rulesFile: path.join(dir, 'CLAUDE.queue.md'), docsDir: path.join(dir, 'queue') };
}

/**
 * IN-21: one existing project copy against the plugin's text, outside --update. A copy that still equals the base (the
 * plugin text setup last wrote, lib/setupMerge.js) is replaced with the plugin's text and its base moves on; the same
 * text only records the base; anything else (the owner's edits, or no base recorded, as in installs from before bases
 * were kept) is 'edited' and never touched. `dry` writes nothing.
 * WHY: after a plugin update the old CLAUDE.queue.md and docs/queue/* stayed, so the always-loaded rules lacked the
 * newest blocks until the first compaction, and only --update (which nothing told the owner to run) brought them.
 * Friction: none. A copy nobody edited has nothing to lose, it is said in one line per file, and an edited one is only
 * named (with ravenseat setup --update --dry, then --update). On, with no settings row: it is part of setup's own copy
 * step, which already keeps or writes these files.
 * @returns {'same'|'refreshed'|'edited'}
 */
export function refreshCopy(dataDir, name, to, text, dry) {
  const SM = require('./lib/setupMerge.js');
  const r = SM.threeWay({ local: fs.readFileSync(to, 'utf8'), base: SM.readBase(dataDir, name), upstream: text });
  if (r.action === 'same') {
    if (!dry) SM.writeBase(dataDir, name, text);
    return 'same';
  }
  if (r.action !== 'update') return 'edited';
  if (!dry) {
    fs.writeFileSync(to, text);
    SM.writeBase(dataDir, name, text);
  }
  return 'refreshed';
}

/**
 * The plugin text of one copy pair: the file as it is, but CLAUDE.queue.md with the project's writing-style lines
 * (EM-2, lib/projectFiles.js forMode and modeOf), so setup writes and compares the version communication.mode picks.
 */
export function pluginText(from, t) {
  const text = fs.readFileSync(from, 'utf8');
  if (path.resolve(from) !== path.join(PLUGIN_ROOT, 'CLAUDE.queue.md')) return text;
  const PF = require('./lib/projectFiles.js');
  return PF.forMode(text, PF.modeOf(t));
}

/**
 * EM-2: `ravenseat settings set communication.mode <v>` rewrites the project's CLAUDE.queue.md (and its setup base) at
 * once, through lib/projectFiles.js applyMode. Returns its { result, file }.
 */
export function applyCommunicationMode(target, mode) {
  const t = path.resolve(target);
  return require('./lib/projectFiles.js').applyMode(PLUGIN_ROOT, t, mode, { dataDir: path.dirname(setupRecordFile(t)) });
}

/** refreshCopy for every existing copy (the --record path, which copies nothing else). */
export function refreshCopies(target, o = {}) {
  const t = path.resolve(target);
  const dataDir = path.dirname(setupRecordFile(t));
  const out = { refreshed: [], edited: [] };
  if (isPluginSource(t)) return out; // SETUP-SRC: no copies in the plugin source repo
  for (const [from, to] of copyPairs(t)) {
    if (!fs.existsSync(to)) continue;
    const name = path.relative(t, to).split(path.sep).join('/');
    const r = refreshCopy(dataDir, name, to, pluginText(from, t), o.dry);
    if (r !== 'same') out[r].push(name);
  }
  return out;
}

/** The one line per copy refreshCopy brought up to the plugin's text. */
export function refreshedLines(names, dry) {
  return names.map((n) => `${dry ? 'would be ' : ''}updated ${n} (you had not edited it since setup wrote it; now the plugin's text)`);
}

/**
 * Sets up `target`. Returns a log { copied, replaced, skipped, notes, precheck } and writes nothing when `dry`.
 * @param {object} o
 * @param {string} o.target                 the project's main tree
 * @param {boolean} [o.dry]                 only report
 * @param {boolean} [o.overwrite]           replace existing docs and CLAUDE.queue.md
 * @param {boolean} [o.claudeMd]            add @CLAUDE.queue.md to CLAUDE.md
 * @param {boolean} [o.settings]            add the recommended keys to .claude/settings.json, and the managed
 *                                          permission rules to .claude/settings.local.json (step 6b; log.permissions)
 * @param {boolean} [o.adoptPermissions]    with settings: take the old Bash(ravenseat <sub>:*) hand rules under the switches
 * @param {boolean} [o.ci]                  write the GitHub Actions template (never over an existing file)
 * @param {boolean} [o.hooks]               also merge the hooks into .claude/settings.json (vendored install only;
 *                                          a plugin has its own hooks/hooks.json)
 * @param {string} [o.home]                 the user's home folder for the duplicate hook check (tests; os.homedir())
 * @param {object} [o.env]                  the environment that names the Claude folder there (tests; process.env)
 * @param {(text: string) => string} [o.transformMd]  rewrites the Markdown on the way (install.mjs: ravenseat -> node form)
 */
export function setupProject(o) {
  const log = { copied: [], replaced: [], same: [], skipped: [], notes: [], updated: [], merged: [], ownEdits: [], conflicts: [], noBase: [], tips: [], refreshed: [], edited: [] };
  const t = path.resolve(o.target);
  // 0: the git prechecks come first, so the output names them before anything else (gitPrechecks).
  log.precheck = gitPrechecks(t);
  // --data-folder (IN-2b): only for a new queue.config.json, which gets it as dataFolder (and the time log in it). It is
  // used for setup-base and .gitignore in this same run, also with --dry, when the file is not written yet.
  // Friction: none; it is a setup flag, not a setting (dataFolder itself is the setting, and its row exists).
  // Where the files go (IN-5 item 6): the root, or the opt-in .ravenseat/ folder (setupHome, through configHome).
  const home = setupHome(t, o.root, log.notes);
  const configTo = home.configFile;
  const configIsNew = !fs.existsSync(configTo);
  let dataFolder = null;
  // The folder layout keeps the data in it too (dataFolder .ravenseat/data), unless --data-folder says otherwise.
  if (home.layout === 'folder' && configIsNew && o.dataFolder == null) dataFolder = `${path.basename(home.dir)}/data`;
  if (o.dataFolder != null) {
    const p = projectPath(o.dataFolder);
    if (!p) throw new Error(`setup: --data-folder "${o.dataFolder}" is not a folder inside the project`);
    if (configIsNew) dataFolder = p;
    else {
      const own = require('./lib/queueConfig.js').config({ root: t }).dataFolder;
      log.notes.push(`--data-folder not used: queue.config.json already has dataFolder ${own} (change it there)`);
    }
  }
  const rel = (p) => path.relative(t, p).split(path.sep).join('/');
  const write = (to, text) => {
    if (o.dry) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  };
  // The base of each copy (lib/setupMerge.js): the plugin text setup last wrote, so --update can tell the owner's
  // edits from the plugin's changes.
  const SM = require('./lib/setupMerge.js');
  const data = path.dirname(setupRecordFile(t, dataFolder ?? undefined));
  const recordBaseOf = (to, text) => {
    if (!o.dry) SM.writeBase(data, rel(to), text);
  };
  /**
   * Copies one project copy (docs, CLAUDE.queue.md); Markdown goes through transformMd. Existing files are kept unless
   * overwrite, or merged three ways with update.
   */
  const copy = (from, to, overwrite = o.overwrite, managed = true) => {
    const source = pluginText(from, t);
    const text = from.endsWith('.md') && o.transformMd ? o.transformMd(source) : source;
    // queue.config.json (managed false) holds the project's own options: never merged, no base.
    const recordBase = managed ? recordBaseOf : () => {};
    if (fs.existsSync(to) && !overwrite) {
      if (o.update && managed) return void mergeCopy(to, text);
      if (!managed) return void log.skipped.push(rel(to));
      // An unedited copy follows the plugin; the same content records its base; an edited one is kept (refreshCopy).
      const r = refreshCopy(data, rel(to), to, text, o.dry);
      if (r === 'refreshed') return void log.refreshed.push(rel(to));
      if (r === 'edited') log.edited.push(rel(to));
      return void log.skipped.push(rel(to));
    }
    if (fs.existsSync(to)) {
      // The same content (git may have changed the line endings) is not a replacement, so --dry shows what really changes.
      const lf = (s) => s.replace(/\r\n/g, '\n');
      if (lf(fs.readFileSync(to, 'utf8')) === lf(text)) {
        recordBase(to, text);
        return void log.same.push(rel(to));
      }
      log.replaced.push(rel(to));
    } else log.copied.push(rel(to));
    write(to, text);
    recordBase(to, text);
  };
  /** --update: the three-way decision for one existing copy. */
  const mergeCopy = (to, text) => {
    const name = rel(to);
    const local = fs.readFileSync(to, 'utf8');
    const resolved = SM.resolvedBase(data, name, local);
    if (resolved != null) recordBaseOf(to, resolved);
    const r = SM.threeWay({ local, base: resolved ?? SM.readBase(data, name), upstream: text });
    if (r.action === 'same') {
      recordBaseOf(to, text);
      return void log.same.push(name);
    }
    if (r.action === 'no-base') return void log.noBase.push(name);
    if (r.action === 'own-edits') return void log.ownEdits.push(name);
    if (r.action === 'conflict') {
      log.conflicts.push(name);
      if (!o.dry) SM.writeConflict(data, name, { merge: r.text, local, upstream: text });
      return;
    }
    (r.action === 'merged' ? log.merged : log.updated).push(name);
    write(to, r.text);
    recordBaseOf(to, text);
  };

  // 1-3: files. queue.config.json holds the project's own options and is never replaced. A new one gets the project's
  // own branch and checks, so a first run does not start on the example's values.
  const exampleText = fs.readFileSync(path.join(PLUGIN_ROOT, 'queue.config.example.json'), 'utf8');
  copy(path.join(PLUGIN_ROOT, 'queue.config.example.json'), configTo, false, false);
  // ECO-1 (lib/configSchema.js): "$schema" for editor autocomplete and checks, in a new config, or on --settings when the
  // key is missing; an existing "$schema" is never replaced.
  const CS = require('./lib/configSchema.js');
  const schemaStep = (text, isNew) => {
    const s = CS.setupSchemaStep({ text, isNew, settings: !!o.settings, ref: CS.schemaRef(configTo, t, PLUGIN_ROOT) });
    if (s.note) log.notes.push(s.note);
    return s;
  };
  if (configIsNew) {
    const filled = fillConfigFromProject(exampleText, t);
    let text = filled.text;
    if (dataFolder) {
      // Only dataFolder: an unset timeLog follows it (IN-5 item 4), so a later move takes the log along.
      text = setJsonValue(text, 'dataFolder', dataFolder);
      filled.notes.push(`queue.config.json: dataFolder ${dataFolder} (--data-folder; the time log is in it)`);
    }
    text = schemaStep(text, true).text;
    write(configTo, text);
    if (!o.dry) require('./lib/setupUndo.js').recordOwn(data, rel(configTo), text);
    log.notes.push(...filled.notes);
  } else {
    // A config copied by hand from the example (IN-2b): the fields still on the example's values get the project's own.
    const filled = fillExampleFields(fs.readFileSync(configTo, 'utf8'), exampleText, t);
    const s = schemaStep(filled.text, false);
    if ((filled.fields.length || s.added) && !o.dry) writeOwn(t, configTo, s.text);
    log.notes.push(...filled.notes);
  }
  // The configuration the later steps use: with --dry the new config is not on disk, so the data folder is laid over.
  const cfgNow = () => {
    const k = require('./lib/queueConfig.js').config({ root: t });
    if (!dataFolder) return k;
    const over = { ...k, dataFolder, timeLog: `${dataFolder}/times.jsonl` };
    // The spread drops the non-enumerable configError; step 6b fails closed on it (PERM-5), so it is carried over.
    if (k.configError) Object.defineProperty(over, 'configError', { value: k.configError, enumerable: false });
    return over;
  };
  // 2-3: in the plugin source repo nothing is copied, said in one line (SETUP-SRC); an existing copy is left as it is.
  if (isPluginSource(t)) log.notes.push(PLUGIN_SOURCE_NOTE);
  else for (const [from, to] of copyPairs(t, home)) copy(from, to);

  // 4: .gitignore: the fixed lines, the configured dataFolder and timeLog, the share pattern and the private paths
  // (requiredIgnores, through gitignoreEdit, which also takes out a line share on makes wrong).
  // One that cannot be written is said in the note, and setup goes on (log.ignoreFailed, for projectFiles).
  const ignore = tryGitignore(t, cfgNow(), { dry: o.dry });
  log.notes.push(ignore.note);
  log.ignoreFailed = ignore.failed === true;

  // 5: CLAUDE.md import line. --claude-md local (IN-2b) writes it to CLAUDE.local.md instead, for someone who keeps
  // Ravenseat out of the shared files; either file counts as importing. A setup flag, not a setting.
  // The line points at the rules file where configHome puts it: @CLAUDE.queue.md, or @.ravenseat/CLAUDE.queue.md
  // (Claude Code resolves it relative to CLAUDE.md). Only that line counts (review L1): the other layout's loads nothing.
  // Built from setupHome's rulesFile, not projectRoot.importLine (delta review L1): with --root on a new project, and
  // --dry, no config exists yet, so configHome would still name the root layout's line.
  const importLine = `@${rel(home.rulesFile)}`;
  const imports = (name) => {
    const f = path.join(t, name);
    return fs.existsSync(f) && fs.readFileSync(f, 'utf8').split(/\r?\n/).some((l) => l.trim() === importLine);
  };
  const importer = ['CLAUDE.md', 'CLAUDE.local.md'].find(imports);
  if (importer) log.notes.push(`${importer}: already imports CLAUDE.queue.md`);
  else if (o.claudeMd) {
    const name = o.claudeMd === 'local' ? 'CLAUDE.local.md' : 'CLAUDE.md';
    const claudeMd = path.join(t, name);
    const old = fs.existsSync(claudeMd) ? fs.readFileSync(claudeMd, 'utf8') : '';
    // TTM-1: the first CLAUDE file stops Claude Code from reading AGENTS.md, so it imports AGENTS.md too. An existing
    // CLAUDE file is left as the owner chose (AGENTS.md was not loading before setup); doctor's agents-md row names it.
    const ag = agentsImport(t);
    const agents = ag.agents && !ag.present.length ? `${AGENTS_IMPORT}\n` : '';
    if (!o.dry && name === 'CLAUDE.md' && fs.existsSync(claudeMd)) require('./lib/setupUndo.js').keepBefore(data, name, old, { again: true });
    write(claudeMd, `${old}${old && !old.endsWith('\n') ? '\n' : ''}${old ? '\n' : ''}${agents}${importLine}\n`);
    log.notes.push(
      `${name}: added ${agents ? `${AGENTS_IMPORT} (so AGENTS.md keeps loading) and ` : ''}${importLine}`,
    );
  } else log.notes.push('CLAUDE.md: does not import CLAUDE.queue.md (run again with --claude-md, or --claude-md local for CLAUDE.local.md, or add the line yourself)');

  // 6: settings. Plain --settings respects a local choice (IN-13, settingsChoice): it then writes the personal file as
  // --settings local does, and a note names the file and why.
  let settings = o.settings;
  if (settings === true && !o.hooks) {
    const choice = settingsChoice(t);
    if (choice.local) {
      settings = 'local';
      log.notes.push(`settings: .claude/settings.local.json (${choice.why}); the shared .claude/settings.json is not touched`);
    }
  }
  log.notes.push(...mergeSettings(t, { dry: o.dry, keys: !!settings, local: settings === 'local', hooks: o.hooks }));
  // 6a (B7-UPGRADE-HOOKS): in a plugin install, queue hooks left in the project's .claude settings by an earlier
  // vendored install run next to the plugin's: --settings takes them out (removeLocalHookDuplicates).
  if (settings && !o.hooks) log.notes.push(...removeLocalHookDuplicates(t, { dry: o.dry, home: o.home, env: o.env }));

  // 6b: the managed permission rules (PERM-5, lib/permissionSync.js), after the merge above, always in the personal
  // settings.local.json. Not for the vendored install: its rules would name `ravenseat`, which it does not run.
  if (settings && !o.hooks) {
    const out = syncPermissions(t, { dataDir: data, config: cfgNow(), dry: o.dry, adopt: !!o.adoptPermissions });
    log.permissions = { ok: out.ok, error: out.error ?? null };
    log.notes.push(...out.lines);
  }

  // 7: a plugin install records the plugin version it set up, so the board and the automatic upgrade can tell when setup
  // has not been run after a plugin update (lib/queueUpdate.js). It lives in the queue's data folder (gitignored). With
  // --settings the record also keeps which settings file was used, so the next plain --settings stays local
  // (settingsChoice). Without --settings only a missing record is written: an older one stays, since the settings are
  // still from that version and the upgrade must run; --update leaves it to --upgrade, which records last.
  if (!o.hooks && (settings || (!o.update && !readSetupRecordObject(t).pluginVersion))) {
    const used = settings ? { settings: settings === 'local' ? 'local' : 'shared' } : {};
    const note = recordSetupVersion(t, { dry: o.dry, dataFolder: dataFolder ?? undefined, ...used });
    if (note) log.notes.push(note);
  }

  // 8: --ci, the GitHub Actions templates. Never over an existing workflow.
  if (o.ci) log.notes.push(writeCiTemplate(t, { dry: o.dry, configFile: configTo }), ...writeCiProof(t, { dry: o.dry, configFile: configTo }));

  // 9: one tip for the opt-in checks that are off (lib/optInChecks.js), each check only once: the keys tipped are kept in
  // setup-tips.json in the queue's data folder, so a second setup or --update does not ask again.
  log.tips.push(...setupTips(t, { dry: o.dry, client: o.client }));
  return log;
}

/**
 * Step 6b (PERM-5): the switches in force (queue.config.json permissions, queue.json permissions on top, owner answer
 * Q1), the rules for them (lib/permissionRules.js rulesFor) and the managed write (lib/permissionSync.js sync).
 * A queue.config.json that does not parse (config.configError: queueConfig.config then holds the defaults, every group
 * on) or a queue.json that exists but does not parse stops it (fail closed: a switch the owner turned off there must not
 * come back on). Returns sync's { ok, error, lines }.
 */
export function syncPermissions(target, { dataDir, config, dry = false, adopt = false } = {}) {
  const PS = require('./lib/permissionSync.js');
  const PRL = require('./lib/permissionRules.js');
  if (config?.configError) {
    const at = config.configError.line != null ? ` at line ${config.configError.line}` : '';
    const error = `${config.configError.file ?? 'queue.config.json'} does not parse${at} (${config.configError.message}), so the permission switches are unknown; .claude/settings.local.json not changed`;
    return { ok: false, error, lines: [`permissions (.claude/settings.local.json): not changed: ${error}`] };
  }
  let queue = null;
  try {
    queue = require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(dataDir, 'queue.json'), 'utf8'));
  } catch (e) {
    if (e?.code !== 'ENOENT') {
      const error = `queue.json in ${dataDir} could not be read (${e.message}), so the permission switches are unknown; .claude/settings.local.json not changed`;
      return { ok: false, error, lines: [`permissions (.claude/settings.local.json): not changed: ${error}`] };
    }
  }
  const rules = PRL.rulesFor({
    switches: PS.switchesFor(config, queue),
    projectRoot: target,
    // Owner answer Q4 (07.12): queue worktrees live inside the project, so no worktree root is offered as a folder.
    worktreeRoots: [],
    dataFolder: dataDir,
    gates: config?.gates,
  });
  return PS.sync({ target, dataFolder: dataDir, rules, dry, adopt });
}

/** The import line that keeps a project's AGENTS.md loading once a CLAUDE file exists (TTM-1). */
export const AGENTS_IMPORT = '@AGENTS.md';

/**
 * TTM-1: Claude Code reads AGENTS.md only while no CLAUDE file (CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md) exists in
 * the folder, so a CLAUDE file that does not import it silently stops it loading. Friction it removes: a project's own
 * agent rules vanishing after `setup --claude-md`. Read-only; used by setup (step 5) and doctor's agents-md row (no setting:
 * setup adds a line only to a file it creates, and the doctor row is INFO, stops nothing and costs 0 tokens).
 * @returns {{ agents: boolean, present: string[], imported: boolean }} AGENTS.md in `root`, the CLAUDE files there, and
 *   whether one of them imports AGENTS.md (or is AGENTS.md through a link).
 */
export function agentsImport(root) {
  const agentsFile = path.join(root, 'AGENTS.md');
  if (!fs.existsSync(agentsFile)) return { agents: false, present: [], imported: false };
  const present = ['CLAUDE.md', path.join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'].filter((f) => fs.existsSync(path.join(root, f)));
  const real = (f) => {
    try {
      return fs.realpathSync(f);
    } catch {
      return f; // error-ignored: an unreadable link counts as its own path
    }
  };
  const imported = present.some((f) => {
    const file = path.join(root, f);
    if (real(file) === real(agentsFile)) return true;
    try {
      return fs.readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.trim() === AGENTS_IMPORT);
    } catch {
      return false; // error-ignored: an unreadable CLAUDE file is not an import
    }
  });
  return { agents: true, present: present.map((f) => f.split(path.sep).join('/')), imported };
}

/** The file that holds which opt-in checks setup has tipped about (in the queue's data folder, ignored by git). */
export function setupTipsFile(target) {
  return path.join(path.dirname(setupRecordFile(target)), 'setup-tips.json');
}

/**
 * The tips for the opt-in checks that are off and not tipped about yet, and records them (unless dry). WHY once: the
 * owner decided a new check is offered, never nagged; declining is an answer, and the Checks tab keeps the card.
 * An unreadable record counts as empty; a record that cannot be written gives the tips anyway. `client`: another client is
 * set up, so what is only about Claude Code's own files waits until the project has some.
 */
export function setupTips(target, o = {}) {
  const OI = require('./lib/optInChecks.js');
  const file = setupTipsFile(target);
  const folder = path.dirname(file);
  const was = OI.readTips(folder).asked;
  const asked = Array.isArray(was) ? was.filter((k) => typeof k === 'string') : [];
  const cfg = require('./lib/queueConfig.js').config({ root: target });
  // The facts the tips read, from files only: the backup's own choice and the cards set aside, a database (the probe guard) and a shared settings file
  // (the broad permissions check). A tip whose fact does not hold waits for a later setup.
  const has = (...p) => fs.existsSync(path.join(target, ...p));
  const facts = {
    ...OI.backupFacts(folder),
    hasDatabase: !!cfg.migrations?.folder || has('supabase') || has('prisma') || has('migrations'),
    sharedSettings: has('.claude', 'settings.json'),
    claudeFiles: !o.client || has('.claude') || has('.mcp.json'),
    // The scope drift guards are offered in full mode only: a lite task names no files (lib/optInChecks.js).
    lite: require('./lib/liteMode.js').isLite(cfg),
  };
  const give = OI.tipsToGive(cfg, asked, facts);
  if (give.length && !o.dry) {
    try {
      OI.writeTips(folder, { asked: [...asked, ...give.map((c) => c.key)] });
    } catch {
      // error-ignored: the tip is still printed; it may come once more on the next setup
    }
  }
  // One question for all of them (owner decision 2026-11-17): one TIP line, then one line per check.
  return OI.tipLines(give);
}

/** Without a package.json there is no node_modules to link into the worktrees, so setup writes sharedLinks []. */
const hasPackageJson = (target) => fs.existsSync(path.join(target, 'package.json'));

/**
 * The example config with the project's current branch as baseBranch and the checks its files show as gates (the same
 * detector as ravenseat kickstart). Edits the text, so the comments in the example stay. No checks found: empty lists, and a
 * note that says so, never a command that does not exist in the project.
 * @returns {{ text: string, notes: string[] }}
 */
export function fillConfigFromProject(text, target) {
  const notes = [];
  let out = text;
  let branch = null;
  try {
    branch = execFileSync('git', ['-C', target, 'symbolic-ref', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    /* not git, or a detached HEAD: the example's value stays, and ravenseat doctor says if the branch is missing */
  }
  if (branch) {
    out = out.replace(/("baseBranch":\s*)"[^"]*"/, (_, key) => `${key}${JSON.stringify(branch)}`);
    notes.push(`queue.config.json: baseBranch ${branch} (the current branch)`);
  }
  const { checks, lists, links, leftOutNote } = projectGates(target);
  out = setJsonValue(setJsonValue(out, 'quick', lists.quick), 'full', lists.full);
  notes.push(
    checks.length
      ? `queue.config.json: gates.quick ${lists.quick.join(', ') || 'empty'}; gates.full ${lists.full.join(', ') || 'empty'} (found in the project; change them if they are wrong)`
      : 'queue.config.json: no check commands found, so the gates are empty and agents run no checks. Add your own, or see ravenseat kickstart.',
    ...leftOutNote,
  );
  // U1 (P0-1): the example's sample name, area and architecture rule are not the project's. The rule went into every
  // mission as a binding rule (lib/missionText.js), so a new config starts with the folder name and none of them.
  out = setJsonValue(out, 'projectName', path.basename(path.resolve(target)));
  out = setJsonValue(out, 'architectureRules', []);
  out = setJsonValue(out, 'areas', []);
  out = setJsonValue(out, 'projectAreaSuggestion', {});
  if (!hasPackageJson(target)) out = setJsonValue(out, 'sharedLinks', links);
  return { text: out, notes };
}

/**
 * The config text with the first `"key": <value>` set to `value`, the rest of the text (comments, order, layout) kept.
 * A key that is not there leaves the text as it is. A list of strings is written on one line as the example does.
 */
export function setJsonValue(text, key, value) {
  const m = new RegExp(`(?<!\\\\)"${key}"\\s*:\\s*`).exec(text);
  if (!m) return text;
  const start = m.index + m[0].length;
  // The end of the JSON value at `start`: a string, or a list or object (brackets counted outside strings), or a literal.
  let i = start;
  let depth = 0;
  let inString = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') {
        inString = false;
        if (depth === 0) {
          i++;
          break;
        }
      }
    } else if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      if (depth === 0) break;
      if (--depth === 0) {
        i++;
        break;
      }
    } else if (depth === 0 && (c === ',' || c === '\n' || c === '\r')) break;
  }
  let end = i;
  while (end > start && /\s/.test(text[end - 1])) end--;
  const json = Array.isArray(value) && value.every((v) => typeof v === 'string') ? JSON.stringify(value).replace(/","/g, '", "') : JSON.stringify(value);
  return `${text.slice(0, start)}${json}${text.slice(end)}`;
}

/**
 * A queue.config.json copied by hand from the example (IN-2b #14): projectName, the gates and the areas (areas and
 * projectAreaSuggestion) that still hold the example's values get the project's own (the folder name, the checks the
 * project's files show, and no areas; setup asks the owner for the areas). Every other field is
 * kept. WHY: setup skipped fillConfigFromProject for an existing file, so the example gates stayed and doctor failed.
 * Friction: none; a field the owner changed is never touched, and the note names what was filled in.
 * @returns {{ text: string, fields: string[], notes: string[] }}
 */
export function fillExampleFields(text, exampleText, target) {
  let own;
  let ex;
  try {
    own = require('./lib/queueConfig.js').parseConfigText(text);
    ex = JSON.parse(exampleText);
  } catch {
    return { text, fields: [], notes: [] }; // error-ignored: an unreadable config is doctor's to name
  }
  const same = (a, b) => a !== undefined && JSON.stringify(a) === JSON.stringify(b);
  let out = text;
  const fields = [];
  if (same(own.projectName, ex.projectName)) {
    out = setJsonValue(out, 'projectName', path.basename(path.resolve(target)));
    fields.push('projectName');
  }
  let leftOutNote = [];
  if (same(own.gates?.quick, ex.gates.quick) && same(own.gates?.full, ex.gates.full)) {
    const { lists, leftOutNote: note } = projectGates(target);
    leftOutNote = note;
    out = setJsonValue(setJsonValue(out, 'quick', lists.quick), 'full', lists.full);
    fields.push('gates');
  }
  // IN-8: the key is `areas` (old name modules), and a project with no area needs no entry, so none is kept.
  if (same(own.areas, ex.areas)) {
    out = setJsonValue(out, 'areas', []);
    if (same(own.projectAreaSuggestion, ex.projectAreaSuggestion)) out = setJsonValue(out, 'projectAreaSuggestion', {});
    fields.push('areas');
  }
  // U1 (P0-1): the sample rule ("Example rule: ...") would bind every mission (lib/missionText.js).
  if (same(own.architectureRules, ex.architectureRules)) {
    out = setJsonValue(out, 'architectureRules', []);
    fields.push('architectureRules');
  }
  if (same(own.sharedLinks, ex.sharedLinks) && !hasPackageJson(target)) {
    out = setJsonValue(out, 'sharedLinks', projectGates(target).links);
    fields.push('sharedLinks');
  }
  const notes = fields.length
    ? [`queue.config.json: still on the example values, filled in: ${fields.join(', ')} (the rest is kept; check them, and ask the owner for the areas)`, ...leftOutNote]
    : [];
  return { text: out, fields, notes };
}

/**
 * The gate lists the project's files show (lib/kickstart.js, the same detector as ravenseat kickstart). `list` lets a
 * workspace's package globs (packages/*) expand, as kickstart does (U1: setup left it out, so a monorepo got no checks).
 * SCAN-SETUP-1: `leftOutNote` is one line about the scripts that are no gate, or none. `links` are the node_modules of the
 * subfolders with proposed checks: a worktree has only what is linked, so without them those gates are red in every track.
 */
export function projectGates(target) {
  const K = require('./lib/kickstart.js');
  const { checks, leftOut = [] } = K.detectChecks({
    exists: (f) => fs.existsSync(path.join(target, f)),
    read: (f) => {
      try {
        return fs.readFileSync(path.join(target, f), 'utf8');
      } catch {
        return null;
      }
    },
    list: (d) => {
      try {
        return fs.readdirSync(path.join(target, d));
      } catch {
        return [];
      }
    },
  });
  const links = [...new Set(checks.map((c) => /^([^/]+)\/package\.json$/.exec(c.source)?.[1]).filter(Boolean))].map((d) => `${d}/node_modules`);
  const leftOutNote = leftOut.length
    ? [`left out of the gates, since they change files or never end: ${leftOut.map((x) => `${x.script} in ${x.source} (${x.text})`).join(', ')}. Add a form that only checks yourself.`]
    : [];
  return { checks, lists: K.gateLists(checks), links, leftOutNote };
}

/**
 * Writes the CI template to <target>/CI_WORKFLOW unless it exists. Returns a note for the log. o.configFile is the
 * config's absolute path (default: where configHome finds it); the workflow reads it by its repo path (B8-4: with
 * --root .ravenseat it is .ravenseat/queue.config.json, and a root path made CI fail at once).
 */
export function writeCiTemplate(target, o = {}) {
  const to = path.join(target, ...CI_WORKFLOW.split('/'));
  if (fs.existsSync(to)) return `${CI_WORKFLOW}: kept (already there; setup never overwrites a workflow)`;
  const from = path.join(PLUGIN_ROOT, 'templates', 'ci-github.yml');
  if (!fs.existsSync(from)) return `${CI_WORKFLOW}: not written (no template in this install: ${from})`;
  const KK = require('./lib/queueConfig.js');
  const base = KK.config({ root: target }).baseBranch || 'main';
  if (!o.dry) {
    const configFile = o.configFile ?? require('./lib/projectRoot.js').configHome(target).configFile;
    const rel = path.relative(target, configFile).split(path.sep).join('/');
    const text = fs.readFileSync(from, 'utf8').split('__BASE_BRANCH__').join(base).split('__CONFIG_FILE__').join(rel);
    writeOwn(target, to, text);
  }
  const others = (() => {
    try {
      const own = [path.basename(to), path.basename(CI_FULL_WORKFLOW)];
      return fs.readdirSync(path.dirname(to)).filter((f) => /\.ya?ml$/i.test(f) && !own.includes(f));
    } catch {
      return [];
    }
  })();
  const twice = others.length ? `; you already have ${others.join(', ')}: check that they do not run the same checks twice` : '';
  return `${CI_WORKFLOW}: written (runs gates.quick on push to ${base} and on pull requests; add your runtime setup step)${twice}`;
}

/**
 * CI-FULL-1: the full-gate workflow (gates.full on a push to batch/**) and its name in push.ciProofWorkflows, so the CI
 * proof (push.ciProof) only has to be turned on. Never turns it on: with push.ciProof already on, filling an empty list
 * would do that in effect, so then the list is the owner's too. An existing workflow file and a non-empty list are kept.
 * No github.com remote (another host, none yet, or git cannot say): nothing is written. Returns the notes.
 */
export function writeCiProof(target, o = {}) {
  const KK = require('./lib/queueConfig.js');
  const configFile = o.configFile ?? require('./lib/projectRoot.js').configHome(target).configFile;
  const { own, error } = KK.readConfigFile(configFile);
  if (error) return [`${CI_FULL_WORKFLOW}: not written (${path.basename(configFile)} cannot be read: ${error.message})`];
  const remote = typeof own.remote === 'string' && own.remote ? own.remote : 'origin';
  const url = require('./lib/repoVisibility.js').remoteUrlOf(target, remote);
  if (!require('./lib/cloudSetup.js').isGitHubRemote(url))
    return [`${CI_FULL_WORKFLOW}: not written, and nothing set for the CI proof (the remote ${remote} is ${url ? 'not on github.com' : 'not set'}; run setup --ci again when it is on GitHub)`];

  const notes = [];
  const to = path.join(target, ...CI_FULL_WORKFLOW.split('/'));
  if (fs.existsSync(to)) {
    notes.push(`${CI_FULL_WORKFLOW}: kept (already there; setup never overwrites a workflow)`);
    // The proof looks runs up by workflow name, so a kept file with another name is not one setup can put in the list.
    if (!new RegExp(`^name:\\s*(["']?)${CI_FULL_NAME}\\1\\s*(#.*)?$`, 'm').test(fs.readFileSync(to, 'utf8')))
      return [...notes, `push.ciProofWorkflows: not changed (that file is not named ${CI_FULL_NAME})`];
  } else {
    const from = path.join(PLUGIN_ROOT, 'templates', 'ci-full-github.yml');
    if (!fs.existsSync(from)) return [`${CI_FULL_WORKFLOW}: not written (no template in this install: ${from})`];
    if (!o.dry) {
      const rel = path.relative(target, configFile).split(path.sep).join('/');
      writeOwn(target, to, fs.readFileSync(from, 'utf8').split('__CONFIG_FILE__').join(rel));
    }
    notes.push(`${CI_FULL_WORKFLOW}: written (runs gates.full on a push to batch/**; add your runtime setup step)`);
  }

  const list = own.push?.ciProofWorkflows;
  const next = 'Next, for the CI proof: turn on push.ciProof yourself (ravenseat settings set push.ciProof on; it needs your confirmation)';
  if (list != null && !(Array.isArray(list) && list.length === 0)) {
    if (Array.isArray(list) && list.includes(CI_FULL_NAME)) notes.push(`push.ciProofWorkflows: already names ${CI_FULL_NAME}`);
    else notes.push(`push.ciProofWorkflows: kept (${JSON.stringify(list)}); add ${CI_FULL_NAME} to it yourself if this workflow is to prove a push`);
    if (own.push.ciProof !== true) notes.push(next);
    return notes;
  }
  if (own.push?.ciProof === true)
    return [...notes, `push.ciProofWorkflows: left empty, since push.ciProof is already on and a name there starts the CI proof; add ${CI_FULL_NAME} to it yourself (it needs your confirmation)`];
  if (!o.dry) {
    const segs = ['push', 'ciProofWorkflows'];
    const text = fs.readFileSync(configFile, 'utf8');
    const wanted = JSON.stringify({ ...own, push: { ...own.push, ciProofWorkflows: [CI_FULL_NAME] } });
    // An empty list is replaced in place (setJsonText writes the whole file out again for a list); a missing key is added.
    const inPlace = setJsonValue(text, segs[1], [CI_FULL_NAME]);
    const same = JSON.stringify(KK.parseConfigText(inPlace)) === wanted;
    writeOwn(target, configFile, same ? inPlace : require('./lib/settingsView.js').setJsonText(text, segs, [CI_FULL_NAME]));
  }
  return [...notes, `push.ciProofWorkflows: set to ["${CI_FULL_NAME}"] (it was empty)`, next];
}

/** The setup record, <dataFolder>/setup.json. QUEUE_FOLDER overrides the folder, as for queue.mjs. */
export function setupRecordFile(target, dataFolder) {
  const KK = require('./lib/queueConfig.js');
  const folder = process.env.QUEUE_FOLDER ?? path.join(target, dataFolder ?? KK.config({ root: target }).dataFolder);
  return path.join(folder, 'setup.json');
}

/**
 * Runs `fn`, which may write the project file `to`, and records the new text as setup's own (for --undo), but only when the
 * file was not there or was still as setup wrote it: a file the user changed stays theirs.
 */
function asOwn(target, to, fn) {
  const SU = require('./lib/setupUndo.js');
  const data = path.dirname(setupRecordFile(target));
  const name = path.relative(target, to).split(path.sep).join('/');
  const ours = !fs.existsSync(to) || SU.isOwn(target, data, name);
  const out = fn();
  if (ours && fs.existsSync(to)) SU.recordOwn(data, name, fs.readFileSync(to, 'utf8'));
  return out;
}

/** Writes one project file of setup's own (asOwn), with its folder. */
function writeOwn(target, to, text) {
  asOwn(target, to, () => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  });
}

/** The setup record as an object, or {} when it is missing or unreadable. */
function readSetupRecordObject(target) {
  try {
    const r = require('./lib/stateFile.js').parseJson(fs.readFileSync(setupRecordFile(target), 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {}; // error-ignored: no record yet
  }
}

/**
 * Should plain `--settings` write the personal .claude/settings.local.json? (IN-13 #2.) Yes when an earlier setup
 * chose local (the record's `settings: 'local'`), or when settings.local.json already holds a recommended key and the
 * shared settings.json holds none. WHY: an owner who kept Ravenseat local ran the chat setup, and the board's
 * `setup --settings` would have written the same values into the committed settings.json.
 * Friction: none; the shared file stays the default when neither holds, and the note names the file used. No setting:
 * it follows the owner's own earlier choice (`--settings local` stays the explicit way to choose it).
 * @returns {{ local: boolean, why: string|null }}
 */
export function settingsChoice(target) {
  if (readSetupRecordObject(target).settings === 'local') return { local: true, why: 'local was chosen in an earlier setup' };
  const read = (name) => {
    try {
      return require('./lib/stateFile.js').parseJson(fs.readFileSync(path.join(target, '.claude', name), 'utf8')) ?? {};
    } catch {
      return {}; // error-ignored: missing or unreadable counts as setting nothing; mergeSettings names a broken file
    }
  };
  const fresh = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8'));
  // The status line always goes to the local file, so it says nothing about the choice. Nor does `permissions`
  // (HOOK-FAILCLOSED-1 M1): Claude Code writes the owner's own permissions.allow into settings.local.json, so a local
  // permissions key says nothing about where the owner keeps Ravenseat's settings.
  const keys = Object.keys(fresh).filter((k) => !k.startsWith('_') && !k.startsWith('$') && !['hooks', 'statusLine', 'permissions'].includes(k));
  const local = read('settings.local.json');
  const shared = read('settings.json');
  if (keys.some((k) => local[k] !== undefined) && !keys.some((k) => shared[k] !== undefined))
    return { local: true, why: 'the recommended settings are already there' };
  return { local: false, why: null };
}

/**
 * Keeps in the setup record which plain settings setup wrote (`written`: per settings file, 'local' or 'shared', names such
 * as autoCompactWindow and env.X), so an upgrade can tell one the user removed from a new one (mergeSettings), and in
 * `added` the ones that were not there before, with the value, which --undo may take away. Returns a note when it could
 * not be written, else null.
 */
function recordWritten(target, which, names, added) {
  const file = setupRecordFile(target);
  try {
    const was = readSetupRecordObject(target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const all = { ...was.added, [which]: { ...was.added?.[which], ...added } };
    fs.writeFileSync(file, JSON.stringify({ ...was, written: { ...was.written, [which]: names }, added: all }, null, 2) + '\n');
    return null;
  } catch (e) {
    return `setup record: could not write ${path.basename(file)} (${e.message}), so a setting you remove may come back at the next upgrade`;
  }
}

/**
 * Writes { pluginVersion, at, settings?, written?, added? } to setupRecordFile(target); the last two (recordWritten) are kept.
 * Only when the plugin manifest exists (a plugin install). `o.settings` ('local' | 'shared') is the settings file this setup used; without it (`--record`, a plain
 * setup) the earlier value is kept. `o.dataFolder`: the data folder of a new config, which --dry has not written yet.
 * Returns a note for the log, or null.
 */
export function recordSetupVersion(target, o = {}) {
  let version = null;
  try {
    version = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
  if (!version) return null;
  const file = setupRecordFile(target, o.dataFolder);
  const rel = path.relative(target, file).split(path.sep).join('/');
  if (!o.dry) {
    try {
      const was = readSetupRecordObject(target);
      const settings = o.settings ?? was.settings;
      const rec = { pluginVersion: version, at: new Date().toISOString(), ...(settings === 'local' || settings === 'shared' ? { settings } : {}), ...(was.written ? { written: was.written } : {}), ...(was.added ? { added: was.added } : {}) };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
    } catch (e) {
      return `setup record: could not write ${rel} (${e.message})`;
    }
  }
  return `setup record: plugin ${version} (${rel})`;
}

/** The record of the deny rules setup added (HOOK-FAILCLOSED-1 M2): <dataFolder>/permissions-deny-managed.json. */
export function denyRecordFile(target) {
  return path.join(path.dirname(setupRecordFile(target)), 'permissions-deny-managed.json');
}

/**
 * HOOK-FAILCLOSED-1 (M2): the shipped permissions.deny rules (settings.queue.json, a second layer under the push guard)
 * join the project's own deny list as a union, also when the project already has one: no duplicates, the owner's rules
 * keep their place, ours are appended. Setup records the rules it added in denyRecordFile (like permissions-managed.json
 * for the allow rules), so a rule a later plugin no longer ships is taken out again; a rule the file already had is the
 * owner's, never recorded and never removed. A deny that is not a list is left alone with a note. Changes `existing`
 * (the settings object mergeSettings writes) only with o.keys; adds to `wanted` and `changes`. Returns true when it
 * changed `existing`.
 */
function mergeDeny(target, fresh, existing, sharedFile, o, wanted, changes) {
  const ship = Array.isArray(fresh.permissions?.deny) ? fresh.permissions.deny.filter((r) => typeof r === 'string') : [];
  const recordPath = denyRecordFile(target);
  let recorded = [];
  try {
    const r = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    if (Array.isArray(r?.deny)) recorded = r.deny.filter((x) => typeof x === 'string');
  } catch {
    // error-ignored: no record yet means nothing of ours to take out
  }
  const own = existing.permissions;
  if (own !== undefined && (typeof own !== 'object' || own === null || Array.isArray(own) || (own.deny !== undefined && !Array.isArray(own.deny)))) {
    if (ship.length) changes.push('permissions.deny: not a list in this file; not changed');
    return;
  }
  const list = Array.isArray(own?.deny) ? own.deny : [];
  const sharedDeny = Array.isArray(sharedFile.permissions?.deny) ? sharedFile.permissions.deny : [];
  const present = new Set([...list, ...sharedDeny]);
  const stale = recorded.filter((r) => !ship.includes(r) && list.includes(r));
  const add = ship.filter((r) => !present.has(r));
  if (!add.length && !stale.length) return;
  if (add.length) wanted.push(`permissions.deny+=${JSON.stringify(add)}`);
  if (stale.length) changes.push(`${o.keys ? 'removed' : 'would remove'} permissions.deny rules no longer shipped: ${stale.join(', ')}`);
  if (!o.keys) return;
  const next = [...list.filter((r) => !stale.includes(r)), ...add];
  const keep = recorded.filter((r) => ship.includes(r) && list.includes(r));
  if (!o.dry) {
    try {
      fs.mkdirSync(path.dirname(recordPath), { recursive: true });
      fs.writeFileSync(recordPath, JSON.stringify({ version: 1, deny: [...new Set([...keep, ...add])] }, null, 2) + '\n');
    } catch (e) {
      changes.push(`permissions.deny: could not write ${path.basename(recordPath)} (${e.message}); not changed`);
      return;
    }
  }
  existing.permissions = { ...(own ?? {}), deny: next };
  return true;
}

/**
 * HOOK-MERGE-2: the queue hook entries earlier versions of settings.queue.json shipped and the current one does not.
 * mergeSettings only adds, so without this list a vendored install kept them: extra node starts, a shape deny shown
 * twice, a permission prompt counted twice. HOOK-MERGE-1 folded hook-prompt-shape.mjs into the push guard,
 * hook-effort.mjs into hook-context.mjs and hook-approval-wait.mjs into hook-dialog-alert.mjs (any event), and moved
 * hook-owner-first.mjs off its '*' group onto every non-shell tool; SCAN-HOOK-1 moved it on to the three tools it
 * answers. The line also moves it out of a group with the project's own hooks. An entry is the queue's own by its script
 * (scripts/orchestrator/hook-x.mjs), so the project's own hooks never match. Add a line when a later version retires
 * or re-matches a hook.
 * @type {readonly {script: string, event?: string, matcher?: string}[]}
 */
export const RETIRED_HOOKS = Object.freeze([
  { script: 'hook-prompt-shape.mjs' },
  { script: 'hook-effort.mjs' },
  { script: 'hook-approval-wait.mjs' },
  { script: 'hook-owner-first.mjs', event: 'PreToolUse', matcher: '*' },
  { script: 'hook-owner-first.mjs', event: 'PreToolUse', matcher: '^(?!(?:Bash|PowerShell|Monitor)$).*' },
]);

/**
 * Takes the RETIRED_HOOKS entries out of a settings `hooks` object, in place. Only the retired hook leaves its group:
 * the project's own hooks in the same group stay, and a group (or event) left empty is dropped. `hookKey` gives the
 * queue script a hook runs (hook-x.mjs). Returns the change notes ("hook removed (retired): <event> <script>").
 */
export function removeRetiredHooks(hooks, hookKey, retired = RETIRED_HOOKS) {
  const notes = [];
  if (!hooks || typeof hooks !== 'object') return notes;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    let changed = false;
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const out = g.hooks.filter((h) => {
        const script = hookKey(h);
        const gone = retired.some((r) => r.script === script && (r.event === undefined || r.event === event) && (r.matcher === undefined || r.matcher === (g.matcher ?? '')));
        if (gone) notes.push(`hook removed (retired): ${event} ${script}${g.matcher !== undefined ? ` (matcher ${g.matcher})` : ''}`);
        return !gone;
      });
      if (out.length === g.hooks.length) {
        kept.push(g);
        continue;
      }
      changed = true;
      if (out.length) kept.push({ ...g, hooks: out });
    }
    if (!changed) continue;
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  return notes;
}

/**
 * Is a status line the queue's own (it runs scripts/orchestrator/statusline.mjs)? Backslashes count as slashes
 * (B7-UPGRADE-HOOKS, audit 2.3): a Windows path made setup say "kept your own" while doctor warned about it forever.
 */
const isOurStatusLine = (s) => String(s?.command ?? '').replace(/\\/g, '/').includes('scripts/orchestrator/statusline.mjs');

/** The status line command of the running plugin: its absolute path (a plugin cannot set the status line itself). */
const pluginStatusCommand = (target, dry = false) => require('./lib/upgradeFlow.js').stableStatusCommand({ dataDir: path.dirname(setupRecordFile(target)), projectDir: target, pluginRoot: PLUGIN_ROOT, dry });

/** The matcher of a hook group as compared: none, '' and '*' all mean every tool or source. */
const matcherKey = (m) => (m == null || m === '' || m === '*' ? '*' : String(m));

/**
 * Merges settings.queue.json into <target>/.claude/settings.json: missing keys are added, existing values are kept, and
 * hooks (only with `hooks`) are added when the same command is not there yet. Without `keys` the keys are only listed.
 */
export function mergeSettings(target, o = {}) {
  const fresh = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'settings.queue.json'), 'utf8'));
  const localPath = path.join(target, '.claude', 'settings.local.json');
  // --settings local (IN-2b, o.local; not for the vendored install, whose hooks belong in the shared file): every key
  // goes to the personal settings.local.json, for someone who keeps Ravenseat out of the shared files. The shared
  // settings.json is then only read, so a key it already sets is not added again. A setup flag, not a setting.
  const inLocal = !!o.local && !o.hooks;
  const settingsPath = inLocal ? localPath : path.join(target, '.claude', 'settings.json');
  const fileName = inLocal ? '.claude/settings.local.json' : '.claude/settings.json';
  const readJson = (file) => (fs.existsSync(file) ? require('./lib/stateFile.js').parseJson(fs.readFileSync(file, 'utf8')) : {});
  let existing = {};
  try {
    existing = readJson(settingsPath);
  } catch (e) {
    return [`${fileName}: could not read it as JSON (${e.message}); not changed`];
  }
  let sharedFile = {};
  if (inLocal) {
    try {
      sharedFile = readJson(path.join(target, '.claude', 'settings.json'));
    } catch {
      // error-ignored: an unreadable shared file sets nothing, so every key is offered for the local file
    }
  }
  const changes = [];
  const wanted = [];
  // statusLine (statusline.mjs): a plugin cannot set it, and $CLAUDE_PLUGIN_ROOT is not expanded in project settings,
  // so a plugin install writes the plugin's absolute path. That path holds the user name and the plugin version, so it
  // goes in .claude/settings.local.json (personal, not committed), and one left in settings.json by an earlier setup
  // moves there. A status line that is already ours (it runs scripts/orchestrator/statusline.mjs) is refreshed. Someone
  // else's is kept untouched (no subkeys merged into it).
  const isOurs = isOurStatusLine;
  if (fresh.statusLine && !o.hooks) {
    // In local mode the local file is `existing` itself, written once at the end.
    let local = inLocal ? existing : null;
    if (!inLocal) {
      try {
        local = readJson(localPath);
      } catch (e) {
        changes.push(`.claude/settings.local.json: could not read it as JSON (${e.message}); status line not set`);
      }
    }
    const shared = inLocal ? sharedFile.statusLine : existing.statusLine;
    const own = local?.statusLine;
    if (!local) {
      /* said above */
    } else if ((shared !== undefined && !isOurs(shared)) || (own !== undefined && !isOurs(own))) {
      changes.push('statusLine: kept your own (the queue status line is scripts/orchestrator/statusline.mjs)');
    } else {
      const command = pluginStatusCommand(target, o.dry);
      // In local mode the shared file is left as it is; the local status line wins over it.
      if (own?.command !== command || (!inLocal && shared !== undefined)) {
        wanted.push(`statusLine=${command} (in .claude/settings.local.json)`);
        if (o.keys) {
          local.statusLine = { ...fresh.statusLine, ...shared, ...own, command };
          if (!inLocal) {
            delete existing.statusLine;
            if (!o.dry) {
              fs.mkdirSync(path.dirname(localPath), { recursive: true });
              fs.writeFileSync(localPath, JSON.stringify(local, null, 2) + '\n');
            }
          }
        }
      }
    }
  } else if (fresh.statusLine) {
    const ours = { ...fresh.statusLine };
    const own = existing.statusLine;
    if (own === undefined) {
      wanted.push(`statusLine=${ours.command}`);
      if (o.keys) existing.statusLine = ours;
    } else if (isOurs(own)) {
      if (own.command !== ours.command) {
        wanted.push(`statusLine=${ours.command} (refreshed)`);
        if (o.keys) existing.statusLine = { ...own, command: ours.command };
      }
    } else changes.push('statusLine: kept your own (the queue status line is scripts/orchestrator/statusline.mjs)');
  }
  // B7-UPGRADE-HOOKS (audit 2.2): whether this file must be written is a flag set where it changes, never read back
  // from the wording of the notes (a guard timeout raise was printed but never written).
  const denyChanged = mergeDeny(target, fresh, existing, sharedFile, o, wanted, changes) === true;
  let hooksChanged = false;
  // SCAN-SETUP-1 (H3): a plain setting the setup record says setup wrote to this file, and that is gone now, was removed by
  // the user and stays out. A file that is gone altogether is not that: it is written as new. The deny rules are always
  // added again (mergeDeny).
  const recordedNow = o.hooks ? [] : (readSetupRecordObject(target).written?.[inLocal ? 'local' : 'shared'] ?? []);
  const wrote = new Set(Array.isArray(recordedNow) ? recordedNow : []);
  const known = wrote.size;
  const fileThere = fs.existsSync(settingsPath);
  const added = {}; // what this run puts in, with its value (recordWritten)
  const removed = [];
  const isRemoved = (name) => fileThere && wrote.has(name) && removed.push(name) > 0;
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const [key, val] of Object.entries(fresh)) {
    if (key.startsWith('_') || key.startsWith('$') || key === 'hooks' || key === 'statusLine' || key === 'permissions') continue; // comments; hooks below; permissions in mergeDeny
    // A key counts as set when this file or (local mode) the shared file sets it.
    const set = existing[key] !== undefined ? existing[key] : sharedFile[key];
    if (plain(val) && (set === undefined || plain(set))) {
      for (const [k, v] of Object.entries(val)) {
        const name = `${key}.${k}`;
        if (existing[key]?.[k] === undefined && sharedFile[key]?.[k] === undefined) {
          if (isRemoved(name)) continue;
          wanted.push(`${name}=${JSON.stringify(v)}`);
          if (o.keys) (existing[key] ??= {})[k] = added[name] = v;
        }
        // The shipped value in this file counts as written by setup, also from before the record had this list.
        if (existing[key]?.[k] === v) wrote.add(name);
      }
    } else if (set === undefined) {
      if (isRemoved(key)) continue;
      wanted.push(`${key}=${JSON.stringify(val)}`);
      if (o.keys) existing[key] = added[key] = val;
    }
    if (!plain(val) && existing[key] === val) wrote.add(key);
  }
  if (removed.length) changes.push(`left out, since you removed it: ${removed.join(', ')} (add it by hand to have it again)`);
  if (wanted.length) changes.push(o.keys ? `added ${wanted.join(', ')}` : `recommended, not set (use --settings, or --settings local for .claude/settings.local.json): ${wanted.join(', ')}`);
  if (o.hooks) {
    // A hook is identified by the queue script it runs (hook-x.mjs), whether it is written in shell form
    // (`command` is the whole command line) or in exec form (`command` is "node" and the script is in `args`).
    // Other hooks (the project's own) are identified by command + args.
    const hookKey = (h) => {
      const line = [h?.command ?? '', ...(Array.isArray(h?.args) ? h.args : [])].join(' ').replace(/\\/g, '/');
      return /scripts\/orchestrator\/(hook-[\w-]+\.mjs)/.exec(line)?.[1] ?? JSON.stringify([h?.command, h?.args ?? null]);
    };
    const keys = (groups) => new Set((groups ?? []).flatMap((g) => (g.hooks ?? []).map(hookKey)));
    existing.hooks = existing.hooks ?? {};
    // Older installs wrote shell form: relative paths (`node scripts/orchestrator/hook-x.mjs`, which break when the
    // session's working directory is not the project root) or `node "$CLAUDE_PROJECT_DIR/scripts/orchestrator/hook-x.mjs"`.
    // Rewrite both to exec form (command "node", the script in args): no shell is started, which on Windows saves the
    // Git Bash start on every call. Only our own exact command lines are rewritten; the other fields (timeout) stay.
    const OLD = /^node (?:scripts\/orchestrator\/|"\$\{?CLAUDE_PROJECT_DIR\}?\/scripts\/orchestrator\/)(hook-[\w-]+\.mjs)"?$/;
    for (const groups of Object.values(existing.hooks))
      for (const g of groups ?? [])
        for (const h of g.hooks ?? []) {
          if (h.args !== undefined) continue; // already exec form
          const m = OLD.exec(h.command ?? '');
          if (!m) continue;
          h.command = 'node';
          h.args = [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${m[1]}`];
          changes.push(`hook made exec form: ${m[1]}`);
          hooksChanged = true;
        }
    // HOOK-MERGE-2: hook entries a later plugin no longer ships are taken out (RETIRED_HOOKS), before the shipped ones
    // are added, so a re-matched hook (owner-first) gets its new group instead of counting as there.
    const retired = removeRetiredHooks(existing.hooks, hookKey);
    if (retired.length) hooksChanged = true;
    changes.push(...retired);
    const isQueueHook = (h) => /^hook-[\w-]+\.mjs$/.test(hookKey(h));
    for (const [event, groups] of Object.entries(fresh.hooks ?? {})) {
      const list = (existing.hooks[event] = existing.hooks[event] ?? []);
      const there = keys(list);
      for (const g of groups) {
        const added = (g.hooks ?? []).filter((h) => !there.has(hookKey(h)));
        // B7-UPGRADE-HOOKS (audit 2.2): a hook already there keeps the matcher it was written with, so a widened one
        // (PowerShell|Monitor, NotebookEdit) never reached an older install. A group of only queue hooks that this
        // shipped group also holds takes the shipped matcher; a group with the project's own hooks in it is kept.
        const shipped = new Set((g.hooks ?? []).map(hookKey));
        for (const eg of list) {
          if (!eg || !Array.isArray(eg.hooks) || !eg.hooks.length || matcherKey(eg.matcher) === matcherKey(g.matcher)) continue;
          if (!eg.hooks.some((h) => shipped.has(hookKey(h)) && isQueueHook(h))) continue;
          if (!eg.hooks.every((h) => isQueueHook(h) && shipped.has(hookKey(h)))) {
            changes.push(`hook ${event} matcher kept (${eg.matcher ?? '*'}; the group also holds hooks of your own; the plugin's is ${g.matcher ?? '*'})`);
            continue;
          }
          changes.push(`hook ${event} matcher ${eg.matcher ?? '*'} to ${g.matcher ?? '*'}: ${eg.hooks.map(hookKey).join(', ')}`);
          if (g.matcher === undefined) delete eg.matcher;
          else eg.matcher = g.matcher;
          hooksChanged = true;
        }
        if (!added.length) continue;
        list.push({ ...g, hooks: added });
        changes.push(`hook ${event}: ${added.map(hookKey).join(', ')}`);
        hooksChanged = true;
      }
    }
    // HOOK-TIMEOUT: an older install's 10 s guard timeout follows the 25 s budget (raise only, to 30 s); the read guard
    // too since HOOK-FAILCLOSED-1 (c).
    for (const gs of Object.values(existing.hooks))
      for (const g of gs ?? [])
        for (const h of g.hooks ?? [])
          if (/^hook-(?:push|write|read)-guard\.mjs$/.test(hookKey(h)) && typeof h.timeout === 'number' && h.timeout < 30) {
            changes.push(`guard timeout ${h.timeout} s to 30 s: ${hookKey(h)}`);
            h.timeout = 30;
            hooksChanged = true;
          }
    // C2 (lib/hookFailure.js, guards.onHookFailure): the push and write guard's onFailure follows the project's setting,
    // also on an older install whose guard hooks have none. A config that does not read gives the default (block).
    const HF = require('./lib/hookFailure.js');
    let setting = HF.DEFAULT;
    try {
      setting = HF.settingOf(require('./lib/queueConfig.js').config({ root: target }));
    } catch {
      // error-ignored: an unreadable queue.config.json keeps the safe default; doctor names the config itself
    }
    const failing = HF.applyOnFailure(existing.hooks, setting);
    if (failing.length) {
      changes.push(`hook onFailure ${HF.onFailureFor(setting)}: ${failing.join(', ')}`);
      hooksChanged = true;
    }
  }
  const touched = (o.keys && wanted.length > 0) || hooksChanged || denyChanged;
  if (touched && !o.dry) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    // Only the local status line changed: rewriting this file would change nothing but its line endings, and git would
    // then call it modified. A real change keeps the file's line endings.
    const next = JSON.stringify(existing, null, 2) + '\n';
    const before = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;
    if (before == null || before.replace(/\r\n/g, '\n') !== next) {
      if (before != null && !inLocal) require('./lib/setupUndo.js').keepBefore(path.dirname(setupRecordFile(target)), fileName, before);
      fs.writeFileSync(settingsPath, before?.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
    }
  }
  if (o.keys && !o.hooks && !o.dry && (wrote.size > known || Object.keys(added).length)) {
    const note = recordWritten(target, inLocal ? 'local' : 'shared', [...wrote], added);
    if (note) changes.push(note);
  }
  return [`${fileName}: ${changes.length ? changes.join('; ') : 'nothing to add'}`];
}

/** Is this setup.mjs the plugin's (its manifest two folders up), not a vendored copy in a project? */
const runsFromPlugin = () => fs.existsSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'));

/** Writes a settings object back, keeping the file's line endings. */
function writeSettingsFile(file, value) {
  const next = JSON.stringify(value, null, 2) + '\n';
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  fs.writeFileSync(file, before?.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next);
}

/**
 * B7-UPGRADE-HOOKS (audit 1.1): in a plugin install, the queue hooks (scripts/orchestrator/hook-*.mjs) that the
 * project's .claude/settings.json and .claude/settings.local.json still run from an earlier vendored install are taken
 * out, so each hook runs once (from the plugin's hooks file). The project's own hooks stay. ~/.claude/settings.json is
 * the user's file for every project, so it is only named, never changed. Only from the plugin (a vendored copy of this
 * script keeps its hooks), and only from --settings. Returns the notes.
 * Friction: none; it removes double runs. No setting: a duplicate is never wanted.
 */
export function removeLocalHookDuplicates(target, { dry = false, home = os.homedir(), env = process.env } = {}) {
  if (!runsFromPlugin()) return [];
  const SS = require('./lib/setupSources.js');
  const notes = [];
  const dups = SS.localHookDuplicates(target, home, env);
  for (const where of ['.claude/settings.json', '.claude/settings.local.json']) {
    if (!dups.some((d) => !d.user && d.where === where)) continue;
    const file = path.join(target, ...where.split('/'));
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync(file, 'utf8').trimStart()); // trimStart also drops a byte order mark
    } catch (e) {
      notes.push(`${where}: could not read it as JSON (${e.message}); local queue hooks not removed`);
      continue;
    }
    const removed = SS.stripLocalHooks(settings);
    if (!removed.length) continue;
    if (!dry) writeSettingsFile(file, settings);
    notes.push(`${where}: ${dry ? 'would remove' : 'removed'} local queue hook(s) the plugin already runs: ${removed.map((r) => `${r.event} ${r.script}`).join(', ')}`);
  }
  const user = dups.filter((d) => d.user);
  if (user.length)
    notes.push(`${user[0].where} runs queue hook(s) the plugin already runs (${user.map((d) => `${d.event} ${d.script}`).join(', ')}), so they run twice; ` +
      'setup does not change your user settings: remove those entries by hand');
  return notes;
}

/**
 * B7-UPGRADE-HOOKS (audit 2.3): --record also brings a stale queue status line (an older plugin's statusline.mjs path)
 * in .claude/settings.local.json up to the running plugin, so the banner does not go away while the old one runs. Stale means what
 * staleStatusLines (lib/projectFiles.js) says: a clone or pinned-copy path is left alone. Only
 * the command changes; someone else's status line, or none, is left alone. One in the shared settings.json is named
 * with setup --settings (which moves it to the personal file). Returns the notes.
 */
export function refreshStatusLine(target, { dry = false } = {}) {
  if (!runsFromPlugin()) return [];
  const notes = [];
  const command = pluginStatusCommand(target, dry);
  // Only what the board's banner calls stale (staleStatusLines: a plugin-cache path with another version folder); a
  // clone or a pinned copy (.../ravenseat/plugin/scripts/...) is the owner's choice and stays.
  const stale = new Set(require('./lib/projectFiles.js').staleStatusLines(PLUGIN_ROOT, target).map((s) => s.file));
  for (const where of ['.claude/settings.local.json', '.claude/settings.json']) {
    if (!stale.has(where)) continue;
    const file = path.join(target, ...where.split('/'));
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync(file, 'utf8').trimStart()); // trimStart also drops a byte order mark
    } catch {
      continue; // error-ignored: no file (or a broken one) holds no status line to refresh; setup --settings names a broken one
    }
    const s = settings?.statusLine;
    if (!isOurStatusLine(s) || s.command === command) continue;
    if (where === '.claude/settings.json') {
      notes.push(`${where}: the queue status line runs another plugin version; run ravenseat setup --settings (it moves it to .claude/settings.local.json)`);
      continue;
    }
    settings.statusLine = { ...s, command };
    if (!dry) writeSettingsFile(file, settings);
    notes.push(`${where}: statusLine ${dry ? 'would be ' : ''}refreshed to ${command}`);
  }
  return notes;
}

/** The NOTE about copies that still differ from the plugin (the edited ones), with the --update fix (lib/projectFiles.js). */
function staleNote(target) {
  const PF = require('./lib/projectFiles.js');
  const stale = PF.staleFiles(PLUGIN_ROOT, target);
  const message = PF.staleMessage(stale);
  if (message) console.log(`  NOTE: ${message}.\n  ${stale.changed.length ? PF.STALE_FIX : 'Run ravenseat setup again to add the new files.'}`);
}

/**
 * B7-SETUP-PRESETS: `setup --preset <solo|team|unattended> [--dry] [--i-understand --by owner]` (lib/setupPresets.js).
 * Reads the values in force from the target's configuration and queue.json, prints key, old and new value, and (not
 * with dry) writes each changed key through `ravenseat settings set` in the target, the path a hand change takes. A
 * weakening value is skipped with one line unless `confirmed`. `write` replaces the settings set call (tests).
 * Returns { lines, failed }.
 */
export function presetRun(target, { name, dry = false, confirmed = false, write = null, env = process.env } = {}) {
  const SP = require('./lib/setupPresets.js');
  const config = require('./lib/queueConfig.js').config({ root: target });
  const folder = env.QUEUE_FOLDER || path.join(target, config.dataFolder ?? 'scripts/.queue');
  let queue = {};
  try {
    queue = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8').replace(new RegExp('^\\uFEFF'), '')) ?? {};
  } catch {
    queue = {}; // error-ignored: no queue.json yet (a new project) holds no own values; every row reads its default
  }
  const plan = SP.planPreset(name, { config, queue, confirmed });
  const settingsSet = (key, raw, { weak }) => {
    const r = spawnSync(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'settings', 'set', key, raw, ...(weak ? ['--i-understand', '--by', 'owner'] : [])], {
      cwd: target,
      encoding: 'utf8',
      windowsHide: true,
    });
    for (const l of String(r.stdout ?? '').split('\n').filter(Boolean)) console.log(`    ${l}`);
    return { ok: r.status === 0, text: String(r.stderr || r.stdout || r.error?.message || '') };
  };
  return SP.applyPreset(plan, { dry, write: write ?? settingsSet });
}

/**
 * The `setup --preset` arguments, pure: { name, dry, confirmed, target } or { error } (a usage error, exit 2). confirmed
 * needs both --i-understand and `--by owner`; --target without a folder, a stray flag, or no name after --preset (also a
 * flag in its place) is a usage error.
 * @param {string[]} args  process.argv.slice(2)
 */
export function presetArgs(args) {
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const usage = `setup: use ravenseat setup --preset <${require('./lib/setupPresets.js').NAMES.join('|')}> [--dry] [--i-understand --by owner] [--target <dir>]`;
  const other = [...flags].filter((f) => !['--preset', '--target', '--dry', '--i-understand', '--by'].includes(f));
  if (other.length) return { error: `${usage}; run ${other.join(' ')} on its own` };
  const valueOf = (flag) => (args.includes(flag) ? String(args[args.indexOf(flag) + 1] ?? '') : null);
  const name = valueOf('--preset');
  if (!name || name.startsWith('--')) return { error: usage };
  const t = valueOf('--target');
  if (t !== null && (!t || t.startsWith('--'))) return { error: `${usage}; --target needs a folder` };
  const by = (valueOf('--by') ?? '').trim();
  return { name, dry: flags.has('--dry'), confirmed: flags.has('--i-understand') && by === 'owner', target: t === null ? null : path.resolve(t) };
}

/** git in `cwd`, read only: the trimmed output, or null when git failed. */
const gitRead = (cwd) => (args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return !r.error && r.status === 0 ? String(r.stdout).trim() : null;
};

/**
 * PUSH-AUTO-SETUP-1: the lines of the setup question "how do you push?" (lib/setupPresets.js), with a suggestion from the
 * local reflog. [] for a project that has a queue or a chosen push.mode: setup never moves an existing project. `always`
 * (setup --push with no mode) shows it anyway. `later`: a setup run that writes and found a config, so the question was
 * shown before ("owner" is not stored, so nothing else says it was answered). `git` replaces the git reads (tests).
 */
export function pushQuestionFor(target, { always = false, later = false, git = gitRead(target) } = {}) {
  if (later && !always) return [];
  const SP = require('./lib/setupPresets.js');
  const cfg = require('./lib/queueConfig.js').config({ root: target });
  const hasQueue = fs.existsSync(path.join(path.dirname(setupRecordFile(target)), 'queue.json'));
  if (!always && (hasQueue || (cfg.push?.mode ?? 'owner') !== 'owner')) return [];
  // Before the first write there is no config, and setup will write the current branch as the base.
  const current = require('./lib/projectRoot.js').configHome(target).exists ? null : git(['symbolic-ref', '--short', 'HEAD']);
  const base = current || cfg.baseBranch || 'main';
  const remote = cfg.remote || 'origin';
  return SP.pushQuestion({ suggestion: SP.suggestPush(SP.pushHistory({ git, remote, base })), remote, base, production: cfg.productionBranch === base });
}

/** Does the project have a GitHub Actions workflow file? */
function hasWorkflows(target) {
  try {
    return fs.readdirSync(path.join(target, '.github', 'workflows')).some((f) => /\.ya?ml$/i.test(f));
  } catch {
    return false; // error-ignored: no such folder, so no workflow
  }
}

/**
 * `setup --push <mode>`: writes push.mode through `settings set`, which holds the one rule on the owner line, and with
 * per-merge also push.ciWatch github when a workflow is found (else a red CI is never seen and pushes go on). `owner`: the
 * --by, --owner-said and --reading words to pass on; `track`: the track worktree the call stands in (refused); `write`
 * replaces the settings set call (tests). Returns { lines, failed }.
 */
export function pushRun(target, { mode, owner = [], dry = false, track = null, write = null }) {
  if (track) return { lines: [`setup --push cannot be run from inside a track worktree (${track}); ask the owner (ravenseat question). Nothing was changed.`], failed: 1 };
  const cfg = require('./lib/queueConfig.js').config({ root: target });
  const rows = [['push.mode', mode, ...owner]];
  if (mode === 'per-merge' && cfg.push?.ciWatch !== 'github' && hasWorkflows(target)) rows.push(['push.ciWatch', 'github']);
  if (dry) return { lines: rows.map(([key, value]) => `[DRY] would set ${key} ${value}`), failed: 0 };
  const settingsSet = (...words) => {
    const r = spawnSync(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'settings', 'set', ...words], { cwd: target, encoding: 'utf8', windowsHide: true });
    return { ok: r.status === 0, text: String((r.status === 0 ? r.stdout : r.stderr || r.stdout) || r.error?.message || '').trim() };
  };
  const lines = [];
  for (const row of rows) {
    const out = (write ?? settingsSet)(...row);
    lines.push(out.text || `${row[0]} = ${row[1]}`);
    if (out.ok) continue;
    // Never per-merge without the CI watch it was to come with: the mode goes back (towards owner needs no line).
    const old = require('./lib/setupPresets.js').PUSH_MODES.includes(cfg.push?.mode) ? cfg.push.mode : 'owner';
    if (row[0] === 'push.ciWatch' && old !== mode)
      lines.push(
        (write ?? settingsSet)('push.mode', old).ok
          ? `push.ciWatch could not be turned on, so push.mode is ${old} again.`
          : `push.ciWatch could not be turned on, and push.mode could not be set back: it is ${mode} now, with no CI watch. Set it by hand: ravenseat settings set push.mode ${old}`,
      );
    return { lines, failed: 1 };
  }
  return { lines, failed: 0 };
}

/** The `setup --push` arguments, pure: { mode (null: show the question), owner, dry, target } or { error } (exit 2). */
export function pushArgs(argv) {
  const { args, raw, reading } = require('./lib/approval/ownerSaid.js').splitSaid(argv);
  const { PUSH_MODES } = require('./lib/setupPresets.js');
  const usage = `setup: use ravenseat setup --push [${PUSH_MODES.join('|')}] [--by owner --owner-said "<their line>"] [--dry] [--target <dir>]`;
  const other = args.filter((x) => x.startsWith('--') && !['--push', '--by', '--dry', '--target'].includes(x));
  if (other.length) return { error: `${usage}; run ${other.join(' ')} on its own` };
  const valueOf = (flag) => {
    const v = args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
    return v == null || v.startsWith('--') ? null : v;
  };
  const mode = valueOf('--push');
  if (mode !== null && !PUSH_MODES.includes(mode)) return { error: usage };
  const target = valueOf('--target');
  if (args.includes('--target') && !target) return { error: `${usage}; --target needs a folder` };
  const by = valueOf('--by');
  const owner = [...(by ? ['--by', by] : []), ...(raw ? ['--owner-said', raw] : []), ...(reading ? ['--reading', reading] : [])];
  return { mode, owner, dry: args.includes('--dry'), target: target ? path.resolve(target) : null };
}

/** The linked worktree (a track's) the call stands in, as its folder, or null. */
function linkedWorktree() {
  const PR = require('./lib/projectRoot.js');
  const here = PR.gitTree(process.cwd());
  return here && !PR.samePath(here.top, here.main) ? here.top : null;
}

/** The exit code of a preset run: 1 when a write failed or the preset is unknown, else 0. */
export const presetExit = (out) => (out?.failed ? 1 : 0);

/**
 * The project files a client's setup writes in a project that has no queue.config.json yet (SELF-SETUP-1), so one command is
 * enough without Claude Code: setupProject's own (config, rules, docs, .gitignore, the records in the data folder), nothing
 * for .claude/. Null when the project has its config: a plain `ravenseat setup` brings those up to date.
 *   names()  what a write would make or change, relative to the project
 *   write()  does it: { files: [{ file, before, after }], folders } for the client's backup and undo; before is null for a new
 *            file, and folders are the ones it made. A write that stops halfway is taken back.
 */
function projectFiles(root, onTips = () => {}) {
  const { configHome } = require('./lib/projectRoot.js');
  if (configHome(root).exists) return null;
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null);
  const places = () => {
    const data = path.dirname(setupRecordFile(root));
    const inside = (dir, o) => (fs.existsSync(dir) ? fs.readdirSync(dir, o).map((name) => path.join(dir, name)).filter((p) => fs.statSync(p).isFile()) : []);
    const all = [configHome(root).configFile, ...copyPairs(root).map(([, to]) => to), path.join(root, '.gitignore'), ...inside(data), ...inside(path.join(data, 'setup-base'), { recursive: true })];
    return all.filter((p) => !rel(p).startsWith('../') && !path.isAbsolute(rel(p))); // QUEUE_FOLDER can name one outside
  };
  return {
    names() {
      const log = setupProject({ target: root, dry: true });
      return [...log.copied, ...log.refreshed, ...(log.notes.includes('.gitignore: unchanged') ? [] : ['.gitignore'])];
    },
    write() {
      const old = new Map(places().map((p) => [p, read(p)]));
      const there = new Set(['']); // the folders on the way that are there already
      for (const p of old.keys()) for (let d = path.dirname(p); rel(d); d = path.dirname(d)) if (fs.existsSync(d)) there.add(rel(d));
      const made = () => {
        const files = places().map((p) => ({ file: rel(p), before: old.get(p) ?? null, after: read(p) })).filter((f) => f.after && !f.before?.equals(f.after));
        const folders = new Set(files.flatMap(({ file }) => file.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))));
        return { files, folders: [...folders].filter((d) => !there.has(d)) };
      };
      try {
        // Codex's setup prints no notes, so a .gitignore that cannot be written stops it here and is said.
        const log = setupProject({ target: root, client: true });
        if (log.ignoreFailed) throw new Error(log.notes.find((n) => n.startsWith('.gitignore: ')));
        onTips(log.tips);
      } catch (e) {
        require('./lib/clients/codex/setupApply.js').takeBack(root, made());
        throw e;
      }
      return made();
    },
  };
}

/**
 * `setup --client codex|antigravity`: the client's own setup, a dry run unless --apply (CODEX-HOST-SETUP-1: Codex gets
 * its hook file in the user's Codex folder, and a new project its queue files, projectFiles; AGY-HOST-SETUP-1: Antigravity gets
 * its plugin in the project's .agents). No setting comes first. An --apply is the owner's: the command line asks
 * lib/approval/hostOwner.js first. A client with nothing to set up (`install` in clients/table.js) gets one line. An --apply that went well asks the same question as a plain setup about what is off, the
 * backup first (setupTips, once), above the client's closing lines: the next step stays last. Returns the exit code.
 */
export function clientSetup({ args, out = console.log, err = console.error, ...o }) {
  const CXS = require('./lib/clients/codex/setupApply.js');
  const { CLIENTS } = require('./lib/clients/table.js');
  const asked = String(args[args.indexOf('--client') + 1] ?? '').toLowerCase();
  if (Object.hasOwn(CLIENTS, asked) && CLIENTS[asked].install) {
    const { name, install, signInWith } = CLIENTS[asked];
    out(`${name} needs no setup, and it cannot lead the queue. Install it with ${install}, sign in with ${signInWith}, then choose it: ravenseat route.`);
    return 0;
  }
  let tips = null; // the ones setupProject gave (and recorded) for a new project
  const files = (root) => projectFiles(root, (t) => (tips = t));
  const closing = []; // from the approval in Codex or the next step on
  const say = (l) => (closing.length || /^(?:In Codex|Next): /.test(l) ? closing.push(l) : out(l));
  const code = CXS.handles(args) ? CXS.cli({ args, out: say, err, projectFiles: files, ...o }) : antigravitySetup({ args, out: say, err, ...o });
  if (code === 0 && args.includes('--apply') && !args.includes('--undo') && !args.includes('--dry'))
    for (const l of tips ?? setupTips(o.projectRoot, { client: true })) out(l);
  for (const l of closing) out(l);
  return code;
}

/**
 * Antigravity's setup, with .gitignore first (IGNORE-LINES-1): the package it builds and the backups name folders on this
 * machine. --apply writes the lines before the build; without it the package is built in a temp folder that is removed
 * again, so the project is left as it was. The undo leaves the lines: the data folder and the backups in it stay.
 */
function antigravitySetup({ args, out, err, ...o }) {
  const folder = path.resolve(o.projectRoot, o.dataFolder);
  const ignore = (dry) => ignoreQueueFiles(o.projectRoot, require('./lib/queueConfig.js').config({ root: o.projectRoot }), folder, { dry });
  let temp = null;
  const buildRoot = ({ apply }) => {
    const r = ignore(!apply);
    if (apply) {
      if (r) out(r.note);
      return null;
    }
    if (r?.failed) out(`[DRY] ${r.note}`);
    else if (r?.added.length) out(`[DRY] .gitignore: would add ${r.added.join(' ')}`);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-antigravity-'));
    return temp;
  };
  try {
    const code = require('./lib/clients/antigravity/packageBuild.js').cli({ args, out, err, buildRoot, ...o });
    const file = path.join(o.projectRoot, '.gitignore');
    const has = () => fs.statSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file, 'utf8').split(/\r?\n/).includes(GITIGNORE_LINES[0]);
    if (code === 0 && args.includes('--undo') && has()) out(`.gitignore: Ravenseat's lines stay, because the data folder stays (${folder}).`);
    return code;
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** `setup --undo` without --client: Claude Code's setup taken away again (lib/setupUndo.js cli). Returns the exit code. */
export const undoSetup = (o) => require('./lib/setupUndo.js').cli({ pluginRoot: PLUGIN_ROOT, setupRecordFile, copyPairs, extra: [CI_WORKFLOW, CI_FULL_WORKFLOW], ...o });

/**
 * The project `--target` names, as the owner check asks about its recorded host ({ folder, cwd }), or null without one. A
 * --target with no folder is a usage error further on.
 */
export function ownerTarget(args) {
  const dir = args.includes('--target') ? args[args.indexOf('--target') + 1] : null;
  if (!dir || dir.startsWith('--')) return null;
  const cwd = path.resolve(dir);
  return { cwd, folder: path.dirname(setupRecordFile(cwd)) };
}

// ---- command line (not when imported by install.mjs) ----
if (require('./lib/projectRoot.js').startedAs(import.meta.url)) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  // HOST-OWNER-1: an owner confirm, or a change of a session's own setup, from under Codex or Antigravity is refused, as in
  // queue.mjs (setup does not run there).
  const refused = require('./lib/approval/hostOwner.js').checkSetup(args, ownerTarget(args));
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
  const i = args.indexOf('--target');
  if (args.includes('--client')) {
    // AUDIT-1812E-AFTER-1: outside a git folder the plain no-project message (never a build in the plugin folder); git
    // runs in the project root with no console window.
    const PRc = require('./lib/projectRoot.js');
    if (PRc.noProjectFolder()) {
      console.error('setup: this folder is not under git yet, so there is no project to set up. The queue needs git: run "git init" and make a first commit, then run setup again.');
      process.exit(2);
    }
    const projectRoot = PRc.roots().main;
    const gitIn = (a) => require('node:child_process').execFileSync('git', a, { encoding: 'utf8', cwd: projectRoot, windowsHide: true });
    const QC = require('./lib/queueConfig.js');
    process.exit(clientSetup({ args, pluginRoot: PLUGIN_ROOT, projectRoot, dataFolder: QC.dataFolder(), git: gitIn }));
  }
  if (flags.has('--undo')) process.exit(undoSetup({ args, track: linkedWorktree() }));
  // PUSH-AUTO-SETUP-1: the push question, or its answer; nothing else of setup runs with it.
  if (flags.has('--push')) {
    const p = pushArgs(args);
    if (p.error) {
      console.error(p.error);
      process.exit(2);
    }
    const dir = p.target ?? require('./lib/projectRoot.js').roots().main;
    const out = p.mode ? asOwn(dir, require('./lib/projectRoot.js').configHome(dir).configFile, () => pushRun(dir, { ...p, track: linkedWorktree() })) : { lines: pushQuestionFor(dir, { always: true }), failed: 0 };
    for (const l of out.lines) (out.failed ? console.error : console.log)(l);
    process.exit(out.failed ? 1 : 0);
  }
  const known = ['--dry', '--overwrite', '--update', '--claude-md', '--settings', '--adopt-permissions', '--ci', '--target', '--data-folder', '--root', '--record', '--upgrade', '--preset', '--i-understand', '--by'];
  const unknown = [...flags].filter((f) => !known.includes(f));
  if (unknown.length) {
    console.error(`setup: unknown option ${unknown.join(' ')}. Use: ravenseat setup [--dry] [--update | --overwrite] [--claude-md [local]] [--settings [local] [--adopt-permissions]] [--ci] [--data-folder <dir>] [--root .ravenseat] [--target <dir>], or ravenseat setup --record, or ravenseat setup --upgrade [--dry] [--target <dir>], or ravenseat setup --preset <solo|team|unattended> [--dry], or ravenseat setup --push [owner|threshold|per-merge], or ravenseat setup --undo [--apply], or ravenseat setup --client codex|antigravity [--apply]`);
    process.exit(2);
  }
  // --adopt-permissions (PERM-5, owner answer Q3): takes the old `Bash(ravenseat <sub>:*)` hand rules under the
  // switches; only with --settings, which writes the rules. A setup flag, not a setting.
  if (flags.has('--adopt-permissions') && !flags.has('--settings')) {
    console.error('setup: --adopt-permissions goes with --settings (it changes the permission rules setup --settings writes): ravenseat setup --settings --adopt-permissions');
    process.exit(2);
  }
  // B7-SETUP-PRESETS: one answer that fills existing keys (presetRun); nothing else of setup runs with it.
  if (flags.has('--preset')) {
    const p = presetArgs(args);
    if (p.error) {
      console.error(p.error);
      process.exit(2);
    }
    const PRp = require('./lib/projectRoot.js');
    const dir = p.target ?? PRp.roots().main;
    const out = asOwn(dir, PRp.configHome(dir).configFile, () => presetRun(dir, p));
    for (const l of out.lines) console.log(l);
    process.exit(presetExit(out));
  }
  if ((flags.has('--i-understand') || flags.has('--by')) && !flags.has('--preset')) {
    console.error('setup: --i-understand --by owner goes with --preset (it confirms a preset value that weakens a guard).');
    process.exit(2);
  }
  if (flags.has('--upgrade')) process.exit(require('./lib/upgradeFlow.js').cli({ args, pluginRoot: PLUGIN_ROOT, steps: { setupProject, mergeSettings, removeLocalHookDuplicates, syncPermissions, settingsChoice, recordSetupVersion, setupRecordFile, copyPairs } }));
  // --record (IN-13 #1): only the setup record (<dataFolder>/setup.json, recordSetupVersion), the unedited copies and a
  // stale queue status line (refreshStatusLine, B7-UPGRADE-HOOKS), nothing else. The last step
  // of /ravenseat:setup and the board's "Record setup" button run it, so a setup done in the chat counts and the
  // "not recorded" notice goes away without `--settings`, which could write the committed settings.json.
  // Friction: none; it writes one small file in the gitignored data folder. A setup flag, not a setting.
  if (flags.has('--record')) {
    const other = [...flags].filter((f) => !['--record', '--target', '--dry'].includes(f));
    if (other.length) {
      console.error(`setup: --record only writes the setup record; run ${other.join(' ')} without it.`);
      process.exit(2);
    }
    const PRr = require('./lib/projectRoot.js');
    if (i < 0 && PRr.noProjectFolder()) {
      console.error('setup: this folder is not under git yet, so there is no project to record setup for.');
      process.exit(2);
    }
    const note = recordSetupVersion(i >= 0 ? path.resolve(args[i + 1]) : PRr.roots().main, { dry: flags.has('--dry') });
    if (!note) {
      console.error('setup: --record needs a plugin install (no plugin manifest here), so there is nothing to record.');
      process.exit(2);
    }
    console.log(`${flags.has('--dry') ? '[DRY] ' : ''}${note}`);
    // IN-21: the board's and the skill's last step also brings the unedited copies up to the plugin (refreshCopy).
    const recTarget = i >= 0 ? path.resolve(args[i + 1]) : PRr.roots().main;
    // B7-UPGRADE-HOOKS (audit 2.3): the record hides the "setup needed" banner, so a stale queue status line is brought
    // up to this plugin here too (only its command; nothing else in the settings files).
    for (const l of refreshStatusLine(recTarget, { dry: flags.has('--dry') })) console.log(`  ${l}`);
    try {
      for (const l of refreshedLines(refreshCopies(recTarget, { dry: flags.has('--dry') }).refreshed, flags.has('--dry'))) console.log(`  ${l}`);
    } catch (e) {
      console.log(`  project copies: not checked (${e.message})`);
    }
    staleNote(recTarget);
    process.exit(note.includes('could not write') ? 1 : 0);
  }
  // --settings local and --claude-md local: the personal files instead of the shared ones (setupProject).
  const localOr = (flag) => (!flags.has(flag) ? false : args[args.indexOf(flag) + 1] === 'local' ? 'local' : true);
  if (flags.has('--update') && flags.has('--overwrite')) {
    console.error('setup: --update merges your copies with the plugin, --overwrite replaces them. Pick one.');
    process.exit(2);
  }
  const PR = require('./lib/projectRoot.js');
  if (i < 0 && PR.noProjectFolder() && flags.has('--dry')) { console.log('[DRY] ' + (gitPrechecks(process.cwd()).line ?? 'Nothing to set up here yet.')); process.exit(0); } else if (i < 0 && PR.noProjectFolder()) {
    console.error('setup: this folder is not under git yet, so there is no project to set up. The queue needs git: run "git init" and make a first commit, then run setup again.');
    process.exit(2);
  }
  const target = i >= 0 ? path.resolve(args[i + 1]) : PR.roots().main;
  // --data-folder <dir>: the data folder of a new queue.config.json (setupProject).
  const d = args.indexOf('--data-folder');
  const dataFolder = d >= 0 ? projectPath(args[d + 1]) : undefined;
  if (d >= 0 && (!dataFolder || args[d + 1].startsWith('--'))) {
    console.error('setup: --data-folder needs a folder inside the project, e.g. --data-folder .ravenseat/data');
    process.exit(2);
  }
  // --root .ravenseat (IN-5): the one-folder layout for a project with no config yet (setupHome).
  const r = args.indexOf('--root');
  const root = r >= 0 ? args[r + 1] : undefined;
  if (r >= 0 && (!root || root.startsWith('--'))) {
    console.error(`setup: --root needs the folder name, --root ${PR.ROOT_FOLDER}`);
    process.exit(2);
  }
  // The repo's visibility, for what reads the cached answer later (the push guard, posts to GitHub, a card with
  // repo-private): asked once a day (lib/repoVisibility.js), with a short time limit; no answer is unknown.
  if (!flags.has('--dry')) {
    try {
      const RV = require('./lib/repoVisibility.js');
      const k = require('./lib/queueConfig.js').config({ root: target });
      const firstData = dataFolder ?? (root != null ? `${PR.ROOT_FOLDER}/data` : undefined);
      if (k.share?.queueData !== true) await RV.current({ folder: path.dirname(setupRecordFile(target, PR.configHome(target).exists ? undefined : firstData)), remoteUrl: RV.remoteUrlOf(target, k.remote) });
    } catch {
      // error-ignored: without an answer the visibility stays unknown
    }
  }
  const later = !flags.has('--dry') && PR.configHome(target).exists; // read before setupProject writes the config
  let log;
  try {
    log = setupProject({
      target,
      dataFolder,
      root,
      dry: flags.has('--dry'),
      overwrite: flags.has('--overwrite'),
      update: flags.has('--update'),
      claudeMd: localOr('--claude-md'),
      settings: localOr('--settings'),
      adoptPermissions: flags.has('--adopt-permissions'),
      ci: flags.has('--ci'),
    });
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  console.log(`${flags.has('--dry') ? '[DRY] ' : ''}Set up the work queue in ${target}`);
  if (log.precheck.line) console.log(`  ${log.precheck.line}`);
  // The scope it runs from, and from user scope one INFO line that project scope is recommended (IN-4,
  // lib/pluginInstall.js scopeLines). Only for a plugin; a vendored copy has no scope. Never stops setup.
  try {
    if (fs.existsSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'))) {
      const PI = require('./lib/pluginInstall.js');
      for (const l of PI.scopeLines(PI.readFacts({ env: process.env, projectDir: target, codeRoot: PLUGIN_ROOT }))) console.log(`  ${l}`);
    }
  } catch {
    // error-ignored: the scope line is information only
  }
  console.log(`  copied: ${log.copied.join(', ') || '-'}`);
  for (const l of refreshedLines(log.refreshed, flags.has('--dry'))) console.log(`  ${l}`);
  if (log.replaced.length) console.log(`  ${flags.has('--dry') ? 'would replace (new content)' : 'replaced'}: ${log.replaced.join(', ')}`);
  if (log.same.length) console.log(`  already up to date: ${log.same.length} file(s)`);
  if (log.skipped.length) console.log(`  kept (already there): ${log.skipped.join(', ')}`);
  // --update (lib/setupMerge.js): what the three-way update did with each copy.
  const would = flags.has('--dry') ? 'would ' : '';
  if (log.updated.length) console.log(`  ${would}${would ? 'update' : 'updated'} (you had not edited them): ${log.updated.join(', ')}`);
  if (log.merged.length) console.log(`  ${would}${would ? 'merge' : 'merged'} (your edits and the plugin's): ${log.merged.join(', ')}`);
  if (log.ownEdits.length) console.log(`  kept (only your edits; the plugin did not change them): ${log.ownEdits.join(', ')}`);
  if (log.conflicts.length) {
    const where = path.relative(target, path.join(path.dirname(setupRecordFile(target)), 'setup-merge')).split(path.sep).join('/');
    console.log(`  CONFLICT (your edit and the plugin's in the same place; the copy is unchanged): ${log.conflicts.join(', ')}`);
    console.log(`    The merge with markers (<<<<<<< your copy ... >>>>>>> plugin) is in ${where}/. Resolve it there, copy it over your copy, then run ravenseat setup --update again.`);
  }
  if (log.noBase.length)
    console.log(`  not merged (no record of what setup wrote; the copy is older than that record): ${log.noBase.join(', ')}. Compare them with the plugin, or replace them with --overwrite; after that --update works for them.`);
  for (const n of log.notes) console.log(`  ${n}`);
  for (const n of log.tips) console.log(`  ${n}`);
  for (const n of pushQuestionFor(target, { later })) console.log(`  ${n}`);
  // EM-2: the writing style is named once, on the run that first wrote CLAUDE.queue.md (it carries the style lines).
  if (log.copied.some((f) => f.endsWith('CLAUDE.queue.md')))
    console.log(`  Writing style: ${require('./lib/projectFiles.js').modeOf(target)} (change it with ravenseat settings set communication.mode default|coworker|engineer).`);
  // An estimate from cores and memory, only said here; setup never sets maxConcurrent.
  // The number is the capacity (RAM and CPU); a "now" part is added when free memory is below the all-slots line
  // (finding #17), so setup and show/next do not seem to disagree.
  const MA = require('./lib/machineAdvice.js');
  const LSL = require('./lib/loadSlots.js');
  let allSlotsPct = null;
  try {
    allSlotsPct = LSL.settingsFrom(require('./lib/queueConfig.js').config().loadGuard).allSlotsFreeMemoryPct;
  } catch {
    allSlotsPct = LSL.DEFAULTS.allSlotsFreeMemoryPct; // no config readable yet: the default line
  }
  const freePct = process.platform === 'darwin' ? null : LSL.measure().freeMemoryPct;
  console.log(`  ${MA.setupLine({ ...MA.readMachine(), freePct, allSlotsPct })}`);
  // A kept copy may be older than the plugin: the mission every agent gets is built from it.
  if (!flags.has('--overwrite') && !flags.has('--update')) staleNote(target);
  if (!flags.has('--dry')) {
    // A task that owns an uncommitted file is held back, and these are the files setup just wrote.
    const status = spawnSync('git', ['-C', target, 'status', '--porcelain'], { encoding: 'utf8' });
    const paths = status.status === 0 ? status.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3)) : [];
    const open = paths.length;
    if (open) console.log(`  NOTE: ${open} path(s) are uncommitted here (${paths.slice(0, 6).join(', ')}${open > 6 ? ', ...' : ''}). Commit them before the first ravenseat fill: a task that owns one of them is held back.`);
    if (!fs.existsSync(path.join(path.dirname(setupRecordFile(target)), 'queue.json')))
      console.log('  Next: ravenseat init makes the empty queue (lite; ravenseat init --full for full mode), then ravenseat add.');
  }
  // PERM-5, fail closed: the permission rules were not written (a settings file or record that does not parse, a write
  // error). The rest of setup is done; the reason is named once more and setup exits 1.
  if (log.permissions && !log.permissions.ok) {
    console.error(`setup: permission rules not written: ${log.permissions.error}`);
    process.exit(1);
  }
}

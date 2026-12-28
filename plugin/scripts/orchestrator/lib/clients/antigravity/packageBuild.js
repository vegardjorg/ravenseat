// =============================================================
// clients/antigravity/packageBuild.js: the Antigravity plugin folder built from ./setupPlan.js's plan and the plugin's
// own skills and agents, a dry run that lists what an install would write, and an install with a backup and an undo
// (AG-HOST-SETUP-1, level 3 groundwork: no real `agy` run is needed or made).
//
//   portMarkdown   pure: one skill or agent file in Antigravity's form. Front matter keeps name and description, maps
//                  model (opus pro, sonnet flash, haiku flash_lite) and the tools list (TOOL_MAP, names from facts.js);
//                  every tool, key or placeholder it cannot map is a PORT-NOTES line, never dropped without one. In the
//                  text Claude's tool words become Antigravity's, and a skill built on them says so first
//                  (../hostInstructions.js, HOST-START-1)
//   planPackage    pure apart from reading the plugin: the files of the package as { rel: text } and the notes
//   buildPackage   writes the package to a build folder (only an empty one or an earlier build is replaced)
//   installPackage without apply: the list of files an install would write, nothing written. With apply: the target
//                  (a `.agents/plugins/<name>` or `~/.gemini/config/plugins/<name>` folder) is checked (fail closed: a
//                  link on the way, a folder outside the two bases, a folder holding a link, the build folder itself),
//                  the old folder is copied to a backup with a manifest first, then the build is copied in
//   undoInstall    restores the folder an install replaced from its backup (or removes a new one, with
//                  the folders above it that the install made, when they are empty); also needs apply
//   cli            `ravenseat setup --client antigravity [--scope workspace|global] [--apply] [--undo <id>]`; wired from
//                  setup.mjs by a WIRE line (the task does not own setup.mjs). --apply refuses to install while the
//                  bridge cannot load a policy host (policyHostReady; owner decision 18.12); build and dry run still work
// The hooks in hooks.json run ./bridge.cjs from the Ravenseat plugin itself (the bridge trusts only a policy in its own
// folder, so it is never copied). What was seen in a real run and what was not: UNVERIFIED below, also at the top of
// PORT-NOTES.md.
// Tested in tests/orchestrator/lib/__tests__/antigravityPackage.test.ts (temp folders, no process).
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PLUGIN_LAYOUT } = require('./facts.js');
const { buildHookPlan, buildPluginPlan, compactLine, isVersion } = require('./setupPlan.js');
const PK = require('../../pathKey.js');
const { parseJson, renameWithRetry } =require('../../stateFile.js');
const { HOST_NOTE, HOST_WORDS, checkSize, needsHostNote, replaceWords } = require('../hostInstructions.js');

const NOTES_FILE = 'PORT-NOTES.md';
/**
 * Keeps the whole folder, this file too, out of git: its files have the absolute paths of this machine, and its rules are
 * the orchestrator's, not for a builder's worktree (AGY-START-CLEAN-1; a worktree has its own, ./worktreeHooks.js IGNORE).
 */
const IGNORE = Object.freeze({ file: '.gitignore', text: '# Written by Ravenseat: this folder is for this machine only.\n*\n' });
const UNVERIFIED =
  'The hooks were seen at work in one real builder run (agy 1.6.4 on Windows, 2026-12-27). The front matter of the skills and ' +
  'agents follows the setup plan (facts.js, 2026-12-07) and is not checked in agy yet.';

/** Claude Code tool names and their Antigravity names (each one in facts.js TOOLS; the unit test checks it). */
const TOOL_MAP = Object.freeze({
  // The names the mission addendum (./index.js missionAddendum) tells the agent to use (AUDIT-1812E-AFTER-1).
  Read: 'read_file',
  Write: 'write_file',
  Edit: 'edit_file',
  // AGW-FIX-1: agy 1.6.1 has no search or list tool (Grep, Glob, LS get a note; the agent searches with run_command).
  MultiEdit: 'edit_file',
  Bash: 'run_command',
  Task: 'invoke_subagent',
  Agent: 'invoke_subagent',
  SendMessage: 'send_message',
  AskUserQuestion: 'ask_question',
  TodoWrite: 'update_steps',
});
/** Claude-only names a body text may name (distinctive identifiers only, so plain words such as Read are left alone). */
const BODY_NAMES = Object.freeze([
  'SubagentHandback', 'ToolSearch', 'WebFetch', 'WebSearch', 'NotebookEdit', 'ExitPlanMode', 'BashOutput', 'KillShell',
  'SlashCommand', 'MultiEdit', 'SendMessage', 'AskUserQuestion', 'TodoWrite',
]);
/** What a text swaps: the tool parameters (hostInstructions.js), then the names above that TOOL_MAP has. */
const BODY_WORDS = Object.freeze([...HOST_WORDS.antigravity, ...BODY_NAMES.filter((n) => TOOL_MAP[n]).map((n) => [n, TOOL_MAP[n]])]);
const MODEL_MAP = Object.freeze({ opus: 'pro', sonnet: 'flash', haiku: 'flash_lite', inherit: 'inherit' });
const KEPT_KEYS = new Set(['name', 'description']);
const TOOL_KEYS = new Set(['tools', 'allowed-tools']);
const SCOPES = Object.freeze(['workspace', 'global']);

const note = (kind, name, text) => ({ kind, name, note: text });

/** The front matter as [key, value] pairs and the body; a file without front matter has none. */
function splitFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { pairs: null, body: text };
  const pairs = m[1].split(/\r?\n/).map((line) => {
    const kv = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(line);
    return kv ? [kv[1], kv[2]] : [null, line];
  });
  return { pairs, body: text.slice(m[0].length) };
}

/** The Antigravity tool names for a Claude tools value, and a note for each name it cannot map. */
function mapTools(value, kind, name) {
  const mapped = [];
  const notes = [];
  for (const tool of String(value).split(/[\s,]+/).filter(Boolean)) {
    const to = Object.prototype.hasOwnProperty.call(TOOL_MAP, tool) ? TOOL_MAP[tool] : null;
    if (to && !mapped.includes(to)) mapped.push(to);
    if (!to) notes.push(note(kind, name, `Claude-only tool ${tool} has no Antigravity counterpart: left out of tools, check by hand`));
  }
  return { mapped, notes };
}

/**
 * One skill or agent markdown file in Antigravity's form, and the notes for what it could not carry over. Pure.
 * @param {string} text the Claude Code file
 * @param {{ kind: 'skill'|'agent', name: string, pluginRoot?: string }} o pluginRoot replaces ${CLAUDE_PLUGIN_ROOT}
 */
function portMarkdown(text, { kind, name, pluginRoot }) {
  if (typeof text !== 'string') throw new TypeError('portMarkdown needs the file text');
  const notes = [];
  const { pairs, body } = splitFrontMatter(text);
  const out = [];
  if (pairs) {
    for (const [key, value] of pairs) {
      if (key === null) {
        if (value.trim()) notes.push(note(kind, name, `front matter line kept as is (not key: value): ${value.trim().slice(0, 60)}`));
        if (value.trim()) out.push(value);
      } else if (KEPT_KEYS.has(key)) out.push(`${key}: ${key === 'description' ? replaceWords(value, BODY_WORDS).text : value}`);
      else if (key === 'model') {
        const to = MODEL_MAP[value.trim()];
        if (to) out.push(`model: ${to}`);
        else notes.push(note(kind, name, `model ${value.trim()} has no Antigravity tier: left out`));
      } else if (TOOL_KEYS.has(key)) {
        const t = mapTools(value, kind, name);
        notes.push(...t.notes);
        // AGW-FIX-1: a YAML list; agy plugin validate --strict rejects `tools: a, b` (a string, not []string).
        out.push(t.mapped.length ? ['tools:', ...t.mapped.map((n) => `  - ${n}`)].join('\n') : 'tools: []');
      } else notes.push(note(kind, name, `front matter key ${key} is Claude Code only: left out (value ${value.trim().slice(0, 40)})`));
    }
  }
  let ported = body;
  if (ported.includes('${CLAUDE_PLUGIN_ROOT}')) {
    if (typeof pluginRoot === 'string' && pluginRoot) {
      ported = ported.split('${CLAUDE_PLUGIN_ROOT}').join(pluginRoot.replace(/\\/g, '/'));
      notes.push(note(kind, name, '${CLAUDE_PLUGIN_ROOT} replaced with the Ravenseat plugin folder'));
    } else notes.push(note(kind, name, '${CLAUDE_PLUGIN_ROOT} left as is (no plugin folder given)'));
  }
  if (ported.includes('$ARGUMENTS')) notes.push(note(kind, name, '$ARGUMENTS is Claude Code\'s argument placeholder: left as is, Antigravity\'s form unverified'));
  // HOST-START-1: a mapped name is replaced, so the text never tells the agent to call a tool it does not have.
  const swap = replaceWords(ported, BODY_WORDS);
  ported = swap.text;
  for (const { from, to } of swap.replaced) notes.push(note(kind, name, `the text names Claude's ${from} (Antigravity: ${to}); replaced`));
  for (const tool of BODY_NAMES) {
    if (!TOOL_MAP[tool] && new RegExp(`\\b${tool}\\b`).test(ported)) notes.push(note(kind, name, `the text names Claude-only ${tool}; no Antigravity counterpart, left as text`));
  }
  if (kind === 'skill' && needsHostNote(ported, swap.replaced)) ported = `${pairs ? '\n' : ''}${HOST_NOTE.antigravity}\n\n${ported.replace(/^(?:\r?\n)+/, '')}`;
  const textOut = pairs ? `---\n${out.join('\n')}\n---\n${ported}` : ported;
  return { text: textOut, notes };
}

const isDir = (p) => {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The files under dir as sorted forward-slash relative paths; a link anywhere throws (fail closed). */
function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`A link inside ${base} is refused: ${path.relative(base, full)}`);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/**
 * Where this Ravenseat keeps its parts. A plugin has them in its own folder. In a project where scripts/install.mjs copied
 * the files, root is the project: the skills and agents are in .claude/, beside the project's own (`shared`), and the version
 * is in ravenseat-version.json next to the scripts. version is null when it cannot be read.
 */
function installOf(root) {
  const manifest = path.join(root, '.claude-plugin', 'plugin.json');
  const copied = path.join(root, 'scripts', 'orchestrator', 'ravenseat-version.json');
  // The version file first: the project can be a plugin of its own, with another manifest.
  const shared = fs.existsSync(copied) || !fs.existsSync(manifest);
  let version = null;
  try {
    version = parseJson(fs.readFileSync(shared ? copied : manifest, 'utf8'))?.version;
  } catch {
    // error-ignored: cli says that the version is unknown, and the setup goes on
  }
  return { parts: shared ? path.join(root, '.claude') : root, shared, version: isVersion(version) ? version : null };
}

/**
 * The names in the folder with skills/ and agents/ (skill folders, agent files without .md), and per kind the entries that
 * are neither (`other`: a loose file or a linked folder under skills/, an agent entry that is no .md file).
 */
function onDisk(parts) {
  const skillsDir = path.join(parts, 'skills');
  const agentsDir = path.join(parts, 'agents');
  const inSkills = isDir(skillsDir) ? fs.readdirSync(skillsDir).sort() : [];
  const inAgents = isDir(agentsDir) ? fs.readdirSync(agentsDir).sort() : [];
  const isSkill = (n) => isDir(path.join(skillsDir, n));
  const isAgent = (n) => n.endsWith('.md');
  return {
    skills: inSkills.filter(isSkill),
    agents: inAgents.filter(isAgent).map((n) => n.slice(0, -3)),
    other: { skill: inSkills.filter((n) => !isSkill(n)), agent: inAgents.filter((n) => !isAgent(n)) },
  };
}

/** The sha256 of each file in dir, by its relative path (undo compares them with the install record). */
function hashesOf(dir, files) {
  return Object.fromEntries(files.map((rel) => [rel, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, rel))).digest('hex')]));
}

/**
 * The package as files (relative path to text) and notes. Every skill folder and agent file on disk is ported; a name
 * the plan lists that the plugin lacks, a skill without SKILL.md, and a name the plan does not list each get a note. Beside
 * the project's own (installOf `shared`) only the names in the plan are ported.
 * @param {{ plan: object, pluginRoot: string, rulesSource?: string }} o plan: buildPluginPlan()'s answer
 */
function planPackage({ plan, pluginRoot, rulesSource }) {
  if (!plan || !plan.files || typeof plan.files !== 'object') throw new Error('A plugin plan from buildPluginPlan() is required');
  if (typeof pluginRoot !== 'string' || !path.isAbsolute(pluginRoot)) throw new Error('An absolute pluginRoot is required');
  const files = {};
  const notes = [];
  const planned = { skill: plan.files[PLUGIN_LAYOUT.skillsDir] ?? [], agent: plan.files[PLUGIN_LAYOUT.agentsDir] ?? [] };
  const { parts, shared } = installOf(pluginRoot);
  const disk = onDisk(parts);
  const isOwn = (kind, name) => {
    if (!shared || planned[kind].includes(name)) return false;
    notes.push(note(kind, name, 'not one of Ravenseat\'s, so it is yours: not ported'));
    return true;
  };

  for (const name of disk.skills) {
    if (isOwn('skill', name)) continue;
    const dir = path.join(parts, 'skills', name);
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) {
      notes.push(note('skill', name, 'no SKILL.md in the skill folder: not ported, check by hand'));
      continue;
    }
    if (!planned.skill.includes(name)) notes.push(note('skill', name, 'not in the plan\'s skill list (setupPlan.js SKILLS): ported anyway'));
    for (const rel of listFiles(dir)) {
      const raw = fs.readFileSync(path.join(dir, rel), 'utf8');
      const ported = rel.endsWith('.md') ? portMarkdown(raw, { kind: 'skill', name, pluginRoot }) : { text: raw, notes: [] };
      files[`${PLUGIN_LAYOUT.skillsDir}/${name}/${rel}`] = ported.text;
      notes.push(...ported.notes);
    }
  }
  for (const name of disk.agents) {
    if (isOwn('agent', name)) continue;
    if (!planned.agent.includes(name)) notes.push(note('agent', name, 'not in the plan\'s agent list (setupPlan.js AGENTS): ported anyway'));
    const ported = portMarkdown(fs.readFileSync(path.join(parts, 'agents', `${name}.md`), 'utf8'), { kind: 'agent', name, pluginRoot });
    files[`${PLUGIN_LAYOUT.agentsDir}/${name}.md`] = ported.text;
    notes.push(...ported.notes);
  }
  for (const name of planned.skill.filter((n) => !disk.skills.includes(n))) notes.push(note('skill', name, 'in the plan but not in the plugin: not ported'));
  for (const name of planned.agent.filter((n) => !disk.agents.includes(n))) notes.push(note('agent', name, 'in the plan but not in the plugin: not ported'));

  for (const name of disk.other.skill) notes.push(note('skill', name, 'not a skill folder (a loose file or a link): not ported'));
  for (const name of disk.other.agent) notes.push(note('agent', name, 'not an agent .md file: not ported'));

  files[PLUGIN_LAYOUT.manifest] = `${JSON.stringify(plan.files[PLUGIN_LAYOUT.manifest], null, 2)}\n`;
  files[PLUGIN_LAYOUT.hooks] = `${JSON.stringify(plan.files[PLUGIN_LAYOUT.hooks], null, 2)}\n`;
  const rules = plan.files[PLUGIN_LAYOUT.rules];
  const source = rulesSource ?? path.join(pluginRoot, 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', rules.source);
  const rulesText = `${fs.readFileSync(source, 'utf8').trimEnd()}\n\nRavenseat CLI: \`node "${String(rules.cliPath).replace(/\\/g, '/')}"\`\n`;
  files[PLUGIN_LAYOUT.rules] = checkSize({ file: PLUGIN_LAYOUT.rules, text: rulesText, maxBytes: rules.maxBytes, client: 'Antigravity' });
  notes.push(note('hooks', PLUGIN_LAYOUT.hooks, 'the hook commands run bridge.cjs from the Ravenseat plugin; its policy host is policyAntigravity.js there (Claude\'s write and push rules); a hook that cannot load it denies the call'));

  const lines = notes.map((n) => `- ${n.kind} ${n.name}: ${n.note}`);
  files[NOTES_FILE] = `# PORT-NOTES (Ravenseat for Antigravity)\n\n${UNVERIFIED}\n\n## Notes\n\n${lines.length ? lines.join('\n') : '- none'}\n`;
  files[IGNORE.file] = IGNORE.text;
  return { files, notes, unverified: true };
}

/** True when dir is missing, empty, or an earlier build of this plugin (PORT-NOTES.md and plugin.json with its name). */
function isReplaceableBuild(dir, pluginName) {
  if (!fs.existsSync(dir)) return true;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) return false;
  if (fs.readdirSync(dir).length === 0) return true;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, PLUGIN_LAYOUT.manifest), 'utf8'));
    return fs.existsSync(path.join(dir, NOTES_FILE)) && manifest?.name === pluginName;
  } catch {
    return false;
  }
}

/**
 * Writes the package to outDir (absolute; only a missing or empty folder or an earlier build is replaced).
 * @returns {{ outDir: string, files: string[], notes: object[], unverified: true }}
 */
function buildPackage({ plan, pluginRoot, outDir, rulesSource }) {
  if (typeof outDir !== 'string' || !path.isAbsolute(outDir)) throw new Error('An absolute build folder is required');
  const pluginName = plan?.files?.[PLUGIN_LAYOUT.manifest]?.name;
  const pkg = planPackage({ plan, pluginRoot, rulesSource });
  if (!isReplaceableBuild(outDir, pluginName)) throw new Error(`The build folder is not empty and holds no earlier build: ${outDir}`);
  if (fs.existsSync(outDir)) listFiles(outDir);
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(pkg.files)) {
    const file = path.join(outDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { outDir, files: Object.keys(pkg.files).sort(), notes: pkg.notes, unverified: true };
}

/** Do two folders overlap (one is the other or inside it)? lib/pathKey.js form: real paths, case folded where the OS folds. */
const overlap = (a, b, platform) => PK.inside(a, b, { platform }) || PK.inside(b, a, { platform });

/** The two folders an install may write to: the workspace's `.agents/plugins` and the global `~/.gemini/config/plugins`. */
function installBases({ projectRoot, home }) {
  return { workspace: path.join(projectRoot, '.agents', 'plugins'), global: path.join(home, '.gemini', 'config', 'plugins') };
}

/**
 * Throws unless target is `<base>/<pluginName>` for one of bases, with no link on the way from the base's parent down
 * (a junction or symlink could lead the write elsewhere) and no link inside an existing target. Fail closed.
 */
function checkTarget(target, { pluginName, bases, buildDir, platform = process.platform }) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || /[\r\n\0]/.test(target)) throw new Error('The install folder must be an absolute path');
  if (target.split(/[\\/]+/).some((p) => p === '.' || p === '..')) throw new Error('The install folder must be a plain path (no . or ..)');
  if (!/^[a-z][a-z0-9-]*$/.test(String(pluginName))) throw new Error('A plugin name in kebab-case is required');
  const base = Object.values(bases).find((b) => PK.key(path.join(b, pluginName), { platform }) === PK.key(target, { platform }));
  if (!base) throw new Error('The install folder must be .agents/plugins/<name> in the project or ~/.gemini/config/plugins/<name>');
  // The path as written and every resolved form (PK.keys): a junction into or out of .claude/worktrees is caught either way,
  // and before the link walk below, so a worktree reads as a worktree (AG-HOST-SETUP-TEST-1).
  const forms = [PK.key(target, { platform, real: false }), ...PK.keys(target, { platform })];
  if (forms.some((k) => k.split('/').some((p, i, a) => p === '.claude' && a[i + 1] === 'worktrees'))) throw new Error('The install folder cannot be in a worktree');
  if (buildDir && overlap(buildDir, target, platform)) {
    throw new Error('The install folder and the build folder must not overlap');
  }
  // From the folder above the base down to the target: an existing part must be a real folder, not a link.
  let dir = path.dirname(path.dirname(base));
  const parts = path.relative(dir, target).split(path.sep).filter(Boolean);
  for (const part of [null, ...parts]) {
    if (part) dir = path.join(dir, part);
    let st = null;
    try {
      st = fs.lstatSync(dir);
    } catch {
      st = null;
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Error(`A link or file on the way to the install folder is refused: ${dir}`);
  }
  if (fs.existsSync(target)) listFiles(target);
  return target;
}

/** A build folder from buildPackage: plugin.json, hooks.json and PORT-NOTES.md, and no link. */
function checkBuild(buildDir) {
  if (typeof buildDir !== 'string' || !path.isAbsolute(buildDir) || !isDir(buildDir)) throw new Error('The build folder is missing');
  for (const f of [PLUGIN_LAYOUT.manifest, PLUGIN_LAYOUT.hooks, NOTES_FILE]) {
    if (!fs.existsSync(path.join(buildDir, f))) throw new Error(`The build folder has no ${f}: build it first`);
  }
  return listFiles(buildDir);
}

/** The two folders above an install folder, innermost first (`.agents/plugins`, `.agents`): an install can make them. */
const foldersAbove = (target) => [path.dirname(target), path.dirname(path.dirname(target))];

/** rmSync of an install folder: retries a busy file (EBUSY, EPERM on Windows while a reader holds it). */
const RM = Object.freeze({ recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

const stamp = (now) => new Date(now ?? Date.now()).toISOString().replace(/[:.]/g, '-');

/**
 * Without apply: what an install would do (nothing is written). With apply: backup of the old folder and a manifest in
 * backupRoot/<id>, then the build copied to target. A failed copy puts the old folder back.
 * @param {{ buildDir: string, target: string, backupRoot: string, bases: object, pluginName: string, apply?: boolean,
 *   now?: number, platform?: string, cp?: typeof fs.cpSync }} o cp: the folder copy (fs.cpSync; a test passes a failing one)
 */
function installPackage({ buildDir, target, backupRoot, bases, pluginName, apply = false, now, platform = process.platform, cp = fs.cpSync }) {
  const files = checkBuild(buildDir);
  checkTarget(target, { pluginName, bases, buildDir, platform });
  if (typeof backupRoot !== 'string' || !path.isAbsolute(backupRoot)) throw new Error('An absolute backup folder is required');
  if (overlap(backupRoot, target, platform) || overlap(backupRoot, buildDir, platform)) {
    throw new Error('The backup folder must be outside the install and build folders');
  }
  const hadPrevious = fs.existsSync(target);
  const id = stamp(now);
  const backupDir = path.join(backupRoot, id);
  const preview = { applied: false, target, files, replaces: hadPrevious, backup: hadPrevious ? backupDir : null, id };
  if (!apply) return preview;
  if (fs.existsSync(backupDir)) throw new Error(`A backup with this id exists already: ${backupDir}`);

  fs.mkdirSync(backupDir, { recursive: true });
  const previousFiles = hadPrevious ? listFiles(target) : [];
  const previousHashes = hashesOf(target, previousFiles);
  if (hadPrevious) {
    cp(target, path.join(backupDir, 'previous'), { recursive: true, errorOnExist: true, force: false });
    const copied = listFiles(path.join(backupDir, 'previous'));
    if (copied.join('\n') !== previousFiles.join('\n')) throw new Error('The backup is incomplete: nothing was installed');
  }
  const madeFolders = foldersAbove(target).filter((d) => !fs.existsSync(d)).length;
  const manifest = { target, pluginName, hadPrevious, madeFolders, previousFiles, previousHashes, files, at: new Date(now ?? Date.now()).toISOString(), undone: false };
  try {
    fs.rmSync(target, RM);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    cp(buildDir, target, { recursive: true, errorOnExist: true, force: false });
    // The record only after the copy (AUDIT-1812E-AFTER-1): undo never sees an install that did not happen.
    fs.writeFileSync(path.join(backupDir, 'install.json'), `${JSON.stringify({ ...manifest, hashes: hashesOf(target, files) }, null, 2)}\n`);
  } catch (e) {
    fs.rmSync(target, RM);
    if (hadPrevious) fs.cpSync(path.join(backupDir, 'previous'), target, { recursive: true });
    throw new Error(`The install failed and the old folder was put back: ${e.message}`);
  }
  return { ...preview, applied: true, backup: backupDir };
}

/**
 * Moves a folder. The backup folder can be on another drive than the target, where a rename is refused: then a copy and
 * a delete. When either fails (a locked file), `from` gets back what the delete took and the copy goes, so the move
 * happened whole or not at all. When that cleanup fails too, the error has `halfMoved`: files can be in both places.
 */
function moveFolder(from, to, rename = renameWithRetry, rm = fs.rmSync, cp = fs.cpSync) {
  try {
    rename(from, to);
  } catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    if (fs.existsSync(to)) throw new Error(`The destination exists already: ${to}`);
    try {
      cp(from, to, { recursive: true, errorOnExist: true, force: false });
      rm(from, RM);
    } catch (err) {
      try {
        // Only the files that are gone from `from` come back; the ones still there (a locked one) are not written.
        if (fs.existsSync(to)) fs.cpSync(to, from, { recursive: true, force: false });
        rm(to, RM);
      } catch (back) {
        throw Object.assign(new Error(`${err.message} (and the cleanup failed: ${back.message}; what was copied is in ${to})`), { halfMoved: true });
      }
      throw err;
    }
  }
}

/**
 * Puts back what the install with this id replaced (removes the folder it made when there was none). Without apply only
 * says what it would do. The target is checked again (fail closed).
 */
function undoInstall({ backupRoot, id, bases, pluginName = 'ravenseat', apply = false, platform = process.platform, cp = fs.cpSync, rename = renameWithRetry, rm = fs.rmSync }) {
  if (typeof id !== 'string' || !/^[0-9TZ-]+$/.test(id)) throw new Error('An install id (the backup folder name) is required');
  const backupDir = path.join(backupRoot, id);
  const recordFile = path.join(backupDir, 'install.json');
  let manifest;
  let linked = false;
  try {
    // A linked backup folder or record would let undo restore files from elsewhere (as the Codex undo, setupApply.js).
    linked = !isDir(backupDir) || !fs.lstatSync(recordFile).isFile();
    if (!linked) manifest = parseJson(fs.readFileSync(recordFile, 'utf8'));
  } catch {
    throw new Error(`No install record for ${id}`);
  }
  if (linked) throw new Error(`The backup folder or its install record is missing or a link: ${recordFile}`);
  if (manifest.undone) throw new Error(`The install ${id} is undone already`);
  const { target, hadPrevious } = manifest;
  // The plugin name is the caller's (pinned), never the record's: a changed record cannot widen the folders undo touches.
  if (manifest.pluginName !== pluginName) throw new Error(`The install record is for another plugin than ${pluginName}`);
  checkTarget(target, { pluginName, bases, platform });
  const previous = path.join(backupDir, 'previous');
  if (hadPrevious && !isDir(previous)) throw new Error('The backup copy is missing: nothing was changed');
  // A link in the backup copy throws here (listFiles), before anything is removed or copied (fail closed).
  const kept = hadPrevious ? listFiles(previous) : [];
  // The copy must be what the install backed up; a record from before previousHashes has no hashes to compare.
  if (hadPrevious && manifest.previousHashes) {
    const got = hashesOf(previous, kept);
    const want = manifest.previousHashes;
    if (kept.length !== Object.keys(want).length || kept.some((f) => got[f] !== want[f])) throw new Error('The backup copy changed since the install: nothing was changed');
  }
  // Fail closed on a folder changed since the install (files added, removed or edited): undo would throw that work away.
  // A record from before the hashes has the names only.
  const now = fs.existsSync(target) ? listFiles(target) : [];
  const sameNames = [...now].sort().join('\n') === [...(manifest.files ?? [])].sort().join('\n');
  const hashes = sameNames && manifest.hashes ? hashesOf(target, now) : null;
  if (!sameNames || (hashes && now.some((f) => hashes[f] !== manifest.hashes[f]))) throw new Error('The install folder changed since the install: undo it by hand from the backup');
  const preview = { applied: false, target, restores: hadPrevious, removes: !hadPrevious };
  if (!apply) return preview;
  // The installed folder is moved aside first, so a failed copy of the backup puts it back (nothing is lost). Aside is in
  // the backup folder, never beside the target: a copy left in the plugins folder could be loaded as a second plugin.
  const aside = path.join(backupDir, 'undo-aside');
  if (fs.existsSync(aside)) throw new Error(`A folder from an earlier undo is in the way: ${aside}`);
  const present = fs.existsSync(target);
  try {
    if (present) moveFolder(target, aside, rename, rm);
  } catch (e) {
    if (e.halfMoved)
      throw new Error(
        `The undo stopped halfway: ${e.message}. ${target} can lack files: copy what is missing back from ${aside}, ` +
          'then delete that folder (the next undo is refused while it is there)',
      );
    throw new Error(`The installed folder could not be moved aside, so nothing was undone: ${e.message}`);
  }
  // Putting it back across drives: a locked file in the aside copy never takes the restored folder away again.
  const rmLeft = (p, o) => {
    try {
      rm(p, o);
    } catch {
      // error-ignored: the folder is back; the next undo names the aside copy that is left
    }
  };
  try {
    if (hadPrevious) cp(previous, target, { recursive: true, errorOnExist: true, force: false });
  } catch (e) {
    try {
      fs.rmSync(target, RM);
      if (present) moveFolder(aside, target, rename, rmLeft);
    } catch (back) {
      throw new Error(`The undo failed (${e.message}) and the installed folder could not be put back: ${back.message}. It is in ${aside}: move it to ${target} by hand`);
    }
    throw new Error(`The undo failed and the installed folder was put back: ${e.message}`);
  }
  fs.writeFileSync(path.join(backupDir, 'install.json'), `${JSON.stringify({ ...manifest, undone: true }, null, 2)}\n`);
  try {
    fs.rmSync(aside, RM);
  } catch {
    // error-ignored: the undo is done; the old copy stays in the backup folder, where no host loads it
  }
  // The folders above that the install made (a record from before madeFolders names none).
  try {
    if (!hadPrevious) for (const d of foldersAbove(target).slice(0, manifest.madeFolders ?? 0)) fs.rmdirSync(d);
  } catch {
    // error-ignored: rmdir takes only an empty folder; one with other files is the user's now and stays
  }
  return { ...preview, applied: true };
}

/** The linked worktrees of the repo (the main checkout, the first entry, is no worker's folder), from a git runner. */
function linkedWorktrees(git) {
  const roots = [];
  for (const line of String(git(['worktree', 'list', '--porcelain']) ?? '').split('\n')) {
    if (line.startsWith('worktree ')) roots.push(line.slice(9).trim());
  }
  return roots.slice(1).filter((p) => path.isAbsolute(p));
}

/**
 * Can ./bridge.cjs load this policy as a host (it exports resolveContext and decide)? False when it cannot be loaded.
 * The shipped host is ./policyAntigravity.js; when it does not load, --apply refuses (owner decision 18.12).
 */
function policyHostReady(file) {
  try {
    // test-pick: computed load of the policy module the hook plan names (checked only for its two exports)
    const m = require(file);
    return typeof m?.resolveContext === 'function' && typeof m?.decide === 'function';
  } catch {
    return false;
  }
}

const USAGE = 'Use: ravenseat setup --client antigravity [--scope workspace|global] [--shell cmd|powershell] [--apply], or ravenseat setup --client antigravity --undo <id> [--apply]';

/**
 * `ravenseat setup --client antigravity`: builds the package (data folder), then lists what an install would write;
 * --apply installs (backup first), --undo <id> puts an install back. Returns the exit code (0 ok, 1 refused, 2 usage).
 * buildRoot({ apply }) runs right before the build and can name another folder than the data folder to build in.
 */
function cli({ args, pluginRoot, projectRoot, dataFolder, buildRoot, home = os.homedir(), platform = process.platform, env = process.env, git, out = console.log, err = console.error, now, policyReady = policyHostReady }) {
  const flags = args.filter((a) => a.startsWith('--'));
  const known = ['--client', '--scope', '--shell', '--apply', '--undo', '--dry'];
  const bad = flags.filter((f) => !known.includes(f));
  const valueOf = (flag) => (args.includes(flag) ? String(args[args.indexOf(flag) + 1] ?? '') : null);
  if (bad.length) {
    err(`setup --client: unknown option ${bad.join(' ')}. ${USAGE}`);
    return 2;
  }
  if (valueOf('--client') !== 'antigravity') {
    err(`setup --client: only antigravity is supported. ${USAGE}`);
    return 2;
  }
  const scope = valueOf('--scope') ?? 'workspace';
  if (!SCOPES.includes(scope)) {
    err(`setup --client: --scope is workspace or global. ${USAGE}`);
    return 2;
  }
  const apply = args.includes('--apply') && !args.includes('--dry');
  const data = path.resolve(projectRoot, dataFolder);
  const bases = installBases({ projectRoot, home });
  const backupRoot = path.join(data, 'antigravity', 'backups');
  try {
    if (args.includes('--undo')) {
      const r = undoInstall({ backupRoot, id: valueOf('--undo'), bases, apply, platform });
      out(`${r.applied ? '' : '[DRY] '}${r.restores ? 'restore the earlier folder' : 'remove the installed folder'}: ${r.target}`);
      if (!r.applied) out('Nothing changed. Add --apply to undo.');
      return 0;
    }
    const pluginName = 'ravenseat';
    const orch = path.join(pluginRoot, 'scripts', 'orchestrator');
    const { version } = installOf(pluginRoot);
    if (version === null) out('The Ravenseat version is unknown (its version file is missing or cannot be read). The setup goes on without it.');
    const policy = path.join(orch, 'lib', 'clients', 'antigravity', 'policyAntigravity.js');
    const hookPlan = buildHookPlan({
      node: process.execPath,
      bridge: path.join(orch, 'lib', 'clients', 'antigravity', 'bridge.cjs'),
      policy,
      platform,
      shell: valueOf('--shell') ?? undefined,
      worktrees: git ? linkedWorktrees(git) : [],
    });
    const plan = buildPluginPlan({ pluginName, version, hookPlan, cliPath: path.join(orch, 'ravenseat.mjs'), platform });
    // A build folder of the caller's is a temp one that goes again (setup.mjs antigravitySetup), so no line names it.
    const elsewhere = buildRoot?.({ apply }) ?? null;
    const buildDir = path.join(elsewhere ?? data, 'antigravity', 'build', pluginName);
    const built = buildPackage({ plan, pluginRoot, outDir: buildDir });
    out(`Built the Antigravity package: ${built.files.length} files, ${built.notes.length} port notes (${elsewhere ? NOTES_FILE : path.join(buildDir, NOTES_FILE)}).`);
    out(UNVERIFIED);
    const target = path.join(scope === 'global' ? bases.global : bases.workspace, pluginName);
    // Owner decision 18.12: no install while the bridge cannot load the policy (its hooks would deny every tool call).
    if (apply && !policyReady(policy)) {
      err('setup --client antigravity: not installed: the hook bridge cannot load the policy host ' + policy + ' (it is missing, fails to load or lacks resolveContext and decide), so every Antigravity tool call would be denied. Reinstall the plugin, then run this again. The build and the dry run still work.');
      return 1;
    }
    const r = installPackage({ buildDir, target, backupRoot, bases, pluginName, apply, now, platform });
    out(compactLine({ env, platform }));
    if (!r.applied) {
      out(`[DRY] install to ${target}: ${r.files.length} files${r.replaces ? `, the folder there is backed up to ${r.backup} first` : ''}.`);
      for (const f of r.files) out(`  ${f}`);
      out('Nothing written there. Add --apply to install.');
      return 0;
    }
    out(`Installed to ${target}${r.replaces ? ` (backup ${r.backup})` : ''}. Undo: ravenseat setup --client antigravity --undo ${r.id} --apply`);
    out(require('../../clientPresence.js').setupNext('antigravity', { data }));
    return 0;
  } catch (e) {
    err(`setup --client antigravity: ${e.message}`);
    return 1;
  }
}

module.exports = {
  TOOL_MAP,
  MODEL_MAP,
  NOTES_FILE,
  UNVERIFIED,
  portMarkdown,
  planPackage,
  buildPackage,
  installBases,
  checkTarget,
  installPackage,
  moveFolder,
  undoInstall,
  linkedWorktrees,
  policyHostReady,
  cli,
};

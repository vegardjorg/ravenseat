// =============================================================
// helperFiles.js: the file side of the custom helper agents (lib/queueHelpers.js holds the rules, lib/helperScan.js the
// scan). See docs/orchestration.md ("Custom helper agents").
//
// Reads and hashes files, and copies the agent files a plugin brings (setPluginReviewers). Nothing here runs anything from an
// agent file. Every path is project relative and must stay inside the project root (no "..", no absolute path).
//
// Tested through lib/__tests__/helperCustom.test.ts (ravenseat helpers add/approve/remove and the hash check)
// and pluginTaskTypes.test.ts (the reviewers of a plugin).
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const HELP = require('./queueHelpers.js');

/** The sha256 of a file's bytes (lower case hex). */
function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** The absolute path of a project relative path, or null when it points outside the project (or is absolute). */
function insideRoot(root, rel) {
  const r = String(rel ?? '');
  if (!r || path.isAbsolute(r) || /^[A-Za-z]:/.test(r)) return null;
  const abs = path.resolve(root, r);
  const back = path.relative(path.resolve(root), abs);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return abs;
}

/** The sha256 of a project file now, or null when it is missing, not a file or outside the project. */
function fileHash(root, rel) {
  const abs = insideRoot(root, rel);
  if (!abs) return null;
  try {
    const st = fs.lstatSync(abs);
    // A link could point anywhere and change without the file changing: not accepted as an agent file.
    if (!st.isFile()) return null;
    return sha256(fs.readFileSync(abs));
  } catch {
    return null;
  }
}

/**
 * The current sha256 per custom helper (the input helperSetup needs to tell approved from changed). Builtin helpers
 * are not in the map.
 * @returns {Record<string, string|null>}
 */
function currentHashes(config, queue, root) {
  const out = {};
  for (const [name, h] of Object.entries(HELP.helperSetup(config, queue)))
    if (h.source === 'custom') out[name] = h.path ? fileHash(root, h.path) : null;
  return out;
}

/** The setup with the files checked: the one call `ravenseat helpers`, `ravenseat receive` and the board use. */
function verifiedSetup(config, queue, root) {
  const hashes = currentHashes(config, queue, root);
  return { hashes, setup: HELP.helperSetup(config, queue, { hashes }) };
}

/** The agents the plugin ships (plugin/agents/*.md), when that folder is next to the scripts. */
function pluginAgentNames(here = __dirname) {
  for (const dir of [path.join(here, '..', '..', '..', 'agents'), path.join(here, '..', '..', 'agents')]) {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.slice(0, -3));
    } catch {
      // not this layout
    }
  }
  return [];
}

/**
 * Reads the agent file `ravenseat helpers add` was given. Only a regular .md file up to 256 kB; its text is returned, never run.
 * @returns {{ text: string, abs: string } | { error: string }}
 */
function readSource(file, cwd) {
  const abs = path.resolve(cwd, String(file ?? ''));
  if (!/\.md$/i.test(abs)) return { error: `${file} is not a .md file (an agent definition is markdown with frontmatter)` };
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return { error: `${file} not found` };
  }
  if (!st.isFile()) return { error: `${file} is not a file` };
  if (st.size > 256 * 1024) return { error: `${file} is larger than 256 kB; that is not a reviewer prompt` };
  return { text: fs.readFileSync(abs, 'utf8'), abs };
}

/** The largest agent file of a plugin that is taken in, as readSource. */
const AGENT_BYTES = 256 * 1024;
/** How long the queue lock is waited for: the board calls this too, and it answers nobody meanwhile. */
const LOCK_WAIT_MS = 10_000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The most findings of the scan that a dialog shows for one agent file. */
const NOTES_MAX = 20;
const oneLine = (s) => String(s).replace(/[\p{C}\s]+/gu, ' ').trim();

/**
 * What a dialog shows of a plugin's agent file before the yes: { name, file, tools, level, notes, sha256 }. notes: the red and
 * yellow findings of the scan, a short line each, red first. sha256 is the same with either kind of line end.
 */
function agentFacts({ name, file }, data) {
  const HS = require('./helperScan.js');
  const text = data.toString('utf8');
  const { level, findings } = HS.scanHelper(text);
  const tools = HS.readFrontmatter(text.split(/\r?\n/)).entries.filter((e) => e.key === 'tools').map((e) => (e.list ? e.list.join(', ') : e.value));
  const found = ['red', 'yellow'].flatMap((l) => findings.filter((f) => f.level === l)).map((f) => `${f.level}, line ${f.line}: ${oneLine(f.text)}`);
  return {
    name,
    file,
    tools: oneLine(tools.join(', ')) || 'every tool',
    level,
    notes: found.length > NOTES_MAX ? [...found.slice(0, NOTES_MAX), `${found.length - NOTES_MAX} more`] : found,
    sha256: sha256(Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8')),
  };
}

/** The custom helpers in queue.json that a plugin brought. */
const broughtBy = (queue, plugin) =>
  Object.entries(isObject(queue?.helpers) ? queue.helpers : {})
    .filter(([, h]) => isObject(h) && h.source === 'custom' && h.plugin === plugin)
    .map(([name]) => name);

/** The line about a reviewer whose file nobody has said yes to. */
const approveLine = (name, rel, sha, red) =>
  `The reviewer ${name} is not approved${red ? ' (the scan of its file is RED)' : ''}, so it never runs. Read ${rel}, then: ravenseat helpers approve ${name} --sha256 ${sha}${red ? ' --force' : ''}`;

/**
 * Makes `wanted` the reviewers a plugin has here: each a custom helper with a copy in .claude/agents/, under the same rule
 * of hashes. A name that is taken stays what it was, and a copy the user changed is never written over or deleted.
 * @param {string} plugin the plugin's name
 * @param {{ name: string, text: string }[]} wanted its agent files; none when the plugin is removed
 * @param {{ root: string, folder: string, config?: object, yes?: boolean }} o folder: the data folder; yes: the user was
 *   shown these files and said yes, which approves them, but never one whose scan is red
 * @returns {string[]} what the user has to know, a line each. Throws, with the files as they were, when the queue cannot be written
 */
function setPluginReviewers(plugin, wanted, { root, folder, config = {}, yes = false }) {
  const HS = require('./helperScan.js');
  const FB = require('./store/fileBackend.js');
  const st = require('./store/index.js').openStore({ folder, lockWaitMs: LOCK_WAIT_MS });
  if (!wanted.length && !broughtBy(st.readJson('queue'), plugin).length) return [];
  const at = new Date().toISOString();
  const lines = [];
  const undo = [];
  const gone = [];
  const copyOf = (name) => {
    const rel = HELP.agentFile(name);
    const abs = path.join(root, ...rel.split('/'));
    return { rel, abs, there: fs.lstatSync(abs, { throwIfNoEntry: false }) !== undefined, hash: fileHash(root, rel) };
  };
  const put = ({ abs, there }, text) => {
    const before = there ? fs.readFileSync(abs) : null;
    if (there) FB.writeText(abs, text);
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text, { flag: 'wx' }); // never over a file that came after the look
    }
    undo.push(() => (there ? fs.writeFileSync(abs, before) : fs.rmSync(abs, { force: true })));
  };

  const takeOut = (helpers, name) => {
    const copy = copyOf(name);
    const { plugin: _plugin, ...mine } = helpers[name];
    if (copy.there && copy.hash !== mine.sha256) {
      helpers[name] = mine;
      lines.push(`You have changed ${copy.rel}, so it stays, as a helper of your own (ravenseat helpers).`);
      return;
    }
    delete helpers[name];
    if (copy.there) gone.push(copy.abs);
  };

  const takeIn = (helpers, { name, text }) => {
    const copy = copyOf(name);
    const old = isObject(helpers[name]) && helpers[name].plugin === plugin ? helpers[name] : null;
    if (old && copy.there && copy.hash !== old.sha256) {
      lines.push(`You have changed ${copy.rel}, so it stays as it is. For the plugin's own: delete that file, remove the plugin and add it again.`);
      return;
    }
    if (!old) {
      const taken = HELP.checkNewName(name, { config, setup: HELP.helperSetup(config, { helpers }), fileExists: copy.there, pluginAgents: pluginAgentNames() }).error;
      if (taken) return void lines.push(`The reviewer ${name} is left out: there is already an agent with that name, and it stays the one that is used.`);
    }
    const agent = Buffer.byteLength(text) > AGENT_BYTES ? null : HELP.withAgentName(text, name);
    if (agent === null) {
      // The old copy goes too: it is not the reviewer of this version.
      if (old) takeOut(helpers, name);
      return void lines.push(`The reviewer ${name} is left out: its file is no agent definition (--- name, description, tools ---) of at most 256 kB.`);
    }
    const sha = sha256(Buffer.from(agent, 'utf8'));
    if (copy.hash !== sha) put(copy, agent);
    const scan = HS.scanHelper(agent);
    const summary = HS.scanSummary(scan, sha, at);
    const red = scan.level === 'red';
    helpers[name] = {
      ...(old ?? { source: 'custom', plugin, path: copy.rel, added_at: at, title: name, text: `A reviewer from the plugin ${plugin}.`, classes: [], labels: [], paths: [], enabled: false }),
      sha256: sha,
      scan: summary,
      ...(yes && !red ? { approved_sha256: sha, approved_path: copy.rel, approved_by: `the yes to the plugin ${plugin}`, approved_at: at, approved_scan: { ...summary, forced: false } } : {}),
    };
    if (helpers[name].approved_sha256 !== sha) lines.push(approveLine(name, copy.rel, sha, red));
    else if (copy.hash !== sha) lines.push(`The reviewer ${name} is approved (${copy.rel}${scan.counts.yellow ? `, with the yellow findings of its scan: ${scan.counts.yellow}` : ''}). Claude Code reads it at the next session start, or when you open /agents.`);
  };

  try {
    st.transaction(['queue'], (tx) => {
      const queue = tx.get('queue');
      if (!isObject(queue)) throw new Error('there is no queue here yet: run ravenseat init');
      const newer = require('./formatVersion.js').newerFormat(queue, 'queue.json');
      if (newer) throw new Error(newer);
      const helpers = { ...(isObject(queue.helpers) ? queue.helpers : {}) };
      for (const name of broughtBy(queue, plugin)) if (!wanted.some((w) => w.name === name)) takeOut(helpers, name);
      for (const w of wanted) takeIn(helpers, w);
      tx.put('queue', `${JSON.stringify({ ...queue, helpers, changed: at })}\n`);
    });
  } catch (e) {
    for (const back of undo.reverse()) back();
    throw e;
  }
  for (const abs of gone) fs.rmSync(abs, { force: true });
  return lines;
}

module.exports = { sha256, insideRoot, fileHash, currentHashes, verifiedSetup, pluginAgentNames, readSource, AGENT_BYTES, agentFacts, setPluginReviewers };

// =============================================================
// pluginManifest.js: reads and checks ravenseat-plugin.json, the description of a Ravenseat plugin (PLUGIN-FORMAT-1,
// format 1). The user-facing reference is plugin/docs/queue/plugins.md.
//
// A plugin is one folder .ravenseat/hooks/<name>/ with this file and its script. The file only DESCRIBES the plugin: what
// runs is still the entry under hooks.<event> in queue.config.json (lib/userHooks.js), written by lib/hookCatalog.js when
// the user turns the plugin on (under hooks.no-event when the file names no event). So nothing here runs anything, and the
// file never turns a power on by itself: only the user's yes does, stored in queue.config.json. A `may` in the file is an unknown field, and unknown fields are ignored.
//
// OPEN FOR LATER, so format 1 never has to be broken: an event or group this version does not deliver goes to
// `laterEvents` and is shown as needing a newer Ravenseat, never an error; so does a word in `needs` it does not know
// (such a plugin cannot be turned on) and any word in `wants`. "*", groups and the time log's own names only watch
// (lib/pluginEvents.js isWatch, PLUGIN-EVENTS-1): a step that waits for the
// plugin (before.merge, worktree.created, task.added) must be named in full. In `board`, panels are read here and run by
// lib/pluginPanels.js (PLUGIN-PANELS-1), and pages are served by queue-board/api/pluginPages.mjs (PLUGIN-PAGES-1); a part with
// no name is shown as needing a newer Ravenseat, never run.
//
// WHERE IT MAY POINT: run is [program, script, ...arguments]. The script is a plain relative path in the plugin's own
// folder; an absolute path, "..", or a link anywhere on the way (the real path must equal the plain one) is refused.
//
// A plugin that cannot be read gives one plain line in `problems`; the others are still listed. Texts from the file are
// shown with control, format and invisible characters as spaces (a shared plugin must not write escape codes to a terminal); in run
// such a character is an error.
// Pure except readPlugins, pollOf, scriptProblem and builtInNames (read files). Used by: lib/hookCatalog.js, lib/pluginPump.js,
// cli/pluginCommand.mjs.
// Tested in tests/orchestrator/lib/__tests__/pluginManifest.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EVENTS, MAX_TIMEOUT_SEC, scriptArg } = require('./userHooks.js');
const { isWatch } = require('./pluginEvents.js');
const { parseJson } = require('./stateFile.js');

const FORMAT = 1;
const MANIFEST_FILE = 'ravenseat-plugin.json';
/** The plugin folder in the project root (forward slashes on every OS). */
const PLUGIN_DIR = '.ravenseat/hooks';
const CATEGORIES = Object.freeze(['notify', 'issues', 'checks', 'setup', 'other']);
/** The words `needs` may hold in this version. A task that adds a feature adds its word here. events.all: watched events. commands: its own commands. decide: the task order and the number of tracks (lib/pluginDecide.js). panels: its panels on the board (lib/pluginPanels.js). pages: its own pages on the board (queue-board/api/pluginPages.mjs). poll: it is run on a timer too (lib/pluginPump.js). issues: it is a source of issues (lib/issueSources.js). types: it brings task types and agent files for reviewers (lib/taskTypes.js, lib/helperFiles.js). */
const FEATURES = Object.freeze(['events.all', 'commands', 'decide', 'panels', 'pages', 'poll', 'issues', 'types']);
/** The shortest wait between two looks of a plugin with `poll`. */
const POLL_MIN_SEC = 5;
/** The name of the built-in issue source, so no plugin with that name can be one. */
const BUILT_IN_SOURCE = 'github';
const MAX_BYTES = 64 * 1024;
const TEXT_MAX = 500;
/** The most panels, and the most pages, one plugin can have. */
const PARTS_MAX = 10;
/** The most task types, and the most reviewers, one plugin can bring. */
const TYPES_MAX = 20;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** An event name ("after.merge"), a group ("gate.*") or "*". */
const EVENT = /^(\*|[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)*(\.\*)?)$/;
const WORD = /^[a-z][a-z0-9.-]{0,63}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PROGRAM = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;
const SCRIPT_PART = /^[A-Za-z0-9._-]+$/;
/**
 * Characters that can change or hide what a terminal shows: control, format (bidi, zero width), line separators, lone
 * surrogates (Cs), everything Unicode shows as nothing, and the blank braille pattern.
 */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/u;
const UNSHOWN_RUNS = new RegExp(`${UNSHOWN.source}+`, 'gu');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A text from the file as it is shown: one line, no UNSHOWN characters, at most TEXT_MAX characters. */
function clean(v) {
  return String(v ?? '')
    .replace(UNSHOWN_RUNS, ' ')
    .trim()
    .slice(0, TEXT_MAX);
}

/** run checked: { script } (relative to the plugin's folder, without "./") or { error }. */
function checkRun(run) {
  if (!Array.isArray(run) || run.length < 2 || !run.every((x) => typeof x === 'string' && x))
    return { error: 'run must be a list with the program and the script, such as ["node", "index.mjs"]' };
  // Refused, not cleaned: run is printed at enable and in the list, and what is shown must be what runs.
  if (run.some((x) => UNSHOWN.test(x))) return { error: 'run must not hold control, format or invisible characters (such as escape codes, line breaks or text direction marks)' };
  const [program, file, ...rest] = run;
  if (!PROGRAM.test(program) || scriptArg([program])) return { error: 'run must start with a program name such as node or python, not a path or a script' };
  const script = file.replace(/^\.\//, '');
  if (!script.split('/').every((p) => SCRIPT_PART.test(p) && p !== '.' && p !== '..'))
    return { error: 'the script in run must be a file in the plugin\'s own folder, written as a relative path with "/" (no "..", no absolute path)' };
  if (rest.some((x) => path.win32.isAbsolute(x) || x.split(/[\\/=]/).includes('..'))) return { error: 'an argument in run points outside the plugin\'s own folder' };
  if (rest.includes('--block')) return { error: 'run must not hold --block: set canBlock, and the user turns blocking on' };
  return { script };
}

/** env checked: { env: [{ name, required, help }] } or { error }. A value is never read from the file. */
function checkEnv(env) {
  if (env === undefined) return { env: [] };
  const good = (e) => isObject(e) && ENV_NAME.test(typeof e.name === 'string' ? e.name : '') && ['undefined', 'boolean'].includes(typeof e.required);
  if (!Array.isArray(env) || !env.every(good)) return { error: 'env must be a list of { "name": "NAME", "required": true or false, "help": "..." }' };
  return { env: env.map((e) => ({ name: e.name, required: e.required === true, help: clean(typeof e.help === 'string' ? e.help : '') })) };
}

/** wants checked: { wants: [{ power, why }] } or { error }. Any power word is kept; none is turned on. */
function checkWants(wants) {
  const items = (Array.isArray(wants) ? wants : wants === undefined ? [] : [null]).map((w) => (typeof w === 'string' ? { power: w } : w));
  if (!items.every((w) => isObject(w) && typeof w.power === 'string' && WORD.test(w.power) && ['undefined', 'string'].includes(typeof w.why)))
    return { error: 'wants must be a list of power words, each a text such as "approve" or { "power": "approve", "why": "..." }' };
  return { wants: items.map((w) => ({ power: w.power, why: clean(w.why) })) };
}

/** commands checked (PLUGIN-CMD-1): { commands: [{ name, run, script, help }] } or { error }. */
function checkCommands(commands) {
  if (commands === undefined) return { commands: [] };
  const good = (c) => isObject(c) && typeof c.name === 'string' && NAME.test(c.name) && ['undefined', 'string'].includes(typeof c.help);
  if (!Array.isArray(commands) || !commands.every(good))
    return { error: 'commands must be a list of { "name": "report", "run": ["node", "report.mjs"], "help": "..." }, each name in lower case letters, digits and "-"' };
  const names = commands.map((c) => c.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return { error: `commands names ${twice} twice` };
  const rows = commands.map((c) => ({ name: c.name, run: c.run, help: clean(c.help), ...checkRun(c.run) }));
  const bad = rows.find((c) => c.error);
  return bad ? { error: `command ${bad.name}: ${bad.error}` } : { commands: rows.map((c) => ({ ...c, run: [...c.run] })) };
}

/** The file of a page checked: {} or { error }. One HTML file in the plugin's own folder. */
function checkPageFile(file) {
  const good = typeof file === 'string' && /\.html$/i.test(file) && file.split('/').every((p) => SCRIPT_PART.test(p) && p !== '.' && p !== '..');
  return good ? {} : { error: 'file must be an .html file in the plugin\'s own folder, written as a relative path with "/" (no "..", no absolute path)' };
}

/** The named parts of one list in board, checked: { rows: [{ name, title, ...read(part) }] } or { error }. */
function boardList(list, kind, read) {
  const named = list.filter((p) => p.name !== undefined);
  if (!named.every((p) => typeof p.name === 'string' && NAME.test(p.name))) return { error: `the name of a ${kind} must be lower case letters, digits and "-" (at most 40)` };
  if (named.length > PARTS_MAX) return { error: `board can have at most ${PARTS_MAX} ${kind}s` };
  const names = named.map((p) => p.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return { error: `board names ${twice} twice` };
  const rows = named.map((p) => ({ name: p.name, title: typeof p.title === 'string' ? clean(p.title) : '', ...read(p) }));
  const bad = rows.find((p) => p.error || !p.title);
  return bad ? { error: `${kind} ${bad.name}: ${bad.error ?? 'it needs a title'}` } : { rows };
}

/**
 * board checked: { panels: [{ name, title, run, script }], pages: [{ name, title, file }], later } or { error }. later: it holds
 * a part written in a way this version does not know (with no name, so the user could not place it).
 */
function checkBoard(board) {
  if (board === undefined) return { panels: [], pages: [], later: false };
  const [panels, pages] = isObject(board) ? [board.panels ?? [], board.pages ?? []] : [];
  if (![panels, pages].every((p) => Array.isArray(p) && p.every(isObject))) return { error: 'board must be { "panels": [...], "pages": [...] } with objects in the lists' };
  const a = boardList(panels, 'panel', (p) => ({ run: p.run, ...checkRun(p.run) }));
  const b = boardList(pages, 'page', (p) => ({ file: p.file, ...checkPageFile(p.file) }));
  if (a.error || b.error) return { error: a.error ?? b.error };
  return { panels: a.rows.map((p) => ({ ...p, run: [...p.run] })), pages: b.rows, later: a.rows.length < panels.length || b.rows.length < pages.length };
}

/** issues checked: { issues: { run, script, every } | null } or { error }. every: how often it asks to be fetched, or null. */
function checkIssues(issues, name) {
  if (issues === undefined) return { issues: null };
  if (!isObject(issues)) return { error: 'issues must be { "run": ["node", "issues.mjs"], "every": "1h" }' };
  if (name === BUILT_IN_SOURCE) return { error: `a plugin named ${BUILT_IN_SOURCE} cannot be an issue source: that is the built-in one` };
  const run = checkRun(issues.run);
  if (run.error) return { error: `issues: ${run.error}` };
  if (issues.every !== undefined && !require('./issueStore.js').everyMinutes(issues.every)) return { error: 'issues: every must be a time such as "30m", "3h" or "1d" (at most 30 days)' };
  return { issues: { run: [...issues.run], script: run.script, every: issues.every ?? null } };
}

/**
 * types and reviewers checked: { types, reviewers: [{ name, file }] } or { error }. types: as in the file, or null; what is
 * wrong inside one is left out with a line when it is read (lib/taskTypes.js), as in the user's own taskTypes. A reviewer is
 * an agent file in the plugin's own folder, and the file's name is the reviewer's.
 */
function checkTypes(types, files) {
  if (types !== undefined && !(isObject(types) && Object.keys(types).length <= TYPES_MAX && Object.entries(types).every(([k, v]) => NAME.test(k) && isObject(v))))
    return { error: `types must be { "<name>": { "base": "D", ... } } with at most ${TYPES_MAX} types, each name in lower case letters, digits and "-"` };
  const inside = (f) => typeof f === 'string' && f.split('/').every((p) => SCRIPT_PART.test(p) && p !== '.' && p !== '..');
  const nameOf = (f) => path.posix.basename(f, '.md');
  if (files !== undefined && !(Array.isArray(files) && files.length <= TYPES_MAX && files.every((f) => inside(f) && f.endsWith('.md') && NAME.test(nameOf(f)))))
    return { error: `reviewers must be a list of at most ${TYPES_MAX} agent files in the plugin's own folder, such as "agents/my-reviewer.md" (a relative path with "/", no "..", no absolute path, the name in lower case letters, digits and "-")` };
  const reviewers = (files ?? []).map((file) => ({ name: nameOf(file), file }));
  const twice = reviewers.find((r, i) => reviewers.findIndex((x) => x.name === r.name) !== i);
  return twice ? { error: `reviewers names ${twice.name} twice` } : { types: types && Object.keys(types).length ? types : null, reviewers };
}

/**
 * One manifest object checked.
 * @param {unknown} m the parsed file
 * @returns {{ plugin: object|null, error: string|null }} plugin: { name, version, title, description, author, homepage,
 *   category, run, script, events, laterEvents, needs, unknownNeeds, timeoutSec, poll, env, canBlock, wants, panels, pages, boardParts, commands, issues, types, reviewers }.
 *   types and reviewers: checkTypes'; issues: { run, script, every } of an issue source, or null; poll: the seconds between two looks for answers, or null; events: the ones this version delivers, direct and watched (empty for a plugin with only commands, panels or pages); laterEvents: the rest; panels: [{ name, title, run, script }],
 *   run by lib/pluginPanels.js; pages: [{ name, title, file }]; boardParts: it has board parts this version does not know (never run); commands: [{ name, run, script, help }], run by cli/pluginCommand.mjs
 */
function checkManifest(m) {
  const no = (error) => ({ plugin: null, error });
  if (!isObject(m)) return no('is not a JSON object');
  if (Number.isInteger(m.format) && m.format > FORMAT) return no(`has format ${m.format}, and this Ravenseat reads format ${FORMAT}: update Ravenseat to use this plugin`);
  if (m.format !== FORMAT) return no(`needs "format": ${FORMAT}`);
  const errors = [];
  const say = (ok, line) => {
    if (!ok) errors.push(line);
  };
  say(typeof m.name === 'string' && NAME.test(m.name), 'name must be lower case letters, digits and "-" (at most 40)');
  say(typeof m.version === 'string' && VERSION.test(m.version), 'version must be a short text such as "1.0.0"');
  say(typeof m.title === 'string' && clean(m.title) !== '', 'title is missing');
  for (const k of ['description', 'author', 'homepage']) say(m[k] === undefined || typeof m[k] === 'string', `${k} must be a text`);
  if (typeof m.homepage === 'string' && m.homepage) say(/^https?:\/\//i.test(m.homepage), 'homepage must start with https:// or http://');
  say(m.category === undefined || CATEGORIES.includes(m.category), `category must be one of ${CATEGORIES.join(', ')}`);
  say(m.canBlock === undefined || typeof m.canBlock === 'boolean', 'canBlock must be true or false');
  say(m.timeoutSec === undefined || (Number.isFinite(m.timeoutSec) && m.timeoutSec > 0), 'timeoutSec must be a number of seconds above 0');
  const words = (v, re) => Array.isArray(v) && v.every((x) => typeof x === 'string' && re.test(x));
  const events = m.events === undefined ? [] : m.events;
  say(words(events, EVENT), 'events must be a list of event names ("after.merge"), groups ("gate.*") or "*"');
  say(m.needs === undefined || words(m.needs, WORD), 'needs must be a list of feature words');
  say(m.poll === undefined || (Number.isFinite(m.poll) && m.poll >= POLL_MIN_SEC), `poll must be a number of seconds, ${POLL_MIN_SEC} or more`);
  // The reader runs only the plugins that watch, so with direct events alone the timer would never start.
  if (m.poll !== undefined && words(events, EVENT)) say(!events.every((e) => EVENTS.includes(e)), 'poll needs an event to watch in events, such as "question.opened"');
  // Without the word an older Ravenseat turns the plugin on without its timer and says nothing.
  if (m.poll !== undefined && (m.needs === undefined || words(m.needs, WORD))) say(Boolean(m.needs?.includes('poll')), 'poll needs the word "poll" in needs: add "needs": ["events.all", "poll"]');
  const run = checkRun(m.run);
  const env = checkEnv(m.env);
  const wants = checkWants(m.wants);
  const board = checkBoard(m.board);
  const commands = checkCommands(m.commands);
  const issues = checkIssues(m.issues, m.name);
  // Without the word an older Ravenseat turns the plugin on without its source and says nothing.
  if (issues.issues && (m.needs === undefined || words(m.needs, WORD))) say(Boolean(m.needs?.includes('issues')), 'issues needs the word "issues" in needs: add "needs": ["issues"]');
  const types = checkTypes(m.types, m.reviewers);
  const brings = Boolean(types.types || types.reviewers?.length);
  // The same: an older Ravenseat would turn it on and say nothing of its types.
  if (brings && (m.needs === undefined || words(m.needs, WORD))) say(Boolean(m.needs?.includes('types')), 'types and reviewers need the word "types" in needs: add "needs": ["types"]');
  for (const part of [run, env, wants, board, commands, issues, types]) if (part.error) errors.push(part.error);
  // Without an event it still has something to do when it has one of the other parts. A part with an error has its own line.
  if (Array.isArray(events) && !events.length && !board.error && !commands.error && !issues.error && !types.error)
    say(commands.commands.length + board.panels.length + board.pages.length > 0 || issues.issues !== null || brings, 'the plugin needs at least one event ("after.merge"), group ("gate.*") or "*" in events, or a command, panel, page or issue source');
  if (errors.length) return no(errors.join('; '));
  return {
    error: null,
    plugin: {
      name: m.name,
      version: m.version,
      title: clean(m.title),
      description: clean(m.description),
      author: clean(m.author),
      homepage: clean(m.homepage),
      category: m.category ?? 'other',
      run: [...m.run],
      script: run.script,
      events: [...new Set(events)].filter((e) => EVENTS.includes(e) || isWatch(e)),
      laterEvents: [...new Set(events)].filter((e) => !EVENTS.includes(e) && !isWatch(e)),
      needs: [...(m.needs ?? [])],
      unknownNeeds: (m.needs ?? []).filter((w) => !FEATURES.includes(w)),
      timeoutSec: m.timeoutSec === undefined ? null : Math.min(Math.ceil(m.timeoutSec), MAX_TIMEOUT_SEC),
      poll: m.poll ?? null,
      env: env.env,
      canBlock: m.canBlock === true,
      wants: wants.wants,
      panels: board.panels,
      pages: board.pages,
      boardParts: board.later,
      commands: commands.commands,
      issues: issues.issues,
      types: types.types,
      reviewers: types.reviewers,
    },
  };
}

/** True when the real path of root/rel is the plain one: no link anywhere on the way. Throws when it is missing. */
function isPlainPath(root, rel) {
  return path.relative(fs.realpathSync(root), fs.realpathSync(path.join(root, ...rel.split('/')))) === path.join(...rel.split('/'));
}

/** Why a script (or another file, `what`) in a plugin's folder cannot be used (missing, a link on the way, no file), or null. */
function scriptProblem(root, folder, script, what = 'script') {
  const rel = `${PLUGIN_DIR}/${folder}/${script}`;
  try {
    if (!isPlainPath(root, rel)) return `the ${what} ${script} is a link, or is reached through one`;
    return fs.statSync(path.join(root, ...rel.split('/'))).isFile() ? null : `the ${what} ${script} is not a file`;
  } catch {
    return `the ${what} ${script} is missing`;
  }
}

/** The words `ravenseat` itself runs: the queue commands, its scripts, their short names and help. No plugin can have one. */
function builtInNames() {
  const scripts = fs
    .readdirSync(path.join(__dirname, '..'))
    .filter((f) => f.endsWith('.mjs') && !f.startsWith('hook-'))
    .map((f) => f.slice(0, -'.mjs'.length));
  return new Set(require('./cliHelp.js').knownCommands(scripts));
}

/** One plugin folder read: { plugin } or { error, missing? } (missing: it has no manifest). */
function readFolder(root, folder) {
  const dir = `${PLUGIN_DIR}/${folder}`;
  const file = path.join(root, ...dir.split('/'), MANIFEST_FILE);
  let text;
  try {
    if (!isPlainPath(root, dir)) return { error: 'the folder is a link, or is reached through one' };
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return { error: `${MANIFEST_FILE} is not a plain file` };
    if (stat.size > MAX_BYTES) return { error: `${MANIFEST_FILE} is over ${MAX_BYTES / 1024} KB` };
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { error: `has no ${MANIFEST_FILE}, so it is not read as a plugin`, missing: true };
    return { error: `could not read ${MANIFEST_FILE} (${e?.code ?? 'error'})` };
  }
  let obj;
  try {
    obj = parseJson(text);
  } catch {
    return { error: `${MANIFEST_FILE} is not valid JSON` };
  }
  const r = checkManifest(obj);
  if (r.error) return { error: `${MANIFEST_FILE}: ${r.error}` };
  const problem = scriptProblem(root, folder, r.plugin.script) ?? r.plugin.reviewers.map((x) => scriptProblem(root, folder, x.file, 'agent file')).find(Boolean);
  return problem ? { error: problem } : { plugin: { ...r.plugin, rel: `${dir}/${r.plugin.script}` } };
}

/** What the user's yes to a plugin's task types is bound to: a hash of them as they are in its file, or null without types. */
const typesMark = (types) => (types ? `sha256:${crypto.createHash('sha256').update(JSON.stringify(types)).digest('hex')}` : null);

/** The folders whose types were read: file -> { key, plugin }. A file that was written since has another key. */
const typesRead = new Map();

/** One plugin's file for its types, read again only when it was written: readFolder's plugin, or null. */
function pluginForTypes(root, name) {
  const file = path.join(root, ...PLUGIN_DIR.split('/'), name, MANIFEST_FILE);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  const key = stat ? `${stat.mtimeNs}:${stat.size}:${stat.ino}` : null;
  const seen = typesRead.get(file);
  if (seen && seen.key === key) return seen.plugin;
  const plugin = key ? (readFolder(root, name).plugin ?? null) : null;
  typesRead.set(file, { key, plugin });
  return plugin;
}

/**
 * The task types of the plugins that are on, in the plugins' own order (by name): { types: [{ name, raw, plugin }], problems: [text] }.
 * A plugin that was added (a record under `plugins`) gives them only as they were at the user's yes. Nothing is read
 * when no entry under `hooks` runs a script in a plugin's folder.
 * @param {{ root?: string, hooks?: object, plugins?: object }|null} cfg
 */
function pluginTypes(cfg) {
  const out = { types: [], problems: [] };
  if (!cfg?.root || !isObject(cfg.hooks)) return out;
  const scripts = Object.values(cfg.hooks).flatMap((list) => (Array.isArray(list) ? list : [])).map((e) => (isObject(e) ? scriptArg(e.cmd) : null));
  const folderOf = (s) => path.relative(path.join(cfg.root, ...PLUGIN_DIR.split('/')), path.resolve(cfg.root, s.replace(/\\/g, '/'))).split(path.sep);
  const names = [...new Set(scripts.filter(Boolean).map(folderOf).filter((p) => p.length > 1 && NAME.test(p[0])).map((p) => p[0]))].sort();
  for (const name of names) {
    let plugin;
    try {
      plugin = pluginForTypes(cfg.root, name);
    } catch {
      continue; // error-ignored: the folder cannot be read now; ravenseat plugins says why
    }
    if (!plugin?.types || plugin.name !== name || plugin.unknownNeeds.length) continue;
    const record = isObject(cfg.plugins) && Object.hasOwn(cfg.plugins, name) ? cfg.plugins[name] : null;
    if (record && record.types !== typesMark(plugin.types)) {
      out.problems.push(`the types of the plugin ${name} are not the ones you said yes to, so they are left out (ravenseat plugins update ${name}, or remove it and add it again)`);
      continue;
    }
    for (const [type, raw] of Object.entries(plugin.types)) out.types.push({ name: type, raw, plugin: name });
  }
  return out;
}

/**
 * The `poll` of the plugin in a folder: the seconds, null when it has none, undefined when its files cannot be read now (an
 * update that is being written).
 */
function pollOf(root, name) {
  const { plugin } = readFolder(root, name);
  if (!plugin) return undefined;
  return plugin.name === name ? plugin.poll : null;
}

/**
 * Every plugin folder under .ravenseat/hooks/, in name order. A single-file hook there is no plugin folder and is left
 * alone.
 * @param {string} root the project root
 * @param {{ taken?: string[] }} [o] names already in use (the shipped samples)
 * @returns {{ plugins: object[], problems: { folder: string, line: string, missing: boolean }[] }} plugin: checkManifest's
 *   fields plus rel, the script's path as the config names it
 */
function readPlugins(root, { taken = [] } = {}) {
  const plugins = [];
  const problems = [];
  const base = path.join(root, ...PLUGIN_DIR.split('/'));
  const add = (folder, error, missing = false) => problems.push({ folder, line: `${clean(folder ? `${PLUGIN_DIR}/${folder}` : PLUGIN_DIR)}: ${error}`, missing });
  // One entry that cannot be looked up (a link to itself, no access) is a line of its own; the others are still read.
  const isFolder = (f) => {
    try {
      return fs.statSync(path.join(base, f), { throwIfNoEntry: false })?.isDirectory() === true;
    } catch (e) {
      add(f, `could not be read (${e?.code ?? 'error'})`);
      return false;
    }
  };
  let folders;
  try {
    folders = fs
      .readdirSync(base)
      .filter((f) => !f.startsWith('.') && f !== 'node_modules' && isFolder(f))
      .sort();
  } catch (e) {
    if (e?.code !== 'ENOENT') add('', `could not be read (${e?.code ?? 'error'})`);
    return { plugins, problems };
  }
  const used = new Map(taken.map((n) => [n, 'a sample that ships with Ravenseat']));
  const builtIn = folders.length ? builtInNames() : new Set();
  for (const folder of folders) {
    const r = readFolder(root, folder);
    if (r.error) {
      add(folder, r.error, r.missing === true);
      continue;
    }
    const { name } = r.plugin;
    if (used.has(name)) add(folder, `the name ${name} is already used by ${used.get(name)}`);
    else if (name !== folder) add(folder, `the name in ${MANIFEST_FILE} is ${name}; the folder must have the same name`);
    else if (builtIn.has(name)) add(folder, `${name} is a ravenseat command, so a plugin cannot have that name`);
    else {
      used.set(name, `the plugin in ${PLUGIN_DIR}/${folder}`);
      plugins.push(r.plugin);
    }
  }
  return { plugins, problems };
}

module.exports = { FORMAT, MANIFEST_FILE, PLUGIN_DIR, CATEGORIES, POLL_MIN_SEC, clean, checkManifest, typesMark, pluginTypes, pollOf, readPlugins, scriptProblem, builtInNames };

// =============================================================
// queue-board/api/hooks.mjs: the Hooks panel's routes (HOOKS-BOARD-1).
//
// GET /api/hooks lists every catalog sample (lib/hookCatalog.js SAMPLES: name, its events, what it does, blockable, on or
// off for this project, edited by you) and every other hook under hooks.<event> in queue.config.json ("your own
// hook", read only), each with the last run from <dataFolder>/hooks.log when the log has one. The env variables a
// sample reads are shown as set or not set, never the value. An own hook's command is shown redacted (shownCmd).
// POST /api/hooks { name, on, block? } runs the same code as `ravenseat hooks enable|disable <name>`
// (hookCatalog.enableSample / disableSample): no second implementation.
//
// THE PLUGINS TAB (PLUGIN-CREATE-1): GET /api/plugins (installed and catalog), /api/plugin-file?name=[&file=] (the files, or
// the text of one), /api/plugin-log[?name=] (the last runs), and POST /api/plugin { do, ... }: look, fetch, update-look,
// update, remove, on, off, create, test. The same code as `ravenseat plugins` (lib/pluginFetch.js, lib/pluginCreate.js). A
// fetch or an update names the commit that was shown and does nothing without it; a test says that it is a real run and
// runs only with run: true. No route writes to a plugin file that is there, except an update or a remove.
// GET /api/plugins?panels=1[&only=<ids>][&not=<ids>] gives the plugins' own panels (lib/pluginPanels.js): the last answers, at
// once; a plugin runs in the background and no request waits for it. GET /api/plugins?pages=1 lists the plugins' own pages
// (pluginPages.mjs).
//
// All are off in demo mode (409, the demo board must never write the real project's config). lib/demoMode.js
// refuses an unknown route already; the check here holds even if the allow-list ever names these routes.
//
// The pure part (hooksList, hooksToggle, sampleEnv, lastRuns, shownCmd) takes its paths as arguments, so the tests run
// it on a temp project. hookRoutes(ctx) binds it to the server's context.
//
// Used by: queue-board.mjs (GET lines, the POST of /api/plugin and write()). Tested in
// tests/orchestrator/lib/__tests__/queueBoardHooks.test.ts and pluginCreate.test.ts, and with a server in
// tests/orchestrator/__tests__/pluginRoutes.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pageAnswer, pageRows, pagesProblem } from './pluginPages.mjs';

const require = createRequire(import.meta.url);
const HC = require('../../lib/hookCatalog.js');
const UH = require('../../lib/userHooks.js');
const { isWatch } = require('../../lib/pluginEvents.js');
const PF = require('../../lib/pluginFetch.js');
const PC = require('../../lib/pluginCreate.js');
const PP = require('../../lib/pluginPanels.js');
const PM = require('../../lib/pluginManifest.js');
const { orNull } = require('../../lib/smallHelpers.js');

/** The refusal in demo mode (the same words as lib/demoMode.js for settings). */
export const DEMO_REFUSAL = 'Not in demo mode: hooks change your project\'s queue.config.json, so they are off on the demo board.';

/** How much of hooks.log is read from the end for the last runs (the log keeps its last 500 rows). */
const LOG_TAIL_BYTES = 256 * 1024;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const readText = (file) => orNull(() => fs.readFileSync(file, 'utf8'));

/** Control characters (C0, DEL) and the two Unicode line breaks as one space each: one line stays one line. */
function oneLine(s) {
  let out = '';
  for (const c of String(s ?? '')) {
    const n = c.codePointAt(0);
    out += n < 0x20 || n === 0x7f || n === 0x2028 || n === 0x2029 ? ' ' : c;
  }
  return out;
}

/**
 * The env variables a sample reads: every `const ENV = 'NAME'` in its source (the notify samples name their one
 * variable that way). Read from the shipped file, so the list never drifts from the sample.
 * @returns {string[]}
 */
export function sampleEnv(source) {
  const out = [];
  for (const m of String(source ?? '').matchAll(/\bconst ENV\w* = '([A-Z][A-Z0-9_]*)'/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/**
 * The one mask for every text of a plugin that the board sends (a note, a log row, why it is paused): the env values that any
 * installed plugin or any sample reads (also one that no longer ships), and every secret by its name. With the name a log row was written under (`hook`), a
 * row of a plugin that is gone or cannot be read hides every env value: nothing says any more which ones it read. A hook set
 * up by hand (`hooks`, the configuration's) never named any, so its rows stay as they are. A row from before an installed
 * plugin's manifest was last written (`time`, the row's) hides every env value too: the manifest may have named others then.
 * @returns {(text: string, hook?: string, time?: unknown) => string}
 */
function logMask({ root, env, hooks = {}, sampleDir = HC.SAMPLE_DIR }) {
  const { plugins } = HC.installedPlugins({ root, env });
  const names = [...plugins, ...HC.RETIRED].flatMap((p) => p.env.map((e) => e.name));
  const mask = PC.masker([...names, ...HC.SAMPLES.flatMap((s) => sampleEnv(readText(path.join(sampleDir, s.file))))], env);
  const byHand = Object.values(isObject(hooks) ? hooks : {}).flat().filter((e) => isObject(e) && Array.isArray(e.cmd) && e.cmd.length && e.plugin === undefined);
  const known = new Set([...HC.SAMPLES.map((s) => loggedName(s.name)), ...byHand.map((e) => UH.hookName(e.cmd.map(String)))]);
  const written = new Map(plugins.map((p) => [loggedName(p.name), manifestTime(root, p.name)]));
  const isKnown = (hook, time) => {
    const at = Date.parse(String(time));
    return hook === undefined || known.has(hook) || (Number.isFinite(at) && at >= written.get(hook));
  };
  let every = null;
  return (text, hook, time) => (isKnown(hook, time) ? mask(text) : (every ??= PC.masker(Object.keys(env), env))(text));
}

/** When an installed plugin's manifest was last written (ms), or NaN when that cannot be read. */
function manifestTime(root, name) {
  try {
    return fs.statSync(path.join(root, ...PM.PLUGIN_DIR.split('/'), name, PM.MANIFEST_FILE)).mtimeMs;
  } catch {
    return NaN; // error-ignored: no row counts as newer, so more is hidden
  }
}

/**
 * The last run per hook from hooks.log text: a Map of `<event> <hook>` to { time, result, exit, note }. A broken row is
 * skipped. The note is the log's own quoted short note (lib/userHooks.js logRow), never a payload, through `mask` (logMask).
 */
export function lastRuns(text, mask) {
  const out = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(row) || typeof row.event !== 'string' || typeof row.hook !== 'string') continue;
    out.set(`${row.event} ${row.hook}`, {
      time: typeof row.time === 'string' ? row.time : null,
      result: typeof row.result === 'string' ? row.result : null,
      exit: Number.isInteger(row.exit) ? row.exit : null,
      note: typeof row.note === 'string' ? mask(row.note, row.hook, row.time).slice(0, 300) : null,
    });
  }
  return out;
}

/** The end of hooks.log (null when there is none). */
function readLogTail(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const from = Math.max(0, size - LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const text = buf.toString('utf8');
    return from > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * An own hook's command as the page shows it: redacted like every stored agent text (lib/storeText.js: the secret
 * scan's patterns, JWT, Bearer, name=value), each URL cut to its scheme and host (a webhook's path or query is its
 * secret, and most webhook formats have no pattern; user:password@ goes too), control characters as spaces, at most
 * 300 characters. A failed redaction shows the WITHHELD text, never the raw command.
 * @param {string[]} cmd
 * @returns {string}
 */
export function shownCmd(cmd) {
  const ST = require('../../lib/storeText.js');
  const text = ST.storeText(cmd.join(' ').slice(0, 4000));
  if (text === ST.WITHHELD) return text;
  const cut = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@]*@)?([^\s/?#@]+)[^\s]*/gi, (whole, scheme, host) => (whole === `${scheme}${host}` ? whole : `${scheme}${host}/…`));
  return oneLine(cut).slice(0, 300);
}

/** The newest of some lastRuns rows, or null. */
const newest = (rows) => rows.filter(Boolean).reduce((a, b) => (a && (a.time ?? '') >= (b.time ?? '') ? a : b), null);

/** The event a run is logged under: every batch of watched events is `events` (lib/pluginPump.js). */
const loggedAs = (event) => (isWatch(event) ? 'events' : event);
/** The name a plugin's runs are logged under: its own, and for a sample the name of its script. */
const loggedName = (name) => (HC.sampleFor(name) ? UH.hookName(['node', HC.scriptRel(name)]) : name);

/**
 * The panel's data.
 * @param {{ root: string, configFile: string, folder: string, env?: object, sampleDir?: string }} o
 * @returns {{ ok: true, samples: object[], own: object[], configError: string|null }}
 */
export function hooksList({ root, configFile, folder, env = process.env, sampleDir = HC.SAMPLE_DIR }) {
  let cfg = {};
  let configError = null;
  const text = readText(configFile);
  if (text != null && text.trim()) {
    try {
      cfg = JSON.parse(text.replace(new RegExp('^\\uFEFF'), ''));
    } catch (e) {
      configError = `queue.config.json is not valid JSON (${e.message})`;
    }
  }
  const hooks = isObject(cfg) && isObject(cfg.hooks) ? cfg.hooks : {};
  const runs = lastRuns(readLogTail(path.join(folder, UH.LOG_FILE)), logMask({ root, env, hooks, sampleDir }));
  const folders = HC.folderSamples(sampleDir);
  const sampleTests = new Map([...HC.SAMPLES.map((s) => [s.name, HC.runsSample(root, s.name)]), ...folders.map((p) => [p.name, HC.runsPlugin(root, p.name)])]);
  const files = HC.SAMPLES.map((s) => {
    const rel = HC.scriptRel(s.name);
    const runsIt = sampleTests.get(s.name);
    // FIX-HOOKS-SAMPLES-1 (external review M2): a multi-event sample (notify-sound, the team syncs) is wired on each of
    // its events; it is on when any of them runs it, and its last run is the newest over all of them.
    const events = Array.isArray(s.events) && s.events.length ? [...s.events] : [s.event];
    const entries = events.flatMap((ev) => (Array.isArray(hooks[ev]) ? hooks[ev] : []).filter(runsIt).map((e) => ({ ev, e })));
    const shipped = readText(path.join(sampleDir, s.file));
    const copy = readText(path.join(root, ...rel.split('/')));
    const hook = UH.hookName(['node', rel]);
    const last = newest(events.map((ev) => runs.get(`${ev} ${hook}`)));
    return {
      name: s.name,
      event: s.event,
      events,
      onEvents: [...new Set(entries.map((x) => x.ev))],
      purpose: s.purpose,
      title: s.title, category: s.category,
      blockable: s.blockable,
      on: entries.length > 0,
      blocking: entries.some((x) => x.e.cmd.includes('--block')),
      script: rel,
      shipped: shipped != null,
      copy: copy == null ? 'none' : shipped != null && copy === shipped ? 'same' : 'edited',
      env: sampleEnv(shipped).map((name) => ({ name, set: typeof env[name] === 'string' && env[name] !== '' })),
      last,
    };
  });
  /** A plugin that ships as a folder (hookCatalog.js folderSamples), with the same fields as a sample that is one file. */
  const folderRow = (p) => {
    const entries = Object.entries(hooks).flatMap(([ev, list]) => (Array.isArray(list) ? list : []).filter(sampleTests.get(p.name)).map((e) => ({ ev, e })));
    return {
      name: p.name,
      event: p.events[0],
      events: p.events,
      onEvents: [...new Set(entries.map((x) => x.ev))],
      purpose: p.description,
      title: p.title, category: p.category,
      blockable: p.canBlock,
      on: entries.length > 0,
      blocking: entries.some((x) => x.e.cmd.includes('--block')),
      script: `${HC.HOOK_DIR}/${p.name}/`,
      shipped: true,
      copy: HC.folderCopy(root, p.name, sampleDir),
      env: p.env.map(({ name }) => ({ name, set: typeof env[name] === 'string' && env[name] !== '' })),
      last: newest([...new Set(p.events.map(loggedAs))].map((ev) => runs.get(`${ev} ${p.name}`))),
    };
  };
  const samples = [...files, ...folders.map(folderRow)];
  const own = [];
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (!isObject(e) || !Array.isArray(e.cmd) || !e.cmd.length) continue;
      if ([...sampleTests.values()].some((runsIt) => runsIt(e))) continue;
      const cmd = e.cmd.map((a) => String(a));
      const name = UH.entryName({ ...e, cmd });
      own.push({ event, name, cmd: shownCmd(cmd), required: e.required === true, last: runs.get(`${loggedAs(event)} ${name}`) ?? null });
    }
  }
  return { ok: true, samples, own, configError };
}

/**
 * On or off for one sample: hookCatalog.enableSample / disableSample, the code `ravenseat hooks enable|disable` runs.
 * @param {{ name?: unknown, on?: unknown, block?: unknown }} b the POST body
 * @param {{ root: string, configFile: string, write?: Function, sampleDir?: string }} o write: a test writer (default: the atomic write)
 * @returns {{ status: number, answer: object }}
 */
export function hooksToggle(b, { root, configFile, write, sampleDir = HC.SAMPLE_DIR }) {
  const no = (message) => ({ status: 400, answer: { ok: false, message } });
  const name = typeof b?.name === 'string' ? b.name : '';
  const folder = HC.folderSamples(sampleDir).find((p) => p.name === name);
  const s = HC.sampleFor(name) ?? (folder && { blockable: folder.canBlock });
  if (!s) return no('unknown sample');
  if (typeof b.on !== 'boolean') return no('on must be true or false');
  if (b.block != null && typeof b.block !== 'boolean') return no('block must be true or false');
  const block = b.block === true;
  if (block && !s.blockable) return no(`${name} never blocks`);
  const opts = { root, configFile, sampleDir, ...(write ? { write } : {}) };
  const r = b.on ? HC.enableSample(name, { ...opts, block }) : HC.disableSample(name, opts);
  const message = [...r.lines, ...(b.on && r.code === 0 ? PF.placeLines(name, { root, configFile }) : [])].join('\n');
  return r.code === 0
    ? { status: 200, answer: { ok: true, message } }
    : { status: r.code === 2 ? 400 : 409, answer: { ok: false, message } };
}

// ---- The Plugins tab (PLUGIN-CREATE-1) ----------------------------------------------------------------------------------

/** The refusal of every plugin route in demo mode. */
export const PLUGIN_DEMO_REFUSAL = 'Not in demo mode: plugins are part of your project, so they are off on the demo board.';
const LOG_ROWS = 50;
const COMMIT = /^[0-9a-f]{40}$/;

const configOf = (configFile) => {
  const text = readText(configFile);
  const cfg = text?.trim() ? require('../../lib/stateFile.js').parseJson(text) : {};
  return isObject(cfg) ? cfg : {};
};

/**
 * What the page may show of a plugin: the manifest's facts, each env name as set or not, never a value. every: the time
 * between two fetches of issues that the user chose, or null.
 */
function pluginFacts(p, env, every = null) {
  const { name, version, title, description, author, homepage, category, events, laterEvents, canBlock, timeoutSec, poll, wants, commands, panels, pages } = p;
  return {
    name, version, title, description, author, homepage, category, events, laterEvents, canBlock, poll, wants,
    timeoutSec: timeoutSec ?? UH.DEFAULT_TIMEOUT_SEC,
    run: p.run.join(' '),
    commands: commands.map((c) => ({ name: c.name, help: c.help })),
    panels: panels.map((x) => ({ name: x.name, title: x.title, run: x.run.join(' ') })),
    panelsRun: PP.mayRun(p),
    pages: pages.map((x) => ({ name: x.name, title: x.title })),
    pagesProblem: pagesProblem(p),
    issues: p.issues ? { run: p.issues.run.join(' '), every: require('../../lib/issueSources.js').intervalOf({ chosen: every, plugin: p.issues.every }).every } : null,
    env: p.env.map((e) => ({ ...e, set: typeof env[e.name] === 'string' && env[e.name] !== '' })),
  };
}

/** What a look says of the task types and the agent files a plugin brings, for the page: the same as the terminal's dialog. */
const brings = ({ plugin, agents }) => ({
  types: Object.entries(plugin.types ?? {}).map(([name, t]) => ({ name, base: PM.clean(t.base), changes: require('../../lib/taskTypes.js').changeLines(t) })),
  reviewers: agents.map(({ name, file, tools, level, notes }) => ({ name, file, tools, level, notes })),
});

/** The time between two fetches of issues that the user chose for a plugin, or null. */
function chosenEvery(folder, name) {
  try {
    return require('../../lib/issueStore.js').readStore(folder).sources[name]?.every ?? null;
  } catch {
    return null; // error-ignored: a store that cannot be read must not take the whole tab down; the plugin's own interval is shown
  }
}

/**
 * The tab's list: what is installed (plugins and samples), the lines of the folders that could not be read, and the catalog.
 * @param {{ root: string, configFile: string, folder: string, env?: object }} o
 */
export function pluginsList({ root, configFile, folder, env = process.env, sampleDir = HC.SAMPLE_DIR }) {
  const { samples: catalog, configError } = hooksList({ root, configFile, folder, env, sampleDir });
  const cfg = configError ? {} : configOf(configFile);
  const mask = logMask({ root, env, hooks: cfg.hooks });
  const runs = lastRuns(readLogTail(path.join(folder, UH.LOG_FILE)), mask);
  const { plugins, problems } = HC.installedPlugins({ root, hooks: isObject(cfg.hooks) ? cfg.hooks : {}, records: cfg.plugins, env, sampleDir });
  const installed = plugins.map((p) => {
    const record = isObject(cfg.plugins) && Object.hasOwn(cfg.plugins, p.name) && isObject(cfg.plugins[p.name]) ? cfg.plugins[p.name] : null;
    const hook = loggedName(p.name);
    // Before noticeLines puts it inside a sentence. Its time says if the manifest is newer, as for a row of the log.
    const paused = p.paused === null ? null : mask(p.paused, hook, require('../../lib/pluginPump.js').pausedBy(folder, p.name)?.at);
    return {
      ...pluginFacts(p, env, p.issues ? chosenEvery(folder, p.name) : null),
      source: p.source,
      on: p.on,
      blocking: p.on.some((ev) => cfg.hooks[ev].some((e) => (p.source === 'sample' ? HC.runsSample : HC.runsPlugin)(root, p.name)(e) && e.cmd.includes('--block'))),
      may: p.may,
      stored: p.stored,
      paused,
      // When a plugin on a timer last looked, and if its service answers. Null: it has no timer, or is off or paused.
      polling: p.poll !== null && p.on.some(isWatch) && paused === null ? require('../../lib/pluginPump.js').lookState(folder, p.name) : null,
      from: typeof record?.source === 'string' ? PF.shown(record.source) : null,
      commit: typeof record?.commit === 'string' ? record.commit : null,
      notices: HC.noticeLines({ ...p, paused }),
      last: newest([...new Set([...p.events, ...p.on].map(loggedAs))].map((ev) => runs.get(`${ev} ${hook}`))),
    };
  });
  return { ok: true, installed, problems: problems.map((x) => ({ folder: PF.shown(x.folder), line: x.line, missing: x.missing })), catalog, configError };
}

/**
 * The last rows of hooks.log, the newest first, of one plugin or of all. Env values are taken out.
 * @param {{ root: string, configFile: string, folder: string, name?: string|null, env?: object }} o
 */
export function pluginLog({ root, configFile, folder, name = null, env = process.env }) {
  let hooks = {};
  try {
    hooks = configOf(configFile).hooks;
  } catch {
    hooks = {}; // error-ignored: a config that cannot be read names no hook, so more is hidden
  }
  const mask = logMask({ root, env, hooks });
  const hook = name === null ? null : loggedName(name);
  const { storeText } = require('../../lib/storeText.js');
  const rows = [];
  for (const line of (readLogTail(path.join(folder, UH.LOG_FILE)) ?? '').split('\n').reverse()) {
    if (rows.length >= LOG_ROWS) break;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // error-ignored: a broken or empty row
    }
    if (!isObject(row) || typeof row.hook !== 'string' || (hook !== null && row.hook !== hook)) continue;
    const text = (v, by) => (typeof v === 'string' ? PF.shown(storeText(mask(v, by, row.time))) : null);
    const number = (v) => (Number.isFinite(v) ? v : null);
    rows.push({ time: text(row.time), event: text(row.event), hook: text(row.hook), result: text(row.result), exit: number(row.exit), ms: number(row.ms), note: text(row.note, row.hook), reason: text(row.reason, row.hook), stderr: text(row.stderr, row.hook) });
  }
  return { ok: true, rows };
}

const said = (line) => line.replace(/ Nothing was changed\.$/, '');
const answerOf = (r) => (r.ok ? { status: 200, answer: r } : { status: 409, answer: { ok: false, message: r.line } });
const bad = (message) => ({ status: 400, answer: { ok: false, message } });

/** The most that is read of GitHub's list of a repository's files, and how long it may take. */
const TREE_BYTES = 8 * 1024 * 1024;
const TREE_TIMEOUT_MS = 10_000;

/**
 * How many files the plugin that was looked at has, for the dialog, or null when that is not known: a list that fails, is too
 * long or is cut short by GitHub never stops the look.
 * @param {object} look lib/pluginFetch.js lookUp's look
 * @param {{ fetchImpl?: Function }} io
 * @returns {Promise<number|null>}
 */
export async function countFiles(look, { fetchImpl = fetch } = {}) {
  try {
    if (look.src.folder) {
      // lookUp has read every one of these for the digest, and left out the same ones.
      const count = (dir, at) =>
        fs.readdirSync(dir, { withFileTypes: true }).reduce((n, d) => {
          const rel = `${at}${d.name}`;
          if (rel.toLowerCase() === '.git') return n;
          return n + (d.isDirectory() ? count(path.join(dir, d.name), `${rel}/`) : Number(d.isFile() && !PF.isPrivate(rel)));
        }, 0);
      return count(look.src.folder, '');
    }
    const url = `https://api.github.com/repos/${look.src.owner}/${look.src.repo}/git/trees/${look.commit}?recursive=1`;
    const res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'ravenseat' }, redirect: 'manual', signal: AbortSignal.timeout(TREE_TIMEOUT_MS) });
    if (res.status !== 200) {
      await res.body?.cancel();
      return null;
    }
    const chunks = [];
    let size = 0;
    for await (const c of res.body ?? []) {
      size += c.length;
      if (size > TREE_BYTES) return null; // leaving the loop ends the download
      chunks.push(Buffer.from(c));
    }
    const answer = require('../../lib/stateFile.js').parseJson(Buffer.concat(chunks).toString('utf8'));
    if (answer?.truncated !== false || !Array.isArray(answer.tree)) return null;
    const under = look.dir ? `${look.dir}/` : '';
    return answer.tree.filter((f) => f?.type === 'blob' && typeof f.path === 'string' && f.path.startsWith(under)).length || null;
  } catch {
    return null; // error-ignored: the dialog says "unknown"
  }
}

/** What the user is asked to trust: the look before an add. seen: goes back in the fetch, so what is added is what was shown. */
function lookAnswer(look, env, fileCount) {
  return {
    ok: true,
    ...pluginFacts(look.plugin, env),
    brings: brings(look),
    source: PF.shown(look.source),
    commit: look.commit,
    fileCount,
    seen: seenMark(look),
    mayBeFork: look.mayBeFork === true,
    powers: look.powers,
    cannotTurnOn: look.cannotTurnOn,
    text: PF.dialogLines(look, { env }),
  };
}
/** What the look showed: the manifest and, for a folder, all its files. */
const seenMark = (look) => createHash('sha256').update(JSON.stringify([look.raw, look.digest])).digest('hex');

/** The parts of POST /api/plugin, by `do`. Each gets the body and { root, configFile, io, env, run }. */
const PLUGIN_ACTIONS = {
  async look(b, o) {
    if (typeof b.source !== 'string' || !b.source.trim()) return bad('source must be a GitHub link or a folder');
    const r = await PF.lookUp(b.source.trim(), { ...o, cwd: o.root });
    return r.ok ? { status: 200, answer: lookAnswer(r.look, o.env, await countFiles(r.look, o.io)) } : answerOf({ ...r, line: said(r.line) });
  },
  async fetch(b, o) {
    if (typeof b.source !== 'string' || !b.source.trim()) return bad('source must be a GitHub link or a folder');
    // Before anything is read or fetched: the yes is a yes to one commit (none for a folder) and the file that was shown.
    const isLink = /^[a-z][a-z0-9+.-]+:\/\//i.test(b.source.trim());
    if (!(isLink ? typeof b.commit === 'string' && COMMIT.test(b.commit) : b.commit === null) || typeof b.seen !== 'string')
      return bad('Nothing was fetched: the answer must name the commit that was shown (commit and seen, from the look)');
    if (typeof b.on !== 'boolean') return bad('on must be true or false');
    const may = b.may ?? [];
    if (!Array.isArray(may) || !may.every((w) => typeof w === 'string')) return bad('may must be a list of powers');
    const r = await PF.lookUp(b.source.trim(), { ...o, cwd: o.root });
    if (!r.ok) return answerOf(r);
    if (r.look.commit !== b.commit || seenMark(r.look) !== b.seen) return answerOf({ ok: false, line: 'The source is not what you were shown any more. Nothing was added: look at it again' });
    // agents: the page showed the agent files. One from before this version did not, so it approves none.
    return answerOf(await PF.addPlugin(r.look, { on: b.on, may, agents: b.agents === true }, o));
  },
  async 'update-look'(b, o) {
    const plan = await PF.planUpdate(b.name, o);
    if (!plan.ok) return answerOf({ ...plan, line: said(plan.line) });
    const { look, given, edited } = plan;
    if (plan.upToDate) return { status: 200, answer: { ok: true, name: b.name, upToDate: true, commit: look.commit, given, edited } };
    const mask = PC.masker(look.plugin.env.map((e) => e.name), o.env);
    const changes = plan.changes.map((c) => ({ ...c, rel: PF.shown(c.rel), diff: c.diff.map(mask) }));
    return {
      status: 200,
      answer: { ok: true, name: b.name, upToDate: false, version: look.plugin.version, from: plan.from, commit: look.commit, digest: PF.digestOf(plan.files), mayBeFork: look.mayBeFork === true, changes, events: look.plugin.events, laterEvents: look.plugin.laterEvents, issues: plan.hadIssues ? null : pluginFacts(look.plugin, o.env).issues, given, fresh: plan.fresh, later: plan.later, leftOut: plan.leftOut.map(PF.shown), edited, on: plan.on, brings: brings(look) },
    };
  },
  async update(b, o) {
    if (!(b.commit === null || (typeof b.commit === 'string' && COMMIT.test(b.commit))) || typeof b.digest !== 'string')
      return bad('Nothing was fetched: the answer must name the version that was shown (commit and digest, from update-look)');
    const may = b.may ?? [];
    if (!Array.isArray(may) || !may.every((w) => typeof w === 'string')) return bad('may must be a list of powers');
    const plan = await PF.planUpdate(b.name, o);
    if (!plan.ok) return answerOf(plan);
    if (plan.upToDate) return answerOf({ ok: false, line: `${b.name} is up to date. Nothing was changed.` });
    if (plan.look.commit !== b.commit || PF.digestOf(plan.files) !== b.digest) return answerOf({ ok: false, line: 'The new version is not the one you were shown any more. Nothing was changed: look at it again' });
    return answerOf(await PF.applyUpdate(plan, { may, discardEdits: b.discardEdits === true, agents: b.agents === true }, o));
  },
  async remove(b, o) {
    const state = await PF.removeState(b.name, o);
    if (!state.ok) return answerOf(state);
    if (state.edited && typeof b.discardEdits !== 'boolean')
      return { status: 409, answer: { ok: false, ask: 'discardEdits', message: `The files of ${b.name} are not as they were added. Say if they are to be deleted too. Nothing was changed.` } };
    return answerOf(await PF.removePlugin(b.name, { discardEdits: b.discardEdits === true }, o));
  },
  on: (b, o) => switchPlugin(b, true, o),
  off: (b, o) => switchPlugin(b, false, o),
  async create(b, o) {
    return answerOf(await PC.createPlugin({ name: b.name, event: b.event, want: b.want ?? '' }, { ...o, cli: require('../../lib/projectRoot.js').cliCommand() }));
  },
  async test(b, o) {
    const event = b.event ?? null;
    let cfg;
    try {
      cfg = configOf(o.configFile);
    } catch (e) {
      return answerOf({ ok: false, line: `queue.config.json is not valid JSON, so nothing was run (${oneLine(e?.message ?? e)})` });
    }
    const plan = await PC.planTest(b.name, { event }, { root: o.root, hooks: cfg.hooks, env: o.env });
    if (!plan.ok) return answerOf({ ...plan, line: said(plan.line) });
    // A run can send real messages, so the page says so first and asks again with run: true.
    if (b.run !== true) return { status: 200, answer: { ok: true, ran: false, name: plan.name, event: plan.event, limitSec: plan.limitSec, warning: plan.warning } };
    const r = await PC.testPlugin(b.name, { event }, { root: o.root, cfg, env: o.env, ...(o.run ? { run: o.run } : {}) });
    return r.ok ? { status: 200, answer: { ...r, ran: true, text: PC.testLines(r) } } : answerOf({ ...r, line: said(r.line) });
  },
};

/** On or off, as `ravenseat plugins enable|disable` does it: the powers the user gave come back with the files they were for. */
function switchPlugin(b, on, { root, configFile }) {
  if (b.block != null && typeof b.block !== 'boolean') return bad('block must be true or false');
  const { write, notes } = PF.switchWriter(b.name, on, { root, configFile });
  const r = on ? HC.enableSample(b.name, { root, configFile, write, block: b.block === true }) : HC.disableSample(b.name, { root, configFile, write });
  // The board asks about no place, so its answer names the command that gives one.
  const message = [...r.lines, ...(r.code === 0 ? notes : []), ...(on && r.code === 0 ? PF.placeLines(b.name, { root, configFile }) : [])].join('\n');
  return { status: r.code === 0 ? 200 : r.code === 2 ? 400 : 409, answer: { ok: r.code === 0, message } };
}

/** The panels the page asked for, from what is kept (lib/pluginPanels.js look). q: only=<ids> or not=<ids>, with commas. */
function panelRows(panels, q, { root, configFile }) {
  const { hooks } = configOf(configFile);
  const { plugins } = HC.installedPlugins({ root, hooks: isObject(hooks) ? hooks : {} });
  const ids = (key) => q.get(key)?.split(',') ?? null;
  return { ok: true, panels: panels.look(plugins, { root, only: ids('only'), not: ids('not') ?? [] }) };
}

/** The ones that fetch or run something: they take time, so they run beside the board's own writes, one at a time. */
const SLOW = ['look', 'fetch', 'update-look', 'update', 'test'];
/** The ones after which a plugin may watch, so the background reader is started. */
const MAY_WATCH = ['fetch', 'update', 'on'];

/**
 * POST /api/plugin { do, ... }. Every refusal is one plain line in `message`.
 * @param {object} b the body
 * @param {{ root: string, configFile: string, env?: object, io?: object, run?: Function }} o
 */
export async function pluginAction(b, { env = process.env, io = {}, ...o }) {
  const act = typeof b?.do === 'string' && Object.hasOwn(PLUGIN_ACTIONS, b.do) ? PLUGIN_ACTIONS[b.do] : null;
  if (!act) return bad(`do must be one of ${Object.keys(PLUGIN_ACTIONS).join(', ')}`);
  if (!['look', 'fetch'].includes(b.do) && (typeof b.name !== 'string' || !b.name)) return bad('name must be the name of a plugin');
  return act(b, { ...o, env, io });
}

/**
 * The routes of the Plugins tab bound to the server's context. Each asks for demo mode itself, as the Hooks panel's do.
 * The third argument is for tests: stand-ins for the run of a plugin, the start of the background reader and the panels.
 */
function pluginRoutes(ctx, where, { run, ensureReader = (o) => require('../../lib/pluginPump.js').ensureReader(o), panels = PP.makePanels() } = {}) {
  const refused = { ok: false, message: PLUGIN_DEMO_REFUSAL };
  const get = (work) => async (req, res, url) => {
    if (ctx.demoOn) return ctx.json(res, 409, refused);
    try {
      const { status = 200, answer } = await work(url.searchParams);
      return ctx.json(res, status, answer);
    } catch (e) {
      return ctx.json(res, 500, { ok: false, message: `could not read the plugins (${e?.message ?? e})` });
    }
  };
  let busy = false;
  /** A write that comes after demo mode was turned on is refused, and the caller puts its files back. */
  const io = {
    write: (file, text) => {
      if (ctx.demoOn) throw new Error('demo mode was turned on');
      require('../../lib/store/fileBackend.js').writeText(file, text, { mkdir: false });
    },
  };
  const startReader = () => {
    const QC = require('../../lib/queueConfig.js');
    const { root, folder, configFile } = where();
    ensureReader({ root, folder, log: ctx.TIME_LOG, configFile, hooks: QC.config({ fresh: true }).hooks });
  };
  return {
    /** Ends the running panels when the board ends. Called once, by the server. */
    stopPanelsAtExit: () => PP.stopAtExit(panels.stopAll),
    getPlugins: get((q) => ({
      answer: q.has('panels') ? panelRows(panels, q, where()) : q.has('pages') ? { ok: true, pages: pageRows(where()) } : pluginsList(where()),
    })),
    /** The page itself (pluginPages.mjs), without the key: { status, type, body, headers }. None in demo mode. */
    pluginPage: (filePath) => pageAnswer(filePath, ctx.demoOn ? null : where()),
    getPluginFile: get(async (q) => {
      const { root } = where();
      const file = q.get('file');
      const r = file === null ? await PC.listPluginFiles(q.get('name'), { root }) : await PC.readPluginFile(q.get('name'), file, { root });
      return answerOf(r.ok ? r : { ...r, line: said(r.line) });
    }),
    getPluginLog: get((q) => ({ answer: pluginLog({ ...where(), name: q.get('name') }) })),
    /** oneAtATime: the board's write chain. */
    plugin: async (b, oneAtATime) => {
      const act = async () => (ctx.demoOn ? { status: 409, answer: refused } : pluginAction(b, { ...where(), io, run }));
      if (ctx.demoOn) return act(); // before busy is touched: a fetch from before demo mode may still run
      const slow = SLOW.includes(b?.do);
      if (slow && busy) return { status: 409, answer: { ok: false, message: 'Another plugin is being fetched or tested. Try again when it is done.' } };
      if (slow) busy = true;
      try {
        const r = await (slow ? act() : oneAtATime(act));
        if (r.answer.ok && MAY_WATCH.includes(b.do) && !ctx.demoOn) startReader();
        return r;
      } finally {
        if (slow) busy = false;
      }
    },
  };
}

/** The routes bound to the server's context: getHooks(req, res) for GET, hooks(b) in write(), and those of the Plugins tab (deps: its stand-ins). */
export function hookRoutes(ctx, deps) {
  const where = () => ({
    root: path.resolve(ctx.MAIN_TREE),
    configFile: require('../../lib/queueConfig.js').configFile(),
    folder: ctx.FOLDER,
  });
  return {
    ...pluginRoutes(ctx, where, deps),
    getHooks: (req, res) => {
      if (ctx.demoOn) return ctx.json(res, 409, { ok: false, message: DEMO_REFUSAL });
      try {
        return ctx.json(res, 200, hooksList(where()));
      } catch (e) {
        return ctx.json(res, 500, { ok: false, message: `could not read the hooks (${e?.message ?? e})` });
      }
    },
    hooks: (b) => {
      if (ctx.demoOn) return { status: 409, answer: { ok: false, message: DEMO_REFUSAL } };
      const r = hooksToggle(b, where());
      // The name is logged only when it is in the catalog (the same names as in hooksToggle), so a request can never
      // forge a console line; oneLine holds even if a sample name ever had a control character.
      const name = typeof b?.name === 'string' && (HC.sampleFor(b.name) || HC.folderSamples().some((p) => p.name === b.name)) ? oneLine(b.name).slice(0, 40) : '(unknown sample)';
      console.log(`${new Date().toLocaleTimeString('en-GB')} hooks ${b?.on === true ? 'enable' : 'disable'} ${name}: ${r.answer.ok ? 'ok' : 'failed'}`);
      return r;
    },
  };
}

// =============================================================
// pluginPanels.js: a plugin's own panels on the board (PLUGIN-PANELS-1). The plugin prints data, and the board draws it.
//
// In ravenseat-plugin.json: "needs": ["panels"], "board": { "panels": [{ "name": "merges", "title": "Merges today",
// "run": ["node", "panel.mjs"] }] } (read by lib/pluginManifest.js). The script gets one JSON line on stdin
// ({ v, panel, projectRoot }) and prints ONE JSON object, one of:
//   { "kind": "number", "value": 12, "unit": "merges" }
//   { "kind": "list", "items": ["first", "second"] }
//   { "kind": "table", "columns": ["Who", "Merges"], "rows": [["Ada", 3]] }
//   { "kind": "chart", "points": [{ "label": "Mon", "value": 3 }] }
// each with a "note" if it likes. An answer of another shape, or over the limits below, is refused whole, with the reason.
//
// NO PLUGIN CODE OR HTML IN THE PAGE: the board page holds the key that gives every owner action. So the answer is data
// only: every text is made one plain line here, and board/pluginPanels.js puts it in as text.
//
// NEVER WAITED FOR: look() gives what is kept and returns at once; a run that is due starts after it, with a time limit. The
// last good answer is kept with its age while a later run fails. In memory only: a board that is started again asks again.
// A plugin that is off, gone or changed loses what was kept, and its run is stopped; so is every run when the board ends
// (stopAtExit), as the time limit lives in the board's process. A board that is killed, or whose terminal closes, can stop
// nothing, so each script runs under this file (watched): it ends the script when the board is gone.
//
// ONLY WITH THE WORD: a plugin's panels run when its `needs` has "panels" and nothing this version does not know (mayRun, the
// rule pluginDecide.js has for "decide"), so a plugin from before panels were run does not start them after an update.
//
// Used by: queue-board/api/hooks.mjs (GET /api/plugins?panels=1). Tested in tests/orchestrator/lib/__tests__/
// pluginPanels.test.ts, and with real processes in tests/orchestrator/__tests__/pluginRoutes.test.ts.
// =============================================================
'use strict';

const PM = require('./pluginManifest.js');
const UH = require('./userHooks.js');

/** The word a plugin with panels has in `needs` (lib/pluginManifest.js FEATURES). */
const FEATURE = 'panels';
const KINDS = Object.freeze(['number', 'list', 'table', 'chart']);
const MAX_BYTES = 16 * 1024;
const TEXT_MAX = 200;
const ROWS_MAX = 20;
const COLUMNS_MAX = 6;
const POINTS_MAX = 31;
/** How long a run may take, and how long an answer (or a failure) stands before the plugin is asked again. */
const TIMEOUT_MS = 20_000;
const FRESH_MS = 60_000;
/** The most that run at once; the others start at a later look. */
const RUNS_MAX = 3;

class Wrong extends Error {}
const refuse = (why) => {
  throw new Wrong(why);
};

/** May this plugin's panels run? (Whether it is on is asked beside this.) */
const mayRun = (p) => p.needs.includes(FEATURE) && !p.unknownNeeds.length;

/** A text from a plugin as one plain line, without env values (mask) and without anything that looks like a secret. */
const line = (text, mask) => PM.clean(require('./storeText.js').storeText(mask(String(text))));
const maskOf = (plugin, env) => require('./pluginCreate.js').masker(plugin.env.map((e) => e.name), env);

/** One text or number of an answer, as one plain line. */
function cell(v, what, mask) {
  if (!(typeof v === 'string' || Number.isFinite(v))) refuse(`${what} must be a text or a number`);
  if (String(v).length > TEXT_MAX) refuse(`${what} can have at most ${TEXT_MAX} characters`);
  return line(v, mask);
}
function listOf(v, what, max) {
  if (!Array.isArray(v)) refuse(`${what} must be a list`);
  if (v.length > max) refuse(`${what} can have at most ${max}, and it has ${v.length}`);
  return v;
}

const READ = {
  number: (a, mask) => ({ value: cell(a.value, 'value', mask), ...(a.unit === undefined ? {} : { unit: cell(a.unit, 'unit', mask) }) }),
  list: (a, mask) => ({ items: listOf(a.items, 'items', ROWS_MAX).map((x) => cell(x, 'each of items', mask)) }),
  table: (a, mask) => {
    const columns = listOf(a.columns, 'columns', COLUMNS_MAX).map((x) => cell(x, 'each of columns', mask));
    const rows = listOf(a.rows, 'rows', ROWS_MAX).map((r) => {
      if (!Array.isArray(r) || r.length !== columns.length) refuse('each of rows must be a list with as many cells as there are columns');
      return r.map((x) => (x === null ? '' : cell(x, 'each cell', mask)));
    });
    return { columns, rows };
  },
  chart: (a, mask) => ({
    points: listOf(a.points, 'points', POINTS_MAX).map((p) => {
      if (!Number.isFinite(p?.value) || p.value < 0) refuse('each of points must be { "label": "...", "value": a number that is 0 or more }');
      return { label: cell(p.label, 'label', mask), value: p.value };
    }),
  }),
};

/**
 * What a panel's script printed, checked.
 * @param {string} stdout
 * @param {(text: string) => string} [mask] takes env values out of a text
 * @returns {{ data: object } | { error: string }}
 */
function readAnswer(stdout, mask = String) {
  const text = String(stdout ?? '').trim();
  if (!text) return { error: 'the script printed nothing' };
  if (Buffer.byteLength(text) > MAX_BYTES) return { error: `the answer is over ${MAX_BYTES / 1024} KB` };
  let a;
  try {
    a = require('./clients/jsonAnswer.cjs').parseObject(text, { maxBytes: MAX_BYTES });
  } catch {
    return { error: 'the answer is not one JSON object' };
  }
  try {
    if (!KINDS.includes(a.kind)) refuse(`kind must be one of ${KINDS.join(', ')}`);
    return { data: { kind: a.kind, ...READ[a.kind](a, mask), ...(a.note === undefined ? {} : { note: cell(a.note, 'note', mask) }) } };
  } catch (e) {
    if (e instanceof Wrong) return { error: `the answer is not right: ${e.message}` };
    throw e;
  }
}

/**
 * The options of pluginPump.js runProgram that run `argv` under runWatched below, for this process. Started detached on
 * Windows too, as the guard in treeRun.js is: else the watch ends with the board, before it can end what the script started.
 */
const watched = (argv) => ({
  argv: [process.execPath, __filename, String(process.pid), ...argv],
  spawn: (file, args, o) => require('node:child_process').spawn(file, args, require('./hideWindows.cjs').hiddenStart({ ...o, detached: true })),
});

/**
 * Runs `argv` with this process's own stdin, stdout and stderr, and ends with its exit code. When `parentPid` (the board) is
 * gone it ends the script and what that started: on POSIX this process leads their group (pluginPump.js runProgram).
 */
function runWatched(parentPid, argv) {
  const T = require('./treeRun.js');
  const child = require('node:child_process').spawn(argv[0], argv.slice(1), { stdio: 'inherit', windowsHide: true });
  child.on('error', (e) => {
    process.stderr.write(`could not run: ${e.message}\n`);
    process.exitCode = 127;
  });
  child.on('exit', (code) => process.exit(code ?? 1));
  setInterval(() => {
    if (T.parentAlive(parentPid)) return;
    T.killTree(process.platform === 'win32' ? child.pid : process.pid);
    process.exit(1);
  }, T.PARENT_POLL_MS).unref();
}

/** One run of one panel: readAnswer's answer. */
async function runPanel(plugin, panel, { root, env, run, onStop }) {
  const problem = PM.scriptProblem(root, plugin.name, panel.script);
  if (problem) return { error: problem };
  const rel = `${PM.PLUGIN_DIR}/${plugin.name}/${panel.script}`;
  if (!require('./clients/trust.cjs').trustedProjectPath(rel, root)) return { error: `the script ${panel.script} is not a file inside the project` };
  const mask = maskOf(plugin, env);
  const PUMP = require('./pluginPump.js');
  const r = await (run ?? PUMP.runProgram)({
    ...watched([panel.run[0], rel, ...panel.run.slice(2)]),
    input: `${JSON.stringify({ v: 1, panel: panel.name, projectRoot: root })}\n`,
    cwd: root,
    env: { ...UH.chainEnv({ plugin: plugin.name }, PUMP.readerEnv(env), root), RAVENSEAT_PLUGIN_PANEL: panel.name },
    timeoutMs: TIMEOUT_MS,
    keepOut: MAX_BYTES + 1024, // more than an answer may have, so a longer one is seen as too long
    onStop,
  });
  if (r.refused) return { error: line(r.refused, mask) };
  if (r.timedOut) return { error: `it did not answer in ${TIMEOUT_MS / 1000} seconds` };
  if (r.exit !== 0) {
    // Masked before it is split in lines, as a value can have more than one.
    const lines = mask(r.stderr ?? '').split(/\r?\n/).filter((l) => l.trim());
    const why = lines.find((l) => /^[\w.]*(Error|Exception)\b/.test(l)) ?? lines.at(-1);
    return { error: `it stopped with exit ${r.exit ?? 'unknown'}${why ? ` (${line(why, mask).slice(0, TEXT_MAX)})` : ''}` };
  }
  return readAnswer(r.stdout, mask);
}

/**
 * The panels of one board server.
 * @param {{ run?: Function, now?: () => number, env?: object }} [o] run: pluginPump.js runProgram (tests swap it)
 * @returns {{ look: (plugins: object[], o: { root: string, only?: string[]|null, not?: string[] }) => object[], stopAll: () => void }}
 *   stopAll: ends every run at once. look: the panels of the plugins that are on and may run them (hookCatalog.js
 *   installedPlugins, mayRun), of which `only` (ids "plugin/panel") are asked for, less
 *   `not`: [{ id, plugin, pluginTitle, name, title, data, ageSec, error, running }]. Never waits for a plugin.
 */
function makePanels({ run = null, now = Date.now, env = process.env } = {}) {
  const kept = new Map();
  let runs = 0;

  /** Forgets a panel and ends its run at once. */
  const drop = (id, s) => {
    s.gone = true;
    s.stop?.();
    kept.delete(id);
  };
  const stopAll = () => {
    for (const [id, s] of kept) drop(id, s);
  };

  const start = (s, plugin, panel, root) => {
    s.running = true;
    runs += 1;
    // After the answer to this request is sent: starting a process takes time too.
    setImmediate(async () => {
      let r;
      try {
        r = s.gone ? { error: 'turned off' } : await runPanel(plugin, panel, { root, env, run, onStop: (stop) => (s.stop = stop) });
      } catch (e) {
        r = { error: line(`could not run: ${e?.message ?? e}`, maskOf(plugin, env)) };
      }
      runs -= 1;
      Object.assign(s, { running: false, stop: null, endedAt: now(), error: r.error ?? null }, r.data ? { data: r.data, at: now() } : {});
    });
  };

  const look = (plugins, { root, only = null, not = [] }) => {
    const live = plugins.filter((p) => p.on.length && mayRun(p)).flatMap((plugin) => plugin.panels.map((panel) => ({ plugin, panel, id: `${plugin.name}/${panel.name}`, mark: JSON.stringify([plugin.version, panel]) })));
    for (const [id, s] of kept) {
      if (live.some((x) => x.id === id && x.mark === s.mark)) continue;
      drop(id, s);
    }
    return live
      .filter(({ id }) => (!only || only.includes(id)) && !not.includes(id))
      .map(({ plugin, panel, id, mark }) => {
        const s = kept.get(id) ?? { mark, data: null, at: null, error: null, running: false, endedAt: null, stop: null, gone: false };
        kept.set(id, s);
        if (!s.running && runs < RUNS_MAX && (s.endedAt === null || now() - s.endedAt >= FRESH_MS)) start(s, plugin, panel, root);
        const ageSec = s.at === null ? null : Math.max(0, Math.round((now() - s.at) / 1000));
        // Also "running" when it waits for a free place: the page asks again soon.
        return { id, plugin: plugin.name, pluginTitle: plugin.title, name: panel.name, title: panel.title, data: s.data, ageSec, error: s.error, running: s.running || s.endedAt === null };
      });
  };
  return { look, stopAll };
}

/**
 * Stops the running panels when the board ends: at its own exit, Ctrl+C or a plain kill. On POSIX a panel's script is in a
 * process group of its own, so Ctrl+C does not reach it. SIGHUP is left as it is: a handler would end a board started with
 * nohup when its terminal closes; runWatched stops the scripts of a board that ends that way.
 * @param {() => void} stopAll makePanels' @param {NodeJS.Process} [proc] tests swap it
 */
function stopAtExit(stopAll, proc = process) {
  proc.once('exit', stopAll);
  proc.once('SIGINT', () => proc.exit(130));
  proc.once('SIGTERM', () => proc.exit(143));
}

module.exports = { KINDS, MAX_BYTES, TIMEOUT_MS, FRESH_MS, RUNS_MAX, mayRun, readAnswer, makePanels, stopAtExit, watched };

if (require.main === module) runWatched(Number(process.argv[2]), process.argv.slice(3));

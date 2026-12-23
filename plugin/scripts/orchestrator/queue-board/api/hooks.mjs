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
// Both are off in demo mode (409, the demo board must never write the real project's config). lib/demoMode.js
// refuses an unknown route already; the check here holds even if the allow-list ever names these routes.
//
// The pure part (hooksList, hooksToggle, sampleEnv, lastRuns, shownCmd) takes its paths as arguments, so the tests run
// it on a temp project. hookRoutes(ctx) binds it to the server's context.
//
// Used by: queue-board.mjs (GET line and write()). Tested in tests/orchestrator/lib/__tests__/queueBoardHooks.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HC = require('../../lib/hookCatalog.js');
const UH = require('../../lib/userHooks.js');
const { isWatch } = require('../../lib/pluginEvents.js');

/** The refusal in demo mode (the same words as lib/demoMode.js for settings). */
export const DEMO_REFUSAL = 'Not in demo mode: hooks change your project\'s queue.config.json, so they are off on the demo board.';

/** How much of hooks.log is read from the end for the last runs (the log keeps its last 500 rows). */
const LOG_TAIL_BYTES = 256 * 1024;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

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
 * The last run per hook from hooks.log text: a Map of `<event> <hook>` to { time, result, exit, note }. A broken row is
 * skipped. The note is the log's own quoted short note (lib/userHooks.js logRow), never a payload.
 */
export function lastRuns(text) {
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
      note: typeof row.note === 'string' ? row.note.slice(0, 300) : null,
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
  const runs = lastRuns(readLogTail(path.join(folder, UH.LOG_FILE)));
  const sampleTests = new Map(HC.SAMPLES.map((s) => [s.name, HC.runsSample(root, s.name)]));
  const samples = HC.SAMPLES.map((s) => {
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
 * @param {{ root: string, configFile: string, write?: Function }} o write: a test writer (default: the atomic write)
 * @returns {{ status: number, answer: object }}
 */
export function hooksToggle(b, { root, configFile, write }) {
  const no = (message) => ({ status: 400, answer: { ok: false, message } });
  const name = typeof b?.name === 'string' ? b.name : '';
  const s = HC.sampleFor(name);
  if (!s) return no('unknown sample');
  if (typeof b.on !== 'boolean') return no('on must be true or false');
  if (b.block != null && typeof b.block !== 'boolean') return no('block must be true or false');
  const block = b.block === true;
  if (block && !s.blockable) return no(`${name} never blocks`);
  const opts = { root, configFile, ...(write ? { write } : {}) };
  const r = b.on ? HC.enableSample(name, { ...opts, block }) : HC.disableSample(name, opts);
  const message = r.lines.join('\n');
  return r.code === 0
    ? { status: 200, answer: { ok: true, message } }
    : { status: r.code === 2 ? 400 : 409, answer: { ok: false, message } };
}

/** The routes bound to the server's context: getHooks(req, res) for GET, hooks(b) in write(). */
export function hookRoutes(ctx) {
  const where = () => ({
    root: path.resolve(ctx.MAIN_TREE),
    configFile: require('../../lib/queueConfig.js').configFile(),
    folder: ctx.FOLDER,
  });
  return {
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
      // The name is logged only when it is a catalog sample (the same sampleFor as hooksToggle), so a request can never
      // forge a console line; oneLine holds even if a sample name ever had a control character.
      const name = typeof b?.name === 'string' && HC.sampleFor(b.name) ? oneLine(b.name).slice(0, 40) : '(unknown sample)';
      console.log(`${new Date().toLocaleTimeString('en-GB')} hooks ${b?.on === true ? 'enable' : 'disable'} ${name}: ${r.answer.ok ? 'ok' : 'failed'}`);
      return r;
    },
  };
}

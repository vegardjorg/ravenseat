// =============================================================
// userHooks.js: user hooks, the project's own programs called at fixed queue lifecycle points with versioned JSON on
// stdin (HOOKS-1, plans/user-hooks-plan-2026-12-17.md, owner 17.12). The user-facing contract is
// plugin/docs/queue/user-hooks.md.
//
// Why: developers want small own solutions (a Slack ping, closing an issue, a staging build) without forking Ravenseat.
// A hook imports nothing from Ravenseat, so it survives every update: the contract `ravenseat.hook.v1` only grows
// (V1_FIELDS is pinned by a contract test; a v2 would run beside v1, never replace it).
//
// WATCHED (PLUGIN-EVENTS-1): a plugin can also have entries under a name of the time log ("*", "gate.*"). They are checked
// here (readWatchers) and run by lib/pluginPump.js, never by this file.
// CONFIG: hooks.<event>: [{ "cmd": ["node", ".ravenseat/hooks/x.mjs"], "timeoutSec": 30, "required": false }]. cmd is an
// argument array (a string is refused: no shell, no quoting). readHooks validates; a bad entry is never run.
// RUN: doneCheck.js runDoneWhen in its argv form (the runner that already runs user-set commands; no new runner): no
// shell, windowsHide, the timeout (default 30 s, at most 600), cwd the project root, env the user's own plus
// RAVENSEAT_HOOK_EVENT. A script named in cmd must pass clients/trust.cjs trustedProjectPath (its real path inside the
// project root, no link leading out, not in a git worktree), so a hook cannot run code a track planted elsewhere;
// .ravenseat/ is on the merge guard's stop floor, so no track plants one there either.
// ANSWER: stdout may hold one JSON object (clients/jsonAnswer.cjs parseObject). `note` is kept, cleaned and capped at
// NOTE_MAX characters, and only ever SHOWN quoted (hooks.log, `ravenseat hooks test`). `block` belongs to the before.*
// events (part 2) and is ignored here. Any other key is ignored with a mention in the one log row (owner 17.12: the
// reader stays open for later words). Output is data: no code path here approves, grants, pushes, answers as the owner
// or starts work, and a note never reaches an agent prompt or mission. HOOKS-3: a hook entry's declared "may" list
// (approve, grant-files, answer, push, queue, all) lets lib/userHookPowers.js act on those answer keys, as hook:<name>, never
// as the owner; parseAnswer still lists them as ignored keys (its view is the note only).
// FAIL-OPEN: an async event (ASYNC_EVENTS) runs in a detached process (fireAndForget); a crash, a timeout, junk on
// stdout or a refused script gives ONE row in <dataFolder>/hooks.log (the last LOG_KEEP rows kept) and nothing else:
// the merge, the push or the pulse goes on.
//
// The call points go through lib/lifecycle.js emit (the single call point); cli/hooks.mjs is `ravenseat hooks`.
// Pure except runAll/runHook (they run the hook), appendLog (one file) and fireAndForget (one detached start).
// Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (no process: the runner and spawn are stubs).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PE = require('./pluginEvents.js');

/** The contract's name; it goes in every payload as `schema`. */
const SCHEMA = 'ravenseat.hook.v1';
/** The seven events of the plan. The first three are synchronous (part 2, HOOKS-2): known names, not called yet. */
const EVENTS = Object.freeze(['worktree.created', 'task.added', 'before.merge', 'after.merge', 'after.push', 'owner.needed', 'queue.idle']);
/**
 * The name in hooks for a plugin that is on without an event (only commands, panels or pages). It is no event: nothing is ever
 * sent under it. Its entries are in readHooks' answer, so that their powers are read as those of any other entry.
 */
const NO_EVENT = 'no-event';
/** The events that run detached and fail open (HOOKS-1). */
const ASYNC_EVENTS = Object.freeze(['after.merge', 'after.push', 'owner.needed', 'queue.idle']);
/** The timeout per hook when unset, and the most a hook may ask for. */
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 600;
/** The answer: at most this much stdout is read as JSON; a note is cut to NOTE_MAX characters. */
const ANSWER_MAX_BYTES = 64 * 1024;
const NOTE_MAX = 300;
/** The answer keys this version reads; any other is ignored with a mention in the log row. */
const ANSWER_KEYS = Object.freeze(['note', 'block']);
/** hooks.log: the rows kept, and the size past which the file is trimmed back to them (and to half that size). */
const LOG_FILE = 'hooks.log';
const LOG_KEEP = 500;
const LOG_TRIM_BYTES = 512 * 1024;
/** owner.needed fires at most once per this long. */
const OWNER_EVERY_MS = 60 * 60 * 1000;
/** The folder (under the data folder) the payload of a detached run waits in. */
const PENDING_DIR = 'hooks-pending';

/**
 * Every v1 payload field with its type ('?' = optional). The schema only grows: the contract test pins this list, so
 * removing or renaming a field is red there.
 */
const V1_FIELDS = Object.freeze({
  schema: 'string',
  event: 'string',
  projectRoot: 'string',
  baseBranch: 'string',
  task: 'object?',
  'task.id': 'string',
  'task.title': 'string',
  'task.class': 'string',
  'task.branch': 'string',
  'task.mergeSha': 'string|null',
  'task.files': 'string[]',
  push: 'object?',
  'push.sha': 'string',
  'push.branch': 'string',
  counts: 'object?',
  'counts.waitingOnOwner': 'number',
  'counts.active': 'number',
  'counts.startable': 'number',
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/**
 * The v1 payload: only the contract's fields, each in its type. task, push and counts are there only when given.
 * @param {string} event
 * @param {{ projectRoot: string, baseBranch: string, task?: object, push?: object, counts?: object }} data
 */
function buildPayload(event, { projectRoot, baseBranch, task = null, push = null, counts = null } = {}) {
  const out = { schema: SCHEMA, event: str(event), projectRoot: str(projectRoot), baseBranch: str(baseBranch) };
  if (isObject(task))
    out.task = {
      id: str(task.id),
      title: str(task.title),
      class: str(task.class),
      branch: str(task.branch),
      mergeSha: typeof task.mergeSha === 'string' && task.mergeSha ? task.mergeSha : null,
      files: Array.isArray(task.files) ? task.files.filter((f) => typeof f === 'string') : [],
    };
  if (isObject(push)) out.push = { sha: str(push.sha), branch: str(push.branch) };
  if (isObject(counts))
    out.counts = { waitingOnOwner: count(counts.waitingOnOwner), active: count(counts.active), startable: count(counts.startable) };
  return out;
}

/** A short name for a hook in lines and log rows: the script's file name, else the program's. */
function hookName(cmd) {
  const list = Array.isArray(cmd) ? cmd.map(str) : [];
  const script = scriptArg(list);
  return path.basename(script ?? list[0] ?? '?');
}

/**
 * PLUGIN-FORMAT-1: the plugin an entry names (`plugin`, written by lib/hookCatalog.js), or null. It is the hook's name in
 * lines, the log and `hook:<name>`, so two plugins that both run index.mjs stay apart. Read only when the entry's script
 * lies in that plugin's folder.
 */
function pluginOf(entry) {
  const script = scriptArg(entry.cmd);
  if (typeof entry.plugin !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(entry.plugin) || !script) return null;
  return path.posix.normalize(script.replace(/\\/g, '/')).startsWith(`.ravenseat/hooks/${entry.plugin}/`) ? entry.plugin : null;
}

/** An entry's name in lines, the log and on the board: its plugin's, else its script's. */
function entryName(entry) {
  return pluginOf(entry) ?? hookName(entry.cmd);
}

/** Does an argument look like a file path (a separator or a script extension), not a flag? */
function looksLikePath(arg) {
  return typeof arg === 'string' && !arg.startsWith('-') && (/[\\/]/.test(arg) || /\.(m?js|cjs|ts|py|sh|ps1|rb|pl|cmd|bat)$/i.test(arg));
}

/**
 * The script a cmd names, which must pass the project path check: cmd[0] when it is a RELATIVE path (a script run
 * directly), else the first later argument that looks like a path. null for a program on PATH with no script argument.
 * An absolute cmd[0] is the interpreter (node, python) and is not checked here (doctor checks that it exists).
 */
function scriptArg(cmd) {
  if (!Array.isArray(cmd) || !cmd.length) return null;
  if (looksLikePath(cmd[0]) && !path.isAbsolute(cmd[0])) return cmd[0];
  for (const arg of cmd.slice(1)) if (looksLikePath(arg)) return arg;
  return null;
}

/**
 * The hooks config read and checked. A bad entry is left out with an error line (never run); an unknown event name is
 * an error too. A watched name (PLUGIN-EVENTS-1: "*", "gate.*", "gate.finished") is no direct event: its entries are
 * checked here and read with readWatchers, never in `hooks`. NO_EVENT is a key in `hooks` too.
 * @param {object} cfg the configuration (config())
 * @returns {{ hooks: Record<string, { cmd: string[], timeoutSec: number, required: boolean, name: string }[]>, errors: string[] }}
 */
function readHooks(cfg) {
  const { hooks, errors } = readEntries(cfg);
  return { hooks, errors };
}

/**
 * The plugins that watch the time log, one row per plugin with every name it watches (lib/pluginPump.js runs them). Its
 * command and time limit are those of its first entry, its powers (may, left out without any) those of all of them.
 * @param {object} cfg the configuration, or { hooks }
 * @returns {{ watchers: { name: string, watch: string[], cmd: string[], timeoutSec: number, may?: string[] }[] }}
 */
function readWatchers(cfg) {
  const byName = new Map();
  for (const [event, list] of Object.entries(readEntries(cfg).watched))
    for (const e of list) {
      const w = byName.get(e.name);
      if (w) w.watch.push(event);
      else byName.set(e.name, { name: e.name, watch: [event], cmd: e.cmd, timeoutSec: e.timeoutSec });
      if (e.may) byName.get(e.name).may = [...new Set([...(w?.may ?? []), ...e.may])];
    }
  return { watchers: [...byName.values()] };
}

/** readHooks and readWatchers together: { hooks, watched, errors }. */
function readEntries(cfg) {
  const hooks = {};
  const watched = {};
  const errors = [];
  const raw = cfg?.hooks;
  if (raw == null) return { hooks, watched, errors };
  if (!isObject(raw)) return { hooks, watched, errors: ['hooks must be an object: { "<event>": [{ "cmd": [...] }] }'] };
  for (const [event, list] of Object.entries(raw)) {
    if (event.startsWith('$') || event.startsWith('_')) continue;
    const watch = PE.isWatch(event);
    if (!watch && event !== NO_EVENT && !EVENTS.includes(event)) {
      errors.push(`hooks.${event}: unknown event (known: ${EVENTS.join(', ')})`);
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push(`hooks.${event} must be a list of { "cmd": [...] }`);
      continue;
    }
    list.forEach((e, i) => {
      const at = `hooks.${event}[${i}]`;
      if (!isObject(e)) return errors.push(`${at} must be an object with cmd`);
      if (typeof e.cmd === 'string') return errors.push(`${at}.cmd is a string; it must be an argument array such as ["node", ".ravenseat/hooks/x.mjs"] (no shell)`);
      if (!Array.isArray(e.cmd) || !e.cmd.length || !e.cmd.every((x) => typeof x === 'string' && x.length > 0 && !x.includes('\0')))
        return errors.push(`${at}.cmd must be a non-empty list of non-empty strings`);
      let timeoutSec = DEFAULT_TIMEOUT_SEC;
      if (e.timeoutSec !== undefined) {
        if (!Number.isFinite(e.timeoutSec) || e.timeoutSec <= 0) return errors.push(`${at}.timeoutSec must be a number of seconds above 0`);
        timeoutSec = Math.min(Math.ceil(e.timeoutSec), MAX_TIMEOUT_SEC);
      }
      if (e.required !== undefined && typeof e.required !== 'boolean') return errors.push(`${at}.required must be true or false`);
      // HOOKS-3: the declared powers (lib/userHookPowers.js); an unknown word leaves the entry out, as any bad field.
      const may = require('./userHookPowers.js').readMay(e.may, at);
      if (may.error) return errors.push(may.error);
      const plugin = pluginOf(e);
      if (event === NO_EVENT && !plugin) return errors.push(`${at}: only a plugin can be on without an event (turn it on with ravenseat plugins enable <name>)`);
      if (watch) {
        // Its state and `via` go by the plugin's name. Of its answer only the actions and the pushes past the rules are read
        // (WATCH_WORDS), so another power never counts.
        if (!plugin) return errors.push(`${at}: only a plugin can watch ${event} (turn it on with ravenseat plugins enable <name>)`);
        const { WATCH_WORDS, wordsOn } = require('./userHookPowers.js');
        if (may.may && wordsOn(may.may, true).length !== may.may.length) return errors.push(`${at}.may: a plugin that watches ${event} has no powers there but ${WATCH_WORDS.slice(0, -1).join(', ')} and ${WATCH_WORDS.at(-1)}`);
        (watched[event] ??= []).push({ cmd: [...e.cmd], timeoutSec, name: plugin, ...(may.may ? { may: may.may } : {}) });
        return undefined;
      }
      (hooks[event] ??= []).push({ cmd: [...e.cmd], timeoutSec, required: e.required === true, name: entryName(e), ...(plugin ? { plugin } : {}), ...(may.may ? { may: may.may } : {}) });
      return undefined;
    });
  }
  return { hooks, watched, errors };
}

/** The env variables of a plugin's own run: the full path of its folder, and of the ravenseat command line. */
const DIR_ENV = 'RAVENSEAT_PLUGIN_DIR';
const CLI_ENV = 'RAVENSEAT_CLI';
const CLI_FILE = path.join(__dirname, '..', 'ravenseat.mjs');
/** Which plugin a ravenseat command comes from, and that the command that started this one was counted (lib/pluginActions.js). */
const ACTOR_ENV = 'RAVENSEAT_PLUGIN';
const COUNTED_ENV = 'RAVENSEAT_PLUGIN_COUNTED';

/**
 * The env of what an entry runs: a plugin's gets the chain, so no plugin is later sent what it caused (lib/pluginEvents.js),
 * and, with root (the project's), its folder, the command line and its name. Those of a plugin that started this are never
 * passed on.
 */
function chainEnv(entry, env = process.env, root = null) {
  const { [DIR_ENV]: _dir, [CLI_ENV]: _cli, [ACTOR_ENV]: _actor, [COUNTED_ENV]: _counted, RAVENSEAT_CHAT: _chat, ...rest } = env;
  if (!entry?.plugin) return rest;
  const own = root ? { [DIR_ENV]: path.join(path.resolve(root), '.ravenseat', 'hooks', entry.plugin), [CLI_ENV]: CLI_FILE, [ACTOR_ENV]: entry.plugin } : {};
  return { ...rest, [PE.CHAIN_ENV]: PE.nextChain(env[PE.CHAIN_ENV], entry.plugin), ...own };
}

/** A note as it is shown: redacted, control characters as spaces, at most NOTE_MAX characters. */
function cleanNote(v) {
  let text = typeof v === 'string' ? v : '';
  try {
    text = require('./storeText.js').storeText(text);
  } catch {
    text = '(note withheld)';
  }
  text =text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text;
}

/**
 * The hook's stdout read as its answer. Empty is fine (no answer). One JSON object gives its note; `block` is part 2's
 * word (ignored here); any other key is listed in `ignored`. Anything else is junk (one log mention, nothing done).
 * Nothing in the answer is ever acted on: the result is display data only.
 * @param {string} stdout
 * @returns {{ note: string|null, junk: boolean, ignored: string[] }}
 */
function parseAnswer(stdout) {
  const text = str(stdout).trim();
  if (!text) return { note: null, junk: false, ignored: [] };
  let obj;
  try {
    obj = require('./clients/jsonAnswer.cjs').parseObject(text, { maxBytes: ANSWER_MAX_BYTES });
  } catch {
    return { note: null, junk: true, ignored: [] };
  }
  const note = typeof obj.note === 'string' && obj.note.trim() ? cleanNote(obj.note) : null;
  const ignored = Object.keys(obj).filter((k) => !ANSWER_KEYS.includes(k) || k === 'block');
  return { note, junk: false, ignored };
}

/**
 * Runs one hook with the payload (synchronous; the budget bounds it). Never throws.
 * @param {string} event
 * @param {object} payload the v1 payload (buildPayload)
 * @param {{ entry: { cmd: string[], timeoutSec: number, name?: string }, root: string, run?: Function, env?: object }} o
 *   run: doneCheck.js runDoneWhen (tests swap it)
 * @returns {{ event: string, hook: string, ok: boolean, exit: number|null, timedOut: boolean, durationSec: number,
 *   note: string|null, junk: boolean, ignored: string[], refused: string|null, tail: string[] }}
 */
function runHook(event, payload, { entry, root, run = null, env = process.env }) {
  const base = { event, hook: entry?.name ?? hookName(entry?.cmd), ok: false, exit: null, timedOut: false, durationSec: 0, note: null, junk: false, ignored: [], refused: null, tail: [] };
  try {
    const script = scriptArg(entry.cmd);
    if (script && !require('./clients/trust.cjs').trustedProjectPath(script, root))
      return { ...base, refused: `script ${script} is not a file inside the project root (outside it, a link leading out, missing, or in a git worktree)` };
    const r = (run ?? require('./doneCheck.js').runDoneWhen)({
      argv: entry.cmd,
      input: `${JSON.stringify(payload)}\n`,
      env: { ...chainEnv(entry, env, root), RAVENSEAT_HOOK_EVENT: event },
      cwd: root,
      timeoutSec: entry.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
      tailLines: 20,
    });
    const answer = r.timedOut ? { note: null, junk: false, ignored: [] } : parseAnswer(r.stdout);
    return {
      ...base,
      ok: r.ok === true && !answer.junk,
      exit: r.exit ?? null,
      timedOut: r.timedOut === true,
      durationSec: Number(r.durationSec) || 0,
      ...answer,
      tail: Array.isArray(r.tail) ? r.tail : [],
    };
  } catch (e) {
    return { ...base, refused: `could not run: ${String(e?.message ?? e).slice(0, 200)}` };
  }
}

const trimmed = (tail) => (tail ?? []).map((l) => String(l).trim()).filter(Boolean);
/** The head of a stack. */
const isCrash = (line) => /^[\w.]*(Error|Exception)\b:?/.test(line);

/** The stderr line a log row keeps: the first that names an error (a stack's head), else the last. logRow cuts it. */
function errorLine(tail) {
  const lines = trimmed(tail);
  return lines.find(isCrash) ?? lines.find((l) => /\b(error|exception|fatal|traceback)\b/i.test(l) && !/^at\s/.test(l)) ?? lines[lines.length - 1] ?? '';
}

/** The one log row for a hook run: what happened, in short words. Never the payload, never stdout beyond the note. */
function logRow(result, now = Date.now()) {
  const why = result.refused
    ? 'refused'
    : result.timedOut
      ? 'timeout'
      : result.junk
        ? 'junk-output'
        : result.exit !== 0
          ? 'crashed'
          : 'ok';
  return {
    time: new Date(now).toISOString(),
    event: result.event,
    hook: result.hook,
    result: why,
    exit: result.exit,
    ms: Math.round((result.durationSec || 0) * 1000),
    ...(result.note ? { note: `"${result.note}"` } : {}),
    ...(result.ignored?.length ? { ignoredKeys: result.ignored.slice(0, 10) } : {}),
    ...(result.refused ? { reason: result.refused } : {}),
    ...(why === 'crashed' && result.tail?.length ? { stderr: cleanNote(errorLine(result.tail)) } : {}),
  };
}

/**
 * The log rows of a plugin's run: one for each different line it wrote with its name in front ("jira: ..."), and one for a
 * crash beside them. Without such lines, or when the run did not end by itself, it is the one row of logRow.
 */
function logRows(result, name, now = Date.now()) {
  const row = logRow(result, now);
  const lines = trimmed(result.tail);
  const own = lines.filter((l) => l.startsWith(`${name}: `));
  if (row.result !== 'crashed' || !own.length) return [row];
  return [...new Set([...own, ...lines.filter(isCrash).slice(0, 1)])].map((l) => ({ ...row, stderr: cleanNote(l) }));
}

/**
 * Appends one row to <folder>/hooks.log; past LOG_TRIM_BYTES the file is cut back to the last LOG_KEEP rows (so most
 * writes are a plain append). Never throws: the log is a record, never a reason to stop.
 * @returns {boolean} written
 */
function appendLog(folder, row) {
  try {
    const file = path.join(folder, LOG_FILE);
    fs.mkdirSync(folder, { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    if (fs.statSync(file).size > LOG_TRIM_BYTES) {
      // Cut back to the last LOG_KEEP rows AND under half the trim size: a cut that left the file above the trim size
      // would rewrite the whole file on every later append (hysteresis, so a trim comes once per ~LOG_TRIM_BYTES / 2).
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-LOG_KEEP);
      let bytes = 0;
      let from = rows.length;
      while (from > 0 && bytes + Buffer.byteLength(rows[from - 1]) + 1 <= LOG_TRIM_BYTES / 2) {
        from -= 1;
        bytes += Buffer.byteLength(rows[from]) + 1;
      }
      require('./store/fileBackend.js').writeText(file, rows.slice(from).map((r) => `${r}\n`).join(''));
    }
    return true;
  } catch {
    return false; // error-ignored: fail open
  }
}

/**
 * Runs every hook set for the event, one after the other, with one log row each (when folder is given). Never throws.
 * @param {string} event
 * @param {object} payload
 * @param {{ hooks: object, root: string, folder?: string|null, run?: Function, now?: () => number }} o hooks: readHooks().hooks
 * @returns {object[]} runHook's results
 */
function runAll(event, payload, { hooks, root, folder = null, run = null, now = Date.now, onRun = null }) {
  const out = [];
  for (const entry of hooks?.[event] ?? []) {
    // HOOKS-3: onRun(entry, result, stdout) gets the raw answer, for the declared powers (lib/userHookPowers.js).
    let raw = null;
    const realRun = run ?? require('./doneCheck.js').runDoneWhen;
    const wrapped = (o) => {
      raw = realRun(o);
      return raw;
    };
    const r = runHook(event, payload, { entry, root, run: wrapped });
    if (folder) appendLog(folder, logRow(r, now()));
    out.push(r);
    // HOOKS-5: a crashed (exit not 0), timed out or refused hook carries out none of its powers.
    if (typeof onRun === 'function' && !r.refused && !r.timedOut && r.exit === 0)
      try {
        onRun(entry, r, typeof raw?.stdout === 'string' ? raw.stdout : '');
      } catch {
        // error-ignored: fail open
      }
  }
  return out;
}

/**
 * Starts the hooks of an async event in a detached process (hidden window) and returns at once: the caller (merge,
 * push watch, pulse) never waits and never fails on a hook. The payload waits in <folder>/hooks-pending/ for the runner,
 * which reads the hooks from the config again (the payload file names no command). Nothing starts when no hook is set.
 * @param {{ hooks: object, folder: string, root: string, spawn?: Function, now?: () => number }} o
 * @returns {boolean} true when a runner was started
 */
function fireAndForget(event, payload, { hooks, folder, root, spawn = null, now = Date.now }) {
  try {
    if (!ASYNC_EVENTS.includes(event) || !(hooks?.[event] ?? []).length) return false;
    const dir = path.join(folder, PENDING_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.json`);
    fs.writeFileSync(file, JSON.stringify({ event, payload, folder, root }));
    const start = spawn ?? require('node:child_process').spawn;
    const child = start(
      process.execPath,
      [__filename, 'fire', file],
      require('./hideWindows.cjs').hiddenStart({ cwd: root, detached: true, stdio: 'ignore' }),
    );
    child?.on?.('error', () => {
      /* error-ignored: fail open (a failed start leaves the payload file; the next run does not read it) */
    });
    child?.unref?.();
    return true;
  } catch {
    return false; // error-ignored: fail open
  }
}

/**
 * The detached runner (`node userHooks.js fire <file>`): reads and removes the payload file, reads the hooks from the
 * config (cwd is the project root), and runs them with one log row each.
 */
async function fireMain(file, deps = {}) {
  let job = null;
  try {
    job = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return;
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // error-ignored: a left payload file is harmless
  }
  if (!job || !ASYNC_EVENTS.includes(job.event)) return;
  let hooks = {};
  let cfg = null;
  try {
    cfg = deps.cfg ?? require('./queueConfig.js').config();
    hooks = readHooks(cfg).hooks;
  } catch {
    return;
  }
  // HOOKS-3: the answers of hooks with a power-shaped answer, vetted and applied after all ran (lib/userHookPowers.js).
  const runs = [];
  runAll(job.event, job.payload, {
    hooks,
    root: job.root,
    folder: job.folder,
    run: deps.run ?? null,
    onRun: (entry, _r, stdout) => runs.push({ entry, stdout }),
  });
  if (!runs.length) return;
  const UP = require('./userHookPowers.js');
  if (!runs.some((x) => UP.asksAnything(UP.requestsOf(x.stdout)))) return;
  // deps.powers (tests): applyAll's stubs and an in-memory queue instead of <folder>/queue.json.
  let queue = null;
  try {
    queue = deps.powers?.queue ?? JSON.parse(fs.readFileSync(path.join(job.folder, 'queue.json'), 'utf8'));
  } catch {
    queue = null; // the answer power then names the missing question
  }
  await UP.applyAll(job.event, runs, { root: job.root, folder: job.folder, cfg, queue, ...deps.powers });
}

/**
 * What the pulse fires (pure): owner.needed when the set of open owner questions grew since the last time it fired and
 * at most once per OWNER_EVERY_MS; queue.idle once per idle period (nothing active, nothing startable).
 * @param {{ questions?: string[], ownerAt?: number|null, idle?: boolean }|null} prev the stored state
 * @param {{ questions: string[], active: number, startable: number }} facts
 * @param {number} now
 * @returns {{ ownerNeeded: boolean, idle: boolean, state: object, changed: boolean }}
 */
function pulseDecide(prev, facts, now) {
  const p = isObject(prev) ? prev : {};
  const notified = new Set(Array.isArray(p.questions) ? p.questions : []);
  const current = [...new Set(facts.questions ?? [])].sort();
  const grew = current.some((q) => !notified.has(q));
  const ownerAt = Number.isFinite(p.ownerAt) ? p.ownerAt : null;
  const ownerNeeded = grew && (ownerAt === null || now - ownerAt >= OWNER_EVERY_MS);
  const isIdle = count(facts.active) === 0 && count(facts.startable) === 0;
  const idle = isIdle && p.idle !== true;
  const state = {
    ...p,
    // fired: every open question counts as told; not fired: the told ones that are still open (a new one waits)
    questions: ownerNeeded ? current : current.filter((q) => notified.has(q)),
    ownerAt: ownerNeeded ? now : ownerAt,
    idle: isIdle,
  };
  const changed = JSON.stringify(state.questions) !== JSON.stringify([...notified].sort()) || state.ownerAt !== ownerAt || state.idle !== (p.idle === true);
  return { ownerNeeded, idle, state, changed };
}

/** Is a program on PATH (or an existing absolute file)? Windows tries PATHEXT. A plain stat per folder, no process. */
function onPath(program, env = process.env, platform = process.platform) {
  if (path.isAbsolute(program)) return fs.existsSync(program);
  const exts = platform === 'win32' ? ['', ...String(env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)] : [''];
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const d of dirs)
    for (const x of exts)
      try {
        if (fs.statSync(path.join(d, program + x)).isFile()) return true;
      } catch {
        // not here
      }
  return false;
}

/**
 * doctor's rows (one per configured hook, plus one per config error): the event is known and the command is found (the
 * program on PATH, the script inside the project root). No hooks set: no row.
 * @returns {{ status: 'OK'|'WARN', name: string, message: string, fix: string|null }[]}
 */
function doctorRows(cfg, root, { env = process.env } = {}) {
  const name = 'user-hooks';
  const { hooks, watched, errors } = readEntries(cfg);
  const rows = errors.map((e) => ({ status: 'WARN', name, message: e, fix: 'see plugin/docs/queue/user-hooks.md for the hooks format' }));
  const trust = require('./clients/trust.cjs');
  for (const [event, list] of [...Object.entries(hooks), ...Object.entries(watched)])
    for (const h of list) {
      const shown = h.cmd.join(' ');
      const script = scriptArg(h.cmd);
      const programFound = script === h.cmd[0] || onPath(h.cmd[0], env);
      const scriptFound = !script || !!trust.trustedProjectPath(script, root);
      if (programFound && scriptFound) rows.push({ status: 'OK', name, message: `${event}: ${shown} (found; timeout ${h.timeoutSec} s)`, fix: null });
      else
        rows.push({
          status: 'WARN',
          name,
          message: `${event}: ${shown}: ${!programFound ? `${h.cmd[0]} is not on PATH` : `script ${script} is not a file inside the project root`}`,
          fix: watched[event] || event === NO_EVENT ? 'fix the plugin, or turn it off with ravenseat plugins disable <name>' : `run ravenseat hooks test ${event} to see the error`,
        });
    }
  // HOOKS-3: one row per hook with a may list, with its powers (lib/userHookPowers.js).
  for (const h of require('./userHookPowers.js').withPowers({ ...hooks, ...watched }))
    rows.push({
      status: 'OK',
      name,
      message: `${h.event}: ${h.name} may ${h.may.join(', ')} (recorded as hook:${h.name}, never as you${h.may.includes('owner-answer') ? '; only a message from your paired chat user counts as yours' : ''})`,
      fix: null,
    });
  return rows;
}

module.exports = {
  SCHEMA,
  EVENTS,
  NO_EVENT,
  ASYNC_EVENTS,
  DEFAULT_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  ANSWER_MAX_BYTES,
  NOTE_MAX,
  LOG_FILE,
  LOG_KEEP,
  LOG_TRIM_BYTES,
  OWNER_EVERY_MS,
  PENDING_DIR,
  V1_FIELDS,
  buildPayload,
  hookName,
  entryName,
  scriptArg,
  readHooks,
  readWatchers,
  DIR_ENV,
  CLI_ENV,
  CLI_FILE,
  ACTOR_ENV,
  COUNTED_ENV,
  chainEnv,
  cleanNote,
  parseAnswer,
  runHook,
  logRow,
  logRows,
  appendLog,
  runAll,
  fireAndForget,
  fireMain,
  pulseDecide,
  onPath,
  doctorRows,
};

// After the exports: lib/userHookPowers.js requires this file while the runner works, and must not get an empty module.
if (require.main === module && process.argv[2] === 'fire' && process.argv[3])
  fireMain(process.argv[3]).catch(() => {
    /* error-ignored: fail open */
  });

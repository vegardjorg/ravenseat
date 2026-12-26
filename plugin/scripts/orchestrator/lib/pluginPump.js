// =============================================================
// pluginPump.js: the background reader that gives time log rows to the plugins that watch them (PLUGIN-EVENTS-1). The
// user-facing reference is plugin/docs/queue/plugins.md; the names and the format are lib/pluginEvents.js.
//
// WHO STARTS IT: ensureReader, called by a queue command (queue.mjs) and by the board. No Claude Code hook calls it, and a
// queue command with QUEUE_HOOK set (hook-after-compact.mjs) starts nothing. One way is left: the detached receive that the
// SubagentStop hook starts (hook-time.mjs startAutoReceive) has no QUEUE_HOOK, so it can start the reader as any other
// queue command does; the hook waits for neither. No watching plugin, or only paused ones: no process. The caller never
// waits: the start is one detached process.
// ONE READER PER PROJECT: the reader holds <data folder>/plugin-events.lock (lib/queueLock.js, taken over when its holder is
// dead); one that does not get it ends at once.
// WHEN IT ENDS: no watching plugin is left, the log and the queue were quiet for QUIET_MS, it lost the lock, or it is
// LIFE_MS old (so an updated Ravenseat takes over). The next queue command starts a new one. A reader that ends by its age while a
// plugin listens to a chat or has a timer starts the next one itself, once its lock is free: `ravenseat wait` alone starts none, and the
// answer would not come. Only the reader that had the lock does so, and of two that start only one gets it. On an error the runs that are
// going are ended before the lock is given back, so no plugin runs without its time limit or beside the next reader's run.
// A lost lock is only seen at the next look: another reader may hold it already and send the same batch, with the same ids,
// until this one has ended its runs.
//
// THE LOG IS ONLY READ. Every LOOK_MS its files' sizes and times are looked at; when they changed, the new whole lines are
// read once per plugin. Rows a plugin does not watch, and rows it caused itself (`via`), are passed over.
// POSITION: per plugin in <data folder>/plugin-events/<name>.json: a hash of the file's first line (the file may be renamed
// to its monthly archive, lib/timeLogArchive.js), the offset, a hash of the line before it, and the latest row time. A file
// that was cut or rewritten no longer has that line at that offset: the line is then looked for in the files, and when it is
// gone only rows later than the latest time are read. So no row is sent twice, and none is sent from before the start.
// A plugin starts from now: enable writes the position (startFromNow), and so does the reader for an entry without one.
// THE QUEUE (PLUGIN-EVENTS-2): at the same looks queue.json and plans.json are compared with each plugin's last copy of them
// (lib/queueDiff.js), and what changed goes in the same waiting list. They are only read, without the queue lock, when a
// plugin watches such an event and a file changed. The copy is <data folder>/plugin-events/<name>.queue, tied to the state
// by `from`; it moves with the position, after exit 0. While a batch with queue events is sent, the copy they were found
// against is on disk (copyOnDisk). No copy, or one that is broken: the plugin starts from now. Queue events have no `via`, so
// a plugin gets the changes it made itself.
// TURNED OFF: the position is forgotten (dropState) by disable, by the reader at its next look, and by the next queue command
// or board look when no reader runs (forgetOff), so a plugin that is put back starts from now. `from` in the state tells
// the reader that enable gave the plugin a new start.
// BATCHES: at most BATCH_MAX events, all with the same `via` (so a plugin is never kept from a row only because it came
// along with another), one run at a time per plugin, the next one BATCH_MS after the last unless a full batch waits. The
// position moves after exit 0; a reader killed before that sends the same events again, with the same ids. A failed batch
// is tried TRIES times, then left out with one hooks.log row. PAUSE_AFTER such batches in a row pause that plugin only,
// with the reason in its file; enable starts it again. More than WAIT_MAX waiting events: the oldest are left out. `dropped`
// tells the plugin how many it did not get.
// A RUN: no shell, the script checked as any user hook's (clients/trust.cjs), its own time limit. At the limit the whole
// process tree is ended (lib/treeRun.js killTree). Of the answer on stdout only "actions", a push of its own and "inbox"
// are read, after exit 0 (lib/userHookPowers.js, lib/pluginActions.js, lib/pluginPush.js, lib/pluginInbox.js).
// MESSAGES FROM A CHAT (PLUGIN-INBOX-1): a plugin with owner-answer gets `inbox` in its batch. While it has a paired user or an
// open pair code it also gets a batch without events every POLL_MS, so it can look for messages, and the reader does not end
// because it is quiet or the config cannot be read for a moment. When such a run fails, nothing was lost: it is not tried again at once and never pauses the plugin, the next
// ones only come less often (POLL_SLOW_MS), and the first failure in a row is logged.
// A plugin the limit on commands paused gets no events either.
// ON A TIMER (PLUGIN-POLL-1): a plugin with `poll` in its file (lib/pluginManifest.js pollOf) is run without events that often, on
// the same path: a look. Looks have a clock of their own, so a stream of events never takes their place, and after a look the
// waiting events go first, also when a look lasts as long as `poll` (offer). While such a plugin is on the reader is never quiet, and at its age limit it starts the next one. After a sleep the
// time since the last look counts, so one look makes up for all the missed ones.
// ITS PLACE is `poll` in the state file: { cursor, at, downAt, fails }. The cursor is saved before anything the answer asks for
// is done, and an answer whose cursor cannot be saved counts as failed (keepCursor), so none is used twice. With owner-answer
// the cursor is the pairing's (lib/pluginInbox.js). A damaged place: cursor null, which means from now, and one log line.
// A LOOK THAT FAILS never pauses the plugin. The wait doubles, to at most POLL_MAX_MS, with one log line when the service is back and
// one for each line of the plugin that the last look did not have, also when another reader took over between them (looked).
// Its place then has `said` too: short hashes of those lines. With owner-answer only the first failure in a row is logged.
// A LOOK THAT WORKS can have lines for the user too: what it writes to stderr as "<name>: <line>" is logged by the same rule.
//
// Used by: queue.mjs, queue-board.mjs, lib/hookCatalog.js. Tested in tests/orchestrator/lib/__tests__/pluginPump.test.ts,
// pluginPoll.test.ts (the timer), queueDiff.test.ts (the queue) and tests/orchestrator/__tests__/statusCli.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PE = require('./pluginEvents.js');
const QD = require('./queueDiff.js');
const UH = require('./userHooks.js');
const PA = require('./pluginActions.js');
const TLA = require('./timeLogArchive.js');
const IB = require('./pluginInbox.js');
const PM = require('./pluginManifest.js');
const { hasPower } = require('./userHookPowers.js');
const { parseJson } = require('./stateFile.js');

const STATE_DIR = 'plugin-events';
const LOCK_NAME = 'plugin-events.lock';
const LOOK_MS = 2_000;
const QUIET_MS = 15 * 60_000;
const LIFE_MS = 6 * 60 * 60_000;
const BATCH_MAX = 200;
const BATCH_MS = 5_000;
/** How often a plugin that listens to a chat is asked when there is no event for it. */
const POLL_MS = 15_000;
/** The longest wait after such a run failed. Well inside the time a pair code lasts. */
const POLL_SLOW_MS = 2 * 60_000;
/** The same for a plugin with `poll` in its file. */
const POLL_MAX_MS = 5 * 60_000;
const WAIT_MAX = 5_000;
const TRIES = 3;
const PAUSE_AFTER = 5;
/** How often a position that moved without a batch (rows nobody watches) is saved. */
const SAVE_MS = 30_000;
const READ_BYTES = 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
/** Of stderr, the end is kept: room for every line a plugin may have at one look. */
const STDERR_BYTES = 64 * 1024;
const STDERR_LINES = 100;
/** After the tree of a hung plugin was ended: how long its exit is waited for. */
const END_MS = 3_000;

const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// ---- Reading the log ------------------------------------------------------------------------------------------------

/** Runs fn with an open read-only handle, or gives null when the file is not there. */
function withFile(file, fn) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
  try {
    return fn(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Up to `length` bytes from `start` (fewer at the end of the file). */
function bytesAt(fd, start, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, start + got);
    if (n <= 0) break;
    got += n;
  }
  return buf.subarray(0, got);
}

/** The hash of the file's first line, which stays when the file is renamed; null while there is no whole line. */
function headOf(fd) {
  const buf = bytesAt(fd, 0, HEAD_BYTES);
  const nl = buf.indexOf(10);
  if (nl < 0 && buf.length < HEAD_BYTES) return null;
  return sha(nl < 0 ? buf : buf.subarray(0, nl));
}

/** Calls onLine(line, end) for every whole line from `start`; `line` is without its newline, `end` the offset after it. */
function eachLine(fd, start, onLine) {
  let at = start;
  let rest = Buffer.alloc(0);
  for (;;) {
    const chunk = bytesAt(fd, at + rest.length, READ_BYTES);
    if (!chunk.length) return;
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let from = 0;
    for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10, from)) {
      onLine(buf.subarray(from, nl), at + nl + 1);
      from = nl + 1;
    }
    at += from;
    rest = buf.subarray(from);
  }
}

/** The mark of a line at its end offset: found again in a file that was renamed or cut. */
const markOf = (line, end) => ({ offset: end, len: line.length, sha: sha(line) });

/** Does the line that ended at the position still end there? */
function markHolds(fd, pos) {
  if (pos.offset === 0) return true;
  const start = pos.offset - pos.len - 1;
  if (start < 0) return false;
  const buf = bytesAt(fd, start, pos.len + 1);
  return buf.length === pos.len + 1 && buf[pos.len] === 10 && sha(buf.subarray(0, pos.len)) === pos.sha;
}

/** The offset after the last line with the position's mark, or -1. */
function findMark(fd, pos) {
  let found = -1;
  eachLine(fd, 0, (line, end) => {
    if (line.length === pos.len && sha(line) === pos.sha) found = end;
  });
  return found;
}

/** The log's files, oldest first, the current one last, with the time of the last write of each archive. */
const filesOf = (log) => [...TLA.archives(log).map((a) => ({ file: a.file, endMs: a.endMs })), { file: log, endMs: Infinity }];

/** The position after the last whole line of the current log: a plugin that is turned on starts here. */
function endOf(log, now = Date.now()) {
  return (
    withFile(log, (fd) => {
      const head = headOf(fd);
      if (head === null) return null;
      const size = fs.fstatSync(fd).size;
      // Back from the end until the window holds a whole line with the line break before it, or the start of the file.
      for (let window = HEAD_BYTES; ; window *= 4) {
        const start = Math.max(0, size - window);
        const buf = bytesAt(fd, start, size - start);
        const nl = buf.lastIndexOf(10);
        const before = nl > 0 ? buf.lastIndexOf(10, nl - 1) : -1;
        if (nl >= 0 && (before >= 0 || start === 0)) return { head, ...markOf(buf.subarray(before + 1, nl), start + nl + 1), at: now };
        if (start === 0) return null;
      }
    }) ?? { head: null, offset: 0, len: 0, sha: null, at: now }
  );
}

/**
 * Where a saved position is now: { i, offset, after }. i: the file in `files`; after: only rows later than this time (ms)
 * are new, set when the line before the position is gone (the log was cut or replaced).
 */
function locate(pos, files) {
  const last = files.length - 1;
  // The files written after the position was saved: older ones cannot hold anything new.
  const later = files.map((f, i) => ({ ...f, i })).filter((f) => f.endMs >= pos.at);
  if (pos.head !== null) {
    for (let i = last; i >= 0; i--)
      if (withFile(files[i].file, (fd) => headOf(fd) === pos.head && markHolds(fd, pos))) return { i, offset: pos.offset, after: pos.after ?? null };
    if (pos.offset > 0)
      for (const f of later.reverse()) {
        const offset = withFile(f.file, (fd) => findMark(fd, pos)) ?? -1;
        if (offset >= 0) return { i: f.i, offset, after: pos.after ?? null };
      }
    return { i: Math.min(last, ...later.map((f) => f.i)), offset: 0, after: pos.at };
  }
  // There was no log when the position was saved: everything written since is new.
  return { i: Math.min(last, ...later.map((f) => f.i)), offset: 0, after: null };
}

/**
 * The rows after a position, across the archives. Never writes.
 * @param {string} log
 * @param {object} pos the position (endOf, or one this function gave)
 * @param {(row: object, id: string, pos: object) => void} onRow called for every row, in order; pos: the position after it
 * @param {number} [now]
 * @returns {object} the position after the last whole line
 */
function readRows(log, pos, onRow, now = Date.now()) {
  // A rotation in the middle of the read would hide rows: then everything is read again before anything is handed on.
  for (let tries = 0; ; tries++) {
    const files = filesOf(log);
    const rows = [];
    const from = locate(pos, files);
    let cursor = pos;
    let at = pos.at;
    for (let i = from.i; i < files.length; i++)
      withFile(files[i].file, (fd) => {
        const head = headOf(fd);
        if (head === null) return;
        const start = i === from.i ? from.offset : 0;
        let line = null;
        let end = start;
        const here = (l, e) => ({ head, ...markOf(l, e), at, ...(from.after === null ? {} : { after: from.after }) });
        eachLine(fd, start, (l, e) => {
          line = l;
          end = e;
          let row = null;
          try {
            row = JSON.parse(l.toString('utf8'));
          } catch {
            return; // error-ignored: a broken line is no row
          }
          if (row === null || typeof row !== 'object' || Array.isArray(row)) return;
          const t = Date.parse(row.time);
          if (Number.isFinite(t)) at = Math.min(Math.max(at, t), Math.max(now, pos.at));
          if (from.after !== null && !(t > from.after)) return;
          rows.push([row, `${head.slice(0, 12)}-${e}`, here(l, e)]);
        });
        if (line !== null) cursor = here(line, end);
      });
    const same = filesOf(log);
    if (tries < 3 && same.map((f) => f.file).join('|') !== files.map((f) => f.file).join('|')) continue;
    for (const [row, id, p] of rows) onRow(row, id, p);
    // The end was reached: every later row is new, whatever its time says.
    const { after: _after, ...rest } = cursor;
    return rest;
  }
}

// ---- State per plugin -------------------------------------------------------------------------------------------------

const stateFile = (folder, name) => path.join(folder, STATE_DIR, `${name}.json`);
/** Apart from the state, which is read at every look. */
const copyFile = (folder, name) => path.join(folder, STATE_DIR, `${name}.queue`);
const isPos = (p) => p !== null && typeof p === 'object' && (p.head === null || typeof p.head === 'string') && Number.isInteger(p.offset) && p.offset >= 0 && Number.isInteger(p.len) && Number.isFinite(p.at);

/** A cursor is what lib/pluginInbox.js takes as one: null, a whole number or a short text. */
const okCursor = (cursor) => cursor !== undefined && IB.readInbox({ inbox: [], cursor }).problem === null;

/**
 * What changes in a refusal that is otherwise the same: a time, a process number, and a number with a time unit ("30 s", "5 min").
 * An issue key, an HTTP code and a count are part of the cause: a number after a letter, "-" or "." is left alone, and so is one without a unit.
 */
const CHANGING = /\d{4}-\d\d-\d\dT[\d:.]+Z|\bpid[ :=]*\d+|(?<![\w.-])\d+(?:\.\d+)? ?(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?|d|days?)\b/g;
/** A plugin cuts what it quotes at 200 characters or later, and hooks.log at 300: a longer number before the cut moves the end of the line. */
const CUT_FROM = 200;
const CUT_KEEP = 150;
/**
 * What a log row says went wrong, as a short hash, without what changes from look to look. Of a line with such a part that is long enough to
 * have been cut, only the start counts, since its end moves with the length of the numbers.
 */
function causeOf(row) {
  const text = row.stderr ?? row.reason ?? row.note ?? '';
  const same = text.replace(CHANGING, '');
  return sha(`${row.result} ${row.exit} ${same !== text && text.length >= CUT_FROM ? same.slice(0, CUT_KEEP) : same}`).slice(0, 12);
}

/**
 * The saved place of a plugin on a timer: { cursor, at, downAt, fails }. at: its last look; downAt: since when its service does not
 * answer, or null; said: causeOf each line the last look had, when it had one; lost: the cursor cannot be read, so the plugin starts from now.
 */
function placeOf(v) {
  const o = v !== null && typeof v === 'object' ? v : {};
  const lost = !okCursor(o.cursor);
  const time = (t) => (Number.isFinite(t) && Number.isFinite(new Date(t).getTime()) ? t : null); // 1e20 is a number but no date
  const said = Array.isArray(o.said) ? o.said.filter((h) => /^[0-9a-f]{12}$/.test(h)) : [];
  return { cursor: lost ? null : o.cursor, at: time(o.at), downAt: time(o.downAt), fails: Number.isInteger(o.fails) && o.fails > 0 ? o.fails : 0, ...(said.length ? { said } : {}), ...(lost ? { lost } : {}) };
}

/** A plugin's saved state, or null when there is none (or it is broken: the plugin then starts from now). */
function readState(folder, name) {
  try {
    const s = parseJson(fs.readFileSync(stateFile(folder, name), 'utf8'));
    if (!isPos(s?.pos)) return null;
    const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);
    return { from: Number.isFinite(s.from) ? s.from : 0, pos: s.pos, fails: count(s.fails), skipped: count(s.skipped), paused: typeof s.paused?.reason === 'string' ? s.paused : null, ...(s.poll === undefined ? {} : { poll: placeOf(s.poll) }) };
  } catch {
    return null; // error-ignored: no state
  }
}

/** Why a plugin is paused, by its failed batches or by the limit on commands: { reason }, or null. */
const pausedBy = (folder, name) => readState(folder, name)?.paused ?? PA.pauseOf(folder, name);

/** For the board: when a plugin on a timer last looked, and since when its service does not answer (ISO times, or null). */
function lookState(folder, name) {
  const { at = null, downAt = null } = readState(folder, name)?.poll ?? {};
  const iso = (t) => (t === null ? null : new Date(t).toISOString());
  return { at: iso(at), downSince: iso(downAt) };
}

function writeState(folder, name, state) {
  require('./store/fileBackend.js').writeText(stateFile(folder, name), `${JSON.stringify(state)}\n`);
}

/** A plugin's last copy of the queue, or null when there is none from this start (it then starts from now). */
function readCopy(folder, name, from) {
  try {
    const s = parseJson(fs.readFileSync(copyFile(folder, name), 'utf8'));
    return s?.from === from && QD.isCopy(s.copy) ? s.copy : null;
  } catch {
    return null; // error-ignored: no copy
  }
}

/** copy null: the plugin has none any more. */
function writeCopy(folder, name, from, copy) {
  if (copy) require('./store/fileBackend.js').writeText(copyFile(folder, name), `${JSON.stringify({ from, copy })}\n`);
  else fs.rmSync(copyFile(folder, name), { force: true });
}

/** A plugin's start: from the end of the log and the queue as it is, nothing failed, not paused. Written by enable. */
function startFromNow({ folder, log, name, now = Date.now() }) {
  const state = { from: now, pos: endOf(log, now), fails: 0, skipped: 0, paused: null };
  // The state last: a reader takes the new start from it, and must not have its own copy written over after that.
  const seen = QD.read(folder);
  try {
    if (seen) writeCopy(folder, name, now, QD.diff(null, seen, now).copy);
  } catch {
    // error-ignored: an old copy has another `from`, so the reader takes the queue as it is at its first look. Without the
    // new state a paused plugin would stay paused.
  }
  writeState(folder, name, state);
  return state;
}

/** Forgets a plugin's position and its copy of the queue: it was turned off. Never throws. */
function dropState(folder, name) {
  for (const file of [stateFile(folder, name), copyFile(folder, name)])
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // error-ignored: tried again at the next queue command
    }
}

/**
 * Forgets the position of every plugin that no longer watches. The config file is read itself before anything is dropped:
 * a config that cannot be read (a save in progress, a broken file) also gives an empty hooks object. One that is not there
 * says nothing either (git takes a file away for a moment at a checkout): the positions stay until a config can be read.
 */
function forgetOff({ folder, hooks, configFile }) {
  let names;
  try {
    names = [...new Set(fs.readdirSync(path.join(folder, STATE_DIR)).filter((f) => /\.(json|queue)$/.test(f)).map((f) => path.parse(f).name))];
  } catch {
    return; // error-ignored: no state, nothing to forget
  }
  const off = (h) => {
    const on = UH.readWatchers({ hooks: h }).watchers.map((w) => w.name);
    names = names.filter((n) => !on.includes(n));
  };
  off(hooks);
  if (!names.length) return;
  const inFile = hooksIn(configFile);
  if (inFile === null) return;
  off(inFile);
  for (const n of names) dropState(folder, n);
}

/** The data folder and the time log of a project, as a queue command in it finds them. */
function placesOf(root, env = process.env) {
  const QC = require('./queueConfig.js');
  const cfg = QC.config({ root });
  return { folder: env.QUEUE_FOLDER ?? path.join(root, cfg.dataFolder), log: QC.timeLog(env, cfg) };
}

// ---- One run of a plugin -----------------------------------------------------------------------------------------------

/**
 * Runs a program with a batch on stdin. Never rejects. At the time limit its whole process tree is ended; onStop is given
 * a function that does the same at once. keepOut: how many bytes of stdout to keep; 0 reads none. With it, the answer
 * also has stdout, and stderr: the end of it, not split in lines.
 * @returns {Promise<{ exit: number|null, timedOut: boolean, durationSec: number, tail: string[], refused: string|null, stdout?: string, stderr?: string }>}
 */
function runProgram({ argv, input, cwd, env, timeoutMs, onStop = null, keepOut = 0, spawn = require('node:child_process').spawn, kill = require('./treeRun.js').killTree }) {
  const began = Date.now();
  return new Promise((resolve) => {
    let err = Buffer.alloc(0);
    let out = Buffer.alloc(0);
    let timedOut = false;
    let limit = null;
    let last = null;
    let child = null;
    let over = false;
    const end = (exit, refused = null) => {
      over = true;
      clearTimeout(limit);
      clearTimeout(last);
      child?.stderr?.destroy(); // a program it left behind may hold the pipe
      child?.stdout?.destroy();
      resolve({ exit, timedOut, refused, durationSec: (Date.now() - began) / 1000, tail: err.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-STDERR_LINES), ...(keepOut ? { stdout: out.toString('utf8'), stderr: err.toString('utf8') } : {}) });
    };
    try {
      // POSIX: its own process group, so killTree reaches what it started. Windows: taskkill /T finds that by itself.
      child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', keepOut ? 'pipe' : 'ignore', 'pipe'] });
    } catch (e) {
      end(null, `could not run: ${String(e?.message ?? e).slice(0, 200)}`);
      return;
    }
    child.on('error', (e) => end(null, `could not run: ${String(e?.message ?? e).slice(0, 200)}`));
    child.on('close', (code) => end(code));
    // Without its 'close', a program it left behind holds stderr: what was written so far is enough.
    child.on('exit', (code) => setTimeout(() => end(code), 200));
    child.stderr.on('data', (d) => (err = Buffer.concat([err, d]).subarray(-STDERR_BYTES)));
    if (keepOut)
      child.stdout.on('data', (d) => {
        if (out.length < keepOut) out = Buffer.concat([out, d]).subarray(0, keepOut);
      });
    child.stdin.on('error', () => {
      /* error-ignored: a plugin that does not read its stdin */
    });
    child.stdin.end(input);
    const stop = () => {
      if (over) return; // its pid may belong to another program now
      last = setTimeout(() => end(null), END_MS);
      kill(child.pid);
    };
    limit = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    onStop?.(stop);
  });
}

/** The environment of the reader and its plugins: the user's own, without what belongs to one track, command or plugin. */
function readerEnv(env = process.env) {
  const { isAlwaysStripped } = require('./outsideEnv.js');
  // These say which project the reader was started for, so a plugin's own `ravenseat` calls reach the same queue.
  const keep = new Set(['QUEUE_ROOT', 'QUEUE_CONFIG', 'QUEUE_FOLDER', 'QUEUE_TIME_LOG', 'QUEUE_GIT']);
  const plugin = new Set([PE.CHAIN_ENV, UH.DIR_ENV, UH.CLI_ENV, UH.ACTOR_ENV, UH.COUNTED_ENV, IB.CHAT_ENV]);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !plugin.has(k.toUpperCase()) && (keep.has(k.toUpperCase()) || !isAlwaysStripped(k))));
}

/** One batch given to one plugin: the script checked, then run. */
function runBatch(watcher, batch, via, { root, env = process.env, run = runProgram, onStop = null }) {
  const script = UH.scriptArg(watcher.cmd);
  if (script && !require('./clients/trust.cjs').trustedProjectPath(script, root)) return Promise.resolve({ exit: null, timedOut: false, durationSec: 0, tail: [], refused: `script ${script} is not a file inside the project root` });
  return run({
    argv: watcher.cmd,
    input: `${JSON.stringify(batch)}\n`,
    cwd: root,
    env: { ...UH.chainEnv({ plugin: watcher.name }, env, root), RAVENSEAT_HOOK_EVENT: 'events', [PE.CHAIN_ENV]: PE.nextChain(via, watcher.name) },
    timeoutMs: watcher.timeoutSec * 1000,
    onStop,
    keepOut: UH.ANSWER_MAX_BYTES + 1, // one more than an answer may have, so a longer one is not read as a whole one
  });
}

// ---- The reader ----------------------------------------------------------------------------------------------------------

/**
 * The reader's work, without its process: tick() looks once. Tests drive it with their own clock and run.
 * @param {{ root: string, folder: string, log: string, hooks: () => object, runOne?: Function, start?: Function, direct?: object, now?: () => number, readQueue?: Function }} o
 *   hooks: the config's hooks object, read on every tick, null when it cannot be read; runOne(watcher, batch, via, onStop):
 *   runBatch, onStop takes the function that ends the run at once; start: pluginActions.start; direct:
 *   more options of pluginPush.js pushFor (tests); readQueue: queueDiff.js read
 */
function makePump({ root, folder, log, hooks, runOne = null, start = PA.start, direct = {}, now = Date.now, readQueue = QD.read }) {
  const began = now();
  const plugins = new Map();
  const runs = new Set();
  let seen = null;
  /** The queue's files at the last whole read, and the mark of what was read. */
  let queueSeen = null;
  let queueMark = null;
  let newsAt = began;
  let stopped = false;
  const send = runOne ?? ((w, batch, via, onStop) => runBatch(w, batch, via, { root, onStop }));

  const save = (p) => {
    p.savedAt = now();
    try {
      if (p.copy !== p.savedCopy) writeCopy(folder, p.watcher.name, p.from, p.copy);
      p.savedCopy = p.copy;
      writeState(folder, p.watcher.name, { from: p.from, pos: p.pos, fails: p.fails, skipped: p.skipped, paused: p.paused, ...(p.place ? { poll: { ...p.place, fails: p.polls } } : {}) });
      p.unsaved = false;
    } catch {
      p.unsaved = true; // error-ignored: tried again at the next save; a kill before that sends the last batch again
    }
  };

  /** A log line about the timer. Its event is not `events`, so the board does not take it for the plugin's last run. */
  const tell = (p, result, reason) => UH.appendLog(folder, { time: new Date(now()).toISOString(), event: 'poll', hook: p.watcher.name, result, reason });

  /**
   * The plugin's `poll`, read again now and then since an update can change it. While its file cannot be read it stays as it was.
   * A file that is gone twice in a row was deleted by hand, so the timer ends; once can be an update that is being put in place.
   */
  const readPoll = (p) => {
    if (now() - p.pollReadAt < SAVE_MS) return;
    p.pollReadAt = now();
    const { name } = p.watcher;
    const poll = PM.pollOf(root, name);
    const noFile = poll === undefined && !fs.existsSync(path.join(root, PM.PLUGIN_DIR, name, PM.MANIFEST_FILE));
    if (poll !== undefined) p.poll = poll;
    else if (noFile && p.noFile) p.poll = null;
    p.noFile = noFile;
    if (p.poll !== null) p.place ??= { cursor: null, at: null, downAt: null };
  };

  const load = (watcher) => {
    const saved = readState(folder, watcher.name);
    const broken = saved === null && fs.existsSync(stateFile(folder, watcher.name));
    const s = saved ?? { from: now(), pos: endOf(log, now()), fails: 0, skipped: 0, paused: null };
    const copy = readCopy(folder, watcher.name, s.from);
    // pos and copy: what the plugin has got; read and copyRead: what is in its waiting list.
    // gone: turned off, or given a new start by enable; it is loaded again when its run has ended.
    // poll: the seconds between two looks, or null; place: placeOf, with its fails in polls.
    const place = s.poll ? { cursor: s.poll.cursor, at: s.poll.at, downAt: s.poll.downAt, ...(s.poll.said ? { said: s.poll.said } : {}) } : null;
    const p = { watcher, ...s, copy, savedCopy: copy, read: s.pos, copyRead: copy, waiting: [], over: 0, cut: false, batch: null, tries: 0, sentAt: -Infinity, retryAt: 0, polls: s.poll?.fails ?? 0, poll: null, place, pollReadAt: -Infinity, noFile: false, lookedAt: -Infinity, lookedLast: false, running: false, stop: null, gone: false, fresh: true, unsaved: false, savedAt: now() };
    readPoll(p);
    if (p.poll !== null && (broken || s.poll?.lost)) tell(p, 'place-lost', 'its saved place could not be read, so it starts from now');
    save(p);
    return p;
  };

  /** Did enable give the plugin a new start since it was loaded? Then the files are the new start's, and are not written. */
  const startedAgain = (p) => {
    const saved = readState(folder, p.watcher.name);
    return saved !== null && saved.from !== p.from;
  };

  /** pos and copy: where the plugin is when it has got the event. look: the copy a queue event was found against. */
  const wait = (p, event, pos, copy, look = null) => {
    p.waiting.push({ event, pos, copy, look });
    if (p.waiting.length > WAIT_MAX) {
      p.waiting.shift();
      p.over += 1;
    }
  };

  /** Reads the rows that are new for one plugin into its waiting list. */
  const collect = (p) => {
    p.fresh = false;
    p.read = readRows(
      log,
      p.read,
      (row, id, pos) => {
        if (PE.matches(p.watcher.watch, row) && !PE.viaOf(row).includes(p.watcher.name)) wait(p, PE.eventOf(row, id), pos, p.copyRead);
      },
      now(),
    );
  };

  /** Puts what changed in the queue since each plugin's own copy into its waiting list. */
  const collectQueue = (live) => {
    const watching = live.filter((p) => PE.takesQueue(p.watcher.watch));
    // A copy that is not kept up would give old changes when the plugin watches the queue again.
    for (const p of live) if (!watching.includes(p)) p.copy = p.copyRead = null;
    if (!watching.length) return;
    const sig = QD.signature(folder);
    if (sig === queueSeen && watching.every((p) => p.copyRead?.mark === queueMark)) return;
    queueSeen = null;
    const queue = readQueue(folder);
    if (!queue) return; // half written or locked: nothing is known, so it is read again at the next look
    if (queueMark !== null && queue.mark !== queueMark) newsAt = now();
    queueMark = queue.mark;
    if (queue.whole) queueSeen = sig;
    for (const p of watching) {
      const { events, copy } = QD.diff(p.copyRead, queue, now());
      const mine = events.filter((e) => PE.takes(p.watcher.watch, e.name));
      // Only the last event of a look moves the copy: a kill between two batches gives the look's events again.
      mine.forEach((e, i) => wait(p, e, p.read, i === mine.length - 1 ? copy : p.copyRead, p.copyRead));
      const first = p.copyRead === null;
      p.copyRead = copy;
      // Events from before it stopped watching the queue may still be on their way: their copy stays until they are given.
      if (first && !p.batch?.look && !p.waiting.some((x) => x.look)) {
        p.copy = copy;
        save(p);
      }
    }
  };

  /** Nothing waits: the plugin is where the reader is. */
  const catchUp = (p) => {
    if (p.batch || p.waiting.length || (p.pos === p.read && p.copy === p.copyRead && p.copy === p.savedCopy)) return;
    p.pos = p.read;
    p.copy = p.copyRead;
    p.unsaved = true;
  };

  /**
   * The next batch: from the front, all with the same via, and with queue events of one look only. Their ids start with the
   * copy they were found against, and after a kill they are found against the saved one: with events of a later look in the
   * batch, those would come again under another id. cut: the next look's events wait, so the next batch needs no pause.
   */
  const take = (p) => {
    const via = p.waiting[0].event.via.join(',');
    let look = null;
    let n = 0;
    p.cut = false;
    for (const x of p.waiting) {
      if (n === BATCH_MAX || x.event.via.join(',') !== via) break;
      p.cut = Boolean(look && x.look && x.look !== look);
      if (p.cut) break;
      look ??= x.look;
      n += 1;
    }
    const items = p.waiting.splice(0, n);
    return { items, via, look, skipped: p.skipped, over: p.over };
  };

  /**
   * THE RULE for queue events: while a batch with them is sent, the copy they were found against is the one on disk. Only then
   * does the next reader find them again with the same ids. Looks without an event move the copy in memory only, so it is
   * saved here, before every send. False: it could not be saved, and the batch waits for the next look.
   */
  const copyOnDisk = (p) => {
    const { look } = p.batch;
    if (!look) return true;
    p.copy = look;
    if (p.copy !== p.savedCopy || p.unsaved) save(p);
    return !p.unsaved;
  };

  /**
   * Saves the cursor a plugin on a timer returned, before its answer is used. Returns why the run counts as failed, or null. An
   * answer that cannot be read is a failure of a look only: events that were given are not given again for it.
   */
  const keepCursor = (p, stdout, look) => {
    let answer;
    try {
      answer = require('./clients/jsonAnswer.cjs').parseObject(stdout, { maxBytes: UH.ANSWER_MAX_BYTES });
    } catch {
      return look && /^\s*\{/.test(stdout ?? '') ? 'its answer is not one JSON object of at most 64 KB' : null;
    }
    if (!('cursor' in answer) || hasPower(p.watcher.may, IB.WORD)) return null;
    if (!okCursor(answer.cursor)) {
      const why = 'its cursor must be null, a whole number or a text of at most 512 characters';
      if (!look) tell(p, 'cursor-refused', why);
      return look ? why : null;
    }
    const before = p.place.cursor;
    if (answer.cursor === before) return null;
    p.place.cursor = answer.cursor;
    save(p);
    if (!p.unsaved) return null;
    p.place.cursor = before;
    return 'its cursor could not be saved, so its answer was not used';
  };

  /**
   * The log rows of what a look said. A plugin on a timer: each line the last look did not have, so nothing it says is lost and
   * nothing is said at every look. Of a look that worked only the lines that start with its name, since a warning of Node can stand
   * there too. A plugin that takes messages from a chat makes its own turns (it ends a look well before it says another line), so for
   * that one it is the first failure of a row only.
   */
  const saidRows = (p, result, good) => {
    const { name, may } = p.watcher;
    if (!p.place || hasPower(may, IB.WORD)) return !good && p.polls === 0 ? [UH.logRow(result, now())] : [];
    const own = () => [...new Set((result.tail ?? []).map((l) => l.trim()).filter((l) => l.startsWith(`${name}: `)))];
    const rows = good ? own().map((line) => UH.logRow({ ...result, note: UH.cleanNote(line) }, now())) : UH.logRows(result, name, now());
    const before = p.place.said ?? [];
    p.place.said = rows.map(causeOf);
    if (!rows.length) delete p.place.said;
    return rows.filter((row) => !before.includes(causeOf(row)));
  };

  /** A look is over: the wait to the next one, what the board shows, and log lines when the service is down or is back. */
  const looked = (p, r, good) => {
    const result = { event: 'events', hook: p.watcher.name, exit: r.exit, timedOut: r.timedOut, durationSec: r.durationSec, refused: r.refused, tail: r.tail };
    const back = good && p.polls > 0 && p.poll !== null;
    const rows = [...(back ? [UH.logRow({ ...result, note: 'the service answers again' }, now())] : []), ...saidRows(p, result, good)];
    p.polls = good ? 0 : p.polls + 1;
    for (const row of rows) UH.appendLog(folder, row);
    if (p.poll === null) return;
    p.place.at = now();
    p.place.downAt = good ? null : (p.place.downAt ?? now());
    if (rows.length) save(p);
    else p.unsaved = true; // saved within SAVE_MS
  };

  const done = (p, ran) => {
    p.running = false;
    p.stop = null;
    if (startedAgain(p)) p.gone = true;
    if (stopped || p.gone) return; // ended by the reader, or turned off: neither given nor failed
    const { batch } = p;
    const ended = ran.exit === 0 && !ran.timedOut && !ran.refused;
    const why = ended && p.poll !== null ? keepCursor(p, ran.stdout, !batch.items.length) : null;
    const good = ended && !why;
    const r = why ? { ...ran, refused: why } : ran;
    if (!batch.items.length) {
      p.batch = null;
      looked(p, r, good);
      if (!good) return;
      IB.repliesSent(folder, p.watcher.name, batch.inbox?.replies);
      return act(p, r.stdout, batch.via);
    }
    // A plugin on a timer can take events without asking its service, so only a look says that the service is back.
    if (good && p.poll === null) p.polls = 0;
    if (!good) {
      p.tries += 1;
      if (p.tries < TRIES) {
        p.retryAt = now() + p.tries * BATCH_MS;
        return;
      }
      const row = UH.logRow({ event: 'events', hook: p.watcher.name, exit: r.exit, timedOut: r.timedOut, durationSec: r.durationSec, refused: r.refused, tail: r.tail }, now());
      UH.appendLog(folder, { ...row, skipped: batch.items.length });
      p.skipped += batch.items.length;
      p.fails += 1;
      if (p.fails >= PAUSE_AFTER) {
        const why = { refused: r.refused, timeout: `stopped at its time limit of ${p.watcher.timeoutSec} s`, crashed: `exit ${r.exit}${row.stderr ? `, ${row.stderr}` : ''}` }[row.result];
        p.paused = { at: new Date(now()).toISOString(), reason: UH.cleanNote(`${PAUSE_AFTER} batches in a row failed, the last one: ${why}`) };
        p.waiting = [];
      }
    } else {
      p.fails = 0;
      IB.repliesSent(folder, p.watcher.name, batch.inbox?.replies);
      p.skipped -= batch.skipped;
      p.over -= batch.over;
    }
    const got = p.waiting.length || p.paused ? batch.items.at(-1) : { pos: p.read, copy: p.copyRead };
    p.pos = got.pos;
    p.copy = got.copy ?? p.copy; // null: the event is older than the first copy
    p.batch = null;
    p.tries = 0;
    save(p);
    return good ? act(p, r.stdout, batch.via) : undefined;
  };

  /**
   * Starts the commands a plugin returned and does the pushes it asked for. After the save: a reader that is killed in between
   * sends no batch twice for them. The run counts as going until the pushes are done, so the reader does not end before that;
   * the plugin's next batch does not wait for them.
   */
  const act = (p, stdout, via) => {
    const { name, may } = p.watcher;
    // A plugin may print what it likes, so only what was meant as an answer is named when it cannot be read.
    if (/^\s*\{/.test(stdout ?? '') && UH.parseAnswer(stdout).junk) UH.appendLog(folder, UH.logRow({ event: 'events', hook: name, exit: 0, junk: true, durationSec: 0 }, now()));
    return require('./userHookPowers.js').applyAll('events', [{ entry: { name, plugin: name, may }, stdout }], { root, folder, start, now, env: { ...process.env, [PE.CHAIN_ENV]: via }, ended: () => stopped, direct });
  };

  /** Does this plugin listen to a chat now (lib/pluginInbox.js)? */
  const listens = (p) => hasPower(p.watcher.may, IB.WORD) && IB.listens(folder, p.watcher.name, now());
  const isOld = () => now() - began >= LIFE_MS;
  /** Did a plugin listen, or have a timer, at the last whole look? */
  let heard = false;

  /** The batch with what a plugin that takes messages needs: the codes on its events, and the inbox. */
  const withInbox = (p, body) => {
    p.batch.inbox = null;
    if (!hasPower(p.watcher.may, IB.WORD)) return p.poll === null ? body : { ...body, poll: { cursor: p.place.cursor } };
    const x = IB.forBatch(folder, p.watcher.name, body.events, readQueue(folder)?.queue ?? null);
    p.batch.inbox = x?.inbox ?? null;
    return x ? { ...body, events: x.events, inbox: x.inbox } : body;
  };

  /** Is it time to run the plugin without events? An old reader only ends when no run is going, so it starts no more of these. */
  const lookDue = (p) => {
    if (isOld()) return false;
    if (p.poll === null) return !p.waiting.length && now() - p.sentAt >= Math.min(POLL_MS * 2 ** p.polls, POLL_SLOW_MS) && listens(p);
    const every = p.poll * 1000;
    return now() - p.lookedAt >= (p.polls ? Math.min(every * 2 ** p.polls, POLL_MAX_MS) : every);
  };

  /** Do its waiting events make a batch now? */
  const eventsDue = (p) => p.waiting.length > 0 && (p.cut || p.waiting.length >= BATCH_MAX || now() - p.sentAt >= BATCH_MS);

  const offer = (p) => {
    if (p.running || now() < p.retryAt) return;
    if (!p.batch) {
      // After a look the events go first. A look can last as long as `poll` (long polling), and the next one is then due at once.
      if (lookDue(p) && !(p.lookedLast && eventsDue(p))) p.batch = { items: [], via: '', look: null, skipped: 0, over: 0 };
      else if (eventsDue(p)) p.batch = take(p);
      else return;
    }
    if (!copyOnDisk(p)) return;
    p.running = true;
    const { batch } = p;
    const timed = p.poll !== null && !batch.items.length;
    p[timed ? 'lookedAt' : 'sentAt'] = now();
    p.lookedLast = timed;
    const body = withInbox(p, PE.buildBatch(p.watcher.name, batch.items.map((x) => x.event), batch.skipped + batch.over));
    // Without its inbox the plugin has no cursor, and what it brings could not be used: the look fails without a run.
    const noInbox = timed && !batch.inbox && hasPower(p.watcher.may, IB.WORD);
    const why = `the file with its paired chat user could not be read or saved. If this stays, pair again: ravenseat plugins pair ${p.watcher.name}`;
    const one = Promise.resolve()
      .then(() => (noInbox ? { exit: null, timedOut: false, durationSec: 0, tail: [], refused: why } : send(p.watcher, body, batch.via, (stop) => (p.stop = stop))))
      .catch((e) => ({ exit: null, timedOut: false, durationSec: 0, tail: [], refused: `could not run: ${String(e?.message ?? e).slice(0, 200)}` }))
      .then((r) => done(p, r))
      .finally(() => runs.delete(one));
    runs.add(one);
  };

  return {
    /** One look. Returns why the reader should end, or null. */
    tick() {
      const config = hooks();
      // It says nothing about who is off. A reader that listens looks again: nobody may start another one before the answer comes.
      if (config === null) return runs.size || (heard && !isOld()) ? null : 'the config cannot be read';
      const { watchers } = UH.readWatchers({ hooks: config });
      // One that was turned off during a run stays in `plugins` until the run ends, and gets no more.
      for (const [name, p] of [...plugins]) {
        if (watchers.some((w) => w.name === name)) continue;
        if (!p.gone) dropState(folder, name);
        p.gone = true;
        if (!p.running) plugins.delete(name);
      }
      for (const w of watchers) {
        const p = plugins.get(w.name);
        if (p && !p.gone && startedAgain(p)) p.gone = true;
        if (!p || (p.gone && !p.running)) plugins.set(w.name, load(w));
        else if (!p.gone) p.watcher = w;
      }
      const live = [...plugins.values()].filter((p) => !p.paused && !p.gone && !PA.pauseOf(folder, p.watcher.name));
      if (!live.length) return runs.size ? null : 'no plugin watches';
      for (const p of live) readPoll(p);
      const sig = TLA.signature(log);
      const news = sig !== seen;
      if (news && seen !== null) newsAt = now();
      for (const p of live) if (news || p.fresh) collect(p);
      seen = sig;
      collectQueue(live);
      for (const p of live) catchUp(p);
      for (const p of live) offer(p);
      for (const p of live) if (p.unsaved && !p.batch && now() - p.savedAt >= SAVE_MS) save(p);
      const busy = runs.size > 0 || live.some((p) => p.batch || p.waiting.length);
      heard = live.some((p) => p.poll !== null || listens(p));
      if (!busy && now() - newsAt >= QUIET_MS && !heard) return 'quiet';
      if (!runs.size && isOld()) return 'old';
      return null;
    },
    /** Did a plugin listen to a chat, or have a timer, at the last look? */
    heard: () => heard,
    /** Saves the positions that moved since the last save (before the reader ends). */
    close() {
      for (const p of plugins.values()) if (p.unsaved && !p.batch && !p.gone) save(p);
    },
    /** Ends the runs that are going, each with what it started, and waits for that. Their batches are sent again later. */
    stop() {
      stopped = true;
      for (const p of plugins.values()) p.stop?.();
      return Promise.all([...runs]);
    },
    /** Waits for the runs that are going (tests). */
    settle: () => Promise.all([...runs]),
  };
}

/** The hooks object of a config file, or null when it cannot be read (a save in progress, a broken file: the reader then ends). */
function hooksIn(configFile) {
  try {
    return parseJson(fs.readFileSync(configFile, 'utf8'))?.hooks ?? {};
  } catch {
    return null; // error-ignored: the next queue command starts the reader again
  }
}

/**
 * This file in the version the next reader runs: the installed one when this code is an older version of it, since an update
 * may be in another folder and no queue command starts a reader while one runs. Else, and when that cannot be told, this one.
 */
function nextFile({ root, env = process.env, codeRoot = path.resolve(__dirname, '..', '..', '..') }) {
  const at = (dir) => path.join(dir, 'scripts', 'orchestrator', 'lib', path.basename(__filename));
  try {
    const PI = require('./pluginInstall.js');
    const facts = PI.readFacts({ env, projectDir: root, codeRoot });
    const to = facts.running.installed?.installPath;
    if (to && PI.versionDrift(facts).some((d) => d.kind === 'restart') && fs.existsSync(at(to))) return at(to);
  } catch {
    // error-ignored: this version goes on
  }
  return at(codeRoot);
}

/**
 * The reader process: `node pluginPump.js run <json>`. Resolves with why it ended. Tests pass runOne, lookMs, now and spawn (of
 * the reader after this one).
 */
function readerMain({ root, folder, log, configFile }, { runOne = null, lookMs = LOOK_MS, now = Date.now, spawn = null } = {}) {
  const QL = require('./queueLock.js');
  const lock = path.join(folder, LOCK_NAME);
  fs.mkdirSync(folder, { recursive: true });
  const got = QL.acquire(lock, { waitMs: 0, meta: { command: 'plugin events' } });
  if (!got.ok) return Promise.resolve('another reader runs');
  let hooks = null;
  const pump = makePump({ root, folder, log, hooks: () => (hooks = hooksIn(configFile)), runOne, now });
  return new Promise((resolve) => {
    const look = () => {
      let why;
      try {
        why = QL.isHeld(lock, got.me) ? pump.tick() : 'lost the lock';
      } catch (e) {
        why = `stopped: ${String(e?.message ?? e)}`;
        UH.appendLog(folder, { time: new Date().toISOString(), event: 'events', hook: 'reader', result: 'crashed', stderr: UH.cleanNote(why) });
      }
      if (why === null) {
        setTimeout(look, lookMs);
        return;
      }
      // No run is going at an ordinary end. On an error they are ended before the lock is given back; on a lost lock as soon
      // as it is seen (see WHEN IT ENDS).
      pump.stop().then(() => {
        if (why !== 'lost the lock') pump.close();
        QL.release(lock, got.me);
        if (why === 'old' && pump.heard()) ensureReader({ root, folder, log, configFile, hooks, file: nextFile({ root }), spawn });
        resolve(why);
      });
    };
    look();
  });
}

/** Does a live reader hold the project's lock? */
function readerRuns(folder) {
  const QL = require('./queueLock.js');
  const owner = QL.holderToken(QL.readState(path.join(folder, LOCK_NAME)))?.owner;
  return Boolean(owner && QL.tokenAlive(owner.pid, owner));
}

/**
 * Starts the project's reader when a plugin watches and none runs. Never waits and never throws.
 * @param {{ root: string, folder: string, log: string|null, configFile: string, hooks: object, env?: object, spawn?: Function, file?: string }} o
 *   file: the reader's code (nextFile), this file when it is not given
 * @returns {'none'|'hook'|'running'|'started'|'failed'} none: no plugin that watches (or only paused ones)
 */
function ensureReader({ root, folder, log, configFile, hooks, env = process.env, spawn = null, file = __filename }) {
  try {
    forgetOff({ folder, hooks, configFile });
    if (!log || !hooks || !Object.keys(hooks).some(PE.isWatch)) return 'none';
    if (env.QUEUE_HOOK) return 'hook';
    if (!UH.readWatchers({ hooks }).watchers.some((w) => !pausedBy(folder, w.name))) return 'none';
    if (readerRuns(folder)) return 'running';
    const start = spawn ?? require('node:child_process').spawn;
    const child = start(
      process.execPath,
      [file, 'run', JSON.stringify({ root, folder, log, configFile })],
      require('./hideWindows.cjs').hiddenStart({ cwd: root, detached: true, stdio: 'ignore', env: readerEnv(env) }),
    );
    child?.on?.('error', () => {
      /* error-ignored: the next queue command tries again */
    });
    child?.unref?.();
    return 'started';
  } catch {
    return 'failed'; // error-ignored: a plugin's reader never stops a queue command
  }
}

if (require.main === module && process.argv[2] === 'run' && process.argv[3])
  readerMain(JSON.parse(process.argv[3])).then(
    () => process.exit(0),
    () => process.exit(1),
  );

module.exports = {
  STATE_DIR,
  LOCK_NAME,
  LOOK_MS,
  QUIET_MS,
  LIFE_MS,
  BATCH_MAX,
  BATCH_MS,
  POLL_MS,
  POLL_SLOW_MS,
  POLL_MAX_MS,
  WAIT_MAX,
  TRIES,
  PAUSE_AFTER,
  endOf,
  readRows,
  readState,
  lookState,
  pausedBy,
  startFromNow,
  dropState,
  placesOf,
  runProgram,
  runBatch,
  readerEnv,
  makePump,
  readerMain,
  readerRuns,
  nextFile,
  ensureReader,
};

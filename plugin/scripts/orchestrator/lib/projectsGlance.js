// =============================================================
// lib/projectsGlance.js: a glance at your other projects (PROJECTS-GLANCE-1): how many owner questions wait in each, and
// since when. Every project keeps its own queue and its own board; this only shows where you are needed.
//
// Each project writes ONE small file of its own, <machine folder>/projects/<hash of the project folder>.json (the machine
// folder is lib/sleepGap.js machineDir). A project never writes, changes or deletes another project's file, so there is no
// lock across projects and no call to another board. The file holds counts, times, the project's name and folder and the
// port of a running board: never a task title, a question text or the board key (summaryOf builds it field by field).
//
// A file that cannot be read or is not whole is left out and the rest are shown. Everything in a file is data from
// another process: each field is checked, and names and folders lose their control characters before they are printed.
//
// Setting: projectsGlance.enabled (default on). Off: nothing is written, this project's own file is removed, no list.
//
// Used by: cli/pulse/act.mjs (writes at the pulse), queue-board/data/state.mjs (the board's list), cli/projects.mjs
// (`projects --others`), queue-board.mjs (notes the port). Tested in lib/__tests__/projectsGlance.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

const { holderAlive } = require('./pidIdentity.js');
const { parseJson } = require('./stateFile.js');
const { writeText } = require('./store/fileBackend.js');

const HOUR = 3_600_000;
/** An unchanged summary is written again after this long, so "last seen" stays true. */
const REWRITE_MS = 10 * 60_000;
/** Older than this: shown as not active. */
const ACTIVE_MS = 24 * HOUR;
/** Older than this: left out of the list (the file stays; only its own project may remove it). */
const SHOW_MS = 30 * 24 * HOUR;
/** A summary is a few hundred bytes; a bigger file is not one. */
const MAX_BYTES = 8 * 1024;
const FOLDER_NAME = 'projects';
/** In the project's own data folder: the port and pid of the board that runs, written by the board when it starts. */
const PORT_FILE = 'board-port.json';

/** The setting. Only a clear false turns it off. */
const isOn = (config) => config?.projectsGlance?.enabled !== false;

const isCount = (n) => Number.isInteger(n) && n >= 0;
const isPort = (n) => Number.isInteger(n) && n > 0 && n < 65_536;
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, max) : '');
/** A time as ISO text, or null when it is no time. */
function isoOf(v) {
  const ms = typeof v === 'number' ? v : Date.parse(v ?? '');
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}

/** The file of the project in `folder` (Windows paths compare without case). */
function fileFor(dir, folder) {
  const full = path.resolve(folder);
  const key = process.platform === 'win32' ? full.toLowerCase() : full;
  return path.join(dir, FOLDER_NAME, `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`);
}

/** What one project says of itself. Only these fields: no titles, no question texts, no key. */
function summaryOf(queue, { config = {}, folder, port = null }) {
  const open = require('./statisticsSections.js').openQuestions(queue);
  const times = open.map((q) => q.since).filter(Number.isFinite);
  const own = clean(config?.projectName, 80);
  return {
    name: own && own !== 'theProject' ? own : path.basename(path.resolve(folder)),
    folder: path.resolve(folder),
    waiting: open.length,
    since: times.length ? isoOf(Math.min(...times)) : null,
    running: (queue?.tasks ?? []).filter((o) => o?.status === 'running').length,
    stopped: require('./queueLogic.js').drainOf(queue) != null,
    port: isPort(port) ? port : null,
  };
}

/** A file's text as a summary, or null when it is not a whole one. */
function parseSummary(text) {
  let d;
  try {
    d = parseJson(text);
  } catch {
    return null; // half-written or broken: left out
  }
  const name = clean(d?.name, 80);
  const folder = clean(d?.folder, 400);
  const written = isoOf(d?.written);
  if (!name || !path.isAbsolute(folder) || !written || !isCount(d.waiting) || !isCount(d.running)) return null;
  return {
    name, folder, written, waiting: d.waiting, running: d.running,
    since: d.waiting ? isoOf(d.since) : null,
    stopped: d.stopped === true,
    port: isPort(d.port) ? d.port : null,
  };
}

function readSummary(file, fs) {
  try {
    if (fs.statSync(file).size > MAX_BYTES) return null;
    return parseSummary(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // error-ignored: gone or not readable, so it is left out
  }
}

/**
 * Is <machine folder>/projects this user's own? On POSIX the machine folder has a fixed name under the shared temp folder, so
 * another user can have made it, or a link, first: both folders pass gateQueue.js runDirSafe, or nothing is read or written.
 * make: they are made first, for this user only. Windows, where the temp folder is the user's own: always true.
 */
function ownFolder(dir, { fs, uid, make = false }) {
  if (uid == null) return true;
  const { runDirSafe } = require('./gateQueue.js');
  const inner = path.join(dir, FOLDER_NAME);
  if (make) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (runDirSafe(dir, { fs, uid })) return false;
  if (make) fs.mkdirSync(inner, { recursive: true, mode: 0o700 });
  return !runDirSafe(inner, { fs, uid });
}
const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

/**
 * Writes this project's own summary when something in it changed or it is REWRITE_MS old. Never throws and says nothing:
 * the pulse goes on when the machine folder cannot be written.
 * @param {{ dir: string|null, folder: string, queue: object, config?: object, port?: number|null, now?: number, fsImpl?: object, uid?: number|null }} o
 * @returns {'off'|'same'|'written'|'failed'}
 */
function writeOwn({ dir, folder, queue, config = {}, port = null, now = Date.now(), fsImpl = nodeFs, uid = myUid() }) {
  if (!dir) return 'off';
  try {
    const file = fileFor(dir, folder);
    if (!isOn(config)) {
      if (ownFolder(dir, { fs: fsImpl, uid })) fsImpl.rmSync(file, { force: true });
      return 'off';
    }
    if (!ownFolder(dir, { fs: fsImpl, uid, make: true })) return 'failed';
    const next = summaryOf(queue, { config, folder, port });
    const last = readSummary(file, fsImpl);
    if (last) {
      const { written, ...before } = last;
      const age = now - Date.parse(written);
      const same = Object.keys(next).every((k) => next[k] === before[k]);
      if (same && Number.isFinite(age) && age >= 0 && age < REWRITE_MS) return 'same';
    }
    writeText(file, `${JSON.stringify({ ...next, written: new Date(now).toISOString() })}\n`, { fs: fsImpl, mode: 0o600 });
    return 'written';
  } catch {
    return 'failed'; // error-ignored: a glance never stops the pulse, and the next pulse tries again
  }
}

const driveOf = (p) => /^[a-z]:/i.exec(p)?.[0].toLowerCase() ?? null;

/**
 * Is the project folder there? One that does not answer would hold up the board, so a network path is not looked at, and on
 * Windows neither is a drive (it can be a mapped network drive) other than the ones in `near`, which are read anyway. Not
 * looked at: taken to be there, and after ACTIVE_MS without a word it is not active.
 */
function folderThere(folder, fs, near) {
  if (/^[\\/]{2}/.test(folder)) return true;
  const drive = driveOf(folder);
  return (drive !== null && !near.includes(drive)) || fs.existsSync(folder);
}

/** The longest waiting first, then those with no known time, then those where nothing waits, by name. */
function byOldest(a, b) {
  const rank = (r) => (!r.waiting ? 2 : r.since ? 0 : 1);
  return rank(a) - rank(b) || String(a.since ?? '').localeCompare(String(b.since ?? '')) || a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder);
}

/**
 * The other projects on this machine, read only. [] when the setting is off, there is no machine folder or no other file.
 * @param {{ dir: string|null, folder: string, config?: object, now?: number, fsImpl?: object, uid?: number|null }} o  folder: this project's
 * @returns {{ name: string, folder: string, waiting: number, since: string|null, running: number, stopped: boolean,
 *   port: number|null, written: string, active: boolean, gone: boolean, command: string }[]}
 */
function readOthers({ dir, folder, config = {}, now = Date.now(), fsImpl = nodeFs, uid = myUid() }) {
  if (!dir || !isOn(config)) return [];
  const near = [dir, folder].map((p) => driveOf(path.resolve(p)));
  let names;
  try {
    if (!ownFolder(dir, { fs: fsImpl, uid })) return [];
    names = fsImpl.readdirSync(path.join(dir, FOLDER_NAME)).filter((n) => n.endsWith('.json'));
  } catch {
    return []; // error-ignored: no project has written yet
  }
  const own = path.basename(fileFor(dir, folder));
  const rows = [];
  for (const n of names) {
    if (n === own) continue;
    const s = readSummary(path.join(dir, FOLDER_NAME, n), fsImpl);
    const age = s ? now - Date.parse(s.written) : NaN;
    if (!Number.isFinite(age) || age > SHOW_MS) continue;
    const gone = !folderThere(s.folder, fsImpl, near);
    const active = !gone && age <= ACTIVE_MS;
    // The port only helps while a board answers on it, so it is left out for a project that is not active.
    rows.push({ ...s, gone, active, command: `ravenseat board open${active && s.port ? ` --port ${s.port}` : ''}` });
  }
  return rows.sort(byOldest);
}

function agoText(iso, now) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '?';
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ${min % 60} min` : `${Math.floor(h / 24)} d`;
}

/** The lines of `ravenseat projects --others`. */
function othersLines(rows, { config = {}, now = Date.now() } = {}) {
  if (!isOn(config)) return ['The list of other projects is off (projectsGlance.enabled is false in queue.config.json).'];
  if (!rows.length) return ['No other project on this machine has written a summary yet. A project writes one when its pulse runs.'];
  return rows.flatMap((r) => [
    [
      r.name,
      r.waiting ? `${r.waiting} waiting${r.since ? ` for ${agoText(r.since, now)}` : ''}` : 'nothing waiting',
      `${r.running} running`,
      r.stopped ? 'stopped' : null,
      `last seen ${agoText(r.written, now)} ago`,
      r.gone ? 'not active (the folder is gone)' : r.active ? null : 'not active',
    ].filter(Boolean).join(' · '),
    `  ${r.folder} · ${r.command}`,
  ]);
}

/** The board notes its port in its own project's data folder. Never throws: the board runs without the note. */
function notePort(dataFolder, port, { pid = process.pid, fsImpl = nodeFs } = {}) {
  try {
    writeText(path.join(dataFolder, PORT_FILE), `${JSON.stringify({ port, pid, started: new Date().toISOString() })}\n`, { fs: fsImpl, mkdir: false });
  } catch {
    // error-ignored: the summary then has no port
  }
}

/** The port of this project's running board, or null when none runs (the process that noted it has ended). */
function portNow(dataFolder, { alive = holderAlive, fsImpl = nodeFs } = {}) {
  try {
    const d = parseJson(fsImpl.readFileSync(path.join(dataFolder, PORT_FILE), 'utf8'));
    return isPort(d?.port) && alive(d) ? d.port : null;
  } catch {
    return null; // error-ignored: no board has started here
  }
}

module.exports = { REWRITE_MS, ACTIVE_MS, SHOW_MS, PORT_FILE, isOn, fileFor, summaryOf, parseSummary, writeOwn, readOthers, othersLines, notePort, portNow };

// =============================================================
// stateFile.js: the safe write of queue.json (cli/context.mjs write) and the recovery hint when it does not parse.
//
// WHY: queue.json is the queue. It is written as a temporary file and renamed over the old one (atomic on one disk),
// but two things could still lose it:
//   - Windows: a rename over a file another process has open (the board reading it, an antivirus or indexer scan)
//     fails with EPERM, EBUSY or EACCES for a moment. One failed rename used to fail the whole command after the
//     change was made in memory. renameWithRetry tries a few more times with a short backoff.
//   - A bad write or a hand edit that breaks the JSON: there was no copy of the state before it. keepPrevious copies
//     the current file to queue.json.prev before each write, but only when it parses (the previous GOOD state), so a
//     broken file never overwrites the last good copy.
// recoveryHint is the text read() and `ravenseat doctor` show when queue.json does not parse and queue.json.prev does. The
// queue never restores the copy by itself: the owner looks first (the copy is one write older).
//
// Used by: cli/context.mjs (write, read), cli/doctor.mjs (checkState). Tested in: lib/__tests__/queueStateSafety.test.ts.
// =============================================================

const nodeFs = require('node:fs');

/** The codes a rename on Windows gives while another process holds the target open for a moment. */
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** A blocking sleep (the CLI is synchronous; the waits are tens of milliseconds). */
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * fs.renameSync with retries on EPERM, EBUSY and EACCES: `tries` attempts in all, waiting 25, 50, 100 ... ms between
 * them. Any other error, or the last failed attempt, is thrown as it is. The default 8 tries wait about 3.2 s in all
 * (U2, audit P0-5.5): with 6 (0.8 s) an indexer or antivirus scan that held the file a little longer failed the write.
 * @param {string} from
 * @param {string} to
 * @param {{ fs?: { renameSync: Function }, tries?: number, baseMs?: number, sleep?: (ms: number) => void }} [o]
 */
function renameWithRetry(from, to, o = {}) {
  const f = o.fs ?? nodeFs;
  const tries = Math.max(1, o.tries ?? 8);
  const baseMs = o.baseMs ?? 25;
  const sleep = o.sleep ?? sleepMs;
  for (let i = 1; ; i++) {
    try {
      f.renameSync(from, to);
      return i;
    } catch (e) {
      if (i >= tries || !RETRY_CODES.has(e?.code)) throw e;
      sleep(baseMs * 2 ** (i - 1));
    }
  }
}

/** The path of the previous-state copy. */
const prevPath = (file) => `${file}.prev`;

/**
 * JSON.parse of a state file's text without a leading byte order mark (an editor such as Notepad or PowerShell's
 * Out-File may save one; JSON.parse fails on it, so a hand-saved file looked broken).
 * Throws on broken JSON (callers fall back to the .prev copy). The local parseJson helpers in checksScan.js, kickstart.js
 * and workspaces.js are a deliberate other variant: they return null and keep no BOM rule (their files are written by
 * ravenseat itself). Tested in lib/__tests__/reviewRestGeneralRV2.test.ts.
 */
function parseJson(text) {
  const s = String(text);
  return JSON.parse(s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
}

/** Does the file exist and hold valid JSON? */
function parses(file, f = nodeFs) {
  try {
    parseJson(f.readFileSync(file, 'utf8'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies `file` to `<file>.prev` (through a temporary file and a rename) when it exists and parses. Never throws: a
 * failed copy must not stop the write it protects. Since LAGRING-1a this is lib/store/fileBackend.js keepPrevious (a
 * unique tmp name, removed on a failure, and no parse when this process already knows the bytes are good).
 * @param {string} file
 * @param {{ fs?: typeof nodeFs }} [o]
 * @returns {boolean} whether a copy was made
 */
function keepPrevious(file, o = {}) {
  return require('./store/fileBackend.js').keepPrevious(file, o);
}

/**
 * Writes `text` to `file` safely: the previous good state to <file>.prev, then a temporary file renamed over it
 * (with retries). Through lib/store/fileBackend.js writeText: a unique tmp name, removed on ANY failure (the write's as
 * well as the rename's), so a full disk leaves no half file behind.
 * @param {string} file
 * @param {string} text
 * @param {{ fs?: typeof nodeFs, snapshots?: object[] }} [o]
 */
function writeState(file, text, o = {}) {
  const f = o.fs ?? nodeFs;
  require('./store/fileBackend.js').writeText(file, text, {
    fs: f,
    backup: 'prev',
    json: true,
    mkdir: false,
    // The rolling copies at a few ages (lib/stateSnapshots.js), of the state BEFORE this write; o.snapshots = the tiers.
    before: o.snapshots?.length ? (ff) => require('./stateSnapshots.js').roll(file, o.snapshots, { fs: ff }) : undefined,
  });
}

/**
 * The hint when `file` does not parse: names <file>.prev when that one parses (with what it holds and its time), else
 * null. Shown by read() and `ravenseat doctor`. `describe(json)` says what the copy holds ("3 plan(s)"); the default
 * counts queue tasks.
 * @param {string} file
 * @param {{ fs?: typeof nodeFs, describe?: (json: any) => string }} [o]
 * @returns {string|null}
 */
function recoveryHint(file, o = {}) {
  const f = o.fs ?? nodeFs;
  const prev = prevPath(file);
  let q;
  try {
    q = parseJson(f.readFileSync(prev, 'utf8'));
  } catch {
    return null;
  }
  const n = typeof o.describe === 'function' ? o.describe(q) : Array.isArray(q?.tasks) ? `${q.tasks.length} task(s)` : 'no tasks list';
  const when = typeof q?.changed === 'string' ? `, changed ${q.changed}` : '';
  return (
    `${prev} holds the previous good state (${n}${when}; one write older). Look at it, then copy it over the ` +
    `broken file: cp "${prev}" "${file}" (PowerShell: Copy-Item "${prev}" "${file}").`
  );
}

/**
 * The board's read path: a queue file that does not exist (no `ravenseat init` yet) is an empty queue, so the board
 * shows an empty state with the demo offer. A file that exists but does not parse, or cannot be read for any other
 * reason, still throws: a real fault must never look like an empty board. The CLI keeps its own rule (context.mjs read).
 * @param {string} file
 * @param {typeof nodeFs} [f]
 * @returns {any}
 */
function readQueueOrEmpty(file, f = nodeFs) {
  let text;
  try {
    text = f.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { tasks: [] };
    throw e;
  }
  return parseJson(text);
}

/**
 * The file's mtime for a cache key, 0 when it does not exist (other errors throw, as with readQueueOrEmpty).
 * @param {string} file
 * @param {typeof nodeFs} [f]
 */
function mtimeOrZero(file, f = nodeFs) {
  try {
    return f.statSync(file).mtimeMs;
  } catch (e) {
    if (e?.code === 'ENOENT') return 0;
    throw e;
  }
}

module.exports = {
  sleepMs,
  RETRY_CODES,
  renameWithRetry,
  prevPath,
  parseJson,
  parses,
  keepPrevious,
  writeState,
  recoveryHint,
  readQueueOrEmpty,
  mtimeOrZero,
};

// =============================================================
// approval/spend.js: one pass per owner message (PERM-12B r2): owner-said-spent/, owner-said-auto.jsonl, the held
// and settled spends, the chat asks it closes, and the owner record places the session may not write.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const PK = require('../pathKey.js');
const SC = require('../shellCommands.js');
const { TAIL, OWNER_WORDS, callAt } = require('./calls.js');
const { hashOf, OWNER_SAID_ENV, ownerLineKey, ownerSaidText, ownerSaidSplit } = require('./ownerSaid.js');
const { callIds } = require('./ownerLine.js');
const { callKey, decideListAt } = require('./ownerCall.js');
const { ownerAnswerOfTranscript, ownerReadOfTranscript } = require('./transcript.js');
const { ownerLineNote, callShown, lineExcerpt } = require('./lineNotes.js');

/**
 * LOCK-GUARD-1 (item 3): an owner call that passed with the owner's line taken by the guard (no --owner-said): a note
 * that names the line, and the record (ownerRecord, the push guard's data folder log). Never throws.
 */
function autoSaidRecord(ownerRecord, call, line) {
  const excerpt = lineExcerpt(line.text);
  ownerLineNote(`OWNER LINE (note): ${callShown(call)} had no --owner-said; it runs on the owner's line "${excerpt}", recorded with the call.`);
  try {
    if (typeof ownerRecord === 'function')
      ownerRecord({ at: new Date().toISOString(), command: String(call.name ?? ''), ids: callIds(call).ids, key: line.key, said: savedSaid(line.text) });
  } catch {
    // error-ignored: the note stands without its record
  }
}

/**
 * LOCK-GUARD-1 r4 (security M3): an owner call whose --owner-said is none of the owner's chat lines ran on the model's
 * word: its record in owner-said-auto.jsonl says so (owner_said_unverified), and ownerSaidEntry marks the change log
 * entry the CLI writes for it the same way. Never throws.
 */
function unverifiedSaidRecord(ownerRecord, call) {
  try {
    // The stored form the CLI gets in RAVENSEAT_OWNER_SAID (ownerSaidSplit: the line, with its reading), so they compare.
    const { said } = ownerSaidSplit((call.args ?? []).map(String));
    if (typeof ownerRecord === 'function' && said != null)
      ownerRecord({ at: new Date().toISOString(), command: String(call.name ?? ''), ids: callIds(call).ids, said: savedSaid(said), owner_said_unverified: true });
  } catch {
    // error-ignored: the note stands without its record
  }
}

/** r4 (M3): how long an unverified record marks the change log entry of the call it was written for. */
const UNVERIFIED_KEEP_MS = 10 * 60 * 1000;

/** r4 (M3): true when owner-said-auto.jsonl in `folder` has a recent unverified record for this line. Never throws. */
function saidUnverified(folder, said, now = Date.now()) {
  try {
    if (typeof folder !== 'string' || !folder) return false;
    const fs = require('node:fs');
    const file = require('node:path').join(folder, AUTO_SAID_FILE);
    if (!fs.existsSync(file) || fs.statSync(file).size > 1024 * 1024) return false;
    const key = savedSaid(said);
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .slice(-200)
      .some((row) => {
        let e = null;
        try {
          e = JSON.parse(row);
        } catch {
          return false; // error-ignored: a broken row (or an empty one) is no record
        }
        const at = Date.parse(e?.at);
        return e?.owner_said_unverified === true && e.said === key && Number.isFinite(at) && Math.abs(now - at) <= UNVERIFIED_KEEP_MS;
      });
  } catch {
    return false; // error-ignored: the entry keeps its line without the mark
  }
}

/**
 * The owner line as kept in owner-said-auto.jsonl: redacted first (lib/askBundle.js redact; the transcript text may
 * hold a secret the owner pasted, and a cut could split it so the redaction misses it), then cut. A failed redaction
 * keeps no text (lib/sinkRegister.js row).
 */
function savedSaid(text) {
  try {
    return ownerSaidText(require('../askBundle.js').redact(ownerLineKey(text)).text);
  } catch {
    return '[line not shown]'; // error-ignored: no raw text when the redaction fails
  }
}

/** The file in the data folder that keeps the owner lines the guard took for calls with no --owner-said. */
const AUTO_SAID_FILE = 'owner-said-auto.jsonl';

/** Appends one auto-said record to the data folder's log. Never throws; false when it could not be written. */
function appendAutoSaid(folder, entry) {
  if (typeof folder !== 'string' || !folder) return false;
  try {
    const fs = require('node:fs');
    fs.mkdirSync(folder, { recursive: true });
    fs.appendFileSync(require('node:path').join(folder, AUTO_SAID_FILE), `${JSON.stringify(entry)}\n`);
    return true;
  } catch {
    return false; // error-ignored: the call still ran on the owner's line; only the record is missing
  }
}

// ---- PERM-12B r2: one pass per owner message, and the records the session may not write ----------------------------

/** The folder in the data folder that holds one empty file per owner message a pass has used (spendOwnerLine). */
const SPENT_DIR = 'owner-said-spent';
/** Claude Code's auto-memory, inside the transcript folder: the session writes it by design, and no guard reads it. */
const MEMORY_DIR = 'memory';

/**
 * r2: records that owner message `key` gave its one pass: an exclusive create of an empty file in
 * `<data folder>/owner-said-spent/`. True only for the call that made it; false otherwise. Never throws.
 */
function spendOwnerLine(folder, key) {
  return spendOwnerLineWhy(folder, key) === true;
}

/**
 * OWNER-SPENT-DENY-1: spendOwnerLine with the reason it gave no pass: true (spent now), SPENT_ALREADY (the record
 * exists: an earlier call, or the EEXIST loser of two parallel calls), or a short plain reason the record could not be
 * written. Never throws.
 */
function spendOwnerLineWhy(folder, key, opts = {}) {
  if (typeof key !== 'string' || !key) return typeof folder !== 'string' || !folder ? 'no data folder is known' : 'the owner line has no key';
  return spendOwnerLinesWhy(folder, [key], opts);
}

/**
 * FIX-APPROVAL-LOCKOUT-1 (M11): spends every key in `keys` as one step, all or none: under one lock, each key is
 * checked first (lineState), and only when every key is unspent are their records written. Answers true (all spent
 * now), SPENT_ALREADY or the reason of the first key that gives no pass; then no key is written, so a call refused on
 * one of its keys burns none. A write that fails halfway takes back the records this call made. Never throws.
 * `openMarker(file)` makes one marker by exclusive create (the default); a unit test passes one that fails, since the
 * unit pool allows no spy.
 */
function spendOwnerLinesWhy(
  folder,
  keys,
  { atOf = null, witness = undefined, now = Date.now(), lockWaitMs = LEDGER_LOCK_WAIT_MS, openMarker = null, receipt = null } = {},
) {
  if (typeof folder !== 'string' || !folder) return 'no data folder is known';
  const list = Array.isArray(keys) ? [...new Set(keys)] : [];
  if (!list.length || list.some((k) => typeof k !== 'string' || !k)) return 'the owner line has no key';
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = path.join(folder, SPENT_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const wfile = witness === undefined ? spentWitnessFile(folder) : witness;
    return withLedgerLock(
      dir,
      () => {
        // OWNER-RECORD-PROTECT-1: a lost, cut or changed store reads as "every line said before the loss is spent".
        const st = spentStore(folder, wfile, now, true);
        adoptMarkers(folder, wfile, st, now);
        for (const key of list) {
          const state = lineState(st, dir, key, () => (typeof atOf === 'function' ? atOf(key) : NaN));
          if (state !== true) return state;
        }
        const made = [];
        try {
          for (const key of list) {
            const k = hashOf(key).slice(0, 40);
            const file = path.join(dir, k);
            if (typeof openMarker === 'function') openMarker(file);
            else fs.closeSync(fs.openSync(file, 'wx'));
            made.push({ file, folder, wfile, k, lockWaitMs });
          }
        } catch (e) {
          for (const m of made) {
            try {
              fs.unlinkSync(m.file);
            } catch {
              // error-ignored: a marker left behind keeps its line spent (fail closed)
            }
          }
          throw e;
        }
        // DECIDE-ZERO-REFUND-2: the call's one-use receipt (the keys it spent), so the CLI can give them back.
        const rfile = writeReceipt(folder, receipt, made, now);
        for (const m of made) {
          SPENT_NOW.push(rfile ? { ...m, receipt: rfile } : m);
          ledgerAppend(folder, wfile, st, { k: m.k, at: now }, now);
        }
        return true;
      },
      lockWaitMs,
    );
  } catch (e) {
    // error-ignored: no pass either way; ownerCall.js ownerLineSpentDeny words the deny by the reason.
    return e?.code === 'EEXIST' ? SPENT_ALREADY : `the spend record could not be written (${String(e?.code ?? 'error')})`;
  }
}

// ---- OWNER-RECORD-PROTECT-1: the spent store's log and its witness, so a loss is seen, never read as "fresh" ---------
//
// Shell parsing can never see every way a line deletes a file (shellWrites.js is defence in depth). So the store itself
// shows a loss: owner-said-spent/ledger is an append-only log with a running hash (one row per spend, refund or
// loss), and a witness in a second place (the main checkout's .git folder, never a TMP/TEMP path) keeps the row count,
// the hash at that count and the time of the last spend. A log that is missing, cut, changed or unreadable while the
// witness exists (or a log without its witness) is a loss: every owner line said at or before the witness's last spend
// time counts as spent (no line said later can have been spent), and a line said after it passes at once. The loss is
// one reset row in the log and one line in owner-said-auto.jsonl: no stop, no prompt, no repair step.
// Limits: no secret, so a rewrite of both the log and the witness, or the removal of both, is not seen.

/** OWNER-RECORD-PROTECT-1: the spent store's append-only log, inside owner-said-spent/ (guarded like the markers). */
const LEDGER_FILE = 'ledger'; // JSON lines; no extension, it is no file at the top of the data folder
/** OWNER-RECORD-PROTECT-1: the short lock file that keeps the log's running hash in order across parallel hooks. */
const LEDGER_LOCK = 'ledger.lock';
const GENESIS = 'genesis';
const sha = (s) => require('node:crypto').createHash('sha256').update(String(s)).digest('hex');

/**
 * OWNER-RECORD-PROTECT-1: the witness file for a data folder: in the .git folder above it (the main checkout's), else
 * beside the data folder. Fixed from the folder's own path, never from TMP/TEMP.
 */
function spentWitnessFile(folder) {
  const path = require('node:path');
  const fs = require('node:fs');
  const abs = path.resolve(folder);
  const tag = sha(abs.toLowerCase()).slice(0, 12);
  let d = abs;
  for (let i = 0; i < 16; i++) {
    try {
      if (fs.statSync(path.join(d, '.git')).isDirectory()) return path.join(d, '.git', `ravenseat-owner-said-spent-${tag}.witness`);
    } catch {
      // error-ignored: no .git here, look one folder up
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return path.join(path.dirname(abs), `.${path.basename(abs)}.owner-said-spent.witness`);
}

/**
 * FIX-APPROVAL-LOCKOUT-1 (M10): how long a writer waits for the log's lock (ms). The holder may sit in a Windows
 * renameWithRetry (stateFile.js, up to about 3.2 s), so the wait is longer than that.
 */
const LEDGER_LOCK_WAIT_MS = 3500;
/** M10: the exclusive-create errors that mean "busy now" (Windows answers EPERM/EACCES for a lock file being deleted). */
const LOCK_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Runs fn under the log's lock: waits up to `waitMs` (LEDGER_LOCK_WAIT_MS) and takes over a stale lock (over 10 s).
 * FIX-APPROVAL-LOCKOUT-1 (M10): fails closed: a lock that stays busy, or cannot be made, throws (code ELOCKED) and fn
 * never runs, so no spend, refund or reset row is ever written without the lock.
 */
function withLedgerLock(dir, fn, waitMs = LEDGER_LOCK_WAIT_MS) {
  const fs = require('node:fs');
  const lock = require('node:path').join(dir, LEDGER_LOCK);
  const until = Date.now() + Math.max(0, Number(waitMs) || 0);
  let fd = null;
  let why = 'error';
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (e) {
      why = String(e?.code ?? 'error');
      if (!LOCK_BUSY.has(e?.code)) break;
      let tookOver = false;
      try {
        if (e.code === 'EEXIST' && Date.now() - fs.statSync(lock).mtimeMs > 10000) {
          fs.unlinkSync(lock);
          tookOver = true;
        }
      } catch {
        // error-ignored: the lock went away meanwhile; try again
      }
      if (Date.now() >= until) break;
      if (!tookOver) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  if (fd == null) {
    const err = new Error(`the spend log's lock was not taken (${why})`);
    err.code = 'ELOCKED';
    throw err;
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    } catch {
      // error-ignored: a lock left behind is taken over after 10 s
    }
  }
}

/** The log in `dir`: its rows, the running hash after each row (heads[0] = GENESIS), and why it is broken, if so. */
function readLedger(dir) {
  const fs = require('node:fs');
  const file = require('node:path').join(dir, LEDGER_FILE);
  const out = { rows: [], heads: [GENESIS], missing: false, broken: null, mtime: NaN };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    out.mtime = fs.statSync(file).mtimeMs;
  } catch (e) {
    if (e?.code === 'ENOENT') out.missing = true;
    else out.broken = 'it does not read';
    return out;
  }
  let h = GENESIS;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      out.broken = 'a row does not parse';
      return out;
    }
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      out.broken = 'a row is no record';
      return out;
    }
    const { h: got, ...body } = e;
    const want = sha(`${h}\n${JSON.stringify(body)}`);
    if (got !== want) {
      out.broken = 'its running hash does not match';
      return out;
    }
    out.rows.push(body);
    out.heads.push((h = want));
  }
  return out;
}

/** The witness `{ n, h, at }`, null when there is none, or 'bad' when it does not read. */
function readWitness(wfile) {
  if (typeof wfile !== 'string' || !wfile) return null;
  try {
    const w = JSON.parse(require('node:fs').readFileSync(wfile, 'utf8'));
    return w && Number.isInteger(w.n) && w.n >= 0 && typeof w.h === 'string' && Number.isFinite(w.at) ? w : 'bad';
  } catch (e) {
    return e?.code === 'ENOENT' ? null : 'bad';
  }
}

/** Writes the witness through a temp file beside it and a rename. Never throws; false when it was not written. */
function writeWitness(wfile, w) {
  if (typeof wfile !== 'string' || !wfile) return false;
  const fs = require('node:fs');
  const tmp = `${wfile}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(require('node:path').dirname(wfile), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(w));
    require('../stateFile.js').renameWithRetry(tmp, wfile);
    return true;
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // error-ignored: no temp file left
    }
    return false; // error-ignored: the next read sees the log ahead of (or without) its witness
  }
}

/** A row with its running hash, as written to the log. */
const ledgerRow = (prev, body) => ({ ...body, h: sha(`${prev}\n${JSON.stringify(body)}`) });

/**
 * The spent store's state: `{ keys, since, n, head, last, lost }`. keys: the spent hashes the log holds; since: the
 * time (ms) at or before which every line counts as spent (after a loss), or null; lost: why the store was found lost
 * (this read), or null. With `write`, a loss is recorded: the log restarts with one reset row and the witness follows.
 */
function spentStore(folder, wfile, now = Date.now(), write = false) {
  const path = require('node:path');
  const dir = path.join(folder, SPENT_DIR);
  const L = readLedger(dir);
  const W = readWitness(wfile);
  let lost = null;
  if (W === 'bad') lost = 'its witness does not read';
  else if (L.broken) lost = `its log is damaged (${L.broken})`;
  else if (W && L.rows.length < W.n) lost = L.missing ? 'its log is missing' : 'its log is shorter than its witness';
  else if (W && L.heads[W.n] !== W.h) lost = 'its log does not match its witness';
  else if (!W && !L.missing) lost = 'its witness is missing';
  if (lost) {
    // No line said after the witness's last spend can have been spent; without a witness, the log's last change.
    let since = W && W !== 'bad' ? W.at : NaN;
    if (!Number.isFinite(since)) {
      const times = [L.mtime, ...L.rows.map((r) => Number(r.at))].filter(Number.isFinite);
      since = times.length ? Math.max(...times) : now;
    }
    const st = { keys: new Set(), since, n: 0, head: GENESIS, last: since, lost };
    if (write) {
      const row = ledgerRow(GENESIS, { reset: since, at: now, why: lost });
      try {
        require('node:fs').writeFileSync(path.join(dir, LEDGER_FILE), `${JSON.stringify(row)}\n`);
        writeWitness(wfile, { n: 1, h: row.h, at: since });
        Object.assign(st, { n: 1, head: row.h });
      } catch {
        // error-ignored: the store stays lost; every check reads it so again (fail closed), and new lines still pass
      }
      appendAutoSaid(folder, { at: new Date(now).toISOString(), spent_store_lost: lost, spent_before: new Date(since).toISOString() });
    }
    return st;
  }
  const keys = new Set();
  let since = null;
  for (const r of L.rows) {
    if (typeof r.reset === 'number') since = r.reset;
    else if (typeof r.k === 'string' && r.refund != null) keys.delete(r.k);
    else if (typeof r.k === 'string') keys.add(r.k);
  }
  const n = L.rows.length;
  return { keys, since, n, head: L.heads[n], last: W ? W.at : since ?? 0, lost: null };
}

/** Appends one row to the log and moves the witness to it. Never throws; false when the row was not written. */
function ledgerAppend(folder, wfile, st, body, now = Date.now()) {
  try {
    const row = ledgerRow(st.head, body);
    require('node:fs').appendFileSync(require('node:path').join(folder, SPENT_DIR, LEDGER_FILE), `${JSON.stringify(row)}\n`);
    st.n += 1;
    st.head = row.h;
    st.last = Math.max(Number(st.last) || 0, now);
    writeWitness(wfile, { n: st.n, h: row.h, at: st.last });
    return true;
  } catch {
    return false; // error-ignored: the marker file still holds the spend
  }
}

/** A spent marker in owner-said-spent/: an owner line's (40 hex) or a used "push" word's (pushBatch.js chatWordMarkName). */
const MARKER_NAME = /^(?:[0-9a-f]{40}|push-chat-[0-9a-f]{40}\.json)$/;

/**
 * KS-S58 (review gap#2 L1): a store with no log and no witness yet (an install from before the log) may already hold
 * markers. The first log write takes each one in as a row, so deleting an old marker later is a loss the log shows,
 * never a fresh line. Only on a fresh store (no rows, not lost); a marker the log already holds is skipped. Never throws.
 */
function adoptMarkers(folder, wfile, st, now = Date.now()) {
  if (st.n !== 0 || st.lost) return 0;
  let names = [];
  try {
    names = require('node:fs').readdirSync(require('node:path').join(folder, SPENT_DIR));
  } catch {
    return 0; // error-ignored: no folder, so no old markers to take in
  }
  let n = 0;
  for (const name of names.filter((x) => MARKER_NAME.test(x)).sort()) {
    if (st.keys.has(name) || !ledgerAppend(folder, wfile, st, { k: name, at: now, adopted: true }, now)) continue;
    st.keys.add(name);
    n += 1;
  }
  return n;
}

/**
 * true when owner line `key` is provably unspent in store state `st`, else SPENT_ALREADY: its marker or log row exists,
 * or the store was lost and the line's time (atOf) is not after the loss bound (unknown time counts as spent).
 */
function lineState(st, dir, key, atOf) {
  const k = hashOf(key).slice(0, 40);
  if (require('node:fs').existsSync(require('node:path').join(dir, k)) || st.keys.has(k)) return SPENT_ALREADY;
  if (st.since != null) {
    let at = NaN;
    try {
      at = typeof atOf === 'function' ? Number(atOf()) : NaN;
    } catch {
      at = NaN; // error-ignored: time unknown, so the line counts as spent
    }
    if (!(Number.isFinite(at) && at > st.since)) return SPENT_ALREADY;
  }
  return true;
}

/**
 * OWNER-RECORD-PROTECT-1 r1 (gap H1): for a record kept outside spendOwnerLineWhy (the used "push" word markers,
 * pushBatch.js chatWordCheck), whose own marker file is gone: true when the store's log still holds row `k`, or the
 * store was lost and the word's time `atMs` is not after the loss (unknown time counts as used). A check only, nothing
 * written. Never throws; an error reads as used (fail closed).
 */
function spentKeyUsed(folder, k, atMs, { witness = undefined, now = Date.now() } = {}) {
  if (typeof folder !== 'string' || !folder || typeof k !== 'string' || !k) return true;
  try {
    const st = spentStore(folder, witness === undefined ? spentWitnessFile(folder) : witness, now, false);
    if (st.keys.has(k)) return true;
    return st.since != null && !(Number.isFinite(atMs) && atMs > st.since);
  } catch {
    return true; // error-ignored: the store does not read, so the word counts as used (the push asks)
  }
}

/**
 * OWNER-RECORD-PROTECT-1 r1 (gap H1): records key `k` (a record kept outside spendOwnerLineWhy) as one log row, once, so
 * a later loss of its marker file is seen (spentKeyUsed). Never throws; false when the row was not written.
 */
function recordSpentKey(folder, k, { witness = undefined, now = Date.now(), lockWaitMs = LEDGER_LOCK_WAIT_MS } = {}) {
  if (typeof folder !== 'string' || !folder || typeof k !== 'string' || !k) return false;
  try {
    const dir = require('node:path').join(folder, SPENT_DIR);
    require('node:fs').mkdirSync(dir, { recursive: true });
    const wfile = witness === undefined ? spentWitnessFile(folder) : witness;
    return withLedgerLock(
      dir,
      () => {
        const st = spentStore(folder, wfile, now, true);
        adoptMarkers(folder, wfile, st, now);
        return st.keys.has(k) || ledgerAppend(folder, wfile, st, { k, at: now }, now);
      },
      lockWaitMs,
    );
  } catch {
    return false; // error-ignored: the marker file alone holds the use, as before this change
  }
}

/** OWNER-SPENT-DENY-1: spendOwnerLineWhy's answer when the owner line already gave its one pass. */
const SPENT_ALREADY = 'spent';

/** OWNER-LINE-LLM-1 r3 (P0-5, ported from AUD-B3-5 B9): the spent records this process wrote (one hook process per tool call). */
const SPENT_NOW = [];

/**
 * OWNER-LINE-LLM-1 r3 (P0-5, AUD-B3-5 B9): the tool call was refused after its owner line was spent (a folded deny, a
 * later push guard deny, the time budget): removes the spent records this process wrote, so the retry passes on the
 * same line. Only records this process made; a refused call never ran. Returns how many were removed. Never throws.
 */
function refundOwnerSpends() {
  let n = 0;
  for (const { file, folder, wfile, k, lockWaitMs, receipt } of SPENT_NOW.splice(0)) {
    try {
      // OWNER-RECORD-PROTECT-1: the log gives the line back too (a refund row), so the retry passes on it.
      // FIX-APPROVAL-LOCKOUT-1 (M10): both under the lock; a lock not taken gives nothing back (the line stays spent).
      const dir = require('node:path').join(folder, SPENT_DIR);
      withLedgerLock(
        dir,
        () => {
          // DECIDE-ZERO-REFUND-2: the call never ran, so its receipt goes too (no later refund through the CLI).
          if (receipt) unlinkQuiet(receipt);
          require('node:fs').unlinkSync(file);
          n += 1;
          const st = spentStore(folder, wfile, Date.now(), true);
          ledgerAppend(folder, wfile, st, { k, refund: Date.now() });
        },
        lockWaitMs,
      );
    } catch {
      // error-ignored: the record stays; the retry asks for a new owner line, as before
    }
  }
  return n;
}

/**
 * OWNER-LINE-LLM-1 r3 (P0-5, AUD-B3-5 B9): the push guard's answer step: a deny gives back the owner line spends this
 * process made; an ask or allow keeps them. An allow also settles the list (TEST-PROD-BUGS-1): the call ran, so its
 * spends are final and no later deny in the same process (a test worker, a long-lived caller) may give them back. An
 * ask leaves the list as it is (the call has not run yet). Returns how many were given back. Never throws. Wired in
 * hook-push-guard.mjs (track-result WIRE line).
 */
function settleOwnerSpends(decision) {
  if (decision === 'deny') return refundOwnerSpends();
  if (decision === 'allow') SPENT_NOW.length = 0;
  return 0;
}

// ---- DECIDE-ZERO-REFUND-2: a call's one-use spend receipt, for a refund from the CLI process --------------------------
//
// The hook spends an owner line before the call runs (one process); `decide` learns only while it runs (another process)
// that it applies nothing (the list changed, or every picked item was refused without --partial). The hook writes one
// receipt per spending call, named by the hash of the call's callKey, listing only the marker names that call spent. The
// CLI settles it once: refundReceipt gives those keys back, dropReceipt only deletes it (the call applied something).
// A receipt is read and deleted under the log's lock, deleted before any key goes back, so it is used at most once.
// Limits: two identical calls (same callKey) in flight at once share one receipt name: the later spend replaces it.

/** The subfolder of the receipts, inside the guarded owner-said-spent/ (no data folder family of its own). */
const RECEIPTS_SUB = 'receipts';
/** A receipt older than this gives nothing back (a call that never settled it). */
const RECEIPT_MAX_AGE_MS = 10 * 60 * 1000;
/** A spent owner-line marker name (40 hex), the only names a receipt may list. */
const RECEIPT_KEY = /^[0-9a-f]{40}$/;

/** The receipt file for a call's key text, or null when the text is empty. */
function receiptFile(folder, receiptText) {
  if (typeof folder !== 'string' || !folder || typeof receiptText !== 'string' || !receiptText) return null;
  const path = require('node:path');
  return path.join(folder, SPENT_DIR, RECEIPTS_SUB, `${sha(receiptText).slice(0, 40)}.json`);
}

function unlinkQuiet(file) {
  try {
    require('node:fs').unlinkSync(file);
    return true;
  } catch {
    return false; // error-ignored: gone already, or held; the caller fails closed on false where it matters
  }
}

/** Writes the receipt (replacing an older one of the same call). The file, or null when none was written. Never throws. */
function writeReceipt(folder, receiptText, made, now) {
  const file = receiptFile(folder, receiptText);
  if (!file || !made.length) return null;
  try {
    const fs = require('node:fs');
    fs.mkdirSync(require('node:path').dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ks: made.map((m) => m.k), at: now }));
    return file;
  } catch {
    return null; // error-ignored: no receipt, so no refund later: the line stays spent (fail closed)
  }
}

/**
 * Settles a call's receipt once, under the log's lock: deletes it first, then (with `refund`) gives back each key it
 * lists that the log still holds as spent and whose marker file is removed now, one refund row each. A receipt that is
 * missing, unreadable, too old or from the future gives nothing back. Returns how many keys were given back. Never throws.
 */
function settleReceipt(folder, receiptText, { refund, now = Date.now(), maxAgeMs = RECEIPT_MAX_AGE_MS, witness = undefined, lockWaitMs = LEDGER_LOCK_WAIT_MS } = {}) {
  const file = receiptFile(folder, receiptText);
  if (!file) return 0;
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(folder, SPENT_DIR);
  if (!fs.existsSync(file)) return 0;
  try {
    const wfile = witness === undefined ? spentWitnessFile(folder) : witness;
    return withLedgerLock(
      dir,
      () => {
        let r = null;
        try {
          r = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
          r = null; // error-ignored: an unreadable receipt gives nothing back; it is deleted below
        }
        // One use: the receipt goes before any key does; a receipt that cannot be deleted gives nothing back.
        if (!unlinkQuiet(file) || !refund) return 0;
        const at = Number(r?.at);
        if (!r || !Array.isArray(r.ks) || !Number.isFinite(at) || at > now || now - at > maxAgeMs) return 0;
        const st = spentStore(folder, wfile, now, true);
        let n = 0;
        for (const k of new Set(r.ks)) {
          if (typeof k !== 'string' || !RECEIPT_KEY.test(k) || !st.keys.has(k)) continue;
          if (!unlinkQuiet(path.join(dir, k))) continue;
          // A refund row that was not written gives nothing back: the log still holds the key as spent (fail closed).
          if (ledgerAppend(folder, wfile, st, { k, refund: now }, now)) n += 1;
        }
        return n;
      },
      lockWaitMs,
    );
  } catch {
    return 0; // error-ignored: the lock was not taken; the line stays spent (fail closed)
  }
}

/**
 * True when the child process behind the error `e` (execFileSync) was stopped from outside, at its time cap or by a
 * signal, so it may have applied its answer first: the owner line stays spent then (fail closed). Pure.
 */
const mayHaveApplied = (e) => e?.code === 'ETIMEDOUT' || Boolean(e?.signal);

/** DECIDE-ZERO-REFUND-2: the call applied nothing: gives back the keys its receipt lists, once. */
function refundReceipt(folder, receiptText, opts = {}) {
  return settleReceipt(folder, receiptText, { ...opts, refund: true });
}

/** DECIDE-ZERO-REFUND-2: the call applied something: deletes its receipt, so it can never give the keys back. */
function dropReceipt(folder, receiptText, opts = {}) {
  return settleReceipt(folder, receiptText, { ...opts, refund: false });
}

/**
 * FIXUSER-1: whether owner message `key` has no spent record yet in the data folder (a check only, nothing written).
 * autonomi-RV12 (OWNER-SPENT-DENY-1 tests L2): in spendOwnerLineWhy's words: true (unspent), SPENT_ALREADY (the record
 * exists), or a plain reason the record could not be read, so a read error is never worded as "already gave its one
 * pass" (unknown still gives no pass). Never throws.
 * OWNER-RECORD-PROTECT-1: the same reading as a spend (a lost store: lines before the loss are spent), no write.
 */
function ownerLineUnspentWhy(folder, key, { atOf = null, witness = undefined, now = Date.now() } = {}) {
  if (typeof folder !== 'string' || !folder) return 'no data folder is known';
  if (typeof key !== 'string' || !key) return 'the owner line has no key';
  try {
    const st = spentStore(folder, witness === undefined ? spentWitnessFile(folder) : witness, now, false);
    return lineState(st, require('node:path').join(folder, SPENT_DIR), key, atOf);
  } catch (e) {
    return `the spend record could not be read (${String(e?.code ?? 'error')})`; // error-ignored: no pass
  }
}

/** FIXUSER-1: true when owner message `key` has no spent record yet in the data folder (a check only, nothing written). */
function ownerLineUnspent(folder, key, opts = {}) {
  return ownerLineUnspentWhy(folder, key, opts) === true;
}

/**
 * FIXUSER-1 (FR-118): the transcripts whose current tool call another check of this hook process has already refused
 * (hook-owner-first.mjs ownerFirstDeny runs before the push guard's decision, hook-push-guard.mjs foldedDenies). That
 * call never runs, so its owner line is only checked, never spent: the retry after the owner's answer passes. Process
 * memory only (one hook process per tool call); a hold can only keep a record from being written, never pass a call
 * the refusal does not already deny.
 */
const HELD_SPENDS = new Set();

/** FIXUSER-1: the current tool call of this transcript was refused by another check; its owner line stays unspent. */
function holdOwnerSpend(transcript) {
  if (typeof transcript === 'string' && transcript) HELD_SPENDS.add(transcript);
}

/** FIXUSER-1: ends holdOwnerSpend for this transcript. */
function releaseOwnerSpend(transcript) {
  HELD_SPENDS.delete(transcript);
}

/**
 * FIX-APPROVAL-LOCKOUT-1 (H1): the time (ms) of the owner line a spend key belongs to, or NaN when unknown. findings.js
 * spends compound keys (`<line key>\u0000assent`, `<line key>\u0000grant\u0000<id>`, `<line key>\u0000<call>`), so the
 * line key is the part before the first \u0000, compared with the newest line's key (and an older line's, when the
 * reader gives it a time). Unknown time counts as spent after a loss (lineState). Never throws.
 */
function spendKeyAt(answer, key) {
  try {
    if (!answer || typeof key !== 'string' || !key) return NaN;
    const lineKey = key.split('\u0000')[0];
    if (!lineKey) return NaN;
    if (answer.key === lineKey) return Number.isFinite(answer.at) ? answer.at : NaN;
    const older = Array.isArray(answer.loose?.earlier) ? answer.loose.earlier.find((e) => e && e.key === lineKey) : null;
    return older && Number.isFinite(older.at) ? older.at : NaN;
  } catch {
    return NaN; // error-ignored: time unknown, so the line counts as spent after a loss
  }
}

/** r2: the push guard's ownerLine and ownerSpend options for overrideFinding (folderOf read only when a pass is due). */
function ownerAnswerOptions(transcript, folderOf) {
  const folderNow = () => {
    try {
      return typeof folderOf === 'function' ? folderOf() : null;
    } catch {
      return null; // error-ignored: no record, so no pass
    }
  };
  // OWNER-RECORD-PROTECT-1: the line's time, read only when the store was lost (a line said after the loss passes).
  const atOf = (key) => spendKeyAt(ownerAnswerOfTranscript(transcript), key);
  // FIXUSER-1: a refused call is judged as if it ran, but writes no record (the refusal stands in the hook).
  // OWNER-SPENT-DENY-1: a no-pass answer carries its reason (SPENT_ALREADY or why the record was not written).
  const ownerSpend = (key) => {
    const folder = folderNow();
    if (HELD_SPENDS.has(transcript)) return ownerLineUnspentWhy(folder, key, { atOf: () => atOf(key) });
    return spendOwnerLineWhy(folder, key, { atOf });
  };
  // FIX-APPROVAL-LOCKOUT-1 (M11): every key of one call, all or none (ownerCall.js spendAll): a call refused on one key
  // burns none of the others. true, or the first key's reason.
  // DECIDE-ZERO-REFUND-2: `receipt` (the call's callKey) writes the call's one-use receipt beside the spend.
  ownerSpend.all = (keys, { receipt = null } = {}) => {
    const folder = folderNow();
    if (!HELD_SPENDS.has(transcript)) return spendOwnerLinesWhy(folder, keys, { atOf, receipt });
    for (const key of Array.isArray(keys) && keys.length ? keys : [null]) {
      const why = ownerLineUnspentWhy(folder, key, { atOf: () => atOf(key) });
      if (why !== true) return why;
    }
    return true;
  };
  let waits = null;
  return {
    ownerLine: () => {
      const read = ownerReadOfTranscript(transcript);
      waits = read.waits;
      return read.answer;
    },
    // YES-LIST-1: why that read gave no line: a newer owner message is not read yet ({ text }, the line before it), or null.
    ownerWaits: () => waits,
    ownerSpend,
    // LOCK-GUARD-1 (item 3): the owner line the guard took for a call with no --owner-said, kept in the data folder.
    // A call another check refused never ran, so it writes no record.
    ownerRecord: (entry) => {
      if (HELD_SPENDS.has(transcript)) return false;
      let folder = null;
      try {
        folder = typeof folderOf === 'function' ? folderOf() : null;
      } catch {
        folder = null; // error-ignored: no record; the note still names the line
      }
      return appendAutoSaid(folder, entry);
    },
    // LOCK-GUARD-1 r4 (security M2): the question a resolve answers, from queue.json in the data folder, so a FILE GRANT
    // question's action is judged as a protected grant (questionGrantFiles). null when unread.
    questionOf: (id) => {
      try {
        const folder = typeof folderOf === 'function' ? folderOf() : null;
        if (typeof folder !== 'string' || !folder) return null;
        const q = JSON.parse(require('node:fs').readFileSync(require('node:path').join(folder, 'queue.json'), 'utf8'))?.question;
        if (!q || typeof q !== 'object') return null;
        const want = String(id ?? '').toLowerCase();
        const key = Object.keys(q).find((k) => k.toLowerCase() === want);
        return key ? q[key] : null;
      } catch {
        return null; // error-ignored: no queue read; resolve reads the same file and applies no action it cannot read
      }
    },
    // MERGE-YES-PLAIN-1: the task a merge names, from the same file, for its open merge guard stop (ownerCall.js guardStop).
    taskOf: (id) => {
      try {
        const folder = folderNow();
        if (typeof folder !== 'string' || !folder) return null;
        const tasks = JSON.parse(require('node:fs').readFileSync(require('node:path').join(folder, 'queue.json'), 'utf8'))?.tasks;
        const want = String(id ?? '').toLowerCase();
        return (Array.isArray(tasks) ? tasks : []).find((t) => String(t?.id ?? '').toLowerCase() === want) ?? null;
      } catch {
        return null; // error-ignored: no queue read, so no stop is known and the question must name the flag
      }
    },
    // PHONE-PATH-1 r1 (security L2): an away ask the chat path just applied is closed, so away apply never runs it twice.
    decideList: () => decideListAt(folderOf),
    onChatApply: (keys) => {
      if (HELD_SPENDS.has(transcript)) return; // FIXUSER-1: refused by another check, so nothing ran
      try {
        closeChatAsks(typeof folderOf === 'function' ? folderOf() : null, keys);
      } catch {
        // error-ignored: the ask stays queued; the commands on the chat path are idempotent
      }
    },
  };
}

/** PHONE-PATH-1 r1 (L2): hands the spend keys (callKey) of the calls an owner line passed to onChatApply. Never throws. */
function chatApplied(onChatApply, passedCalls) {
  if (typeof onChatApply !== 'function' || !passedCalls.length) return;
  try {
    onChatApply(passedCalls.map((p) => p.ck).filter(Boolean));
  } catch {
    // error-ignored: the pass stands; an open away ask stays queued
  }
}

/** The callKey of every command of a shell line, or null when one of them is no queue call (fail toward leaving it). */
function lineCallKeys(command) {
  const read = SC.commandList(String(command ?? ''));
  if (!read.commands.length || read.unsure?.length) return null;
  const keys = [];
  for (const c of read.commands) {
    const call = callAt(c.t, c.i0);
    if (!call || c.opaque) return null;
    keys.push(callKey(call));
  }
  return keys;
}

/**
 * PHONE-PATH-1 r1 (security L2): marks applied every queued away ask (lib/awayMode.js, ask-<n>) whose line is only calls
 * the owner's chat line just passed (the same callKey: --owner-said and --reading left out), so a later `away apply`
 * never runs it a second time. A queued line with another command in it stays queued. Returns the ids closed.
 */
function closeChatAsks(folder, keys, now = new Date()) {
  if (typeof folder !== 'string' || !folder || !Array.isArray(keys) || !keys.length) return [];
  const AW = require('../awayMode.js');
  const want = new Set(keys);
  const open = (asks) =>
    Object.entries(asks ?? {})
      .filter(([id, r]) => /^ask-\d+$/.test(id) && r?.status === 'queued')
      .filter(([, r]) => {
        const k = lineCallKeys(r.command);
        return k != null && k.every((x) => want.has(x));
      })
      .map(([id]) => id);
  if (!open(AW.readAsks(folder)).length) return []; // the common case: no lock taken
  const closed = [];
  AW.updateAsks(folder, (asks) => {
    for (const id of open(asks)) {
      asks[id] = {
        ...asks[id],
        status: 'applied',
        done_at: now.toISOString(),
        done_by: 'owner (chat line)',
        note: "applied from the main session on the owner's chat line (--owner-said); away apply skips it",
      };
      closed.push(id);
    }
    return asks;
  });
  return closed;
}

/** The transcript folder and the spent record, as given (null for each one unknown). */
function ownerRecordPlaces(transcript, folderOf) {
  const path = require('node:path');
  const dir = typeof transcript === 'string' && transcript && path.isAbsolute(transcript) ? path.dirname(transcript) : null;
  let folder = null;
  try {
    folder = typeof folderOf === 'function' ? folderOf() : null;
  } catch {
    folder = null; // error-ignored: the transcript folder is still checked
  }
  const spent = typeof folder === 'string' && folder ? path.join(folder, SPENT_DIR) : null;
  return { dir, spent };
}

/** The reason of an owner record write ask. */
const recordReason = (what) =>
  `Approval: the session writes ${what}. The guard reads the owner's latest chat message from the session transcript ` +
  "and keeps the owner messages a pass has used in the data folder's owner-said-spent/, so a write there could make up " +
  `an owner answer or use one twice (PERM-12B). ${TAIL}`;

/**
 * r2: the ask for a file tool's write under the transcript folder or the spent record, or null. memory/ stays free
 * only when every form of the path (pathKey rels) is below it.
 */
function ownerRecordWriteFinding({ filePath: written, transcript = null, folderOf = null, platform = process.platform }) {
  if (typeof written !== 'string' || !written) return null;
  // On win32 a trailing dot or space of a name is dropped, so "owner-said-spent./x" is a file in the record.
  // Absolute first: a part that is cut must not change what a later ".." climbs out of.
  const filePath = require('../writeGuard.js').windowsNames(PK.abs(written, { platform }), platform);
  const { dir, spent } = ownerRecordPlaces(transcript, folderOf);
  const o = { platform };
  const ask = (what) => ({ decision: 'ask', rule: 'owner-record-write', approval: true, reason: recordReason(what) });
  if (spent && PK.inside(filePath, spent, o)) return ask("the guard's record of spent owner messages");
  // FIX-APPROVAL-IDS-1 (M6, W1): the store's witness (spentWitnessFile, beside the main checkout's .git) is a record too:
  // a Write or Edit of it could hide a loss. Only that file; other .witness files stay free. Unplaced: ask (fail closed).
  if (spent) {
    let witness = null;
    try {
      witness = spentWitnessFile(require('node:path').dirname(spent));
    } catch {
      witness = null; // error-ignored: handled below, a .witness write asks
    }
    if (typeof witness !== 'string' || !witness) {
      if (/\.witness$/i.test(filePath)) return ask("a .witness file while the spent record's witness could not be placed");
    } else if (PK.inside(filePath, witness, o)) return ask("the witness of the guard's record of spent owner messages");
  }
  if (dir) {
    const forms = PK.rels(filePath, dir, o);
    if (forms.some((r) => !r.startsWith(`${MEMORY_DIR}/`))) return ask(`${PK.shown(filePath, dir, o)} in the session transcript folder`);
  }
  return null;
}

/** A redirection (>, >>, &>, *>, 1>, 2>>) and its target word; 2>&1 is none (as lib/controlFiles.js REDIRECT). */
const RECORD_REDIRECT = /(?:^|[^=>-])(?:&|\*)?>>?\|?\s*([^\s;|&<>()]+)/g;
/** The commands and calls that write, copy over, move or remove a file (the family of lib/controlFiles.js WRITES). */
const RECORD_WRITES = new RegExp(
  '\\b(?:tee|cp|mv|rm|ln|dd|truncate|install|sponge|del|erase|copy|move|ren|rename|touch|set-content|add-content|' +
    'out-file|clear-content|remove-item|move-item|copy-item|new-item|rename-item|writefile(?:sync)?|appendfile(?:sync)?|' +
    'writealltext|appendalltext|writeallbytes|rmsync|unlink(?:sync)?|renamesync|copyfile(?:sync)?|createwritestream|' +
    'cpsync|write_text|write_bytes|rd|rmdir(?:sync)?|robocopy|xcopy|rsync|tar|shred|os\\.remove|os\\.unlink|os\\.rmdir|' +
    'shutil\\.rmtree|shutil\\.move|shutil\\.copy\\w*|rmtree)\\b|\\bsed\\s+(?:-[a-z]*i|--in-place)|\\bperl\\s+-[a-z]*i|' +
    '\\bopen\\s*\\([^)]*,\\s*[wax]b?\\+?\\s*\\)|\\bfind\\b[^;|&]*\\s-(?:delete|exec)|\\bgit\\s+clean\\b',
  'i',
);

/**
 * A change log entry's `{ owner_said }` when by is owner or theBoard and a line was given (RAVENSEAT_OWNER_SAID).
 * LOCK-GUARD-1 r4 (security M3): `owner_said_unverified: true` too when the guard recorded the line as none of the
 * owner's chat lines (saidUnverified). `folder`: the data folder (default: lib/queueConfig.js dataFolder, read only for
 * the line from the environment).
 */
function ownerSaidEntry(by, said = undefined, { folder = undefined } = {}) {
  if (!OWNER_WORDS.has(String(by ?? '').trim().toLowerCase())) return {};
  const fromEnv = said === undefined;
  const line = fromEnv && typeof process !== 'undefined' ? process.env?.[OWNER_SAID_ENV] : said;
  const t = ownerSaidText(line);
  if (!t) return {};
  let dir = folder;
  if (dir === undefined && fromEnv) {
    try {
      dir = require('../queueConfig.js').dataFolder();
    } catch {
      dir = null; // error-ignored: no data folder, no mark
    }
  }
  return saidUnverified(dir, line) ? { owner_said: t, owner_said_unverified: true } : { owner_said: t };
}

module.exports = {
  autoSaidRecord,
  unverifiedSaidRecord,
  AUTO_SAID_FILE,
  SPENT_DIR,
  spendOwnerLine,
  spendOwnerLineWhy,
  spendOwnerLinesWhy,
  spendKeyAt,
  LEDGER_LOCK_WAIT_MS,
  SPENT_ALREADY,
  ownerLineUnspent,
  ownerLineUnspentWhy,
  spentKeyUsed,
  recordSpentKey,
  withLedgerLock,
  spentWitnessFile,
  LEDGER_FILE,
  settleOwnerSpends,
  mayHaveApplied,
  refundReceipt,
  dropReceipt,
  lineCallKeys,
  RECEIPT_MAX_AGE_MS,
  holdOwnerSpend,
  releaseOwnerSpend,
  ownerAnswerOptions,
  chatApplied,
  closeChatAsks,
  ownerRecordPlaces,
  recordReason,
  ownerRecordWriteFinding,
  RECORD_REDIRECT,
  RECORD_WRITES,
  ownerSaidEntry,
};

// =============================================================
// awayMode.js: while the owner is away no guard asks; the line is queued as an owner question (AUTO-2).
//
// Why (plans/reports/auto-1-dialog-inventory.md): in 7 days the main session's guard asks sat 12 h 10 min in dialogs
// nobody saw (35 asks over 60 s, one override-unread ask held the orchestrator 4 h 26 min in one night). Every other
// track waited behind it. With away mode on, the push guard and the write guard never answer "ask" in the main session:
// they answer deny, with a reason that says the exact line was queued as owner question ask-<n>, and the orchestrator
// works on with everything else. The owner answers the questions in one round (/ravenseat:decide or the board), and
// `ravenseat away apply --by owner` runs every line answered "Run it" once, outside Claude Code.
//
// When away is on (awayNow):
//   - `ravenseat away on` wrote <dataFolder>/away.json { on: true } (`away off` ends it; turning it off never asks);
//   - approvals.mode is "queue" (always away);
//   - approvals.mode is "night" and now is inside limits.nightWindow (queue.json limits, default 23-06).
// approvals.mode "ask" (the default) and no switch: today's behaviour, every ask is a dialog.
//
// The record (<dataFolder>/queued-asks.json, written whole under the store lock, lib/store/index.js withLock):
//   { "ask-<n>": { command, tool, rule, tasks, cwd, at, bind, reason, tips, status, question } }
// command is the exact line (the owner reads it in the question and approves exactly that); for a write it is the
// path and "proposed write", never the content. The same open line (same command, tool and folder) queued again reuses
// its id: no second question. A line that itself applies or answers queued asks (`away apply`, `resolve ask-<n>`) is
// denied without a new entry, so the queue never asks about its own answers.
//
// Trust (review round 1, SEC-H1/H2, REV-H1): the owner's "Run it" binds one record and nothing else.
//   - bind is a keyed MAC (HMAC-SHA256, AUTO-2c) of tool, folder, command, the guard's reason and the track tips, set at
//     queue time and printed in the question; apply runs a record only when its bind still verifies and the question
//     text is EXACTLY questionText(record) (a changed record or a changed question is refused). The key is its own file
//     in the data folder (<dataFolder>/away-bind.key, bindKey: 32 random bytes, made once, owner-only file mode), never
//     in the asks file, so whoever can write queued-asks.json cannot recompute the bind of a swapped line. A record
//     bound before AUTO-2c (a plain sha256) does not verify: apply refuses it and the same line is queued again;
//   - the four files (with the spent record below) are closed to Write/Edit and to shell writes for every session (guardsFile, shellWritesFile, used
//     by the write guard and the push guard); `ravenseat away` is the only writer; a shell line that names the key file
//     is denied even when it only reads it;
//   - a record that left "queued" never returns to it (writeAsks keeps the final status), and apply claims each record
//     (status running) under the lock before it runs, so no line runs twice;
//   - the asks file is not what says a line ran (AUTO-2d): claim writes each id it hands out into the spent record
//     (<dataFolder>/away-bind.spent, sealed with the bind key, no .prev copy, closed like the key) before the claim,
//     and refuses an id already spent, so a status set back to queued (or an older asks file put back) never runs a
//     line twice; a spent record that is missing or does not verify spends every id known (readSpent, fail closed);
//   - ids are never reused: nextId skips every id the queue holds a question or an answer for, and an answer older than
//     the record is refused;
//   - apply re-assesses the line with the push guard right before it runs (reassess) and refuses it when the guard now
//     denies it or asks something else (a moved merge tip changes the question), and refuses when a track branch the
//     line names moved since it was queued (tips);
//   - an asks file that exists but does not parse is never overwritten (readAsksForWrite throws), and summary (status,
//     doctor) and applyPlan (apply) name it with the way back from its .prev copy, never "0 queued" (AUTO-2b).
// `resolve --by owner` and `away apply --by owner` from the main session are themselves overrides (lib/approvalAsk.js),
// so the model cannot answer for the owner; while away they are denied like the rest.
//
// The owner question is registered by a detached child (`node awayMode.js --register <folder> <id>`), so the hook
// answers at once and the queue CLI's own lock and time never count against the hook's 10 s (SEC-M4).
//
// Used by: hook-push-guard.mjs, hook-write-guard.mjs, cli/away.mjs, cli/doctorRepo.mjs, cli/decide.mjs.
// Tested in: lib/__tests__/awayMode.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** approvals.mode: ask (a dialog, today), queue (always away), night (away inside limits.nightWindow). */
const MODES = Object.freeze(['ask', 'queue', 'night']);
const STATE_FILE = 'away.json';
const ASKS_FILE = 'queued-asks.json';
/** The key of the bind (AUTO-2c): 64 hex characters, in the data folder, never in the asks file. */
const KEY_FILE = 'away-bind.key';
const KEY_RE = /^[0-9a-f]{64}$/;
/** The ids claim handed out, sealed with the key (AUTO-2d): next to the key, never in the asks file, no .prev copy. */
const SPENT_FILE = 'away-bind.spent';
const RUN = 'Run it';
const LEAVE = 'Leave it';
/** The default night window (lib/logic/base.js DEFAULT_LIMITS.nightWindow). */
const NIGHT_DEFAULT = '23-06';
/** The detached child's CLI call that registers the question (outside the hook, so it may take its time). */
const REGISTER_TIMEOUT_MS = 30_000;
/** How long a hook waits for the store lock before it denies without an id (the hook has 10 s in all). */
const LOCK_WAIT_MS = 2000;
/** The --by words that are the owner's (lib/ownerLog.js OWNER_BY, any case). */
const OWNER_BY = new Set(['owner', 'theboard']);
/** The ids this module hands out. */
const ID_RE = /^ask-(\d+)$/;
/**
 * Set by `away apply` on the push guard it runs to re-assess a line: the hook then answers as at home (an ask stays an
 * ask) instead of queueing the line again. It can only turn a deny into an ask, never into a pass, so it opens nothing.
 */
const REASSESS_ENV = 'RAVENSEAT_AWAY_REASSESS';

/** approvals.mode as the guards read it: one of MODES, anything else is "ask". */
function modeOf(cfg) {
  const m = cfg?.approvals?.mode;
  return MODES.includes(m) ? m : 'ask';
}

/** Is this --by the owner's (owner or theBoard, any case)? */
const isOwnerBy = (by) => OWNER_BY.has(String(by ?? '').trim().toLowerCase());

/** AUD-B3-4 (B7): how long readState waits before its one retry of a busy or half-written switch file. */
const STATE_RETRY_MS = 40;
/** AUD-B3-4 (B7): the last switch value this process read, per data folder (what a read that keeps failing returns). */
const lastStates = new Map();

/** Blocks this thread for ms (a hook is synchronous); never throws. */
function pause(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // error-ignored: no pause, the retry comes at once
  }
}

/** One read of the switch file: the state, or throws (ENOENT included). */
function readStateOnce(folder) {
  const j = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
  return j && typeof j === 'object' && !Array.isArray(j) ? { ...j, on: j.on === true } : { on: false };
}

/**
 * The switch file ({ on: false } when it is missing). AUD-B3-4 (B7, owner 17.12): a busy (EBUSY, EPERM on Windows
 * while the file is renamed into place) or half-written file gets one short retry, then the last value this process
 * read; with none, { on: false } as before. Never "away" by default: that would hold questions in the daytime.
 */
function readState(folder, { read = readStateOnce, wait = pause } = {}) {
  const key = String(folder ?? '');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const s = read(folder);
      lastStates.set(key, s);
      return s;
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        lastStates.set(key, { on: false });
        return { on: false };
      }
      if (attempt === 0) wait(STATE_RETRY_MS);
    }
  }
  return lastStates.has(key) ? { ...lastStates.get(key) } : { on: false };
}

/** Runs fn under the store lock (lib/store/index.js), waiting at most waitMs. Throws when the lock is held longer. */
function withAsksLock(folder, fn, waitMs = LOCK_WAIT_MS) {
  return require('./store/index.js').openStore({ folder, lockWaitMs: waitMs }).withLock(fn);
}

/** Writes the switch: { on, since, by }. */
function writeState(folder, { on, by = null, now = new Date() }) {
  const FB = require('./store/fileBackend.js');
  const state = { on: Boolean(on), since: now.toISOString(), ...(by ? { by: String(by).slice(0, 40) } : {}) };
  withAsksLock(folder, () => FB.writeJson(path.join(folder, STATE_FILE), state), 10_000);
  return state;
}

/** Is now inside the night window ("23-06", local time)? A bad window falls back to the default. */
function inNight(nightWindow, now = Date.now()) {
  const G = require('./logic/guards.js');
  const w = G.parseNightWindow(nightWindow) ?? G.parseNightWindow(NIGHT_DEFAULT);
  return G.inNightWindow(w, now);
}

/**
 * Is the owner away now, and why. Pure.
 * @param {object} cfg queue.config.json @param {{ on?: boolean }} state the switch file
 * @param {{ now?: number, nightWindow?: string|null }} [o]
 * @returns {{ on: boolean, why: 'switch'|'mode'|'night'|null, mode: string }}
 */
function awayNow(cfg, state, { now = Date.now(), nightWindow = null } = {}) {
  const mode = modeOf(cfg);
  if (state?.on === true) return { on: true, why: 'switch', mode };
  if (mode === 'queue') return { on: true, why: 'mode', mode };
  if (mode === 'night' && inNight(nightWindow, now)) return { on: true, why: 'night', mode };
  return { on: false, why: null, mode };
}

/** queue.json as it is on disk (null when it cannot be read). */
function readQueue(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** awayNow from the files: the config, the switch and (night mode only) the queue's night window. Never throws. */
function awayFor(cfg, folder, now = Date.now()) {
  try {
    const nightWindow = modeOf(cfg) === 'night' ? (readQueue(folder)?.limits?.nightWindow ?? null) : null;
    return awayNow(cfg, readState(folder), { now, nightWindow });
  } catch {
    return { on: false, why: null, mode: 'ask' };
  }
}

/** Does this line apply or answer queued asks itself? Then it is denied with no new entry (no recursion). */
function answersAsks(command) {
  const s = String(command ?? '');
  return /\baway\s+apply\b/.test(s) || /\bresolve\b[^;&|\n]*\bask-\d+\b/.test(s);
}

// ---- The two files are the queue's: closed to the file tools and to shell writes (SEC-H1) -------------------------

/**
 * The file names (and their atomic-write temp files) only `ravenseat away` and the guards write, the bind key and the
 * spent record (AUTO-2d).
 */
const GUARDED_NAME = /^(?:(?:away|queued-asks)\.json|away-bind\.(?:key|spent))(?:\..*\.tmp)?$/i;

/**
 * The guarded file a Write, Edit or NotebookEdit targets in the data folder, or null. Paths compared the way the
 * write guard compares them (lib/pathKey.js: as written and as Windows opens it, the real path, case folded on win32 and darwin).
 */
function guardsFile(filePath, folder, { platform = process.platform } = {}) {
  if (!filePath || !folder) return null;
  const PK = require('./pathKey.js');
  for (const [file, data] of PK.readings(filePath, [folder], { platform })) {
    const dataKey = PK.key(data, { platform });
    for (const k of PK.keys(file, { platform })) {
      const name = path.posix.basename(k);
      if (GUARDED_NAME.test(name) && path.posix.dirname(k) === dataKey) return name;
    }
  }
  return null;
}

/** The name as a word of its own (not my-away.json or away-loop.json). */
const FILE_WORD = /(?:^|[\s/=:(,;|&<>])((?:away|queued-asks)\.json)/;
/**
 * A redirection (>, >>, >|, also &> and one with a file descriptor: 1>, 1>>, 2>) whose target is one of them; => and
 * -> are not. External review B3: a digit before > used to pass, so `1> queued-asks.json` was let through.
 */
const FILE_REDIRECT = /(?:^|[^=>-])>>?\|?\s*(?:\S*[/=:(])?((?:away|queued-asks)\.json)/;
/**
 * The key file or the spent record by name, or their name as a glob (away-bind*, away-bind.?ey): any line that names
 * them, read or write. Text only, like the rest: a wider glob (*.key) is not seen, so the key also relies on the file
 * mode (bindKey) and the spent record on its seal (readSpent: a removed or changed record spends every known id).
 */
const KEY_WORD = /(?:^|[^a-z0-9_.-])away-bind(\.key\b|\.spent\b|[*?[]|\.[*?[])/;
/** Commands and calls that write, move, copy over or remove a file (the list of lib/gateEvidence.js stateWrite). */
const WRITE_WORDS = [
  'tee', 'cp', 'mv', 'rm', 'ln', 'dd', 'truncate', 'install', 'sponge', 'del', 'erase', 'copy', 'move', 'ren', 'rename',
  'set-content', 'add-content', 'out-file', 'clear-content', 'remove-item', 'move-item', 'copy-item', 'new-item',
  'rename-item', 'writefile(?:sync)?', 'appendfile(?:sync)?', 'writealltext', 'rmsync', 'unlink(?:sync)?', 'renamesync',
  'copyfile(?:sync)?',
];
const WRITES = new RegExp(
  `\\b(?:${WRITE_WORDS.join('|')})\\b|\\bsed\\s+(?:-[a-z]*i|--in-place)|\\bperl\\s+-[a-z]*i|\\bgit\\s+(?:checkout|restore|rm|mv)\\b`,
);

/**
 * The guarded file a shell line writes, or null: the name in a redirection target, or the name next to a writing
 * command or call. Text only, like lib/gateEvidence.js stateWrite: reading away.json or queued-asks.json (cat,
 * Get-Content) goes through. The key file is different: a line that names it at all gives its name (AUTO-2c), since
 * reading the key is what recomputing a bind needs; the spent record too (AUTO-2d), so no line copies it aside to put
 * an older one back.
 */
function shellWritesFile(command) {
  const t = String(command ?? '').toLowerCase().replace(/["'`]/g, '');
  for (const f of [t.replace(/\\/g, ''), t.replace(/\\/g, '/')]) {
    const k = KEY_WORD.exec(f);
    if (k) return k[1] === '.spent' ? SPENT_FILE : KEY_FILE;
    const r = FILE_REDIRECT.exec(f);
    if (r) return r[1];
    const w = FILE_WORD.exec(f);
    if (w && WRITES.test(f)) return w[1];
  }
  return null;
}

/** The deny text for a write of either file, or for any line that names the key file or the spent record. */
const guardedReason = (name) =>
  String(name ?? '').toLowerCase() === SPENT_FILE
    ? `${SPENT_FILE} is away mode's spent record (every queued line apply took, sealed with the bind key), so a line ` +
      'the owner approved runs once, whatever the asks file says; no session reads, copies or writes it. Read the ' +
      'queued lines with ravenseat away status.'
    : String(name ?? '').toLowerCase() === KEY_FILE
    ? `${KEY_FILE} is the key of away mode's keyed check (it binds the owner's "Run it" to the exact line queued); no ` +
      'session reads, copies or writes it. ravenseat away makes it once in the data folder; read the queued lines with ' +
      'ravenseat away status.'
    : `${name} is away mode's own record (the switch, or the lines queued for the owner and their answers); only ravenseat away ` +
      'and the guards write it, so a changed record can never run a line the owner did not approve. Read it with ravenseat away ' +
      'status; switch with ravenseat away on|off.';

// ---- The record ----------------------------------------------------------------------------------------------------

/**
 * Set (not enumerable) on the {} readAsks gives for a file that exists but cannot be read: why, in asksTrouble's words.
 * AUTO-2b (L2): away status, summary and apply said 0 queued for such a file; applyPlan and summary name it now.
 */
const ASKS_BROKEN = Symbol('queued-asks.json broken');

/** What to tell the owner about an asks file that exists but cannot be read (the error readAsksForWrite threw). */
function troubleText(e) {
  const what = e?.asksTrouble ?? `cannot be read (${e?.code ?? 'error'})`;
  return `${ASKS_FILE} ${what}; restore it from ${ASKS_FILE}.prev (or fix it by hand)`;
}

/**
 * The saved asks ({} when the file is missing or unreadable). For reading only: a write goes through readAsksForWrite.
 * The {} for a file that exists but cannot be read carries the reason under ASKS_BROKEN (not enumerable, so every caller
 * that lists the records sees none, as before).
 */
function readAsks(folder) {
  try {
    return readAsksForWrite(folder);
  } catch (e) {
    return Object.defineProperty({}, ASKS_BROKEN, { value: troubleText(e), enumerable: false });
  }
}

/** Null when the asks file is missing or reads, else why it cannot be read and what to do (AUTO-2b, L2). */
function asksTrouble(folder) {
  try {
    readAsksForWrite(folder);
    return null;
  } catch (e) {
    return troubleText(e);
  }
}

/**
 * The saved asks for a write: {} only when the file is missing. A file that exists but does not parse (or is not an
 * object) throws, so updateAsks never overwrites the records (and their final statuses) with an empty set (SEC-L2).
 */
function readAsksForWrite(folder) {
  let text;
  try {
    text = fs.readFileSync(path.join(folder, ASKS_FILE), 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return {};
    throw e;
  }
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw Object.assign(new Error(`${ASKS_FILE} does not parse; not overwritten (restore it from ${ASKS_FILE}.prev or fix it by hand)`), {
      asksTrouble: 'does not parse',
    });
  }
  if (!j || typeof j !== 'object' || Array.isArray(j))
    throw Object.assign(new Error(`${ASKS_FILE} is not an object; not overwritten`), { asksTrouble: 'is not an object' });
  return j;
}

/**
 * The asks to write, given what is on disk: a record is never dropped, and a record that left "queued" (running,
 * applied, failed, skipped, refused, approved) keeps its disk version whatever the caller passes (no replay). Pure.
 */
function keepFinal(disk, next) {
  const out = { ...(next ?? {}) };
  for (const [id, d] of Object.entries(disk ?? {})) {
    if (!out[id]) out[id] = d;
    else if (d?.status && d.status !== 'queued' && out[id]?.status === 'queued') out[id] = d;
  }
  return out;
}

/** Writes the asks under the store lock, merged with the disk by keepFinal. Returns what was written. */
function writeAsks(folder, asks) {
  return updateAsks(folder, () => asks);
}

/** Read, change and write the asks under the store lock (fn gets the disk version and returns the new one). */
function updateAsks(folder, fn, waitMs = LOCK_WAIT_MS) {
  const FB = require('./store/fileBackend.js');
  return withAsksLock(
    folder,
    () => {
      const disk = readAsksForWrite(folder);
      const next = keepFinal(disk, fn(JSON.parse(JSON.stringify(disk))));
      FB.writeJson(path.join(folder, ASKS_FILE), next, { backup: 'prev' });
      return next;
    },
    waitMs,
  );
}

/** The ids the queue already holds a question or an answer for (never handed out again, SEC-H2). */
function queueIds(queue) {
  return [...Object.keys(queue?.question ?? {}), ...Object.keys(queue?.resolutions ?? {}), ...(Array.isArray(queue?.resolved) ? queue.resolved : [])];
}

/** The next free id: ask-<highest + 1> over the asks and every id the queue knows. */
function nextId(asks, taken = []) {
  let n = 0;
  for (const id of [...Object.keys(asks ?? {}), ...taken]) {
    const m = ID_RE.exec(String(id));
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `ask-${n + 1}`;
}

/** The track tips of a record as one stable text: sorted by task, so the order they were taken in never matters. */
const tipsText = (tips) =>
  tips && typeof tips === 'object'
    ? Object.keys(tips)
        .sort()
        .map((k) => `${k}=${tips[k] ?? ''}`)
        .join('\n')
    : '';

/**
 * Owner-only access to the key file, as far as the platform allows. POSIX: the file is made with mode 0600 (open's
 * mode, the umask can only narrow it). Windows ignores that mode and the file inherits the folder's ACL (often
 * "Authenticated Users: Modify"), so the inherited entries are removed and only the current user keeps full control
 * (icacls; it changes nothing when the account does not resolve). Best effort: the key still works when it fails.
 */
function restrictKeyFile(file, platform = process.platform) {
  if (platform !== 'win32') return;
  const user = os.userInfo().username;
  const account = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
  require('node:child_process').spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${account}:F`], { timeout: 10_000, windowsHide: true, stdio: 'ignore' });
}

/**
 * The key of the bind (AUTO-2c): <folder>/away-bind.key, 32 random bytes as hex, made once (exclusive create, under
 * the asks lock when queueAsk makes it) with owner-only access (restrictKeyFile). It lives outside the asks file and
 * outside the worktrees (the queue data folder), and the guards close it to the file tools and to shell lines
 * (guardsFile, shellWritesFile). A file that is there but is not a key is never replaced: null, so nothing is bound or
 * run until the owner removes it (fail closed).
 * @param {string} folder the data folder
 * @param {{ create?: boolean, platform?: string, restrict?: Function }} [o] create: false for the apply side (a check
 *   never makes a key; a missing key refuses every record)
 * @returns {Buffer|null}
 */
function bindKey(folder, { create = true, platform = process.platform, restrict = restrictKeyFile } = {}) {
  if (!folder) return null;
  const file = path.join(folder, KEY_FILE);
  const read = () => {
    const t = fs.readFileSync(file, 'utf8').trim();
    return KEY_RE.test(t) ? Buffer.from(t, 'hex') : null;
  };
  try {
    return read();
  } catch (e) {
    if (e?.code !== 'ENOENT' || !create) return null;
  }
  let made = false;
  try {
    fs.mkdirSync(folder, { recursive: true });
    const fd = fs.openSync(file, 'wx', 0o600);
    made = true;
    try {
      fs.writeSync(fd, `${crypto.randomBytes(32).toString('hex')}\n`);
    } finally {
      fs.closeSync(fd);
    }
    try {
      restrict(file, platform);
    } catch {
      // error-ignored: the key works with the folder's access; the doc comment of restrictKeyFile says best effort
    }
  } catch (e) {
    if (e?.code !== 'EEXIST') return null;
  }
  let key;
  try {
    key = read();
  } catch {
    return null;
  }
  // A new key starts its spent record (AUTO-2d), with every id known now spent: none can verify with this key anyway.
  if (made && key) {
    try {
      writeSpent(folder, key, readSpent(folder, key));
    } catch {
      // error-ignored: without the record the next queueAsk or claim rebuilds it the same way (readSpent, fail closed)
    }
  }
  return key;
}

/**
 * The check that binds a record: a keyed MAC (HMAC-SHA256 with bindKey, AUTO-2c) of tool, folder, the exact line, the
 * guard's reason (apply re-assesses against it) and the sorted track tips (apply compares them), so a change to any
 * of them breaks the bind (SEC-M1), and nobody without the key can make a bind for a changed record. 16 hex characters,
 * as before: the owner sees the same check in the question. Throws without a key.
 * @param {object} rec @param {Buffer} key
 */
function bindOf(rec, key) {
  if (!Buffer.isBuffer(key) || key.length < 32) throw new Error(`away mode: no bind key (${KEY_FILE})`);
  const parts = [rec?.tool, rec?.cwd, rec?.command, rec?.reason].map((x) => String(x ?? ''));
  return crypto
    .createHmac('sha256', key)
    .update(`${parts.join('\0')}\0${tipsText(rec?.tips)}`)
    .digest('hex')
    .slice(0, 16);
}

/** Does the record's bind verify with this key? false without a key or a bind. Compared in constant time. */
function bindHolds(rec, key) {
  if (!Buffer.isBuffer(key) || typeof rec?.bind !== 'string') return false;
  const want = Buffer.from(bindOf(rec, key));
  const got = Buffer.from(rec.bind);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---- The spent record (AUTO-2d) -------------------------------------------------------------------------------------
// The bind covers the line, not the status, and the asks file can be written or put back (its .prev holds the record
// as it was before the claim). So the ids claim handed out are kept apart: <dataFolder>/away-bind.spent,
// { floor, ids, seal }, where an id is spent when it is in ids or its number is at most floor, and seal is an HMAC with
// the bind key (so nobody without the key makes a record that verifies). It is written whole, under the asks lock, with
// no .prev copy (nothing to put back), and closed to the file tools and the shell like the key (guardsFile,
// shellWritesFile). A record that is missing, does not parse or does not verify is rebuilt with floor = the highest id
// the asks file or the queue knows: every id that may have run counts as spent (fail closed). The price: a line queued
// but not yet applied when that happens is refused once and queued again, as with a record bound before AUTO-2c.

/** The number of an ask-<n> id, or 0. */
const idNumber = (id) => {
  const m = ID_RE.exec(String(id ?? ''));
  return m ? Number(m[1]) : 0;
};

/** The seal of a spent record: HMAC-SHA256 with the bind key, over its own label, the floor and the sorted ids. */
function spentSeal(key, floor, ids) {
  return crypto.createHmac('sha256', key).update(`away-spent\0${floor}\0${[...ids].sort().join('\n')}`).digest('hex');
}

/**
 * The spent record as it is now. Never throws.
 * @param {string} folder @param {Buffer} key the bind key
 * @param {{ asks?: object, queue?: object|null }} [o] what the floor of a rebuilt record is taken from (default: read)
 * @returns {{ floor: number, ids: string[], rebuilt: boolean }} rebuilt: missing or not verified, so write it
 */
function readSpent(folder, key, { asks, queue } = {}) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, SPENT_FILE), 'utf8'));
    const floor = j?.floor;
    const ids = j?.ids;
    if (Number.isSafeInteger(floor) && floor >= 0 && Array.isArray(ids) && ids.every((x) => typeof x === 'string' && ID_RE.test(x)) && typeof j.seal === 'string') {
      const want = Buffer.from(spentSeal(key, floor, ids));
      const got = Buffer.from(j.seal);
      if (got.length === want.length && crypto.timingSafeEqual(got, want)) return { floor, ids: [...ids], rebuilt: false };
    }
  } catch {
    // error-ignored: a missing or broken record is rebuilt below, with every known id spent (fail closed)
  }
  let floor = 0;
  for (const id of [...Object.keys(asks ?? readAsks(folder)), ...queueIds(queue === undefined ? readQueue(folder) : queue)]) floor = Math.max(floor, idNumber(id));
  return { floor, ids: [], rebuilt: true };
}

/** Writes the spent record whole (no .prev). Throws when the write fails, so the caller's claim fails closed. */
function writeSpent(folder, key, { floor, ids }) {
  const sorted = [...new Set(ids)].sort((a, b) => idNumber(a) - idNumber(b));
  require('./store/fileBackend.js').writeJson(path.join(folder, SPENT_FILE), { floor, ids: sorted, seal: spentSeal(key, floor, sorted) });
}

/** Is this id spent (in ids, or at most floor)? Pure. */
const isSpent = (spent, id) => spent.ids.includes(id) || idNumber(id) <= spent.floor;

/**
 * The open entry for this exact line (same command, tool and folder, record still bound with this key), or null.
 * AUD-B3-4 (B10): a record the owner has already answered (its id in the queue's resolved or resolutions, apply not yet
 * run) or whose id clashed with another question (question 'conflict') is not open: the line gets a new id, so the ask
 * is neither invisible nor re-registered into the same clash on every retry.
 * @param {object|null} [queue] queue.json (resolved, resolutions); null skips that check
 */
function openFor(asks, command, tool = 'Bash', cwd = '', key = null, queue = null) {
  const same = (r) => r.command === command && String(r.tool ?? '') === String(tool ?? 'Bash') && String(r.cwd ?? '') === String(cwd ?? '');
  const answered = new Set([...Object.keys(queue?.resolutions ?? {}), ...(Array.isArray(queue?.resolved) ? queue.resolved : [])]);
  for (const [id, r] of Object.entries(asks ?? {}))
    if (r?.status === 'queued' && r.question !== 'conflict' && !answered.has(id) && same(r) && bindHolds(r, key)) return id;
  return null;
}

/** The board's key as a header or as the key link (#key=..., what --key-file holds). */
const BOARD_KEY = /x-queue-key|[#&?]key=[A-Za-z0-9_-]{16,}/i;

/**
 * True when a text holds the board's key (an X-Queue-Key header or the key link) or one of the project's secret values
 * (lib/secretLiterals.js, the main tree's .env values). Such a line is never queued: queue.json and the board would
 * show it (SEC-M3). The key patterns always run; an error reading the values counts as no literal. External review
 * B3: the project's secret patterns run too (lib/askBundle.js redact: provider tokens such as ghp_, sk-..., a Bearer
 * value, private keys and the generic password/token rule), so a token typed into a line is never stored either.
 * @param {string} text @param {{ literals?: string[] }} [o] literals: the values (tests); default the process's own
 */
function holdsSecret(text, { literals } = {}) {
  const s = String(text ?? '');
  if (!s) return false;
  if (BOARD_KEY.test(s)) return true;
  try {
    if (require('./secretLiterals.js').redactLiterals(s, literals).count > 0) return true;
  } catch {
    // error-ignored: an error reading the values counts as no literal; the patterns below still run
  }
  try {
    return require('./askBundle.js').redact(s).count > 0;
  } catch {
    return false;
  }
}

const cut = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The category of the question: an override or a GitHub write is a security choice, a push a technical one. */
const categoryOf = (rule) => (/^(override|outbound)/.test(String(rule ?? '')) ? 'security' : 'technical');

/** The text of the question: the folder, the check and the exact line. apply runs only when the text is exactly this. */
const questionText = (rec) =>
  `Run this ${rec.tool === 'Write' ? 'write' : 'line'} from the main session (queued while you were away, rule ${rec.rule}, ` +
  `in ${rec.cwd || '?'}, check ${rec.bind ?? '-'})? ${rec.command}`;

/**
 * The owner question for one queued line, in the card's fields (lib/logic/questions.js setQuestion, strict).
 * @param {string} id @param {{ command: string, tool: string, rule: string, tasks?: string[], cwd: string, why?: string, description?: string }} rec
 */
function questionFor(id, rec) {
  const own = rec.description ? ` The orchestrator's own words: ${cut(rec.description, 160)}.` : '';
  const tasks = rec.tasks?.length ? ` Tasks: ${rec.tasks.join(', ')}.` : '';
  return {
    [id]: {
      type: 'question',
      text: questionText(rec),
      category: categoryOf(rec.rule),
      context: cut(`The guard would have asked: ${rec.why ?? rec.rule}.${tasks}${own}`, 600),
      recommendation: RUN,
      choices: [RUN, LEAVE],
      if_yes: cut(`ravenseat away apply --by owner checks it with the guard again and runs it once, outside Claude Code, in ${rec.cwd}.`, 300),
      if_no: 'Nothing runs; the orchestrator works on without it.',
      source: 'away mode (approvals.mode, ravenseat away)',
    },
  };
}

/** Registers the question through the queue CLI (its lock, archive and snapshot). true when it worked. */
function registerQuestion(question, { cwd = process.cwd(), env = process.env, folder = null } = {}) {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-away-'));
    const file = path.join(dir, 'question.json');
    fs.writeFileSync(file, JSON.stringify(question));
    const r = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'queue.mjs'), 'question', '--file', file], {
      cwd,
      // The same data folder as the record, whatever the folder the line ran in.
      env: folder ? { ...env, QUEUE_FOLDER: folder } : env,
      encoding: 'utf8',
      timeout: REGISTER_TIMEOUT_MS,
      windowsHide: true,
    });
    return r.status === 0;
  } catch {
    return false;
  } finally {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // error-ignored: a temp file left behind
      }
    }
  }
}

/** Sets the record's question flag: true (registered), false (failed, retried when the line is queued again), "conflict". */
function markQuestion(folder, id, value) {
  updateAsks(
    folder,
    (asks) => {
      if (asks[id]) asks[id] = { ...asks[id], question: value };
      return asks;
    },
    10_000,
  );
}

/**
 * Registers the question of one queued record, create-only: an id the queue already holds is never overwritten (it is
 * ours only when its text is exactly this record's). Runs in the detached child, or inline with a test's register.
 * @returns {boolean} registered
 */
function registerNow(folder, id, { register = registerQuestion, cwd = process.cwd() } = {}) {
  const rec = readAsks(folder)[id];
  if (!rec || rec.status !== 'queued' || rec.question === true) return rec?.question === true;
  const q = readQueue(folder);
  const have = q?.question?.[id];
  let value;
  if (have && have.text === questionText(rec).trim()) value = true;
  else if (have || q?.resolutions?.[id] || (q?.resolved ?? []).includes(id)) value = 'conflict';
  else value = register(questionFor(id, rec), { cwd, folder }) === true;
  markQuestion(folder, id, value);
  return value === true;
}

/** Starts the detached child that registers the question; the hook does not wait for it. */
function spawnRegister(folder, id, { cwd = process.cwd(), env = process.env } = {}) {
  // WINHIDE-3: this file runs as its own entry (--register) with no hide default installed: hiddenStart passes the preload on.
  const c = require('node:child_process').spawn(process.execPath, [__filename, '--register', folder, id], require('./hideWindows.cjs').hiddenStart({
    cwd,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }));
  c.on('error', () => {
    // error-ignored: the record stays question:false; the same line queued again tries once more
  });
  c.unref();
  return true;
}

/**
 * Queues one line: reuses the open entry for the same line, else writes ask-<n> and registers its question (a detached
 * child, unless a test passes register). Never throws: on any error it returns { id: null } and the hook still denies.
 * @param {{ folder: string, command: string, tool?: string, rule?: string, tasks?: string[], cwd?: string, why?: string,
 *   description?: string, reason?: string, tips?: Record<string, string|null>, now?: Date, register?: Function|null }} x
 *   reason: the guard's whole ask text, compared again by apply (reassess); tips: each named track branch's tip
 * @returns {{ id: string|null, reused: boolean, registered: boolean }}
 */
function queueAsk({ folder, command, tool, rule, tasks = [], cwd, why, description, reason, tips, now = new Date(), register = null }) {
  try {
    let out = null;
    updateAsks(folder, (asks) => {
      // Made here, under the asks lock, the first time (bindKey); no key means nothing is queued (the hook still denies).
      const key = bindKey(folder);
      if (!key) throw new Error(`away mode: ${KEY_FILE} is not a key`);
      const queue = readQueue(folder);
      const open = openFor(asks, command, tool ?? 'Bash', cwd ?? '', key, queue);
      if (open) {
        out = { id: open, reused: true, registered: asks[open].question === true };
        return asks;
      }
      // A spent id is never handed out again (AUTO-2d), even when the asks file and its question are gone; a missing
      // record is written now, so its floor is set before a new id exists.
      const spent = readSpent(folder, key, { asks, queue });
      if (spent.rebuilt) writeSpent(folder, key, spent);
      const id = nextId(asks, [...queueIds(queue), ...spent.ids, `ask-${spent.floor}`]);
      const rec = { command: String(command), tool: String(tool ?? 'Bash'), rule: String(rule ?? 'other'), tasks, cwd: String(cwd ?? ''), at: now.toISOString() };
      if (why) rec.why = cut(why, 400);
      if (description) rec.description = cut(description, 160);
      if (reason) rec.reason = String(reason);
      if (tips && Object.keys(tips).length) rec.tips = tips;
      rec.bind = bindOf(rec, key);
      asks[id] = { ...rec, status: 'queued', question: false };
      out = { id, reused: false, registered: false };
      return asks;
    });
    // A question that was never registered (the child failed) is tried again when the same line comes back.
    if (out.registered) return out;
    if (typeof register === 'function') return { ...out, registered: registerNow(folder, out.id, { register, cwd: process.cwd() }) };
    spawnRegister(folder, out.id);
    return out;
  } catch {
    return { id: null, reused: false, registered: false };
  }
}

// ---- The apply round -----------------------------------------------------------------------------------------------

/**
 * What one apply round does with the queued asks. Pure.
 * @param {Record<string, object>} asks @param {object} queue (question, resolved, resolutions)
 * @param {string[]} [only] the ids asked for (empty: all)
 * @param {{ key?: Buffer|null }} [o] key: the bind key to verify each record with (bindKey(folder, { create: false })).
 *   Left out, the plan does not verify binds: claim always does, under the lock, right before a record runs, and marks
 *   a record that does not verify refused (cli/away.mjs runs nothing that claim did not return).
 * @returns {{ run: string[], skip: string[], wait: string[], refuse: { id: string, why: string }[] }}
 */
function applyPlan(asks, queue, only = [], { key } = {}) {
  const out = { run: [], skip: [], wait: [], refuse: [] };
  // AUTO-2b (L2): a file that cannot be read is named (cli/away.mjs prints each refusal), never "No queued asks".
  const broken = asks?.[ASKS_BROKEN];
  if (broken) out.refuse.push({ id: ASKS_FILE, why: `${broken.slice(ASKS_FILE.length + 1)}, then run apply again` });
  for (const [id, r] of Object.entries(asks ?? {})) {
    if (!ID_RE.test(id)) continue; // only this module's ids (SEC-M2)
    if (only.length && !only.includes(id)) continue;
    if (r?.status !== 'queued') continue;
    const res = queue?.resolutions?.[id];
    if (!res || !(queue?.resolved ?? []).includes(id)) {
      out.wait.push(id);
      continue;
    }
    const answer = String(res.answer ?? '');
    if (answer.startsWith(LEAVE)) {
      out.skip.push(id);
      continue;
    }
    const why = refusal(r, res, queue?.question?.[id], answer, key);
    if (why) out.refuse.push({ id, why });
    else out.run.push(id);
  }
  return out;
}

/**
 * Why a "Run it" may not run this record, or null. key: the bind key (null: missing, refuses); undefined skips the
 * bind check (applyPlan without a key only; claim always passes one).
 */
function refusal(r, res, question, answer, key) {
  if (!answer.startsWith(RUN)) return 'the answer is not "Run it" or "Leave it"';
  if (!isOwnerBy(res.by)) return 'not answered by the owner (--by owner or the board)';
  if (key === null) return `the bind key (${KEY_FILE} in the data folder) is missing or not a key, so no record can be checked; queue the line again`;
  if (key !== undefined && !bindHolds(r, key))
    return 'the record no longer matches the line it was queued with (its keyed check does not verify; a line queued before the keyed check is queued again when it comes back)';
  if (String(question?.text ?? '') !== questionText(r).trim()) return 'the question is not the one registered for this line';
  const at = Date.parse(String(r.at ?? ''));
  const time = Date.parse(String(res.time ?? ''));
  if (!(Number.isFinite(at) && Number.isFinite(time) && time > at)) return 'the answer is older than the queued line (an earlier ask with the same id)';
  return null;
}

/**
 * Claims one queued record for this round (status running) under the lock, after running the same checks as applyPlan
 * on the record as it is NOW (REV-H1: the record claim returns is the one that runs, so a record rewritten between the
 * plan and the claim is checked, not trusted). A record that fails them is marked refused under the same lock.
 * @param {string} folder @param {string} id @param {string} by
 * @param {{ queue?: object, now?: Date }} [o] queue: the queue to check the answer in (default: read now)
 * @returns {{ rec: object|null, why: string|null }} rec: the claimed record; why: the refusal (rec null), or null
 *   with rec null when the record was not queued (another round has it)
 */
function claim(folder, id, by, { queue, now = new Date() } = {}) {
  let got = null;
  let why = null;
  const q = queue ?? readQueue(folder);
  updateAsks(
    folder,
    (asks) => {
      const r = asks[id];
      if (r?.status !== 'queued') return asks;
      const done = { done_at: now.toISOString(), done_by: String(by).trim().slice(0, 40) };
      const res = q?.resolutions?.[id];
      if (!res || !(q?.resolved ?? []).includes(id)) {
        why = 'not answered (any more)'; // stays queued
        return asks;
      }
      // The key as it is now; apply never makes one (a missing key refuses every record).
      const key = bindKey(folder, { create: false });
      // AUTO-2d: an id claim handed out once never runs again, whatever status the asks file shows now (set back to
      // queued, or an older copy put back). The spent record is kept apart from the asks file (readSpent).
      const spent = key ? readSpent(folder, key, { asks, queue: q }) : null;
      why =
        spent && isSpent(spent, id)
          ? `already run once (${SPENT_FILE} holds it; a record set back to queued never runs again; queue the line again)`
          : refusal(r, res, q?.question?.[id], String(res.answer ?? ''), key);
      if (why) {
        try {
          if (spent?.rebuilt) writeSpent(folder, key, spent);
        } catch {
          // error-ignored: nothing runs here; the next claim rebuilds the same record (readSpent, fail closed)
        }
        asks[id] = { ...r, status: 'refused', ...done, note: cut(why, 300) };
        return asks;
      }
      // Spent before the claim is written: when this write fails nothing runs, and when the asks write after it fails
      // the id stays spent (fail closed).
      writeSpent(folder, key, { floor: spent.floor, ids: [...spent.ids, id] });
      asks[id] = { ...r, status: 'running', ...done };
      got = asks[id];
      return asks;
    },
    10_000,
  );
  return { rec: got, why };
}

/** Sets the final status of one record (applied, failed, skipped, refused, approved), with a short note. */
function finish(folder, id, status, by, note = null, now = new Date()) {
  updateAsks(
    folder,
    (asks) => {
      if (!asks[id]) return asks;
      asks[id] = { ...asks[id], status, done_at: now.toISOString(), done_by: String(by).trim().slice(0, 40), ...(note ? { note: cut(note, 300) } : {}) };
      return asks;
    },
    10_000,
  );
}

/** The first track branch the line names whose tip moved since it was queued, or null (REV-H1). */
function movedTip(rec, { prefix = 'queue/', gitTip } = {}) {
  const tipOf =
    gitTip ??
    ((task) => {
      const r = require('node:child_process').spawnSync('git', ['rev-parse', '-q', '--verify', `refs/heads/${prefix}${task}`], {
        cwd: rec.cwd || process.cwd(),
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
      });
      return r.status === 0 ? r.stdout.trim() || null : null;
    });
  for (const [task, tip] of Object.entries(rec.tips ?? {})) if ((tipOf(task) ?? null) !== (tip ?? null)) return task;
  return null;
}

/**
 * Re-assesses a queued line with the push guard, as the main session at home, right before it runs (REV-H1): a line
 * the guard now denies, or asks something else about (a moved merge tip, another rule), is not run. The same ask the
 * owner answered, or no finding at all, lets it run. `client` is the adapter that builds the payload and reads the answer
 * (HN-3b, form P: a bridge passes its own; default: the hook surface client, lib/clients/hookSurface.js hookClient,
 * HN-10, the format hook-push-guard.mjs reads). One without hooks cannot check: not run.
 * @returns {{ ok: boolean, why?: string }}
 */
function reassess(rec, { env = process.env, hook = path.join(__dirname, '..', 'hook-push-guard.mjs'), timeoutMs = 30_000, client } = {}) {
  const cwd = rec.cwd || process.cwd();
  // The payload and the answer go through the client adapter (lib/clients/claude/hookInput.js, coupling gate).
  const HK = (client ?? require('./clients/hookSurface.js').hookClient())?.hooks;
  if (!HK || typeof HK.toolCall !== 'function') return { ok: false, why: 'the guard could not check it again' };
  const payload = HK.toolCall({ session: 'away-apply', tool: rec.tool || 'Bash', input: { command: rec.command }, cwd });
  const r = require('node:child_process').spawnSync(process.execPath, [hook], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...env, [REASSESS_ENV]: '1' },
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return { ok: false, why: 'the guard could not check it again' };
  let h = {};
  try {
    h = HK.decisionOf(String(r.stdout ?? '').trim() ? JSON.parse(r.stdout) : {});
  } catch {
    return { ok: false, why: "the guard's answer could not be read" };
  }
  const decision = h.decision;
  const reason = String(h.reason ?? '');
  if (!decision || decision === 'allow') return { ok: true };
  if (decision === 'ask' && rec.reason && reason.startsWith(`push-guard: ${rec.reason}`)) return { ok: true };
  if (decision === 'ask') return { ok: false, why: `the guard asks something else now: ${cut(reason, 240)}` };
  return { ok: false, why: `the guard now denies it: ${cut(reason, 240)}` };
}

const GIT_BASH_DEFAULT = 'C:\\Program Files\\Git\\bin\\bash.exe';
/** Under Windows' own folder: System32\bash.exe is the WSL stub, which exits 1 without a distro. Never picked. */
const isWindowsStub = (p) => /[\\/](?:system32|sysnative|syswow64)[\\/]/i.test(String(p)) || /^[a-z]:[\\/]windows[\\/]/i.test(String(p));

/**
 * Git Bash on Windows. A bare `bash.exe` resolves to the WSL stub in System32, so the file is found by path:
 * SHELL when it is a Windows path that exists outside Windows' folder, then `<git root>\bin\bash.exe` from
 * `git --exec-path`, then the standard install folder.
 * @param {{ env?: NodeJS.ProcessEnv, exists?: (p: string) => boolean, gitExecPath?: () => string|null }} [io]
 */
function gitBashPath({ env = process.env, exists = (p) => fs.existsSync(p), gitExecPath } = {}) {
  const usable = (p) => !!p && path.win32.isAbsolute(p) && /^[a-z]:/i.test(p) && !isWindowsStub(p) && exists(p);
  const sh = String(env.SHELL ?? '').trim();
  if (/bash(?:\.exe)?$/i.test(sh) && usable(sh)) return sh;
  const execPath = (gitExecPath ?? (() => {
    const r = require('node:child_process').spawnSync('git', ['--exec-path'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
    return r.status === 0 ? String(r.stdout ?? '').trim() : null;
  }))();
  if (execPath) {
    // <root>\mingw64\libexec\git-core (or <root>\libexec\git-core): walk up to the folder that holds bin\bash.exe.
    let dir = path.win32.normalize(execPath);
    for (let i = 0; i < 4; i++) {
      const candidate = path.win32.join(dir, 'bin', 'bash.exe');
      if (usable(candidate)) return candidate;
      const up = path.win32.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  const programFiles = env.ProgramW6432 || env.ProgramFiles;
  if (programFiles) {
    const candidate = path.win32.join(programFiles, 'Git', 'bin', 'bash.exe');
    if (usable(candidate)) return candidate;
  }
  return GIT_BASH_DEFAULT;
}

/**
 * The shell that runs a queued line: the PowerShell tool's lines in PowerShell, the rest in sh (Git Bash on Windows,
 * found by gitBashPath, never the System32 WSL stub).
 */
function shellFor(tool, platform = process.platform, io = {}) {
  if (tool === 'PowerShell') return { file: platform === 'win32' ? 'powershell.exe' : 'pwsh', args: ['-NoProfile', '-NonInteractive', '-Command'] };
  return { file: platform === 'win32' ? gitBashPath(io) : 'sh', args: ['-c'] };
}

/**
 * For a main-session hook that is about to answer "ask": null when the owner is at home (the ask stays), else the
 * `away` option of lib/approvalAsk.js forMode, with the line queued. Never throws (an error keeps the ask).
 * @param {{ cfg: object, folder: string, finding: { rule?: string, reason?: string }, command: string, tool?: string,
 *   cwd?: string, description?: string, tipOf?: (task: string) => string|null, now?: Date, register?: Function }} x
 */
function hookAway({ cfg, folder, finding, command, tool, cwd, description, tipOf, now = new Date(), register }) {
  try {
    // apply's own re-assessment (reassess): answer as at home, never queue the line again.
    if (process.env[REASSESS_ENV] === '1') return null;
    if (!folder || !awayFor(cfg, folder, now.getTime()).on) return null;
    if (answersAsks(command)) return { id: null, answers: true };
    // A key or secret value is never copied into queued-asks.json, queue.json or the board (SEC-M3): deny, no record.
    if ([command, description, finding?.reason].some((t) => holdsSecret(t))) return { id: null, secret: true };
    const tasks = require('./approvalAsk.js').taskIdsOf(command);
    const why = String(finding?.reason ?? '').replace(/^Approval:\s*/, '').split(' Say yes only')[0];
    const tips = {};
    if (typeof tipOf === 'function') for (const t of tasks) tips[t] = tipOf(t) ?? null;
    const q = queueAsk({ folder, command, tool, rule: finding?.rule, tasks, cwd, why, description, reason: finding?.reason, tips, now, ...(register ? { register } : {}) });
    return { id: q.id };
  } catch {
    return null;
  }
}

/**
 * One line for status and doctor: the mode, the switch and the open asks. broken: why the asks file cannot be read
 * (asksTrouble), else null; then the text names the file instead of a count (AUTO-2b, L2).
 */
function summary(cfg, folder, now = Date.now()) {
  const a = awayFor(cfg, folder, now);
  const asks = readAsks(folder);
  const broken = asks[ASKS_BROKEN] ?? null;
  const queued = Object.values(asks).filter((r) => r?.status === 'queued');
  const open = queued.length;
  const loose = queued.filter((r) => r?.question !== true).length;
  const state = a.on ? `away (${{ switch: 'ravenseat away on', mode: 'approvals.mode queue', night: 'night window' }[a.why]})` : 'at home';
  const extra = loose ? `, ${loose} without an owner question yet` : '';
  const asksText = broken ? `${broken}: the queued asks cannot be counted` : `${open} queued ask(s) open${extra}`;
  return { ...a, open, loose, broken, text: `approvals.mode ${a.mode}, ${state}, ${asksText}` };
}

module.exports = {
  MODES,
  STATE_FILE,
  ASKS_FILE,
  KEY_FILE,
  SPENT_FILE,
  RUN,
  LEAVE,
  REASSESS_ENV,
  modeOf,
  isOwnerBy,
  readState,
  writeState,
  awayNow,
  awayFor,
  answersAsks,
  guardsFile,
  shellWritesFile,
  guardedReason,
  ASKS_BROKEN,
  readAsks,
  readAsksForWrite,
  asksTrouble,
  holdsSecret,
  keepFinal,
  writeAsks,
  updateAsks,
  queueIds,
  nextId,
  bindKey,
  bindOf,
  bindHolds,
  readSpent,
  openFor,
  questionFor,
  questionText,
  registerQuestion,
  registerNow,
  queueAsk,
  applyPlan,
  claim,
  finish,
  movedTip,
  reassess,
  hookAway,
  shellFor,
  gitBashPath,
  summary,
};

// The detached child of queueAsk: `node awayMode.js --register <folder> <id>`.
if (require.main === module && process.argv[2] === '--register') {
  try {
    registerNow(process.argv[3], process.argv[4]);
  } catch {
    // error-ignored: the record stays question:false; the same line queued again tries once more
  }
}

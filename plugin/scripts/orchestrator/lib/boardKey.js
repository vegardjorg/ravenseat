// =============================================================
// lib/boardKey.js: the board's access key by the setting board.key (BOARD-KEY-1, owner decision 12.12).
//
// WHY: the board already checks Host (DNS rebinding) and Origin on every write (queue-board.mjs), so the key only
// guards against local processes, in practice an agent acting as the owner on the board. A new key on every start
// broke every open tab after a restart. board.key picks:
//   persistent (default)  the key is kept in <dataFolder>/board.key (store family 'board-key', track-denied: the write
//                         guard refuses an agent's write; the read guard and the push guard refuse an agent's Read,
//                         Grep and shell read of this one file in every guards.secretReads mode, lib/secretReads.js)
//                         and reused on the next start, so open tabs keep working
//   session               a new key on every start, as before
//   off                   no key: any local process can act as the owner on the board (doctor WARN). Host and Origin
//                         checks stay on in every mode
// A start with session or off deletes a stored key and says so, so a leaked one does not come back with persistent. To change a
// stored key: delete the file (or start once with session) and restart the board; every open tab needs the new link.
// A stored key that does not have the key's shape is replaced. When the file cannot be written the board still runs
// with the new key for this run (source 'unsaved').
//
// Used by: queue-board.mjs (the key at start, the request check), cli/doctor.mjs (the off WARN).
// Tested in: tests/orchestrator/lib/__tests__/queueBoardKey.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MODES = Object.freeze(['persistent', 'session', 'off']);
const DEFAULT_MODE = 'persistent';
/** The key's file name in the data folder, from the register (lib/store/families.js, family 'board-key'). */
const FILE = require('./store/families.js').family('board-key').file;
/** 24 random bytes in base64url: 32 characters of [A-Za-z0-9_-] (what the page's getKey takes from the link). */
const KEY_SHAPE = /^[A-Za-z0-9_-]{32}$/;

/** The setting: one of MODES; anything missing or malformed reads as the default (persistent). */
function modeOf(cfg) {
  const m = cfg?.board?.key;
  return MODES.includes(m) ? m : DEFAULT_MODE;
}

/** A new random key. */
const freshKey = () => crypto.randomBytes(24).toString('base64url');

/** The key file in a data folder. */
const keyPath = (folder) => path.join(folder, FILE);

/** The stored key, or null when there is none or it does not have the key's shape. */
function readStored(folder, fsm = fs) {
  try {
    const text = String(fsm.readFileSync(keyPath(folder), 'utf8')).trim();
    return KEY_SHAPE.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * Keeps a new key. A missing file is created exclusively (wx), so two boards starting at once end with one key: the
 * loser reads the winner's. A file that exists but holds no valid key is replaced with an atomic write (fileBackend.writeText).
 * Returns the key in the file afterwards. Throws when the folder cannot be written.
 */
function storeKey(folder, key, fsm = fs) {
  fsm.mkdirSync(folder, { recursive: true });
  const file = keyPath(folder);
  try {
    fsm.writeFileSync(file, `${key}\n`, { flag: 'wx', mode: 0o600 });
    return key;
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
  }
  const other = readStored(folder, fsm);
  if (other) return other;
  // A tmp write and a rename (lib/store/fileBackend.js writeText removes the tmp when the rename fails).
  require('./store/fileBackend.js').writeText(file, `${key}\n`, { fs: fsm, mkdir: false, mode: 0o600 });
  return key;
}

/** Deletes the stored key (session and off do not use it). True when there was one and it is gone. */
function dropStored(folder, fsm = fs) {
  try {
    fsm.rmSync(keyPath(folder));
    return true;
  } catch {
    // error-ignored: no file (the usual case), or one that cannot be deleted (locked, read-only folder), which never stops
    // the board; the next start tries again
    return false;
  }
}

/** The start line that says the stored key was deleted, or null when none was. */
function droppedLine({ mode, dropped } = {}) {
  if (!dropped) return null;
  return `board.key is ${mode}: the stored board key was deleted. The next start with persistent makes a new one, and open tabs then need the new link.`;
}

/**
 * The key for this run of the board.
 * @param {object} cfg the configuration (queueConfig.config())
 * @param {string} folder the real data folder (never the demo folder)
 * @returns {{ mode: string, key: string|null, source: 'stored'|'new'|'unsaved'|'session'|'off', dropped?: true }}
 *   dropped: this start deleted a stored key (droppedLine says so)
 */
function boardKey(cfg, folder, fsm = fs) {
  const mode = modeOf(cfg);
  const gone = mode !== 'persistent' && dropStored(folder, fsm) ? { dropped: true } : {};
  if (mode === 'off') return { mode, key: null, source: 'off', ...gone };
  if (mode === 'session') return { mode, key: freshKey(), source: 'session', ...gone };
  const stored = readStored(folder, fsm);
  if (stored) return { mode, key: stored, source: 'stored' };
  const key = freshKey();
  try {
    const kept = storeKey(folder, key, fsm);
    return { mode, key: kept, source: kept === key ? 'new' : 'stored' };
  } catch {
    // error-ignored: a data folder that cannot be written still gives a working board, with this run's key only.
    return { mode, key, source: 'unsaved' };
  }
}

/** Does the key a request sent match? With no key (board.key off) every request passes; else a constant-time compare. */
function keyMatches(expected, given) {
  if (expected == null) return true;
  const input = Buffer.from(String(given ?? ''));
  const answer = Buffer.from(String(expected));
  return input.length === answer.length && crypto.timingSafeEqual(input, answer);
}

/** Doctor's rows for board.key: one WARN with off, none otherwise. { status, name, message, fix } */
function doctorRows(cfg) {
  if (modeOf(cfg) !== 'off') return [];
  return [{
    status: 'WARN',
    name: 'board key',
    message: 'board.key is off: the board takes calls without a key, so any local process (an agent too) can act as the ' +
      'owner on it. Host and Origin checks stay on.',
    fix: 'ravenseat settings set board.key persistent (open tabs keep working after a restart), then restart the board',
  }];
}

module.exports = { MODES, DEFAULT_MODE, FILE, KEY_SHAPE, modeOf, freshKey, keyPath, readStored, storeKey, boardKey, droppedLine, keyMatches, doctorRows };

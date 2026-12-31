// =============================================================
// queue-board/data/backup.mjs: the backup for the board, the part `backup` of GET /api/state, and the board's start of a
// backup that is due.
//
// Every rule is lib/backup.js: this module reads its status and calls its startDue. What cannot be read is an `error` or a
// `problem` with the reason, never an old or a good result. In demo mode nothing of this project is read or started.
//
// Used by: queue-board/data/state.mjs, queue-board.mjs (the timer). Tested in: lib/__tests__/boardBackup.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../../lib/backup.js');
const { parseJson } = require('../../lib/stateFile.js');

/** How long the look for gh on PATH is kept: the state is read every few seconds. */
const GH_MS = 5 * 60_000;
const EMPTY = { on: false, problem: null, remote: null, everyHours: null, folders: [], running: false, nextTry: null, lastTry: null, lastSuccess: null, result: null, failure: null, leftOut: [], masked: [], files: null, size: null, large: false };

/** Why the saved results cannot be read, or null. lib/backup.js reads such a file as none, which would look like a new backup. */
function stateProblem(folder) {
  let text;
  try {
    text = fs.readFileSync(path.join(folder, B.STATE_FILE), 'utf8');
  } catch (e) {
    return e.code === 'ENOENT' ? null : `${B.STATE_FILE} could not be read (${e.code})`;
  }
  try {
    const s = parseJson(text);
    if (s && typeof s === 'object' && !Array.isArray(s)) return null;
  } catch {
    // said below
  }
  return `${B.STATE_FILE} is damaged`;
}

/**
 * The reader: now({ folder, demo, now }) -> the fields of EMPTY as lib/backup.js status gives them, with the size in words
 * (`size`), `error` (why the last result is not known) and `gh` (can the board offer to make the repo). Never throws.
 */
export function backupReader({ status = B.status, hasGh = () => require('../../lib/userHooks.js').onPath('gh') } = {}) {
  let gh = { at: null, found: false };
  return function now({ folder, demo, now: at = Date.now() }) {
    if (demo) return { ...EMPTY, error: null, gh: false };
    if (gh.at === null || at - gh.at >= GH_MS) gh = { at, found: hasGh() };
    try {
      const s = status({ folder });
      const shown = Object.fromEntries(Object.keys(EMPTY).map((k) => [k, s[k] ?? EMPTY[k]]));
      return { ...shown, size: s.sizeBytes ? B.sizeText(s.sizeBytes) : null, error: stateProblem(folder), gh: gh.found };
    } catch (e) {
      return { ...EMPTY, error: String(e?.message ?? e).split('\n')[0].slice(0, 200), gh: gh.found };
    }
  };
}

/** Starts a backup that is due. `carrier`: the board lives on, so it can hold one also where a host ends all a command started. */
export function startDueBackup({ demoOn, ...o }) {
  return demoOn ? { started: false, reason: 'demo' } : B.startDue({ ...o, carrier: true });
}

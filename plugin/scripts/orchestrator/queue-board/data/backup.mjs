// =============================================================
// queue-board/data/backup.mjs: the backup for the board, the part `backup` of GET /api/state, and the board's start of a
// backup that is due, and what the plugin team shares of the same folders.
//
// Every rule is lib/backup.js: this module reads its status and calls its startDue. What cannot be read is an `error` or a
// `problem` with the reason, never an old or a good result. In demo mode nothing of this project is read or started.
//
// Used by: queue-board/data/state.mjs, api/actions.mjs, queue-board.mjs (the timer). Tested in: lib/__tests__/boardBackup.test.ts.
// =============================================================
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const B = require('../../lib/backup.js');
const { parseJson } = require('../../lib/stateFile.js');

/** How long the look for gh on PATH, and for a joined team, is kept: the state is read every few seconds. */
const GH_MS = 5 * 60_000;
const TEAM_MS = 30_000;
const QUEUE_MJS = fileURLToPath(new URL('../../queue.mjs', import.meta.url));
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

// ---- The folders shared with the team (the plugin team, docs/team.md) ----
/** Is the plugin team turned on? Without it nothing is started to ask for a team. */
export function teamIsOn(hooks) {
  const UH = require('../../lib/userHooks.js');
  return Object.values(UH.readHooks({ hooks }).hooks).flat().some((e) => e.plugin === 'team') || UH.readWatchers({ hooks }).watchers.some((w) => w.name === 'team');
}

/** What `team folders` says where there is no team to share with. Any other failure is a fault to show. */
const NO_TEAM = /you have not joined a team|team has no command "folders"|team is a plugin that is off/;
/** How many files left out are kept for the page. */
const LEFT_MAX = 50;
/** One line without the characters that can change or hide what a page shows: the names come from colleagues. */
const plain = (v, max = 400) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]+/gu, ' ').trim().slice(0, max);

/**
 * The answer of `ravenseat team folders --json` for the page: null without a joined team, { problem } when it could not be
 * read, else what is shared and offered. `path` is as the command gave it, to send back; every other text is cleaned.
 */
export function teamAnswer({ ok, text }) {
  if (!ok) return NO_TEAM.test(text) ? null : { problem: plain(text.split('\n')[0]) || 'the command gave no reason' };
  try {
    const s = parseJson(text.trim().split('\n').at(-1));
    if (s.format !== 1) return { problem: 'the team plugin is of another version than this board' };
    const row = (f) => ({ path: String(f.path), name: plain(f.path), dir: f.dir !== false, files: Number(f.files) || 0 });
    return {
      problem: null,
      lastExchange: s.lastExchange ?? null,
      lastFault: s.lastFault ? plain(s.lastFault) : null,
      folders: s.folders.map((f) => ({ ...row(f), with: f.with.map((n) => plain(n)), problem: f.problem ? plain(f.problem) : null })),
      offered: s.offered.map((f) => ({ ...row(f), size: B.sizeText(Number(f.bytes) || 0), by: f.by.map((n) => plain(n)) })),
      twoVersions: s.twoVersions.map((x) => ({ path: plain(x.path), copy: plain(x.copy), by: plain(x.by) })),
      leftOut: s.leftOut.slice(0, LEFT_MAX).map((x) => ({ path: plain(x.path), why: plain(x.why) })),
    };
  } catch {
    return { problem: 'the answer of ravenseat team folders could not be read' };
  }
}

/** Runs `ravenseat team folders --json`, which uses no network. Never rejects: { ok, text }. */
function askTeam() {
  const cwd = require('../../lib/projectRoot.js').roots().main;
  return new Promise((resolve) => {
    execFile(process.execPath, [QUEUE_MJS, 'team', 'folders', '--json'], { cwd, timeout: TEAM_MS, windowsHide: true, maxBuffer: 4 << 20 }, (err, out, error) =>
      resolve({ ok: !err, text: String(err ? error || out || err.message : out).trim() }));
  });
}

/**
 * The reader: now({ folder, demo, now }) -> the fields of EMPTY as lib/backup.js status gives them, with the size in words
 * (`size`), `error` (why the last result is not known), `gh` (can the board offer to make the repo) and `team` (has the
 * project joined a team; asked in the background, so it is false until a readable answer is here). Never throws.
 */
export function backupReader({ status = B.status, hasGh = () => require('../../lib/userHooks.js').onPath('gh'), hooks = () => require('../../lib/queueConfig.js').config().hooks, ask = askTeam } = {}) {
  let gh = { at: null, found: false };
  let team = { at: null, joined: false };
  function joined(at) {
    if (!teamIsOn(hooks())) team = { at: null, joined: false };
    else if (team.at === null || at - team.at >= GH_MS) {
      const mine = (team = { at, joined: team.joined });
      ask().then((r) => {
        const t = teamAnswer(r);
        if (!t?.problem) mine.joined = t !== null; // a fault says nothing of a team, so what was known stays
      });
    }
    return team.joined;
  }
  return function now({ folder, demo, now: at = Date.now() }) {
    if (demo) return { ...EMPTY, error: null, gh: false, team: false };
    if (gh.at === null || at - gh.at >= GH_MS) gh = { at, found: hasGh() };
    try {
      const s = status({ folder });
      const shown = Object.fromEntries(Object.keys(EMPTY).map((k) => [k, s[k] ?? EMPTY[k]]));
      return { ...shown, size: s.sizeBytes ? B.sizeText(s.sizeBytes) : null, error: stateProblem(folder), gh: gh.found, team: joined(at) };
    } catch (e) {
      return { ...EMPTY, error: String(e?.message ?? e).split('\n')[0].slice(0, 200), gh: gh.found, team: team.joined };
    }
  };
}

/** Starts a backup that is due. `carrier`: the board lives on, so it can hold one also where a host ends all a command started. */
export function startDueBackup({ demoOn, ...o }) {
  return demoOn ? { started: false, reason: 'demo' } : B.startDue({ ...o, carrier: true });
}

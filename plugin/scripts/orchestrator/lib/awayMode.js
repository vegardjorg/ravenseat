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
// The record (<dataFolder>/queued-asks.json, written whole through FileBackend.writeJson):
//   { "ask-<n>": { command, tool, rule, tasks, cwd, at, status: "queued"|"applied"|"skipped"|"failed", question } }
// command is the exact line (the owner reads it in the question and approves exactly that); for a write it is the
// path and "proposed write", never the content. The same open line queued again reuses its id: no second question.
// A line that itself applies or answers queued asks (`away apply`, `resolve ask-<n>`) is denied without a new entry,
// so the queue never asks about its own answers.
//
// Trust: apply runs a line only when its question is resolved by the owner (`--by owner` or the board), its answer is
// "Run it", and the question text still holds the stored line. `resolve --by owner` from the main session is itself an
// override (lib/approvalAsk.js), so the model cannot answer for the owner; while away it is denied like the rest.
//
// Used by: hook-push-guard.mjs, hook-write-guard.mjs, cli/away.mjs, cli/doctorRepo.mjs, cli/decide.mjs.
// Tested in: lib/__tests__/awayMode.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** approvals.mode: ask (a dialog, today), queue (always away), night (away inside limits.nightWindow). */
const MODES = Object.freeze(['ask', 'queue', 'night']);
const STATE_FILE = 'away.json';
const ASKS_FILE = 'queued-asks.json';
const RUN = 'Run it';
const LEAVE = 'Leave it';
/** The default night window (lib/logic/base.js DEFAULT_LIMITS.nightWindow). */
const NIGHT_DEFAULT = '23-06';
/** The CLI call that registers the question: the hook has 10 s in all, so this gets at most 4. */
const REGISTER_TIMEOUT_MS = 4000;
/** The --by words that are the owner's (lib/ownerLog.js OWNER_BY, any case). */
const OWNER_BY = new Set(['owner', 'theboard']);

/** approvals.mode as the guards read it: one of MODES, anything else is "ask". */
function modeOf(cfg) {
  const m = cfg?.approvals?.mode;
  return MODES.includes(m) ? m : 'ask';
}

/** The switch file ({ on: false } when it is missing or unreadable). */
function readState(folder) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? { ...j, on: j.on === true } : { on: false };
  } catch {
    return { on: false };
  }
}

/** Writes the switch: { on, since, by }. */
function writeState(folder, { on, by = null, now = new Date() }) {
  const FB = require('./store/fileBackend.js');
  const state = { on: Boolean(on), since: now.toISOString(), ...(by ? { by: String(by).slice(0, 40) } : {}) };
  FB.writeJson(path.join(folder, STATE_FILE), state);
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

/** limits.nightWindow from queue.json (only read in night mode; null when it cannot be read). */
function nightWindowOf(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'))?.limits?.nightWindow ?? null;
  } catch {
    return null;
  }
}

/** awayNow from the files: the config, the switch and (night mode only) the queue's night window. Never throws. */
function awayFor(cfg, folder, now = Date.now()) {
  try {
    const nightWindow = modeOf(cfg) === 'night' ? nightWindowOf(folder) : null;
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

/** The saved asks ({} when the file is missing or unreadable). */
function readAsks(folder) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, ASKS_FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

function writeAsks(folder, asks) {
  require('./store/fileBackend.js').writeJson(path.join(folder, ASKS_FILE), asks);
}

/** The next free id: ask-<highest + 1>. */
function nextId(asks) {
  let n = 0;
  for (const id of Object.keys(asks ?? {})) {
    const m = /^ask-(\d+)$/.exec(id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `ask-${n + 1}`;
}

/** The open entry for this exact line, or null. */
function openFor(asks, command) {
  for (const [id, r] of Object.entries(asks ?? {})) if (r?.status === 'queued' && r.command === command) return id;
  return null;
}

const cut = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The category of the question: an override or a GitHub write is a security choice, a push a technical one. */
const categoryOf = (rule) => (/^(override|outbound)/.test(String(rule ?? '')) ? 'security' : 'technical');

/** The text of the question: the exact line. apply checks that it is still there. */
const questionText = (rec) =>
  `Run this ${rec.tool === 'Write' ? 'write' : 'line'} from the main session (queued while you were away, rule ${rec.rule})? ${rec.command}`;

/**
 * The owner question for one queued line, in the card's fields (lib/logic/questions.js setQuestion, strict).
 * @param {string} id @param {{ command: string, tool: string, rule: string, tasks: string[], cwd: string, why?: string, description?: string }} rec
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
      if_yes: cut(`ravenseat away apply --by owner runs it once, outside Claude Code, in ${rec.cwd}.`, 300),
      if_no: 'Nothing runs; the orchestrator works on without it.',
      source: 'away mode (approvals.mode, ravenseat away)',
    },
  };
}

/** Registers the question through the queue CLI (its lock, archive and snapshot), in at most 4 s. true when it worked. */
function registerQuestion(question, { cwd = process.cwd(), env = process.env } = {}) {
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-away-'));
    const file = path.join(dir, 'question.json');
    fs.writeFileSync(file, JSON.stringify(question));
    const r = require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'queue.mjs'), 'question', '--file', file], {
      cwd,
      env,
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

/**
 * Queues one line: reuses the open entry for the same line, else writes ask-<n> and registers its question.
 * Never throws: on any error it returns { id: null } and the hook still denies (with no id).
 * @returns {{ id: string|null, reused: boolean, registered: boolean }}
 */
function queueAsk({ folder, command, tool, rule, tasks = [], cwd, why, description, now = new Date(), register = registerQuestion }) {
  try {
    const asks = readAsks(folder);
    const open = openFor(asks, command);
    if (open) return { id: open, reused: true, registered: asks[open].question === true };
    const id = nextId(asks);
    const rec = { command: String(command), tool: String(tool ?? 'Bash'), rule: String(rule ?? 'other'), tasks, cwd: String(cwd ?? ''), at: now.toISOString(), status: 'queued' };
    asks[id] = { ...rec, question: false };
    writeAsks(folder, asks);
    const registered = register(questionFor(id, { ...rec, why, description }), { cwd: rec.cwd || undefined }) === true;
    if (registered) {
      const again = readAsks(folder);
      if (again[id]) {
        again[id].question = true;
        writeAsks(folder, again);
      }
    }
    return { id, reused: false, registered };
  } catch {
    return { id: null, reused: false, registered: false };
  }
}

/**
 * What one apply round does with the queued asks. Pure.
 * @param {Record<string, object>} asks @param {object} queue (question, resolutions)
 * @param {string[]} [only] the ids asked for (empty: all)
 * @returns {{ run: string[], skip: string[], wait: string[], refuse: { id: string, why: string }[] }}
 */
function applyPlan(asks, queue, only = []) {
  const out = { run: [], skip: [], wait: [], refuse: [] };
  for (const [id, r] of Object.entries(asks ?? {})) {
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
    if (!answer.startsWith(RUN)) out.refuse.push({ id, why: 'the answer is not "Run it" or "Leave it"' });
    else if (!OWNER_BY.has(String(res.by ?? '').trim().toLowerCase())) out.refuse.push({ id, why: 'not answered by the owner (--by owner or the board)' });
    else if (!String(queue?.question?.[id]?.text ?? '').includes(r.command)) out.refuse.push({ id, why: 'the question no longer holds the queued line' });
    else out.run.push(id);
  }
  return out;
}

/** The shell that runs a queued line: the PowerShell tool's lines in PowerShell, the rest in sh (Git Bash on Windows). */
function shellFor(tool, platform = process.platform) {
  if (tool === 'PowerShell') return { file: platform === 'win32' ? 'powershell.exe' : 'pwsh', args: ['-NoProfile', '-NonInteractive', '-Command'] };
  return { file: platform === 'win32' ? 'bash.exe' : 'sh', args: ['-c'] };
}

/**
 * For a main-session hook that is about to answer "ask": null when the owner is at home (the ask stays), else the
 * `away` option of lib/approvalAsk.js forMode, with the line queued. Never throws (an error keeps the ask).
 * @param {{ cfg: object, folder: string, finding: { rule?: string, reason?: string }, command: string, tool?: string,
 *   cwd?: string, description?: string, now?: Date, register?: Function }} x
 */
function hookAway({ cfg, folder, finding, command, tool, cwd, description, now = new Date(), register }) {
  try {
    if (!folder || !awayFor(cfg, folder, now.getTime()).on) return null;
    if (answersAsks(command)) return { id: null, answers: true };
    const tasks = require('./approvalAsk.js').taskIdsOf(command);
    const why = String(finding?.reason ?? '').replace(/^Approval:\s*/, '').split(' Say yes only')[0];
    const q = queueAsk({ folder, command, tool, rule: finding?.rule, tasks, cwd, why, description, now, ...(register ? { register } : {}) });
    return { id: q.id };
  } catch {
    return null;
  }
}

/** One line for status and doctor: the mode, the switch and the open asks. */
function summary(cfg, folder, now = Date.now()) {
  const a = awayFor(cfg, folder, now);
  const open = Object.values(readAsks(folder)).filter((r) => r?.status === 'queued').length;
  const state = a.on ? `away (${{ switch: 'ravenseat away on', mode: 'approvals.mode queue', night: 'night window' }[a.why]})` : 'at home';
  return { ...a, open, text: `approvals.mode ${a.mode}, ${state}, ${open} queued ask(s) open` };
}

module.exports = {
  MODES,
  STATE_FILE,
  ASKS_FILE,
  RUN,
  LEAVE,
  modeOf,
  readState,
  writeState,
  awayNow,
  awayFor,
  answersAsks,
  readAsks,
  writeAsks,
  nextId,
  openFor,
  questionFor,
  questionText,
  registerQuestion,
  queueAsk,
  applyPlan,
  hookAway,
  shellFor,
  summary,
};

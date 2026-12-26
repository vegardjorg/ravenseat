// =============================================================
// lib/sessionStart.js: what a new or resumed session says about the queue (START-STATUS-1; hook-session-start.mjs).
//
// Why: setup ends with "start a new session", and that session said nothing about the queue. The user now sees one line:
// what the queue holds and what to say next. Claude gets at most MAX_LINES short lines: the same counts, where the
// owner's saved rules are, which skill takes over, and a line when CLAUDE.md does not import the queue rules.
//
//   answer(input, o)           { user, claude } or null (silent). The payload as the client's hooks.read gives it.
//   facts({ queue, ... })      the counts and the other orchestrator, from the queue and the marker (no file, no process)
//   userLine(f), claudeLines(f, o)   the texts (pure). Only numbers and fixed text: no title or name from a file.
//   rulesImported(main, o)     does CLAUDE.md or CLAUDE.local.md import the queue rules?
//
// Silent: another source than startup and resume, a subagent, a track or linked worktree, a helper run, quiet guidance,
// and a queue.json that is missing, unreadable or broken. A `claude -p` run the user starts looks like any session: the
// hook payload does not tell them apart. It starts nothing and writes nothing.
// Tested in tests/orchestrator/lib/__tests__/sessionStart.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SOURCES = ['startup', 'resume'];
const MAX_LINES = 5;

/** A JSON file, or null when it is missing, unreadable or broken. */
function readJson(file, f) {
  try {
    return require('./stateFile.js').parseJson(f.readFileSync(file, 'utf8'));
  } catch {
    return null; // error-ignored: the callers stay silent without the file
  }
}

/**
 * The counts, as `ravenseat show` and `ravenseat decide` make them, and the age of another session's live marker.
 * @param {{ queue: object, cursor?: object|null, session?: string|null, now?: number }} o
 * @returns {{ ready: number, running: number, waiting: number, proposed: number, onYou: number, otherMin: number|null }}
 */
function facts({ queue, cursor = null, session = null, now = Date.now() }) {
  const L = require('./queueLogic.js');
  const t = L.state(queue, undefined, { now });
  const groups = require('./morningBrief.js').waitingGroups(queue, now) ?? [];
  const live = require('./stallWatch.js').liveOrchestrator(cursor, { now, liveMin: L.ORCHESTRATOR_EXPIRY_MS / 60_000 });
  return {
    ready: t.canStart,
    running: t.activeOnes + t.picked,
    waiting: Math.max(0, t.waiting - t.canStart) + t.batched,
    proposed: t.proposed,
    onYou: groups.reduce((n, g) => n + g.items.length, 0),
    otherMin: live && cursor.session_id !== session ? Math.max(0, Math.round(live.ageMs / 60_000)) : null,
  };
}

const isEmpty = (f) => !(f.ready || f.running || f.waiting || f.proposed || f.onYou);

/** "3 ready, 1 running, 1 waiting on you"; "the queue is empty" when nothing is open. */
function countsText(f) {
  if (isEmpty(f)) return 'the queue is empty';
  const parts = [`${f.ready} ready`, `${f.running} running`];
  if (f.waiting) parts.push(`${f.waiting} not ready yet`);
  if (f.onYou) parts.push(`${f.onYou} waiting on you`);
  return parts.join(', ');
}

/** What the user can say next. */
function nextText(f) {
  if (f.otherMin !== null)
    return `Another session ran the queue ${f.otherMin} min ago: go on there, or say 'take over the queue' here if it is closed.`;
  if (isEmpty(f)) return "Say 'add one task to the queue' and describe it.";
  if (f.ready || f.running || f.proposed) return "Say 'start the queue'.";
  return f.onYou ? "Say 'what is waiting on me'." : "Say 'what's in the queue'.";
}

/** The one line the user sees. */
const userLine = (f) => `Ravenseat: ${countsText(f)}. ${nextText(f)}`;

/** The lines Claude gets, at most MAX_LINES. */
function claudeLines(f, { cli = 'ravenseat', skill = '/ravenseat:queue', imported = true } = {}) {
  const lines = [
    `Ravenseat work queue in this project: ${countsText(f)}. The user saw this and what to say next.`,
    `${skill} takes over the queue when the user asks for it. Until then start nothing: this session is not the orchestrator.`,
    `Rules the owner saved for the queue, if any: ${cli} handover show`,
  ];
  if (f.otherMin !== null) lines.push(`Another session ran the queue ${f.otherMin} min ago: ask before you take over from it.`);
  if (!imported)
    lines.push(`CLAUDE.md and CLAUDE.local.md do not import CLAUDE.queue.md, so the queue rules are not loaded. Tell the user; the fix: ${cli} setup --claude-md`);
  return lines.slice(0, MAX_LINES);
}

/**
 * Does CLAUDE.md or CLAUDE.local.md have a line that imports the queue rules? The line setup writes
 * (projectRoot.importLine), or one that names a CLAUDE.queue.md that exists elsewhere (the plugin's own repository).
 */
function rulesImported(main, { fsImpl = fs } = {}) {
  const own = require('./projectRoot.js').importLine(main, { fs: fsImpl });
  const loads = (line) => {
    if (line === own) return true;
    const m = /^@(\S*[\\/]CLAUDE\.queue\.md)$/.exec(line);
    return Boolean(m) && fsImpl.existsSync(path.resolve(main, m[1]));
  };
  return ['CLAUDE.md', 'CLAUDE.local.md'].some((name) => {
    try {
      return fsImpl.readFileSync(path.join(main, name), 'utf8').split(/\r?\n/).some((l) => loads(l.trim()));
    } catch {
      return false; // error-ignored: no such file, so it imports nothing
    }
  });
}

/**
 * The texts for one SessionStart payload, or null when the session gets none.
 * @param {object} input the payload in the core's names (clients hooks.read)
 * @param {{ main: string, folder: string, env?: NodeJS.ProcessEnv, now?: number, fsImpl?: typeof fs, cli?: string, skill?: string }} o
 * @returns {{ user: string, claude: string }|null}
 */
function answer(input, { main, folder, env = process.env, now = Date.now(), fsImpl = fs, cli, skill }) {
  if (!SOURCES.includes(input?.source)) return null;
  if (env.RAVENSEAT_TASK_ID || require('./ownerWait.js').inTrackSession(input, env)) return null;
  const queue = readJson(path.join(folder, 'queue.json'), fsImpl);
  if (!Array.isArray(queue?.tasks) || require('./guidance.js').isQuiet(queue)) return null;
  const f = facts({ queue, cursor: readJson(path.join(folder, 'orchestrator.json'), fsImpl), session: input.session ?? null, now });
  return { user: userLine(f), claude: claudeLines(f, { cli, skill, imported: rulesImported(main, { fsImpl }) }).join('\n') };
}

module.exports = { MAX_LINES, facts, userLine, claudeLines, rulesImported, answer };

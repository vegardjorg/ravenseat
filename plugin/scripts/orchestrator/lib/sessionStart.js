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
//   rulesImported(main, o)     does CLAUDE.md, .claude/CLAUDE.md or CLAUDE.local.md import the queue rules?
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

/** The orchestrator marker: null when there is none, undefined when it is there but cannot be read (locked, broken). */
function readMarker(file, f) {
  try {
    return require('./stateFile.js').parseJson(f.readFileSync(file, 'utf8')) ?? undefined;
  } catch (e) {
    return e.code === 'ENOENT' ? null : undefined; // error-ignored: undefined leaves out the start hint
  }
}

/**
 * The counts, as `ravenseat show` and `ravenseat decide` make them, and who holds the live orchestrator marker
 * (orchestratorStatus): `holder` (this session), `otherMin` (its age when it is another session's, or names no session),
 * `markerUnread` (cursor undefined).
 * @param {{ queue: object, cursor: object|null|undefined, session?: string|null, now?: number }} o
 * @returns {{ ready: number, running: number, waiting: number, proposed: number, onYou: number, otherMin: number|null, holder: boolean, markerUnread: boolean }}
 */
function facts({ queue, cursor, session = null, now = Date.now() }) {
  const L = require('./queueLogic.js');
  const t = L.state(queue, undefined, { now });
  const groups = require('./morningBrief.js').waitingGroups(queue, now) ?? [];
  const marker = L.orchestratorStatus(cursor, now);
  const holder = marker.active && Boolean(session) && cursor.session_id === session;
  return {
    ready: t.canStart,
    running: t.activeOnes + t.picked,
    // Not t.batched: that counts proposed ones too, and those are in onYou.
    waiting: Math.max(0, t.waiting - t.canStart) + queue.tasks.filter((o) => o.status === 'waiting' && L.isBatched(o)).length,
    proposed: t.proposed,
    onYou: groups.reduce((n, g) => n + g.items.length, 0),
    otherMin: marker.active && !holder ? Math.max(0, Math.round(marker.age_ms / 60_000)) : null,
    holder,
    markerUnread: cursor === undefined,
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
    return (
      `Another session ran the queue ${f.otherMin} min ago: go on there, or say 'take over the queue' here if it is closed. ` +
      'This window can still add tasks, answer questions, plan, or do one task itself.'
    );
  if (isEmpty(f)) return "Say 'add one task to the queue' and describe it.";
  if ((f.ready || f.running) && !f.markerUnread) return "Say 'start the queue'.";
  return f.onYou ? "Say 'what is waiting on me'." : "Say 'what's in the queue'.";
}

/** The one line the user sees. */
const userLine = (f) => `Ravenseat: ${countsText(f)}. ${nextText(f)}`;

/** The lines Claude gets, at most MAX_LINES. */
function claudeLines(f, { cli = 'ravenseat', skill = '/ravenseat:queue', imported = true } = {}) {
  const role = f.holder
    ? `This session holds the orchestrator role: go on with the queue when the user asks (${skill} has the steps). Until then start nothing.`
    : `${skill} takes over the queue when the user asks for it. Until then start nothing${f.markerUnread ? '.' : ': this session is not the orchestrator.'}`;
  const lines = [
    `Ravenseat work queue in this project: ${countsText(f)}. The user saw this and what to say next.`,
    role,
    `Rules the owner saved for the queue, if any: ${cli} handover show`,
  ];
  if (f.markerUnread) lines.push('orchestrator.json could not be read, so another session may run the queue: check it before you start or take over.');
  if (f.otherMin !== null) {
    const named = (name) => skill.replace(/queue$/, name); // the skills of the same install: /ravenseat:pick or /pick
    lines.push(
      `Another session ran the queue ${f.otherMin} min ago: ask before you take over from it. Without taking over, this window can, when the user asks, ` +
        `add tasks (${named('add-to-queue')}), record answers to questions (${cli} resolve), plan (${named('plans')}), or do one task itself (${named('pick')}).`,
    );
  }
  if (!imported)
    lines.push(`CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md do not import CLAUDE.queue.md, so the queue rules are not loaded. Tell the user; the fix: ${cli} setup --claude-md`);
  return lines.slice(0, MAX_LINES);
}

/**
 * Does a CLAUDE file of the project have a line that imports the queue rules? The line setup writes
 * (projectRoot.importLine), or one that names a CLAUDE.queue.md that exists elsewhere in the project (the plugin's own
 * repository). A path is relative to the file it is in; one outside the project is never looked at.
 */
function rulesImported(main, { fsImpl = fs } = {}) {
  const own = require('./projectRoot.js').importLine(main, { fs: fsImpl });
  const loads = (line, dir) => {
    if (line === own && dir === '.') return true;
    const m = /^@(\S*[\\/]CLAUDE\.queue\.md)$/.exec(line);
    const file = m && path.resolve(main, dir, m[1]);
    return Boolean(file) && file.startsWith(path.join(main, path.sep)) && fsImpl.existsSync(file);
  };
  return ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].some((name) => {
    try {
      return fsImpl.readFileSync(path.join(main, name), 'utf8').split(/\r?\n/).some((l) => loads(l.trim(), path.dirname(name)));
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
  const f = facts({ queue, cursor: readMarker(path.join(folder, 'orchestrator.json'), fsImpl), session: input.session ?? null, now });
  return { user: userLine(f), claude: claudeLines(f, { cli, skill, imported: rulesImported(main, { fsImpl }) }).join('\n') };
}

module.exports = { MAX_LINES, facts, userLine, claudeLines, rulesImported, answer };

// =============================================================
// scripts/orchestrator/lib/trackActivity.js: the last sign of life of a running track (the I/O for SILENT).
//
// WHY: a track whose agent has hung (or lost its context) still stands "running" with a worktree, so neither the
// delivery check nor STARTED WITHOUT AGENT sees it. queueLogic.silentTracks decides who is silent from a map
// id -> last activity; this file measures that time, for queue.mjs (show, state, pulse) and the board server alike.
//
// HOW: the newest of four cheap sources, cheapest first, stopping as soon as one is fresh enough (`freshMs`):
//   1. the last commit on the branch (git log -1 --format=%ct),
//   2. the track folder(s) in the scratchpad (<root>/<id>/, a shallow walk),
//   3. the agent transcript(s): the agents the time log ties to the task (the track label), their .jsonl mtime and the
//      time of their newest row,
//   4. the newest mtime in the worktree (skips node_modules and .git, at most `maxEntries` entries).
// Everything is read-only and never throws: a source that cannot be read simply gives nothing.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const TK = require('./timeCost.js');

const SKIP_DIRS = new Set(['node_modules', '.git']);

/**
 * The newest mtime (ms) of the folder itself and what lies under it, breadth first. Stops after `maxEntries` entries,
 * below `maxDepth`, or as soon as an mtime >= `freshMs` is seen (the caller only needs to know that it is alive).
 * @returns {number|null}
 */
function newestMtime(dir, { maxEntries = 4000, maxDepth = 8, freshMs = Infinity } = {}) {
  let newest = null;
  const see = (ms) => {
    if (Number.isFinite(ms) && (newest == null || ms > newest)) newest = ms;
  };
  try {
    see(fs.statSync(dir).mtimeMs);
  } catch {
    return null;
  }
  let level = [dir];
  let count = 0;
  for (let depth = 0; depth < maxDepth && level.length; depth++) {
    const next = [];
    for (const d of level) {
      let entries;
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (++count > maxEntries || (newest != null && newest >= freshMs)) return newest;
        if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
        const p = path.join(d, e.name);
        try {
          see(fs.statSync(p).mtimeMs);
        } catch {
          continue;
        }
        if (e.isDirectory()) next.push(p);
      }
    }
    level = next;
  }
  return newest;
}

/**
 * Per task id: the agent ids the time log ties to it (the track label, fix rounds included: timeCost.taskIdFor) and the
 * time of the newest row for those agents.
 * @returns {Map<string, { agents: Set<string>, lastRow: number|null }>}
 */
function agentsByTask(rows, ids) {
  const known = new Set(ids);
  const agentTask = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id || !r.track) continue;
    const id = TK.taskIdFor(r.track, (x) => known.has(x));
    if (id) agentTask.set(r.agent_id, id);
  }
  const out = new Map();
  for (const r of rows ?? []) {
    const id = r?.agent_id ? agentTask.get(r.agent_id) : null;
    if (!id) continue;
    const x = out.get(id) ?? { agents: new Set(), lastRow: null };
    x.agents.add(r.agent_id);
    const t = Date.parse(r.time ?? '');
    if (Number.isFinite(t) && (x.lastRow == null || t > x.lastRow)) x.lastRow = t;
    out.set(id, x);
  }
  return out;
}

/** The default client's transcript paths (lib/clients/claude/transcript.js). */
const transcripts = () => require('./clients/index.js').clientFor().transcripts;

/** The transcripts folder (as in queue.mjs; QUEUE_TRANSCRIPTS overrides). */
function transcriptsRoot(mainTree) {
  return transcripts().transcriptsDir(mainTree);
}

/** The path to an agent's transcript in that folder, or null. */
function findTranscript(root, agentId) {
  return transcripts().findAgentTranscript(root, agentId);
}

const mtimeOf = (p) => {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
};

/**
 * The last sign of life for one track, in ms (null = nothing found).
 * @param {{ branch: string, worktree?: string|null, trackDirs?: string[], agents?: { agents: Set<string>,
 *   lastRow: number|null } | null, findTranscript?: (agentId: string) => string|null, git?: (args: string[]) => string|null,
 *   freshMs?: number, maxEntries?: number }} x
 * @returns {{ ms: number|null, source: string|null }}
 */
function lastActivity({
  branch,
  worktree = null,
  trackDirs = [],
  agents = null,
  findTranscript: find = null,
  git = null,
  freshMs = Infinity,
  maxEntries = 4000,
}) {
  let best = { ms: null, source: null };
  const see = (ms, source) => {
    if (Number.isFinite(ms) && (best.ms == null || ms > best.ms)) best = { ms, source };
    return best.ms != null && best.ms >= freshMs;
  };
  if (git && branch) {
    const s = String(git(['log', '-1', '--format=%ct', `refs/heads/${branch}`, '--']) ?? '').trim();
    if (see(/^\d+$/.test(s) ? Number(s) * 1000 : null, 'commit')) return best;
  }
  for (const d of trackDirs) if (see(newestMtime(d, { maxEntries: 200, maxDepth: 2, freshMs }), 'track folder')) return best;
  if (agents) {
    if (see(agents.lastRow, 'time log')) return best;
    for (const id of agents.agents) {
      const p = find ? find(id) : null;
      if (p && see(mtimeOf(p), 'transcript')) return best;
    }
  }
  if (worktree) see(newestMtime(worktree, { maxEntries, freshMs }), 'worktree');
  return best;
}

/**
 * The newest beat in a launcher heartbeat file (GONE-LAUNCHED): its JSON `beatAt` when it has one (as lib/pidIdentity.js
 * heartbeatStale reads { pid, beatAt }), else the file's mtime. A file that cannot be read: null (no beat yet).
 * @param {string} file
 * @returns {number|null}
 */
function heartbeatMs(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null; // error-ignored: no heartbeat file yet is no beat
  }
  try {
    const at = Date.parse(JSON.parse(fs.readFileSync(file, 'utf8'))?.beatAt ?? '');
    if (Number.isFinite(at)) return at;
  } catch {
    // error-ignored: not JSON, the mtime is the beat
  }
  return st.mtimeMs;
}

/**
 * What the queue can see of a launched track's life (GONE-LAUNCHED), the `launch` input of lib/logic/attempt.js goneAgent:
 * null when the attempt was not launched with a pid or a heartbeat file (nothing to check, as before).
 * @param {{ at?: unknown, pid?: unknown, heartbeat_file?: unknown, mode?: string }|null|undefined} launched
 * @param {{ alive?: ((holder: { pid: number, started: unknown }) => boolean)|null, readBeat?: (file: string) => number|null }} [o]
 * @returns {null | { pid: number|null, pidDead: boolean, heartbeat: boolean, beatMs: number|null, atMs: number|null }}
 */
function launchedLife(launched, { alive = null, readBeat = heartbeatMs } = {}) {
  if (!launched || typeof launched !== 'object') return null;
  const pid = Number.isInteger(launched.pid) && launched.pid > 0 && launched.mode !== 'cloud' ? launched.pid : null;
  const file = typeof launched.heartbeat_file === 'string' && launched.heartbeat_file ? launched.heartbeat_file : null;
  if (!pid && !file) return null;
  const isAlive = alive ?? ((h) => require('./pidIdentity.js').holderAlive(h));
  let pidDead = false;
  try {
    pidDead = pid ? !isAlive({ pid, started: launched.at ?? null }) : false;
  } catch {
    pidDead = false; // error-ignored: a pid that cannot be judged is not called dead
  }
  const atMs = Date.parse(String(launched.at ?? ''));
  return { pid, pidDead, heartbeat: !!file, beatMs: file ? readBeat(file) : null, atMs: Number.isFinite(atMs) ? atMs : null };
}

/**
 * The running attempts whose agent is gone (IN-16, lib/logic/attempt.js goneAgent): per task in running or review, the
 * current attempt after the rows, its agent's transcript (mtime and session), the agent's newest row, the sessions with a
 * SessionEnd row and the orchestrator cursor. An attempt started by tracks.launch (GONE-LAUNCHED: markLaunched stored
 * `launched` { at, pid, heartbeat_file, mode }) is checked too, also without a session id: its pid through
 * lib/pidIdentity.js holderAlive (pid reuse: started = launched.at; not for mode cloud, whose pid is not on this machine)
 * and its heartbeat file (launchedLife). Read only; a source that cannot be read gives nothing, so nothing is said.
 * @param {{ tasks: object[], rows: object[], cursor?: object|null, find: (agentId: string) => string|null,
 *   sessionOf: (p: string) => string|null, now?: number, quietMin: number,
 *   alive?: (holder: { pid: number, started: unknown }) => boolean, readBeat?: (file: string) => number|null }} x
 * @returns {{ id: string, attempt: string, agent: string|null, quietMs: number, sign: string, by?: string, pid?: number }[]}
 */
function goneAttempts({ tasks, rows, cursor = null, find, sessionOf, now = Date.now(), quietMin, alive = null, readBeat = heartbeatMs }) {
  const AT = require('./logic/attempt.js');
  if (!(quietMin > 0)) return [];
  const ended = (rows ?? []).filter((r) => r?.event === 'session' && r.trigger === 'end' && r.session_id).map((r) => r.session_id);
  const out = [];
  for (const o of tasks ?? []) {
    if (!['running', 'review'].includes(o?.status) || o.cloud || !AT.hasOpen(o.attempts)) continue;
    const x = AT.current({ attempts: AT.deriveRunning(o.attempts, rows ?? [], { taskId: o.id }).attempts });
    if (x?.state !== 'running') continue;
    const launch = launchedLife(x.launched, { alive, readBeat });
    if (!x.session_id && !launch) continue;
    let transcript = null;
    try {
      const p = x.session_id ? find(x.session_id) : null;
      if (p) transcript = { session: sessionOf(p), mtimeMs: fs.statSync(p).mtimeMs };
    } catch {
      transcript = null; // error-ignored: no transcript known, nothing is said
    }
    const lastRowMs = x.session_id
      ? (rows ?? [])
          .filter((r) => r?.agent_id === x.session_id)
          .reduce((m, r) => Math.max(m, Date.parse(r.time ?? '') || -Infinity), -Infinity)
      : null;
    const gone = AT.goneAgent({ attempt: x, transcript, lastRowMs, ended, cursor, now, quietMin, launch });
    if (gone) out.push({ id: o.id, attempt: x.id, ...gone });
  }
  return out;
}

module.exports = { newestMtime, agentsByTask, transcriptsRoot, findTranscript, lastActivity, goneAttempts, launchedLife, heartbeatMs, SKIP_DIRS };

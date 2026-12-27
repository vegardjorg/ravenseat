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
//      time of their newest row (each transcript through its own client, transcriptFinder; HN-2),
//   4. the newest mtime in the worktree (skips node_modules and .git, at most `maxEntries` entries).
// Everything is read-only and never throws: a source that cannot be read simply gives nothing.
// CLIENT-EVENTS-1: launchedOutput and outputResult read a launched client run's output file through its adapter
// (readOutput, the client's events.js) for receive: soft denials make the delivery PARTIAL, token use goes on the attempt.
// CLIENT-USAGE-1: a run our own runner had (lib/clientRunner.js) has no output file; runnerOutput reads the same facts from
// its finish and event files.
// HN-8b: launchedRows gives the start, done and session end rows such a run's output file shows and the time log lacks.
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
 * Per task id: the agent ids the time log ties to it (the track label, fix rounds included: timeCost.taskIdFor), the
 * time of the newest row for those agents, and per agent the client its rows name (HN-2: `clients`, the newest row's
 * `client`; null when no row names one, a legacy row), so its transcript is read through its own client.
 * @returns {Map<string, { agents: Set<string>, lastRow: number|null, clients: Map<string, string|null> }>}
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
    const x = out.get(id) ?? { agents: new Set(), lastRow: null, clients: new Map() };
    x.agents.add(r.agent_id);
    if (r.client) x.clients.set(r.agent_id, String(r.client));
    else if (!x.clients.has(r.agent_id)) x.clients.set(r.agent_id, null);
    const t = Date.parse(r.time ?? '');
    if (Number.isFinite(t) && (x.lastRow == null || t > x.lastRow)) x.lastRow = t;
    out.set(id, x);
  }
  return out;
}

/**
 * The host's transcript paths (lib/hostSession.js hostPart, HN-10; lib/clients/claude/transcript.js for Claude), or
 * null when the host keeps none the core can read (Codex and Antigravity today) or the host id is unknown.
 */
const transcripts = () => {
  const tr = require('./hostSession.js').hostPart('transcripts');
  return typeof tr?.transcriptsDir === 'function' && typeof tr.findAgentTranscript === 'function' ? tr : null;
};

/** The transcripts folder (as in queue.mjs; QUEUE_TRANSCRIPTS overrides), or null for a host without transcripts. */
function transcriptsRoot(mainTree) {
  return transcripts()?.transcriptsDir(mainTree) ?? null;
}

/** The path to an agent's transcript in that folder, or null (also for a host without a reader). */
function findTranscript(root, agentId) {
  return transcripts()?.findAgentTranscript(root, agentId) ?? null;
}

/** The transcript reader of a row's or attempt's own client (lib/clients/index.js transcriptsOf; null: it keeps none). */
const transcriptsOfDefault = (rowOrAttempt) => require('./clients/index.js').transcriptsOf(rowOrAttempt);

/**
 * A finder for agent transcripts in each row's own client (HN-2): (agentId, rowOrAttempt) -> path or null. The client
 * comes from the row or attempt (`client`; none is the legacy client, Claude), never from the default. Null when that
 * client keeps no transcript (transcriptsOf null) or the file is not there. Each client's folder is read once per finder.
 * @param {string} mainTree
 * @param {{ transcriptsOf?: (rowOrAttempt: unknown) => object|null }} [o]
 * @returns {(agentId: string, rowOrAttempt?: { client?: string|null }|null) => string|null}
 */
function transcriptFinder(mainTree, { transcriptsOf = transcriptsOfDefault } = {}) {
  const dirs = new Map();
  return (agentId, rowOrAttempt = null) => {
    const tr = transcriptsOf(rowOrAttempt);
    if (!tr) return null;
    if (!dirs.has(tr)) dirs.set(tr, tr.transcriptsDir(mainTree));
    return tr.findAgentTranscript(dirs.get(tr), agentId) ?? null;
  };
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
 *   lastRow: number|null, clients?: Map<string, string|null> } | null,
 *   findTranscript?: (agentId: string, row?: { client: string|null }) => string|null, git?: (args: string[]) => string|null,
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
      // The agent's own client (HN-2): a client without transcripts gives null, so this source simply says nothing.
      const p = find ? find(id, { client: agents.clients?.get(id) ?? null }) : null;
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
 * `report` is the attempt's own report path (artifacts.report), used when the launch recorded no report_file.
 * @param {{ alive?: ((holder: { pid: number, started: unknown }) => boolean)|null, readBeat?: (file: string) => number|null,
 *   report?: string|null, mtime?: (file: string) => number|null }} [o]
 * @returns {null | { pid: number|null, pidDead: boolean, heartbeat: boolean, beatMs: number|null, atMs: number|null,
 *   outMs: number|null, delivered: boolean }}
 */
function launchedLife(launched, { alive = null, readBeat = heartbeatMs, report = null, mtime = mtimeOf } = {}) {
  if (!launched || typeof launched !== 'object') return null;
  const pid = Number.isInteger(launched.pid) && launched.pid > 0 && launched.mode !== 'cloud' ? launched.pid : null;
  const file = typeof launched.heartbeat_file === 'string' && launched.heartbeat_file ? launched.heartbeat_file : null;
  if (!pid && !file) return null;
  const isAlive = alive ?? ((h) => require('./pidIdentity.js').holderAlive(h));
  const str = (v) => (typeof v === 'string' && v ? v : null);
  // CLIENT-EVENTS-1: the pid's own start time when the launch could read it (pid_started), else the launch time. Either
  // way a live pid that started later than that (the pid was reused by a newer process) is not this run (holderAlive).
  const started = str(launched.pid_started) ?? launched.at ?? null;
  let pidDead = false;
  try {
    pidDead = pid ? !isAlive({ pid, started }) : false;
  } catch {
    pidDead = false; // error-ignored: a pid that cannot be judged is not called dead
  }
  const atMs = Date.parse(String(launched.at ?? ''));
  const at = Number.isFinite(atMs) ? atMs : null;
  const out = str(launched.output_file);
  const reportFile = str(launched.report_file) ?? str(report);
  const reportMs = reportFile ? mtime(reportFile) : null;
  return {
    pid,
    pidDead,
    heartbeat: !!file,
    beatMs: file ? readBeat(file) : null,
    atMs: at,
    // CLIENT-EVENTS-1: the output file's last write (a sign of life) and a report written since the launch (delivered).
    outMs: out ? mtime(out) : null,
    delivered: Number.isFinite(reportMs) && (at == null || reportMs >= at),
  };
}

/** The largest output file receive reads (CLIENT-EVENTS-1); a larger one is named as not read, never read in part. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * CLIENT-EVENTS-1: a launched attempt's output file read through its client's adapter (readOutput, which runs the
 * client's events.js). Null when there is nothing to read: no attempt, no output_file recorded, a client without
 * readOutput, or no file (the launcher wrote none). A file that is there but cannot be read, or is over
 * MAX_OUTPUT_BYTES, gives `unread` with the reason, never an empty reading. Never throws.
 * @param {object|null} attempt the task's current attempt
 * @param {{ clients?: object, readText?: (file: string) => string, sizeOf?: (file: string) => number|null }} [o]
 * @returns {null | { client: string, attempt: string|null, file: string, unread?: string, state?: string,
 *   denials?: string[], failure?: string|null, usage?: object|null, lines?: number, bad?: number, firstError?: string|null }}
 */
function launchedOutput(attempt, { clients = null, readText = (f) => fs.readFileSync(f, 'utf8'), sizeOf = (f) => fs.statSync(f).size } = {}) {
  const file = typeof attempt?.launched?.output_file === 'string' && attempt.launched.output_file ? attempt.launched.output_file : null;
  if (!file) return null;
  let adapter;
  try {
    adapter = (clients ?? require('./clients/index.js')).clientFor(attempt.client ?? null);
  } catch {
    return null; // error-ignored: an unknown client has no reader; the launch recorded a file for a known one only
  }
  if (typeof adapter?.readOutput !== 'function') return null;
  const head = { client: adapter.id, attempt: attempt.id ?? null, file };
  let size;
  try {
    size = sizeOf(file);
  } catch (e) {
    if (e?.code === 'ENOENT') return null; // no output written: nothing to say
    return { ...head, unread: String(e?.code ?? e?.message ?? e) };
  }
  if (size > MAX_OUTPUT_BYTES) return { ...head, unread: `${size} bytes, over the ${MAX_OUTPUT_BYTES} byte limit` };
  try {
    return { ...head, ...adapter.readOutput(readText(file), { attemptId: attempt.id ?? 'a0' }) };
  } catch (e) {
    return { ...head, unread: String(e?.message ?? e).slice(0, 200) };
  }
}

/** The files of an attempt our own runner had (lib/clientRunner.js runFiles; its beat file is how builderRuns knows it too), or null. */
function runnerFiles(attempt) {
  const l = attempt?.launched;
  if (typeof l?.heartbeat_file !== 'string' || !l.heartbeat_file) return null;
  const files = require('./clientRunner.js').runFiles(l.report_file, attempt.id);
  return files && path.resolve(l.heartbeat_file) === files.beat ? files : null;
}

/** The start of the one line in a run's error text that receive prints: the adapter's own words with the tools' names. */
const DENIED_LINE = 'Denied in headless mode: ';

/**
 * CLIENT-USAGE-1: the reading of a run our own runner had (launchedOutput's form). That runner writes no output file: the
 * token use is in its finish file, and a denied tool is that file's outcome or a `failure` in its event file. The rest of
 * the error text is never printed: it can hold what the client wrote on stderr. A finish file that is broken, too large or
 * another attempt's gives `unread`, never its numbers. Null for any other launch, for a client without readOutput (Claude:
 * its transcripts have its use), and when no finish file is there and no tool was denied. Never throws.
 * @param {string|null} taskId
 * @param {object|null} attempt
 * @param {object} [o] as in launchedOutput
 */
function runnerOutput(taskId, attempt, { clients = null, readText = (f) => fs.readFileSync(f, 'utf8'), sizeOf = (f) => fs.statSync(f).size } = {}) {
  const files = runnerFiles(attempt);
  if (!files) return null;
  let adapter;
  try {
    adapter = (clients ?? require('./clients/index.js')).clientFor(attempt.client ?? null);
  } catch {
    return null; // error-ignored: as in launchedOutput
  }
  if (typeof adapter?.readOutput !== 'function') return null;
  const { parseJson } = require('./stateFile.js');
  const { FAILURES } = require('./clientRunner.js');
  /** What `use` makes of the file's text, null when there is no file, else { unread }. */
  const from = (file, use) => {
    try {
      const size = sizeOf(file);
      return size > MAX_OUTPUT_BYTES ? { unread: `${size} bytes, over the ${MAX_OUTPUT_BYTES} byte limit` } : use(readText(file));
    } catch (e) {
      return e?.code === 'ENOENT' ? null : { unread: String(e?.code ?? e?.message ?? e).slice(0, 200) };
    }
  };
  const end = from(files.finish, (text) => {
    const r = parseJson(text);
    const own = r?.schema === 'ravenseat.run.v1' && r.task_id === taskId && r.attempt_id === attempt.id;
    return own ? { record: r } : { unread: 'it is not the finish file of this attempt' };
  });
  const events = from(files.events, (text) => {
    const seen = { denied: false, bad: 0, firstError: null };
    for (const line of text.split('\n').filter((l) => l.trim())) {
      try {
        if (parseJson(line)?.failure === 'denied-tool') seen.denied = true;
      } catch (e) {
        seen.bad += 1; // error-ignored: counted, and said in a NOTE line
        seen.firstError ??= String(e?.message ?? e);
      }
    }
    return seen;
  });
  const head = { client: adapter.id, attempt: attempt.id, file: files.finish };
  const record = end?.record ?? null;
  const denied = record?.outcome === 'denied-tool' || events?.denied === true;
  if (!denied && !record) return end?.unread ? { ...head, unread: end.unread } : null;
  const named = String(record?.error_tail ?? '').split('\n').find((l) => l.startsWith(DENIED_LINE));
  return {
    ...head,
    file: record ? files.finish : files.events,
    state: denied ? 'blocked' : record.done === true ? 'completed' : String(record.outcome),
    denials: denied ? [named ?? FAILURES['denied-tool']] : [],
    failure: null,
    usage: record?.usage ?? null,
    bad: events?.unread ? 1 : (events?.bad ?? 0),
    firstError: events?.unread ?? events?.firstError ?? null,
  };
}

/** A time in ms, -Infinity (before everything) when it is missing or no date. */
function msOf(time) {
  const ms = Date.parse(time ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
}

/** The event readers of the clients whose launched runs write an output file (static paths, so test-changed follows them). */
const EVENT_READERS = {
  codex: () => require('./clients/codex/events.js'),
  antigravity: () => require('./clients/antigravity/events.js'),
};

/**
 * HN-8b: the time log rows the launched runs of `tasks` still miss, read from their output files: a start row once the
 * stream named its id (Codex thread_id, Antigravity conversation_id), and a done and a session end row once the stream
 * ended its turn (events.js finished). Their hooks write no rows for the queue, so this is where deriveRunning gets the
 * worker's id from. A run that died without an end event gets no done row: goneAttempts speaks for it.
 * The times are the launch time and the output file's last write, never now, so a late reading is no false sign of life
 * and two readers at once write equal rows. A row is missing when `rows` has none with this attempt's label, id, client
 * and event since the reservation (a fix round may continue the same thread, so the id alone is not enough).
 * Reads only; the caller appends (cli/tracks.mjs withLaunchedRows). A file that cannot be read gives no rows; receive
 * names it (launchedOutput). Never throws.
 * @param {object[]} tasks
 * @param {object[]} rows the time log rows from the oldest open reservation
 * @param {{ clients?: object, eventsOf?: (clientId: string) => object, readText?: (file: string) => string,
 *   statOf?: (file: string) => { size: number, mtimeMs: number } }} [o]
 * @returns {object[]}
 */
function launchedRows(
  tasks,
  rows,
  {
    clients = null,
    eventsOf = (id) => EVENT_READERS[id](),
    readText = (f) => fs.readFileSync(f, 'utf8'),
    statOf = (f) => fs.statSync(f),
  } = {},
) {
  const AT = require('./logic/attempt.js');
  const out = [];
  for (const o of tasks ?? []) {
    const x = AT.current(o);
    const file = x?.launched?.output_file;
    if (!x || x.state === 'ended' || typeof file !== 'string' || !file) continue;
    try {
      const adapter = (clients ?? require('./clients/index.js')).clientFor(x.client ?? null);
      if (typeof adapter?.readOutput !== 'function') continue;
      const st = statOf(file);
      if (st.size > MAX_OUTPUT_BYTES) continue;
      const events = eventsOf(adapter.id);
      const { state } = require('./clientLaunch.js').foldEvents(events, readText(file), x.id ?? 'a0');
      if (!state.session) continue;
      const from = msOf(x.reserved);
      const startMs = Math.max(from, msOf(x.launched.at));
      if (!Number.isFinite(startMs)) continue;
      const track = AT.labelFor(o.id, x.round);
      const since = (r) => msOf(r.time) >= from;
      const has = (event) =>
        (rows ?? []).some(
          (r) => r?.event === event && r.agent_id === state.session && r.track === track && r.client === adapter.id && since(r),
        );
      const wave = 'queue'; // as cli/tracks.mjs logTime: only the queue launches these runs
      if (!has('start')) out.push(events.agentRow(state, { event: 'start', time: new Date(startMs).toISOString(), wave, track }));
      if (!events.finished(state) || has('done')) continue;
      const time = new Date(Math.max(startMs, st.mtimeMs)).toISOString();
      out.push(
        events.agentRow(state, { event: 'done', time, wave, track }),
        AT.sessionEndRow({ client: adapter.id, sessionId: state.session, time }),
      );
    } catch {
      continue; // error-ignored: no file yet, or one receive will name as unread; the attempt stays as it was
    }
  }
  return out;
}

/**
 * CLIENT-EVENTS-1, receive's one call (WIRE in cli/merge/receive.mjs): the task's current attempt's output read
 * (launchedOutput, or runnerOutput for a run our own runner had), its lines printed (lib/logic/attempt.js outputLines) and the RESULT receive goes on with
 * (applyOutput: PARTIAL on a soft denial or the stream's failure, with client_output and client_usage). A result that
 * already carries client_output was read before (the report route), so it is returned as it is and nothing is printed
 * twice. A task with neither an output file nor a finish file: the result as it was, no line.
 * @param {object} o the queue task
 * @param {object|null} result the parsed RESULT line
 * @param {{ log?: (line: string) => void, ravenseat?: string, clients?: object, readText?: (file: string) => string,
 *   sizeOf?: (file: string) => number|null }} [opts]
 * @returns {object|null}
 */
function outputResult(o, result, { log = console.log, ravenseat = 'ravenseat', ...read } = {}) {
  if (result?.client_output) return result;
  const AT = require('./logic/attempt.js');
  const x = AT.current(o);
  // Fix round 1 (review L3): one receive may ask twice for the same output (the no-commit --force route reads it for the
  // report verdict and again for the result). The reading is kept per task, attempt and file for this process, so its
  // lines print once and the second ask gets the same reading.
  const files = [x?.launched?.output_file, runnerFiles(x)?.finish];
  const key = [o?.id ?? '?', x?.id ?? '', ...files.map((f) => f ?? '')].join('\0');
  // The file's size and time go with the reading, so a longer-lived process reads (and prints) a file that grew again.
  const sign = files.map((f) => outputSign(f, read.sizeOf)).join(' ');
  const kept = readings.get(key);
  let reading = kept?.sign === sign ? kept.reading : null;
  if (!reading) {
    reading = launchedOutput(x, read) ?? runnerOutput(o?.id ?? null, x, read);
    if (!reading) return result;
    readings.set(key, { sign, reading });
    for (const l of AT.outputLines(o?.id ?? '?', reading, ravenseat)) log(l);
  }
  return AT.applyOutput(result, reading);
}

/** The output readings outputResult has printed in this process, { sign, reading } (fix round 1, review L3). */
const readings = new Map();

/** An output file's size and modified time as one text, "" when they cannot be read. */
function outputSign(file, sizeOf = null) {
  if (!file) return '';
  try {
    if (sizeOf) return String(sizeOf(file));
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return ''; // error-ignored: launchedOutput says what is wrong with the file
  }
}

/**
 * BUILDER-CRASH-1: the `run` input of goneAgent for an attempt our own runner has: is its beat fresh, and why is it gone
 * (`why`, null: it is not). The rule is `ravenseat wait`'s (lib/clientRunner.js builderRuns). Null for every other attempt,
 * and when it cannot be judged: then the quiet time counts, as for a launcher of the user's own. The task's class and
 * delivery go in: a report-only task's report is its delivery, also without a commit.
 */
function builderRun(o, attempt, { now, alive, sleeps }) {
  try {
    const CR = require('./clientRunner.js');
    const task = { id: o.id, class: o.class, delivery: o.delivery, attempts: [attempt] };
    const [run] = CR.builderRuns({ tasks: [task] }, { now, ...(alive ? { isAlive: alive } : {}), ...(sleeps ? { sleeps } : {}) });
    return run ? { fresh: run.fresh === true, why: CR.goneReason(run), sync: CR.awaitsSync(run) } : null; // sync: MACH-COUNT-1
  } catch {
    return null; // error-ignored: the quiet time still finds it
  }
}

/**
 * The running attempts whose agent is gone (IN-16, lib/logic/attempt.js goneAgent): per task in running or review, the
 * current attempt after the rows, its agent's transcript (mtime and session), the agent's newest row, the sessions with a
 * SessionEnd row and the orchestrator cursor. An attempt started by tracks.launch (GONE-LAUNCHED: markLaunched stored
 * `launched` { at, pid, heartbeat_file, mode }) is checked too, also without a session id: its pid through
 * lib/pidIdentity.js holderAlive (pid reuse: started = launched.pid_started, else launched.at; not for mode cloud, whose
 * pid is not on this machine) and its heartbeat file (launchedLife). CLIENT-EVENTS-1: a report written since the launch
 * means the run delivered, so its dead pid is no GONE sign, and the output file's mtime counts as a sign of life. Read only; a source that cannot be read gives nothing, so nothing is said.
 * HN-2: the transcript is read through the attempt's own client (transcriptsOf(attempt), lib/clients/index.js). For a
 * client that keeps no transcript only the launch sign can say gone; the missing transcript never does, and without a
 * launch sign the attempt is `unknown` (goneReading).
 * @param {{ tasks: object[], rows: object[], cursor?: object|null,
 *   find: (agentId: string, attempt: object, tr: object) => string|null, sessionOf?: (p: string, tr: object) => string|null,
 *   transcriptsOf?: (attempt: object) => object|null, now?: number, quietMin: number,
 *   alive?: (holder: { pid: number, started: unknown }) => boolean, readBeat?: (file: string) => number|null,
 *   sleeps?: (() => object[])|null }} x sleeps: the machine's proven sleep, for tests (builderRuns reads the real one)
 * @returns {{ id: string, attempt: string, agent: string|null, quietMs: number, sign: string, by?: string, pid?: number }[]}
 */
function goneAttempts(x) {
  return goneReading(x).gone;
}

/**
 * goneAttempts with the attempts it could not judge (HN-2): `unknown` lists the running attempts whose client keeps no
 * transcript (transcriptsOf null) and that no launch sign showed gone, { id, attempt, agent, client, why: 'no-transcript' },
 * so a reader says "unknown" for them instead of nothing.
 * @returns {{ gone: ReturnType<typeof goneAttempts>, unknown: { id: string, attempt: string, agent: string|null,
 *   client: string|null, why: string }[] }}
 */
function goneReading({
  tasks,
  rows,
  cursor = null,
  find,
  sessionOf = (p, tr) => tr?.sessionOfTranscript?.(p) ?? null,
  transcriptsOf = transcriptsOfDefault,
  now = Date.now(),
  quietMin,
  alive = null,
  readBeat = heartbeatMs,
  sleeps = null,
}) {
  const AT = require('./logic/attempt.js');
  const unknown = [];
  if (!(quietMin > 0)) return { gone: [], unknown };
  // HN-8: each ended session keeps its client (a row without one is the legacy client), so goneAgent compares it only
  // with an attempt of the same client.
  const ended = (rows ?? [])
    .filter((r) => r?.event === 'session' && r.trigger === 'end' && r.session_id)
    .map((r) => ({ session_id: r.session_id, client: r.client ?? null }));
  const out = [];
  for (const o of tasks ?? []) {
    if (!['running', 'review'].includes(o?.status) || o.cloud || !AT.hasOpen(o.attempts)) continue;
    const x = AT.current({ attempts: AT.deriveRunning(o.attempts, rows ?? [], { taskId: o.id }).attempts });
    if (x?.state !== 'running') continue;
    const launch = launchedLife(x.launched, { alive, readBeat, report: x.artifacts?.report ?? null });
    if (!x.session_id && !launch) continue;
    // A client without transcripts (fix round 1, M1): only the transcript signs drop (transcript null); the launch sign
    // (dead pid, stale heartbeat) still counts, so a launched Codex track can be gone. Unknown only when nothing is said.
    const tr = transcriptsOf(x);
    let transcript = null;
    try {
      const p = tr && x.session_id ? find(x.session_id, x, tr) : null;
      if (p) transcript = { session: sessionOf(p, tr), mtimeMs: fs.statSync(p).mtimeMs };
    } catch {
      transcript = null; // error-ignored: no transcript known, nothing is said
    }
    // HN-8: only the rows of the attempt's own client are its agent's sign of life (the same id in another client's
    // row is another agent). A client no adapter knows keeps every row: a sign of life only ever holds a GONE back.
    const own = AT.clientIdOf(x);
    const lastRowMs = x.session_id
      ? (rows ?? [])
          .filter((r) => r?.agent_id === x.session_id && (own == null || AT.clientIdOf(r) === own))
          .reduce((m, r) => Math.max(m, Date.parse(r.time ?? '') || -Infinity), -Infinity)
      : null;
    const run = launch ? builderRun(o, x, { now, alive, sleeps }) : null;
    const gone = AT.goneAgent({ attempt: x, transcript, lastRowMs, ended, cursor, now, quietMin, launch, run });
    if (gone) out.push({ id: o.id, attempt: x.id, ...gone });
    else if (!tr) unknown.push({ id: o.id, attempt: x.id, agent: x.session_id ?? null, client: x.client ?? null, why: 'no-transcript' });
  }
  return { gone: out, unknown };
}

module.exports = {
  newestMtime,
  agentsByTask,
  transcriptsRoot,
  findTranscript,
  transcriptFinder,
  lastActivity,
  goneAttempts,
  goneReading,
  launchedLife,
  heartbeatMs,
  SKIP_DIRS,
  MAX_OUTPUT_BYTES,
  launchedOutput,
  launchedRows,
  outputResult,
};

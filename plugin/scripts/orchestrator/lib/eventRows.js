// =============================================================
// eventRows.js: the flow, load and session rows ravenseat appends to the time log (config().timeLog; QUEUE_TIME_LOG
// overrides), next to the agent rows (hook-time.mjs) and the gate and compaction rows (lib/timeLogRows.js).
//
// Why: the queue already knew about fix rounds (queue.json `resumed`), merge conflicts (a blocker), the base gate
// (base-health.json), triage verdicts (queue.json) and pushes (git), but only as the current state, so nothing could
// say "how many first-pass merges this week" or "when was parallelism limited". One appended JSON line per event makes
// that countable. The rows (all with `time` and `event`):
//   fixRound      { task, reason, round, from? }            ravenseat resume (cli/run.mjs), also when receive or merge
//                                                            resumes by itself; reason fix or context; from = the
//                                                            reviewer types that caused it (ravenseat resume --from);
//                                                            rootCause? = lib/fixRound.js ROOT_CAUSES keys (--root-cause)
//   mergeConflict { task, files, branch, guard? }           ravenseat merge stopped in the merge step (cli/merge.mjs);
//                                                            files = "Conflicts in N files." from merge-track.mjs (null
//                                                            when not printed); guard: true when the merge guard stopped
//   baseGate      { tip, ok, skipped, duration_s, made_red_by, fix_task?, note? }
//                                                            every recorded base verdict (cli/baseHealth.mjs
//                                                            recordVerdict): before a merge, after it, the skip rule
//   flakyGate     { tip, commands, source, task? }          a gate command that was red, then green on a rerun on the
//                                                            same sha: the base gate's (cli/baseHealth.mjs, the flaky
//                                                            check) or a track's (gates.mjs, lib/trackFlaky.js; task =
//                                                            the track, source "track gate")
//   ciWatch       { sha, verdict, runs, red, task?, question?, failures? }   failures = [{ name, excerpt }] (inspection)
//                                                            the CI watch's verdict for a pushed commit (cli/ciWatch.mjs)
//   triage       { task, verdict, by? }                    ravenseat triage <id> --verdict
//   push          { remote, branch, from, tip, tasks, task_count, commits, base_health, verdict, detected_at }
//                                                            detected after the fact from the reflog of the remote
//                                                            tracking ref (see pushesFromReflog), at ravenseat fill
//   load          { command, free_memory_pct, cpu_pct, slots, max_slots, running, limited_by, reason, stopped,
//                   stop_reason? }                           one per ravenseat fill and ravenseat start (cli/events.mjs logLoad)
//   session       { session_id, usd, duration_s, api_duration_s, context_tokens, model, five_hour_pct, seven_day_pct,
//                   orchestrator, trigger, + usage columns }
//                                                            the main session's cost from the status line payload;
//                                                            CUMULATIVE per session_id (see sessionDecision). COST-ORCH-1
//                                                            usage columns (only when the session's transcript has been
//                                                            read, see updateSessionUsage): tokens, own_usd, cost_by_kind,
//                                                            model_turns, cache_expiry, cache_expiry_usd, active_s,
//                                                            cache_read_after_5m, pulse, usage_at; also cumulative.
//                                                            LOG-SLIM-1: a row whose read an earlier row has leaves them
//                                                            out (no columns = no new read, never zero)
//   queue-start   { command, running }                      the first start or fill after the queue was idle (AW-5)
//   queue-idle    { since, duration_s }                     pulse-check answered SILENT with no running track while a
//                                                            session was open (queueSessionStep; QUEUE_SESSION_FILE)
//
// Writing a row never changes what the caller does: lib/timeLogRows.js appendRows swallows every error, and the
// callers wrap the building in try/catch too (cli/events.mjs).
// Pure functions, tested in lib/__tests__/eventRows.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Stable integer schema version on every row written to times.jsonl (SEAM-3, plugin/docs/events.md). */
const EVENT_SCHEMA_VERSION = 1;

/** The event names written here (readers that keep only some rows, such as the board, filter on this set). */
const EVENTS = new Set([
  'fixRound',
  'mergeConflict',
  'mergeHook',
  'baseGate',
  'flakyGate',
  'ciWatch',
  'triage',
  'push',
  'load',
  'session',
  'queue-start',
  'queue-idle',
  'launched',
  'runTick',
]);

const iso = (t) => (t == null ? new Date().toISOString() : typeof t === 'number' ? new Date(t).toISOString() : t);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;

// ---- Flow rows --------------------------------------------------------------------------------------------------

function fixRoundRow({ time, task, reason, round, from = [], rootCause = [] }) {
  const row = { schema_v: EVENT_SCHEMA_VERSION, time: iso(time), event: 'fixRound', task, reason: reason ?? null, round: Number.isInteger(round) ? round : null };
  if (Array.isArray(from) && from.length) row.from = [...from];
  if (Array.isArray(rootCause) && rootCause.length) row.rootCause = [...rootCause];
  return row;
}

/**
 * The conflicted file count in a merge step's output: merge-track.mjs's "Conflicts in N files." (0 for its "No
 * conflicts."), otherwise the "CONFLICT (...)" lines of a plain git merge; null when the output says neither.
 */
function conflictFiles(out) {
  const s = String(out ?? '');
  const m = /Conflicts in (\d+) files?\./.exec(s);
  if (m) return Number(m[1]);
  if (/^No conflicts\./m.test(s)) return 0;
  const n = (s.match(/^CONFLICT \(/gm) ?? []).length;
  return n || null;
}

function mergeConflictRow({ time, task, files = null, branch = null, guard = false }) {
  const row = { schema_v: EVENT_SCHEMA_VERSION, time: iso(time), event: 'mergeConflict', task, files: Number.isInteger(files) ? files : null, branch };
  if (guard) row.guard = true;
  return row;
}

/** One recorded base verdict. `run` is the base gate run (durationSec), null for the skip rule. */
function baseGateRow({ time, tip, ok, skipped = null, run = null, madeRedBy = null, fixTask = null, note = null }) {
  const d = num(run?.durationSec);
  const row = {
    schema_v: EVENT_SCHEMA_VERSION,
    time: iso(time),
    event: 'baseGate',
    tip: tip ?? null,
    ok: ok === true,
    skipped: skipped ?? null,
    duration_s: d == null ? null : round1(d),
    made_red_by: madeRedBy?.task ?? null,
  };
  if (fixTask) row.fix_task = fixTask;
  if (note) row.note = note;
  return row;
}

/** A flaky gate command (or several), the base gate's or a track's: red, then green on a rerun on the same sha. */
function flakyGateRow({ time, tip, commands, source = null, task = null }) {
  const row = { schema_v: EVENT_SCHEMA_VERSION, time: iso(time), event: 'flakyGate', tip: tip ?? null, commands: Array.isArray(commands) ? [...commands] : [], source };
  if (task) row.task = task;
  return row;
}

/** The CI watch's verdict for a pushed commit: green, check or infra (the red run count, the task or question). */
function ciWatchRow({ time, sha, verdict, runs = 0, red = 0, task = null, question = null, failures = null }) {
  const row = { schema_v: EVENT_SCHEMA_VERSION, time: iso(time), event: 'ciWatch', sha: sha ?? null, verdict, runs, red };
  if (task) row.task = task;
  if (question) row.question = question;
  // The failed jobs for the inspection queue (lib/failureSignature.js ciFailures): a name and a short, redacted excerpt.
  // Only these two fields, capped, so the time log never holds a whole CI log.
  const list = (Array.isArray(failures) ? failures : [])
    .filter((f) => f && typeof f.name === 'string' && f.name)
    .slice(0, 10)
    .map((f) => ({ name: f.name.slice(0, 200), excerpt: String(f.excerpt ?? '').slice(0, 200) }));
  if (list.length) row.failures = list;
  return row;
}

function triageRow({ time, task, verdict, by = null }) {
  const row = { schema_v: EVENT_SCHEMA_VERSION, time: iso(time), event: 'triage', task, verdict };
  if (by) row.by = by;
  return row;
}

// ---- Load row ---------------------------------------------------------------------------------------------------

/**
 * One load row for fill or start.
 * @param {{ command: string, load: { freeMemoryPct?: number|null, cpuPct?: number|null }|null, slots: object|null,
 *   guard: { stop?: boolean, summary?: string }|null, running: number, override?: boolean }} x
 *   slots = queueLogic.loadSlotsFor, guard = queueLogic.loadGuard; override = --over-load / --force (nothing measured)
 */
function loadRow({ time, command, load, slots, guard, running, override = false }) {
  const row = {
    schema_v: EVENT_SCHEMA_VERSION,
    time: iso(time),
    event: 'load',
    command,
    free_memory_pct: num(load?.freeMemoryPct),
    cpu_pct: num(load?.cpuPct),
    slots: num(slots?.slots),
    max_slots: num(slots?.max),
    running: Number.isInteger(running) ? running : null,
    limited_by: slots?.limited ? (slots.by ?? null) : null,
    reason: slots?.limited ? (slots.reason ?? null) : null,
    stopped: guard?.stop === true,
  };
  if (guard?.stop) row.stop_reason = guard.summary ?? 'the machine is full';
  if (override) row.override = true;
  return row;
}

// ---- Queue session start and end (AW-5) -------------------------------------------------------------------------
//
// A session timeline needs a start and an end, and the time log had neither: the first load row was a guess. The rule:
// start or fill ("active") opens a session once and writes queue-start; pulse-check answering SILENT with no running
// track ("quiet") closes an open session once and writes queue-idle. Everything else writes nothing, so a fill every
// few minutes gives one row. The open flag lives in QUEUE_SESSION_FILE in the data folder (cli/events.mjs).

/** The state file in the data folder: { open, since } for the queue session (queueSessionStep). */
const QUEUE_SESSION_FILE = 'queue-session.json';

/**
 * The next step of the queue session. `prev` is the stored state (anything else counts as no open session).
 * @param {unknown} prev { open: boolean, since: string } or null
 * @param {{ kind: 'active'|'quiet', command?: string, running?: number, time?: string|number }} x
 * @returns {{ row: object|null, next: unknown }}
 */
function queueSessionStep(prev, { kind, command = null, running = null, time } = {}) {
  const open = !!prev && typeof prev === 'object' && prev.open === true;
  const at = iso(time);
  const runningNow = Number.isInteger(running) ? running : null;
  if (kind === 'active' && !open)
    return { row: { schema_v: EVENT_SCHEMA_VERSION, time: at, event: 'queue-start', command, running: runningNow }, next: { open: true, since: at } };
  if (kind === 'quiet' && open && runningNow === 0) {
    const from = Date.parse(prev.since ?? '');
    const duration = Number.isFinite(from) ? Math.max(0, Math.round((Date.parse(at) - from) / 1000)) : null;
    return {
      row: { schema_v: EVENT_SCHEMA_VERSION, time: at, event: 'queue-idle', since: prev.since ?? null, duration_s: duration },
      next: { open: false, since: at },
    };
  }
  return { row: null, next: prev };
}

// ---- Session cost (the status line payload) ---------------------------------------------------------------------
//
// The payload (Claude Code 2.x, code.claude.com/docs/en/statusline) has, for cost: cost.total_cost_usd (the session's
// estimated cost so far at list price, cumulative; it starts over at $0 when /clear starts a new session id),
// cost.total_duration_ms (wall clock), cost.total_api_duration_ms, cost.total_lines_added/removed. It has NO
// cumulative token counts: context_window.total_input_tokens is what is in the context now (the last call), so the row
// keeps that as `context_tokens`, not as a usage sum.

/** The state file in the data folder: the last reading per session (for the throttle and the end/compact rows). */
const SESSION_FILE = 'session-cost.json';
/** A row is written when the cost grew by at least this much since the last row ... */
const SESSION_STEP_USD = 0.5;
/** ... or this long after the last row when it grew at all. */
const SESSION_INTERVAL_MS = 10 * 60 * 1000;
/** The state keeps at most this many sessions (the most recent). */
const SESSION_KEEP = 40;

/**
 * The reading from the status line input, or null when it has no session id or no cost. `client` (form P in
 * plans/host-neutral-2026-12.md): the adapter whose hook payload this is; the hook surface client
 * (lib/clients/hookSurface.js hookClient, HN-10; the status line's) when left out. A client without hooks.status gives null.
 */
function sessionReading(input, now = Date.now(), client = require('./clients/hookSurface.js').hookClient()) {
  // The payload in the core's names (lib/clients/claude/hookInput.js status, through the adapter).
  if (typeof client?.hooks?.status !== 'function') return null;
  const s = client.hooks.status(input);
  const id = typeof s?.session === 'string' && s.session ? s.session : null;
  const usd = num(s?.cost?.total_cost_usd);
  if (!id || usd == null) return null;
  const ms = num(s?.cost?.total_duration_ms);
  const api = num(s?.cost?.total_api_duration_ms);
  // S8: the quota reading at this moment (rate_limits in the payload, only on a subscription), so the time log keeps a
  // history of when the quota burns; rate-limits.json holds only the last reading.
  const pct = (x) => {
    const v = num(x);
    return v == null ? null : round1(v);
  };
  return {
    session_id: id,
    usd: round2(usd),
    duration_s: ms == null ? null : Math.round(ms / 1000),
    api_duration_s: api == null ? null : Math.round(api / 1000),
    context_tokens: num(s?.context?.total_input_tokens),
    model: s?.model?.id ?? null,
    five_hour_pct: pct(s?.limits?.five_hour?.used_percentage),
    seven_day_pct: pct(s?.limits?.seven_day?.used_percentage),
    time: new Date(now).toISOString(),
  };
}

/**
 * What to do with a new reading against the saved one for the same session: `log` = append a session row,
 * `save` = write the state (the cost changed, or a row was logged). The first reading with a cost above 0 is logged.
 */
function sessionDecision(previous, reading, now = Date.now()) {
  if (!reading) return { log: false, save: false };
  if (!previous) return { log: reading.usd > 0, save: true };
  const logged = num(previous.logged_usd) ?? 0;
  const loggedAt = Date.parse(previous.logged_at ?? '');
  const grew = reading.usd - logged;
  // A drop means the counter started over (a resumed session can begin at $0 again): log it, readers handle it.
  const log =
    reading.usd < logged ||
    grew >= SESSION_STEP_USD ||
    (grew > 0 && (!Number.isFinite(loggedAt) || now - loggedAt >= SESSION_INTERVAL_MS));
  return { log, save: log || reading.usd !== previous.usd };
}

/**
 * A session row. `usage` (COST-ORCH-1) is the session's usage state (SESSION_USAGE_FILE, updateSessionUsage): its
 * columns (timeCost.sessionUsageFields) are ADDED after the old ones, which keep their names (a stored format: cost.mjs
 * and lib/trackActivity.js read them). No usage, no extra columns.
 */
function sessionRow({ time, reading, orchestrator = false, trigger, usage = null }) {
  const extra = usageColumns(usage);
  return {
    schema_v: EVENT_SCHEMA_VERSION,
    time: iso(time ?? reading.time),
    event: 'session',
    session_id: reading.session_id,
    usd: reading.usd,
    duration_s: reading.duration_s ?? null,
    api_duration_s: reading.api_duration_s ?? null,
    context_tokens: reading.context_tokens ?? null,
    model: reading.model ?? null,
    five_hour_pct: reading.five_hour_pct ?? null,
    seven_day_pct: reading.seven_day_pct ?? null,
    orchestrator: orchestrator === true,
    trigger,
    ...extra,
  };
}

/** The usage columns of a saved usage entry ({ usage, time }), or {} when there is none. */
function usageColumns(entry) {
  if (!entry || typeof entry !== 'object') return {};
  let fields = null;
  try {
    fields = require('./timeCost.js').sessionUsageFields(entry.usage);
  } catch {
    fields = null; // error-ignored: a broken state only leaves the columns out
  }
  if (!fields) return {};
  return { ...fields, usage_at: typeof entry.time === 'string' ? entry.time : null };
}

/**
 * The session row for a hook (compact, end) from the last saved reading of the session, or null when the status
 * line has saved none (it is not set up, or the session has had no answer yet). The hook input has no cost of its own.
 * COST-ORCH-1: with the session's usage in `state.usage` (readSessionState), the row has the usage columns too.
 */
function sessionRowFromState(state, sessionId, { trigger, orchestrator = false, time } = {}) {
  const reading = sessionId ? state?.sessions?.[sessionId] : null;
  if (!reading || num(reading.usd) == null) return null;
  return sessionRow({ time: iso(time), reading, orchestrator, trigger, usage: state?.usage?.[sessionId] ?? null });
}

/**
 * The saved state ({ sessions: { <id>: reading + logged_usd, logged_at } }); an empty one when missing or broken.
 * COST-ORCH-1: `usage` = the sessions of SESSION_USAGE_FILE in the same folder, when that file has any (so the compact
 * and end hooks get the usage columns without a change). withSession never writes it back into SESSION_FILE. A read the
 * status line's last row already has (`logged_usage_at`, LOG-SLIM-1) is left out.
 */
function readSessionState(file, { usage = true } = {}) {
  let state;
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    state = s && typeof s.sessions === 'object' && s.sessions ? s : { sessions: {} };
  } catch {
    state = { sessions: {} };
  }
  if (usage) {
    const u = readSessionUsage(path.join(path.dirname(file), SESSION_USAGE_FILE));
    // LOG-SLIM-1: only the reads no row has yet. The columns are cumulative and every reader takes a session's growth
    // from read to read (ordered by usage_at), so the same read on the next row adds nothing but bytes.
    const unlogged = Object.entries(u.sessions).filter(([id, e]) => typeof e?.time !== 'string' || e.time !== state.sessions[id]?.logged_usage_at);
    if (unlogged.length) return { ...state, usage: Object.fromEntries(unlogged) };
  }
  return state;
}

// ---- Session usage from the transcript (COST-ORCH-1) -------------------------------------------------------------
//
// The status line payload has no token counts, so the main session's tokens, its cost by kind and its pulse turns are
// read from its own transcript, in steps from a saved byte offset (timeCost.sessionUsageStep), at most
// SESSION_USAGE_STEP_BYTES per call so a hook never stalls on a large transcript (the next call goes on from there).
// hook-time.mjs calls it for the parent session on every SubagentStart and SubagentStop. The state lives in
// SESSION_USAGE_FILE in the data folder: { sessions: { <id>: { file, offset, usage, time } } }. A lock file
// (SESSION_USAGE_LOCK, made with 'wx') keeps two hooks from reading the same bytes twice; a busy lock skips the step
// (the offset is unchanged, so the next call reads those bytes), and a lock older than SESSION_USAGE_LOCK_STALE_MS is
// taken over (a hook that died).

const SESSION_USAGE_FILE = 'session-usage.json';
const SESSION_USAGE_LOCK = 'session-usage.lock';
const SESSION_USAGE_LOCK_STALE_MS = 60_000;
const SESSION_USAGE_STEP_BYTES = 16 * 1024 * 1024;

/** The usage state; an empty one when missing or broken. */
function readSessionUsage(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s.sessions === 'object' && s.sessions ? s : { sessions: {} };
  } catch {
    return { sessions: {} };
  }
}

/** Takes the lock (true) or reports it busy (false); a stale lock is removed and taken. */
function takeUsageLock(lock, now) {
  for (let i = 0; i < 2; i++) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') return false;
      try {
        if (now - fs.statSync(lock).mtimeMs < SESSION_USAGE_LOCK_STALE_MS) return false;
        fs.unlinkSync(lock);
      } catch {
        return false; // error-ignored: someone else took or removed it; skip this step
      }
    }
  }
  return false;
}

/**
 * The complete lines of `file` from byte `start` up to byte `end` and the size the file had at the start (`size`), with
 * the byte offset after the last complete line in `pos.offset`. A last line without its "\n" (still being written) is
 * left for the next step. The first line is always taken when complete, even past `end`, so one line longer than the
 * step never stalls the reader.
 */
function* completeLines(readLines, file, start, end, size, pos) {
  let at = start;
  for (const line of readLines(file, { start })) {
    const next = at + Buffer.byteLength(line, 'utf8') + 1;
    if (next > size || (next > end && at > start)) break;
    at = next;
    pos.offset = at;
    yield line;
  }
}

/**
 * COST-FORK-DEDUP-1: the lines without the rows another session wrote. A forked session's transcript starts with a copy
 * of the source's rows, and each copied row keeps the source's `sessionId` (checked on real forks, Claude Code 2.1.289 to
 * 2.1.326: same message ids, usage, timestamps and sessionId). The source session has paid for them, so counting them
 * here too would double them. `own` = the ids that mean this session; a row without a sessionId counts.
 */
function* ownLines(lines, parse, own) {
  const marks = own.map((id) => `"sessionId":${JSON.stringify(id)}`);
  for (const line of lines) {
    // The quick test spares nearly every line of a session that is no copy a second parse.
    if (!marks.some((m) => line.includes(m))) {
      const id = parse(line)?.sessionId;
      if (typeof id === 'string' && id && !own.includes(id)) continue;
    }
    yield line;
  }
}

/**
 * One step for a main session: reads the new bytes of its transcript and saves the usage. Returns the saved entry
 * ({ file, offset, usage, time }), or null when it did nothing (no id or file, the lock busy, nothing new, an error).
 * Never throws.
 * @param {string} folder  the data folder
 * @param {{ session: string, transcript: string, idleGapMin?: number, now?: number, maxBytes?: number,
 *   readLines?: (file: string, o: { start: number }) => Iterable<string>, client?: unknown }} x  client (HN-3a, form S):
 *   the row or client id the session belongs to; its adapter reads the transcript. Left out: the host's own session
 *   (lib/hostSession.js hostClient, HN-10). A client without transcripts or entries does nothing (null): not measured,
 *   never read as Claude.
 */
function updateSessionUsage(folder, { session, transcript, idleGapMin, now = Date.now(), maxBytes = SESSION_USAGE_STEP_BYTES, readLines = null, client }) {
  if (!folder || !session || !transcript) return null;
  const TK = require('./timeCost.js');
  let read = readLines;
  // timeCost's entriesFor(undefined) is the host's reader too, so the rows and the lines come from one adapter.
  const entries = TK.entriesFor(client);
  if (!entries) return null;
  const adapter = client !== undefined ? require('./clients/index.js').source(client ?? null) : require('./hostSession.js').hostClient();
  read ??= adapter?.transcripts?.readLines ?? null;
  if (typeof read !== 'function') return null;
  const lock = path.join(folder, SESSION_USAGE_LOCK);
  if (!takeUsageLock(lock, Date.now())) return null; // the lock's age is real time, never the caller's `now`
  try {
    const size = fs.statSync(transcript).size;
    const file = path.join(folder, SESSION_USAGE_FILE);
    const state = readSessionUsage(file);
    let entry = state.sessions[session];
    // Another file for the session, or a file that shrank (rewritten): start over.
    if (!entry || entry.file !== transcript || !(entry.offset <= size)) entry = { file: transcript, offset: 0, usage: null };
    if (entry.offset >= size) return null;
    const pos = { offset: entry.offset };
    const end = Math.min(size, entry.offset + Math.max(1, Number(maxBytes) || SESSION_USAGE_STEP_BYTES));
    // The transcript is named after its session, so that name is this session too, whatever id the hook gave.
    const own = [String(session), path.basename(transcript, '.jsonl')];
    const lines = ownLines(completeLines(read, transcript, entry.offset, end, size, pos), entries.parse, own);
    const usage = TK.sessionUsageStep(entry.usage, lines, {
      idleGapMin,
      ...(client !== undefined ? { client } : {}),
    });
    if (pos.offset === entry.offset) return null;
    const next = { file: transcript, offset: pos.offset, usage, time: new Date(now).toISOString() };
    const all = { ...state.sessions, [session]: next };
    const kept = Object.entries(all)
      .sort((x, y) => Date.parse(y[1]?.time ?? '') - Date.parse(x[1]?.time ?? ''))
      .slice(0, SESSION_KEEP);
    require('./store/fileBackend.js').writeText(file, JSON.stringify({ sessions: Object.fromEntries(kept) }) + '\n');
    return next;
  } catch {
    return null; // error-ignored: measurement only; the offset is unchanged, so the next call tries again
  } finally {
    try {
      fs.unlinkSync(lock);
    } catch {
      // error-ignored: a lock left behind goes stale and is taken over
    }
  }
}

/** The state with the session's new entry, pruned to the SESSION_KEEP most recent sessions. */
function withSession(state, reading, { logged = false } = {}) {
  const previous = state?.sessions?.[reading.session_id] ?? {};
  // The read the logged row took its usage columns from (none when readSessionState left it out: already logged).
  const usageAt = (logged ? state?.usage?.[reading.session_id]?.time : null) ?? previous.logged_usage_at;
  const entry = {
    ...reading,
    logged_usd: logged ? reading.usd : (previous.logged_usd ?? null),
    logged_at: logged ? reading.time : (previous.logged_at ?? null),
    ...(usageAt ? { logged_usage_at: usageAt } : {}),
  };
  const all = { ...(state?.sessions ?? {}), [reading.session_id]: entry };
  const kept = Object.entries(all)
    .sort((x, y) => Date.parse(y[1].time ?? '') - Date.parse(x[1].time ?? ''))
    .slice(0, SESSION_KEEP);
  return { sessions: Object.fromEntries(kept) };
}

/**
 * Writes the state atomically through lib/store/fileBackend.js writeText: a unique tmp name, renameWithRetry, the tmp
 * removed when the rename fails (GL-3: several status lines at once leaked session-cost.json.*.tmp). Never throws:
 * false when it could not be written.
 */
function writeSessionState(file, state) {
  try {
    require('./store/fileBackend.js').writeText(file, JSON.stringify(state) + '\n');
    return true;
  } catch {
    return false; // error-ignored: the state only throttles the rows
  }
}

/**
 * EFF-0a: does a status line write the session rows? Only the queue's status line (statusline.mjs) writes them, and
 * only where Claude Code reads a `statusLine` setting: the user file (<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json),
 * the project's .claude/settings.json and .claude/settings.local.json. `settings` holds what each file has for
 * `statusLine` (undefined when the file or the key is missing; an unreadable file is left out by the caller).
 * Returns null when one of them runs statusline.mjs, else { kind: 'missing'|'other', message, fix } for doctor's
 * one INFO row. Read only: the fix is the exact setting and `setup --settings`, which offers it; nothing is changed here.
 * @param {{ file: string, statusLine: any }[]} settings
 * @param {{ command: string, cli?: string }} o  the command that runs this copy's statusline.mjs
 */
function statusLineCheck(settings, { command, cli = 'ravenseat' }) {
  const set = (settings ?? []).filter((s) => s && s.statusLine !== undefined && s.statusLine !== null);
  const isOurs = (v) => /scripts[\\/]+orchestrator[\\/]+statusline\.mjs/.test(String(v?.command ?? ''));
  if (set.some((s) => isOurs(s.statusLine))) return null;
  const setting = JSON.stringify({ statusLine: { type: 'command', command, padding: 0 } });
  const why = "so no session rows: the orchestrator's own cost (orchestration overhead) is missing from ravenseat cost";
  if (set.length)
    return {
      kind: 'other',
      message: `the status line in ${set.map((s) => s.file).join(', ')} is your own, not the queue's, ${why}`,
      fix: `keep yours, or call the queue's from it; the queue's setting is ${setting}`,
    };
  return {
    kind: 'missing',
    message: `no statusLine setting, ${why}`,
    fix: `${cli} setup --settings offers it (in .claude/settings.local.json), or add ${setting}`,
  };
}

// ---- Pushes from the reflog of the remote tracking ref ----------------------------------------------------------
//
// WHY THE REFLOG: the push guard (a PreToolUse hook) sees the command but not whether the push went through, and
// push-check runs BEFORE a push. After a successful `git push <remote> <base>` git moves refs/remotes/<remote>/<base>
// and writes "update by push" in that ref's reflog, with the time; a fetch writes "fetch: ..." instead. So the reflog
// says exactly which pushes happened and when, also pushes made by the owner by hand, and `ravenseat fill` reads it
// (one git call) and logs the new ones. The batch of a push is the first-parent line between the ref before it (the
// next older reflog entry) and the pushed tip. Requires reflogs for remote refs (core.logAllRefUpdates, on by default
// in a non-bare repo); without them no push row is written.

/** The reflog format for `git reflog show --date=unix`: sha, subject and the selector with the unix time. */
const REFLOG_FORMAT = '%H%x1f%gs%x1f%gd';

/** Parses the reflog lines (newest first): [{ sha, subject, time (ms) }]. */
function parseReflog(out) {
  const US = String.fromCharCode(0x1f);
  const rows = [];
  for (const line of String(out ?? '').split(/\r?\n/)) {
    const [sha, subject, sel] = line.split(US);
    if (!sha || !sel) continue;
    const m = /@\{(\d+)\}/.exec(sel);
    if (!m) continue;
    rows.push({ sha: sha.trim(), subject: String(subject ?? '').trim(), time: Number(m[1]) * 1000 });
  }
  return rows;
}

/**
 * The pushes in the reflog newer than `since` (ms), oldest first: { from, tip, time }. `from` is the ref before the
 * push (the next older entry); a push with no older entry is skipped (its batch is unknown).
 */
function pushesFromReflog(entries, { since = 0 } = {}) {
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!(e.time > since) || !/^update by push/.test(e.subject)) continue;
    const before = entries[i + 1];
    if (!before) continue;
    out.push({ from: before.sha, tip: e.sha, time: e.time });
  }
  return out.reverse();
}

function pushRow({ time, detectedAt, remote, branch, from, tip, batch, health = 'unknown', verdict = null }) {
  return {
    schema_v: EVENT_SCHEMA_VERSION,
    time: iso(time),
    event: 'push',
    remote,
    branch,
    from,
    tip,
    tasks: batch?.tasks ?? [],
    task_count: batch?.taskCount ?? 0,
    commits: batch?.commits ?? null,
    base_health: health,
    verdict,
    detected_at: iso(detectedAt),
  };
}

module.exports = {
  EVENT_SCHEMA_VERSION,
  EVENTS,
  fixRoundRow,
  conflictFiles,
  mergeConflictRow,
  baseGateRow,
  flakyGateRow,
  ciWatchRow,
  triageRow,
  loadRow,
  QUEUE_SESSION_FILE,
  queueSessionStep,
  SESSION_FILE,
  SESSION_STEP_USD,
  SESSION_INTERVAL_MS,
  SESSION_KEEP,
  sessionReading,
  sessionDecision,
  sessionRow,
  sessionRowFromState,
  readSessionState,
  withSession,
  writeSessionState,
  statusLineCheck,
  REFLOG_FORMAT,
  parseReflog,
  pushesFromReflog,
  pushRow,
  SESSION_USAGE_FILE,
  SESSION_USAGE_LOCK,
  SESSION_USAGE_STEP_BYTES,
  readSessionUsage,
  updateSessionUsage,
};

// =============================================================
// logic/attempt.js: the attempt, one try at a task by one agent: who ran, under which guard, and how it ended.
//
// A task's `attempts: []` in queue.json holds the records, oldest first; the last one is the current attempt:
//   { id: "a<N>", client, role, round, state, session_id?, reserved, started?, ended?, outcome?, base_sha, delivered_sha?,
//     evidence?: [<gate evidence id>], guard: { sandbox, network, hooks }, artifacts: { report, handover },
//     work_root?: the root of the work folder its mission names (cli/tracks.mjs reserveAttempt) }
// (and usage { input, output, cached, source }, when a launched client's event stream gave it at receive: CLIENT-EVENTS-1,
// recordReceive). `client` is the adapter id, `guard` comes from the adapter's
// capabilities (guardFor), never from its name. `evidence` points into the gate evidence store: the attempt answers
// "who ran and how did it end", the evidence "what was checked, on which commit" (lib/gateEvidence.js).
//
// The states: reserved -> running -> ended, and reserved -> ended for a reservation that never ran. Expired is not a
// state: it is how an old reservation reads (isExpired), so an agent that starts late still turns it into running.
//
// Double start. A running attempt blocks a new one until it is closed; a reservation does not, except for the minute its own
// command starts the builder (reserve).
// For a client with a runner this can be a guarantee (phase 2). For Claude it is BEST EFFORT, because the queue never
// starts the agent: it prints the Agent call and the orchestrator session makes it. `running` is derived from the
// SubagentStart row in the time log (hook-time.mjs writes no attempt; the one thing it sets in queue.json is a continued
// track's own task running, waiting at most 1 s for the lock: lib/reportJoin.js setContinuedRunning). It can fail when:
//   1. The agent starts from the same reservation twice: nothing goes through the queue, so nothing can refuse it. The
//      second agent has the same label and the same attempt. The same goes for the time before the first row exists: a
//      second start in that gap sees a reservation, which does not block.
//   2. No row: the hook is not installed, has a narrow matcher, or failed (it fails open). The reservation expires.
//   3. A row without a label: the hook fired before the transcript was written, and the transcript cannot be found or
//      has no track label when the queue reads (relabelRows). The row is not matched, so the attempt stays reserved.
//   4. A stop row while the agent lives on: SendMessage resumes a stopped agent without a start row, the end gate
//      (hook-track-end.mjs) can refuse a stop after hook-time wrote its row, and recordKilledAgents can write a killed
//      row for an agent that is only quiet. The attempt reads as ended, and a new one is allowed.
//   5. The rows are read before the lock (the log is large; see cmdStart), so a row written in that moment is missed.
//   6. The paths with no attempt at all: ravenseat pick of a Claude task, and ravenseat cloud. (CLW-1: pick of a task for
//      a hand-run client, Codex or Antigravity, reserves a fresh attempt with its own report path; receive refuses a
//      RESULT line that names another attempt, foreignReports.)
// A false block is the other direction: an agent killed without a stop row stays running until `ravenseat attempt close`.
//
// Everything here is pure: no file system, no exit. Text for the caller to print, values in and values out.
// Used by cli/tracks.mjs, cli/run.mjs, cli/merge.mjs and cli/attempt.mjs. Tested in lib/__tests__/attempt.test.ts and,
// through real processes, __tests__/queueAttempt.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const TK = require('../timeCost.js');

/** How long a reservation without a start row counts as live (config attempts.reservationTtlMin). */
const DEFAULT_RESERVATION_TTL_MIN = 30;
/** What `ravenseat attempt close --outcome` takes. */
const CLOSE_OUTCOMES = Object.freeze(['delivered', 'failed', 'interrupted', 'abandoned']);

/** The reservation bound in minutes from the config; the default for a missing or unusable value. */
function reservationTtlMin(config) {
  const v = config?.attempts?.reservationTtlMin;
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_RESERVATION_TTL_MIN;
}

/**
 * The guard an attempt runs under, from the adapter's capabilities. `network` says what stands between the agent and
 * the network: the OS sandbox, the queue's hooks, or nothing. What the adapter can do, not a measurement of the run.
 */
function guardFor(capabilities) {
  const sandbox = capabilities?.sandbox === true;
  const hooks = capabilities?.hooks === true;
  return { sandbox, network: sandbox ? 'sandbox' : hooks ? 'hook' : 'none', hooks };
}

/**
 * Where the attempt's report and handover belong: <scratch>/<id>/a<N>/, only for a client that declares
 * `attemptFolder` (its runner moves the files there), or when the caller asks for it (`asked`, CLW-1: a hand-run
 * Codex or Antigravity line names this report path). Claude does not: its agent writes where the mission says
 * (<scratch>/<id>/ or <id>-r<N>/) and the mission text must stay byte-identical, so both are null and findTrackReport
 * uses its mtime rule.
 */
function artifactsFor({ capabilities, scratch, taskId, n, asked = false }) {
  if ((capabilities?.attemptFolder !== true && asked !== true) || !scratch) return { report: null, handover: null };
  const folder = path.join(scratch, taskId, `a${n}`);
  return { report: path.join(folder, 'track-result.md'), handover: path.join(folder, 'handover.md') };
}

/** The current attempt of a task: the last one, or null. */
function current(o) {
  return o?.attempts?.length ? o.attempts[o.attempts.length - 1] : null;
}

/** Does the list have an attempt that has not ended? (Then the time log has something to say about it.) */
const hasOpen = (attempts) => (attempts ?? []).some((x) => x.state !== 'ended');

/** A reservation past its bound. It no longer counts as live; a start row still makes it running. */
function isExpired(x, { now, ttlMin = DEFAULT_RESERVATION_TTL_MIN }) {
  return x.state === 'reserved' && now - Date.parse(x.reserved) > ttlMin * 60_000;
}

/** The state to show: the stored one, or `expired` for a reservation past its bound. */
const shownState = (x, o) => (isExpired(x, o) ? 'expired' : x.state);

/** The attempt that blocks a new one: a running one, or null. A reservation never blocks. */
const startBlock = (attempts) => (attempts ?? []).find((x) => x.state === 'running') ?? null;

/**
 * AGY-FOREGROUND-1: a reservation that `ravenseat start <id> --run` has taken (lib/clientLaunch.js takePrepared) and not yet
 * launched. `starting`: within the launch limit, so its builder may still come. `lost`: past it, so it is given up; a command
 * that was only slow sees that before it launches (keepTaken there). Null: not taken.
 */
function takenState(x, nowMs) {
  if (x.state !== 'reserved' || !x.prepared?.taken) return null;
  const limitMs = require('../trackLauncher.js').DEFAULT_TIMEOUT_SEC * 1000;
  const at = Date.parse(x.prepared.taken);
  return Number.isFinite(at) && nowMs - at <= limitMs ? 'starting' : 'lost';
}

/** The refusal when an attempt blocks (reserve). `ravenseat` is the command to write in the hint. */
function blockMessage(taskId, x, ravenseat) {
  if (x.state === 'reserved')
    return `${taskId}: the command of attempt ${x.id} was run at ${x.prepared?.taken} and is starting its builder, so a new one cannot start yet. Next: run this again in a minute`;
  return (
    `${taskId}: attempt ${x.id} is running${x.session_id ? ` (agent ${x.session_id})` : ''}, so a new one cannot start. ` +
    `If that agent is gone: ${ravenseat} attempt close ${taskId} --outcome interrupted`
  );
}

const ended = (x, outcome, now) => ({ ...x, state: 'ended', ended: now, outcome });

/**
 * Reserves an attempt (the caller holds the queue lock). A running attempt blocks: `{ blocked }`. A live reservation for
 * the same round is the same attempt, so two starts give one. Any other reservation never ran and is closed (`expired`
 * or `superseded`), so it never stops the next start.
 * AGY-FOREGROUND-1: one a command has taken (takenState) is never given up while its builder may still come: another round or
 * a pick is `blocked` by it. Past the launch limit it is closed (`launch-failed`) and a new one reserved, also for the same round.
 * CLW-1: `fresh` never reuses a live reservation (a new `pick` is a new hand run, so an earlier run's report is not this
 * one's), and `attemptFolder` gives the attempt its own report path (artifactsFor) for a client without one.
 * @param {object[]|undefined} attempts the task's list, after deriveRunning
 * @param {{ client: string, role?: string, round: number, baseSha?: string|null, now: string, capabilities: object,
 *   scratch?: string|null, taskId: string, ttlMin?: number, fresh?: boolean, attemptFolder?: boolean }} o
 * @returns {{ attempts: object[], attempt?: object, created?: boolean, blocked?: object }}
 */
function reserve(attempts, o) {
  const list = attempts ?? [];
  const blocked = startBlock(list);
  if (blocked) return { attempts: list, blocked };
  const nowMs = Date.parse(o.now);
  const live = o.fresh ? null : list.find(
    (x) => x.state === 'reserved' && x.round === o.round && !isExpired(x, { now: nowMs, ttlMin: o.ttlMin }) && takenState(x, nowMs) !== 'lost',
  );
  if (live) return { attempts: list, attempt: live, created: false };
  const starting = list.find((x) => takenState(x, nowMs) === 'starting');
  if (starting) return { attempts: list, blocked: starting };
  const n = list.reduce((max, x) => Math.max(max, Number(String(x.id).slice(1)) || 0), 0) + 1;
  const attempt = {
    id: `a${n}`,
    client: o.client,
    role: o.role ?? 'track',
    round: o.round,
    state: 'reserved',
    reserved: o.now,
    base_sha: o.baseSha ?? null,
    guard: guardFor(o.capabilities),
    artifacts: artifactsFor({ capabilities: o.capabilities, scratch: o.scratch, taskId: o.taskId, n, asked: o.attemptFolder }),
  };
  const why = (x) => (takenState(x, nowMs) ? 'launch-failed' : isExpired(x, { now: nowMs, ttlMin: o.ttlMin }) ? 'expired' : 'superseded');
  const closed = list.map((x) => (x.state === 'reserved' ? ended(x, why(x), o.now) : x));
  return { attempts: [...closed, attempt], attempt, created: true };
}

/**
 * HN-8: the client id a time log row, an attempt or a cursor's `host` belongs to (lib/clients/index.js source(): a record
 * without a client field is the legacy client, whose hooks wrote every older row), or null for a client no adapter has.
 * Agent and session ids are compared only within one client, so a Codex thread id never meets a Claude agent id.
 * @param {string|null|undefined|{ client?: string|null }} rowOrId
 * @returns {string|null}
 */
function clientIdOf(rowOrId) {
  try {
    return require('../clients/index.js').source(rowOrId)?.id ?? null;
  } catch {
    return null; // error-ignored: an unreadable registry knows no client, so nothing is compared
  }
}

/**
 * HN-8: one agent row of the time log as every client writes it (hook-time.mjs for Claude; the Codex and Antigravity
 * event readers' agentRow for a bridge): `agent_id` is the worker's own id (Claude agent id, Codex thread id,
 * Antigravity conversationId) and `client` says whose id it is. Older rows have no `client` and read as the legacy client.
 * @param {{ client: string, agentId: string|null, agentType?: string|null, event: 'start'|'done', time: string,
 *   wave?: string, track?: string|null }} o
 */
function agentRow({ client, agentId, agentType = null, event, time, wave = 'unknown', track = null }) {
  return {
    schema_v: 1,
    time,
    wave,
    track: track ?? (String(agentId ?? '').slice(0, 12) || 'unknown'),
    event,
    agent_id: agentId ?? null,
    agent_type: agentType ?? null,
    client,
  };
}

/**
 * HN-8b: the session end row of a launched client run (the shape hook-session-end.mjs writes for Claude, without its cost
 * reading: the stream gives none). `client` keeps goneReading from comparing it with another client's session.
 * @param {{ client: string, sessionId: string, time: string }} o
 */
function sessionEndRow({ client, sessionId, time }) {
  return { schema_v: 1, time, event: 'session', session_id: sessionId, orchestrator: false, trigger: 'end', client };
}

/** The track label an attempt's agent logs under: `<id>`, or `<id>-r<N>` for a round (the mission's prompt file). */
const labelFor = (taskId, round) => (round ? `${taskId}-r${round}` : taskId);

/** The agent rows that belong to an attempt, per agent id, in log order. */
function rowsOfAttempt(x, rows, taskId) {
  const label = labelFor(taskId, x.round);
  const from = Date.parse(x.reserved);
  // HN-8: only the rows of the attempt's own client, so its session_id is its worker's id. An attempt whose client no
  // adapter knows keeps the older rule (every row).
  const own = clientIdOf(x);
  const sameClient = (r) => own == null || clientIdOf(r) === own;
  const anyClient = (r) =>
    r?.agent_id && (r.event === 'start' || r.event === 'done') && TK.isBuildAgent(r.agent_type) && Date.parse(r.time) >= from;
  const inScope = (r) => anyClient(r) && sameClient(r);
  // One labelled row is enough: a start row from before the transcript existed joins through the same agent's other rows.
  const agents = new Set(rows.filter((r) => inScope(r) && r.track === label).map((r) => r.agent_id));
  const byAgent = new Map();
  for (const r of rows) {
    if (!inScope(r) || !agents.has(r.agent_id)) continue;
    if (!byAgent.has(r.agent_id)) byAgent.set(r.agent_id, []);
    byAgent.get(r.agent_id).push(r);
  }
  // AUD-B1-3 (5): an agent joins only with a start row of its own in scope. A late done row of an older agent (a killed
  // row stamped now by recordKilledAgents) would otherwise end a fresh reservation of the same round before it ran.
  for (const [id, list] of byAgent) if (!list.some((r) => r.event === 'start')) byAgent.delete(id);
  return byAgent;
}

/** One open attempt after its rows; the same object when they change nothing. */
function applyRows(x, byAgent) {
  if (!byAgent.size) return x;
  const firsts = [...byAgent].map(([agent, list]) => ({ agent, time: list[0].time }));
  const earliest = firsts.reduce((m, f) => (Date.parse(f.time) < Date.parse(m.time) ? f : m));
  const newest = firsts.reduce((m, f) => (Date.parse(f.time) >= Date.parse(m.time) ? f : m));
  const lasts = [...byAgent.values()].map((list) => list[list.length - 1]);
  const next = { ...x, state: 'running', started: x.started ?? earliest.time, session_id: newest.agent };
  // Every agent has stopped: nothing is running any more. Without this a continuation after PARTIAL, which today needs
  // no receive, would be refused. See point 4 at the top for when the row can be wrong.
  if (lasts.every((r) => r.event === 'done')) {
    const stop = lasts.reduce((m, r) => (Date.parse(r.time) >= Date.parse(m.time) ? r : m));
    return ended(next, lasts.some((r) => r.killed) ? 'interrupted' : 'stopped', stop.time);
  }
  return x.state === 'running' && x.session_id === next.session_id && x.started === next.started ? x : next;
}

/**
 * Derives the states from the time log: a row with the attempt's label turns reserved into running, and a stop row of
 * every agent ends it. Only a build agent's rows count (a reviewer's label is the task id too), and only rows from
 * after the reservation (an older agent had an earlier attempt). An ended attempt is never reopened. Never mutates.
 * @param {object[]|undefined} attempts
 * @param {object[]} rows the time log rows (timeCost.readRows), in log order
 * @param {{ taskId: string }} o
 * @returns {{ attempts: object[]|undefined, changed: boolean }} the same list when nothing changed
 */
function deriveRunning(attempts, rows, { taskId }) {
  if (!attempts?.length || !rows?.length) return { attempts, changed: false };
  let changed = false;
  const out = attempts.map((x) => {
    if (x.state === 'ended') return x;
    const next = applyRows(x, rowsOfAttempt(x, rows, taskId));
    if (next !== x) changed = true;
    return next;
  });
  return { attempts: changed ? out : attempts, changed };
}

/**
 * Fills in the track label of the build agents' rows that lack one (the hook fired before the transcript was written,
 * so the row's label is the agent id or null), by what `lookup(agentId)` says. Only rows at or after `from`, and once
 * per agent, so the caller's lookup can read a transcript. Never mutates.
 */
function relabelRows(rows, lookup, { from }) {
  const known = new Map();
  return (rows ?? []).map((r) => {
    if (!r?.agent_id || !TK.isBuildAgent(r.agent_type) || !(Date.parse(r.time) >= from)) return r;
    if (r.track && !String(r.agent_id).startsWith(r.track)) return r;
    if (!known.has(r.agent_id)) known.set(r.agent_id, lookup(r.agent_id));
    const track = known.get(r.agent_id);
    return track ? { ...r, track } : r;
  });
}

/**
 * Closes the open attempt by hand (`ravenseat attempt close`).
 * @returns {{ attempts?: object[], closed?: object, error?: string }}
 */
function close(attempts, { outcome, now }) {
  if (!CLOSE_OUTCOMES.includes(outcome)) return { error: `--outcome must be one of ${CLOSE_OUTCOMES.join(', ')}` };
  const open = (attempts ?? []).find((x) => x.state !== 'ended');
  if (!open) return { error: 'no open attempt to close' };
  const closed = ended(open, outcome, now);
  return { attempts: attempts.map((x) => (x === open ? closed : x)), closed };
}

/**
 * AUD-B1-3 (1): `set <id> waiting|done|cancelled` ends the open attempt only when the queue can show its agent is gone
 * (`gone`: a findGone entry, quiet and its session over), and only while that attempt is still the open one. A dead
 * agent's attempt then no longer blocks every later fill; an attempt whose agent may be alive is never closed, so a
 * second agent cannot start beside it. The same list when nothing is closed.
 * @param {object[]|undefined} attempts
 * @param {{ attempt?: string }|null} gone
 * @param {{ now: string, outcome?: string }} o
 */
function closeGone(attempts, gone, { now, outcome = 'interrupted' }) {
  const open = (attempts ?? []).find((x) => x.state !== 'ended');
  if (!gone?.attempt || !open || open.id !== gone.attempt) return attempts;
  return close(attempts, { outcome, now }).attempts ?? attempts;
}

/**
 * AUD-B1-3 (2): is this fix round the new-agent fallback after a round that continued the old agent? The continue line
 * says to use `--new-agent` when that agent cannot be reached, so the old round's unchanged tip is no proof the round
 * ran: no "committed nothing" plateau for it.
 * @param {object[]|undefined} resumed the task's `resumed` entries
 * @param {boolean} newAgent `--new-agent` was given
 */
function newAgentAfterContinue(resumed, newAgent) {
  return newAgent === true && (resumed ?? []).filter((r) => r?.reason === 'fix').at(-1)?.mode === 'continue';
}

/**
 * AUD-B1-3 (7d): the `resumed` list after a continued round. A round receive made that no agent ran (`again`) is the
 * same round: its entry takes `update` (mode, agent, answer) and no second entry is added, since the fix-round cap
 * counts the entries. Never mutates.
 */
function continueRound(resumed, entry, { again = false, update = {} } = {}) {
  const list = resumed ?? [];
  if (!again || !list.length) return [...list, entry];
  return [...list.slice(0, -1), { ...list[list.length - 1], ...update }];
}

/**
 * AUD-B1-3 (6c): the worktrees in `git worktree list --porcelain` output that have `branch` checked out, with `main`
 * for the main checkout (always the first block). The caller never detaches the main checkout.
 * @returns {{ dir: string, main: boolean }[]}
 */
function branchHolders(list, branch) {
  return String(list ?? '')
    .split(/\r?\n\r?\n/)
    .map((blk, i) => ({ blk, main: i === 0 }))
    .filter(({ blk }) => blk.split(/\r?\n/).includes(`branch refs/heads/${branch}`))
    .map(({ blk, main }) => ({ dir: (/^worktree (.+)$/m.exec(blk) ?? [])[1] ?? null, main }))
    .filter((x) => x.dir);
}

/**
 * Is a running attempt's agent gone (IN-16)? An agent dies with the app that ran it, and then writes no stop row, so its
 * attempt stays running and blocks a new one. Gone takes BOTH of:
 *   1. quiet: no transcript write, no time log row, no launcher heartbeat and no launch for `quietMin` minutes (the
 *      SILENT clock, limits.silentMin; there is no second clock), and
 *   2. a sign its agent is over, where the queue can see one: a SessionEnd row for the session the transcript belongs
 *      to (`ended`), the orchestrator cursor bound to another session after the agent's last sign of life (the app
 *      restarted and a new session took over), or, for a track started by tracks.launch (GONE-LAUNCHED, `launch`), its
 *      launched process has exited (`pidDead`, lib/pidIdentity.js holderAlive in the caller) or it was given a heartbeat
 *      file (`heartbeat`): the beat is counted in the quiet clock, so quiet then means the beat went stale.
 * A dead pid alone is not enough: a launcher may hand back a wrapper's pid that exits at once while the agent runs on,
 * so the quiet time applies to the launched sign too.
 * BUILDER-CRASH-1: a builder of our own runner (`run`, lib/clientRunner.js builderRuns) needs no quiet time: its pid is the
 * runner's own, it beats every 30 s and it writes a finish file. With a reason to be gone (`run.why`, goneReason) it is gone
 * now (`builder-ended`), and while its beat is fresh it is never gone, whatever the other signs say.
 * No transcript and no launch sign, quiet off (0) or only one of the two: null, so nothing is said. Read only: never ends
 * anything. Pure: the caller reads the pid and the heartbeat file (lib/trackActivity.js goneAttempts).
 * Friction: none. A line in the pulse check and the takeover (0 tokens, never a stop), so on with no setting; it uses
 * limits.silentMin, whose 0 turns it off with SILENT.
 * @param {{ attempt: object|null, transcript: { session: string|null, mtimeMs: number|null }|null, lastRowMs?: number|null,
 *   ended?: Iterable<string|{ session_id: string, client?: string|null }>,
 *   cursor?: { session_id?: string, session_id_time?: number, host?: string }|null, now: number, quietMin: number,
 *   launch?: { pid?: number|null, pidDead?: boolean, heartbeat?: boolean, beatMs?: number|null, atMs?: number|null,
 *     outMs?: number|null, delivered?: boolean }|null, run?: { fresh: boolean, why: string|null, sync?: boolean }|null }} x
 *   sync (also returned, MACH-COUNT-1): the work may still be on another machine, so goneLine names machines sync
 * @returns {null | { agent: string|null, quietMs: number, sign: 'session-ended'|'new-session'|'launched-dead'|'builder-ended',
 *   by?: 'pid'|'heartbeat', pid?: number, why?: string }}
 */
function goneAgent({ attempt, transcript, lastRowMs = null, ended = [], cursor = null, now, quietMin, launch = null, run = null }) {
  if (attempt?.state !== 'running' || !(quietMin > 0) || run?.fresh) return null;
  const session = transcript?.session ?? null;
  // CLIENT-EVENTS-1: a launched run that wrote its report after the launch has delivered (receive is next), so a dead
  // pid there is the run's normal end, not a gone agent.
  const launchSign = launch?.delivered ? null : launch?.pidDead ? 'pid' : launch?.heartbeat ? 'heartbeat' : null;
  if (!session && !launchSign && !run?.why) return null;
  // The output file's mtime (outMs) is a sign of life too: a run that still writes its event stream is not quiet.
  const times = [session ? transcript.mtimeMs : null, lastRowMs, launch?.beatMs, launch?.atMs, launch?.outMs]
    .filter((t) => t != null)
    .map(Number)
    .filter(Number.isFinite);
  if (run?.why) return { agent: attempt.session_id ?? null, quietMs: times.length ? Math.max(0, now - Math.max(...times)) : 0, sign: 'builder-ended', why: run.why, ...(run.sync ? { sync: true } : {}) };
  if (!times.length) return null;
  const last = Math.max(...times);
  if (now - last < quietMin * 60_000) return null;
  const base = { agent: attempt.session_id ?? null, quietMs: now - last, ...(attempt.launched?.machine ? { sync: true } : {}) };
  // HN-8: the session signs compare ids within the attempt's own client only. An ended entry is a session id of the
  // legacy client (a string) or { session_id, client }; the cursor's session belongs to its `host`. A client no adapter
  // knows compares nothing, so only the launch sign can speak for it.
  const client = clientIdOf(attempt);
  const ownEnded = new Set(
    [...(ended ?? [])]
      .filter((e) => client != null && clientIdOf(typeof e === 'string' ? null : e) === client)
      .map((e) => (typeof e === 'string' ? e : e?.session_id)),
  );
  if (session && ownEnded.has(session)) return { ...base, sign: 'session-ended' };
  const bound = client != null && cursor && clientIdOf(cursor.host ?? null) === client ? cursor.session_id : null;
  if (session && bound && bound !== session && Number(cursor.session_id_time) > last) return { ...base, sign: 'new-session' };
  if (!launchSign) return null;
  const pid = Number.isInteger(launch.pid) && launch.pid > 0 ? { pid: launch.pid } : {};
  return { ...base, sign: 'launched-dead', by: launchSign, ...pid };
}

/** Why a gone agent is gone, in words (goneLine here and the resume message in cli/run.mjs). */
function goneWhy(x) {
  if (x?.sign === 'session-ended') return 'its session ended';
  if (x?.sign === 'new-session') return 'a new session took over the queue';
  if (x?.sign === 'builder-ended') return x.why;
  if (x?.sign === 'launched-dead')
    return x.by === 'heartbeat' ? 'its launcher heartbeat went stale' : `its launched process${x.pid ? ` (pid ${x.pid})` : ''} has exited`;
  return 'it shows no sign of life';
}

/**
 * MACH-COUNT-1: the next step for a run on another machine that is lost or not home (here and in clientRunner.js
 * builderItems). A new round here would be a second agent beside the one that may still run there.
 */
const syncStep = (taskId, ravenseat) => `${ravenseat} machines sync ${taskId} (its work may still be on the other machine: this follows it again and brings it home)`;

/** The one line for a gone agent, with the command that recovers the track (`ravenseat` is the command word). */
function goneLine(taskId, x, ravenseat, ageText) {
  const next = x.sync
    ? `Next: ${syncStep(taskId, ravenseat)}`
    : `Next: ${ravenseat} resume ${taskId} --reason context (ends the attempt and saves uncommitted work as one WIP commit)`;
  if (x.sign === 'builder-ended') return `GONE ${taskId}: attempt ${x.attempt}'s builder has ended: ${goneWhy(x)}. ${next}`;
  const cause = x.sign === 'launched-dead' ? 'the launched track stopped' : 'the app closed or restarted';
  return (
    `GONE ${taskId}: attempt ${x.attempt}'s agent${x.agent ? ` ${x.agent}` : ''} has written nothing for ${ageText(x.quietMs)} ` +
    `and ${goneWhy(x)} (${cause}). ${next}`
  );
}

/**
 * IN-16: the paths in `git status --porcelain=v1 -z` output. A rename or copy entry is followed by its old path, which
 * is listed too (a WIP commit needs both). Ignored files are never in the output.
 * @param {string} stdout the -z output
 * @returns {string[]} unique paths, in git's order
 */
function porcelainPaths(stdout) {
  const entries = String(stdout ?? '').split('\0').filter(Boolean);
  const paths = [];
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    paths.push(e.slice(3));
    if (/^[RC]/.test(e)) paths.push(entries[(i += 1)]);
  }
  return [...new Set(paths.filter(Boolean))];
}

/**
 * IN-16: receive's lines about a delivery whose report is missing, and the files the agent left uncommitted.
 * "Commits on the branch, no track-result.md and no PARTIAL" is a missing report, not an unfinished track: the work may
 * be done, so the next step is the report (from the agent, or written from the commits), not a new agent. PARTIAL stays
 * "unfinished" (receive's own PARTIAL line says resume). The UNCOMMITTED line comes in both cases, so work the agent left
 * outside a commit is not lost by either next step. Friction: none, these are lines only (no setting).
 * @param {{ id: string, branch: string, base: string, commits: number, hasReport: boolean, status: string|null,
 *   where?: string|null, uncommitted?: string[], ravenseat: string }} p
 * @returns {string[]}
 */
function reportMissingLines({ id, branch, base, commits, hasReport, status, where = null, uncommitted = [], ravenseat }) {
  const lines = [];
  const partial = status === 'PARTIAL';
  if (!hasReport && !partial && commits > 0)
    lines.push(
      `REPORT MISSING: ${id} has ${commits} commit(s) on ${branch}; only track-result.md is missing, not an unfinished track. ` +
        `Next: ask the agent for its report, or write it from the commits (git log ${base}..${branch}), then receive again; ` +
        `not ${ravenseat} resume ${id} --reason context.`,
    );
  if ((partial || !hasReport) && where && uncommitted.length) {
    const shown = uncommitted.slice(0, 10).join(', ');
    const more = uncommitted.length > 10 ? ` and ${uncommitted.length - 10} more` : '';
    lines.push(`UNCOMMITTED in ${where}: ${shown}${more} (not in the branch: commit it there, or it is lost with the worktree).`);
  }
  return lines;
}

/**
 * How a delivery ended, as receive saw it. A red check goes first; otherwise the RESULT status (a signal, not a verdict:
 * the evidence the attempt points to is the verdict). No RESULT line: receive only runs on a branch with commits.
 */
function receiveOutcome({ status = null, gateRed = false, doneRed = false }) {
  if (gateRed) return 'gate-red';
  if (doneRed) return 'done-red';
  if (status === 'PARTIAL') return 'partial';
  return status && status !== 'DONE' ? String(status).toLowerCase() : 'delivered';
}

/**
 * CLW-1: the attempt a RESULT line names (`attempt=a<N>`; lib/logic/results.js parseResult keeps unknown keys in
 * `extra`), lowercased, or null when it names none. The hand-run Codex and Antigravity lines ask for it.
 */
function resultAttempt(result) {
  const v = result?.extra?.attempt;
  return typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null;
}

/**
 * CLW-1: the parts of a delivery that name another attempt than the task's current one. A RESULT line without an
 * attempt is never foreign (Claude tracks and every report from before CLW-1 name none), and a task without attempts
 * (an old one, or picked before CLW-1) has nothing to compare with, so nothing is foreign there either.
 * @param {object|null} attempt the task's current attempt (current(o))
 * @param {{ from: string, result: object|null }[]} said each source receive reads a RESULT line from
 * @returns {{ from: string, named: string }[]} empty when the delivery is this attempt's (or names none)
 */
function foreignReports(attempt, said) {
  if (!attempt?.id) return [];
  const own = String(attempt.id).toLowerCase();
  return (said ?? [])
    .map((s) => ({ from: s.from, named: resultAttempt(s?.result) }))
    .filter((x) => x.named && x.named !== own);
}

/** The refusal for foreignReports (`ravenseat` is the command word). Receive stops on it before it records anything. */
function foreignReportMessage(taskId, attempt, foreign, ravenseat) {
  const list = foreign.map((x) => `${x.from} names attempt ${x.named}`).join('; ');
  const where = attempt.artifacts?.report ? `; its report goes to ${attempt.artifacts.report}` : '';
  return (
    `${taskId}: the delivery is from another attempt (${list}), not from the current attempt ${attempt.id}${where}. ` +
    `Nothing was received. Next: run attempt ${attempt.id} (its line names the attempt and the report path), then ` +
    `${ravenseat} receive ${taskId} again.`
  );
}

/**
 * What receive knows goes on the current attempt: the delivered commit, the outcome, the end and the evidence id. A new
 * receive of the same attempt updates them, keeps the first end and adds new evidence. `report` and `handover` are the
 * files receive actually read. No attempts (an old task or a picked one): nothing is written.
 */
function recordReceive(attempts, { sha = null, outcome, evidenceId = null, now, report = null, handover = null, usage = null }) {
  if (!attempts?.length) return attempts;
  const last = attempts[attempts.length - 1];
  const evidence = [...new Set([...(last.evidence ?? []), ...(evidenceId ? [evidenceId] : [])])];
  const tokens = usageOf(usage);
  const next = {
    ...last,
    state: 'ended',
    ended: last.ended ?? now,
    outcome,
    ...(sha ? { delivered_sha: sha } : {}),
    ...(evidence.length ? { evidence } : {}),
    // CLIENT-EVENTS-1: the token use a launched client's own event stream gave (outputResult's client_usage).
    ...(tokens ? { usage: tokens } : {}),
    artifacts: { report: report ?? last.artifacts?.report ?? null, handover: handover ?? last.artifacts?.handover ?? null },
  };
  return [...attempts.slice(0, -1), next];
}

/**
 * CLIENT-AUDIT-FIX-1: a launched run that reported but delivered nothing receive takes (no commits, or an unfinished
 * report). Its stop row comes only when its output file shows the end (HN-8b) and its report keeps goneAgent quiet (launchedLife delivered), so its attempt could stay
 * running and refuse every later round. The attempt is closed as `partial` with its token use. The same list when there
 * is nothing to close: no RESULT read, or no report of this launch (launchReported).
 * @param {object[]|undefined} attempts
 * @param {{ attemptId: string|null, result: object|null, now: string, report?: string|null, reportMs?: number|null,
 *   handover?: string|null }} o reportMs: the mtime of the report the result was read from
 */
function endLaunchedPartial(attempts, { attemptId, result, now, report = null, reportMs = null, handover = null }) {
  if (!result?.status || !launchReported(attempts, { attemptId, reportMs })) return attempts;
  return recordReceive(attempts, { outcome: 'partial', now, report, handover, usage: result.client_usage ?? null });
}

/**
 * Is `attemptId` the current attempt, running, started by tracks.launch, and the report written since that launch? The
 * time rule is launchedLife's `delivered` (lib/trackActivity.js): an older report is an earlier attempt's, so it says
 * nothing about this run, which may still be working.
 */
function launchReported(attempts, { attemptId, reportMs }) {
  const last = attempts?.at(-1);
  if (!last?.launched || last.state !== 'running' || last.id !== attemptId || !Number.isFinite(reportMs)) return false;
  const at = Date.parse(String(last.launched.at ?? ''));
  return !Number.isFinite(at) || reportMs >= at;
}

/**
 * The line receive prints when a launched run's own report has no RESULT line and its output shows nothing wrong: the
 * attempt is left running (the run may still be writing), but goneAgent stays quiet on it, so a new round needs this
 * close first. Null when there is nothing to say.
 */
function launchedNoResultLine(taskId, attempts, { attemptId, result, reportMs, ravenseat }) {
  if (result?.status || !launchReported(attempts, { attemptId, reportMs })) return null;
  return (
    `NOTE ${taskId}: the launched run's report has no RESULT line, so attempt ${attemptId} is left running. If the run is over, ` +
    `close it before a new round: ${ravenseat} attempt close ${taskId} --outcome interrupted`
  );
}

/**
 * CLIENT-EVENTS-1: token use as the attempt stores it, { input, output, cached, source: 'client-events' }, or null when
 * it is not whole non-negative counts (cached may be null: not measured).
 */
function usageOf(u) {
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  if (!u || typeof u !== 'object' || !count(u.input) || !count(u.output)) return null;
  return { input: u.input, output: u.output, cached: count(u.cached) ? u.cached : null, source: 'client-events' };
}

/** One line of agent or tool text for a queue line: no line breaks, at most 200 characters. */
const oneLine = (v) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
};

/**
 * CLIENT-EVENTS-1: does a launched run's output (an adapter's readOutput) make the delivery PARTIAL? A soft denial (a
 * tool refused while the process exited 0) or the stream's own failure does. A stream that only stops early (no
 * completion event yet) or has unreadable lines does not: that is a note, since the file may still be flushing.
 */
const outputPartial = (r) => Boolean(r && (r.denials?.length || r.failure));

/** The RESULT line of a delivery the client output made PARTIAL (applyOutput). */
const OUTPUT_PARTIAL_LINE = 'RESULT status=PARTIAL (client output)';

/**
 * CLIENT-EVENTS-1: the lines receive prints for a launched run's output (`ravenseat` is the command word). Empty for no
 * reading. A SOFT DENIED line per denial (at most 3, then a count), a CLIENT FAILED line for the stream's own failure,
 * NOTE lines for an incomplete or partly unreadable stream, and a USAGE line when the stream gave token use.
 * @param {string} taskId
 * @param {{ client: string, attempt?: string|null, file?: string|null, state?: string, denials?: string[],
 *   failure?: string|null, usage?: object|null, bad?: number, firstError?: string|null, unread?: string|null }|null} r
 * @param {string} ravenseat
 * @returns {string[]}
 */
function outputLines(taskId, r, ravenseat) {
  if (!r) return [];
  const run = `the launched ${r.client} run${r.attempt ? ` (attempt ${r.attempt})` : ''}`;
  const next = `Read ${r.file ? `its output ${r.file}` : 'its output'} before ${ravenseat} resume ${taskId}.`;
  if (r.unread) return [`NOTE ${taskId}: ${run} has an output file that could not be read (${oneLine(r.unread)}); its soft denials and token use are not known. Check it by hand.`];
  const lines = [];
  const denials = r.denials ?? [];
  for (const d of denials.slice(0, 3))
    lines.push(`SOFT DENIED ${taskId}: ${run} had a tool refused while it went on ("${oneLine(d)}"). The delivery counts as PARTIAL. ${next}`);
  if (denials.length > 3) lines.push(`SOFT DENIED ${taskId}: ${denials.length - 3} more refusal(s) in the same output.`);
  if (r.failure)
    lines.push(`CLIENT FAILED ${taskId}: ${run}'s own event stream says it failed ("${oneLine(r.failure)}"). The delivery counts as PARTIAL. ${next}`);
  if (!outputPartial(r) && ['pending', 'running'].includes(r.state))
    lines.push(`NOTE ${taskId}: ${run}'s event stream has no end event yet (state ${r.state}); it may still be writing.`);
  if (r.bad > 0) lines.push(`NOTE ${taskId}: ${r.bad} line(s) of ${run}'s output could not be read (${oneLine(r.firstError)}); they were skipped.`);
  const u = usageOf(r.usage);
  if (u) lines.push(`USAGE ${taskId}: ${r.client} reported ${u.input} input${u.cached != null ? ` (${u.cached} cached)` : ''} and ${u.output} output tokens.`);
  return lines;
}

/**
 * CLIENT-EVENTS-1: the RESULT receive goes on with after a launched run's output was read. A soft denial or the stream's
 * own failure makes it PARTIAL (`downgraded_from` keeps the status the track said; a delivery without a RESULT line gets
 * a PARTIAL one); the output's summary goes on as `client_output` and its token use as `client_usage`, which receive
 * records on the attempt (recordReceive usage). Without a reading the result is returned as it was; without a RESULT
 * line and nothing wrong it stays null. Never mutates.
 * @param {object|null} result lib/logic/results.js parseResult
 * @param {object|null} r the reading (outputLines)
 * @returns {object|null}
 */
function applyOutput(result, r) {
  if (!r || r.unread) return result;
  const usage = usageOf(r.usage);
  const output = { client: r.client, state: r.state ?? null, denials: (r.denials ?? []).map(oneLine), failure: r.failure ? oneLine(r.failure) : null };
  const extra = { client_output: output, ...(usage ? { client_usage: usage } : {}) };
  if (outputPartial(r)) {
    const base = result ?? { line: null, status: null, extra: {} };
    // Fix round 1 (review L1): the line receive prints says PARTIAL and why, never null or the track's DONE line; the
    // track's own line is kept as track_line.
    return {
      ...base,
      status: 'PARTIAL',
      line: OUTPUT_PARTIAL_LINE,
      ...(base.line ? { track_line: base.line } : {}),
      ...(base.status && base.status !== 'PARTIAL' ? { downgraded_from: base.status } : {}),
      ...extra,
    };
  }
  return result ? { ...result, ...extra } : null;
}

/**
 * Marks a reserved attempt as running after tracks.launch succeeds (SEAM-5).
 * Stores launched { at, pid, external_id, mode, role, heartbeat_file } for liveness checks. CLIENT-EVENTS-1 adds, each
 * only when known (an older attempt has none and reads as before): pid_started (the launched pid's own start time, the
 * pid-reuse check in lib/trackActivity.js launchedLife), output_file (the client run's event stream) and report_file.
 * MACH-COUNT-1: machine, the other machine the agent runs on (pid and files are then the follower's, on this machine).
 */
function markLaunched(
  attempts,
  { attemptId = null, now, sessionId = null, pid = null, mode = 'local', role = 'track', heartbeatFile = null, account = null, pidStarted = null, outputFile = null, reportFile = null, machine = null } = {},
) {
  const list = attempts ?? [];
  if (!list.length) return list;
  const idx = attemptId ? list.findIndex((x) => x.id === attemptId) : list.length - 1;
  if (idx < 0) return list;
  const cur = list[idx];
  const next = {
    ...cur,
    state: 'running',
    started: cur.started ?? now,
    ...(sessionId ? { session_id: sessionId } : {}),
    launched: {
      at: now,
      mode,
      role,
      ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
      ...(sessionId ? { external_id: sessionId } : {}),
      ...(heartbeatFile ? { heartbeat_file: heartbeatFile } : {}),
      ...(account ? { account } : {}),
      ...(Number.isInteger(pid) && pid > 0 && typeof pidStarted === 'string' && pidStarted ? { pid_started: pidStarted } : {}),
      ...(typeof outputFile === 'string' && outputFile ? { output_file: outputFile } : {}),
      ...(typeof reportFile === 'string' && reportFile ? { report_file: reportFile } : {}),
      ...(typeof machine === 'string' && machine ? { machine } : {}),
    },
  };
  return [...list.slice(0, idx), next, ...list.slice(idx + 1)];
}

/**
 * Closes a reserved attempt with outcome 'launch-failed' when tracks.launch fails (HL-0 / C1 rollback).
 */
function markLaunchFailed(attempts, { attemptId = null, now } = {}) {
  const list = attempts ?? [];
  if (!list.length) return list;
  const idx = attemptId ? list.findIndex((x) => x.id === attemptId) : list.length - 1;
  if (idx < 0) return list;
  const cur = list[idx];
  if (cur.state === 'ended') return list;
  const next = { ...cur, state: 'ended', ended: now, outcome: 'launch-failed' };
  return [...list.slice(0, idx), next, ...list.slice(idx + 1)];
}

module.exports = {
  DEFAULT_RESERVATION_TTL_MIN,
  CLOSE_OUTCOMES,
  reservationTtlMin,
  guardFor,
  current,
  hasOpen,
  isExpired,
  shownState,
  startBlock,
  blockMessage,
  reserve,
  labelFor,
  deriveRunning,
  relabelRows,
  close,
  closeGone,
  newAgentAfterContinue,
  continueRound,
  branchHolders,
  goneAgent,
  clientIdOf,
  agentRow,
  sessionEndRow,
  goneLine,
  syncStep,
  goneWhy,
  porcelainPaths,
  reportMissingLines,
  receiveOutcome,
  resultAttempt,
  foreignReports,
  foreignReportMessage,
  recordReceive,
  endLaunchedPartial,
  launchedNoResultLine,
  markLaunched,
  markLaunchFailed,
  usageOf,
  outputPartial,
  OUTPUT_PARTIAL_LINE,
  outputLines,
  applyOutput,
};

// =============================================================
// lib/pulseWake.js: the pure check of the event pulse (`ravenseat wait --pulse`, cli/wait.mjs; WAIT-PULSE).
//
// pulseWake(facts, { seen }) turns what the waiter read (cli/wait.mjs pulseFacts, read only) into the items the
// orchestrator must handle, each { key, line }, and says which are new against `seen` (the keys that woke a waiter
// already, <dataFolder>/wait-pulse-seen.json). Wait-only states give no item: a run still going (unless it is a stuck
// run), a question that was open when the waiter started (the gatherer leaves it out), a silent track that waits in the
// gate queue (the gatherer leaves it out), a review package younger than REVIEWERS_GRACE_MIN.
//
// facts: { now, deliveries: [{ id, status, mtimeMs, file }], finished: lib/pulseRuns.js finishedRuns items,
//          runs: lib/pulseRuns.js runFacts (running), reviews: [{ id, at, started }], questions: [id],
//          noAgent: cli/tracks.mjs findWithoutAgent, silent: findSilent, each with `approval` ({ tool, since }) when it
//          waits for the owner to approve a call (cli/pulse/collect.mjs approvalWaits) }
// setup: lib/stuckSweep.js setupFrom (runQuietMin, and on.stuckRun: off = no STUCK item).
//
// WAKE-ONCE-1: also what makes one delivery one wake-up: receiveEnds (the waiter sees a receive run end within its 2 s
// poll), wakeKey and actedLines (what `wait --pulse-step`, the acting half, says once) and receiveNote (the line a track's
// report gets while its receive runs, or when it did not start).
//
// Used by: cli/wait.mjs, cli/pulseCheck.mjs, cli/pulse/collect.mjs, hook-context.mjs.
// Tested in: lib/__tests__/pulseWake.test.ts, __tests__/waitModeFlow.test.ts.
// =============================================================

'use strict';

/** Minutes a review package may wait for its first reviewer before the pulse names it (receive prints their lines). */
const REVIEWERS_GRACE_MIN = 10;

/**
 * PULSE-INFLIGHT-1: the deliveries whose receive already runs. `runs` are lib/pulseRuns.js runFacts items (the run
 * registry `receive --wait <runId>` reads; runState counts a run whose process is gone as not running, so it is not
 * here). A delivery with a running `receive` run naming its id gets no RECEIVE action, only the info line
 * `RECEIVING <id> (run <runId>, N min)`. Returns { keep, receiving: [{ id, run, line }] }.
 */
function inflightReceives(deliveries = [], runs = []) {
  const byId = new Map();
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r?.running || r.command !== 'receive') continue;
    const ids = new Set([r.track, ...(Array.isArray(r.args) ? r.args : [])].filter((x) => x != null).map(String));
    for (const id of ids) if (!byId.has(id)) byId.set(id, r);
  }
  const keep = [];
  const receiving = [];
  for (const d of Array.isArray(deliveries) ? deliveries : []) {
    const r = byId.get(String(d?.id));
    if (!r) {
      keep.push(d);
      continue;
    }
    const min = Number.isFinite(r.ageMs) ? Math.max(0, Math.round(r.ageMs / 60_000)) : '?';
    receiving.push({ id: d.id, run: r.id, line: `RECEIVING ${d.id} (run ${r.id}, ${min} min)` });
  }
  return { keep, receiving };
}

/**
 * The tasks a receive or merge run works on now (pulse-check busyIds, AUTO-UNBLOCK-1 and PULSE-IDLE-1): the ids a running
 * `receive` or `merge` run names (its track and args) and the live receive claims (stuckSweep.js receiveClaimIds).
 * Pure; cicd-RV23 moved it here from cli/pulseCheck.mjs so the rule has a unit test. Returns a Set of ids.
 */
function busyFrom(runs = [], claims = []) {
  const busy = new Set((Array.isArray(claims) ? claims : []).map(String));
  for (const r of Array.isArray(runs) ? runs : [])
    if (r?.running && (r.command === 'receive' || r.command === 'merge')) for (const x of [r.track, ...(r.args ?? [])]) if (x) busy.add(String(x));
  return busy;
}

// ---- WAKE-ONCE-1: one wake-up per delivery ---------------------------------------------------------------------------

const RECEIVE_META = /^(receive-[a-z0-9]+)\.json$/;

/**
 * The receive runs that ended since the last look, for the waiter's 2 s poll. `names` are the file names in the runs
 * folder, `known` the Map(run id -> ended) of the last look (null on the first: what has ended by then is old news,
 * except `open`, the runs of an automatic receive nobody has ended yet). `stateOf(id)` is lib/waitMode.js runState and is
 * asked only for a run with no result file, so a run that died without one counts as ended too. Returns { known, ended }.
 */
function receiveEnds(names, known, stateOf, { open = [] } = {}) {
  const files = new Set(names ?? []);
  const unread = new Set(open);
  const next = new Map();
  const ended = [];
  for (const n of files) {
    const id = RECEIVE_META.exec(n)?.[1];
    if (!id) continue;
    const over = known?.get(id) || files.has(`${id}.done.json`) || !stateOf(id)?.running;
    next.set(id, Boolean(over));
    if (over && (known ? !known.get(id) : unread.has(id))) ended.push(id);
  }
  return { known: next, ended };
}

/** A repeated line of the event pulse as lib/pulseSaid.js `once` takes it: the line without its ages is what is compared. */
function wakeKey(line) {
  const s = String(line ?? '');
  return { key: `wake ${s.split(': ')[0]}`, sig: s.replace(/\d+(?:\.\d+)?\s*(?:ms|s|sec|min|h|d)\b/g, '#'), kind: 'wake' };
}

const ACTED = /^(?:AUTO RECEIVE \S+: (?:receive started|the receive could not)|AUTO DEFER |FIXED |AUTO (?:BATCH|MERGE) started|AUTO-PARK |AUTO-CONTINUE (?!WAITS)|AUTO SKIP )/;
/** The display lines that name something a step did now (each comes once), not the ones a pulse repeats every time. */
const actedLines = (lines) => (lines ?? []).filter((l) => ACTED.test(String(l)));

/** How long after a track's end its stop-hook start counts as on its way (its child reads the queue and git first). */
const STOP_START_MS = 2 * 60_000;
/** How long the reason of a skipped start is told: a report may wait in the session's line of messages this long. */
const STOP_SKIP_MS = 10 * 60_000;
/** That reason in the start's log: lib/autoReceiveStart.js skipLine, or the line of a child that could not be spawned. */
const SKIPPED = /^auto-receive \S+: (?:did not start: )?(\S.*)$/m;

/**
 * A report's RESULT line, also after a result tag. No part of it crosses a line end (`.` stops at each character `^` takes
 * as one, a class such as [^\w\n] does not), so each line is read once and a long message takes linear time in the hook.
 */
const RESULT_LINE = /^(?:(?!\w).)*(?:result>[ \t]*)?RESULT[ \t]+status=([A-Z]+)\b.*?\bbranch=([^\s<]+)/gm;

/**
 * The line the session gets with a track's report (a RESULT line for a task in the queue) about the receive its stop hook
 * starts, or null. It runs: a live receive run names the task, or the newest start log (lib/autoReceiveStart.js, `starts`:
 * [{ id, at, text }]) is still empty or says so. It did not start: that log has the reason, and the line adds the command.
 * It is only ever added to the message; the message itself is never held back.
 */
function receiveNote({ prompt = '', tasks = [], runs = [], starts = [], now = Date.now(), cli = 'ravenseat' } = {}) {
  const AU = require('./autonomy.js');
  const seen = new Set();
  const ids = [];
  const skips = [];
  for (const m of String(prompt).matchAll(RESULT_LINE)) {
    const o = (tasks ?? []).find((t) => t?.id && (t.branch ?? `queue/${t.id}`) === m[2]);
    if (!o || seen.has(o.id)) continue;
    seen.add(o.id);
    const received = ['DONE', 'PARTIAL'].includes(m[1]);
    const last = (starts ?? []).filter((s) => s.id === o.id).sort((a, b) => b.at - a.at)[0];
    const text = String(last?.text ?? '');
    const why = SKIPPED.exec(text)?.[1] ?? null;
    const live = inflightReceives([{ id: o.id }], runs).receiving.length > 0 || (last && why === AU.RECEIVE_CLAIMED);
    const starting = last && now - last.at < STOP_START_MS && (!text.trim() || /: receive started /.test(text));
    if (received && (live || starting)) ids.push(o.id);
    else if (!live && why && now - last.at < STOP_SKIP_MS && why !== AU.RECEIVE_DONE && !(Number(o.report_received) > last.at)) {
      const next = why === 'the task is held' ? `, once the hold may end: ${cli} pulse-check --unhold ${o.id}, then ${cli} receive ${o.id}` : `: ${cli} receive ${o.id}`;
      skips.push(`The receive of ${o.id} did not start by itself: ${why}. Next${next}`);
    }
  }
  const running = ids.length
    ? `The receive of ${ids.join(', ')} runs already: do not start your own. ${cli} wait --pulse wakes you ` +
      `with its result (the reviewers to start, or the error); start it in the background if none runs. No result: ${cli} receive ${ids[0]} by hand.`
    : null;
  return [running, ...skips].filter(Boolean).join('\n') || null;
}

/** What a SILENT line says of a track that waits for an approval. Only the owner can answer it, so it names no command. */
function approvalText({ tool, since }, now = Date.now()) {
  const at = new Date(since);
  const clock = [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  const call = /^[\w.:-]{1,80}$/.test(tool) ? `${tool} call` : 'tool call';
  return (
    `; it waits for the owner to approve a ${call}, since ${clock} (${require('./queueLogic.js').ageText(now - at.getTime())} ago). ` +
    'Next: tell the owner to answer the prompt in the session that started the agent, and start no new agent for it'
  );
}

/** The pulse items in `facts` ({ keys, fresh }): `keys` all current ones, `fresh` the items whose key is not in `seen`. */
function pulseWake(facts = {}, { seen = [], cli = 'ravenseat', scratch = null, setup = null } = {}) {
  const L = require('./queueLogic.js');
  const W = require('./ownerWait.js');
  const SW = require('./stuckSweep.js');
  const now = Number(facts.now ?? Date.now());
  const age = (ms) => L.ageText(Math.max(0, ms));
  const items = [];
  // PULSE-INFLIGHT-1: a delivery whose receive run is live wakes nobody (its RUN line brings the result).
  for (const d of inflightReceives(facts.deliveries ?? [], facts.runs ?? []).keep)
    items.push({
      key: `receive ${d.id} ${Math.round(Number(d.mtimeMs) || 0)}`,
      line: `RECEIVE ${d.id}: ${d.file} ${d.status}, written ${age(now - Number(d.mtimeMs ?? now))} ago. Next: ${cli} receive ${d.id}${scratch ? ` --scratchpad ${scratch}` : ''}`,
    });
  // RUN: finished or lost, unread and not said by pulse-check (lib/pulseRuns.js finishedRuns gives the line it says).
  for (const r of facts.finished ?? []) items.push({ key: `run ${r.id}`, line: r.line });
  // STUCK-RUN: the sweep's own rule on the running runs, only while its switch stuck.stuckRun is on.
  const sw = setup ?? SW.setupFrom({});
  const running = (facts.runs ?? []).filter((r) => r.running);
  if (running.length && sw.on?.stuckRun !== false)
    for (const x of SW.detect({ now, runs: running }, { cli, setup: sw }).filter((y) => y.state === 'stuckRun'))
      items.push({ key: x.key, line: `STUCK ${x.task ?? x.run}: ${x.text}. Next: ${x.next}` });
  for (const v of facts.reviews ?? []) {
    if (v.started) continue;
    const made = now - Date.parse(v.at);
    if (!(made >= REVIEWERS_GRACE_MIN * 60_000)) continue;
    items.push({
      key: `reviewers ${v.id} ${v.at}`,
      line: `REVIEWERS ${v.id}: review package made ${age(made)} ago, no reviewer started. Next: start the reviewer agents ${cli} receive ${v.id} named`,
    });
  }
  for (const id of facts.questions ?? [])
    items.push({ key: `question ${id}`, line: `QUESTION ${id}: a new owner question. Next: ${cli} decide, then put it to the owner` });
  for (const x of facts.noAgent ?? [])
    items.push({
      key: W.trackKeys([x], [])[0],
      line: `NO AGENT ${x.id}: ${x.prepared ? `round ${x.round} prepared` : 'marked running'}, no agent started. Next: ${cli} pulse-check`,
    });
  for (const x of facts.silent ?? [])
    items.push({
      key: W.trackKeys([], [x])[0],
      line:
        `SILENT ${x.id}: no sign of life for ${age(Number(x.silent_ms ?? 0))}` +
        (x.approval ? approvalText(x.approval, now) : `${x.unanswered ? `; ${require('./logic/monitor.js').unansweredText(x)}` : ''}. Next: ${cli} explain ${x.id}`),
    });
  const known = new Set(seen);
  return { keys: items.map((x) => x.key), fresh: items.filter((x) => !known.has(x.key)) };
}

module.exports = { REVIEWERS_GRACE_MIN, actedLines, approvalText, busyFrom, inflightReceives, pulseWake, receiveEnds, receiveNote, wakeKey };

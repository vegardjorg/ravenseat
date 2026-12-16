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
//          noAgent: cli/tracks.mjs findWithoutAgent, silent: findSilent }
// setup: lib/stuckSweep.js setupFrom (runQuietMin, and on.stuckRun: off = no STUCK item).
//
// Used by: cli/wait.mjs. Tested in: lib/__tests__/pulseWake.test.ts, __tests__/waitModeFlow.test.ts.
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
    items.push({ key: W.trackKeys([], [x])[0], line: `SILENT ${x.id}: no sign of life for ${age(Number(x.silent_ms ?? 0))}. Next: ${cli} explain ${x.id}` });
  const known = new Set(seen);
  return { keys: items.map((x) => x.key), fresh: items.filter((x) => !known.has(x.key)) };
}

module.exports = { REVIEWERS_GRACE_MIN, busyFrom, inflightReceives, pulseWake };

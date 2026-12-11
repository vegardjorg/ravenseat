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

/** The pulse items in `facts` ({ keys, fresh }): `keys` all current ones, `fresh` the items whose key is not in `seen`. */
function pulseWake(facts = {}, { seen = [], cli = 'ravenseat', scratch = null, setup = null } = {}) {
  const L = require('./queueLogic.js');
  const W = require('./ownerWait.js');
  const SW = require('./stuckSweep.js');
  const now = Number(facts.now ?? Date.now());
  const age = (ms) => L.ageText(Math.max(0, ms));
  const items = [];
  for (const d of facts.deliveries ?? [])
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

module.exports = { REVIEWERS_GRACE_MIN, pulseWake };

// =============================================================
// autonomy.js: the deterministic steps pulse-check may take by itself (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2).
//
// Why: the orchestrator spent a turn (the whole context) on every delivery only to run `ravenseat receive`, a step whose
// every check is code already. The design is plans/deterministisk-mellomlag-arkitektur-2026-12-14.md (sections 3 and 5,
// transition #1): one coarse switch, the branch tip bound in the RESULT line (`head=<sha>`), and an idempotent answer for
// the two wake-ups one delivery gives (the agent's hand-back and Claude Code's task notice).
//
//   autonomy.transitions  off (default) | safe | full   (any other value reads as off; safe and full act the same today)
//
// decide(queue, facts) -> actions[] is pure (no I/O): for each delivery pulse-check found, one action
//   { kind: 'receive', taskId, headSha, key }     start the same receive the RECEIVE line names
//   { kind: 'noop', taskId, headSha, key, entry, live }   that key was handled already (live: its receive still runs)
//   { kind: 'skip', taskId, reason }              never automatic (fail closed); the RECEIVE line stays as today
// A delivery is received by itself only when ALL hold: the task is running or in review; its report is not received yet
// (RECEIVE-RACE-1: a hand receive may have ended after the pulse listed it); the RESULT line parses with
// status=DONE or PARTIAL (and the delivery check read the same), gates TARGETED or OK, a count in ownerQuestions=, branch=
// (when given) the task's branch, head= a hex sha that the branch tip (refs/heads/<branch>, read by the caller) starts
// with; no receive runs or is claimed for it; and it is the first such delivery of this pulse (receive gates run one at a
// time on the machine). RED, a head mismatch, an old line without head= or anything not read is a skip. A PARTIAL delivery
// and an open owner question stop the automatic merges instead (lib/supervisor.js unansweredQuestions, lib/batchMerge.js).
//
// The key is (taskId, headSha, kind): `receive:<id>:<full tip sha>`. The state file <dataFolder>/auto-transitions.json
// ({ schema: 'ravenseat.transition.v1', entries: [...] }, the last KEEP entries) holds one entry per key; it is written
// before the start, so a key gets at most one automatic attempt, and a failed start is not tried again (the RECEIVE line
// stays, the orchestrator's turn as before). A state file that exists but does not parse stops every automatic step
// (readState gives null). With the switch off pulse-check calls nothing here and no file is written.
//
// Transition #3 (GATE-AUTO-DEFER, PL-AUTONOMY-1 step 3): decideDefer(queue, facts) -> actions[] is pure too. For each
// review task the caller read (`reviews`: { id, tip, reports }, reports as lib/reviewItems.js reportsOf gives them):
//   { kind: 'defer', taskId, headSha, key, keys }  run the same `review-item <id> --defer-all-L` the orchestrator runs
//   { kind: 'noop', taskId, headSha, key, entry }  that key was handled already (one attempt per (task, tip, 'defer'))
//   { kind: 'skip', taskId, reason }               never automatic (fail closed)
// The deferrable LOWs go by themselves only when ALL hold (deferDoubt): the task is in review; the last receive recorded
// a DONE delivery (never delivered_partial); every reviewer receive chose (reviewer-light too) has a FINDINGS report
// after that receive, bound to its commit and round, whose counts line agrees with its FINDING lines (no note); the
// branch tip is the reviewed commit; and after the registration `review-item` itself makes (previewed here, nothing
// written), every open item is a valid LOW marked defer, at least one, and foldWire.restAllowed holds. Any H or M, a
// before-merge or mechanical LOW, an unparsed item, a missing reviewer or a PARTIAL delivery is a skip.
//
// Transition #6 (GATE-AUTO-WIRE, PL-AUTONOMY-1 step 5): decideWire(task, facts) -> one action, pure. Only in mode full
// (safe never applies WIRE lines). For a task whose merge is in (the caller: the done step of `ravenseat merge`):
//   { kind: 'wire', taskId, headSha, key, items, manual }  apply `items` in a staging copy (lib/wiringApply.js autoWire)
//   { kind: 'noop', taskId, headSha, key, entry }          that key was tried already (one attempt per (task, tip, 'wire'))
//   { kind: 'skip', taskId, reason, manual }               nothing automatic; the items stay open for the orchestrator
// An item goes by itself only when it is open, has a valid target file, and that file is outside the protected paths
// (lib/mergeGuard.js isProtected: the project's protectedPaths plus the floor). Every other open item is in `manual`
// with its reason and is never touched. The anchor rules (exactly once, exact text) are wiringApply's, checked on apply.
//
// Transition #4 (GATE-AUTO-FIXPREP, PL-AUTONOMY-1 step 6): decideFix(queue, facts) -> actions[], pure. A red quick gate at
// receive already prepares fix round 1 (receive runs `resume --reason fix` with gates-<id>.md as findings). That round is
// sent by itself (a START FIX item naming the prepared file) only when ALL hold (fixDoubt): the task is in review with
// an open gate-red block, a DONE delivery with ownerQuestions=0, the red is the quick gate on the branch tip as it is now
// (not timed out, not tampered), exactly one gate command was red, the failing test files were read from its output (1
// to MAX_FIX_FILES), the last round is fix round 1 made by receive and not started, and gate evidence shows every
// failing file green on the current base tip (baseProof: a trusted green full run on that sha, or a trusted green delta
// run on it that ran them). A red also red on base, unknown files, round 2 or later: a skip, the orchestrator decides.
// One attempt per (task, tip, 'fix'); the second pulse is a NOOP.
//
// Step 7 (GATE-AUTO-HOLD): lib/autonomyHold.js decideHold, the same pattern for what waits: resume an idle merged
// partial, park a review task that waits on the owner and blocks others by its files, continue it on the answer, and
// extend a hold whose files are held elsewhere. Its entries use the kinds in ENTRY_KIND below.
//
// AUTONOMY-FINISH-1: freshQueue (the steps after one that changed queue.json read it again) and receiveFinish (an
// automatic receive's final state: completed, failed or lost, with receive's reviewer lines or READY TO MERGE lifted
// into the pulse only on a clean exit 0; every doubt keeps the RUN line). Pure.
//
// Used by cli/pulseCheck.mjs (autoReceiveStep, autoDeferStep and autoFixStep, the executors) and lib/wiringApply.js autoWireStep. Tested in
// tests/orchestrator/lib/__tests__/autonomy.test.ts (transition #4: autonomyFix.test.ts) and (the pulse end to end) tests/orchestrator/__tests__/
// reviewItemsFlow.test.ts ("GATE-AUTO-DEFER").
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseResult } = require('./logic/results.js');

const MODES = Object.freeze(['off', 'safe', 'full']);
const SCHEMA = 'ravenseat.transition.v1';
const STATE_FILE = 'auto-transitions.json';
const LOCK_FILE = 'auto-transitions.lock';
/** How many entries the state file keeps (the newest). */
const KEEP = 50;
/** A lock older than this is left by a pulse that died: taken over. */
/**
 * AUD-B6-6: the longest child a pulse runs while it holds the lock (cli/pulseCheck.mjs AUTO_DEFER_MS and
 * AUTO_RESUME_MS, 2 minutes each). The lock turns stale only past that plus a margin, so a live holder whose child
 * still runs is never taken over (a takeover then would lose the holder's state write).
 */
const CHILD_MAX_MS = 2 * 60 * 1000;
const LOCK_MARGIN_MS = 60_000;
const LOCK_STALE_MS = CHILD_MAX_MS + LOCK_MARGIN_MS;
const GATES_OK = new Set(['TARGETED', 'OK']);
/** The delivery statuses that are received automatically. */
const RECEIVED = new Set(['DONE', 'PARTIAL']);
const SHORT_SHA = /^[0-9a-f]{7,64}$/;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** The two receive skips of a delivery that passed every check (lib/autonomyLog.js usageCounters counts it eligible). */
const RECEIVE_CLAIMED = 'a receive runs or is claimed for it already';
/** RECEIVE-RACE-1: a receive (by hand) took the report in after the pulse listed it; the executor hides its RECEIVE line. */
const RECEIVE_DONE = 'the report is received already';
const ONE_PER_PULSE ='one automatic receive per pulse; the next pulse takes it';

/** autonomy.transitions from the resolved config: off unless it is exactly one of MODES. */
function modeOf(config) {
  const v = config?.autonomy?.transitions;
  return MODES.includes(v) ? v : 'off';
}

/** The idempotency key of one transition. */
function keyOf(taskId, headSha, kind) {
  return `${kind}:${taskId}:${headSha}`;
}

/** The task ids a receive runs or is claimed for: wait-mode runs (lib/pulseRuns.js runFacts) and receive claims. */
function receivingIds(runs = [], claims = []) {
  const out = new Set();
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r?.running || r.command !== 'receive') continue;
    if (r.track) out.add(String(r.track));
    for (const x of Array.isArray(r.args) ? r.args : []) out.add(String(x));
  }
  for (const id of Array.isArray(claims) ? claims : []) out.add(String(id));
  return out;
}

/**
 * Why this delivery may not be received by itself, or null when it may. `d` is a delivery from findDeliveries with the
 * caller's `tip` (the full sha of refs/heads/<branch>, or null) and `branch`.
 */
function receiveDoubt(task, d) {
  if (!task) return 'the task is not in the queue';
  if (!['running', 'review'].includes(task.status)) return `the task is ${task.status ?? 'without a status'}`;
  // The same rule as findDeliveries (assessDelivery), asked again: `task` may be newer than the delivery list.
  if (Number.isFinite(d?.mtimeMs) && d.mtimeMs <= require('./logic/resume.js').deliveryBase(task)) return RECEIVE_DONE;
  const r = parseResult(d?.line);
  if (!r) return 'no RESULT line could be read';
  if (!RECEIVED.has(r.status)) return `status=${r.status ?? 'missing'}`;
  if (String(d?.status ?? '').toUpperCase() !== r.status) return `the delivery check read ${d?.status ?? 'nothing'}`;
  const gates = String(r.gates ?? '').toUpperCase();
  if (!GATES_OK.has(gates)) return `gates=${r.gates ?? 'missing'}`;
  if (!Number.isInteger(r.ownerQuestions) || r.ownerQuestions < 0) return 'ownerQuestions is missing or not a number';
  if (r.branch != null && d?.branch != null && r.branch !== d.branch) return `branch=${r.branch} is not ${d.branch}`;
  if (!r.head) return 'no head= on the RESULT line (an old line: receive it by hand)';
  if (!SHORT_SHA.test(r.head)) return `head=${r.head} is no commit sha`;
  const tip = String(d?.tip ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(tip)) return 'the branch tip could not be read';
  if (!tip.startsWith(r.head)) return `head=${r.head} is not the branch tip ${tip.slice(0, 12)} (the branch moved after the report)`;
  return null;
}

/**
 * The actions for this pulse (see the header). Pure.
 * @param {{ tasks?: object[] }} queue
 * @param {{ mode?: string, deliveries?: object[], memory?: object[], receiving?: Iterable<string>, maxStarts?: number }} facts
 * @returns {object[]}
 */
function decide(queue, facts = {}) {
  const mode = MODES.includes(facts.mode) ? facts.mode : 'off';
  if (mode === 'off') return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const done = new Map((Array.isArray(facts.memory) ? facts.memory : []).filter((e) => e?.idempotency_key).map((e) => [e.idempotency_key, e]));
  const receiving = new Set(facts.receiving ?? []);
  const maxStarts = Number.isInteger(facts.maxStarts) && facts.maxStarts >= 0 ? facts.maxStarts : 1;
  const actions = [];
  let starts = 0;
  for (const d of Array.isArray(facts.deliveries) ? facts.deliveries : []) {
    const taskId = String(d?.id ?? '');
    const doubt = receiveDoubt(tasks.find((o) => o.id === taskId), d);
    if (doubt) {
      actions.push({ kind: 'skip', taskId, reason: doubt });
      continue;
    }
    const headSha = String(d.tip).trim().toLowerCase();
    const key = keyOf(taskId, headSha, 'receive');
    const entry = done.get(key);
    if (entry) {
      actions.push({ kind: 'noop', taskId, headSha, key, entry, live: receiving.has(taskId) });
      continue;
    }
    if (receiving.has(taskId)) {
      actions.push({ kind: 'skip', taskId, reason: RECEIVE_CLAIMED });
      continue;
    }
    if (starts >= maxStarts) {
      actions.push({ kind: 'skip', taskId, reason: ONE_PER_PULSE });
      continue;
    }
    starts += 1;
    actions.push({ kind: 'receive', taskId, headSha, key });
  }
  return actions;
}

// ---- Transition #3: the deferrable LOWs into the batch task (GATE-AUTO-DEFER) -----------------------------------

/** The state entry kind per action kind (the plan's transition format names). */
const ENTRY_KIND = Object.freeze({
  receive: 'auto-receive',
  defer: 'auto-defer-l',
  wire: 'auto-wire',
  fix: 'auto-fix-prep',
  // Step 7 (GATE-AUTO-HOLD, lib/autonomyHold.js).
  resume: 'auto-resume-partial',
  park: 'auto-park',
  continue: 'auto-continue',
  expire: 'auto-hold-extend',
});

/**
 * The open items `review-item <id> --defer-all-L` sees once its own registration (registerQuietly) has run: the task's
 * items with every report's findings merged in, as registerReviewItems does. A preview: nothing is written. The green
 * delta close registration also does is left out, so an H or M it would close still counts here (fail closed). Pure.
 */
function itemsAfterRegistration(o, reports, { now = null } = {}) {
  const RI = require('./reviewItems.js');
  const parsed = (Array.isArray(reports) ? reports : [])
    .filter((r) => r?.report)
    .flatMap((r) => RI.reportItems(o, r));
  return RI.mergeItems(o?.review_items, parsed, { now }).items;
}

/**
 * The cheap part of deferDoubt: everything it checks before the reviewer reports (the task's state, the delivery, the
 * chosen reviewers, the recorded review and the branch tip). A reason, or null. Pure. cicd-RV30: the executor calls it
 * first and reads the transcripts only for a task that passes, so a task that is skipped anyway (moved branch, PARTIAL,
 * no reviewer) no longer costs a transcript read on every pulse.
 */
function deferPrecheck(task, tipRead) {
  if (!task) return 'the task is not in the queue';
  if (task.status !== 'review') return `the task is ${task.status ?? 'without a status'}`;
  if (task.delivered_partial === true) return 'the delivery was PARTIAL';
  const status = String(task.result?.status ?? '').toUpperCase();
  if (status !== 'DONE') return `the recorded delivery is ${status || 'not read'}, not DONE`;
  const RI = require('./reviewItems.js');
  const chosen = Array.isArray(task.review_reviewers) ? task.review_reviewers.map(String) : [];
  if (!chosen.length) return 'receive chose no reviewer';
  return reviewedTipDoubt(RI.gateOf(task), tipRead);
}

/** Why the recorded review (reviewItems.js gateOf) is not a review of this branch tip, or null when it is. Pure. */
function reviewedTipDoubt(g, tipRead) {
  if (!Number.isFinite(Date.parse(g.since ?? ''))) return 'the last receive has no readable review time';
  if (!g.sha || !Number.isInteger(g.round)) return 'the reviewed commit or round is not recorded';
  const tip = String(tipRead ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(tip)) return 'the branch tip could not be read';
  if (tip !== String(g.sha).toLowerCase()) return `the branch moved after the review (tip ${tip.slice(0, 12)}, reviewed ${String(g.sha).slice(0, 12)})`;
  return null;
}

/**
 * AUTO-MERGE-REVIEW-1: the one check that every chosen reviewer (review_reviewers, reviewer-light too) has a report that
 * counts: after the receive, bound to the recorded commit and round, and parsed cleanly. The auto defer (deferDoubt) and
 * both automatic merges (mergeDoubt) ask it. The newest report of each client counts (reviewItems.js newestPerClient, as
 * the merge gate reads them), so a later report from another client hides no doubt. A reason that names the reviewers,
 * or null. `reports` other than an array means they could not be read: a doubt too (fail closed). Pure.
 */
function reviewersDoubt(task, reports) {
  const chosen = Array.isArray(task?.review_reviewers) ? task.review_reviewers.map(String) : [];
  if (!chosen.length) return null;
  if (!Array.isArray(reports)) return `the reviewer reports could not be read (${chosen.join(', ')})`;
  const RI = require('./reviewItems.js');
  const g = RI.gateOf(task);
  // One whose step does not block is never waited for. The light one is: it is on the list because checks are missing.
  const quiet = (g.advisory ?? []).filter((t) => !RI.ADVISORY_REVIEWERS.includes(t));
  const since = Date.parse(g.since ?? '');
  const missing = [];
  const doubts = [];
  // A report counts after the receive only with a readable time (a broken one never counts: fail closed).
  const afterReceive = (r) => {
    const t = Date.parse(r?.time ?? '');
    return Number.isFinite(t) && t > since;
  };
  for (const type of chosen.filter((t) => !quiet.includes(t))) {
    const counted = reports
      .filter((r) => r?.type === type && r.report && afterReceive(r) && r.bound?.sha === g.sha && r.bound.round === g.round)
      .sort((p, q) => Date.parse(p.time) - Date.parse(q.time)); // node-safety-ok: afterReceive let only readable times through
    if (!counted.length) missing.push(type);
    for (const r of RI.newestPerClient(counted)) if (r.report.note) doubts.push(`${type}: ${r.report.note}`);
  }
  if (missing.length) return `no FINDINGS report for this commit and round yet from ${missing.join(', ')}`;
  if (doubts.length) return `a FINDINGS report does not parse cleanly (${doubts.join('; ')})`;
  return null;
}

/**
 * Why the pulse must not merge this task by itself yet, seen from its review: with chosen reviewers, the recorded review
 * must be of the branch tip and each of them must have reported on it (reviewersDoubt). No chosen reviewer: null. A merge
 * by hand does not ask this (the merge gate, lib/mergeGuard.js, has its own rules). Pure.
 * @param {{ tip?: string|null, reports?: object[]|null }} f
 */
function mergeDoubt(task, { tip = null, reports = null } = {}) {
  if (!Array.isArray(task?.review_reviewers) || !task.review_reviewers.length) return null;
  return reviewedTipDoubt(require('./reviewItems.js').gateOf(task), tip) ?? reviewersDoubt(task, reports);
}

/**
 * Why the task's deferrable LOWs may not go to the batch task by themselves, or null when they may. `review` is
 * { tip, reports } read by the caller (tip: the full sha of refs/heads/<branch>, or null). `cfg` is the resolved config
 * (fold.auto for restAllowed). Pure.
 */
function deferDoubt(task, review, cfg = {}) {
  const pre = deferPrecheck(task, review?.tip);
  if (pre) return pre;
  const RI = require('./reviewItems.js');
  const unreported = reviewersDoubt(task, review?.reports);
  if (unreported) return unreported;
  const items = itemsAfterRegistration(task, review.reports);
  const open = RI.openItems({ review_items: items });
  const invalid = open.filter((x) => x.invalid);
  if (invalid.length) return `${invalid.length} open item(s) not parsed (${invalid.slice(0, 3).map((x) => x.key).join(', ')})`;
  const hm = open.filter((x) => x.severity !== 'L');
  if (hm.length) return `${hm.length} open H or M item(s) (${hm.slice(0, 3).map((x) => x.key).join(', ')})`;
  const other = open.filter((x) => x.mark !== 'defer');
  if (other.length) return `${other.length} open LOW item(s) not marked defer (${other.slice(0, 3).map((x) => `${x.key} ${x.mark ?? 'unmarked'}`).join(', ')})`;
  if (!open.length) return 'no open review item to defer';
  const ride = require('./logic/foldWire.js').restAllowed({ ...task, review_items: items }, cfg);
  if (!ride.ok) return ride.why;
  return null;
}

/**
 * The defer actions for this pulse (see the header). Pure. The key is looked up first: once deferred, the task's items
 * are closed, so the next pulse on the same tip is a NOOP, not a skip.
 * @param {{ tasks?: object[] }} queue
 * @param {{ mode?: string, reviews?: { id: string, tip: string|null, reports: object[] }[], memory?: object[], cfg?: object, maxStarts?: number }} facts
 */
function decideDefer(queue, facts = {}) {
  const mode = MODES.includes(facts.mode) ? facts.mode : 'off';
  if (mode === 'off') return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const done = new Map((Array.isArray(facts.memory) ? facts.memory : []).filter((e) => e?.idempotency_key).map((e) => [e.idempotency_key, e]));
  const maxStarts = Number.isInteger(facts.maxStarts) && facts.maxStarts >= 0 ? facts.maxStarts : 1;
  const actions = [];
  let starts = 0;
  for (const rv of Array.isArray(facts.reviews) ? facts.reviews : []) {
    const taskId = String(rv?.id ?? '');
    const tip = String(rv?.tip ?? '').trim().toLowerCase();
    const key = FULL_SHA.test(tip) ? keyOf(taskId, tip, 'defer') : null;
    const entry = key ? done.get(key) : null;
    if (entry) {
      actions.push({ kind: 'noop', taskId, headSha: tip, key, entry });
      continue;
    }
    const task = tasks.find((o) => o.id === taskId);
    const doubt = deferDoubt(task, rv, facts.cfg ?? {});
    if (doubt) {
      actions.push({ kind: 'skip', taskId, reason: doubt });
      continue;
    }
    if (starts >= maxStarts) {
      actions.push({ kind: 'skip', taskId, reason: 'one automatic defer per pulse; the next pulse takes it' });
      continue;
    }
    starts += 1;
    const keys = require('./reviewItems.js').openItems({ review_items: itemsAfterRegistration(task, rv.reports) }).map((x) => x.key);
    actions.push({ kind: 'defer', taskId, headSha: tip, key, keys });
  }
  return actions;
}

/**
 * What one `review-item <id> --defer-all-L` run did, from its exit code and output: { patch, said }. `patch` finishes
 * the state entry: status 'done' only when the run exited 0 AND printed its "placed in" line; an exit 0 that moved
 * nothing (restAllowed stopped it, every item skipped by the changed-line check, nothing left) is 'failed' too
 * (cicd-RV30: it used to read as done). `said` is the line to show (the "placed in" line, else the last one). Pure.
 */
function deferOutcome(r) {
  const code = Number.isInteger(r?.code) ? r.code : 1;
  const out = String(r?.out ?? '').split(/\r?\n/).filter(Boolean);
  const placed = out.find((l) => / placed in /.test(l));
  const said = String(placed ?? out.at(-1) ?? '').slice(0, 300);
  if (code !== 0) return { patch: { status: 'failed', error: said || `exit ${code}` }, said };
  if (!placed) return { patch: { status: 'failed', error: `exit 0 but nothing was moved: ${said || 'no output'}`.slice(0, 300) }, said };
  return { patch: { status: 'done' }, said };
}

// ---- Transition #6: WIRE lines applied in the merge staging copy (GATE-AUTO-WIRE) --------------------------------

/**
 * Why one wiring item may not be applied by itself, or null when it may. `protectedPaths` is the resolved list (config
 * protectedPaths; not a list: the defaults); the floor always counts on top. Pure.
 */
function wireDoubt(item, protectedPaths) {
  if (!item || item.status !== 'open') return `the item is ${item?.status ?? 'missing'}`;
  if (!item.file) return `no valid target file (${item.invalid ?? 'unknown'})`;
  const MG = require('./mergeGuard.js');
  if (MG.isProtected(item.file, Array.isArray(protectedPaths) ? protectedPaths : undefined))
    return `${item.file} is a protected path: the orchestrator applies it by hand`;
  // AUD-B6-6: a guard change (.ravenseat/guards.json) waits for the owner's yes, never an automatic apply.
  if (require('./wiringApply.js').isGuardChange(item)) return 'a guard change: it waits for the owner\'s yes';
  return null;
}

/**
 * The wire action for one merged task (see the header). Pure. `facts.tip` is the task's merged tip (full sha).
 * `facts.pathFixes` holds the ids wiringApply.js pathFixItems proved to be path fixes in the guard registry: they go in
 * every mode, and below full nothing else does (GUARD-PATH-AUTO-1).
 * @param {object} task
 * @param {{ mode?: string, tip?: string, memory?: object[], protectedPaths?: string[], pathFixes?: Set<string> }} facts
 * @returns {object|null} null: off, or nothing open
 */
function decideWire(task, facts = {}) {
  const fixes = facts.pathFixes instanceof Set ? facts.pathFixes : new Set();
  if (facts.mode !== 'full' && !fixes.size) return null;
  const open = (Array.isArray(task?.wiring) ? task.wiring : []).filter((x) => x?.status === 'open');
  if (!task || !open.length) return null;
  const taskId = String(task.id ?? '');
  const manual = [];
  const items = [];
  for (const x of open) {
    const fix = fixes.has(x.id);
    if (facts.mode !== 'full' && !fix) continue;
    const why = fix ? null : wireDoubt(x, facts.protectedPaths);
    if (why) manual.push({ id: x.id, reason: why });
    else items.push(x);
  }
  const tip = String(facts.tip ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(tip)) return { kind: 'skip', taskId, reason: 'the merged tip could not be read', manual };
  const key = keyOf(taskId, tip, 'wire');
  const entry = (Array.isArray(facts.memory) ? facts.memory : []).find((e) => e?.idempotency_key === key);
  if (entry) return { kind: 'noop', taskId, headSha: tip, key, entry };
  if (!items.length) return { kind: 'skip', taskId, reason: 'no open item may be applied by itself', manual };
  return { kind: 'wire', taskId, headSha: tip, key, items, manual };
}

// ---- Transition #4: fix round 1 sent by itself on a proven track-only red (GATE-AUTO-FIXPREP) --------------------

/** At most this many failing test files for an automatic round (plan section 5, transition #4, rule 3). */
const MAX_FIX_FILES = 3;

/**
 * The output of `command` in a gates.mjs --log file: the text after its LAST `===== <command> (` header (a rerun's
 * section comes after the first run's) up to the next `\n===== ` header, or null when the command has no section. The
 * caller reads the failing test files from it (lib/deltaClass.js failingTestFiles). Pure.
 */
function commandSection(logText, command) {
  const text = String(logText ?? '');
  const cmd = String(command ?? '');
  if (!cmd) return null;
  const head = `===== ${cmd} (`;
  let at = -1;
  for (let i = text.indexOf(head); i >= 0; i = text.indexOf(head, i + 1)) if (i === 0 || text[i - 1] === '\n') at = i;
  if (at < 0) return null;
  const start = text.indexOf('\n', at);
  if (start < 0) return '';
  const next = text.indexOf('\n===== ', start);
  return text.slice(start + 1, next < 0 ? text.length : next);
}

/** How far the receive log's time may lie from the red record's (the record is written right after the run). */
const FIX_LOG_SLACK_MS = 2 * 60 * 1000;

/**
 * Whether a gates.mjs log written at `mtimeMs` belongs to the red run `gateCheck` records (task.gate_check: `at` when
 * the record was written, `duration_s` how long the run took): its time lies in [at - duration - slack, at + slack]. A
 * record without a readable time never matches (fail closed: no failing files, no automatic round). Pure; cicd-RV31
 * moved it here from cli/pulseCheck.mjs redOutput so the window is tested.
 */
function logInWindow(mtimeMs, gateCheck) {
  const at = Date.parse(gateCheck?.at ?? '');
  if (!Number.isFinite(at) || !Number.isFinite(mtimeMs)) return false;
  const took = Number.isFinite(gateCheck?.duration_s) ? gateCheck.duration_s * 1000 : 0;
  return mtimeMs <= at + FIX_LOG_SLACK_MS && mtimeMs >= at - took - FIX_LOG_SLACK_MS;
}

/**
 * The name of the round 1 file resume wrote for the task: `fix-<id>-r1.md` (the brief for a continued agent) when the
 * last resume continued the agent, else `prompt-<id>-r1.md` (a new agent). Pure; moved from autoFixStep (cicd-RV31).
 */
function fixRoundFile(task) {
  const last = (Array.isArray(task?.resumed) ? task.resumed : []).at(-1);
  return last?.mode === 'continue' ? `fix-${task.id}-r1.md` : `prompt-${task.id}-r1.md`;
}

/** The open block of a task (lib/logic/base.js openBlockOf, read here without the queue logic). */
const openBlock = (o) => (Array.isArray(o?.blocks) ? o.blocks : []).find((b) => b && !b.to) ?? null;

/**
 * Whether gate evidence shows every one of `files` green on the base tip `base`. Pure. Proof is either a trusted full
 * gate run on exactly that sha that is green (every test file ran and passed), or a trusted green delta run on it whose
 * ran_files hold every file. A red full run there that names one of the files as failing is "red on base too"; anything
 * else (no run, a red run, an untrusted or legacy entry, another setup) is no proof.
 * @returns {{ ok: boolean, why: string, red?: boolean }}
 */
function baseProof(files, base, { entries = [], cfg = {}, baseHealth = null } = {}) {
  const b = String(base ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(b)) return { ok: false, why: 'the base tip could not be read' };
  const b7 = b.slice(0, 12);
  if (baseHealth && String(baseHealth.tip ?? '').toLowerCase() === b && baseHealth.status === 'red')
    return { ok: false, red: true, why: `base-health.json records ${b7} red` };
  const GE = require('./gateEvidence.js');
  const list = Array.isArray(entries) ? entries : [];
  const want = GE.setupHash(cfg?.gates);
  const full = GE.strictFullVerdict(list, { sha: b, cfg });
  if (full === 'green') return { ok: true, why: `full gate GREEN at ${b7}` };
  if (full === 'red') {
    const fullCommands = Array.isArray(cfg?.gates?.full) ? cfg.gates.full : [];
    const e = GE.latest(list, { sha: b, kinds: ['full'], commands: fullCommands, setupHash: want, legacy: false });
    const failing = Array.isArray(e?.failing_files) ? e.failing_files.map(String) : [];
    const both = files.filter((f) => failing.includes(f));
    if (both.length) return { ok: false, red: true, why: `red on base too: the full gate at ${b7} failed ${both.join(', ')}` };
    return { ok: false, why: `the full gate is red at ${b7}, so the base is not proven green for these files` };
  }
  const delta = list
    .filter((e) => e && e.kind === 'delta' && e.sha === b && e.clean === true && GE.trusted(e, { setupHash: want, legacy: false }))
    .at(-1);
  if (delta?.ok === true && delta.clean_after === true) {
    const ran = Array.isArray(delta.ran_files) ? delta.ran_files.map(String) : [];
    if (files.every((f) => ran.includes(f))) return { ok: true, why: `delta GREEN at ${b7} ran them` };
  }
  return { ok: false, why: `no trusted gate evidence shows them green at ${b7}` };
}

/**
 * Why a red receive may not get its fix round 1 sent by itself, or null when it may. `red` is what the caller read:
 * { tip (refs/heads/<branch>, full sha), base (refs/heads/<base>), failing (the failing test files read from the red
 * run's output, null when not known), entry (the red run's gate evidence entry), prepared (the round file receive wrote,
 * null when there is none) }. Pure.
 */
function fixDoubt(task, red, { entries = [], cfg = {}, baseHealth = null } = {}) {
  if (!task) return 'the task is not in the queue';
  if (task.status !== 'review') return `the task is ${task.status ?? 'without a status'}`;
  if (openBlock(task)?.code !== 'gate-red') return 'no open gate-red block';
  if (task.delivered_partial === true) return 'the delivery was PARTIAL';
  if (String(task.result?.status ?? '').toUpperCase() !== 'DONE') return `the recorded delivery is ${task.result?.status ?? 'not read'}, not DONE`;
  if (task.result?.ownerQuestions !== 0) return 'ownerQuestions is not 0';
  const g = task.gate_check;
  if (!g || g.ok !== false || g.kind !== 'quick') return 'the last receive did not record a red quick gate';
  if (g.timed_out) return 'the red run was stopped by its time budget';
  const tip = String(red?.tip ?? '').trim().toLowerCase();
  if (!FULL_SHA.test(tip)) return 'the branch tip could not be read';
  if (String(g.tip ?? '').toLowerCase() !== tip) return `the branch moved after the red receive (tip ${tip.slice(0, 12)})`;
  const resumed = Array.isArray(task.resumed) ? task.resumed : [];
  const last = resumed.at(-1);
  if (!last || last.reason !== 'fix' || last.round !== 1) return 'only fix round 1 goes by itself; this round is the orchestrator\'s';
  if (!(Array.isArray(last.from) && last.from.includes('done_when'))) return 'round 1 was not made by receive';
  if ((task.attempts ?? []).some((x) => x?.round === 1 && x.state !== 'reserved')) return 'round 1 has started already';
  if (!red?.prepared) return 'no prepared round 1 file';
  const e = red?.entry;
  if (!e) return 'the red run left no gate evidence entry';
  // cicd-RV31 (security L2): the entry itself must be one the gate runner wrote for this setup (no legacy, no hand-made
  // entry) and for this very commit, not only an entry the task's gate_check points to.
  const GE = require('./gateEvidence.js');
  if (!GE.trusted(e, { setupHash: GE.setupHash(cfg?.gates), legacy: false })) return 'the red run\'s gate evidence entry is not trusted (writer or setup)';
  if (String(e.sha ?? '').toLowerCase() !== tip) return `the red run's gate evidence is for another commit (${String(e.sha ?? 'none').slice(0, 12)})`;
  if (e.tampered) return 'the red run was tampered';
  if (e.timed_out) return 'the red run timed out';
  const failed = Array.isArray(e.failed) ? e.failed : [];
  if (failed.length !== 1) return `${failed.length} gate commands were red, not exactly one test command`;
  const files = Array.isArray(red?.failing) ? red.failing.map(String).filter(Boolean) : [];
  if (!files.length) return 'the failing test files are not known';
  if (files.length > MAX_FIX_FILES) return `${files.length} failing test files (more than ${MAX_FIX_FILES})`;
  const proof = baseProof(files, red.base, { entries, cfg, baseHealth });
  if (!proof.ok) return proof.why;
  return null;
}

/**
 * The fix actions for this pulse (transition #4). Pure. One attempt per key (taskId, branch tip, 'fix'): the key is
 * looked up first, so the second pulse on the same tip is a NOOP. Never round 2 or later.
 *   { kind: 'fix', taskId, headSha, key, round: 1, files, prepared, base, proof }  send the round receive prepared
 *   { kind: 'noop', taskId, headSha, key, entry }
 *   { kind: 'skip', taskId, reason }                                               the orchestrator decides, as before
 * @param {{ tasks?: object[] }} queue
 * @param {{ mode?: string, reds?: object[], memory?: object[], entries?: object[], cfg?: object, baseHealth?: object|null }} facts
 */
function decideFix(queue, facts = {}) {
  const mode = MODES.includes(facts.mode) ? facts.mode : 'off';
  if (mode === 'off') return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const done = new Map((Array.isArray(facts.memory) ? facts.memory : []).filter((e) => e?.idempotency_key).map((e) => [e.idempotency_key, e]));
  const ctx = { entries: facts.entries ?? [], cfg: facts.cfg ?? {}, baseHealth: facts.baseHealth ?? null };
  const actions = [];
  for (const red of Array.isArray(facts.reds) ? facts.reds : []) {
    const taskId = String(red?.id ?? '');
    const tip = String(red?.tip ?? '').trim().toLowerCase();
    const key = FULL_SHA.test(tip) ? keyOf(taskId, tip, 'fix') : null;
    const entry = key ? done.get(key) : null;
    if (entry) {
      actions.push({ kind: 'noop', taskId, headSha: tip, key, entry });
      continue;
    }
    const doubt = fixDoubt(tasks.find((o) => o.id === taskId), red, ctx);
    if (doubt) {
      actions.push({ kind: 'skip', taskId, reason: doubt });
      continue;
    }
    const files = red.failing.map(String).filter(Boolean);
    const base = String(red.base).trim().toLowerCase();
    actions.push({ kind: 'fix', taskId, headSha: tip, key, round: 1, files, prepared: red.prepared, base, proof: baseProof(files, base, ctx).why });
  }
  return actions;
}

/** A new state entry for an action that starts (status 'started'; the executor adds the run or the error). */
function entryFor(action, { now = Date.now(), base = null } = {}) {
  return {
    schema: SCHEMA,
    idempotency_key: action.key,
    kind: ENTRY_KIND[action.kind] ?? 'auto-receive',
    task_id: action.taskId,
    head_sha: action.headSha,
    base_sha: base,
    status: 'started',
    started_at: new Date(now).toISOString(),
    run: null,
  };
}

/** The entries with `entry` put in (replacing one with the same key), the newest KEEP. Pure. */
function withEntry(entries, entry) {
  const rest = (Array.isArray(entries) ? entries : []).filter((e) => e?.idempotency_key !== entry.idempotency_key);
  return [...rest, entry].slice(-KEEP);
}

/**
 * One automatic attempt for a key, in the order every executor in cli/pulseCheck.mjs keeps (cicd-RV29/RV31: the order
 * is tested here, without a process): `entry` (status 'started') goes into the state through `write` BEFORE `start`
 * runs, so a crash, a second wake-up or a later pulse never makes a second attempt on the key (decide* see the key and
 * answer NOOP, also for a failed one). `start()` returns the fields that finish the entry ({ status: 'done' }, a run
 * id, ...); a throw is recorded as status 'failed' with its first line. The state is written again after.
 * AUD-B6-6: `reread` (optional) reads the state again for that second write, so an entry another step wrote while
 * `start()` ran is kept; when it answers null (the file does not parse) or is not given, the in-memory state is used.
 * @returns {{ entries: object[], entry: object, ok: boolean, error: string|null }}
 */
function attemptOnce(entries, entry, start, write, reread = null) {
  let state = withEntry(entries, entry);
  write(state);
  let patch;
  let error = null;
  try {
    patch = start() ?? {};
  } catch (e) {
    error = String(e?.message ?? e).split('\n')[0].slice(0, 300);
    patch = { status: 'failed', error };
  }
  const done = { ...entry, ...patch };
  const fresh = typeof reread === 'function' ? reread() : null;
  state = withEntry(Array.isArray(fresh) ? fresh : state, done);
  write(state);
  return { entries: state, entry: done, ok: error == null && done.status !== 'failed', error: error ?? (done.status === 'failed' ? (done.error ?? null) : null) };
}

/**
 * cicd-RV38 (review of KS-S22, security L2): whether a pulse-check runs from a track worktree, so its autonomy steps
 * (receive, defer, hold) write no state and start no spawn (pure). True on a track branch (`trackBranch`, the cwd's
 * `<branchPrefix><id>`), and on a detached HEAD (`head` 'HEAD') in a linked worktree (its git dir is not the common
 * one): a track agent detaches its branch at handover, and the main tree is never a linked worktree. Relative dirs
 * are read from `cwd`; on Windows the paths compare without case.
 * @param {{ trackBranch?: string | null, head?: string, gitDir?: string, commonDir?: string, cwd?: string, caseless?: boolean }} o
 */
function trackWorktreeVerdict({ trackBranch = null, head = '', gitDir = '', commonDir = '', cwd = '.', caseless = process.platform === 'win32' } = {}) {
  if (trackBranch) return true;
  if (head !== 'HEAD' || !gitDir || !commonDir) return false;
  const norm = (p) => {
    const r = path.resolve(cwd, p);
    return caseless ? r.toLowerCase() : r;
  };
  return norm(gitDir) !== norm(commonDir);
}

// ---- AUTONOMY-FINISH-1: a fresh queue after a step that changed it, and the end of an automatic receive ----------

/**
 * The queue the next automatic steps of one pulse read: `current` when the step before changed nothing, else read()
 * again (autoDeferStep runs `review-item --defer-all-L`, which edits queue.json, so autoFixStep and autoBatchStep must
 * not act on the copy read before it). null when the read throws or gives no task list: the caller then acts on
 * nothing more this pulse (fail closed). Pure apart from calling read.
 * @param {boolean} changed
 * @param {object} current
 * @param {() => object} read
 * @returns {object|null}
 */
function freshQueue(changed, current, read) {
  if (!changed) return current;
  try {
    const q = read();
    return q && Array.isArray(q.tasks) ? q : null;
  } catch {
    return null; // error-ignored: null is the answer (nothing more automatic this pulse)
  }
}

/**
 * The queues the automatic steps after the auto defer read in one pulse (cli/pulseCheck.mjs; cicd-RV53, pinned by a
 * test): `queueAfterDefer` (freshQueue: the pulse's `queue` when the defer changed nothing, null when the read again
 * failed); `fresh` the same without held tasks (`seen` when nothing changed) for the fix and batch steps, null: none of
 * them runs; `found` its deliveries (`found` again when nothing changed); `unblock` the queue the unblock step reads (the
 * pulse's queue when the read failed); `hold` false when the hold and reentry steps must not run. Pure apart from
 * calling `read` and `deliveries`.
 */
function afterDefer({ changed, queue, seen, found = [], heldIds = new Set(), read, deliveries }) {
  const queueAfterDefer = freshQueue(changed, queue, read);
  const fresh = !queueAfterDefer
    ? null
    : queueAfterDefer === queue
      ? seen
      : heldIds.size
        ? { ...queueAfterDefer, tasks: (queueAfterDefer.tasks ?? []).filter((o) => !heldIds.has(o.id)) }
        : queueAfterDefer;
  return {
    queueAfterDefer,
    fresh,
    found: fresh === seen ? found : fresh ? deliveries(fresh) : [],
    unblock: queueAfterDefer ?? queue,
    hold: queueAfterDefer != null,
  };
}

/**
 * receiveRecord.mjs's own lines at the end of a receive: the agent lines (each adapter knows its own, HN-4:
 * isDispatchLine, with its dispatchHeader above them when it has one) and the no-review line.
 */
const CLIENTS = () => require('./clients/index.js');
const NO_REVIEW_LINE = /^Class \S+: no review \(/;
/** receiveRecord.mjs's merge line (never printed for a PARTIAL delivery). */
const MERGE_LINE = /^Merge \((?:after an approved review, )?from Bash\): /;

/**
 * The reviewer lines and the merge line of a receive's output, read ONLY from receive's own closing block
 * (cli/merge/receiveRecord.mjs): the LAST merge line that names `merge <id>`, and directly before it either the agent
 * lines under a SAME-turn header (Claude) or the dispatch-intent lines (Antigravity), or the block that says Ravenseat
 * started the reviewers (`started`), or the "Class X: no review" line (`ready`). Receive prints track-written text (the report's sections) earlier in the same output, so a reviewer-shaped
 * line anywhere else is never lifted (cicd review M1 of AUTONOMY-FINISH-1): it could name an agent the track chose.
 * Anything else before the merge line: nothing is lifted (the caller fails closed). A PARTIAL delivery has no merge line:
 * its block ends at the last line of receive's summary, whose first line says that it holds one (`unread`). Pure.
 * @returns {{ reviewers: string[], merge: string|null, ready: boolean, started?: true, unread?: boolean }} unread: there
 *   are start lines, and they were not lifted
 */
function liftReceiveLines(text, taskId = null, { partial = false } = {}) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ''))
    .filter(Boolean);
  const none = { reviewers: [], merge: null, ready: false };
  if (partial) {
    const head = lines.at(-1) === `END SUMMARY ${taskId}` ? lines.findLast((l) => l.startsWith(`SUMMARY ${taskId} (`)) : null;
    if (!head) return { ...none, unread: true };
    if (!head.endsWith('; the start lines are only here):')) return { ...none, unread: false };
    // The same block, read by the same rules, with the merge line it would have had.
    const { reviewers, started } = liftReceiveLines([...lines.slice(0, -1), `Merge (from Bash): x merge ${taskId}`].join('\n'), taskId);
    return { ...none, reviewers, ...(started ? { started } : {}), unread: !reviewers.length };
  }
  const names = (l) => taskId == null || new RegExp(` merge ${String(taskId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`).test(l);
  let m = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1)
    if (MERGE_LINE.test(lines[i]) && names(lines[i])) {
      m = i;
      break;
    }
  if (m < 0) return none;
  const merge = lines[m].trim();
  // The agent block right above the merge line: every line some adapter calls its own (HN-4, isDispatchLine).
  const CL = CLIENTS();
  let i = m - 1;
  while (i >= 0 && CL.dispatchAdapterOf(lines[i])) i -= 1;
  const agents = lines.slice(i + 1, m);
  if (!agents.length) {
    // HOST-REV-1: the block that says Ravenseat started the reviewers itself; the module that writes it knows its form.
    const started = require('./reviewerStart.js').startedBlock(lines.slice(0, m));
    if (started) return { reviewers: started, merge, ready: false, started: true };
    return { reviewers: [], merge, ready: i >= 0 && NO_REVIEW_LINE.test(lines[i]) };
  }
  // Every line must be ONE adapter's exact helper form (a mix, or a loose shape, is not receive's own block), and that
  // adapter's header line must stand right above them when it has one (Claude); Antigravity's intents have none
  // (cicd-RV53: each must then be one JSON object that names a subagent_type). Else nothing is lifted.
  const own = CL.dispatchAdapterOf(agents[0], { helper: true });
  if (!own || !agents.every((l) => own.isDispatchLine(l, { helper: true }))) return none;
  const header = own.dispatchHeader ?? null;
  // ROUTE-HELPERS-1: the reviewers that went to another client, or could not, stand right above the host's own.
  const above = (end) => require('./reviewerStart.js').routedBlock(lines.slice(0, end));
  if (!header) return { reviewers: [...above(i + 1), ...agents], merge, ready: false };
  return i >= 0 && lines[i] === header ? { reviewers: [...above(i), lines[i], ...agents], merge, ready: false } : none;
}

/**
 * How an automatic receive entry ends (AUTONOMY-FINISH-1), or null while it is not over (still running, or not an
 * auto-receive entry in state 'started'). `run` is lib/waitMode.js runState of the entry's run ({ missing } | { done,
 * exit, timedOut } | { running } | { lost }); `text` the run's stdout (null when it could not be read); `task` the task
 * as the queue holds it now. Returns { patch, line, lift, show, kind }:
 *   patch  the entry's final fields (status completed | failed | lost, finished_at, exit)
 *   line   the one pulse item naming the end; `lift` the reviewer lines that follow it
 *   display  true when the output was read already (`read`): the line is for the autonomy log only, no pulse says it
 *   show   true only when the output's instruction is in the pulse (reviewer lines or READY TO MERGE): the caller then
 *          marks the output read (.shown.json), after the pulse is printed; otherwise the output stays unread and the line names --wait.
 * Every doubt (an output not read, closing lines not in receive's own form, an open block that is not the track's own
 * question, a task not in review, a delivery with no recorded result) is completed without show, so the orchestrator
 * reads the run itself. A PARTIAL delivery and an open question are no doubt: the line names the reviewers and what comes
 * before a merge, never a second receive. A failed or lost run is final too: never tried again. Pure.
 */
function receiveFinish(entry, run, { text = null, read = false, task = null, cli = 'ravenseat', now = Date.now() } = {}) {
  if (!entry || entry.kind !== ENTRY_KIND.receive || entry.status !== 'started') return null;
  if (run?.running) return null;
  const id = entry.task_id;
  const runId = entry.run;
  const short = String(entry.head_sha ?? '').slice(0, 12);
  const at = new Date(now).toISOString();
  const wait = runId ? ` Next: ${cli} receive --wait ${runId} reads its output, or ${cli} receive ${id} by hand.` : ` Next: ${cli} receive ${id} by hand.`;
  const end = (status, line, extra = {}) => ({ patch: { status, finished_at: at, exit: run?.exit ?? null }, line, lift: [], show: false, display: false, kind: status, ...extra });
  if (!runId || run?.missing) return end('lost', `AUTO RECEIVE ${id}: the receive run ${runId ?? '(no run id)'} at head ${short} is gone without a result; not tried again on this head.${wait}`);
  if (run?.lost) return end('lost', `AUTO RECEIVE ${id}: the receive run ${runId} at head ${short} ended without a result (lost); not tried again on this head.${wait}`);
  if (!run?.done) return end('lost', `AUTO RECEIVE ${id}: the receive run ${runId} at head ${short} has no readable state; not tried again on this head.${wait}`);
  if (run.exit !== 0)
    return end('failed', `AUTO RECEIVE ${id}: the receive run ${runId} at head ${short} failed (exit ${run.exit}${run.timedOut ? ', timed out' : ''}); not tried again on this head.${wait}`);
  const doubt = (why) => end('completed', `AUTO RECEIVE ${id}: the receive run ${runId} at head ${short} finished (exit 0), ${why}.${wait}`);
  // Its output was read already (receive --wait): completed, for the log only, nothing said twice.
  if (read) return end('completed', `AUTO RECEIVE ${id}: the receive run ${runId} at head ${short} finished (exit 0); its output was read already.`, { display: true });
  if (text == null) return doubt('but its output could not be read');
  const block = openBlock(task);
  const asks = block?.code === 'track-question';
  if (block && !asks) return doubt(`but the task has an open block (${block.code ?? 'block'})`);
  if (task?.status !== 'review') return doubt(`but the task is ${task?.status ?? 'not in the queue'}, not in review`);
  const status = String(task.result?.status ?? '').toUpperCase();
  const partial = Boolean(task.delivered_partial) || status === 'PARTIAL';
  if (!partial && status !== 'DONE') return doubt(`but the recorded delivery is ${task.result?.status ?? 'not read'}, not DONE`);
  // cicd-RV53: the delivery and review the queue holds now must be of the head this receive ran on; a branch that moved
  // or was received again since would get instructions for another commit.
  const full = String(entry.head_sha ?? '').toLowerCase();
  const said = String(task.result?.head ?? '').toLowerCase();
  // Fix round 1 (L2): at least 7 hex characters (SHORT_SHA), so a head such as 'a' never matches a tip by its prefix.
  if (!SHORT_SHA.test(said) || !full || !full.startsWith(said)) return doubt(`but the recorded delivery is of head ${said.slice(0, 12) || '(none)'}, not ${short} (received again, or the branch moved)`);
  const { reviewers, merge, ready, started, unread } = liftReceiveLines(text, id, { partial });
  // A PARTIAL delivery records no review_sha; its recorded head was compared above.
  if (reviewers.length && !partial && String(task.review_sha ?? '').toLowerCase() !== full)
    return doubt(`but the recorded review is of ${String(task.review_sha ?? '').slice(0, 12) || 'no commit'}, not head ${short}`);
  const registered = asks && Array.isArray(block.registered) ? block.registered : [];
  // A question only in the report's text has no id to decide on, so the output that holds it stays unread.
  const free = asks && (Number(block.unfilled) > 0 || !registered.length);
  const notes = [];
  if (free) notes.push(`it asked the owner a question it did not register (${cli} receive --wait ${runId} shows it)`);
  else if (asks) notes.push(`the owner's answer to ${registered.join(', ')} is needed before the merge (${cli} decide)`);
  if (partial) notes.push(`it is PARTIAL, so the rest comes in a new round${asks ? ' after the answer' : ''}: ${cli} resume ${id} --reason context${free ? ' --answer "<answer>"' : ''}`);
  const received = (last, extra = {}) =>
    end('completed', `AUTO RECEIVE ${id}: received at head ${short} (run ${runId}); ${last ? [...notes, last].join('; ') : `${notes.join('; ')}.`}`, { show: !free, ...extra });
  if (reviewers.length) {
    const none = started && reviewers[0].startsWith('REVIEWERS NOT STARTED');
    const again = partial ? 'no reviewer started, for the reasons below:' : `no reviewer started, so no review comes. Next: correct the reasons below, then run ${cli} receive ${id}:`;
    return received(none ? again : started ? 'wait for the reviews:' : 'start the reviewers:', { lift: reviewers });
  }
  if (partial && unread) return received(`${cli} receive --wait ${runId} shows the reviewers to start.`, { show: false });
  if (partial || (asks && merge && ready)) return received(null);
  if (merge && ready) return end('completed', `READY TO MERGE ${id}: received at head ${short} (run ${runId}), no reviewer to start. ${merge}`, { show: true });
  return doubt("but its closing lines name neither reviewers nor a merge without review in receive's own form");
}

// ---- The state file and its short lock (I/O; decide above never calls these) ----------------------------------

const stateFile = (folder) => path.join(folder, STATE_FILE);

/** The entries in <folder>/auto-transitions.json: [] when there is no file, null when it exists but does not parse. */
function readState(folder) {
  let text;
  try {
    text = fs.readFileSync(stateFile(folder), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? [] : null;
  }
  try {
    const j = JSON.parse(text);
    return j && j.schema === SCHEMA && Array.isArray(j.entries) ? j.entries : null;
  } catch {
    return null;
  }
}

/** Writes the entries whole (a temp file, then a rename), so a reader sees the old file or the new one. */
function writeState(folder, entries) {
  fs.mkdirSync(folder, { recursive: true });
  const file = stateFile(folder);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, entries: entries.slice(-KEEP) }, null, 2)}\n`);
    require('./stateFile.js').renameWithRetry(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Takes <folder>/auto-transitions.lock (an exclusive create), so two wake-ups at the same moment cannot both claim one
 * key. A lock older than LOCK_STALE_MS is taken over. Returns true when this process holds it.
 * cicd-RV29 (review of GATE-AUTO-RECV, security L1): the lock holds a random token, and releaseLock removes the file
 * only while it still holds the token this process wrote, so a holder whose stale lock was taken over never deletes
 * the new holder's lock. A stale lock is taken over inside a takeover mutex (takeOverStale below, cicd-RV38).
 */
const heldTokens = new Map();

function takeLock(folder, { now = Date.now() } = {}) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, LOCK_FILE);
  const token = `${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  for (let i = 0; i < 3; i += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString(), token }), { flag: 'wx' });
      heldTokens.set(path.resolve(folder), token);
      return true;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      let age = 0;
      try {
        age = now - fs.statSync(file).mtimeMs;
      } catch {
        continue; // removed meanwhile: try again
      }
      if (age < LOCK_STALE_MS) return false;
      const took = takeOverStale(folder, file, token, now);
      if (took === 'retry') continue;
      return took;
    }
  }
  return false;
}

/**
 * cicd-RV38 (review of KS-S22, security L1): a stale lock is taken over only inside a short takeover mutex
 * (<lock>.takeover, an exclusive create), and staleness is checked again inside it. Before, a pulse that had seen a
 * stale lock could rename aside the fresh lock another pulse had just written in its place, and a third pulse could
 * then create one too: two holders. Now a second takeover waits for the mutex (it returns false), and a fresh lock is
 * never moved: the only mover is the mutex holder, after it saw the lock stale under the mutex. A plain create
 * can still win between the removal and our create; then that pulse holds the lock and this one returns false.
 * A mutex older than LOCK_STALE_MS (its holder died inside the takeover) is removed and this pulse steps back; the
 * next one takes over. Returns true (held), false (someone else holds it or takes it over) or 'retry' (the lock went).
 * cicd-RV43 (review of KS-S27): a dead mutex and a stale lock are both removed through moveAsideIfStale, never by
 * path, so a pulse that judged an old file stale never removes a fresh one another pulse created in its place. A mutex
 * that cannot be created for another reason than EEXIST (EACCES, ENOSPC, a Windows EPERM) makes this pulse step back
 * (false), as the old rename path did; takeLock's own first create still throws such an error to its caller.
 */
function takeOverStale(folder, file, token, now) {
  const mutex = `${file}.takeover`;
  try {
    fs.writeFileSync(mutex, token, { flag: 'wx' });
  } catch (e) {
    if (e?.code !== 'EEXIST') return false; // error-ignored: no mutex, no takeover; a later pulse tries again
    let seen = null;
    try {
      seen = fs.readFileSync(mutex, 'utf8');
      if (Date.now() - fs.statSync(mutex).mtimeMs < LOCK_STALE_MS) return false;
    } catch {
      return false; // gone meanwhile: the takeover ended
    }
    // Only the dead holder's mutex goes: the moved file must still hold the token read above and still be stale.
    moveAsideIfStale(mutex, `${mutex}.${token}.dead`, (p) => fs.readFileSync(p, 'utf8') === seen && Date.now() - fs.statSync(p).mtimeMs >= LOCK_STALE_MS);
    return false;
  }
  try {
    let age;
    try {
      age = now - fs.statSync(file).mtimeMs;
    } catch {
      return 'retry'; // the lock was given back meanwhile: a plain create again
    }
    if (age < LOCK_STALE_MS) return false; // taken over just before us: it stands
    // Moved aside, not deleted by path: the file stays stale from the second stat to here (no plain create can replace
    // an existing file, and every other takeover waits on the mutex), so what is moved is the stale lock. The moved
    // file is checked stale once more (its mtime moves with it): should a second mutex holder exist after all, the
    // fresh lock it moved is put back and this pulse steps back.
    const moved = moveAsideIfStale(file, `${file}.${token}.stale`, (p) => now - fs.statSync(p).mtimeMs >= LOCK_STALE_MS);
    if (moved === 'gone') return 'retry'; // given back meanwhile, or still held open (Windows): try again
    if (moved === 'kept') return false; // a fresh lock stood there: it stays
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString(), token }), { flag: 'wx' });
    } catch (e) {
      if (e?.code === 'EEXIST') return false; // a plain create won the gap: that pulse holds it
      throw e;
    }
    heldTokens.set(path.resolve(folder), token);
    return true;
  } finally {
    let mine = false;
    try {
      mine = fs.readFileSync(mutex, 'utf8') === token;
    } catch {
      mine = false;
    }
    if (mine) fs.rmSync(mutex, { force: true });
  }
}

/**
 * cicd-RV43: moves `file` to `aside` (a name only this pulse uses) and keeps it gone only when `stillStale(aside)`
 * says the moved file is the one this pulse judged stale. Else it is put back with fs.linkSync, which never replaces a
 * file created there meanwhile (then that newer file stands). A rename moves one file whole, so two pulses never both
 * move the same one. Returns 'moved', 'kept' (a fresh file stood there and stays) or 'gone' (nothing could be moved).
 */
function moveAsideIfStale(file, aside, stillStale) {
  try {
    require('./stateFile.js').renameWithRetry(file, aside); // a reader holding it open (Windows) only delays the move
  } catch {
    return 'gone';
  }
  let stale = false;
  try {
    stale = stillStale(aside) === true;
  } catch {
    stale = false; // error-ignored: unreadable counts as fresh, so it goes back
  }
  if (!stale && !putBack(aside, file)) return 'kept'; // the aside copy stays: never drop a fresh file nobody put back
  fs.rmSync(aside, { force: true });
  return stale ? 'moved' : 'kept';
}

/**
 * KS-S27-REST (review of KS-S29, L1): puts the moved fresh file `aside` back at `file` without ever replacing a file
 * created there meanwhile: a hard link, else a rename while no file stands there, else an exclusive copy. Returns
 * true when a file stands at `file` afterwards (ours or a newer one), so the aside copy may go; false when every way
 * failed and `file` is empty, so the caller keeps the aside copy instead of deleting the only copy of a fresh lock.
 */
function putBack(aside, file) {
  try {
    fs.linkSync(aside, file);
    return true;
  } catch (e) {
    if (e?.code === 'EEXIST') return true; // a newer file stands there: it wins, the moved copy may go
  }
  if (!fs.existsSync(file)) {
    try {
      require('./stateFile.js').renameWithRetry(aside, file);
      return true;
    } catch {
      // error-ignored: the copy below is the last way back
    }
  }
  try {
    fs.copyFileSync(aside, file, fs.constants.COPYFILE_EXCL);
  } catch {
    // error-ignored: EEXIST means a newer file stands there; any other failure is answered by existsSync below
  }
  return fs.existsSync(file);
}

/** The token in the lock file, or null when there is none or it does not parse. */
function lockToken(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))?.token ?? null;
  } catch {
    return null;
  }
}

/** Gives the lock back: only a lock this process took and still holds (its token is in the file). */
function releaseLock(folder) {
  const key = path.resolve(folder);
  const token = heldTokens.get(key);
  heldTokens.delete(key);
  if (!token) return;
  const file = path.join(folder, LOCK_FILE);
  if (lockToken(file) === token) fs.rmSync(file, { force: true });
}

module.exports = {
  MODES,
  SCHEMA,
  STATE_FILE,
  KEEP,
  CHILD_MAX_MS,
  LOCK_STALE_MS,
  modeOf,
  keyOf,
  receivingIds,
  receiveDoubt,
  decide,
  itemsAfterRegistration,
  reviewersDoubt,
  mergeDoubt,
  deferDoubt,
  decideDefer,
  deferPrecheck,
  deferOutcome,
  wireDoubt,
  decideWire,
  MAX_FIX_FILES,
  commandSection,
  logInWindow,
  fixRoundFile,
  baseProof,
  fixDoubt,
  decideFix,
  entryFor,
  withEntry,
  attemptOnce,
  readState,
  writeState,
  takeLock,
  takeOverStale,
  moveAsideIfStale,
  releaseLock,
  trackWorktreeVerdict,
  RECEIVE_CLAIMED,
  RECEIVE_DONE,
  ONE_PER_PULSE,
  freshQueue,
  afterDefer,
  liftReceiveLines,
  receiveFinish,
};

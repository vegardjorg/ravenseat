// =============================================================
// lib/stuckSweep.js: the stuck sweep (JAM-9). Finds the queue states that hang and fixes the safe ones by itself.
//
// Why (owner 07.12, plans/queue-jam-rootcause-2026-12-07.md): the queue stood still for hours because a known,
// safe-to-fix stuck state waited for a human. Each row below has a detector, a SAFE action the sweep takes by itself
// (or none: then it only says what to run), and asks only where the action is not safe. Every action runs ONCE per
// instance (the key: state, task and what identifies this instance, such as the report's mtime or the base tip): the
// second time the same instance is found, the sweep says what it did and asks, so it never loops.
// Remove when: a month of pulse logs shows no stuck state it had to act on.
//
// The rows (STATES; each has the switch stuck.<state>, default on; off = only the line for a row that acts, nothing for
// a row that only reports):
//   delivered     track-result.md with RESULT not received for stuck.receiveAfterMin: start `receive` as a wait-mode run;
//                 with a receive already running (or claimed), only a line after twice the limit (GUARD-FOLD-B2)
//   unverified    the base gate stopped only by its time budget (JAM-1) or never ran: rerun the full gate once with no
//                 budget (heavy); after a merge that reused a green gate only a line with that reason (BASE-REUSE-1)
//   ciGreen       base red set by the CI watch: run the watch again for that commit; a green rerun clears it (CIW-1)
//   fixFirst      base red, its fix task waiting without the unblock rule: label it `unblock` (JAM-3: jumps the slots)
//   silent        silent past limits.silentMin with no gate run of its own: `resume --reason context` once, then ask;
//                 also (HF-FLOW-B, key noAgent:) a first start no agent took (facts.noAgent, noAgentFacts): no commits,
//                 no report, no or an empty worktree, past stuck.runQuietMin: `set <id> waiting` once
//   partialGates  PARTIAL whose only gap is gates that never ran (partialGatesCandidate): start `receive` once (JAM-9b:
//                 receive runs the quick gate on the tip and counts it DONE when green; otherwise it stays PARTIAL)
//   staleReview   in review for stuck.reviewDays: a line for the board and the morning decide list (JAM-6)
//   lostWaiter    the background `ravenseat wait` died without ending (its heartbeat stopped): one line
//   stuckRun      a running wait-mode run with no output for stuck.runQuietMin (STUCK-RUN, owner 08.12), and a gate slot
//                 holder alive with no progress (gateQueue.stuckReason; GUARD-FOLD-B2), one line per track
// GUARD-FOLD-B2 (owner 14.12): the rescue offer (guard B-2, lib/rescuePulse.js) warned about the same stalls a second
// time; the two cases only it saw are the rows above, so each stall is one STUCK line here.
//   pickedLong    picked for stuck.pickedHours (LH-10): a line with the way back
//   cancelledDep  depends_on a cancelled task with ONE known replacement (LH-11, lib/queueDiagnose.js replacers): moved
//   pulseStale    the heartbeat of the last full sweep is older than 2 x stuck.pulseEveryMin (the board's line only)
// A track waiting in the gate queue with a live ticket is not silent (1e): waitingForGate gives its place instead.
// JAM-9b: partialGatesCandidate and partialUpgrade are receive's rule for such a PARTIAL (run the quick gate, DONE when
// green; never with WIRE lines, owner questions or unfinished work); partialGatesReceive is the one call receive makes
// (cli/merge/receiveChecks.mjs receiveEvidence). Tested in __tests__/receivePartialGates.test.ts.
//
// Pure apart from readMemory/writeMemory (the sweep's own small file <dataFolder>/stuck-sweep.json: the heartbeat, the
// piggyback throttle and the once-keys). The caller gathers the facts and passes the deps that act (cli/pulseCheck.mjs
// for the full run, lib/stuckPiggyback.js for the throttled detect run in other commands).
//
// Used by: cli/pulseCheck.mjs, lib/stuckPiggyback.js. Tested in: lib/__tests__/stuckSweep.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeText } = require('./store/fileBackend.js');

/** The numbers (stuck.<name> in queue.config.json overrides each). */
const DEFAULTS = Object.freeze({
  receiveAfterMin: 15,
  reviewDays: 3,
  runQuietMin: 15,
  pickedHours: 24,
  everyMin: 5,
  pulseEveryMin: 30,
  onceDays: 7,
  // REVIEW-PILE: read by pulse-check (lib/reviewIdle.js); 0 = off.
  reviewIdleMin: 60,
});

/**
 * GL-2: the receives one sweep starts. One: receive gates run one at a time on this machine (the receive gate queue),
 * so a second receive from the same sweep only waits in that queue (12.12: three started within 0.1 s).
 */
const MAX_RECEIVES_PER_SWEEP = 1;

/** The memory file in the data folder. */
const MEMORY_FILE = 'stuck-sweep.json';

/**
 * The rows. `heavy`: a piggyback run only queues it for the pulse (unless the pulse is stale). `item`: the line needs the
 * orchestrator (counts in ACTION); otherwise it is a display line (owner matters, or a fix already taken).
 */
const STATES = Object.freeze([
  { state: 'delivered', title: 'Delivered, not received', safe: true, heavy: false, item: true },
  { state: 'unverified', title: 'Base gate stopped only by its time budget', safe: true, heavy: true, item: true },
  { state: 'ciGreen', title: 'Base red from the CI watch', safe: true, heavy: false, item: true },
  { state: 'fixFirst', title: 'Base fix task waiting behind the slots', safe: true, heavy: false, item: true },
  { state: 'silent', title: 'Silent track with no process', safe: true, heavy: true, item: true },
  { state: 'partialGates', title: 'PARTIAL only because the gates never ran', safe: true, heavy: false, item: true },
  { state: 'staleReview', title: 'Review older than the limit', safe: false, heavy: false, item: false },
  { state: 'lostWaiter', title: 'Background wait killed', safe: false, heavy: false, item: true },
  { state: 'stuckRun', title: 'Wait-mode run without output', safe: false, heavy: false, item: true },
  { state: 'pickedLong', title: 'Picked for too long', safe: false, heavy: false, item: false },
  { state: 'cancelledDep', title: 'Dependency on a cancelled task with a known replacement', safe: true, heavy: false, item: true },
  { state: 'pulseStale', title: 'The pulse has stopped', safe: false, heavy: false, item: false },
]);

const ROW = Object.freeze(Object.fromEntries(STATES.map((r) => [r.state, r])));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const minutes = (ms) => Math.max(0, Math.round(ms / 60_000));
const ageText = (ms) => {
  const m = minutes(ms);
  if (m < 120) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
};
const short = (sha) => String(sha ?? '').slice(0, 7);
/** The same commit: one full or abbreviated sha is a prefix of the other (at least 7 characters). */
const sameCommit = (a, b) => {
  const x = String(a ?? '').toLowerCase();
  const y = String(b ?? '').toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

/** The sweep's settings: the numbers with their defaults, and the switch per state (on unless false). */
function setupFrom(cfg = {}) {
  const own = isObject(cfg?.stuck) ? cfg.stuck : {};
  const num = (k) => (typeof own[k] === 'number' && Number.isFinite(own[k]) && own[k] >= 0 ? own[k] : DEFAULTS[k]);
  const out = { on: {} };
  for (const k of Object.keys(DEFAULTS)) out[k] = num(k);
  for (const r of STATES) out.on[r.state] = own[r.state] !== false;
  return out;
}

// ---- Detectors ---------------------------------------------------------------------------------------------

/**
 * Is the PARTIAL report short only of gates that never ran (incident BASE-6aa3377, 07.12: the gate queue was full)?
 * The RESULT line says gates=- (or NONE/NOTRUN/SKIPPED), or the report says the gates never ran, and nothing else
 * marks it red.
 */
function partialOnlyGates(text) {
  const t = String(text ?? '');
  const m = /^RESULT\s.*$/m.exec(t);
  if (!m || !/\bstatus=PARTIAL\b/.test(m[0])) return false;
  if (/\bgates=RED\b/i.test(m[0])) return false;
  if (/\bgates=(-|NONE|NOTRUN|SKIPPED)(\s|$)/i.test(m[0])) return true;
  return /\bgates? (never ran|never run|did not run|could not run)\b|\bgate queue (was )?full\b/i.test(t);
}

/** Signs in a report that more than the gates is missing (JAM-9b): each one keeps the delivery PARTIAL. */
const UNFINISHED_SIGNS = Object.freeze([
  [/^\s*WIRE\s+\S+\s*\|/m, 'open WIRE lines'],
  [/^#+\s*(remaining|not done|left to do|todo|unfinished)\b/im, 'a section with work that remains'],
  [/\b(NOT MET|UNCLEAR)\b/, 'an acceptance criterion not met'],
  [/\b(unfinished|not finished|not implemented|still to do|context cap)\b/i, 'the report says the work is unfinished'],
  // EX-S10 (JAM-9b review L2): the word list missed other phrasings; a TODO/FIXME marker, failing tests and a part
  // skipped or left for later also keep it PARTIAL (fail closed: a false hit only means no upgrade).
  [/(^|\s|[-*:(])(TODO|FIXME|XXX)\b/m, 'a TODO marker in the report'],
  [/\b(tests?|specs?|checks?)\s+(are\s+|is\s+|still\s+)?(failing|fail|red|broken)\b|\bfailing\s+tests?\b/i, 'the report names failing tests'],
  [/\b(skipped|left out|left for later|left as (a )?follow-?up|not yet done|not done yet|incomplete|partially done|half done)\b/i, 'the report says part of the work was left'],
]);

/**
 * JAM-9b, step 1 (before receive runs anything): may this PARTIAL delivery have its gates run by receive, so that a
 * green run counts it as DONE? Only when the sole gap is gates that never ran (partialOnlyGates): no owner question
 * (asked, or ownerQuestions=<n> above 0), no handover, at least one commit, no refused tool or failed run in a launched
 * client's output (result.client_output), and no sign of unfinished work in the report or the reply (UNFINISHED_SIGNS).
 * Pure.
 * @param {{ result?: object, reportText?: string, reply?: string, asked?: unknown, handover?: boolean, commits?: number }} o
 * @returns {{ ok: boolean, why: string }}
 */
function partialGatesCandidate({ result = null, reportText = '', reply = '', asked = null, handover = false, commits = null } = {}) {
  const no = (why) => ({ ok: false, why });
  if (result?.status !== 'PARTIAL') return no('not a PARTIAL delivery');
  // CLIENT-AUDIT-FIX-1: a tool the launched client was refused, or its failed run, is a gap no green gate closes.
  if (require('./logic/attempt.js').outputPartial(result.client_output)) return no("the client's own output shows a refused tool or a failed run");
  const text = [reportText, reply].filter((t) => typeof t === 'string' && t).join('\n');
  if (!partialOnlyGates(reportText) && !partialOnlyGates(reply)) return no('the report does not say the gates are the only gap');
  if (asked) return no('unanswered owner questions');
  const m = /^RESULT\s.*$/m.exec(text);
  const q = m ? /\bownerQuestions=(\d+)/.exec(m[0]) : null;
  if (q && Number(q[1]) > 0) return no('unanswered owner questions');
  if (handover) return no('a handover (unfinished work)');
  if (commits != null && Number(commits) < 1) return no('no commits');
  for (const [re, why] of UNFINISHED_SIGNS) if (re.test(text)) return no(why);
  return { ok: true, why: 'the only gap is gates that never ran' };
}

/**
 * JAM-9b, step 2 (after receive's own quick gate on the delivered tip): does the PARTIAL count as DONE? Only for a
 * candidate (partialGatesCandidate) whose gate check is green from ravenseat's own run (fresh or its stored evidence for
 * the same tip), never from the track's word (source "track") and never off, deferred or timed out. Pure.
 * @param {object} o  the partialGatesCandidate fields, and `gate` (receiveGates' { status, record })
 * @returns {{ upgrade: boolean, why: string }}
 */
function partialUpgrade({ gate = null, tip = null, ...o } = {}) {
  const c = partialGatesCandidate(o);
  if (!c.ok) return { upgrade: false, why: c.why };
  if (gate?.status !== 'green' || gate?.record?.ok !== true) return { upgrade: false, why: `receive's gates are not green (${gate?.status ?? 'not run'})` };
  if (gate.record.source === 'track') return { upgrade: false, why: "the gates are only the track's word" };
  // The green run must be for the delivered tip: a green gate on another commit says nothing. EX-S10 (JAM-9b review):
  // the tip is required, so a caller that does not know it (or passes stale stored evidence) never upgrades.
  if (!tip) return { upgrade: false, why: 'the delivered tip is not known, so the green gate cannot be tied to it' };
  if (!gate.record.tip || !sameCommit(gate.record.tip, tip))
    return { upgrade: false, why: `the green gate is not for the delivered tip ${short(tip)} (it ran on ${short(gate.record.tip) || 'an unknown commit'})` };
  return { upgrade: true, why: "the only gap was gates that never ran, and receive's own gates are green" };
}

/**
 * JAM-9b, the one call receive makes (cli/merge/receiveChecks.mjs receiveEvidence, with receive's intake fields): `run`
 * says whether receive runs its quick gate on this PARTIAL (a candidate), and `after(gate)` gives the verdict on the gate
 * check, with the result receive goes on with: DONE (upgraded_from PARTIAL) on an upgrade, else the result unchanged.
 * Pure.
 * `tip` (the delivered branch tip, when known): the green gate must be for that commit.
 * @param {{ result?: object, reportText?: string|null, trackReply?: string|null, asked?: unknown, trackFound?: object, gi?: object, tip?: string|null }} intake
 * @returns {{ run: boolean, why: string, after: (gate: object) => { upgrade: boolean, why: string, result: object } }}
 */
function partialGatesReceive({ result = null, reportText = '', trackReply = '', asked = null, trackFound = null, gi = null, tip = null } = {}) {
  const facts = {
    result,
    reportText: reportText ?? '',
    reply: trackReply ?? '',
    asked,
    handover: !!trackFound?.handover,
    commits: gi?.commits ?? null,
  };
  const c = partialGatesCandidate(facts);
  return {
    run: c.ok,
    why: c.why,
    after(gate) {
      const u = partialUpgrade({ ...facts, gate, tip });
      if (!u.upgrade) return { ...u, result };
      return { ...u, result: { ...result, status: 'DONE', upgraded_from: 'PARTIAL', upgrade_why: u.why } };
    },
  };
}

/** The place in the gate queue of a track that waits there with a live ticket, or holds a slot (1e), else null. */
function waitingForGate(id, gate = {}) {
  // AUD-B5-1: the evidence lock (gate.lock, lib/pulseRuns.js gateSnapshot) is part of the gate too.
  const g = gate ?? {};
  const holders = [...(g.holders ?? []), ...(g.lock?.holders ?? [])];
  const waiters = [...(g.waiters ?? []), ...(g.lock?.waiters ?? [])];
  const holder = holders.find((h) => h?.track === id);
  if (holder) return { holds: true, slot: holder.slot ?? null };
  const w = waiters.find((x) => x?.track === id);
  return w ? { holds: false, position: w.position ?? null } : null;
}

/** The text for a track the gate queue keeps busy, instead of SILENT. */
function gateWaitText(id, g) {
  return g.holds
    ? `WAITING ${id}: running its gate in slot ${g.slot ?? '?'}; not silent`
    : `WAITING ${id}: waiting for a gate slot (place ${g.position ?? '?'}); not silent`;
}

/** The replacements for a cancelled dependency (lib/queueDiagnose.js replacers, the same rule diagnose uses). */
function replacementsFor(dep, tasks, ownId, perId = new Map(tasks.map((o) => [o.id, o]))) {
  try {
    const D = require('./queueDiagnose.js');
    return D.replacers(dep, perId, tasks).filter((x) => x !== ownId);
  } catch {
    return [];
  }
}

/** depends_on with `from` swapped for `to`, without duplicates. */
function swapDependency(list, from, to) {
  const out = [];
  for (const d of list ?? []) {
    const fresh = d === from ? to : d;
    if (fresh != null && !out.includes(fresh)) out.push(fresh);
  }
  return out;
}

const hasLabel = (o, l) => Array.isArray(o?.labels) && o.labels.includes(l);
const unblocks = (o) => o?.added_by === 'base gate' || o?.added_by === 'ci watch' || hasLabel(o, 'unblock');

/**
 * Every stuck state in the facts, as findings: { state, task, key, text, next, action }. `action` is what the sweep may
 * do by itself ({ kind: 'run'|'spawn'|'sync'|'edit', command?, args?, edit? }) or null (a line only).
 * @param {object} facts  what the caller gathered (see the fields read below; each is optional)
 * @param {{ cli?: string, setup?: object }} [o]
 */
function detect(facts = {}, { cli = 'ravenseat', setup = setupFrom({}) } = {}) {
  const now = Number(facts.now ?? Date.now());
  const tasks = Array.isArray(facts.tasks) ? facts.tasks : [];
  const scratch = facts.scratch ?? null;
  const withScratch = scratch ? ['--scratchpad', scratch] : [];
  const out = [];
  // GL-2: a task with a live receive run (lib/pulseRuns.js runFacts) gets no second one: that run is the receive.
  const receiving = new Map(); // task id -> its live receive run id (null: a claim with no run)
  for (const r of facts.runs ?? []) {
    if (!r?.running || r.command !== 'receive') continue;
    if (r.track) receiving.set(r.track, r.id ?? null);
    for (const a of Array.isArray(r.args) ? r.args : []) receiving.set(a, r.id ?? null);
  }
  // JAM-9d (FR-62): a live receive claim (receiveClaimIds) is a receive too, also one waiting for the receive lane.
  for (const id of Array.isArray(facts.receiveClaims) ? facts.receiveClaims : []) if (!receiving.has(String(id))) receiving.set(String(id), null);
  // FIXUSER-4 (FR-97): a task with a live merge run is being taken in by that run; the sweep starts no receive beside it
  // (a quiet merge run gets its own stuckRun line).
  const merging = new Set();
  for (const r of facts.runs ?? []) {
    if (!r?.running || r.command !== 'merge') continue;
    if (r.track) merging.add(r.track);
    for (const a of Array.isArray(r.args) ? r.args : []) merging.add(String(a));
  }

  // delivered
  for (const d of facts.deliveries ?? []) {
    const age = now - Number(d.mtimeMs ?? now);
    if (age < setup.receiveAfterMin * 60_000) continue;
    if (merging.has(d.id)) continue;
    // A picked task handed in with `ravenseat deliver` (cli/tracks.mjs findDeliveries); 'handed in' = with no new report.
    const picker = tasks.find((o) => o?.id === d.id)?.picked_by ?? null;
    const what = d.status === 'handed in' ? 'handed in,' : `track-result.md ${d.status ?? '?'}`;
    if (receiving.has(d.id)) {
      // GUARD-FOLD-B2 (from the rescue offer, B-2): a receive runs, yet the delivery is still not received after twice
      // the limit. A line only (never a second receive); a quiet receive run says it in its stuckRun line instead.
      if (age < 2 * setup.receiveAfterMin * 60_000) continue;
      const run = receiving.get(d.id);
      out.push({
        state: 'delivered',
        task: d.id,
        key: `deliveredSlow:${d.id}:${d.mtimeMs}`,
        slow: true,
        text: `${what} not received for ${ageText(age)}, though a receive runs for it`,
        next: run ? `${cli} receive --wait ${run}` : `${cli} explain ${d.id} (its receive waits for the receive lane)`,
        action: null,
      });
      continue;
    }
    // A hand-in with nothing committed: the work can be anywhere (another branch, not committed), so only the one who
    // picked it knows. Never "already on main" or "set done" below, which would close a task whose work is not in.
    if (d.ahead === 0 && (picker || d.status === 'handed in')) {
      out.push({
        state: 'delivered',
        task: d.id,
        key: `delivered:${d.id}:${d.mtimeMs}`,
        text: `handed in${picker ? ` by ${picker}` : ''} and not received for ${ageText(age)}, but its branch has no commits over the base`,
        next: `ask ${picker ?? 'the one who picked it'} where the work is; when it is on the branch: ${cli} receive ${d.id}`,
        action: null,
      });
      continue;
    }
    // JAM-9d: a branch with no commits over the base has nothing to receive: the work is already on main. A line
    // with the question, never a receive run (14 such runs on 11.12 ended in exit 1 or never ended).
    if (d.ahead === 0) {
      out.push({
        state: 'delivered',
        task: d.id,
        key: `delivered:${d.id}:${d.mtimeMs}`,
        text: `track-result.md ${d.status ?? '?'} not received for ${ageText(age)}, but the branch has no commits over the base: the work is already on main`,
        next: `set done? ${cli} set ${d.id} done`,
      });
      continue;
    }
    // JAM-9b: only a real candidate (no WIRE lines, owner questions or unfinished work) gets this row; any other
    // PARTIAL is a plain delivered row below (receive records it as PARTIAL, as before).
    if (d.status === 'PARTIAL' && partialGatesCandidate({ result: { status: 'PARTIAL' }, reportText: facts.reports?.[d.id] ?? '' }).ok) {
      out.push({
        state: 'partialGates',
        task: d.id,
        key: `partialGates:${d.id}:${d.mtimeMs}`,
        text: `PARTIAL only because the gates never ran (written ${ageText(age)} ago)`,
        next: `${cli} receive ${d.id}${scratch ? ` --scratchpad ${scratch}` : ''} (receive runs the quick gate on the delivered tip; green counts it DONE)`,
        action: { kind: 'run', command: 'receive', args: [d.id, ...withScratch] },
      });
      continue;
    }
    out.push({
      state: 'delivered',
      task: d.id,
      key: `delivered:${d.id}:${d.mtimeMs}`,
      text: `${what} not received for ${ageText(age)}`,
      next: `${cli} receive ${d.id}${scratch ? ` --scratchpad ${scratch}` : ''}`,
      action: { kind: 'run', command: 'receive', args: [d.id, ...withScratch] },
    });
  }

  // base: unverified, red from the CI watch, red with a fix task that does not jump the slots
  const base = isObject(facts.base) ? facts.base : null;
  const why = base?.status === 'unverified' && base.timed_out !== false ? require('./baseHealth.js').unverifiedWhy(base) : null;
  if (why?.kind === 'reused') {
    // BASE-REUSE-1: the reason only, no wake and no gate run: the track's own gate was green, and a push has its own gate.
    out.push({
      state: 'unverified',
      task: null,
      key: `unverified:${base.tip}`,
      text: `base unverified at ${short(base.tip)}: ${why.text}`,
      next: 'nothing now; the gate before a push or CI decides',
      item: false,
    });
  } else if (why) {
    out.push({
      state: 'unverified',
      task: null,
      key: `unverified:${base.tip}`,
      text: `base unverified at ${short(base.tip)}: ${why.text}`,
      next: `${cli} gates --full --evidence --timeout-sec 0 (in the main checkout; the gate queue still applies)`,
      action: { kind: 'run', command: 'gates', args: ['--full', '--evidence', '--timeout-sec', '0'] },
    });
  }
  if (base?.status === 'red' && String(base.note ?? '').startsWith('ci watch:') && facts.ciWatchOn) {
    out.push({
      state: 'ciGreen',
      task: base.fix_task ?? null,
      key: `ciGreen:${base.tip}`,
      text: `base red at ${short(base.tip)} from the CI watch`,
      next: `${cli} push-check --watch-ci ${base.tip} (a green rerun clears the red)`,
      action: { kind: 'spawn', args: ['push-check', '--watch-ci', String(base.tip)] },
    });
  } else if (facts.ciRed?.sha && facts.ciWatchOn) {
    // A CI red only in ci-health.json (push.ciRedBlocksMerge off): the same recheck (audit 11.12).
    const sha = String(facts.ciRed.sha);
    out.push({
      state: 'ciGreen',
      task: typeof facts.ciRed.fix_task === 'string' ? facts.ciRed.fix_task : null,
      key: `ciGreen:${sha}`,
      text: `CI red at ${short(sha)} (the CI file)`,
      next: `${cli} push-check --watch-ci ${sha} (a green rerun clears the red)`,
      action: { kind: 'spawn', args: ['push-check', '--watch-ci', sha] },
    });
  }
  if (base?.status === 'red' && base.fix_task) {
    const fix = tasks.find((o) => o.id === base.fix_task);
    if (fix && fix.status === 'waiting' && !unblocks(fix)) {
      out.push({
        state: 'fixFirst',
        task: fix.id,
        key: `fixFirst:${fix.id}:${base.tip}`,
        text: `base red at ${short(base.tip)}; its fix task waits behind the run slots`,
        next: `${cli} edit ${fix.id} --json '{"labels":[...,"unblock"]}', then ${cli} fill --ids ${fix.id}`,
        action: {
          kind: 'edit',
          edit: (q) => {
            const t = (q.tasks ?? []).find((x) => x.id === fix.id);
            if (!t || t.status !== 'waiting' || unblocks(t)) return null;
            t.labels = [...(Array.isArray(t.labels) ? t.labels : []), 'unblock'];
            t.remarks = [...(t.remarks ?? []), `${new Date(now).toISOString()} stuck sweep: label unblock, the base is red and this task fixes it`];
            return `labelled unblock, so it takes the next slot`;
          },
        },
      });
    }
  }

  // gone: a running attempt whose session is over (lib/logic/attempt.js goneAgent) and not waiting in the gate queue.
  // Takes precedence over silent (same order as hungItems) so a dead session gets a clear GONE recovery under silent.
  const goneIds = new Set();
  for (const g of facts.gone ?? []) {
    if (waitingForGate(g.id, facts.gate)) continue;
    goneIds.add(g.id);
    if (g.sync) continue; // MACH-COUNT-1: its agent may still run on another machine; the GONE line names machines sync
    const o = tasks.find((x) => x.id === g.id);
    // Delivered, being received or merged, picked by a person, or not in the queue: no resume (its GONE line stays).
    if (!o || o.picked_by || receiving.has(g.id) || merging.has(g.id) || (facts.deliveries ?? []).some((d) => d.id === g.id)) continue;
    const taskScratch = scratch || (typeof o.scratchpad === 'string' && o.scratchpad ? o.scratchpad : null);
    const taskWithScratch = taskScratch ? ['--scratchpad', taskScratch] : [];
    const round = require('./logic/attempt.js').current(o)?.round ?? o.resumed?.length ?? '';
    out.push({
      state: 'silent',
      task: g.id,
      // Share the silent:<id>:<started>:<round> key so a failed resume on silent does not retry again on gone (same round).
      key: `silent:${g.id}:${o.started ?? ''}:${round}`,
      text: `session ended while attempt was running (quiet ${ageText(Number(g.quietMs ?? 0))}) and no gate run of its own`,
      next: `${cli} explain ${g.id}, then ${cli} resume ${g.id} --reason context${taskScratch ? ` --scratchpad ${taskScratch}` : ''}`,
      action: taskScratch ? { kind: 'sync', args: ['resume', g.id, '--reason', 'context', ...taskWithScratch] } : null,
      why: taskScratch ? null : 'resume needs --scratchpad',
    });
  }

  // silent (a track in the gate queue is not silent: the caller filters it with waitingForGate first)
  for (const s of facts.silent ?? []) {
    if (goneIds.has(s.id) || waitingForGate(s.id, facts.gate)) continue;
    const o = tasks.find((x) => x.id === s.id);
    const taskScratch = scratch || (typeof o?.scratchpad === 'string' && o.scratchpad ? o.scratchpad : null);
    const taskWithScratch = taskScratch ? ['--scratchpad', taskScratch] : [];
    out.push({
      state: 'silent',
      task: s.id,
      // The round is in attempts (lib/logic/attempt.js) or resumed; o.round / o.rounds were never written (audit 11.12).
      key: `silent:${s.id}:${o?.started ?? ''}:${o ? (require('./logic/attempt.js').current(o)?.round ?? o.resumed?.length ?? '') : ''}`,
      // The silence snapshot (lib/silentSnapshot.js) stays named: this line replaces the SILENT line that carried it.
      text: `no sign of life for ${ageText(Number(s.silent_ms ?? 0))} and no gate run of its own${s.snapshot ? ` (Evidence: ${s.snapshot})` : ''}`,
      next: `${cli} explain ${s.id}, then ${cli} resume ${s.id} --reason context${taskScratch ? ` --scratchpad ${taskScratch}` : ''}`,
      // resume writes the round's prompt in the scratchpad: without one it is only the line
      action: taskScratch ? { kind: 'sync', args: ['resume', s.id, '--reason', 'context', ...taskWithScratch] } : null,
      why: taskScratch ? null : 'resume needs --scratchpad',
    });
  }

  // HF-FLOW-B: running with no agent on its FIRST start (facts.noAgent, noAgentFacts): the task held a run slot and
  // nothing worked on it. Back to waiting once, under the silent switch (a silent track with no process at all). Never
  // a task with commits, a report, a later round, a dirty worktree or a fact that could not be read.
  for (const x of facts.noAgent ?? []) {
    const o = tasks.find((t) => t.id === x?.id);
    if (!o || o.status !== 'running' || o.picked_by || o.cloud) continue;
    if (x.prepared || (o.resumed ?? []).length || (o.attempts ?? []).length > 1) continue;
    if (x.commits !== 0 || x.report || (x.worktree && x.dirty !== 0)) continue;
    if (!(Number(x.age_ms) >= setup.runQuietMin * 60_000)) continue;
    out.push({
      state: 'silent',
      task: o.id,
      key: `noAgent:${o.id}:${o.started ?? ''}`,
      text: `running for ${ageText(Number(x.age_ms))} on its first start, but no agent took it (no commits, no report, ${x.worktree ? 'an empty worktree' : 'no worktree'}); it holds a run slot`,
      next: `${cli} set ${o.id} waiting, then ${cli} fill --ids ${o.id}`,
      action: { kind: 'sync', args: ['set', o.id, 'waiting', '--expect-status', 'running', '--remark', 'stuck sweep: no agent took its first start'] },
    });
  }

  // review older than the limit
  for (const o of tasks) {
    if (o.status !== 'review') continue;
    const at = Date.parse(o.review_at ?? o.delivered ?? '');
    if (!Number.isFinite(at) || now - at < setup.reviewDays * 86_400_000) continue;
    out.push({
      state: 'staleReview',
      task: o.id,
      key: `staleReview:${o.id}`,
      text: `in review for ${ageText(now - at)} (limit ${setup.reviewDays} days)`,
      next: `${cli} explain ${o.id}; in the morning: ${cli} decide`,
      action: null,
    });
  }

  // picked for too long (LH-10); a cloud track has its own checks
  for (const o of tasks) {
    if (o.status !== 'picked' || o.cloud) continue;
    const at = Date.parse(o.picked_at ?? o.started ?? '');
    if (!Number.isFinite(at) || now - at < setup.pickedHours * 3_600_000) continue;
    out.push({
      state: 'pickedLong',
      task: o.id,
      key: `pickedLong:${o.id}`,
      text: `picked by ${o.picked_by ?? '?'} for ${ageText(now - at)}; its owned files block other tasks`,
      next: `ask ${o.picked_by ?? 'the session'}, then ${cli} set ${o.id} waiting`,
      action: null,
    });
  }

  // a dependency on a cancelled task with ONE known replacement (LH-11); one id map for the whole pass (PERF 11.12)
  const byId = new Map(tasks.map((x) => [x.id, x]));
  for (const o of tasks) {
    if (!['waiting', 'proposed'].includes(o.status)) continue;
    for (const dep of o.depends_on ?? []) {
      const d = byId.get(dep);
      if (!d || d.status !== 'cancelled') continue;
      const cand = replacementsFor(dep, tasks, o.id, byId);
      if (cand.length !== 1) continue;
      const to = cand[0];
      out.push({
        state: 'cancelledDep',
        task: o.id,
        key: `cancelledDep:${o.id}:${dep}`,
        text: `depends on ${dep}, cancelled and merged into ${to}`,
        next: `${cli} edit ${o.id} --json '${JSON.stringify({ depends_on: swapDependency(o.depends_on, dep, to) })}'`,
        action: {
          kind: 'edit',
          edit: (q) => {
            const t = (q.tasks ?? []).find((x) => x.id === o.id);
            if (!t || !(t.depends_on ?? []).includes(dep)) return null;
            t.depends_on = swapDependency(t.depends_on, dep, to);
            t.remarks = [...(t.remarks ?? []), `${new Date(now).toISOString()} stuck sweep: dependency ${dep} (cancelled, merged into ${to}) moved to ${to}`];
            return `dependency ${dep} moved to ${to}`;
          },
        },
      });
    }
  }

  // the background waiter died (its heartbeat stopped, the pid is gone)
  const w = isObject(facts.waiter) ? facts.waiter : null;
  if (w && w.alive === false) {
    const beat = Date.parse(w.beatAt ?? w.startedAt ?? '');
    out.push({
      state: 'lostWaiter',
      task: null,
      key: `lostWaiter:${w.pid}:${w.startedAt ?? ''}`,
      text: `the background wait (pid ${w.pid ?? '?'}) stopped without ending${Number.isFinite(beat) ? `, last beat ${ageText(now - beat)} ago` : ''}; nobody is listening for the owner`,
      next: `${cli} wait (in the background) again`,
      action: null,
    });
  }

  // running wait-mode runs with no output (STUCK-RUN)
  for (const r of facts.runs ?? []) {
    if (!r.running) continue;
    const quiet = Number(r.quietMs ?? 0);
    if (quiet < setup.runQuietMin * 60_000) continue;
    // EVLOCK-FAIR-1: a run (a merge's gate) that waits for the project's evidence lock says so, with the lock's holder.
    const lockWait = require('./gateQueueView.js').lockWaitText(facts.gate?.lock, r.track ?? null);
    out.push({
      state: 'stuckRun',
      task: r.track ?? null,
      key: `stuckRun:${r.id}`,
      run: r.id,
      text: `${r.what ?? r.command ?? 'a run'} (run ${r.id}) running for ${ageText(Number(r.ageMs ?? quiet))}, no output for ${ageText(quiet)}${lockWait ? `; ${lockWait}` : ''}`,
      next: `${cli} ${r.command ?? 'gates'} --wait ${r.id}; if it stays quiet, the GATE QUEUE line of ${cli} pulse-check --include-owner says who holds the slot`,
      action: null,
    });
  }

  // GUARD-FOLD-B2 (from the rescue offer, B-2): a gate slot holder alive with no progress (gateQueue.stuckReason, set
  // by the snapshot). A stuckRun line, unless a quiet run of the same track already says it. Nothing is stopped.
  const quietTracks = new Set(out.filter((f) => f.state === 'stuckRun' && f.task).map((f) => f.task));
  for (const h of facts.gate?.holders ?? []) {
    if (!h?.stuck || (h.track && quietTracks.has(h.track))) continue;
    const who = h.track ?? h.kind ?? 'a run';
    out.push({
      state: 'stuckRun',
      task: h.track ?? null,
      key: `stuckRun:gate:${h.slot ?? '?'}:${h.pid ?? '?'}`,
      text: `gate slot ${h.slot ?? '?'} held by ${who} (pid ${h.pid ?? '?'}) with no progress: ${String(h.stuck).replace(/^STUCK:\s*/, '')}`,
      next: `the GATE QUEUE line of ${cli} pulse-check --include-owner; free the slot the way the gate queue docs say (nothing is stopped by itself)`,
      action: null,
    });
    if (h.track) quietTracks.add(h.track);
  }

  // One line per stall: a slow delivery whose receive (or gate slot) has its own stuckRun line is left out.
  return out.filter((f) => !(f.slow && quietTracks.has(f.task)));
}

/**
 * The watchdog on the pulse (lib/stuckPiggyback.js asks it; detect does not): { text } when the last full sweep is older than 2 x stuck.pulseEveryMin, else null.
 * A heartbeat that was never written is no stale pulse (no loop was ever set up).
 */
function heartbeatStale(at, { now = Date.now(), setup = setupFrom({}) } = {}) {
  const t = Date.parse(at ?? '');
  if (!Number.isFinite(t)) return null;
  const age = now - t;
  if (age <= 2 * setup.pulseEveryMin * 60_000) return null;
  return { text: `the pulse has not run for ${ageText(age)}` };
}

/**
 * HF-FLOW-B: the facts of the noAgent row in detect, for the NO AGENT list (cli/tracks.mjs findWithoutAgent): per
 * track the commits its branch has over the base, the worktree that holds the branch (or null) and that worktree's
 * `git status` line count (null when it could not be read). `git(args)` gives stdout or null (context.mjs gitRead).
 * A prepared round is left out (it is a later round, never a first start). Never throws.
 * @returns {{ id: string, age_ms: number, commits: number|null, worktree: string|null, dirty: number|null }[]}
 */
function noAgentFacts(list, { base = 'main', git, ahead = null } = {}) {
  const out = [];
  if (typeof git !== 'function') return out;
  let porcelain = null;
  for (const x of list ?? []) {
    if (!x?.id || !x.branch || x.prepared) continue;
    try {
      // WINHIDE-2: `ahead(branch)` (cli/pulse/collect.mjs roundAhead) answers from the pulse round's one for-each-ref:
      // a count, null (unknown), or undefined when no snapshot is open (then git is asked per branch, as before).
      const known = typeof ahead === 'function' ? ahead(x.branch) : undefined;
      let commits;
      if (known !== undefined) commits = known;
      else {
        const n = git(['rev-list', '--count', `refs/heads/${base}..refs/heads/${x.branch}`]);
        commits = n == null || String(n).trim() === '' ? null : Number(String(n).trim());
        // AUD-B5-1: prepare-track makes the branch, so a first start no agent took often has none: rev-list fails on
        // the missing ref. The base resolves and the branch does not: the branch has no commits (not "unknown").
        if (commits == null && missingBranch(git, base, x.branch)) commits = 0;
      }
      porcelain ??= git(['worktree', 'list', '--porcelain']) ?? '';
      const block = String(porcelain).split(/\r?\n\r?\n/).find((b) => b.split(/\r?\n/).includes(`branch refs/heads/${x.branch}`));
      const worktree = block ? block.split(/\r?\n/)[0].replace(/^worktree /, '') || null : null;
      let dirty = null;
      if (worktree) {
        const st = git(['-C', worktree, 'status', '--porcelain']);
        dirty = st == null ? null : String(st).split(/\r?\n/).filter((l) => l.trim()).length;
      }
      out.push({ id: x.id, age_ms: x.age_ms, commits: Number.isFinite(commits) ? commits : null, worktree, dirty });
    } catch {
      // error-ignored: a track whose facts cannot be read gets no row (the sweep never acts on a guess)
    }
  }
  return out;
}

/** True when `base` resolves to a commit and `branch` has no local ref (git rev-parse -q --verify). */
function missingBranch(git, base, branch) {
  const has = (ref) => {
    const out = git(['rev-parse', '-q', '--verify', `refs/heads/${ref}`]);
    return out != null && String(out).trim() !== '';
  };
  return has(base) && !has(branch);
}

// ---- Plan and act ------------------------------------------------------------------------------------------

/**
 * GL-2b: the receive runs still running in `runs` (lib/pulseRuns.js runFacts), for act's liveReceives. JAM-9d (FR-62):
 * plus the live receive claims (receiveClaimIds) no running run names, so a foreground receive counts once.
 */
function liveReceiveCount(runs, claims = []) {
  const live = (Array.isArray(runs) ? runs : []).filter((r) => r?.running && r.command === 'receive');
  const named = new Set();
  for (const r of live) for (const a of [r.track, ...(Array.isArray(r.args) ? r.args : [])]) if (a) named.add(String(a));
  return live.length + (Array.isArray(claims) ? claims : []).filter((id) => !named.has(String(id))).length;
}

/**
 * JAM-9d (FR-62): the ids of the live receive claims in <folder>/receive-claims (cli/merge/receiveChecks.mjs
 * claimReceive: one `<project>--<id>.json` with pid and start time per receive, from the claim until it ends). A receive
 * in another session's foreground, waiting for the receive lane or running its gate, has no wait-mode run, only this
 * claim: it counts as received, so the sweep starts no second one. A claim whose process is gone, or that cannot be
 * read, does not count. `alive` is lib/pidIdentity.js holderAlive (tests pass their own). `onError(e)` hears a claim or
 * folder that cannot be read. Never throws.
 */
function receiveClaimIds(folder, { alive = null, onError = null } = {}) {
  try {
    const dir = path.join(folder, 'receive-claims');
    if (!fs.existsSync(dir)) return [];
    const isAlive = alive ?? ((h) => require('./pidIdentity.js').holderAlive({ pid: h.pid, started: h.started ?? null }));
    const ids = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const held = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (held?.id != null && Number.isInteger(held.pid) && isAlive(held)) ids.push(String(held.id));
      } catch (e) {
        onError?.(e); // error-ignored: a claim being written or removed right now is not a live receive
      }
    }
    return ids;
  } catch (e) {
    onError?.(e);
    return []; // error-ignored: no claims folder that can be read, so no claim holds an id
  }
}

/**
 * Decides per finding: 'off' (the switch is off: only the line), 'line' (no safe action), 'again' (acted once on this
 * instance already: ask), 'queued' (heavy in a piggyback run while the pulse is alive), or 'act'.
 */
function plan(findings, { setup = setupFrom({}), memory = {}, mode = 'pulse', pulseStale = false } = {}) {
  const done = isObject(memory.done) ? memory.done : {};
  // A row with no action whose switch is off is not shown at all (the switch is its only control).
  return findings.filter((f) => f.action || setup.on[f.state] !== false).map((f) => {
    const row = ROW[f.state] ?? {};
    let step = 'act';
    if (!f.action) step = 'line';
    else if (!setup.on[f.state]) step = 'off';
    else if (done[f.key]) step = 'again';
    else if (mode === 'piggyback' && row.heavy && !pulseStale) step = 'queued';
    return { ...f, step };
  });
}

/**
 * Runs the planned actions through `deps` and returns the lines and what was done.
 *   deps.startRun(command, args) -> { id }     a wait-mode run (lib/waitMode.js): the pulse's RUN line collects it
 *   deps.spawn(args)                           a detached ravenseat command
 *   deps.runSync(args) -> { code, out }        a short ravenseat command, its output shown
 *   deps.editQueue(fn) -> value                the queue under its lock
 *   deps.log(row)                              one time-log row
 * An action that throws, or a sync command that exits non-zero, is one STUCK item, never a stop and never in
 * `acted` (only the actions that succeeded are). Each acted key is recorded in memory.done (the once-rule), except when
 * the error has `notStarted: true` (nothing was tried, so the next sweep names the same command again) or the usage limit
 * pause refused the resume (held without a line until the reset).
 * @returns {{ items: string[], lines: string[], acted: object[], memory: object }}
 */
function act(planned, { deps = {}, memory = {}, now = Date.now(), cli = 'ravenseat', liveReceives = 0 } = {}) {
  const mem = { ...memory, done: { ...(isObject(memory.done) ? memory.done : {}) } };
  const items = [];
  const lines = [];
  const acted = [];
  const at = new Date(now).toISOString();
  const label = (f) => `${f.state}${f.task ? ` ${f.task}` : ''}`;
  // GL-2b: receives already running (liveReceiveCount) count against the cap, so a sweep never starts a second one.
  let receives = Math.max(0, Number(liveReceives) || 0);
  let paused = false; // a resume was refused by the usage limit pause
  for (const f of planned) {
    const row = ROW[f.state] ?? {};
    const push = (text, item) => (item ? items : lines).push(text);
    if (f.step === 'line') {
      push(`STUCK ${label(f)}: ${f.text}${f.why ? ` (${f.why})` : ''}. Next: ${f.next}`, f.item ?? row.item);
      continue;
    }
    if (f.step === 'off') {
      push(`STUCK ${label(f)}: ${f.text}. Not fixed by itself (stuck.${f.state} is off). Next: ${f.next}`, true);
      continue;
    }
    if (f.step === 'again') {
      push(`STUCK ${label(f)}: ${f.text}. The sweep acted once already (${mem.done[f.key]}); now it is yours. Next: ${f.next}`, true);
      continue;
    }
    if (f.step === 'queued') {
      lines.push(`STUCK ${label(f)}: ${f.text}. Left for the pulse (a heavy fix).`);
      continue;
    }
    // GL-2: at most MAX_RECEIVES_PER_SWEEP receives per sweep; the rest wait for the next sweep (not marked done).
    if (f.action?.kind === 'run' && f.action.command === 'receive' && receives >= MAX_RECEIVES_PER_SWEEP) {
      lines.push(`STUCK ${label(f)}: ${f.text}. Left for the next sweep (${MAX_RECEIVES_PER_SWEEP} receive per sweep).`);
      continue;
    }
    let what = null;
    let item = false;
    try {
      const a = f.action;
      if (a.kind === 'run' && a.command === 'receive') receives++;
      if (a.kind === 'run') {
        const r = deps.startRun(a.command, a.args);
        what = `started ${cli} ${a.command} ${a.args.join(' ')} as run ${r?.id ?? '?'}`;
      } else if (a.kind === 'spawn') {
        deps.spawn(a.args);
        what = `started ${cli} ${a.args.join(' ')} in the background`;
      } else if (a.kind === 'sync') {
        if (paused && a.args[0] === 'resume') continue;
        const r = deps.runSync(a.args) ?? {};
        // The usage limit pause refused the resume before it did anything: not marked done and no line (the pulse has the
        // pause's own), so the first sweep after the reset does it. The other resumes of this sweep would get the same answer.
        if (r.code === require('./usageLimit.js').EXIT_CODE) {
          paused = true;
          continue;
        }
        const outLines = String(r.out ?? '').trim().split(/\r?\n/).filter(Boolean);
        const tailLines = outLines.slice(-3);
        const promptLine = outLines.find((l) => /^(?:AGENT:|RESUME\b)/.test(l.trim()));
        if (promptLine && !tailLines.includes(promptLine)) tailLines.unshift(promptLine);
        const tail = tailLines.join(' | ');
        // AUD-B5-1: a command that exits non-zero (or is killed: code null) failed; it is STUCK, never FIXED.
        if ('code' in r && r.code !== 0) {
          mem.done[f.key] = at;
          items.push(`STUCK ${label(f)}: ${f.text}. The sweep tried and failed (exit ${r.code ?? 'killed'})${tail ? `: ${tail}` : ''}. Next: ${f.next}`);
          continue;
        }
        what = `ran ${cli} ${a.args.join(' ')} (exit ${r.code ?? '?'})${tail ? `: ${tail}` : ''}`;
        item = true; // resume prints the agent line to start
      } else if (a.kind === 'edit') {
        what = deps.editQueue(a.edit) ?? null;
        if (!what) {
          lines.push(`STUCK ${label(f)}: settled before the sweep acted.`);
          continue;
        }
      }
    } catch (e) {
      // AGY-WAIT-FOREGROUND-1: a start refused before anything was tried (cli/pulse/act.mjs refuseDetached) is not recorded
      // and takes no receive slot, so each such finding names its command on every sweep until it is run.
      if (e?.notStarted === true) {
        if (f.action.kind === 'run' && f.action.command === 'receive') receives--;
        items.push(`STUCK ${label(f)}: ${f.text}. Not fixed by itself (${String(e.message).split('\n')[0]}). Next: ${f.next}`);
        continue;
      }
      mem.done[f.key] = at;
      items.push(`STUCK ${label(f)}: ${f.text}. The sweep tried and failed (${String(e?.message ?? e).split('\n')[0]}). Next: ${f.next}`);
      continue;
    }
    mem.done[f.key] = at;
    acted.push({ state: f.state, task: f.task ?? null, action: what });
    try {
      deps.log?.(stuckRow({ time: at, state: f.state, task: f.task ?? null, action: what }));
    } catch {
      // error-ignored: the time log is measurement only
    }
    push(`FIXED ${label(f)}: ${f.text}; ${what}.`, item);
  }
  return { items, lines, acted, memory: mem };
}

/** The time-log row of one automatic fix (event stuck-fixed: state, task, action). */
function stuckRow({ time, state, task = null, action = null }) {
  return { schema_v: 1, time: new Date(time ?? Date.now()).toISOString(), event: 'stuck-fixed', state, task, action };
}

/** The ISO week of a time ("2026-W49"). */
function isoWeek(ms) {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  const th = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3));
  const first = new Date(Date.UTC(th.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((th - first) / 86_400_000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${th.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Statistics: the stuck-fixed rows counted per week and state ({ "2026-W49": { delivered: 2 } }). */
function weeklyCounts(rows) {
  const out = {};
  for (const r of rows ?? []) {
    if (r?.event !== 'stuck-fixed') continue;
    const t = Date.parse(r.time ?? '');
    if (!Number.isFinite(t)) continue;
    const w = isoWeek(t);
    out[w] = out[w] ?? {};
    out[w][r.state] = (out[w][r.state] ?? 0) + 1;
  }
  return out;
}

// ---- Memory -------------------------------------------------------------------------------------------------

/** The sweep's memory ({ heartbeat, piggyback_at, done }); missing or broken: empty. */
function readMemory(folder) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(folder, MEMORY_FILE), 'utf8'));
    return isObject(m) ? m : {};
  } catch {
    return {};
  }
}

/** Writes the memory (temporary file and rename), with once-keys older than stuck.onceDays left out. Never throws. */
function writeMemory(folder, memory, { now = Date.now(), setup = setupFrom({}) } = {}) {
  try {
    const keep = {};
    for (const [k, at] of Object.entries(isObject(memory.done) ? memory.done : {}))
      if (now - Date.parse(at) < setup.onceDays * 86_400_000) keep[k] = at;
    // lib/store/fileBackend.js writeText: a unique tmp name, removed when the rename fails (GL-3).
    writeText(path.join(folder, MEMORY_FILE), JSON.stringify({ ...memory, done: keep }, null, 2) + '\n');
    return true;
  } catch {
    return false;
  }
}

/** Does the memory file exist (the heartbeat is armed)? */
function hasMemory(folder) {
  try {
    return fs.existsSync(path.join(folder, MEMORY_FILE));
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULTS,
  MAX_RECEIVES_PER_SWEEP,
  liveReceiveCount,
  receiveClaimIds,
  MEMORY_FILE,
  STATES,
  setupFrom,
  partialOnlyGates,
  partialGatesCandidate,
  partialUpgrade,
  partialGatesReceive,
  waitingForGate,
  gateWaitText,
  swapDependency,
  detect,
  noAgentFacts,
  heartbeatStale,
  plan,
  act,
  stuckRow,
  isoWeek,
  weeklyCounts,
  readMemory,
  writeMemory,
  hasMemory,
};

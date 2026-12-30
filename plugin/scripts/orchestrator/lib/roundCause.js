// =============================================================
// roundCause.js: why an extra round happened, how severe the findings were, which agent ran it and what it cost.
//
// Why (fix-round review 10.12): queue.json `resumed[]` had no cause, and reason=context was used for every continuation:
// 14 of 15 context rounds were really ownership PARTIALs (the owner added files), not a compaction or a turn limit. A
// round's cost and agent were not recorded either, so nobody could say which kind of extra round costs the most.
//
// Each new `resumed` entry (cli/run.mjs cmdResume) gets:
//   - cause: one of CAUSES. `--cause` sets it; otherwise inferCause reads what started the round: the findings'
//     severity counts (review-H, review-M), a red done command or quick gate (gate-red, or gate-infra for a time-out,
//     a killed run or an environment error), and for a continuation the old agent's report and handover (context only
//     when they say a compaction or a turn limit ended the track; ownership when they say files were missing from the
//     ownership; unclear otherwise, also for an owner answer to a question about the requirements).
//   - severity: { H, M, L } counted in the findings file, when there is one.
// The round before the new one gets `agent` and `usd` (roundCost): the agent(s) that ran it, from the time log, and what
// they spent in it. A round that never got a next one has no usd stored; causeSummary then counts it as unpriced.
//
// `reason` keeps its two values (fix|context): doneCheck, costMeasures, eventStatistics and the monitor read it. Read
// `cause` for the real reason; reason=context with a cause other than context is a continuation for another reason.
//
// Pure functions only (costBefore is passed in or taken from costMeasures.js).
// =============================================================
'use strict';

const CAUSES = ['review-H', 'review-M', 'gate-red', 'gate-infra', 'ownership', 'context', 'unclear'];

// A review item id with an optional role prefix (opsBatch review-item): `M1`, `reviewer-security:H2`, `reviewer-gap#1:M1`,
// and with the client or run before the code (lib/reviewItems.js keyOf, runKey): `reviewer-gap#1:codex-M1`.
const FINDING_ID = /^(?:([A-Za-z][\w-]*?)(?:#(\d+))?:(?:[a-z0-9]+-){0,4})?(H|M|L)(\d+)$/;

/**
 * One finding per line: `H1 …`, `- M2 …`, `**L1** …`, `reviewer-gap#1:M1 …`, `[H] …`, `HIGH: …`, `- MEDIUM …`. The id
 * form is captured whole (group 2) and read by parseFindingId, so the line and the id share one parser (cicd-RV54).
 */
const FINDING_LINE =
  /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*)?(?:\[(H|M|L)\]|((?:[A-Za-z][\w-]*?(?:#\d+)?:(?:[a-z0-9]+-){0,4})?(?:H|M|L)\d+)\b|(HIGH|MEDIUM|LOW)\b)/;

/**
 * A review item id read with its role prefix, or null when it is not one.
 * @param {unknown} s e.g. `reviewer-gap#1:M1`
 * @returns {{ id: string, role: string|null, index: number|null, severity: 'H'|'M'|'L', n: number }|null}
 */
function parseFindingId(s) {
  if (typeof s !== 'string') return null;
  const m = FINDING_ID.exec(s.trim());
  if (!m) return null;
  return {
    id: s.trim(),
    role: m[1] ?? null,
    index: m[2] != null ? Number(m[2]) : null,
    severity: /** @type {'H'|'M'|'L'} */ (m[3]),
    n: Number(m[4]),
  };
}

/**
 * The severity counts in a findings text, or null without text.
 * @param {string|null|undefined} text
 * @returns {{ H: number, M: number, L: number }|null}
 */
function severityCounts(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const n = { H: 0, M: 0, L: 0 };
  for (const line of text.split(/\r?\n/)) {
    const m = FINDING_LINE.exec(line);
    if (!m) continue;
    // The id form through parseFindingId (the role-prefixed id parser); `[H]` and the HIGH/MEDIUM/LOW words by letter.
    const s = m[2] != null ? parseFindingId(m[2])?.severity : (m[1] ?? m[3]).charAt(0).toUpperCase();
    if (s) n[s] += 1;
  }
  return n;
}

// A check that failed because of the machine, not the code: a time-out, a killed run, a tool or file that was missing.
// TIMEOUT counts only as a real time-out: a setting such as `timeout 0`, `--timeout 0` or `testTimeout: 30000` (the
// word followed by a number) is not one (ROUND-CAUSE-REST-1). `testTimeout` has no word boundary before `Timeout`.
const INFRA_TAIL = /\b(ENOENT|EBUSY|EPERM|EACCES|EMFILE|ETIMEDOUT|ECONNRESET|heap out of memory|out of memory|spawn \S+ failed|command not found|is not recognized as an internal or external command)\b|\bTIMEOUT\b(?!\s*[:=]?\s*\d)/i;

/** Is this red check an infrastructure failure? `check` is { exit, timedOut|timed_out, tail }. */
function infraFailure(check) {
  if (!check) return false;
  if (check.timedOut || check.timed_out) return true;
  if (check.exit == null || !Number.isFinite(Number(check.exit))) return true;
  return (Array.isArray(check.tail) ? check.tail : []).some((l) => INFRA_TAIL.test(String(l)));
}

// A failed test in a check's tail (BATCH-LOCK-1, FR-106): an assertion, a vitest/jest `FAIL <file>` line, or an
// `expected X to be Y` message. A check with one is red because of the code, whatever else its tail or exit says.
const TEST_FAIL_TAIL = [
  /\bAssertionError\b/,
  /^\s*FAIL\s+\S/,
  /\bexpected\b.+\bto (?:be|equal|deeply|strictly|have|contain|match|throw|include|satisfy|not)\b/i,
];

/** Does this red check's tail show a failed test? `check` is { tail }. */
function testFailure(check) {
  const tail = Array.isArray(check?.tail) ? check.tail : [];
  return tail.some((l) => TEST_FAIL_TAIL.some((re) => re.test(String(l))));
}

// A compaction or a turn limit ended the track (the protocol's handover at the context cap says so).
const CONTEXT_RE =
  /\b(auto-?compact(ed|ion)?|compact(ed|ion)|context (cap|limit|window|budget)|ran out of context|out of context|context (was )?exhaust\w*|turn limit|max(imum)?[ -]turns|about 300k)\b/i;
// The track itself says it stopped for that. This counts before a file it only mentions as not owned.
const CONTEXT_STOP_RE = /\bstop(?:s|ped)?\b[^.\n]{0,80}\b(?:context guard|auto-?compact\w*|compactions?|context (?:cap|limit|window|budget)|out of context|turn limit)\b/i;
// The track stopped because it needed files it does not own.
const OWNERSHIP_RE =
  /(--add-files|\bnot owned\b|\bdoes not own\b|\bdo not own\b|\bnot in (my|the track's|its) ownership\b|\boutside (my|the track's|its|the) ownership\b|\bowned_files\b|\bprotected path\b|\bhotspot_patch\b|\bgrant(ed)? (the )?files?\b|\badd(ed)? (the |it |them )?(as )?owned\b|\bneeds? (the )?files?\b.*\bown)/i;

/**
 * The cause of a new round.
 * @param {{ reason: 'fix'|'context', severity?: { H: number, M: number, L: number }|null,
 *   doneCheck?: object|null, gateCheck?: object|null, reportText?: string|null, handoverText?: string|null,
 *   answer?: string|null }} x
 * @returns {{ cause: string, why: string }}
 */
function inferCause(x) {
  const sev = x.severity ?? null;
  if (x.reason === 'fix') {
    if (sev?.H) return { cause: 'review-H', why: `${sev.H} HIGH finding(s)` };
    if (sev?.M) return { cause: 'review-M', why: `${sev.M} MEDIUM finding(s)` };
    const red = x.doneCheck ?? x.gateCheck ?? null;
    if (red) {
      const what = x.doneCheck ? 'the done command' : 'the quick gates';
      // A failed test decides first: a merge's gate record without `exit` made BATCH-S20's AssertionError gate-infra.
      if (testFailure(red)) return { cause: 'gate-red', why: `${what} was red: a failed test` };
      return infraFailure(red)
        ? { cause: 'gate-infra', why: `${what} failed on the environment (time-out, killed run or a missing tool)` }
        : { cause: 'gate-red', why: `${what} was red` };
    }
    return { cause: 'unclear', why: 'no findings with a severity and no red check' };
  }
  const handover = typeof x.handoverText === 'string' ? x.handoverText : '';
  const report = typeof x.reportText === 'string' ? x.reportText : '';
  if (handover && CONTEXT_RE.test(handover)) return { cause: 'context', why: 'the handover names a compaction or a turn limit' };
  if (CONTEXT_STOP_RE.test(report)) return { cause: 'context', why: 'the report says a compaction or a turn limit stopped it' };
  if (OWNERSHIP_RE.test(`${report}\n${handover}`)) return { cause: 'ownership', why: 'the report asks for files outside the ownership' };
  if (CONTEXT_RE.test(report)) return { cause: 'context', why: 'the report names a compaction or a turn limit' };
  if (x.answer) return { cause: 'unclear', why: 'the owner answered what the track asked' };
  return { cause: 'unclear', why: 'neither a compaction, a turn limit nor an ownership stop is named' };
}

/**
 * The agent(s) that ran a round and what they spent in it, from the time log rows.
 * A continued round (mode continue) is its agent's cost since the round started; a new-agent round is the whole cost of
 * the agents labelled `<task>-r<round>`. Null when no agent or no cost is found.
 * @param {{ entry: { round: number, mode?: string, agent?: string, time?: string }, taskId: string, rows: object[],
 *   now: string, costBefore?: (rows: object[], agent: string, time: string) => number|null }} x
 * @returns {{ agent: string, usd: number }|null}
 */
function roundCost({ entry, taskId, rows, now, costBefore = null }) {
  if (!entry || !Number.isInteger(entry.round)) return null;
  const cb = costBefore ?? require('./costMeasures.js').costBefore;
  const list = Array.isArray(rows) ? rows : [];
  const round2 = (v) => Math.round(v * 100) / 100;
  if (entry.mode === 'continue') {
    if (!entry.agent) return null;
    const end = cb(list, entry.agent, now);
    if (end == null) return null;
    const start = cb(list, entry.agent, entry.time) ?? 0;
    return { agent: entry.agent, usd: round2(Math.max(0, end - start)) };
  }
  const track = `${taskId}-r${entry.round}`;
  const agents = [...new Set(list.filter((r) => r?.track === track && r.agent_id).map((r) => r.agent_id))];
  let usd = 0;
  let priced = 0;
  for (const ag of agents) {
    const c = cb(list, ag, now);
    if (c == null) continue;
    usd += c;
    priced += 1;
  }
  if (!priced) return null;
  return { agent: agents.join(','), usd: round2(usd) };
}

/**
 * The extra rounds of the tasks counted by cause: rounds, tasks, measured usd, unpriced rounds and severity sums.
 * Entries from before this field have no cause and are counted as `unrecorded`.
 * @param {{ id: string, resumed?: object[] }[]} tasks
 */
function causeSummary(tasks) {
  const per = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    for (const r of Array.isArray(t?.resumed) ? t.resumed : []) {
      const c = CAUSES.includes(r?.cause) ? r.cause : 'unrecorded';
      const p = per.get(c) ?? { cause: c, rounds: 0, tasks: new Set(), usd: 0, unpriced: 0, H: 0, M: 0, L: 0 };
      p.rounds += 1;
      p.tasks.add(t.id);
      if (Number.isFinite(Number(r?.usd)) && r?.usd != null) p.usd += Number(r.usd);
      else p.unpriced += 1;
      for (const s of ['H', 'M', 'L']) p[s] += Number(r?.severity?.[s]) || 0;
      per.set(c, p);
    }
  }
  const order = [...CAUSES, 'unrecorded'];
  return order
    .filter((c) => per.has(c))
    .map((c) => {
      const p = per.get(c);
      return { ...p, tasks: p.tasks.size, usd: Math.round(p.usd * 100) / 100 };
    });
}

/** The summary as lines (for ravenseat stats rounds). */
function causeLines(summary) {
  if (!summary.length) return ['Extra rounds by cause: none recorded.'];
  const total = summary.reduce((s, x) => s + x.rounds, 0);
  const out = [`Extra rounds by cause (${total} round(s); usd is measured, unpriced rounds have no next round yet or no time log rows):`];
  for (const x of summary) {
    const sev = x.H || x.M || x.L ? ` findings H${x.H} M${x.M} L${x.L}` : '';
    out.push(`  ${x.cause.padEnd(11)} ${String(x.rounds).padStart(3)} round(s) in ${x.tasks} task(s), $${x.usd.toFixed(2)}${x.unpriced ? ` (${x.unpriced} unpriced)` : ''}${sev}`);
  }
  return out;
}

module.exports = { CAUSES, parseFindingId, severityCounts, infraFailure, testFailure, inferCause, roundCost, causeSummary, causeLines };

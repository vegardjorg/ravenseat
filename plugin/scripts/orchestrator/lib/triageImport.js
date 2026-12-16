// =============================================================
// triageImport.js: the triage verdict read from the logged agent message, not retyped by the orchestrator (TOKEN-12,
// plans/tokenoptimalisering-arkitektur-2026-12-13.md L04). COMPARE ONLY: it says what recordVerdict would record for a
// clear `TRIAGE ready` and never writes the queue; the manual `ravenseat triage <id> --verdict ...` stays the way to record.
//
// The request tag: the triage agent's start message (lib/queueTriage.js triageMessage) ends with
//   [triage-request task=<id> base=<full sha> mission=<version>]
// the base commit the agent judges against and the mission version (missionVersion: the task's last content edit in ms,
// the triage rule's own lastEdit). The tag is in the agent's first logged message, so the judged sha comes from the log,
// never from the HEAD at the time of the compare: an old reply never gets today's HEAD as if it had been checked.
//
//   requestTag(id, { head, mission })  the tag, or null when the head or the version is missing
//   parseRequest(text)                 { task, base, mission } from the tag in a text, or null
//   missionVersion(o, queue, { missionMtimeMs })  the version (integer ms), or null when nothing says
//   readAnswer(rows, entries)          the first message, the answer (last SubagentHandback, else the last assistant
//                                      text, as logic/results.js lastAnswer), its time, and the agent ids in the rows
//   parseVerdict(answer)               { verdict, plan, note } from the TRIAGE line (the first line) and a PLANREVIEW
//                                      line, or null when the first line is not exactly a TRIAGE verdict
//   compare({ ... })                   the outcome (below); compareLines(r, ...) the lines to print
//
// The outcome, fail closed (anything unclear is `manual`):
//   import    a clear ready, every check passed: `record` is what recordVerdict would write (run on a copy of the
//             queue, with the JUDGED sha as head). Nothing is written.
//   retriage  the base moved or the mission was edited since the request: the reply is old; ask the helper again.
//   recorded  the task already has a verdict at or after this answer (acknowledged once): nothing to do.
//   manual    the role, agent id, task id or tag does not match or is missing, there is no answer, the first line is
//             no TRIAGE verdict, the verdict is done/stale/adjust (they keep the owner flow and their note), or the plan
//             review part deviates (not ok, missing while a plan review is due, or more than one): record by hand.
// Free text is never read as a command: only the first line's verdict word and the PLANREVIEW word are read.
//
// Pure logic (no file I/O; cli/triage.mjs reads the transcript and the meta file), tested in
// lib/__tests__/triageImport.test.ts.
// =============================================================
'use strict';

const T = require('./queueTriage.js');

const TAG = 'triage-request';
const REQUEST = /\[triage-request task=([^\s\]]+) base=([0-9a-f]{7,64}) mission=(\d+)\]/i;
const TRIAGE_LINE = /^[`*]*TRIAGE\s+(ready|done|stale|adjust)\b[`*]*(?:\s*[:.,;–—-]\s*|\s+|$)(.*)$/i;
const PLAN_LINE = /^[`*]*PLANREVIEW\s+(ok|notes|ask)\b/i;
const VERDICT_WORD = /^[`*]*TRIAGE\s+(ready|done|stale|adjust)\b/i;

/** The request tag for a triage message, or null when the head or the mission version is missing. */
function requestTag(id, { head = null, mission = null } = {}) {
  const base = typeof head === 'string' ? head.trim().toLowerCase() : '';
  if (!id || !/^[0-9a-f]{7,64}$/.test(base) || !Number.isInteger(mission) || mission < 0) return null;
  return `[${TAG} task=${id} base=${base} mission=${mission}]`;
}

/** The tag in a text: { task, base, mission }, or null. */
function parseRequest(text) {
  const m = REQUEST.exec(String(text ?? ''));
  return m ? { task: m[1], base: m[2].toLowerCase(), mission: Number(m[3]) } : null;
}

/** The mission version: the task's last content edit (queueTriage lastEdit, files false) in whole ms, or null. */
function missionVersion(o, queue, { missionMtimeMs = null } = {}) {
  const v = T.lastEdit(o, queue, { missionMtimeMs, files: false });
  return Number.isFinite(v) ? Math.floor(v) : null;
}

/**
 * The parts of a triage agent's transcript the compare needs. `rows`: the parsed rows (any iterable); `entries`: the
 * client's row adapter (lib/clients/claude/entries.js). Only the first message and the last answer are kept.
 * @returns {{ first: string|null, answer: string|null, answerAt: number|null, agents: string[] }}
 */
function readAnswer(rows, entries) {
  let first = null;
  // Review of TOKEN-12 (L3): the last handback wins over any text; the last text counts only without a handback (as the
  // header says), so a closing remark after the handback is never read as the answer.
  let handback = null;
  let text = null;
  const agents = new Set();
  for (const r of rows ?? []) {
    const e = entries.entry(r);
    if (e.agentId) agents.add(e.agentId);
    if (first === null && e.kind === 'user' && !e.meta && String(e.text ?? '').trim()) first = e.text;
    if (e.kind !== 'assistant' || !e.parts) continue;
    for (const p of e.parts) {
      if (p.kind === 'tool' && p.handback) handback = { answer: String(p.handback), at: e.at };
      else if (p.kind === 'text' && String(p.text ?? '').trim()) text = { answer: String(p.text), at: e.at };
    }
  }
  const a = handback ?? text;
  return { first, answer: a?.answer ?? null, answerAt: a?.at ?? null, agents: [...agents] };
}

/**
 * The verdict in an answer: the first non-empty line must be the TRIAGE line (backticks or bold allowed, nothing
 * before it). plan: the PLANREVIEW word ('ok', 'notes', 'ask'), null without that line, 'many' with more than one. A
 * second TRIAGE line gives null (ambiguous). note: the text after the verdict word and the lines up to the PLANREVIEW
 * line, whitespace collapsed.
 * @returns {{ verdict: string, plan: string|null, note: string }|null}
 */
function parseVerdict(answer) {
  const lines = String(answer ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim());
  const start = lines.findIndex((l) => l);
  if (start < 0) return null;
  const m = TRIAGE_LINE.exec(lines[start]);
  if (!m) return null;
  const rest = lines.slice(start + 1);
  if (rest.some((l) => VERDICT_WORD.test(l))) return null;
  const planAt = rest.findIndex((l) => PLAN_LINE.test(l));
  const plans = rest.filter((l) => PLAN_LINE.test(l)).map((l) => PLAN_LINE.exec(l)[1].toLowerCase());
  const noteLines = [m[2].replace(/[`*]+$/, ''), ...(planAt < 0 ? rest : rest.slice(0, planAt))];
  const note = noteLines.join(' ').replace(/\s+/g, ' ').trim();
  return { verdict: m[1].toLowerCase(), plan: plans.length > 1 ? 'many' : plans[0] ?? null, note };
}

const short = (sha) => (sha ? String(sha).slice(0, 12) : '?');

/**
 * Compare a logged triage answer with the queue now. Nothing is written: recordVerdict (and recordPlanReview for a
 * plan ok) run on a copy.
 * @param {{ queue: object, id: string, agentId: string|null, role: string|null, rows: Iterable<object>, entries: object,
 *   head: string, missionVersion: number|null, planNeeded?: boolean, planSetup?: object|null, now?: string }} c
 *   head: the base branch's commit now; missionVersion: the task's version now; planNeeded: a plan review is due.
 * @returns {{ outcome: 'import'|'retriage'|'recorded'|'manual', reasons: string[], judged: { base: string, mission: number }|null,
 *   verdict: string|null, plan: string|null, note: string|null, record: object|null, planRecord: object|null, answerAt: number|null }}
 */
function compare({ queue, id, agentId = null, role = null, rows = [], entries, head, missionVersion: current = null, planNeeded = false, planSetup = null, now = new Date().toISOString() }) {
  const out = { outcome: 'manual', reasons: [], judged: null, verdict: null, plan: null, note: null, record: null, planRecord: null, answerAt: null };
  const manual = (why) => ({ ...out, outcome: 'manual', reasons: [why] });
  const o = (queue?.tasks ?? []).find((x) => x.id === id);
  if (!o) return manual(`unknown task ${id}`);
  if (role !== T.TRIAGE) return manual(role ? `the agent's role is ${role}, not ${T.TRIAGE}` : `the agent's role is unknown (no agentType in its meta file)`);
  const a = readAnswer(rows, entries);
  out.answerAt = a.answerAt;
  const others = a.agents.filter((x) => x !== agentId);
  if (others.length) return manual(`the transcript has rows of another agent (${others.slice(0, 2).join(', ')})`);
  // Review of TOKEN-12 (L3): the given agent id must be the one in the rows; rows without any agentId prove nothing.
  if (!agentId) return manual('no agent id to check the transcript against');
  if (!a.agents.includes(agentId)) return manual(`no row of the transcript carries agent ${agentId}`);
  if (!a.first) return manual('no logged start message');
  if (!new RegExp(`for track ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} in the work queue`).test(a.first))
    return manual(`the start message is not the triage message for ${id}`);
  const req = parseRequest(a.first);
  if (!req) return manual('the start message has no request tag (judged base sha, mission version): an older prompt');
  if (req.task !== id) return manual(`the request tag is for ${req.task}, not ${id}`);
  out.judged = { base: req.base, mission: req.mission };
  if (!a.answer) return { ...manual('no answer logged yet'), judged: out.judged };
  const v = parseVerdict(a.answer);
  if (!v) return { ...manual('the first line of the answer is not exactly one TRIAGE verdict'), judged: out.judged };
  Object.assign(out, { verdict: v.verdict, plan: v.plan, note: v.note || null });
  // A verdict recorded at or after this answer first (review of TOKEN-12, L1): main moves on every merge, so a stale
  // check ahead of it would ask for a triage nobody needs once the answer is already recorded.
  const last = Date.parse(o.triage?.at ?? '');
  if (Number.isFinite(last) && Number.isFinite(a.answerAt) && last >= a.answerAt)
    return { ...out, outcome: 'recorded', reasons: [`a verdict (${o.triage.verdict}) is already recorded at ${o.triage.at}`] };
  // Then the stale state: an old reply on a moved base or an edited mission is asked again, whatever it says.
  // The exact sha: the tag carries the full one (git rev-parse), so a shorter or other value is a moved base.
  const base = String(head ?? '').trim().toLowerCase();
  const stale = [];
  if (!base || base !== req.base) stale.push(`judged on base ${short(req.base)}, the base is now ${base ? short(base) : 'unknown'}`);
  if (current == null || current !== req.mission) stale.push(`the mission changed since the request (version ${req.mission}, now ${current ?? 'unknown'})`);
  if (stale.length) return { ...out, outcome: 'retriage', reasons: stale };
  if (v.verdict !== 'ready') return { ...out, outcome: 'manual', reasons: [`verdict ${v.verdict} keeps the owner flow${v.verdict === 'adjust' ? ' and its note' : ''}`] };
  if (v.plan === 'many') return { ...out, outcome: 'manual', reasons: ['more than one PLANREVIEW line'] };
  if (v.plan && v.plan !== 'ok') return { ...out, outcome: 'manual', reasons: [`plan deviation: PLANREVIEW ${v.plan}`] };
  if (planNeeded && !v.plan) return { ...out, outcome: 'manual', reasons: ['a plan review is due and the answer has no PLANREVIEW line'] };
  const copy = structuredClone(queue);
  const s = T.recordVerdict(copy, id, { verdict: 'ready', note: v.note || null, by: `${T.TRIAGE}:${agentId ?? '?'}`, head: req.base, now });
  if (s.error) return { ...out, outcome: 'manual', reasons: [`recordVerdict would refuse: ${s.error}`] };
  out.record = s.task.triage;
  if (planNeeded && v.plan === 'ok') {
    const p = require('./planReview.js').recordPlanReview(copy, id, { result: 'ok', setup: planSetup, by: `${T.TRIAGE}:${agentId ?? '?'}`, now });
    if (p.error) return { ...out, record: null, outcome: 'manual', reasons: [`recordPlanReview would refuse: ${p.error}`] };
    out.planRecord = p.task?.plan_review ?? null;
  }
  return { ...out, outcome: 'import', reasons: [] };
}

/** The lines `ravenseat triage <id> --compare` prints for a compare result. */
function compareLines(r, { id, agentId = null, cli = 'ravenseat' } = {}) {
  const judged = r.judged ? `judged base ${r.judged.base}, mission version ${r.judged.mission}` : 'judged base unknown';
  const agent = agentId ? `, agent ${agentId}` : '';
  const head = `TRIAGE-COMPARE ${id}: ${r.outcome}`;
  const manualCmd = `${cli} triage ${id} --verdict <${T.VERDICTS.join('|')}> --note "<its note>"`;
  if (r.outcome === 'import') {
    const rec = r.record ?? {};
    const lines = [
      `${head}: would record ${rec.verdict} (${judged}${agent}).`,
      `  recordVerdict: verdict=${rec.verdict} head=${rec.head} by=${rec.by}${rec.note ? ` note="${String(rec.note).slice(0, 200)}"` : ''}`,
    ];
    if (r.planRecord) lines.push(`  recordPlanReview: result=${r.planRecord.result ?? 'ok'}`);
    lines.push(`  Compare only: nothing was written. To record it: ${cli} triage ${id} --verdict ready${r.note ? ` --note "${r.note.slice(0, 200).replace(/"/g, "'")}"` : ''}${r.planRecord ? ' --plan ok' : ''}`);
    return lines;
  }
  if (r.outcome === 'retriage')
    return [
      `${head}: the reply is old (${judged}${agent}): ${r.reasons.join('; ')}.`,
      `  It never gets the current head. Ask the helper again: ${cli} triage ${id} --prompt --scratchpad <folder>`,
    ];
  if (r.outcome === 'recorded') return [`${head}: ${r.reasons.join('; ')} (${judged}${agent}). Nothing to do.`];
  return [
    `${head}: ${r.reasons.join('; ')}${r.verdict ? ` (answer: TRIAGE ${r.verdict}${r.plan ? `, PLANREVIEW ${r.plan}` : ''})` : ''} (${judged}${agent}).`,
    `  Record by hand: ${manualCmd}`,
  ];
}

module.exports = { TAG, requestTag, parseRequest, missionVersion, readAnswer, parseVerdict, compare, compareLines };

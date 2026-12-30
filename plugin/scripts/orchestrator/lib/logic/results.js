// =============================================================
// logic/results.js: the RESULT and FINDINGS lines, the transcripts, the cost per task and the review package.
//
// parseResult, parseFindings and batchFindings; lastAnswer, firstUserMessage and mentionsTask; taskAgentTypes,
// agentsForTask, sumCost and costStatistics (lib/timeCost.js); packageFiles, dbObjectsFromDiff, reviewPackageIndex and
// reviewerPrompt (`queue.mjs receive`).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/resume.js.
// Tested in lib/__tests__/queueOrchestrator.test.ts and queueHelpers.test.ts (through queueLogic.js).
// =============================================================

const { cfg, baseBranch, queueBranch, WEIGHT, regexSafe, round2 } = require('./base.js');
const { reviewerTypes } = require('./agents.js');
const TK = require('../timeCost.js');

// ---- RESULT and FINDINGS lines ------------------------------------------------------------------------------

/**
 * Finds the first line that starts with `word` (RESULT or FINDINGS). Tolerant: markdown characters (`*`, backtick, `>`,
 * `#`, `-`) around the line and a colon after the word are accepted.
 * @returns {{ line: string, rest: string } | null}
 */
function fixedLine(text, word) {
  const { bareLine } = require('../findingLine.js');
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = bareLine(raw);
    if (l === word || l.startsWith(`${word} `) || l.startsWith(`${word}:`))
      return {
        line: l,
        rest: l.slice(word.length).replace(/^:/, '').trim(),
      };
  }
  return null;
}

/** The `key=value` pairs in the rest of a fixed line; the keys in lowercase. */
function keyValues(rest) {
  const out = {};
  // Keys are lowercased, so camelCase keys (ownerQuestions) are read as lowercase (ownerquestions).
  for (const m of String(rest).matchAll(/([A-Za-z\u00C6\u00D8\u00C5\u00E6\u00F8\u00E5_]+)=(\S*)/g)) out[m[1].toLowerCase()] = m[2];
  return out;
}

/** At most this much of a report's owner questions is printed. */
const QUESTION_TEXT_MAX = 1500;

const numberOrNull = (v) => (v != null && /^\d+$/.test(v) ? Number(v) : null);

/**
 * The track's RESULT line, e.g. `RESULT status=DONE branch=queue/X head=880cc399c4d1 commits=3 migr=3490-3492 gates=OK
 * probe=red→green(12/12) ownerQuestions=0 edge=-` (`head`: the branch tip it delivered, read by lib/autonomy.js; `probe`:
 * the tests red before and green after; `edge`: deploy after the merge, `-` = none). Missing line: null (the caller falls
 * back to the current behavior).
 * @returns {null | { line: string, status: string|null, branch: string|null, head: string|null, commits: number|null, migr: string|null,
 *   gates: string|null, probe: string|null, ownerQuestions: number|null, edge: string|null, extra: object }}
 */
function parseResult(text) {
  const f = fixedLine(text, 'RESULT');
  if (!f) return null;
  const kv = keyValues(f.rest);
  const known = ['status', 'branch', 'head', 'commits', 'migr', 'gates', 'probe', 'ownerquestions', 'edge'];
  const extra = {};
  for (const [k, v] of Object.entries(kv)) if (!known.includes(k)) extra[k] = v;
  return {
    line: f.line,
    status: kv.status ? kv.status.toUpperCase() : null,
    branch: kv.branch ?? null,
    // GATE-AUTO-RECV: the branch tip the track delivered (`head=<sha>`, lowercase); null on an old line without it.
    head: kv.head ? kv.head.toLowerCase() : null,
    commits: numberOrNull(kv.commits),
    migr: kv.migr ?? null,
    gates: kv.gates ?? null,
    probe: kv.probe ?? null,
    ownerQuestions: numberOrNull(kv.ownerquestions),
    edge: kv.edge ?? null,
    extra,
  };
}

/** The text under the "Owner questions" heading of a report (up to the next heading), cut at `max` characters, or null. */
function ownerQuestionSection(text, max = QUESTION_TEXT_MAX) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*|\*\*)?owner questions?\b/i.test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\s*#{1,6}\s/.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return body && !/^[-*\s]*(none|-)?\.?$/i.test(body) ? body.slice(0, max) : null;
}

/**
 * The text under the "Assumptions" heading of a report (up to the next heading), or null when it is missing or says none.
 * receive prints it next to the owner questions and the review package carries it, so a choice the track made itself is
 * in front of the owner before the merge (R5, 2026-11-08: a public API choice was written here and seen by nobody).
 */
function assumptionSection(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*|\*\*)?assumptions?\b/i.test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\s*#{1,6}\s/.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return body && !/^[-*\s]*(none|-)?\.?$/i.test(body) ? body.slice(0, QUESTION_TEXT_MAX) : null;
}

/**
 * The owner questions a track says it has (`ownerQuestions=<n>` on the RESULT line), for the output and the card in ravenseat
 * decide. null when it says it has none: the number decides, since a report often has the heading with "none" under it.
 * `whole` is the section without the cut, only for counting its items (cli/merge/receive.mjs askedInReport).
 * @returns {null | { count: number, text: string|null, whole: string|null, note: string }}
 */
function trackQuestion({ result, reportText = null, reply = null }) {
  const count = result?.ownerQuestions ?? 0;
  if (!count) return null;
  const whole = ownerQuestionSection(reportText, Infinity) ?? ownerQuestionSection(reply, Infinity);
  const text = whole?.slice(0, QUESTION_TEXT_MAX) ?? null;
  const first = text?.split(/\r?\n/).map((l) => l.replace(/^[\s*\-\d.)]+/, '').trim()).find(Boolean);
  return { count, text, whole, note: first ?? `${count} owner question(s) in the track's report` };
}

/**
 * The counts on the FINDINGS line alone, e.g. `FINDINGS H=0 M=1 L=3 deferrable=L2,L3`, with the old deferrable= list.
 * Missing line or no number: null. A missing number becomes 0 when at least one of H/M/L is there. `L3` reads as `L=3`.
 */
function countsLine(text) {
  const f = fixedLine(text, 'FINDINGS');
  if (!f) return null;
  const kv = keyValues(f.rest);
  // JAM-FALSE-1 (FR-125): `L3` counts as `L=3` (lib/findingLine.js countsOfLine), so a short-form LOW count is not 0.
  const c = require('../findingLine.js').countsOfLine(f.rest);
  const h = c.H ?? numberOrNull(kv.h);
  const m = c.M ?? numberOrNull(kv.m);
  const l = c.L ?? numberOrNull(kv.l);
  if (h == null && m == null && l == null) return null;
  const u = String(kv.deferrable ?? '').trim();
  return {
    line: f.line,
    H: h ?? 0,
    M: m ?? 0,
    L: l ?? 0,
    deferrable:
      !u || u === '-'
        ? []
        : u
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
  };
}

/**
 * REVIEW-BLOCKED-1: does this answer say that the review did not happen (findingLine.js blockedReason)? Then it is no
 * report, also with zero counts under it. One that still gives a finding did read something, so its findings count.
 */
function reviewBlocked(text, head) {
  const FL = require('../findingLine.js');
  return FL.blockedReason(text) !== null && !FL.findingsOf(text, { counts: head }).items.length;
}

/**
 * The reviewer's findings. The FINDINGS counts line comes first (`FINDINGS H=0 M=1 L=2`), then one FINDING line per
 * finding (lib/findingLine.js). With FINDING lines, the lines count: H/M/L are counted from them, `deferrable` is the
 * codes marked `defer`, and `note` says when the counts line differs. Without them (an old report) the counts line and
 * its `deferrable=` list are read as before, with exactly the old shape. No counts line and no FINDING lines, or a
 * blocked review (reviewBlocked): null.
 * `reviewer` (the agent type) is kept on the result, so batchFindings keys the codes per reviewer.
 * @returns {null | { line: string|null, H: number, M: number, L: number, deferrable: string[], note?: string, reviewer?: string }}
 */
function parseFindings(text, { reviewer = null, classes } = {}) {
  const head = countsLine(text);
  if (reviewBlocked(text, head)) return null;
  const FL = require('../findingLine.js');
  const opts = classes ? { classes } : {};
  if (!FL.parseFindingLines(text, opts).lines) return head ? { ...head, ...(reviewer ? { reviewer } : {}) } : null;
  const f = FL.findingsOf(text, { counts: head, ...opts });
  return {
    line: head?.line ?? null,
    ...f.counts,
    deferrable: f.deferrable,
    ...(f.note ? { note: f.note } : {}),
    ...(f.countNote ? { countNote: f.countNote } : {}),
    ...(reviewer ? { reviewer } : {}),
  };
}

/**
 * The findings of one review report, item by item (for the review items on the task, the next step of the finding
 * format): the counts, the items (lib/findingLine.js; counts with no FINDING lines give one summary item), the
 * deferrable codes and the note. null when the report has neither a counts line nor FINDING lines, or says that the review
 * was blocked (reviewBlocked).
 * @returns {null | { reviewer: string|null, round: number|null, counts: object, items: object[], deferrable: string[], note: string|null }}
 */
function reportFindings(text, { reviewer = null, round = null, classes } = {}) {
  const head = countsLine(text);
  if (reviewBlocked(text, head)) return null;
  const FL = require('../findingLine.js');
  const f = FL.findingsOf(text, { counts: head, ...(classes ? { classes } : {}) });
  if (!head && !f.lines) return null;
  // An old report keeps its own deferrable= list; a new one derives it from the marks.
  const deferrable = f.lines ? f.deferrable : (head?.deferrable ?? []);
  // line: the reviewer's own counts line (null when it wrote only FINDING lines); lines: how many FINDING lines.
  return { reviewer, round, line: head?.line ?? null, lines: f.lines, counts: f.counts, items: f.items, deferrable, note: f.note, countNote: f.countNote ?? null };
}

/**
 * The sum of the review reports' findings (one per reviewer and round). No reports: null. Deferrable codes are keyed
 * per reviewer: two reviewers' `L1` are two findings (`reviewer:L1`, `reviewer-security:L1`), the same reviewer's `L1`
 * twice is one. A report without a reviewer (the --findings flag) keeps its plain codes, keyed per report.
 */
function batchFindings(list) {
  const validOnes = (list ?? []).filter(Boolean);
  if (!validOnes.length) return null;
  const out = { H: 0, M: 0, L: 0, deferrable: [], reports: validOnes.length };
  const seen = new Set();
  validOnes.forEach((f, i) => {
    out.H += f.H;
    out.M += f.M;
    out.L += f.L;
    for (const x of f.deferrable) {
      const key = `${f.reviewer ?? `#${i}`} ${x}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.deferrable.push(f.reviewer ? `${f.reviewer}:${x}` : x);
    }
  });
  return out;
}

// ---- The transcripts (the track's and the reviewer's last answer) ----------------------------------------------------------

/** The lines in an agent transcript (JSONL) as objects; broken lines are skipped. */
function transcriptRows(text) {
  const out = [];
  for (const l of String(text ?? '').split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* half line (the transcript is written while we read) */
    }
  }
  return out;
}

/**
 * The agent's last answer: the last text from the assistant, or the message in a SubagentHandback call (the report
 * is delivered that way when the agent has that tool). Null when the transcript has no answer.
 * `client` (HN-3a, form S): the attempt or client id the transcript belongs to, read with that client's reader
 * (timeCost.entriesFor). Left out: the default reader, as before. A client without a reader gives null (no answer read).
 * @param {string} text
 * @param {{ client?: unknown, sourceOf?: (rowOrId: unknown) => object|null }} [o]
 */
function lastAnswer(text, { client, sourceOf = null } = {}) {
  // The rows in the adapter's terms (0w W2b1): an assistant row's parts in order, the handback already picked out.
  const E = require('../timeCost.js').entriesFor(client, { sourceOf });
  if (!E) return null;
  let last = null;
  for (const r of transcriptRows(text)) {
    const e = E.entry(r);
    if (e.kind !== 'assistant' || !e.parts) continue;
    for (const p of e.parts) {
      if (p.kind === 'text' && String(p.text ?? '').trim()) last = p.text;
      else if (p.kind === 'tool' && p.handback) last = p.handback;
    }
  }
  return last;
}

/** The first user message in a transcript (the mission the agent got). */
function firstUserMessage(text) {
  for (const r of transcriptRows(text)) {
    if (r.type !== 'user' || !r.message) continue;
    const m = r.message.content;
    if (typeof m === 'string') return m;
    if (Array.isArray(m)) return m.map((c) => c?.text ?? '').join(' ');
  }
  return null;
}

/**
 * Does the text mention the task id as a whole word? `A-1b` is found in "queue/A-1b" and "A-1b-r2", but not in "A-1b2" or
 * "XA-1b".
 */
function mentionsTask(text, id) {
  return new RegExp(`(^|[^A-Za-z0-9-])${regexSafe(id)}(?![A-Za-z0-9])`).test(String(text ?? ''));
}

/**
 * Does the mission at the start of this transcript name the task? The id as a whole word, or the track label in a path:
 * a reviewer's mission mentions the task only in "rev-<id>\reviewer-...", which mentionsTask does not see (the hyphen
 * before the id); timeCost.trackFromText knows the path. Used for the uncertain agents of agentsForTask.
 */
function missionNamesTask(transcript, id) {
  const first = transcript ? firstUserMessage(transcript) : null;
  if (first == null) return false;
  return mentionsTask(first, id) || TK.taskIdFor(TK.trackFromText(first) ?? '', (x) => x === id) === id;
}

// ---- Cost per task ---------------------------------------------------------------------------------------

/** The agent types that count toward a task: tracks and the reviewers (from the setup). */
const taskAgentTypes = () => ['track', 'track-d', ...reviewerTypes()];

/**
 * The agents in the time log (config().timeLog, written by hook-time.mjs from the transcripts) that belong to the
 * task. `secure`: the track label is the task or a fix round of it (timeCost.taskIdFor). `uncertainOnes`: agents
 * without a recognized track label (the label is the agent id) of the types track, track-d and the reviewers, that stopped after `from`
 * and started before `to`; the caller keeps them only when their mission mentions the task (mentionsTask).
 * The rows are cumulative; the last row with tokens per agent is the agent's total usage.
 * @returns {{ secure: {agent: string, type: string, row: object}[], uncertainOnes: {agent: string, type: string, row: object}[] }}
 */
function agentsForTask(rows, id, { from = null, to = null } = {}) {
  const last = new Map();
  const first = new Map();
  const types = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id) continue;
    const t = Date.parse(r.time);
    if (!first.has(r.agent_id) || t < first.get(r.agent_id)) first.set(r.agent_id, t);
    if (r.agent_type) types.set(r.agent_id, require('../projectRoot.js').bareAgentType(r.agent_type));
    if (r.event !== 'done' || !r.tokens) continue;
    const f = last.get(r.agent_id);
    if (!f || t >= Date.parse(f.time)) last.set(r.agent_id, r);
  }
  const isId = (s) => s === id;
  const secure = [];
  const uncertainOnes = [];
  for (const [agent, row] of last) {
    const type = types.get(agent) ?? 'unknown';
    const track = row.track ?? null;
    if (track && TK.taskIdFor(track, isId) === id) {
      secure.push({ agent, type, row });
      continue;
    }
    const unknownTrack = !track || agent.startsWith(track);
    if (!unknownTrack || !taskAgentTypes().includes(type)) continue;
    if (from && Date.parse(row.time) < Date.parse(from)) continue;
    if (to && first.get(agent) > Date.parse(to)) continue;
    uncertainOnes.push({ agent, type, row });
  }
  return { secure, uncertainOnes };
}

/**
 * The sum of the usage of the agents that belonged to the task. Each agent has `tokens` and `model` from the transcript
 * (timeCost.analyzeTranscript) or from the last row in the time log; the price is timeCost.costOf (API-equivalent USD,
 * per model when `byModel` is given).
 * @param {{ agent: string, type: string, tokens: object, model?: string|null, byModel?: object|null, turns?: number, source?: string,
 *   minutes?: number|null, findings?: { H: number, M: number, L: number }|null, thinking_tokens?: number|null,
 *   thinking_turns?: number, cc_version?: string|null }[]} agents
 * @returns {{ usd: number, tokens: { input: number, output: number, cache_read: number, cache_written: number,
 *   sum: number }, turns: number, agents: { agent: string, type: string, usd: number, source: string, turns?: number,
 *   output_per_turn?: number, thinking_tokens?: number, thinking_per_turn?: number, cc_version?: string }[],
 *   measured: string }}
 */
function sumCost(agents, now = new Date().toISOString()) {
  const tokens = { input: 0, output: 0, cache_read: 0, cache_written: 0, sum: 0 };
  let usd = 0;
  let turns = 0;
  const list = [];
  for (const a of agents ?? []) {
    // Per model when the agent has byModel (each model at its own price), else its one model (older rows).
    const u = TK.costOf({ tokens: a.tokens, model: a.model ?? null, byModel: a.byModel ?? null });
    usd += u;
    turns += Number(a.turns ?? 0) || 0;
    for (const k of ['input', 'output', 'cache_read', 'cache_written']) {
      const n = Number(a.tokens?.[k] ?? 0) || 0;
      tokens[k] += n;
      tokens.sum += n;
    }
    // Per agent also the tokens, the minutes and (for reviewers) the FINDINGS numbers: the helper measurement
    // (queueHelpers.helperStatistics) reads them from cost.agents. Fields without a value are left out.
    const entry = { agent: a.agent, type: a.type, usd: round2(u), source: a.source ?? 'timeLog' };
    entry.tokens = ['input', 'output', 'cache_read', 'cache_written'].reduce(
      (s, k) => s + (Number(a.tokens?.[k] ?? 0) || 0),
      0,
    );
    if (Number.isFinite(Number(a.minutes)) && a.minutes != null) entry.minutes = Math.round(Number(a.minutes) * 10) / 10;
    if (a.findings) entry.findings = { H: a.findings.H, M: a.findings.M, L: a.findings.L };
    // The per-turn numbers (lib/costMeasures.js): the turns, output per turn and, when the transcript reports it,
    // thinking, plus the Claude Code version. A spike in thinking per turn on the model side shows here first. An
    // unknown is left out rather than stored as 0, so older and newer measurements read the same way.
    const pt = require('../costMeasures.js').perTurn({
      turns: a.turns,
      output: a.tokens?.output,
      thinking_tokens: a.thinking_tokens,
      thinking_turns: a.thinking_turns,
    });
    if (a.turns != null) entry.turns = pt.turns;
    if (pt.output_per_turn != null) entry.output_per_turn = pt.output_per_turn;
    if (pt.thinking_per_turn != null) {
      entry.thinking_tokens = Number(a.thinking_tokens);
      entry.thinking_per_turn = pt.thinking_per_turn;
    }
    if (typeof a.cc_version === 'string' && a.cc_version) entry.cc_version = a.cc_version;
    list.push(entry);
  }
  return { usd: round2(usd), tokens, turns, agents: list, measured: now };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * The statistics `queue.mjs cost` shows: finished tasks with measured cost (STARTED since `since`), per class and total,
 * with findings from the review.
 * BY START DATE (`by: 'started'`): a window keeps the tasks that started in it, wherever they finished. Grouped by the
 * done date, a week that drained a backlog looked expensive, and a cost change from outside (a model or client change
 * on given days) was smeared over the weeks the tasks happened to finish in. A task without `started` (done outside
 * the queue) falls back to its done time.
 * @returns {{ rows: object[], perClass: object[], total: { n: number, usd: number }, cloudNotMeasured: number,
 *   notMeasured: { id: string, class: string|null, done: string|null, client: string, usage: object|null }[],
 *   by: 'started' }} usage: the tokens the client's own event stream recorded (costMeasures.js recordedUsage), or null
 */
function costStatistics(queue, { since = null } = {}) {
  // A cloud track's use is not in the local transcripts, so its measurement is not one: it would pull the medians down.
  // The same for a task run in a client that reports no token use (CLW-4, lib/costMeasures.js usageNotMeasured): an
  // older $0 stored for it is not a measurement either; such tasks are listed apart in `notMeasured`.
  const CM = require('../costMeasures.js');
  const { queue: measured, notMeasured: unmeasured } = CM.measuredQueue(queue);
  const notMeasured = unmeasured
    .filter((x) => x.status === 'done' && CM.startedSince(x, since))
    .map((x) => ({ id: x.id, class: x.class, done: x.done, client: x.client, usage: x.usage ?? null }))
    .sort((a, b) => String(b.done).localeCompare(String(a.done)));
  const rows = (measured.tasks ?? [])
    .filter((o) => o.status === 'done' && !o.cloud && o.cost && Number.isFinite(Number(o.cost.usd)))
    .filter((o) => !since || Date.parse(o.started ?? o.done ?? o.cost.measured) >= Date.parse(since))
    .map((o) => ({
      id: o.id,
      class: o.class,
      done: o.done ?? null,
      usd: Number(o.cost.usd),
      tokens: Number(o.cost.tokens?.sum ?? 0),
      agents: (o.cost.agents ?? []).length,
      findings: o.findings ?? null,
      result: o.result?.status ?? null,
      // The split into build, review and fix round (lib/costMeasures.js costPhases); older measurements have none.
      phases: o.cost.phases ?? null,
    }))
    .sort((a, b) => String(b.done).localeCompare(String(a.done)));
  const perClass = Object.keys(WEIGHT)
    .map((cls) => {
      const r = rows.filter((x) => x.class === cls);
      const withFindings = r.filter((x) => x.findings);
      const phased = r.filter((x) => x.phases);
      const part = (k) => round2(phased.reduce((s, x) => s + (Number(x.phases[k]) || 0), 0));
      return {
        phased: phased.length,
        build_usd: part('build'),
        review_usd: part('review'),
        fix_usd: part('fix'),
        class: cls,
        n: r.length,
        usd: round2(r.reduce((s, x) => s + x.usd, 0)),
        median_usd: r.length ? round2(median(r.map((x) => x.usd))) : null,
        reviewed: withFindings.length,
        H: withFindings.reduce((s, x) => s + x.findings.H, 0),
        M: withFindings.reduce((s, x) => s + x.findings.M, 0),
        L: withFindings.reduce((s, x) => s + x.findings.L, 0),
      };
    })
    .filter((k) => k.n > 0);
  return {
    rows,
    perClass,
    total: { n: rows.length, usd: round2(rows.reduce((s, x) => s + x.usd, 0)) },
    cloudNotMeasured: (queue.tasks ?? []).filter((o) => o.status === 'done' && o.cloud && (!since || Date.parse(o.started ?? o.done ?? '') >= Date.parse(since))).length,
    notMeasured,
    by: 'started',
  };
}

// ---- Review package (`queue.mjs receive`) -------------------------------------------------------------------------------

/**
 * Which files the package gets in full version from the branch. `nameStatus` is `git diff --name-status --no-renames`, `numstat`
 * is `git diff --numstat --no-renames` (binary files have "-" in the numbers). Deleted and binary files are skipped.
 * @returns {{ copy: string[], skipped: { path: string, reason: string }[] }}
 */
function packageFiles(nameStatus, numstat) {
  const binary = new Set();
  for (const l of String(numstat ?? '').split(/\r?\n/)) {
    const m = l.match(/^-\t-\t(.+)$/);
    if (m) binary.add(m[1]);
  }
  const copy = [];
  const skipped = [];
  for (const l of String(nameStatus ?? '').split(/\r?\n/)) {
    const m = l.match(/^([A-Z])\d*\t(.+)$/);
    if (!m) continue;
    const [, s, filePath] = m;
    if (s === 'D') skipped.push({ path: filePath, reason: 'deleted' });
    else if (binary.has(filePath)) skipped.push({ path: filePath, reason: 'binary' });
    else copy.push(filePath);
  }
  return { copy, skipped };
}

/**
 * Changed DB objects in the diff: `create`/`alter`/`drop` of function, table, policy, trigger, view, index and type on
 * new lines in .sql files under the migration folder (config().migrations.folder). Policies get the table included when it is
 * on the same line. Without a migration folder: empty list.
 * @param {string} diff
 * @param {{ folder?: string|null }} [migrations]
 * @returns {string[]} e.g. "create function public.foo", "create policy "read" on public.bar"
 */
function dbObjectsFromDiff(diff, migrations = cfg().migrations) {
  const folder = migrations?.folder
    ? String(migrations.folder).replace(/\\/g, '/').replace(/\/+$/, '')
    : null;
  if (!folder) return [];
  const fileRe = new RegExp(`^${regexSafe(folder)}/.+\\.sql$`);
  const out = [];
  let file = null;
  const re =
    /^\+\s*(create|alter|drop)\s+(?:or\s+replace\s+)?(?:unique\s+)?(function|procedure|table|policy|trigger|materialized\s+view|view|index|type)\s+(?:if\s+(?:not\s+)?exists\s+)?(?:concurrently\s+)?("[^"]+"|[\w.]+(?:\."[^"]+")?)(.*)$/i;
  for (const l of String(diff ?? '').split(/\r?\n/)) {
    if (l.startsWith('+++ ')) {
      file = l.replace(/^\+\+\+ (b\/)?/, '');
      continue;
    }
    if (!file || !fileRe.test(file) || l.startsWith('+++')) continue;
    const m = l.match(re);
    if (!m) continue;
    const type = m[2].toLowerCase().replace(/\s+/g, ' ');
    let name = `${m[1].toLowerCase()} ${type} ${m[3]}`;
    if (type === 'policy') {
      const on = m[4].match(/\bon\s+([\w."]+)/i);
      if (on) name += ` on ${on[1]}`;
    }
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * L6: the owner's answers that may change the mission, so `reviewer-gap` does not raise false mission-gap findings when
 * the owner updated a requirement after the mission was written. WEEKEND-REVIEW-1 (owner 21.12): only what the queue
 * itself stored as the owner's counts, that is with `by` owner or theBoard: a `resume --answer --by owner` (o.resumed) and
 * a question this task waits on or registered, resolved after the task was added (queue.resolutions). Mission lines and
 * bonus rows never do, whatever they say: no author is stored on them. At most 10 lines, each capped at 240 chars. No I/O, except
 * the archive for a pack's part that has left the queue.
 */
function missionOverrides(o, queue = null) {
  const { OWNER_BY } = require('../ownerLog.js');
  const out = [];
  const push = (x, prefix = '') => {
    const answer = typeof x?.answer === 'string' ? x.answer.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim() : '';
    if (!answer || !OWNER_BY.has(x.by)) return;
    const line = `${prefix}${answer}`.slice(0, 240);
    if (out.length < 10 && !out.includes(line)) out.push(line);
  };
  for (const r of Array.isArray(o?.resumed) ? o.resumed : []) push(r);
  const asked = (Array.isArray(o?.blocks) ? o.blocks : [])
    .filter((b) => b?.code === 'track-question' || b?.code === 'owner-question')
    .flatMap((b) => b.registered ?? []);
  // ADD-QUEUE-FIELDS-1: an answer from before the task was added was given to something else (a new task may wait on any
  // registered question). An answer without a time is skipped; a task without added_at (an old one) keeps them all. A pack
  // counts from its oldest part (logic/batch.js workAddedAt), as in the mission (logic/questions.js answerBlock).
  const tasks = queue?.tasks ?? [];
  const added = require('./batch.js').workAddedAt(o, tasks);
  for (const q of new Set([...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? []), ...asked])) {
    const r = Object.hasOwn(queue?.resolutions ?? {}, q) ? queue.resolutions[q] : null;
    const answered = Date.parse(r?.time ?? '');
    if (Number.isFinite(added) && (!Number.isFinite(answered) || answered < added)) continue;
    push(r, `${q}${require('./questions.js').partNote(o, q, tasks)}: `);
  }
  return out;
}

/**
 * The index file in the review package (`00-package.md`): what the task is, the track's RESULT line, the diff statistics, changed
 * DB objects, the test-weakening warning, the flaky gate commands and which files are in the package. The package is PLAIN FILES (a reviewer without Bash cannot read
 * git objects).
 */
function reviewPackageIndex({
  o,
  branch,
  stat,
  dbObjects = [],
  copied = [],
  skipped = [],
  result = null,
  files = {},
  base = baseBranch(),
  migrFolder = cfg().migrations?.folder ?? null,
  reviewers = null,
  testWeakening = null,
  redOnBase = null,
  flaky = null,
  // Green, but no tests ran (lib/zeroTests.js packageSection), as lines; [] or null = none.
  zeroTests = null,
  // Suspicious owner claims in the report (lib/ownerMark.js packageSection), as lines; null = none.
  suspicious = null,
  // The track's claims against the time log and the fix round limits (lib/receiveClaims.js packageSection); [] = none.
  claims = null,
  // The reuse and scope facts (lib/scopeNotes.js packageSection), as lines; null = every part is off.
  scopeNotes = null,
  // The excerpt of the project catalog the track's mission had (lib/catalogExcerpt.js, form review), as lines; null =
  // no catalog, nothing for the task, or catalog.reviewExcerpt off.
  catalog = null,
  assumptions = null,
  // The track's door and blast radius (lib/mergeDanger.js packageSection), as lines; null = none (a PARTIAL delivery).
  mergeDanger = null,
  // A delta review after a fix round (lib/deltaReview.js): diff.patch and files/ hold only the commits since the last
  // review, and deltaSection (packageSection) says so. null = the whole package, as before.
  delta = null,
  deltaSection = null,
  preReview = null,
  externalCallers = null,
  missionOverrides: overrides = null,
}) {
  const range = delta ? `${String(delta.from).slice(0, 12)}..${String(delta.to).slice(0, 12)}` : null;
  const lines = [
    `# Review package ${o.id} (${o.class}): ${o.title ?? ''}`,
    '',
    `Branch \`${branch}\`, diff against \`${base}\` (merge-base).` +
      (migrFolder ? ` Migration block: ${o.migr_block ?? 'none'}.` : ''),
    `Track result line: ${result ? `\`${result.line}\`${result.track_line ? ` (the track's own line: \`${result.track_line}\`)` : ''}` : "(missing; see the track's answer and report)"}`,
    '',
    '## The files in the package',
    '',
    delta
      ? `- \`diff.patch\`: the commits since the last review (\`git diff ${range}\`).`
      : `- \`diff.patch\`: the whole diff (\`git diff ${base}...<branch>\`).`,
    `- \`files/\`: ${copied.length} ${delta ? 'file(s) changed since the last review' : 'changed file(s)'} in full version from the branch (same paths as in the repo).`,
  ];
  if (Array.isArray(deltaSection)) lines.push(...deltaSection);
  if (files.trackReply)
    lines.push("- `trackReply.md`: the track's last answer (the report to the orchestrator).");
  if (files.report)
    lines.push("- `trackReport.md`: the track's `track-result.md` (self-review, test run, connections).");
  if (files.handover) lines.push('- `handover.md`: the handover from a PARTIAL track.');
  if (files.mission) lines.push("- `mission.md`: the track's mission (its prompt file).");
  if (files.callers) lines.push('- `callers.md`: callers outside the diff for functions changed by this branch.');
  if (skipped.length)
    lines.push(`- Not included: ${skipped.map((h) => `\`${h.path}\` (${h.reason})`).join(', ')}.`);
  if (migrFolder) {
    lines.push('', '## Changed DB objects', '');
    if (dbObjects.length) for (const d of dbObjects) lines.push(`- ${d}`);
    else lines.push(`- (none in ${migrFolder})`);
  }
  // The test-weakening section (lib/testWeakening.js packageSection), already as lines; null = the check is off.
  if (Array.isArray(testWeakening)) lines.push(...testWeakening);
  // The red-on-base section (lib/redOnBase.js packageSection), as lines; null = the check is off.
  if (Array.isArray(redOnBase)) lines.push(...redOnBase);
  // The flaky gate commands (lib/trackFlaky.js packageSection), as lines; [] or null = none was flaky.
  if (Array.isArray(flaky)) lines.push(...flaky);
  if (Array.isArray(zeroTests)) lines.push(...zeroTests);
  if (Array.isArray(suspicious)) lines.push(...suspicious);
  if (Array.isArray(claims)) lines.push(...claims);
  if (Array.isArray(scopeNotes)) lines.push(...scopeNotes);
  if (Array.isArray(catalog)) lines.push(...catalog);
  if (Array.isArray(preReview)) lines.push(...preReview);
  if (Array.isArray(externalCallers)) lines.push(...externalCallers);
  if (Array.isArray(overrides) && overrides.length) {
    lines.push(
      '',
      '## Owner overrides (do not flag as mission gaps)',
      '',
      "The owner's answers as the queue stored them; they supersede the corresponding points in `mission.md`:",
      ...overrides.map((x) => `- ${x}`),
    );
  }
  if (assumptions)
    lines.push(
      '',
      "## The track's assumptions",
      '',
      'Choices the track made itself. One that decides what the feature does for its users, a public API or file format, deleting data, or a security or legal tradeoff was the owner\'s to make: name it as a MEDIUM finding ("should have asked").',
      '',
      assumptions,
    );
  if (Array.isArray(mergeDanger)) lines.push(...mergeDanger);
  // The reviewers for this task (queueHelpers.reviewersForTask): the fixed ones for the class (the floor), then each
  // helper agent with one line on why it was chosen.
  if (Array.isArray(reviewers)) {
    lines.push('', '## Reviewers', '');
    if (!reviewers.length) lines.push('- (none for this task)');
    for (const x of reviewers)
      lines.push(`- \`${x.type}\`: ${x.step ? `from the task's type${x.blocks === false ? ', does not stop the merge' : ''}` : x.fixed ? 'fixed for the class' : x.signal ? 'review signal' : x.raised ? 'raised for security/batch' : 'helper agent'}. why: ${x.reasons.join(', ')}`);
  }
  lines.push('', '## Diff statistics', '', '```', String(stat ?? '').trimEnd(), '```', '');
  return lines.join('\n');
}

/**
 * The failure classes for the prompt: the given ones, else the project's (its warnings are for the doctor, not the
 * reviewer), else the core list. Never throws: a prompt is never lost over the class list.
 */
function promptClasses(classes) {
  const FC = require('../failureClasses.js');
  if (Array.isArray(classes) && classes.length) return classes;
  try {
    // The main tree's classes, also from a worktree (IN-5 item 3: an ignored docs/queue/ is only there).
    return FC.classesFor(require('../projectRoot.js').roots().main).classes;
  } catch {
    // error-ignored: the core list is the fallback
    return FC.coreClasses();
  }
}

/**
 * REVIEW-BUDGET-1: the reviewer's answer budget, sized by content like the triage budget (queueTriage.js answerBudget).
 * A floor, plus a step per acceptance criterion and checklist point, rounded to the nearest 100, under a cap. The
 * reviewer agent files say "the budget in your prompt", so this number is the one that counts.
 */
const REVIEW_BUDGET = Object.freeze({ floor: 1500, perPoint: 150, cap: 3000 });
/** Floors of their own: the light reviewer answers short, the area reviewer long (their agent files). */
const REVIEW_FLOORS = Object.freeze({ 'reviewer-light': 800, 'reviewer-area': 3000 });

/** The answer budget in characters for `points` criteria and checklist points. Never under the floor. */
function reviewerBudget(points, { floor = REVIEW_BUDGET.floor } = {}) {
  const n = Math.max(0, Math.floor(Number(points)) || 0);
  const cap = Math.max(REVIEW_BUDGET.cap, floor);
  const raw = Math.round((floor + n * REVIEW_BUDGET.perPoint) / 100) * 100;
  return Math.min(cap, Math.max(floor, raw));
}

/** A checklist point in the mission: `- [ ] ...` or `- [x] ...` (also `*`). */
const CHECKLIST_RE = /^\s*[-*]\s+\[[ xX]\]\s+\S/;
/**
 * The mission template's own delivery checklist ("Before you deliver"), the same on every track: not counted, or every
 * review would get the same raised budget. Only the task's own checklist points count.
 */
const GENERIC_CHECKLIST = /^Before you deliver\b/i;

/**
 * Does the main reviewer answer the acceptance criteria? On every class when it is on the delivery's list (`reviewers`, the
 * types). A caller without the list gets the class's answer: yes on D and D+, where it is a fixed reviewer.
 */
const mainChecksCriteria = (o, reviewers = null) => (Array.isArray(reviewers) ? reviewers.includes('reviewer') : o?.class === 'D' || o?.class === 'D+');
/** Does this reviewer answer the acceptance criteria one by one? reviewer-gap always, the main one by mainChecksCriteria. */
const checksCriteria = (o, type, reviewers) => type === 'reviewer-gap' || (type === 'reviewer' && mainChecksCriteria(o, reviewers));

/**
 * The criteria lines of a prompt (doneCheck.gapCriteriaBlock), [] when the reviewer is not asked or there are none.
 * Where two reviewers answer them, both name the ID in the finding, so the finding log can tell that a NOT MET is the
 * same one (reviewItems.js gapOnly).
 */
function criteriaLines(o, type, queue, reviewers) {
  const block = checksCriteria(o, type, reviewers) ? require('../doneCheck.js').gapCriteriaBlock(o, queue) : null;
  if (!block) return [];
  return [block, ...(mainChecksCriteria(o, reviewers) ? ['Start the sentence of a NOT MET finding with its ID in brackets, for example `[A1] <what is missing>`.'] : [])];
}

/**
 * What the reviewer has to answer point by point. criteria: the acceptance lines of a reviewer that checks them
 * (checksCriteria: the criteria, the done command and the folded parts' ones, as doneCheck.gapCriteriaBlock lists
 * them); checks: the mission's checklist points, for every reviewer. `missionText` is the mission as the track had it
 * (null = no checklist counted). `reviewers`: the types on the delivery's list (mainChecksCriteria).
 */
function reviewPoints({ o, type, queue = null, missionText = null, reviewers = null }) {
  let criteria = 0;
  if (checksCriteria(o, type, reviewers)) {
    const DC = require('../doneCheck.js');
    const hasDone = (x) => (typeof x?.done_when === 'string' && x.done_when.trim() ? 1 : 0);
    criteria = DC.acceptanceList(o).length + hasDone(o);
    for (const p of DC.partCriteria(o, queue)) criteria += p.list.length + (p.doneWhen ? 1 : 0); // as gapCriteriaBlock lists them
  }
  let checks = 0;
  let generic = false;
  for (const l of typeof missionText === 'string' ? missionText.split(/\r?\n/) : []) {
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) generic = GENERIC_CHECKLIST.test(h[1]);
    else if (!generic && CHECKLIST_RE.test(l)) checks++;
  }
  return { criteria, checks };
}

/** Lines that define a function, a class or a method (JS/TS first; `def` for Python). Group 1 is the name. */
const DEFINES = [
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /\bclass\s+([A-Za-z_$][\w$]*)/,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
  /^\s*def\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*(?:(?:public|private|protected|static|async)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/,
];
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'function']);

function definedName(text) {
  for (const re of DEFINES) {
    const m = re.exec(text);
    if (m && !NOT_NAMES.has(m[1])) return m[1];
  }
  return null;
}

/**
 * The functions a diff changed, from its hunks: the enclosing function git puts after each `@@ ... @@` (where the hunk
 * starts), and each function, class or method an added line defines (its own line). Deleted files are left out (no
 * code to read). Untrusted text: only parsed, never run. At most `max` entries, in diff order, one per file and name.
 * @returns {{ file: string, line: number, name: string }[]}
 */
function changedFunctions(patch, { max = 20 } = {}) {
  const out = [];
  const seen = new Set();
  const add = (file, line, name) => {
    const key = `${file}\0${name}`;
    if (!file || !name || seen.has(key) || out.length >= max) return;
    seen.add(key);
    out.push({ file, line, name });
  };
  let file = null;
  let line = 0;
  for (const raw of String(patch ?? '').split(/\r?\n/)) {
    if (out.length >= max) break;
    if (raw.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      continue;
    }
    if (raw.startsWith('--- ')) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      if (file) add(file, line, definedName(hunk[2]));
      continue;
    }
    if (!file || !line) continue;
    if (raw.startsWith('+')) {
      add(file, line, definedName(raw.slice(1)));
      line++;
    } else if (raw.startsWith(' ')) line++;
  }
  return out;
}

/** reviewer-security's on-demand reference (plugin/docs/reviewer-web-checkpoints.md), absolute in this plugin copy. */
const PLUGIN_DIR = require('node:path').resolve(__dirname, '..', '..', '..', '..');
const WEB_CHECKPOINTS = require('node:path').join(PLUGIN_DIR, 'docs', 'reviewer-web-checkpoints.md');

/**
 * CTX-SLIM-5: the finding contract (lib/findingLine.js contractLines) a reviewer start carries once. The plugin's own
 * reviewer agent files carry the contract with the core classes (agentFiles.test.ts holds them to it), so their prompt
 * leaves it out; a reviewer type without such a file (a custom helper in the project's .claude/agents/) still gets the
 * whole contract in its prompt. When the project's class list differs from the core one, the plugin reviewers get only
 * the class line, marked as replacing the list in their agent file.
 * @param {string} type the reviewer agent type
 * @param {object[]} classes the classes for the prompt (promptClasses)
 * @param {boolean} [custom] the reviewer is a project agent (queueHelpers reviewersForTask custom: true): it is started
 *   from the project's .claude/agents/, never from the plugin file of the same name, so it gets the whole contract
 * @returns {string[]}
 */
function contractPromptLines(type, classes, custom = false) {
  if (custom) return require('../findingLine.js').contractLines(classes);
  let agentText = '';
  try {
    const file = require('node:path').join(PLUGIN_DIR, 'agents', `${String(type).replace(/[^\w-]/g, '')}.md`);
    agentText = require('node:fs').readFileSync(file, 'utf8').replace(/\r?\n\s*/g, ' ');
  } catch {
    // error-ignored: no plugin agent file for this type, so the prompt carries the whole contract below
  }
  return contractForAgentText(agentText, classes);
}

/**
 * The contract lines a prompt adds for an agent file's text (newlines folded to spaces): the whole contract when the
 * text is empty or lacks a core contract line, else nothing, or the project's class line when it differs from the core.
 * @param {string} agentText the agent file, folded
 * @param {object[]} classes the classes for the prompt
 * @returns {string[]}
 */
function contractForAgentText(agentText, classes) {
  const FL = require('../findingLine.js');
  const FC = require('../failureClasses.js');
  if (!agentText || !FL.contractLines().every((l) => agentText.includes(l))) return FL.contractLines(classes);
  const line = FC.promptLine(classes);
  if (line === FC.promptLine()) return [];
  return [`This project's failure classes replace the Classes list in your agent file: ${line.replace(/^Classes: /, '')}`];
}

/** The delta prompt line that names the changed functions (changedFunctions); null when there are none. */
function changedFunctionsLine(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return (
    `This round's commits changed: ${list.map((f) => `\`${f.name}\` (${f.file}:${f.line})`).join(', ')}. ` +
    'Start there, and report only new or unfixed findings.'
  );
}

/**
 * The short reviewer prompt. "track <id>" in the text ties the reviewer's cost to the task. reviewer-gap, and the main
 * reviewer when it is in `reviewers` (the types on the delivery's list; without the list on class D and D+), also get the
 * task's acceptance criteria and done command (criteriaLines). `classes`: the failure
 * classes to list (lib/failureClasses.js); by default the project's own (docs/queue/failure-classes.json), else the core.
 * `missionText`: the track's mission, for its checklist points in the answer budget (reviewerBudget). `diff`: on a
 * delta review, the delta's diff, for the functions the round changed (changedFunctions).
 * `worktree`: the folder of the track's worktree, null when it is gone (FR-185: a reviewer that was not told it ran git
 * checkout in the main folder).
 */
function reviewerPrompt({ o, type, folder, delta = null, classes = null, door = true, catchable = false, queue = null, missionText = null, diff = null, custom = false, worktree = null, reviewers = null }) {
  const sep = String(folder).includes('\\') ? '\\' : '/';
  const points = reviewPoints({ o, type, queue, missionText, reviewers });
  const budget = reviewerBudget(points.criteria + points.checks, { floor: REVIEW_FLOORS[type] ?? REVIEW_BUDGET.floor });
  return [
    `You are ${type} for track ${o.id} (class ${o.class}, branch ${o.branch ?? queueBranch(o.id)}) in the work queue.`,
    `Read the review package: ${folder}${sep}00-package.md first, then diff-index.md and only the diffs${sep} files you need (diff.patch when there is no index), and the files under files${sep} (full version from the`,
    "branch), and the track's answer and report when they are there. Look things up in the rest of the repo only for a concrete",
    `question, with grep -n and excerpts. At most approx. ${type === 'reviewer-light' ? 15 : 40} turns; rather leave the question open in the report.`,
    `${worktree ? `The track's worktree: ${worktree} (read it, change nothing there).` : "The track's worktree is gone: read the branch with git show."} Never run git checkout or git switch in the main folder.`,
    `Your answer is at most approx. ${budget.toLocaleString('en-US')} characters. Do not repeat the package.`,
    // The finding format (lib/findingLine.js): the counts line, then one FINDING line per finding with a class id. Once
    // per reviewer start (CTX-SLIM-5): the plugin's reviewer agent files carry it, so only other types get it here.
    ...contractPromptLines(type, promptClasses(classes), custom),
    // GF-3, review.catchableBy (off by default): one neutral line asking what could have caught each H and M finding.
    // Off: nothing is added, so the prompt is the one from before byte for byte.
    ...(catchable ? [require('../findingLine.js').CATCHABLE_LINE] : []),
    // A delta review after a fix round (lib/deltaReview.js): the package holds only the commits since the last review.
    ...(delta ? [require('../deltaReview.js').reviewerLine(delta)] : []),
    // CTX-SLIM-3: reviewer-security reads its web checkpoints only for a web, URL, HTML, path or parsing diff; the plugin
    // cache sits outside a user project, so a Glob from there cannot find the file: the prompt names its absolute path.
    ...(type === 'reviewer-security' ? [`The web security checkpoints file: ${WEB_CHECKPOINTS}`] : []),
    // REVIEW-BUDGET-1: on a delta review, the functions the round's commits changed (from the delta's diff hunks).
    ...(delta ? [changedFunctionsLine(changedFunctions(diff))].filter(Boolean) : []),
    // The fixed criteria and the done command, one verdict line per criterion: reviewer-gap, and the main reviewer
    // (mainChecksCriteria). FOLD-2b: with the queue, the host's folded parts' criteria too (P<part>.n lines).
    ...criteriaLines(o, type, queue, reviewers),
    // The main reviewer checks the track's door and blast radius (MS-1) and writes its own call; a difference is shown
    // to the owner, never resolved by code, and it is no finding by itself. door false (mergeDanger.show off,
    // lib/doorShow.js): the sentence is left out and one line says so, since the reviewer agent files ask by default.
    ...(type === 'reviewer' || type === 'reviewer-light'
      ? [
          door
            ? 'After the FINDING lines, your own call on two lines: `Door: one-way|two-way` and `Blast radius: <one word>` (00-package.md has the track\'s).'
            : require('../doorShow.js').OFF_REVIEWER,
        ]
      : []),
  ].join('\n');
}

module.exports = {
  parseResult,
  ownerQuestionSection,
  assumptionSection,
  trackQuestion,
  parseFindings,
  reportFindings,
  batchFindings,
  lastAnswer,
  firstUserMessage,
  missionNamesTask,
  mentionsTask,
  taskAgentTypes,
  agentsForTask,
  sumCost,
  costStatistics,
  packageFiles,
  dbObjectsFromDiff,
  reviewPackageIndex,
  missionOverrides,
  reviewerPrompt,
  contractForAgentText,
  reviewerBudget,
  reviewPoints,
  mainChecksCriteria,
  changedFunctions,
};

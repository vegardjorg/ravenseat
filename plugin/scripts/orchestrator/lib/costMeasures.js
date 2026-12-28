// =============================================================
// costMeasures.js: measurements on top of the cost (lib/timeCost.js), so a change in cost can be explained, not only
// seen. See docs/costs.md ("Reading a change in cost") and docs/queue.md ("Cost estimates and calibration").
//
// WHY: in one large project an external spike (thinking tokens per turn two to five times higher for every agent type,
// the orchestrator included, for five days, with the same model, effort and prompts) was found only afterwards, and
// fix rounds were counted inside build cost, so the rise looked like the work got harder. These numbers make both
// visible while it happens:
//   1. PER TURN (perTurn, agentTurnStats): per agent the turns, output per turn, thinking per turn and the Claude Code
//      version. Thinking comes from usage.output_tokens_details.thinking_tokens (timeCost.analyzeTranscript); a
//      transcript without it is UNKNOWN (null), never 0, so older rows do not pull a median down.
//   2. THE WARN AT 2x (turnBaseline, turnWarnings, turnCheck): output or thinking per turn over FACTOR times the agent
//      type's median over the last BASELINE_DAYS days, once at least MIN_N agents of that type are in the baseline.
//      Printed at `set <id> done` and in `ravenseat cost`. A measurement only: it never stops the queue or a track.
//   3. BUILD, REVIEW AND FIX ROUND (costPhases), the rule:
//        - a reviewer type is review;
//        - a label `<id>-r<N>` (or `-round<N>`) is a fix round, unless the task's `resumed` records round N with a
//          reason other than fix (a `context` continuation after a full context or of an adopted track: still build).
//          The track itself is always the bare `<id>` (round 0 in logic/attempt.js labelFor), and every round comes
//          from `ravenseat resume`, so `-r1` is the first fix round, never the track;
//        - any other agent (the bare `<id>`) is build, EXCEPT the growth after the task's first receive (`t_receive`)
//          when the agent had already stopped before it (a done row at or before t_receive): that is the same agent
//          sent back with SendMessage to fix what the review found, one fix round. `ravenseat resume` records such a
//          continuation in `resumed` (mode continue), and then each of those entries is one fix round. When such an
//          entry names the agent and has a time, the split point is its earliest resume time instead of t_receive
//          (a warm fix round is the increase since it was resumed, also when no receive was recorded).
//      Stored as cost.phases { build, review, fix, fix_rounds } and per agent `phase` (and `fix_usd` for the split).
//   4. BY START DATE (weekOverWeek, queueLogic.costStatistics): tasks are grouped by `started`, not by when they
//      finished; spend (the usage events) by its own time.
//   5. THE BREAKDOWN (unknownSources, breakdownLines): the orchestrator session as its own line, and the "unknown"
//      share split by why it could not be attributed.
//   6. EXPECTED AGAINST MEASURED (COST_MEASURES, measureEffects, effectLines): each cost measure's expected effect as
//      data, and the measured median before and after it shipped, "not enough runs yet" under MIN_N on either side.
//   7. BY MODEL (splitBy, splitLines; MODEL-AB-1): per model (or any time log row field) and class the tasks, USD per
//      merged task, fix rounds per task by cause and findings H/M per task; fix rounds and reviewers by their own model.
//   8. NOT MEASURED (usageNotMeasured, measuredQueue, notMeasuredLine; CLW-4): a task run in a client that reports no
//      token use (adapter capabilities.usage false) has an unknown cost, shown as "not measured", never $0.
//
// Pure functions without I/O (8 asks the client registry for its static capabilities; 7 reads the plugin's agent
// definitions once, agentDefinitionEfforts). Must not require queueLogic.js (logic/results.js requires this file). Tested in
// lib/__tests__/costMeasures.test.ts.
// =============================================================
'use strict';

const TK = require('./timeCost.js');

/** The baseline window (days), the minimum agents per type before a median is trusted, and the warning factor. */
const BASELINE_DAYS = 14;
const MIN_N = 5;
const FACTOR = 2;
/** A warning also needs this many tokens per turn over the median (a small type's ratio is noise, not cost). */
const MIN_RISE = 50;
/** `ravenseat cost` compares the agents of the last RECENT_HOURS with the BASELINE_DAYS before them. */
const RECENT_HOURS = 24;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const METRICS = ['output', 'thinking'];

const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const num = (x) => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);

/** Median of the numbers (null for an empty list). */
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 12345 -> "12,345" (fixed locale, so the output does not depend on the machine). */
const fmt = (x) => Math.round(Number(x)).toLocaleString('en-US');
const usd = (x) => `$${Number(x).toFixed(2)}`;

let es;
/** lib/eventStatistics.js, loaded on first use (the shared counter rule, counterStep). */
const ES = () => (es ??= require('./eventStatistics.js'));
let bare;
const bareAgentType = (t) => (bare ??= require('./projectRoot.js').bareAgentType)(t);

// ---- 1. Per turn ------------------------------------------------------------------------------------------------

/**
 * Output and thinking per turn, rounded to whole tokens. Thinking is divided by the turns that reported it
 * (`thinking_turns`), so an agent that ran across a Claude Code update is not diluted by its older turns.
 * @param {{ turns?: number, output?: number, thinking_tokens?: number|null, thinking_turns?: number }} a
 * @returns {{ turns: number, output_per_turn: number|null, thinking_per_turn: number|null }}
 */
function perTurn({ turns, output, thinking_tokens: thinking = null, thinking_turns: thinkingTurns = null } = {}) {
  const n = Math.max(0, num(turns) ?? 0);
  const out = n > 0 ? Math.round((num(output) ?? 0) / n) : null;
  let think = null;
  if (num(thinking) != null) {
    const d = (num(thinkingTurns) ?? 0) > 0 ? num(thinkingTurns) : n;
    if (d > 0) think = Math.round(num(thinking) / d);
  }
  return { turns: n, output_per_turn: out, thinking_per_turn: think };
}

/**
 * The per-turn numbers per agent from the time log's done rows in [from, to): the LAST row per agent in the window (the
 * rows are cumulative, so it holds the agent's total up to then). Agents without turns, and those in `exclude`, are
 * left out.
 * @returns {{ agent: string, type: string, time: string, turns: number, output_per_turn: number|null,
 *   thinking_per_turn: number|null, version: string|null }[]}
 */
function agentTurnStats(rows, { from = -Infinity, to = Infinity, exclude = null, types = null } = {}) {
  const last = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'done' || !r.tokens) continue;
    const t = Date.parse(r.time);
    if (!(t >= from && t < to)) continue;
    const k = r.agent_id ?? `${r.track ?? '?'}|${r.time}`;
    if (exclude?.has(k)) continue;
    const f = last.get(k);
    if (!f || t >= f.t) last.set(k, { t, r });
  }
  const out = [];
  for (const [agent, { r }] of last) {
    const p = perTurn({
      turns: r.modelTurns,
      output: r.tokens?.output,
      thinking_tokens: r.thinking_tokens,
      thinking_turns: r.thinking_turns,
    });
    if (!p.turns) continue;
    out.push({
      agent,
      type: bareAgentType(r.agent_type) ?? types?.get(agent) ?? 'unknown',
      time: r.time,
      ...p,
      version: typeof r.cc_version === 'string' && r.cc_version ? r.cc_version : null,
    });
  }
  return out;
}

// ---- 2. The baseline and the warning ----------------------------------------------------------------------------

/**
 * The median output and thinking per turn per agent type, with n. A median under `minN` agents is null (no warning
 * from it): a handful of agents says little about what is normal.
 * @returns {Record<string, { output: { n: number, median: number|null }, thinking: { n: number, median: number|null } }>}
 */
function turnBaseline(stats, { minN = MIN_N } = {}) {
  const per = new Map();
  for (const s of stats ?? []) {
    if (!per.has(s.type)) per.set(s.type, { output: [], thinking: [] });
    const p = per.get(s.type);
    if (s.output_per_turn != null) p.output.push(s.output_per_turn);
    if (s.thinking_per_turn != null) p.thinking.push(s.thinking_per_turn);
  }
  const out = {};
  for (const [type, p] of per) {
    out[type] = {};
    for (const m of METRICS)
      out[type][m] = { n: p[m].length, median: p[m].length >= minN ? Math.round(median(p[m])) : null };
  }
  return out;
}

/**
 * The warnings: an item whose output or thinking per turn is over `factor` times its type's baseline median and at
 * least MIN_RISE tokens per turn above it (STATS-MEASURE-1, B7: the ratio alone warned on 16 against 6).
 * @param {{ agent?: string|null, type: string, output_per_turn: number|null, thinking_per_turn: number|null,
 *   version?: string|null }[]} items
 * @returns {{ agent: string|null, type: string, metric: 'output'|'thinking', value: number, median: number, n: number,
 *   ratio: number, version: string|null }[]}
 */
function turnWarnings(items, baseline, { factor = FACTOR } = {}) {
  const out = [];
  for (const x of items ?? []) {
    for (const metric of METRICS) {
      const value = x[`${metric}_per_turn`];
      const base = baseline?.[x.type]?.[metric];
      if (value == null || !(base?.median > 0) || !(value > factor * base.median)) continue;
      // B7: a jump of a few tokens (triage thinking 16 against a median of 6) is a ratio, not a cost; it stays quiet.
      if (!(value - base.median >= MIN_RISE)) continue;
      out.push({
        agent: x.agent ?? null,
        type: x.type,
        metric,
        value,
        median: base.median,
        n: base.n,
        ratio: round1(value / base.median),
        version: x.version ?? null,
      });
    }
  }
  return out;
}

/** The WARN lines (empty without warnings). */
function turnWarningLines(warnings, { days = BASELINE_DAYS } = {}) {
  if (!warnings?.length) return [];
  const lines = warnings.map(
    (w) =>
      `WARN: ${w.type}${w.agent ? ` ${w.agent}` : ''} ${w.metric} per turn ${fmt(w.value)} is ${w.ratio}x its ${days}-day ` +
      `median ${fmt(w.median)} (n ${w.n})${w.version ? `, Claude Code ${w.version}` : ''}: measurement only, the queue goes on.`,
  );
  lines.push(
    '  The same jump for several agent types at once points outside the work (the model or the Claude Code version): ' +
      'see "Per turn" in ravenseat cost.',
  );
  return lines;
}

/**
 * For `ravenseat cost`: per agent type the median per turn of the agents in the last `recentHours` against the
 * baseline of the `days` before them (those agents left out of it), the warnings, and the Claude Code versions the
 * recent agents ended on.
 */
function turnCheck(rows, { now = Date.now(), recentHours = RECENT_HOURS, days = BASELINE_DAYS, minN = MIN_N, factor = FACTOR } = {}) {
  const recentFrom = now - recentHours * 3_600_000;
  const recent = agentTurnStats(rows, { from: recentFrom, to: now });
  const exclude = new Set(recent.map((s) => s.agent));
  const baseline = turnBaseline(agentTurnStats(rows, { from: recentFrom - days * DAY_MS, to: recentFrom, exclude }), { minN });
  const types = new Map();
  for (const s of recent) {
    if (!types.has(s.type)) types.set(s.type, []);
    types.get(s.type).push(s);
  }
  const med = (xs) => (xs.length ? Math.round(median(xs)) : null);
  const perType = [...types.entries()]
    .map(([type, list]) => ({
      type,
      recent: {
        n: list.length,
        output: med(list.map((s) => s.output_per_turn).filter((x) => x != null)),
        thinking: med(list.map((s) => s.thinking_per_turn).filter((x) => x != null)),
      },
      baseline: baseline[type] ?? { output: { n: 0, median: null }, thinking: { n: 0, median: null } },
    }))
    .sort((a, b) => b.recent.n - a.recent.n || a.type.localeCompare(b.type));
  const warnings = turnWarnings(
    perType.map((p) => ({ type: p.type, output_per_turn: p.recent.output, thinking_per_turn: p.recent.thinking })),
    baseline,
    { factor },
  );
  const versions = new Map();
  for (const s of recent) if (s.version) versions.set(s.version, (versions.get(s.version) ?? 0) + 1);
  return {
    recent_hours: recentHours,
    days,
    perType,
    warnings,
    versions: [...versions.entries()]
      .map(([version, agents]) => ({ version, agents }))
      .sort((a, b) => b.agents - a.agents || a.version.localeCompare(b.version)),
  };
}

/** The "Per turn" lines for `ravenseat cost`. */
function turnCheckLines(c) {
  const head = `Per turn (median per agent type, the last ${c.recent_hours} h against the ${c.days} days before; n = agents):`;
  if (!c.perType.length) return [`${head} no agent finished in the last ${c.recent_hours} h.`];
  const v = (x) => (x == null ? '?' : fmt(x));
  const base = (b) => (b.median == null ? `? (n ${b.n}, too few)` : `${fmt(b.median)} (n ${b.n})`);
  const out = [head];
  for (const p of c.perType)
    out.push(
      `  ${p.type.padEnd(18)} output ${v(p.recent.output)} (n ${p.recent.n}) vs ${base(p.baseline.output)}` +
        `   thinking ${v(p.recent.thinking)} vs ${base(p.baseline.thinking)}`,
    );
  for (const l of turnWarningLines(c.warnings, { days: c.days })) out.push(`  ${l}`);
  if (c.versions.length)
    out.push(`  Claude Code in the last ${c.recent_hours} h: ${c.versions.map((x) => `${x.version} (${x.agents})`).join(', ')}`);
  return out;
}

// ---- 3. Build, review and fix round -------------------------------------------------------------------------------

/** The cumulative cost of the agent's last done row at or before `time`, or null when it has none (or no time). */
function costBefore(rows, agent, time) {
  const limit = Date.parse(time ?? '');
  if (!Number.isFinite(limit)) return null;
  let best = null;
  for (const r of rows ?? []) {
    if (r?.event !== 'done' || !r.tokens || r.agent_id !== agent) continue;
    const t = Date.parse(r.time);
    if (!(t <= limit)) continue;
    if (!best || t >= best.t) best = { t, r };
  }
  return best ? TK.costOf(best.r) : null;
}

/**
 * The task's cost split into build, review and fix round (the rule is at the top of this file).
 * @param {{ taskId: string, agents: { agent: string, type: string, usd: number, track?: string|null }[],
 *   resumed?: { round: number, reason: string, mode?: string, agent?: string, time?: string }[],
 *   tReceive?: string|null, rows?: object[],
 *   isReviewer: (type: string) => boolean }} input
 * @returns {{ phases: { build: number, review: number, fix: number, fix_rounds: number },
 *   perAgent: Record<string, { phase: 'build'|'review'|'fix', fix_usd?: number }> }}
 */
function costPhases({ taskId, agents, resumed = [], tReceive = null, rows = [], isReviewer }) {
  const sum = { build: 0, review: 0, fix: 0 };
  const rounds = new Set();
  let continued = false;
  const perAgent = {};
  const reasonOf = new Map((Array.isArray(resumed) ? resumed : []).map((r) => [r?.round, r?.reason]));
  const ofTask = (track) => track != null && TK.taskIdFor(track, (x) => x === taskId) === taskId;
  // agent id -> the earliest time a fix round resumed it warm (ISO string).
  const warmFrom = new Map();
  for (const r of Array.isArray(resumed) ? resumed : []) {
    if (r?.reason !== 'fix' || r?.mode !== 'continue' || !r.agent || !Number.isFinite(Date.parse(r.time ?? ''))) continue;
    const prev = warmFrom.get(r.agent);
    if (prev == null || Date.parse(r.time) < Date.parse(prev)) warmFrom.set(r.agent, r.time);
  }
  for (const a of agents ?? []) {
    const cost = Number(a.usd) || 0;
    if (isReviewer(a.type)) {
      sum.review += cost;
      perAgent[a.agent] = { phase: 'review' };
      continue;
    }
    const n = ofTask(a.track) ? TK.roundOf(a.track) : null;
    if (n != null) {
      const reason = reasonOf.get(n);
      if (reason && reason !== 'fix') {
        sum.build += cost;
        perAgent[a.agent] = { phase: 'build' };
      } else {
        sum.fix += cost;
        rounds.add(n);
        perAgent[a.agent] = { phase: 'fix' };
      }
      continue;
    }
    // The bare track agent: what it used after it was resumed warm (`ravenseat resume`, mode continue, naming this
    // agent) is the fix round, from its earliest resume time; without such an entry, what it used after the first
    // receive, having stopped before it, is a SendMessage fix round. The done rows are cumulative: the increase is
    // the cost less the last value at or before that time.
    const before = costBefore(rows, a.agent, warmFrom.get(a.agent)) ?? costBefore(rows, a.agent, tReceive);
    const after = before != null ? round2(Math.max(0, cost - before)) : 0;
    if (after >= 0.01) {
      sum.build += cost - after;
      sum.fix += after;
      continued = true;
      perAgent[a.agent] = { phase: 'build', fix_usd: after };
    } else {
      sum.build += cost;
      perAgent[a.agent] = { phase: 'build' };
    }
  }
  // A fix round `ravenseat resume` ran as a continuation (mode continue: the same agent sent the fix list, no -r<N>
  // agent) is one round each; its cost is the growth above. Without such entries a growth after receive is one round.
  const continuedRounds = (Array.isArray(resumed) ? resumed : [])
    .filter((r) => r?.reason === 'fix' && r?.mode === 'continue' && Number.isFinite(r.round))
    .map((r) => r.round);
  const all = new Set([...rounds, ...continuedRounds]);
  return {
    phases: {
      build: round2(sum.build),
      review: round2(sum.review),
      fix: round2(sum.fix),
      fix_rounds: all.size + (continued && !continuedRounds.length ? 1 : 0),
    },
    perAgent,
  };
}

/** " · build $4.00 review $0.50 fix $2.00 (1 fix round(s))" for the measurement line; empty without phases. */
function phaseText(phases) {
  if (!phases) return '';
  return (
    ` · build ${usd(phases.build)} review ${usd(phases.review)} fix ${usd(phases.fix)}` +
    (phases.fix_rounds ? ` (${phases.fix_rounds} fix round(s))` : '')
  );
}

// ---- 4b. Main transcripts skipped for size ---------------------------------------------------------------------

/**
 * The main session transcripts over the size cap: `ravenseat cost` reads none of them (Turns and tools, Waste), so
 * they are named instead of being dropped silently. Subagent transcripts are counted in the sections' own skip counts.
 * @param {{ file: string, session?: string, main?: boolean, size: number }[]} files  the window's transcript listing
 * @returns {{ session: string, file: string, mib: number }[]}
 */
function skippedForSize(files, maxFile) {
  return (files ?? [])
    .filter((f) => f?.main && Number(f.size) > maxFile)
    .map((f) => ({ session: String(f.session ?? ''), file: f.file, mib: Math.round(f.size / 1024 ** 2) }));
}

/** One line per main transcript skipped for size; none when nothing was skipped. */
function skippedForSizeLines(list, maxFile) {
  if (!list?.length) return [];
  const cap = Math.round(maxFile / 1024 ** 2);
  return [
    `Skipped for size (over ${cap} MiB, not read by Turns and tools or Waste): ${list.length} main transcript(s)`,
    ...list.map((x) => `  ${x.session} (${x.mib} MiB) ${x.file}`),
  ];
}

// ---- 5. The breakdown -------------------------------------------------------------------------------------------

/** Why a usage event belongs to no task, as text. */
const REASON_TEXT = {
  'no-task-id': 'no task id in the mission (the label is the agent id: a helper, Explore or general-purpose agent, or a mission without a prompt file)',
  'not-a-task': 'a label that is no task in the queue or its archive',
  'no-agent-type': 'no agent type in the time log row (the hook got none)',
};

/**
 * The usage events that belong to no task (the "unknown" / "no task" part of the cost), split by why: no agent type,
 * no task id in the mission, or a label that is no queue task. Synthetic model entries (Claude Code's own API error
 * entries) are never priced (timeCost.analyzeTranscript), so they cannot land here.
 * @param {object[]} events timeCost.usageEvents, already in the window
 * @param {{ exists: (id: string) => boolean }} o  is the id a queue task (archive included)?
 * @returns {{ usd: number, agents: number, reasons: { reason: string, text: string, usd: number, agents: number,
 *   types: { type: string, usd: number, agents: number }[] }[] }}
 */
function unknownSources(events, { exists }) {
  const per = new Map();
  const all = new Set();
  let total = 0;
  for (const h of events ?? []) {
    if (h.track && TK.taskIdFor(h.track, exists)) continue;
    const labelIsAgent = !h.track || String(h.agent ?? '').startsWith(String(h.track));
    const reason = h.type === 'unknown' ? 'no-agent-type' : labelIsAgent ? 'no-task-id' : 'not-a-task';
    if (!per.has(reason)) per.set(reason, { usd: 0, agents: new Set(), types: new Map() });
    const p = per.get(reason);
    const u = Number(h.usd) || 0;
    p.usd += u;
    p.agents.add(h.agent);
    const t = p.types.get(h.type) ?? { usd: 0, agents: new Set() };
    t.usd += u;
    t.agents.add(h.agent);
    p.types.set(h.type, t);
    all.add(h.agent);
    total += u;
  }
  return {
    usd: round2(total),
    agents: all.size,
    reasons: [...per.entries()]
      .map(([reason, p]) => ({
        reason,
        text: REASON_TEXT[reason],
        usd: round2(p.usd),
        agents: p.agents.size,
        types: [...p.types.entries()]
          .map(([type, t]) => ({ type, usd: round2(t.usd), agents: t.agents.size }))
          .sort((a, b) => b.usd - a.usd || a.type.localeCompare(b.type)),
      }))
      .sort((a, b) => b.usd - a.usd || a.reason.localeCompare(b.reason)),
  };
}

/**
 * The breakdown as one object: the subagent parts (costEstimate.perMergedChange), the orchestrator and other main
 * sessions (eventStatistics.orchestrationOverhead, net of their subagents), the unknown sources and the cost at an
 * assumed price (timeCost.priceFor `known: false`).
 */
function breakdown({ merged, orchestration, unknown, assumedUsd = 0 }) {
  return {
    total_usd: Number(merged?.total_usd) || 0,
    parts: merged?.parts ?? { merged: 0, cancelled: 0, open: 0, unattributed: 0 },
    orchestrator: { usd: Number(orchestration?.usd) || 0, sessions: orchestration?.sessions ?? 0 },
    other_sessions: { usd: Number(orchestration?.other?.usd) || 0, sessions: orchestration?.other?.sessions ?? 0 },
    unknown,
    assumed_usd: round2(assumedUsd),
  };
}

/** The "Where the cost went" lines for `ravenseat cost`. */
function breakdownLines(b, label) {
  const all = b.total_usd + b.orchestrator.usd + b.other_sessions.usd;
  const pct = (x) => (all > 0 ? `${Math.round((x / all) * 100)} %` : '0 %');
  const out = [
    `Where the cost went (${label}): ${usd(all)} measured (subagents from the time log, main sessions from the status line)`,
  ];
  const orch = b.orchestrator.sessions
    ? `orchestrator session(s) ${usd(b.orchestrator.usd)} (${pct(b.orchestrator.usd)}, ${b.orchestrator.sessions} session(s))`
    : 'orchestrator session not recorded (the status line saves it: ravenseat setup --settings)';
  out.push(
    `  merged tasks ${usd(b.parts.merged)} (${pct(b.parts.merged)}), cancelled ${usd(b.parts.cancelled)}, still open ` +
      `${usd(b.parts.open)}, ${orch}` +
      (b.other_sessions.sessions ? `, other main sessions ${usd(b.other_sessions.usd)}` : '') +
      `, unknown ${usd(b.parts.unattributed)} (${pct(b.parts.unattributed)})`,
  );
  for (const r of b.unknown?.reasons ?? [])
    out.push(
      `  unknown: ${r.text ?? REASON_TEXT[r.reason] ?? r.reason}: ${usd(r.usd)}, ${r.agents} agent(s): ` +
        r.types.slice(0, 4).map((t) => `${t.type} ${usd(t.usd)}`).join(', '),
    );
  if (b.assumed_usd > 0)
    out.push(`  priced at an assumed price (a model version with no price of its own; set prices in queue.config.json): ${usd(b.assumed_usd)}`);
  return out;
}

// ---- 4. Week over week ------------------------------------------------------------------------------------------

/**
 * This week (the last 7 days) against the week before: spend by usage time (the usage events), the orchestrator's
 * net cost from `orchestratorUsd(from, to)` (null when not given), and the tasks by START date: how many started, how
 * many of those are done with a measured cost, and their median cost, also per class.
 */
function weekOverWeek({ queue, events = [], now = Date.now(), orchestratorUsd = null }) {
  const tasks = (queue?.tasks ?? []).filter((o) => o?.external !== true);
  const week = (from, to) => {
    const inW = (t) => Number.isFinite(t) && t >= from && t < to;
    const evs = (events ?? []).filter((h) => inW(Date.parse(h.time ?? '')));
    const started = tasks.filter((o) => inW(Date.parse(o.started ?? '')));
    const measured = started.filter((o) => o.status === 'done' && !o.cloud && num(o.cost?.usd) != null);
    const perClass = {};
    for (const o of measured) (perClass[o.class ?? '?'] ??= []).push(Number(o.cost.usd));
    const m = median(measured.map((o) => Number(o.cost.usd)));
    return {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      usd: round2(evs.reduce((s, h) => s + (Number(h.usd) || 0), 0)),
      agents: new Set(evs.map((h) => h.agent)).size,
      orchestrator_usd: typeof orchestratorUsd === 'function' ? round2(Number(orchestratorUsd(from, to)) || 0) : null,
      started: started.length,
      done: measured.length,
      median_usd: m == null ? null : round2(m),
      perClass: Object.entries(perClass)
        .map(([cls, xs]) => ({ class: cls, n: xs.length, median_usd: round2(median(xs)) }))
        .sort((a, b) => a.class.localeCompare(b.class)),
    };
  };
  return { this: week(now - WEEK_MS, now), last: week(now - 2 * WEEK_MS, now - WEEK_MS) };
}

/** The week-over-week lines for `ravenseat cost`. */
function weekLines(w) {
  const change = (a, b) => (a == null || b == null || !(b > 0) ? '?' : `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)} %`);
  const line = (name, x) =>
    `  ${name.padEnd(10)} subagents ${usd(x.usd)} (${x.agents} agent(s))` +
    (x.orchestrator_usd != null ? `, orchestrator ${usd(x.orchestrator_usd)}` : '') +
    `; tasks started n=${x.started}, done n=${x.done}` +
    (x.median_usd != null ? `, median ${usd(x.median_usd)} per done task` : '') +
    (x.perClass.length ? ` (${x.perClass.map((k) => `${k.class} ${usd(k.median_usd)} n=${k.n}`).join(', ')})` : '');
  return [
    'Week over week (spend by usage time; tasks by start date):',
    line('this week', w.this),
    line('last week', w.last),
    `  ${'change'.padEnd(10)} subagents ${change(w.this.usd, w.last.usd)}` +
      (w.this.orchestrator_usd != null ? `, orchestrator ${change(w.this.orchestrator_usd, w.last.orchestrator_usd)}` : '') +
      `, median per done task ${change(w.this.median_usd, w.last.median_usd)}`,
  ];
}

// ---- 6. Expected against measured effect of the cost measures (roadmap 0y Y3) -----------------------------------
//
// WHY: the cost measures below were shipped as design choices ("what they save is not measured yet", docs/costs.md).
// Each now carries its EXPECTED effect as data, and `ravenseat cost` prints the MEASURED effect beside it, so a measure
// that does not deliver can be seen and dropped. The measured effect is the median of the measure's metric for the
// runs in the EFFECT_DAYS days before it shipped against the runs in the EFFECT_DAYS days after (tasks by start date,
// agents by their last done row). With fewer than MIN_N runs on either side it prints "not enough runs yet" and the
// counts, never a number. Before and after is no controlled test: other changes in the same days count too, and the
// two measures of 0.12.0 shipped together. Display only, so no setting (it changes nothing and stops nothing).
//
// A new measure: add a row with its ship date (the CHANGELOG version date), the setting that turns it off (or null),
// one metric from EFFECT_METRICS, and the expected change in percent with where that figure comes from.

/** How many days before and after a measure's ship date are compared. */
const EFFECT_DAYS = 14;

const TRACK_TYPES = new Set(['track', 'track-d']);
const doneTasks = (queue) =>
  (queue?.tasks ?? []).filter((o) => o?.status === 'done' && !o.cloud && o.external !== true && o.cost?.phases);

/**
 * The metrics a measure can name: each gives the samples { t (ms), v } from the queue and the time log.
 * unit 'usd' prints $1.23, 'turns' prints "12 turns".
 */
const EFFECT_METRICS = Object.freeze({
  // USD per fix round: a finished task's fix cost divided by its fix rounds (tasks without a fix round give no sample).
  fix_usd_per_round: {
    unit: 'usd',
    text: 'USD per fix round',
    samples: ({ queue }) =>
      doneTasks(queue)
        .filter((o) => num(o.cost.phases.fix_rounds) > 0 && num(o.cost.phases.fix) != null)
        .map((o) => ({ t: Date.parse(o.started ?? ''), v: Number(o.cost.phases.fix) / Number(o.cost.phases.fix_rounds) })),
  },
  // The review cost of a finished task that had at least one fix round (the first review plus the ones after fixes).
  review_usd_fixed: {
    unit: 'usd',
    text: 'review USD per task with a fix round',
    samples: ({ queue }) =>
      doneTasks(queue)
        .filter((o) => num(o.cost.phases.fix_rounds) > 0 && num(o.cost.phases.review) != null)
        .map((o) => ({ t: Date.parse(o.started ?? ''), v: Number(o.cost.phases.review) })),
  },
  // Model turns per track agent (track and track-d), from the last done row per agent in the time log.
  track_turns: {
    unit: 'turns',
    text: 'turns per track agent',
    samples: ({ rows }) =>
      agentTurnStats(rows)
        .filter((s) => TRACK_TYPES.has(s.type))
        .map((s) => ({ t: Date.parse(s.time), v: s.turns })),
  },
});

/**
 * The cost measures with their expected effect. `expected.change_pct` is the change of the metric's median the measure
 * was meant to give (negative = cheaper); `basis` says where the figure comes from. They are rough targets from the
 * design, not measurements: that is what the measured column is for.
 */
const COST_MEASURES = Object.freeze([
  {
    id: 'fix-continue',
    title: 'A fix round continues the warm agent, else a short fix mission',
    since: '2026-11-13',
    setting: 'fixRound.continueWithinMin',
    metric: 'fix_usd_per_round',
    expected: {
      change_pct: -30,
      basis: 'a rough target from the design: the fix list is read on a cached context instead of the whole build context',
    },
  },
  {
    id: 'delta-review',
    title: 'The review after a fix round reads only the new commits',
    since: '2026-11-13',
    setting: null,
    metric: 'review_usd_fixed',
    expected: {
      change_pct: -20,
      basis: 'a rough target from the design: the second review reads the fix diff, not the whole package',
    },
  },
  {
    id: 'read-outline',
    title: 'A refused whole-file Read lists the file outline',
    since: '2026-11-19',
    setting: 'readGuard.outline',
    metric: 'track_turns',
    expected: {
      change_pct: -2,
      basis: 'a rough target: about one Grep turn saved per refused read, a few per track',
    },
  },
]);

/** Is a setting's value "on"? A number over 0 or true; false, 0, null and the word off are off. */
function settingIsOn(v) {
  if (typeof v === 'number') return v > 0;
  if (typeof v === 'string') return !['off', 'false', '0', ''].includes(v.trim().toLowerCase());
  return v === true;
}

/**
 * Expected against measured per measure.
 * @param {{ measures?: object[], queue?: object, rows?: object[], now?: number, days?: number, minN?: number,
 *   settingOn?: (key: string) => boolean }} x
 * @returns {{ id: string, title: string, since: string, setting: string|null, metric: string, unit: string,
 *   metric_text: string, expected: { change_pct: number, basis: string }, status: 'measured'|'too-few'|'off',
 *   before: { n: number, median: number|null }, after: { n: number, median: number|null }, change_pct: number|null,
 *   days: number, min_n: number }[]}
 */
function measureEffects({
  measures = COST_MEASURES,
  queue = null,
  rows = [],
  now = Date.now(),
  days = EFFECT_DAYS,
  minN = MIN_N,
  settingOn = () => true,
} = {}) {
  const cache = new Map();
  const samplesOf = (metric) => {
    if (!cache.has(metric)) cache.set(metric, EFFECT_METRICS[metric]?.samples({ queue, rows }) ?? []);
    return cache.get(metric);
  };
  return (measures ?? []).map((m) => {
    const def = EFFECT_METRICS[m.metric];
    const since = Date.parse(m.since);
    const side = (from, to) => {
      const vs = samplesOf(m.metric)
        .filter((s) => Number.isFinite(s.t) && s.t >= from && s.t < to && Number.isFinite(s.v))
        .map((s) => s.v);
      const md = median(vs);
      return { n: vs.length, median: md == null ? null : def?.unit === 'usd' ? round2(md) : round1(md) };
    };
    const off = m.setting ? !settingOn(m.setting) : false;
    const before = off ? { n: 0, median: null } : side(since - days * DAY_MS, since);
    const after = off ? { n: 0, median: null } : side(since, Math.min(since + days * DAY_MS, now));
    const enough = before.n >= minN && after.n >= minN && before.median > 0;
    return {
      id: m.id,
      title: m.title,
      since: m.since,
      setting: m.setting ?? null,
      metric: m.metric,
      unit: def?.unit ?? 'usd',
      metric_text: def?.text ?? m.metric,
      expected: m.expected,
      status: off ? 'off' : enough ? 'measured' : 'too-few',
      before,
      after,
      change_pct: enough ? Math.round(((after.median - before.median) / before.median) * 100) : null,
      days,
      min_n: minN,
    };
  });
}

/** The "Cost measures" lines for `ravenseat cost`; empty without measures. */
function effectLines(effects) {
  if (!effects?.length) return [];
  const pct = (x) => `${x > 0 ? '+' : ''}${x} %`;
  const val = (e, v) => (v == null ? '?' : e.unit === 'usd' ? usd(v) : `${round1(v)} turns`);
  const days = effects[0].days;
  const out = [
    `Cost measures, expected against measured (the median in the ${days} days before each measure shipped against ` +
      `the ${days} days after; n = runs):`,
  ];
  for (const e of effects) {
    out.push(`  ${e.title} (since ${e.since}${e.setting ? `, ${e.setting}` : ''})`);
    out.push(`    expected: ${e.metric_text} ${pct(e.expected.change_pct)} (${e.expected.basis})`);
    if (e.status === 'off') out.push(`    measured: off here (${e.setting}), nothing to measure.`);
    else if (e.status === 'too-few')
      out.push(
        `    measured: not enough runs yet (n ${e.before.n} before, ${e.after.n} after; needs ${e.min_n} on each side).`,
      );
    else
      out.push(
        `    measured: ${val(e, e.before.median)} (n ${e.before.n}) -> ${val(e, e.after.median)} (n ${e.after.n}): ` +
          `${pct(e.change_pct)}`,
      );
  }
  out.push(
    '  Before and after, not a controlled test: other changes in the same days count too (measures shipped the same day ' +
      'are measured together).',
  );
  return out;
}

// ---- 6. The orchestrator's own cost split, and cost per agent type (COST-ORCH-1) ---------------------------------
//
// WHY: the orchestrator's cost was one status line figure, so nobody could say whether it went to cache reads of a large
// context, cache writes, expiries or output, nor what a queue pulse costs. The session rows now carry the session's
// own usage from its transcript (lib/eventRows.js usage columns, cumulative, read with timeCost.sessionUsageStep), and
// the agents' done rows an estimated output split. Display only.

/** The orchestrator is above this share of all measured cost (its own + every subagent): the WARN line. */
const ORCH_WARN_PCT = 30;

/** The cumulative usage numbers of a session row, flattened (null when the row has no usage columns). */
function usageNumbers(r) {
  if (num(r?.own_usd) == null) return null;
  const k = r.cost_by_kind ?? {};
  const p = r.pulse ?? {};
  return {
    usd: num(r.own_usd) ?? 0,
    input: num(k.input) ?? 0,
    output: num(k.output) ?? 0,
    cache_read: num(k.cache_read) ?? 0,
    cache_write: num(k.cache_write) ?? 0,
    cache_expiry: num(r.cache_expiry_usd) ?? 0,
    active_s: num(r.active_s) ?? 0,
    turns: num(r.model_turns) ?? 0,
    pulse_turns: num(p.turns) ?? 0,
    pulse_ok_turns: num(p.ok_turns) ?? 0,
    pulse_usd: num(p.usd) ?? 0,
    pulse_ok_usd: num(p.ok_usd) ?? 0,
    tok_input: num(r.tokens?.input) ?? 0,
    tok_output: num(r.tokens?.output) ?? 0,
    tok_cache_read: num(r.tokens?.cache_read) ?? 0,
    tok_cache_5m: num(r.tokens?.cache_written_5m) ?? 0,
    tok_cache_1h: num(r.tokens?.cache_written_1h) ?? 0,
    tok_read_after_5m: num(r.cache_read_after_5m) ?? 0,
  };
}

/**
 * The orchestrator sessions' own cost in [from, to), from the usage columns of their session rows. A session is the
 * orchestrator when any of its rows says so (as eventStatistics.sessionCosts). The columns are cumulative per session:
 * the rows are ordered by `usage_at` (the read the numbers come from; a later row can carry an older read), and the
 * window gets the growth of the rows read in it (eventStatistics.counterStep on the USD: a reset = a new count, its
 * value; a small dip adds nothing). The columns leave out the rows a forked session copied from its source
 * (eventRows.ownLines), so the sum over the sessions counts each turn once. cache_write is net of cache_expiry,
 * so cache_read + cache_write + cache_expiry + output + input = usd.
 * @param {{ rows: object[], events?: object[], from: number, to: number, merged?: number, warnPct?: number }} x
 *   events = timeCost.usageEvents (every subagent's cost, for the share); merged = the merged tasks of the window
 * @returns {{ sessions: number, usd: number, by_kind: { cache_read: number, cache_write: number, cache_expiry: number,
 *   output: number, input: number }, active_h: number, usd_per_active_hour: number|null, merged: number,
 *   usd_per_merged: number|null, agents_usd: number, share_pct: number|null, warn: boolean, warn_pct: number,
 *   turns: number, tokens: { input: number, output: number, cache_read: number, cache_written_5m: number,
 *   cache_written_1h: number, cache_read_after_5m: number },
 *   pulse: { turns: number, ok_turns: number, usd: number, ok_usd: number, usd_per_turn: number|null } }}
 */
function orchestratorSplit({ rows, events = [], from, to, merged = 0, warnPct = ORCH_WARN_PCT }) {
  const inWindow = (t) => Number.isFinite(t) && t >= from && t < to;
  const orch = new Set();
  const per = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'session' || !r.session_id) continue;
    if (r.orchestrator === true) orch.add(r.session_id);
    const n = usageNumbers(r);
    const t = Date.parse(r.usage_at ?? r.time ?? '');
    if (!n || !Number.isFinite(t)) continue;
    if (!per.has(r.session_id)) per.set(r.session_id, []);
    per.get(r.session_id).push({ t, n });
  }
  const keys = Object.keys(usageNumbers({ own_usd: 0 }));
  const sum = Object.fromEntries(keys.map((k) => [k, 0]));
  let sessions = 0;
  for (const [id, list] of per) {
    if (!orch.has(id)) continue;
    list.sort((a, b) => a.t - b.t || a.n.usd - b.n.usd);
    const hwm = Object.fromEntries(keys.map((k) => [k, 0]));
    let seen = false;
    for (const { t, n } of list) {
      // STATS-MEASURE-1 (B1): the USD decides, by the shared rule (eventStatistics.counterStep): a fall to a small share
      // of the high-water mark means the count started over (another transcript for the id) and every number starts
      // over; a small dip adds nothing and keeps every mark (it used to add the whole cumulative value again).
      const { reset } = ES().counterStep(hwm.usd, n.usd);
      for (const k of keys) {
        const growth = reset ? n[k] : Math.max(0, n[k] - hwm[k]);
        if (inWindow(t)) sum[k] += growth;
        hwm[k] = reset ? n[k] : Math.max(hwm[k], n[k]);
      }
      if (inWindow(t)) seen = true;
    }
    if (seen) sessions++;
  }
  const agents = (events ?? [])
    .filter((h) => inWindow(Date.parse(h.time ?? '')))
    .reduce((s, h) => s + (Number(h.usd) || 0), 0);
  const all = sum.usd + agents;
  const share = sessions && all > 0 ? round1((sum.usd / all) * 100) : null;
  const activeH = sum.active_s / 3600;
  return {
    sessions,
    usd: round2(sum.usd),
    by_kind: {
      cache_read: round2(sum.cache_read),
      cache_write: round2(Math.max(0, sum.cache_write - sum.cache_expiry)),
      cache_expiry: round2(sum.cache_expiry),
      output: round2(sum.output),
      input: round2(sum.input),
    },
    active_h: round1(activeH),
    usd_per_active_hour: activeH > 0 ? round2(sum.usd / activeH) : null,
    merged,
    usd_per_merged: merged > 0 && sessions ? round2(sum.usd / merged) : null,
    agents_usd: round2(agents),
    share_pct: share,
    warn: share != null && share > warnPct,
    warn_pct: warnPct,
    turns: sum.turns,
    tokens: {
      input: sum.tok_input,
      output: sum.tok_output,
      cache_read: sum.tok_cache_read,
      cache_written_5m: sum.tok_cache_5m,
      cache_written_1h: sum.tok_cache_1h,
      cache_read_after_5m: sum.tok_read_after_5m,
    },
    pulse: {
      turns: sum.pulse_turns,
      ok_turns: sum.pulse_ok_turns,
      usd: round2(sum.pulse_usd),
      ok_usd: round2(sum.pulse_ok_usd),
      usd_per_turn: sum.pulse_turns > 0 ? round2(sum.pulse_usd / sum.pulse_turns) : null,
    },
  };
}

/** The orchestrator split as text lines for `ravenseat cost` (after the orchestration overhead). */
function orchestratorSplitLines(o, label) {
  if (!o?.sessions)
    return [
      `Orchestrator own cost (${label}): no token columns in its session rows yet (hook-time.mjs reads its transcript at each subagent start and stop).`,
    ];
  const pct = (x) => (o.usd > 0 ? `${Math.round((x / o.usd) * 100)} %` : '0 %');
  const k = o.by_kind;
  const out = [
    `Orchestrator own cost (${label}): ${usd(o.usd)} from its transcript in ${o.sessions} session(s)` +
      (o.usd_per_merged != null ? `, ${usd(o.usd_per_merged)} per merged task (${o.merged})` : '') +
      (o.usd_per_active_hour != null ? `, ${usd(o.usd_per_active_hour)} per active hour (${o.active_h} h)` : ''),
    `  cache read ${usd(k.cache_read)} (${pct(k.cache_read)}), cache write ${usd(k.cache_write)} (${pct(k.cache_write)}), ` +
      `cache expiry ${usd(k.cache_expiry)} (${pct(k.cache_expiry)}), output ${usd(k.output)} (${pct(k.output)}), input ${usd(k.input)}`,
  ];
  if (o.pulse.turns)
    out.push(
      `  pulse turns: ${o.pulse.turns} for ${usd(o.pulse.usd)} (${usd(o.pulse.usd_per_turn)} each, ${pct(o.pulse.usd)} of its cost); ` +
        `${o.pulse.ok_turns} answered only OK for ${usd(o.pulse.ok_usd)}`,
    );
  if (o.warn)
    out.push(
      `  WARN: the orchestrator is ${o.share_pct} % of all measured cost (its own ${usd(o.usd)} + subagents ${usd(o.agents_usd)}), over ${o.warn_pct} %`,
    );
  else if (o.share_pct != null) out.push(`  share: ${o.share_pct} % of all measured cost (warns over ${o.warn_pct} %)`);
  return out;
}

/** USD per token kind of one usage event, each model at its own price (as statisticsSections prices the token mix). */
function eventKinds(h) {
  const by = h?.byModel && typeof h.byModel === 'object' ? Object.entries(h.byModel) : [];
  const parts = by.length ? by.map(([m, v]) => TK.costByKind(v?.tokens, m)) : [TK.costByKind(h?.tokens, h?.model ?? undefined)];
  const out = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  for (const p of parts) for (const key of Object.keys(out)) out[key] += p[key];
  return out;
}

/** An empty per type entry. */
const typeEntry = (type) => ({
  type,
  agents: new Set(),
  usd: 0,
  input_usd: 0,
  cache_read_usd: 0,
  cache_write_usd: 0,
  output_usd: 0,
  output_tokens: 0,
  tokens: { input: 0, cache_read: 0, cache_written_5m: 0, cache_written_1h: 0, cache_read_after_5m: null },
  split: null,
});

/**
 * Cost per agent type in [from, to) from the usage events: USD, and per kind (input, cache read, cache write, output)
 * the USD and the tokens, cache writes by TTL (5 min, 1 h); the cache reads of turns more than 5 min after the previous
 * turn (the reads only a 1 h cache keeps; experiment F-CACHE-TTL-1; null for a type with no row that records it); and
 * the output tokens split into thinking, text and tool arguments (the events with an output_split, from rows written
 * since COST-ORCH-1; an estimate, see timeCost.analyzeTranscript). `orchestrator` (orchestratorSplit's result) adds the
 * orchestrator's own cost as type "orchestrator" when it has sessions in the window. `types` (agentTypesFromQueue) gives
 * the type of an event without one. Sorted by USD, highest first.
 * @returns {{ type: string, agents: number, usd: number, input_usd: number, cache_read_usd: number,
 *   cache_write_usd: number, output_usd: number, output_tokens: number, tokens: { input: number, cache_read: number,
 *   cache_written_5m: number, cache_written_1h: number, cache_read_after_5m: number|null },
 *   split: { thinking: number, text: number, tool_args: number, tokens: number }|null }[]}
 */
function agentTypeCost(events, { from = -Infinity, to = Infinity, orchestrator = null, types = null } = {}) {
  const per = new Map();
  for (const h of events ?? []) {
    const t = Date.parse(h?.time ?? '');
    if (!Number.isFinite(t) || t < from || t >= to) continue;
    // STATS-ROLES-ATTRIB-1: an event without agent_type takes the type the task's cost.agents gives (agentTypesFromQueue).
    const type = (h.type && h.type !== 'unknown' ? h.type : types?.get(h.agent)) ?? 'unknown';
    if (!per.has(type)) per.set(type, typeEntry(type));
    const p = per.get(type);
    p.agents.add(h.agent);
    p.usd += Number(h.usd) || 0;
    const k = eventKinds(h);
    p.input_usd += k.input;
    p.cache_read_usd += k.cache_read;
    p.cache_write_usd += k.cache_write;
    p.output_usd += k.output;
    p.output_tokens += Number(h.tokens?.output) || 0;
    p.tokens.input += Number(h.tokens?.input) || 0;
    p.tokens.cache_read += Number(h.tokens?.cache_read) || 0;
    p.tokens.cache_written_5m += Number(h.tokens?.cache_written_5m) || 0;
    p.tokens.cache_written_1h += Number(h.tokens?.cache_written_1h) || 0;
    if (num(h.cache_read_after_5m) != null) p.tokens.cache_read_after_5m = (p.tokens.cache_read_after_5m ?? 0) + num(h.cache_read_after_5m);
    if (h.output_split) {
      p.split ??= { thinking: 0, text: 0, tool_args: 0, tokens: 0 };
      p.split.thinking += Number(h.output_split.thinking) || 0;
      p.split.text += Number(h.output_split.text) || 0;
      p.split.tool_args += Number(h.output_split.tool_args) || 0;
      p.split.tokens += Number(h.tokens?.output) || 0;
    }
  }
  if (orchestrator?.sessions) {
    const o = orchestrator;
    const p = typeEntry('orchestrator');
    p.sessions = o.sessions; // its "agents" are its sessions
    p.usd = o.usd;
    p.input_usd = o.by_kind.input;
    p.cache_read_usd = o.by_kind.cache_read;
    p.cache_write_usd = o.by_kind.cache_write + o.by_kind.cache_expiry;
    p.output_usd = o.by_kind.output;
    p.output_tokens = o.tokens?.output ?? 0;
    p.tokens = {
      input: o.tokens?.input ?? 0,
      cache_read: o.tokens?.cache_read ?? 0,
      cache_written_5m: o.tokens?.cache_written_5m ?? 0,
      cache_written_1h: o.tokens?.cache_written_1h ?? 0,
      cache_read_after_5m: o.tokens?.cache_read_after_5m ?? null,
    };
    per.set('orchestrator', p);
  }
  return [...per.values()]
    .map((p) => ({
      ...p,
      agents: p.sessions ?? p.agents.size,
      usd: round2(p.usd),
      input_usd: round2(p.input_usd),
      cache_read_usd: round2(p.cache_read_usd),
      cache_write_usd: round2(p.cache_write_usd),
      output_usd: round2(p.output_usd),
    }))
    .sort((a, b) => b.usd - a.usd);
}

/** Tokens in millions with one decimal ("12.3M"), or the plain count under 100k. */
const tok = (x) => (Number(x) >= 1e5 ? `${(Number(x) / 1e6).toFixed(1)}M` : fmt(x));

/**
 * The per agent type lines: per type its USD, cache write and output USD and the output split where it is known, then
 * the tokens and USD of input, cache read (and the share read more than 5 min after the previous turn) and cache write
 * by TTL.
 */
function agentTypeLines(list, label, { max = 12 } = {}) {
  if (!list?.length) return [];
  const pct = (x, all) => (all > 0 ? `${Math.round((x / all) * 100)} %` : '0 %');
  const out = [
    `Cost per agent type (${label}): cache write and output; output split thinking / text / tool arguments (estimated); ` +
      'tokens of input, cache read (after a 5 min gap) and cache write 5m / 1h',
  ];
  for (const p of list.slice(0, max)) {
    const s = p.split;
    const parts = s
      ? (() => {
          const all = s.thinking + s.text + s.tool_args;
          return `  split ${pct(s.thinking, all)} / ${pct(s.text, all)} / ${pct(s.tool_args, all)}`;
        })()
      : '  split not recorded yet';
    out.push(
      `  ${p.type.padEnd(16)} ${usd(p.usd).padEnd(9)} cache write ${usd(p.cache_write_usd)} (${pct(p.cache_write_usd, p.usd)}), ` +
        `output ${usd(p.output_usd)} (${pct(p.output_usd, p.usd)}, ${fmt(p.output_tokens)} tok)${parts}`,
    );
    const t = p.tokens ?? {};
    const late = t.cache_read_after_5m == null ? 'not recorded yet' : `${tok(t.cache_read_after_5m)} (${pct(t.cache_read_after_5m, t.cache_read)})`;
    out.push(
      `  ${''.padEnd(16)} input ${tok(t.input)} ${usd(p.input_usd ?? 0)}, cache read ${tok(t.cache_read)} ${usd(p.cache_read_usd ?? 0)} ` +
        `(after 5 min ${late}), cache write 5m ${tok(t.cache_written_5m)} / 1h ${tok(t.cache_written_1h)} ${usd(p.cache_write_usd)}`,
    );
  }
  return out;
}

// ---- 7. By model (MODEL-AB-1) -------------------------------------------------------------------------------------
// Before a class moves to a cheaper model (or effort, compaction window, cache TTL), the queue must show whether fix
// rounds rise: one extra fix round eats the saving of a cheaper track. So per setting value and class: tasks, USD per
// merged task, fix rounds per task by cause (RES-CAUSE-1, lib/roundCause.js) and review findings H/M per task; then the
// fix rounds by their own setting value (a Sonnet fix round inside an Opus task), and per reviewer type and value the
// findings per review and the defects after merge in the tasks it reviewed (a reviewer that misses things shows there).
// The value is read from each agent's own time log rows (the `model` field, or any row field via `key`), never from
// the config, so a per-task override counts right. Display only. TIMELOG-FIELDS-1: the rows carry `effort`,
// `compaction_window` and `cache_ttl` when known (lib/timeCost.js rowSettings), so `--split effort` has data.

/** The value no row recorded. */
const UNRECORDED = 'unrecorded';

// STATS-ROLES-ATTRIB-1: a value read from a fallback is marked with its source ('row' the row's own field or its one
// byModel model, 'dominant' byModel's model with the most output tokens, 'definition' the agent type's definition), so
// the card can say "inferred"; a row's own value always beats a fallback. 'unrecorded' stays only when no source has it.
const SOURCE_RANK = { dominant: 1, row: 2 };

/**
 * One row's value of `key` and its source, or null. For `model` a row without it falls back to byModel: its one model
 * (source 'row'), else the model with the most output tokens (source 'dominant'; ties by all tokens, then by name).
 * @returns {{ value: string, source: 'row'|'dominant' }|null}
 */
function rowValue(r, key) {
  const v = r?.[key];
  if (v != null && v !== '') return { value: String(v), source: 'row' };
  if (key === 'model' && r?.byModel && typeof r.byModel === 'object') {
    const models = Object.entries(r.byModel);
    if (models.length === 1) return { value: models[0][0], source: 'row' };
    const sum = (t) => Object.values(t ?? {}).reduce((s, x) => s + (Number(x) || 0), 0);
    const best = models
      .map(([m, x]) => ({ m, out: Number(x?.tokens?.output) || 0, all: sum(x?.tokens) }))
      .sort((a, b) => b.out - a.out || b.all - a.all || a.m.localeCompare(b.m))[0];
    if (best) return { value: best.m, source: 'dominant' };
  }
  return null;
}

/**
 * Per agent id its value of `key` (the latest row that records it, a row's own value before a dominant model of a
 * later row), the value's source and its track label, from the time log rows.
 * @returns {Map<string, { value: string|null, source: string|null, track: string|null }>}
 */
function agentSettings(rows, key = 'model') {
  const out = new Map();
  for (const r of rows ?? []) {
    if (!r?.agent_id) continue;
    const p = out.get(r.agent_id) ?? { value: null, source: null, track: null };
    const v = rowValue(r, key);
    if (v != null && SOURCE_RANK[v.source] >= (SOURCE_RANK[p.source] ?? 0)) {
      p.value = v.value;
      p.source = v.source;
    }
    if (r.track) p.track = String(r.track);
    out.set(r.agent_id, p);
  }
  return out;
}

/** The plugin's own agent definitions folder (plugin/agents). */
const PLUGIN_AGENTS = require('node:path').resolve(__dirname, '..', '..', '..', 'agents');
const definitionCache = new Map();

/**
 * The effort each agent definition in `dir` declares (`<name>.md` frontmatter `effort:`, read through
 * timeCost.rowSettings so only a valid level counts), as { name: effort }; read once per folder and cached. A missing
 * folder or an unreadable file gives no entry (the effort then stays unrecorded), never a throw.
 * @param {string} [dir] the plugin's agents folder by default
 * @returns {Record<string, string>}
 */
function agentDefinitionEfforts(dir = PLUGIN_AGENTS) {
  if (definitionCache.has(dir)) return definitionCache.get(dir);
  const fs = require('node:fs');
  const path = require('node:path');
  const out = {};
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    names = []; // error-ignored: no definitions folder means no definition effort; the value stays unrecorded
  }
  for (const f of names) {
    try {
      const effort = TK.rowSettings({ agentText: fs.readFileSync(path.join(dir, f), 'utf8') }).effort;
      if (effort) out[f.slice(0, -3)] = effort;
    } catch {
      // error-ignored: an unreadable definition gives no effort for that type; it stays unrecorded
    }
  }
  definitionCache.set(dir, out);
  return out;
}

/** Per agent id its type in the measured tasks' cost.agents (the fallback for a time log row without agent_type). */
function agentTypesFromQueue(queue) {
  const out = new Map();
  for (const o of queue?.tasks ?? [])
    for (const x of Array.isArray(o?.cost?.agents) ? o.cost.agents : [])
      if (x?.agent && x.type && x.type !== 'unknown') out.set(x.agent, bareAgentType(x.type) ?? String(x.type));
  return out;
}

/**
 * The split by model (or any row setting) and class over the measured tasks (cost.agents, saved at set done), by start
 * date like the per-class lines (`from` in epoch ms).
 * @param {{ queue: object, rows: object[], isReviewer: (type: string) => boolean, key?: string, from?: number|null,
 *   defectsOf?: (task: object) => number }} input  defectsOf: the post-merge defects of a merged task
 *   (eventStatistics.rightFirstTime's definition), 0 when not given.
 */
function splitBy({ queue, rows, isReviewer, key = 'model', from = null, defectsOf = () => 0, definitions = null }) {
  const info = agentSettings(rows, key);
  // STATS-ROLES-ATTRIB-1: effort falls back to what the agent type's definition declares (`definitions`, { type: effort },
  // the plugin's agents/*.md by default); `inferred` counts the values that came from a fallback.
  let defs = definitions;
  const fallback = (type) => {
    if (key !== 'effort' || !type) return null;
    defs ??= agentDefinitionEfforts();
    const v = defs[bareAgentType(String(type))];
    return v ? { value: v, source: 'definition' } : null;
  };
  const settingOf = (x) => {
    const p = info.get(x.agent);
    if (p?.value != null) return { value: p.value, source: p.source };
    return fallback(x.type) ?? { value: UNRECORDED, source: null };
  };
  const valueOf = (x) => settingOf(x).value;
  const inferredOf = (x) => (['dominant', 'definition'].includes(settingOf(x).source) ? 1 : 0);
  const groups = new Map();
  const fixes = new Map();
  const reviewers = new Map();
  for (const o of queue?.tasks ?? []) {
    const agents = Array.isArray(o?.cost?.agents) ? o.cost.agents.filter(Boolean) : null;
    if (!agents?.length || !['done', 'cancelled'].includes(o.status)) continue;
    if (from != null && !(Date.parse(o.started ?? o.done ?? '') >= from)) continue;
    const merged = o.status === 'done';
    // The task's value: its highest-cost build agent (not a reviewer, not a fix round); else any non-reviewer.
    const workers = agents.filter((x) => !isReviewer(x.type));
    const isFix = (x) => x.phase === 'fix' || (TK.roundOf(info.get(x.agent)?.track) ?? 0) > 0;
    const builders = workers.filter((x) => !isFix(x));
    const top = [...(builders.length ? builders : workers)].sort((x, y) => (Number(y.usd) || 0) - (Number(x.usd) || 0))[0];
    const value = top ? valueOf(top) : UNRECORDED;
    const cls = String(o.class ?? '?');
    const gk = `${value}\u0000${cls}`;
    const g = groups.get(gk) ?? { value, class: cls, tasks: 0, inferred: 0, merged: 0, usd: 0, fix_rounds: 0, causes: {}, H: 0, M: 0 };
    g.tasks += 1;
    if (top) g.inferred += inferredOf(top);
    if (merged) g.merged += 1;
    g.usd += Number(o.cost.usd) || agents.reduce((s, x) => s + (Number(x.usd) || 0), 0);
    const resumedFix = (Array.isArray(o.resumed) ? o.resumed : []).filter((r) => r?.reason === 'fix');
    const fixRounds = resumedFix.length || Number(o.cost.phases?.fix_rounds) || 0;
    g.fix_rounds += fixRounds;
    if (resumedFix.length) for (const r of resumedFix) g.causes[r.cause ?? UNRECORDED] = (g.causes[r.cause ?? UNRECORDED] ?? 0) + 1;
    else if (fixRounds) g.causes[UNRECORDED] = (g.causes[UNRECORDED] ?? 0) + fixRounds;
    g.H += Number(o.findings?.H) || 0;
    g.M += Number(o.findings?.M) || 0;
    groups.set(gk, g);
    // Fix rounds by their own value: was another fix round needed after this one?
    const lastFix = Math.max(0, ...resumedFix.map((r) => Number(r.round) || 0));
    for (const x of workers.filter(isFix)) {
      const v = valueOf(x);
      const f = fixes.get(v) ?? { value: v, rounds: 0, inferred: 0, usd: 0, again: 0 };
      const n = TK.roundOf(info.get(x.agent)?.track);
      f.rounds += 1;
      f.inferred += inferredOf(x);
      f.usd += Number(x.usd) || 0;
      if (n != null && lastFix > n) f.again += 1;
      fixes.set(v, f);
    }
    // Reviewers per type and value; the defects after merge count once per task the reviewer type and value saw.
    const seen = new Set();
    for (const x of agents.filter((y) => isReviewer(y.type))) {
      const v = valueOf(x);
      const rk = `${x.type}\u0000${v}`;
      const r = reviewers.get(rk) ?? { type: x.type, value: v, runs: 0, inferred: 0, reviewed: 0, H: 0, M: 0, tasks: 0, defects: 0 };
      r.runs += 1;
      r.inferred += inferredOf(x);
      if (x.findings && typeof x.findings === 'object') {
        r.reviewed += 1;
        r.H += Number(x.findings.H) || 0;
        r.M += Number(x.findings.M) || 0;
      }
      if (merged && !seen.has(rk)) {
        seen.add(rk);
        r.tasks += 1;
        r.defects += Number(defectsOf(o)) || 0;
      }
      reviewers.set(rk, r);
    }
  }
  const per = (x, n) => (n > 0 ? round2(x / n) : null);
  return {
    key,
    groups: [...groups.values()]
      .map((g) => ({
        ...g,
        usd: round2(g.usd),
        usd_per_merged: per(g.usd, g.merged),
        fix_per_task: per(g.fix_rounds, g.tasks),
        h_per_task: per(g.H, g.tasks),
        m_per_task: per(g.M, g.tasks),
      }))
      .sort((x, y) => x.class.localeCompare(y.class) || y.tasks - x.tasks || x.value.localeCompare(y.value)),
    fixRounds: [...fixes.values()]
      .map((f) => ({ ...f, usd: round2(f.usd), usd_per_round: per(f.usd, f.rounds) }))
      .sort((x, y) => y.rounds - x.rounds || x.value.localeCompare(y.value)),
    reviewers: [...reviewers.values()]
      .map((r) => ({
        type: r.type,
        value: r.value,
        runs: r.runs,
        inferred: r.inferred,
        reviewed: r.reviewed,
        H: r.H,
        M: r.M,
        h_per_review: per(r.H, r.reviewed),
        m_per_review: per(r.M, r.reviewed),
        tasks: r.tasks,
        defects: r.defects,
        defects_per_task: per(r.defects, r.tasks),
      }))
      .sort((x, y) => x.type.localeCompare(y.type) || y.runs - x.runs || x.value.localeCompare(y.value)),
  };
}

/** splitBy as lines for `ravenseat cost --by-model` (or `--split <key>`). */
function splitLines(s, label) {
  const name = s.key === 'model' ? 'model' : s.key;
  if (!s.groups?.length) return [`By ${name} and class (${label}): no measured tasks in the window.`];
  const n2 = (x) => (x == null ? '-' : Number(x).toFixed(2));
  const width = Math.min(28, Math.max(10, ...s.groups.map((g) => g.value.length), ...s.reviewers.map((r) => r.value.length)));
  const out = [
    `By ${name} and class (${label}): the ${name} of each task's build agent, read from its own time log rows; ` +
      'USD per merged task is all spend of the group over its merged tasks',
  ];
  for (const g of s.groups) {
    const causes = Object.entries(g.causes).map(([c, k]) => `${c} ${k}`).join(', ');
    out.push(
      `  ${g.value.padEnd(width)} ${g.class.padEnd(2)} ${g.tasks} task(s), ${g.merged} merged, ` +
        `${g.usd_per_merged == null ? 'none merged' : `${usd(g.usd_per_merged)} per merged`}, ` +
        `${n2(g.fix_per_task)} fix round(s) per task${causes ? ` (${causes})` : ''}, H/M per task ${n2(g.h_per_task)}/${n2(g.m_per_task)}`,
    );
  }
  if (s.fixRounds.length) {
    out.push(`Fix rounds by ${name} (the round's own agent; "again" = another fix round followed it):`);
    for (const f of s.fixRounds)
      out.push(`  ${f.value.padEnd(width)} ${f.rounds} round(s), ${usd(f.usd_per_round ?? 0)} per round, again ${f.again}`);
  }
  if (s.reviewers.length) {
    out.push(`Reviewers by type and ${name} (findings per review with a FINDINGS line; defects after merge in the merged tasks it reviewed):`);
    for (const r of s.reviewers)
      out.push(
        `  ${r.type.padEnd(18)} ${r.value.padEnd(width)} ${r.runs} run(s), H/M per review ${n2(r.h_per_review)}/${n2(r.m_per_review)}, ` +
          `${r.defects} defect(s) after merge in ${r.tasks} task(s)`,
      );
  }
  return out;
}

// ---- 8. NOT MEASURED (CLW-4, build plan B7.3) ----------------------------------------------------------------------
// A task run in a client whose adapter reads no token use (capabilities.usage false: a hand-run Codex or Antigravity
// track) has no cost and no agent time here. Summed it came out as $0, and $0 pulled every median and the USD per
// merged change down. Such a task's cost is UNKNOWN: never stored, shown as "not measured", and left out of the cost
// figures, the way a cloud track is. Asked of the adapter's capabilities, never of the client name.

/** The words every cost view uses for such a task. */
const NOT_MEASURED = 'not measured';

/** Does the client report token use (lib/clients/index.js capabilities.usage)? An unknown client id does not. */
const clientUsageCache = new Map();
function clientReportsUsage(id) {
  const key = id ?? '';
  if (!clientUsageCache.has(key)) {
    let usage = false;
    try {
      usage = require('./clients/index.js').clientFor(id).capabilities?.usage === true;
    } catch {
      usage = false; // error-ignored: an unknown client id has no adapter to read its use, so it is not measured
    }
    clientUsageCache.set(key, usage);
  }
  return clientUsageCache.get(key);
}

/**
 * The client a task ran or will run in: for one that started, the client of its last attempt, whatever the task names since
 * (CLIENT-RESTS-1; one a person picked goes by what it names); else its own; a start older than the attempts is history and
 * belongs to source()'s client; a task that never started belongs to the host.
 */
function clientRan(task) {
  const CL = require('./clients/index.js');
  const last = Array.isArray(task.attempts) ? task.attempts.at(-1) : null;
  if (last?.client && (task.started || task.done) && !task.picked_by) return last.client;
  const own = require('./taskFields.js').clientOf(task);
  if (own) return own;
  return last || task.started || task.done ? last?.client || CL.source(null).id : CL.currentHost();
}

/**
 * The client a task ran in when that client reports no token use, else null. `reportsUsage(id)` answers for one client id (default: the adapter's capabilities; tests pass their own).
 * @param {object} task
 * @param {(id: string|null) => boolean} [reportsUsage]
 * @returns {string|null}
 */
function usageNotMeasured(task, reportsUsage = clientReportsUsage) {
  if (!task || typeof task !== 'object') return null;
  const id = clientRan(task);
  return reportsUsage(id) ? null : id;
}

/**
 * CLIENT-USAGE-COST-1: the token use a launched client's own event stream recorded on the task's attempts
 * (attempts[].usage, source 'client-events', CLIENT-EVENTS-1), summed: { input, output, cached, attempts }, or null when
 * no attempt has whole counts. `cached` sums the attempts that know it (null when none does); it is a part of input.
 */
function recordedUsage(task) {
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  let input = 0;
  let output = 0;
  let cached = null;
  let attempts = 0;
  for (const a of Array.isArray(task?.attempts) ? task.attempts : []) {
    const u = a?.usage;
    if (!u || u.source !== 'client-events' || !count(u.input) || !count(u.output)) continue;
    input += u.input;
    output += u.output;
    if (count(u.cached)) cached = (cached ?? 0) + u.cached;
    attempts += 1;
  }
  return attempts ? { input, output, cached, attempts } : null;
}

/** "12,345 input (9,000 cached), 678 output tokens": recorded token counts as text. */
function usageTokensText(u) {
  return `${fmt(u.input)} input${u.cached == null ? '' : ` (${fmt(u.cached)} cached)`}, ${fmt(u.output)} output tokens`;
}

/**
 * "not measured (client codex reports no token use)": the text for one such task. With `usage` (recordedUsage) the
 * tokens the run recorded are named, and the $ stays not measured: there is no price source for that client's models.
 */
function notMeasuredText(client, usage = null) {
  if (usage) return `${NOT_MEASURED} in dollars (client ${client} recorded ${usageTokensText(usage)}; no price source)`;
  return `${NOT_MEASURED} (client ${client} reports no token use)`;
}

/**
 * The queue for the cost figures: the tasks whose client reports no token use are dropped (`drop`, the default: they
 * neither add $0 nor count as a merged change), or kept without their stored cost (`drop: false`: a cost model or a
 * calibration that also reads times). The queue itself is never changed.
 * @returns {{ queue: object, notMeasured: { id: string, class: string|null, status: string|null, started: string|null,
 *   done: string|null, client: string }[] }}
 */
function measuredQueue(queue, { drop = true, reportsUsage = clientReportsUsage } = {}) {
  const tasks = [];
  const notMeasured = [];
  for (const o of queue?.tasks ?? []) {
    const client = usageNotMeasured(o, reportsUsage);
    if (!client) {
      tasks.push(o);
      continue;
    }
    notMeasured.push({ id: o.id, class: o.class ?? null, status: o.status ?? null, started: o.started ?? null, done: o.done ?? null, client, usage: recordedUsage(o) });
    if (drop) continue;
    const { cost: _cost, ...rest } = o;
    tasks.push(rest);
  }
  return { queue: { ...(queue ?? {}), tasks }, notMeasured };
}

/**
 * Did the task start (or, without a start, finish) at or after `since` (ISO)? True without `since`, and true when either
 * time cannot be read: an unmeasured task is listed rather than hidden.
 */
function startedSince(x, since) {
  if (!since) return true;
  const t = Date.parse(x?.started ?? x?.done ?? '');
  const from = Date.parse(since);
  if (!Number.isFinite(t) || !Number.isFinite(from)) return true;
  return t >= from;
}

/**
 * The note above the cost figures for the finished tasks among `notMeasured` (measuredQueue), per client; null when
 * there are none. `since` (ISO) keeps those started (or done) since then, as the cost window does.
 */
function notMeasuredLine(notMeasured, { since = null } = {}) {
  const done = (notMeasured ?? []).filter((x) => x.status === 'done' && startedSince(x, since));
  if (!done.length) return null;
  const per = new Map();
  for (const x of done) per.set(x.client, (per.get(x.client) ?? 0) + 1);
  const clients = [...per].map(([c, n]) => `${c} ${n}`).join(', ');
  // CLIENT-USAGE-COST-1: the tokens their own event streams recorded, summed; still no dollars (no price source).
  const used = done.map((x) => x.usage).filter(Boolean);
  const sum = used.length
    ? {
        input: used.reduce((s, u) => s + u.input, 0),
        output: used.reduce((s, u) => s + u.output, 0),
        cached: used.some((u) => u.cached != null) ? used.reduce((s, u) => s + (u.cached ?? 0), 0) : null,
      }
    : null;
  return (
    `Not measured: ${done.length} task(s) ran in a client that reports no token use (${clients}). ` +
    (sum ? `${used.length} of them recorded ${usageTokensText(sum)} (no price source). ` : '') +
    'Their cost and agent time are unknown, never $0, so they are left out of the figures below.'
  );
}

// ---- Rounds, tokens and rework per task and class (TOKEN-11) -----------------------------------------------------
//
// The unit is one task with all its runs (first track, fix rounds `<id>-r<N>`, continuations, reviewers: the usage events
// of timeCost.usageEvents, attributed by track label). Per task: model rounds (the events' turns), input and output
// tokens, and the rework tokens (all tokens of the events that are fix rounds or continuations, `round` not null, and
// every token of a cancelled or abandoned task) over all its tokens. Per class: n done tasks (a "successful merge"),
// median and p90 of rounds, input and output per merge, the rework share of the class's tokens, and the aborted and
// open tasks beside them. Conflict rounds carry no label of their own in the events, so they are not separated.
// Shared orchestrator cost is not in these figures (see the orchestrator split).

const ABORTED = new Set(['cancelled', 'canceled', 'abandoned', 'aborted']);
const allTokens = (h) => ['input', 'output', 'cache_read', 'cache_written'].reduce((s, k) => s + (Number(h?.tokens?.[k] ?? 0) || 0), 0);

/**
 * Nearest-rank percentile (p in 0..100) of the numbers; null for none. cicd-RV27: the one definition in
 * queueStatistics.js, loaded on first use (it pulls in queueLogic, which ravenseat cost does not need otherwise).
 */
let qsPercentile;
const percentile = (xs, p) => (qsPercentile ??= require('./queueStatistics.js').percentile)(xs, p);

/**
 * @param {{ queue: object, events?: object[] }} x
 * @returns {{ tasks: object[], classes: Record<string, { n: number, aborted: number, open: number, rounds: {median,p90},
 *   input: {median,p90}, output: {median,p90}, corrected: {median,p90}, rework_share: number|null, tokens: number }> }}
 */
function taskEfficiency({ queue, events = [] }) {
  const byId = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  const per = new Map();
  for (const h of events ?? []) {
    const id = h?.track ? TK.taskIdFor(h.track, (x) => byId.has(x)) : null;
    if (!id) continue;
    const t = per.get(id) ?? { id, rounds: 0, input: 0, output: 0, tokens: 0, rework: 0, corrected: 0 };
    const total = allTokens(h);
    t.rounds += Number(h.turns) || 0;
    // COST-CTX-1 (TOKEN-11 bonus 21:23): corrected tool calls = the failed calls the run's row counts (tools.<name>.errors);
    // each failed call is one the agent had to correct or drop.
    for (const v of Object.values(h.tools && typeof h.tools === 'object' ? h.tools : {})) t.corrected += Number(v?.errors) || 0;
    t.input += Number(h.tokens?.input) || 0;
    t.output += Number(h.tokens?.output) || 0;
    t.tokens += total;
    if (h.round != null) t.rework += total;
    per.set(id, t);
  }
  const tasks = [];
  for (const t of per.values()) {
    const o = byId.get(t.id);
    const status = o?.status ?? null;
    const aborted = ABORTED.has(status);
    if (aborted) t.rework = t.tokens;
    tasks.push({ ...t, class: o?.class ?? '?', status, outcome: status === 'done' ? 'merged' : aborted ? 'aborted' : 'open' });
  }
  tasks.sort((a, b) => a.id.localeCompare(b.id));
  const classes = {};
  const stat = (xs) => ({ median: median(xs), p90: percentile(xs, 90) });
  for (const k of [...new Set(tasks.map((t) => t.class))].sort()) {
    const mine = tasks.filter((t) => t.class === k);
    const merged = mine.filter((t) => t.outcome === 'merged');
    const tokens = mine.reduce((s, t) => s + t.tokens, 0);
    classes[k] = {
      n: merged.length,
      aborted: mine.filter((t) => t.outcome === 'aborted').length,
      open: mine.filter((t) => t.outcome === 'open').length,
      rounds: stat(merged.map((t) => t.rounds)),
      input: stat(merged.map((t) => t.input)),
      output: stat(merged.map((t) => t.output)),
      corrected: stat(merged.map((t) => t.corrected)),
      rework_share: tokens ? round1((mine.reduce((s, t) => s + t.rework, 0) / tokens) * 100) : null,
      tokens,
    };
  }
  return { tasks, classes };
}

/** The per-class lines of taskEfficiency for ravenseat cost. */
function taskEfficiencyLines(e, label = '') {
  const ks = Object.keys(e?.classes ?? {});
  if (!ks.length) return [];
  const out = [`Rounds and rework per class${label ? ` (${label})` : ''}: per merged task, all its runs (n = merged; median / p90):`];
  for (const k of ks) {
    const c = e.classes[k];
    const m = (s) => (s.median == null ? '-' : `${fmt(s.median)}/${fmt(s.p90)}`);
    out.push(
      `  ${k.padEnd(2)} n=${String(c.n).padEnd(3)} rounds ${m(c.rounds)}  input ${m(c.input)}  output ${m(c.output)}  corrected calls ${m(c.corrected)}  ` +
        `rework ${c.rework_share == null ? '-' : `${c.rework_share} %`} of ${fmt(c.tokens)} tokens  aborted ${c.aborted}, open ${c.open}`,
    );
  }
  return out;
}

// ---- Waste: orchestrator rounds that only repeat or fix a failed call (TOKEN-11) ----------------------------------
//
// A round is one model request (the assistant rows that share message.id); a tool result pairs with its call by tool id.
// Categories (each round counts in the first that fits, so the total never counts a round twice):
//   ownerRepeat  the round before had every call denied by OWNER FIRST / OWNER ACK; this round, with no text and no
//                human message between, repeats those calls (same tool and command, else same input). The repeat is the waste.
//   waitRestart  a `--wait` call ended with exit 75 (or its notification said so); within WASTE_RESTART_MS the round
//                starts the same command again, with no text. The restart is the waste.
//   pulseExit13  every call of the round is a pulse-check that exited 13 (ACTION shown as a failed call).
//   guardDeny    every call of the round was denied by a guard (PreToolUse hook); `guards` counts the denied calls per guard.
//   guessed      every call of the round failed as an unknown command or a usage error.
// Only counts, ids and lengths are kept, never the text of a message.

const WASTE_RESTART_MS = 60_000;
/** H9 (OWNER FIRST classes) landed 2026-12-13 about 22:30 Norwegian time (21:30 UTC): the first change. */
const WASTE_FIRST_CHANGE_MS = Date.parse('2026-12-13T21:30:00Z');
const WASTE_CATEGORIES = ['ownerRepeat', 'waitRestart', 'pulseExit13', 'guardDeny', 'guessed'];
const WASTE_TEXT = {
  ownerRepeat: 'repeat after an OWNER FIRST/ACK deny',
  waitRestart: 'background --wait restarted after exit 75',
  pulseExit13: 'pulse-check exit 13 (ACTION as a failed call)',
  guardDeny: 'guard denied every call',
  guessed: 'unknown command or usage error',
};
/** The numbers before the first change (plans/token-gjennomgang-2026-12-13.md): the measuring point for TOKEN-2..10. */
const WASTE_BASELINE = Object.freeze({ rounds: 114, cacheRead: 20_501_134, sharePct: 3.4, from: '2026-12-13' });

const OWNER_DENY = /OWNER (?:FIRST|ACK)/;
const GUARD_DENY = /PreToolUse|hook (?:denied|blocked|error)|denied by|blocked by|OWNER (?:FIRST|ACK)|push guard/i;
const GUESSED = /unknown command|unknown subcommand|no such command|\busage:|^use: |unknown option/im;

/** Which guard a deny text names (a short label), else 'other'. */
function guardOf(text) {
  const m = /OWNER (FIRST|ACK)/.exec(text);
  if (m) return `OWNER ${m[1]}`;
  if (/push guard|git push/i.test(text)) return 'push guard';
  if (/command substitution|heredoc|\$\(/i.test(text)) return 'shell shape';
  if (/gate evidence/i.test(text)) return 'gate evidence';
  return 'other';
}

// cicd-RV27: not the same helpers as approvalAsk.callKey (an owner call's folded, sorted words), prepushEvidence.commandOf
// (push.prepush from the config) or allowlistSecrets.commandOf (a permission rule's command): these key a transcript
// tool_use block by its exact tool name and command (or input), so a repeat is the same call verbatim. Named apart so no
// one swaps them.
const toolCallKey = (c) => `${c.name}\u0000${typeof c.input?.command === 'string' ? c.input.command : JSON.stringify(c.input ?? null)}`;
const toolCommandOf = (c) => (typeof c.input?.command === 'string' ? c.input.command : '');

/**
 * Reads one session transcript (an iterable of JSONL lines) and counts the waste rounds. Streams: only the rounds'
 * small records are kept. Pure; never throws on a bad line.
 * WASTE-WINDOW-1: with a window `[from, to)` (ms; either end may be null) every line is still read, so earlier calls,
 * results and exit 75 reports stay context (a repeat whose denied round, or a restart whose exit 75, is before `from` is
 * still recognised), but a round counts (rounds, cacheRead, waste, guards, total) only when its time is in the window,
 * and a wait counts in `waits` only when its exit 75 time is. A round or wait without a time is left out when a window
 * is given. Without a window everything counts, as before.
 * @param {Iterable<string|object>} lines
 * @param {{ from?: number|null, to?: number|null }} [win]
 * @returns {{ rounds, cacheRead, waste: Record<string, { rounds, cacheRead }>, guards: Record<string, number>, total: { rounds, cacheRead } }}
 */
function analyzeWaste(lines, { from = null, to = null } = {}) {
  const windowed = from != null || to != null;
  const inWindow = (t) => !windowed || (Number.isFinite(t) && (from == null || t >= from) && (to == null || t < to));
  const E = require('./clients/claude/entries.js');
  const rounds = new Map(); // message id -> round, in order of first appearance
  const results = new Map(); // tool id -> { isError, text, at }
  const exit75 = new Map(); // tool id -> time of the exit 75 report
  const ids = new Map(); // tool id -> call
  let human = 0;
  let n = 0;
  for (const line of lines ?? []) {
    const raw = typeof line === 'string' ? E.parse(line) : line;
    if (!raw || typeof raw !== 'object') continue;
    const e = E.entry(raw);
    if (e.sidechain) continue;
    if (e.kind === 'assistant' && e.hasMessage && !e.synthetic && e.messageId) {
      let r = rounds.get(e.messageId);
      if (!r) {
        r = { order: n++, at: e.at, human, text: false, calls: [], cacheRead: 0 };
        rounds.set(e.messageId, r);
      }
      if (e.usage && Number.isFinite(Number(e.usage.cacheRead))) r.cacheRead = Number(e.usage.cacheRead);
      for (const p of e.parts ?? []) {
        if (p.kind === 'text' && typeof p.text === 'string' && p.text.trim()) r.text = true;
        if (p.kind === 'tool' && !r.calls.some((c) => c.id === p.id)) {
          const call = { id: p.id, name: p.name, input: p.input, round: r };
          r.calls.push(call);
          ids.set(p.id, call);
        }
      }
    } else if (e.kind === 'user') {
      const res = (e.parts ?? []).filter((p) => p.kind === 'result');
      for (const p of res) results.set(p.id, { isError: p.isError === true, text: E.resultText(p.content), at: e.at });
      if (e.notification) {
        const t = e.text;
        const id = /<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/.exec(t)?.[1];
        if (id && (/exit code 75\b|\(exit 75\)/i.test(t) || /^RUNNING: .* Next: /m.test(t))) exit75.set(id, { at: e.at, bg: true });
      }
      if (!res.length && !e.meta && !e.notification && !e.compactSummary && !E.isSystemMessage(e.text) && e.text.trim()) human++;
    }
  }
  for (const [id, r] of results)
    if (ids.has(id) && !exit75.has(id) && ((r.isError && /exit code 75\b/i.test(r.text)) || /^RUNNING: .* Next: /m.test(r.text))) exit75.set(id, { at: r.at, bg: false });

  const list = [...rounds.values()].sort((a, b) => a.order - b.order);
  const waste = Object.fromEntries(WASTE_CATEGORIES.map((k) => [k, { rounds: 0, cacheRead: 0 }]));
  const guards = {};
  const total = { rounds: 0, cacheRead: 0 };
  const failed = (c) => results.get(c.id)?.isError === true;
  const textOf = (c) => results.get(c.id)?.text ?? '';
  // Finding 4: restarts indexed by call key (key -> sorted exit 75 times), and the timed rounds sorted by time with prefix
  // sums of cache read, so the per-round restart check and the per-wait round count are lookups, not rounds x waits scans.
  const restarts = new Map();
  const timed = list.filter((q) => Number.isFinite(q.at)).sort((a, b) => a.at - b.at);
  const times = timed.map((q) => q.at);
  const prefix = [0];
  for (const q of timed) prefix.push(prefix[prefix.length - 1] + q.cacheRead);
  // The first index whose time is >= t (strict: > t).
  const bound = (xs, t, strict = false) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (strict ? xs[mid] <= t : xs[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // The cost of a wait (the TOKEN-3 measure): the rounds the model ran between the start of a backgrounded --wait and its
  // exit 75 notification, before and after the first change (H9). A foreground exit 75 has no rounds between.
  const waits = { before: { waits: 0, rounds: 0, cacheRead: 0 }, after: { waits: 0, rounds: 0, cacheRead: 0 } };
  for (const [id, x] of exit75) {
    const c = ids.get(id);
    if (!c || !/--wait\b/.test(toolCommandOf(c))) continue;
    if (Number.isFinite(x.at)) {
      const key = toolCallKey(c);
      if (!restarts.has(key)) restarts.set(key, []);
      restarts.get(key).push(x.at);
    }
    if (!inWindow(x.at)) continue;
    const side = Number.isFinite(x.at) && x.at >= WASTE_FIRST_CHANGE_MS ? waits.after : waits.before;
    side.waits++;
    if (x.bg && Number.isFinite(x.at) && Number.isFinite(c.round.at)) {
      const lo = bound(times, c.round.at, true);
      const hi = bound(times, x.at);
      if (hi > lo) {
        side.rounds += hi - lo;
        side.cacheRead += prefix[hi] - prefix[lo];
      }
    }
  }
  for (const xs of restarts.values()) xs.sort((a, b) => a - b);
  const restartedWithin = (r) => {
    const xs = restarts.get(toolCallKey(r.calls[0]));
    if (!xs) return false;
    const i = bound(xs, r.at - WASTE_RESTART_MS);
    return i < xs.length && xs[i] <= r.at;
  };
  let counted = 0;
  let countedCache = 0;
  list.forEach((r, i) => {
    const inside = inWindow(r.at);
    if (inside) {
      counted++;
      countedCache += r.cacheRead;
    }
    if (!inside || !r.calls.length) return;
    if (!r.calls.length) return;
    const prev = i ? list[i - 1] : null;
    let kind = null;
    if (
      prev && !r.text && r.human === prev.human && prev.calls.length &&
      prev.calls.every((c) => failed(c) && OWNER_DENY.test(textOf(c))) &&
      r.calls.every((c) => prev.calls.some((p) => toolCallKey(p) === toolCallKey(c)))
    ) {
      kind = 'ownerRepeat';
    } else if (
      !r.text && r.calls.length === 1 && Number.isFinite(r.at) && restartedWithin(r)
    ) {
      kind = 'waitRestart';
    } else if (r.calls.every((c) => /pulse-check/.test(toolCommandOf(c)) && failed(c) && /exit code 13\b/i.test(textOf(c)))) {
      kind = 'pulseExit13';
    } else if (r.calls.every((c) => failed(c) && GUARD_DENY.test(textOf(c)))) {
      kind = 'guardDeny';
      for (const c of r.calls) {
        const g = guardOf(textOf(c));
        guards[g] = (guards[g] ?? 0) + 1;
      }
    } else if (r.calls.every((c) => failed(c) && GUESSED.test(textOf(c)))) {
      kind = 'guessed';
    }
    if (!kind) return;
    waste[kind].rounds++;
    waste[kind].cacheRead += r.cacheRead;
    total.rounds++;
    total.cacheRead += r.cacheRead;
  });
  return { rounds: counted, cacheRead: countedCache, waste, guards, total, waits };
}

/** Adds the analyses of several sessions into one (the shape of analyzeWaste's result). */
function sumWaste(parts) {
  const out = analyzeWaste([]);
  for (const p of parts ?? []) {
    if (!p) continue;
    out.rounds += p.rounds;
    out.cacheRead += p.cacheRead;
    out.total.rounds += p.total.rounds;
    out.total.cacheRead += p.total.cacheRead;
    for (const k of WASTE_CATEGORIES) {
      out.waste[k].rounds += p.waste[k].rounds;
      out.waste[k].cacheRead += p.waste[k].cacheRead;
    }
    for (const [g, c] of Object.entries(p.guards)) out.guards[g] = (out.guards[g] ?? 0) + c;
    for (const side of ['before', 'after'])
      for (const k of ['waits', 'rounds', 'cacheRead']) out.waits[side][k] += p.waits?.[side]?.[k] ?? 0;
  }
  return out;
}

/**
 * cicd-RV27: the Waste data for ravenseat cost (cli/cost.mjs wasteFor), pure so the wiring is unit tested. Keeps the
 * main session transcripts the status line rows name as the orchestrator, reads each under the size cap and the read
 * budget, and sums them. A transcript over the cap or past the budget, or one that cannot be read, is counted in
 * `skipped` (files, bytes), so the section says the figures leave it out instead of a silent undercount.
 * @param {{ rows?: object[], files?: { file: string, session?: string, main?: boolean, size: number }[],
 *   readLines: (f: { file: string }) => Iterable<string>, maxFile: number, budget: number,
 *   from?: number|null, to?: number|null }} x (from/to: the report window, passed to each analyzeWaste; WASTE-WINDOW-1)
 *   (readLines gets the file entry, so the caller's strict read names `f.file`, as transcriptMetrics.test.ts OPT-11 checks)
 */
function wasteFromTranscripts({ rows, files, readLines, maxFile, budget, from = null, to = null }) {
  const orchestrators = new Set();
  for (const r of rows ?? []) if (r?.event === 'session' && r.orchestrator === true && r.session_id) orchestrators.add(r.session_id);
  const parts = [];
  const skipped = { files: 0, bytes: 0 };
  let bytes = 0;
  for (const f of files ?? []) {
    if (!f?.main || !orchestrators.has(f.session)) continue;
    const size = Number(f.size) || 0;
    if (size > maxFile || bytes + size > budget) {
      skipped.files++;
      skipped.bytes += size;
      continue;
    }
    try {
      parts.push(analyzeWaste(readLines(f), { from, to }));
      bytes += size;
    } catch {
      // error-ignored: an unreadable transcript is left out of the sum and counted as skipped
      skipped.files++;
      skipped.bytes += size;
    }
  }
  return { ...sumWaste(parts), skipped };
}

/** The "Waste" section of ravenseat cost: each category with its rounds and cache read, the share, the baseline. */
function wasteLines(w, label = '') {
  const head = `Waste${label ? ` (${label})` : ''}: orchestrator rounds that repeat or fix a failed call (counts only, no message text):`;
  const leftOut = w?.skipped?.files
    ? `  left out: ${w.skipped.files} orchestrator transcript(s), ${fmt(w.skipped.bytes)} bytes (over the size cap or read budget, or unreadable)`
    : null;
  if (!w || !w.rounds) return leftOut ? [head, leftOut] : [];
  const share = (w.total.rounds / w.rounds) * 100;
  const out = [
    head,
    `  total       ${fmt(w.total.rounds)} of ${fmt(w.rounds)} rounds (${round1(share)} %), cache read ${fmt(w.total.cacheRead)} of ${fmt(w.cacheRead)}`,
  ];
  for (const k of WASTE_CATEGORIES) {
    const x = w.waste[k];
    out.push(`  ${k.padEnd(11)} ${String(x.rounds).padStart(4)} rounds, cache read ${fmt(x.cacheRead)}  (${WASTE_TEXT[k]})`);
  }
  const g = Object.entries(w.guards).sort((a, b) => b[1] - a[1]);
  if (g.length) out.push(`  guard denies: ${g.map(([k, c]) => `${k} ${c}`).join(', ')}`);
  if (leftOut) out.push(leftOut);
  const wb = w.waits?.before;
  const wa = w.waits?.after;
  if (wb && wa && wb.waits + wa.waits)
    out.push(
      `  --wait exit 75, rounds the model ran while it waited: before H9 ${wb.waits} waits, ${wb.rounds} rounds, cache read ${fmt(wb.cacheRead)}; ` +
        `after ${wa.waits} waits, ${wa.rounds} rounds, cache read ${fmt(wa.cacheRead)}`,
    );
  out.push(
    `  baseline ${WASTE_BASELINE.from}: ${WASTE_BASELINE.rounds} rounds, ${fmt(WASTE_BASELINE.cacheRead)} cache read, ${WASTE_BASELINE.sharePct} % of rounds (ownerRepeat and waitRestart only); the first change was H9 (OWNER FIRST classes), 2026-12-13 ~22:30`,
  );
  return out;
}

module.exports = {
  WASTE_CATEGORIES,
  WASTE_BASELINE,
  WASTE_FIRST_CHANGE_MS,
  percentile,
  taskEfficiency,
  taskEfficiencyLines,
  analyzeWaste,
  sumWaste,
  wasteFromTranscripts,
  wasteLines,
  NOT_MEASURED,
  usageNotMeasured,
  recordedUsage,
  notMeasuredText,
  measuredQueue,
  startedSince,
  notMeasuredLine,
  UNRECORDED,
  agentSettings,
  agentDefinitionEfforts,
  agentTypesFromQueue,
  splitBy,
  splitLines,
  ORCH_WARN_PCT,
  orchestratorSplit,
  orchestratorSplitLines,
  agentTypeCost,
  agentTypeLines,
  EFFECT_DAYS,
  EFFECT_METRICS,
  COST_MEASURES,
  settingIsOn,
  measureEffects,
  effectLines,
  BASELINE_DAYS,
  MIN_N,
  FACTOR,
  RECENT_HOURS,
  REASON_TEXT,
  perTurn,
  agentTurnStats,
  turnBaseline,
  turnWarnings,
  turnWarningLines,
  turnCheck,
  turnCheckLines,
  costBefore,
  costPhases,
  skippedForSize,
  skippedForSizeLines,
  phaseText,
  unknownSources,
  breakdown,
  breakdownLines,
  weekOverWeek,
  weekLines,
};

// =============================================================
// findingStats.js: the catch report per stage and source (GF-2, `ravenseat finding stats`, and a short section in the
// board's Statistics tab through lib/statisticsSections.js).
//
// Why: finding log rows carry the stage that caught them (GF-1, lib/findingLog.js STAGES) and the source (caught_by).
// The owner needs to see where problems are caught, which classes only review catches (a gate could catch them for 0
// tokens), what slipped past green track gates, and which gates never catch anything (time spent per catch). The
// figures were all recorded already; this file only counts them.
//
// THE PARTS (stats):
//   - stages and sources: the rows in the window per stage (pipeline order) and per caught_by. A row without a stage
//     (written before GF-1 and not placed by `ravenseat finding stages`) is "unknown", never guessed.
//   - only review: H and M rows from the review or fix-round stage of a task where no earlier stage was red: no finding
//     row of the same task in a stage before review (track-gate, pre-check, merge-gate, test-after-merge, ci), and no red
//     gate_check (receive's own gate run) on the task. Grouped by class: the gate candidates. L rows never count (they are
//     not worth a gate alone). A row without a task cannot be checked and is counted as not visible.
//   - slipped past: rows in the ci, qa or post-merge stage of a task whose gate_check was green (the track's gates on the
//     delivered tip, recorded by receive or merge). The task is cause_task first (a post-merge defect names the merged
//     task), else task. A task the queue does not know, or one without gate_check, cannot be checked.
//   - silent gates: per gate command in the time log's gate rows, the runs, the red runs (catches) and the wall time from
//     `durations`. A command with at least minRuns runs and no red is silent: a candidate to simplify or speed up, never
//     removed automatically. A run marked as reused (`reused: true` on the row, or a list of reused commands) did not run
//     the command, so it is counted in `reused` and never as a silent run. No gate row has that field today; the count
//     is ready for when gate result reuse writes one.
//
// Friction note: read only, 0 tokens, stops nothing, so it has no setting. The window defaults to 30 days (a month is
// long enough for a gate to show it catches something, short enough to follow a change in the gate setup); --days
// changes it per call. minRuns defaults to 5: fewer runs say too little about a gate to call it silent.
// Pure functions without I/O. Tested in lib/__tests__/findingStats.test.ts.
// =============================================================
'use strict';

const { STAGES } = require('./findingLog.js');

const DAY_MS = 86_400_000;
/** The default window in days (see the friction note). */
const DEFAULT_DAYS = 30;
/** The fewest runs before a command with no red counts as silent. */
const SILENT_MIN_RUNS = 5;
/** The stages before review: a red one there means review was not the only catch. */
const EARLY = new Set(STAGES.slice(0, STAGES.indexOf('review')));
const REVIEW_STAGES = new Set(['review', 'fix-round']);
const SLIP_STAGES = ['ci', 'qa', 'post-merge'];

/** The rows whose time is in [from, now]. */
function inWindow(rows, from, now) {
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    const t = Date.parse(r?.time ?? '');
    return Number.isFinite(t) && t >= from && t <= now;
  });
}

/** [{ key, n }] sorted by count, then name. */
function countBy(rows, keyOf, name) {
  const m = new Map();
  for (const r of rows) m.set(keyOf(r), (m.get(keyOf(r)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map(([k, n]) => ({ [name]: k, n }));
}

/** The gate part: per command runs, catches and seconds; reused runs apart. */
function gatePart(gateRows, minRuns) {
  const per = new Map();
  const cmd = (c) => {
    if (!per.has(c)) per.set(c, { command: c, runs: 0, catches: 0, seconds: 0, secondsPerCatch: null, reused: 0 });
    return per.get(c);
  };
  let runs = 0;
  let reusedRuns = 0;
  for (const r of gateRows) {
    if (r?.event !== 'gate') continue;
    const gates = Array.isArray(r.gates) ? r.gates : [];
    const failed = new Set(Array.isArray(r.failed) ? r.failed : []);
    const reusedList = Array.isArray(r.reused) ? new Set(r.reused) : null;
    if (r.reused === true || reusedList?.size) reusedRuns += 1;
    if (r.reused === true) {
      for (const g of gates) cmd(g).reused += 1;
      continue;
    }
    runs += 1;
    for (const g of gates) {
      const c = cmd(g);
      if (reusedList?.has(g)) {
        c.reused += 1;
        continue;
      }
      c.runs += 1;
      if (failed.has(g)) c.catches += 1;
      const s = Number(r.durations?.[g]);
      if (Number.isFinite(s)) c.seconds += s;
    }
  }
  const commands = [...per.values()]
    .map((c) => ({ ...c, seconds: Math.round(c.seconds), secondsPerCatch: c.catches ? Math.round(c.seconds / c.catches) : null }))
    .sort((a, b) => b.seconds - a.seconds || a.command.localeCompare(b.command));
  return { runs, reusedRuns, minRuns, commands, silent: commands.filter((c) => c.runs >= minRuns && c.catches === 0) };
}

/**
 * The catch report (see THE PARTS in the header).
 * @param {{ findings?: object[], gateRows?: object[], tasks?: object[], now?: number, days?: number, minRuns?: number }} o
 *   findings: finding log rows (findingLog.read); gateRows: time log rows (only event gate is read); tasks: queue tasks
 *   (id, gate_check)
 */
function stats({ findings = [], gateRows = [], tasks = [], now = Date.now(), days = DEFAULT_DAYS, minRuns = SILENT_MIN_RUNS } = {}) {
  const span = Number.isFinite(Number(days)) && Number(days) > 0 ? Number(days) : DEFAULT_DAYS;
  const from = now - span * DAY_MS;
  const rows = inWindow(findings, from, now);
  const byTask = new Map((Array.isArray(tasks) ? tasks : []).filter((o) => o?.id).map((o) => [o.id, o]));
  const stageOf = (r) => (STAGES.includes(r.stage) ? r.stage : 'unknown');
  const order = [...STAGES, 'unknown'];
  const stages = countBy(rows, stageOf, 'stage').sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage));

  // Only review: tasks with a red earlier stage (a finding row there, or a red gate_check) are out.
  const earlyRed = new Set(rows.filter((r) => r.task && EARLY.has(r.stage)).map((r) => r.task));
  for (const o of byTask.values()) if (o.gate_check && o.gate_check.ok === false) earlyRed.add(o.id);
  const classes = new Map();
  let onlyRows = 0;
  let reviewWithoutTask = 0;
  for (const r of rows) {
    if (!REVIEW_STAGES.has(r.stage) || (r.severity !== 'H' && r.severity !== 'M')) continue;
    if (!r.task) {
      reviewWithoutTask += 1;
      continue;
    }
    if (earlyRed.has(r.task)) continue;
    onlyRows += 1;
    const k = String(r.class ?? 'other');
    const c = classes.get(k) ?? { class: k, H: 0, M: 0, tasks: [] };
    c[r.severity] += 1;
    if (!c.tasks.includes(r.task)) c.tasks.push(r.task);
    classes.set(k, c);
  }

  // Slipped past: the task (cause_task first) was green at receive.
  const items = [];
  const byStage = Object.fromEntries(SLIP_STAGES.map((s) => [s, 0]));
  let slipUnknownTask = 0;
  for (const r of rows) {
    if (!SLIP_STAGES.includes(r.stage)) continue;
    const task = r.cause_task ?? r.task ?? null;
    const check = task ? byTask.get(task)?.gate_check : null;
    if (!check || typeof check.ok !== 'boolean') {
      slipUnknownTask += 1;
      continue;
    }
    if (check.ok !== true) continue;
    byStage[r.stage] += 1;
    items.push({ id: r.id, stage: r.stage, task, class: r.class ?? 'other', severity: r.severity });
  }

  return {
    days: span,
    from: new Date(from).toISOString(),
    total: rows.length,
    stages,
    sources: countBy(rows, (r) => String(r.caught_by ?? '?'), 'source'),
    onlyReview: {
      rows: onlyRows,
      classes: [...classes.values()].sort((a, b) => b.H + b.M - (a.H + a.M) || b.H - a.H || a.class.localeCompare(b.class)),
    },
    slipped: { rows: items.length, byStage, items },
    gates: gatePart(inWindow(gateRows, from, now), Number.isInteger(minRuns) && minRuns > 0 ? minRuns : SILENT_MIN_RUNS),
    cannotSee: { noStage: rows.filter((r) => stageOf(r) === 'unknown').length, reviewWithoutTask, slipUnknownTask },
  };
}

/**
 * The report as text lines, most useful first. `top` keeps the first lines only (the Statistics tab's short section).
 * @param {ReturnType<typeof stats>} st
 * @param {{ top?: number }} [o]
 */
function lines(st, { top } = {}) {
  const out = [];
  if (!st.total) out.push(`No finding log rows in the last ${st.days} days.`);
  else {
    out.push(`Findings in the last ${st.days} days: ${st.total}. By stage: ${st.stages.map((s) => `${s.stage} ${s.n}`).join(', ')}.`);
    const cls = st.onlyReview.classes.slice(0, 5).map((c) => `${c.class} (H ${c.H}, M ${c.M}; ${c.tasks.length} task(s))`);
    out.push(`Only review caught (gate candidates): ${st.onlyReview.rows} H/M row(s)${cls.length ? `: ${cls.join(', ')}` : ''}.`);
    const slip = st.slipped.items.slice(0, 5).map((x) => `${x.id} ${x.stage} ${x.class} (${x.task})`);
    out.push(`Slipped past green track gates: ${st.slipped.rows}${slip.length ? `: ${slip.join(', ')}` : ''}.`);
  }
  const g = st.gates;
  if (g.silent.length)
    out.push(
      `Silent gates (${g.minRuns}+ runs, never red; simplify or speed up, never removed automatically): ` +
        `${g.silent.slice(0, 5).map((c) => `${c.command}: ${c.runs} runs, ${c.seconds} s`).join('; ')}.`,
    );
  // "none" only when some command has enough runs to judge; otherwise the claim would be empty (seen on the board).
  else if (g.commands.some((c) => c.runs >= g.minRuns))
    out.push(`Silent gates: none (every command with ${g.minRuns}+ runs was red at least once).`);
  else if (g.runs) out.push(`Silent gates: too few runs to tell (no gate command has ${g.minRuns}+ runs yet).`);
  if (st.total) out.push(`By source: ${st.sources.slice(0, 8).map((s) => `${s.source} ${s.n}`).join(', ')}.`);
  const paying = g.commands.filter((c) => c.catches).slice(0, 5);
  if (paying.length) out.push(`Time per catch: ${paying.map((c) => `${c.command} ${c.secondsPerCatch} s (${c.catches} red)`).join('; ')}.`);
  if (g.reusedRuns) out.push(`${g.reusedRuns} gate run(s) reused an earlier result; counted apart, never as silent runs.`);
  const cs = st.cannotSee;
  const blind = [
    cs.noStage ? `${cs.noStage} row(s) without a stage (written before GF-1) shown as unknown, never guessed` : null,
    cs.reviewWithoutTask ? `${cs.reviewWithoutTask} review row(s) without a task` : null,
    cs.slipUnknownTask ? `${cs.slipUnknownTask} late row(s) whose task has no receive gate record` : null,
  ].filter(Boolean);
  if (blind.length) out.push(`Cannot see: ${blind.join('; ')}.`);
  return Number.isInteger(top) && top > 0 ? out.slice(0, top) : out;
}

module.exports = { DEFAULT_DAYS, SILENT_MIN_RUNS, stats, lines };

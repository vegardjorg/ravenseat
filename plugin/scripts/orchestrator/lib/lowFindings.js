// =============================================================
// lowFindings.js: the deferred Low findings nobody has recorded an outcome for, grouped by file and scored.
//
// Why: a Low put in a rest task (`review-item --batch`) was never looked at again as a finding. When the rest task or its
// pack is done, nothing says whether that Low was fixed, so most of them are unknown. This lists them all, whatever the
// state of the rest task, and never guesses: a row is `unknown` until an outcome with evidence is recorded
// (lib/findingLog.js setOutcome). Read only; it changes no row, and the counts always include the recorded ones.
//
// A row's `state` is about its rest task, or the pack that took it (logic/packedHost.js, merged_from): open, finished
// (done or cancelled), or unknown when neither the queue nor the archive has it. It says nothing about the finding.
//
// The score of a file (0 tokens, a starting guess for what to look at first): the highest class weight, plus 2 per extra
// task that hit the file (at most 6), plus 2 when a reviewer wrote that it is still open from an earlier round. It counts
// the rows without an outcome only.
//
// Used by: cli/finding.mjs (`finding lows`). Tested in lib/__tests__/lowFindings.test.ts.
// =============================================================
'use strict';

const { buildPackedIndex, packedHost, packedStatus } = require('./logic/packedHost.js');
const { OUTCOMES } = require('./findingLog.js');

const CLASS_WEIGHTS = Object.freeze({
  'data-loss': 5,
  'secret-leak': 5,
  'access-control': 5,
  injection: 5,
  'security-design': 5,
  'concurrency-order': 3,
  'unchecked-error': 3,
  'null-undefined': 3,
  'contract-drift': 2,
  'config-env': 2,
  'ui-state': 2,
});
const PER_EXTRA_TASK = 2;
const EXTRA_TASKS_MAX = 6;
const STILL_OPEN_POINTS = 2;
/** The group of the rows that name no file. */
const NO_FILE = '-';
/** The groups the text view prints; --json has every one. */
const LINES_MAX = 20;
const FINISHED = new Set(['done', 'cancelled']);

/** A reviewer's words for "I said this before": at the start, or with the round named (not "a dialog still opens"). */
const STILL_OPEN =
  /^\W*still (?:open|unfixed|not fixed)\b|\bstill (?:open|unfixed|not fixed)\b[^.;]{0,30}\b(?:round \d|(?:earlier|previous|prior|last) round)|\bcarried over (?:from|so)\b/i;

const weightOf = (cls) => (Object.hasOwn(CLASS_WEIGHTS, cls) ? CLASS_WEIGHTS[cls] : 1);
const numberOf = (id) => Number(String(id).slice(2)) || 0;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Is the row a Low that was deferred to a rest task? */
const isDeferredLow = (r) => r?.severity === 'L' && r.disposition?.kind === 'batch';

/** The recorded outcome of a row, or `unknown`: never derived from the state of the rest task. */
function outcomeOf(r) {
  if (r.outcome && OUTCOMES.includes(r.outcome.kind)) return { outcome: r.outcome.kind, evidence: r.outcome.evidence ?? null };
  return r.fixed_by ? { outcome: 'fixed', evidence: r.fixed_by } : { outcome: 'unknown', evidence: null };
}

/** The task that holds a rest task's rows now: { state, held_by, held_status }. */
function holderOf(ref, index) {
  // A rest task that is gone may still be named in its pack's merged_from, so it is looked up like a packed one.
  const known = index.byId.get(ref);
  const task = known ?? { id: ref, status: 'cancelled' };
  const host = packedHost(task, [], null, index);
  const status = known || host ? packedStatus(task, [], null, index) : null;
  const state = status == null || status === 'unknown' ? 'unknown' : FINISHED.has(status) ? 'finished' : 'open';
  return { state, held_by: host?.id ?? ref, held_status: status ?? null };
}

function scoreOf(file, rows) {
  if (!rows.length) return 0;
  // Rows without a file share no file, so their tasks say nothing about a place that is hit again.
  const extra = file === NO_FILE ? 0 : new Set(rows.map((r) => r.task).filter(Boolean)).size - 1;
  return (
    Math.max(...rows.map((r) => weightOf(r.class))) +
    Math.min(EXTRA_TASKS_MAX, Math.max(0, extra) * PER_EXTRA_TASK) +
    (rows.some((r) => r.still_open) ? STILL_OPEN_POINTS : 0)
  );
}

/**
 * The deferred Lows, grouped by their first file. By default the ones without a recorded outcome; `all` adds the rest.
 * @param {{ rows: object[], tasks?: object[], all?: boolean }} o  rows from findingLog.read, tasks with the archive
 */
function lowFindings({ rows, tasks = [], all = false }) {
  const index = buildPackedIndex(tasks);
  const recorded = Object.fromEntries(OUTCOMES.map((k) => [k, 0]));
  const states = { open: 0, finished: 0, unknown: 0 };
  const groups = new Map();
  let deferred = 0;
  let unknown = 0;
  for (const r of rows ?? []) {
    if (!isDeferredLow(r)) continue;
    deferred += 1;
    const result = outcomeOf(r);
    const holder = holderOf(r.disposition.ref, index);
    if (result.outcome === 'unknown') {
      unknown += 1;
      states[holder.state] += 1;
    } else {
      recorded[result.outcome] += 1;
      if (!all) continue;
    }
    const files = r.where?.files ?? [];
    const file = files[0] ?? NO_FILE;
    if (!groups.has(file)) groups.set(file, []);
    groups.get(file).push({
      id: r.id,
      time: r.time,
      class: r.class,
      task: r.task ?? null,
      item: r.item ?? null,
      files,
      line: r.where?.line ?? null,
      excerpt: r.excerpt,
      rest_task: r.disposition.ref,
      ...holder,
      still_open: STILL_OPEN.test(String(r.excerpt ?? '')),
      ...result,
    });
  }
  const list = [...groups].map(([file, items]) => {
    const pending = items.filter((x) => x.outcome === 'unknown');
    return {
      file,
      score: scoreOf(file, pending),
      still_open: pending.some((x) => x.still_open),
      tasks: [...new Set(items.map((x) => x.task).filter(Boolean))].sort(byText),
      rows: items.sort((a, b) => numberOf(a.id) - numberOf(b.id)),
    };
  });
  list.sort((a, b) => b.score - a.score || b.rows.length - a.rows.length || byText(a.file, b.file));
  return { deferred, unknown, recorded, states, groups: list };
}

/** The text view: the counts first, then the top files. What is not printed is said, never left out silently. */
function lines(r, cli) {
  const done = Object.entries(r.recorded).filter(([, n]) => n);
  const total = done.reduce((sum, [, n]) => sum + n, 0);
  const out = [
    `${r.deferred} deferred Low finding(s): ${r.unknown} with no recorded outcome (unknown), ${total} recorded` +
      `${total ? ` (${done.map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}.`,
  ];
  if (r.unknown) {
    out.push(
      `Rest task or pack of the unknown ones: ${r.states.open} open, ${r.states.finished} finished, ${r.states.unknown} not found. ` +
        'Finished does not mean fixed.',
    );
  }
  for (const g of r.groups.slice(0, LINES_MAX)) {
    const per = {};
    for (const x of g.rows) per[x.class] = (per[x.class] ?? 0) + 1;
    const classes = Object.entries(per).map(([c, n]) => `${c} ${n}`).join(', ');
    out.push(
      `${String(g.score).padStart(3)}  ${g.file === NO_FILE ? '(no file)' : g.file}: ${g.rows.length} row(s) from ` +
        `${g.tasks.length} task(s); ${classes}${g.still_open ? '; still open from an earlier round' : ''}`,
    );
  }
  const more = r.groups.length - LINES_MAX;
  if (more > 0) out.push(`${more} more file(s): ${cli} finding lows --json has every row.`);
  if (r.unknown) out.push(`Record one: ${cli} finding outcome <F-id> ${OUTCOMES.join('|')} --evidence "..."`);
  return out;
}

module.exports = { CLASS_WEIGHTS, weightOf, numberOf, isDeferredLow, lowFindings, lines };

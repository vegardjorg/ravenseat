// =============================================================
// taskSize.js: task size calibration at add (SIZE-CAL-1).
//
// The fix-round review (owner 10.12, item 11) found that content_min alone does not predict fix rounds: the number
// of owned files does, and tasks whose actual changed lines per content minute came out at 10 or more went to a fix
// round in 58% of cases. So at add a task gets a WARNING (never a refusal) when its content_min is below a floor made
// from its size:
//
//   floor = max(owned files x FILE_MIN, planned lines / LINES_PER_MIN)
//
// and a hint to split when it is too large: over the upper size of its class (lib/logic/batch.js CLASS_MAX), SPLIT_AT
// owned files or more, or more numbered points than a K task should have. One advice per task (ADD-ONE-LINE-1): a task
// that should be split is never also told to raise content_min. The factors are estimates from that review; change them here.
// At merge the actual lines per content minute (diff_lines / content_min) are recorded on the task, so the factors can
// be checked against real outcomes later.
//
// Planned lines: the task's optional `planned_lines` number, otherwise the first "<n> lines" in its title or mission
// text (for example "about 200 lines"). Without either, only the file part of the floor applies.
//
// Pure, no I/O. Used by cli/tasks.mjs (add: addWarnings) and lib/batchMerge.js writeDoneRecord (linesPerContentMin).
// Tested in tests/orchestrator/lib/__tests__/taskSize.test.ts.
// =============================================================

/** Content minutes per owned file (estimate). */
const FILE_MIN = 8;
/** Planned code lines per content minute (estimate). */
const LINES_PER_MIN = 10;
/** At this many owned files the add suggests a split. */
const SPLIT_AT = 7;
/** content_min when the task has none (as queueLogic.estimate and lib/costEstimate.js). */
const DEFAULT_CONTENT_MIN = 30;
/** Actual lines per content minute at or above this went to a fix round in 58% of tasks (fix-round review 10.12). */
const ROUND_RISK_RATE = 10;

const { CLASS_MAX } = require('./logic/batch.js');

const posNum = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** The distinct owned files of a task (text entries only). */
function ownedCount(task) {
  const list = Array.isArray(task?.owned_files) ? task.owned_files : [];
  return new Set(list.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())).size;
}

/**
 * The task's planned code lines: `planned_lines` when it is a positive number, otherwise the first "<n> lines" (also
 * "<n> code lines", "~<n> lines", "1,200 lines") in the title or a text mission. Null when neither says.
 * @returns {number|null}
 */
function plannedLines(task) {
  if (!task || typeof task !== 'object') return null;
  if (posNum(task.planned_lines)) return Math.round(task.planned_lines);
  const text = [task.title, typeof task.mission === 'string' ? task.mission : ''].filter((x) => typeof x === 'string').join('\n');
  const m = text.match(/(?:^|[^\w.,])(\d{1,3}(?:,\d{3})+|\d+)\s+(?:new\s+|code\s+|new\s+code\s+)?lines\b/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return n > 0 ? n : null;
}

/**
 * The content_min floor of a task: max(owned files x FILE_MIN, planned lines / LINES_PER_MIN), rounded up.
 * @returns {{ floor: number, files: number, plannedLines: number|null, byFiles: number, byLines: number }}
 */
function contentFloor(task) {
  const files = ownedCount(task);
  const lines = plannedLines(task);
  const byFiles = files * FILE_MIN;
  const byLines = lines == null ? 0 : Math.ceil(lines / LINES_PER_MIN);
  return { floor: Math.max(byFiles, byLines), files, plannedLines: lines, byFiles, byLines };
}

/**
 * The size check of one task. A D+ task has no file part in its floor: at 8 minutes a file, four files would be over its
 * class, so only SPLIT_AT counts its files.
 * @returns {{ id: string, contentMin: number, estimated: boolean, floor: number, files: number,
 *   plannedLines: number|null, under: boolean, split: boolean }}
 */
function sizeCheck(task) {
  const f = contentFloor(task);
  const estimated = !posNum(task?.content_min);
  const contentMin = estimated ? DEFAULT_CONTENT_MIN : task.content_min;
  const floor = task?.class === 'D+' ? f.byLines : f.floor;
  return {
    id: String(task?.id ?? '(new task)'),
    contentMin,
    estimated,
    floor,
    files: f.files,
    plannedLines: f.plannedLines,
    under: contentMin < floor,
    split: f.files >= SPLIT_AT,
  };
}

/** Why the task is too large for one track, as a list of reasons (empty: it is not). No class sizes in lite mode. */
function tooLargeReasons(task, c, { lite = false, proposal = false, addChecks = true, missionOf = (t) => t.mission } = {}) {
  const out = [];
  const max = lite ? undefined : CLASS_MAX[task.class];
  if (max && c.contentMin > max) out.push(`content_min ${c.contentMin}, the class takes up to ${max}`);
  else if (max && c.floor > max) out.push(`about ${c.floor} min by its ${task.class === 'D+' ? '' : 'files and '}lines, the class takes up to ${max}`);
  if (c.split) out.push(`${c.files} owned files, ${SPLIT_AT} or more`);
  if (!lite && !proposal && addChecks && task.class === 'K' && !require('./ownershipHints.js').mechanicalAdd(task)) {
    const SC = require('./startChecks.js');
    const text = missionOf(task);
    const points = SC.contentPoints(typeof text === 'string' ? text : '');
    if (points > SC.SPLIT_MAX_POINTS) out.push(`${points} numbered content points, over ${SC.SPLIT_MAX_POINTS}`);
  }
  return out;
}

/**
 * The size advice for the tasks of one add, at most one line per task: too large (split it), else a D or D+ without a
 * size, else a content_min below the floor. Never a refusal. External rows (a record, content_min 0 on purpose) are skipped.
 * @param {object[]} tasks
 * @param {{ lite?: boolean, proposal?: boolean, addChecks?: boolean, missionOf?: (t: object) => string, ravenseat?: string }} o
 *   proposal: a track's own proposal, whose missing size and numbered points are for the owner at approval.
 *   addChecks: the setting planChecks.addChecks; false leaves the numbered points out.
 *   missionOf: the mission as text, for the numbered points (default the field).
 * @returns {string[]}
 */
function addWarnings(tasks, { lite = false, proposal = false, addChecks = true, missionOf, ravenseat = 'ravenseat' } = {}) {
  const out = [];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t !== 'object' || t.status === 'external') continue;
    const c = sizeCheck(t);
    const large = tooLargeReasons(t, c, { lite, proposal, addChecks, missionOf });
    if (large.length) {
      out.push(`WARNING: ${c.id}: too large${t.class ? ` for ${t.class}` : ''} (${large.join(' and ')}). Split it into smaller tasks (with depends_on where the order matters): large tasks take more fix rounds. A hint, not a refusal.`);
      continue;
    }
    const unset = c.under || proposal ? null : require('./startChecks.js').sizeNotSetLine(t, { ravenseat });
    if (unset) out.push(unset);
    if (c.under) {
      const parts = t.class === 'D+' ? [] : [`${c.files} owned file${c.files === 1 ? '' : 's'} x ${FILE_MIN}`];
      if (c.plannedLines != null) parts.push(`${c.plannedLines} planned lines / ${LINES_PER_MIN}`);
      const cm = c.estimated ? `content_min ${c.contentMin} (default)` : `content_min ${c.contentMin}`;
      out.push(`WARNING: ${c.id}: ${cm} is below the size floor ${c.floor} (max of ${parts.join(', ')}); consider content_min ${c.floor}. An estimate, not a refusal.`);
    }
  }
  return out;
}

/**
 * Actual changed lines per content minute at merge (diff_lines / content_min, one decimal). Null when either is
 * missing or content_min is not above 0.
 * @returns {number|null}
 */
function linesPerContentMin(task) {
  const lines = task?.diff_lines;
  if (typeof lines !== 'number' || !Number.isFinite(lines) || lines < 0) return null;
  if (!posNum(task?.content_min)) return null;
  return Math.round((lines / task.content_min) * 10) / 10;
}

module.exports = {
  FILE_MIN,
  LINES_PER_MIN,
  SPLIT_AT,
  DEFAULT_CONTENT_MIN,
  ROUND_RISK_RATE,
  ownedCount,
  plannedLines,
  contentFloor,
  sizeCheck,
  addWarnings,
  linesPerContentMin,
};

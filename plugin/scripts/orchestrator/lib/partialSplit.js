// =============================================================
// partialSplit.js: merge.partialSplit, a green partial merge closes the task and splits the unfinished rest into
// <id>-REST (PARTIAL-SPLIT-1).
//
// Why: merge.autoAgreed (lib/autoAgreed.js) merges the finished part of a PARTIAL delivery (partial-auto, or
// --allow-partial by hand), but the task stayed in review with delivered_partial true. Nothing resumed the rest, and
// every task with depends_on on it stayed blocked (14-15.12: SETTINGS-CUT-B, BATCH-S21, CTX-START-1 and KS-S9 sat like
// that for hours). Owner 15.12: split the rest into its own task and close part 1.
//
// With merge.partialSplit on (the default), cli/merge/afterMerge.mjs after a green partial merge:
//   1. adds <id>-REST (or -REST2, ...) in waiting: title "<title> (rest)", a mission with only the open points of the
//      newest report (openPoints), owned_files minus the merged files when the report names the rest, the same
//      project, feature, class, focus stage and priority, split_from <id>. MERGE-NEWEST-RESULT-1 (FR-152, FR-158): never
//      the whole original mission, and no rest task when the newest report has no open point. The newest report decides,
//      not delivered_partial: a merge that ran while the fix round's receive still did read the first round's PARTIAL;
//   2. moves a dependent's depends_on from <id> to the rest only when the report says the rest is required for it (names
//      the dependent's id in the rest text); every other dependent is released by <id>'s done;
//   3. runs `set <id> done` the same way the done step does, so open review items and WIRE items still hold <id> (the
//      done gate is not weakened); only the unfinished work moves.
// Off: today's behaviour (the task stays in review with delivered_partial).
// FIXUSER-6: partialStopText is the merge stop text when partial-auto does not cover a PARTIAL delivery (dialog-free
// way first, --allow-partial last as the owner's choice).
// Pure: no file or process access. Tested in tests/orchestrator/lib/__tests__/partialSplit.test.ts.
// =============================================================
'use strict';

const AA = require('./autoAgreed.js');

/** The time log event of a split. */
const SPLIT_EVENT = 'partial-split';
/** Who adds the rest task (not a task id, so the rest is no agent proposal: lib/logic/questions.js isAgentSource). */
const ADDED_BY = 'ravenseat merge (partial split)';
/** The most text the rest task takes from the report and the handover each (the mission stays readable). */
const MAX_PART = 8000;

/** The task fields the rest carries over as they are: placement, size, priority, checks and the agent setup. */
const CARRY = Object.freeze([
  'domain', 'class', 'project', 'feature', 'value', 'content_min', 'migr_tens', 'priority_bonus', 'priority_reason',
  'priority_set_by', 'critical', 'deadline', 'roadmap', 'plan', 'labels', 'done_when', 'acceptance', 'focus', 'reads',
  'owner_db', 'shared_patch', 'hotspot_patch', 'model', 'effort', 'client', 'max_fix_rounds',
]);

/** Is merge.partialSplit on (default true; only an explicit false turns it off)? */
function on(config) {
  return config?.merge?.partialSplit !== false;
}

/** The first free rest id: <id>-REST, then <id>-REST2, -REST3, ... (taken: ids in the queue and the archive). */
function restId(id, taken = []) {
  const set = new Set([...taken].map(String));
  if (!set.has(`${id}-REST`)) return `${id}-REST`;
  for (let n = 2; ; n++) if (!set.has(`${id}-REST${n}`)) return `${id}-REST${n}`;
}

/** A heading that starts the part of a report about the unfinished work. */
const REST_HEADING = /^(#{1,6})\s*(not done|remaining|rest\b|left to do|what is left|unfinished|open work|todo|to do)/i;

/** The headings of the track's answers: draft-result writes one numbered line per criterion and per bonus line. */
const ACCEPT_HEADING = /^(#{1,6})\s*acceptance\b/i;
const BONUS_HEADING = /^(#{1,6})\s*bonus lines\b/i;
/** A section body that says there is nothing. */
const NOTHING = /^[-*\s]*(none|nothing|n\/a|-)?[.\s]*$/i;

/** Every section whose heading matches, as its lines, up to the next heading of the same or a higher level. */
function sections(text, heading) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = heading.exec(lines[i]);
    if (!m) continue;
    const part = [lines[i]];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const h = /^(#{1,6})\s/.exec(lines[j]);
      if (h && h[1].length <= m[1].length) break;
      part.push(lines[j]);
    }
    out.push(part);
    i = j - 1;
  }
  return out;
}

/**
 * The "Not done" part of a track report: every section under a heading like "Not done", "Remaining" or "Rest". Empty
 * when the report has none, or only ones that say "none".
 */
function restSection(reportText) {
  const parts = sections(reportText, REST_HEADING).filter((p) => !NOTHING.test(p.slice(1).join('\n')));
  return cap(parts.map((p) => p.join('\n').trim()).join('\n\n'));
}

/**
 * The verdict where an answer starts: after a colon (`<criterion>: 2 NOT MET: why`) or first on the line (`3. UNCLEAR`).
 * Else one of the words that are only ever a verdict: PARTIAL, MISSING and TODO are also ordinary words in a criterion.
 */
const ANSWER_VERDICT = /(?::|^(?=[-*\dA]))\s*(?:[-*]\s+)?[*_`]*(?:A?\d+[.):]?\s+)?[*_`]*(NOT MET|MET|PARTIAL|MISSING|UNCLEAR|TODO)(?![\w-])/;
const ANY_VERDICT = /\b(NOT MET|MET|UNCLEAR)\b/;

/**
 * The answers under a heading: { n (the number the line gives, else its place), text (wrapped lines joined on), verdict
 * (null when it names none) }. Null when the report has no such section.
 */
function answersUnder(text, heading) {
  const found = sections(text, heading);
  if (!found.length) return null;
  const items = [];
  for (const line of found.flatMap((p) => p.slice(1))) {
    if (!line.trim() || /^#{1,6}\s/.test(line)) continue;
    if (/^ ?(?:[-*]\s+|\**A?\d+[.):]\s)/.test(line) || !items.length) items.push(line.trim());
    else items[items.length - 1] += `\n   ${line.trim()}`;
  }
  return items
    .filter((t) => !NOTHING.test(t))
    .map((t, i) => {
      const n = /^(?:[-*]\s+)?\**A?(\d+)\b/.exec(t);
      return { n: n ? Number(n[1]) : i + 1, text: t, verdict: (ANSWER_VERDICT.exec(t) ?? ANY_VERDICT.exec(t))?.[1] ?? null };
    });
}

/**
 * MERGE-NEWEST-RESULT-1: what is left of a task after its newest delivery, from that delivery's own report: the "Not
 * done" part, the acceptance and bonus answers that are not MET, and (unless it is DONE) the handover.
 * @param {{ report?: string, handover?: string, acceptance?: string[]|null, landed?: boolean }} o  acceptance: the
 *   task's criteria, so one the report leaves out counts as open; landed: false when the commit the report delivered
 *   (its head) is not in what was merged, so its DONE says nothing about the merge
 * @returns {{ open: boolean|null, text: string, unmet: number[]|null }} open: true (text says what), false (the report
 *   says nothing is left) or null (the report does not say: never read as "nothing"); unmet: the numbers of the
 *   criteria not met, null when the report does not answer them
 */
function openPoints({ report = '', handover = '', acceptance = null, landed = true } = {}) {
  const status = require('./logic/results.js').parseResult(report)?.status ?? null;
  if (status === 'DONE' && !landed) return { open: null, text: '', unmet: null };
  const done = status === 'DONE';
  // A DONE is the track's word that the rest is finished, so there only an answer that says otherwise is open.
  const isOpen = (x) => (x.verdict ? x.verdict !== 'MET' : !done);
  const answers = answersUnder(report, ACCEPT_HEADING);
  const unanswered = answers && !done
    ? (acceptance ?? []).map((text, i) => ({ n: i + 1, text: `${i + 1}. ${text}: the report has no answer` })).filter((c) => !answers.some((x) => x.n === c.n))
    : [];
  const unmet = answers ? [...answers.filter(isOpen), ...unanswered] : null;
  const bonus = (answersUnder(report, BONUS_HEADING) ?? []).filter(isOpen);
  const listed = (title, items) => (items?.length ? cap([`## ${title}`, ...items.map((x) => x.text)].join('\n')) : '');
  const text = [
    restSection(report), listed('Acceptance criteria not met', unmet), listed('Bonus lines not done', bonus), done ? '' : cap(handover),
  ].filter(Boolean).join('\n\n');
  const closed = done || (status === 'PARTIAL' && answers?.length > 0);
  return { open: text ? true : closed ? false : null, text, unmet: unmet && unmet.map((x) => x.n) };
}

// cicd-RV23 (PARTIAL-SPLIT-1 review): cap, restText and norm are deliberate local variants, not copies to fold:
// cap trims and names the cut in the text (askBundle.js cap returns { text, truncated } with a keep side), and norm
// lowercases because the merged-file list and owned_files are compared case-blind here (the queueHelpers/hotspots norm
// keeps the case).
function cap(s) {
  const t = String(s ?? '').trim();
  return t.length > MAX_PART ? `${t.slice(0, MAX_PART)}\n[... cut at ${MAX_PART} characters]` : t;
}

/** Does the rest text name the task id as a whole word (the rest is required for that task)? */
function requiredFor(text, taskId) {
  const id = String(taskId ?? '');
  if (!id) return false;
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_-])${esc}($|[^A-Za-z0-9_-])`).test(String(text ?? ''));
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/**
 * The rest task's owned files: the original list minus the files the branch merged, when the report names the rest
 * (a merged file the rest text names stays, and so does a folder entry); otherwise, or when nothing would be left, the
 * original list.
 */
function restOwned(owned = [], merged = [], text = '') {
  const all = Array.isArray(owned) ? [...owned] : [];
  if (!String(text ?? '').trim()) return all;
  const done = new Set((merged ?? []).map(norm));
  const named = { mission: String(text) };
  const left = all.filter((f) => String(f).endsWith('/') || !done.has(norm(f)) || AA.missionNames(named, norm(f)));
  return left.length ? left : all;
}

/** The rest task's mission: only what is left (openPoints' text), where the report is, and how to read the original. */
function restMission({ task, rest, sha = null, reportPath = null, cli = 'ravenseat' }) {
  const id = task?.id ?? '?';
  return [
    `## The rest of ${id}: ${task?.title ?? id} (split after a partial merge, merge.partialSplit)`,
    `${id} delivered PARTIAL; its finished part is merged${sha ? ` at ${String(sha).slice(0, 12)}` : ''} and ${id} is ` +
      'closed. This task is only what is left, below: build on the base branch as it is now, and do not redo the merged part.',
    ...(reportPath ? [`The report of that delivery: ${reportPath}`] : []),
    `The original mission, as background only: ${cli} info ${id} --field mission`,
    '',
    rest || `The report does not say what is left: hold the original mission against the base branch, and build only what is missing.`,
  ].join('\n');
}

/**
 * The rest task (status waiting). Fields: CARRY from the original, the rest id, "<title> (rest)", the mission, the
 * owned files, split_from, no depends_on (the original's were met when it merged). `unmet` (openPoints): the numbers of
 * the acceptance criteria the rest keeps; null keeps them all.
 */
function buildRest(task, { id, mission, owned_files, unmet = null, now = new Date().toISOString(), sha = null }) {
  const t = {};
  for (const k of CARRY) if (task?.[k] !== undefined) t[k] = JSON.parse(JSON.stringify(task[k]));
  if (unmet && Array.isArray(t.acceptance)) {
    t.acceptance = t.acceptance.filter((_, i) => unmet.includes(i + 1));
    if (!t.acceptance.length) delete t.acceptance;
  }
  return {
    id,
    title: `${task?.title ?? task?.id} (rest)`,
    ...t,
    mission,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [...(owned_files ?? [])],
    split_from: task?.id,
    added_at: now,
    added_by: ADDED_BY,
    remarks: [`${now} split from ${task?.id} after a partial merge${sha ? ` at ${String(sha).slice(0, 12)}` : ''} (merge.partialSplit)`],
  };
}

/**
 * Moves depends_on from the original to the rest for each open dependent the rest text names; the others stay on the
 * original (released by its done). Mutates the tasks; returns the moved ids.
 */
function retarget(tasks, id, rest, text) {
  const moved = [];
  for (const t of tasks ?? []) {
    if (!t || ['done', 'cancelled'].includes(t.status) || t.id === rest) continue;
    const deps = Array.isArray(t.depends_on) ? t.depends_on : [];
    if (!deps.includes(id) || !requiredFor(text, t.id)) continue;
    t.depends_on = [...new Set(deps.map((d) => (d === id ? rest : d)))];
    moved.push(t.id);
  }
  return moved;
}

/** The focus order with `task:<rest>` right after `task:<id>` (the same focus membership); unchanged when absent. */
function focusOrder(order, id, rest) {
  if (!Array.isArray(order)) return order;
  const i = order.indexOf(`task:${id}`);
  if (i < 0 || order.includes(`task:${rest}`)) return order;
  return [...order.slice(0, i + 1), `task:${rest}`, ...order.slice(i + 1)];
}

/**
 * The whole split on the queue object (under the caller's lock): adds the rest task, retargets the dependents, puts the
 * rest in the focus, clears delivered_partial on the original and adds its remark. Mutates `queue`. `rest` null: the
 * newest report has no open point, so the original only loses delivered_partial and no task is added.
 * @returns {{ rest: string|null, moved: string[] } | null} null when the task is not in the queue
 */
function applySplit(queue, { id, rest, mission, owned_files, unmet = null, text, now = new Date().toISOString(), sha = null, how = '' }) {
  const o = (queue?.tasks ?? []).find((x) => x.id === id);
  if (!o) return null;
  delete o.delivered_partial;
  const merged = `${now} merged ${how || 'as a partial merge'}${sha ? ` at ${String(sha).slice(0, 12)}` : ''}`;
  if (!rest) {
    o.remarks = [...(o.remarks ?? []), `${merged}; ${NO_REST} (merge.partialSplit)`];
    return { rest: null, moved: [] };
  }
  const taken = [...queue.tasks.map((x) => x.id), ...Object.keys(queue.archived ?? {})];
  const restIdNow = taken.includes(rest) ? restId(id, taken) : rest;
  queue.tasks.push(buildRest(o, { id: restIdNow, mission, owned_files, unmet, now, sha }));
  const moved = retarget(queue.tasks, id, restIdNow, text);
  if (queue.focus && Array.isArray(queue.focus.order)) queue.focus.order = focusOrder(queue.focus.order, id, restIdNow);
  o.remarks = [
    ...(o.remarks ?? []),
    `${merged}; the unfinished rest is ` +
      `${restIdNow} (merge.partialSplit)${moved.length ? `; depends_on moved to it: ${moved.join(', ')}` : ''}`,
  ];
  return { rest: restIdNow, moved };
}

/** Why a split added no rest task, in the remark and the output line. */
const NO_REST = 'the newest report has no open point, so no rest task';

/** The merge output line of a split; `done` false: the merged part waits on its open items before done. */
function splitLine(id, rest, { done = true } = {}) {
  const tail = rest ? `rest is ${rest} (waiting)` : NO_REST;
  return done
    ? `SPLIT ${id}: merged part done; ${tail}`
    : `SPLIT ${id}: merged part stays in review until its open items close (set ${id} done refused); ${tail}`;
}

/**
 * FIXUSER-6: why partial-auto (merge.autoAgreed) does not take the finished part of this PARTIAL delivery, as one
 * sentence with a trailing space, or '' when it would (then merge never stops: lib/autoAgreed.js partialMode).
 */
function partialAutoMiss(id, { cli = 'ravenseat', task = null, config = null } = {}) {
  if (!AA.on(config)) return 'partial-auto does not take the finished part: merge.autoAgreed is off. ';
  if (!AA.agreed(task)) return `partial-auto does not take the finished part: ${id} is not agreed work (status ${task?.status ?? '?'}). `;
  if (AA.waitsOnOwner(task))
    return `partial-auto does not take the finished part while ${id} waits on the owner's answer; the answer goes with the resume above (or answer it, then ${cli} merge ${id} takes the finished part as partial-auto). `;
  return '';
}

/**
 * FIXUSER-6 (memory no-allow-partial-flag): the merge stop on a PARTIAL delivery that partial-auto does not cover. It
 * leads with the way that needs no owner dialog (resume the track to DONE, then receive and merge), says why partial-auto
 * did not apply, and names --allow-partial last: an override flag asks the owner (lib/approvalAsk.js), so it is the
 * owner's choice only. lib/awayStops.js parseStop reads the flag after "owner's word only" (the away item).
 * @param {string} id the task id
 * @param {{ cli?: string, task?: object|null, config?: object|null }} o
 */
function partialStopText(id, { cli = 'ravenseat', task = null, config = null } = {}) {
  const blocks = Array.isArray(task?.blocks) ? task.blocks : [];
  const asks = blocks.some((b) => b && !b.to && b.code === 'track-question');
  return (
    `STOP: ${id} is not merged. Its last receive was a PARTIAL delivery: unfinished, and no gates ran on it. ` +
    `Next, with no owner dialog: ${cli} resume ${id} --reason context${asks ? ' --answer "<text>"' : ''} so the track finishes ` +
    `the rest to DONE, then ${cli} receive ${id} and ${cli} merge ${id}. ${partialAutoMiss(id, { cli, task, config })}` +
    `On the owner's word only (an override flag: it asks the owner): ${cli} merge ${id} --allow-partial ` +
    '(logged as "partial-overridden"). Nothing was done.'
  );
}

module.exports = {
  partialAutoMiss,
  partialStopText,
  SPLIT_EVENT,
  ADDED_BY,
  CARRY,
  on,
  restId,
  restSection,
  openPoints,
  requiredFor,
  restOwned,
  restMission,
  buildRest,
  retarget,
  focusOrder,
  applySplit,
  splitLine,
};

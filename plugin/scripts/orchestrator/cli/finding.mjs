// =============================================================
// cli/finding.mjs: `ravenseat finding`, what a track reports when it notices something outside its scope.
//
//   ravenseat finding "<title>" [--detail "..."] [--task <id>] [--cause <id>[,<id>]] [--files a,b] [--project <pid>] [--dry] [--json]
//        an idea in the plan register (PL-FINDING-<n>, priority later), linked to the reporting task and deduplicated
//        on the normalized title. --task defaults to the task whose queue branch the worktree is on. The project is
//        --project, otherwise the task's project, otherwise the only project in the register. With no project at all
//        (a fresh project; an agent may not run ravenseat project) it creates one called general. --cause names the
//        merged task(s) the finding is a defect of (a post-merge defect in the right-first-time figure).
//   ravenseat finding list [--all] [--json]
//        the findings nobody has triaged yet (--all: every finding)
//   ravenseat finding stages [--apply] [--json]
//        the one-time stage import (GF-1): a dry run that counts the old finding log rows that can get a stage;
//        --apply writes them as follow-up rows. Idempotent.
//   ravenseat finding stats [--days N] [--json]
//        the catch report (GF-2, lib/findingStats.js): per stage and source, only review, slipped past, silent gates.
//   ravenseat finding log --source external:<name> --stage <s> --severity H|M|L --class <c> [--file] [--line] [--commit]
//        [--task] "<summary>"   or   ravenseat finding log --from <file.jsonl>
//        findings from a review run outside Ravenseat as finding log rows (XR-2); a half row refuses the call.
//   ravenseat finding lows [--all] [--json]
//        the deferred Low findings with no recorded outcome, by file and scored (lib/lowFindings.js); --all: every one.
//   ravenseat finding outcome <F-id> fixed|gone|covered|left --evidence "..."
//        what became of a deferred Low, as a follow-up row in the finding log.
// The rules (where it lands, dedup, when it stops being new) are in lib/queueFindings.js. The write goes through
// cli/planShared.mjs editPlans: the same lock, changelog and `ravenseat plan undo` as every plan command.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueFindings.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import {
  a, BASE, CLI, cut, die, editLogged, git, L, positional, PREFIX, queueBranchId, readPlans, readQueueForPlan, require, TIME_LOG,
  val, WIDTH,
} from './context.mjs';
import { editPlans, planAnswer } from './planShared.mjs';
import { trackBranchHere } from './taskEdit.mjs';

const FSRC = require('./lib/findingSources.js');

const FI = require('./lib/queueFindings.js');

// Where a finding lands while the project has no projects registered yet.
const FIRST_PROJECT = 'general';
const FIRST_PROJECT_FIELDS = { title: 'General' };

/** The task id from the branch the current worktree is on (<branchPrefix><id>), or null. */
function taskFromBranch(tasks) {
  const id = queueBranchId();
  return id && tasks.some((o) => o.id === id) ? id : null;
}

/** The new findings line for pulse and show, or null; never throws (an unreadable plans.json is not this view's problem). */
export function findingsLineNow() {
  try {
    return FI.findingsLine(FI.findingsSummary(readPlans(), readQueueForPlan().tasks ?? []), CLI);
  } catch {
    return null;
  }
}

/** The { new, ids } summary for `ravenseat state`; empty when the register cannot be read. */
export function findingsStateNow() {
  try {
    return FI.findingsSummary(readPlans(), readQueueForPlan().tasks ?? []);
  } catch {
    return { new: 0, ids: [] };
  }
}

/** `ravenseat finding list [--all] [--json]`. */
function findingList() {
  const rows = FI.findingRows(readPlans(), readQueueForPlan().tasks ?? [], { all: a.includes('--all') });
  if (a.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) {
    console.log(a.includes('--all') ? 'No findings in the plan register.' : `No new findings (${CLI} finding list --all shows every one).`);
    return;
  }
  for (const r of rows) {
    const from = (r.tasks.length ? ` from ${r.tasks.join(', ')}` : '') + (r.causes.length ? `, caused by ${r.causes.join(', ')}` : '');
    const times = r.count > 1 ? ` x${r.count}` : '';
    console.log(cut(`${r.new ? 'NEW ' : '    '}${r.id.padEnd(16)} ${r.priority.padEnd(6)} ${r.title}${from}${times}`, WIDTH));
    if (r.files.length) console.log(cut(`${' '.repeat(21)}files: ${r.files.join(', ')}`, WIDTH));
  }
  console.log(
    `Triage: ${CLI} plan prioritize <id> now|owner|drop --reason "...", ${CLI} plan edit <id> --field maturity=investigated, ` +
      `or tasks with ${CLI} add --file <f> --plan <id>.`,
  );
}

/**
 * `ravenseat finding stages [--apply] [--json]`: the one-time stage import (GF-1). Fills `stage` on finding log rows
 * written before the field, where the source or the time log's gate rows make it certain (lib/findingSources.js
 * stagePlan); the rest keep null. A dry run by default: it says how many rows would get a stage, and only --apply writes
 * them, as follow-up rows (old lines never change). A second run finds nothing to place.
 * Friction note: run by hand, once; no setting, since it changes nothing unless asked and costs no tokens.
 */
function findingStages() {
  const FLOG = require('./lib/findingLog.js');
  const { rows, warnings } = FLOG.read(null, { includeArchive: true });
  let timeRows = [];
  try {
    timeRows = require('./lib/failureSignature.js').rowsFromText(require('./lib/timeLogArchive.js').readText(TIME_LOG));
  } catch {
    // error-ignored: no time log; the gate rows then stay null, the other sources are placed as usual
  }
  const plan = FSRC.stagePlan(rows, timeRows, { prefix: PREFIX, base: BASE });
  const apply = a.includes('--apply');
  const written = apply ? FLOG.setStages(null, plan.placed) : 0;
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ...plan, applied: apply, written, warnings }, null, 2));
    return;
  }
  const per = {};
  for (const p of plan.placed) per[p.stage] = (per[p.stage] ?? 0) + 1;
  const parts = Object.entries(per).map(([s, n]) => `${s} ${n}`);
  console.log(
    `${plan.without} row(s) without a stage: ${plan.placed.length} can be placed${parts.length ? ` (${parts.join(', ')})` : ''}, ` +
      `${plan.unplaced} stay(s) null.`,
  );
  for (const w of warnings.slice(0, 5)) console.log(`WARNING: ${w}`);
  if (apply) console.log(`Wrote the stage on ${written} row(s) as follow-up rows; old lines are unchanged.`);
  else if (plan.placed.length) console.log(`Dry run: nothing written. ${CLI} finding stages --apply writes them.`);
}

/**
 * `ravenseat finding stats [--days N] [--json]` (GF-2): where problems are caught, per stage and source; which classes
 * only review catches (gate candidates); what slipped past green track gates; which gate commands never catch anything
 * and what they cost in time. The counting is lib/findingStats.js; this reads the finding log (with its archives), the
 * time log's gate rows and the queue tasks (with the archive, for gate_check).
 * Friction note: read only, 0 tokens, stops nothing, so no setting. --days defaults to 30 (lib/findingStats.js says why).
 */
function findingStatsCmd() {
  const FST = require('./lib/findingStats.js');
  const raw = val('--days');
  const days = raw == null ? FST.DEFAULT_DAYS : Number(raw);
  if (!Number.isInteger(days) || days < 1) die(`--days takes a whole number of days (1 or more); default ${FST.DEFAULT_DAYS}.`);
  const now = Date.now();
  const since = now - days * 86_400_000;
  const { rows: findings, warnings } = require('./lib/findingLog.js').read(null, { since, includeArchive: true });
  let gateRows = [];
  try {
    gateRows = require('./lib/failureSignature.js').rowsFromText(require('./lib/timeLogArchive.js').readText(TIME_LOG, { from: since }));
  } catch {
    // error-ignored: no time log yet; the gate part is then empty
  }
  const st = FST.stats({ findings, gateRows, tasks: readQueueForPlan().tasks ?? [], now, days });
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ...st, warnings }, null, 2));
    return;
  }
  for (const l of FST.lines(st)) console.log(l);
  for (const w of warnings.slice(0, 5)) console.log(`WARNING: ${w}`);
}

/**
 * `ravenseat finding log --source external:<name> --stage <s> --severity H|M|L --class <c> [--file <f>] [--line <n>]
 * [--commit <sha>] [--task <id>] "<summary>"`, or `ravenseat finding log --from <file.jsonl>` (XR-2): findings from a
 * review run outside Ravenseat become finding log rows (lib/findingSources.js external), so repeats and statistics count
 * them like any other. Every row is checked first; one half row refuses the whole call with one line per bad row, and
 * nothing is written (so a corrected file can be run again without doubles).
 * Friction note: run by the owner by hand; it writes only what is given and costs no tokens, so no setting.
 */
function findingLogCmd() {
  const from = val('--from');
  let parsed;
  if (from) {
    let text;
    try {
      text = fs.readFileSync(path.resolve(from), 'utf8');
    } catch (e) {
      die(`Cannot read ${from} (${e?.code ?? e?.message ?? e}).`);
    }
    parsed = FSRC.externalRows(text);
    if (!parsed.inputs.length && !parsed.errors.length) die(`No rows in ${from}.`);
  } else {
    const summary = positional(2, ['--source', '--stage', '--severity', '--class', '--file', '--line', '--commit', '--task'])[0];
    parsed = { inputs: [], errors: [] };
    try {
      parsed.inputs.push(
        FSRC.external({
          source: val('--source'), stage: val('--stage'), severity: val('--severity'), class: val('--class'), summary,
          file: val('--file'), line: val('--line'), commit: val('--commit'), task: val('--task'),
        }),
      );
    } catch (e) {
      parsed.errors.push(String(e?.message ?? e));
    }
  }
  if (parsed.errors.length) {
    for (const e of parsed.errors) console.log(`REJECTED ${e}`);
    die(`Nothing written: ${parsed.errors.length} row(s) are not whole. Use: ${CLI} finding log --source external:<name> --stage review --severity M --class <c> [--file <f> --line <n> --commit <sha>] "<summary>", or --from <file.jsonl>.`);
  }
  const FLOG = require('./lib/findingLog.js');
  const ids = parsed.inputs.map((x) => FLOG.append(null, x).id);
  console.log(`${ids.length} external finding row(s) written: ${ids.join(', ')}.`);
}

/**
 * `ravenseat finding lows [--all] [--json]`: every deferred Low without a recorded outcome, also when its rest task or
 * pack is done, grouped by file and scored (lib/lowFindings.js).
 * Friction note: read only, 0 tokens, stops nothing, so no setting.
 */
function findingLows() {
  const LF = require('./lib/lowFindings.js');
  const { rows, warnings } = require('./lib/findingLog.js').read(null, { includeArchive: true });
  const r = LF.lowFindings({ rows, tasks: readQueueForPlan().tasks ?? [], all: a.includes('--all') });
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ...r, warnings }, null, 2));
    return;
  }
  for (const l of LF.lines(r, CLI)) console.log(cut(l, WIDTH));
  for (const w of warnings.slice(0, 5)) console.log(`WARNING: ${w}`);
}

/**
 * `ravenseat finding outcome <F-id> fixed|gone|covered|left --evidence "..."`: what became of a deferred Low. The commit
 * of `fixed` must be on the base branch and the task of `covered` must exist, so a guess is not recorded as a fact.
 */
function findingOutcome() {
  const FLOG = require('./lib/findingLog.js');
  const [id, outcome] = positional(2, ['--evidence']);
  const evidence = val('--evidence');
  const usage = `${CLI} finding outcome <F-id> ${FLOG.OUTCOMES.join('|')} --evidence "<commit | file:line | task id | why>"`;
  if (!id || !outcome || !evidence || evidence.startsWith('--')) die(`Use: ${usage}`);
  const row = FLOG.read(null, { includeArchive: true }).rows.find((r) => r.id === id);
  if (!row) die(`Unknown finding ${id} (${CLI} finding lows --json lists the ids).`);
  if (!require('./lib/lowFindings.js').isDeferredLow(row)) die(`${id} is not a deferred Low finding; nothing written.`);
  if (outcome === 'fixed' && /^[0-9a-f]{7,40}$/i.test(evidence) && git(['merge-base', '--is-ancestor', evidence, BASE ?? 'HEAD']) == null)
    die(`Nothing written: ${evidence} is not a commit on ${BASE ?? 'HEAD'}, so it does not show that ${id} is fixed.`);
  if (outcome === 'covered' && !(readQueueForPlan().tasks ?? []).some((t) => t.id === evidence))
    die(`Nothing written: unknown task ${evidence} (--evidence of covered takes the id of the task that covers it).`);
  let written;
  try {
    written = FLOG.setOutcome(null, id, outcome, evidence);
  } catch (e) {
    die(`Nothing written: ${e?.message ?? e}. Use: ${usage}`);
  }
  console.log(`${id}: ${written.outcome} (${written.evidence}). The finding stays in the log; ${CLI} finding lows --all shows it.`);
}

/**
 * The finding log is the owner's record: `finding log`, `finding outcome` and `finding stages --apply` write it directly, so they refuse
 * inside a track worktree, the same way closing a review item does (cli/reviewItem.mjs). A track reports with
 * `ravenseat finding "<title>"`, and the stages dry run only reads. No setting: it stops nothing a track needs.
 */
function refuseInTrack(what) {
  const branch = trackBranchHere();
  if (branch) die(`${what} cannot run from inside a track worktree (branch ${branch}); the orchestrator or the owner runs it.`);
}

/** `ravenseat finding` (the usage is at the top of queue.mjs). */
export function cmdFinding() {
  if (a[1] === 'log' || a[1] === 'outcome' || (a[1] === 'stages' && a.includes('--apply'))) refuseInTrack(`${CLI} finding ${a[1]}`);
  if (a[1] === 'list') return findingList();
  if (a[1] === 'stages') return findingStages();
  if (a[1] === 'stats') return findingStatsCmd();
  if (a[1] === 'log') return findingLogCmd();
  if (a[1] === 'lows') return findingLows();
  if (a[1] === 'outcome') return findingOutcome();
  const title = a[1];
  const usage = `${CLI} finding "<title>" [--detail "..."] [--task <id>] [--cause <id>[,<id>]] [--files a,b] [--project <pid>]`;
  if (!title || title.startsWith('--')) die(`Use: ${usage}`);
  const queue = readQueueForPlan();
  const tasks = queue.tasks ?? [];
  const task = val('--task') ?? taskFromBranch(tasks);
  if (task && !tasks.some((o) => o.id === task)) die(`Unknown task ${task} (--task takes a queue task id).`);
  const causes = [...new Set(String(val('--cause') ?? '').split(',').map((x) => x.trim()).filter(Boolean))];
  const unknown = causes.filter((c) => !tasks.some((o) => o.id === c));
  if (unknown.length) die(`Unknown task ${unknown.join(', ')} (--cause takes the id(s) of the merged task(s) that caused it).`);
  const parsed = FI.parseFiles(val('--files'));
  if (parsed.error.length) die(parsed.error.join('\n'));
  // The project: --project, the task's project when it is registered, otherwise the only project there is.
  const projects = queue.projects ?? {};
  const own = task ? L.projectFor(tasks.find((o) => o.id === task), projects) : null;
  const names = Object.keys(projects);
  const none = !names.length && val('--project') == null;
  const project =
    val('--project') ?? (own && Object.hasOwn(projects, own) ? own : names.length === 1 ? names[0] : none ? FIRST_PROJECT : null);
  if (!project)
    die(
      `Which project? ${task ? `${task} has no registered project. ` : ''}Give --project <pid> (${names.join(', ') || `none yet: ${CLI} project <pid> --title "..."`}).`,
    );
  // The first finding in a fresh project also registers the project, so it can be triaged like any other. --dry writes nothing.
  if (none && !a.includes('--dry'))
    editLogged('project', (q) => {
      const made = L.newRegister(q.projects, { [FIRST_PROJECT]: FIRST_PROJECT_FIELDS }, q.areas);
      if (made.error.length) die(`Nothing changed:\n  ${made.error.join('\n  ')}`);
      q.projects = made.register;
    });
  const r = editPlans('finding', (reg, q) =>
    FI.recordFinding(
      reg,
      { title, detail: val('--detail') ?? null, task, files: parsed.files, causes, project },
      { projects: none ? { ...q.projects, [FIRST_PROJECT]: FIRST_PROJECT_FIELDS } : (q.projects ?? {}), question: q.question ?? {} },
    ),
  );
  // The finding log (lib/findingSources.js): every report that changed the register is a row (a repeat from another
  // task counts too: it is how a class shows it comes back). --dry and "nothing changed" write none.
  if (!r.dry && !(r.duplicate && r.finding === false))
    FSRC.record(() => FSRC.finding({ title, task, files: parsed.files, causes }));
  if (a.includes('--json')) return planAnswer(r, '');
  if (r.duplicate && r.finding === false) {
    console.log(`Already in the plan register as ${r.duplicate} ("${r.entry.title}"); nothing changed.`);
    return;
  }
  if (r.duplicate) {
    const fi = r.entry.finding;
    console.log(
      `${r.dry ? 'Preview (nothing written): ' : ''}Already reported as ${r.duplicate}: now ${fi.count} report(s)` +
        `${fi.tasks.length ? ` from ${fi.tasks.join(', ')}` : ''}. Nothing new created.`,
    );
    return;
  }
  console.log(
    `${r.dry ? 'Preview (nothing written): ' : ''}FINDING ${r.entry.id}: "${r.entry.title}"` +
      `${task ? ` from ${task}` : ''}, an idea in the plan register (project ${project}). ` +
      'Do not fix it in this track; the orchestrator triages it.',
  );
  // A project without a module is for the owner to sort out, not for the agent reporting a finding.
  for (const x of r.warnings ?? []) if (!x.includes('has no area')) console.log(`WARNING: ${x}`);
}

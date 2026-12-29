// =============================================================
// cli/finding.mjs: `ravenseat finding`, what a track reports when it notices something outside its scope.
//
//   ravenseat finding "<title>" [--detail "..."] [--task <id>] [--cause <id>[,<id>]] [--files a,b] [--project <pid>] [--dry] [--json]
//        an idea in the plan register (PL-FINDING-<n>, priority later), linked to the reporting task and deduplicated
//        on the normalized title (one that was dropped or fixed is new again). --task defaults to the task whose queue branch the worktree is on. The project is
//        --project, otherwise the task's project, otherwise the only project in the register. With no project at all
//        (a fresh project; an agent may not run ravenseat project) it creates one called general. --cause names the
//        merged task(s) the finding is a defect of (a post-merge defect in the right-first-time figure).
//   ravenseat finding list [--all] [--json]
//        the findings nobody has triaged yet (--all: every finding), and which of the new ones a finished task names
//   ravenseat finding show|get <id> [--json]
//        one entry, as `ravenseat plan get <id>` prints it (cli/plans.mjs); writes nothing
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
//   ravenseat finding lows --brief [--scratchpad <dir>]
//        the periodic review: writes the brief for a read-only agent and names the agent to start (lib/lowsReview.js).
//   ravenseat finding lows --record <answer file>
//        its answer: at most 3 proposals, and an outcome per row; a half or unreadable answer changes nothing.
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
  a, BASE, CLI, CONFIG, cut, die, editLogged, git, L, positional, PREFIX, queueBranchId, readPlans, readQueueForPlan, require,
  TIME_LOG, val, WIDTH,
} from './context.mjs';
import { detectedStacks, guardDirOf, guardRecord } from './inspection.mjs';
import { addTask } from './kickstart.mjs';
import { editPlans, planAnswer } from './planShared.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { findTranscript } from './tracks.mjs';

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

/** The { new, ids } summary for the count line, or null when the register cannot be read (not this view's problem). */
export function findingsCountNow() {
  try {
    return FI.findingsSummary(readPlans(), readQueueForPlan().tasks ?? []);
  } catch {
    return null;
  }
}

/** The full FINDINGS line for show --full, or null. */
export const findingsLineNow = () => FI.findingsLine(findingsCountNow(), CLI);

/** The { new, ids } summary for `ravenseat state`; empty when the register cannot be read. */
export const findingsStateNow = () => findingsCountNow() ?? { new: 0, ids: [] };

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
  const named = rows.filter((r) => r.named_by.length);
  if (named.length)
    console.log(
      `Named by a finished task, so maybe fixed (${named.length}; look, then close): ` +
        `${named.map((r) => `${r.id} (${r.named_by.join(', ')})`).join('; ')}`,
    );
  console.log(
    `Triage: ${CLI} plan prioritize <id> now|owner|later|drop --reason "..." (later keeps it for later), ` +
      `${CLI} plan verify <id> --findings "COVERED: ..." when it is fixed, ${CLI} plan edit <id> --field maturity=investigated, ` +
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

// ---- The periodic Low review (lib/lowsReview.js) ----
// Its state is a sidecar of the finding log ({ shown, reviewed, brief }): lost or broken, the review is only due earlier.
const lowsStateFile = () => `${require('./lib/findingLog.js').fileOf(null)}.lows.idx`;
function readLowsState() {
  try {
    const s = require('./lib/stateFile.js').parseJson(fs.readFileSync(lowsStateFile(), 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {}; // error-ignored: no review yet, or a broken sidecar
  }
}
const saveLowsState = (state) => require('./lib/store/fileBackend.js').writeText(lowsStateFile(), `${JSON.stringify(state)}\n`);

/**
 * The pulse's line when a Low review is due, at most every 2 days; never throws. The owner answered on
 * LOW-FINDINGS-REVIEW-1 that it starts by itself, so the line tells the orchestrator to start the agent.
 */
export function lowsReviewLineNow() {
  try {
    const LR = require('./lib/lowsReview.js');
    const state = readLowsState();
    const now = Date.now();
    if (LR.pausedReview({ state, now })) return null;
    const { rows } = require('./lib/findingLog.js').read(null, { since: state.reviewed ?? null, includeArchive: true });
    const due = LR.dueReview({ rows, state, now });
    if (!due) return null;
    saveLowsState({ ...state, shown: new Date(now).toISOString() });
    return LR.dueLine(due, CLI);
  } catch (e) {
    return `(The Low review check failed: ${e?.message ?? e}. See ${CLI} finding lows.)`;
  }
}

/** The answers of the reviewers of a task, by reviewer type, from their transcripts; [] when none is left. */
function reviewerAnswers() {
  const TK = require('./lib/timeCost.js');
  const { readLines } = require('./lib/clients/claude/transcript.js');
  const seen = new Map();
  // The stored cost names no client per agent, so an agent is the legacy client's (null), never the host's.
  const answer = (agent) => {
    if (!seen.has(agent)) {
      let text = null;
      try {
        const file = findTranscript(agent);
        text = file ? L.lastAnswer(TK.transcriptDigest(readLines(file), { client: null }).text, { client: null }) : null;
      } catch {
        // error-ignored: a transcript that is gone or unreadable; the brief then says the text is cut
      }
      seen.set(agent, text);
    }
    return seen.get(agent);
  };
  return (task, item) => {
    const type = String(item ?? '').split('#')[0];
    return (task?.cost?.agents ?? []).filter((x) => x?.agent && x.type === type).map((x) => answer(x.agent)).filter(Boolean);
  };
}

/**
 * `ravenseat finding lows --brief [--scratchpad <dir>]`: writes the brief for the read-only agent (the researcher: it may
 * write its answer file in the scratchpad) and names the agent to start. Changes no finding and no task.
 */
function lowsBrief() {
  const LR = require('./lib/lowsReview.js');
  const given = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD;
  if (!given) die(`Use: ${CLI} finding lows --brief --scratchpad <folder> (or QUEUE_SCRATCHPAD)`);
  const base = BASE ?? 'HEAD';
  const sha = git(['rev-parse', base])?.trim();
  if (!sha) die(`No brief written: git does not know ${base}.`);
  const { rows } = require('./lib/findingLog.js').read(null, { includeArchive: true });
  const tasks = readQueueForPlan().tasks ?? [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const groups = LR.pickGroups({ rows, tasks });
  if (!groups.length) {
    console.log('No deferred Low finding to review.');
    return;
  }
  const answersOf = reviewerAnswers();
  for (const r of groups.flatMap((g) => g.rows)) {
    const task = byId.get(r.task);
    const kept = (task?.review_items ?? []).find((x) => x.key === r.item)?.text ?? r.excerpt;
    Object.assign(r, LR.fullText(kept, String(kept).endsWith('…') ? answersOf(task, r.item) : []));
  }
  const at = new Date().toISOString();
  const run = `LR-${at.slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;
  const scratch = path.resolve(given);
  const brief = path.join(scratch, `lows-review-${run}.md`);
  const answerFile = path.join(scratch, `lows-review-${run}-answer.txt`);
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(brief, LR.briefText({ run, groups, answerFile, base, sha, cli: CLI }));
  const picked = groups.flatMap((g) => g.rows);
  saveLowsState({ ...readLowsState(), brief: { run, at, sha, rows: picked.map(({ id, text }) => ({ id, text })) } });
  const cutRows = picked.filter((r) => !r.whole).length;
  console.log(`LOWS REVIEW ${run}: ${picked.length} finding(s) in ${groups.length} file(s)${cutRows ? `; ${cutRows} with a cut text (the reviewer's report was not found)` : ''}.`);
  console.log(`  Start one agent: subagent_type ${require('./lib/projectRoot.js').agentRef('researcher')}, prompt: Read ${brief} and follow it. You may write only ${answerFile}.`);
  console.log(`  When it has answered: ${CLI} finding lows --record ${answerFile}`);
}

/**
 * `ravenseat finding lows --record <file>`: the agent's answer. Checked as a whole first; one bad or missing row writes
 * nothing. Then at most 3 proposals, a note on the rest tasks still waiting, and the outcome per row. A record that was
 * stopped half way can be run again: a task it already added is found by its source, a recorded row is skipped.
 */
function lowsRecord() {
  const LR = require('./lib/lowsReview.js');
  const FLOG = require('./lib/findingLog.js');
  const file = val('--record');
  if (!file || file.startsWith('--')) die(`Use: ${CLI} finding lows --record <answer file>`);
  const state = readLowsState();
  const brief = state.brief;
  if (!brief?.run || !Array.isArray(brief.rows)) die(`Nothing written: no Low review waits for an answer (${CLI} finding lows --brief starts one).`);
  let text;
  try {
    text = fs.readFileSync(path.resolve(file), 'utf8');
  } catch (e) {
    die(`Nothing written: cannot read ${file} (${e?.code ?? e?.message ?? e}).`);
  }
  const queue = readQueueForPlan();
  const tasks = queue.tasks ?? [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const sizes = new Map();
  const linesOf = (f) => {
    if (!sizes.has(f)) {
      const blob = git(['cat-file', 'blob', `${brief.sha}:${f}`]);
      sizes.set(f, blob == null ? null : blob.replace(/\n$/, '').split('\n').length);
    }
    return sizes.get(f);
  };
  const { answers, errors } = LR.parseAnswer(text, { run: brief.run, ids: brief.rows.map((r) => r.id), linesOf, taskOf: (id) => byId.get(id) ?? null });
  if (errors.length) {
    for (const e of errors.slice(0, 20)) console.log(`REJECTED ${e}`);
    die(`Nothing written: ${errors.length} problem(s) in the answer. Have the agent correct ${file}, then run this again.`);
  }

  // The rows as they are now: a row recorded by hand since the brief keeps that outcome.
  const all = require('./lib/lowFindings.js').lowFindings({ rows: FLOG.read(null, { includeArchive: true }).rows, tasks });
  const now = new Map(all.groups.flatMap((g) => g.rows).map((r) => [r.id, r]));
  const texts = new Map(brief.rows.map((r) => [r.id, r.text]));
  const order = new Map(brief.rows.map((r, i) => [r.id, i]));
  const open = answers
    .filter((x) => now.has(x.id))
    .sort((x, y) => order.get(x.id) - order.get(y.id))
    .map((x) => ({ ...x, from: now.get(x.id).task, item: now.get(x.id).item, text: texts.get(x.id), held: now.get(x.id) }));
  const before = LR.madeBefore(brief.run, tasks);
  const movedTo = new Map(before.flatMap((t) => t.rows.map((id) => [id, t.id])));
  const fixes = open.filter((x) => x.verdict === 'fix' && !movedTo.has(x.id));
  const busy = fixes.filter((x) => LR.BUSY.has(x.held.held_status));

  const KBG = require('./lib/knownBugGate.js');
  const plan = LR.planTasks({
    fixes: fixes.filter((x) => !busy.includes(x)),
    slots: LR.MAX_TASKS - before.length,
    gateFree: (name) => !before.length && KBG.decide({ title: name.replace(/-/g, ' '), tasks, mode: 'propose' }).action === 'add',
  });
  const lite = CONFIG.mode === 'lite';
  const ids = [...tasks.map((t) => t.id), ...Object.keys(queue.archived ?? {})];
  const failed = [];
  for (const p of plan.tasks) {
    const id = LR.nextId(ids);
    const source = byId.get(p.rows[0].from);
    const place = {
      ...(source?.project && Object.hasOwn(queue.projects ?? {}, source.project) ? { project: source.project } : {}),
      domain: source?.domain ?? 'general',
      feature: source?.feature ?? 'Review rest',
    };
    const gateTask = p.gate
      ? KBG.gateTask({
          id, title: p.gate.replace(/-/g, ' '), from: p.rows[0].from, where: `${p.rows[0].file}:${p.rows[0].line}`,
          record: guardRecord(), stacks: detectedStacks(), guardDir: guardDirOf(),
        })
      : null;
    const r = addTask(LR.proposal({ id, run: brief.run, plan: p, place, lite, gateTask }));
    if (!r.ok) {
      failed.push(`${id}: ${r.output}`);
      continue;
    }
    ids.push(id);
    for (const x of p.rows) movedTo.set(x.id, id);
    console.log(`PROPOSED ${id}${p.gate ? ' (a gate)' : ''}: ${p.rows.length} finding(s), ${p.files.length} file(s). ${CLI} approve ${id} lets it be built, ${CLI} cancel ${id} declines it.`);
  }

  // A fix row that got no task keeps no outcome, so it is offered again.
  const settled = open.filter((x) => x.verdict !== 'fix' || movedTo.has(x.id));
  const said = (x) =>
    x.verdict === 'fix' ? `moved to ${movedTo.get(x.id)}` : x.verdict === 'covered' ? `covered by ${x.task}` : x.verdict === 'gone' ? `gone, see ${x.file}:${x.line}` : 'left as it is';
  const notes = settled.map((x) => ({ ...x, said: said(x) }));
  if (notes.length) editLogged('low-review', (q) => LR.noteRestTasks(q.tasks, brief.run, notes, new Date().toISOString()));
  try {
    for (const x of settled) {
      if (x.verdict === 'fix') FLOG.setOutcome(null, x.id, 'covered', movedTo.get(x.id));
      else if (x.verdict === 'covered') FLOG.setOutcome(null, x.id, 'covered', x.task);
      else FLOG.setOutcome(null, x.id, x.verdict === 'gone' ? 'gone' : 'left', `${x.file}:${x.line} ${x.why}`);
    }
  } catch (e) {
    die(`Stopped half way (${e?.message ?? e}). Run the same command again: it goes on from here.`);
  }
  // A refused proposal leaves the review open: the brief stays, so the same command tries its rows again.
  if (!failed.length) saveLowsState({ shown: state.shown, reviewed: brief.at });
  for (const f of failed) console.log(`NOT PROPOSED ${f}`);
  if (failed.length) {
    console.log('The review stays open. Fix the cause above, then run the same command again: it goes on from here.');
    process.exitCode = 1;
  }
  const per = (v) => settled.filter((x) => x.verdict === v).length;
  const waiting = fixes.filter((x) => !movedTo.has(x.id)).length;
  console.log(
    `LOWS REVIEW ${brief.run} recorded: ${per('fix')} moved to a proposal, ${per('gone')} gone, ${per('covered')} covered, ${per('leave')} left` +
      `${waiting ? `; ${waiting} to fix stay unknown for a later review (${busy.length} in a running task)` : ''}.`,
  );
}

/**
 * `ravenseat finding outcome <F-id> fixed|gone|covered|left --evidence "..."`: what became of a deferred Low. The commit
 * of `fixed` must be on the base branch and the task of `covered` must exist, so a guess is not recorded as a fact.
 */
function findingOutcome() {
  const FLOG = require('./lib/findingLog.js');
  const [id, outcome] = positional(2, ['--evidence']);
  const evidence = val('--evidence')?.trim();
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
 * The finding log is the owner's record: `finding log`, `finding outcome`, `finding stages --apply` and the Low review
 * (`finding lows --brief|--record`) write it or its state directly, so they refuse
 * inside a track worktree, the same way closing a review item does (cli/reviewItem.mjs). A track reports with
 * `ravenseat finding "<title>"`, and the stages dry run only reads. No setting: it stops nothing a track needs.
 */
function refuseInTrack(what) {
  const branch = trackBranchHere();
  if (branch) die(`${what} cannot run from inside a track worktree (branch ${branch}); the orchestrator or the owner runs it.`);
}

const SUBCOMMANDS = ['list', 'show', 'get', 'stages', 'stats', 'log', 'lows', 'outcome'];

/**
 * True for a title that is one single word: a mistyped sub-command or an id, never a description of a problem. A script
 * that writes no spaces between words (Chinese, Japanese, Thai) is not judged by its spaces.
 */
const isOneWord = (title) => !/\s/.test(title.trim()) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u.test(title);

/** `ravenseat finding` (the usage is at the top of queue.mjs). */
export function cmdFinding() {
  if (a[1] === 'show' || a[1] === 'get') {
    const id = positional(2, ['--project'])[0];
    if (!id) die(`Use: ${CLI} finding ${a[1]} <id> [--json]`);
    // Loaded only here: show and state import this file and do not need the plan commands.
    return import('./plans.mjs').then((m) => m.showPlanEntry(id));
  }
  const writesLows = a[1] === 'lows' && (a.includes('--brief') || a.includes('--record'));
  if (a[1] === 'log' || a[1] === 'outcome' || writesLows || (a[1] === 'stages' && a.includes('--apply'))) refuseInTrack(`${CLI} finding ${a[1]}`);
  if (a[1] === 'list') return findingList();
  if (a[1] === 'stages') return findingStages();
  if (a[1] === 'stats') return findingStatsCmd();
  if (a[1] === 'log') return findingLogCmd();
  if (a[1] === 'lows') return a.includes('--brief') ? lowsBrief() : a.includes('--record') ? lowsRecord() : findingLows();
  if (a[1] === 'outcome') return findingOutcome();
  const title = a[1];
  const usage = `${CLI} finding "<title>" [--detail "..."] [--task <id>] [--cause <id>[,<id>]] [--files a,b] [--project <pid>]`;
  if (!title || title.startsWith('--')) die(`Use: ${usage}`);
  if (isOneWord(title))
    die(`Nothing written: "${title.trim()}" is one word, and a finding needs a title in several words. Sub-commands: ${SUBCOMMANDS.join(', ')}.\nUse: ${usage}`);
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
      { projects: none ? { ...q.projects, [FIRST_PROJECT]: FIRST_PROJECT_FIELDS } : (q.projects ?? {}), question: q.question ?? {}, tasks: q.tasks ?? [] },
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
    const count = `now ${fi.count} report(s)${fi.tasks.length ? ` from ${fi.tasks.join(', ')}` : ''}.`;
    console.log(
      (r.dry ? 'Preview (nothing written): ' : '') +
        (r.again
          ? `FINDING ${r.duplicate} reported again after ${r.again}: new again, ${count} Do not fix it in this track; the orchestrator triages it.`
          : `Already reported as ${r.duplicate}: ${count} Nothing new created.`),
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

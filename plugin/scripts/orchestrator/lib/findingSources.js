// =============================================================
// findingSources.js: what each existing source writes to the finding log (lib/findingLog.js) when it catches a failure
// (step 4 of the finding format contract, plans/funnformat-0i-0j-2026-11-15.md section 6).
//
// Why: the gates, CI, the base gate, the done command, red on base, the secret scan, the test-weakening check, the GATE
// line, `ravenseat finding` and the fix links each kept what they caught in their own place (the time log, a task field, the plan register). A
// class that keeps coming back could not be seen across them. Each source now also writes one row in the same form, so
// later steps (classification, repeats, guards) read one log.
//
// The rules every source follows:
//   - one row per failure the source already detected; no source runs anything extra for the log (no git, no network);
//   - `class` is the class the line gave (the GATE line), else `other`; the rule class (lib/failureRules.js, step 5) is
//     set by findingLog.append from `rule_hints`: what the source already saw (an event, the red command), never a new
//     run. The hints are read there and never stored;
//   - the excerpt is built from what the source already kept (the normalized first error line, a verdict, rule names),
//     never raw output or a secret's value, and findingLog.makeRow masks and caps it once more;
//   - writing is passive: no output on success, at most one WARNING line when a write fails, and never a stop (record).
// The severity per source is fixed here (SEVERITY), as data the later steps can read: a red base or a secret is H, a
// flaky command or an unproven test is L (logged, not counted), the rest M. A fix without a proven red test (step 6,
// lib/fixTests.js) is M: its row carries the verdict on test_added and the status "fixed without test".
//
// The stage (GF-1, lib/findingLog.js STAGES) is set by each builder from what it already knows, never guessed:
//   track-gate        what ravenseat checks on the delivered track tip at receive (its own gate run in the track's
//                     worktree, the done command at receive, red on base, the secret scan, the test-weakening check);
//   merge-gate        the merge's own gate run in the main checkout, the done command at merge, the base gate;
//   test-after-merge  the quick gates rerun after a merge (the flaky check's source "quick gates after a merge");
//   ci, qa, post-merge  the CI watch, a QA deviation, a fix link; review and fix-round are set by lib/reviewItems.js.
// A gate or flaky row of the time log does not say where it ran, so its stage comes from the caller (gates.mjs knows,
// gateStage) and is null without it. A GATE line and a `ravenseat finding` name no catching stage: null.
// The builders are pure and return finding log inputs (or [] / null when there is nothing to log); record() is the only
// part with I/O. Used by: gates.mjs, cli/ciWatch.mjs, cli/baseHealth.mjs, cli/merge.mjs, cli/finding.mjs, cli/tasks.mjs,
// cli/taskEdit.mjs, cli/owner.mjs. Tested in lib/__tests__/findingSources.test.ts.
// =============================================================
'use strict';

const FS = require('./failureSignature.js');
const FT = require('./fixTests.js');

/** The severity each source logs with (see the header). */
const SEVERITY = Object.freeze({
  gate: 'M',
  flaky: 'L',
  ci: 'M',
  baseGate: 'H',
  doneCheck: 'M',
  tampered: 'H',
  redOnBaseTipRed: 'M',
  redOnBaseUnproven: 'L',
  fixWithoutTest: 'M',
  testWeakening: 'M',
  secret: 'H',
  gateLine: 'M',
  finding: 'M',
  fixes: 'M',
  qa: 'M',
});

/** How long a source waits for another writer's lock: short, so a busy log never slows a gate down. */
const WAIT_MS = 2000;

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** A place `file:line` (or `file`) as { files, line }. */
function place(where) {
  const s = str(where);
  if (!s) return { files: [], line: null };
  const m = /^(.*?):(\d+)$/.exec(s);
  return m ? { files: [m[1]], line: Number(m[2]) } : { files: [s], line: null };
}

/** A stage the caller passed, or null (makeRow refuses anything outside the list). */
const stageOf = (o) => (typeof o?.stage === 'string' && o.stage ? o.stage : null);

/**
 * The stage of a gate run from where it ran: a track's worktree is track-gate, the quick gates in the main checkout
 * (the merge's gates step) merge-gate. The full gate before a batch push in the main checkout, or an unknown place, is
 * null: no stage of the list fits it, and a guess would skew the funnel.
 * @param {{ mainTree?: boolean|null, kind?: string|null }} x
 */
function gateStage({ mainTree = null, kind = null } = {}) {
  if (mainTree === false) return 'track-gate';
  if (mainTree === true && kind === 'quick') return 'merge-gate';
  return null;
}

/** The rows for one red `gate` row of the time log: one per red command, with the inspection queue's signature. */
function fromGateRow(row, o2 = {}) {
  return FS.fromGateRow(row).map((o) => ({
    caught_by: 'gate',
    stage: stageOf(o2),
    severity: SEVERITY.gate,
    class: 'other',
    signature: o.id,
    excerpt: o.excerpt ? `${o.name}: ${o.excerpt}` : `${o.name}: red`,
    task: o.task,
    rule_hints: { command: o.name },
  }));
}

/** The rows for one `flakyGate` row: one per command. The base gate's runs are `base-gate`, a track's are `gate`. */
function fromFlakyRow(row, o2 = {}) {
  if (row?.event !== 'flakyGate' || !Array.isArray(row.commands)) return [];
  const base = /^(base gate|quick gates after a merge)/.test(str(row.source));
  // The base gate's two sources say where they ran; a track gate's label does not (gates.mjs passes the stage).
  const stage =
    stageOf(o2) ?? (/^base gate/.test(str(row.source)) ? 'merge-gate' : /^quick gates after a merge/.test(str(row.source)) ? 'test-after-merge' : null);
  return row.commands
    .filter((c) => str(c))
    .map((c) => ({
      caught_by: base ? 'base-gate' : 'gate',
      stage,
      severity: SEVERITY.flaky,
      class: 'other',
      excerpt: `flaky: ${str(c)} was red, then green on a rerun on the same commit`,
      task: row.task ?? null,
      rule_hints: { event: 'flaky', command: str(c) },
    }));
}

/**
 * The rows for one `ciWatch` row: one per failed job, only for the verdict `check` (a failed check). An infrastructure
 * failure is no defect in the code, so it is not logged.
 */
function fromCiRow(row) {
  if (row?.event !== 'ciWatch' || row.verdict !== 'check') return [];
  return FS.fromCiRow(row).map((o) => ({
    caught_by: 'ci',
    stage: 'ci',
    severity: SEVERITY.ci,
    class: 'other',
    signature: o.id,
    excerpt: o.excerpt ? `${o.name}: ${o.excerpt}` : `${o.name}: red`,
    task: row.task ?? null,
    // The job name ("ci: <workflow> / <job> / <step>") is what CI says about the command; its kind is read from it.
    rule_hints: { command: o.name },
  }));
}

/**
 * The rows for a time log row the gates, CI or the flaky check wrote ([] for every other row). `stage`: where the run
 * was, when the caller knows (gateStage); CI and the base gate's flaky rows know their own.
 * @param {object} row
 * @param {{ stage?: string|null }} [o]
 */
function fromTimeRow(row, o = {}) {
  if (row?.event === 'gate') return fromGateRow(row, o);
  if (row?.event === 'flakyGate') return fromFlakyRow(row, o);
  if (row?.event === 'ciWatch') return fromCiRow(row);
  return [];
}

/**
 * The row for a red base that got a new base fix task (BASE-fiks). `run` is the base gate run (failed, tail, timedOut);
 * the excerpt and the signature are built as for a track gate, from the tail the base gate already kept.
 * @param {{ run: object|null, causeId?: string|null, madeRedBy?: { task?: string }|null }} x
 */
function baseFix({ run, causeId = null, madeRedBy = null }) {
  const command = str(run?.failed) || 'base gate';
  const excerpt = FS.gateExcerpt({ command, output: (run?.tail ?? []).join('\n'), timedOut: !!run?.timedOut });
  return {
    caught_by: 'base-gate',
    stage: 'merge-gate',
    severity: SEVERITY.baseGate,
    class: 'other',
    signature: FS.signatureId(command, excerpt),
    excerpt: excerpt ? `${command}: ${excerpt}` : `${command}: red`,
    task: causeId ?? madeRedBy?.task ?? null,
    cause_task: madeRedBy?.task ?? null,
    rule_hints: { command },
  };
}

/**
 * The row for a red done command (done_when) at receive or merge, or null when it was green. A tampered run is H: the
 * command changed the git hooks or the config.
 * `step` is where it ran (receive or merge, cli/merge/evidence.mjs runDoneCommand); without it the stage is null.
 * @param {{ id: string, command: string, run: object, tamperReason?: string|null, step?: string|null }} x
 */
function doneCheck({ id, command, run, tamperReason = null, step = null }) {
  if (run?.ok) return null;
  const stage = step === 'receive' ? 'track-gate' : step === 'merge' ? 'merge-gate' : null;
  if (tamperReason) {
    return { caught_by: 'done-check', stage, severity: SEVERITY.tampered, class: 'other', excerpt: `tampered: ${tamperReason}`, task: id };
  }
  const excerpt = FS.gateExcerpt({ command, output: (run?.tail ?? []).join('\n'), timedOut: !!run?.timedOut });
  return {
    caught_by: 'done-check',
    stage,
    severity: SEVERITY.doneCheck,
    class: 'other',
    excerpt: excerpt ? `done command: ${excerpt}` : 'done command: red',
    task: id,
    rule_hints: { command },
  };
}

/**
 * The row for the red on base verdict on a task (red_on_base), or null. Only `unproven` and `tip-red` are failures, and
 * on a fix task (`fix`, lib/fixTests.js fixKind) also `no-tests`: a fix with nothing that shows it works is the failure
 * step 6 logs as "fixed without test" (M, since a bug fixed without a test can come back unseen). A fix with a GATE
 * line has its verdict on the GATE row (gateLine), so it gets no second row here. `task` is the task, for the cause.
 */
function redOnBase({ id, record, fix = null, task = null }) {
  const v = record?.verdict;
  if (fix && FT.untested(v)) {
    if (fix === 'gate-line') return null;
    const added = FT.testAdded(record);
    return {
      caught_by: 'red-on-base',
      stage: 'track-gate',
      severity: SEVERITY.fixWithoutTest,
      class: 'other',
      excerpt: `fix without test: red on base says ${v}, so nothing shows the fix works`,
      files: added.files,
      test_added: added,
      fix,
      task: id,
      cause_task: FT.causeOf(task ?? {}),
      // unproven: the new tests pass without the change (a weak test), the same rule as for any task. no-tests names none.
      rule_hints: v === 'unproven' ? { event: 'unproven' } : {},
    };
  }
  if (v !== 'unproven' && v !== 'tip-red') return null;
  const files = (record.files ?? []).map((f) => f?.path).filter(Boolean);
  return {
    caught_by: 'red-on-base',
    stage: 'track-gate',
    severity: v === 'unproven' ? SEVERITY.redOnBaseUnproven : SEVERITY.redOnBaseTipRed,
    class: 'other',
    excerpt:
      v === 'unproven'
        ? 'red on base: unproven, the new tests pass without the change'
        : 'red on base: tip-red, the new tests are red on the delivered tip',
    files,
    test_added: FT.testAdded(record),
    task: id,
    // unproven: the new tests pass without the change, so they prove nothing (a weak test). tip-red names no class.
    rule_hints: v === 'unproven' ? { event: 'unproven' } : {},
  };
}

/**
 * The row for the secret scan's hits at receive (secret_found), or null. Only the paths, the line of a single hit and
 * the rule names: never a matched value.
 */
function secretFound({ id, found }) {
  const hits = Array.isArray(found?.hits) ? found.hits : [];
  if (!hits.length) return null;
  const files = [...new Set(hits.map((h) => h?.file).filter(Boolean))];
  const rules = [...new Set(hits.map((h) => str(h?.rule)).filter(Boolean))].slice(0, 5);
  const count = Number.isInteger(found.count) ? found.count : hits.length;
  return {
    caught_by: 'secret-scan',
    stage: 'track-gate',
    severity: SEVERITY.secret,
    class: 'other',
    excerpt: `${count} secret hit(s) at receive${rules.length ? ` (rules: ${rules.join(', ')})` : ''}`,
    files,
    line: hits.length === 1 && Number.isInteger(hits[0].line) && hits[0].line > 0 ? hits[0].line : null,
    task: id,
    rule_hints: { event: 'secret' },
  };
}

/**
 * The row for a GATE line at receive (lib/knownBugGate.js parseGate): the class the line gave, the place, the sentence.
 * A GATE line says the track fixed a known bug, so with red on base on (`record`) the row is that fix and carries the
 * verdict (test_added), which makes it "fixed without test" when the verdict shows nothing (step 6).
 */
function gateLine({ id, gate, record = null }) {
  if (!gate) return null;
  const p = place(gate.where);
  const fix = record ? { fix: 'gate-line', test_added: FT.testAdded(record) } : {};
  return {
    caught_by: 'gate-line',
    severity: SEVERITY.gateLine,
    class: str(gate.class) || 'other',
    class_source: 'agent',
    excerpt: str(gate.text) || str(gate.title) || 'a known bug the track fixed',
    files: p.files,
    line: p.line,
    task: id,
    ...fix,
  };
}

/**
 * The row for what the test-weakening check found at receive (lib/testWeakening.js assess), or null when it found
 * nothing. Its own source, with the event for the rule register (event-test-weakening gives the class test-weakening).
 * Only counts and paths: a marker line is code from the diff, so it is never kept.
 */
function testWeakening({ id, weak }) {
  if (!weak || typeof weak !== 'object') return null;
  const deleted = Array.isArray(weak.deleted) ? weak.deleted : [];
  const markers = Array.isArray(weak.markers) ? weak.markers : [];
  const emptied = Array.isArray(weak.emptied) ? weak.emptied : [];
  const n = (k) => markers.filter((m) => m?.kind === k).length;
  const count = (c, word) => (c ? [`${c} ${word}${c === 1 ? '' : 's'}`] : []);
  const gone = deleted.filter((d) => !d?.movedTo).length;
  const parts = [
    ...count(n('skip'), 'skip marker'),
    ...count(n('focus'), 'focus marker'),
    ...count(n('todo'), 'todo marker'),
    ...count(gone, 'deleted test file'),
    ...count(deleted.length - gone, 'test file moved out of the test paths'),
    ...count(emptied.length, 'test file with no assertions left'),
  ];
  if (!parts.length) return null;
  const files = [...new Set([...deleted, ...markers, ...emptied].map((x) => x?.path).filter((p) => typeof p === 'string' && p))];
  return {
    caught_by: 'test-weakening',
    stage: 'track-gate',
    severity: SEVERITY.testWeakening,
    class: 'other',
    excerpt: `test weakening: ${parts.join(', ')}`,
    files,
    task: id,
    rule_hints: { event: 'test-weakening' },
  };
}

/** The row for `ravenseat finding` (an idea in the plan register): the title as the excerpt, the files and the cause. */
function finding({ title, task = null, files = [], causes = [] }) {
  return {
    caught_by: 'finding',
    severity: SEVERITY.finding,
    class: 'other',
    class_source: 'agent',
    excerpt: str(title) || 'a finding outside the scope',
    files: Array.isArray(files) ? files : [],
    task,
    cause_task: Array.isArray(causes) && causes.length ? causes[0] : null,
  };
}

/**
 * The rows for a fix task that names the task(s) it fixes (`fixes`): one per fixed task, a defect after merge. The
 * excerpt is built from the ids only: a title is free text the log does not need.
 * @param {{ id: string, fixes: string[] }} x
 */
function fixLinks({ id, fixes }) {
  return (Array.isArray(fixes) ? fixes : [])
    .filter((c) => str(c) && c !== id)
    .map((c) => ({
      caught_by: 'post-merge',
      stage: 'post-merge',
      severity: SEVERITY.fixes,
      class: 'other',
      excerpt: `fix task ${id} fixes ${c}, a defect after merge`,
      task: id,
      cause_task: c,
    }));
}

/** The row for a QA deviation (`qa deviation`, which adds the fix task <id>-QA<n> with fixes = [id]). Ids only. */
function qaDeviation({ id, fixId }) {
  return {
    caught_by: 'qa',
    stage: 'qa',
    severity: SEVERITY.qa,
    class: 'other',
    excerpt: `QA deviation on ${id}, fix task ${fixId}`,
    task: fixId,
    cause_task: id,
  };
}

/** The external source as given on the command line or in a file: external:<name>. */
const EXTERNAL_SOURCE = /^external:([a-z0-9][a-z0-9-]{0,39})$/;

/**
 * The input for a finding from a review run outside Ravenseat (XR-2, `ravenseat finding log`): caught_by
 * review:external:<name>, the stage, the commit, the class and the severity, written through findingLog.append like any
 * row (masking, caps, rule class). Every field the row needs is checked here first, so a half row is refused with one
 * line naming the field and never written. The name is for the owner's statistics only (see findingLog.js EXTERNAL).
 * Friction note: an explicit command the owner runs; it writes only what is given, so no setting.
 * @param {{ source: string, stage: string, severity: string, class: string, summary?: string, excerpt?: string,
 *   file?: string, files?: string[], line?: number|string, commit?: string, task?: string }} x
 */
function external(x) {
  const FLOG = require('./findingLog.js');
  const need = (field, why) => {
    throw new Error(`${field} ${why}`);
  };
  const o = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
  const m = EXTERNAL_SOURCE.exec(str(o.source));
  if (!m) need('source', 'must be external:<name> (lower case letters, digits and dashes, at most 40)');
  if (!FLOG.STAGES.includes(o.stage)) need('stage', `must be one of ${FLOG.STAGES.join(', ')}`);
  if (!['H', 'M', 'L'].includes(o.severity)) need('severity', 'must be H, M or L');
  if (!str(o.class)) need('class', 'is required (a class id, or other)');
  const summary = str(o.summary) || str(o.excerpt);
  if (!summary) need('summary', 'is required (one sentence)');
  const input = {
    caught_by: `review:external:${m[1]}`,
    stage: o.stage,
    severity: o.severity,
    class: str(o.class),
    class_source: 'agent',
    excerpt: summary,
    files: o.files ?? o.file ?? [],
    line: o.line ?? null,
    commit: o.commit ?? null,
    task: o.task ?? null,
    // GF-3: what could have caught it (lib/findingLog.js CATCHABLE), checked by the row form below.
    ...(o.catchable_by != null && o.catchable_by !== '' ? { catchable_by: o.catchable_by } : {}),
  };
  // The rest (line, commit, task, the paths) is checked by the row form itself; its message names the field.
  try {
    FLOG.makeRow(input);
  } catch (e) {
    throw new Error(String(e?.message ?? e).replace(/^finding row: /, ''));
  }
  return input;
}

/**
 * The inputs from a JSONL file of external findings (one object per line, the fields of `external`), and one error line
 * per line that is not JSON or not a whole row. Blank lines are skipped.
 * @param {string} text
 * @returns {{ inputs: object[], errors: string[] }}
 */
function externalRows(text) {
  const inputs = [];
  const errors = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim()) return;
      let v;
      try {
        v = JSON.parse(line);
      } catch {
        errors.push(`line ${i + 1}: not JSON`);
        return;
      }
      try {
        inputs.push(external(v));
      } catch (e) {
        errors.push(`line ${i + 1}: ${String(e?.message ?? e).slice(0, 160)}`);
      }
    });
  return { inputs, errors };
}

/** How far a gate finding row may be from its time log gate row: the row is written right after the run. */
const GATE_MATCH_MS = 120_000;

/** The stage of a time log gate row, read from its branch: the task's queue branch, or the base branch's quick gates. */
function stageOfGateRow(g, { prefix, base }) {
  if (g.track && g.branch === `${prefix}${g.track}`) return gateStage({ mainTree: false });
  if (g.branch === base) return gateStage({ mainTree: true, kind: g.kind });
  return null;
}

/**
 * The stage of an old row without one (GF-1 import), or null when it is not certain. Only what the source or the time
 * log proves: CI, QA and post-merge rows name their stage; red on base, the secret scan and the test-weakening check run
 * only at receive; a review row's round says review or fix round; a base gate row that is not a flaky one is a base fix
 * (the flaky base rows come from before and after a merge alike, so they stay null); a gate row is matched to the one
 * time log gate row of its task that holds its signature within GATE_MATCH_MS. Everything else stays null.
 */
function stageForOld(r, gateRows, setup) {
  const c = String(r.caught_by ?? '');
  if (c === 'ci') return 'ci';
  if (c === 'qa') return 'qa';
  if (c === 'post-merge') return 'post-merge';
  if (c === 'red-on-base' || c === 'secret-scan' || c === 'test-weakening') return 'track-gate';
  if (/^review:/.test(c) && !/^review:external:/.test(c)) {
    return Number.isInteger(r.round) && r.round >= 1 ? (r.round > 1 ? 'fix-round' : 'review') : null;
  }
  if (c === 'base-gate') return /^flaky:/.test(str(r.excerpt)) ? null : 'merge-gate';
  if (c === 'gate' && r.signature && r.task && !/^flaky:/.test(str(r.excerpt))) {
    const t = Date.parse(r.time ?? '');
    if (!Number.isFinite(t)) return null;
    const stages = new Set();
    for (const g of gateRows) {
      if (g?.event !== 'gate' || g.track !== r.task) continue;
      const gt = Date.parse(g.time ?? '');
      if (!Number.isFinite(gt) || t < gt - 5000 || t > gt + GATE_MATCH_MS) continue;
      if (!FS.fromGateRow(g).some((o) => o.id === r.signature)) continue;
      stages.add(stageOfGateRow(g, setup));
    }
    return stages.size === 1 ? [...stages][0] : null;
  }
  return null;
}

/**
 * The one-time stage import (GF-1, `ravenseat finding stages`): which rows without a stage can get one. Pure; the
 * command writes `placed` through findingLog.setStages. A row that has a stage (written so, or by an earlier import) is
 * never in the plan, so a second run places nothing.
 * @param {object[]} rows  findingLog.read rows (follow-ups merged)
 * @param {object[]} timeRows  the time log rows (only `gate` rows are read)
 * @param {{ prefix: string, base: string }} setup  the queue branch prefix and the base branch
 * @returns {{ without: number, placed: { id: string, stage: string }[], unplaced: number }}
 */
function stagePlan(rows, timeRows, setup) {
  const gateRows = (Array.isArray(timeRows) ? timeRows : []).filter((g) => g?.event === 'gate');
  const without = (Array.isArray(rows) ? rows : []).filter((r) => r && r.stage == null);
  const placed = [];
  for (const r of without) {
    const stage = stageForOld(r, gateRows, setup ?? {});
    if (stage) placed.push({ id: r.id, stage });
  }
  return { without: without.length, placed, unplaced: without.length - placed.length };
}

/** The key that makes two rows the same report: the source, the task, the places and the (cleaned) excerpt. */
const sameKey = (r) => JSON.stringify([r.caught_by, r.task, r.where?.files ?? [], r.where?.line ?? null, r.excerpt]);

/**
 * The inputs the log does not have yet (`once`). For what is read again from the same report or task (the GATE line,
 * red on base, the secret hits at a second receive of the same delivery): one report is one finding, however often
 * receive runs. A gate or done command that runs again is a new run, so those sources never pass `once`.
 */
function notSeen(root, list) {
  const FLOG = require('./findingLog.js');
  const seen = new Set(FLOG.read(root).rows.map(sameKey));
  return list.filter((x) => {
    try {
      return !seen.has(sameKey(FLOG.makeRow(x)));
    } catch {
      return true; // invalid: append refuses it and the caller gets the warning
    }
  });
}

/**
 * Writes the rows. Never throws and never stops the caller: a failed build or write gives at most one WARNING line
 * (through `warn`), and nothing on success. `inputs` may be a function, so an error while building is caught too.
 * @param {object|object[]|(() => object|object[])} inputs
 * @param {{ root?: string|null, warn?: (line: string) => void, append?: Function, waitMs?: number, once?: boolean }} [o]
 * @returns {{ written: number, failed: number }}
 */
function record(inputs, { root = null, warn = (l) => console.log(l), append = null, waitMs = WAIT_MS, once = false } = {}) {
  let list;
  let firstError = null;
  try {
    list = [].concat((typeof inputs === 'function' ? inputs() : inputs) ?? []).filter(Boolean);
  } catch (e) {
    list = [];
    firstError = e;
  }
  let written = 0;
  let failed = firstError ? 1 : 0;
  if (list.length && once) {
    try {
      list = notSeen(root, list);
    } catch {
      // error-ignored: an unreadable log is no reason to skip the row; append says what is wrong with the file
    }
  }
  if (list.length) {
    // Loaded only when there is something to write, so a green run never touches the log module.
    const write = append ?? require('./findingLog.js').append;
    for (const x of list) {
      try {
        write(root, x, { waitMs });
        written += 1;
      } catch (e) {
        failed += 1;
        firstError ??= e;
      }
    }
  }
  if (failed) {
    try {
      const why = String(firstError?.message ?? firstError ?? 'unknown error').slice(0, 160);
      warn(`WARNING: the finding log did not get ${failed} row(s) (${why}); nothing else changed.`);
    } catch {
      // error-ignored: the warning is the most the log may cost the caller
    }
  }
  return { written, failed };
}

module.exports = {
  SEVERITY,
  WAIT_MS,
  gateStage,
  fromGateRow,
  fromFlakyRow,
  fromCiRow,
  fromTimeRow,
  baseFix,
  doneCheck,
  redOnBase,
  secretFound,
  gateLine,
  testWeakening,
  finding,
  fixLinks,
  qaDeviation,
  external,
  externalRows,
  stagePlan,
  record,
};

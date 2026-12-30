// =============================================================
// lib/gateClass.js: the per-track quick gate by risk class (GL-6). Pure.
//
// gates.byClass (optional) maps a task's class (U, K, D, D+) to a command list like gates.quick. receive and merge
// (also merge --batch and the gate evidence match) take the list for one track from gatesForTask, so every step asks
// for the same commands. A class with no entry, or no byClass at all, gives gates.quick: no change for a project
// without it. gates --full, the base gate and pre-push never read byClass.
//
// The safety valve: a track whose changed files (the real git diff of its branch against the base, never owned_files)
// touch the core floor (lib/mergeGuard.js CORE_PROTECTED: .claude/, CLAUDE.md, git hooks, the queue config and
// scripts) or a gates.raisePaths entry gets the D+ entry (or gates.quick without one), whatever its class says.
// SEC-EASE-2: the rest of protectedPaths no longer raises; gates.raisePaths true restores that. So does a track whose changed files git could not list. The rule that raised it is named.
//
// TEST-EFF-2: receive's probe is the class's own test command with --list (probeFor), and its estimate is held against
// the class's time budget (planBudget, overBudget); see the block above module.exports.
//
// Used by: cli/merge/evidence.mjs (trackGates, trackPlan), cli/merge/receiveChecks.mjs (the probe), gates.mjs (--class).
// Tested in: tests/orchestrator/lib/__tests__/gateClass.test.ts.
// =============================================================
'use strict';

const MG = require('./mergeGuard.js');

const CLASSES = Object.freeze(['U', 'K', 'D', 'D+']);
const RAISED = 'D+';

/**
 * GATE-PATHS-OBJ-1 (review 18.12 H2): the rows of a gate list as { cmd, paths }, the one normaliser the class pick and
 * the gate evidence (lib/gateEvidence.js) share. A row is a command string or an ECO-4 object { cmd, paths }
 * (lib/gatePaths.js): the object's cmd counts like a string, so an object row is never dropped. paths is null (the
 * row always runs and must always be covered) for a string, and for an object whose paths list is missing or not a
 * non-empty list of non-empty strings (fail closed: a row with an unreadable paths list is never skipped). Blank rows
 * and objects without a command string are left out, as blank strings always were. Pure.
 * @param {unknown} list
 * @returns {{ cmd: string, paths: string[]|null }[]}
 */
function gateRows(list) {
  const rows = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (typeof r === 'string') {
      if (r.trim()) rows.push({ cmd: r.trim(), paths: null });
      continue;
    }
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.cmd !== 'string' || !r.cmd.trim()) continue;
    const ok = Array.isArray(r.paths) && r.paths.length > 0 && r.paths.every((p) => typeof p === 'string' && p.trim());
    rows.push({ cmd: r.cmd.trim(), paths: ok ? r.paths.map((p) => p.trim()) : null });
  }
  return rows;
}

/** The commands in a list (strings or { cmd, paths } rows, gateRows), trimmed, without blanks. */
function commandsOf(list) {
  return gateRows(list).map((r) => r.cmd);
}

/** Is gates.byClass set (an object with at least one class list)? */
function byClassOn(gates) {
  const by = gates?.byClass;
  return !!by && typeof by === 'object' && !Array.isArray(by) && CLASSES.some((c) => Array.isArray(by[c]));
}

/**
 * The command list for one class: gates.byClass[cls] when that is a list, else gates.quick.
 * `rows` (GATE-PATHS-OBJ-1) are the same commands with their paths lists (gateRows), for the evidence match
 * (lib/gateEvidence.js covers), which honours a path-skipped row only through its paths.
 * @returns {{ commands: string[], rows: { cmd: string, paths: string[]|null }[], from: string }}
 */
function classList(gates, cls) {
  const by = gates?.byClass;
  const own = byClassOn(gates) && CLASSES.includes(cls) && Array.isArray(by[cls]);
  const rows = gateRows(own ? by[cls] : gates?.quick);
  return { commands: rows.map((r) => r.cmd), rows, from: own ? `gates.byClass.${cls}` : 'gates.quick' };
}

/** How `--class` and `--gate-class` name the list of a task type: by its name, so no command ever goes on a command line. */
const TYPE_ARG = 'type:';

/** The gate list of a task type (lib/taskTypes.js), as classList gives one, or null for a type without gates. */
function typeList(type) {
  const rows = gateRows(type?.gates);
  return rows.length ? { commands: rows.map((r) => r.cmd), rows, from: `taskTypes.${type.name}.gates` } : null;
}

/** The `--class` value for a pick of gatesForTask, or null when the plain quick list runs. */
function classArg(pick, gates) {
  if (pick?.type) return `${TYPE_ARG}${pick.type}`;
  return byClassOn(gates) && CLASSES.includes(pick?.cls) ? pick.cls : null;
}

/**
 * The lists a `--class` value names: at most one class, and any number of `type:<name>`, with a comma between. `cls`: the
 * class, or null. `types`: the lists of the types. Null for a name that is no class and no type with gates: the caller
 * then runs or reuses nothing, since it does not know what must pass.
 * @param {string} arg @param {{ gates?: object, taskTypes?: object }} cfg
 * @returns {{ cls: string|null, types: { commands: string[], rows: object[], from: string }[] }|null}
 */
function readArg(arg, cfg) {
  const names = String(arg ?? '').split(',');
  const classes = names.filter((n) => !n.startsWith(TYPE_ARG));
  if (classes.length > 1 || !classes.every((c) => CLASSES.includes(c))) return null;
  const known = require('./taskTypes.js').typesOf({ cfg }).types;
  const types = names.filter((n) => n.startsWith(TYPE_ARG)).map((n) => typeList(known.get(n.slice(TYPE_ARG.length))?.type));
  return types.includes(null) ? null : { cls: classes[0] ?? null, types };
}

/** These rows with those of the lists after them; a row that is there already comes once. */
function withLists(rows, lists) {
  const seen = new Set();
  return [...rows, ...lists.flatMap((l) => l.rows)].filter((r) => {
    const key = JSON.stringify([r.cmd, r.paths]);
    return !seen.has(key) && seen.add(key);
  });
}

/** The first changed file on a protected path, with the entry it matched: { path, entry } or null. */
function protectedHit(files, protectedPaths) {
  const list = [...MG.CORE_PROTECTED, ...(Array.isArray(protectedPaths) ? protectedPaths : MG.withPaths(undefined))];
  for (const f of files ?? []) {
    const entry = list.find((e) => MG.inList(f, [e]));
    if (entry) return { path: String(f).replace(/\\/g, '/'), entry };
  }
  return null;
}

/**
 * SEC-EASE-2: the raise list one rule reads for the solo gate (gatesForTask), the batch gate (cli/merge.mjs
 * batchGateSet) and the mission's security flag (missionText.js guardFileHit): gates.raisePaths when a list, every
 * protected path when gates.raisePaths is true (the old raise), else none (protectedHit still adds the core floor).
 * `field` names the source in the raise rule. Pure.
 * @param {{ raisePaths?: string[]|boolean }|null|undefined} gates
 * @param {string[]|undefined} protectedPaths
 * @returns {{ raise: string[], field: string }}
 */
function raiseList(gates, protectedPaths) {
  if (Array.isArray(gates?.raisePaths)) return { raise: gates.raisePaths, field: 'gates.raisePaths' };
  if (gates?.raisePaths === true) return { raise: Array.isArray(protectedPaths) ? protectedPaths : MG.withPaths(undefined), field: 'protectedPaths' };
  return { raise: [], field: 'the core floor' };
}

/**
 * The quick gate for one track. `changedFiles` is the branch's git diff against its base (null: git could not say).
 * Returns { asked, cls, commands, from, rule }: asked = the task's class, cls = the class whose list runs (D+ when
 * raised), rule = why it was raised (null when not).
 * `type`: the task's type (lib/taskTypes.js typeOf). Its gates replace the class's list, and the pick then has `type`, its
 * name. A raise is above it: then the D+ list runs, or the type's own when the project has none.
 * @param {{ class?: string } | null} task
 * @param {string[] | null} changedFiles
 * @param {{ gates?: object, protectedPaths?: string[], migrations?: { folder?: string } | null, type?: object|null }} cfg
 */
function gatesForTask(task, changedFiles, { gates, protectedPaths, migrations = null, type = null } = {}) {
  const asked = typeof task?.class === 'string' ? task.class.trim() : null;
  const own = typeList(type);
  if (!own && !byClassOn(gates)) return { asked, cls: asked, ...classList(gates, asked), rule: null };
  let cls = asked;
  let rule = null;
  // RAISE-1: gates.raisePaths, when a list, is the raise list (the floor still counts). SEC-EASE-2 (owner 17.12): without
  // a list only the floor (CORE_PROTECTED) raises, so a protected path no longer puts redteam into a receive gate;
  // gates.raisePaths true restores the old raise on every protected path (protectedPaths).
  const { raise, field } = raiseList(gates, protectedPaths);
  // A type's own list can be lighter than D+ whatever its base, so a typed D+ task is looked at too.
  if (own || asked !== RAISED) {
    if (!Array.isArray(changedFiles)) rule = 'the changed files are not known (git diff against the base failed)';
    else {
      const hit = protectedHit(changedFiles, raise);
      // AUD-B1-5: a migration file raises too (the solo merge path; the batch already gates a migr_block task in full).
      const migr = hit ? null : changedFiles.find((f) => MG.isMigrationPath(f, migrations));
      if (hit) rule = `protected path ${hit.path} (${field} entry ${hit.entry})`;
      else if (migr) rule = `migration file ${String(migr).replace(/\\/g, '/')}`;
    }
    if (rule) cls = RAISED;
  }
  const list = classList(gates, cls);
  return own && (!rule || !list.commands.length) ? { asked, cls, ...own, rule, type: type.name } : { asked, cls, ...list, rule };
}

/** The phrase for the gate output line: which list runs, and the rule that raised it. */
function line(pick) {
  if (!pick) return '';
  if (pick.rule) return `class ${pick.asked ?? '?'} raised to ${pick.cls} by ${pick.rule}: ${pick.from}`;
  return `class ${pick.asked ?? '?'}: ${pick.from}`;
}

// ---- TEST-EFF-2: receive's probe from the track's own list, and the plan's time budget -----------------------------
// Codex review 12.12: receiveChecks.wideProbe was one fixed command (test-changed --gate --list) for every track, while
// the gate ran the class's list: a U track (lint only) got a needless dependency scan, and a K track (--unit-only) was
// judged by the D pick. Now the probe is the class's own test command with the probe's flags added (probeFor), and its
// estimate is held against the class's time budget (planBudget, planEstimate).

/** The estimated-time budget (seconds) of a receive plan per class; receiveChecks.planBudgetSec.<class> overrides one. */
const PLAN_BUDGET_SEC = Object.freeze({ U: 20, K: 45, D: 180, 'D+': 300 });

/** The words of a command: a double- or single-quoted part stays one word (with its quotes), else runs of non-space. */
function words(cmd) {
  return String(cmd ?? '').match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
}

/** The program part of a command: its words before the first flag (`node scripts/test-changed.mjs`). */
function programOf(cmd) {
  const w = words(cmd);
  const i = w.findIndex((x) => x.startsWith('-'));
  return i < 0 ? w : w.slice(0, i);
}

/**
 * The probe receive runs for one track (`pick` from gatesForTask). `wideProbe` empty: none. Without gates.byClass: the
 * fixed wideProbe, as before (the fallback). With it: the first command of the track's own list whose words start with
 * wideProbe's program part, with wideProbe's flags it lacks added (K `... --gate --unit-only` gives
 * `... --gate --unit-only --list`), so the probe plans exactly what the gate will run. A list with no such command (U:
 * lint only) gets no probe: the gate runs no test pick to judge. Nor does a type's own list: a wide gate is put off to one
 * that runs later, and the full gate before a push has none of the type's commands. Pure.
 * @returns {{ command: string|null, from: string, why?: string }}
 */
function probeFor(pick, wideProbe, gates) {
  const probe = typeof wideProbe === 'string' ? wideProbe.trim() : '';
  if (!probe) return { command: null, from: 'receiveChecks.wideProbe', why: 'receiveChecks.wideProbe is not set' };
  if (pick?.type) return { command: null, from: pick.from, why: `${pick.from} is never put off` };
  if (!byClassOn(gates)) return { command: probe, from: 'receiveChecks.wideProbe' };
  const prog = programOf(probe);
  const flags = words(probe).slice(prog.length);
  for (const c of commandsOf(pick?.commands)) {
    const w = words(c);
    if (!prog.length || w.length < prog.length || prog.some((x, i) => w[i] !== x)) continue;
    return { command: [...w, ...flags.filter((f) => !w.includes(f))].join(' '), from: `${pick?.from ?? 'gates.quick'} (\`${c}\`)` };
  }
  return {
    command: null,
    from: pick?.from ?? 'gates.quick',
    why: `${pick?.from ?? 'gates.quick'} runs no \`${prog.join(' ')}\` command, so there is no test pick to probe`,
  };
}

/**
 * The time budget (seconds) of a plan for class `cls`: receiveChecks.planBudgetSec.<cls> when a number over 0, else
 * PLAN_BUDGET_SEC. Off (null): planBudgetSec false or 0, the class's entry false, 0 or null, or a class with no budget.
 */
function planBudget(cls, receiveChecks) {
  const own = receiveChecks?.planBudgetSec;
  if (own === false || own === 0) return null;
  const v = own && typeof own === 'object' && !Array.isArray(own) && cls != null ? own[cls] : undefined;
  if (v === false || v === 0 || v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  return Object.prototype.hasOwnProperty.call(PLAN_BUDGET_SEC, cls) ? PLAN_BUDGET_SEC[cls] : null;
}

/** The estimate line of a --list probe, after optional `name:` prefixes: `test:changed: estimate 123 s ...`. */
const ESTIMATE_LINE = /^(?:[\w.-]+:\s*)*estimate (\d+(?:\.\d+)?) s\b/;

/** OPT-3: the pick's makeup on the estimate line (scripts/test-changed.mjs estimateLine): `: 3 unit, 1 e2e, 0 heavy (`. */
const MAKEUP = /\btest files: (\d+) unit, (\d+) e2e, (\d+) heavy\b/;

/**
 * The first estimate line in the probe's output: { seconds, line }, plus { unit, e2e, heavy } when the line names the
 * pick's makeup (OPT-3; an older picker's line has none, so the makeup stays unknown), or null when it printed none. Pure.
 */
function planEstimate(lines) {
  for (const raw of lines ?? []) {
    const l = String(raw).trim();
    const m = ESTIMATE_LINE.exec(l);
    if (!m) continue;
    const k = MAKEUP.exec(l);
    return { seconds: Number(m[1]), line: l, ...(k ? { unit: Number(k[1]), e2e: Number(k[2]), heavy: Number(k[3]) } : {}) };
  }
  return null;
}

/** Over budget: the phrase for the deferral line, or null when the estimate fits (or either is unknown). Pure. */
function overBudget(estimate, budgetSec, cls) {
  if (!estimate || !Number.isFinite(estimate.seconds) || !(budgetSec > 0) || estimate.seconds <= budgetSec) return null;
  return `estimated ${estimate.seconds} s, over the class ${cls ?? '?'} budget of ${budgetSec} s (receiveChecks.planBudgetSec)`;
}

module.exports = {
  CLASSES, PLAN_BUDGET_SEC, RAISED, TYPE_ARG, byClassOn, classArg, classList, commandsOf, gateRows, gatesForTask, line, overBudget, planBudget,
  planEstimate, probeFor, programOf, protectedHit, raiseList, readArg, withLists, words,
};

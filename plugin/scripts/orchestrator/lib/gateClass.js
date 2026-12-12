// =============================================================
// lib/gateClass.js: the per-track quick gate by risk class (GL-6). Pure.
//
// gates.byClass (optional) maps a task's class (U, K, D, D+) to a command list like gates.quick. receive and merge
// (also merge --batch and the gate evidence match) take the list for one track from gatesForTask, so every step asks
// for the same commands. A class with no entry, or no byClass at all, gives gates.quick: no change for a project
// without it. gates --full, the base gate and pre-push never read byClass.
//
// The safety valve: a track whose changed files (the real git diff of its branch against the base, never owned_files)
// touch a protected path (lib/mergeGuard.js: CORE_PROTECTED plus protectedPaths; guards, hooks, the orchestrator
// scripts with the merge lock, gates and store, the queue config) gets the D+ entry (or gates.quick without one),
// whatever its class says. So does a track whose changed files git could not list. The rule that raised it is named.
//
// Used by: cli/merge/evidence.mjs (trackGates), gates.mjs (--class).
// Tested in: tests/orchestrator/lib/__tests__/gateClass.test.ts.
// =============================================================
'use strict';

const MG = require('./mergeGuard.js');

const CLASSES = Object.freeze(['U', 'K', 'D', 'D+']);
const RAISED = 'D+';

/** The commands in a list, trimmed, without blanks. */
function commandsOf(list) {
  return (Array.isArray(list) ? list : []).filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim());
}

/** Is gates.byClass set (an object with at least one class list)? */
function byClassOn(gates) {
  const by = gates?.byClass;
  return !!by && typeof by === 'object' && !Array.isArray(by) && CLASSES.some((c) => Array.isArray(by[c]));
}

/**
 * The command list for one class: gates.byClass[cls] when that is a list, else gates.quick.
 * @returns {{ commands: string[], from: string }}
 */
function classList(gates, cls) {
  const by = gates?.byClass;
  if (byClassOn(gates) && CLASSES.includes(cls) && Array.isArray(by[cls])) return { commands: commandsOf(by[cls]), from: `gates.byClass.${cls}` };
  return { commands: commandsOf(gates?.quick), from: 'gates.quick' };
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
 * The quick gate for one track. `changedFiles` is the branch's git diff against its base (null: git could not say).
 * Returns { asked, cls, commands, from, rule }: asked = the task's class, cls = the class whose list runs (D+ when
 * raised), rule = why it was raised (null when not).
 * @param {{ class?: string } | null} task
 * @param {string[] | null} changedFiles
 * @param {{ gates?: object, protectedPaths?: string[] }} cfg
 */
function gatesForTask(task, changedFiles, { gates, protectedPaths } = {}) {
  const asked = typeof task?.class === 'string' ? task.class.trim() : null;
  if (!byClassOn(gates)) return { asked, cls: asked, commands: commandsOf(gates?.quick), from: 'gates.quick', rule: null };
  let cls = asked;
  let rule = null;
  if (asked !== RAISED) {
    if (!Array.isArray(changedFiles)) rule = 'the changed files are not known (git diff against the base failed)';
    else {
      const hit = protectedHit(changedFiles, protectedPaths);
      if (hit) rule = `protected path ${hit.path} (protectedPaths entry ${hit.entry})`;
    }
    if (rule) cls = RAISED;
  }
  return { asked, cls, ...classList(gates, cls), rule };
}

/** The phrase for the gate output line: which list runs, and the rule that raised it. */
function line(pick) {
  if (!pick) return '';
  if (pick.rule) return `class ${pick.asked ?? '?'} raised to ${pick.cls} by ${pick.rule}: ${pick.from}`;
  return `class ${pick.asked ?? '?'}: ${pick.from}`;
}

module.exports = { CLASSES, RAISED, byClassOn, classList, commandsOf, gatesForTask, line, protectedHit };

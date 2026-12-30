// =============================================================
// modelRouting.js: provider-agnostic per-task and per-class model and effort routing (SEAM-1).
//
// Why: tasks need different model tiers and reasoning effort (light work on a smaller model, deep work on a stronger
// one), and external launchers or multi-provider teams need neutral model identifiers rather than one vendor's list.
//
// Task fields:
//   model   optional non-empty identifier (e.g. "sonnet", "opus", "gpt-5", "pro", "bedrock/claude-sonnet-4")
//   effort  optional tier: "low" | "medium" | "high" | "max"
//
// Config (`models` in queue.config.json, already an object setting):
//   models.byClass         { K: "sonnet", D: { model: "opus", effort: "high" } }
//   models.effortByClass   { K: "low", D: "high" }
//   Existing per-agent entries (`models.track`, `models["reviewer-docs"]`) stay untouched.
//   Set one with `ravenseat settings set models.byClass.<class> <model>` or models.effortByClass.<class> (classRoute;
//   the row is in lib/settingsRegistry.js, the parse and the write in lib/settingsView.js).
//
// Resolution order (resolveTaskRouting):
//   model:          task.model -> the task's own type -> models.byClass[task.class] -> null (adapter decides)
//   explicitEffort: task.effort -> the task's own type -> models.effortByClass[task.class] -> models.byClass[task.class].effort -> null
//   effort:         explicitEffort ?? effortFor(task.class)
//
// Pure, no I/O. Used by lib/logic/validate.js, lib/settingsRegistry.js, lib/settingsView.js, cli/tasks.mjs,
// cli/taskEdit.mjs and cli/run.mjs. Tested in lib/__tests__/modelRouting.test.ts and modelClassSettings.test.ts.
// =============================================================
'use strict';

const { effortFor } = require('./logic/missionDescriptor.js');

/** Allowed reasoning/thinking effort levels across providers. */
const EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'max']);

/** Safe provider-agnostic model identifier (no whitespace, quotes, or control characters). */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;

function cleanModel(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s && MODEL_PATTERN.test(s) ? s : null;
}

function cleanEffort(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase();
  return EFFORT_LEVELS.includes(s) ? s : null;
}

/** Validation errors for task.model (empty when missing, null, or valid). */
function modelErrors(task) {
  if (!task || typeof task !== 'object') return [];
  const v = task.model;
  if (v == null || v === '') return [];
  if (typeof v !== 'string') return ['model must be text (a model identifier, e.g. "sonnet" or "pro")'];
  const s = v.trim();
  if (!MODEL_PATTERN.test(s)) {
    return ['model must be 1 to 120 characters of letters, digits and . _ : / @ - (no spaces)'];
  }
  return [];
}

/** Validation errors for task.effort (empty when missing, null, or valid). */
function effortErrors(task) {
  if (!task || typeof task !== 'object') return [];
  const v = task.effort;
  if (v == null || v === '') return [];
  if (typeof v !== 'string' || !EFFORT_LEVELS.includes(v.trim().toLowerCase())) {
    return [`effort must be one of ${EFFORT_LEVELS.join(', ')}`];
  }
  return [];
}

/** Normalize task.model and task.effort in place (trim, lowercase effort, drop empty/null). */
function normalizeModelAndEffort(task) {
  if (!task || typeof task !== 'object') return task;
  if ('model' in task) {
    const s = typeof task.model === 'string' ? task.model.trim() : '';
    if (s) task.model = s;
    else delete task.model;
  }
  if ('effort' in task) {
    const s = typeof task.effort === 'string' ? task.effort.trim().toLowerCase() : '';
    if (s) task.effort = s;
    else delete task.effort;
  }
  return task;
}

/**
 * A setting key of the class routing (MODEL-CLASS-SET-1): `models.byClass.<class>` or `models.effortByClass.<class>` as
 * { field, cls, known }, null for any other key. The class is everything after the field; `known` is false for a name
 * that is no task class, so the settings can refuse it with the classes in the text.
 * @param {unknown} key
 * @returns {{ field: 'byClass'|'effortByClass', cls: string, known: boolean } | null}
 */
function classRoute(key) {
  const m = /^models\.(byClass|effortByClass)\.(.+)$/.exec(String(key ?? ''));
  return m ? { field: m[1], cls: m[2], known: taskClasses().includes(m[2]) } : null;
}

/** The task classes (lib/logic/base.js), loaded on first use: this file is read by hooks that never ask. */
function taskClasses() {
  return [...require('./logic/base.js').CLASSES];
}

/** A class's model name, or null: malformed, or "none", which counts as not set as it does for models.<agent>. */
function classModelName(value) {
  const s = cleanModel(value);
  return s && s.toLowerCase() !== 'none' ? s : null;
}

/**
 * Class-level default model from `config.models.byClass[cls]`.
 * Accepts either a plain string ("sonnet") or `{ model, effort? }`.
 */
function resolveClassModel(cls, modelsCfg) {
  const entry = modelsCfg?.byClass?.[cls];
  if (typeof entry === 'string') return classModelName(entry);
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) return classModelName(entry.model);
  return null;
}

/**
 * Class-level default effort from `config.models.effortByClass[cls]` or `config.models.byClass[cls].effort`.
 */
function resolveClassEffort(cls, modelsCfg) {
  const explicit = cleanEffort(modelsCfg?.effortByClass?.[cls]);
  if (explicit) return explicit;
  const entry = modelsCfg?.byClass?.[cls];
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) return cleanEffort(entry.effort);
  return null;
}

/**
 * Resolve effective `{ model, effort, explicitEffort }` for a task given `config.models`.
 * `model` is null when neither task nor class config sets one (the client adapter's own default applies).
 * `explicitEffort` is non-null only when task.effort, models.effortByClass or models.byClass[cls].effort sets it,
 * so default tasks keep byte-identical dispatch output.
 * @param {{ class?: string, model?: string|null, effort?: string|null }} task
 * @param {Record<string, unknown>|null|undefined} [modelsCfg]
 * @param {{ model?: string|null, effort?: string|null }|null} [typed] what the task's own type gives this client (lib/routeTable.js modelFor)
 * @returns {{ model: string|null, effort: string, explicitEffort: string|null }}
 */
function resolveTaskRouting(task, modelsCfg = null, typed = null) {
  const cls = task?.class;
  const model = cleanModel(task?.model) ?? typed?.model ?? resolveClassModel(cls, modelsCfg) ?? null;
  const explicitEffort = cleanEffort(task?.effort) ?? typed?.effort ?? resolveClassEffort(cls, modelsCfg) ?? null;
  const effort = explicitEffort ?? effortFor(cls);
  return { model, effort, explicitEffort };
}

module.exports = {
  EFFORT_LEVELS,
  MODEL_PATTERN,
  modelErrors,
  effortErrors,
  normalizeModelAndEffort,
  classRoute,
  taskClasses,
  resolveClassModel,
  resolveClassEffort,
  resolveTaskRouting,
};

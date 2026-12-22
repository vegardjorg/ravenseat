// =============================================================
// modelPresets.js: three ready-made choices for the model and effort per task class (MODEL-BOARD-SIMPLE-1).
//
// The table PRESETS says what each choice sets in models.byClass.<class> and models.effortByClass.<class>
// (lib/modelRouting.js); nothing here writes. planOf gives the settings to change, each with the value it has now, so
// the caller can show them first and put them back. The board's Models card (queue-board/board/settings.js
// modelsSection) draws modelsView, sent by GET /api/settings; the CLI and setup can use the same table.
//
// In a preset's `set`: a name is the value, null removes the class value (the standard applies), and a field that is
// left out is not touched. No preset names an agent (models.<agent>), so the reviewers never change here.
//
// Pure, no I/O. Used by queue-board/api/settings.mjs. Tested in lib/__tests__/modelBoardSimple.test.ts.
// =============================================================
'use strict';

const MR = require('./modelRouting.js');
const { openTask } = require('./logic/base.js');
const { AGENT_MODELS } = require('./logic/agents.js');
const { effortFor } = require('./logic/missionDescriptor.js');
const { clientOf } = require('./taskFields.js');

/** The task classes in plain words, in the order the card shows them. */
const CLASS_ROWS = Object.freeze([
  Object.freeze({ cls: 'K', label: 'Small task' }),
  Object.freeze({ cls: 'D', label: 'Normal task' }),
  Object.freeze({ cls: 'D+', label: 'Critical task' }),
  Object.freeze({ cls: 'U', label: 'Investigation' }),
]);

const FIELDS = Object.freeze([
  Object.freeze({ field: 'model', key: 'byClass' }),
  Object.freeze({ field: 'effort', key: 'effortByClass' }),
]);

const NONE = Object.freeze({ model: null, effort: null });

const PRESETS = Object.freeze([
  Object.freeze({
    id: 'standard',
    label: 'Standard',
    text: "No own values: every task type runs on its agent's model with the standard effort.",
    set: Object.freeze({ K: NONE, D: NONE, 'D+': NONE, U: NONE }),
  }),
  Object.freeze({
    id: 'save',
    label: 'Save tokens',
    text: 'A lighter model for small tasks, and less effort on normal tasks and investigations. Critical tasks keep their model.',
    set: Object.freeze({
      K: Object.freeze({ model: 'sonnet', effort: null }),
      D: Object.freeze({ model: null, effort: 'medium' }),
      // No model here on purpose: this choice never lowers the model of a critical task.
      'D+': Object.freeze({ effort: null }),
      U: Object.freeze({ model: null, effort: 'low' }),
    }),
  }),
  Object.freeze({
    id: 'quality',
    label: 'Highest quality',
    text: 'Opus with high effort for every task type, and the most effort for critical tasks. Uses more tokens.',
    set: Object.freeze({
      K: Object.freeze({ model: 'opus', effort: 'high' }),
      D: Object.freeze({ model: 'opus', effort: 'high' }),
      'D+': Object.freeze({ model: 'opus', effort: 'max' }),
      U: Object.freeze({ model: 'opus', effort: 'high' }),
    }),
  }),
]);

/**
 * The presets for the orchestrator's client. The model names in the table are the default client's, so for another
 * client (`names` false) they are left out: only the effort is set, and an own model name stays. Standard still removes
 * both.
 */
function presetsFor(names = true) {
  if (names) return PRESETS;
  return PRESETS.map((p) => {
    if (p.id === 'standard') return p;
    const effortOnly = ([cls, v]) => [cls, { effort: v.effort }];
    const text = p.id === 'save' ? 'Less effort on normal tasks and investigations. The model names stay as they are.' : 'High effort for every task type, and the most for critical tasks. The model names stay as they are. Uses more tokens.';
    return { ...p, text, set: Object.fromEntries(Object.entries(p.set).map(effortOnly)) };
  });
}

/** The class values in force: { K: { model, effort }, ... }, null where none is set. */
function classValues(models) {
  return Object.fromEntries(
    CLASS_ROWS.map(({ cls }) => [cls, { model: MR.resolveClassModel(cls, models), effort: MR.resolveClassEffort(cls, models) }]),
  );
}

/**
 * What a preset would change from `values` (classValues): [{ key, cls, name, field, set, next }]. `next` is the text for
 * `settings set <key> <text>` ('none' removes the value) and `set` the value now (null: none), as the board's shared
 * apply and undo take them (board/statistics.js thinkingApply).
 */
function planOf(preset, values) {
  const out = [];
  for (const { cls, label } of CLASS_ROWS)
    for (const { field, key } of FIELDS) {
      const want = preset.set[cls]?.[field];
      if (want === undefined || want === values[cls][field]) continue;
      out.push({ key: `models.${key}.${cls}`, cls, field, name: `${label.toLowerCase()} ${field}`, set: values[cls][field], next: want ?? 'none' });
    }
  return out;
}

/**
 * The preset the values are, or null (own values: Custom). A field the preset leaves out counts as its own only when it
 * is unset or what another preset writes there, so an own model for critical tasks shows as Custom.
 */
function currentPreset(presets, values) {
  const fits = (p, cls, field) => {
    const now = values[cls][field];
    const want = p.set[cls]?.[field];
    return want !== undefined ? now === want : now === null || presets.some((x) => x.set[cls]?.[field] === now);
  };
  return presets.find((p) => CLASS_ROWS.every(({ cls }) => FIELDS.every(({ field }) => fits(p, cls, field))))?.id ?? null;
}

/** A value in words: the name, or "standard" (with the class's own effort for an effort). */
function valueWords(cls, field, value) {
  if (value !== null && value !== 'none') return value;
  return field === 'effort' ? `standard (${effortFor(cls)})` : 'standard';
}

/** A plan as one line per task class: "model standard to sonnet, effort high to low", or "no change". */
function planLines(plan) {
  return CLASS_ROWS.map(({ cls, label }) => {
    const parts = plan.filter((c) => c.cls === cls).map((c) => `${c.field} ${valueWords(cls, c.field, c.set)} to ${valueWords(cls, c.field, c.next)}`);
    return { cls, label, text: parts.join(', ') || 'no change' };
  });
}

/**
 * Everything the Models card shows. `host` is the orchestrator's client and `defaultHost` the client whose model names
 * AGENT_MODELS holds. `freeText`: another client is used (the host, or an open task's own), so a model name is typed.
 */
function modelsView({ config, queue, host, defaultHost }) {
  const names = host === defaultHost;
  const values = classValues(config?.models);
  const presets = presetsFor(names);
  const otherClient = (o) => openTask(o) && ![null, defaultHost].includes(clientOf(o));
  return {
    freeText: !names || (queue?.tasks ?? []).some(otherClient),
    models: names ? [...AGENT_MODELS] : [],
    efforts: [...MR.EFFORT_LEVELS],
    current: currentPreset(presets, values),
    presets: presets.map((p) => {
      const changes = planOf(p, values);
      return { id: p.id, label: p.label, text: p.text, changes, lines: planLines(changes) };
    }),
    rows: CLASS_ROWS.map(({ cls, label }) => ({
      cls,
      label,
      ...values[cls],
      modelKey: `models.byClass.${cls}`,
      effortKey: `models.effortByClass.${cls}`,
      standardEffort: effortFor(cls),
      // A name the list does not know is kept; with the default client it has no effect (lib/settingsView.js warns too).
      unknown: names && values[cls].model !== null && !AGENT_MODELS.includes(values[cls].model),
    })),
  };
}

module.exports = { CLASS_ROWS, PRESETS, presetsFor, classValues, planOf, currentPreset, planLines, modelsView };

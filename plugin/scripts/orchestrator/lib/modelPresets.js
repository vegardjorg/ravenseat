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
// What a value does is never guessed from the setting: runner asks the client's own dispatch which agent and model a
// task of the class starts with. WHY: an effort can only pick another agent, and that agent can have another model
// (models.track against models.track-d), so a changed effort can change the model; and two effort levels can run the
// same. A level the dispatch shows no effect of is neither set nor promised.
//
// Pure, no I/O (the dispatch is passed in). Used by queue-board/api/settings.mjs. Tested in
// lib/__tests__/modelBoardSimple.test.ts.
// =============================================================
'use strict';

const MR = require('./modelRouting.js');
const { openTask } = require('./logic/base.js');
const { AGENT_MODELS } = require('./logic/agents.js');
const { effortFor, missionDescriptor } = require('./logic/missionDescriptor.js');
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

/**
 * The three choices. `text` is for the client whose model names the table holds, `effortText` for another one (only the
 * effort is set there). No level equals the class's standard in effect: low for an investigation and max for a critical
 * task run as the standard does, so they are not here.
 */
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
    text: 'A lighter model for small tasks, and less effort on normal tasks. Critical tasks are not changed.',
    effortText: 'Less effort on normal tasks. Critical tasks are not changed.',
    set: Object.freeze({
      K: Object.freeze({ model: 'sonnet', effort: null }),
      D: Object.freeze({ model: null, effort: 'medium' }),
      // Nothing here on purpose, not even the effort: another effort can pick an agent with a lower model.
      'D+': Object.freeze({}),
      U: NONE,
    }),
  }),
  Object.freeze({
    id: 'quality',
    label: 'Highest quality',
    text: 'Opus for every task type, with high effort on small tasks and investigations too. Uses more tokens.',
    effortText: 'High effort on small tasks and investigations too. Uses more tokens.',
    set: Object.freeze({
      K: Object.freeze({ model: 'opus', effort: 'high' }),
      // The standard effort is already high for these two.
      D: Object.freeze({ model: 'opus', effort: null }),
      'D+': Object.freeze({ model: 'opus', effort: null }),
      U: Object.freeze({ model: 'opus', effort: 'high' }),
    }),
  }),
]);

const NO_EFFECT_TEXT = 'Changes nothing here: this client takes no model or effort from the queue.';

/**
 * What a task of a class starts with: run(cls, { model, effort }) gives { agent, model } from the client's own
 * dispatch (`dispatch(descriptor)`, lib/clients/<client>/), each null when the client does not say. A null value is the
 * class's standard. A dispatch that throws says nothing, which counts as no effect.
 */
function runner(client, dispatch) {
  const text = (v) => (typeof v === 'string' && v ? v : null);
  return (cls, value) => {
    const route = MR.resolveTaskRouting({ class: cls, model: value.model, effort: value.effort });
    try {
      const x = dispatch(missionDescriptor({ id: 'preview', class: cls }, { client, ...route }));
      // The agent without the plugin prefix (ravenseat:track is track), as in the setting models.<agent>.
      return { agent: text(x?.subagent_type)?.replace(/^[^:]+:/, '') ?? null, model: text(x?.model) };
    } catch {
      return { agent: null, model: null }; // error-ignored: an unknown host or a refused descriptor proves no effect
    }
  };
}

/**
 * The same for a project that starts its tracks with its own command (tracks.launch, lib/trackLauncher.js): that command
 * gets the model and the effort as they are (RAVENSEAT_MODEL, RAVENSEAT_EFFORT), so every effort level counts.
 */
const launchRunner = (cls, value) => {
  const { model, effort } = MR.resolveTaskRouting({ class: cls, model: value.model, effort: value.effort });
  return { agent: null, model, effort, launched: true };
};

const sameRun = (a, b) => a.agent === b.agent && a.model === b.model && a.effort === b.effort;

/** The effort levels in groups that start a task the same way: [['low', 'medium'], ['high', 'max']]. */
function effortGroups(run) {
  const groups = [];
  for (const effort of MR.EFFORT_LEVELS) {
    const now = run('K', { model: null, effort });
    const found = groups.find((g) => sameRun(g.run, now));
    if (found) found.levels.push(effort);
    else groups.push({ run: now, levels: [effort] });
  }
  return groups.map((g) => g.levels);
}

/** The line under Adjust about effort levels that run the same, or null when each one differs. */
function effortNote(groups) {
  if (groups.length === 1) return 'Effort changes nothing with this client.';
  const same = groups.filter((g) => g.length > 1).map((g) => `${g.slice(0, -1).join(', ')} and ${g.at(-1)} run the same`);
  return same.length ? `Effort with this client: ${same.join(', and ')}.` : null;
}

/**
 * The presets for the orchestrator's client. The model names in the table are the default client's, so for another
 * client (`names` false) they are left out: only the effort is set, and an own model name stays. Without `effort` (the
 * client shows no effect of any level) that is left out too. Standard always removes both.
 */
function presetsFor({ names = true, effort = true } = {}) {
  if (names && effort) return PRESETS;
  return PRESETS.map((p) => {
    if (p.id === 'standard') return p;
    const kept = ([cls, v]) => [cls, Object.fromEntries(Object.entries(v).filter(([f]) => (f === 'model' ? names : effort)))];
    return { ...p, text: effort ? p.effortText : NO_EFFECT_TEXT, set: Object.fromEntries(Object.entries(p.set).map(kept)) };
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

/** A setting's value in words: the name, or "standard" (with the class's own effort for an effort). */
function valueWords(cls, field, value) {
  if (value !== null && value !== 'none') return value;
  return field === 'effort' ? `standard (${effortFor(cls)})` : 'standard';
}

/** The model a task really starts with, in words; a name that is set but not taken by the client is said. */
function modelWords(run, set) {
  const runs = run.model ?? (run.launched ? "the launch command's own" : "the agent file's own");
  return set && run.model !== set ? `${runs} (${set} is set but not taken here)` : runs;
}

/**
 * One class's changes (planOf) in words, from what a task starts with before and after: "effort standard (high) to
 * medium, agent track-d to track, model opus to sonnet". A setting that changes nothing is said to.
 */
function lineText(cls, now, changes, run) {
  if (!changes.length) return 'no change';
  const next = { ...now };
  for (const c of changes) next[c.field] = c.next === 'none' ? null : c.next;
  const before = run(cls, now);
  const after = run(cls, next);
  const moved = before.agent !== after.agent;
  const words = (c) => `${c.field} ${valueWords(cls, c.field, c.set)} to ${valueWords(cls, c.field, c.next)}`;
  // A change is idle when the task starts the same way without it.
  const idle = changes.filter((c) => sameRun(run(cls, { ...next, [c.field]: c.set }), after));
  const parts = changes.filter((c) => c.field === 'effort' && !idle.includes(c)).map(words);
  if (moved) parts.push(`agent ${before.agent ?? 'unknown'} to ${after.agent ?? 'unknown'}`);
  if (before.model !== after.model) parts.push(`model ${modelWords(before, now.model)} to ${modelWords(after, next.model)}`);
  else if (moved) parts.push(after.model ? `model still ${after.model}` : "model: each agent file's own");
  if (idle.length) parts.push(`${idle.map(words).join(' and ')} (no effect here)`);
  return parts.join(', ');
}

/** A plan as one line per task class: [{ cls, label, text }]. */
function planLines(plan, values, run) {
  return CLASS_ROWS.map(({ cls, label }) => ({ cls, label, text: lineText(cls, values[cls], plan.filter((c) => c.cls === cls), run) }));
}

/** "Starts agent track with model opus.", or null when the client says neither. */
function runWords({ agent, model, effort, launched }) {
  if (launched) return `Your launch command gets ${model ? `model ${model}` : 'no model'} and effort ${effort}.`;
  if (!agent && !model) return null;
  const name = model ? `model ${model}` : "the agent file's own model";
  return agent ? `Starts agent ${agent} with ${name}.` : `Starts with ${name}.`;
}

/**
 * Everything the Models card shows. `host` is the orchestrator's client, `defaultHost` the client whose model names
 * AGENT_MODELS holds, and `dispatch(descriptor)` the dispatch of the descriptor's client (it reads models.<agent> from
 * the config itself). `freeText`: another client is used (the host, or an open task's own), so a model name is typed.
 */
function modelsView({ config, queue, host, defaultHost, dispatch }) {
  const names = host === defaultHost;
  const values = classValues(config?.models);
  const run = require('./trackLauncher.js').isEnabled(config) ? launchRunner : runner(host, dispatch);
  const groups = effortGroups(run);
  const presets = presetsFor({ names, effort: groups.length > 1 });
  const otherClient = (o) => openTask(o) && ![null, defaultHost].includes(clientOf(o));
  return {
    freeText: !names || (queue?.tasks ?? []).some(otherClient),
    models: names ? [...AGENT_MODELS] : [],
    efforts: [...MR.EFFORT_LEVELS],
    effortNote: effortNote(groups),
    current: currentPreset(presets, values),
    presets: presets.map((p) => {
      const changes = planOf(p, values);
      return { id: p.id, label: p.label, text: p.text, changes, lines: planLines(changes, values, run) };
    }),
    rows: CLASS_ROWS.map(({ cls, label }) => {
      const now = run(cls, values[cls]);
      return {
        cls,
        label,
        ...values[cls],
        modelKey: `models.byClass.${cls}`,
        effortKey: `models.effortByClass.${cls}`,
        standardEffort: effortFor(cls),
        starts: runWords(now),
        // A name the client does not take is kept, and has no effect with it (lib/settingsView.js warns too).
        unknown: values[cls].model !== null && now.model !== values[cls].model,
      };
    }),
  };
}

module.exports = { CLASS_ROWS, PRESETS, presetsFor, runner, effortGroups, classValues, planOf, currentPreset, planLines, modelsView };

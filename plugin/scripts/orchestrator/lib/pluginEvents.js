// =============================================================
// pluginEvents.js: the events a plugin can watch (PLUGIN-EVENTS-1): the public name of every time log row, the groups, the
// star, and the batch format ravenseat.events.v1. The user-facing reference is plugin/docs/queue/plugins.md.
//
// NAMES: PUBLIC maps a row's own `event` word to a public name, so the log's words can change without breaking a plugin. A
// row without a public name comes as log.<its word>, so a new row is never lost. When it gets a public name later, a
// plugin that named log.<word> still gets it (matches). The part before the dot is the group ("gate.*").
// NOT HERE: the seven direct events (lib/userHooks.js EVENTS). They are never a row of the log, so no group and no star
// ever reaches a step that waits for a plugin.
//
// FORMAT: one batch on stdin, V1_FIELDS. The named fields only grow (a contract test pins them); `data` is the row as it
// lies in the log and may change with any version. The log can be written by any agent, so it is data, never proof.
//
// NO LOOPS: a plugin runs with CHAIN_ENV, the names of the plugins that led to this run, its own last. What it starts
// inherits that, lib/timeLogArchive.js appendText stamps the names on each row as `via`, and a plugin never gets a row
// with its own name there. A row that already has a `via` of its own (setting-changed: a text) keeps it, and the names go in
// `pluginChain`.
//
// Pure, no requires. Used by: lib/userHooks.js, lib/pluginManifest.js, lib/hookCatalog.js, lib/pluginPump.js,
// lib/timeLogArchive.js, lib/userHookPowers.js. Tested in tests/orchestrator/lib/__tests__/pluginEvents.test.ts.
// =============================================================
'use strict';

const SCHEMA = 'ravenseat.events.v1';
/** The env variable with the plugins that led to this process, comma separated, the nearest one last. */
const CHAIN_ENV = 'RAVENSEAT_PLUGIN_CHAIN';

/** Every field of a batch with its type. The schema only grows: the contract test pins this list. */
const V1_FIELDS = Object.freeze({
  schema: 'string',
  plugin: 'string',
  dropped: 'number',
  events: 'object[]',
  'events.id': 'string',
  'events.time': 'string',
  'events.name': 'string',
  'events.task': 'string|null',
  'events.source': 'string',
  'events.via': 'string[]',
  'events.data': 'object',
});

/** The time log's word -> the public name. A name is never changed or taken away; new ones are added. */
const PUBLIC = Object.freeze({
  start: 'agent.started',
  done: 'agent.finished',
  compact: 'agent.compacted',
  delivered: 'task.delivered',
  fixRound: 'task.fix-round',
  triage: 'task.triaged',
  'files-added': 'task.files-added',
  'files-auto-granted': 'task.files-granted',
  'auto-parked': 'task.parked',
  'stuck-fixed': 'task.unstuck',
  'partial-auto': 'task.partial',
  'partial-split': 'task.partial',
  'partial-overridden': 'task.partial',
  gate: 'gate.finished',
  gateLayer: 'gate.layer',
  baseGate: 'gate.base',
  flakyGate: 'gate.flaky',
  mergeConflict: 'merge.conflict',
  'merge-gate-red': 'merge.red',
  'batch-culprit': 'merge.culprit',
  'auto-batch': 'merge.batch',
  'auto-transition': 'merge.step',
  push: 'push.finished',
  ciWatch: 'ci.finished',
  decision: 'owner.decision',
  'dialog-wait': 'owner.dialog',
  'permission-prompt': 'owner.permission',
  'guard-deny': 'guard.denied',
  'guard-ask': 'guard.asked',
  'guard-log': 'guard.logged',
  'guard-slow': 'guard.slow',
  load: 'machine.load',
  sleep: 'machine.slept',
  session: 'machine.session',
  'queue-start': 'queue.started',
  'queue-idle': 'queue.went-idle',
  'setting-changed': 'setting.changed',
  'setting-weakened': 'setting.weakened',
  'config-changed-outside-cli': 'setting.changed-outside',
});

const NAMES = new Set(Object.values(PUBLIC));
const GROUPS = Object.freeze([...new Set([...NAMES].map((n) => n.split('.')[0])), 'log']);
const LOG_WORD = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]*$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Can a plugin watch this: "*", a group, a public name or log.<word>? */
function isWatch(name) {
  if (typeof name !== 'string') return false;
  if (name === '*' || NAMES.has(name)) return true;
  if (name.endsWith('.*')) return GROUPS.includes(name.slice(0, -2));
  return name.startsWith('log.') && LOG_WORD.test(name.slice(4));
}

/** The public name of a time log row. */
function nameOf(row) {
  const word = typeof row?.event === 'string' ? row.event : '';
  if (Object.hasOwn(PUBLIC, word)) return PUBLIC[word];
  return `log.${LOG_WORD.test(word) ? word : 'other'}`;
}

/** Does one of the watched names take this row? */
function matches(watched, row) {
  const name = nameOf(row);
  return watched.some((w) => w === '*' || w === name || (w.endsWith('.*') && name.startsWith(w.slice(0, -1))) || w === `log.${row?.event}`);
}

/** The plugin names in a CHAIN_ENV value or a `via` list: valid ones, each once, in order. */
function chainOf(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return [...new Set(list.filter((n) => typeof n === 'string').map((n) => n.trim()))].filter((n) => PLUGIN_NAME.test(n));
}

/** The CHAIN_ENV value for a run of `plugin` that `before` led to (a CHAIN_ENV value or a list). */
function nextChain(before, plugin) {
  return [...chainOf(before).filter((n) => n !== plugin), plugin].join(',');
}

/** The plugins that caused a row. */
function viaOf(row) {
  return chainOf([...(Array.isArray(row?.via) ? row.via : []), ...(Array.isArray(row?.pluginChain) ? row.pluginChain : [])]);
}

/**
 * The text of an append with the plugins that caused it on every event row. No chain: the same text, byte for byte. A line
 * that is not one JSON object with an `event` stays as it is.
 */
function stampVia(text, chain) {
  const names = chainOf(chain);
  if (!names.length) return text;
  return String(text)
    .split('\n')
    .map((line) => {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        return line; // error-ignored: not a row
      }
      if (!isObject(row) || typeof row.event !== 'string') return line;
      const key = row.via === undefined || Array.isArray(row.via) ? 'via' : 'pluginChain';
      return JSON.stringify({ ...row, [key]: chainOf([...viaOf(row), ...names]) });
    })
    .join('\n');
}

/** A row as an event of the batch. id: the same for the same row each time it is sent. */
function eventOf(row, id) {
  const task = [row.track, row.task].find((t) => typeof t === 'string' && t);
  return { id, time: typeof row.time === 'string' ? row.time : '', name: nameOf(row), task: task ?? null, source: 'log', via: viaOf(row), data: row };
}

/** One batch for a plugin. dropped: the events it did not get since its last batch. */
function buildBatch(plugin, events, dropped = 0) {
  return { schema: SCHEMA, plugin, dropped, events };
}

module.exports = { SCHEMA, CHAIN_ENV, V1_FIELDS, PUBLIC, GROUPS, isWatch, nameOf, matches, chainOf, nextChain, viaOf, stampVia, eventOf, buildBatch };

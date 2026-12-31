// =============================================================
// configSchema.js: the JSON Schema of queue.config.json (ECO-1), built from the settings registry and the defaults.
//
// Why: developers edit queue.config.json by hand. A draft-07 schema gives autocomplete, hover help and checks in VS Code,
// Cursor and JetBrains with no UI of our own. queueConfig.js merge() already skips "$schema" (and "_" comment keys).
//
// Where it comes from (one source, so it cannot drift silently):
//   - the shape and the defaults: queueConfig.js STANDARD (plus EXTRA_DEFAULTS below for keys a track has wired but the
//     defaults do not hold yet; the defaults win as soon as they have the key);
//   - type, choices and the help text: the registry rows with store 'config' (lib/settingsRegistry.js), plus PENDING_ROWS
//     for the same reason (a registry row wins).
// The generated file is committed at plugin/schema/queue.config.schema.json; configSchema.test.ts regenerates it and
// compares, so a new setting without a regenerated schema is red. Regenerate with:
//   node plugin/scripts/orchestrator/lib/configSchema.js --write
// Property names are sorted, so the order a key is added in does not change the file.
//
// The "$schema" setup writes (schemaRef, addSchemaKey): a relative path into the plugin when the plugin lies inside the
// project (a vendored install, or the plugin's own repo), else the raw GitHub URL of the released file (a plugin install
// lives under a versioned cache folder, which a later update removes). An existing "$schema" is never replaced.
// Friction: none; a key editors read and the queue ignores. No setting: setup only adds it, once.
//
// Follow-up (owner 17.12 bonus, refactor item 6): letting each lib/settings/*.js own its defaults and building STANDARD and
// this schema from them is a larger move (STANDARD holds ~1000 lines of defaults with comments); kept the registry plus
// STANDARD as the source here.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The plugin folder (plugin/), three levels above this file. */
const PLUGIN_DIR = path.resolve(__dirname, '..', '..', '..');
/** The committed schema, relative to the plugin folder. */
const SCHEMA_REL = 'schema/queue.config.schema.json';
const SCHEMA_FILE = path.join(PLUGIN_DIR, ...SCHEMA_REL.split('/'));
const DRAFT = 'http://json-schema.org/draft-07/schema#';

/** The repository URL from plugin.json, or the known one. */
function repoUrl(pluginDir = PLUGIN_DIR) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
    if (typeof p.repository === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(p.repository)) return p.repository;
  } catch {
    // error-ignored: no plugin.json (a vendored copy without it): the known repository below
  }
  return 'https://github.com/vegardjorg/ravenseat';
}

/** The raw GitHub URL of the released schema (the main branch, as lib/queueUpdate.js reads plugin.json). */
function releasedUrl(pluginDir = PLUGIN_DIR) {
  const repo = repoUrl(pluginDir).replace('https://github.com/', '');
  return `https://raw.githubusercontent.com/${repo}/main/plugin/${SCHEMA_REL}`;
}

/** Defaults and rows of keys wired by a track but not yet in STANDARD or the registry (the real ones win). */
function extra(name, empty) {
  try {
    return require('./worktreeSetup.js')[name] ?? empty; // a literal path: the test pick follows it (TEST-PICK-2612)
  } catch {
    return empty; // error-ignored: a module not in this build adds nothing
  }
}
const extraDefaults = () => ({ ...extra('DEFAULTS', {}) });
const pendingRows = () => extra('PENDING_ROWS', []);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The JSON type of a value. */
function jsonType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v; // boolean, string, object
}

/** Shapes the code takes beyond the row type (protectedPaths: { add, remove }, lib/mergeGuard.js resolveProtectedPaths). */
const ALSO_ACCEPTS = Object.freeze({ protectedPaths: ['object'] });

/** The shape of a value in an open map, for the settings that have one. */
const MAP_OF = Object.freeze({ taskTypes: () => require('./taskTypes.js').schema() });

const ROW_TYPE = { onoff: 'boolean', integer: 'integer', number: 'number', text: 'string', list: 'array', object: 'object' };

/** The leaf schema of one key: help text, default, type and choices. */
function leafSchema(row, def) {
  const out = {};
  if (row) out.description = `${row.title}. ${row.explanation}`;
  if (def !== undefined && typeof def !== 'function') out.default = def;
  const types = new Set(ALSO_ACCEPTS[row?.key] ?? []);
  // A default of "auto" also takes true or false (doctor's rule: baseGate.enabled false is the documented off).
  const auto = def === 'auto' ? [true, false] : [];
  if (row?.type === 'choice' && Array.isArray(row.choices) && row.choices.every((c) => c === null || ['string', 'number', 'boolean'].includes(typeof c))) {
    const values = [...row.choices];
    if (def !== undefined && (def === null || typeof def !== 'object') && !values.includes(def)) values.push(def);
    for (const a of auto) if (!values.includes(a)) values.push(a);
    out.enum = values;
    return out;
  }
  if (row && ROW_TYPE[row.type]) types.add(ROW_TYPE[row.type]);
  // A null default ("not set") takes more shapes than the row type names (gates.redOnBase takes a command text or an
  // object; qa.autoCommand likewise): no type then, so a valid file is never marked wrong. Help and default stay.
  if (def === null) return out;
  if (def !== undefined) types.add(jsonType(def));
  if (auto.length) types.add('boolean');
  if (row?.nullable) types.add('null');
  // An integer is a number; one 'number' covers both.
  if (types.has('number')) types.delete('integer');
  const list = [...types].sort();
  if (list.length === 1) out.type = list[0];
  else if (list.length > 1) out.type = list;
  if (Object.hasOwn(MAP_OF, row?.key ?? '')) {
    out.patternProperties = { '^[_$]': {} };
    out.additionalProperties = MAP_OF[row.key]();
  }
  return out;
}

/**
 * An object node. Only the top level is closed to unknown keys ("_" comments and "$" keys always pass): doctor names an
 * unknown key there, and several nested objects are open maps the code reads more keys from than the defaults hold.
 */
function objectNode(description, closed = false) {
  const n = { type: 'object' };
  if (description) n.description = description;
  n.properties = {};
  if (closed) {
    n.patternProperties = { '^[_$]': {} };
    n.additionalProperties = false;
  }
  return n;
}

/** A dotted key as path segments; a module part keeps its dot under features ("features.<module>.<part>"), as in FEATURES. */
function segsOf(key) {
  return key.startsWith('features.') ? ['features', key.slice('features.'.length)] : key.split('.');
}

/** Puts `leaf` at `segs` under `root` unless something is there; stops at an open object or a leaf on the way. */
function place(root, segs, leaf) {
  let node = root;
  for (const part of segs.slice(0, -1)) {
    let next = node.properties[part];
    if (!next) {
      next = objectNode();
      node.properties[part] = next;
    }
    if (!next.properties) return; // an open object or a leaf covers it already
    node = next;
  }
  const last = segs[segs.length - 1];
  if (!(last in node.properties)) node.properties[last] = leaf;
}

/** The properties of every object node, sorted by name (recursive), so the file does not depend on insertion order. */
function sortProperties(node) {
  if (!isObject(node)) return node;
  if (isObject(node.properties)) {
    const sorted = {};
    for (const k of Object.keys(node.properties).sort()) sorted[k] = sortProperties(node.properties[k]);
    node.properties = sorted;
  }
  return node;
}

/**
 * The draft-07 schema of queue.config.json.
 * @param {object} [o]
 * @param {object} [o.standard]  the defaults (queueConfig.js STANDARD)
 * @param {object[]} [o.rows]    the registry rows (settingsRegistry.js SETTINGS)
 */
function buildSchema(o = {}) {
  const QC = require('./queueConfig.js');
  const standard = o.standard ?? QC.merge(extraDefaults(), QC.STANDARD);
  const registry = (o.rows ?? require('./settingsRegistry.js').SETTINGS).filter((r) => r.store === 'config');
  const rows = new Map(registry.map((r) => [r.key, r]));
  if (!o.rows) for (const r of pendingRows()) if (!rows.has(r.key)) rows.set(r.key, r);

  const root = {
    $schema: DRAFT,
    $id: releasedUrl(),
    title: 'Ravenseat queue.config.json',
    ...objectNode('The project settings of the work queue. Missing keys get their defaults (lib/queueConfig.js).', true),
  };
  root.properties.$schema = { type: 'string', description: 'The JSON Schema editors use for autocomplete and checks. The queue ignores it.' };

  const walk = (node, obj, prefix) => {
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('_') || k.startsWith('$')) continue;
      const key = prefix ? `${prefix}.${k}` : k;
      const row = rows.get(key);
      // An object default is walked into, unless a row of type 'object' covers its subtree or it is empty (a free map).
      if (isObject(v) && row?.type !== 'object' && Object.keys(v).length > 0) {
        const child = objectNode(row ? `${row.title}. ${row.explanation}` : undefined);
        walk(child, v, key);
        node.properties[k] = child;
      } else node.properties[k] = leafSchema(row, v);
      rows.delete(key);
    }
  };
  walk(root, standard, '');
  // Rows whose key the defaults do not hold: placed by their dotted path (intermediate objects made as needed).
  for (const [key, row] of rows) place(root, segsOf(key), leafSchema(row, undefined));
  // Retired keys (queueConfig.js RETIRED_SETTINGS): allowed, marked as retired, so an old file is not called invalid.
  for (const [key, now] of Object.entries(QC.RETIRED_SETTINGS ?? {})) {
    const text = `Retired: ignored, now always ${now}. ravenseat settings prune removes it.`;
    place(root, segsOf(key), { description: text, deprecationMessage: text });
  }
  return sortProperties(root);
}

/** The schema as the committed file's text. */
function schemaText(o) {
  return `${JSON.stringify(buildSchema(o), null, 2)}\n`;
}

/**
 * The "$schema" value for a project's config file: a relative path (./...) when the plugin lies inside the project,
 * else the released file's raw GitHub URL.
 * @param {string} configFile  the absolute path of queue.config.json
 * @param {string} projectRoot the project's main tree
 * @param {string} [pluginDir] the plugin folder (plugin/)
 */
function schemaRef(configFile, projectRoot, pluginDir = PLUGIN_DIR) {
  const inside = path.relative(path.resolve(projectRoot), path.resolve(pluginDir));
  if (inside.startsWith('..') || path.isAbsolute(inside)) return releasedUrl(pluginDir);
  const rel = path.relative(path.dirname(path.resolve(configFile)), path.join(path.resolve(pluginDir), ...SCHEMA_REL.split('/')));
  const posix = rel.split(path.sep).join('/');
  return posix.startsWith('.') ? posix : `./${posix}`;
}

/**
 * The config text with "$schema" added as its first key, the rest kept (layout, comments, BOM, line endings). An existing
 * "$schema" is never replaced, and a text that does not parse as an object is left alone (doctor names it).
 * @returns {{ text: string, added: boolean, reason: 'added'|'present'|'unreadable' }}
 */
function addSchemaKey(text, ref) {
  let own;
  try {
    own = require('./queueConfig.js').parseConfigText(text);
  } catch {
    return { text, added: false, reason: 'unreadable' };
  }
  if (!isObject(own)) return { text, added: false, reason: 'unreadable' };
  if (Object.prototype.hasOwnProperty.call(own, '$schema')) return { text, added: false, reason: 'present' };
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const line = `"$schema": ${JSON.stringify(ref)}`;
  if (Object.keys(own).length === 0) return { text: `${bom}{${nl}  ${line}${nl}}${nl}`, added: true, reason: 'added' };
  const open = text.indexOf('{');
  const after = text.slice(open + 1);
  const indent = /\r?\n([ \t]*)\S/.exec(after)?.[1] ?? '  ';
  const rest = after.replace(/^[ \t]*\r?\n/, '');
  const body = /^\s/.test(rest) ? rest : `${indent}${rest}`;
  return { text: `${text.slice(0, open + 1)}${nl}${indent}${line},${nl}${body}`, added: true, reason: 'added' };
}

/**
 * Setup's $schema step: a new config always gets the key; an existing one only on --settings and only when the key is
 * missing. Returns the text to write (unchanged when nothing is added) and a note, or null.
 * @param {{ text: string, isNew: boolean, settings: boolean, ref: string, name?: string }} o
 */
function setupSchemaStep(o) {
  if (!o.isNew && !o.settings) return { text: o.text, added: false, note: null };
  const r = addSchemaKey(o.text, o.ref);
  const name = o.name ?? 'queue.config.json';
  return {
    text: r.text,
    added: r.added,
    note: r.added ? `${name}: "$schema" ${o.ref} (editors autocomplete and check the file)` : null,
  };
}

module.exports = {
  PLUGIN_DIR,
  SCHEMA_REL,
  SCHEMA_FILE,
  releasedUrl,
  buildSchema,
  schemaText,
  schemaRef,
  addSchemaKey,
  setupSchemaStep,
};

if (require.main === module && process.argv.includes('--write')) {
  fs.mkdirSync(path.dirname(SCHEMA_FILE), { recursive: true });
  fs.writeFileSync(SCHEMA_FILE, schemaText());
  console.log(`wrote ${path.relative(process.cwd(), SCHEMA_FILE)}`);
}

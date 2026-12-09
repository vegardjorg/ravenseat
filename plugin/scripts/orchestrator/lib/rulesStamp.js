// =============================================================
// rulesStamp.js: the rules stamp (VER-1). Which rules produced a task's result: the plugin version, the mission template
// copy the project used, the agent files of the agent types that ran, and their model. Plain configuration management:
// every result says which configuration produced it, so a before/after story can be checked and an old verdict
// re-audited (plans/ext-review-keel-2026-12-06.md, "Minimal proposal (VER-1)").
//
// THE STAMP (task field `rules`, written at receive and at set done by cli/tracks.mjs):
//   { plugin: "0.22.1", mission: "<blob12>", agents: { track: "<blob12>", "reviewer-security": "<blob12>" },
//     model: { track: "claude-opus-5-5", "reviewer-security": "claude-sonnet-5" } }
// Each id is the first 12 hex of the git blob id (sha1 of "blob <len>\0<bytes>"), not a plain sha256: then
// `git log --find-object=<id>` in the plugin repo names the exact commit with no lookup table, and it works from the
// installed plugin cache (not a git repo), since the id is computed from the bytes. CRLF is read as LF first, the way
// git stores a text file a Windows checkout (autocrlf) has with CRLF. The model sits next to the ids, so a model rollout
// is not mistaken for a prompt change.
//
// NO PROMPT TEXT: only the version, the ids and the model names are stored (the privacy rule in lib/guardLog.js).
//
// THE MERGE RULE (merge): receive stamps right after the track ran, so its stamp replaces the last one (a fix round's
// receive is newer). set done comes after the reviewers: what receive stamped stays (the track ran before a later plugin
// update) and the types receive did not see (the reviewers) are added.
//
// Pure apart from collect, which reads the files (injectable fs) and never throws.
// Tested in: lib/__tests__/rulesStamp.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

/** How many hex digits of the blob id are kept (12: unique in any real repo, 6 bytes per id). */
const ID_LENGTH = 12;
/** An agent type that can name a file: a bare name, no path separators or dots (a type is never a path). */
const TYPE = /^[a-z0-9][a-z0-9_-]{0,59}$/i;

/** The bytes with CRLF read as LF (latin1 keeps every byte as it is). */
function lf(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes ?? ''), 'utf8');
  if (!buf.includes(13)) return buf;
  return Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

/** The git blob id (40 hex) of the bytes, CRLF read as LF. */
function blobId(bytes) {
  const b = lf(bytes);
  return crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
}

/** The first ID_LENGTH hex of the git blob id. */
function shortId(bytes) {
  return blobId(bytes).slice(0, ID_LENGTH);
}

/** The object with its keys sorted (a stable field order in queue.json). */
function sorted(obj) {
  return Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The stamp from bytes already read. Agent types without bytes (no agent file, e.g. general-purpose) are left out, and
 * so is their model. A type that ran with several models gets them sorted and joined with ",".
 * @param {{ plugin?: string|null, mission?: Buffer|string|null,
 *   agents?: { type: string, bytes?: Buffer|string|null, model?: string|null }[] }} input
 * @returns {{ plugin: string|null, mission: string|null, agents: Record<string, string>, model: Record<string, string> }}
 */
function makeStamp({ plugin = null, mission = null, agents = [] } = {}) {
  const ids = {};
  const models = new Map();
  for (const a of agents ?? []) {
    if (!a || !TYPE.test(String(a.type ?? '')) || a.bytes == null) continue;
    ids[a.type] ??= shortId(a.bytes);
    if (!models.has(a.type)) models.set(a.type, new Set());
    if (typeof a.model === 'string' && a.model) models.get(a.type).add(a.model);
  }
  const model = {};
  for (const [type, set] of models) if (set.size) model[type] = [...set].sort().join(',');
  return {
    plugin: typeof plugin === 'string' && plugin ? plugin : null,
    mission: mission == null ? null : shortId(mission),
    agents: sorted(ids),
    model: sorted(model),
  };
}

/**
 * Two stamps as one. `prefer: 'next'` (receive, the default): the new stamp wins where both have a value; `'prev'`
 * (set done): the earlier stamp wins and only what it lacks is added. A missing side gives the other.
 */
function merge(prev, next, { prefer = 'next' } = {}) {
  if (!prev) return next ?? null;
  if (!next) return prev;
  const [low, high] = prefer === 'prev' ? [next, prev] : [prev, next];
  return {
    plugin: high.plugin ?? low.plugin ?? null,
    mission: high.mission ?? low.mission ?? null,
    agents: sorted({ ...low.agents, ...high.agents }),
    model: sorted({ ...low.model, ...high.model }),
  };
}

/** The bytes of a regular file, or null (missing, a folder, a link, unreadable). */
function readFile(f, file) {
  try {
    if (!f.lstatSync(file).isFile()) return null;
    return f.readFileSync(file);
  } catch {
    return null;
  }
}

/**
 * Where the mission template is read from, in the order make-queue-common.mjs uses: the project's copy
 * (<docsDir>/mission-template.md, docs/queue/ or .ravenseat/queue/), docs/mission-template.md, then the plugin's own.
 */
function missionCandidates({ pluginRoot, main, docsDir }) {
  return [
    docsDir ? path.join(docsDir, 'mission-template.md') : null,
    main ? path.join(main, 'docs', 'mission-template.md') : null,
    pluginRoot ? path.join(pluginRoot, 'docs', 'mission-template.md') : null,
  ].filter(Boolean);
}

/** Where an agent type's file is: the plugin's agents/ (ravenseat:<type>), then the project's .claude/agents/. */
function agentCandidates(type, { pluginRoot, main }) {
  if (!TYPE.test(String(type ?? ''))) return [];
  return [
    pluginRoot ? path.join(pluginRoot, 'agents', `${type}.md`) : null,
    main ? path.join(main, '.claude', 'agents', `${type}.md`) : null,
  ].filter(Boolean);
}

/** The plugin's version from its manifest (lib/projectFiles.js pluginVersion), or null. */
function pluginVersionOf(pluginRoot) {
  try {
    return require('./projectFiles.js').pluginVersion(pluginRoot);
  } catch {
    return null;
  }
}

/**
 * Reads the files and makes the stamp. `agents` is one entry per agent that ran ({ type, model }); a type is read once.
 * `docsDir` defaults to the project's configHome docs folder. Never throws: what cannot be read is null or left out.
 * @param {{ pluginRoot: string, main: string, docsDir?: string|null, agents?: { type: string, model?: string|null }[],
 *   fs?: typeof nodeFs }} o
 */
function collect({ pluginRoot, main, docsDir, agents = [], fs: f = nodeFs } = {}) {
  let docs = docsDir;
  if (docs === undefined) {
    try {
      docs = require('./projectRoot.js').configHome(main, { fs: f }).docsDir;
    } catch {
      docs = null;
    }
  }
  let mission = null;
  for (const file of missionCandidates({ pluginRoot, main, docsDir: docs })) {
    mission = readFile(f, file);
    if (mission) break;
  }
  const bytes = new Map();
  const list = [];
  for (const a of agents ?? []) {
    const type = a?.type;
    if (!TYPE.test(String(type ?? ''))) continue;
    if (!bytes.has(type)) {
      let b = null;
      for (const file of agentCandidates(type, { pluginRoot, main })) {
        b = readFile(f, file);
        if (b) break;
      }
      bytes.set(type, b);
    }
    list.push({ type, bytes: bytes.get(type), model: a.model ?? null });
  }
  return makeStamp({ plugin: pluginVersionOf(pluginRoot), mission, agents: list });
}

module.exports = { ID_LENGTH, blobId, shortId, makeStamp, merge, collect, missionCandidates, agentCandidates };

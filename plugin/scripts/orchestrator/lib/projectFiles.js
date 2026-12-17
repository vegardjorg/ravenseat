// =============================================================
// lib/projectFiles.js: what a plugin update leaves behind in a project.
//
// ravenseat setup copies the mission template to docs/queue/ and CLAUDE.queue.md (no other plugin doc since SETUP-SRC-2:
// agents read those in the plugin, COPIED_DOCS). Those are the project's own copies
// (they may be edited), so a plugin update does not touch them; ravenseat setup updates only a copy nobody edited
// (setup.mjs refreshCopy, IN-21) and keeps the rest. The mission every agent gets is
// built from the copy, so an old copy gives agents old instructions without any error. The same goes for a status line
// path with the old version in it. This file only compares and words it: ravenseat doctor, ravenseat setup and ravenseat receive say it, and
// the owner decides, since replacing a copy loses any edits in it.
//
// A vendored install (no plugin manifest) is left out: its installer rewrites the Markdown, and it replaces the files
// itself (INSTALL.md).
//
// Used by: cli/doctor.mjs, setup.mjs, cli/merge.mjs. Tested in: lib/__tests__/projectFiles.test.ts.
// =============================================================

const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_NAMES } = require('./productNames.js');

const MISSION = 'docs/queue/mission-template.md';

/** EM-2: the values of communication.mode (lib/settings/board.js row, STANDARD coworker), lightest first. */
const MODES = ['default', 'coworker', 'engineer'];

/**
 * EM-2: the bold labels of the writing-style bullets in "## Orchestrator rules", per mode. The text itself lives only in
 * the plugin's CLAUDE.queue.md (as the coworker version, the default); these labels pick the bullets out of it.
 */
const STYLE = { default: [], engineer: ['To the owner'], coworker: ['To the owner', 'Voice'] };
const STYLE_START = /^- \*\*(To the owner|Voice):\*\*/;

/** The style bullets of a text as { label: lines[] } (a bullet runs on over its indented continuation lines). */
function styleBullets(lines) {
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const m = STYLE_START.exec(lines[i]);
    if (!m) continue;
    const own = [lines[i]];
    while (i + 1 < lines.length && /^ {2}\S/.test(lines[i + 1])) own.push(lines[++i]);
    out[m[1]] = own;
  }
  return out;
}

/**
 * EM-2: a CLAUDE.queue.md text with the writing-style bullets of `mode`: every style bullet is taken out, then the
 * mode's bullets from `source` (the plugin's text) go back at the end of "## Orchestrator rules". default keeps none
 * (0 tokens), engineer the engineer rules, coworker those and the voice line; an unknown mode counts as coworker (doctor
 * FAILs it). The plugin's own file is its coworker version: forMode(plugin, 'coworker') === plugin (the budget test).
 * Line endings stay as the text had them. A text without the section only loses its style bullets.
 * @param {string} text
 * @param {string} mode
 * @param {string} [source] where the bullets come from; the text itself when left out
 * @returns {string}
 */
function forMode(text, mode, source = text) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const want = STYLE[mode] ?? STYLE.coworker;
  const from = styleBullets(String(source).replace(/\r\n/g, '\n').split('\n'));
  const lines = [];
  const all = String(text).replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < all.length; i++) {
    if (!STYLE_START.test(all[i])) {
      lines.push(all[i]);
      continue;
    }
    while (i + 1 < all.length && /^ {2}\S/.test(all[i + 1])) i++;
  }
  const head = lines.findIndex((l) => l.trimEnd() === require('./contextGuard.js').RULES_HEADING);
  if (head >= 0) {
    let at = lines.findIndex((l, i) => i > head && /^#{1,2} /.test(l));
    if (at < 0) at = lines.length;
    while (at > head + 1 && lines[at - 1].trim() === '') at--;
    lines.splice(at, 0, ...want.flatMap((label) => from[label] ?? []));
  }
  return lines.join(eol);
}

/**
 * Where the copies lie, relative to the project in / form (IN-5): lib/projectRoot.js configHome decides, so the root
 * layout gives docs/queue/ and CLAUDE.queue.md, the opt-in folder layout .ravenseat/queue/ and .ravenseat/CLAUDE.queue.md.
 */
function copyLayout(target) {
  const h = require('./projectRoot.js').configHome(target);
  const rel = (p) => path.relative(target, p).split(path.sep).join('/');
  const docs = rel(h.docsDir);
  return { docs, rules: rel(h.rulesFile), mission: `${docs}/mission-template.md` };
}

/** The plugin's version from its manifest, or null (a vendored install has none). */
function pluginVersion(pluginRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

/** The text with one kind of line ending: git on Windows may have turned a copy into CRLF, which is no real difference. */
const text = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

/**
 * EM-2: the project's communication.mode, read from its queue.config.json (configHome's file) at call time, so a run
 * that just wrote the file sees it. coworker (STANDARD) when the file or the key is missing or unreadable.
 */
function modeOf(target) {
  try {
    const own = require('./stateFile.js').parseJson(fs.readFileSync(require('./projectRoot.js').configHome(target).configFile, 'utf8'));
    const m = own?.communication?.mode;
    if (typeof m === 'string' && MODES.includes(m)) return m;
  } catch {
    /* no config: the standard */
  }
  return require('./queueConfig.js').STANDARD.communication.mode;
}

/**
 * The plugin text a project copy is compared with and written from: the file as it is, except CLAUDE.queue.md, which
 * gets the project's writing-style lines (EM-2 forMode), so a mode-correct copy is no drift and setup writes that
 * version. `from` is the plugin-relative path in / form.
 */
function upstreamText(pluginRoot, from, target) {
  const raw = fs.readFileSync(path.join(pluginRoot, ...from.split('/')), 'utf8');
  return from === 'CLAUDE.queue.md' ? forMode(raw, modeOf(target)) : raw;
}

/**
 * EM-2: a mode change rewrites the project's CLAUDE.queue.md at once (`ravenseat settings set communication.mode`, the
 * board goes through it): its style bullets are replaced with the mode's bullets from the plugin's text, and the rest
 * of the copy (the owner's own edits) stays. The recorded setup base gets the same change, so an unedited copy still
 * counts as unedited for the next update (setup.mjs refreshCopy). Fails soft: an unreadable file is left as it is.
 * Friction: none beyond the setting itself; it writes one file the owner already commits.
 * @param {string} pluginRoot
 * @param {string} target  the project's main tree
 * @param {string} mode
 * @param {{ dataDir?: string, dry?: boolean }} [o]  dataDir: the queue's data folder (setup-base/), base left alone without it
 * @returns {{ result: 'written'|'same'|'no-copy'|'error', file: string }}
 */
function applyMode(pluginRoot, target, mode, o = {}) {
  const rel = copyLayout(target).rules;
  const file = path.join(target, ...rel.split('/'));
  try {
    if (!fs.existsSync(file)) return { result: 'no-copy', file: rel };
    const source = fs.readFileSync(path.join(pluginRoot, 'CLAUDE.queue.md'), 'utf8');
    const now = fs.readFileSync(file, 'utf8');
    const next = forMode(now, mode, source);
    if (next === now) return { result: 'same', file: rel };
    if (!o.dry) {
      fs.writeFileSync(file, next);
      if (o.dataDir) {
        const SM = require('./setupMerge.js');
        const base = SM.readBase(o.dataDir, rel);
        if (base != null) SM.writeBase(o.dataDir, rel, forMode(base, mode, source));
      }
    }
    return { result: 'written', file: rel };
  } catch {
    return { result: 'error', file: rel };
  }
}

/**
 * SETUP-SRC-2: the only plugin docs a project gets its own copy of, relative to <plugin>/docs. The mission template is
 * the project's own (it may be edited, and every mission is built from the copy). The other docs (guide, queue.md and
 * its topic files, ...) are read in the plugin itself: a copy in the project went stale after each plugin update while
 * agents read it. An old copy from an earlier setup is left as it is, and nothing compares, refreshes or requires it.
 */
const COPIED_DOCS = ['mission-template.md'];

/**
 * The plugin's doc files setup copies (COPIED_DOCS that the plugin has), relative to <plugin>/docs in / form and sorted.
 * setup.mjs copyPairs, staleFiles and editedCopies all read this list, so a doc left out of it is neither written,
 * refreshed nor reported. Throws when docs/ is unreadable.
 * @param {string} pluginRoot
 * @returns {string[]}
 */
function pluginDocFiles(pluginRoot) {
  const dir = path.join(pluginRoot, 'docs');
  const have = new Set(fs.readdirSync(dir));
  return COPIED_DOCS.filter((f) => have.has(f)).sort();
}

/**
 * The project's copies against the plugin's files.
 * @returns {null | { version: string, changed: string[], missing: string[], mission: boolean }} null when there is
 *   nothing to compare: not a plugin install, or a project without docs/queue/ (not set up).
 */
function staleFiles(pluginRoot, target) {
  const version = pluginVersion(pluginRoot);
  const at = copyLayout(target);
  if (!version || !fs.existsSync(path.join(target, ...at.docs.split('/')))) return null;
  const pairs = [['CLAUDE.queue.md', at.rules]];
  try {
    for (const f of pluginDocFiles(pluginRoot)) pairs.push([`docs/${f}`, `${at.docs}/${f}`]);
  } catch {
    return null;
  }
  const changed = [];
  const missing = [];
  for (const [from, to] of pairs) {
    const copy = path.join(target, ...to.split('/'));
    try {
      if (!fs.existsSync(copy)) missing.push(to);
      else if (text(copy) !== upstreamText(pluginRoot, from, target).replace(/\r\n/g, '\n')) changed.push(to);
    } catch {
      /* unreadable: nothing to say about that file */
    }
  }
  return { version, changed, missing, mission: changed.includes(at.mission), missionFile: at.mission };
}

/**
 * IN-21: the project copies setup --settings will NOT bring up to the plugin itself (setup.mjs refreshCopy): the ones
 * the owner edited since setup wrote them, and the ones with no recorded base (installs from before bases were kept).
 * Those need `ravenseat setup --update`, so the update steps and the "setup is behind" line name them (queueUpdate.js).
 * `olderOnly` leaves out a copy whose base is still the plugin's text (only the owner's edits, nothing to merge).
 * Reads files only; an unreadable copy is left out. [] when nothing differs or the project is not set up.
 * @param {string} dataDir the queue's data folder (where setup-base/ is)
 * @returns {string[]}
 */
function editedCopies(pluginRoot, target, dataDir, o = {}) {
  const SM = require('./setupMerge.js');
  const out = [];
  const at = copyLayout(target);
  if (!fs.existsSync(path.join(target, ...at.docs.split('/')))) return out;
  let docs = [];
  try {
    docs = pluginDocFiles(pluginRoot);
  } catch {
    return out;
  }
  const pairs = [['CLAUDE.queue.md', at.rules], ...docs.map((f) => [`docs/${f}`, `${at.docs}/${f}`])];
  for (const [from, to] of pairs) {
    try {
      const copy = path.join(target, ...to.split('/'));
      if (!fs.existsSync(copy)) continue;
      const action = SM.threeWay({
        local: fs.readFileSync(copy, 'utf8'),
        base: SM.readBase(dataDir, to),
        upstream: upstreamText(pluginRoot, from, target),
      }).action;
      if (action === 'same' || action === 'update' || (o.olderOnly && action === 'own-edits')) continue;
      out.push(to);
    } catch {
      /* unreadable: nothing to say about that file */
    }
  }
  return out;
}

/**
 * IN-21: the project's CLAUDE.queue.md is imported (CLAUDE.md or CLAUDE.local.md has the line @CLAUDE.queue.md) but has
 * no "## Orchestrator rules" section (a copy from before IN-17). The heading comes from lib/contextGuard.js
 * orchestratorRules, never copied here. Returns { importer } or null (not imported, no copy, or the section is there).
 * WHY: the always-loaded file then lacks the rules, and they came back only after the first compaction.
 * Friction: none; ravenseat doctor shows one WARN with the fix, 0 tokens, stops nothing. No settings row: a doctor row.
 */
function rulesMissing(target) {
  const read = (name) => {
    try {
      return fs.readFileSync(path.join(target, name), 'utf8');
    } catch {
      return null;
    }
  };
  // Only the import line for configHome's rules file counts (@CLAUDE.queue.md, or @.ravenseat/CLAUDE.queue.md in the
  // folder layout, IN-5 review L1); the copy read is the one configHome names.
  const line = require('./projectRoot.js').importLine(target);
  const importer = ['CLAUDE.md', 'CLAUDE.local.md'].find((n) => (read(n) ?? '').split(/\r?\n/).some((l) => l.trim() === line));
  const copy = importer ? read(copyLayout(target).rules) : null;
  if (copy == null || require('./contextGuard.js').orchestratorRules(copy)) return null;
  return { importer };
}

const RULES_FIX =
  'ravenseat setup --settings brings a copy you never edited up to the plugin; an edited one: ravenseat setup --update --dry, ' +
  'then ravenseat setup --update (your edits kept), then commit CLAUDE.queue.md.';

/** One sentence about the copies, or null when they match. The mission template comes first: it changes what agents do. */
function staleMessage(s) {
  if (!s || (!s.changed.length && !s.missing.length)) return null;
  const mission = s.missionFile ?? MISSION;
  const rest = s.changed.filter((f) => f !== mission);
  const parts = [];
  if (s.mission) parts.push(`${mission} differs from plugin ${s.version}. Agents get their instructions from that copy, so an old one gives them old instructions`);
  if (rest.length) parts.push(`${s.mission ? 'also differing' : `differs from plugin ${s.version}`}: ${rest.join(', ')}`);
  if (s.missing.length) parts.push(`new in plugin ${s.version}, not in the project: ${s.missing.join(', ')}`);
  return parts.join('; ');
}

const STALE_FIX =
  'ravenseat setup --update --dry shows what a three-way update does: it takes the plugin\'s changes and keeps your own edits, and ' +
  'a conflict leaves the copy as it is. ravenseat setup --update does it, then commit the files. ravenseat setup --overwrite ' +
  'replaces them instead (your edits are lost; queue.config.json is kept).';

/**
 * Status lines in the project's settings that run another plugin version than this one.
 * @returns {{ file: string, version: string }[]}
 */
function staleStatusLines(pluginRoot, target) {
  const version = pluginVersion(pluginRoot);
  if (!version) return [];
  const out = [];
  for (const file of ['.claude/settings.json', '.claude/settings.local.json']) {
    let command = '';
    try {
      command = String(require('./stateFile.js').parseJson(fs.readFileSync(path.join(target, ...file.split('/')), 'utf8'))?.statusLine?.command ?? '');
    } catch {
      continue;
    }
    const m = command.replace(/\\/g, '/').match(new RegExp(`/(?:${PLUGIN_NAMES.join('|')})/([^/]+)/scripts/orchestrator/statusline\\.mjs`));
    // Only a version folder counts (B7-UPGRADE-HOOKS, audit 2.3): a clone named ravenseat/ runs
    // .../ravenseat/plugin/scripts/orchestrator/statusline.mjs, which read as version "plugin" and warned forever.
    if (m && m[1] !== version && require('./queueUpdate.js').parse(m[1])) out.push({ file, version: m[1] });
  }
  return out;
}

module.exports = { pluginVersion, COPIED_DOCS, pluginDocFiles,staleFiles, editedCopies, rulesMissing, RULES_FIX, staleMessage, staleStatusLines, STALE_FIX, MISSION, MODES, forMode, modeOf, upstreamText, applyMode };

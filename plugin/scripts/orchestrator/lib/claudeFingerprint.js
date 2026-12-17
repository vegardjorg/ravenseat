// =============================================================
// claudeFingerprint.js: a fingerprint of the owner's own Claude setup (~/.claude), taken at start and compared at
// receive.
//
// Why: a track runs as the owner, so it can write outside its worktree, also in ~/.claude: the user settings and
// their hooks, the user's agents, commands and skills, and the plugin manifests. git never sees that folder, so no
// merge guard can catch a change there. start records a hash per entry on a narrow list; receive compares and names
// what changed. It only warns: the owner may have changed the setup themself while the track ran.
//
// Only hashes are stored (on the task, field claude_fp), never content: the settings can hold tokens.
// The list is narrow on purpose. Transcripts (projects/), the plugin cache, todos and other state change all the time
// and would make the warning noise.
// No queue state here; cli/tracks.mjs (markStarted) and cli/merge.mjs (receive) call it.
// =============================================================

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** Files, and folders (ending in "/") hashed with everything in them, relative to the Claude folder. */
const ENTRIES = [
  'settings.json',
  'settings.local.json',
  'CLAUDE.md',
  'keybindings.json',
  'plugins/installed_plugins.json',
  'plugins/known_marketplaces.json',
  'agents/',
  'commands/',
  'skills/',
  'hooks/',
];
/**
 * Top-level subfolders left out of a listed folder, because the Claude app writes them itself (FR-128: the app syncs
 * its own skills into skills/synced/<uuid>/ with .staging and .last files, and receive warned on every sync). Only the
 * folder by that exact name right under the listed one; every other skill (skills/<name>/) stays in.
 */
const SKIP = { 'skills/': new Set(['synced']) };
/** A folder with more files than this gets the marker "too-many" instead of a hash (a hook folder is small). */
const MAX_FILES = 2000;
/** The fingerprint's version: 2 hashes JSON without timestamp keys and adds `fields` (IN-12 #9). */
const FP_VERSION = 2;

/** The Claude folder: RAVENSEAT_CLAUDE_DIR (tests), then Claude Code's own CLAUDE_CONFIG_DIR, then ~/.claude (one place: clients/claude/folder.js). */
const { claudeDir } = require('./clients/claude/folder.js');

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

// IN-12 #9: Claude Code rewrites timestamp fields by itself (the app restarting set `lastUpdated` in
// plugins/known_marketplaces.json, and receive warned). In a JSON file, a key with a timestamp-style name is left out
// before hashing, at any depth. Friction: none, it only removes a false warning; no setting.
const TIMESTAMP_KEY = /^(last[A-Z_]\w*|\w*(At|_at|Time|_time|Timestamp|timestamp)|updated|modified|timestamp)$/;

/** A parsed JSON value without its timestamp-style keys (lists keep their order). */
function withoutTimestamps(v) {
  if (Array.isArray(v)) return v.map(withoutTimestamps);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!TIMESTAMP_KEY.test(k)) out[k] = withoutTimestamps(x);
  return out;
}

/** The parsed JSON of a .json file without timestamp keys, or undefined when it is no JSON. */
function parsedJson(name, buf) {
  if (!name.endsWith('.json')) return undefined;
  try {
    return withoutTimestamps(JSON.parse(String(buf).replace(/^\uFEFF/, '')));
  } catch {
    return undefined;
  }
}

/** The bytes to hash: a JSON file without its timestamp keys, anything else as it is. */
function hashable(name, buf) {
  const j = parsedJson(name, buf);
  return j === undefined ? buf : JSON.stringify(j);
}

/**
 * A short hash per field of a JSON file, two levels deep ("market.source"), so a warning can name what changed. Only
 * key names and hashes, never values (the settings can hold tokens). null for a file that is not a JSON object.
 */
function fieldHashes(name, buf) {
  const j = parsedJson(name, buf);
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const out = {};
  for (const [k, v] of Object.entries(j)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length)
      for (const [n, w] of Object.entries(v)) out[`${k}.${n}`] = sha(JSON.stringify(w) ?? 'undefined').slice(0, 16);
    else out[k] = sha(JSON.stringify(v) ?? 'undefined').slice(0, 16);
  }
  return out;
}

/**
 * The files under a folder, as sorted relative paths with "/" (symlinks are not followed). `skip` = names of
 * top-level subfolders to leave out (SKIP).
 */
function filesUnder(root, skip = new Set()) {
  const out = [];
  const walk = (rel) => {
    let items;
    try {
      items = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (out.length > MAX_FILES) return;
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) {
        if (!rel && skip.has(it.name)) continue;
        walk(r);
      }
      else if (it.isFile()) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

/** The hash of one entry, null when it is missing. A folder's hash covers each file's path and content. */
function entryHash(dir, name) {
  const full = path.join(dir, name);
  try {
    if (!name.endsWith('/')) return fs.statSync(full).isFile() ? sha(hashable(name, fs.readFileSync(full))) : null;
    if (!fs.statSync(full).isDirectory()) return null;
  } catch {
    return null;
  }
  const files = filesUnder(full, SKIP[name]);
  if (files.length > MAX_FILES) return 'too-many';
  const h = crypto.createHash('sha256');
  for (const f of files) {
    let content;
    try {
      content = fs.readFileSync(path.join(full, f));
    } catch {
      content = Buffer.from('unreadable');
    }
    h.update(`${f}\0${sha(hashable(f, content))}\n`);
  }
  return h.digest('hex');
}

/**
 * The fingerprint now.
 * @returns {{ dir: string, at: string, entries: Record<string, string|null> }}
 */
function fingerprint({ dir = claudeDir(), now = new Date() } = {}) {
  const entries = {};
  const fields = {};
  for (const name of ENTRIES) {
    entries[name] = entryHash(dir, name);
    if (entries[name] && name.endsWith('.json')) {
      let f = null;
      try {
        f = fieldHashes(name, fs.readFileSync(path.join(dir, name)));
      } catch {
        f = null;
      }
      if (f) fields[name] = f;
    }
  }
  // v 2 (IN-12 #9): JSON is hashed without its timestamp keys, so a v 1 fingerprint is not comparable.
  return { v: FP_VERSION, dir, at: now.toISOString(), entries, fields };
}

/**
 * What changed between two fingerprints of the same folder, in the list's order. Nothing when one is missing or they
 * are of different folders (the owner moved CLAUDE_CONFIG_DIR: not a track's doing to warn about).
 * @returns {{ name: string, change: 'changed'|'added'|'removed' }[]}
 */
function compare(before, after) {
  if (!before?.entries || !after?.entries || before.dir !== after.dir) return [];
  // A fingerprint from before IN-12 #9 hashed timestamps too: comparing it would warn on a timestamp. Nothing then.
  if ((before.v ?? 1) !== (after.v ?? 1)) return [];
  const out = [];
  for (const name of ENTRIES) {
    if (!(name in before.entries) || !(name in after.entries)) continue;
    const a = before.entries[name];
    const b = after.entries[name];
    if (a === b) continue;
    const change = a == null ? 'added' : b == null ? 'removed' : 'changed';
    // The fields that changed (names only), when both sides have them.
    const fa = before.fields?.[name];
    const fb = after.fields?.[name];
    const fields =
      change === 'changed' && fa && fb
        ? [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((k) => fa[k] !== fb[k])
        : [];
    out.push(fields.length ? { name, change, fields } : { name, change });
  }
  return out;
}

/** The receive lines for the changes. `others` = the tracks that ran at the same time (they could have done it too). */
function warningLines(id, changes, { dir, others = [] } = {}) {
  if (!changes?.length) return [];
  const what = changes
    .map((c) => {
      const f = c.fields ?? [];
      const named = f.length ? `: ${f.slice(0, 5).join(', ')}${f.length > 5 ? ` and ${f.length - 5} more` : ''}` : '';
      return `${c.name} (${c.change}${named})`;
    })
    .join(', ');
  const lines = [
    `CLAUDE SETUP CHANGED ${id}: ${what} in ${dir} since the track started. git does not see this folder, so no merge guard catches it. ` +
      'If you did not change it yourself, look at it before you merge: a track must never change your own setup.',
  ];
  if (others.length) lines.push(`  ${others.join(', ')} ran at the same time and could have made the change as well.`);
  return lines;
}

module.exports = { ENTRIES, MAX_FILES, claudeDir, fingerprint, compare, warningLines };

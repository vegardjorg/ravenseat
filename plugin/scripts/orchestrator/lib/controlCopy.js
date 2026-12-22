// =============================================================
// controlCopy.js: a copy of the gitignored control files at track start, and the line diff receive prints
// (CONTROL-FILE-DIFF-1).
//
// Why: receive warns CONTROL FILES CHANGED from a hash per file (lib/controlFiles.js). For a file git tracks, git diff
// shows the change; for queue.config.json, .claude/settings.local.json and CLAUDE.local.md (gitignored in most projects)
// nothing did, so the owner could not see what to look at.
//
// How: saveCopies (cli/tracks.mjs recordControlFp, at start and fill) keeps one file per content hash in
// <dataFolder>/control-copies/, named by the hash the fingerprint has, so tracks that start from the same content share
// it. diffLines finds the copy by the hash on the task and checks its content against that hash, so a changed copy is
// never shown as the old text. The newest KEEP copies stay.
//
// Secrets: a file that holds a secret-like value is never copied, and a diff is never printed when either side holds one
// (the added line could be the secret). JSON that does not parse counts as holding one (fail closed).
// Never throws: the diff is an addition to a warning, and the warning must stand without it.
// Tested in tests/orchestrator/lib/__tests__/controlCopy.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const nodeFs = require('node:fs');
const path = require('node:path');

/** The control files that get a copy, by their fingerprint key. */
const FILES = Object.freeze(['queue.config.json', '.claude/settings.local.json', 'CLAUDE.local.md']);
/** How many copies are kept (one per version of a file; a version is a few KB). */
const KEEP = 40;
/** The most diff lines shown per file, and the most characters of one line. */
const MAX_LINES = 20;
const MAX_WIDTH = 160;

const folderOf = (dataFolder) => path.join(dataFolder, require('./store/families.js').family('control-copies').dir);
const hashOf = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16); // as controlFiles.js short
const pathOf = (name, { mainTree, configFile = null }) => (name === FILES[0] && configFile ? configFile : path.join(mainTree, name));

/** Does the text of control file `name` hold a secret-like value (or JSON nobody can check)? */
function holdsSecret(text, name) {
  const { matchLine } = require('./secretScan.js');
  // No file name for matchLine: a .md name would switch its context rules off.
  if (String(text).split(/\r?\n/).some((l) => matchLine(l))) return true;
  const CS = require('./commandSecrets.js');
  // A text file (CLAUDE.local.md) may show a command with a password: each line, and each inline code part, on its own.
  // A line that ends in a backslash goes on in the next one, as the shell reads it; the lines as they stand count too,
  // since the text before the backslash can hide the start of the command.
  if (!name.endsWith('.json'))
    return [String(text), String(text).replace(/\\\r?\n/g, '')].some((t) => t.split(/\r?\n|`/).some((part) => !!CS.matchCommand(part)));
  const { commandOf } = require('./allowlistSecrets.js');
  const walk = (v, key) => {
    if (typeof v === 'string') return (CS.secretName(key) && !CS.isPlaceholder(v) && !CS.isPathOrUrl(v)) || !!CS.matchCommand(commandOf(v));
    if (Array.isArray(v)) return v.some((x) => walk(x, key));
    return !!v && typeof v === 'object' && Object.entries(v).some(([k, x]) => walk(x, k));
  };
  try {
    return walk(JSON.parse(String(text).trim()), ''); // trim also takes a byte order mark
  } catch {
    return true; // error-ignored: unreadable JSON can not be checked, so it is neither copied nor shown
  }
}

/** Removes the oldest copies beyond KEEP. */
function prune(dir, fs) {
  const all = fs.readdirSync(dir).filter((n) => /^[0-9a-f]{16}$/.test(n));
  if (all.length <= KEEP) return;
  const aged = all.map((n) => ({ n, at: fs.statSync(path.join(dir, n)).mtimeMs })).sort((p, q) => q.at - p.at);
  for (const { n } of aged.slice(KEEP)) fs.rmSync(path.join(dir, n), { force: true });
}

/**
 * Keeps a copy of each file in FILES whose content is the one the fingerprint recorded.
 * @param {{ files: Record<string, string> }} fp lib/controlFiles.js fingerprint
 * @param {{ mainTree: string, configFile?: string|null }} where
 * @param {string} dataFolder
 * @param {{ fs?: typeof nodeFs }} [o]
 * @returns {string[]} the names that have a copy now
 */
function saveCopies(fp, where, dataFolder, { fs = nodeFs } = {}) {
  const kept = [];
  for (const name of FILES) {
    const hash = fp?.files?.[name];
    if (!hash) continue;
    try {
      const data = fs.readFileSync(pathOf(name, where));
      if (hashOf(data) !== hash || holdsSecret(data.toString('utf8'), name)) continue;
      const dir = folderOf(dataFolder);
      const file = path.join(dir, hash);
      if (fs.existsSync(file)) {
        const now = new Date();
        fs.utimesSync(file, now, now); // in use again: prune takes the others first
      } else {
        require('./store/fileBackend.js').writeText(file, data.toString('utf8'), { fs });
        prune(dir, fs);
      }
      kept.push(name);
    } catch {
      // error-ignored: no copy only means no line diff; the fingerprint and its warning stand
    }
  }
  return kept;
}

/** The copy with this hash, or null when it is missing or its content is not what the hash says. */
function readCopy(dataFolder, hash, fs) {
  if (!/^[0-9a-f]{16}$/.test(String(hash))) return null;
  try {
    const data = fs.readFileSync(path.join(folderOf(dataFolder), hash));
    return hashOf(data) === hash ? data.toString('utf8') : null;
  } catch {
    return null; // error-ignored: the caller says there is no copy
  }
}

/** One file line as it is printed: no control, format or direction characters, cut to MAX_WIDTH. */
function shownLine(line) {
  const t = line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
  return t.length > MAX_WIDTH ? `${t.slice(0, MAX_WIDTH - 3)}...` : t;
}

/** The lines only one side has, in file order: `- <old line no>: <text>` first, then `+ <new line no>: <text>`. */
function lineDiff(before, after) {
  const lines = (t) => (t ? t.split(/\r?\n/) : []);
  const only = (from, other, sign) => {
    const left = new Map();
    for (const l of other) left.set(l, (left.get(l) ?? 0) + 1);
    const out = [];
    from.forEach((l, i) => {
      const n = left.get(l) ?? 0;
      if (n) left.set(l, n - 1);
      else if (l.trim()) out.push(`${sign} ${i + 1}: ${shownLine(l)}`);
    });
    return out;
  };
  const [a, b] = [lines(before), lines(after)];
  return [...only(a, b, '-'), ...only(b, a, '+')];
}

/**
 * The lines receive prints after CONTROL FILES CHANGED: per changed file in FILES a short line diff, or why there is
 * none. The text is the file's own (data), indented under its name.
 * @param {{ name: string, change: 'changed'|'added'|'removed' }[]} changes the changes the warning names
 * @param {{ files: Record<string, string> }} before the task's fingerprint
 * @param {{ mainTree: string, configFile?: string|null }} where
 * @param {string} dataFolder
 * @param {{ fs?: typeof nodeFs }} [o]
 * @returns {string[]}
 */
function diffLines(changes, before, where, dataFolder, { fs = nodeFs } = {}) {
  const out = [];
  for (const { name, change } of changes ?? []) {
    if (!FILES.includes(name)) continue;
    try {
      const old = change === 'added' ? '' : readCopy(dataFolder, before?.files?.[name], fs);
      if (old === null) {
        out.push(`  ${name}: no line diff (no copy from the track's start; a file with a secret-like value is never copied).`);
        continue;
      }
      const now = change === 'removed' ? '' : fs.readFileSync(pathOf(name, where), 'utf8');
      if ((old && holdsSecret(old, name)) || (now && holdsSecret(now, name))) {
        out.push(`  ${name}: no line diff (it holds a secret-like value, or JSON that does not parse). Look at the file itself.`);
        continue;
      }
      const diff = lineDiff(old, now);
      out.push(`  ${name}, lines changed since the track started:`);
      if (!diff.length) out.push('    only the line order, line ends or blank lines changed');
      for (const l of diff.slice(0, MAX_LINES)) out.push(`    ${l}`);
      if (diff.length > MAX_LINES) out.push(`    ... and ${diff.length - MAX_LINES} more`);
    } catch {
      out.push(`  ${name}: no line diff (the file could not be read).`); // error-ignored: said on the line
    }
  }
  return out;
}

module.exports = { FILES, KEEP, MAX_LINES, holdsSecret, saveCopies, diffLines };

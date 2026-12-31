// =============================================================
// worktreeSetup.js: worktree.copyFiles (ECO-3), the gitignored local files a new agent worktree needs.
//
// Why: sharedLinks links dependency folders only. A real project also needs its gitignored .env.test or .env.local in
// each worktree, or the first track fails with "Missing DATABASE_URL". prepare-track copies the files listed in
// worktree.copyFiles (repo-relative paths) from the main tree into the new worktree. A setup step such as
// generating code is the worktree.created user hook (HOOKS-2, lib/userHooks.js), which runs after the copies. Not a plain
// prisma generate: node_modules is shared, so its client is too, unless each generator has an output folder in the project.
//
// Secret-safe by design (the files are secrets by nature):
//   - only a file git ignores in the worktree (git check-ignore) and does not track, so a commit never takes it;
//   - only a plain file inside the repo: no absolute path, no "..", no .git, no wildcard, no symlink (also not a
//     symlinked or junctioned parent folder, on either side, so a copy never writes through node_modules into the main
//     tree), at most 1 MB;
//   - its contents are never read into a message: the lines name the path and the reason only;
//   - an existing file in the worktree is kept (never overwritten);
//   - the merge guard refuses a branch that changes a listed path (copiedFileViolations), so a file an ignore-rule
//     change made trackable cannot reach the base branch, the review package or a report built from the diff.
// Friction: none unless the owner lists files (the default is an empty list); a refused entry is one WARNING line and the
// track still starts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** At most this many bytes per copied file. */
const MAX_BYTES = 1024 * 1024;

/** The default (empty: nothing is copied). Read by configSchema.js until queueConfig.js STANDARD holds the key. */
const DEFAULTS = Object.freeze({ worktree: Object.freeze({ copyFiles: Object.freeze([]) }) });

/** The settings row (the registry takes it through settings/project.js; configSchema.js reads it until then). */
const PENDING_ROWS = Object.freeze([
  require('./settings/rowKit.js').row(
    'worktree.copyFiles',
    'project',
    'list',
    'Files copied into each worktree',
    'Gitignored local files (repo-relative paths, e.g. .env.test) copied from the main tree into each new agent worktree. ' +
      'Only files git ignores and does not track, inside the repo, no symlinks, at most 1 MB each; their contents are ' +
      'never printed, and the merge guard refuses a branch that changes one. A setup step such as prisma generate goes in ' +
      'the worktree.created user hook (hooks in this file); worktrees share node_modules, so first give each Prisma generator its own output folder.',
    { protects: 'Keeps the copied local secret files out of commits, the review package and reports.' },
  ),
]);

const isWin = process.platform === 'win32';
const same = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * One list entry as a clean repo-relative path (forward slashes), or { reason } when it is refused before any disk read.
 * @returns {{ rel: string } | { reason: string }}
 */
function normEntry(entry) {
  if (typeof entry !== 'string' || !entry.trim()) return { reason: 'not a path' };
  const raw = entry.trim().replace(/\\/g, '/');
  if (raw.includes('\0')) return { reason: 'not a path' };
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || path.isAbsolute(entry)) return { reason: 'an absolute path, outside the repo' };
  if (/[*?[\]]/.test(raw) || raw.startsWith(':')) return { reason: 'a pattern, not one file' };
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length) return { reason: 'not a path' };
  if (parts.includes('..')) return { reason: 'a path outside the repo' };
  if (parts.some((p) => p.toLowerCase() === '.git')) return { reason: 'inside .git' };
  return { rel: parts.join('/') };
}

/** One git call in `dir`. ls-files takes the path literally; check-ignore does not support that magic (and normEntry
 * already refused wildcards and a leading ":"). */
function gitIn(dir, args) {
  const literal = args[0] === 'ls-files' ? ['--literal-pathspecs'] : [];
  // core.quotepath=off: a non-ASCII name is never C-quoted (gate-23); only exit codes are read here anyway.
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...literal, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return { status: r.status, error: r.error };
}

/** True when `p` resolves (symlinks and junctions followed) to exactly `root`/`rel`; false on a link anywhere on the way. */
function resolvesInside(root, rel, p) {
  try {
    return same(fs.realpathSync.native(p), path.join(fs.realpathSync.native(root), ...rel.split('/')));
  } catch {
    return false;
  }
}

/** The deepest existing folder of `rel` under `root` (the root itself at least), as its repo-relative part. */
function deepestExisting(root, rel) {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length && !fs.existsSync(path.join(root, ...parts))) parts.pop();
  return parts.join('/');
}

/** The git questions copyFiles asks, through git itself: tracked (exit 0 of ls-files --error-unmatch) and ignored. */
const GIT = Object.freeze({
  tracked: (dir, rel) => gitIn(dir, ['ls-files', '--error-unmatch', '--', rel]).status === 0,
  /** 'yes' | 'no' | 'error' (git check-ignore: exit 0 ignored, 1 not, else it could not tell: fail closed). */
  ignored: (dir, rel) => {
    const s = gitIn(dir, ['check-ignore', '-q', '--', rel]).status;
    return s === 0 ? 'yes' : s === 1 ? 'no' : 'error';
  },
});

/**
 * Copies the listed files from the main tree into the worktree. Never reads a file into a message.
 * @param {{ main: string, worktree: string, list: unknown, git?: typeof GIT }} o  git: the two questions (tests)
 * @returns {{ copied: string[], kept: string[], refused: { path: string, reason: string }[] }}
 */
function copyFiles(o) {
  const out = { copied: [], kept: [], refused: [] };
  const git = o.git ?? GIT;
  if (o.list == null) return out;
  if (!Array.isArray(o.list)) {
    out.refused.push({ path: 'worktree.copyFiles', reason: 'not a list of paths' });
    return out;
  }
  const refuse = (p, reason) => out.refused.push({ path: String(p), reason });
  for (const entry of o.list) {
    const n = normEntry(entry);
    if (!n.rel) {
      refuse(entry, n.reason);
      continue;
    }
    const rel = n.rel;
    const src = path.join(o.main, ...rel.split('/'));
    const dest = path.join(o.worktree, ...rel.split('/'));
    // The folder it goes into must be the worktree's own, not a link into the main tree (node_modules is one). First,
    // since git itself refuses a path beyond a symlink.
    const parentRel = deepestExisting(o.worktree, rel);
    if (parentRel && !resolvesInside(o.worktree, parentRel, path.join(o.worktree, ...parentRel.split('/')))) {
      refuse(rel, 'a symlinked folder in the worktree');
      continue;
    }
    // Tracked (in the worktree's branch or the main tree): a copy would be a change git commits.
    if (git.tracked(o.worktree, rel) || git.tracked(o.main, rel)) {
      refuse(rel, 'git tracks it');
      continue;
    }
    const ignored = git.ignored(o.worktree, rel);
    if (ignored !== 'yes') {
      refuse(rel, ignored === 'no' ? 'git does not ignore it in the worktree' : 'git could not check it');
      continue;
    }
    let st;
    try {
      st = fs.lstatSync(src);
    } catch {
      refuse(rel, 'missing in the main tree');
      continue;
    }
    if (st.isSymbolicLink()) {
      refuse(rel, 'a symlink');
      continue;
    }
    if (!st.isFile()) {
      refuse(rel, 'not a file');
      continue;
    }
    if (!resolvesInside(o.main, rel, src)) {
      refuse(rel, 'a symlinked folder on the way');
      continue;
    }
    if (st.size > MAX_BYTES) {
      refuse(rel, 'over 1 MB');
      continue;
    }
    let there = null;
    try {
      there = fs.lstatSync(dest);
    } catch {
      // not there yet: copied below
    }
    if (there) {
      if (there.isSymbolicLink()) refuse(rel, 'a symlink in the worktree');
      else if (!there.isFile()) refuse(rel, 'not a file in the worktree');
      else out.kept.push(rel);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      out.copied.push(rel);
    } catch (e) {
      refuse(rel, `copy failed (${e?.code ?? 'error'})`);
    }
  }
  return out;
}

/** The status parts prepare-track prints: names and reasons only, never contents. */
function copyLines(r) {
  const lines = [];
  if (r.copied.length) lines.push(`copied ${r.copied.length} file(s) (worktree.copyFiles)`);
  for (const x of r.refused) lines.push(`WARNING worktree.copyFiles ${x.path} not copied: ${x.reason}`);
  return lines;
}

/** The configured list (queue.config.json worktree.copyFiles), normalized; [] when unset or unreadable. */
function configuredList(config) {
  try {
    const k = config ?? require('./queueConfig.js').config();
    const list = k?.worktree?.copyFiles;
    return Array.isArray(list) ? list.map(normEntry).filter((n) => n.rel).map((n) => n.rel) : [];
  } catch {
    return []; // error-ignored: no config, no copied files
  }
}

/** True when the repo-relative path is one of the copied files. */
function isCopiedFile(p, list = configuredList()) {
  const n = normEntry(p);
  return Boolean(n.rel) && list.some((x) => same(x, n.rel));
}

/**
 * The merge guard's check: a change to a copied file is a violation (a local secret must never reach the base branch).
 * @param {{ status?: string, paths: string[] }[]} changes  readDiff entries (mergeGuard.js)
 * @param {string[]} [list]
 */
function copiedFileViolations(changes, list = configuredList()) {
  if (!list.length) return [];
  const out = [];
  for (const e of changes || []) {
    for (const p of e?.paths || []) {
      if (isCopiedFile(p, list) && !out.some((v) => v.path === p))
        out.push({ path: p, reason: 'a worktree.copyFiles file (a local secret copy); it is never committed' });
    }
  }
  return out;
}

/** The paths minus the copied files: for anything that lists or packs a branch's files (review package, reports). */
function withoutCopiedFiles(paths, list = configuredList()) {
  return (paths || []).filter((p) => !isCopiedFile(p, list));
}

/**
 * Every path a `diff --git` header line can name, unquoted; [] when it is no such header. A path with spaces or " b/"
 * in it makes the split ambiguous (cicd-RV83, review of KS-S45), so every reading is returned: the caller drops the
 * section when any of them is a copied file (fail closed for a local secret copy).
 */
function headerFiles(line) {
  const s = String(line ?? '');
  if (!s.startsWith('diff --git ')) return [];
  const rest = s.slice('diff --git '.length);
  const unq = (x) => x.replace(/\\([\\"])/g, '$1');
  // Both sides quoted (git quotes a path with special characters).
  const q = /^"a\/((?:[^"\\]|\\.)*)" "b\/((?:[^"\\]|\\.)*)"$/.exec(rest);
  if (q) return [unq(q[1]), unq(q[2])];
  const out = [];
  for (let i = rest.indexOf(' '); i >= 0; i = rest.indexOf(' ', i + 1)) {
    const left = rest.slice(0, i).replace(/^"|"$/g, '');
    const right = rest.slice(i + 1).replace(/^"|"$/g, '');
    if (left.startsWith('a/') && right.startsWith('b/')) out.push(unq(left.slice(2)), unq(right.slice(2)));
  }
  // No a/ and b/ prefix (diff.noprefix, --no-prefix, other prefixes): every split's two sides as they are.
  // A one-letter prefix (diff.mnemonicPrefix: c/, i/, w/, o/) is also read without it.
  if (!out.length)
    for (let i = rest.indexOf(' '); i >= 0; i = rest.indexOf(' ', i + 1))
      for (const side of [rest.slice(0, i), rest.slice(i + 1)]) {
        const p = unq(side.replace(/^"|"$/g, ''));
        out.push(p, p.replace(/^[a-z]\//, ''));
      }
  return [...new Set(out)];
}

/**
 * The diff text without the sections of copied files: for the review package (diff.patch, diffs/, diff-full.patch).
 * The whole diff stays as it is for the secret scan and the merge guard, which must see such a file.
 * @param {string} diff  `git diff` output
 * @param {string[]} [list]
 */
function stripCopiedFromDiff(diff, list = configuredList()) {
  const text = String(diff ?? '');
  if (!list.length || !text) return text;
  const parts = text.split(/(?=^diff --git )/m);
  return parts
    .filter((part) => {
      if (!part.startsWith('diff --git ')) return true;
      // A section whose header cannot be read is kept (the reviewers see it); a copied path on either side drops it.
      return !headerFiles(part.split(/\r?\n/, 1)[0]).some((f) => isCopiedFile(f, list));
    })
    .join('');
}

module.exports = {
  stripCopiedFromDiff,
  MAX_BYTES,
  DEFAULTS,
  PENDING_ROWS,
  normEntry,
  copyFiles,
  copyLines,
  configuredList,
  isCopiedFile,
  copiedFileViolations,
  withoutCopiedFiles,
};

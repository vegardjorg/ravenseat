// =============================================================
// mergeUserWork.js: does the user's own work in the checkout stand in a merge's way? One check, run in the main
// checkout before anything is touched: by merge-track.mjs (a merge in that checkout) and by the staged merge
// (cli/merge/mergeSteps.mjs stagedMerge, MERGE-ONCE-1), whose merge-track run happens in a clean staging copy and so
// never sees the user's staging or uncommitted files there.
//
// Why: git merge refuses to merge on top of staged changes, or over uncommitted work in a file the branch changes, but
// first saves and restores the working tree itself, and with core.autocrlf (on by default in Git for Windows) that
// rewrites the user's other uncommitted files with other line endings. The staged merge's fast-forward would refuse the
// same way, after a gate run of minutes. So the merge stops first, names the files and says what to do (red team flow 3,
// __tests__/redteam/flows.test.ts; RT-01, __tests__/redteam/rt01-uncommitted-work.test.ts).
// LOG-11 and BATCH-USERWORK-1 (13.12): merge --batch runs the same check before its gate (every task tip of the batch)
// and again before its fast-forward (the batch tip), and conflictingLocalPaths is the one path match the solo staged
// merge and the batch share: the same normalisation, and a wholly untracked folder ("?? lib/new/") is in the way of an
// incoming file only when that file is really there (two different files in one folder are no conflict).
// Used by: merge-track.mjs, cli/merge/mergeSteps.mjs, cli/merge.mjs (merge --batch). Tested in: __tests__/redteam/flows.test.ts,
//   __tests__/redteam/rt01-uncommitted-work.test.ts, __tests__/mergeOnce.test.ts (the staged merge's stop),
//   lib/__tests__/mergeUserWork.test.ts (conflictingLocalPaths), __tests__/batchUserWork.test.ts (merge --batch).
// =============================================================
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// core.quotepath=off: a path with non-ASCII characters comes as it is, not quoted with octal escapes.
const QUOTE_OFF = ['-c', 'core.quotepath=off'];

/**
 * One spelling of a repo path for comparing: forward slashes, and lower case only where file names ignore case (Windows
 * and macOS, H12). On Linux "Lib/A.ts" and "lib/a.ts" are two files, so folding them gave a false block.
 */
const CASE_INSENSITIVE = new Set(['win32', 'darwin']);
const normPath = (p, platform = process.platform) => {
  const s = String(p).replace(/\\/g, '/');
  return CASE_INSENSITIVE.has(platform) ? s.toLowerCase() : s;
};

/**
 * The incoming paths (files a merge writes) that the checkout's own work is in the way of. `dirty` are git status
 * paths, as strings or { path, untracked }; an entry that ends in "/" is a wholly untracked folder (git status without
 * --untracked-files=all names it once). An incoming file matches a dirty path exactly (after normPath), or lies under a
 * dirty folder AND exists on disk (`exists(path)`, asked only for those incoming paths, so the check stays bounded by
 * the merge's own file list). Gives [{ path, untracked }] in the incoming spelling, each path once. Pure apart from
 * `exists`. `platform` (process.platform by default) decides whether case is folded (normPath).
 */
function conflictingLocalPaths({ dirty, incoming, exists = () => true, platform = process.platform }) {
  const exact = new Map();
  const dirs = [];
  for (const d of dirty ?? []) {
    const e = typeof d === 'string' ? { path: d, untracked: false } : d;
    const n = normPath(e.path, platform);
    if (n.endsWith('/')) dirs.push(n);
    else if (!exact.has(n)) exact.set(n, e);
  }
  const out = [];
  const seen = new Set();
  for (const p of incoming ?? []) {
    const n = normPath(p, platform);
    if (seen.has(n)) continue;
    seen.add(n);
    const hit = exact.get(n);
    if (hit) out.push({ path: p, untracked: !!hit.untracked });
    else if (dirs.some((d) => n.startsWith(d)) && exists(p)) out.push({ path: p, untracked: true });
  }
  return out;
}

/**
 * The check in `cwd` for a merge of `tip` (the one commit the merge takes; `branch` names it in the text). `tip` may
 * also be a list (merge --batch before its gate: every task tip of the batch, each against its merge base with HEAD). First the
 * stale index entries are cleaned: after `git commit -- <files>` with a pre-commit hook a file can equal HEAD in the
 * working tree while the index holds an older version, and git merge then refuses; only such entries are reset (the
 * file's content is HEAD's either way). Then the stops, as merge-track.mjs has always said them.
 * Gives { cleaned: [paths], stop: null | the message (ends with "Nothing was touched." and what to do) }. A git read that
 * fails is a stop too: the check never lets a merge through blind.
 */
function checkUserWork({ cwd, tip, branch }) {
  const run = (...a) => spawnSync('git', [...QUOTE_OFF, ...a], { cwd, encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true });
  const read = (...a) => {
    const r = run(...a);
    if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${String(r.stderr || r.error?.message || '').trim()}`);
    return r.stdout;
  };
  const cleaned = [];
  try {
    for (const f of read('diff', '--cached', '--name-only').split('\n').filter(Boolean)) {
      if (run('diff', '--quiet', 'HEAD', '--', f).status === 0) {
        run('reset', '-q', '--', f);
        cleaned.push(f);
      }
    }
    const staged = read('diff', '--cached', '--name-only').split('\n').filter(Boolean);
    if (staged.length)
      return {
        cleaned,
        stop:
          `Not merged: the checkout has staged changes that are not committed: ${staged.slice(0, 10).join(', ')}` +
          `${staged.length > 10 ? ` and ${staged.length - 10} more` : ''}.\n` +
          'git merge refuses to merge on top of them. Nothing was touched. Commit them, or unstage them with ' +
          '"git restore --staged <file>" (the change stays in the file), then merge again.',
      };
    // The user's uncommitted work in a file the branch changes (a changed tracked file, or an untracked file at a path
    // the branch adds).
    const theirs = new Set();
    for (const t of Array.isArray(tip) ? tip : [tip]) {
      const base = run('merge-base', 'HEAD', t);
      if (base.status === 0) for (const f of read('diff', '--name-only', '-z', base.stdout.trim(), t).split('\0').filter(Boolean)) theirs.add(f);
    }
    const mine = read('status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0').filter(Boolean);
    const dirty = [];
    for (let i = 0; i < mine.length; i++) {
      const code = mine[i].slice(0, 2);
      const p = mine[i].slice(3);
      if (code.startsWith('R') || code.startsWith('C')) i++;
      dirty.push({ path: p, untracked: code === '??' });
    }
    const blocked = conflictingLocalPaths({ dirty, incoming: [...theirs], exists: (p) => fs.existsSync(path.join(cwd, p)) }).map(
      (x) => `${x.path}${x.untracked ? ' (untracked)' : ''}`,
    );
    if (blocked.length)
      return {
        cleaned,
        stop:
          `Not merged: ${branch} changes files that have uncommitted work in this checkout: ${blocked.slice(0, 10).join(', ')}` +
          `${blocked.length > 10 ? ` and ${blocked.length - 10} more` : ''}.\n` +
          'git merge would refuse to overwrite them. Nothing was touched. Commit them, or move them aside ' +
          '(git stash push -- <file>, or rename an untracked file), then merge again.',
      };
    return { cleaned, stop: null };
  } catch (e) {
    return {
      cleaned,
      stop: `Not merged: the checkout's own work could not be read (${e?.message ?? e}).\nNothing was touched. Check git status, then merge again.`,
    };
  }
}

module.exports = { checkUserWork, conflictingLocalPaths, normPath };

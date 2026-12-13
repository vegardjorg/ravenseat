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
// Used by: merge-track.mjs, cli/merge/mergeSteps.mjs. Tested in: __tests__/redteam/flows.test.ts,
//   __tests__/redteam/rt01-uncommitted-work.test.ts, __tests__/mergeOnce.test.ts (the staged merge's stop).
// =============================================================
const { spawnSync } = require('node:child_process');

// core.quotepath=off: a path with non-ASCII characters comes as it is, not quoted with octal escapes.
const QUOTE_OFF = ['-c', 'core.quotepath=off'];

/**
 * The check in `cwd` for a merge of `tip` (the one commit the merge takes; `branch` names it in the text). First the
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
    const base = run('merge-base', 'HEAD', tip);
    const theirs =
      base.status === 0 ? new Set(read('diff', '--name-only', '-z', base.stdout.trim(), tip).split('\0').filter(Boolean)) : new Set();
    const mine = read('status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0').filter(Boolean);
    const blocked = [];
    for (let i = 0; i < mine.length; i++) {
      const code = mine[i].slice(0, 2);
      const p = mine[i].slice(3);
      if (code.startsWith('R') || code.startsWith('C')) i++;
      if (theirs.has(p)) blocked.push(`${p}${code === '??' ? ' (untracked)' : ''}`);
    }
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

module.exports = { checkUserWork };

// bundle-size 1.1.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Names a built bundle that is over its size limit, or grew by more than a share of its size on the base branch.
// The settings come from the environment, else from the lines below:
//   BUNDLE_PATH            the bundle, relative to the project root (default dist/index.js)
//   BUNDLE_MAX_KB          the size limit in KB (default 250)
//   BUNDLE_MAX_GROWTH_PCT  the largest growth against the base branch, in percent (default 10)
// The size on the branch is the committed file (git cat-file -s <branch>:<path>). A bundle that is not committed is read
// from the task's worktree, as it was last built there: this hook builds nothing. With no built file there the note says
// "not built" and gives no size; the main project folder is never used, since its build is of other code. The growth check
// needs a bundle that is committed on the base branch.
// By default it answers { "note": ... }: the merge goes on, and the note is shown in the merge output and in hooks.log.
// With the argument --block (ravenseat hooks enable bundle-size --block) it answers { "block": ... } instead, which stops
// the merge. It never approves, pushes or changes anything. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULTS = { path: 'dist/index.js', maxKb: 250, maxGrowthPct: 10 };

/** The settings from env, each falling back to DEFAULTS (a bad number counts as unset). */
export function settingsFrom(env = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' && Number(v) >= 0 ? Number(v) : d);
  const p = String(env.BUNDLE_PATH ?? '').trim().replace(/\\/g, '/');
  return {
    path: p && !p.startsWith('-') ? p : DEFAULTS.path,
    maxKb: num(env.BUNDLE_MAX_KB, DEFAULTS.maxKb),
    maxGrowthPct: num(env.BUNDLE_MAX_GROWTH_PCT, DEFAULTS.maxGrowthPct),
  };
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/**
 * The answer: { note } by default, { block } with block true when the bundle is over a limit.
 * @param {{ path: string, maxKb: number, maxGrowthPct: number }} s
 * @param {{ before: number|null, after: number|null }} sizes in bytes; null when there is no such file
 */
export function answerFor(s, { before, after }, { block = false } = {}) {
  if (after == null) return { note: `bundle-size: not built: no ${s.path} in the task's worktree, so nothing checked` };
  const over = [];
  if (after > s.maxKb * 1024) over.push(`${kb(after)} is over the limit of ${s.maxKb} KB`);
  if (before != null && before > 0) {
    const pct = ((after - before) / before) * 100;
    if (pct > s.maxGrowthPct) over.push(`it grew ${pct.toFixed(1)}% (${kb(before)} to ${kb(after)}), more than ${s.maxGrowthPct}%`);
  }
  if (!over.length) return { note: `bundle-size: ${s.path} is ${kb(after)}, within the limits` };
  const text = `bundle-size: ${s.path}: ${over.join('; ')}`;
  return block ? { block: text } : { note: text };
}

/** The folder where a branch is checked out, from `git worktree list --porcelain`, or null. */
function worktreeOf(listing, branch) {
  for (const part of String(listing).split(/\r?\n\r?\n/)) {
    const lines = part.split(/\r?\n/);
    if (lines.includes(`branch refs/heads/${branch}`)) return lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length) ?? null;
  }
  return null;
}

/** The size of a file in a folder; null when there is none, or when the path or a link leads out of the folder. */
function sizeIn(folder, file) {
  try {
    const top = fs.realpathSync.native(folder);
    const real = fs.realpathSync.native(path.resolve(top, file));
    const stat = fs.statSync(real);
    return real.startsWith(top + path.sep) && stat.isFile() ? stat.size : null;
  } catch {
    return null; // not built, or the worktree is gone
  }
}

/** The default git call: stdout text. */
function gitText(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
}

/**
 * The hook on one payload text: the answer object. Never throws.
 * @param {{ input: string, block?: boolean, env?: object, git?: (args: string[], cwd: string) => string, cwd?: string }} o
 */
export function run({ input, block = false, env = process.env, git = gitText, cwd = process.cwd() }) {
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return { note: 'bundle-size: stdin was not one JSON object' };
  }
  const branch = e?.task?.branch;
  const base = e?.baseBranch;
  const ref = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');
  if (!ref(branch) || !ref(base)) return { note: 'bundle-size: no usable branch in the payload' };
  const root = e.projectRoot || cwd;
  const s = settingsFrom(env);
  const size = (rev) => {
    try {
      const n = Number(String(git(['cat-file', '-s', `${rev}:${s.path}`], root)).trim());
      return Number.isFinite(n) ? n : null;
    } catch {
      return null; // not committed at rev
    }
  };
  let after = size(branch);
  if (after == null) {
    let folder;
    try {
      folder = worktreeOf(git(['worktree', 'list', '--porcelain'], root), branch);
    } catch {
      return { note: 'bundle-size: nothing checked: git could not list the worktrees' };
    }
    after = folder ? sizeIn(folder, s.path) : null;
  }
  return answerFor(s, { before: size(base), after }, { block });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => process.stdout.write(`${JSON.stringify(run({ input, block: process.argv.includes('--block') }))}\n`));
}

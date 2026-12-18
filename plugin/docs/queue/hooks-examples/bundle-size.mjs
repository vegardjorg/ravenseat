// bundle-size: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Names a built bundle that is over its size limit, or grew by more than a share of its size on the base branch.
// The settings come from the environment, else from the lines below:
//   BUNDLE_PATH            the bundle, relative to the project root (default dist/index.js)
//   BUNDLE_MAX_KB          the size limit in KB (default 250)
//   BUNDLE_MAX_GROWTH_PCT  the largest growth against the base branch, in percent (default 10)
// The size on the branch is the committed file (git cat-file -s <branch>:<path>); a bundle that is not committed is
// read from the project root on disk, and the growth check is then skipped when the base has none either.
// By default it answers { "note": ... }: the merge goes on and the note is shown in hooks.log.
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
  if (after == null) return { note: `bundle-size: no ${s.path} on the branch or on disk; nothing checked` };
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

/** The committed size of path at rev, or null. */
function gitSize(rev, file, cwd) {
  try {
    const out = execFileSync('git', ['cat-file', '-s', `${rev}:${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return Number(out.trim());
  } catch {
    return null;
  }
}

function main() {
  const block = process.argv.includes('--block');
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    const say = (a) => process.stdout.write(`${JSON.stringify(a)}\n`);
    let e;
    try {
      e = JSON.parse(input);
    } catch {
      return say({ note: 'bundle-size: stdin was not one JSON object' });
    }
    const branch = e.task?.branch;
    if (!branch || !e.baseBranch) return say({ note: 'bundle-size: no branch in the payload' });
    const root = e.projectRoot || process.cwd();
    const s = settingsFrom(process.env);
    let after = gitSize(branch, s.path, root);
    if (after == null) {
      try {
        after = fs.statSync(path.resolve(root, s.path)).size;
      } catch {
        after = null;
      }
    }
    say(answerFor(s, { before: gitSize(e.baseBranch, s.path, root), after }, { block }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();

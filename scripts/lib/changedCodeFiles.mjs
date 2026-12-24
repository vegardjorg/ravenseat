// scripts/lib/changedCodeFiles.mjs: the changed code files for `scripts/precheck-guards.mjs --changed` (npm run test:guards).
// A file of its own, loaded only on that flag: a precheck on files given by name starts no child process.
import { spawnSync } from 'node:child_process';

const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;

/**
 * GUARD-FILES-1: the code files this checkout changed, repo-relative: the commits since the base (origin/main, else main),
 * what is not committed yet, and new untracked files. The whole list, never cut (test-phases.mjs once dropped what came
 * after 24,000 characters, without a word). -z: a path comes as it is, with a space or a non-ASCII letter.
 * A git call that fails is a problem line (fail closed), and the files of the other calls are still given. No base at all is
 * an answer and no failure (rev-parse exit 1; a CI checkout of one commit has neither branch): `base` is then null.
 * Its own function (cicd-RV59): the other changed-file helpers (cli/planCheck.mjs, gates.mjs, lib/conflictPredict.js,
 * test-changed.mjs) differ in base, filter and error shape.
 * @param {string} repo
 * @param {{ git?: (args: string[]) => { status: number | null, stdout?: string, stderr?: string, error?: Error } }} [io] for a test
 * @returns {{ files: string[], problems: string[], base: string | null }}
 */
export function changedCodeFiles(repo, { git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }) } = {}) {
  const problems = [];
  const failed = (args, r) => {
    const why = r.error?.message ?? (r.stderr?.trim().split('\n')[0] || (r.status === null ? 'no exit code' : `exit ${r.status}`));
    problems.push(`changed files: the list is unknown: git ${args.join(' ')}: ${why}`);
  };
  let base = null;
  for (const name of ['origin/main', 'main']) {
    const args = ['rev-parse', '-q', '--verify', `${name}^{commit}`];
    const r = git(args);
    if (r.status === 0) base = name;
    else if (r.status !== 1) failed(args, r);
    if (r.status !== 1) break;
  }
  const files = new Set();
  const lists = [['diff', '--name-only', '-z', 'HEAD'], ['ls-files', '-z', '--others', '--exclude-standard']];
  if (base) lists.unshift(['diff', '--name-only', '-z', `${base}...HEAD`]);
  for (const args of lists) {
    const r = git(args);
    if (r.status !== 0) failed(args, r);
    else for (const f of r.stdout.split('\0')) if (CODE.test(f)) files.add(f);
  }
  return { files: [...files], problems, base };
}

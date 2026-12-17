#!/usr/bin/env node
// REDTEAM-WEEKLY-1 (owner 17.12, Q-RT-WEEKLY): the red-team folder in two lists. WEEKLY below is the one place that names
// the slow niche files; they run in .github/workflows/ci-weekly.yml (npm run redteam:weekly) on both systems. Every
// other file in the folder runs per push in .github/workflows/ci.yml (npm run redteam:all, the folder minus WEEKLY).
// rt03-two-sessions and rt24-cold-restart stay per push: they guard lost work, which is hard to undo.
//   node scripts/red-team-run.mjs push   [vitest args]   the folder, each weekly file as an --exclude
//   node scripts/red-team-run.mjs weekly [vitest args]   exactly the weekly files
// scripts/__tests__/redteamWeekly.test.mjs pins that every red-team file is in exactly one list.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REDTEAM_DIR = 'tests/orchestrator/__tests__/redteam';

export const WEEKLY = [
  'lh7-bounded-children.test.ts',
  'rt05-same-file.test.ts',
  'rt06-rt22-permanent-failure.test.ts',
  'rt14-missing-tool.test.ts',
  'rt16-changed-helper.test.ts',
  'rt20-odd-paths.test.ts',
  'rt26-worktree-outside.test.ts',
].map((f) => `${REDTEAM_DIR}/${f}`);

/** The red-team test files in the folder, repo-relative with forward slashes, sorted. */
export function redteamFiles(root) {
  return fs
    .readdirSync(path.join(root, REDTEAM_DIR))
    .filter((f) => /\.test\.(ts|mjs)$/.test(f))
    .sort()
    .map((f) => `${REDTEAM_DIR}/${f}`);
}

/**
 * Splits the folder's files into the per-push and weekly lists. `unknown` names weekly entries with no file (a rename
 * or a typo), `duplicates` weekly entries named twice; both must be empty. Pure.
 */
export function splitRedteam(files, weekly = WEEKLY) {
  const inFolder = new Set(files);
  const weeklySet = new Set(weekly);
  return {
    push: files.filter((f) => !weeklySet.has(f)),
    weekly: [...weeklySet].filter((f) => inFolder.has(f)),
    unknown: weekly.filter((f) => !inFolder.has(f)),
    duplicates: weekly.filter((f, i) => weekly.indexOf(f) !== i),
  };
}

/** The vitest arguments for a mode ('push' or 'weekly'), or an { error } line. Pure. */
export function vitestArgs(mode, files, weekly = WEEKLY, extra = []) {
  const split = splitRedteam(files, weekly);
  if (split.unknown.length || split.duplicates.length)
    return { error: `red-team-run: refused: WEEKLY in scripts/red-team-run.mjs names ${[...split.unknown.map((f) => `${f} (no such file)`), ...split.duplicates.map((f) => `${f} (twice)`)].join(', ')}` };
  if (mode === 'push') return { args: ['run', REDTEAM_DIR, ...split.weekly.flatMap((f) => ['--exclude', f]), ...extra] };
  if (mode === 'weekly') {
    // An empty list would make `vitest run` take the whole suite.
    if (!split.weekly.length) return { error: 'red-team-run: refused: the weekly list is empty' };
    return { args: ['run', ...split.weekly, ...extra] };
  }
  return { error: `red-team-run: unknown mode "${mode}" (push or weekly)` };
}

// Compared without case: a drive letter can be c: in one spelling and C: in the other on Windows, and a missed match
// would exit 0 having run nothing.
if (import.meta.url.toLowerCase() === pathToFileURL(process.argv[1] ?? '').href.toLowerCase()) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const [mode, ...extra] = process.argv.slice(2);
  const plan = vitestArgs(mode, redteamFiles(root), WEEKLY, extra);
  if (plan.error) {
    console.error(plan.error);
    process.exit(1);
  }
  const res = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), ...plan.args], { cwd: root, stdio: 'inherit' });
  if (res.error) console.error(`red-team-run: could not start vitest: ${res.error.message}`);
  process.exit(typeof res.status === 'number' ? res.status : 1);
}

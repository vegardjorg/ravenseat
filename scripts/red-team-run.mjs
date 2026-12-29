#!/usr/bin/env node
// REDTEAM-WEEKLY-1 (owner 17.12, Q-RT-WEEKLY): the red-team folder in two lists. WEEKLY below is the one place that names
// the slow niche files; they run in .github/workflows/ci-weekly.yml (npm run redteam:weekly) on both systems. Every
// other file in the folder runs per push in .github/workflows/ci.yml (npm run redteam:all, the folder minus WEEKLY).
// rt03-two-sessions and rt24-cold-restart stay per push: they guard lost work, which is hard to undo.
//   node scripts/red-team-run.mjs push   [vitest args]   the folder, each weekly file as an --exclude
//   node scripts/red-team-run.mjs weekly [vitest args]   exactly the weekly files
// scripts/__tests__/redteamWeekly.test.mjs pins that every red-team file is in exactly one list.
// REDTEAM-RETRY-1: a run red only on Vitest's worker RPC timeouts (a busy PC) runs once more, by the rule of the main suite
// (scripts/test-phases.mjs infraRed). This file is also a vitest reporter (its default export) that writes the counts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startedAs } from '../plugin/scripts/orchestrator/lib/projectRoot.js';
import { infraRed, phaseCounts, phaseKind } from './test-phases.mjs';
import { countTests } from './test-run-reporter.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
/** Names the counts file for the reporter below. Not RAVENSEAT_*: vitest.config.mjs removes those before a reporter loads. */
const COUNTS_ENV = 'REDTEAM_RUN_COUNTS';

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

/** The reporter that writes a run's counts, as a phase of the full run has them. A failed write leaves them unknown. */
export default class CountsReporter {
  onInit(vitest) {
    this.vitest = vitest;
    this.file = process.env[COUNTS_ENV];
    delete process.env[COUNTS_ENV]; // no worker, and no vitest a test starts, gets it
  }

  onTestRunEnd(testModules) {
    if (!this.file) return;
    try {
      fs.writeFileSync(this.file, JSON.stringify({ ...countTests(testModules), ...phaseCounts(this.vitest.state, process.exitCode) }));
    } catch {
      // error-ignored: unknown counts, so a red run stays red
    }
  }
}

/** The reporter arguments: a --reporter turns off the ones in vitest.config.mjs, so those are named too unless `extra` names its own. Pure. */
export function reporterArgs(extra = []) {
  const named = extra.some((a) => /^--reporters?(=|$)/.test(a));
  return [...(named ? [] : ['--reporter=default', `--reporter=${path.join(ROOT, 'scripts', 'test-run-reporter.mjs')}`]), `--reporter=${SELF}`];
}

/** One vitest run: { exit, counts }. The counts are {} (unknown) when vitest ended before it wrote them. */
function vitestRun(args, { env, stdio }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-redteam-'));
  try {
    const file = path.join(dir, 'counts.json');
    const res = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), ...args, ...reporterArgs(args)], { cwd: ROOT, stdio, windowsHide: true, env: { ...env, [COUNTS_ENV]: file } });
    if (res.error) console.error(`red-team-run: could not start vitest: ${res.error.message}`);
    let counts = {};
    try {
      counts = JSON.parse(fs.readFileSync(file, 'utf8')); // node-safety-ok: CountsReporter above wrote it, without a BOM
    } catch {
      // error-ignored: unknown counts, so a red run stays red
    }
    return { exit: typeof res.status === 'number' ? res.status : 1, counts };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs vitest, and once more when infraRed says the first run was red only on worker timeouts. Gives the last run's exit code. */
export function runRedteam({ args = [], env = process.env, stdio = 'inherit', run = () => vitestRun(args, { env, stdio }), say = console.log }) {
  const first = run();
  if (!infraRed(first)) return first.exit;
  say(`red-team-run: INFRA: red only on ${phaseKind(first.counts).rpc} Vitest worker RPC timeout(s), with 0 failed tests; it runs once more`);
  return run().exit;
}

// Compared without case: a drive letter can be c: in one spelling and C: in the other on Windows, and a missed match
// would exit 0 having run nothing.
if (startedAs(import.meta.url)) {
  const [mode, ...extra] = process.argv.slice(2);
  const plan = vitestArgs(mode, redteamFiles(ROOT), WEEKLY, extra);
  if (plan.error) {
    console.error(plan.error);
    process.exit(1);
  }
  process.exit(runRedteam({ args: plan.args }));
}

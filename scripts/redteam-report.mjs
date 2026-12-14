#!/usr/bin/env node
// =============================================================
// scripts/redteam-report.mjs: runs the red team tests and writes their result into plugin/docs/redteam.md.
//
// Why: the result section on the red team page must come from a test run, never be typed by hand (a hand-written
// result goes stale and cannot be trusted). This runs `vitest run` on the red team folder with the JSON reporter, and
// replaces what is between the two markers in redteam.md with: when and where it ran (date in UTC, commit, whether the
// tree had uncommitted changes, Node and OS), a table per test file, and every test in a collapsed list.
// (TC-0: the map check docs.test.ts and its self-check of this result were deleted, owner 12.12.)
//
// Usage: npm run redteam:report. Exit code 1 when a test failed (the page is still written, with FAIL on it).
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// An upper-case drive letter on win32 (DRIVE-CASE-1, as scripts/test-changed.mjs upperDrive): a lower-case c: made vitest
// load itself twice and fail every file (test audit 11.12).
const HERE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.platform === 'win32' && /^[a-z]:/.test(HERE_ROOT) ? HERE_ROOT[0].toUpperCase() + HERE_ROOT.slice(1) : HERE_ROOT;
const DIR = 'tests/orchestrator/__tests__/redteam';
/** The red team run's time limit: well above a full run, so only a hung one is ended (LINT-RULES-2, no-unbounded-spawn). */
const REDTEAM_CAP_MS = 60 * 60_000;
const PAGE = path.join(ROOT, 'plugin', 'docs', 'redteam.md');
const START = '<!-- redteam-result:start -->';
const END = '<!-- redteam-result:end -->';

/** Runs git in the repo and gives its trimmed output, or '' when it fails (no git, not a repo). */
function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

/** One test's result as the page shows it. */
const word = (t) => (t.status === 'passed' ? 'PASS' : t.status === 'failed' ? 'FAIL' : 'SKIPPED');

/** One file's result: FAIL when a test failed, PASS when the rest passed (skipped ones are counted), else SKIPPED. */
function verdict(tests) {
  if (tests.some((t) => t.status === 'failed')) return 'FAIL';
  const skipped = tests.filter((t) => t.status !== 'passed').length;
  if (tests.length > skipped) return skipped ? `PASS (${skipped} skipped)` : 'PASS';
  return 'SKIPPED';
}

/** Text that goes into a markdown table cell: no pipes, no line breaks. */
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/**
 * Runs vitest with the JSON reporter and gives the parsed result, or null when vitest wrote none.
 * `args` are fixed strings from this file; nothing comes from outside. shell: true so `npx` resolves to npx.cmd on
 * Windows.
 */
function vitest(args) {
  const out = path.join(os.tmpdir(), `ravenseat-redteam-${process.pid}-${Date.now()}.json`);
  // RAVENSEAT_REDTEAM=1: the heavy red-team files are left out of a plain run (vitest.config.mjs, variant A).
  const env = { ...process.env, RAVENSEAT_REDTEAM: '1' };
  const run = spawnSync('npx', ['vitest', 'run', ...args, '--reporter=json', `--outputFile=${out}`], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: true,
    // A cap well above a full red team run, so a hung run ends (no result then, the page stays as it is).
    timeout: REDTEAM_CAP_MS,
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  });
  if (!fs.existsSync(out)) return { json: null, status: run.status };
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.rmSync(out, { force: true });
  return { json, status: run.status };
}

function main() {
  const t0 = Date.now();
  const { json, status } = vitest([DIR]);
  if (!json) {
    console.error(`redteam-report: vitest wrote no result (exit ${status}); the page is unchanged.`);
    process.exit(1);
  }
  const wall = Math.round((Date.now() - t0) / 1000);

  // One row per test file, in file name order, so the page diff stays small from run to run.
  const files = json.testResults
    .map((f) => {
      const tests = f.assertionResults ?? [];
      // The top describe titles of the file, in order, once each (flows.test.ts has three).
      const describe = [...new Set(tests.map((t) => t.ancestorTitles?.[0]).filter(Boolean))].join('; ');
      const ms = tests.reduce((s, t) => s + (t.duration ?? 0), 0);
      return { stem: path.basename(f.name).replace(/\.test\.ts$/, ''), describe, tests, ms };
    })
    .sort((a, b) => a.stem.localeCompare(b.stem));

  const sha = git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const dirty = git(['status', '--porcelain', '--untracked-files=no']) ? ' (with uncommitted changes)' : '';
  const when = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const meta = { sha, dirty, when, wall };

  writePage(files, meta);

  const all = files.flatMap((f) => f.tests);
  const passed = all.filter((t) => t.status === 'passed').length;
  const failed = all.filter((t) => t.status === 'failed').length;
  console.log(`redteam-report: ${passed}/${all.length} passed; wrote the result into plugin/docs/redteam.md.`);
  process.exit(failed ? 1 : 0);
}

/** Replaces the result section of the red team page with the given run. */
function writePage(files, { sha, dirty, when, wall }) {
  const all = files.flatMap((f) => f.tests);
  const passed = all.filter((t) => t.status === 'passed').length;
  const failed = all.filter((t) => t.status === 'failed').length;
  const skipped = all.length - passed - failed;

  const lines = [
    START,
    `Generated by \`npm run redteam:report\`; do not edit by hand. Last run ${when} UTC on commit \`${sha}\`${dirty},`,
    `Node ${process.versions.node} on ${process.platform}. ${all.length} tests: ${passed} passed, ${failed} failed` +
      `${skipped ? `, ${skipped} skipped` : ''}. The run took ${wall} s on the clock; the files run in parallel, so the times`,
    'per file below add up to more.',
    '',
    '| File | Scenario | Tests | Result | Time |',
    '| --- | --- | --- | --- | --- |',
    ...files.map(
      (f) => `| \`${f.stem}\` | ${cell(f.describe)} | ${f.tests.length} | ${verdict(f.tests)} | ${(f.ms / 1000).toFixed(1)} s |`,
    ),
    '',
    '<details><summary>Every test</summary>',
    '',
    ...files.flatMap((f) => [
      `**${f.stem}**`,
      '',
      ...f.tests.map((t) => `- ${word(t)}: ${cell(t.title)}`),
      '',
    ]),
    '</details>',
    END,
  ];

  const page = fs.readFileSync(PAGE, 'utf8');
  const a = page.indexOf(START);
  const b = page.indexOf(END);
  if (a < 0 || b < a) {
    console.error(`redteam-report: the markers ${START} and ${END} are missing in ${PAGE}.`);
    process.exit(1);
  }
  const eol = page.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(PAGE, page.slice(0, a) + lines.join(eol) + page.slice(b + END.length));
}

main();

// =============================================================
// pluginPayload.test.mjs: what ships to a user (TST-1, SZ-2; plans/plugin-size-audit-2026-12-07.md section 7).
//
// The plugin install copies the whole plugin/ folder into the user's plugin cache, once per version. Ravenseat's own
// tests and their fixtures live in tests/ at the repo root (owner 07.12 and 11.12), so no user carries them. This guard
// keeps it that way. It lists the files under plugin/ (git ls-files: tracked plus new untracked files, minus ignored
// ones) and fails with the list when:
//   1. a test file or test folder is there: a path segment __tests__, __snapshots__, __mocks__, fixtures or
//      node_modules, or a *.test.*, *.spec.*, *.snap, *.map or *.ts file;
//   2. a new image, video or gif is there (MEDIA_ALLOW names the three the plugin uses);
// Over BUDGET (bytes or files) is a WARNING, not a red (owner 16.12: "Warning only, no block"): the test prints a
// `WARNING: plugin/ ...` line on stderr and as a test diagnostic, and stays green, so a size overrun never stops a merge.
// Exceptions only in TEST_ALLOW and MEDIA_ALLOW, one reason each.
// The check itself is a pure function (payloadProblems); the minimal reproductions below run it on planted lists, so
// the check is shown red on every run, next to the real tree being green.
//
// Run: node --test tests/guards/pluginPayload.test.mjs (npm run test:guards runs every file in this folder).
// =============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The size budget for plugin/ (one place; raising it is an owner-visible change in review).
 * Measured 12.12 after the tests and the client data fixtures left plugin/: 12,510,019 bytes in 823 files. The audit
 * of 07.12 proposed 11,000,000 bytes and 620 files, from an estimate of 567 files after the move; plugin/ had grown past
 * both by 12.12, so the budget is the measured size plus about 8% (TST-1 owner question). Shrinking plugin/ is the
 * other way to make room. Owner 15.12: raised to 13,700,000 (plugin/ was 13.54 MB, growth was real code, mostly
 * lib/approvalAsk.js); a queue task slims approvalAsk.js. Owner 15.12 (0.28.1): raised to 13,900,000 (plugin/ was
 * 13,729,390 bytes after PERM-12D and bisect, real code).
 */
export const BUDGET = { bytes: 14_100_000, files: 900 };

/** Folder names that only tests use (the same names cli/pinLocal.mjs TEST_FOLDERS drops, plus __mocks__ and node_modules). */
const TEST_SEGMENTS = new Set(['__tests__', '__snapshots__', '__mocks__', 'fixtures', 'node_modules']);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.snap$|\.map$|\.[cm]?tsx?$/;
const MEDIA_FILE = /\.(gif|png|jpe?g|webp|svg|bmp|ico|tiff?|avif|heic|mp4|m4v|webm|mov|avi|mkv|mpe?g|wmv|flv|mp3|wav|ogg)$/i;

/** Test files that must stay under plugin/, with the reason. */
const TEST_ALLOW = new Map(
  [
    'plugin/scripts/orchestrator/lib/clients/codex/fixtures/policyDeny.cjs',
    'plugin/scripts/orchestrator/lib/clients/codex/fixtures/policyHangBusy.cjs',
    'plugin/scripts/orchestrator/lib/clients/codex/fixtures/policyHangIdle.cjs',
    'plugin/scripts/orchestrator/lib/clients/antigravity/fixtures/policyHang.cjs',
    'plugin/scripts/orchestrator/lib/clients/antigravity/fixtures/policyPass.cjs',
    'plugin/scripts/orchestrator/lib/clients/antigravity/fixtures/policyTimerThrow.cjs',
  ].map((p) => [
    p,
    'a policy host the bridge test runs: the bridge loads a policy only by its real path inside plugin/scripts/orchestrator ' +
      '(bridge.cjs TRUSTED_ROOT), so it cannot live in tests/ without loosening that check (TST-1 owner question)',
  ]),
);

/** Media the plugin uses at run time, with the reason. */
const MEDIA_ALLOW = new Map([
  ['plugin/.claude-plugin/icon.png', 'the plugin listing icon Claude Code shows'],
  ['plugin/scripts/orchestrator/queue-board/logo.webp', 'the board logo (queue-board.mjs)'],
  ['plugin/scripts/orchestrator/queue-board/ravenseat.svg', 'the board mark (queue-board.mjs)'],
]);

/**
 * The problems in a list of plugin files ({ path, size }, repo-relative with forward slashes): test files and new
 * media. Empty = green. The size budget is not here: see budgetWarnings.
 */
export function payloadProblems(files) {
  const problems = [];
  for (const f of files) {
    const segments = f.path.split('/');
    const base = segments[segments.length - 1];
    const testFolder = segments.slice(0, -1).find((s) => TEST_SEGMENTS.has(s));
    if ((testFolder || TEST_FILE.test(base)) && !TEST_ALLOW.has(f.path)) {
      problems.push(`test file under plugin/: ${f.path} (${testFolder ? `${testFolder}/ folder` : 'test file name'}); move it to tests/, which mirrors the source layout`);
    } else if (MEDIA_FILE.test(base) && !MEDIA_ALLOW.has(f.path)) {
      problems.push(`new media under plugin/: ${f.path} (${f.size} bytes); keep README media in assets/, or add it to MEDIA_ALLOW with the reason the plugin needs it at run time`);
    }
  }
  return problems;
}

/**
 * The size warnings for a list of plugin files: one line each when plugin/ is over BUDGET in bytes or in files.
 * Empty = inside the budget. A warning never fails the test (owner 16.12).
 * budget is { bytes, files }.
 */
export function budgetWarnings(files, budget = BUDGET) {
  const warnings = [];
  const bytes = files.reduce((n, f) => n + f.size, 0);
  if (bytes > budget.bytes) {
    const pct = (((bytes - budget.bytes) / budget.bytes) * 100).toFixed(1);
    warnings.push(`WARNING: plugin/ is ${bytes} bytes, ${pct}% over the budget of ${budget.bytes} (BUDGET in tests/guards/pluginPayload.test.mjs); not a red, shrink plugin/ or raise BUDGET`);
  }
  if (files.length > budget.files) {
    warnings.push(`WARNING: plugin/ has ${files.length} files, over the budget of ${budget.files} (BUDGET in tests/guards/pluginPayload.test.mjs); not a red`);
  }
  return warnings;
}

/** The files under plugin/ that would ship: tracked plus untracked, not ignored, still on disk. */
function pluginFiles() {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'plugin'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(r.status, 0, `git ls-files failed: ${r.stderr}`);
  const seen = new Set();
  const out = [];
  for (const p of r.stdout.split('\0')) {
    if (!p || seen.has(p)) continue;
    seen.add(p);
    let st;
    try {
      st = fs.statSync(path.join(ROOT, p));
    } catch {
      continue; // deleted in the working tree, not yet committed
    }
    if (st.isFile()) out.push({ path: p, size: st.size });
  }
  return out;
}

test('plugin/ ships no tests, no test fixtures and no new media; over the size budget only warns', (t) => {
  const files = pluginFiles();
  assert.ok(files.length > 100, `only ${files.length} files found under plugin/: the listing is wrong`);
  for (const w of budgetWarnings(files)) {
    console.warn(w);
    t.diagnostic(w);
  }
  const problems = payloadProblems(files);
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('every allow-list entry still exists (a stale exception is removed, not kept)', () => {
  for (const p of [...TEST_ALLOW.keys(), ...MEDIA_ALLOW.keys()]) {
    assert.ok(fs.existsSync(path.join(ROOT, p)), `${p} is on an allow list in tests/guards/pluginPayload.test.mjs but is gone`);
  }
});

// Minimal reproductions: each planted shape is found, so the check is red on the bad case on every run.
const OK = [{ path: 'plugin/scripts/orchestrator/queue.mjs', size: 100 }];

test('red on a test file left under plugin/ (each shape)', () => {
  const planted = [
    'plugin/scripts/orchestrator/lib/__tests__/x.test.ts',
    'plugin/scripts/orchestrator/lib/x.test.mjs',
    'plugin/scripts/orchestrator/lib/x.spec.js',
    'plugin/scripts/orchestrator/lib/__snapshots__/x.js',
    'plugin/scripts/orchestrator/lib/clients/claude/fixtures/descriptor.json',
    'plugin/scripts/orchestrator/lib/__mocks__/fs.js',
    'plugin/scripts/orchestrator/node_modules/a/index.js',
    'plugin/scripts/orchestrator/lib/x.snap',
    'plugin/scripts/orchestrator/lib/x.js.map',
    'plugin/scripts/orchestrator/lib/helper.ts',
  ];
  const problems = payloadProblems([...OK, ...planted.map((p) => ({ path: p, size: 10 }))]);
  assert.equal(problems.length, planted.length, problems.join('\n'));
  for (const p of planted) assert.ok(problems.some((m) => m.includes(p)), `${p} was not found`);
});

test('red on new media under plugin/, green on the allowed three', () => {
  const planted = ['plugin/docs/demo.gif', 'plugin/scripts/orchestrator/queue-board/shot.png', 'plugin/assets/clip.mp4', 'plugin/x.WEBM'];
  const problems = payloadProblems([...OK, ...planted.map((p) => ({ path: p, size: 10 })), ...[...MEDIA_ALLOW.keys()].map((p) => ({ path: p, size: 10 }))]);
  assert.equal(problems.length, planted.length, problems.join('\n'));
});

test('a warning, never a problem, when plugin/ grows past the budget in bytes or in files', () => {
  assert.deepEqual(budgetWarnings(OK, { bytes: 100, files: 1 }), []);
  assert.match(budgetWarnings(OK, { bytes: 99, files: 1 }).join('\n'), /^WARNING: plugin\/ is 100 bytes, 1\.0% over the budget of 99/);
  assert.match(budgetWarnings([...OK, ...OK], { bytes: 1000, files: 1 }).join('\n'), /^WARNING: plugin\/ has 2 files, over the budget of 1/);
  // A huge overrun is still only a warning: payloadProblems never counts size.
  assert.deepEqual(payloadProblems([{ path: OK[0].path, size: 10 ** 12 }]), []);
});

test('the allowed policy hosts are the only fixtures that pass', () => {
  for (const p of TEST_ALLOW.keys()) assert.deepEqual(payloadProblems([{ path: p, size: 10 }]), []);
  assert.equal(payloadProblems([{ path: 'plugin/scripts/orchestrator/lib/clients/codex/fixtures/policyNew.cjs', size: 10 }]).length, 1);
});

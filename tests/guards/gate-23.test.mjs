// Gate GATE-23 (path lists): a git path list (--name-only, --name-status, ls-files) read line by line must come
// from a git run with -z or core.quotepath=off, because with git's default quotepath a path with a non-ASCII letter
// (or a quote, a backslash, a tab) comes back C-quoted ("\"src/\\303\\270.js\""), and no owned_files, protected path
// or queue data rule ever matches that name: a guard or a merge check then passes or blocks the wrong file.
// Seen in BATCH-S22: plugin/scripts/orchestrator/hook-push-guard.mjs:475 (the push guard's git log --name-only, fixed
// in HF-6 with -c core.quotepath=off); the same class was open at many cli/ and lib/ sites (triage 16.12).
//
// How: every call in plugin/scripts whose argument list names --name-only, --name-status or ls-files is found by its
// enclosing call. The call is safe when its own arguments carry -z or quotepath, or when the runner it calls is
// defined in the same file with core.quotepath off (or is lib/queueGit.js makeGit / lib/conflictPredict.js
// makeRunner), or is imported from context.mjs (git, gitRead) or tracks.mjs (gitLarge), whose definitions are checked
// for quotepath here too. Anything else must be in ALLOWED with a reason.
// The scan and ALLOWED live in scripts/lib/repoGuardScans.mjs (PRECHECK-GUARDS-QUOTEPATH-1), so
// scripts/precheck-guards.mjs runs the same check on the changed plugin/scripts files before commit.
// Pure: reads source text, no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-23.test.mjs
// GATE23_ROOT points the gate at another copy of the repo (only for a red-first run on the code before a fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PATH_LIST_ALLOWED as ALLOWED,
  PATH_LIST_IMPORTED as IMPORTED,
  PATH_LIST_SCAN as SCAN,
  definitionSafe,
  localDefinition,
  scanPathLists as scanText,
} from '../../scripts/lib/repoGuardScans.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE23_ROOT ? path.resolve(process.env.GATE23_ROOT) : REPO;
if (process.env.GATE23_ROOT) console.error(`gate-23: GATE23_ROOT is set, testing ${ROOT} instead of this tree`);

function sourceFiles(dir) {
  const found = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
      } else if (/\.(m?js|cjs)$/.test(e.name)) found.push(p);
    }
  };
  walk(dir);
  return found;
}
const readRel = (rel) => {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return ''; // error-ignored: a module that is missing gives no definition, so its runner counts as unsafe
  }
};

// The pre-HF-6 push guard form (hook-push-guard.mjs:473 before the fix): the original finding, kept as a fixture.
const PRE_HF6 = `
    const r = spawnSync('git', ['-C', cwd, 'log', '--format=', '--name-only', '--diff-filter=ACMR', range, '--'], {
      encoding: 'utf8',
    });
    const files = [...new Set(String(r.stdout ?? '').split(/\\r?\\n/).filter(Boolean))];
`;

test('red fixture: the pre-HF-6 push guard path list is flagged, the fixed form is not', () => {
  const red = scanText(PRE_HF6, 'fixture/hook-push-guard.mjs');
  assert.equal(red.length, 1, 'the unquoted git log --name-only must be flagged');
  assert.equal(red[0].callee, 'spawnSync');
  const fixed = PRE_HF6.replace("['-C', cwd, 'log'", "['-C', cwd, '-c', 'core.quotepath=off', 'log'");
  assert.deepEqual(scanText(fixed, 'fixture/hook-push-guard.mjs'), []);
  assert.deepEqual(scanText(PRE_HF6.replace("range, '--']", "range, '-z', '--']"), 'f.mjs'), [], '-z is safe too');
  for (const form of ['--numstat', '--raw']) assert.equal(scanText(PRE_HF6.replace("'--name-only'", `'${form}'`), 'f.mjs').length, 1, `${form} prints paths too`);
  assert.equal(scanText("spawnSync('git', ['diff-tree', '-r', sha]);", 'f.mjs').length, 1, 'diff-tree prints paths too');
  for (const args of ["'status', '--porcelain'", "'status', '--porcelain=v1'", "'worktree', 'list', '--porcelain'", "'ls-tree', '-r', 'HEAD'"]) {
    assert.equal(scanText(`spawnSync('git', [${args}]);`, 'f.mjs').length, 1, `${args} prints paths too`);
    assert.deepEqual(scanText(`spawnSync('git', ['-c', 'core.quotepath=off', ${args}]);`, 'f.mjs'), [], `${args} with quotepath off is safe`);
  }
  assert.deepEqual(scanText("spawnSync('git', ['ls-tree', '-r', '-z', 'HEAD']);", 'f.mjs'), [], 'ls-tree -z is safe');
  assert.deepEqual(scanText("throw fail('unit', 'ls-tree', 'has a quoted path');", 'f.mjs'), [], 'an error helper runs no git');
});

test('runners: a local wrapper without quotepath is flagged, with it or from a safe factory it is not', () => {
  const bare = "function git(a) { return execFileSync('git', a); }\nconst x = git(['diff', '--name-only', 'a...b']);\n";
  assert.equal(scanText(bare, 'f.mjs').length, 1);
  const off = bare.replace("execFileSync('git', a)", "execFileSync('git', ['-c', 'core.quotepath=off', ...a])");
  assert.deepEqual(scanText(off, 'f.mjs'), []);
  assert.deepEqual(scanText("const run = CP.makeRunner(ROOT);\nrun(['diff', '--name-only']);\n", 'f.mjs'), []);
  assert.deepEqual(scanText("const READ = new Set(['log', 'ls-files']);\n", 'f.mjs'), []);
  const imported = "import { git } from './context.mjs';\ngit(['diff', '--name-only', r]);\n";
  assert.deepEqual(scanText(imported, 'f.mjs', () => "export function git(args) { return run(['-c', 'core.quotepath=off', ...args]); }"), []);
  assert.equal(scanText(imported, 'f.mjs', () => 'export function git(args) { return run(args); }').length, 1);
});

test('the shared runners the scan trusts really add core.quotepath=off', () => {
  for (const [name, rel] of IMPORTED) assert.ok(definitionSafe(localDefinition(readRel(rel), name)), `${rel} ${name} lost core.quotepath=off`);
  assert.match(localDefinition(readRel('plugin/scripts/orchestrator/lib/queueGit.js'), 'makeGit') ?? '', /quotepath=off/);
  assert.match(readRel('plugin/scripts/orchestrator/lib/conflictPredict.js'), /function makeRunner[\s\S]{0,400}quotepath=off/);
});

test('the precheck runs the same scan: red on the FIXUSER-5 form of receiveChecks.mjs, green on this tree', async () => {
  const { checkPathLists } = await import('../../scripts/precheck-guards.mjs');
  const rel = 'plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs';
  const head = fs.readFileSync(path.join(REPO, rel), 'utf8');
  assert.deepEqual(checkPathLists([rel], REPO), [], 'HEAD receiveChecks.mjs is green');
  // a7e5f66e8^: the load rerun's runner without core.quotepath=off (the FIXUSER-5 failure).
  const fixed = "spawnSync('git', ['-c', 'core.quotepath=off', '-C', cwd, ...args]";
  assert.ok(head.includes(fixed), 'the FIXUSER-5 runner is still in receiveChecks.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate23-precheck-'));
  try {
    fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), head.replace(fixed, "spawnSync('git', ['-C', cwd, ...args]"));
    // A backslash path is a path only on Windows (on Linux it is one file name with backslashes in it), so the
    // backslash form is checked there and the git form elsewhere.
    const asGiven = process.platform === 'win32' ? rel.replace(/\//g, '\\') : rel;
    const red = checkPathLists([asGiven], tmp);
    assert.ok(red.some((p) => p.startsWith(`gate-23 (path lists): ${rel}:`) && p.includes("g('status', '--porcelain'")), red.join('\n'));
    assert.match(red[red.length - 1], /core\.quotepath=off/, 'the message names the fix');
    // Not plugin/scripts, outside the repo, or missing: skipped, never read.
    fs.mkdirSync(path.join(tmp, 'other'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'other', 'x.mjs'), "spawnSync('git', ['status', '--porcelain']);");
    assert.deepEqual(checkPathLists(['other/x.mjs', '../plugin/scripts/x.mjs', 'plugin/scripts/missing.mjs'], tmp), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('every path list read in plugin/scripts is NUL separated or unquoted (or allowed with a reason)', () => {
  const bad = [];
  const used = new Set();
  for (const file of sourceFiles(SCAN)) {
    for (const f of scanText(readRel(file), file, readRel)) {
      if (ALLOWED.has(f.key)) used.add(f.key);
      else bad.push(`${file}:${f.line} ${f.key.split(' | ')[1]}`);
    }
  }
  assert.deepEqual(
    bad,
    [],
    'a git path list without -z or core.quotepath=off gives C-quoted names (non-ASCII, quotes) that no path rule ' +
      'matches; add -c core.quotepath=off (or -z) to the call or its runner, or add an ALLOWED entry with a reason',
  );
  const stale = [...ALLOWED.keys()].filter((k) => !used.has(k));
  assert.deepEqual(stale, [], 'ALLOWED entries that no longer match a call: remove them');
});

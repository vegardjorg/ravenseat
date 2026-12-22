// Gate GATE-8: a process must not recognise its own run (its own claim, lock, run record) by comparing a stored pid
// with process.ppid. Between the runner and the command there can be an extra process (a shell on Windows, the tree
// guard, npx), so the parent pid is not the runner's pid: the self-check then misses, the process takes its own run
// for another one, and it waits on itself or refuses itself as a duplicate. Hand the own id down instead (an
// environment variable such as lib/waitMode.js RUN_ENV) and compare that.
// Seen in GEMINI-P2-1 (plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs:471 before 468481f8, now near :466:
// `.filter((r) => ... && runnerPid(r.id) !== process.ppid)`); the fix compares the run id from RAVENSEAT_WAIT_RUN.
//
// A static check over the source text (no network, no git, no process, well under a second): in plugin/scripts and
// scripts, no `process.ppid` takes part in an equality comparison (===, !==, ==, !=), also wrapped in Number(...).
// Reading process.ppid for other uses (walking the process table up from it, putting it in a command) is not matched.
// Comment lines are skipped, so prose about the rule never trips it.
// Still out of reach of a text check: process.ppid copied to a name first (`const parent = process.ppid; x === parent`);
// the reviewers check those.
// A minimal reproduction is kept below as a fixture, so the check is shown red on every run.
// Exceptions only in EXCEPTIONS, one reason each, keyed on the line text (not the line number).
//
// Run: node --test tests/guards/ownProcessByParentPid.test.mjs
// GATE8_ROOT points the scan at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive 468481f8^ plugin/scripts scripts` export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE8_ROOT ? path.resolve(process.env.GATE8_ROOT) : REPO;
if (process.env.GATE8_ROOT) console.error(`ownProcessByParentPid: GATE8_ROOT is set, scanning ${ROOT} instead of this tree`);
const SCAN = ['plugin/scripts', 'scripts'];

/** `<repo-relative file> | <the trimmed line>` -> reason. */
const EXCEPTIONS = new Map([
  [
    'plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs | const isOwn = (runId) => (ownRun ? runId === ownRun : runnerPid(runId) === process.ppid);',
    'the fallback only for a run started by an older runner that hands down no RAVENSEAT_WAIT_RUN id; the id is compared first',
  ],
  [
    'plugin/scripts/orchestrator/lib/treeRun.js | return process.ppid === parentPid && alive(parentPid);',
    'an orphan check, not a self-check: on POSIX a changed ppid says the direct parent died; parentPid is the direct parent by construction',
  ],
]);

// process.ppid (optionally as Number(process.ppid)) on either side of an equality operator.
const COMPARE = /(?:\bNumber\(\s*)?\bprocess\.ppid\b\s*\)?\s*[!=]==?(?!>)|[!=]==?\s*(?:\bNumber\(\s*)?\bprocess\.ppid\b/;

/** The lines of a source text that compare process.ppid, trimmed; comment lines are left out. */
function parentPidCompares(text) {
  const out = [];
  if (!text.includes('process.ppid')) return out;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;
    if (COMPARE.test(line)) out.push(line);
  }
  return out;
}

/**
 * The .js/.mjs/.cjs files under a folder, test folders left out. Dot-folders are left out too: scripts/.queue holds
 * gitignored clean-gate copies of the repo, whose old lines are not this tree's code.
 */
function sources(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__tests__' || (e.isDirectory() && e.name.startsWith('.'))) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(?:m|c)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Every process.ppid comparison in a tree, as `<file> | <line>`. */
function hits(root) {
  const out = [];
  for (const base of SCAN) {
    for (const file of sources(path.join(root, base))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      for (const s of parentPidCompares(fs.readFileSync(file, 'utf8'))) out.push(`${rel} | ${s}`);
    }
  }
  return out;
}

// The reproduction: the line before the fix, and the fixed shape from receiveChecks.mjs.
const BUGGY = "      .filter((r) => r.command === 'receive' && (r.args ?? []).map(String).includes(String(id)) && runnerPid(r.id) !== process.ppid)\n";
const FIXED =
  "    const ownRun = String(process.env[W.RUN_ENV] ?? '').trim() || null;\n" +
  "      .filter((r) => r.command === 'receive' && (r.args ?? []).map(String).includes(String(id)) && r.id !== ownRun)\n";

test('the reproduction: the own run matched by process.ppid is caught, the handed-down run id passes', () => {
  assert.equal(parentPidCompares(BUGGY).length, 1);
  assert.deepEqual(parentPidCompares(FIXED), []);
});

test('the reproduction, other shapes: both sides, loose equality and Number(...) are caught', () => {
  assert.equal(parentPidCompares('if (held.pid === process.ppid) return;\n').length, 1);
  assert.equal(parentPidCompares('if (process.ppid == owner.pid) mine = true;\n').length, 1);
  assert.equal(parentPidCompares('const own = Number(process.ppid) === Number(lock.pid);\n').length, 1);
  assert.equal(parentPidCompares('const other = lock.pid != process.ppid;\n').length, 1);
});

test('other reads of process.ppid and prose are not caught', () => {
  assert.deepEqual(parentPidCompares('for (let at = byPid.get(Number(process.ppid)); at; at = byPid.get(at.ppid)) {}\n'), []);
  assert.deepEqual(parentPidCompares("const cmd = 'Get-Process -Id ' + Number(process.ppid) + ' | x';\n"), []);
  assert.deepEqual(parentPidCompares(' * match its runner by process.ppid === runner, which an extra process breaks.\n'), []);
  assert.deepEqual(parentPidCompares('// never: pid === process.ppid\n'), []);
  assert.deepEqual(parentPidCompares('const f = (p) => process.ppid;\n'), []);
});

test('a comparison under a dot-folder (scripts/.queue clean-gate copies) is not scanned', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate8-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts', '.queue', 'clean-gate'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'scripts', '.queue', 'clean-gate', 'copy.mjs'), BUGGY);
    fs.writeFileSync(path.join(tmp, 'scripts', 'live.mjs'), BUGGY);
    assert.deepEqual(hits(tmp), [`scripts/live.mjs | ${BUGGY.trim()}`]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no process recognises its own run by its parent pid (hand down an own run id instead)', () => {
  const found = hits(ROOT).filter((k) => !EXCEPTIONS.has(k));
  assert.deepEqual(
    found,
    [],
    `a self-check by process.ppid (an extra shell or guard process between runner and command breaks it; hand the ` +
      `own run id down in an environment variable and compare that, or list the line in EXCEPTIONS with a reason):\n${found.join('\n')}`,
  );
});

// skip-ok: GATE8_ROOT is set by hand only, for a red-first run on older code, which has other exceptions
test('every exception still matches a line in the tree (a fixed site leaves the list)', { skip: !!process.env.GATE8_ROOT }, () => {
  const seen = new Set(hits(REPO));
  const stale = [...EXCEPTIONS.keys()].filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], `exceptions with no line left (remove them):\n${stale.join('\n')}`);
});

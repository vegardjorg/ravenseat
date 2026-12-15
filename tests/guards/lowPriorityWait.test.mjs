// Gate INSP-35: no test waits on a real process it runs at BELOW_NORMAL priority. "a real guard run > registers while
// it runs, removes the file after, lowers the command and tags it" (processGuard.test.ts) went red in two tasks' gates
// on 13.12 (PERM-10, CLEANUP-1): the guard ran with lowerPriority on, and a BELOW_NORMAL process gets CPU time only
// when the machine is idle, so the run took 0.5 s idle, 25 s under two vitest runs and 257 s (the ceiling) in PERM-10's
// receive gate. FLAKY-GUARD-1 kept the run at normal priority and read the lowered priority from outside, handing the
// normal class back (os.setPriority(pid, PRIORITY_NORMAL)) before it waits on anything else.
//
// The rule, per test case (it/test block) under tests/: a case that lowers a real run (lowerPriority: true passed to a
// child through withMeta, or os.setPriority to BELOW_NORMAL/LOW/IDLE) also gives the normal class back (PRIORITY_NORMAL)
// in the same case. A unit check (no process). Run: node --test tests/guards/lowPriorityWait.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;

/** The titles of the cases in one file's text that lower a real run and never give the normal class back. */
function lowWaits(text) {
  const out = [];
  const parts = String(text).split(/\n[ \t]*(?:it|test)(?:\.\w+)?\(/);
  for (const block of parts.slice(1)) {
    const lowersChild = /lowerPriority\s*:\s*true/.test(block) && /withMeta\(/.test(block);
    const lowersPid = /setPriority\([^)]*PRIORITY_(?:BELOW_NORMAL|LOW)\b/.test(block);
    if ((lowersChild || lowersPid) && !/PRIORITY_NORMAL\b/.test(block)) {
      out.push((block.match(/^\s*(['"`])(.*?)\1/)?.[2] ?? '(untitled case)').slice(0, 120));
    }
  }
  return out;
}

/** Every test-side code file under tests/ (repo-relative, forward slashes), tests/guards left out. */
function testFiles(dir = path.join(REPO, 'tests'), out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(REPO, full).split(path.sep).join('/');
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && rel !== 'tests/guards') testFiles(full, out);
    } else if (CODE.test(e.name)) out.push(rel);
  }
  return out;
}

test('the scan flags the case FLAKY-GUARD-1 fixed, and not the form that replaced it', () => {
  const before =
    "describe('a real guard run', () => {\n  it('registers while it runs, lowers the command', async () => {\n" +
    "    const meta = PG.metaFor({ processGuard: { lowerPriority: true } }, { folder: data, kind: 'gate' });\n" +
    "    const r = await runGuard(['exec', process.execPath, '-e', script], PG.withMeta(hermeticEnv(), meta));\n" +
    '    expect(seen.prio).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL);\n  });\n});\n';
  const after =
    "describe('a real guard run', () => {\n  it('with lowerPriority on, the guard lowers itself', async () => {\n" +
    "    const meta = PG.metaFor({ processGuard: { lowerPriority: true } }, { folder: data, kind: 'gate' });\n" +
    "    const g = spawn(process.execPath, [TR_PATH, 'guard'], { env: PG.withMeta(hermeticEnv(), meta) });\n" +
    '    await until(() => prioOf() === LOW);\n    os.setPriority(pid, os.constants.priority.PRIORITY_NORMAL);\n  });\n' +
    "  it('a unit check of the meta', () => {\n    expect(JSON.parse(PG.metaFor({ processGuard: { lowerPriority: true } }, o)).lower).toBe(true);\n  });\n});\n";
  assert.deepEqual(lowWaits(before), ['registers while it runs, lowers the command']);
  assert.deepEqual(lowWaits(after), []);
});

test('no test case waits on a real run it lowered to BELOW_NORMAL', () => {
  const found = [];
  for (const rel of testFiles()) {
    for (const title of lowWaits(fs.readFileSync(path.join(REPO, rel), 'utf8'))) found.push(`${rel}: ${title}`);
  }
  assert.deepEqual(
    found,
    [],
    'a BELOW_NORMAL run gets CPU time only on an idle machine: keep the run at normal priority, or read the lowered class from outside and give PRIORITY_NORMAL back before waiting (FLAKY-GUARD-1 in processGuard.test.ts)',
  );
});

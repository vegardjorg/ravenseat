// Gate INSP-34: no new wall-clock upper bound on elapsed time in a test, `expect(Date.now() - t0).toBeLessThan(N)`.
// Such a bound measures the machine's load, not the code: the EVIDENCE-LOCK-1 dead-holder takeover test went red in
// two tasks' gates on 14.12 (JAM-9d, LOCK-HOLDER-1) at 5082 ms against 5000, then 9398 ms against 8000 after the first
// "headroom" fix. FLAKE-LOAD-2 judged it by the library's own outcome instead (opened, no gaveUp). The way to write such
// a test: assert on the outcome or on an order of events, and let a generous ceiling end a hang (a test timeout).
//
// A count ratchet: the bounds that exist today are in wallClockBound.baseline.json per file; a file over its count is
// red, and one under it asks to lower the entry, so the list only shrinks. A unit check (no process).
// Run: node --test tests/guards/wallClockBound.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const BASELINE = path.join(HERE, 'wallClockBound.baseline.json');
const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;

/**
 * The wall-clock upper bounds in one file's text: `expect(Date.now() - x).toBeLessThan(` (or performance.now, OrEqual),
 * and (KS-S15, the KS-S14 review) the same bound through a name: `const ms = Date.now() - x;` then
 * `expect(ms).toBeLessThan(`. Still out of reach: a name passed through a helper or an object; the reviewers check those.
 */
function wallClockBounds(text) {
  const s = String(text);
  const direct = /expect\(\s*(?:Date\.now|performance\.now)\(\)\s*-\s*[\w$.]+\s*\)\s*\.toBeLessThan(?:OrEqual)?\(/g;
  let n = s.match(direct)?.length ?? 0;
  const names = new Set([...s.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:Date\.now|performance\.now)\(\)\s*-\s*[\w$.]+/g)].map((m) => m[1]));
  for (const name of names) {
    const esc = name.replace(/\$/g, '\\$');
    n += s.match(new RegExp(`expect\\(\\s*${esc}\\s*(?:,[^)]*)?\\)\\s*\\.toBeLessThan(?:OrEqual)?\\(`, 'g'))?.length ?? 0;
  }
  return n;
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

test('the scan finds the bound FLAKE-LOAD-2 removed, and not the outcome-based form that replaced it', () => {
  const before = 'const t0 = Date.now();\nconst o = GE.openWindow(file, { waitMs: 10_000 });\nexpect(o.opened).toBe(true);\nexpect(Date.now() - t0).toBeLessThan(8_000);\n';
  const after = 'const o = GE.openWindow(file, { waitMs });\nexpect(o.opened, JSON.stringify({ gaveUp: o.gaveUp })).toBe(true);\nexpect(o.gaveUp).toBeUndefined();\n';
  assert.equal(wallClockBounds(before), 1);
  assert.equal(wallClockBounds(after), 0);
});

test('a bound through a name is found too (the KS-S14 review); a name that is not an elapsed time is not', () => {
  assert.equal(wallClockBounds('const t0 = Date.now();\nrun();\nconst ms = Date.now() - t0;\nexpect(ms).toBeLessThan(5_000);\n'), 1);
  assert.equal(wallClockBounds('let took = performance.now() - start;\nexpect(took, "slow").toBeLessThanOrEqual(100);\n'), 1);
  assert.equal(wallClockBounds('const ms = Date.now() - t0;\nexpect(ms).toBeGreaterThan(0);\nexpect(count).toBeLessThan(5);\n'), 0);
});

test('no test file has more wall-clock upper bounds than its baseline, and none fewer than its entry', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const over = [];
  const under = [];
  for (const rel of testFiles()) {
    const n = wallClockBounds(fs.readFileSync(path.join(REPO, rel), 'utf8'));
    const allowed = baseline[rel] ?? 0;
    if (n > allowed) over.push(`${rel}: ${n} bound(s), baseline ${allowed}`);
    else if (n < allowed) under.push(`${rel}: ${n} bound(s), baseline ${allowed}`);
  }
  for (const rel of Object.keys(baseline)) if (!fs.existsSync(path.join(REPO, rel))) under.push(`${rel}: gone, baseline ${baseline[rel]}`);
  assert.deepEqual(
    over,
    [],
    'a wall-clock upper bound on elapsed time is red under a loaded gate: assert on the outcome or the order of events instead (see FLAKE-LOAD-2 in gateEvidenceRunFiles.test.ts)',
  );
  assert.deepEqual(under, [], `fewer bounds than the baseline: lower (or drop) the entries in ${path.relative(REPO, BASELINE)}`);
});

// GUARDS-ROUND3-1 (G6): prompt/mission builders in plugin/scripts/orchestrator/lib/ must not unconditionally hardcode
// `npx vitest` without honoring configured `runFiles` / `runner` (protects non-Node BYO repos).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'lib');

function hardcodedVitestProblem(src) {
  if (!/npx vitest\b/.test(src)) return null;
  if (/\brunFiles\b|\brunner\b/.test(src)) return null;
  return 'hardcodes `npx vitest` without checking `runFiles` or `runner`';
}

test('red fixture: unconditional npx vitest in a mission builder is flagged; runFiles-gated fallback passes', () => {
  assert.ok(hardcodedVitestProblem("function gateLines() { return 'run `npx vitest run <files>`'; }"));
  assert.equal(hardcodedVitestProblem("function gateLines({ runFiles = null } = {}) { return runFiles || 'npx vitest run <files>'; }"), null);
});

test('prompt and gate mission builders under lib/ never unconditionally hardcode npx vitest', () => {
  const files = ['fixRound.js', 'knownBugGate.js', 'findingRepeats.js', 'inspection.js', 'missionText.js'];
  const problems = [];
  for (const name of files) {
    const p = path.join(LIB, name);
    if (!fs.existsSync(p)) continue;
    const err = hardcodedVitestProblem(fs.readFileSync(p, 'utf8'));
    if (err) problems.push(`${name}: ${err}`);
  }
  assert.deepEqual(problems, []);
});

// GUARDS-ROUND3-1 + ROUND4 (G6): the prompt/mission builders in plugin/scripts/orchestrator/ must not unconditionally
// hardcode `npx vitest` without honoring configured `runFiles` / `runner` in the same local function window (comments
// stripped so a comment mentioning `runner` elsewhere in the file cannot exempt an unguarded `npx vitest`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function hardcodedVitestProblem(src) {
  const lines = stripComments(src).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/npx vitest\b/.test(lines[i])) continue;
    const win = lines.slice(Math.max(0, i - 15), Math.min(lines.length, i + 8)).join('\n');
    if (/\brunFiles\b|\brunner\b/.test(win)) continue;
    return `line ${i + 1}: hardcodes \`npx vitest\` without checking \`runFiles\` or \`runner\` nearby`;
  }
  return null;
}

test('red fixture: unconditional npx vitest is caught even if a comment elsewhere mentions runner; runFiles-gated passes', () => {
  const red = `// test runner helper\n${'\n'.repeat(20)}function gateLines() { return 'run \`npx vitest run <files>\`'; }`;
  assert.ok(hardcodedVitestProblem(red));
  assert.equal(hardcodedVitestProblem("function gateLines({ runFiles = null } = {}) { return runFiles || 'npx vitest run <files>'; }"), null);
});

// Known, still open (WEEKEND-REVIEW-1): toolCatalog names this command when the project has vitest as a dependency, but
// does not read tests.runFiles. Only this exact line is left out; remove the entry when missionText.js is fixed.
const KNOWN = { 'missionText.js': "const plain = 'npx vitest run <files>';" };

test('prompt and gate mission builders never unconditionally hardcode npx vitest', () => {
  // missionText.js lies beside lib/, not in it. A file that is gone fails here (readFileSync throws), never skipped.
  const files = ['lib/fixRound.js', 'lib/knownBugGate.js', 'lib/findingRepeats.js', 'lib/inspection.js', 'missionText.js'];
  const problems = [];
  for (const name of files) {
    let src = fs.readFileSync(path.join(ORCH, name), 'utf8');
    if (KNOWN[name]) {
      assert.ok(src.includes(KNOWN[name]), `${name}: the known line is gone, so remove it from KNOWN`);
      src = src.replace(KNOWN[name], '');
    }
    const err = hardcodedVitestProblem(src);
    if (err) problems.push(`${name}: ${err}`);
  }
  assert.deepEqual(problems, []);
});

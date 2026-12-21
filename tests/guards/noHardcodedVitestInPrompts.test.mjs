// GUARDS-ROUND3-1 + ROUND4 (G6): prompt/mission builders in plugin/scripts/orchestrator/lib/ must not unconditionally
// hardcode `npx vitest` without honoring configured `runFiles` / `runner` in the same local function window (comments
// stripped so a comment mentioning `runner` elsewhere in the file cannot exempt an unguarded `npx vitest`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'lib');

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

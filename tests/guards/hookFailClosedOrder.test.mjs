// GUARDS-ROUND3-1 (G4): security decisions in hook-*.mjs (privatePaths, blocking secretReads, pushGuard, writeGuard)
// must stay fail-closed (executed BEFORE unconditional `deciding = false`, and never swallowing exceptions in block mode).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');

function readGuardOrderProblem(src) {
  const uncondOff = /^[ \t]*deciding\s*=\s*false\s*;/m.exec(src);
  const secCall = /\bcheckSecretRead\s*\(/.exec(src);
  if (uncondOff && secCall && uncondOff.index < secCall.index) {
    return 'unconditional `deciding = false;` runs before `checkSecretRead(...)` (block mode would fail open)';
  }
  const fnMatch = /function\s+checkSecretRead\b[\s\S]*?\n\}/.exec(src);
  if (fnMatch) {
    const body = fnMatch[0];
    // Reject a top-level try { ... } catch { return false } wrapping the entire function (which swallows block-mode errors).
    if (/^function\s+checkSecretRead[^{]*\{\s*try\s*\{/.test(body)) {
      return 'checkSecretRead wraps the entire body (including block mode) in try/catch fail-open';
    }
  }
  return null;
}

test('red fixture: unconditional deciding = false before checkSecretRead and whole-body fail-open catch are caught', () => {
  const brokenOrder = `
    const closed = readDenied(abs);
    deciding = false;
    if (checkSecretRead(input, abs, cfg)) return;
  `;
  assert.match(String(readGuardOrderProblem(brokenOrder)), /before `checkSecretRead/);

  const brokenCatch = `function checkSecretRead(input, abs, cfg) {
  try {
    if (mode === 'block') return true;
  } catch {
    return false;
  }
}`;
  assert.match(String(readGuardOrderProblem(brokenCatch)), /try\/catch fail-open/);
});

test('hook-read-guard.mjs keeps deciding = true across blocking secretReads and does not fail-open in block mode', () => {
  const src = fs.readFileSync(path.join(ORCH, 'hook-read-guard.mjs'), 'utf8');
  assert.equal(readGuardOrderProblem(src), null);
});

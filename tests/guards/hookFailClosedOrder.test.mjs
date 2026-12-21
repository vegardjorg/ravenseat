// GUARDS-ROUND3-1 + ROUND4 (G4): the secret read decision in hook-read-guard.mjs must stay fail-closed. Two checks on
// that file's text: the first checkSecretRead(...) call comes before an unconditional `deciding = false;`, and the
// function does not wrap block mode in a try/catch that returns false (also after an early `mode === 'off'` return).
// It does not check privatePaths, the push guard, the write guard or any other hook.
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
  const fnStart = /function\s+checkSecretRead\b/.exec(src);
  if (fnStart) {
    const braceStart = src.indexOf('{', fnStart.index);
    if (braceStart >= 0) {
      // Walk checkSecretRead's body tracking nested braces so inner try/catch (e.g. recordHook({ ... })) does not mask
      // an outer try/catch that swallows block-mode errors and fails open.
      let depth = 0;
      let fnEnd = braceStart;
      for (let i = braceStart; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
          depth--;
          if (depth === 0) {
            fnEnd = i;
            break;
          }
        }
      }
      const body = src.slice(braceStart + 1, fnEnd);
      // Extract top-level statements inside checkSecretRead (depth === 0).
      const topTryBlocks = [];
      let d = 0;
      for (let i = 0; i < body.length; i++) {
        if (d === 0 && /^try\b/.test(body.slice(i))) {
          const open = body.indexOf('{', i);
          if (open >= 0) {
            let td = 0;
            let close = open;
            for (let j = open; j < body.length; j++) {
              if (body[j] === '{') td++;
              else if (body[j] === '}') {
                td--;
                if (td === 0) {
                  close = j;
                  break;
                }
              }
            }
            const rest = body.slice(close + 1);
            const catchMatch = /^\s*catch\b[^{]*\{/.exec(rest);
            let catchText = '';
            if (catchMatch) {
              const cOpen = close + 1 + catchMatch[0].length - 1;
              let cd = 0;
              let cClose = cOpen;
              for (let j = cOpen; j < body.length; j++) {
                if (body[j] === '{') cd++;
                else if (body[j] === '}') {
                  cd--;
                  if (cd === 0) {
                    cClose = j;
                    break;
                  }
                }
              }
              catchText = body.slice(cOpen + 1, cClose);
              i = cClose;
            } else {
              i = close;
            }
            topTryBlocks.push({ tryText: body.slice(open + 1, close), catchText, start: open });
            continue;
          }
        }
        if (body[i] === '{') d++;
        else if (body[i] === '}') d--;
      }
      const unguardedBlockReturn = /if\s*\(\s*mode\s*===\s*['"]block['"]\s*\)\s*return\b/.exec(body);
      for (const blk of topTryBlocks) {
        const wrapsBlock =
          /mode\s*===\s*['"]block['"]/.test(blk.tryText) ||
          (!unguardedBlockReturn || blk.start < unguardedBlockReturn.index);
        if (wrapsBlock && /\breturn\s+false\b/.test(blk.catchText)) {
          return 'checkSecretRead wraps block mode inside try/catch fail-open';
        }
      }
    }
  }
  return null;
}

test('red fixture: unconditional deciding = false before checkSecretRead and fail-open catch after mode===off are caught', () => {
  const brokenOrder = `
    const closed = readDenied(abs);
    deciding = false;
    if (checkSecretRead(input, abs, cfg)) return;
  `;
  assert.match(String(readGuardOrderProblem(brokenOrder)), /before `checkSecretRead/);

  const brokenCatchAfterOff = `function checkSecretRead(input, abs, cfg) {
  if (mode === 'off') return false;
  try {
    if (mode === 'block') return true;
  } catch {
    return false;
  }
}`;
  assert.match(String(readGuardOrderProblem(brokenCatchAfterOff)), /try\/catch fail-open/);
});

test('hook-read-guard.mjs keeps deciding = true across blocking secretReads and does not fail-open in block mode', () => {
  const src = fs.readFileSync(path.join(ORCH, 'hook-read-guard.mjs'), 'utf8');
  assert.equal(readGuardOrderProblem(src), null);
});

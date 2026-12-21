// GUARDS-ROUND4-1 (G10): catch phantom-field typos on tasks and review items:
//   - Tasks store owner holds in `o.hold` (read via `L.holdOf(o)`), NEVER `o.held` (caught HIGH #6 in lib/queueTriage.js).
//   - Review items store finding text in `item.text` (lib/reviewItems.js itemsFromReport), NEVER `item.summary` alone
//     (caught HIGH #4 in lib/fixRound.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function taskFieldProblems(src, rel) {
  const clean = stripComments(src);
  const bad = [];
  // Task hold field is `o.hold` (or `holdOf(o)`), never `o.held` / `task.held` (skip lib/store/ lock options).
  if (!rel.startsWith('lib/store/')) {
    for (const m of clean.matchAll(/\b(?:o|task|t)\??\.held\b/g)) {
      bad.push(`${rel}: "${m[0]}" — tasks use .hold / holdOf(o), not .held`);
    }
  }
  // In review-item consumers, finding body is `item.text`, never `item.summary` without `item.text`.
  if (/(?:reviewItems|fixRound|reviewItem)\.(?:js|mjs)$/.test(rel)) {
    for (const m of clean.matchAll(/\bitem\??\.summary\b/g)) {
      const idx = m.index ?? 0;
      const slice = clean.slice(Math.max(0, idx - 30), idx + 30);
      if (!/\bitem\??\.text\b/.test(slice)) {
        bad.push(`${rel}: "${m[0]}" — review_items store finding text in item.text, not item.summary`);
      }
    }
  }
  return bad;
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else if (/\.(?:js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('red fixture: o.held and review-item item.summary without item.text are caught', () => {
  assert.equal(taskFieldProblems('if (o.held) return false;', 'lib/queueTriage.js').length, 1);
  assert.equal(taskFieldProblems('const s = String(item?.summary ?? "");', 'lib/fixRound.js').length, 1);
  assert.equal(taskFieldProblems('const s = String(item?.text ?? item?.summary ?? "");', 'lib/fixRound.js').length, 0);
});

test('orchestrator lib/ and cli/ do not read phantom fields o.held or review-item item.summary', () => {
  const files = [...listFiles(path.join(ORCH, 'lib')), ...listFiles(path.join(ORCH, 'cli'))];
  const problems = [];
  for (const file of files) {
    const rel = path.relative(ORCH, file).replace(/\\/g, '/');
    problems.push(...taskFieldProblems(fs.readFileSync(file, 'utf8'), rel));
  }
  assert.deepEqual(problems, []);
});

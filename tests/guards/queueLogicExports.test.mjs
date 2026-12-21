// GUARDS-ROUND4-1 (G8): every `L.<name>` property read in cli/**/*.mjs and queue-board/**/*.mjs (where `L` is the
// lib/queueLogic.js facade) must actually be exported by lib/queueLogic.js. Prevents runtime TypeError crashes when a
// new helper is added to lib/logic/*.js and called via `L.<name>` without being re-exported in lib/queueLogic.js
// (caught HIGH #1: `L.missionOverrides` in cli/merge/receive.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');
const L = require(path.join(ORCH, 'lib', 'queueLogic.js'));
const EXPORTS = new Set(Object.keys(L));

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function listMjs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listMjs(p));
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

function usesQueueLogicL(src) {
  return (
    /import\s*\{[^}]*\bL\b[^}]*\}\s*from\s*['"][^'"]*context\.mjs['"]/.test(src) ||
    /\bconst\s+L\s*=\s*require\([^)]*queueLogic\.js['"]\)/.test(src)
  );
}

function missingExportsIn(src, known = EXPORTS) {
  const clean = stripComments(src);
  const bad = [];
  for (const m of clean.matchAll(/(?<![.\w$])L\.([A-Za-z_$][\w$]*)/g)) {
    const name = m[1];
    if (!known.has(name) && !bad.includes(name)) bad.push(name);
  }
  return bad;
}

test('red fixture: calling L.notExported() is caught immediately', () => {
  assert.deepEqual(missingExportsIn('const x = L.notExported(o);', new Set(['setStatus'])), ['notExported']);
  assert.deepEqual(missingExportsIn('const x = L.setStatus(o);', new Set(['setStatus'])), []);
});

test('every L.<prop> used in cli/ and queue-board/ is exported by lib/queueLogic.js', () => {
  const files = [...listMjs(path.join(ORCH, 'cli')), ...listMjs(path.join(ORCH, 'queue-board'))];
  const problems = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (!usesQueueLogicL(src)) continue;
    for (const name of missingExportsIn(src)) {
      problems.push(`${path.relative(ROOT, file).replace(/\\/g, '/')}: L.${name} is not exported by lib/queueLogic.js`);
    }
  }
  assert.deepEqual(problems, []);
});

// GUARDS-ROUND3-1 + ROUND4 (G5): every timeLogArchive.readText(...) call in cli/checks.mjs and queue-board/ must pass
// a `{ from }` time window in its 2nd argument (or carry an explicit `// full-history-needed` comment). Strips comments
// before checking arguments so `// rows from log` never silently exempts an unwindowed call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');

const stripLineComment = (s) => s.replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '');

function unwindowedReadTextCalls(src) {
  const bad = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const codeLine = stripLineComment(line);
    const m = /\b(?:TA|timeLogArchive(?:\.js)?['"]?\))\.readText\s*\(/.exec(codeLine);
    if (!m) continue;
    const prev = lines[i - 1] ?? '';
    if (/full-history-needed/i.test(line) || /full-history-needed/i.test(prev)) continue;
    // Inspect the call's argument list (comments stripped) on this line or the next two lines.
    const callTail = lines.slice(i, i + 3).map(stripLineComment).join(' ').slice(m.index + m[0].length);
    // Require a comma (2nd arg) mentioning `from` before the closing paren.
    const argsPart = callTail.split(';')[0];
    if (/,\s*[^;]*\bfrom\b/.test(argsPart)) continue;
    bad.push({ line: i + 1, text: line.trim() });
  }
  return bad;
}

function listJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listJsFiles(p));
    else if (/\.(?:js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('red fixture: TA.readText(file) with a `from` comment is still caught; windowed or annotated calls pass', () => {
  assert.equal(unwindowedReadTextCalls("const raw = TA.readText(file); // rows from time log").length, 1);
  assert.equal(unwindowedReadTextCalls("const raw = require('./lib/timeLogArchive.js').readText(KK.timeLog(), { from: sinceMs, margin: 0 });").length, 0);
  assert.equal(unwindowedReadTextCalls("// full-history-needed: guard proof history\nconst raw = TA.readText(file);").length, 0);
});

test('cli/checks.mjs and queue-board/ never call timeLogArchive.readText without a { from } window (or explicit full-history-needed)', () => {
  const targets = [path.join(ORCH, 'cli', 'checks.mjs'), ...listJsFiles(path.join(ORCH, 'queue-board'))];
  const problems = [];
  for (const file of targets) {
    const hits = unwindowedReadTextCalls(fs.readFileSync(file, 'utf8'));
    for (const h of hits) {
      problems.push(`${path.relative(ROOT, file).replace(/\\/g, '/')}:${h.line}  ${h.text}`);
    }
  }
  assert.deepEqual(problems, []);
});

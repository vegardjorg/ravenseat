// GUARDS-ROUND3-1 (G5): every timeLogArchive.readText(...) call in cli/checks.mjs and queue-board/ must pass a `{ from }`
// time window (or carry an explicit `// full-history-needed` comment) so dashboards never silently scan megabytes of old logs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');

function unwindowedReadTextCalls(src) {
  const bad = [];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/\b(?:TA|timeLogArchive(?:\.js)?['"]?\))\.readText\s*\(/.test(line)) continue;
    const prev = lines[i - 1] ?? '';
    if (/full-history-needed/i.test(line) || /full-history-needed/i.test(prev)) continue;
    // Allow either `{ from` or dynamic `from != null ? { from }` on this line or the next two lines.
    const snippet = lines.slice(i, i + 3).join(' ');
    if (/\bfrom\b/.test(snippet)) continue;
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

test('red fixture: TA.readText(KK.timeLog()) without { from } is flagged; windowed or annotated calls pass', () => {
  assert.equal(unwindowedReadTextCalls("const raw = require('./lib/timeLogArchive.js').readText(KK.timeLog());").length, 1);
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

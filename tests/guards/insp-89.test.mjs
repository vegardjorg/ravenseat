// Gate INSP-89: the node safety precheck went red 35 times in 29 tasks (2026-12-18 to 2026-12-22), each fixed alone.
//
// What 24 saved red runs say: 35 of 44 findings are date-parse-nan, 8 json-bom and 1 spawn-windows-hide.
// What the tests below keep fixed:
// 1. A false positive: `list.map((r) => Date.parse(r.at)).filter(Number.isFinite)` drops every NaN, but the rule only
//    knew a call, `isFinite(` (board/views.js carries a node-safety-ok for this shape).
// 2. The hint did not say where the check has to stand, and the mission named none of the rules, so a track first met
//    them in the red precheck. Brief P goes into every mission, so it names the three.
//
// The rule must stay red on a Date.parse whose value is used before that filter. Text only, no process.
//
// Run: node --test tests/guards/insp-89.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import NS from '../../plugin/scripts/orchestrator/lib/nodeSafetyLint.js';

const rules = (text) => NS.lintText(text, 'all').map((x) => x.rule);

test('a list of dates filtered with Number.isFinite is checked: no finding', () => {
  for (const text of [
    "const done = (cols?.built ?? []).map((k) => Date.parse(k.done ?? '')).filter(Number.isFinite);\n",
    'const at = rows\n  .map((r) => Date.parse(r.at))\n  .filter(Number.isFinite);\n',
    'const seen = [Date.parse(s.last), Date.parse(s.ended?.at)].filter(Number.isFinite);\n',
    'const seen = [now, ...rows.map((r) => Date.parse(r.at))].filter(isFinite);\n',
  ])
    assert.deepEqual(rules(text), [], text);
});

test('a date used before the filter, or in a list with another filter, is still red', () => {
  for (const text of [
    'const at = rows.map((r) => Date.parse(r.at));\n',
    'const at = rows.map((r) => Date.parse(r.at)).filter(Boolean);\n',
    'const at = rows.map((r) => use(Date.parse(r.at))).filter(Number.isFinite);\n',
    'const at = rows.map((r) => ({ ms: Date.parse(r.at) })).filter(Number.isFinite);\n',
    'const at = rows.map((r) => { use(Date.parse(r.at)); return 1; }).filter(Number.isFinite);\n',
    'const at = x[Date.parse(r.at)].filter(Number.isFinite);\n', // a lookup, not a list of dates
    'const at = Math.max(Date.parse(a), 0); const b = [1].filter(Number.isFinite);\n',
    'rows.sort((a, b) => Date.parse(a) - Date.parse(b)).filter(Number.isFinite);\n',
  ])
    assert.ok(rules(text).includes('date-parse-nan'), text);
});

test('the date hint names the shapes the rule reads as checked', () => {
  assert.match(NS.HINTS['date-parse-nan'], /same line or the next statement.*\.filter\(Number\.isFinite\)/);
});

// The briefs are local to our own checkout (git-ignored): nothing to check where they are missing.
const BRIEF_P = new URL('../../docs/queue/briefs/P-project.md', import.meta.url);
test('brief P, which every mission carries, names the three rules a track meets', { skip: !fs.existsSync(BRIEF_P) }, () => { // skip-ok: the briefs are local to our own checkout (git-ignored)
  const brief = fs.readFileSync(BRIEF_P, 'utf8');
  assert.match(brief, /^always: true$/m);
  const line = brief.split(/\r?\n/).find((l) => l.includes('Date.parse')) ?? '';
  for (const word of ['Number.isFinite', 'parseJson', 'windowsHide: true']) assert.ok(line.includes(word), `brief P has no line that names ${word}`);
});

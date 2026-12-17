// Gate GATE-25 (a recorded input that is gone read as a clean result): when a fix round recorded the last review's
// findings file and that file can no longer be read, the delta review must say the findings are UNAVAILABLE (unknown)
// and list the open review items, never the clean "no findings" line: a reviewer told "the last review left no
// findings" checks nothing from it, so a HIGH finding the fix round did not fix passes the delta review unseen.
// Seen in PREV-FINDINGS-1: plugin/scripts/orchestrator/cli/merge/receive.mjs (before a6953980 the `else` branch of
// `if (delta.findings && fs.existsSync(delta.findings))` wrote DR.NO_FINDINGS_LINE for a recorded but missing file);
// fixed in a6953980: lib/deltaReview.js previousFindingsText (:127), packageSection (:169), reviewerLine (:198).
//
// How: (1) the pure contract of lib/deltaReview.js: for recorded + not readable, the previous-findings.md text, the
// package section and the reviewer line each carry the unavailable marker and none says "no findings"; the two clean
// cases (nothing recorded, file readable) keep their meaning. (2) receive.mjs, where previous-findings.md is written:
// that write goes through previousFindingsText with `recorded` and `readable` kept apart (recorded never reads the
// disk), and no write of previous-findings.md uses NO_FINDINGS_LINE directly.
// Pure: requires one CommonJS lib and reads source text; no process, no git, well under a second. No exceptions list:
// the gate looks at one write site, so there is nothing to allow.
//
// Run: node --test tests/guards/gate-25.test.mjs
// GATE25_ROOT points the gate at another copy of the files (only for a red-first run on the code before a fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE25_ROOT ? path.resolve(process.env.GATE25_ROOT) : REPO;
if (process.env.GATE25_ROOT) console.error(`gate-25: GATE25_ROOT is set, testing ${ROOT} instead of this tree`);
const require = createRequire(import.meta.url);
const DR_PATH = path.join(ROOT, 'plugin/scripts/orchestrator/lib/deltaReview.js');
const RECEIVE = 'plugin/scripts/orchestrator/cli/merge/receive.mjs';
const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** A clean "no findings" claim, as the delta review words it. */
const CLEAN = /no findings/i;
/** The unknown marker: the findings could not be read. */
const UNKNOWN = /unavailable/i;

const ITEMS = [{ key: 'R1', severity: 'HIGH', file: 'src/a.js', line: 3, text: 'fake-finding: the check is missing' }];
const DELTA_GONE = { from: 'a'.repeat(40), to: 'b'.repeat(40), round: 1, findings: null, findingsUnavailable: true };

test('contract: a recorded findings file that is gone is unavailable, never "no findings"', () => {
  const DR = require(DR_PATH);
  assert.equal(
    typeof DR.previousFindingsText,
    'function',
    'deltaReview.js has no previousFindingsText: the recorded/readable split that keeps "gone" apart from "none" is missing',
  );
  const gone = DR.previousFindingsText({ recorded: true, readable: false, items: ITEMS });
  assert.equal(gone.state, 'unavailable');
  assert.match(gone.text, UNKNOWN, 'previous-findings.md must say the findings are unavailable');
  assert.doesNotMatch(gone.text, CLEAN, 'previous-findings.md must not claim the last review left no findings');
  assert.match(gone.text, /R1/, 'the open review items stand in for the missing file');
  const goneNoItems = DR.previousFindingsText({ recorded: true, readable: false, items: [] });
  assert.equal(goneNoItems.state, 'unavailable', 'no open items does not make a missing file clean');
  assert.doesNotMatch(goneNoItems.text, CLEAN);

  const section = DR.packageSection(DELTA_GONE, { previousFindings: false, findingsUnavailable: true }).join('\n');
  assert.match(section, UNKNOWN, '00-package.md must say the findings are unavailable');
  assert.doesNotMatch(section, CLEAN, '00-package.md must not say the last review left no findings');
  const line = DR.reviewerLine(DELTA_GONE);
  assert.match(line, UNKNOWN, 'the reviewer prompt must say the findings are unavailable');
  assert.doesNotMatch(line, CLEAN, 'the reviewer prompt must not say the last review left no findings');
});

test('contract: the clean cases keep their meaning (nothing recorded is "no findings", a readable file is copied)', () => {
  const DR = require(DR_PATH);
  const none = DR.previousFindingsText({ recorded: false, readable: false, items: ITEMS });
  assert.equal(none.state, 'none');
  assert.match(none.text, CLEAN);
  assert.deepEqual(DR.previousFindingsText({ recorded: true, readable: true, items: [] }), { state: 'copied', text: null });
  const clean = { ...DELTA_GONE, findingsUnavailable: false };
  assert.match(DR.reviewerLine(clean), CLEAN);
  assert.doesNotMatch(DR.reviewerLine(clean), UNKNOWN);
});

/** The source text from `previousFindingsText(` to its closing bracket, or null. */
function callArgs(text, name) {
  const at = text.indexOf(`${name}(`);
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + name.length; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(at + name.length, i + 1);
  }
  return null;
}

/** receive's writes of previous-findings.md that put the clean line in directly: [line numbers]. */
export function cleanWrites(text) {
  const out = [];
  text.split('\n').forEach((l, i) => {
    if (/previous-findings\.md/.test(l) && /writeFileSync/.test(l) && /NO_FINDINGS_LINE/.test(l)) out.push(i + 1);
  });
  return out;
}

// The pre-PREV-FINDINGS-1 receive (receive.mjs before a6953980, cut down): the original finding, kept as a fixture.
const PRE_FIX = `
    if (!delta.stale) {
      if (delta.findings && fs.existsSync(delta.findings)) {
        fs.copyFileSync(delta.findings, path.join(folder, 'previous-findings.md'));
        files.previousFindings = true;
      } else {
        fs.writeFileSync(path.join(folder, 'previous-findings.md'), \`\${DR.NO_FINDINGS_LINE}\\n\`);
        delta.findings = null;
      }
    }
`;

test('red fixture: the pre-PREV-FINDINGS-1 write of the clean line for a missing file is flagged', () => {
  assert.deepEqual(cleanWrites(PRE_FIX), [7]);
  assert.equal(callArgs(PRE_FIX, 'previousFindingsText'), null);
});

test('receive writes previous-findings.md through previousFindingsText, with recorded and readable kept apart', () => {
  const src = readRel(RECEIVE);
  assert.deepEqual(
    cleanWrites(src),
    [],
    'receive.mjs writes the clean "no findings" line into previous-findings.md directly: a recorded file that is gone ' +
      'then reads as clean; write DR.previousFindingsText(...).text instead',
  );
  const args = callArgs(src, 'previousFindingsText');
  assert.ok(args, 'receive.mjs no longer calls previousFindingsText: a missing recorded findings file may read as clean');
  const recorded = /recorded\s*:\s*([^,\n]+)/.exec(args);
  const readable = /readable\s*:\s*([^\n]+)/.exec(args);
  assert.ok(recorded && readable, 'previousFindingsText must get both recorded and readable');
  assert.doesNotMatch(recorded[1], /existsSync|readFileSync|statSync/, 'recorded must not read the disk: a gone file would count as never recorded');
  assert.match(readable[1], /existsSync|readFileSync|statSync|readable/, 'readable must come from the disk');
});

// Gate GATE-31: a scan's own pinned cases run in the quick gate, so a merge that keeps a broad pass rule next to the
// narrow one cannot land. On 18.12 two fixes to the WINHIDE-3 detached-start scan merged together: cicd-RV83 had added
// a statement-wide pass (`hiddenStart(` anywhere in the statement before the option), the WINHIDE-3 review had added
// the narrow rule and its case `{ env: hiddenStart(o).env, detached: true }` must be flagged. The merge kept both, the
// broad pass let the narrow case through, and the scan's own test went red only in the full suite
// (tests/orchestrator/lib/__tests__/hideWindows.test.ts:237, fixed by WINHIDE-RED-1). A scan that passes a bypass
// pinned as a bypass is a hole in a security check, and the full suite runs only at merge and before push.
//
// How: for each scan in SCANS, take the scan function (and its helpers) out of the test file that pins it, take every
// pinned case line `expect(<fn>(...)).toHaveLength(n)` / `.toEqual([])`, and run each case on the extracted function.
// The reproduction is kept here: the original broad rule (5771fc8e3^, the line WINHIDE-RED-1 removed) is put back into
// the extracted scan, and the cases must then go red on the narrow case.
// Pure: reads one source file and evaluates two functions; no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-31.test.mjs   (GATE_31_SOURCE=<file> reads another copy of the scan's test file)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Scans whose pinned cases run here. A new scan with pass rules and pinned cases is one more entry. */
const SCANS = [
  {
    file: 'tests/orchestrator/lib/__tests__/hideWindows.test.ts',
    fn: 'detachedBypasses',
    helpers: ['stripComments'],
    minCases: 10,
  },
];

/** The broad pass rule WINHIDE-RED-1 removed (as it stood in 5771fc8e3^), and the line it sat after. */
const BROAD_RULE = "    if (before.slice(before.lastIndexOf(';') + 1).includes('hiddenStart(')) continue;";
const BROAD_AFTER = /^\s*const before = .*;$/m;
const NARROW_CASE = '{ env: hiddenStart(o).env, detached: true }';

/** A top-level `function <name>(` through its closing `}` at column 0. */
function extractFunction(src, name) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^\}\s*$/.test(l));
  if (end < 0) return null;
  return lines.slice(start, end + 1).join('\n');
}

/** The TypeScript annotations these scans use (`x: string`, `: string[]` returns), removed. Not Node's own stripper:
 * it is experimental (a warning in every quick gate) and missing on Node 20. A form this misses fails closed below. */
function stripTypes(code) {
  return code.replace(/\)\s*:\s*[\w<>[\], ]+\s*\{/g, ') {').replace(/(\w)\s*:\s*(string|number|boolean)(\[\])?(?=\s*[,)=])/g, '$1');
}

/** Every pinned case line: the call text and the expected number of findings. */
function pinnedCases(src, fn) {
  const out = [];
  const re = new RegExp(`expect\\((${fn}\\(.*\\))\\)\\.(?:toHaveLength\\((\\d+)\\)|toEqual\\(\\[\\]\\))`);
  for (const line of src.split('\n')) {
    const m = re.exec(line);
    if (m) out.push({ call: m[1], want: m[2] === undefined ? 0 : Number(m[2]) });
  }
  return out;
}

/** The scan built from the source (with `mutate` applied to the scan function), as a callable. */
function buildScan(src, scan, mutate = (s) => s) {
  const parts = [];
  for (const h of scan.helpers) {
    const code = extractFunction(src, h);
    assert.ok(code, `${scan.file}: helper function ${h} not found (the gate reads top-level functions)`);
    parts.push(code);
  }
  const main = extractFunction(src, scan.fn);
  assert.ok(main, `${scan.file}: scan function ${scan.fn} not found`);
  parts.push(mutate(main));
  return new Function(`${stripTypes(parts.join('\n'))}\nreturn ${scan.fn};`)();
}

/** The pinned cases that fail on the scan: one line each. */
function failingCases(scanFn, scan, cases) {
  const bad = [];
  for (const c of cases) {
    const got = new Function(scan.fn, `return ${c.call};`)(scanFn);
    if (!Array.isArray(got) || got.length !== c.want) bad.push(`${c.call} gave ${JSON.stringify(got)}, pinned ${c.want}`);
  }
  return bad;
}

const sourceOf = (scan) => fs.readFileSync(process.env.GATE_31_SOURCE || path.join(REPO, scan.file), 'utf8');

test('every pinned case of each scan holds on the scan as it stands (a kept broad rule fails here)', () => {
  for (const scan of SCANS) {
    const src = sourceOf(scan);
    const cases = pinnedCases(src, scan.fn);
    assert.ok(cases.length >= scan.minCases, `${scan.file}: ${cases.length} pinned cases read, at least ${scan.minCases} expected (the case form changed?)`);
    assert.ok(cases.some((c) => c.want > 0) && cases.some((c) => c.want === 0), `${scan.file}: needs both flagged and passed cases`);
    assert.deepEqual(failingCases(buildScan(src, scan), scan, cases), [], `${scan.file}: ${scan.fn} breaks its own pinned cases`);
  }
});

test('reproduction: the original broad pass rule put back next to the narrow one turns the narrow case red', () => {
  const scan = SCANS[0];
  const src = sourceOf(scan);
  const cases = pinnedCases(src, scan.fn);
  assert.ok(cases.some((c) => c.call.includes(NARROW_CASE) && c.want === 1), 'the narrow case is still pinned as a bypass');
  const withBroad = (code) => {
    assert.match(code, BROAD_AFTER, 'the anchor line for the reproduction is in the scan');
    return code.replace(BROAD_AFTER, (l) => `${l}\n${BROAD_RULE}`);
  };
  const bad = failingCases(buildScan(src, scan, withBroad), scan, cases);
  assert.ok(bad.some((b) => b.includes(NARROW_CASE)), `the broad rule must break the narrow case, got: ${JSON.stringify(bad)}`);
});

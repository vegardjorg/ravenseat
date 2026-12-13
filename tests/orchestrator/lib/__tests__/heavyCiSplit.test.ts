// HEAVY-CI-1 (owner 13.12): the heavy E2E files (scripts/slow-e2e.json, median HEAVY_E2E_SEC or more) run in CI, not in
// the local full suite (RAVENSEAT_FULL_E2E=1 includes them), with one informative GATE PARTIAL line.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HEAVY_E2E_SEC, slowSkips } from '../../../../scripts/test-changed.mjs';
import { FULL_E2E_ENV, heavyE2eExcludes, heavyE2eLine, namedPaths } from '../../../../scripts/test-sequencer.mjs';
import { PROPOSE_THRESHOLD_SEC } from '../../../../scripts/test-runs.mjs';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SLOW = JSON.stringify({
  thresholdSec: 45,
  files: [
    { file: 'tests/orchestrator/__tests__/bigFlow.test.ts', medianSec: 120 },
    { file: 'tests/orchestrator/lib/__tests__/edge.test.ts', medianSec: 45 },
    { file: 'tests/orchestrator/__tests__/mid.test.ts', medianSec: 30 },
  ],
});

describe('HEAVY-CI-1 A1: a local run leaves the heavy files out, with one line', () => {
  it('lists the slow files at or over the threshold, never the ones under it', () => {
    expect(heavyE2eExcludes({ env: {}, argv: [], root: ROOT, slowText: SLOW })).toEqual([
      'tests/orchestrator/__tests__/bigFlow.test.ts',
      'tests/orchestrator/lib/__tests__/edge.test.ts',
    ]);
    // test-phases's phase child: `--phase main` is no file filter.
    expect(heavyE2eExcludes({ env: {}, argv: ['--phase', 'main'], root: ROOT, slowText: SLOW })).toHaveLength(2);
  });
  it('names the count and the switch in one line', () => {
    expect(heavyE2eLine(61)).toBe('GATE PARTIAL: 61 heavy E2E files run in CI; RAVENSEAT_FULL_E2E=1 includes them locally');
  });
  it('vitest.config.mjs excludes them from both e2e projects and keeps the switch through the env clean-up', () => {
    const cfg = read('vitest.config.mjs');
    expect(cfg).toMatch(/heavyE2eExcludes\(/);
    expect(cfg).toMatch(/exclude: \[[^\]]*\.\.\.HEAVY_E2E[^\]]*\]/);
    expect(cfg).toMatch(/include: E2E_CONCURRENT, exclude: \[\.\.\.HEAVY_E2E/);
    expect(cfg).toMatch(/'RAVENSEAT_FULL_E2E',/);
  });
});

describe('HEAVY-CI-1 A2: CI or RAVENSEAT_FULL_E2E=1 runs every file', () => {
  it('leaves nothing out', () => {
    expect(heavyE2eExcludes({ env: { CI: 'true' }, argv: [], root: ROOT, slowText: SLOW })).toEqual([]);
    expect(heavyE2eExcludes({ env: { [FULL_E2E_ENV]: '1' }, argv: [], root: ROOT, slowText: SLOW })).toEqual([]);
    expect(heavyE2eExcludes({ env: { [FULL_E2E_ENV]: '0' }, argv: [], root: ROOT, slowText: SLOW })).toHaveLength(2);
  });
  it('the CI workflow does not name the switch (it runs as before)', () => {
    const dir = path.join(ROOT, '.github', 'workflows');
    const text = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n') : '';
    expect(text).not.toMatch(/RAVENSEAT_FULL_E2E/);
  });
});

describe('HEAVY-CI-1 A3: a heavy file still runs when the change reaches it', () => {
  it('a file named on the command line is not left out (targeted run, test-changed pick, file rerun)', () => {
    const abs = path.join(ROOT, 'tests', 'orchestrator', '__tests__', 'bigFlow.test.ts');
    expect(heavyE2eExcludes({ env: {}, argv: ['run', 'tests/orchestrator/__tests__/bigFlow.test.ts'], root: ROOT, slowText: SLOW })).toEqual([
      'tests/orchestrator/lib/__tests__/edge.test.ts',
    ]);
    expect(heavyE2eExcludes({ env: {}, argv: ['run', abs], root: ROOT, slowText: SLOW })).toEqual(['tests/orchestrator/lib/__tests__/edge.test.ts']);
    expect(namedPaths(['--maxWorkers', '4', 'main', 'x/y.test.ts'], ROOT)).toEqual(['x/y.test.ts']);
  });
  it('test-changed runs vitest with RAVENSEAT_FULL_E2E=1 and keeps its own pick (slowSkips)', () => {
    expect(read('scripts/test-changed.mjs')).toMatch(/RAVENSEAT_FULL_E2E: '1'/);
    const heavy = 'tests/orchestrator/__tests__/bigFlow.test.ts';
    const files = new Map([
      [heavy, "import { x } from '../lib/a.js';\n"],
      ['tests/orchestrator/lib/a.js', 'export const x = 1;\n'],
    ]);
    expect(slowSkips({ slow: [heavy], changed: [{ path: heavy }], files })).toEqual([]);
    expect(slowSkips({ slow: [heavy], changed: [{ path: 'tests/orchestrator/lib/a.js' }], files })).toEqual([]);
    expect(slowSkips({ slow: [heavy], changed: [{ path: 'README.md' }], files })).toEqual([heavy]);
  });
});

describe('HEAVY-CI-1 A5: the slow list is measured, with the threshold in one constant', () => {
  it('slow-e2e.json uses HEAVY_E2E_SEC (45) and every file is at or over it', () => {
    expect(HEAVY_E2E_SEC).toBe(45);
    const list = JSON.parse(read('scripts/slow-e2e.json'));
    expect(list.thresholdSec).toBe(HEAVY_E2E_SEC);
    expect(list.files.length).toBeGreaterThan(40);
    for (const f of list.files) expect(f.medianSec).toBeGreaterThanOrEqual(HEAVY_E2E_SEC);
  });
  it('--propose-slow proposes at the same line (P1-5: it said 30)', () => {
    expect(PROPOSE_THRESHOLD_SEC).toBe(HEAVY_E2E_SEC);
  });
  it('test-phases tells the per-file times row how many heavy files the run left out (P1-5)', () => {
    const src = read('scripts/test-phases.mjs');
    expect(src).toMatch(/const leftOut = [^\n]*heavyE2eExcludes\(/);
    expect(src).toMatch(/fileTimesRow\([^\n]*leftOut \}/);
  });
  it('the GATE PARTIAL line is printed by the main phase only, never by the consistency phase (P1-5)', () => {
    expect(read('vitest.config.mjs')).toMatch(/CONSISTENCY_PHASE/);
  });
});

// HEAVY-CI-1 (owner 13.12): some E2E files (by risk since LOCAL-RISK-1, scripts/e2e-risk.json) run in CI, not in
// the local full suite (RAVENSEAT_FULL_E2E=1 includes them), with one informative GATE PARTIAL line.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HEAVY_E2E_SEC, slowSkips } from '../../../../scripts/test-changed.mjs';
import { FULL_E2E_ENV, heavyE2eExcludes, heavyE2eLine, namedPaths, PHASE_EXCLUDE, runExcludes } from '../../../../scripts/test-sequencer.mjs';
import { PROPOSE_THRESHOLD_SEC } from '../../../../scripts/test-runs.mjs';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// LOCAL-RISK-1: the files are chosen by risk tier (scripts/e2e-risk.json), not by time; these fixtures stand in for it.
const RISK = JSON.stringify({ low: ['tests/orchestrator/**/bigFlow.test.ts', 'tests/orchestrator/lib/__tests__/edge.test.ts'] });
const FILES = ['tests/orchestrator/__tests__/bigFlow.test.ts', 'tests/orchestrator/lib/__tests__/edge.test.ts', 'tests/orchestrator/__tests__/mid.test.ts'];
const SLOW = { riskText: RISK, files: FILES, isE2e: () => true };

describe('HEAVY-CI-1 A1: a local run leaves the low-risk files out, with one line', () => {
  it('lists the low-risk files, never the ones the list does not name', () => {
    expect(heavyE2eExcludes({ env: {}, argv: [], root: ROOT, ...SLOW })).toEqual([
      'tests/orchestrator/__tests__/bigFlow.test.ts',
      'tests/orchestrator/lib/__tests__/edge.test.ts',
    ]);
    // test-phases's phase child: `--phase main` is no file filter.
    expect(heavyE2eExcludes({ env: {}, argv: ['--phase', 'main'], root: ROOT, ...SLOW })).toHaveLength(2);
  });
  it('names the count and the switch in one line', () => {
    expect(heavyE2eLine(61)).toBe('GATE PARTIAL: 61 low-risk E2E files run in CI; RAVENSEAT_FULL_E2E=1 includes them locally');
  });
  it('vitest.config.mjs excludes them from both e2e projects and keeps the switch through the env clean-up', () => {
    const cfg = read('vitest.config.mjs');
    expect(cfg).toMatch(/riskExcludes\(/);
    expect(cfg).toMatch(/exclude: \[[^\]]*\.\.\.HEAVY_E2E[^\]]*\]/);
    expect(cfg).toMatch(/include: E2E_CONCURRENT, exclude: \[\.\.\.HEAVY_E2E/);
    expect(cfg).toMatch(/'RAVENSEAT_FULL_E2E',/);
  });
});

// Review 13.12 (redteam duplicate): vitest applies cliExclude (startVitest's option, the CLI's --exclude) to the root
// config only, never to the inline projects (vitest resolveProjects passes a short list of overrides, exclude not among
// them). So the main phase ran the consistency and light red-team files again, and test-changed's --exclude ran the
// slow files it said it skipped. The excludes reach every project through runExcludes.
describe('PHASE-EXCLUDE: the run excludes reach every project', () => {
  it('runExcludes reads --exclude pairs, --exclude=, and the list test-phases sets, as forward-slash paths', () => {
    expect(runExcludes({ argv: ['run', '--exclude', 'a.test.ts', '--exclude=b\\c.test.ts', 'x.test.ts'], phase: null })).toEqual(['a.test.ts', 'b/c.test.ts']);
    expect(runExcludes({ argv: ['--phase', 'main'], phase: ['tests\\orchestrator\\__tests__\\redteam\\ghCli.test.ts', 'a.test.ts', 7] })).toEqual([
      'tests/orchestrator/__tests__/redteam/ghCli.test.ts',
      'a.test.ts',
    ]);
    // a bare --exclude at the end has no value
    expect(runExcludes({ argv: ['--exclude'], phase: undefined })).toEqual([]);
    expect(PHASE_EXCLUDE).toBe(Symbol.for('ravenseat.phaseExclude'));
  });
  it('vitest.config.mjs adds them to every project, and test-phases sets its list before startVitest', () => {
    const cfg = read('vitest.config.mjs');
    expect(cfg).toMatch(/const RUN_EXCLUDE = runExcludes\(/);
    expect(cfg.match(/exclude: \[.*\.\.\.RUN_EXCLUDE, '\*\*\/node_modules\/\*\*'\]/g)).toHaveLength(3);
    const phases = read('scripts/test-phases.mjs');
    expect(phases).toMatch(/globalThis\[PHASE_EXCLUDE\] = name === 'consistency' \? \[\] : \[\.\.\.consistency, \.\.\.redteam\];\r?\n[\s\S]{0,4000}await startVitest\(/);
  });
});

describe('HEAVY-CI-1 A2: CI or RAVENSEAT_FULL_E2E=1 runs every file', () => {
  it('leaves nothing out', () => {
    expect(heavyE2eExcludes({ env: { CI: 'true' }, argv: [], root: ROOT, ...SLOW })).toEqual([]);
    expect(heavyE2eExcludes({ env: { [FULL_E2E_ENV]: '1' }, argv: [], root: ROOT, ...SLOW })).toEqual([]);
    expect(heavyE2eExcludes({ env: { [FULL_E2E_ENV]: '0' }, argv: [], root: ROOT, ...SLOW })).toHaveLength(2);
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
    expect(heavyE2eExcludes({ env: {}, argv: ['run', 'tests/orchestrator/__tests__/bigFlow.test.ts'], root: ROOT, ...SLOW })).toEqual([
      'tests/orchestrator/lib/__tests__/edge.test.ts',
    ]);
    expect(heavyE2eExcludes({ env: {}, argv: ['run', abs], root: ROOT, ...SLOW })).toEqual(['tests/orchestrator/lib/__tests__/edge.test.ts']);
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

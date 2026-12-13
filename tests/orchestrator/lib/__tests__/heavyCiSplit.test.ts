// HEAVY-CI-1 (owner 13.12): the heavy E2E files (scripts/slow-e2e.json, median HEAVY_E2E_SEC or more) run in CI, not in
// the local full suite; a local full gate that left them out is recorded as partial and never counts as a complete full
// proof for push (push then needs the CI proof).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HEAVY_E2E_SEC, slowSkips } from '../../../../scripts/test-changed.mjs';
import { FULL_E2E_ENV, heavyE2eExcludes, heavyE2eLine, namedPaths } from '../../../../scripts/test-sequencer.mjs';
import * as GE from '../../../../plugin/scripts/orchestrator/lib/gateEvidence';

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
  it('names the count and the switch in one line, with the GATE PARTIAL mark gates.mjs reads', () => {
    const line = heavyE2eLine(61);
    expect(line).toBe('GATE PARTIAL: 61 heavy E2E files run in CI; RAVENSEAT_FULL_E2E=1 includes them locally');
    expect(GE.partialOf(`x\n${line}\n RUN v3`)).toBe('61 heavy E2E files run in CI; RAVENSEAT_FULL_E2E=1 includes them locally');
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

describe('HEAVY-CI-1 A4: a partial local full run is never a complete full proof', () => {
  const A = 'a'.repeat(40);
  const cfg = { gates: { full: ['node scripts/test-phases.mjs'] } };
  const full = (x: Record<string, unknown> = {}) =>
    GE.entry({ kind: 'full', sha: A, clean: true, exit: 0, gates: ['node scripts/test-phases.mjs'], setupHash: GE.setupHash(cfg.gates), time: 't1', ...x } as never);
  it('a green full entry with a partial reason reads as missing, so push asks for the CI proof', () => {
    const e = full({ partial: '61 heavy E2E files run in CI' });
    expect(e.partial).toBe('61 heavy E2E files run in CI');
    expect(GE.verdictFor([e], { sha: A, cfg })).toBe('missing');
    expect(GE.verdictFor([full()], { sha: A, cfg })).toBe('green');
  });
  it('a red partial run stays red; a quick entry never carries the mark', () => {
    expect(GE.verdictFor([full({ exit: 1, partial: 'x' })], { sha: A, cfg })).toBe('red');
    const q = GE.entry({ kind: 'quick', sha: A, clean: true, exit: 0, gates: ['g'], partial: 'x' } as never);
    expect(q.partial).toBeUndefined();
  });
  it('gates.mjs reads the mark from every full command output and records it', () => {
    const g = read('plugin/scripts/orchestrator/gates.mjs');
    expect(g).toMatch(/notePartial\(r\.out\)/);
    expect(g).toMatch(/partial: partialNotes\.length/);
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
});

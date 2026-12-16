// LOCAL-RISK-1 (owner 14.12): the local standard run leaves E2E files out by risk tier (scripts/e2e-risk.json), not by
// time, and gates --full runs the thorough level (every E2E file) by itself on a LARGE push batch or with --thorough.
// Pure: the tier rules, the real list's shape, and the level decision (plugin/scripts/orchestrator/lib/fullLevel.js).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { e2eCandidates, globRegExp, parseRisk, riskExcludes, riskTier, heavyE2eLine } from '../test-sequencer.mjs';
import FL from '../../plugin/scripts/orchestrator/lib/fullLevel.js';
import { E2E_INCLUDE, globToRegex, listE2eFiles } from '../lib/e2eFiles.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const REAL = parseRisk(read('scripts/e2e-risk.json'));

const LOW = 'tests/orchestrator/lib/__tests__/queueBoardTips.test.ts';
const FLOW = 'tests/orchestrator/__tests__/pulseHoldEdit.test.ts';
const SMOKE = 'tests/orchestrator/__tests__/pulseHungFlow.test.ts';
const NEW = 'tests/orchestrator/__tests__/brandNewFlow.test.ts';
const FILES = [LOW, FLOW, SMOKE, NEW];
const fake = { riskText: read('scripts/e2e-risk.json'), files: FILES, isE2e: () => true };

describe('LOCAL-RISK-1 A1: a low-risk E2E file is left out locally, but runs when named or picked', () => {
  it('the standard run leaves out the low and the non-smoke flow files, and counts them per tier', () => {
    const r = riskExcludes({ env: {}, argv: [], root: ROOT, ...fake });
    expect(r.files).toEqual([LOW, FLOW]);
    expect(r.byTier).toEqual({ low: 1, flow: 1, heavy: 0 });
    expect(heavyE2eLine(r.files.length, r.byTier)).toBe(
      'GATE PARTIAL: 2 low-risk E2E files run in CI (low 1, flow 1, heavy core 0); RAVENSEAT_FULL_E2E=1 includes them locally',
    );
  });
  it('a file named on the command line runs (targeted run, red-file rerun), also as an absolute path', () => {
    expect(riskExcludes({ env: {}, argv: ['run', LOW], root: ROOT, ...fake }).files).toEqual([FLOW]);
    expect(riskExcludes({ env: {}, argv: ['run', path.join(ROOT, ...LOW.split('/'))], root: ROOT, ...fake }).files).toEqual([FLOW]);
  });
  it('test-changed picks run: it starts vitest with RAVENSEAT_FULL_E2E=1, where nothing is left out', () => {
    expect(read('scripts/test-changed.mjs')).toMatch(/RAVENSEAT_FULL_E2E: '1'/);
    expect(riskExcludes({ env: { RAVENSEAT_FULL_E2E: '1' }, argv: [], root: ROOT, ...fake }).files).toEqual([]);
    expect(riskExcludes({ env: { CI: 'true' }, argv: [], root: ROOT, ...fake }).files).toEqual([]);
  });
  it('a unit-pool file is never counted as left out (the unit project ignores the list)', () => {
    expect(riskExcludes({ env: {}, argv: [], root: ROOT, ...fake, isE2e: (f) => f !== LOW }).files).toEqual([FLOW]);
  });
});

describe('LOCAL-RISK-1 A2: an E2E file the list does not name counts as core and runs locally', () => {
  it('an unlisted file is core, and a broken or missing list leaves nothing out', () => {
    expect(riskTier(NEW, REAL)).toBe('core');
    expect(riskExcludes({ env: {}, argv: [], root: ROOT, ...fake }).files).not.toContain(NEW);
    expect(riskExcludes({ env: {}, argv: [], root: ROOT, ...fake, riskText: '{ broken' }).files).toEqual([]);
    expect(riskTier(LOW, parseRisk('{ broken'))).toBe('core');
  });
  it('core wins over low and flow: security, guard, merge, lock, evidence, push, hook and store files are core', () => {
    for (const f of [
      'tests/orchestrator/lib/__tests__/settingsPermissionSync.test.ts',
      'tests/orchestrator/lib/__tests__/contextGuard.test.ts',
      'tests/orchestrator/lib/__tests__/setupMerge.test.ts',
      'tests/orchestrator/lib/__tests__/boardKeyHidden.test.ts',
      'tests/orchestrator/lib/__tests__/queueBoardServe.test.ts',
      'tests/orchestrator/__tests__/queueBaseGate.test.ts',
      'tests/orchestrator/lib/__tests__/batchMerge.test.ts',
      'tests/orchestrator/__tests__/gitSurfaceBaseline.test.ts',
      'tests/orchestrator/__tests__/storeJournalFlow.test.ts',
      'tests/orchestrator/lib/__tests__/secretScan.test.ts',
      'tests/orchestrator/__tests__/queueGateEvidence-merge.test.ts',
      'tests/orchestrator/__tests__/receiveChecks.test.ts',
      'tests/orchestrator/__tests__/redteam/ghCli.test.ts',
      'tests/orchestrator/__tests__/queueAttempt-hook.test.ts',
    ])
      expect(riskTier(f, REAL), f).toBe('core');
  });
  it('the real list keeps 10 to 15 flow smoke files local, each a flow file, and every low or flow glob names a file', () => {
    expect(REAL.flowSmoke.size).toBeGreaterThanOrEqual(10);
    expect(REAL.flowSmoke.size).toBeLessThanOrEqual(15);
    for (const f of REAL.flowSmoke) expect(riskTier(f, REAL), f).toBe('smoke');
    const all = e2eCandidates(ROOT);
    for (const re of [...REAL.low, ...REAL.flow]) expect(all.some((f) => re.test(f)), String(re)).toBe(true);
    for (const f of REAL.flowSmoke) expect(all, f).toContain(f);
  });
  it('owner 16.12: heavy files that test no security, merge, lock or evidence rule go to flow; the named ones stay core', () => {
    for (const f of ['tests/orchestrator/__tests__/controlsFlow.test.ts', 'tests/orchestrator/__tests__/checksFlow.test.ts']) expect(riskTier(f, REAL), f).toBe('flow');
    const slow = JSON.parse(read('scripts/slow-e2e.json')).files.map((r) => r.file);
    const keep = slow.filter((f) => /uard|ecret|erge|ock|vidence|ush|ook/.test(f.split('/').pop()));
    expect(keep.length).toBeGreaterThan(5);
    for (const f of keep) expect(riskTier(f, REAL), f).toBe('core');
  });
  it('owner 16.12 (round 2): a heavy core file (slow list 45 s or more) runs in CI only; light core, smoke and named files stay', () => {
    const BASE = 'tests/orchestrator/__tests__/queueBaseGate.test.ts';
    const WAIT = 'tests/orchestrator/__tests__/waitModeFlow.test.ts';
    const slowText = JSON.stringify({ files: [{ file: BASE, medianSec: 299 }, { file: WAIT, medianSec: 110 }, { file: NEW, medianSec: 44 }] });
    const opts = { env: {}, argv: [], root: ROOT, ...fake, slowText, files: [BASE, WAIT, NEW] };
    expect(REAL.heavyCoreToCi).toBe(true);
    expect(riskExcludes(opts)).toEqual({ files: [BASE], byTier: { low: 0, flow: 0, heavy: 1 } });
    expect(riskExcludes({ ...opts, argv: ['run', BASE] }).files).toEqual([]);
    expect(riskExcludes({ ...opts, env: { RAVENSEAT_FULL_E2E: '1' } }).files).toEqual([]);
    const off = JSON.stringify({ ...JSON.parse(fake.riskText), heavyCoreToCi: false });
    expect(riskExcludes({ ...opts, riskText: off }).files).toEqual([]);
  });
  // LOCAL-RISK-1 review L1: the local split uses the ratchet's E2E definition (scripts/lib/e2eFiles.mjs), so the two
  // never drift apart: every candidate is on the include list, and every E2E file the ratchet counts is a candidate.
  it('the candidates follow the e2e include list of scripts/lib/e2eFiles.mjs, and hold every file the ratchet counts', () => {
    const all = e2eCandidates(ROOT);
    const include = E2E_INCLUDE.map(globToRegex);
    for (const f of all) expect(include.some((re) => re.test(f)), f).toBe(true);
    const counted = listE2eFiles(ROOT);
    expect(counted.length).toBeGreaterThan(0);
    for (const f of counted) expect(all, f).toContain(f);
  });
  it('globs: * stays in one folder, ** crosses folders', () => {
    expect(globRegExp('a/*.test.ts').test('a/b.test.ts')).toBe(true);
    expect(globRegExp('a/*.test.ts').test('a/x/b.test.ts')).toBe(false);
    expect(globRegExp('a/**/b.test.ts').test('a/b.test.ts')).toBe(true);
    expect(globRegExp('a/**/b.test.ts').test('a/x/y/b.test.ts')).toBe(true);
    expect(globRegExp('**/*uard*.test.*').test('t/lib/contextGuard.test.ts')).toBe(true);
  });
});

// The batch rows as `git log --first-parent --format=%x1e%H%x1f%P%x1f%ct%x1f%s` gives them (lib/pushBatch.js parseRows).
const US = String.fromCharCode(0x1f);
const RS = String.fromCharCode(0x1e);
const logOf = (n) => Array.from({ length: n }, (_, i) => `${RS}${'a'.repeat(39)}${i % 10}${US}p1 p2${US}1765800000${US}Merge branch 'queue/T${i}'`).join('\n');
const gitWith = (n) => (args) => (args[0] === 'log' ? logOf(n) : null);
const CFG = { remote: 'origin', baseBranch: 'main', branchPrefix: 'queue/', push: { mode: 'owner', minTasks: 10 } };

describe('LOCAL-RISK-1 A3: gates --full runs the thorough level by itself on a LARGE batch, and --thorough forces it', () => {
  it('a LARGE push batch (50 merged tasks or more, batchVerdict) picks thorough', () => {
    const lvl = FL.fullLevelFor({ git: gitWith(50), cfg: CFG, env: {} });
    expect(lvl.level).toBe('thorough');
    expect(lvl.reason).toMatch(/LARGE: 50 merged tasks/);
    expect(FL.levelLine(lvl)).toMatch(/^FULL LEVEL: thorough \(RAVENSEAT_FULL_E2E=1, every E2E file runs locally\): the push batch is LARGE/);
  });
  it('a smaller batch, an empty one or an unreadable one stays standard', () => {
    expect(FL.fullLevelFor({ git: gitWith(12), cfg: CFG, env: {} })).toEqual({ level: 'standard', reason: 'the push batch is not LARGE (12 of 10 merged tasks)' });
    expect(FL.fullLevelFor({ git: gitWith(0), cfg: CFG, env: {} }).reason).toMatch(/nothing to push/);
    expect(FL.fullLevelFor({ git: () => null, cfg: CFG, env: {} })).toEqual({ level: 'standard', reason: 'the push batch could not be read' });
    expect(FL.levelLine({ level: 'standard', reason: 'x' })).toMatch(/^FULL LEVEL: standard \(low-risk E2E files run in CI; --thorough runs them here\): x$/);
  });
  it('--thorough forces it without reading the batch, and an inherited RAVENSEAT_FULL_E2E=1 keeps it', () => {
    const never = () => {
      throw new Error('git must not be asked');
    };
    expect(FL.fullLevelFor({ git: never, cfg: CFG, thorough: true, env: {} })).toEqual({ level: 'thorough', reason: '--thorough was given' });
    expect(FL.fullLevelFor({ git: never, cfg: CFG, env: { RAVENSEAT_FULL_E2E: '1' } }).level).toBe('thorough');
  });
  it('CIPROOF-PREPUSH-1: with push.ciProof on (and workflows named), a LARGE batch stays standard; --thorough and the variable still force thorough', () => {
    const ci = { ...CFG, push: { ...CFG.push, ciProof: true, ciProofWorkflows: ['CI'] } };
    const lvl = FL.fullLevelFor({ git: gitWith(50), cfg: ci, env: {} });
    expect(lvl.level).toBe('standard');
    expect(lvl.reason).toMatch(/LARGE, but push\.ciProof is on: CI runs every E2E file on the tip/);
    expect(FL.fullLevelFor({ git: gitWith(50), cfg: ci, thorough: true, env: {} }).level).toBe('thorough');
    expect(FL.fullLevelFor({ git: gitWith(50), cfg: ci, env: { RAVENSEAT_FULL_E2E: '1' } }).level).toBe('thorough');
    // ciProof on with no workflow named is no CI proof: LARGE still picks thorough.
    expect(FL.fullLevelFor({ git: gitWith(50), cfg: { ...CFG, push: { ...CFG.push, ciProof: true, ciProofWorkflows: [] } }, env: {} }).level).toBe('thorough');
  });
  it('gates.mjs wires it into the --full commands only, with the variable the suite reads', () => {
    const src = read('plugin/scripts/orchestrator/gates.mjs');
    expect(src).toMatch(/if \(full\) \{\s*const FL = require\('\.\/lib\/fullLevel\.js'\);[\s\S]{0,300}thorough: args\.includes\('--thorough'\)[\s\S]{0,200}gateEnvNow\[FL\.FULL_E2E_ENV\] = '1'/);
    expect(FL.FULL_E2E_ENV).toBe('RAVENSEAT_FULL_E2E');
  });
});

// =============================================================
// fixRoundReadFirst.test.ts: a fix round's read-first list comes from the findings and the owned files, never from the
// gate log tail or the gate commands (FIX-READFIRST-1). Pure logic, no process.
//
// Locks: (1) a fix round with a gate log tail does not list scripts/test-changed.mjs or the test files named only in the
// log; (2) the files the findings name come first, a bare file name resolved against the owned files; (3) a first-round
// text (no fix-round heading) gives the same list as before, gate-like words and all.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const M = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  readFirstList: (text: string, exists: (p: string) => boolean) => { read: string[]; private: string[] };
  findingFiles: (findings: string, candidates?: string[]) => string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
  resumeBlock: (p: Record<string, unknown>) => string;
};

const FILES = [
  'scripts/test-changed.mjs',
  'tests/a/__tests__/onlyInLog.test.ts',
  'plugin/x/gates.mjs',
  'plugin/x/lib/gateEvidence.js',
  'plugin/x/lib/evidenceWitness.js',
  'tests/a/__tests__/owned.test.ts',
];
const exists = (p: string) => FILES.includes(p);

const GATE_TAIL = [
  'The quick gates are RED on the delivered commit (exit 1): `npm run lint`, `node scripts/test-changed.mjs --gate`.',
  'Make them green. Their last output lines:',
  '',
  '~~~~',
  ' ✓ e2e tests/a/__tests__/onlyInLog.test.ts (4 tests) 10743ms',
  'Red test files of `node scripts/test-changed.mjs --gate`: not known',
  '~~~~',
  '',
  'Rerun before you report: the quick gates (`npm run lint`, `node scripts/test-changed.mjs --gate`).',
];
const OWNERSHIP =
  '**Ownership in the queue:** files plugin/x/gates.mjs, plugin/x/lib/gateEvidence.js, tests/a/__tests__/owned.test.ts; DB none.';

describe('a fix round read-first list', () => {
  it('leaves out the gate commands and the files named only in the gate log tail', () => {
    const text = ['## Fix round 3 for T-1 (new agent on the same branch, adoption)', '', ...GATE_TAIL, '', OWNERSHIP].join('\n');
    const read = M.readFirstList(text, exists).read;
    expect(read).toEqual(['plugin/x/gates.mjs', 'plugin/x/lib/gateEvidence.js', 'tests/a/__tests__/owned.test.ts']);
  });

  it('the new gates line (FIX-RERUN-1: no quick gate rerun) is gate noise too, beside the old one', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const FR = require('../../../../plugin/scripts/orchestrator/lib/fixRound.js') as { gateLines: (g: object) => string };
    const line = FR.gateLines({ quick: ['npm run lint'], done: 'node scripts/test-changed.mjs --gate' });
    expect(line).toMatch(/^Run before you report: /);
    expect(line).not.toMatch(/Rerun/);
    const text = ['## Fix round 3 for T-1 (new agent on the same branch, adoption)', '', ...GATE_TAIL, '', line, '', OWNERSHIP].join('\n');
    expect(M.readFirstList(text, exists).read).toEqual(['plugin/x/gates.mjs', 'plugin/x/lib/gateEvidence.js', 'tests/a/__tests__/owned.test.ts']);
  });

  it('puts the files the findings name first, a bare name resolved against the owned files', () => {
    const findings = [
      'H1 (evidenceWitness.js:270, :237): the writer check is too wide.',
      'M1 (gateEvidence.js:724, :1077): a window.',
      'See plugin/x/gates.mjs and `nothing.js`.',
      '',
      '~~~~',
      'tests/a/__tests__/onlyInLog.test.ts',
      '~~~~',
    ].join('\n');
    const files = M.findingFiles(findings, ['plugin/x/lib/gateEvidence.js', 'plugin/x/lib/evidenceWitness.js']);
    expect(files).toEqual(['plugin/x/lib/evidenceWitness.js', 'plugin/x/lib/gateEvidence.js', 'plugin/x/gates.mjs']);
    const text = [
      '## Fix round 3 for T-1 (new agent on the same branch, adoption)',
      '',
      `Read also (the files the findings name): ${files.join(' ')}`,
      '',
      ...GATE_TAIL,
      OWNERSHIP,
    ].join('\n');
    expect(M.readFirstList(text, exists).read).toEqual([
      'plugin/x/lib/evidenceWitness.js',
      'plugin/x/lib/gateEvidence.js',
      'plugin/x/gates.mjs',
      'tests/a/__tests__/owned.test.ts',
    ]);
  });

  it('a gate-red findings file (the gate log itself) names no files', () => {
    const findings = ['# Quick gates: RED', '- Commands: `node scripts/test-changed.mjs --gate`', '', '~~~~', 'tests/a/__tests__/onlyInLog.test.ts', '~~~~'].join('\n');
    expect(M.findingFiles(findings, [])).toEqual([]);
  });

  it('resumeBlock adds the Read also line from the findings file and none without one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frf-'));
    try {
      const f = path.join(dir, 'findings.md');
      fs.writeFileSync(f, 'H1 (evidenceWitness.js:270): wrong.\n');
      const o = { id: 'T-1', class: 'K', title: 't', owned_files: ['plugin/x/lib/evidenceWitness.js'] };
      const withF = L.resumeBlock({ o, round: 3, reason: 'fix', findingsFile: f, original: 'x' });
      expect(withF).toContain('Read also (the files the findings name): plugin/x/lib/evidenceWitness.js');
      expect(L.resumeBlock({ o, round: 3, reason: 'fix', findingsFile: path.join(dir, 'missing.md'), original: 'x' })).not.toContain('Read also');
      expect(L.resumeBlock({ o, round: 3, reason: 'context', original: 'x' })).not.toContain('Read also');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a first round read-first list', () => {
  it('is unchanged: gate commands and fenced text in a mission still name files', () => {
    const text = [
      '## TRACK T-1 (a mission)',
      'Run `node scripts/test-changed.mjs --gate`; The quick gates are RED means look at tests/a/__tests__/onlyInLog.test.ts.',
      '~~~~',
      'plugin/x/gates.mjs',
      '~~~~',
    ].join('\n');
    expect(M.readFirstList(text, exists).read).toEqual([
      'scripts/test-changed.mjs',
      'tests/a/__tests__/onlyInLog.test.ts',
      'plugin/x/gates.mjs',
    ]);
  });
});

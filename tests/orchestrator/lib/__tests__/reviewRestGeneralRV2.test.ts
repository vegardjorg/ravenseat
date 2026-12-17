// =============================================================
// reviewRestGeneralRV2.test.ts: the deferred review findings of AUD-B2-1, AUD-B2-2, AUD-B2-3, AUD-B3-1 and AUD-B4-1
// (general-RV2). No process. (1) prepushEvidence.verdict: a red or timed-out record of another command is stale, not red;
// (2) prepushEvidence.dirtyPaths: a status line whose path part is only blanks is skipped by the `!p.trim()` guard;
// (3) gateEvidence.writeInAcks: the acks folder removed between mkdir and write is made again; (4) pushGuard.assess: a
// subagent without an agent_type keeps the deny; (5) waitMode.survivedLine; (6) stateFile.parseJson and the BOM.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as { writeInAcks: (file: string, target: string) => void };
const PE = require('../../../../plugin/scripts/orchestrator/lib/prepushEvidence.js') as {
  verdict: (x: object) => { state: string; blocked: boolean; text: string | null };
  dirtyPaths: (porcelain: string) => string[];
};
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js') as {
  assess: (command: string, context?: object) => { decision: string; rule?: string } | null;
};
const WM = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js') as { survivedLine: (r: object | null, id: string) => string | null };
const SF = require('../../../../plugin/scripts/orchestrator/lib/stateFile.js') as { parseJson: (text: unknown) => unknown };
/* eslint-enable @typescript-eslint/no-require-imports */

const TIP = 'c'.repeat(40);
const cfg = { push: { ciProof: true, prepush: 'npm run prepush' } };

describe('prepushEvidence.verdict: another command (review AUD-B2-1 tests#1 L2)', () => {
  it('a red or timed-out record of another command is stale, not red; the same command keeps red', () => {
    const red = { sha: TIP, ok: false, exit: 1, command: 'npm test' };
    expect(PE.verdict({ cfg, evidence: red, sha: TIP })).toMatchObject({ state: 'stale', blocked: true });
    expect(PE.verdict({ cfg, evidence: { ...red, timedOut: true, exit: null }, sha: TIP })).toMatchObject({ state: 'stale', blocked: true });
    expect(PE.verdict({ cfg, evidence: { ...red, command: undefined }, sha: TIP }).text).toContain('names no command');
    expect(PE.verdict({ cfg, evidence: { ...red, command: 'npm run prepush' }, sha: TIP })).toMatchObject({ state: 'red', blocked: true });
  });
});

describe('prepushEvidence.dirtyPaths: a blank path (review AUD-B2-1 tests#2 L1)', () => {
  it('a line longer than 3 characters whose path is only blanks, or a rename to nothing, is skipped', () => {
    expect(PE.dirtyPaths(' M  ')).toEqual([]);
    expect(PE.dirtyPaths('R  a.ts -> ')).toEqual([]);
    expect(PE.dirtyPaths(' M  \n M a\n')).toEqual(['a']);
  });
});

describe('gateEvidence.writeInAcks: the acks folder removed between mkdir and write (review AUD-B2-3 security#1 L1)', () => {
  it('makes the folder again and writes, instead of losing the ack for a round', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'acks-race-'));
    try {
      const store = path.join(folder, 'gate-evidence.json');
      const acks = path.join(folder, 'gate-evidence.d', 'acks');
      const target = path.join(acks, 'w1.beat');
      const real = fs.writeFileSync;
      let raced = 0;
      const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        // another window's closeWindow empties and removes the folder right before the first write
        if (p === target && raced++ === 0) fs.rmdirSync(acks);
        return (real as (...a: unknown[]) => void)(p, ...rest);
      }) as typeof fs.writeFileSync);
      try {
        GE.writeInAcks(store, target);
      } finally {
        spy.mockRestore();
      }
      expect(raced).toBe(2);
      expect(fs.existsSync(target)).toBe(true);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('pushGuard.assess: a subagent without an agent_type (review AUD-B3-1 security#1 L1)', () => {
  const STD = { baseBranch: 'main', migrations: { pushCommand: 'npx dbTool migrate push --yes', environmentFile: '.environment', allowedEnvironment: ['test'] } };
  it('mainSession false keeps the deny the main session would get as an ask (other branch, tags, irreversible)', () => {
    expect(PG.assess('git push origin feat/x', { ...STD, otherBranches: 'ask' })?.decision).toBe('ask');
    expect(PG.assess('git push origin feat/x', { ...STD, otherBranches: 'ask', mainSession: false })?.decision).toBe('deny');
    expect(PG.assess('git push --tags', { ...STD, tagAsk: true, irreversible: 'off', mainSession: false })?.decision).toBe('deny');
    expect(PG.assess('git push --force origin feat/x', { ...STD, irreversible: 'off', mainSession: false })?.decision).toBe('deny');
  });
});

describe('waitMode.survivedLine (review AUD-B2-2 security#1 L1)', () => {
  it('a stop the runner outlived is said with its pid; every other stopRun result gives no line', () => {
    expect(WM.survivedLine({ survived: true, pid: 4242, meta: {} }, 'receive-ab12')).toMatch(/^NOT STOPPED: run receive-ab12 \(pid 4242\) outlived the stop/);
    for (const r of [{ stopped: true, pid: 1 }, { already: 'lost' }, { unknown: true }, { starting: true }, null]) expect(WM.survivedLine(r, 'x-1')).toBeNull();
  });
});

describe('stateFile.parseJson (review AUD-B4-1 tests#2 L1)', () => {
  it('drops a leading byte order mark, throws on an empty or BOM-only text, and reads a non-string as text', () => {
    expect(SF.parseJson('﻿{"a":1}')).toEqual({ a: 1 });
    expect(SF.parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(() => SF.parseJson('')).toThrow();
    expect(() => SF.parseJson('﻿')).toThrow();
    expect(SF.parseJson(Buffer.from('[1]'))).toEqual([1]);
    expect(SF.parseJson(5)).toBe(5);
    // Only one mark is dropped: a second one is broken JSON, as before.
    expect(() => SF.parseJson('﻿﻿{}')).toThrow();
  });
});

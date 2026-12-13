// =============================================================
// gitSurfaceBaselineLogic.test.ts: the pure rules around the git surface baseline, moved out of the end-to-end file
// gitSurfaceBaseline-setting.test.ts (test speed hotfix 13.12). No project, no child process: each rule is a plain
// function of its input, so the CLI runs there were never part of what these assertions prove.
//   - the push guard denies `ravenseat surface` and `surface accept` to a track agent (lib/pushGuard.js assess);
//   - the file guards name the baseline file for queue agents, as they do the evidence store (writeGuard, gateEvidence);
//   - modeOf reads the gitSurface setting: off stays off, a missing or wrong value counts as stop.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';

describe('the git surface baseline: pure rules', () => {
  it('the push guard denies ravenseat surface and surface accept to agents', () => {
    const PG = require(`${LIB}/pushGuard.js`);
    for (const command of ['ravenseat surface', 'ravenseat surface accept --by owner', 'node scripts/orchestrator/queue.mjs surface accept --by owner']) {
      expect(PG.assess(command, { agentType: 'track', branch: 'queue/A', environment: null })?.decision, command).toBe('deny');
    }
  });

  it('the file guards name the baseline for queue agents, as they do the evidence store', () => {
    const WG = require(`${LIB}/writeGuard.js`);
    const GE = require(`${LIB}/gateEvidence.js`);
    expect(WG.assessWrite({ agentType: 'track', filePath: path.join('C:\\data', 'git-surface.json'), folder: 'C:\\data', guardedTypes: [] })).not.toBeNull();
    expect(GE.tamperReason('rm .queue/git-surface.json')).toMatch(/git-surface/);
  });

  it('modeOf: a wrong or missing gitSurface value counts as stop; off is off', () => {
    const B = require(`${LIB}/gitSurfaceBaseline.js`);
    expect(B.modeOf({ gitSurface: 'nope' })).toBe('stop');
    expect(B.modeOf({})).toBe('stop');
    expect(B.modeOf({ gitSurface: 'off' })).toBe('off');
  });
});

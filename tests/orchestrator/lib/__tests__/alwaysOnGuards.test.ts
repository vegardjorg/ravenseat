// =============================================================
// alwaysOnGuards.test.ts: the six safety guards that are always on in the code (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js).
// Pure: the list, which keys a config still sets off, the copies doctor reads, the `settings set` refusal, doctor's one
// INFO line, and the push block's enabledIn. The readers that act are tested where they run (each with its config key
// set off): __tests__/agentPushBlock.test.ts (fill installs it), lib/__tests__/writeGuard.test.ts (state files and
// control files), __tests__/alwaysOnGuards.test.ts (the control file fingerprint at start), and
// __tests__/queueMergeResume.test.ts (share.trackingGuard stops a merge).
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AO = require('../../../../plugin/scripts/orchestrator/lib/alwaysOn.js');
const APB = require('../../../../plugin/scripts/orchestrator/lib/agentPushBlock.js');

/** A config that sets every one of the six off, as an old queue.config.json could. */
const allOff = () => ({
  agentPushBlock: { enabled: false },
  controlFiles: { guard: false, fingerprint: false },
  guards: { stateFiles: false, agentNetwork: 'deny' },
  mergeGuard: { mode: 'warn', warnOnly: ['tests/'] },
  share: { trackingGuard: 'warn', queueData: false },
});

describe('the list', () => {
  it('holds exactly the six keys the owner named, each with its old off value and the value in force', () => {
    expect(AO.KEYS).toEqual([
      'agentPushBlock.enabled',
      'controlFiles.guard',
      'controlFiles.fingerprint',
      'guards.stateFiles',
      'mergeGuard.mode',
      'share.trackingGuard',
    ]);
    for (const x of AO.ALWAYS_ON) expect(x.off).not.toBe(x.on);
    expect(AO.isAlwaysOn('guards.stateFiles')).toBe(true);
    expect(AO.isAlwaysOn('guards.agentNetwork')).toBe(false);
  });
});

describe('offKeys', () => {
  it('names each key set to its off value, and nothing for the default, the on value or another value', () => {
    expect(AO.offKeys(allOff())).toEqual(AO.KEYS);
    expect(AO.offKeys({})).toEqual([]);
    expect(AO.offKeys(undefined)).toEqual([]);
    expect(AO.offKeys({ agentPushBlock: { enabled: true }, mergeGuard: { mode: 'stop' }, share: { trackingGuard: 'stop' } })).toEqual([]);
    // Only false (and "warn") ever switched a guard off; another value never did.
    expect(AO.offKeys({ controlFiles: { guard: 0 }, guards: { stateFiles: 'no' }, mergeGuard: { mode: 'off' } })).toEqual([]);
    expect(AO.offKeys({ guards: { stateFiles: false } })).toEqual(['guards.stateFiles']);
  });
});

describe('the copies doctor reads', () => {
  it('inForce sets each off value to its on value and keeps every other key; the input is not changed', () => {
    const own = allOff();
    const k = AO.inForce(own);
    for (const x of AO.ALWAYS_ON) expect(AO.valueAt(k, x.key)).toBe(x.on);
    expect(k.guards.agentNetwork).toBe('deny');
    expect(k.mergeGuard.warnOnly).toEqual(['tests/']);
    expect(k.share.queueData).toBe(false);
    expect(own).toEqual(allOff());
    expect(AO.offKeys(k)).toEqual([]);
  });

  it('withoutOff drops each off value (the file no longer names it) and keeps every other key', () => {
    const k = AO.withoutOff(allOff());
    for (const x of AO.ALWAYS_ON) expect(AO.valueAt(k, x.key)).toBeUndefined();
    expect(k.agentPushBlock).toEqual({});
    expect(k.guards).toEqual({ agentNetwork: 'deny' });
    expect(AO.withoutOff({ agentPushBlock: { enabled: true } })).toEqual({ agentPushBlock: { enabled: true } });
    expect(AO.withoutOff(null)).toBeNull();
  });
});

describe('settings set', () => {
  it('refuses each of the six whatever the value (the rows are read only) and lets every other key through', () => {
    for (const x of AO.ALWAYS_ON) {
      const r = AO.refusal(x.key, 'rs');
      expect(r).toContain(`${x.key} is always on`);
      expect(r).toContain('Nothing was changed');
      expect(r).toContain('rs doctor');
    }
    expect(AO.refusal('guards.agentNetwork')).toBeNull();
  });

  it('the six settings rows are read only, so the board and settings show no dead switch', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    for (const key of AO.KEYS) expect(R.rowFor(key)?.edit, key).toBe('read');
  });
});

describe('doctor (acceptance 2)', () => {
  it('gives one INFO line naming every key a config still sets off, and none when nothing is off', () => {
    const line = AO.infoLine(allOff(), 'rs');
    expect(line.status).toBe('INFO');
    for (const key of AO.KEYS) expect(line.message).toContain(key);
    expect(line.message).toContain('always on');
    expect(AO.infoLine({ controlFiles: { fingerprint: false } }, 'rs').message).toMatch(/^controlFiles\.fingerprint is set off .*this guard is always on/);
    expect(AO.infoLine({}, 'rs')).toBeNull();
  });
});

describe('agentPushBlock.enabled (acceptance 1)', () => {
  it('enabledIn is true with the key set off, so fill, start, resume and prepare-track install the block', () => {
    expect(APB.enabledIn({ agentPushBlock: { enabled: false } })).toBe(true);
    expect(APB.enabledIn({})).toBe(true);
  });
});

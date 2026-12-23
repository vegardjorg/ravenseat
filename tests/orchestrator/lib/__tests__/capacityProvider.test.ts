// =============================================================
// capacityProvider.test.ts: capacity.providerCommand & multi-account terms warning (HL-0 & SEAM-5).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const CP = require('../../../../plugin/scripts/orchestrator/lib/capacityProvider.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
/* eslint-enable @typescript-eslint/no-require-imports */

describe('lib/capacityProvider.js (SEAM-5)', () => {
  it('validates argv-only config and parses ravenseat.capacity.v1 slots and throttleUntil', () => {
    expect(CP.setupProblems({ providerCommand: 'node cap.mjs' })).toEqual([expect.stringContaining('argv list')]);
    expect(CP.setupProblems({ providerCommand: ['node', 'cap.mjs'], providerTimeoutSec: 10 })).toEqual([]);

    const script =
      "console.log(JSON.stringify({schema:'ravenseat.capacity.v1',availableSlots:2,utilizationPct:74,note:(process.env.RAVENSEAT_CLOUD_TOKEN??'clean')}));";
    const cfg = { capacity: { providerCommand: [process.execPath, '-e', script], providerTimeoutSec: 10 } };
    const res = CL.capacityThroughClient(cfg, {
      client: 'claude',
      activeCount: 1,
      envFrom: { ...process.env, RAVENSEAT_CLOUD_TOKEN: 'secret' },
    });
    expect(res.ok).toBe(true);
    expect(res.cap.limit).toBe(2);
    expect(res.cap.message).toContain('utilization=74%');
    expect(res.cap.message).toContain('clean');
  });

  it('fails open on bad JSON, non-zero exit and timeout', () => {
    const bad = CP.readCapacityProvider({ capacity: { providerCommand: [process.execPath, '-e', "console.log('not json')"], providerTimeoutSec: 5 } });
    expect(bad.enabled).toBe(true);
    expect(bad.ok).toBe(false);
    expect(bad.cap).toBeNull();

    const slow = CP.readCapacityProvider({ capacity: { providerCommand: [process.execPath, '-e', 'setTimeout(()=>{},60000)'], providerTimeoutSec: 1 } });
    expect(slow.ok).toBe(false);
    expect(slow.error).toContain('timed out');
  }, 15_000);

  it('takes the tracks started since it was asked off its limit (asked before the queue lock)', () => {
    expect(CP.limitNow(3, 2, 2)).toBe(3);
    expect(CP.limitNow(3, 2, 4)).toBe(1);
    expect(CP.limitNow(1, 0, 4)).toBe(0);
    expect(CP.limitNow(3, 4, 2)).toBe(3);
    expect(CP.limitNow(null, 0, 4)).toBeNull();
  });

  it('says one line when it failed, and when it was set but not asked', () => {
    const now = { configured: true, askedActive: 1, active: 2 };
    expect(CP.answerNow({ enabled: true, ok: true, cap: { limit: 3, message: 'Capacity provider: availableSlots=3' } }, now)).toEqual({ limit: 2, message: 'Capacity provider: availableSlots=3' });
    expect(CP.answerNow({ enabled: true, ok: false, error: 'it broke', cap: null }, now)).toEqual({ limit: null, message: '(Capacity provider failed: it broke)' });
    expect(CP.answerNow(null, now)).toEqual({ limit: null, message: '(Capacity provider not asked, so its limit does not count in this fill. The next fill asks it.)' });
    expect(CP.answerNow(null, { ...now, configured: false })).toEqual({ limit: null, message: null });
  });

  it('emits multi-account terms warning when launcher or capacity provider is configured, downgrading on acknowledge', () => {
    expect(CP.multiAccountTermsWarning({})).toBeNull();
    const w = CP.multiAccountTermsWarning({ tracks: { launch: ['node', 'x.mjs'] } });
    expect(w.status).toBe('WARN');
    expect(w.message).toMatch(/terms of service/i);
    const ack = CP.multiAccountTermsWarning({
      tracks: { launch: ['node', 'x.mjs'] },
      capacity: { acknowledgeMultiAccountTerms: true },
    });
    expect(ack.status).toBe('INFO');
  });
});

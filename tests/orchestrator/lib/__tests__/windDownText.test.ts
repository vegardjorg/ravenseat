// =============================================================
// windDownText.test.ts: HANDOVER-LOG-RETIRE-1, the wind-down note (lib/logic/guards.js windDownGuard) points at
// handover.json (`ravenseat handover rule|note`), never at the retired free-text note handover-ongoing.md.
// Pure logic, no process. Green once the track's WIRE lines for guards.js are applied on the base branch.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  windDownGuard: (
    m: Record<string, unknown> | null,
    now?: number,
    o?: { off?: boolean },
  ) => { active: boolean; stop: boolean; message?: string };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-17T12:00:00Z');
const cursor = {
  session: 'queue A',
  updated: new Date(NOW - 5 * 60_000).toISOString(),
  event: 'pulse',
  windDown: { from: '2026-12-17 11:50', context: 360_000 },
};

describe('wind-down note names handover.json, not the retired note', () => {
  it('the message asks for handover rule|note and names handover.json', () => {
    const r = L.windDownGuard(cursor, NOW, { off: false });
    expect(r.stop).toBe(true);
    expect(r.message).toContain('handover rule|note');
    expect(r.message).toContain('handover.json');
  });

  it('the message never names handover-ongoing.md or "the handover note"', () => {
    const m = L.windDownGuard(cursor, NOW, { off: false }).message ?? '';
    expect(m).not.toContain('handover-ongoing');
    expect(m).not.toMatch(/the handover note/);
  });
});

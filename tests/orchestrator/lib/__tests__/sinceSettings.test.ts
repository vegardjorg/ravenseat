// =============================================================
// sinceSettings.test.ts: "Since you left" (roadmap 3e AW-2). Its two settings are gone since SETTINGS-CUT-A (the band is
// always on, last-seen by default).
//
// Locks: "Decided" (queueDecisions.decidedToday) takes a window start instead of local midnight (AW-8).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

describe('Decided takes the window (AW-8)', () => {
  const now = Date.parse('2026-11-22T07:00:00.000Z');
  const queue = {
    tasks: [{ id: 'EX-1', approved: '2026-11-21T22:00:00.000Z' }],
    resolutions: { Q1: { time: '2026-11-21T23:30:00.000Z', answer: 'yes', by: 'owner' } },
  };

  it('from a window start, last night counts', () => {
    const list = DEC.decidedToday(queue, { now, from: Date.parse('2026-11-21T21:00:00.000Z') });
    expect(list.map((d: { id: string }) => d.id)).toEqual(['Q1', 'EX-1']);
  });

  it('without one, it is still today from local midnight', () => {
    const list = DEC.decidedToday(queue, { now: Date.parse('2026-11-22T23:00:00.000Z') });
    expect(list).toEqual([]);
  });
});

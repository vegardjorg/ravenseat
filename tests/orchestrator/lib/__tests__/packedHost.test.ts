// =============================================================
// packedHost.test.ts: shared O(N)-indexed batch-packed host resolver (SEC-LOGIC-ROUND3-1).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const { buildPackedIndex, packedHost } = require('../../../../plugin/scripts/orchestrator/lib/logic/packedHost');
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems');

describe('packedHost (SEC-LOGIC-ROUND3-1)', () => {
  it('resolves via merged_from first, supports chained packing, and is cycle-safe', () => {
    const tasks = [
      { id: 'INSP-1', status: 'cancelled' },
      { id: 'BATCH-1', status: 'cancelled', merged_from: ['INSP-1'] },
      { id: 'BATCH-2', status: 'done', merged_from: ['BATCH-1'] },
    ];
    const idx = buildPackedIndex(tasks);
    expect(packedHost(tasks[0], tasks, null, idx)).toMatchObject({ id: 'BATCH-2', status: 'done' });

    // Cycle-safe: never infinite-loops on mutual remarks.
    const cyclic = [
      { id: 'A-1', status: 'cancelled', remarks: 'Packed into B-2' },
      { id: 'B-2', status: 'cancelled', remarks: 'Packed into A-1' },
    ];
    expect(packedHost(cyclic[0], cyclic)?.id).toBe('B-2');
  });

  it('ignores stuckSweep dependency remarks, reads newest remark first, and handles mixed/underscore/dot IDs while rejecting prose', () => {
    const tasks = [
      { id: 'Auth-S1', status: 'done' },
      { id: 'KS_S42', status: 'running' },
      { id: 'BATCH.S1', status: 'done' },
      { id: 'cicd-RV115', status: 'done' },
      { id: 'GATE-9', status: 'cancelled', remarks: ['stuck sweep: dependency packed into Auth-S1', 'Manually cancelled'] },
      { id: 'GATE-10', status: 'cancelled', remarks: ['Merged into Auth-S1', 'Packed into KS_S42'] },
      { id: 'GATE-11', status: 'cancelled', remarks: 'Merged into BATCH.S1' },
      { id: 'GATE-12', status: 'cancelled', remarks: 'Packed into cicd-RV115' },
      { id: 'GATE-13', status: 'cancelled', remarks: 'merged into phase-2 of rollout' },
    ];
    const idx = buildPackedIndex(tasks);
    expect(packedHost(tasks[4], tasks, null, idx)).toBeNull();
    expect(packedHost(tasks[5], tasks, null, idx)?.id).toBe('KS_S42');
    expect(packedHost(tasks[6], tasks, null, idx)?.id).toBe('BATCH.S1');
    expect(packedHost(tasks[7], tasks, null, idx)?.id).toBe('cicd-RV115');
    expect(packedHost(tasks[8], tasks, null, idx)).toBeNull();
  });

  it('refuses a resolved host whose merged_from array explicitly omits the cancelled task', () => {
    const tasks = [
      { id: 'GATE-1', status: 'cancelled', remarks: 'Packed into BATCH-5' },
      { id: 'BATCH-5', status: 'done', merged_from: ['OTHER-1', 'OTHER-2'] },
    ];
    expect(packedHost(tasks[0], tasks)).toBeNull();
  });
});

describe('openRestTask incoming cap guard (SEC-LOGIC-ROUND3-1)', () => {
  it('does not bypass MAX_REST_ITEMS when an open review-rest task has 0 parsed items and incoming exceeds cap', () => {
    const source = { id: 'T-1', project: 'p1', domain: 'd1' };
    const rest = { id: 'RV-1', status: 'waiting', labels: [RI.REST_LABEL], project: 'p1', domain: 'd1', mission: 'empty', bonus: [] };
    expect(RI.openRestTask([rest], source, RI.MAX_REST_ITEMS + 1)).toBeNull();
    expect(RI.openRestTask([rest], source, RI.MAX_REST_ITEMS)).toBe(rest);
  });
});

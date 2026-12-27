// =============================================================
// autoReceiveStart.test.ts: the end of a builder starts no detached receive on a host that ends a run with its command
// (AGY-WAIT-FOREGROUND-1). The rules of the automatic receive itself are in hookTimeAutoReceive.test.ts; the pulse on such
// a host is in __tests__/waitModeFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const AR = require('../../../../plugin/scripts/orchestrator/lib/autoReceiveStart.js');
/* eslint-enable @typescript-eslint/no-require-imports */

describe('AGY-WAIT-FOREGROUND-1: the end of a builder', () => {
  const deps = (runsEnd: boolean, started: unknown[]) => ({
    mode: () => 'safe',
    runsEnd: () => runsEnd,
    queue: () => ({ tasks: [{ id: 'T1', status: 'running' }] }),
    report: () => ({ text: 'RESULT status=DONE gates=OK', folder: path.join('/s', 'T1') }),
    lockHeld: () => false,
    receiving: () => [],
    held: () => false,
    start: (x: unknown) => started.push(x),
  });

  it('starts no receive on such a host, and one on every other', () => {
    const started: unknown[] = [];
    const record = { done: true, task_id: 'T1' };
    expect(AR.autoReceiveFromRun(record, { deps: deps(true, started) })).toEqual({
      start: false,
      started: false,
      reason: 'this host ends a run when the command that started it ends, so the orchestrator runs receive',
    });
    expect(started).toEqual([]);
    expect(AR.autoReceiveFromRun(record, { deps: deps(false, started) }).started).toBe(true);
    expect(started).toHaveLength(1);
  });
});

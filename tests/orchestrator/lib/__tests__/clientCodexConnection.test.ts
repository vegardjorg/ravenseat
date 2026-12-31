// =============================================================
// clientCodexConnection.test.ts: the readiness data in lib/clients/codex/index.js (CX-INT-1).
//
// Locks: the adapter stays inert: capabilities hooks false, no `hooks` export the core could pick up, every readiness
// flag false except execEventsVerified (CXW-2).
// Pure and offline.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');

describe('the Codex adapter readiness', () => {
  const codex = CL.clientFor('codex');

  it('stays inert: no hooks capability or export, every readiness flag except execEventsVerified false, never an agent', () => {
    expect(codex.capabilities.hooks).toBe(false);
    expect(CL.runsAsAgent('codex')).toBe(false);
    expect((codex as Record<string, unknown>).hooks).toBeUndefined();
    // CXW-2: execEventsVerified is the one flag a recorded real run (codex-cli 0.179.0) turned true.
    expect(Object.entries(codex.readiness).filter(([, v]) => v !== false)).toEqual([['execEventsVerified', true]]);
    expect(Object.isFrozen(codex.readiness)).toBe(true);
  });
});

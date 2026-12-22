// =============================================================
// clientCodexConnection.test.ts: the connection overlay and the readiness data in lib/clients/codex/index.js (CX-INT-1).
// Ported from plans/codex-adapter-prototype/test/connection.test.cjs (connection part); the prototype's second adapter
// (createAdapter with native and exec dispatch) was not moved, see track-result of CX-INT-1.
//
// Locks: (1) the overlay picks the host for a task without a client, reads data without a client as the registry's
// default client whatever the host is, throws on an unknown id, and never changes the registry; (2) dispatching a
// Codex task through it gives today's read-only command (CX-0b unchanged); (3) the adapter stays inert: capabilities
// hooks false, no `hooks` export the core could pick up, every readiness flag false except execEventsVerified (CXW-2); (4) handleHook reaches the codec.
// Pure and offline.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');

const fixture = () =>
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'fixtures', 'clients', 'codex', 'descriptor.json'), 'utf8'));

describe('the Codex connection overlay', () => {
  const codex = CL.clientFor('codex');

  it('chooses the host for a task without a client and keeps old data on the default client', () => {
    const before = CL.clientFor();
    const c = codex.createConnection({ registry: CL });
    expect(c.host()).toBe(codex);
    expect(c.worker()).toBe(codex);
    expect(c.worker('')).toBe(codex);
    expect(c.source()).toBe(before);
    expect(c.source('codex')).toBe(codex);
    expect(CL.clientFor()).toBe(before);
    expect(() => c.worker('typo')).toThrow(/Unknown client/);
    expect(Object.isFrozen(c)).toBe(true);
  });

  it('takes another host and refuses an unknown host or a missing registry', () => {
    const def = CL.clientFor();
    const c = codex.createConnection({ registry: CL, host: def.id });
    expect(c.host()).toBe(def);
    expect(c.worker()).toBe(def);
    expect(c.worker('codex')).toBe(codex);
    expect(() => codex.createConnection({ registry: CL, host: 'typo' })).toThrow(/Unknown client/);
    expect(() => codex.createConnection({})).toThrow(/registry/);
    expect(() => codex.createConnection()).toThrow(/registry/);
  });

  it('dispatches a Codex task as today: the read-only command to run by hand', () => {
    const d = fixture();
    const c = codex.createConnection({ registry: CL });
    expect(c.dispatch(d)).toEqual(codex.dispatch(d));
    expect(c.dispatch(d).sandbox).toBe('read-only');
  });

  it('stays inert: no hooks capability or export, every readiness flag except execEventsVerified false, never an agent', () => {
    expect(codex.capabilities.hooks).toBe(false);
    expect(codex.readOnlyOnly).toBe(true);
    expect(CL.runsAsAgent('codex')).toBe(false);
    expect((codex as Record<string, unknown>).hooks).toBeUndefined();
    // CXW-2: execEventsVerified is the one flag a recorded real run (codex-cli 0.179.0) turned true.
    expect(Object.entries(codex.readiness).filter(([, v]) => v !== false)).toEqual([['execEventsVerified', true]]);
    expect(Object.isFrozen(codex.readiness)).toBe(true);
  });

  it('hands a hook payload to the codec', async () => {
    const c = codex.createConnection({ registry: CL });
    const raw = { hook_event_name: 'Stop', session_id: 's1', cwd: path.resolve(__dirname) };
    const runContext = { client: 'codex', session: 's1', role: 'orchestrator' };
    await expect(c.handleHook(raw, { runContext, policy: () => ({ kind: 'pass' }) })).resolves.toEqual({});
    await expect(c.handleHook({}, { runContext, policy: () => ({ kind: 'pass' }) })).rejects.toThrow(/hook_event_name/);
  });
});

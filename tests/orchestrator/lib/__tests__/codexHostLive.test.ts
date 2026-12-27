// =============================================================
// codexHostLive.test.ts: what the live round of 27.12 (codex-cli 0.179.0 alone, full access, no Claude Code and no Antigravity on
// the PATH) decided in the registry (SELF-LIVE-CODEX). No process, no codex. That `fill` itself starts a Codex builder under a
// Codex host is in ../../__tests__/clientRunner.e2e.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import CL from '../../../../plugin/scripts/orchestrator/lib/clients/index.js';

const NOBODY = { env: {}, previous: null, above: () => ({ clients: [], complete: true }), marker: () => null };

describe('Codex after its live round', () => {
  it('leads the queue: it is a host, and a takeover with --host codex records it', () => {
    expect(CL.hostIds()).toContain('codex');
    expect(CL.host('codex').id).toBe('codex');
    expect(CL.cursorHost({ ...NOBODY, flag: 'codex' })).toBe('codex');
  });

  it('a task that names no client is its own, run as a command and never as an agent of the session', () => {
    expect(CL.worker(null, 'codex').id).toBe('codex');
    expect(CL.runsAsAgent(null, 'codex')).toBe(false);
    expect(CL.runsAsAgent('claude', 'codex')).toBe(false);
  });

  it('is never recorded without being named: a new session with no flag is the default client', () => {
    expect(CL.cursorHost(NOBODY)).toBe('claude');
  });
});

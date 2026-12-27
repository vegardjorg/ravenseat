// =============================================================
// antigravityHostLive.test.ts: what the live round of 27.12 (agy 1.6.4 alone, full access, no Claude Code and no Codex on the
// PATH) decided in the registry and the adapter (SELF-LIVE-AGY). No process, no agy.
// =============================================================
import { describe, expect, it } from 'vitest';
import CL from '../../../../plugin/scripts/orchestrator/lib/clients/index.js';

const NOBODY = { env: {}, previous: null, above: () => ({ clients: [], complete: true }), marker: () => null };

describe('Antigravity after its live round', () => {
  it('leads the queue: it is a host, and a takeover with --host antigravity records it', () => {
    expect(CL.hostIds()).toContain('antigravity');
    expect(CL.host('antigravity').id).toBe('antigravity');
    expect(CL.cursorHost({ ...NOBODY, flag: 'antigravity' })).toBe('antigravity');
  });

  it('a task that names no client is its own, run as a command and never as an agent of the session', () => {
    expect(CL.worker(null, 'antigravity').id).toBe('antigravity');
    expect(CL.runsAsAgent(null, 'antigravity')).toBe(false);
    expect(CL.runsAsAgent('claude', 'antigravity')).toBe(false);
  });

  it('is never recorded without being named: a new session with no flag is the default client', () => {
    expect(CL.cursorHost(NOBODY)).toBe('claude');
  });

  it('what the round showed is true in readiness, and what it did not show stays false', () => {
    const r = CL.clientFor('antigravity').readiness;
    expect(r).toMatchObject({ writingWorkerVerified: true, subagentHookInheritanceVerified: true });
    expect(r.automaticWakeupVerified).toBe(false); // headless only: `ravenseat wait` still prints how to wake the session
  });

  it('a takeover says in one line which guards are not there: without hooks, with them, and when that cannot be read', () => {
    const say = (hooks: boolean | null) => CL.clientFor('antigravity').takeoverLines({ hooks });
    const GAP = /no hook that checks file writes, shell commands or reads of private files\.$/;
    expect(say(false)).toEqual([expect.stringMatching(/hooks are not set up for Antigravity here\. This session and its builders have /)]);
    expect(say(true)).toEqual([expect.stringMatching(/^Good to know: Ravenseat's hooks reach a builder only when its worktree has \.agents too/)]);
    expect(say(null)).toEqual([expect.stringMatching(/could not be read\. They reach a builder only when/)]);
    for (const hooks of [false, true, null]) expect(say(hooks)[0]).toMatch(GAP);
  });

  it('the start of a builder says when the hooks apply in its worktree', () => {
    expect(CL.clientFor('antigravity').builder.startNote).toMatch(/hooks apply in its worktree only when .*\.agents/);
  });
});

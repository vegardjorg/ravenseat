// =============================================================
// hostAuditFix.test.ts (HOST-AUDIT-FIX-1): under a non-Claude host (RAVENSEAT_HOST) the Claude hooks read their own
// transcripts as Claude, a Claude mission keeps the Claude addendum, contextGuard never calls hook answers a client does
// not declare, and a fix round never continues an agent whose session it cannot read. No process here; the hook entries
// are run in costLink.test.ts.
// =============================================================
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyser } from '../../../../plugin/scripts/orchestrator/hook-time.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const ORCH = '../../../../plugin/scripts/orchestrator';
const CG = require(`${ORCH}/lib/contextGuard.js`);
const FR = require(`${ORCH}/lib/fixRound.js`);
const MT = require(`${ORCH}/missionText.js`);
const C = require(`${ORCH}/lib/clients/index.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

const SAVED = process.env.RAVENSEAT_HOST;
const host = (id: string | undefined) => {
  if (id === undefined) delete process.env.RAVENSEAT_HOST;
  else process.env.RAVENSEAT_HOST = id;
};
afterEach(() => host(SAVED));

const TRANSCRIPT = [
  { type: 'user', timestamp: '2026-12-22T10:00:00.000Z', message: { role: 'user', content: 'You are track T-1. Read prompt-T-1.md' } },
  {
    type: 'assistant',
    timestamp: '2026-12-22T10:00:05.000Z',
    message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 2000 }, content: [{ type: 'text', text: 'ok' }] },
  },
]
  .map((r) => JSON.stringify(r))
  .join('\n');

const HOSTS = ['codex', 'antigravity', 'nope'];

describe('a Claude hook under a non-Claude host', () => {
  it.each(HOSTS)('host %s: the done row keeps its track, tokens and cost', (id) => {
    host('claude');
    const own = analyser(TRANSCRIPT);
    expect(own.track).toBe('T-1');
    expect(own.cost_usd).toBeGreaterThan(0);
    host(id);
    expect(analyser(TRANSCRIPT)).toEqual(own);
  });
});

describe('a Claude mission under a non-Claude host', () => {
  const template = '## Common protocol\n<CLIENT_CONTEXT_CAP>\n<READ_ALSO>\n<OWNERSHIP>\n';
  it.each(HOSTS)('host %s: no addendum given is the Claude addendum, never the host text', (id) => {
    const claude = MT.makeQueueCommon(template, '/s', {}, C.worker('claude').missionAddendum);
    host(id);
    expect(MT.makeQueueCommon(template, '/s')).toBe(claude);
    expect(claude).not.toContain('<CLIENT_');
  });

  it('a Codex task still gets the Codex addendum under the Claude host', () => {
    host('claude');
    const codex = MT.makeQueueCommon(template, '/s', {}, C.worker('codex').missionAddendum);
    expect(codex).not.toBe(MT.makeQueueCommon(template, '/s'));
  });
});

describe('contextGuard with a client whose hooks are not declared (capabilities.hooks false)', () => {
  it.each(['antigravity', 'codex'])('%s: the plain form, no throw', (id) => {
    const client = C.clientFor(id);
    const gate = { agentType: [...CG.TRACK_AGENT_TYPES][0], commits: 0, hasEndLine: false, alreadyBlocked: false };
    expect(CG.assessEndGate({ ...gate, client })).toEqual({ decision: 'block', reason: CG.END_REASON });
    expect(CG.hookOutput({ action: 'stop', limit: 400_000 }, { n: 450_000, orchestrator: true, client })).toMatchObject({ decision: 'block' });
  });
});

describe('a fix round whose agent session cannot be read', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const base = {
    reason: 'fix',
    agent: { agent: 'a0', track: 'A', lastMs: now - 60_000, stopped: true, killed: false, context: 1000 },
    transcript: { path: path.join('root', 's1', 'subagents', 'agent-a0.jsonl'), mtimeMs: now - 60_000 },
    orchestratorSession: 's1',
    worktree: 'wt/queue-A',
    canContinue: true,
    cloud: false,
    newAgent: false,
    setup: { continueWithinMin: 60, continueMaxContextK: 200 },
    now,
  };
  it('starts a new agent instead of skipping the same-session check', () => {
    host('claude');
    expect(FR.continuation(base).mode).toBe('continue');
    host('codex');
    expect(FR.continuation(base)).toMatchObject({ mode: 'new', why: expect.stringContaining('session could not be read') });
  });
  it('a Claude host whose transcript path names no session starts a new agent too', () => {
    host('claude');
    const loose = { ...base, transcript: { ...base.transcript, path: path.join('root', 's1', 'agent-a0.jsonl') } };
    expect(FR.continuation(loose)).toMatchObject({ mode: 'new', why: expect.stringContaining('session could not be read') });
    // Without an orchestrator session to compare with, the rule does not apply.
    expect(FR.continuation({ ...loose, orchestratorSession: null }).mode).toBe('continue');
  });
});

// =============================================================
// clientAdapterGuards.test.ts: the hook readers and answer builders with a client that has no transcript reader or
// no hook answers (Codex today, a bare adapter), AUDIT-1812E-AFTER-1 (1). They skip cleanly instead of throwing; the
// push guard's judge still refuses (fail closed). Pure: no process, no files.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const CG = require('../../../../plugin/scripts/orchestrator/lib/contextGuard.js');
const TG = require('../../../../plugin/scripts/orchestrator/lib/trackGuard.js');
const UHP = require('../../../../plugin/scripts/orchestrator/lib/userHookPowers.js');
const { clientFor } = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const ROW = JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 10 }, content: [{ type: 'text', text: 'RESULT status=DONE' }] } });
const bare = { id: 'bare' };

describe('client adapter guards: no transcript reader, no hook answers (AUDIT-1812E-AFTER-1)', () => {
  for (const [name, client] of [['codex', clientFor('codex')], ['bare', bare]] as const) {
    it(`${name}: the transcript readers give their empty answer, never throw`, () => {
      expect(CG.lastOrchestratorCall(ROW, { client })).toBeNull();
      expect(CG.countCompactions(ROW, { client })).toBe(0);
      expect(CG.countTurns(ROW, 'm0', { client })).toEqual({ n: 0, last: 'm0' });
      expect(CG.hasEndLine({ text: ROW, client })).toBe(false);
      expect(CG.hasEndLine({ lastMessage: 'RESULT status=DONE', client })).toBe(true);
      expect(TG.lastContext(ROW, { client })).toBeNull();
    });

    it(`${name}: the answer builders give a plain answer, never throw`, () => {
      const out = CG.hookOutput({ action: 'compact', setWindDown: false }, { client, n: 300_000, orchestrator: true });
      expect(out).toEqual(expect.any(Object));
      expect(CG.pauseAdvice({ prompt: 'pause', n: 999_999, orchestrator: true, client })).toEqual(expect.objectContaining({ additionalContext: expect.any(String) }));
    });

    it(`${name}: the push judge refuses without a hook reader (fail closed)`, async () => {
      const r = await UHP.decideWithGuard('git push origin main', { root: process.cwd(), client });
      expect(r).toEqual({ decision: 'deny', reason: expect.stringContaining('no hook reader') });
    });
  }

  it('bare client: the fallback shapes (block keeps its decision; message and context are empty)', () => {
    const stop = CG.hookOutput({ action: 'stop', setWindDown: false, limit: 300_000 }, { client: bare, n: 400_000, orchestrator: false });
    expect(stop).toEqual({ decision: 'block', reason: expect.stringContaining('tokens') });
    // compact = ownerMessage + promptContext: both fall back to {}.
    expect(CG.hookOutput({ action: 'compact', setWindDown: false }, { client: bare, n: 300_000, orchestrator: true })).toEqual({});
    expect(CG.pauseAdvice({ prompt: 'pause', n: 999_999, orchestrator: true, client: bare })).toEqual({ additionalContext: expect.any(String) });
  });

  it('the default client still reads the same rows', () => {
    expect(CG.countTurns(ROW).n).toBe(1);
    expect(CG.hasEndLine({ text: ROW })).toBe(true);
  });
});

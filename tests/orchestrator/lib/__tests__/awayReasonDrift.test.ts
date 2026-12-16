// awayReasonDrift.test.ts: the away deny's reason (lib/approvalAsk.js awayReason, through forMode) keeps its own copy of
// the board-key pattern; lib/awayMode.js holdsSecret checks the result, so a key form the copy misses gives the
// rule-only text instead of the key (AUTO-2b-RV1). Pure: no process, no file.
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js');

const deny = (reason: string) => AA.forMode({ decision: 'ask', rule: 'override-flag', reason }, 'default', { away: { id: 'ask-1' } }).reason as string;
const KEY = 'fake0123456789abcdefKEY';

describe('approvalAsk awayReason: the board key never reaches the away deny text', () => {
  it('a header value and a key link are redacted; the rest of the reason stays', () => {
    for (const line of [`curl -H "X-Queue-Key: ${KEY}" http://localhost/api`, `open http://localhost:2077/#key=${KEY}`]) {
      const r = deny(`\`${line}\` is an override of a merge stop.`);
      expect(r).not.toContain(KEY);
      expect(r).toContain('[REDACTED:board-key]');
      expect(r).toContain('an override of a merge stop');
    }
  });

  it('a key form the copy does not replace but holdsSecret flags gives the rule name only', () => {
    // The copy needs a value after the header name; awayMode's BOARD_KEY flags the name alone.
    const reason = 'the next call sends x-queue-key';
    expect(AW.holdsSecret(reason)).toBe(true);
    const r = deny(reason);
    expect(r).toMatch(/rule override-flag\); its reason is left out here/);
    expect(r).not.toContain('the next call sends');
  });

  it('a reason without a key or secret is kept as it is', () => {
    expect(deny('Merge X past the stop.')).toContain('Merge X past the stop.');
  });
});

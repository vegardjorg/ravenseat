// =============================================================
// deliveryRouteLine.test.ts: receive's line for a delivery's open findings (lib/findingLine.js deliveryRouteLine,
// ERR-ROUTE-2, built on lib/errorRoute.js deliveryRoute).
//
// Locks: (1) code-kind fix-round findings give one ACTION line with the ready `resume <id> --reason fix`, no owner
// question; (2) an architecture finding (or the [security-design] tag) gives one OWNER CALL line with a recommendation and
// no resume command to run; (3) errorRoute.mode 'ask' always gives the owner call; (4) no fix-round findings, a deferred
// or closed one, or an open blocker give no line. Pure: no process, no file.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js') as {
  deliveryRouteLine: (o: object, x?: { cfg?: object; cli?: string }) => string | null;
};

const item = (x: object) => ({ key: 'r#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: 'correctness', text: 'Drops the error.', status: 'open', ...x });
const task = (items: object[], extra: object = {}) => ({ id: 'A', status: 'review', review_items: items, ...extra });

describe('deliveryRouteLine', () => {
  it('code findings: the ready resume line under ACTION, no owner question', () => {
    const line = FL.deliveryRouteLine(task([item({})]), { cli: 'rs' });
    expect(line).toBe('ACTION A: the open findings are code (errorRoute auto): a fix round, no owner question. Next: rs resume A --reason fix');
  });

  it('an architecture finding or a [security-design] tag: one owner call with a recommendation', () => {
    const arch = FL.deliveryRouteLine(task([item({}), item({ code: 'M2', class: 'architecture' })]));
    expect(arch).toMatch(/^OWNER CALL A: an open finding needs the owner's call \(code, architecture\)\. Recommend: /);
    expect(arch).not.toContain('Next:');
    const tagged = FL.deliveryRouteLine(task([item({ text: '[security-design] Lets the guard allow a push.' })]));
    expect(tagged).toContain('(security-design)');
  });

  it("mode 'ask': the owner call, even for code findings", () => {
    expect(FL.deliveryRouteLine(task([item({})]), { cfg: { errorRoute: { mode: 'ask' } } })).toMatch(/^OWNER CALL A:/);
  });

  it('no line without fix-round findings or while a blocker is open', () => {
    expect(FL.deliveryRouteLine(task([]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({ mark: 'defer', severity: 'L' })]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({ status: 'closed' })]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({})], { blocks: [{ code: 'gate-red', from: 'x' }] }))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({})], { blocks: [{ code: 'gate-red', from: 'x', to: 'y' }] }))).toMatch(/^ACTION A:/);
    expect(FL.deliveryRouteLine(null as unknown as object)).toBeNull();
  });
});

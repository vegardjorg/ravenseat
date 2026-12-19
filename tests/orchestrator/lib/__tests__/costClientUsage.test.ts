// =============================================================
// costClientUsage.test.ts: a launched Codex or Antigravity run records its token use on the attempt (CLIENT-EVENTS-1,
// attempts[].usage { input, output, cached, source: 'client-events' }). The cost views show those token counts, and
// still no $ figure, since there is no price source for these models (lib/costMeasures.js recordedUsage,
// notMeasuredText, measuredQueue, notMeasuredLine; cli/tracks.mjs measurementLine; logic/monitor.js infoView).
// Pure logic: no process is started.
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const M = require('../../../../plugin/scripts/orchestrator/lib/queueLogic');

const usage = (input: number, output: number, cached: number | null = null) => ({ input, output, cached, source: 'client-events' });
const task = (o: Record<string, unknown>) => ({ id: 'X', class: 'K', status: 'done', client: 'codex', ...o });

describe('recordedUsage: the token use the attempts recorded', () => {
  it('sums the attempts with client-events usage, cached only where known', () => {
    const t = task({ attempts: [{ usage: usage(1000, 200, 600) }, { state: 'ended' }, { usage: usage(500, 100) }] });
    expect(C.recordedUsage(t)).toEqual({ input: 1500, output: 300, cached: 600, attempts: 2 });
  });

  it('is null without attempts, without usage, or with usage that is not whole counts', () => {
    expect(C.recordedUsage(task({}))).toBeNull();
    expect(C.recordedUsage(task({ attempts: [{}] }))).toBeNull();
    expect(C.recordedUsage(task({ attempts: [{ usage: { input: -1, output: 2, source: 'client-events' } }] }))).toBeNull();
    expect(C.recordedUsage(task({ attempts: [{ usage: { input: 1, output: 2, source: 'other' } }] }))).toBeNull();
    expect(C.recordedUsage(null)).toBeNull();
  });
});

describe('cost views: recorded tokens, never a $ figure', () => {
  const t = task({ attempts: [{ usage: usage(12345, 678, 9000) }], cost: { usd: 0, agents: [] } });

  it('notMeasuredText names the token counts and keeps no $', () => {
    const text = C.notMeasuredText('codex', C.recordedUsage(t));
    expect(text).toContain('12,345 input');
    expect(text).toContain('9,000 cached');
    expect(text).toContain('678 output');
    expect(text).toContain('not measured');
    expect(text).not.toContain('$');
    expect(C.notMeasuredText('codex')).toBe('not measured (client codex reports no token use)');
  });

  it('measurementLine shows the tokens and no $', async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const line = T.measurementLine(t);
    expect(line).toContain('12,345 input');
    expect(line).toContain('678 output');
    expect(line).not.toContain('$');
  });

  it('info shows the tokens on the cost line and no $', () => {
    const lines = M.infoView(t).join('\n');
    expect(lines).toMatch(/cost: .*12,345 input/);
    expect(lines).not.toContain('$');
  });

  it('measuredQueue lists the usage and notMeasuredLine sums the tokens', () => {
    const { notMeasured } = C.measuredQueue({ tasks: [t, task({ id: 'Y' })] });
    expect(notMeasured.map((x: { usage: unknown }) => x.usage)).toEqual([{ input: 12345, output: 678, cached: 9000, attempts: 1 }, null]);
    const line = C.notMeasuredLine(notMeasured);
    expect(line).toContain('12,345 input');
    expect(line).toContain('678 output');
    // The only $ is the fixed "never $0": no dollar figure for the recorded tokens.
    expect(line.replace('never $0', '')).not.toContain('$');
  });
});

// =============================================================
// costContext.test.ts: the context-carry view of `ravenseat cost --context` (lib/costContext.js, COST-CTX-1):
//   1. periods split at each compaction, with calls, median input and the first call's input and cache write,
//   2. carry per source (estimated tokens x later calls in the period) and the top 8 ranking,
//   3. the avoidable counts (repeated Read, repeated call and output, OWNER ACK blocks, SILENT pulses),
//   4. the short report stays within about 2,500 characters,
//   5. taskEfficiency's corrected tool calls per task (lib/costMeasures.js, TOKEN-11 bonus).
// The fixture is a small transcript: two compactions, a repeated Read, a SILENT pulse.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CX = require('../../../../plugin/scripts/orchestrator/lib/costContext');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');

const LINES = fs.readFileSync(path.join(__dirname, 'fixtures', 'cost-context', 'session.jsonl'), 'utf8').split('\n');
const flat = () => 0.01;
const r = CX.analyzeContext(LINES, { costUsd: flat });
const src = (name: string) => r.sources.find((s: { source: string }) => s.source === name);

describe('COST-CTX-1 periods', () => {
  it('splits at each compaction and gives calls, median input, first input and first cache write', () => {
    expect(r.totals).toMatchObject({ periods: 3, compactions: 2, calls: 11, results: 8, usd: 0.11 });
    expect(r.periods).toEqual([
      { period: 1, afterCompaction: false, calls: 4, medianInput: 1255, firstInput: 1010, firstCacheWrite: 1000 },
      { period: 2, afterCompaction: true, calls: 5, medianInput: 2023, firstInput: 2003, firstCacheWrite: 2000 },
      { period: 3, afterCompaction: true, calls: 2, medianInput: 511, firstInput: 501, firstCacheWrite: 500 },
    ]);
  });

  it('skips rows before --since', () => {
    const late = CX.analyzeContext(LINES, { since: Date.parse('2026-12-15T11:30:00Z'), costUsd: flat });
    expect(late.totals).toMatchObject({ periods: 1, calls: 2 });
    expect(late.avoidable.repeatedReads).toBe(0);
  });
});

describe('COST-CTX-1 carry', () => {
  it('weighs each result by the later calls in its period and ranks the sources', () => {
    expect(src('Read')).toMatchObject({ results: 3, chars: 420, tokens: 120, carry: 140 });
    expect(src('ravenseat receive')).toMatchObject({ results: 1, chars: 70, tokens: 20, carry: 40 });
    expect(src('other Bash')).toMatchObject({ results: 3, carry: 20 });
    expect(src('ravenseat pulse-check')).toMatchObject({ results: 1, chars: 6, carry: 7 });
    expect(r.sources.map((s: { source: string }) => s.source)).toEqual(['Read', 'ravenseat receive', 'other Bash', 'ravenseat pulse-check']);
    expect(r.totals.carry).toBe(207);
    expect(src('Read').share).toBe(67.6);
  });

  it('names the source of a call', () => {
    expect(CX.sourceOf('Bash', { command: 'node plugin/scripts/orchestrator/queue.mjs merge X' })).toBe('ravenseat merge');
    expect(CX.sourceOf('Bash', { command: 'ravenseat --json show X' })).toBe('ravenseat show');
    expect(CX.sourceOf('Bash', { command: 'ravenseat add --file x.json' })).toBe('ravenseat other');
    expect(CX.sourceOf('Bash', { command: 'npx vitest run' })).toBe('other Bash');
    expect(CX.sourceOf('Grep', {})).toBe('Grep');
  });
});

describe('COST-CTX-1 avoidable', () => {
  it('counts the repeated Read, the repeated call and output, the OWNER ACK block and the SILENT pulse', () => {
    expect(r.avoidable).toMatchObject({ repeatedReads: 1, repeatedOutputs: 1, hookBlocks: 1, silentPulses: 1 });
    expect(r.avoidable.files).toEqual({ '/x/a.js': 2 });
  });
});

describe('COST-CTX-1 report', () => {
  it('prints the top sources and the avoidable counts within about 2,500 characters', () => {
    const text = CX.contextLines(r, { label: 'abc' }).join('\n');
    expect(text).toContain('Top 4 sources by carry');
    expect(text).toContain('Avoidable: same file Read twice in a period 1, same call and output twice 1');
    expect(text).toContain('hook blocks (OWNER ACK/FIRST) 1, pulse-checks with only SILENT 1');
    expect(text).toContain('estimated at chars/3.5');
    expect(text).toContain('0-50k 11x $0.010');
    expect(text.length).toBeLessThanOrEqual(2500);
  });

  it('stays within the cap with many periods and sources', () => {
    const big: string[] = [];
    let n = 0;
    for (let p = 0; p < 30; p++) {
      big.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-15T10:00:00Z' }));
      for (let i = 0; i < 20; i++) {
        n++;
        big.push(JSON.stringify({ type: 'assistant', message: { id: `m${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: `Tool${i}`, input: {} }], usage: { input_tokens: 1, cache_read_input_tokens: 180_000 } } }));
        big.push(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(1000 + i) }] } }));
      }
    }
    const b = CX.analyzeContext(big, { costUsd: flat });
    expect(b.sources).toHaveLength(20);
    const lines = CX.contextLines(b);
    expect(lines.filter((l: string) => /carry .* %\)$/.test(l))).toHaveLength(8);
    expect(lines.join('\n').length).toBeLessThanOrEqual(2500);
  });

  it('stays within the cap in the worst case: all five cost buckets, many sources and every avoidable count', () => {
    const big: string[] = [];
    const ctxK = [10, 60, 110, 160, 260]; // one call in each bucket: 0-50k, 50-100k, 100-150k, 150-200k, 200k+
    let n = 0;
    for (let p = 0; p < 30; p++) {
      big.push(JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-15T10:00:00Z' }));
      for (let i = 0; i < 20; i++) {
        n++;
        const usage = { input_tokens: 1, cache_read_input_tokens: ctxK[i % 5] * 1000 };
        big.push(JSON.stringify({ type: 'assistant', message: { id: `m${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: `LongToolName${i}`, input: {} }], usage } }));
        big.push(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(1000 + i) }] } }));
      }
    }
    const b = CX.analyzeContext(big, { costUsd: flat });
    expect(b.buckets.filter((x: { calls: number }) => x.calls > 0)).toHaveLength(5);
    expect(CX.contextLines(b, { label: 'a-long-session-label-0123456789' }).join('\n').length).toBeLessThanOrEqual(2500);
  });
});

describe('COST-CTX-1 taskEfficiency corrected calls', () => {
  it('sums the failed tool calls of each run and gives median / p90 per class', () => {
    const queue = { tasks: [{ id: 'A', class: 'K', status: 'done' }, { id: 'B', class: 'K', status: 'done' }] };
    const events = [
      { track: 'A', turns: 3, tokens: {}, tools: { Bash: { calls: 5, errors: 2 }, Read: { calls: 4, errors: 1 } } },
      { track: 'A-r1', turns: 1, round: 1, tokens: {}, tools: { Bash: { calls: 1, errors: 1 } } },
      { track: 'B', turns: 2, tokens: {} },
    ];
    const e = C.taskEfficiency({ queue, events });
    expect(e.tasks.find((t: { id: string }) => t.id === 'A').corrected).toBe(4);
    expect(e.classes.K.corrected).toEqual({ median: 2, p90: 4 });
    expect(C.taskEfficiencyLines(e)[1]).toContain('corrected calls 2/4');
  });
});

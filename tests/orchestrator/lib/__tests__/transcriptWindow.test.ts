// COST-BIGFILE-1: lib/transcriptWindow.js windowStart, the byte where a time window starts in a large transcript, so
// `ravenseat cost` reads the tail of a transcript over its size cap instead of skipping it. Small temp files and
// lowered step, probe and byte limits stand in for the 300 MiB cap.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TW = require('../../../../plugin/scripts/orchestrator/lib/transcriptWindow.js');
const TR = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cq-twin-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-01T00:00:00Z');
/** A transcript of `n` rows one second apart (row i at T0 + i s), with `pad` filler characters per row. */
function transcript(name: string, n: number, pad = 40, extra: (i: number) => string | null = () => null): string {
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    const x = extra(i);
    if (x != null) lines.push(x);
    lines.push(JSON.stringify({ type: 'assistant', i, timestamp: new Date(T0 + i * 1000).toISOString(), pad: 'x'.repeat(pad) }));
  }
  const f = path.join(dir, name);
  fs.writeFileSync(f, `${lines.join('\n')}\n`);
  return f;
}
/** The rows from `start` on, as parsed objects (a cut first row would throw here). */
const rowsFrom = (f: string, start: number) => [...TR.readLines(f, { start })].filter(Boolean).map((l: string) => JSON.parse(l));
const small = { stepBytes: 500, probeBytes: 64, probeMax: 4096 };

describe('windowStart (COST-BIGFILE-1)', () => {
  it('a file over the limit gives the rows of the window, not zero, and starts on a whole line', () => {
    const f = transcript('big.jsonl', 1000);
    const size = fs.statSync(f).size;
    const from = T0 + 800 * 1000;
    const w = TW.windowStart(f, from, { maxBytes: size, ...small });
    expect(w.complete).toBe(true);
    expect(w.start).toBeGreaterThan(0);
    expect(w.bytes).toBe(size - w.start);
    const rows = rowsFrom(f, w.start);
    const inWindow = rows.filter((r: { timestamp: string }) => Date.parse(r.timestamp) >= from);
    expect(inWindow.length).toBe(200);
    expect(inWindow[0].i).toBe(800);
    // Only a step's worth of older rows before the window, never the whole file.
    expect(rows.length).toBeLessThan(300);
  });

  it('a read cap smaller than the window starts at the first whole line inside the cap and says it is not complete', () => {
    const f = transcript('capped.jsonl', 1000);
    const w = TW.windowStart(f, T0, { maxBytes: 3000, ...small });
    expect(w.complete).toBe(false);
    expect(w.bytes).toBeLessThanOrEqual(3000);
    expect(w.bytes).toBeGreaterThan(0);
    const rows = rowsFrom(f, w.start);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[rows.length - 1].i).toBe(999);
  });

  it('a window older than the whole file reads it from byte 0', () => {
    const f = transcript('all.jsonl', 50);
    const w = TW.windowStart(f, T0 - 1000, small);
    expect(w).toEqual({ start: 0, bytes: fs.statSync(f).size, size: fs.statSync(f).size, complete: true });
  });

  it('a window newer than the last row reads at most the last step', () => {
    const f = transcript('none.jsonl', 1000);
    const w = TW.windowStart(f, T0 + 10_000_000, small);
    expect(w.complete).toBe(true);
    expect(w.bytes).toBeLessThanOrEqual(small.stepBytes);
  });

  it('rows longer than the probe, and rows without a time, do not stop the search', () => {
    const f = transcript('long.jsonl', 300, 30, (i) => (i % 10 === 0 ? JSON.stringify({ type: 'summary', text: 'y'.repeat(900) }) : null));
    const from = T0 + 250 * 1000;
    const w = TW.windowStart(f, from, { ...small, probeBytes: 16 });
    expect(w.complete).toBe(true);
    const rows = rowsFrom(f, w.start).filter((r: { timestamp?: string }) => r.timestamp && Date.parse(r.timestamp) >= from);
    expect(rows.length).toBe(50);
  });

  it('a missing file throws, so the caller counts it as unreadable', () => {
    expect(() => TW.windowStart(path.join(dir, 'gone.jsonl'), T0, small)).toThrow();
  });

  it('rowTime reads the timestamp of a row and gives null for anything else', () => {
    expect(TW.rowTime(JSON.stringify({ timestamp: '2026-12-01T00:00:00Z' }))).toBe(T0);
    expect(TW.rowTime('{"type":"summary"}')).toBeNull();
    expect(TW.rowTime('not json')).toBeNull();
  });
});

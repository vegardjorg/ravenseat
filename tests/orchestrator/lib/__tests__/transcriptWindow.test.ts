// COST-BIGFILE-1: lib/transcriptWindow.js windowStart, the byte where a time window starts in a large transcript, so
// `ravenseat cost` reads the tail of a transcript over its size cap instead of skipping it. Small temp files and
// lowered step, probe and byte limits stand in for the 300 MiB cap.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TW = require('../../../../plugin/scripts/orchestrator/lib/transcriptWindow.js');
const TR = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js');

// Made in beforeAll, not at load: a collect-only run (vitest list) runs no afterAll and would leave it (TEST-LEAKS-1).
let dir = '';
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cq-twin-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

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

  it('a last row without a trailing newline is read and can mark the window start', () => {
    const f = path.join(dir, 'nonl.jsonl');
    const rows = [0, 1, 2].map((i) => JSON.stringify({ i, timestamp: new Date(T0 + i * 1000).toISOString(), pad: 'z'.repeat(200) }));
    fs.writeFileSync(f, rows.join('\n'));
    const w = TW.windowStart(f, T0 + 5000, { stepBytes: 100, probeBytes: 16, probeMax: 4096 });
    expect(w.complete).toBe(true);
    expect(rowsFrom(f, w.start).map((r: { i: number }) => r.i)).toEqual([2]);
  });

  it('a file under STEP_BYTES with no row older than the window is read from byte 0 (default step)', () => {
    const f = transcript('understep.jsonl', 100);
    const size = fs.statSync(f).size;
    expect(size).toBeLessThan(TW.STEP_BYTES);
    expect(TW.windowStart(f, T0 - 1000)).toEqual({ start: 0, bytes: size, size, complete: true });
  });

  it('a missing file throws, so the caller counts it as unreadable', () => {
    expect(() => TW.windowStart(path.join(dir, 'gone.jsonl'), T0, small)).toThrow();
  });

  it('readPart: within the limit read whole; over it from the window; no budget left or a read error gives null', () => {
    const f = transcript('part.jsonl', 1000);
    const size = fs.statSync(f).size;
    expect(TW.readPart({ file: f, size }, T0, 0, { maxFile: size })).toEqual({ start: 0, bytes: size, partial: false });
    const maxFile = 2000;
    const p = TW.readPart({ file: f, size }, T0 + 990 * 1000, 10_000, { maxFile });
    expect(p.partial).toBe(true);
    expect(p.bytes).toBeGreaterThan(0);
    expect(p.bytes).toBeLessThanOrEqual(maxFile);
    expect(p.start + p.bytes).toBe(size);
    expect(TW.readPart({ file: f, size }, T0, 0, { maxFile })).toBeNull();
    expect(TW.readPart({ file: f, size }, T0, -5, { maxFile })).toBeNull();
    expect(TW.readPart({ file: path.join(dir, 'gone.jsonl'), size: 5000 }, T0, 10_000, { maxFile })).toBeNull();
    const cap = TW.readPart({ file: f, size }, T0, 700, { maxFile });
    expect(cap.bytes).toBeLessThanOrEqual(700);
  });
});

describe('readEach and the cost glue (COST-BIGFILE-1)', () => {
  const lineCount = (f: { file: string }, start: number) => [...TR.readLines(f.file, { strict: true, start })].filter(Boolean).length;

  it('reads a small file whole and a large one in part, counts both, and lists only the large one as partial', () => {
    const small1 = transcript('ge-small.jsonl', 10);
    const big = transcript('ge-big.jsonl', 1000);
    const files = [small1, big].map((file) => ({ file, size: fs.statSync(file).size, main: true }));
    const maxFile = files[0].size + 1;
    const scan = { files: 0, bytes: 0, skipped: 0 };
    const partial: { file: string; bytes: number; size: number }[] = [];
    const out = [...TW.readEach(files, { from: T0 + 995 * 1000, maxFile, budget: 1e9, scan, partial, analyze: lineCount })];
    expect(out.map((x: { out: number }) => x.out)[0]).toBe(10);
    expect(out[1].out).toBeGreaterThanOrEqual(5);
    expect(out[1].out).toBeLessThan(1000);
    expect(scan.files).toBe(2);
    expect(scan.skipped).toBe(0);
    expect(partial).toEqual([{ file: big, bytes: scan.bytes - files[0].size, size: files[1].size }]);
    // The "Skipped for size" list leaves out the file read in part; one never read stays in it.
    const never = { file: path.join(dir, 'never.jsonl'), size: 10 ** 9, main: true };
    expect(TW.unreadOversized([...files, never], partial).map((x: { file: string }) => x.file)).toEqual([small1, never.file]);
    const lines = TW.partialReadLines(partial, maxFile);
    expect(lines[0]).toMatch(/^Read in part .*: 1 transcript\(s\)$/);
    expect(lines[1]).toMatch(/ge-big\.jsonl: \d+\.\d MiB of \d+\.\d MiB read/);
    expect(TW.partialReadLines([], maxFile)).toEqual([]);
  });

  it('the budget is shared (used) and a file past it, or one that throws in analyze, is skipped', () => {
    const a1 = transcript('ge-a.jsonl', 10);
    const a2 = transcript('ge-b.jsonl', 10);
    const files = [a1, a2].map((file) => ({ file, size: fs.statSync(file).size }));
    const scan = { files: 0, bytes: 0, skipped: 0 };
    const other = { bytes: 0 };
    // Room for one file only once the other scan's bytes count.
    other.bytes = 1;
    const budget = files[0].size + 1;
    const out = [...TW.readEach(files, { from: T0, maxFile: 1e9, budget, scan, used: () => scan.bytes + other.bytes, analyze: lineCount })];
    expect(out).toHaveLength(1);
    expect(scan).toEqual({ files: 1, bytes: files[0].size, skipped: 1 });
    const s2 = { files: 0, bytes: 0, skipped: 0 };
    const bad = () => {
      throw new Error('partial read');
    };
    expect([...TW.readEach(files, { from: T0, maxFile: 1e9, budget: 1e9, scan: s2, analyze: bad })]).toEqual([]);
    expect(s2).toEqual({ files: 0, bytes: 0, skipped: 2 });
  });

  it('wasteFiles gives a large main transcript the size and start of its part; others and an uncut one stay as they are', () => {
    const big = transcript('w-big.jsonl', 1000);
    const size = fs.statSync(big).size;
    const sub = { file: big, size, main: false };
    const main = { file: big, size, main: true, session: 's1' };
    const gone = { file: path.join(dir, 'w-gone.jsonl'), size, main: true };
    const small2 = { file: big, size: 10, main: true };
    const [a, b, c, d] = TW.wasteFiles([sub, main, gone, small2], T0 + 990 * 1000, { maxFile: 4000, budget: 1e9 });
    expect(a).toBe(sub);
    expect(b.session).toBe('s1');
    expect(b.size).toBeLessThanOrEqual(4000);
    expect(b.start + b.size).toBe(size);
    expect(c).toBe(gone);
    expect(d).toBe(small2);
  });
});

describe('rowTime', () => {
  it('rowTime reads the timestamp of a row and gives null for anything else', () => {
    expect(TW.rowTime(JSON.stringify({ timestamp: '2026-12-01T00:00:00Z' }))).toBe(T0);
    expect(TW.rowTime('{"type":"summary"}')).toBeNull();
    expect(TW.rowTime('not json')).toBeNull();
  });
});

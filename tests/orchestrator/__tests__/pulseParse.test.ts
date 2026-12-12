// =============================================================
// pulseParse.test.ts: PULSE-PARSE (plans/token-and-load-review-2026-12-10.md section 6.1). The pulse reads the time
// log once from a saved byte offset (cli/pulseCheck.mjs timeLogRowsFrom, sidecar <log>.pulse.idx) and takes transcript
// labels from the first 64 KB only (labelFromHead). The module is imported with a scrubbed queue env pointing at a
// temporary folder; the functions take their paths as arguments, so nothing outside the temporary folder is read.
// =============================================================
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-pulse-parse-'));
let PC: typeof import('../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');

beforeAll(async () => {
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ limits: {}, tasks: [], resolved: [] }));
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
  vi.stubEnv('QUEUE_FOLDER', folder);
  vi.stubEnv('QUEUE_CONFIG', path.join(folder, 'queue.config.json'));
  vi.stubEnv('QUEUE_ROOT', folder);
  vi.stubEnv('QUEUE_GIT', folder);
  vi.stubEnv('QUEUE_TIME_LOG', path.join(folder, 'times.jsonl'));
  vi.stubEnv('QUEUE_TRANSCRIPTS', path.join(folder, 'transcripts'));
  PC = await import('../../../plugin/scripts/orchestrator/cli/pulseCheck.mjs');
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(folder, { recursive: true, force: true });
});

const H = 3_600_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const row = (i: number) => JSON.stringify({ time: new Date(T0 + i * H).toISOString(), event: 'usage', n: i });
const noArchives = () => [];

function logWith(name: string, count: number) {
  const file = path.join(folder, name);
  fs.writeFileSync(file, `${Array.from({ length: count }, (_, i) => row(i)).join('\n')}\n`);
  return file;
}

describe('timeLogRowsFrom: the time log read from a saved offset', () => {
  it('the first read parses the whole file and saves the offset of the window; the next read starts there', () => {
    const log = logWith('a.jsonl', 100);
    const fallback = vi.fn(() => []);
    const from = T0 + 50 * H;
    const first = PC.timeLogRowsFrom(log, from, { fallback, archives: noArchives });
    expect(first.map((r: { n: number }) => r.n)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    const idx = JSON.parse(fs.readFileSync(`${log}.pulse.idx`, 'utf8'));
    // Row 50 is the first at or after the window less the 15-minute slack; every row before it is older than `before`.
    expect(idx.offset).toBe(fs.readFileSync(log, 'utf8').indexOf(row(50)));
    expect(idx.before).toBe(T0 + 49 * H + 1);
    const second = PC.timeLogRowsFrom(log, from, { fallback, archives: noArchives });
    expect(second.map((r: { n: number }) => r.n)).toEqual(Array.from({ length: 50 }, (_, i) => 50 + i));
    // New rows are read; a later window moves the offset forward.
    fs.appendFileSync(log, `${row(100)}\n`);
    const third = PC.timeLogRowsFrom(log, T0 + 80 * H, { fallback, archives: noArchives });
    expect(third[0].n).toBe(50);
    expect(third.at(-1).n).toBe(100);
    expect(PC.timeLogRowsFrom(log, T0 + 80 * H, { fallback, archives: noArchives })[0].n).toBe(80);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('a window before the saved offset, a rewritten log or a broken sidecar reads the whole file again', () => {
    const log = logWith('b.jsonl', 40);
    const opts = { fallback: () => [], archives: noArchives };
    PC.timeLogRowsFrom(log, T0 + 30 * H, opts);
    expect(PC.timeLogRowsFrom(log, T0 + 30 * H, opts)).toHaveLength(10);
    // An older window: the rows before the offset are needed again.
    expect(PC.timeLogRowsFrom(log, T0 + 5 * H, opts)).toHaveLength(40);
    // A rewritten log (rotated: a new head) is never read from the old offset.
    PC.timeLogRowsFrom(log, T0 + 30 * H, opts);
    fs.writeFileSync(log, `${Array.from({ length: 40 }, (_, i) => row(i + 1)).join('\n')}\n`);
    expect(PC.timeLogRowsFrom(log, T0 + 30 * H, opts)).toHaveLength(40);
    fs.writeFileSync(`${log}.pulse.idx`, '{ broken');
    expect(PC.timeLogRowsFrom(log, T0 + 30 * H, opts)).toHaveLength(40);
  });

  it('a sidecar with a negative offset, an empty head or a head of the wrong length is not trusted (review L1)', () => {
    const log = logWith('d.jsonl', 40);
    const opts = { fallback: () => [], archives: noArchives };
    PC.timeLogRowsFrom(log, T0 + 30 * H, opts);
    const good = JSON.parse(fs.readFileSync(`${log}.pulse.idx`, 'utf8'));
    expect(good.headLen).toBe(512);
    const tryWith = (patch: object) => {
      fs.writeFileSync(`${log}.pulse.idx`, JSON.stringify({ ...good, ...patch }));
      return PC.timeLogRowsFrom(log, T0 + 30 * H, opts).length;
    };
    expect(tryWith({})).toBe(10);
    expect(tryWith({ offset: -5 })).toBe(40);
    // An empty head hashes to the same value for every file: never trusted with an offset into the file.
    expect(tryWith({ headLen: 0, head: createHash('sha256').update('').digest('hex').slice(0, 32) })).toBe(40);
    expect(tryWith({ headLen: -1 })).toBe(40);
    expect(tryWith({ headLen: 10 })).toBe(40);
  });

  it('no window, a window that reaches into an archive, or a missing log: the old full read', () => {
    const log = logWith('c.jsonl', 5);
    const fallback = vi.fn(() => [{ fallback: true }]);
    expect(PC.timeLogRowsFrom(log, Number.NaN, { fallback, archives: noArchives })).toEqual([{ fallback: true }]);
    expect(fallback).toHaveBeenLastCalledWith(null);
    const archived = () => [{ endMs: T0 - 2 * 86_400_000 }];
    expect(PC.timeLogRowsFrom(log, T0, { fallback, archives: archived })).toEqual([{ fallback: true }]);
    expect(fallback).toHaveBeenLastCalledWith(T0);
    expect(PC.timeLogRowsFrom(path.join(folder, 'missing.jsonl'), T0, { fallback, archives: noArchives })).toEqual([{ fallback: true }]);
  });
});

describe('labelFromHead: the label from the first 64 KB of a transcript', () => {
  const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
  const filler = (n: number) => JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(n) } });

  it('finds the mission in the head of a large transcript', () => {
    const file = path.join(folder, 'big.jsonl');
    fs.writeFileSync(file, `${user('You are track PULSE-X in the work queue')}\n${Array.from({ length: 40 }, () => filler(10_000)).join('\n')}\n`);
    expect(fs.statSync(file).size).toBeGreaterThan(PC.LABEL_HEAD_BYTES * 4);
    expect(PC.labelFromHead(file)).toBe('PULSE-X');
  });

  it('reads no further than the head: a mission after 64 KB is not seen', () => {
    const file = path.join(folder, 'late.jsonl');
    fs.writeFileSync(file, `${filler(70_000)}\n${user('You are track LATE-1 in the work queue')}\n`);
    expect(PC.labelFromHead(file)).toBeNull();
    expect(PC.labelFromHead(file, 200_000)).toBe('LATE-1');
  });

  it('a short transcript without a final newline, a missing file and no path', () => {
    const file = path.join(folder, 'short.jsonl');
    fs.writeFileSync(file, user('TRACK SHORT-2: do the thing'));
    expect(PC.labelFromHead(file)).toBe('SHORT-2');
    expect(PC.labelFromHead(path.join(folder, 'none.jsonl'))).toBeNull();
    expect(PC.labelFromHead(null)).toBeNull();
  });
});

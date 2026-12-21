// =============================================================
// tracksTailCache.test.ts: BOARD-STATE-POLL-FAST-1 incremental (start|done) tail cache in queue-board/data/tracks.mjs.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { createAgentTailCache } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const temps: string[] = [];
const tempFile = (name: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracks-tail-'));
  temps.push(dir);
  return path.join(dir, name);
};
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

describe('createAgentTailCache (BOARD-STATE-POLL-FAST-1)', () => {
  it('returns cached rows on unchanged file, appends incrementally on growth, and keeps both start and done rows', () => {
    const file = tempFile('times.jsonl');
    const row = (o: object) => `${JSON.stringify(o)}\n`;
    fs.writeFileSync(
      file,
      row({ event: 'start', track: 'T-1', agent_id: 'a1', time: '2026-12-20T10:00:00Z' }) +
        row({ event: 'gate', track: 'T-1', ok: true, time: '2026-12-20T10:01:00Z' }),
    );
    let fullReads = 0;
    const cache = createAgentTailCache({
      readText: (f: string) => {
        fullReads++;
        return fs.readFileSync(f, 'utf8');
      },
    });
    const from = Date.parse('2026-12-20T09:00:00Z');

    const first = cache.read(file, { from });
    expect(first.mode).toBe('full');
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({ event: 'start', agent_id: 'a1' });
    expect(fullReads).toBe(1);

    // Unchanged file: zero disk reads.
    const hit = cache.read(file, { from });
    expect(hit.mode).toBe('hit');
    expect(hit.rev).toBe(first.rev);
    expect(fullReads).toBe(1);

    // Append done + non-agent row: incremental read only, no full rebuild.
    fs.appendFileSync(
      file,
      row({ event: 'guard-log', guard: 'secrets', rule: 'env-dump', time: '2026-12-20T10:02:00Z' }) +
        row({ event: 'done', track: 'T-1', agent_id: 'a1', time: '2026-12-20T10:03:00Z' }),
    );
    const inc = cache.read(file, { from });
    expect(inc.mode).toBe('append');
    expect(inc.rows.map((r: { event: string }) => r.event)).toEqual(['start', 'done']);
    expect(inc.rev).toBeGreaterThan(first.rev);
    expect(fullReads).toBe(1);

    // Truncation triggers clean full rebuild.
    fs.writeFileSync(file, row({ event: 'start', track: 'T-2', agent_id: 'a2', time: '2026-12-20T11:00:00Z' }));
    const rebuilt = cache.read(file, { from });
    expect(rebuilt.mode).toBe('full');
    expect(rebuilt.rows).toHaveLength(1);
    expect(rebuilt.rows[0]).toMatchObject({ track: 'T-2', agent_id: 'a2' });
    expect(fullReads).toBe(2);

    // Earlier `from` window forces full rebuild so archived rows are not missed.
    const earlier = cache.read(file, { from: from - 86_400_000 });
    expect(earlier.mode).toBe('full');
    expect(fullReads).toBe(3);

    // reset() invalidates cache.
    cache.reset();
    expect(cache.read(file, { from }).mode).toBe('full');
    expect(fullReads).toBe(4);
  });

  it('BOLK4-REVIEW-1: handles split trailing lines with default TA.readText, caches from==null, and keeps compact agent rows', () => {
    const file = tempFile('times-partial.jsonl');
    const row = (o: object) => `${JSON.stringify(o)}\n`;
    const half = '{"event":"done","track":"T-9","agent_id":"a9","time":"2026-12-20T10:05:00Z"';
    fs.writeFileSync(
      file,
      row({ event: 'start', track: 'T-9', agent_id: 'a9', time: '2026-12-20T10:00:00Z' }) +
        row({ event: 'compact', track: 'T-9', agent_id: 'a9', time: '2026-12-20T10:02:00Z' }) +
        half,
    );
    // Default TA.readText appends '\n' internally; tail cache must still keep offset before the incomplete line.
    const cache = createAgentTailCache();
    const r1 = cache.read(file, { from: null });
    expect(r1.mode).toBe('full');
    expect(r1.rows.map((r: { event: string }) => r.event)).toEqual(['start', 'compact']);

    // Repeated from: null hits cache instead of forcing full rebuild.
    expect(cache.read(file, { from: null }).mode).toBe('hit');

    // Finish the split line: incremental read must recover the complete done row without dropping it.
    fs.appendFileSync(file, '}\n');
    const r2 = cache.read(file, { from: null });
    expect(r2.mode).toBe('append');
    expect(r2.rows.map((r: { event: string }) => r.event)).toEqual(['start', 'compact', 'done']);
  });

  it('unstable rebuild (concurrent growth) forces clean full rebuild on next poll instead of duplicating rows', () => {
    const file = tempFile('times-race.jsonl');
    const row = (o: object) => `${JSON.stringify(o)}\n`;
    fs.writeFileSync(file, row({ event: 'start', track: 'T-1', agent_id: 'a1', time: '2026-12-20T10:00:00Z' }));
    let growDuringRead = true;
    const cache = createAgentTailCache({
      readText: (f: string) => {
        const txt = fs.readFileSync(f, 'utf8');
        if (growDuringRead) {
          fs.appendFileSync(f, row({ event: 'done', track: 'T-1', agent_id: 'a1', time: '2026-12-20T10:01:00Z' }));
        }
        return txt;
      },
    });
    const r1 = cache.read(file, { from: null });
    expect(r1.mode).toBe('full');
    // Now stop mutating mid-read: next poll must do a clean full rebuild (NOT incremental append from offset 0!).
    growDuringRead = false;
    const r2 = cache.read(file, { from: null });
    expect(r2.mode).toBe('full');
    expect(r2.rows).toHaveLength(3); // 1 start + 2 done rows appended during the 2 retry attempts, zero duplicates!
    // Following poll hits cache cleanly.
    expect(cache.read(file, { from: null }).mode).toBe('hit');
  });
});

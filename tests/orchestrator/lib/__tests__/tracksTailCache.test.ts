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
});

// =============================================================
// timeLogReaderSsd.test.ts: TIMELOG-READER-1 unified reader + archive cache, changelogArchive long-string compaction,
// and autonomyLog tail dedup (pure unit tests; waitRunner SSD runaway-log E2E lives in __tests__/receiveChecks.test.ts
// so the E2E file count stays at its baseline).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const TLR = require('../../../../plugin/scripts/orchestrator/lib/timeLogReader');
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive');
const AL = require('../../../../plugin/scripts/orchestrator/lib/autonomyLog');

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-tlr-ssd-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('TIMELOG-READER-1 createTailReader & archive chunk caching', () => {
  it('supports custom filters, incremental appends, and immutable archive chunk reuse', () => {
    const dir = tmp();
    const active = path.join(dir, 'times.jsonl');
    const arch = path.join(dir, 'times-2026-11.jsonl');
    fs.writeFileSync(arch, `${JSON.stringify({ event: 'done', track: 'OLD-1', agent_id: 'a0' })}\n`);
    fs.writeFileSync(active, `${JSON.stringify({ event: 'start', track: 'T-1', agent_id: 'a1' })}\n`);

    let archReads = 0;
    const origRead = fs.readFileSync;
    const fsMod = {
      ...fs,
      readFileSync: ((p: fs.PathOrFileDescriptor, enc?: BufferEncoding) => {
        if (String(p) === arch) archReads++;
        return origRead(p, enc as BufferEncoding);
      }) as typeof fs.readFileSync,
    };
    const reader = TLR.createAgentTailCache({ fsMod });
    const first = reader.read(active, { from: Date.parse('2026-11-01T00:00:00Z') });
    expect(first.mode).toBe('full');
    expect(first.rows.map((r: { track: string }) => r.track)).toEqual(['OLD-1', 'T-1']);
    expect(archReads).toBe(1);

    // Incremental append reads only the new bytes, never re-reading archive.
    fs.appendFileSync(active, `${JSON.stringify({ event: 'done', track: 'T-1', agent_id: 'a1' })}\n`);
    const second = reader.read(active, { from: Date.parse('2026-11-01T00:00:00Z') });
    expect(second.mode).toBe('append');
    expect(second.rows).toHaveLength(3);
    expect(archReads).toBe(1);

    // Full rebuild triggered by earlier `from` (including ISO string) still reuses cached immutable archive chunk!
    const third = reader.read(active, { from: '2026-10-01T00:00:00Z' });
    expect(third.mode).toBe('full');
    expect(third.rows).toHaveLength(3);
    expect(archReads).toBe(1);

    // 7-day margin matches timeLogArchive.readText: a `from` on 2026-12-03 still includes times-2026-11.jsonl!
    const marginReader = TLR.createAgentTailCache({ fsMod });
    const withMargin = marginReader.read(active, { from: Date.parse('2026-12-03T00:00:00Z') });
    expect(withMargin.rows.map((r: { track: string }) => r.track)).toContain('OLD-1');
  });
});

describe('SSD write-amp protection: changelogArchive long strings & autonomyLog tail scan', () => {
  it('compacts long strings (>500 chars) in changelogArchive while keeping short strings untouched', () => {
    const longBefore = 'A'.repeat(1200);
    const longAfter = 'B'.repeat(1500);
    const compacted = CA.compactChange({ id: 'T-1', field: 'mission', before: longBefore, after: longAfter });
    expect(compacted.before).toMatchObject({ compacted: true, length: 1200 });
    expect(compacted.after).toMatchObject({ compacted: true, length: 1500 });
    expect(JSON.stringify(compacted).length).toBeLessThan(900);

    const short = { id: 'T-1', field: 'title', before: 'old', after: 'new' };
    expect(CA.compactChange(short)).toBe(short);
  });

  it('autonomyLog readTailRows scans only the trailing byte window on large logs', () => {
    const dir = tmp();
    const pad = 'x'.repeat(250);
    const lines: string[] = [];
    for (let i = 0; i < 60; i++) {
      lines.push(JSON.stringify(AL.buildRow({ step: 'receive', task: `T-${i}`, kind: 'skip', reason: pad })));
    }
    fs.writeFileSync(AL.logFile(dir), `${lines.join('\n')}\n`);
    const tail = AL.readTailRows(dir, { maxBytes: 2048 });
    expect(tail.length).toBeGreaterThan(0);
    expect(tail.length).toBeLessThan(60);
    expect(tail.at(-1).task).toBe('T-59');
  });
});

// =============================================================
// timeLogReaderSsd.test.ts: TIMELOG-READER-1 unified reader + archive cache, changelogArchive long-string compaction,
// autonomyLog tail dedup, and waitRunner SSD runaway-log watchdog.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const TLR = require('../../../../plugin/scripts/orchestrator/lib/timeLogReader');
const CA = require('../../../../plugin/scripts/orchestrator/lib/changelogArchive');
const AL = require('../../../../plugin/scripts/orchestrator/lib/autonomyLog');

const WAIT_RUNNER = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'waitRunner.js');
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

    // Full rebuild triggered by earlier `from` still reuses cached immutable archive chunk!
    const third = reader.read(active, { from: Date.parse('2026-10-01T00:00:00Z') });
    expect(third.mode).toBe('full');
    expect(third.rows).toHaveLength(3);
    expect(archReads).toBe(1);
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

describe('SSD runaway-log watchdog in waitRunner.js', () => {
  it('terminates a child that exceeds QUEUE_MAX_RUN_LOG_BYTES and marks doneFile logOverflow=true', () => {
    const dir = tmp();
    const outPath = path.join(dir, 'run.out');
    const errPath = path.join(dir, 'run.err');
    const donePath = path.join(dir, 'run.done');
    const pidPath = path.join(dir, 'run.pid');
    const outFd = fs.openSync(outPath, 'w');
    const errFd = fs.openSync(errPath, 'w');
    try {
      const r = spawnSync(
        process.execPath,
        [
          WAIT_RUNNER,
          donePath,
          pidPath,
          '20',
          '-',
          'ssd-test',
          '--',
          '-e',
          'const chunk = "X".repeat(8192); setInterval(() => process.stdout.write(chunk), 5);',
        ],
        {
          stdio: ['ignore', outFd, errFd],
          env: { ...process.env, QUEUE_MAX_RUN_LOG_BYTES: '65536', QUEUE_LOG_WATCH_MS: '50' },
          timeout: 15_000,
          windowsHide: true,
        },
      );
      expect(r.status).toBe(0);
    } finally {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    const done = JSON.parse(fs.readFileSync(donePath, 'utf8'));
    expect(done.exit).toBe(1);
    expect(done.logOverflow).toBe(true);
    expect(done.logBytes).toBeGreaterThan(65_536);
    expect(fs.readFileSync(outPath, 'utf8')).toContain('SSD protection');
  }, 20_000);
});

// =============================================================
// eventStream.test.ts: non-blocking async events.onEventCommand sink (SEAM-5, rule 5).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const ES = require('../../../../plugin/scripts/orchestrator/lib/eventStream.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe('lib/eventStream.js (SEAM-5)', () => {
  it('validates argv-only config and filters matching event rows', () => {
    expect(ES.setupProblems({ onEventCommand: 'node sink.mjs' })).toEqual([expect.stringContaining('argv list')]);
    expect(ES.setupProblems({ onEventCommand: ['node', 'sink.mjs'], filter: ['done'], timeoutSec: 5 })).toEqual([]);
    const envs = ES.matchingEnvelopes(
      [
        { event: 'start', track: 'A' },
        { event: 'done', track: 'A' },
      ],
      { projectName: 'demo', events: { filter: ['done'] } },
    );
    expect(envs).toHaveLength(1);
    expect(envs[0]).toMatchObject({ schema: 'ravenseat.event.v1', schema_v: 1, project: 'demo', event: 'done' });
  });

  it('dispatches asynchronously without blocking the caller and strips secrets from env', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-evstream-')));
    temps.push(dir);
    const outFile = path.join(dir, 'sink.txt');
    const script =
      "const fs=require('fs');const body=fs.readFileSync(0,'utf8');" +
      `fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({body:body.trim(),schema:process.env.RAVENSEAT_EVENT_SCHEMA,leak:process.env.RAVENSEAT_CLOUD_TOKEN??null}));`;
    const t0 = Date.now();
    const res = ES.dispatchEvents(
      { event: 'done', track: 'T1', time: '2026-12-08T12:00:00.000Z' },
      { events: { onEventCommand: [process.execPath, '-e', script], timeoutSec: 5 } },
      { root: dir, envFrom: { ...process.env, RAVENSEAT_CLOUD_TOKEN: 'secret' } },
    );
    expect(res).toEqual({ dispatched: true, count: 1 });
    // Wall time on purpose: it catches a dispatch that waits for the sink child (a node start, often near 1 s on a
    // busy machine, up to the 5 s timeoutSec) before it returns. Calm well under 200 ms; 1.5 s is far over 2x that.
    expect(Date.now() - t0).toBeLessThan(1500);

    // Wait briefly for the async child to flush sink.txt.
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(outFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(outFile)).toBe(true);
    const written = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    expect(written.schema).toBe('ravenseat.event.v1');
    expect(written.leak).toBeNull();
    expect(JSON.parse(written.body)).toMatchObject({ schema: 'ravenseat.event.v1', event: 'done', track: 'T1' });
  });
});

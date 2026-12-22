// =============================================================
// statusBar.test.ts: DX-1 `ravenseat status --bar` (cli/status.mjs barLine): one line from <dataFolder>/queue-counts.json,
// never queue.json, nothing when there is no queue. Temp folders only; no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { barLine } = (await import('../../../../plugin/scripts/orchestrator/cli/status.mjs')) as {
  barLine: (folder: string, o?: { readFile?: (file: string, enc: string) => string }) => string;
};

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-bar-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A readFile that records every path it is asked for. */
const spyRead = () => {
  const seen: string[] = [];
  const readFile = (file: string, enc: string) => {
    seen.push(path.basename(file));
    return fs.readFileSync(file, enc as BufferEncoding);
  };
  return { seen, readFile };
};

describe('status --bar (barLine)', () => {
  it('prints one line from queue-counts.json and never opens queue.json', () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'queue.json'), '{ "tasks": [ { "id": "X", "status": "running" } ] }');
    fs.writeFileSync(path.join(d, 'queue-counts.json'), JSON.stringify({ key: '1:2', running: 3, review: 2 }));
    const s = spyRead();
    const line = barLine(d, { readFile: s.readFile });
    expect(line).toBe('rs 3 run 2 review');
    expect(line).not.toMatch(/\n/);
    expect(s.seen).toEqual(['queue-counts.json']);
  });

  it('shows an owner count when the counts file has one', () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'queue-counts.json'), JSON.stringify({ running: 0, review: 1, owner: 4 }));
    expect(barLine(d)).toBe('rs 0 run 1 review 4 owner');
  });

  it('prints nothing when there is no queue (no counts file) or the file is broken', () => {
    const d = tmp();
    const s = spyRead();
    expect(barLine(d, { readFile: s.readFile })).toBe('');
    expect(barLine(path.join(d, 'missing'))).toBe('');
    fs.writeFileSync(path.join(d, 'queue-counts.json'), '{ broken');
    expect(barLine(d)).toBe('');
    fs.writeFileSync(path.join(d, 'queue-counts.json'), JSON.stringify({ running: 'x', review: 1 }));
    expect(barLine(d)).toBe('');
    expect(s.seen).not.toContain('queue.json');
  });
});

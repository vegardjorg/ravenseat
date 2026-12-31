// =============================================================
// idleOk.test.ts: the idle-ok log row with its rotation (cli/idleOk.mjs appendIdleRow), only covered indirectly before.
// Temp folders only; no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const SF = require('../../../../plugin/scripts/orchestrator/lib/stallFingerprint.js');
const { appendIdleRow } = await import('../../../../plugin/scripts/orchestrator/cli/idleOk.mjs');

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-idle-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('appendIdleRow', () => {
  it('appends one JSON row per mark to the log', () => {
    const d = tmp();
    expect(appendIdleRow({ fp: 'a', reason: 'one' }, d)).toBe(true);
    expect(appendIdleRow({ fp: 'b', reason: 'two' }, d)).toBe(true);
    const rows = fs.readFileSync(path.join(d, SF.IDLE_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((r) => r.fp)).toEqual(['a', 'b']);
    expect(fs.existsSync(path.join(d, `${SF.IDLE_LOG}.1`))).toBe(false);
  });

  it('rotates a log that would pass the cap to .1 and starts a new one with the row', () => {
    const d = tmp();
    const file = path.join(d, SF.IDLE_LOG);
    fs.writeFileSync(file, 'x'.repeat(SF.IDLE_LOG_MAX_BYTES - 5));
    expect(appendIdleRow({ fp: 'c', reason: 'past the cap' }, d)).toBe(true);
    expect(fs.statSync(`${file}.1`).size).toBe(SF.IDLE_LOG_MAX_BYTES - 5);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ fp: 'c', reason: 'past the cap' });
  });

  it('never throws: a folder that does not exist answers false', () => {
    expect(appendIdleRow({ fp: 'd' }, path.join(tmp(), 'missing', 'deeper'))).toBe(false);
  });
});

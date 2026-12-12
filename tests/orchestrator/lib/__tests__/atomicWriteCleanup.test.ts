// =============================================================
// atomicWriteCleanup.test.ts: an atomic write whose rename fails leaves no tmp file behind (GL-3).
//
// Why: a forensic read of a queue data folder (12.12) found 38 leaked tmp files (rate-limits.json.*.tmp,
// session-cost.json.*.tmp, tool-trouble.json.*.tmp). Several status line and hook processes wrote the same file at
// once; on Windows the rename then failed with EPERM/EBUSY past renameWithRetry, the error was swallowed and the
// <file>.<pid>.tmp stayed. Every such site now writes through lib/store/fileBackend.js writeText: a unique tmp name
// (<file>.<pid>.<hex>.tmp), renameWithRetry, and the tmp removed on any failure. Each site keeps its fail-open rule.
// Temporary folders only.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { cleanEnv } from '../../__tests__/helpers/runNode';
import * as eventRows from '../../../../plugin/scripts/orchestrator/lib/eventRows';
import * as fileBackend from '../../../../plugin/scripts/orchestrator/lib/store/fileBackend';
import * as toolTrouble from '../../../../plugin/scripts/orchestrator/lib/toolTrouble';
import { saveRateLimits } from '../../../../plugin/scripts/orchestrator/statusline.mjs';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
afterEach(() => vi.restoreAllMocks());
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gl3-'));
  temporary.push(d);
  return d;
};
const tmpLeft = (d: string) => fs.readdirSync(d).filter((n) => n.endsWith('.tmp'));
const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });

/** Every rename refuses with EPERM, as when other writers keep the target busy past all retries. */
function refuseAlways() {
  vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw eperm();
  });
}

describe('a rename that keeps failing leaves no tmp file (GL-3)', () => {
  it('fileBackend.writeText throws the rename error and removes its tmp; the old file is untouched', () => {
    const d = tmpDir();
    const file = path.join(d, 'x.json');
    fs.writeFileSync(file, '{"old":true}\n');
    refuseAlways();
    expect(() => fileBackend.writeText(file, '{"new":true}\n', { mkdir: false })).toThrow(/EPERM/);
    expect(tmpLeft(d)).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"old":true}\n');
  }, 20_000);

  it('statusline saveRateLimits (rate-limits.json): throws as before, no tmp left', () => {
    const d = tmpDir();
    const input = { rate_limits: { five_hour: { used_percentage: 40, resets_at: 2_000_000_000 } } };
    refuseAlways();
    expect(() => saveRateLimits(d, input)).toThrow(/EPERM/);
    expect(tmpLeft(d)).toEqual([]);
    vi.restoreAllMocks();
    // The same input does write when the rename works (the input shape is the real one).
    saveRateLimits(d, input);
    expect(fs.readdirSync(d)).toEqual(['rate-limits.json']);
  }, 20_000);

  it('eventRows.writeSessionState (session-cost.json): false as before, no tmp left', () => {
    const d = tmpDir();
    refuseAlways();
    expect(eventRows.writeSessionState(path.join(d, eventRows.SESSION_FILE), { sessions: {} })).toBe(false);
    expect(tmpLeft(d)).toEqual([]);
  }, 20_000);

  it('toolTrouble.write (tool-trouble.json): throws as before, no tmp left', () => {
    const d = tmpDir();
    refuseAlways();
    expect(() => toolTrouble.write(d, {})).toThrow(/EPERM/);
    expect(tmpLeft(d)).toEqual([]);
  }, 20_000);

  it('a failed tmp write (a full disk) leaves no zero-byte tmp either', () => {
    const d = tmpDir();
    const real = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: any, ...rest: any[]) => {
      if (String(file).endsWith('.tmp')) {
        real(file, '');
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return (real as any)(file, ...rest);
    }) as any);
    expect(() => toolTrouble.write(d, {})).toThrow(/ENOSPC/);
    expect(tmpLeft(d)).toEqual([]);
  });
});

/** A child process that writes the three files as fast as it can, failing open like the status line does. */
function writer(folder: string, n: number) {
  const code = `
    const path = require('node:path');
    const FB = require(${JSON.stringify(path.join(ORCH, 'lib', 'store', 'fileBackend.js'))});
    const ER = require(${JSON.stringify(path.join(ORCH, 'lib', 'eventRows.js'))});
    const TT = require(${JSON.stringify(path.join(ORCH, 'lib', 'toolTrouble.js'))});
    const folder = ${JSON.stringify(folder)};
    for (let i = 0; i < ${n}; i++) {
      try { FB.writeText(path.join(folder, 'rate-limits.json'), JSON.stringify({ pid: process.pid, i }) + '\\n', { mkdir: false }); } catch {}
      ER.writeSessionState(path.join(folder, ER.SESSION_FILE), { sessions: { [process.pid]: { i } } });
      try { TT.write(folder, { [process.pid]: { i } }); } catch {}
    }
  `;
  return new Promise<void>((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'pipe'], env: cleanEnv() });
    let err = '';
    p.stderr.on('data', (x) => (err += String(x)));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`writer exited ${c}: ${err.slice(-400)}`))));
  });
}

describe('parallel writers (GL-3)', () => {
  it('six processes writing the same files at once leave whole files and no tmp file', async () => {
    const d = tmpDir();
    await Promise.all(Array.from({ length: 6 }, () => writer(d, 40)));
    expect(tmpLeft(d)).toEqual([]);
    for (const name of ['rate-limits.json', eventRows.SESSION_FILE, toolTrouble.FILE])
      expect(() => JSON.parse(fs.readFileSync(path.join(d, name), 'utf8'))).not.toThrow();
  }, 120_000);
});

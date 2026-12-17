// =============================================================
// idleOk.test.ts: the idle-ok log row with its rotation (cli/idleOk.mjs appendIdleRow) and the prompt-shape hook's
// fail-closed read of permissions-managed.json (lib/approvalAsk.js queueWorkInFolder). KS-S35 (autonomi-RV2, KS-S30
// review L1): both were only covered indirectly. Temp folders only; no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const SF = require('../../../../plugin/scripts/orchestrator/lib/stallFingerprint.js');
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const PS = require('../../../../plugin/scripts/orchestrator/lib/permissionSync.js');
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

describe('queueWorkInFolder', () => {
  const cfg = {};
  const queue = { tasks: [] };
  const enoent = () => Object.assign(new Error('no file'), { code: 'ENOENT' });

  it('no folder or no record adds nothing: the same answer as queueWorkOn without a record', () => {
    const plain = AA.queueWorkOn(cfg, queue, null);
    expect(AA.queueWorkInFolder(cfg, queue, null)).toEqual(plain);
    expect(AA.queueWorkInFolder(cfg, queue, tmp())).toEqual(plain);
    expect(AA.queueWorkInFolder(cfg, queue, '/x', { io: { readFileSync: () => { throw enoent(); } } })).toEqual(plain);
  });

  it('fails closed: a record that cannot be read or parsed answers true', () => {
    expect(AA.queueWorkOn(cfg, queue, null)).toBe(false); // so a true below comes from the fail-closed path
    const eacces = Object.assign(new Error('denied'), { code: 'EACCES' });
    expect(AA.queueWorkInFolder(cfg, queue, '/x', { io: { readFileSync: () => { throw eacces; } } })).toBe(true);
    expect(AA.queueWorkInFolder(cfg, queue, '/x', { io: { readFileSync: () => '{ not json' } })).toBe(true);
  });

  it('reads the record from the folder (a BOM is skipped) and passes it on', () => {
    const d = tmp();
    const file = PS.recordFile(d);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `﻿${JSON.stringify({ allow: [] })}`);
    expect(AA.queueWorkInFolder(cfg, queue, d)).toEqual(AA.queueWorkOn(cfg, queue, { allow: [] }));
  });
});

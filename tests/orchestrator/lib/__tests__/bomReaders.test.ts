// =============================================================
// bomReaders.test.ts: JSON readers that met a file saved with a UTF-8 byte order mark (B7-BOM-SETUP-SAFETY, audit
// bolk 7 finding 2.1).
//
// Why: Notepad and PowerShell 5.1's Out-File save a leading BOM (EF BB BF), and this repo's own queue.config.json has
// one. JSON.parse fails on it, so `ravenseat mode lite` crashed, readOwnMode said "no mode", permissionSync refused a
// BOM settings.local.json and setupMerge saw a false conflict on line 1. One BOM fixture per reader, no process
// started; the CLI paths (mode, kickstart gates --apply, the queue read, doctor --fix) are at the end of the E2E file liteMode.test.ts.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LM = require('../../../../plugin/scripts/orchestrator/lib/liteMode.js');
const PS = require('../../../../plugin/scripts/orchestrator/lib/permissionSync.js');
const SM = require('../../../../plugin/scripts/orchestrator/lib/setupMerge.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const BOM = String.fromCharCode(0xfeff);
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-bom-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('liteMode on a BOM queue.config.json', () => {
  it('setModeText sets the mode and keeps the BOM and the rest of the file', () => {
    const text = `${BOM}{\n  "baseBranch": "main",\n  "mode": "full"\n}\n`;
    const out = LM.setModeText(text, 'lite');
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(JSON.parse(out.slice(1))).toEqual({ baseBranch: 'main', mode: 'lite' });
    expect(out).toBe(`${BOM}{\n  "baseBranch": "main",\n  "mode": "lite"\n}\n`);
  });

  it('setModeText inserts a missing mode after the BOM, and leaves the text alone when the mode is already set', () => {
    const text = `${BOM}{\r\n  "baseBranch": "main"\r\n}\r\n`;
    const out = LM.setModeText(text, 'lite');
    expect(out).toBe(`${BOM}{\r\n  "mode": "lite",\r\n  "baseBranch": "main"\r\n}\r\n`);
    expect(LM.setModeText(out, 'lite')).toBe(out);
  });

  it('readOwnMode reads the mode of a BOM file (it said null before)', () => {
    const file = path.join(tmp(), 'queue.config.json');
    fs.writeFileSync(file, `${BOM}{ "mode": "lite" }`);
    expect(LM.readOwnMode(file)).toBe('lite');
  });

  it('writeMode switches a BOM file and keeps the BOM', () => {
    const file = path.join(tmp(), 'queue.config.json');
    fs.writeFileSync(file, `${BOM}{\n  "mode": "full",\n  "baseBranch": "main"\n}\n`);
    expect(LM.writeMode(file, 'lite')).toEqual({ before: 'full', after: 'lite', changed: true });
    const text = fs.readFileSync(file, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(LM.readOwnMode(file)).toBe('lite');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['queue.config.json']); // no tmp file left by the atomic write
  });
});

describe('permissionSync on a BOM settings.local.json and record', () => {
  it('plans against the BOM files instead of refusing them as broken JSON', () => {
    const target = tmp();
    const data = path.join(target, 'data');
    fs.mkdirSync(path.join(target, '.claude'), { recursive: true });
    fs.mkdirSync(data);
    fs.writeFileSync(PS.settingsFile(target), `${BOM}{\r\n  "permissions": { "allow": ["Bash(git status)"] }\r\n}\r\n`);
    fs.writeFileSync(PS.recordFile(data), `${BOM}${JSON.stringify({ version: PS.RECORD_VERSION, allow: [], ask: [], additionalDirectories: [] })}`);
    const p = PS.plan({ target, dataFolder: data, rules: { allow: ['Bash(ravenseat show:*)'] } });
    expect(p.error).toBeUndefined();
    expect(p.add.allow).toEqual(['Bash(ravenseat show:*)']);
  });
});

describe('setupMerge with a BOM copy', () => {
  it('a copy that differs from the plugin only by a BOM is the same, not a conflict', () => {
    expect(SM.threeWay({ local: `${BOM}line one\r\nline two\r\n`, base: 'old\n', upstream: 'line one\nline two\n' })).toEqual({ action: 'same' });
  });

  it('a BOM copy equal to the base takes the plugin text', () => {
    expect(SM.threeWay({ local: `${BOM}base text\n`, base: 'base text\n', upstream: 'new text\n' })).toEqual({ action: 'update', text: 'new text\n' });
  });
});

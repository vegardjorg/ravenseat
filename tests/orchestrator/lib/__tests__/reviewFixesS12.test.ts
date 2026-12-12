// =============================================================
// reviewFixesS12.test.ts: two small review fixes (RV-SMALL, external review C2 and C4).
//
// Locks: (1) `rescue off` (rescuePulse.markOff) ends only the away loop with the marker's own end; a live away loop
// with another end is left running, as the comment there says; (2) an allow rule or a gate command cannot pass the
// FORBIDDEN list by a leading `VAR=val` or by naming the interpreter by its path (/usr/bin/node, a quoted Windows
// path after `&`); such gate commands give no allow, plain ones still do.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const R = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js');
const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js');
const { rulesFor, safeAllow } = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');

const NOW = Date.parse('2026-12-11T22:00:00.000Z');

let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-small-'));
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('rescue off ends only the matching loop', () => {
  it('red first: a live away loop with another end is left running', () => {
    R.markOn(folder, { until: '2026-12-12T06:00:00.000Z', everyMin: 5, now: NOW });
    const other = { started: new Date(NOW).toISOString(), until: '2026-12-12T08:00:00.000Z', max_ticks: null, ticks: 3 };
    OW.writeAwayLoop(folder, other);
    R.markOff(folder, { now: NOW });
    const state = OW.readAwayLoop(folder);
    expect(state.ended).toBeUndefined();
    expect(state.until).toBe(other.until);
    expect(R.readMemory(folder).loop.off_at).toBeTruthy();
  });

  it('the rescue loop itself is ended', () => {
    const until = '2026-12-12T06:00:00.000Z';
    R.markOn(folder, { until, everyMin: 5, now: NOW });
    OW.writeAwayLoop(folder, { started: new Date(NOW).toISOString(), until, max_ticks: null, ticks: 2 });
    R.markOff(folder, { now: NOW });
    expect(OW.readAwayLoop(folder).ended.why).toBe('rescue off');
  });
});

describe('env and path prefixes cannot pass FORBIDDEN', () => {
  it('red first: an interpreter named by its path is refused', () => {
    for (const body of ['/usr/bin/node x.mjs', '/usr/local/bin/npx vitest', 'C:/tools/node.exe a.js', '"C:/Program Files/nodejs/node.exe" a.js', '& "C:/Program Files/nodejs/node.exe" a.js', './bash run.sh'])
      expect(safeAllow(`Bash(${body})`), body).toBe(false);
  });

  it('a leading VAR=val and the env command are refused', () => {
    for (const body of ['NODE_OPTIONS=--require=./x.js npm run lint', 'A=1 B=2 node x', 'env node x', 'FOO=bar'])
      expect(safeAllow(`Bash(${body})`), body).toBe(false);
  });

  it('plain rules and paths to harmless programs still pass', () => {
    expect(safeAllow('Bash(npm run lint)')).toBe(true);
    expect(safeAllow('Bash(git add *)')).toBe(true);
    expect(safeAllow('Bash(scripts/check-docs.sh)')).toBe(true);
  });

  it('gate commands with such forms give no allow, plain ones do', () => {
    const r = rulesFor({
      switches: { enabled: true, tests: true },
      gates: { quick: ['npm run lint', '/usr/bin/node scripts/test-phases.mjs', 'NODE_OPTIONS=--inspect npm test', '/usr/local/bin/npx vitest run'], full: [] },
    });
    expect(r.allow).toEqual(['Bash(npm run lint)', 'PowerShell(npm run lint)']);
  });
});

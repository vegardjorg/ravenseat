// =============================================================
// setupPresets.test.ts: the setup presets solo, team and unattended (lib/setupPresets.js, setup.mjs presetRun,
// B7-SETUP-PRESETS).
//
// Why: a preset is one setup answer that fills existing settings. It must name only registry keys, --dry must write
// nothing, and a value that weakens a guard must need the owner confirm while the other keys are still written.
// In process only: presetRun reads a temp project and gets a stand-in for `settings set`, so no process starts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { presetArgs, presetExit, presetRun } from '../../../../plugin/scripts/orchestrator/setup.mjs';

const require = createRequire(import.meta.url);
const SP = require('../../../../plugin/scripts/orchestrator/lib/setupPresets.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

describe('preset keys', () => {
  it('every key a preset names exists in the settings registry', () => {
    expect(SP.missingKeys()).toEqual([]);
    for (const p of Object.values(SP.PRESETS) as { values: { key: string }[] }[])
      for (const v of p.values) expect(R.rowFor(v.key), v.key).not.toBeNull();
  });

  it('a preset key with no registry row is named (so the test above fails on a renamed key)', () => {
    expect(SP.missingKeys({ x: { values: [{ key: 'no.such.key', value: 'on' }], next: [] } })).toEqual(['x: no.such.key']);
  });

  it('solo keeps the defaults and writes nothing', () => {
    const plan = SP.planPreset('solo', {});
    expect(plan.rows).toEqual([]);
    expect(SP.presetLines(plan).join('\n')).toContain('nothing to change');
  });

  it('every preset value parses for its row', () => {
    for (const name of SP.NAMES) for (const r of SP.planPreset(name, {}).rows) expect(r.action, `${name} ${r.key}`).not.toBe('error');
  });

  // KS-S56 (RV97 L1): the shipped presets write without the owner confirm. A weakening value added to team or
  // unattended later would be skipped silently in setup's one-answer flow, so it fails here first.
  it('team and unattended write every key without a confirm (no weakens, no error) from the defaults', () => {
    for (const name of ['team', 'unattended']) {
      const rows = SP.planPreset(name, {}).rows;
      expect(rows.length, name).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.action, `${name} ${r.key}`).toBe('write');
        expect(r.weak, `${name} ${r.key}`).toBe(false);
      }
    }
  });

  it('team: one line per key and its two next commands, with nothing run', () => {
    const lines = SP.presetLines(SP.planPreset('team', {}));
    expect(lines[0]).toMatch(/^Preset team: a team sharing the repo/);
    expect(lines.filter((l: string) => /^ {2}push\.ciWatch: .* -> github$/.test(l))).toHaveLength(1);
    expect(lines.filter((l: string) => /^ {2}push\.pr: .* -> draft$/.test(l))).toHaveLength(1);
    const at = lines.indexOf('  Next (not run; each asks first):');
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1).map((l: string) => l.trim().split(/\s{2,}/)[0])).toEqual(['ravenseat setup --ci', 'ravenseat share on']);
  });

  it('an unknown preset is an error with the names', () => {
    expect(SP.planPreset('nope', {}).error).toContain('solo, team, unattended');
  });
});

// FLOW-FIX-1: push.pr draft without the batch branch in push.allowBranches made `ravenseat pr` stop for every team.
describe('team lets the batch branch out (push.allowBranches)', () => {
  const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');
  const today = require('../../../../plugin/scripts/orchestrator/lib/ghOutbound.js').batchBranch();
  const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
  const key = 'push.allowBranches';
  const rowOf = (allowBranches: unknown) => SP.planPreset('team', { config: { push: { allowBranches } } }).rows.find((r: { key: string }) => r.key === key);
  /** What `settings set` stores for the plan's row (the parser it uses). */
  const stored = (allowBranches: unknown) => SV.parseValue(R.rowFor(key), rowOf(allowBranches).raw, { now: allowBranches }).value;

  it("with the preset applied, today's batch branch is allowed", () => {
    expect(PG.allowedBranch(today, stored([]))).toBe(true);
    expect(rowOf([])).toMatchObject({ action: 'write', weak: false });
    expect(SP.presetLines(SP.planPreset('team', {}))).toContain('  push.allowBranches: none -> ravenseat/batch-*');
  });

  it('entries already there are kept, in their order, also with a comma in the name', () => {
    expect(stored(['feat/*', 'a,b', 'release'])).toEqual(['feat/*', 'a,b', 'release', 'ravenseat/batch-*']);
    expect(rowOf(['feat/*'])).toMatchObject({ old: 'feat/*', new: 'feat/* + ravenseat/batch-*' });
  });

  it('a list that already allows the batch branch is left as it is', () => {
    for (const list of [['ravenseat/batch-*'], ['x', 'ravenseat/*'], ['*']]) expect(rowOf(list).action, list.join()).toBe('same');
  });

  it('a value that is not a list of names is never written over: the row is skipped with the reason', () => {
    for (const bad of ['feat/*', ['feat/*', 7], { a: 1 }]) {
      const calls: string[] = [];
      const plan = SP.planPreset('team', { config: { push: { allowBranches: bad } } });
      const out = SP.applyPreset(plan, { write: (k: string) => (calls.push(k), { ok: true }) });
      expect(calls).toEqual(['push.ciWatch', 'push.pr']);
      expect(out.lines.join('\n')).toMatch(/push\.allowBranches: skipped \(.*queue\.config\.json/);
    }
  });
});

describe('weakening values', () => {
  // tracks.autoMerge on weakens a guard (its row has weakens); approvals.mode does not.
  const presets = {
    risky: { about: '', values: [{ key: 'tracks.autoMerge', value: 'on' }, { key: 'approvals.mode', value: 'queue' }], next: [] },
  };

  it('without the owner confirm the weakening key is skipped with one line, the other is written', () => {
    const plan = SP.planPreset('risky', { presets });
    const calls: string[] = [];
    const out = SP.applyPreset(plan, { write: (key: string) => (calls.push(key), { ok: true }) });
    expect(calls).toEqual(['approvals.mode']);
    const skip = out.lines.filter((l: string) => l.includes('tracks.autoMerge'));
    expect(skip).toHaveLength(1);
    expect(skip[0]).toMatch(/skipped, it weakens a guard.*--i-understand --by owner/);
    expect(out.failed).toBe(0);
  });

  it('with the owner confirm the weakening key is written and marked weak (settings set gets the flags)', () => {
    const plan = SP.planPreset('risky', { presets, confirmed: true });
    const calls: [string, string, { weak: boolean }][] = [];
    SP.applyPreset(plan, { write: (k: string, v: string, o: { weak: boolean }) => (calls.push([k, v, o]), { ok: true }) });
    expect(calls).toEqual([
      ['tracks.autoMerge', 'on', { weak: true }],
      ['approvals.mode', 'queue', { weak: false }],
    ]);
  });

  it('a value already in force is not written again', () => {
    const plan = SP.planPreset('risky', { presets, config: { approvals: { mode: 'queue' } } });
    expect(plan.rows.find((r: { key: string }) => r.key === 'approvals.mode').action).toBe('same');
  });

  it('a failed write is named and counted', () => {
    const plan = SP.planPreset('risky', { presets, confirmed: true });
    const out = SP.applyPreset(plan, { write: () => ({ ok: false, text: 'locked\nmore' }) });
    expect(out.failed).toBe(2);
    expect(out.lines).toContain('  approvals.mode: not written (locked)');
  });
});

describe('setup --preset arguments (presetArgs, presetExit)', () => {
  it('--i-understand alone is no confirm; with --by owner it is; --by someone else is not', () => {
    expect(presetArgs(['--preset', 'team', '--i-understand']).confirmed).toBe(false);
    expect(presetArgs(['--preset', 'team', '--by', 'owner']).confirmed).toBe(false);
    expect(presetArgs(['--preset', 'team', '--i-understand', '--by', 'owner']).confirmed).toBe(true);
    expect(presetArgs(['--preset', 'team', '--i-understand', '--by', 'ravenseat']).confirmed).toBe(false);
  });

  it('name, dry and target are read', () => {
    expect(presetArgs(['--preset', 'unattended', '--dry'])).toMatchObject({ name: 'unattended', dry: true, confirmed: false, target: null });
    expect(presetArgs(['--preset', 'solo', '--target', 'x']).target).toBe(path.resolve('x'));
  });

  it('usage errors: no name, a flag in place of the name, a stray flag, --target without a folder', () => {
    expect(presetArgs(['--preset']).error).toMatch(/^setup: use ravenseat setup --preset <solo\|team\|unattended>/);
    expect(presetArgs(['--preset', '--dry']).error).toMatch(/^setup: use/);
    expect(presetArgs(['--preset', 'team', '--settings']).error).toContain('run --settings on its own');
    expect(presetArgs(['--preset', 'team', '--target']).error).toContain('--target needs a folder');
  });

  it('the exit code follows the failed writes', () => {
    expect(presetExit({ failed: 0 })).toBe(0);
    expect(presetExit({ failed: 2 })).toBe(1);
    expect(presetExit(SP.applyPreset(SP.planPreset('nope', {}), {}))).toBe(1);
  });
});

describe('setup --preset (presetRun)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-preset-'));
    fs.writeFileSync(path.join(dir, 'queue.config.json'), '{ "dataFolder": "data", "approvals": { "mode": "ask" } }\n');
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data', 'queue.json'), '{ "tasks": [], "limits": { "dailyBudget": 5 } }\n');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const snapshot = () => ['queue.config.json', 'data/queue.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));

  it('--preset unattended --dry prints key, old and new value and writes nothing', () => {
    const before = snapshot();
    const calls: string[] = [];
    const out = presetRun(dir, { name: 'unattended', dry: true, write: (k: string) => (calls.push(k), { ok: true }), env: {} });
    expect(calls).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(fs.readdirSync(path.join(dir, 'data'))).toEqual(['queue.json']);
    const text = out.lines.join('\n');
    expect(out.lines[0]).toMatch(/^\[DRY\] Preset unattended/);
    expect(text).toContain('approvals.mode: ask -> night (would write)');
    expect(text).toMatch(/limits\.dailyBudget: \S+ -> \S+ \(would write\)/);
    expect(text).toContain('Next (not run');
  });

  it('without --dry each changed key goes to the writer, old values read from the project', () => {
    const calls: [string, string][] = [];
    const out = presetRun(dir, { name: 'unattended', write: (k: string, v: string) => (calls.push([k, v]), { ok: true }), env: {} });
    expect(calls).toEqual([
      ['approvals.mode', 'night'],
      ['limits.dailyBudget', '20'],
    ]);
    expect(out.failed).toBe(0);
  });
});

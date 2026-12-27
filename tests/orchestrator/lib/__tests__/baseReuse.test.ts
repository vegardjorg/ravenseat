// =============================================================
// baseReuse.test.ts: BASE-REUSE-1, why the base is unverified and what clears it (lib/baseHealth.js, lib/stuckSweep.js).
//
// Locks: (1) a merge that reused the track's green gate is shown with that reason, never as a stop by the time budget,
// and the stuck sweep starts no gate run for it; (2) a green full gate with evidence on the same commit, after the
// record, is shown as green, and nothing less clears it: another commit, an older run, a run with uncommitted changes,
// another writer or setup, a newer red run; (3) a real stop by the time budget keeps its text and its one full gate
// rerun; (4) a red or unknown base is never changed by the evidence.
// Pure: no process, no git. The real commands are in __tests__/mergeOnce.test.ts (BASE-REUSE-1).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

type Any = Record<string, unknown>;
type State = { current: Any | null; history: Any[] };
/* eslint-disable @typescript-eslint/no-require-imports */
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js') as {
  healthLine: (x: object) => string | null;
  boardHealth: (x: object) => { status: string; text: string } | null;
  verdict: (s: State, tip: string) => string;
  withFullGate: (s: State, x: { folder: string; cfg: object }) => State;
  unverifiedWhy: (e: object | null) => { kind: string; text: string };
};
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as {
  entry: (r: object) => Any;
  setupHash: (gates: object) => string;
  storeFile: (folder: string) => string;
  writeStore: (file: string, store: object) => void;
};
const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as {
  detect: (facts: object) => Array<Any & { state: string; text: string; next: string; action?: { args: string[] } }>;
  plan: (findings: object[]) => object[];
  act: (planned: object[], x: object) => { items: string[]; lines: string[] };
};

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const T1 = 'a'.repeat(40);
const T2 = 'b'.repeat(40);
const AT = '2026-12-27T12:00:00.000Z';
const LATER = '2026-12-27T12:10:00.000Z';
const EARLIER = '2026-12-27T11:50:00.000Z';
const NOW = Date.parse('2026-12-27T12:20:00.000Z');
const cfg = { gates: { quick: ['quick'], full: ['full-a', 'full-b'] } };

const base = { tip: T1, branch: 'main', status: 'unverified', at: AT, commands: ['quick'] };
const reused = { ...base, not_completed: true, note: "unverified: reused the tip's green gate cccccccccccc: no file overlaps" };
const batch = { ...base, not_completed: true, note: "unverified: merge --batch: the batch reused its tasks' green gates, so the tip itself has no gate verdict" };
const stopped = { ...base, timed_out: true, timed_out_gates: ['quick'], note: 'unverified: stopped by the time budget with no failed test' };
const waited = { ...base, not_completed: true, note: 'checked before merging A' };
const deferred = { ...base, not_completed: true, note: 'unverified: the quick gate was deferred at receive (slow)' };

const stateOf = (current: Any): State => ({ current, history: [current] });
const line = (state: State, tip = T1) => BH.healthLine({ state, tip, setup: { enabled: true }, branch: 'main', now: NOW }) ?? '';

/** A green full run on T1 after the record; `over` changes one thing. */
const run = (over: Any = {}) =>
  GE.entry({ sha: T1, kind: 'full', exit: 0, clean: true, gates: cfg.gates.full, setupHash: GE.setupHash(cfg.gates), time: LATER, mainTree: true, ...over });
function folderWith(entries: Any[]) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'base-reuse-'));
  temporary.push(folder);
  GE.writeStore(GE.storeFile(folder), { version: 1, entries });
  return folder;
}
const seen = (current: Any, entries: Any[]) => BH.withFullGate(stateOf(current), { folder: folderWith(entries), cfg });

describe('the reason of an unverified base', () => {
  it.each([['a merge', reused], ['a batch', batch]])('%s that reused a green gate says so, not a stop by the time budget', (_, entry) => {
    expect(BH.unverifiedWhy(entry).kind).toBe('reused');
    expect(line(stateOf(entry))).toMatch(/^BASE main: unverified at aaaaaaaaaaaa \(reused gate\)\. .*reused .*green gate/);
    expect(line(stateOf(entry))).not.toMatch(/time budget/);
    expect(BH.boardHealth({ state: stateOf(entry), tip: T1, setup: { enabled: true }, branch: 'main', now: NOW })?.text).toContain('(reused gate)');
  });

  it('the sweep says the same for a reused gate, wakes nobody and starts no gate run', () => {
    const found = SW.detect({ base: reused });
    expect(found).toHaveLength(1);
    expect(found[0].action).toBeUndefined();
    const r = SW.act(SW.plan(found), {});
    expect(r.items).toEqual([]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^STUCK unverified: base unverified at aaaaaaa: .*reused .*green gate/);
    expect(r.lines[0]).not.toMatch(/time budget|gates --full/);
  });

  it('a run really stopped by its time budget is still shown as that, with its one full gate rerun', () => {
    expect(line(stateOf(stopped))).toMatch(/^BASE main: unverified at aaaaaaaaaaaa \(time budget\)\. Stopped by its time budget 20 min ago/);
    const [f] = SW.detect({ base: stopped });
    expect(f.text).toBe('base unverified at aaaaaaa: stopped only by its time budget');
    expect(f.action?.args).toEqual(['--full', '--evidence', '--timeout-sec', '0']);
  });

  it.each([['a wait that ran out', waited, /did not complete/], ['a deferred gate', deferred, /deferred at receive/]])(
    '%s gives its own reason and keeps the full gate rerun: it was never tested',
    (_, entry, why) => {
      expect(line(stateOf(entry))).toMatch(why);
      expect(line(stateOf(entry))).not.toMatch(/time budget/);
      const [f] = SW.detect({ base: entry });
      expect(f.text).toMatch(why);
      expect(f.action?.args).toContain('--full');
    },
  );
});

describe('green full gate evidence on the base commit', () => {
  it.each([['reused', reused], ['stopped', stopped]])('clears the unverified line of a %s gate, in show, on the board and in the sweep', (_, entry) => {
    const s = seen(entry, [run()]);
    expect(BH.verdict(s, T1)).toBe('green');
    expect(line(s)).toBe('BASE main: GREEN at aaaaaaaaaaaa (checked 10 min ago, the full gate).');
    expect(SW.detect({ base: s.current })).toEqual([]);
    expect(s.history).toEqual([entry]); // the record itself is not rewritten
  });

  it.each<[string, Any[]]>([
    ['no evidence', []],
    ['evidence for another commit', [run({ sha: T2 })]],
    ['a red full run', [run({ exit: 1, failed: ['full-a'] })]],
    ['a run that did not run every full command', [run({ gates: ['full-a'] })]],
    ['a green quick run', [run({ kind: 'quick', gates: ['quick'] })]],
    ['a run with uncommitted changes', [run({ clean: false })]],
    ['a run before the record', [run({ time: EARLIER })]],
    ['a run with a time that cannot be read', [run({ time: 'x' })]],
    ['a run under another setup', [run({ setupHash: GE.setupHash({ quick: ['other'], full: ['other'] }) })]],
    ['another writer', [{ ...run(), writer: 'someone' }]],
    ['a red full run after the green one', [run(), run({ exit: 1, failed: ['full-a'] })]],
    ['a red quick run after the green one', [run(), run({ kind: 'quick', gates: ['quick'], exit: 1, failed: ['quick'] })]],
  ])('%s does not clear it', (_, entries) => {
    expect(BH.verdict(seen(reused, entries), T1)).toBe('unverified');
  });

  it('a red base stays red, and a commit with no record stays unknown', () => {
    const red = { ...base, status: 'red', failed: 'quick', fix_task: 'A-BASE1' };
    expect(line(seen(red, [run()]))).toMatch(/^BASE main: RED at aaaaaaaaaaaa/);
    expect(BH.verdict(seen(reused, [run({ sha: T2 })]), T2)).toBe('unknown');
  });

  it('a store that cannot be read clears nothing', () => {
    const folder = folderWith([]);
    fs.writeFileSync(GE.storeFile(folder), '{ broken');
    expect(BH.verdict(BH.withFullGate(stateOf(reused), { folder, cfg }), T1)).toBe('unverified');
  });
});

// =============================================================
// batchMergeAudit2.test.ts: the pure rules of BM-AUDIT-2, the P1 findings of the batch merge audit
// (plans/batch-merge-audit-2026-12-12.md) in lib/batchMerge.js. No process is started here; the CLI smoke tests are
// in batchMergeAudit2.e2e.test.ts.
//
// Locks: (P1-3.1) findCulprit narrows its search to what the mapped check proved (no prefix asked twice); (P1-3.2)
// filesRunEnv gives the red-files run the batch gate's QUEUE_GATE_BASE and run kind; (P1-4.1) mergeReady reads the
// evidence store's fact; (P1-4.2) planFromJson reads the plan's JSON line, never a text line; (P1-4.3) the auto
// batch's lock and memory are written whole (a write that dies part way leaves the old file, or none); (P1-1)
// addedFiles derives the ACMR list from name-status, readOnce reads once.
// =============================================================

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true }); } catch { /* left for the OS */ }
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

const chainOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `T${i + 1}`, commit: `c${i + 1}`, files: [`T${i + 1}.test.ts`] }));
const filesOf = (c: { files: string[] }) => c.files;
/** filesRed for "red from prefix k on", recording every sha it is asked about. */
const recorder = (k: number) => {
  const asked: string[] = [];
  const filesRed = (sha: string) => {
    asked.push(sha);
    return sha !== 'base' && Number(sha.slice(1)) >= k;
  };
  return { asked, filesRed };
};

describe('BM-AUDIT-2 P1-3.1: findCulprit narrows the search after the mapped check', () => {
  it('green on the mapped prefix: the search starts after it, and no prefix is run twice', () => {
    // T2's diff holds the failing file, but T4 broke it: green on prefix 2, so the search is over (2, 5].
    const { asked, filesRed } = recorder(4);
    const r = BM.findCulprit({ base: 'base', chain: chainOf(5), failing: ['T2.test.ts'], filesRed, filesOf });
    expect(r.id).toBe('T4');
    expect(asked).toEqual(['c5', 'base', 'c2', 'c3', 'c4']);
    // Main's code searched [0, 5] again and ran c2 a second time.
    expect(new Set(asked).size).toBe(asked.length);
    expect(r.runs).toBe(5);
  });

  it('red before the mapped task: the search stays before it', () => {
    // T7's diff holds the failing file, but T1 broke it: red on prefixes 7 and 6, so the search is over (0, 6].
    const { asked, filesRed } = recorder(1);
    const r = BM.findCulprit({ base: 'base', chain: chainOf(8), failing: ['T7.test.ts'], filesRed, filesOf });
    expect(r.id).toBe('T1');
    expect(asked).toEqual(['c8', 'base', 'c7', 'c6', 'c3', 'c1']);
    // Main's code searched [0, 8]: c4, c2, c1 (seven runs).
    expect(r.runs).toBe(6);
  });

  it('the mapped task is still blamed directly when its prefix check holds', () => {
    const { filesRed } = recorder(3);
    const r = BM.findCulprit({ base: 'base', chain: chainOf(5), failing: ['T3.test.ts'], filesRed, filesOf });
    expect(r).toMatchObject({ id: 'T3', how: expect.stringMatching(/own diff/) });
  });
});

describe('BM-AUDIT-2 P1-3.2: the red-files run gets the batch gate environment', () => {
  it('QUEUE_GATE_BASE is the base head and QUEUE_GATE_RUN evidence, never the caller values', () => {
    const env = BM.filesRunEnv({ PATH: 'x', QUEUE_GATE_BASE: 'stale', QUEUE_GATE_RUN: 'own' }, { base: 'abc123' });
    expect(env).toMatchObject({ PATH: 'x', QUEUE_GATE_BASE: 'abc123', QUEUE_GATE_RUN: 'evidence' });
    const none = BM.filesRunEnv({ QUEUE_GATE_BASE: 'stale' }, { base: null });
    expect(none.QUEUE_GATE_BASE).toBeUndefined();
  });
});

describe('BM-AUDIT-2 P1-4.1: mergeReady reads the evidence store fact', () => {
  const task = (gate: Record<string, unknown>) => ({ id: 'A', status: 'review', gate_check: gate });
  it('a red entry on the tip after a deferred receive gate is not ready', () => {
    const o = task({ ok: null, tip: 't1', state: 'deferred' });
    expect(BM.mergeReady(o, { tip: 't1' }).ok).toBe(true);
    // Main's code had no gate fact: this was ready, and the pulse started a run for it.
    expect(BM.mergeReady(o, { tip: 't1', gate: 'red' })).toEqual({ ok: false, reason: 'the gate evidence on its tip is red' });
  });
  it('green, deferred, stale or no fact leave receive record to decide', () => {
    const o = task({ ok: true, tip: 't1' });
    for (const gate of ['green', 'deferred', 'timeout', 'stale', 'missing', null]) expect(BM.mergeReady(o, { tip: 't1', gate }).ok).toBe(true);
  });
});

describe('BM-AUDIT-2 P1-4.2: planFromJson reads the plan JSON line', () => {
  const json = JSON.stringify({
    verdict: 'BATCH', chain: ['A', 'B'], solo: [{ id: 'C', reason: 'its test pick is 2 %' }], next: [{ id: 'D', reason: 'a conflict' }],
    lines: ['VERDICT: BATCH A B (x)'],
  });
  it('reads the last JSON line; a NOTE or an indented line before it is never a task id', () => {
    const text = `NOTE: something\n  X: looks like a solo line\nVERDICT: SOLO Z (x)\n${json}\n`;
    expect(BM.planFromJson(text)).toEqual({
      verdict: 'BATCH', chain: ['A', 'B'], solo: [{ id: 'C', reason: 'its test pick is 2 %' }], next: [{ id: 'D', reason: 'a conflict' }],
      lines: ['VERDICT: BATCH A B (x)'],
    });
    // autoSteps takes it as parsePlan's shape: the batch, then the cost-solo merge.
    expect(BM.autoSteps(BM.planFromJson(text), ['A', 'B', 'C', 'D']).steps.map((s: { args: string[] }) => s.args.join(' '))).toEqual([
      'merge --batch A B',
      'merge C',
    ]);
  });
  it('no JSON line, a broken one, or ids that are not task ids: null or dropped', () => {
    expect(BM.planFromJson('VERDICT: BATCH A B (x)\n')).toBeNull();
    expect(BM.planFromJson('{ not json\n')).toBeNull();
    expect(BM.planFromJson(JSON.stringify({ verdict: 'BATCH', chain: ['A', '--force', 'B'] })).chain).toEqual(['A', 'B']);
    expect(BM.planFromJson(JSON.stringify({ verdict: 'MAYBE', chain: [] })).verdict).toBeNull();
  });
  it('verdictOf reads verdictLine', () => {
    expect(BM.verdictOf(BM.verdictLine({ ids: ['A', 'B'], cost: { pays: true, text: 't' }, minSize: 2 }))).toBe('BATCH');
    expect(BM.verdictOf(BM.verdictLine({ ids: ['A'], minSize: 2 }))).toBe('SOLO');
  });
});

describe('BM-AUDIT-2 P1-4.3: the auto batch lock and memory are written whole', () => {
  const folder = () => {
    const f = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bm-audit2-auto-')));
    temporary.push(f);
    return f;
  };
  /** fs.writeFileSync that writes the first 5 characters and then fails (a write that dies part way). */
  const dyingWrites = () => {
    const real = fs.writeFileSync;
    return vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView) => {
      real(file, String(data).slice(0, 5));
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }) as typeof fs.writeFileSync);
  };

  it('a memory write that dies part way leaves the last memory readable', () => {
    const f = folder();
    expect(BM.writeAutoMemory(f, { key: 'A,B@abc', at: 'x', ids: ['A', 'B'] })).toBe(true);
    dyingWrites();
    expect(BM.writeAutoMemory(f, { key: 'A,B,C@abc', at: 'y', ids: ['A', 'B', 'C'] })).toBe(false);
    vi.restoreAllMocks();
    // Main's code wrote straight into auto-batch.json: half a file, read as no memory at all.
    expect(BM.readAutoMemory(f)).toMatchObject({ key: 'A,B@abc' });
    expect(fs.readdirSync(f).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('a lock refresh that dies part way leaves the lock whole', () => {
    const f = folder();
    expect(BM.takeAutoLock(f, { now: Date.parse('2026-12-14T10:00:00Z'), key: 'k' }).ok).toBe(true);
    dyingWrites();
    expect(BM.refreshAutoLock(f, { now: Date.parse('2026-12-14T10:05:00Z') })).toBe(false);
    vi.restoreAllMocks();
    const lock = JSON.parse(fs.readFileSync(path.join(f, 'auto-batch.lock'), 'utf8'));
    expect(lock).toMatchObject({ pid: process.pid, at: '2026-12-14T10:00:00.000Z', key: 'k' });
    expect(BM.refreshAutoLock(f, { now: Date.parse('2026-12-14T10:06:00Z') })).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(f, 'auto-batch.lock'), 'utf8')).at).toBe('2026-12-14T10:06:00.000Z');
    BM.releaseAutoLock(f);
  });

  it('a lock take that dies part way leaves no half lock behind', () => {
    const f = folder();
    dyingWrites();
    expect(BM.takeAutoLock(f, { key: 'k' }).ok).toBe(false);
    vi.restoreAllMocks();
    // Main's code left a five-character auto-batch.lock, read as held by a run that has just started.
    expect(fs.existsSync(path.join(f, 'auto-batch.lock'))).toBe(false);
    expect(fs.readdirSync(f)).toEqual([]);
    expect(BM.takeAutoLock(f, { key: 'k' }).ok).toBe(true);
    // The create stays exclusive: a second take finds it held.
    expect(BM.takeAutoLock(f, { key: 'k', pid: process.pid + 1 }).ok).toBe(false);
    BM.releaseAutoLock(f);
  });
});

describe('BM-AUDIT-2 P1-1: one read, one diff', () => {
  it('addedFiles is the ACMR list from name-status: new path of a rename or copy, no deletes', () => {
    const changes = [
      { status: 'A', paths: ['a.js'] },
      { status: 'M', paths: ['m.js'] },
      { status: 'D', paths: ['gone.js'] },
      { status: 'R', paths: ['old.js', 'new.js'] },
      { status: 'C', paths: ['src.js', 'copy.js'] },
      { status: 'T', paths: ['link'] },
      { status: 'M', paths: ['m.js'] },
    ];
    expect(BM.addedFiles(changes)).toEqual(['a.js', 'm.js', 'new.js', 'copy.js']);
    expect(BM.addedFiles([])).toEqual([]);
  });

  it('readOnce reads on the first call only, and never when not called', () => {
    let reads = 0;
    const r = BM.readOnce(() => ++reads);
    expect(reads).toBe(0);
    expect([r(), r(), r(), r(), r()]).toEqual([1, 1, 1, 1, 1]);
    expect(reads).toBe(1);
    let tries = 0;
    const bad = BM.readOnce(() => {
      tries++;
      throw new Error('unreadable');
    });
    expect(() => bad()).toThrow('unreadable');
    expect(() => bad()).toThrow('unreadable');
    expect(tries).toBe(1);
  });

  it('parseRed already keeps the tenth file when gates.mjs cuts the list with (+N more) (P1-5.1 holds on main)', () => {
    const files = Array.from({ length: 10 }, (_, i) => `f${i}.test.ts`).join(', ');
    const r = BM.parseRed(`RED: 1 of 1\nRed test files (12): ${files} (+2 more). Run only them: npx vitest run x\n`);
    expect(r.files).toHaveLength(10);
    expect(r.files[9]).toBe('f9.test.ts');
    expect(r.complete).toBe(false);
  });
});

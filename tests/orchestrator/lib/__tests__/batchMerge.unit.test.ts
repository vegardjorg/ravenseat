// =============================================================
// batchMerge.unit.test.ts: `ravenseat merge --batch` (lib/batchMerge.js), the pure rules.
//
// Moved unchanged from batchMerge.test.ts (TEST-TOP-SLOW-1), so they run in the unit pool: no process, no git, no repo
// (fake git functions, and a temp folder where a rule writes a file).
// Locks: eligibility, the merge-tree and red-line parsers, the binary search and the culprit search, the batch gate logs'
// folder, the cost rules, receive's gate line, the baseline check, the lock identity, the landing of the tip, mergeOfTip,
// the sync recheck, the resume wiring, the reuse of path-skipped evidence, the verdict rules, and the rules of the auto
// batch and the auto merge of one.
// The runs of queue.mjs against temporary repos are in batchMerge.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { closingText } from '../../../../plugin/scripts/orchestrator/cli/gates/output.mjs';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('lib/batchMerge.js: the pure rules', () => {
  it('eligibility names the first reason a task merges solo', async () => {
    const o = { id: 'X', status: 'review', class: 'K' };
    const ok = { tip: 'a'.repeat(40), ahead: 1, gate: 'green', done: 'off' };
    expect(BM.eligibility(o, ok)).toEqual({ ok: true, reason: null });
    expect(BM.eligibility({ ...o, status: 'running' }, ok).reason).toMatch(/not review/);
    expect(BM.eligibility(o, { ...ok, gate: 'missing' }).reason).toMatch(/no green gate/);
    expect(BM.eligibility({ ...o, migr_block: '3600-3609' }, ok).reason).toMatch(/migration/);
    expect(BM.eligibility(o, { ...ok, mergeHooks: true }).reason).toMatch(/merge.hooks/);
    // Both keep the task solo; only the words tell a guard that warns from one that stops.
    const guardStop = '.claude/settings.json';
    expect(BM.eligibility(o, { ...ok, guardStop, guardEased: true })).toEqual({
      ok: false,
      reason: `the merge guard warns on a protected path, so it merges solo: ${guardStop}`,
    });
    for (const guardEased of [false, undefined])
      expect(BM.eligibility(o, { ...ok, guardStop, guardEased })).toEqual({ ok: false, reason: `the merge guard stops its own diff: ${guardStop}` });
    expect(BM.eligibility(o, { ...ok, wiringOpen: 2 }).reason).toMatch(/wiring/);
    // WIRE-BATCH-1: exact-text items go in; any other keeps the task solo with the reason.
    expect(BM.eligibility(o, { ...ok, wiringOpen: 1, wiringBatch: [{ id: 'W1', file: 'a.ts', full: 'after `a`: `b`' }] }).ok).toBe(true);
    expect(BM.eligibility(o, { ...ok, wiringOpen: 2, wiringWhy: 'W2 is free text, not exact text' }).reason).toBe(
      '2 open wiring item(s) (done waits for them): W2 is free text, not exact text',
    );
    // RV-BM1: the solo merge's guards.
    expect(BM.eligibility(o, { ...ok, identityStop: 'the git identity looks like a test' }).reason).toMatch(/git identity/);
    expect(BM.eligibility(o, { ...ok, hotspots: ['src/routes.ts'] }).reason).toMatch(/hotspot\(s\) not agreed.*src\/routes\.ts/);
    expect(BM.eligibility(o, { ...ok, ownerRowsStop: '1 owner row(s) not in the owner log' }).reason).toMatch(/owner row/);
    expect(BM.eligibility(o, { ...ok, shareStop: 'A commit tracks what must stay out of git' }).reason).toMatch(/stay out of git/);
  });

  it('parseMergeTree, parseRed and setupOf', async () => {
    const oid = 'b'.repeat(40);
    const blob = 'c'.repeat(40);
    const out = `${oid}\u0000100644 ${blob} 1\tCHANGELOG.md\u0000100644 ${blob} 2\tCHANGELOG.md\u0000\u0000`;
    expect(BM.parseMergeTree(out)).toMatchObject({ tree: oid, files: ['CHANGELOG.md'] });
    expect(BM.parseMergeTree(`${oid}\u0000`).files).toEqual([]);
    const red = 'x\nRed test files (2): a.test.ts, b.test.ts. Run only them: npx vitest run a.test.ts b.test.ts\n';
    expect(BM.parseRed(red)).toEqual({ files: ['a.test.ts', 'b.test.ts'], complete: true, commands: ['npx vitest run a.test.ts b.test.ts'] });
    expect(BM.parseRed('ALL GREEN')).toEqual({ files: [], complete: false, commands: [] });
    expect(BM.setupOf({})).toMatchObject({ maxSize: 5, minSize: 2, unionFiles: ['CHANGELOG.md'] });
    expect(BM.setupOf({ mergeBatch: { maxSize: 99 } }).maxSize).toBe(5);
    expect(BM.isUnionFile('docs/CHANGELOG.md')).toBe(true);
    expect(BM.subjectFor('queue/A')).toBe("Merge branch 'queue/A'");
    expect(BM.subjectFor('queue/A', 'develop')).toBe("Merge branch 'queue/A' into develop");
  });

  it('findCulprit: a mapped task is checked on its prefix; otherwise a binary search over the prefixes', async () => {
    const chain = ['T1', 'T2', 'T3', 'T4', 'T5'].map((id, i) => ({ id, commit: `c${i + 1}`, files: [`${id}.js`] }));
    const redFrom = (k: number) => (sha: string) => sha !== 'base' && Number(sha.slice(1)) >= k;
    const asked: string[] = [];
    const filesRed = (s: string) => {
      asked.push(s);
      return redFrom(4)(s);
    };
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x.test.ts'], filesRed }).id).toBe('T4');
    expect(asked[0]).toBe('c5'); // the batch tip first: the red must hold there before anything is blamed
    expect(asked.length).toBeLessThanOrEqual(5);
    const filesOf = (c: { files: string[] }) => c.files;
    const mapped = BM.findCulprit({ base: 'base', chain, failing: ['T2.js'], filesRed: redFrom(2), filesOf });
    expect(mapped.id).toBe('T2');
    expect(mapped.how).toMatch(/own diff/);
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => true }).id).toBeNull();
    const full = BM.findCulprit({ base: 'base', chain, gateRed: redFrom(3) });
    expect(full.id).toBe('T3');
    expect(full.fullRuns).toBeLessThanOrEqual(3);
  });

  it('findCulprit blames no task on a flake (green on the tip) or on a run without a verdict', async () => {
    const chain = ['T1', 'T2', 'T3'].map((id, i) => ({ id, commit: `c${i + 1}` }));
    // The failing files are green on the tip when run alone: the gate's red was a flake, not T1 or T3.
    const flake = BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => false });
    expect(flake.id).toBeNull();
    expect(flake.how).toMatch(/flake/);
    expect(flake.runs).toBe(1);
    // A file run without a verdict (cut off) on the tip, or during the search: no blame, notRun.
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: () => null })).toMatchObject({ id: null, notRun: true });
    const midNull = (s: string) => (s === 'base' ? false : s === 'c3' ? true : null);
    expect(BM.findCulprit({ base: 'base', chain, failing: ['x'], filesRed: midNull })).toMatchObject({ id: null, notRun: true });
    // A full gate run that did not complete (gates.mjs exit 3 or 4) is null, never red: no blame on T1.
    expect(BM.findCulprit({ base: 'base', chain, gateRed: () => null })).toMatchObject({ id: null, notRun: true });
    expect(BM.firstRed(0, 4, () => null)).toEqual({ k: null, runs: 1, notRun: true });
  });

  it('P1-4: foldFragment refuses a symlink fragment and never folds one the merged tree no longer holds', async () => {
    const calls: string[][] = [];
    const row = (mode: string) => `${mode} blob ${'c'.repeat(40)}\tchangelog.d/A.md\u0000`;
    const stub = (tipMode: string, inTree: boolean) => (args: string[]) => {
      calls.push(args);
      if (args[0] === 'ls-tree' && args[2] === 'tip') return { code: 0, out: row(tipMode), err: '' };
      if (args[0] === 'ls-tree' && args[2] === 'tree') return { code: 0, out: inTree ? row('100644') : '', err: '' };
      return { code: 0, out: 'Added: x\n', err: '' };
    };
    const link = BM.foldFragment(stub('120000', true), { tree: 'tree', tip: 'tip', id: 'A' });
    expect(link.tree).toBeNull();
    expect(link.line).toMatch(/CHANGELOG NOT FOLDED A: changelog\.d\/A\.md: mode 120000 \(a symlink\)/);
    expect(calls.some((c) => c[0] === 'cat-file')).toBe(false);
    expect(BM.foldFragment(stub('100644', false), { tree: 'tree', tip: 'tip', id: 'A' })).toEqual({ tree: null, line: null });
  });

  it('runBatch: a culprit search cut off by a gate without a verdict lands nothing and blames nobody', async () => {
    const calls: string[] = [];
    const candidates = ['T1', 'T2', 'T3'].map((id, i) => ({ id, branch: `queue/${id}`, tip: `t${i + 1}` }));
    // pack is real; a stub git gives every merge the same clean tree and a new commit id.
    let n = 0;
    const git = (args: string[]) => {
      if (args[0] === 'merge-tree') return { code: 0, out: `${'a'.repeat(40)}\u0000`, err: '' };
      if (args[0] === 'commit-tree') return { code: 0, out: `${String(++n).padStart(40, '0')}\n`, err: '' };
      return { code: 0, out: '', err: '' };
    };
    // The batch gate is red with unknown files; the full-gate search's first run does not complete.
    const gate = (sha: string) => {
      calls.push(sha);
      return calls.length === 1 ? { ok: false } : { ok: false, notRun: 'gates.mjs exit 3 (no verdict)' };
    };
    const r = BM.runBatch({ git, base: 'b'.repeat(40), candidates, gate });
    expect(calls).toHaveLength(2);
    expect(r.landed).toEqual([]);
    expect(r.culprits).toEqual([]);
    expect(r.stop).toMatch(/did not complete/);
    expect(r.waiting.map((w: { reason: string }) => w.reason)).toContain('the culprit search did not complete');
  });
});

describe('GATE-LOGS-TIDY-1: batch gate logs go under gate-logs/', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  const folderOf = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-logs-'));
    dirs.push(d);
    return d;
  };

  it('a batch-merge log path is under gate-logs/ (the folder is made), never loose in the data folder', () => {
    const folder = folderOf();
    const { logFile, outFile } = BM.batchGateLogs(folder, 2);
    expect(logFile).toBe(path.join(folder, 'gate-logs', 'merge-batch-gates-2.log'));
    expect(outFile).toBe(path.join(folder, 'gate-logs', 'merge-batch-gates-2.stdout.log'));
    expect(fs.statSync(path.join(folder, BM.GATE_LOG_DIR)).isDirectory()).toBe(true);
  });

  it('loose logs from before move into gate-logs/; a loose one older than the same name there is removed; others stay', () => {
    const folder = folderOf();
    for (const n of ['merge-batch-gates-1.log', 'merge-batch-gates-1.stdout.log', 'merge-batch-gates-2.log', 'queue.json', 'merge-batch-gates-x.log'])
      fs.writeFileSync(path.join(folder, n), `loose ${n}`);
    fs.mkdirSync(path.join(folder, 'gate-logs'));
    fs.writeFileSync(path.join(folder, 'gate-logs', 'merge-batch-gates-2.log'), 'newer');
    expect(BM.tidyLooseBatchLogs(folder).sort()).toEqual(['merge-batch-gates-1.log', 'merge-batch-gates-1.stdout.log', 'merge-batch-gates-2.log']);
    expect(fs.readdirSync(folder).sort()).toEqual(['gate-logs', 'merge-batch-gates-x.log', 'queue.json']);
    expect(fs.readFileSync(path.join(folder, 'gate-logs', 'merge-batch-gates-1.log'), 'utf8')).toBe('loose merge-batch-gates-1.log');
    expect(fs.readFileSync(path.join(folder, 'gate-logs', 'merge-batch-gates-2.log'), 'utf8')).toBe('newer');
    // Nothing loose and no data folder: nothing to do, never a throw.
    expect(BM.tidyLooseBatchLogs(folder)).toEqual([]);
    expect(BM.tidyLooseBatchLogs(path.join(folder, 'missing'))).toEqual([]);
  });
});

// ---- MB-1: the cost verdict of merge --batch --plan and the pulse trigger ----------------------------------------------

/** test-runs.jsonl rows: quick gates with a full pick at `quick` s and whole-suite runs at `full` s, plus rows that do not count. */
function runRows(quick: number, full: number): string {
  const rows = [
    { via: 'test:changed', mode: 'some', gate: true, run_s: 5 },
    { via: 'test:changed', mode: 'full', gate: true, list: true, run_s: 1 },
    { via: 'test:changed', mode: 'full', gate: true, run_s: quick },
    { via: 'vitest', mode: 'some', run_s: 3 },
    { via: 'vitest', mode: 'full', run_s: full },
  ];
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

describe('MB-1: the pure cost rules', () => {
  it('pickShare reads the last pick line: FULL is 1, <n> of <total> is the share, none is unknown', async () => {
    expect(BM.pickShare('test:changed: 62 of 620 test files (3 changed files)')).toBeCloseTo(0.1);
    expect(BM.pickShare('test:changed: FULL: package.json changed')).toBe(1);
    expect(BM.pickShare('x\ntest:changed: 10 of 100 test files\ntest:changed: 50 of 100 test files\n')).toBe(0.5);
    // A test title that mentions FULL inside a line is no pick line.
    expect(BM.pickShare('   ✓ the parts > without it the whole suite (FULL)\nALL GREEN')).toBeNull();
    expect(BM.pickShare('NOT COMPLETED: waited 30 min for a gate queue slot')).toBeNull();
  });

  it('runTimes takes the median of the newest quick gates with a full pick (Q) and of the whole-suite runs (F)', async () => {
    const rows = runRows(600, 1500).trim().split('\n').map((l) => JSON.parse(l));
    expect(BM.runTimes(rows)).toEqual({ Q: 600, F: 1500 });
    const many = [100, 200, 300, 400, 500, 600, 700].map((s) => ({ via: 'vitest', mode: 'full', run_s: s }));
    expect(BM.runTimes(many).F).toBe(500); // the newest five: 300..700
    expect(BM.runTimes([])).toEqual({ Q: null, F: null });
    // HF-2: the whole suite logs through test-phases (phase main); the consistency phase is not a whole-suite time.
    const phases = [
      { via: 'test-phases', phase: 'consistency', mode: 'some', run_s: 20 },
      { via: 'test-phases', phase: 'main', mode: 'full', run_s: 1400 },
    ];
    expect(BM.runTimes(phases).F).toBe(1400);
  });

  it('batchCost and verdictLine: BATCH when sum(share) x Q >= 1.5 x F, SOLO when not, BATCH unchecked without run times', async () => {
    const pays = BM.batchCost({ shares: [1, 0.5, null], Q: 600, F: 600 });
    expect(pays).toMatchObject({ sum: 2.5, pays: true });
    expect(BM.verdictLine({ ids: ['A', 'B', 'C'], cost: pays })).toMatch(/^BATCH A B C \(picks 2\.50 x quick 10\.0 min = 25\.0 min >= 1\.5 x full 10\.0 min/);
    const cheap = BM.batchCost({ shares: [0.3, 0.3], Q: 600, F: 600 });
    expect(cheap.pays).toBe(false);
    expect(BM.verdictLine({ ids: ['A', 'B'], cost: cheap })).toMatch(/^SOLO A B \(.*solo quick gates are cheaper\)$/);
    const unknown = BM.batchCost({ shares: [1, 1], Q: null, F: 600 });
    expect(unknown.pays).toBeNull();
    expect(BM.verdictLine({ ids: ['A', 'B'], cost: unknown })).toMatch(/^BATCH A B \(one gate run for 2; .*not checked\)$/);
    expect(BM.verdictLine({ ids: ['A'], cost: pays })).toBe('SOLO A (a batch needs 2 in the chain)');
  });

  it('eligibility: a small pick no longer makes a task solo (HF-4: the chain cost rule decides)', async () => {
    const o = { id: 'X', status: 'review', class: 'K' };
    const ok = { tip: 'a'.repeat(40), ahead: 1, gate: 'green', done: 'off' };
    expect(BM.eligibility(o, { ...ok, pick: 0.09 }).ok).toBe(true);
    expect(BM.eligibility(o, { ...ok, pick: 0.2 }).ok).toBe(true);
    expect(BM.eligibility(o, { ...ok, pick: null }).ok).toBe(true);
  });

  it('batchTrigger: three eligible, or two with review at maxReview, and only when the cost rule holds', async () => {
    const yes = { pays: true };
    expect(BM.batchTrigger({ eligible: 3, review: 3, maxReview: 5, cost: yes })).toBe(true);
    expect(BM.batchTrigger({ eligible: 2, review: 3, maxReview: 5, cost: yes })).toBe(false);
    expect(BM.batchTrigger({ eligible: 2, review: 3, maxReview: 3, cost: yes })).toBe(true);
    expect(BM.batchTrigger({ eligible: 2, review: 3, maxReview: null, cost: yes })).toBe(false);
    expect(BM.batchTrigger({ eligible: 4, review: 4, maxReview: 5, cost: { pays: false } })).toBe(false);
    expect(BM.batchTrigger({ eligible: 4, review: 4, maxReview: 5, cost: { pays: null } })).toBe(false);
  });
});

// ---- KS-S7-REST-1 (GATE-STATE-1 review L1): receive's line says solo when the batch would send the task solo --------------

describe('receiveGateLine: BATCH GATE DECIDES only when the task joins a batch', () => {
  it('a waiver in the store: the batch line, with the autoBatch-off hint', () => {
    const on = BM.receiveGateLine({ id: 'A', status: 'deferred', joinsBatch: true, autoBatch: 2, cli: 'rs' });
    expect(on).toMatch(/^BATCH GATE DECIDES: A's quick gate was deferred \(wide\) at receive/);
    expect(on).not.toMatch(/autoBatch is off/);
    const off = BM.receiveGateLine({ id: 'A', status: 'timeout', joinsBatch: true, autoBatch: 0, cli: 'rs' });
    expect(off).toMatch(/stopped at its time budget with no failing test/);
    expect(off).toMatch(/merge\.autoBatch is off, so no batch starts by itself: run rs merge A/);
  });

  it('no waiver the batch reads (an open gate-red block, or no store entry): the solo line, never BATCH GATE DECIDES', () => {
    const red = BM.receiveGateLine({ id: 'A', status: 'deferred', joinsBatch: false, soloWhy: 'a gate-red block is still open', cli: 'rs' });
    expect(red).not.toMatch(/BATCH GATE/);
    expect(red).toMatch(/^MERGE GATE DECIDES: A's quick gate was deferred \(wide\) at receive/);
    expect(red).toMatch(/A merges solo, not in a batch \(a gate-red block is still open\): rs merge A runs its quick gates on the tip/);
    const none = BM.receiveGateLine({ id: 'A', status: 'timeout', joinsBatch: false, cli: 'rs' });
    expect(none).toMatch(/merges solo, not in a batch \(no waiver in the evidence store\)/);
  });

  it('a green, red or skipped gate gets no line', () => {
    for (const status of ['green', 'red', 'off', undefined]) expect(BM.receiveGateLine({ id: 'A', status, joinsBatch: true })).toBeNull();
  });
});

describe('AUD-B6-3: the baseline check, the lock identity, the release on exit and the landing of the tip', () => {
  const RM = require('../../../../plugin/scripts/orchestrator/lib/ratchetMerge.js');
  const { EventEmitter } = require('node:events');
  const okFacts = { tip: 'a'.repeat(40), ahead: 1, gate: 'green', done: 'off' };

  it('a batch member that raises a baseline gets guardStop and goes solo; one that lowers it stays in', () => {
    const BL = 'tests/guards/x.baseline.json';
    const body = (n: number) => `${JSON.stringify({ about: 'x', files: { 'a.test.ts': n } }, null, 2)}\n`;
    const git = (tipText: string) => (...args: string[]) => {
      if (args[0] === 'diff') return { status: 0, stdout: `M\0${BL}\0` };
      if (args[0] === 'merge-base') return { status: 0, stdout: 'fork\n' };
      // The fork and the current base (RATCHET-MAIN-1 reads it again) hold the old count; only the tip changes it.
      if (args[0] === 'show') return { status: 0, stdout: args[1].startsWith('fork:') || args[1].startsWith('refs/heads/main:') ? body(5) : tipText };
      return { status: 1, stdout: '' };
    };
    const o = { id: 'X', status: 'review', class: 'K' };
    const raised = BM.baselineStop(RM.raises({ tip: 't', base: 'refs/heads/main', git: git(body(6)) }));
    expect(raised).toMatch(/raises a ratchet baseline \(tests\/guards\/x\.baseline\.json\)/);
    const e = BM.eligibility(o, { ...okFacts, guardStop: raised });
    expect(e.ok).toBe(false);
    expect(e.reason).toMatch(/merge guard stops its own diff: it raises a ratchet baseline/);
    // A lowered or unchanged baseline: no stop, the task stays in the batch.
    expect(BM.baselineStop(RM.raises({ tip: 't', git: git(body(4)) }))).toBeNull();
    expect(BM.eligibility(o, { ...okFacts, guardStop: BM.baselineStop([]) })).toEqual({ ok: true, reason: null });
  });

  it('a batch lock held by a reused pid with another start time is taken over; the same start time stays held', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchrun-id-'));
    temporary.push(folder);
    const name = BM.BATCH_RUN_LOCK;
    const now = Date.now();
    const taken = now - 10 * 60_000;
    expect(BM.takeAutoLock(folder, { pid: 101, now: taken, key: 'A', name, identity: { isAlive: () => true, startTimeOf: () => taken - 1000 } })).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))).toMatchObject({ pid: 101, started: new Date(taken).toISOString() });
    // The holder refreshes (at moves, started stays): still the same run, held.
    expect(BM.refreshAutoLock(folder, { pid: 101, now, name })).toBe(true);
    const same = { isAlive: () => true, startTimeOf: () => taken - 1000, uptime: 86_400 };
    expect(BM.readAutoLock(folder, { now, name, identity: same })).toMatchObject({ pid: 101, key: 'A' });
    expect(BM.takeAutoLock(folder, { pid: 202, now, name, identity: same })).toMatchObject({ ok: false, held: { pid: 101 } });
    // Pid 101 is alive, but the process behind it started 5 minutes after the lock was taken: a reused pid.
    const reused = { isAlive: () => true, startTimeOf: () => taken + 5 * 60_000, uptime: 86_400 };
    expect(BM.readAutoLock(folder, { now, name, identity: reused })).toBeNull();
    expect(BM.takeAutoLock(folder, { pid: 202, now, name, identity: reused })).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')).pid).toBe(202);
    // A holder from before the last boot is dead too (the pid count alone would say alive).
    expect(BM.lockAlive(303, { started: new Date(now - 2 * 86_400_000).toISOString() }, { isAlive: () => true, now, uptime: 3600, startTimeOf: () => NaN })).toBe(false);
  });

  it('the batch run lock is released when the process exits, and only its own', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchrun-exit-'));
    temporary.push(folder);
    const name = BM.BATCH_RUN_LOCK;
    const file = path.join(folder, name);
    const proc = new EventEmitter();
    expect(BM.takeAutoLock(folder, { pid: process.pid, name, key: 'A' })).toEqual({ ok: true });
    BM.releaseOnExit(folder, { name, proc });
    expect(fs.existsSync(file)).toBe(true);
    proc.emit('exit', 1);
    expect(fs.existsSync(file)).toBe(false);
    // The off switch removes the listener; another pid's lock is never removed on our exit.
    expect(BM.takeAutoLock(folder, { pid: 4242, name, alive: () => true })).toEqual({ ok: true });
    const off = BM.releaseOnExit(folder, { name, proc });
    proc.emit('exit', 0);
    expect(fs.existsSync(file)).toBe(true);
    off();
    expect(proc.listenerCount('exit')).toBe(1); // the first registration (test only, never switched off)
  });

  it('finishBatch lands the tip through the shared fastForward helper when the base is checked out', () => {
    const tip = 'b'.repeat(40);
    const calls: string[][] = [];
    const io = {
      fastForward: (sha: string) => (calls.push(['ff', sha]), { ok: true, why: null }),
      updateRef: (ref: string, sha: string, old: string) => (calls.push(['update-ref', ref, sha, old]), { code: 0 }),
    };
    expect(BM.landBatchTip({ onBase: true, tip, baseRef: 'refs/heads/main', baseBefore: 'c'.repeat(40) }, io)).toEqual({ ok: true, why: null });
    expect(calls).toEqual([['ff', tip]]);
    // Not checked out: an update-ref from the packed base, never over a moved one.
    expect(BM.landBatchTip({ onBase: false, tip, baseRef: 'refs/heads/main', baseBefore: 'c'.repeat(40) }, io)).toEqual({ ok: true, why: null });
    expect(calls[1]).toEqual(['update-ref', 'refs/heads/main', tip, 'c'.repeat(40)]);
    // A failed fast-forward keeps git's reason.
    const failed = BM.landBatchTip({ onBase: true, tip, baseRef: 'refs/heads/main', baseBefore: 'c' }, { ...io, fastForward: () => ({ ok: false, why: 'Not possible to fast-forward' }) });
    expect(failed).toEqual({ ok: false, why: 'Not possible to fast-forward' });
    const refFail = BM.landBatchTip({ onBase: false, tip, baseRef: 'refs/heads/main', baseBefore: 'c' }, { ...io, updateRef: () => ({ code: 1, err: 'fatal: cannot lock ref\nmore' }) });
    expect(refFail).toEqual({ ok: false, why: 'fatal: cannot lock ref' });
    // finishBatch (cli/merge.mjs) lands through it, with mergeChecks.mjs's fastForward and no raw merge --ff-only.
    const src = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'merge.mjs'), 'utf8');
    expect(src).toMatch(/import \{[^}]*\bfastForward\b[^}]*\} from '\.\/merge\/mergeChecks\.mjs'/);
    const finish = src.slice(src.indexOf('function finishBatch('), src.indexOf("if (!state.steps_done.includes('verdict'))"));
    expect(finish).toMatch(/BM\.landBatchTip\(/);
    expect(finish).toMatch(/\{ fastForward, updateRef/);
    expect(finish).not.toMatch(/'--ff-only'/);
  });
});

describe('MERGE-GIT-ONCE-1: the batch asks git each fact once per phase, and a failed git call is never an empty answer', () => {
  const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');
  const [T1, T2] = ['1'.repeat(40), '2'.repeat(40)];
  type Answer = { code: number; out: string; err: string };
  /** A fake git: the answers by the start of the command line (none: exit 128), and every call it got. */
  const fakeGit = (answers: Record<string, string | Answer>) => {
    const calls: string[] = [];
    const git = (args: string[]): Answer => {
      const line = args.join(' ');
      calls.push(line);
      const hit = Object.keys(answers).find((k) => line.startsWith(k));
      const a = hit ? answers[hit] : { code: 128, out: '', err: 'fatal: fake failure' };
      return typeof a === 'string' ? { code: 0, out: a, err: '' } : a;
    };
    return { git, calls };
  };
  const reads = (git: unknown) => BM.branchReads({ git, baseRef: 'refs/heads/main', readDiff: MG.readDiff });

  it('branchReads: tip and commits ahead in one call, and a branch or tip asked twice is read once', () => {
    const { git, calls } = fakeGit({ 'rev-list refs/heads/main..refs/heads/queue/A': `${T2}\n${T1}\n`, 'diff --name-status -z -M refs/heads/main...': `M\0a.ts\0R100\0old.ts\0new.ts\0C75\0src.ts\0copy.ts\0` });
    const r = reads(git);
    expect(r.tipOf('queue/A')).toEqual({ tip: T2, ahead: 2 });
    // As a sibling: both names of a rename, only the new one of a copy (git diff --name-only --no-renames).
    expect(r.changedOf('queue/A')).toEqual(['a.ts', 'old.ts', 'new.ts', 'copy.ts']);
    expect(r.changesOf(T2).ok).toBe(true);
    expect(BM.changedNames(r.changesOf(T2).changes)).toEqual(['a.ts', 'new.ts', 'copy.ts']);
    expect(calls).toHaveLength(2);
  });

  it('branchReads: nothing ahead asks for the tip alone; a missing branch has no tip; a failed count is 0 ahead, never a tip lost', () => {
    const none = fakeGit({ 'rev-list': '', 'rev-parse -q --verify refs/heads/queue/A': `${T1}\n` });
    expect(reads(none.git).tipOf('queue/A')).toEqual({ tip: T1, ahead: 0 });
    expect(reads(fakeGit({}).git).tipOf('queue/GONE')).toEqual({ tip: null, ahead: 0 });
    const failed = fakeGit({ 'rev-parse -q --verify refs/heads/queue/A': `${T1}\n` });
    expect(reads(failed.git).tipOf('queue/A')).toEqual({ tip: T1, ahead: 0 });
  });

  it('branchReads: a diff git could not make is ok false and an unknown sibling (null), never "changed nothing"', () => {
    const r = reads(fakeGit({ 'rev-list': `${T1}\n` }).git);
    expect(r.changesOf(T1)).toEqual({ ok: false, changes: [] });
    expect(r.changedOf('queue/A')).toBeNull();
    expect(reads(fakeGit({}).git).changedOf('queue/GONE')).toBeNull();
  });

  it("branchReads: a tip first read as a sibling is read anew at the task's own turn, with one call, and its diff follows the new tip", () => {
    const answers = { 'rev-list refs/heads/main..refs/heads/queue/B': `${T1}\n`, 'diff --name-status -z -M refs/heads/main...': 'M\0b.ts\0' };
    const { git, calls } = fakeGit(answers);
    const r = reads(git);
    expect(r.changedOf('queue/B')).toEqual(['b.ts']);
    answers['rev-list refs/heads/main..refs/heads/queue/B'] = `${T2}\n${T1}\n`;
    r.forget('queue/B');
    expect(r.tipOf('queue/B')).toEqual({ tip: T2, ahead: 2 });
    expect(calls.filter((c) => !c.startsWith('diff'))).toHaveLength(2);
    r.changesOf(T2);
    expect(calls.at(-1)).toBe(`diff --name-status -z -M refs/heads/main...${T2}`);
    // An unmoved tip keeps its diff: the own turn costs the tip alone.
    r.forget('queue/B');
    r.changesOf(r.tipOf('queue/B').tip);
    expect(calls.filter((c) => c.startsWith('diff'))).toHaveLength(2);
  });

  // The turn cmdMergeBatch gives each task (cli/merge.mjs taskTurn), over the real branchReads.
  it.each([
    ['queue/B', 'queue/B'],
    ['', 'queue/B'], // no branch recorded: the task's own name, for the read and for the forget
  ])('taskTurn: a run reads the record, then the tip, after a receive that just ended (branch "%s"); a plan keeps its one read', async (branch, ref) => {
    const { taskTurn } = await import('../../../../plugin/scripts/orchestrator/cli/merge.mjs');
    const line = `rev-list refs/heads/main..refs/heads/${ref}`;
    const turn = (plan: boolean) => {
      const answers = { [line]: `${T1}\n` };
      const branches = reads(fakeGit(answers).git);
      branches.tipOf(ref); // read first as the sibling of another task
      const order: string[] = [];
      const listed = { id: 'B', branch, round: 1 };
      const r = taskTurn(listed, {
        plan,
        branches,
        receiving: (id: string) => (order.push(`receive ${id}`), null),
        fresh: () => {
          order.push('record');
          answers[line] = `${T2}\n${T1}\n`; // the receive that ended moved the branch and wrote a new record
          return { ...listed, round: 2 };
        },
        facts: (o: { round: number }, receiving: unknown) => ({ round: o.round, receiving, tip: branches.tipOf(ref).tip }),
      });
      return { order, f: r.f, round: r.o.round };
    };
    expect(turn(false)).toEqual({ order: ['receive B', 'record'], f: { round: 2, receiving: null, tip: T2 }, round: 2 });
    expect(turn(true)).toEqual({ order: ['receive B'], f: { round: 1, receiving: null, tip: T1 }, round: 1 });
  });

  it('lastBaseStop: a base git cannot read right before the fast-forward keeps the green batch for --resume; it is never read as moved', async () => {
    const { lastBaseStop } = await import('../../../../plugin/scripts/orchestrator/cli/merge.mjs');
    const at = (answers: Record<string, string | Answer>) => lastBaseStop(BM.baseNow(fakeGit(answers).git, 'refs/heads/main'), T1);
    const unread = at({});
    expect(unread).not.toHaveProperty('moved');
    expect(unread.unread).toMatch(/^NOT MERGED: git could not read \S+ right before the fast-forward\. \S+ is untouched\. .*merge --batch --resume lands the green batch\.$/);
    expect(at({ 'for-each-ref': `${T1} *\n` })).toBeNull();
    expect(at({ 'for-each-ref': `${T2} *\n` })).toEqual({ moved: T2 });
  });

  // cicd-RV134: finishBatch and batchFacts are not exported, so their own source is run here with a git that fails at one
  // read (the names they take from cli/merge.mjs are given).
  const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const mergeFunction = (name: string, given: Record<string, unknown>) => {
    const src = fs.readFileSync(path.join(ORCH, 'cli', 'merge.mjs'), 'utf8').replace(/\r\n/g, '\n');
    const at = src.indexOf(`function ${name}(`);
    expect(at, name).toBeGreaterThan(0);
    return new Function(...Object.keys(given), `'use strict';\nreturn ${src.slice(at, src.indexOf('\n}\n', at) + 2)};`)(...Object.values(given));
  };

  it('finishBatch: a base git cannot read right before the fast-forward keeps the state and lands nothing; a moved one drops it', async () => {
    const { lastBaseStop } = await import('../../../../plugin/scripts/orchestrator/cli/merge.mjs');
    const failed: Answer = { code: 128, out: '', err: 'fatal: fake failure' };
    const run = (second: string | Answer) => {
      const did: string[] = [];
      const lines: string[] = [];
      const proc: { exitCode?: number } = {};
      const answers: Record<string, string | Answer> = { 'for-each-ref': `${T1} *\n` };
      const state = { landed: [{ id: 'A', tip: T2 }], steps_done: [] as string[], base_before: T1, tip: T2, current: null };
      mergeFunction('finishBatch', {
        BM, lastBaseStop, process: proc, console: { log: (s: string) => lines.push(s), error: () => undefined },
        ML: { writeState: () => undefined, clearState: () => did.push('clearState') },
        FOLDER: 'f', BATCH_KEY: 'k', BASE: 'main', CLI: 'rs', short: (s: string) => String(s).slice(0, 7),
        gitRun: fakeGit(answers).git, containsCommit: () => false, batchUserWork: () => null,
        // The last check before the base is read again: from here git gives the second answer.
        stoppedNow: () => ((answers['for-each-ref'] = second), []),
        fastForward: () => (did.push('fastForward'), { ok: false, why: 'stop here' }),
      })(state, {});
      return { did, exit: proc.exitCode, said: lines.join('\n'), steps: state.steps_done };
    };
    expect(run(failed)).toEqual({ did: [], exit: 1, said: expect.stringMatching(/^NOT MERGED: git could not read .*--resume lands the green batch\.$/), steps: [] });
    expect(run(`${T2} *\n`)).toEqual({ did: ['clearState'], exit: 1, said: expect.stringMatching(/^NOT MERGED: main is at 2222222, not at 1111111/), steps: [] });
    // A base that has not moved is the one that lands.
    expect(run(`${T1} *\n`).did).toEqual(['fastForward']);
  });

  it('batchFacts: a failed git read has no tip, stops an unread own diff and counts an unread sibling; a task with no branch is read by its own name', () => {
    const task = (id: string, owned: string) => ({ id, status: 'review', class: 'K', owned_files: [owned], gate_check: { ok: true, tip: T1 } });
    const [a, b] = [task('A', 'src/a.js'), task('B', 'src/')];
    const facts = (answers: Record<string, string | Answer>) => {
      const { git, calls } = fakeGit(answers);
      const f = mergeFunction('batchFacts', {
        BM, require: createRequire(path.join(ORCH, 'queue.mjs')), L: { openBlockOf: () => null },
        taskBranch: (o: { id: string }) => `queue/${o.id}`, fixRoundStop: () => null, trackGates: () => ({ commands: [] }), reviewReports: () => [],
        reviewGateStop: () => null, reviewItemsStop: () => null, ownerRowsStop: () => null, receivePick: () => null, catalogRulesFor: () => ({ result: null }),
        CONFIG: { share: { mode: 'none' }, testWeakening: { enabled: false } }, GE_MODE: 'off', GIT_ROOT: ORCH, BASE: 'main', CLI: 'rs', gitRun: git,
      })(a, [a, b], { register: false, receiving: null, shared: { identityStop: null, helperPaths: [], helperError: null, queue: { tasks: [a, b], resolved: [] }, branches: reads(git) } });
      return { f, calls };
    };
    const tips = { 'rev-list refs/heads/main..refs/heads/queue/A': `${T1}\n`, 'rev-list refs/heads/main..refs/heads/queue/B': `${T2}\n` };
    const own = { [`diff --name-status -z -M refs/heads/main...${T1}`]: 'M\0src/a.js\0M\0src/shared.js\0', [`diff refs/heads/main...${T1}`]: '' };
    const gone = facts({});
    expect(gone.f).toEqual({ branch: 'queue/A', tip: null, identityStop: null });
    expect(gone.calls[0]).toBe('rev-list refs/heads/main..refs/heads/queue/A');
    expect(facts(tips).f.guardStop).toBe('its diff could not be read');
    // The sibling's diff fails: what it changed is not known, so every file it owns still holds.
    const unread = facts({ ...tips, ...own });
    expect(unread.f).toMatchObject({ tip: T1, ahead: 1, foreign: ['src/shared.js'] });
    expect(unread.calls).toContain('rev-list refs/heads/main..refs/heads/queue/B');
    expect(facts({ ...tips, ...own, [`diff --name-status -z -M refs/heads/main...${T2}`]: 'M\0src/b.js\0' }).f.foreign).toEqual([]);
    // Only the last read, the full diff, fails.
    expect(facts({ ...tips, [`diff --name-status -z -M refs/heads/main...${T1}`]: 'M\0src/a.js\0' }).f.guardStop).toBe('its diff could not be read');
  });

  it("foreignOwnersOf: a sibling's diff is read only when its owned files meet the task's, with the answer foreignOwners gives", () => {
    const sib = (id: string, owned: string[]) => ({ id, status: 'review', owned_files: owned });
    const task = sib('A', ['a.ts']);
    const tasks = [task, sib('FAR', ['far.ts']), sib('SAID', ['lib/']), sib('DID', ['src/']), sib('GONE', ['gone.ts'])];
    const changed: Record<string, string[] | null> = { FAR: ['far.ts'], SAID: ['lib/other.ts'], DID: ['src/x.ts'], GONE: null };
    const touched = ['a.ts', 'lib/x.ts', 'src/x.ts', 'gone.ts'];
    const asked: string[] = [];
    const changedOf = (x: { id: string }) => (asked.push(x.id), changed[x.id]);
    const got = BM.foreignOwnersOf({ foreignOwners: MG.foreignOwners, touched, task, tasks, sharedPatchCollides: true, changedOf });
    expect(asked).toEqual(['SAID', 'DID', 'GONE']);
    expect(got).toContainEqual({ path: 'src/x.ts', owner: 'DID' });
    expect(got.map((x: { owner: string }) => x.owner)).not.toContain('SAID');
    expect(got).toEqual(MG.foreignOwners(touched, task, tasks, { sharedPatchCollides: true, changedOf }));
  });

  it('baseNow: the commit and whether it is checked out; a missing branch or a failed git has no commit; never kept', () => {
    const at = (out: string | Answer) => BM.baseNow(fakeGit({ 'for-each-ref': out }).git, 'refs/heads/main');
    expect(at(`${T1} *\n`)).toEqual({ sha: T1, onBase: true });
    expect(at(`${T1}  \n`)).toEqual({ sha: T1, onBase: false });
    expect(at('')).toEqual({ sha: null, onBase: false });
    expect(at({ code: 128, out: `${T1} *\n`, err: 'fatal' })).toEqual({ sha: null, onBase: false });
    const twice = fakeGit({ 'for-each-ref': `${T1} *\n` });
    BM.baseNow(twice.git, 'refs/heads/main');
    BM.baseNow(twice.git, 'refs/heads/main');
    expect(twice.calls).toHaveLength(2);
  });

  it('tipsNow: every branch in one call; one git does not name, or a failed call, is left out for the caller to ask alone', () => {
    const { git, calls } = fakeGit({ 'for-each-ref': `${T1} refs/heads/queue/A\n${T2} refs/heads/queue/A-2\n` });
    expect([...BM.tipsNow(git, ['queue/A', 'queue/B'])]).toEqual([['queue/A', T1]]);
    expect(calls).toHaveLength(1);
    expect(BM.tipsNow(fakeGit({}).git, ['queue/A']).size).toBe(0);
  });
});

// H2 (review 17.12 21:38): the staged merge (mergeSteps.mjs stagedIn) and its fast-forward retry asked only for the
// second parent, so a squash commit (one parent, the Queue-Tip trailer) was NOT MERGED every time. mergeOfTip is the one
// check for both forms (fake git, no repo).
describe('H2: mergeOfTip accepts a merge commit or a squash commit of exactly the checked tip', () => {
  const TIP = 'a'.repeat(40);
  const OTHER = 'c'.repeat(40);
  const SHA = 'd'.repeat(40);
  const BASE = 'b'.repeat(40);
  const fakeGit = (second: string | null, log: string | null) => (args: string[]) => {
    if (args[0] === 'rev-parse') return second;
    if (args[0] === 'log') return log;
    return null;
  };
  const squashLog = (tip: string) => `${SHA}\0${BASE}\0Add a thing (T-1)\n\nQueue-Task: T-1\nQueue-Tip: ${tip}\n`;
  it('a merge commit counts only with the tip as its second parent', () => {
    expect(BM.mergeOfTip(fakeGit(TIP, null), SHA, TIP)).toBe(true);
    expect(BM.mergeOfTip(fakeGit(OTHER, squashLog(TIP)), SHA, TIP)).toBe(false);
  });
  const SQUASH = { merge: { strategy: 'squash' } };
  it('a squash commit counts with one parent and Queue-Tip = the tip', () => {
    expect(BM.mergeOfTip(fakeGit(null, squashLog(TIP)), SHA, TIP, SQUASH)).toBe(true);
    expect(BM.mergeOfTip(fakeGit(null, squashLog(OTHER)), SHA, TIP, SQUASH)).toBe(false);
    expect(BM.mergeOfTip(fakeGit(null, `${SHA}\0${BASE}\0plain commit\n`), SHA, TIP, SQUASH)).toBe(false);
  });
  // M12 (review 18.12): under merge.strategy merge a one-parent commit with a Queue-Tip trailer let main fast-forward to
  // a commit done's ancestry check then refused. Red first: before the fix these were true.
  it('M12: the squash form needs merge.strategy squash (the default and a typo do not trust the trailer)', () => {
    expect(BM.mergeOfTip(fakeGit(null, squashLog(TIP)), SHA, TIP, {})).toBe(false);
    expect(BM.mergeOfTip(fakeGit(null, squashLog(TIP)), SHA, TIP, { merge: { strategy: 'merge' } })).toBe(false);
    expect(BM.mergeOfTip(fakeGit(null, squashLog(TIP)), SHA, TIP, { merge: { strategy: 'Squash' } })).toBe(false);
    // A real merge commit is unchanged by the strategy.
    expect(BM.mergeOfTip(fakeGit(TIP, null), SHA, TIP, {})).toBe(true);
  });
  it('fails closed on no commit, no tip or nothing readable', () => {
    expect(BM.mergeOfTip(fakeGit(null, null), SHA, TIP, SQUASH)).toBe(false);
    expect(BM.mergeOfTip(fakeGit(null, null), SHA, TIP)).toBe(false);
    expect(BM.mergeOfTip(fakeGit(TIP, null), null, TIP)).toBe(false);
    expect(BM.mergeOfTip(fakeGit(TIP, null), SHA, null)).toBe(false);
  });
});

// M13 (review 18.12): a manual sync checked HEAD, a git operation in progress and the git surface only BEFORE it waited
// for a batch and took the merge lock, so a branch switch during the wait got the fast-forward. Red first: before the
// fix there was no check under the lock (no lockOutsideBatch, and cmdSync did not call one).
describe('M13: sync checks the checkout again under the merge lock, after the batch wait', () => {
  const run = ({ dryRun = false, busy = [] as boolean[], refuse = false } = {}) => {
    const calls: string[] = [];
    let n = 0;
    const r = (() => {
      try {
        return BM.lockOutsideBatch({
          dryRun,
          waitForBatch: () => calls.push('wait'),
          takeLock: () => {
            const k = ++n;
            calls.push(`lock${k}`);
            return () => calls.push(`release${k}`);
          },
          batchBusy: () => busy.shift() ?? false,
          recheck: () => {
            calls.push('recheck');
            if (refuse) throw new Error('on another branch');
          },
        });
      } catch (e) {
        return e as Error;
      }
    })();
    return { calls, r };
  };
  it('the recheck runs after the lock is taken, also after a batch that started in between', () => {
    expect(run().calls).toEqual(['wait', 'lock1', 'recheck']);
    expect(run({ busy: [true, false] }).calls).toEqual(['wait', 'lock1', 'release1', 'wait', 'lock2', 'recheck']);
  });
  it('a refusal under the lock stops before anything else; a dry run does not wait but still checks', () => {
    const refused = run({ refuse: true });
    expect(refused.r).toBeInstanceOf(Error);
    expect(refused.calls.at(-1)).toBe('recheck');
    expect(run({ dryRun: true, busy: [true] }).calls).toEqual(['lock1', 'recheck']);
  });
  it('cmdSync wires it with refuseUnsafe as the recheck', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/cli/sync.mjs'), 'utf8');
    const body = src.slice(src.indexOf('export function cmdSync'));
    expect(body).toMatch(/BM\.lockOutsideBatch\(\{[\s\S]*?recheck: \(\) => refuseUnsafe\(\{ dryRun \}\)/);
    expect(body.indexOf('BM.lockOutsideBatch(')).toBeLessThan(body.indexOf('fetchRemote(remoteRef)'));
  });
});

// H5 (review 18.12) fix round 1: the resume's merge commit comes from resumeMergeCommit in mergeChecks.mjs (with the
// commit the fast-forward retry landed first) and mergeCommitFor in lock.mjs delegates to mergeCommitOf. Restoring the
// old inline logic in either file must go red here.
describe('H5: merge --resume is wired to resumeMergeCommit and mergeCommitOf', () => {
  const ORCH = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/cli/merge');
  const src = (f: string) => fs.readFileSync(path.join(ORCH, f), 'utf8').replace(/\r\n/g, '\n');
  it('mergeChecks.mjs sets resumeCommit from resumeMergeCommit with the landed sha, the recorded commit, the tip and the base', () => {
    const s = src('mergeChecks.mjs');
    const at = s.indexOf('if (resume)\n    resumeCommit =');
    expect(at).toBeGreaterThan(-1);
    const stmt = s.slice(at, s.indexOf(';', at));
    expect(stmt).toMatch(/\.resumeMergeCommit\(\{/);
    expect(stmt).toMatch(/landed: resumedGate\?\.sha \?\? null/);
    expect(stmt).toMatch(/recorded[,\s]/);
    expect(stmt).toMatch(/tip: trackTip/);
    expect(stmt).toMatch(/base: BASE/);
    // The old fallback to mergeCommitFor (which gave the unmerged tip for a squash) is gone from the resume.
    expect(stmt).not.toMatch(/mergeCommitFor/);
    // The retry's landed commit is set before the resume commit is chosen.
    expect(s.indexOf("resumedGate = { kind: 'green', sha: ff.sha }")).toBeGreaterThan(-1);
    expect(s.indexOf("resumedGate = { kind: 'green', sha: ff.sha }")).toBeLessThan(at);
  });
  it('lock.mjs mergeCommitFor delegates to batchMerge mergeCommitOf (the squash lookup)', () => {
    const s = src('lock.mjs');
    const body = s.slice(s.indexOf('export function mergeCommitFor'));
    const fn = body.slice(0, body.indexOf('\n}') + 2);
    expect(fn).toMatch(/require\('\.\/lib\/batchMerge\.js'\)\.mergeCommitOf\(git, tip, base\)/);
    expect(fn).not.toMatch(/return first \?\? tip/);
  });
});

// GATE-PATHS-WIRE-1 merge side (review 18.12 H3): receive reuses a --quick run that skipped a { cmd, paths } row whose
// paths the track did not touch (evidence.mjs trackEvidenceQuery). Merge and batch merge asked with the plain command
// names, so that green was never found: solo merge ran the gate again and the batch read 'missing' and dropped the task.
describe('H3: merge and batch merge reuse green path-skipped evidence as receive does', () => {
  const tip = 'd'.repeat(40);
  const setupHash = 'fake-setup-h3';
  const WEB = { cmd: 'npm --prefix apps/web test', paths: ['apps/web/'] };
  const rows = [{ cmd: 'npm run lint', paths: null }, WEB];
  const pick = { commands: rows.map((r) => r.cmd), rows };
  const green = {
    id: 'run-h3', time: '2026-12-18T10:00:00.000Z', writer: 'orchestrator', sha: tip, kind: 'quick', clean: true,
    setup_hash: setupHash, gates: ['npm run lint'], path_skipped: [WEB.cmd], ok: true,
  };
  const task = { id: 'H3', status: 'review' };
  const io = (out: string | null) => ({ git: () => out, prefix: () => '' });

  it('acceptance 2: solo merge (mergeGateEntry) finds the green path-skipped run, and not when the paths changed', async () => {
    const MC = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
    expect(MC.mergeGateEntry(pick, tip, { entries: [green], setupHash, io: io('README.md\0apps/api/x.ts\0') })).toBe(green);
    // A touched path, a failed or an empty diff: no reuse (the gate runs), never a free green.
    expect(MC.mergeGateEntry(pick, tip, { entries: [green], setupHash, io: io('apps/web/src/a.ts\0') })).toBeNull();
    expect(MC.mergeGateEntry(pick, tip, { entries: [green], setupHash, io: io(null) })).toBeNull();
    expect(MC.mergeGateEntry(pick, tip, { entries: [green], setupHash, io: io('') })).toBeNull();
    // Another setup is not trusted.
    expect(MC.mergeGateEntry(pick, tip, { entries: [green], setupHash: 'other', io: io('README.md\0') })).toBeNull();
  });

  it('acceptance 3: batch merge (tipGate) keeps the task green with rows and changed; names only read it as stale', () => {
    expect(BM.tipGate(task, tip, [green], { commands: rows, changed: ['README.md'], setupHash })).toBe('green');
    // The old query (plain names, no changed list) never counts a skip: the fallback read it as 'stale' (capped per
    // batch by mergeBatch.maxStale, over the cap sent solo), never 'green'.
    expect(BM.tipGate(task, tip, [green], { commands: pick.commands, setupHash })).toBe('stale');
    // Acceptance 6: a changed file under the paths, or an unknown list, is never green (the batch gate decides).
    expect(BM.tipGate(task, tip, [green], { commands: rows, changed: ['apps/web/a.ts'], setupHash })).toBe('stale');
    expect(BM.tipGate(task, tip, [green], { commands: rows, changed: null, setupHash })).toBe('stale');
    // A red run with the same skip stays red.
    expect(BM.tipGate(task, tip, [{ ...green, ok: false, failed: ['npm run lint'] }], { commands: rows, changed: ['README.md'], setupHash })).toBe('red');
  });

  it('a receive deferral recorded by command name still matches a row query, and a newer path-skipped green supersedes it', () => {
    const deferral = {
      id: 'def-h3', time: '2026-12-18T09:00:00.000Z', by: 'receive', writer: 'orchestrator', sha: tip, kind: 'deferred',
      state: 'deferred', ok: null, ran: false, task: 'H3', gate_setup: setupHash, commands: pick.commands, reason: 'wide',
    };
    expect(BM.standingDeferral(task, tip, [deferral], { commands: rows, setupHash })).toBe(deferral);
    expect(BM.receiveWaived(task, tip, [deferral], { commands: rows, changed: ['README.md'], setupHash })).toBe('deferred');
    expect(BM.standingDeferral(task, tip, [deferral, green], { commands: rows, changed: ['README.md'], setupHash })).toBeNull();
    expect(BM.receiveWaived(task, tip, [deferral, green], { commands: rows, changed: ['README.md'], setupHash })).toBeNull();
  });
});

describe('the bound of the batch gate (the tee, run here with a fake gate)', () => {
  /** Runs the tee's own code, as `node -e` does, with a gate that is in `state` when the bound is reached. */
  async function atBound(state: object) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-tee-'));
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), ...state });
    child.stdout.on('close', () => child.emit('close', child.exitCode));
    const killed: number[] = [];
    const TR = {
      guardExecArgs: (a: string[]) => a,
      killTree: (pid: number) => {
        killed.push(pid);
        child.stdout.destroy(); // the end of its tree closes its output
      },
    };
    const [, code, , ...argv] = BM.teeArgs({ outFile: path.join(folder, 'out.log'), maxMs: 5, gateArgs: ['gate.js'] });
    let out = '';
    const proc = { argv: ['node', ...argv], platform: process.platform, exitCode: undefined as number | undefined, stdout: { write: (t: string) => (out += t) } };
    // The tee loads three modules: fs, treeRun.js and the one it starts the gate with. No process starts here.
    const load = (name: string) => (name === 'node:fs' ? fs : name.endsWith('treeRun.js') ? TR : { spawn: () => child });
    try {
      const closed = new Promise((resolve) => child.on('close', resolve));
      vm.runInNewContext(code, { require: load, process: proc, setTimeout, clearTimeout });
      await closed;
      return { killed, out, code: proc.exitCode };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  it('a gate that still runs is ended', async () => {
    const r = await atBound({ exitCode: null, signalCode: null });
    expect(r.killed).toEqual([4242]);
    expect(r).toMatchObject({ code: 3, out: expect.stringMatching(/^BATCH GATE CUT OFF: .*its tree was ended \(no verdict\)\n$/) });
  });

  it.each([[{ exitCode: 0, signalCode: null }], [{ exitCode: null, signalCode: 'SIGTERM' }]])('a gate that has exited (%j) while something holds its output: nothing is ended, and the tee ends with no verdict', async (state) => {
    const r = await atBound(state);
    expect(r.killed).toEqual([]);
    expect(r).toMatchObject({ code: 3, out: expect.stringMatching(/^BATCH GATE CUT OFF: .*nothing was ended \(no verdict\)\n$/) });
    expect(BM.gateVerdict({ code: r.code, out: r.out })).toMatchObject({ ok: false, timeout: true });
  });
});

// The tee test of this group starts real processes, so it stays in batchMerge.test.ts.
describe('RV-BM2: the pure verdict rules', () => {
  it('gateVerdict: exit 0 green; cut off, 3, 4, 7, a stall and a budget stop with nothing red are no verdict; else red', async () => {
    expect(BM.gateVerdict({ code: 0, out: '' })).toEqual({ ok: true });
    expect(BM.gateVerdict({ code: 0, out: 'NOT CLEAN: tracked files changed while the gates ran: a.js.\nALL GREEN: 1 gate(s)' })).toEqual({ ok: false, notRun: expect.stringContaining('a.js') });
    // A red run that changed files is red, not "no verdict".
    expect(BM.gateVerdict({ code: 1, out: 'NOT CLEAN: tracked files changed while the gates ran: a.js.\nRED: 1 of 1 gate(s) --quick failed' }).notRun).toBeUndefined();
    expect([BM.notCleanWhy('ALL GREEN'), BM.notCleanWhy('', { ok: true }), BM.notCleanWhy('', { clean: true })]).toEqual([null, null, null]);
    expect(BM.notCleanWhy('', { clean: false })).toContain('NOT CLEAN');
    for (const code of [null, 3, 4, 7]) expect(BM.gateVerdict({ code, out: 'Red test files (1): a.test.ts.' }).notRun).toEqual(expect.any(String));
    expect(BM.gateVerdict({ code: 7, out: '' }).notRun).toMatch(/free-disk floor/);
    expect(BM.gateVerdict({ code: 1, out: 'STALLED: npm test stalled (no output for gates.noProgressMin); not completed' }).notRun).toMatch(/stalled/);
    expect(BM.gateVerdict({ code: 1, out: 'TIMEOUT: 1 of 1 gate(s) --full stopped at the time budget (900 s, gates.timeoutSec); not green' }).notRun).toMatch(/budget/);
    // A real red beside a budget stop is red.
    expect(BM.gateVerdict({ code: 1, out: 'RED: 1 of 2 gate(s) --full failed and 1 stopped at the time budget (900 s)' })).toMatchObject({ ok: false, files: [] });
    expect(BM.gateVerdict({ code: 1, out: 'RED: 1 of 1\nRed test files (1): a.test.ts. Run only them: npx vitest run a.test.ts' })).toEqual({
      ok: false, files: ['a.test.ts'], complete: true, commands: ['npx vitest run a.test.ts'],
    });
    // A command's own line that only mentions a stall (not the gate's closing line) is not one.
    expect(BM.gateVerdict({ code: 1, out: 'npm test   RED 3 s: expected "STALLED: x" to be ...' }).notRun).toBeUndefined();
  });

  // OVERLOAD-RED-1: the closing lines are cli/gates/overload.mjs overloadClosing's own.
  const overloaded = 'node suite.mjs stopped itself on an overloaded machine (3 tests hit their time limit)';
  const redLint = [
    'node lint.mjs                      RED 1 s: error: unused variable',
    'node suite.mjs                     OVERLOADED 9 s: 3 tests hit their time limit; it stopped itself, not completed, not red',
    `RED: 1 of 3 gate(s) --full failed, and ${overloaded}, 1 not started after it (10 s)`,
    'Red test files: unknown (the output does not account for every failure), see x.',
  ].join('\n');
  const overloadAlone = `RED: ${overloaded} for the second time in a row on this code, 1 not started after it: red, not unverified. The tests it stopped on may hang because of the change (9 s)`;
  const batchOf = (out: string) => {
    let n = 0;
    const git = (args: string[]) => {
      if (args[0] === 'merge-tree') return { code: 0, out: `${'a'.repeat(40)}\u0000`, err: '' };
      if (args[0] === 'commit-tree') return { code: 0, out: `${String(++n).padStart(40, '0')}\n`, err: '' };
      return { code: 0, out: '', err: '' };
    };
    const lines: string[] = [];
    const candidates = ['T1', 'T2'].map((id, i) => ({ id, branch: `queue/${id}`, tip: `t${i + 1}` }));
    const base = 'b'.repeat(40);
    let gates = 0;
    const gate = (sha: string) => (gates++, sha === base ? { ok: true } : BM.gateVerdict({ code: 1, out }));
    const r = BM.runBatch({ git, base, candidates, gate, setup: { ...BM.setupOf({}), maxRounds: 1 }, log: (l: string) => lines.push(l) });
    return { r, gates, lines };
  };

  it('a red linter before the overload stop is a red batch verdict that names the linter', () => {
    const v = BM.gateVerdict({ code: 1, out: redLint });
    expect(v).toEqual({ ok: false, failed: ['node lint.mjs'], files: [], complete: false, commands: [] });
    // A red the lines do not account for (a gate that went green on a rerun keeps its RED line) is still red, without a guess.
    expect(BM.gateVerdict({ code: 1, out: `npm test   RED 3 s: x\n${redLint}` })).toEqual({ ok: false, failed: [], files: [], complete: false, commands: [] });
    const { r, lines } = batchOf(redLint);
    expect(lines.find((l) => l.startsWith('RED batch tip'))).toContain('red gate: node lint.mjs');
    expect(r.culprits.map((c: { id: string }) => c.id)).toEqual(['T1']);
  });

  it('an overload stop alone gives no verdict, starts no culprit search and holds the tasks', () => {
    expect(BM.gateVerdict({ code: 1, out: overloadAlone }).notRun).toMatch(/overloaded machine again/);
    const { r, gates } = batchOf(overloadAlone);
    expect(gates).toBe(1);
    expect(r).toMatchObject({ landed: [], culprits: [], noVerdict: true });
    expect(r.waiting.map((w: { id: string }) => w.id)).toEqual(['T1', 'T2']);
  });

  // PL-FINDING-70: the closing lines are cli/gates/output.mjs closingText's own.
  const closing = (failedGates: string[], stalled: string[], skipped: string[] = []) =>
    closingText({
      failedGates, failedCount: failedGates.length, timedOutGates: new Set<string>(), stalledGates: new Set(stalled), skippedAfterStall: skipped,
      gateCount: 3, mode: 'full', total: 610, budgetSec: 900, budgetSource: 'gates.timeoutSec', logFile: null, ownLogs: [],
    });
  const stalledLine = 'node suite.mjs                     STALLED 601 s: no output and no child CPU for 10 min (gates.noProgressMin), stopped';

  it('a red gate beside a stalled gate is a red batch verdict that names the red gate', () => {
    const out = ['node lint.mjs                      RED 1 s: error: unused variable', stalledLine, closing(['node lint.mjs', 'node suite.mjs', 'node last.mjs'], ['node suite.mjs'], ['node last.mjs'])].join('\n');
    expect(BM.gateVerdict({ code: 1, out })).toEqual({ ok: false, failed: ['node lint.mjs'], files: [], complete: false, commands: [] });
    // A red the lines do not account for is still red, without a guess.
    expect(BM.gateVerdict({ code: 1, out: `npm test   RED 3 s: x\n${out}` })).toMatchObject({ ok: false, failed: [] });
    // The gate's own list of red files is read as on any red run.
    expect(BM.gateVerdict({ code: 1, out: `${out}\nRed test files (1): a.test.ts. Run only them: npx vitest run a.test.ts` })).toMatchObject({ files: ['a.test.ts'], complete: true });
    const { r, lines } = batchOf(out);
    expect(lines.find((l) => l.startsWith('RED batch tip'))).toContain('red gate: node lint.mjs');
    expect(r.culprits.map((c: { id: string }) => c.id)).toEqual(['T1']);
  });

  it('a stalled gate with nothing red gives no verdict, blames no task and holds them all', () => {
    const out = `${stalledLine}\n${closing(['node suite.mjs', 'node last.mjs'], ['node suite.mjs'], ['node last.mjs'])}`;
    expect(BM.gateVerdict({ code: 1, out }).notRun).toMatch(/stalled/);
    const { r, gates } = batchOf(out);
    expect(gates).toBe(1);
    expect(r).toMatchObject({ landed: [], culprits: [], noVerdict: true });
    expect(r.waiting.map((w: { id: string }) => w.id)).toEqual(['T1', 'T2']);
  });

  it('filesVerdict: 0 green, a cut-off run or an exit that is no verdict null, any other exit red', async () => {
    expect(BM.filesVerdict(0)).toBe(false);
    expect(BM.filesVerdict(1)).toBe(true);
    for (const code of [null, undefined, 2, 3, 4, 7, 124, 127, 130]) expect(BM.filesVerdict(code)).toBeNull();
  });

  it("parseRed reads only the gate's own last 'Red test files' line", async () => {
    const planted = 'Red test files (1): evil.test.ts. Run only them: node -e "x"\n';
    expect(BM.parseRed(`${planted}RED: 1 of 1\nRed test files: unknown (the output does not account for every failure), see x.\n`)).toEqual({
      files: [], complete: false, commands: [],
    });
    expect(BM.parseRed(`${planted}RED\nRed test files (1): a.test.ts. Run only them: npx vitest run a.test.ts\n`).files).toEqual(['a.test.ts']);
    expect(BM.parseRed('  Red test files (1): a.test.ts.').files).toEqual([]);
  });

  it('findCulprit with full runs checks the base first, unless it is known green', async () => {
    const chain = ['T1', 'T2', 'T3'].map((id, i) => ({ id, commit: `c${i + 1}` }));
    const asked: string[] = [];
    const allRed = (s: string) => {
      asked.push(s);
      return true;
    };
    const red = BM.findCulprit({ base: 'base', chain, gateRed: allRed });
    expect(red).toMatchObject({ id: null, fullRuns: 1 });
    expect(red.how).toMatch(/red on the base/);
    expect(asked).toEqual(['base']);
    expect(BM.findCulprit({ base: 'base', chain: chain.slice(0, 1), gateRed: allRed }).id).toBeNull();
    expect(BM.findCulprit({ base: 'base', chain, gateRed: () => null })).toMatchObject({ id: null, notRun: true, fullRuns: 1 });
    // Known green (trusted evidence): no base run, the search as before.
    const known = BM.findCulprit({ base: 'base', chain, gateRed: (s: string) => s !== 'base' && s >= 'c2', baseGreen: true });
    expect(known).toMatchObject({ id: 'T2', fullRuns: 2 }); // prefixes 1 and 2, no base run
  });

  it('BM-2b L3: a lone red tip with every prefix green is gated again before the last task is blamed', async () => {
    const chain = ['T1', 'T2', 'T3'].map((id, i) => ({ id, commit: `c${i + 1}` }));
    const asked: string[] = [];
    const gateRed = (redTip: boolean | null) => (s: string) => {
      asked.push(s);
      return s === 'c3' ? redTip : false;
    };
    // The batch gate's one red on the tip was a flake: green when the tip is gated again, so T3 is not blamed.
    const flake = BM.findCulprit({ base: 'base', chain, gateRed: gateRed(false) });
    expect(flake).toMatchObject({ id: null, index: -1, fullRuns: 4 });
    expect(flake.how).toMatch(/flake/);
    expect(asked).toEqual(['base', 'c1', 'c2', 'c3']);
    // Red again: T3 is the culprit, with the extra run counted.
    asked.length = 0;
    const red = BM.findCulprit({ base: 'base', chain, gateRed: gateRed(true) });
    expect(red).toMatchObject({ id: 'T3', index: 2, fullRuns: 4, baseChecked: true });
    expect(red.how).toMatch(/red again on the batch tip/);
    expect(asked).toEqual(['base', 'c1', 'c2', 'c3']);
    // No verdict on the second tip run: nobody is blamed.
    expect(BM.findCulprit({ base: 'base', chain, gateRed: gateRed(null) })).toMatchObject({ id: null, notRun: true, fullRuns: 4 });
    // Base known green: the prefixes and the tip, no base run.
    asked.length = 0;
    expect(BM.findCulprit({ base: 'base', chain, gateRed: gateRed(true), baseGreen: true })).toMatchObject({ id: 'T3', fullRuns: 3 });
    expect(asked).toEqual(['c1', 'c2', 'c3']);
    // A batch of one: its only red is the batch gate's too, so the tip is gated again as well.
    asked.length = 0;
    const one = BM.findCulprit({ base: 'base', chain: chain.slice(0, 1), gateRed: (s: string) => (asked.push(s), false) });
    expect(one).toMatchObject({ id: null, fullRuns: 2 });
    expect(asked).toEqual(['base', 'c1']);
    expect(BM.findCulprit({ base: 'base', chain: chain.slice(0, 1), gateRed: (s: string) => s === 'c1' })).toMatchObject({ id: 'T1', fullRuns: 2 });
    // A culprit before the last task keeps the search as it was: no extra run.
    expect(BM.findCulprit({ base: 'base', chain, gateRed: (s: string) => s !== 'base' && s >= 'c2' })).toMatchObject({ id: 'T2', fullRuns: 3 });
  });

  it('BM-2b L2: writeDoneRecord is the one done record a solo merge and a batch merge write', async () => {
    const verified = { status: 'verified', checks: ['quick gates'] };
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    const at = '2026-12-11T10:00:00.000Z';
    // A solo merge, first run: t_merge fresh (an earlier one is replaced), the block closed, the conflict gone.
    const solo: Record<string, unknown> = {
      id: 'A', t_merge: '2026-01-01T00:00:00.000Z', blocks: [{ code: 'gate-red', from: '2026-01-01T00:00:00.000Z' }],
      merge_conflict: { files: ['x'] },
    };
    BM.writeDoneRecord(solo, { verified, commit: 'c1', now, diffLines: 3, name: 'a.txt\nb.txt\na.txt\n', reviewStart: () => '2026-01-01T01:00:00.000Z' });
    expect(solo).toMatchObject({
      verification: { ...verified, sha: 'c1' }, t_merge: at, merge_commit: 'c1', diff_lines: 3, changed_files: ['a.txt', 'b.txt'],
      t_review: '2026-01-01T01:00:00.000Z',
    });
    expect(solo.merge_conflict).toBeUndefined();
    expect(solo.merge_batch).toBeUndefined();
    expect((solo.blocks as { to?: string }[])[0].to).toBe(at);
    // A batch on a resume: the first run's t_merge and t_review stay, merge_batch carries that t_merge.
    const batch: Record<string, unknown> = { id: 'B', t_merge: '2026-12-11T09:00:00.000Z', t_review: 'kept' };
    BM.writeDoneRecord(batch, {
      verified, commit: 'c2', now, resume: true, reviewStart: () => 'later', batch: { tip: 'tip', base: 'base', tasks: ['A', 'B'] },
    });
    expect(batch).toMatchObject({
      t_merge: '2026-12-11T09:00:00.000Z', t_review: 'kept', merge_commit: 'c2',
      merge_batch: { tip: 'tip', base: 'base', tasks: ['A', 'B'], at: '2026-12-11T09:00:00.000Z' },
    });
    expect(batch.diff_lines).toBeUndefined();
    expect(batch.changed_files).toBeUndefined();
    // A resume with no t_merge yet sets it; no commit: sha null and merge_commit left as it was.
    const none: Record<string, unknown> = { id: 'C', merge_commit: 'old' };
    BM.writeDoneRecord(none, { verified, now, resume: true });
    expect(none).toMatchObject({ verification: { ...verified, sha: null }, merge_commit: 'old', t_merge: at });
  });

  it('BM-2b L4: a stuck done step names the way out, and skipDone lets the resume pass that task', async () => {
    const tip = 'a'.repeat(40);
    const lines = BM.doneStopLines({ id: 'B', err: 'the task is no longer in the queue', base: 'develop', tip, cli: 'ravenseat' });
    expect(lines[0]).toBe(`STOP in the step done for B: the task is no longer in the queue. develop holds the batch at ${tip.slice(0, 12)}.`);
    expect(lines.join('\n')).toContain('ravenseat merge --batch --resume runs the steps that are left');
    expect(lines.join('\n')).toContain('ravenseat merge --batch --resume --skip B');
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    const state = { base: 'develop', tip, landed: [{ id: 'A' }, { id: 'B' }], steps_done: ['ff', 'verdict'], done_ids: ['A'] } as Record<string, unknown>;
    expect(BM.skipDone(state, 'X', { now })).toMatchObject({ ok: false });
    expect(BM.skipDone(state, null, { now })).toMatchObject({ ok: false });
    expect(state.done_ids).toEqual(['A']);
    const s = BM.skipDone(state, 'B', { now });
    expect(s.ok).toBe(true);
    expect(s.lines.join('\n')).toMatch(/SKIP B: .*develop/);
    expect(state.done_ids).toEqual(['A', 'B']);
    expect(state.skipped).toEqual([{ id: 'B', at: '2026-12-11T10:00:00.000Z' }]);
    // A task whose done step already ran: nothing to skip, nothing added twice.
    expect(BM.skipDone(state, 'A', { now })).toMatchObject({ ok: true });
    expect(state.done_ids).toEqual(['A', 'B']);
    expect(state.skipped).toHaveLength(1);
  });

  // GATE-STATE-1: receiveWaived reads the evidence store now (lib/__tests__/gateWaiver.test.ts has its cases).
  it('receiveWaived: a deferred or timeout tip joins the batch', async () => {
    const tip = 'a'.repeat(40);
    const o = (gate_check: Record<string, unknown>) => ({ id: 'X', status: 'review', gate_check });
    const ok = { tip, ahead: 1, done: 'off' };
    expect(BM.eligibility({ id: 'X', status: 'review', class: 'K' }, { ...ok, gate: 'deferred' }).ok).toBe(true);
    expect(BM.eligibility({ id: 'X', status: 'review', class: 'K' }, { ...ok, gate: 'timeout' }).ok).toBe(true);
    expect(BM.mergeReady(o({ ok: null, tip, state: 'deferred' }), { tip }).ok).toBe(true);
  });
});

// ---- AUTO-BATCH: the pulse starts the batch merge itself above merge.autoBatch (owner 10.12) ----------------------------

describe('AUTO-BATCH: the pure rules (threshold, 0 = off, once, the PARTIAL that a later round replaced)', () => {
  const sha = (c: string) => c.repeat(40);

  it('a PARTIAL that a later round replaced names "receive it first", not PARTIAL', async () => {
    const o = { id: 'OF-2', status: 'review', class: 'K', delivered_partial: true, attempts: [{ delivered_sha: sha('a') }] };
    const ok = { tip: sha('a'), ahead: 1, gate: 'green', done: 'off' };
    // Red first: before AUTO-BATCH every one of these said only "the last delivery was PARTIAL".
    expect(BM.eligibility(o, ok).reason).toBe('the last delivery was PARTIAL');
    expect(BM.eligibility(o, { ...ok, unreceived: 'DONE' }).reason).toMatch(/later round delivered DONE .*receive it first/);
    expect(BM.eligibility(o, { ...ok, tip: sha('b') }).reason).toMatch(/moved past the PARTIAL delivery receive read \(aaaaaaaaaaaa\).*receive it first/);
    // Without attempts the gate record's tip is the tip receive read.
    const picked = { id: 'FX-6', status: 'review', delivered_partial: true, gate_check: { ok: true, tip: sha('c') } };
    expect(BM.partialReason(picked, { tip: sha('d') })).toMatch(/receive it first/);
    expect(BM.partialReason(picked, { tip: sha('c') })).toBe('the last delivery was PARTIAL');
    expect(BM.partialReason({ id: 'X', delivered_partial: false }, { tip: sha('d') })).toBeNull();
  });

  it('autoBatchOf: missing is 0 (off for now), 0 is off, anything else invalid falls back to off', async () => {
    expect(BM.autoBatchOf({})).toBe(0);
    expect(BM.autoBatchOf({ merge: { autoBatch: 0 } })).toBe(0);
    expect(BM.autoBatchOf({ merge: { autoBatch: 5 } })).toBe(5);
    for (const bad of [-1, 2.5, '4', null, true, 51]) expect(BM.autoBatchOf({ merge: { autoBatch: bad } })).toBe(0);
  });

  it('mergeReady: received, the quick gate green on exactly the tip, no open block', async () => {
    const tip = sha('e');
    const o = { id: 'A', status: 'review', gate_check: { ok: true, tip } };
    expect(BM.mergeReady(o, { tip })).toEqual({ ok: true, reason: null });
    expect(BM.mergeReady({ ...o, status: 'running' }, { tip }).ok).toBe(false);
    expect(BM.mergeReady(o, { tip: null }).reason).toMatch(/branch does not exist/);
    expect(BM.mergeReady(o, { tip, unreceived: 'DONE' }).reason).toMatch(/not received yet/);
    expect(BM.mergeReady({ ...o, delivered_partial: true }, { tip }).reason).toMatch(/PARTIAL/);
    expect(BM.mergeReady(o, { tip, blockCode: 'gate-red' }).reason).toMatch(/open block \(gate-red\)/);
    expect(BM.mergeReady(o, { tip: sha('f') }).reason).toMatch(/no green quick gate/);
    expect(BM.mergeReady({ ...o, gate_check: { ok: false, tip } }, { tip }).reason).toMatch(/no green quick gate/);
  });

  it('the trigger: more than the threshold starts, the threshold itself does not, 0 is off, a lock or the same set waits', async () => {
    const four = ['A', 'B', 'C', 'D'];
    expect(BM.autoBatchDecision({ threshold: 3, ready: four.slice(0, 3), base: sha('1') })).toMatchObject({ start: false, state: 'below' });
    const go = BM.autoBatchDecision({ threshold: 3, ready: four, base: sha('1') });
    expect(go).toMatchObject({ start: true, state: 'start', key: 'A,B,C,D@111111111111' });
    expect(BM.autoBatchDecision({ threshold: 0, ready: four, base: sha('1') })).toMatchObject({ start: false, state: 'off' });
    expect(BM.autoBatchDecision({ threshold: 2, ready: four.slice(0, 3), base: sha('1') }).start).toBe(true);
    expect(BM.autoBatchDecision({ threshold: 3, ready: four, base: sha('1'), lock: { pid: 7, at: 'x' } })).toMatchObject({ start: false, state: 'running' });
    // Once per set on one base head: the same set again waits; a moved base or another set starts anew.
    expect(BM.autoBatchDecision({ threshold: 3, ready: [...four].reverse(), base: sha('1'), memory: { key: go.key } })).toMatchObject({ start: false, state: 'once' });
    expect(BM.autoBatchDecision({ threshold: 3, ready: four, base: sha('2'), memory: { key: go.key } }).start).toBe(true);
    expect(BM.autoBatchDecision({ threshold: 3, ready: [...four, 'E'], base: sha('1'), memory: { key: go.key } }).start).toBe(true);
  });

  it('the lock: one holder, a dead or stale holder is taken over, only the holder releases it', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-autobatch-'));
    temporary.push(folder);
    const alive = (pid: number) => pid === 101 || pid === 202;
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    expect(BM.readAutoLock(folder, { now, alive })).toBeNull();
    expect(BM.takeAutoLock(folder, { pid: 101, now, key: 'k', alive })).toEqual({ ok: true });
    // A second run never gets it while the first is alive.
    const second = BM.takeAutoLock(folder, { pid: 202, now, alive });
    expect(second.ok).toBe(false);
    expect(second.held).toMatchObject({ pid: 101, key: 'k' });
    // Only the holder releases it.
    expect(BM.releaseAutoLock(folder, { pid: 202 })).toBe(false);
    expect(BM.readAutoLock(folder, { now, alive })).toMatchObject({ pid: 101 });
    // A dead holder: taken over.
    expect(BM.takeAutoLock(folder, { pid: 202, now, alive: (pid: number) => pid === 202 })).toEqual({ ok: true });
    expect(BM.readAutoLock(folder, { now, alive })).toMatchObject({ pid: 202 });
    // Older than AUTO_STALE_MS (a reused pid): stale, unless the holder refreshed it.
    const later = now + BM.AUTO_STALE_MS + 1000;
    expect(BM.readAutoLock(folder, { now: later, alive })).toBeNull();
    expect(BM.refreshAutoLock(folder, { pid: 202, now: later })).toBe(true);
    expect(BM.readAutoLock(folder, { now: later, alive })).toMatchObject({ pid: 202 });
    expect(BM.releaseAutoLock(folder, { pid: 202 })).toBe(true);
    expect(BM.readAutoLock(folder, { now, alive })).toBeNull();
    // A lock file that cannot be read yet (just created) is held for a minute, then stale.
    fs.writeFileSync(path.join(folder, 'auto-batch.lock'), '');
    expect(BM.readAutoLock(folder, { alive })).toMatchObject({ pid: null });
    expect(BM.readAutoLock(folder, { now: Date.now() + 2 * 60_000, alive })).toBeNull();
    // The memory of a start.
    expect(BM.writeAutoMemory(folder, { key: 'A,B@x' })).toBe(true);
    expect(BM.readAutoMemory(folder)).toEqual({ key: 'A,B@x' });
  });

  it('BATCH-RETRY-GIVEBACK-1: a start given back keeps the tried list and the count of failed plans; another start is left alone', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-giveback-'));
    temporary.push(folder);
    const read = () => BM.readAutoMemory(folder);
    BM.startMemory(folder, { key: 'A@1' });
    BM.startMemory(folder, { key: 'B@1' });
    BM.startMemory(folder, { key: 'C@1' });
    expect(BM.writeAutoMemory(folder, {}, { takesBack: 'C@1', planFailed: true })).toBe(true);
    expect(read()).toEqual({ tried: ['A@1', 'B@1'], plan_fails: { 'C@1': 1 } });
    // The next start, one of another set and a batch run's row all keep both.
    BM.startMemory(folder, { key: 'C@1' });
    expect(read()).toEqual({ key: 'C@1', tried: ['A@1', 'B@1'], plan_fails: { 'C@1': 1 } });
    BM.writeAutoMemory(folder, {}, { takesBack: 'C@1', planFailed: true });
    BM.startMemory(folder, { key: 'D@1' });
    BM.writeAutoMemory(folder, {}, { takesBack: 'D@1', planFailed: true });
    BM.batchRunTracker(folder, { base: '1', kind: 'quick', pid: 101 }).begin(['Z']);
    expect(read()).toMatchObject({ tried: ['A@1', 'B@1'], plan_fails: { 'C@1': 2, 'D@1': 1 }, runs: [{ ids: ['Z'] }] });
    expect([BM.planFails(read(), 'C@1'), BM.planFails(read(), 'E@1'), BM.planFails(null, 'C@1')]).toEqual([2, 0, 0]);
    // Another start wrote the memory meanwhile: left as it is, no failure counted.
    BM.startMemory(folder, { key: 'E@1' });
    const before = read();
    expect(BM.writeAutoMemory(folder, {}, { takesBack: 'C@1', planFailed: true })).toBe(true);
    expect(read()).toEqual(before);
    // A new base head starts both anew.
    BM.startMemory(folder, { key: 'C@2' });
    expect(read()).toEqual({ key: 'C@2', runs: before.runs });
  });

  it('BATCH-RETRY-GIVEBACK-1: the merge of one uses the same memory: given back it starts again, a tried one does not', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-giveback-'));
    temporary.push(folder);
    const base = sha('1');
    const one = (id: string) => ({ id, tip: sha('a'), gate: null, blockCode: null, task: { id, status: 'review', class: 'K', gate_check: { ok: true, tip: sha('a') } } });
    const next = (...ids: string[]) => BM.autoOneDecision({ mode: 'safe', batch: 'below', candidates: ids.map(one), base, memory: BM.readAutoMemory(folder) });
    BM.startMemory(folder, { key: BM.autoKey(['A'], base), ids: ['A'], one: true });
    BM.startMemory(folder, { key: BM.autoKey(['B'], base), ids: ['B'], one: true });
    expect(next('A', 'B')).toMatchObject({ start: false, state: 'once' });
    BM.writeAutoMemory(folder, {}, { takesBack: BM.autoKey(['B'], base) });
    expect(next('A', 'B')).toMatchObject({ start: true, id: 'B' });
    expect(next('A')).toMatchObject({ start: false, state: 'once' });
  });

  it('cicd-RV9: the batch run lock is a file of its own with the same rules; the auto lock does not stand in for it', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-batchrun-'));
    temporary.push(folder);
    const alive = (pid: number) => pid === 101 || pid === 202;
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    const name = BM.BATCH_RUN_LOCK;
    expect(BM.takeAutoLock(folder, { pid: 101, now, key: 'A B', alive, name })).toEqual({ ok: true });
    expect(fs.existsSync(path.join(folder, name))).toBe(true);
    // The auto batch's lock is another file: free while a manual batch runs, and the other way round.
    expect(BM.readAutoLock(folder, { now, alive })).toBeNull();
    expect(BM.takeAutoLock(folder, { pid: 202, now, alive })).toEqual({ ok: true });
    // A second batch run is refused while the first is alive, and the text names it.
    const second = BM.takeAutoLock(folder, { pid: 202, now, alive, name });
    expect(second).toMatchObject({ ok: false, held: { pid: 101, key: 'A B' } });
    expect(BM.batchRunHeldText(second.held, { cli: 'rs' })).toMatch(/^Another merge --batch is running \(pid 101, since 2026-12-15T12:00:00\.000Z\).*rs merge --batch again\. Nothing was done\.$/);
    expect(BM.batchRunHeldText({ pid: null, at: null })).toMatch(/a run that is just starting/);
    // Refreshed and released by its holder only.
    expect(BM.refreshAutoLock(folder, { pid: 202, now, name })).toBe(false);
    expect(BM.releaseAutoLock(folder, { pid: 202, name })).toBe(false);
    expect(BM.releaseAutoLock(folder, { pid: 101, name })).toBe(true);
    expect(fs.existsSync(path.join(folder, name))).toBe(false);
    expect(BM.readAutoLock(folder, { now, alive })).toMatchObject({ pid: 202 });
  });

  it('cicd-RV9: one reason for a delivery not received; the SOLO line drops the merge hint after a step to take first', () => {
    const o = { id: 'A', status: 'review', delivery_state: 'awaiting_receive' };
    const reason = BM.awaitingReceiveReason(o);
    expect(reason).toBe('delivered but not received yet (ravenseat receive A first)');
    expect(BM.awaitingReceiveReason({ ...o, delivery_state: 'received' })).toBeNull();
    expect(BM.eligibility(o, {}).reason).toBe(reason);
    expect(BM.mergeReady(o, {}).reason).toBe(reason);
    expect(BM.soloLine({ id: 'A', reason }, 'rs')).toBe(`SOLO A: ${reason}`);
    expect(BM.soloLine({ id: 'F', reason: 'a migration (3600-3609) merges solo' }, 'rs')).toBe('SOLO F: a migration (3600-3609) merges solo (rs merge F)');
    // parsePlan reads both forms.
    const plan = BM.parsePlan([BM.soloLine({ id: 'A', reason }, 'rs'), BM.soloLine({ id: 'F', reason: 'class D+ always merges solo' }, 'rs')].join('\n'));
    expect(plan.solo).toEqual([{ id: 'A', reason }, { id: 'F', reason: 'class D+ always merges solo' }]);
  });

  it('r1: a stale lock is moved aside atomically; one that turned live meanwhile is put back and stays held', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-autobatch-'));
    temporary.push(folder);
    const file = path.join(folder, 'auto-batch.lock');
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    fs.writeFileSync(file, JSON.stringify({ pid: 303, at: new Date(now).toISOString(), key: 'old' }));
    // The first look says dead; by the second look (after the rename) another run has made it live.
    let looks = 0;
    const racy = () => ++looks > 1;
    const r = BM.takeAutoLock(folder, { pid: 404, now, alive: racy });
    expect(r.ok).toBe(false);
    expect(r.held).toMatchObject({ pid: 303, key: 'old' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(303);
    // A truly stale lock is taken over, and no aside file is left behind.
    expect(BM.takeAutoLock(folder, { pid: 404, now, alive: () => false })).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBe(404);
    expect(fs.readdirSync(folder).filter((f) => f.includes('.stale-'))).toEqual([]);
    // pidAlive is lib/pidIdentity.js's: this process is alive, 0 and garbage are not.
    expect(BM.pidAlive(process.pid)).toBe(true);
    expect(BM.pidAlive(0)).toBe(false);
    expect(BM.pidAlive('x')).toBe(false);
  });

  it('r1: the run refuses unless merge.autoBatch is on, the ids are the started set on this base, known and still ready', async () => {
    const base = sha('9');
    const ids = ['A', 'B', 'C', 'D'];
    const ok = { ids, threshold: 3, known: [...ids, 'E'], ready: ids, memory: { key: BM.autoKey(ids, base) }, base };
    expect(BM.autoRunRefusal(ok)).toBeNull();
    expect(BM.autoRunRefusal({ ...ok, threshold: 0 })).toBe('merge.autoBatch is 0 (off)');
    expect(BM.autoRunRefusal({ ...ok, ids: ['A', '-x'] })).toBe('the ids are not task ids');
    expect(BM.autoRunRefusal({ ...ok, known: ['A', 'B', 'C'] })).toBe('unknown task(s) D');
    expect(BM.autoRunRefusal({ ...ok, memory: null })).toMatch(/not the set the pulse started/);
    expect(BM.autoRunRefusal({ ...ok, base: sha('8') })).toMatch(/not the set the pulse started/);
    expect(BM.autoRunRefusal({ ...ok, ids: ['A', 'B', 'C'] })).toMatch(/not the set the pulse started/);
    expect(BM.autoRunRefusal({ ...ok, ready: ['A', 'B', 'C'] })).toBe('not ready to merge any more: D');
    // The flag value: a task id shape, never a leading dash (a flag) or an empty part.
    expect(BM.autoRunIds('A,B-2,c.3')).toEqual(['A', 'B-2', 'c.3']);
    for (const bad of [null, '', '-A', 'A,,B', 'A,--force', 'A B', 'A;B']) expect(BM.autoRunIds(bad)).toBeNull();
  });

  it('r3: RAVENSEAT_AUTO_BATCH=inline counts only under the test runner (VITEST set); outside it the variable is ignored', async () => {
    expect(BM.autoInline({ RAVENSEAT_AUTO_BATCH: 'inline', VITEST: 'true' })).toBe(true);
    expect(BM.autoInline({ RAVENSEAT_AUTO_BATCH: 'inline' })).toBe(false);
    for (const off of ['', '0', 'false', ' FALSE ']) expect(BM.autoInline({ RAVENSEAT_AUTO_BATCH: 'inline', VITEST: off })).toBe(false);
    expect(BM.autoInline({ RAVENSEAT_AUTO_BATCH: 'detached', VITEST: 'true' })).toBe(false);
    expect(BM.autoInline({ VITEST: 'true' })).toBe(false);
    expect(BM.autoInline(undefined)).toBe(false);
  });

  it('parsePlan and autoSteps: the batch, then the cost-solo merges in delivery order; other SOLO reasons are left', async () => {
    const plan = [
      'SOLO E: its test pick is 10 % of the test files, under 20 %: a solo quick gate is cheaper (ravenseat merge E)',
      'SOLO F: a migration (3600-3609) merges solo (node x/queue.mjs merge F)',
      BM.planLine({ ids: ['A', 'B', 'C'], base: 'main', head: '0123456789ab' }),
      'NEXT BATCH D: a conflict with the batch so far in x.txt',
      'BATCH A: pick 50 % of the test files',
      'COST: no quick or full run times in test-runs.jsonl: the cost rule was not checked (run times from x)',
      'VERDICT: BATCH A B C (one gate run for 3; the cost rule was not checked)',
    ].join('\n');
    const p = BM.parsePlan(plan);
    expect(p.verdict).toBe('BATCH');
    expect(p.chain).toEqual(['A', 'B', 'C']);
    expect(p.solo.map((s: { id: string }) => s.id)).toEqual(['E', 'F']);
    expect(p.solo[1].reason).toBe('a migration (3600-3609) merges solo');
    expect(p.next).toEqual([{ id: 'D', reason: 'a conflict with the batch so far in x.txt' }]);
    const s = BM.autoSteps(p, ['E', 'A', 'B', 'C', 'D', 'F']);
    expect(s.steps.map((x: { args: string[] }) => x.args.join(' '))).toEqual(['merge --batch A B C', 'merge E --without-fill']);
    expect(s.left.map((x: { id: string }) => x.id)).toEqual(['F', 'D']);
    // A SOLO verdict: the chain merges one by one, in delivery order.
    const solo = BM.parsePlan('VERDICT: SOLO B A (picks 0.60 x quick 10.0 min = 6.0 min < 1.5 x full 10.0 min = 15.0 min: solo quick gates are cheaper)');
    expect(BM.autoSteps(solo, ['A', 'B']).steps.map((x: { args: string[] }) => x.args.join(' '))).toEqual(['merge A --without-fill', 'merge B --without-fill']);
    expect(BM.parsePlan('VERDICT: SOLO (none) (a batch needs 2 in the chain)')).toMatchObject({ verdict: 'SOLO', chain: [] });
    expect(BM.autoSteps(BM.parsePlan(''), []).steps).toEqual([]);
  });
});

describe('AUTO-MERGE-ONE-1: the pure rules of the auto merge of one', () => {
  const AL = require('../../../../plugin/scripts/orchestrator/lib/autonomyLog.js');
  const TIP = 'a'.repeat(40);
  const BASE = 'b'.repeat(40);
  const clean = (id: string, extra: Record<string, unknown> = {}) => ({
    id, status: 'review', class: 'K', gate_check: { ok: true, tip: TIP }, ...extra,
  });
  const cand = (task: Record<string, unknown>, f: Record<string, unknown> = {}) => ({ id: task.id, task, tip: TIP, gate: null, blockCode: null, ...f });
  const one = (candidates: unknown[], x: Record<string, unknown> = {}) =>
    BM.autoOneDecision({ mode: 'safe', batch: 'below', candidates, base: BASE, ...x });

  it('autonomy safe: one clean READY TO MERGE task with a green proof starts, and its run merges it with --without-fill', () => {
    const d = one([cand(clean('A'))]);
    expect(d).toMatchObject({ start: true, id: 'A', tip: TIP, key: BM.autoKey(['A'], BASE), state: 'start' });
    expect(d.skips).toEqual([]);
    // The run's plan for one eligible task is a SOLO verdict; autoSteps makes it the solo merge without fill.
    const plan = BM.parsePlan('VERDICT: SOLO A (a batch needs 2 in the chain)');
    expect(BM.autoSteps(plan, ['A']).steps.map((s: { args: string[] }) => s.args.join(' '))).toEqual(['merge A --without-fill']);
    // Evidence green on the tip counts as the proof too; full mode works as safe does.
    expect(one([cand(clean('A'), { gate: 'green' })], { mode: 'full' }).start).toBe(true);
  });

  it('open items, wiring, a merge hold or no green proof are refused (the wake stays) and named once as a skip', () => {
    const cases: [Record<string, unknown>, Record<string, unknown>, RegExp][] = [
      [clean('R', { review_items: [{ key: 'R1', status: 'open', severity: 'M' }, { key: 'R2', status: 'closed' }] }), {}, /1 open review item/],
      [clean('W', { wiring: [{ status: 'open', file: 'src/a.ts' }] }), {}, /1 open wiring item/],
      // An owner's park of a review task (lib/logic/reviewHold.js mergeHeld): the merge waits for `continue`.
      [clean('H', { parked: { at: '2026-12-17T00:00:00.000Z', reason: 'owner said wait' } }), {}, /merge hold/],
      [clean('G', { gate_check: { ok: false, tip: TIP } }), {}, /no green quick gate proof/],
      [clean('T', { gate_check: { ok: true, tip: 'c'.repeat(40) } }), {}, /no green quick gate proof/],
      [clean('E'), { gate: 'deferred' }, /evidence on its tip is deferred/],
      [clean('P', { delivered_partial: true }), {}, /PARTIAL/],
      [clean('D', { class: 'D+' }), {}, /D\+/],
      [clean('B'), { blockCode: 'hung' }, /open block/],
    ];
    for (const [task, f, why] of cases) {
      const reason = BM.autoOneRefusal(task, { tip: TIP, gate: null, blockCode: null, ...f });
      expect(reason, String(task.id)).toMatch(why);
      const d = one([cand(task, f)]);
      expect(d.start, String(task.id)).toBe(false);
      expect(d.state).toBe('none');
      expect(d.skips).toEqual([{ id: task.id, tip: TIP, reason }]);
    }
    // A refused task does not stop a clean one behind it.
    const d = one([cand(clean('W', { wiring: [{ status: 'open' }] })), cand(clean('A'))]);
    expect(d).toMatchObject({ start: true, id: 'A' });
    expect(d.skips.map((s: { id: string }) => s.id)).toEqual(['W']);
  });

  it('a start once on this base head is not tried again (the tried keys of HF2-GATE B2f), and a held lock waits', () => {
    const key = BM.autoKey(['A'], BASE);
    expect(one([cand(clean('A'))], { memory: { key } })).toMatchObject({ start: false, state: 'once', id: 'A' });
    expect(one([cand(clean('A'))], { memory: { key: 'X@1', tried: [key] } })).toMatchObject({ start: false, state: 'once' });
    // The tried one is passed over for the next clean task; a new base head is a new key.
    expect(one([cand(clean('A')), cand(clean('B'))], { memory: { key } })).toMatchObject({ start: true, id: 'B' });
    expect(one([cand(clean('A'))], { memory: { key }, base: 'c'.repeat(40) })).toMatchObject({ start: true, id: 'A' });
    // A run that holds the lock: nothing starts.
    expect(one([cand(clean('A'))], { lock: { pid: 1, at: 'x' } })).toMatchObject({ start: false, state: 'running' });
  });

  it('with autonomy off nothing merges by itself; above the threshold or with merge.maxTracks the batch decides', () => {
    expect(one([cand(clean('A'))], { mode: 'off' })).toMatchObject({ start: false, state: 'off' });
    expect(BM.autoOneDecision({ batch: 'below', candidates: [cand(clean('A'))], base: BASE })).toMatchObject({ start: false, state: 'off' });
    expect(one([cand(clean('A'))], { mode: 'nonsense' }).start).toBe(false);
    for (const batch of ['start', 'running', 'once', 'off']) expect(one([cand(clean('A'))], { batch })).toMatchObject({ start: false, state: 'batch' });
    expect(one([cand(clean('A'))], { maxTracks: 2 })).toMatchObject({ start: false, state: 'batch' });
    expect(one([])).toMatchObject({ start: false, state: 'none' });
  });

  it('each auto merge is counted in the AUTONOMY-FINISH-1 counters: started at the pulse, completed or failed at the end', () => {
    const memory = { key: BM.autoKey(['A'], BASE), ids: ['A'], one: true, tip: TIP };
    const ok = BM.autoOneEndRow(memory, { steps: [{ command: 'merge A --without-fill', code: 0 }], left: [] });
    expect(ok).toMatchObject({ step: 'merge', task: 'A', head: TIP, kind: 'completed' });
    const red = BM.autoOneEndRow({ ...memory, ids: ['B'] }, { steps: [{ command: 'merge B --without-fill', code: 1 }], left: [] });
    expect(red).toMatchObject({ task: 'B', kind: 'failed' });
    const left = BM.autoOneEndRow({ ...memory, ids: ['C'] }, { steps: [], left: [{ id: 'C', reason: 'class D+ always merges solo' }] });
    expect(left).toMatchObject({ task: 'C', kind: 'skip', reason: 'class D+ always merges solo' });
    // A batch run (no one-mark, or more ids) writes no row.
    expect(BM.autoOneEndRow({ ids: ['A'] }, { steps: [{ command: 'merge A --without-fill', code: 0 }] })).toBeNull();
    expect(BM.autoOneEndRow({ one: true, ids: ['A', 'B'] }, { steps: [] })).toBeNull();
    // The pulse's start note (step merge, kind merge, outcome started) and the end rows, as the log holds them.
    const rows = [
      { step: 'merge', task: 'A', head: TIP, kind: 'merge', outcome: 'started' }, ok,
      { step: 'merge', task: 'B', head: TIP, kind: 'merge', outcome: 'started' }, red,
    ].map((r) => AL.buildRow(r, { now: Date.parse('2026-12-17T00:00:00Z'), mode: 'safe' }));
    expect(AL.usageCounters(rows).merge).toMatchObject({ eligible: 2, started: 2, completed: 1, failed: 1 });
  });

  // KS-S35 (autonomi-RV2 security L1): the detached run of one re-checks the guards the pulse decided it on.
  it('the run of one refuses when autonomy went off or the task picked up an open item, wiring, a hold or D+ since the pulse', () => {
    const memory = { key: BM.autoKey(['A'], BASE), ids: ['A'], one: true, tip: TIP };
    const run = (task: Record<string, unknown>, x: Record<string, unknown> = {}) =>
      BM.autoRunRefusal({ ids: ['A'], threshold: 3, known: ['A'], memory, base: BASE, ...BM.autoRunFacts([cand(task)], 'safe'), ...x });
    expect(run(clean('A'))).toBeNull();
    expect(BM.autoRunFacts([cand(clean('A'))], 'full')).toMatchObject({ ready: ['A'], mode: 'full' });
    expect(run(clean('A'), { mode: 'off' })).toMatch(/autonomy\.transitions is off now/);
    expect(run(clean('A'), { mode: null })).toMatch(/autonomy\.transitions is unknown now/);
    expect(run(clean('A', { review_items: [{ status: 'open' }] }))).toMatch(/^A no longer passes the auto merge guards: 1 open review item/);
    expect(run(clean('A', { wiring: [{ status: 'open' }] }))).toMatch(/1 open wiring item/);
    expect(run(clean('A', { parked: { at: 'x', reason: 'owner' } }))).toMatch(/merge hold/);
    expect(run(clean('A', { class: 'D+' }))).toMatch(/D\+/);
    // example-RV34 L2: the branch moved to a new tip after the pulse; the green proof (gate_check.tip) is for the old one.
    expect(run(clean('A'), { facts: [cand(clean('A'), { tip: 'd'.repeat(40) })] })).toMatch(/^A no longer passes the auto merge guards: no green quick gate proof on its tip/);
    // No facts for a run of one: fail closed. A batch run (no one-mark) is not asked for them.
    expect(run(clean('A'), { facts: null })).toMatch(/could not be read again for A/);
    expect(BM.autoRunRefusal({ ids: ['A'], threshold: 3, known: ['A'], ready: ['A'], memory: { key: memory.key }, base: BASE })).toBeNull();
  });
});

describe('AUTO-MERGE-REVIEW-1: no automatic merge while a chosen reviewer has not reported on this commit', () => {
  const RS = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
  const TIP = 'a'.repeat(40);
  const BASE = 'b'.repeat(40);
  const reviewed = (id: string, extra: Record<string, unknown> = {}) => ({
    id, status: 'review', class: 'K', gate_check: { ok: true, tip: TIP }, review_reviewers: ['reviewer-tests'],
    review_at: '2026-12-15T10:00:00.000Z', review_sha: TIP, ...extra,
  });
  const report = (text = 'FINDINGS H=0 M=0 L=0', o: Record<string, unknown> = {}) => ({
    type: 'reviewer-tests', time: '2026-12-15T10:05:00.000Z', report: RS.reportFindings(text), bound: { sha: TIP, round: 1 }, ...o,
  });
  const fact = (task: Record<string, unknown>, reports: unknown) => ({ id: task.id as string, task, tip: TIP, gate: null, blockCode: null, reports });
  const one = (c: unknown[]) => BM.autoOneDecision({ mode: 'safe', batch: 'below', candidates: c, base: BASE });

  it('a chosen reviewer with no counted report: the merge of one never starts, and its one skip names the reviewer', () => {
    const missing: [string, unknown[]][] = [
      ['none', []],
      ['an older commit', [report(undefined, { bound: { sha: 'c'.repeat(40), round: 1 } })]],
      ['another round', [report(undefined, { bound: { sha: TIP, round: 2 } })]],
      ['before the receive', [report(undefined, { time: '2026-12-15T09:00:00.000Z' })]],
    ];
    for (const [what, reports] of missing) {
      const d = one([fact(reviewed('A'), reports)]);
      expect(d.start, what).toBe(false);
      expect(d.skips).toHaveLength(1);
      expect(d.skips[0].reason).toMatch(/no FINDINGS report for this commit and round yet from reviewer-tests/);
    }
  });

  it('unreadable reports fail closed: neither the merge of one nor the batch takes the task', () => {
    for (const reports of [null, undefined]) {
      expect(one([fact(reviewed('A'), reports)])).toMatchObject({ start: false, state: 'none' });
      expect(BM.autoReviewed([fact(reviewed('A'), reports)])).toMatchObject({ facts: [], left: [{ id: 'A', tip: TIP, reason: expect.stringMatching(/could not be read \(reviewer-tests\)/) }] });
    }
  });

  it('no chosen reviewer, or every one reported with nothing open: it still merges by itself', () => {
    expect(one([fact(reviewed('A', { review_reviewers: undefined }), null)]).start).toBe(true);
    expect(one([fact(reviewed('A'), [report()])]).start).toBe(true);
  });

  it('a finding in a report that is not registered yet is open for the merge of one', () => {
    const m = report('FINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical unchecked-error @ lib/a.ts:3 | the value is used without a check');
    expect(one([fact(reviewed('A'), [m])]).skips[0]?.reason).toMatch(/1 open review item\(s\) in the reviewer reports/);
  });

  it('the automatic batch leaves the task out of its count and its run', () => {
    const facts = ['A', 'B', 'C', 'D'].map((id) => fact(reviewed(id), id === 'D' ? [] : [report()]));
    const r = BM.autoReviewed(facts);
    expect(r.facts.map((c: { id: string }) => c.id)).toEqual(['A', 'B', 'C']);
    expect(r.left).toEqual([{ id: 'D', tip: TIP, reason: expect.stringMatching(/from reviewer-tests$/) }]);
    // The run reads the facts again: a set that holds D is refused by name, the set without it runs.
    const run = (ids: string[]) =>
      BM.autoRunRefusal({ ids, threshold: 2, known: ['A', 'B', 'C', 'D'], memory: { key: BM.autoKey(ids, BASE) }, base: BASE, ...BM.autoRunFacts(facts, 'off') });
    expect(run(['A', 'B', 'C', 'D'])).toMatch(/^D .*no FINDINGS report .* from reviewer-tests$/);
    expect(run(['A', 'B', 'C'])).toBeNull();
  });

  it('the run of one refuses by name a task whose reviewer has not reported on the facts read now', () => {
    const run = (reports: unknown) =>
      BM.autoRunRefusal({ ids: ['A'], threshold: 2, known: ['A'], memory: { key: BM.autoKey(['A'], BASE), one: true }, base: BASE, ...BM.autoRunFacts([fact(reviewed('A'), reports)], 'safe') });
    expect(run([])).toMatch(/^A may not merge by itself: no FINDINGS report .* from reviewer-tests$/);
    expect(run([report()])).toBeNull();
  });

  // cli/pulse/act.mjs withReports, with a fake reader: what it hands the rules above, not only what they do with it.
  it('withReports: a clean report on the tip counts; a review of another commit is not read; a reader that throws is null', async () => {
    const { withReports } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
    const bare = (task: Record<string, unknown>) => ({ id: task.id as string, task, tip: TIP, gate: null, blockCode: null });
    const asked: unknown[] = [];
    const reader = (o: { id: string }) => {
      asked.push(o.id);
      if (o.id === 'BROKEN') throw new Error('fake read error');
      return [report()];
    };
    const got = withReports(
      [bare(reviewed('A')), bare(reviewed('MOVED', { review_sha: 'c'.repeat(40) })), bare(reviewed('BROKEN')), bare(reviewed('NONE', { review_reviewers: [] }))],
      reader,
    ) as { id: string; reports: unknown }[];
    expect(got.map((c) => [c.id, c.reports])).toEqual([['A', [report()]], ['MOVED', null], ['BROKEN', null], ['NONE', null]]);
    expect(asked).toEqual(['A', 'BROKEN']);
    expect(one([got[0]])).toMatchObject({ start: true, id: 'A' });
    const r = BM.autoReviewed(got);
    expect(r.facts.map((c: { id: string }) => c.id)).toEqual(['A', 'NONE']);
    expect(r.left).toEqual([
      { id: 'MOVED', tip: TIP, reason: expect.stringMatching(/moved after the review/) },
      { id: 'BROKEN', tip: TIP, reason: expect.stringMatching(/could not be read \(reviewer-tests\)/) },
    ]);
  });

  // PLUGIN-DECIDE-2: lib/trackLauncher.js launcherHold is the rule; the facts of withReports carry it to all three paths.
  it('a task a launcher started: not in the batch, not the merge of one, not in the run, until tracks.autoMerge is on', async () => {
    const { withReports } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
    const at = '2026-12-15T09:00:00.000Z';
    const launched = { attempts: [{ launched: { at, mode: 'local' } }] };
    const bare = (task: Record<string, unknown>) => ({ id: task.id as string, task, tip: TIP, gate: null, blockCode: null });
    const list = [
      bare(reviewed('IN-CHAT', { attempts: [{ state: 'ended' }] })),
      bare(reviewed('LAUNCHED', launched)),
      bare(reviewed('NO-REVIEWER', { ...launched, review_reviewers: [] })),
      bare(reviewed('CLOUD', { launcher_started: { at, mode: 'cloud' } })),
    ];
    const ids = list.map((c) => c.id);
    const facts = (config: object) => withReports(list, () => [report()], config);
    const run = (config: object, set: string[], one = false) =>
      BM.autoRunRefusal({ ids: set, threshold: 1, known: ids, memory: { key: BM.autoKey(set, BASE), ...(one ? { one } : {}) }, base: BASE, ...BM.autoRunFacts(facts(config), 'safe') });

    const off = facts({});
    const r = BM.autoReviewed(off);
    expect(r.facts.map((c: { id: string }) => c.id)).toEqual(['IN-CHAT']);
    expect(r.left).toEqual(['LAUNCHED', 'NO-REVIEWER', 'CLOUD'].map((id) => ({ id, tip: TIP, reason: expect.stringMatching(/^a launcher started it/) })));
    for (const c of off.slice(1)) expect(one([c])).toMatchObject({ start: false, state: 'none', skips: [{ id: c.id, reason: expect.stringMatching(/^a launcher started it/) }] });
    expect(run({}, ['IN-CHAT', 'LAUNCHED'])).toMatch(/^LAUNCHED .*a launcher started it/);
    expect(run({}, ['CLOUD'], true)).toMatch(/^CLOUD .*a launcher started it/);
    expect(run({}, ['IN-CHAT'], true)).toBeNull();

    // On a base head that takes no new batch the pulse names them for a merge by hand, never one another check holds too.
    const { launchedOnly, singlesText } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
    expect(launchedOnly(off)).toEqual(['LAUNCHED', 'NO-REVIEWER', 'CLOUD']);
    expect(launchedOnly(withReports([bare(reviewed('MOVED', { ...launched, review_sha: 'c'.repeat(40) }))], () => [report()], {}))).toEqual([]);
    const text = singlesText({ ids: ['IN-CHAT'], byHand: ['LAUNCHED', 'CLOUD'], why: 'the batch of X stopped' });
    expect(text).toMatch(/^NO NEW BATCH: the batch of X stopped\. Next, .*merge IN-CHAT --wait.* A launcher started LAUNCHED CLOUD: merge by hand after a look, one at a time: \S+ merge LAUNCHED --wait\.$/);
    expect(singlesText({ ids: [], byHand: ['CLOUD'], why: 'the batch of X stopped' })).toMatch(/^NO NEW BATCH: the batch of X stopped\. A launcher started CLOUD: .* merge CLOUD --wait\.$/);
    expect(singlesText({ ids: ['IN-CHAT'], why: 'x' })).not.toContain('launcher');

    const on = { tracks: { autoMerge: true } };
    expect(launchedOnly(facts(on))).toEqual([]);
    expect(BM.autoReviewed(facts(on)).facts.map((c: { id: string }) => c.id)).toEqual(ids);
    expect(one([facts(on)[1]])).toMatchObject({ start: true, id: 'LAUNCHED' });
    expect(run(on, ids)).toBeNull();
  });
});

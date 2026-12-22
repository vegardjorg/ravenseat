// =============================================================
// batchMerge.unit.test.ts: `ravenseat merge --batch` (lib/batchMerge.js), the pure rules.
//
// Moved unchanged from batchMerge.test.ts (TEST-TOP-SLOW-1), so they run in the unit pool: no process, no git, no repo
// (fake git functions, and a temp folder where a rule writes a file).
// Locks: eligibility, the merge-tree and red-line parsers, the binary search and the culprit search, the batch gate logs'
// folder, the cost rules, receive's gate line, the baseline check, the lock identity, the landing of the tip, mergeOfTip,
// the sync recheck, the resume wiring and the reuse of path-skipped evidence.
// The runs of queue.mjs against temporary repos, and the other pure groups, are in batchMerge.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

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

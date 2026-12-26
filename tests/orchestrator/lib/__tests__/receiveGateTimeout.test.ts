// =============================================================
// receiveGateTimeout.test.ts: which receive gate run is no real red (RCV-1, cli/merge/receiveChecks.mjs waitGaveUp), and
// the pick line receive's wide probe reads (scripts/test-changed.mjs).
//
// Why: moved from redteam/fixPlateau-cli.test.ts (REDTEAM-SLIM-1), which ran each case as a whole project. A gate run
// that never ran a gate command (its wait for a gate queue slot or the evidence lock ran out: gates.mjs NOT COMPLETED,
// exit 3, no evidence) is neither green nor red, so receive writes no fix round for it. A run that lost its slot AFTER a
// failed test stays red. The receive end to end of a time-out is redteam/rt15-hanging-gate.test.ts.
// =============================================================
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs');
const loadEvidence = () => import('../../../../plugin/scripts/orchestrator/cli/merge/evidence.mjs');

const NOT_COMPLETED = 'NOT COMPLETED: the wait for a gate queue slot ran out after 2 s; nothing ran.';

describe('waitGaveUp: a gate run that did not complete is no red (RCV-1 fix round 1, M3)', () => {
  it('exit 3, a NOT COMPLETED line and no evidence: the reason, so receive records a time-out and no fix round', async () => {
    const RC = await load();
    const why = RC.waitGaveUp({ record: { exit: 3 }, log: `GATES quick\n${NOT_COMPLETED}\n` });
    expect(why).toMatch(/the run did not complete/);
  });

  it('a run that lost its slot after a failed test (a FAIL line in the log) stays red', async () => {
    const RC = await load();
    const log = ` FAIL  lib/A.test.ts > adds two numbers\nNOT COMPLETED: this run lost its gate queue slot.\n`;
    expect(RC.waitGaveUp({ record: { exit: 3 }, log })).toBeNull();
  });

  it('any other run is no wait that gave up: an evidence entry, another exit, or no NOT COMPLETED line', async () => {
    const RC = await load();
    expect(RC.waitGaveUp({ record: { exit: 3, evidence_id: 'e1' }, log: NOT_COMPLETED })).toBeNull();
    expect(RC.waitGaveUp({ record: { exit: 1 }, log: NOT_COMPLETED })).toBeNull();
    expect(RC.waitGaveUp({ record: { exit: 3 }, log: 'all green' })).toBeNull();
    expect(RC.waitGaveUp(null)).toBeNull();
  });

  it('the word receive prints: NOT COMPLETED for a run that gave up its wait, RED for every other run that was not green', async () => {
    const { failedRunWord } = await loadEvidence();
    expect(failedRunWord({ exit: 3, log: `GATES quick\n${NOT_COMPLETED}\n` })).toBe('NOT COMPLETED');
    expect(failedRunWord({ exit: 1, log: NOT_COMPLETED })).toBe('RED');
    expect(failedRunWord({ exit: 3, log: NOT_COMPLETED, evidence_id: 'e1' })).toBe('RED');
    expect(failedRunWord({ exit: 3, log: ` FAIL  lib/A.test.ts > adds two numbers\n${NOT_COMPLETED}` })).toBe('RED');
  });
});

describe('stopStaleRuns: a superseded receive the pulse stops before its own', () => {
  it('says which run outlived the stop, and nothing for one that ended', async () => {
    const { stopStaleRuns } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
    const W = await import('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
    const said: string[] = [];
    const asked: { id: string; reason: string }[] = [];
    const stopRun = (o: { id: string; reason: string }) => (asked.push(o), o.id === 'receive-b' ? { survived: true, pid: 4242 } : { stopped: true, pid: 1 });
    stopStaleRuns([{ id: 'receive-a', now: 'aaa' }, { id: 'receive-b', now: 'bbb' }], { folder: 'runs', W: { stopRun, survivedLine: W.survivedLine }, say: (l: string) => said.push(l) });
    expect(asked.map((x) => [x.id, x.reason])).toEqual([['receive-a', 'superseded: tip is now aaa'], ['receive-b', 'superseded: tip is now bbb']]);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^NOT STOPPED: run receive-b \(pid 4242\) outlived the stop/);
  });
});

describe('commitCount: a count git could not make is null, never 0', () => {
  it('a number is the number; a failed call, no text or other text is null', async () => {
    const { commitCount } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    expect(commitCount('0')).toBe(0);
    expect(commitCount('12\n')).toBe(12);
    for (const bad of [null, undefined, '', ' ', 'fatal: bad object', '-1', '1.5']) expect(commitCount(bad), String(bad)).toBeNull();
  });
  it('commitsText: the count, or "commits not counted" for null, never "null commit(s)"', async () => {
    const { commitsText } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    expect([0, 3, null].map(commitsText)).toEqual(['0 commit(s)', '3 commit(s)', 'commits not counted']);
  });
});

// The probe's pick line is scripts/test-changed.mjs's own (this repository's, next to these tests): a change to its
// wording must show here.
const testChanged = path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'test-changed.mjs');
describe('the wide probe reads the pick line scripts/test-changed.mjs prints', () => {
  it('the FULL line and the "<n> of <total> test files" line', () => {
    const src = fs.readFileSync(testChanged, 'utf8');
    expect(src).toContain('console.log(`test:changed: ${pick.tests.length} of ${pick.total} test files (');
    expect(src).toContain('console.log(`test:changed: FULL: ${pick.reason}');
    // TC-CONFIG-1 put the old texts (`before`) into the call, cicd-RV7 the explicit gate flag, PERF-SMALL-1 (1bcd63aa1)
    // moved the call into graphRun (maxShare and gate computed there); the pick line above is unchanged.
    expect(src).toMatch(/selectTests\(\{ changed, files, (before: beforeTexts\(ref, changed\), )?maxShare: gate \? 1 : FULL_SHARE(, gate: !!gate)?(, cache)? \}\)|selectTests\(\{ changed, files, before: before\(\), maxShare, gate, cache \}\)/);
  });
});

// RCV-UNIT-1: the receive rules redteam/fixPlateau-cli.test.ts and receivePlan-cli.test.ts covered end to end before
// REDTEAM-SLIM-1, now on their pure cores (no spawned CLI, no git, no evidence store on disk).
describe('wideLine: when the probe answer is wide (fixPlateau-cli "a pick of most of the suite", "wideShare sets the share")', () => {
  const realList = [
    'test:changed: base 0123456789ab, the newest commit with a green full gate run, 2 commit(s) back (instead of origin/main)',
    'test:changed: 412 of 431 test files (3 changed files against 0123456789ab; imports; 1.2 s)',
    ...Array.from({ length: 412 }, (_, i) => `tests/orchestrator/__tests__/t${i}.test.ts  (imports lib/A.ts)`),
  ];

  it('a pick of most of the suite in the real --gate --list format (412 of 431, no FULL line) is wide', async () => {
    const RC = await load();
    expect(RC.wideLine(realList, undefined)).toBe('test:changed: 412 of 431 test files (3 changed files against 0123456789ab; imports; 1.2 s)');
  });

  it('a FULL line is wide, a narrow pick or no line is not', async () => {
    const RC = await load();
    expect(RC.wideLine(['test:changed: FULL: lib/A.ts reaches a core file (0.1 s)'], undefined)).toMatch(/^test:changed: FULL:/);
    expect(RC.wideLine(['test:changed: 2 of 90 test files (1 changed files against abc; imports; 0.1 s)'], undefined)).toBeNull();
    expect(RC.wideLine([], undefined)).toBeNull();
    expect(RC.wideLine(null, undefined)).toBeNull();
    expect(RC.wideLine(['test:changed: 0 of 0 test files'], undefined)).toBeNull();
  });

  it('receiveChecks.wideShare sets the share: a pick under it is not wide, at or over it is', async () => {
    const RC = await load();
    const line = ['test:changed: 80 of 90 test files (1 changed files against abc; imports; 0.1 s)'];
    expect(RC.wideLine(line, 0.95)).toBeNull();
    expect(RC.wideLine(line, 0.8)).toBe(line[0]);
    // The default share (0.6): 54 of 90 is at it, 53 of 90 under it.
    expect(RC.wideLine(['54 of 90 test files'], undefined)).toBe('54 of 90 test files');
    expect(RC.wideLine(['53 of 90 test files'], undefined)).toBeNull();
    // A share that is no number in (0, 1] falls back to the default.
    expect(RC.wideLine(line, 0)).toBe(line[0]);
    expect(RC.wideLine(line, 2)).toBe(line[0]);
    expect(RC.wideLine(['53 of 90 test files'], 'x' as unknown as number)).toBeNull();
  });
});

describe('gateEvidence.mode off: nothing is deferred and a budget stop stays red (fixPlateau-cli "gateEvidence.mode off")', () => {
  it('budgetStopApplies: never in mode off or for a tampered run; otherwise yes', async () => {
    const RC = await load();
    expect(RC.budgetStopApplies({ mode: 'off' })).toBe(false);
    expect(RC.budgetStopApplies({ mode: 'own', tampered: 'the hook changed' })).toBe(false);
    expect(RC.budgetStopApplies({ mode: 'own' })).toBe(true);
    expect(RC.budgetStopApplies({ mode: null })).toBe(true);
  });

  it('wideDeferAllowed: never in mode off, with --rerun-gates or without a wideProbe command', async () => {
    const RC = await load();
    const wide = 'node probe.cjs --gate --list';
    expect(RC.wideDeferAllowed({ wide, mode: 'off' })).toBe(false);
    expect(RC.wideDeferAllowed({ wide, mode: 'own', rerun: true })).toBe(false);
    expect(RC.wideDeferAllowed({ wide: '', mode: 'own' })).toBe(false);
    expect(RC.wideDeferAllowed({ wide, mode: 'own' })).toBe(true);
  });
});

describe('recordDeferral and recordWaitGaveUp: what reaches the evidence store (fixPlateau-cli "a deferral the evidence store cannot take")', () => {
  const quiet = () => {};
  const record = { tip: 'a'.repeat(40), at: '2026-12-18T00:00:00.000Z', setup_hash: 'h1', commands: ['npm run lint'], deferred: 'batch gate', reason: 'test:changed: FULL: x' };

  it('a deferral the store refuses: the NOTE line, and no deferral time-log row', async () => {
    const RC = await load();
    const said: string[] = [];
    const rows: unknown[] = [];
    const ok = RC.recordDeferral({ id: 'A' }, record, { append: () => false, logRow: (r: unknown) => rows.push(r), say: (l: string) => said.push(l) });
    expect(ok).toBe(false);
    expect(rows).toEqual([]);
    expect(said).toContain("NOTE: the deferral of A's quick gate could not be recorded in the evidence store; merge will run the gate.");
  });

  it('a deferral the store takes: one deferred entry for the task and tip, and one deferral row', async () => {
    const RC = await load();
    const entries: Record<string, unknown>[] = [];
    const rows: Record<string, unknown>[] = [];
    const ok = RC.recordDeferral({ id: 'A' }, record, { append: (e: Record<string, unknown>) => (entries.push(e), true), logRow: (r: Record<string, unknown>) => rows.push(r), say: quiet });
    expect(ok).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'deferred', state: 'deferred', ok: null, ran: false, task: 'A', sha: record.tip, writer: 'orchestrator', gate_setup: 'h1' });
    expect(entries[0]).not.toHaveProperty('setup_hash');
    expect(entries[0]).not.toHaveProperty('track');
    expect(rows).toEqual([{ layer: 'deferral', source: 'receive', track: 'A', sha: record.tip, reason: 'deferred to batch gate' }]);
  });

  it('a written wait-gave-up entry: task, tip, state timeout, ok null, ran false, writer orchestrator', async () => {
    const RC = await load();
    const seen: { e: Record<string, unknown>; opts: { waitMs: number } }[] = [];
    const gateCheck = { record: { tip: record.tip, exit: 3 }, commands: ['npm run lint'] };
    const e = RC.recordWaitGaveUp('A', gateCheck, 'the run did not complete', { append: (entry: Record<string, unknown>, opts: { waitMs: number }) => (seen.push({ e: entry, opts }), true), say: quiet });
    expect(seen).toHaveLength(1);
    expect(e).toBe(seen[0].e);
    expect(e).toMatchObject({ task: 'A', sha: record.tip, kind: 'wait-gave-up', state: 'timeout', ok: null, ran: false, writer: 'orchestrator', commands: ['npm run lint'], reason: 'the run did not complete' });
    expect(e).not.toHaveProperty('setup_hash');
    expect(e).not.toHaveProperty('track');
    // A short wait for the lock: at most 5 s, so a wait that gave up on this same lock does not stall receive again.
    expect(seen[0].opts.waitMs).toBeLessThanOrEqual(5000);
  });

  it('a wait-gave-up the store refuses: the NOTE line; no tip or no commands: nothing is written', async () => {
    const RC = await load();
    const said: string[] = [];
    const gateCheck = { record: { tip: record.tip }, commands: ['npm run lint'] };
    expect(RC.recordWaitGaveUp('A', gateCheck, 'why', { append: () => false, say: (l: string) => said.push(l) })).toBeNull();
    expect(said).toContain("NOTE: A's gate wait that gave up could not be recorded in the evidence store; merge will run the gate.");
    const append = vi.fn(() => true);
    expect(RC.recordWaitGaveUp('A', { record: {}, commands: ['npm run lint'] }, 'why', { append })).toBeNull();
    expect(RC.recordWaitGaveUp('A', { record: { tip: record.tip }, commands: [] }, 'why', { append })).toBeNull();
    expect(append).not.toHaveBeenCalled();
  });
});

describe('reviewedBase: the fix round gate base (receivePlan-cli "in a fix round the probe and the gate both get the green review_sha as base")', () => {
  const tip = 'b'.repeat(40);
  const reviewed = 'c'.repeat(40);
  const yes = () => true;

  it('a green trusted run on review_sha that is an ancestor of the tip: review_sha is the base', async () => {
    const EV = await loadEvidence();
    expect(EV.reviewedBase({ review_sha: reviewed }, { tip, commands: ['npm run lint'] }, { green: yes, isAncestor: yes })).toBe(reviewed);
  });

  it('no green run on review_sha, or not an ancestor of the tip: no base', async () => {
    const EV = await loadEvidence();
    const asked: string[] = [];
    expect(EV.reviewedBase({ review_sha: reviewed }, { tip, commands: [] }, { green: (s: string) => (asked.push(s), false), isAncestor: yes })).toBeNull();
    expect(asked).toEqual([reviewed]);
    expect(EV.reviewedBase({ review_sha: reviewed }, { tip, commands: [] }, { green: yes, isAncestor: () => false })).toBeNull();
  });

  it('no review_sha, review_sha is the tip, or no tip: no base, and nothing is read', async () => {
    const EV = await loadEvidence();
    const green = vi.fn(() => true);
    const io = { green, isAncestor: yes };
    expect(EV.reviewedBase({}, { tip, commands: [] }, io)).toBeNull();
    expect(EV.reviewedBase({ review_sha: tip }, { tip, commands: [] }, io)).toBeNull();
    expect(EV.reviewedBase({ review_sha: reviewed }, { tip: null, commands: [] }, io)).toBeNull();
    expect(green).not.toHaveBeenCalled();
  });
});

// GATE-PATHS-WIRE-1 (review 18.12 H3): receive and merge pass the pick's { cmd, paths } rows and the track's changed files
// to the evidence match, so a row a --quick run skipped for its paths is reused only when the track touched none of them.
describe('trackChanged and the evidence query of a path-skipped row', () => {
  const tip = 'd'.repeat(40);
  const WEB = { cmd: 'npm --prefix apps/web test', paths: ['apps/web/'] };
  const rows = [{ cmd: 'npm run lint', paths: null }, WEB];
  const entry = { sha: tip, kind: 'quick', ok: true, clean: true, time: '1', gates: ['npm run lint'], path_skipped: [WEB.cmd] };
  const atTop = () => '';

  it('an object-form config: the skipped row is reused only when its paths did not change', async () => {
    const EV = await loadEvidence();
    const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence');
    const reused = (gitOut: string | null) => {
      const changed = EV.trackChanged(tip, { git: () => gitOut, prefix: atTop });
      return GE.latest([entry], { sha: tip, kinds: ['quick', 'full'], commands: rows, changed } as never)?.ok === true;
    };
    expect(reused('apps/api/x.ts\0README.md\0')).toBe(true);
    expect(reused('apps/api/x.ts\0apps/web/src/a.ts\0')).toBe(false);
    // A failed or empty diff is unknown (null, never []): the gate runs again.
    expect(reused(null)).toBe(false);
    expect(reused('')).toBe(false);
    // The plain command list (the old callers) never counts a skip.
    expect(GE.latest([entry], { sha: tip, commands: rows.map((r) => r.cmd), changed: ['README.md'] } as never)).toBeNull();
  });

  it('reads the diff against the base it is given, and null when the root is not at the top of its checkout', async () => {
    const EV = await loadEvidence();
    const asked: string[][] = [];
    const git = (args: string[]) => (asked.push(args), 'a.ts\0');
    expect(EV.trackChanged(tip, { git, prefix: atTop, base: 'e'.repeat(40) })).toEqual(['a.ts']);
    expect(asked[0]).toEqual(['diff', '--name-only', '-z', '--no-renames', `${'e'.repeat(40)}...${tip}`]);
    expect(EV.trackChanged(tip, { git, prefix: () => 'sub/' })).toBeNull();
    expect(EV.trackChanged(tip, { git, prefix: () => null })).toBeNull();
    expect(asked).toHaveLength(1);
    expect(EV.trackChanged(null as never, { git, prefix: atTop })).toBeNull();
  });

  it('a pick without paths rows asks no git: the plain commands and no changed list', async () => {
    const EV = await loadEvidence();
    const q = EV.trackEvidenceQuery({ commands: ['npm run lint'], rows: [{ cmd: 'npm run lint', paths: null }] }, tip);
    expect(q).toEqual({ commands: [{ cmd: 'npm run lint', paths: null }], changed: null });
  });

  // cicd-RV100 (reviewer-security#1:L2): the query the wired callers build (receiveGates, ownEntry's runQuery,
  // greenKnown all spread trackEvidenceQuery into GE.latest), driven end to end with a git stand-in.
  it('the callers\' query: a skipped row whose paths changed makes no green; untouched paths reuse it', async () => {
    const EV = await loadEvidence();
    const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence');
    const pick = { commands: rows.map((r) => r.cmd), rows };
    const found = (gitOut: string) => {
      const q = EV.trackEvidenceQuery(pick, tip, { io: { git: () => gitOut, prefix: atTop } });
      return GE.latest([entry], { sha: tip, kinds: ['quick'], ...q } as never);
    };
    expect(found('apps/web/src/a.ts\0')).toBeNull();
    expect(found('README.md\0')?.ok).toBe(true);
  });

  // cicd-RV100 (reviewer-security#1:L1): the diff runs in GIT_ROOT; a root in another checkout gives null.
  it('null when the project root and the git root are not one checkout', async () => {
    const EV = await loadEvidence();
    const git = () => 'a.ts\0';
    const gitRoot = path.join(path.sep, 'elsewhere', 'checkout');
    const other = (d: string) => (d === gitRoot ? path.join(path.sep, 'other') : path.join(path.sep, 'repo'));
    expect(EV.trackChanged(tip, { git, prefix: atTop, gitRoot, top: other })).toBeNull();
    expect(EV.trackChanged(tip, { git, prefix: atTop, gitRoot, top: () => null })).toBeNull();
    expect(EV.trackChanged(tip, { git, prefix: atTop, gitRoot, top: () => path.join(path.sep, 'repo') })).toEqual(['a.ts']);
  });
});

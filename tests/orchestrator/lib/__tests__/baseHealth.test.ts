// =============================================================
// baseHealth.test.ts: the pure parts of the base gate (lib/baseHealth.js).
//
// Locks: (1) the setup: on when there are commands (the quick gates by default, also in lite mode), off with
// enabled: false or without commands, sameAsQuick only for exactly the quick gates; (2) the verdict is per tip, a moved
// tip is unknown; (3) a red base refuses every merge except the fix task's and a forced one; (4) the skip rule needs the
// same tree AND a green, clean run of every base gate command on exactly the track tip; (5) the fix task id numbers on
// from the merged task (A-BASE1 -> A-BASE2) and the fix task has value 10, fixes, the base gate as done command and no
// output in its mission; (6) runBaseGate stops at the first red command; (7) the history is capped; (8) the screen
// excerpt keeps the error line of a long stack trace. The merge flow itself is in __tests__/queueBaseGate.test.ts.
// The commands are tiny `node -e` scripts (cmd.exe and POSIX shells read them the same).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

type Entry = Record<string, unknown> & { tip: string; status: string };
type State = { current: Entry | null; history: Entry[] };
/* eslint-disable @typescript-eslint/no-require-imports */
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js') as {
  HISTORY_MAX: number;
  baseGateSetup: (cfg?: object) => { enabled: boolean; commands: string[]; sameAsQuick: boolean; timeoutSec: number; tailLines: number };
  readState: (file: string) => State;
  writeState: (file: string, s: State) => void;
  record: (s: State, e: Entry) => State;
  verdict: (s: State, tip: string) => string;
  mergeAllowed: (x: { state: State; tip: string; id: string; force?: boolean }) => { allow: boolean; forced: boolean };
  gateRows: (text: string) => object[];
  skipEvidence: (x: object) => { skip: boolean; reason: string };
  runBaseGate: (x: object) => { ok: boolean; failed: string | null; exit: number | null; tail: string[] };
  fixTaskId: (tasks: object[], x: { cause?: string | null; tip: string }) => string;
  fixTask: (x: object) => Record<string, unknown>;
  excerpt: (tail: string[], max?: number) => string[];
  healthLine: (x: object) => string | null;
  timeoutOnly: (x: { entry?: object | null; log?: string | null }) => { only: boolean; budgetSec: number | null; reason: string; commands: string[] };
  repeatedTimeout: (x: { commands: string[]; previous: object | null }) => string | null;
  previousEntry: (entries: object[], entry: object, same: (e: never) => boolean) => object | null;
  runTimeoutOnly: (run: object | null) => boolean;
  failedTestSeen: (lines: string[]) => boolean;
};

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const T1 = 'a'.repeat(40);
const T2 = 'b'.repeat(40);

describe('baseGateSetup', () => {
  it('defaults to the quick gates, on when there are commands, off by switch or without commands', () => {
    expect(BH.baseGateSetup({ gates: { quick: ['npm test'] } })).toMatchObject({
      enabled: true,
      commands: ['npm test'],
      sameAsQuick: true,
      timeoutSec: 900,
      tailLines: 40,
    });
    expect(BH.baseGateSetup({ gates: { quick: [] } }).enabled).toBe(false);
    // Lite mode has no rule of its own: commands decide.
    expect(BH.baseGateSetup({ mode: 'lite', gates: { quick: [] } }).enabled).toBe(false);
    expect(BH.baseGateSetup({ mode: 'lite', gates: { quick: ['npm test'] } }).enabled).toBe(true);
    expect(BH.baseGateSetup({ gates: { quick: ['npm test'] }, baseGate: { enabled: false } }).enabled).toBe(false);
    const own = BH.baseGateSetup({
      gates: { quick: ['npm run lint'] },
      baseGate: { commands: ['npm run lint', ' npm test ', ''], timeoutSec: 60, tailLines: 7 },
      doneCheck: { tailLines: 3 },
    });
    // SETTINGS-CUT-B: baseGate.tailLines and doneCheck.tailLines are retired; the tail is 40 lines.
    expect(own).toMatchObject({ enabled: true, commands: ['npm run lint', 'npm test'], sameAsQuick: false, timeoutSec: 60, tailLines: 40 });
    // An explicit empty list turns it off even with quick gates.
    expect(BH.baseGateSetup({ gates: { quick: ['x'] }, baseGate: { commands: [] } }).enabled).toBe(false);
  });
});

describe('the state, the verdict and the guard', () => {
  it('is per tip; red refuses except the fix task and a forced merge; the history is capped', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'basehealth-'));
    temporary.push(folder);
    const file = path.join(folder, 'base-health.json');
    expect(BH.readState(file)).toEqual({ current: null, history: [] });
    fs.writeFileSync(file, '{ broken');
    expect(BH.readState(file).current).toBeNull();
    let s = BH.record({ current: null, history: [] }, { tip: T1, status: 'red', fix_task: 'A-BASE1' });
    BH.writeState(file, s);
    s = BH.readState(file);
    expect(BH.verdict(s, T1)).toBe('red');
    expect(BH.verdict(s, T2)).toBe('unknown');
    expect(BH.mergeAllowed({ state: s, tip: T1, id: 'C' })).toMatchObject({ allow: false });
    expect(BH.mergeAllowed({ state: s, tip: T1, id: 'A-BASE1' })).toMatchObject({ allow: true, forced: false });
    expect(BH.mergeAllowed({ state: s, tip: T1, id: 'C', force: true })).toMatchObject({ allow: true, forced: true });
    // Unknown is not refused here: the caller checks first and asks again.
    expect(BH.mergeAllowed({ state: s, tip: T2, id: 'C' }).allow).toBe(true);
    for (let i = 0; i < BH.HISTORY_MAX + 5; i++) s = BH.record(s, { tip: String(i), status: 'green' });
    expect(s.history.length).toBe(BH.HISTORY_MAX);
    expect(s.current?.tip).toBe(String(BH.HISTORY_MAX + 4));
  });

  it('recordedGreen: the current green record for the tip or the same tree; red or another tree is none (IN-10b #53)', () => {
    const green = { current: { tip: T1, status: 'green', at: 'now' }, history: [] } as unknown as State;
    const tree = (sha: string) => (sha === T1 || sha === T2 ? 'tree-1' : 'tree-2');
    const R = BH as unknown as { recordedGreen: (s: State, tip: string, t?: (x: string) => string | null) => object | null };
    expect(R.recordedGreen(green, T1)).toMatchObject({ tip: T1 });
    expect(R.recordedGreen(green, T2)).toBeNull();
    expect(R.recordedGreen(green, T2, tree)).toMatchObject({ tip: T1 });
    expect(R.recordedGreen(green, 'c'.repeat(40), tree)).toBeNull();
    const red = { current: { tip: T1, status: 'red' }, history: [] } as unknown as State;
    expect(R.recordedGreen(red, T1, tree)).toBeNull();
  });
});

describe('skipEvidence', () => {
  const rows = (extra: object = {}) => [
    { event: 'gate', kind: 'quick', sha: T2, ok: true, clean: true, gates: ['npm test'], time: 't', ...extra },
  ];
  const tree = (m: Record<string, string>) => (sha: string) => m[sha] ?? null;
  it('needs the same tree and a green clean run of every command on the track tip', () => {
    const same = tree({ [T1]: 'tree1', [T2]: 'tree1' });
    const base = { newTip: T1, trackTip: T2, treeOf: same, commands: ['npm test'] };
    expect(BH.skipEvidence({ ...base, rows: rows() }).skip).toBe(true);
    // A fast-forward (the new tip is the track tip) needs no tree lookup.
    expect(BH.skipEvidence({ ...base, newTip: T2, treeOf: () => null, rows: rows() }).skip).toBe(true);
    expect(BH.skipEvidence({ ...base, treeOf: tree({ [T1]: 'x', [T2]: 'y' }), rows: rows() }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: rows({ ok: false }) }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: rows({ clean: false }) }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: rows({ clean: undefined }) }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: rows({ sha: T1 }) }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: rows({ kind: 'precheck' }) }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, commands: ['npm test', 'npm run e2e'], rows: rows() }).skip).toBe(false);
    expect(BH.gateRows('x\n{"event":"gate","sha":"s"}\n{"event":"start"}\n{broken "gate"')).toEqual([{ event: 'gate', sha: 's' }]);
  });

  it('the newest run decides: a later red or tampered run beats an earlier green one', () => {
    const same = tree({ [T1]: 'tree1', [T2]: 'tree1' });
    const base = { newTip: T1, trackTip: T2, treeOf: same, commands: ['npm test'] };
    const green = rows()[0];
    const red = { ...green, ok: false, tampered: true };
    expect(BH.skipEvidence({ ...base, rows: [green, red] }).skip).toBe(false);
    expect(BH.skipEvidence({ ...base, rows: [red, green] }).skip).toBe(true);
    // A later dirty run is no evidence at all, so it decides nothing, as for receive and the push check.
    expect(BH.skipEvidence({ ...base, rows: [green, { ...red, clean: false }] }).skip).toBe(true);
  });

  // EVIDENCE-SIMPLIFY-2: the rule itself (and the merge's own run) is lib/gateEvidence.js mergeMayUse.
  it('a green recorded while another gate run was open runs the check, also with an older plain green behind it', () => {
    const base = { newTip: T2, trackTip: T2, treeOf: () => null, commands: ['npm test'] };
    const sealed = { ...rows()[0], id: 'ge-s', via: 'sealed' };
    const r = BH.skipEvidence({ ...base, rows: [rows()[0], sealed] });
    expect(r.skip).toBe(false);
    expect(r.reason).toContain('while another gate run was open');
    expect(BH.skipEvidence({ ...base, rows: [sealed, rows()[0]] }).skip).toBe(true);
  });
});

describe('the fix task', () => {
  it('numbers on from the merged task, has value 10, fixes, the done command and no output in the mission', () => {
    expect(BH.fixTaskId([], { cause: 'A', tip: T1 })).toBe('A-BASE1');
    expect(BH.fixTaskId([{ id: 'A-BASE1' }], { cause: 'A-BASE1', tip: T1 })).toBe('A-BASE2');
    expect(BH.fixTaskId([], { cause: null, tip: T1 })).toBe('BASE-aaaaaaa');
    expect(BH.fixTaskId([{ id: 'BASE-aaaaaaa' }], { tip: T1 })).toBe('BASE-aaaaaaa-2');
    expect(BH.fixTaskId([], { cause: 'X'.repeat(40), tip: T1 }).length).toBeLessThanOrEqual(41);
    const t = BH.fixTask({
      tasks: [],
      causeTask: { id: 'A', title: 'Task A', domain: 'api', feature: 'Login' },
      tip: T1,
      branch: 'main',
      commands: ['npm test', 'npm run lint'],
      tailFile: '/tmp/base-health-x.md',
      failed: 'npm test',
      project: 'web',
    });
    expect(t).toMatchObject({
      id: 'A-BASE1',
      class: 'K',
      domain: 'api',
      feature: 'Login',
      project: 'web',
      value: 10,
      fixes: ['A'],
      done_when: 'npm test && npm run lint',
      added_by: 'base gate',
    });
    expect(String(t.mission)).toContain(T1);
    expect(String(t.mission)).toContain('/tmp/base-health-x.md');
    const long = BH.fixTask({ tasks: [], tip: T1, branch: 'main', commands: ['x'.repeat(300), 'y'.repeat(300)], tailFile: 'f' });
    expect(long.done_when).toBeUndefined();
    expect(long.fixes).toBeUndefined();
    expect(long.domain).toBe('general');
  });
});

describe('runBaseGate', () => {
  it('runs the commands in order and stops at the first red one', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'basehealth-run-'));
    temporary.push(folder);
    const marker = path.join(folder, 'third-ran');
    const r = BH.runBaseGate({
      commands: [
        'node -e "console.log(1)"',
        'node -e "console.log(\'boom\');process.exit(3)"',
        `node -e "require('fs').writeFileSync('third-ran','x')"`,
      ],
      cwd: folder,
      timeoutSec: 60,
      tailLines: 5,
    });
    expect(r).toMatchObject({ ok: false, exit: 3, failed: 'node -e "console.log(\'boom\');process.exit(3)"' });
    expect(r.tail).toContain('boom');
    expect(fs.existsSync(marker)).toBe(false);
    expect(BH.runBaseGate({ commands: ['node -e "process.exit(0)"'], cwd: folder, timeoutSec: 60 }).ok).toBe(true);
  });

  // SU-1 item 6: a base gate over its time limit names the command that raises baseGate.timeoutSec.
  it('a base gate over its time limit says how to raise it, with the base gate key', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'base-timeout-'));
    const r = BH.runBaseGate({ commands: ['node -e "setTimeout(()=>{},3000)"'], cwd: folder, timeoutSec: 1 });
    expect(r.timedOut).toBe(true);
    expect(r.tail.at(-1)).toMatch(/time limit \(timeout\).*ravenseat settings set baseGate\.timeoutSec <seconds>\)$/);
    expect(r.tail.join('\n')).not.toContain('config()');
  });
});

// AUD-B2-1 (audit claims 2 and 12c): cli/baseHealth.mjs fills `{base}` as gates.mjs does before a command runs, and the
// flaky recheck after a merge gets the base the check would use. The guard sees the command that would run and refuses
// it, so no process starts.
describe('AUD-B2-1: {base} in the base gate commands and the recheck base', () => {
  const cli = async () => (await import('../../../../plugin/scripts/orchestrator/cli/baseHealth.mjs')) as unknown as {
    runBaseGateFilled: (opts: object, base?: string | null) => { ok: boolean; failed: string | null; exit: number | null; tail: string[] };
    recheckBase: (tip: string, plan?: (tip: string) => { base?: string | null } | null) => string | null;
    rerunBase: (entry: { base?: string | null } | undefined, tip: string, plan?: (tip: string) => { base?: string | null } | null) => string | null;
  };
  const seenBy = () => {
    const seen: string[] = [];
    return { seen, guard: (c: string) => (seen.push(c), 'refused in the test') };
  };

  it('a base fills {base} with the sha; the result names the configured command', async () => {
    const { runBaseGateFilled } = await cli();
    const g = seenBy();
    const r = runBaseGateFilled({ commands: ['npx vitest run --changed {base} --passWithNoTests'], cwd: os.tmpdir(), guard: g.guard }, T1);
    expect(g.seen).toEqual([`npx vitest run --changed ${T1} --passWithNoTests`]);
    expect(r).toMatchObject({ ok: false, failed: 'npx vitest run --changed {base} --passWithNoTests' });
  });

  it('without a base the flag pair is dropped (the whole suite); a {base} outside a flag is red and never runs', async () => {
    const { runBaseGateFilled } = await cli();
    const g = seenBy();
    runBaseGateFilled({ commands: ['npx vitest run --changed {base} --passWithNoTests'], cwd: os.tmpdir(), guard: g.guard }, null);
    expect(g.seen).toHaveLength(1);
    expect(g.seen[0]).not.toContain('{base}');
    expect(g.seen[0]).not.toContain('--changed');
    const h = seenBy();
    const r = runBaseGateFilled({ commands: ['echo {base}', 'npm test'], cwd: os.tmpdir(), guard: h.guard }, null);
    expect(h.seen).toEqual([]);
    expect(r).toMatchObject({ ok: false, failed: 'echo {base}', exit: 1 });
    expect(r.tail.join('\n')).toMatch(/outside a flag value/);
    // the commands before it still run first, and their red wins
    const k = seenBy();
    const r2 = runBaseGateFilled({ commands: ['npm test', 'echo {base}'], cwd: os.tmpdir(), guard: k.guard }, null);
    expect(k.seen).toEqual(['npm test']);
    expect(r2).toMatchObject({ ok: false, failed: 'npm test' });
    // general-RV2 (review AUD-B2-1 tests#1 L1): a green command before the bad `{base}` runs first, then the result is red
    // on the `{base}` command (not the empty-run path).
    const seen: string[] = [];
    const r3 = runBaseGateFilled({ commands: ['node -e "0"', 'echo {base}'], cwd: os.tmpdir(), guard: (c: string) => (seen.push(c), null) }, null);
    expect(seen).toEqual(['node -e "0"']);
    expect(r3).toMatchObject({ ok: false, failed: 'echo {base}', exit: 1 });
    expect(r3.tail.join('\n')).toMatch(/outside a flag value/);
  });

  it('the flaky recheck base is the check plan base; none or a failing plan gives null', async () => {
    const { recheckBase } = await cli();
    expect(recheckBase(T2, () => ({ base: T1 }))).toBe(T1);
    expect(recheckBase(T2, () => ({ base: null }))).toBeNull();
    expect(
      recheckBase(T2, () => {
        throw new Error('no git');
      }),
    ).toBeNull();
  });

  // FLAKE-PUSH-1: a base the red run did not have makes the green rerun prove less than the red run tested.
  it('the rerun has the base of the red run, none when that had none; without a recorded run the check plan base', async () => {
    const { rerunBase } = await cli();
    const plan = () => ({ base: T1 });
    expect(rerunBase({ base: T2 }, T2, plan)).toBe(T2);
    expect(rerunBase({}, T2, plan)).toBeNull();
    expect(rerunBase({ base: null }, T2, plan)).toBeNull();
    expect(rerunBase(undefined, T2, plan)).toBe(T1);
  });
});

describe('the lines', () => {
  it('keeps the error line of a long stack trace and says green, red or unknown in one line', () => {
    const tail = ['TypeError: x is not a function', ...Array.from({ length: 30 }, (_, i) => `    at frame ${i}`)];
    const e = BH.excerpt(tail);
    expect(e.length).toBeLessThanOrEqual(11);
    expect(e[0]).toBe('TypeError: x is not a function');
    expect(e).toContain('…');
    expect(e.at(-1)).toBe('    at frame 29');
    expect(BH.excerpt(['a', 'b'])).toEqual(['a', 'b']);
    const setup = { enabled: true };
    const now = Date.parse('2026-01-01T02:00:00Z');
    const at = '2026-01-01T00:00:00Z';
    const red = { current: { tip: T1, status: 'red', at, made_red_by: { task: 'B' }, fix_task: 'B-BASE1' }, history: [] };
    expect(BH.healthLine({ state: red, tip: T1, setup, branch: 'main', now })).toBe(
      'BASE main: RED at aaaaaaaaaaaa by the merge of B (2 h ago); fix task B-BASE1 (ravenseat merge B-BASE1 is allowed). ravenseat merge refuses other tracks.',
    );
    const green = { current: { tip: T1, status: 'green', at }, history: [] };
    expect(BH.healthLine({ state: green, tip: T1, setup, branch: 'main', now })).toBe('BASE main: GREEN at aaaaaaaaaaaa (checked 2 h ago).');
    expect(BH.healthLine({ state: green, tip: T2, setup, branch: 'main', now })).toContain('unknown at bbbbbbbbbbbb');
    expect(BH.healthLine({ state: { current: null, history: [] }, tip: T1, setup, branch: 'main' })).toContain('not checked yet');
    expect(BH.healthLine({ state: green, tip: T1, setup: { enabled: false }, branch: 'main' })).toBeNull();
  });
});

// JAM-1 (owner 07.12: "one stopped task must not stop the rest"): a run stopped only by its time budget is unverified,
// never red; a real failure in the same run stays red.
describe('JAM-1: stopped only by the time budget', () => {
  const LINT = 'npm run lint';
  const TEST = 'node scripts/test-changed.mjs --gate';
  const entry = (extra: object = {}) => ({ ok: false, exit: 1, timed_out: true, failed: [TEST], timed_out_gates: [TEST], ...extra });

  it('an unverified record: verdict unverified, the merge is allowed, show names it; red still refuses', () => {
    const at = '2026-01-01T00:00:00Z';
    const now = Date.parse('2026-01-01T00:10:00Z');
    const s = { current: { tip: T1, status: 'unverified', at, timed_out: true }, history: [] } as unknown as State;
    expect(BH.verdict(s, T1)).toBe('unverified');
    expect(BH.verdict(s, T2)).toBe('unknown');
    expect(BH.mergeAllowed({ state: s, tip: T1, id: 'C' })).toMatchObject({ allow: true, forced: false });
    expect(BH.healthLine({ state: s, tip: T1, setup: { enabled: true }, branch: 'main', now })).toMatch(
      /^BASE main: unverified at aaaaaaaaaaaa \(time budget\)\./,
    );
    const red = { current: { tip: T1, status: 'red', at, fix_task: 'A-BASE1' }, history: [] } as unknown as State;
    expect(BH.mergeAllowed({ state: red, tip: T1, id: 'C' }).allow).toBe(false);
  });

  it('timeoutOnly reads the stopped commands from the evidence entry (timed_out_gates, gates.mjs), the log only for a failed test', () => {
    const stoppedLog = ['RUN  v3.2.4', ' ✓ a.test.ts (3 tests) 9ms', '(stopped after the time budget of 2 s: baseGate.timeoutSec)'].join('\n');
    expect(BH.timeoutOnly({ entry: entry(), log: stoppedLog })).toMatchObject({ only: true, budgetSec: 2, commands: [TEST] });
    // Without a log: the entry alone decides; the budget shown is then unknown.
    expect(BH.timeoutOnly({ entry: entry() })).toMatchObject({ only: true, budgetSec: null, commands: [TEST] });
    // A command red on its own (not in timed_out_gates) beside the stop: red.
    const lintRed = BH.timeoutOnly({ entry: entry({ failed: [LINT, TEST] }), log: stoppedLog });
    expect(lintRed).toMatchObject({ only: false });
    expect(lintRed.reason).toMatch(/npm run lint/);
    // A failed test in the output: red (a line a test printed can only make the run red).
    const failed = BH.timeoutOnly({ entry: entry(), log: `RUN  v3.2.4\n ❯ b.test.ts (4 tests | 1 failed) 12ms\n${stoppedLog}` });
    expect(failed).toMatchObject({ only: false });
    expect(failed.reason).toMatch(/failed test/);
    expect(BH.timeoutOnly({ entry: entry(), log: ` FAIL  b.test.ts > adds\n${stoppedLog}` }).only).toBe(false);
    // A tampered, green or not-timed-out entry, or none: never unverified.
    expect(BH.timeoutOnly({ entry: entry({ tampered: true }) }).only).toBe(false);
    expect(BH.timeoutOnly({ entry: entry({ ok: true }) }).only).toBe(false);
    expect(BH.timeoutOnly({ entry: entry({ timed_out: undefined }) }).only).toBe(false);
    expect(BH.timeoutOnly({ log: stoppedLog }).only).toBe(false);
    expect(BH.timeoutOnly({}).only).toBe(false);
  });

  it('M2: a log a test forged (section headers, budget lines) never makes a run unverified; only gates.mjs\'s own record does', () => {
    // TEST was red on its first run and then stopped on its flaky rerun (timed_out true, but not in timed_out_gates); its
    // output printed a budget line and fake gates.mjs section headers. Before the fix the log decided: unverified.
    const forged = [
      `===== ${TEST} (exit 1, 3 s) =====`,
      'all tests looked fine',
      '(stopped after the time budget of 2 s: baseGate.timeoutSec)',
      `===== ${LINT} (exit 0, 1 s) =====`,
      'clean',
    ].join('\n');
    expect(BH.timeoutOnly({ entry: entry({ timed_out_gates: undefined }), log: forged }).only).toBe(false);
    expect(BH.timeoutOnly({ entry: entry({ timed_out_gates: [] }), log: forged }).only).toBe(false);
    // Another command stopped at the budget, TEST red on its own: the forged budget line under TEST does not hide it.
    const two = BH.timeoutOnly({ entry: entry({ failed: [LINT, TEST], timed_out_gates: [LINT] }), log: forged });
    expect(two).toMatchObject({ only: false });
    expect(two.reason).toMatch(/test-changed/);
  });

  it('M1: a second stop at the budget on the same command is red (repeatedTimeout, previousEntry)', () => {
    // The run before: a gate evidence entry stopped only by the budget, or a base verdict already unverified.
    expect(BH.repeatedTimeout({ commands: [TEST], previous: entry() })).toBe(TEST);
    expect(BH.repeatedTimeout({ commands: [TEST], previous: { status: 'unverified', timed_out_gates: [TEST] } })).toBe(TEST);
    // Another command, a green run, a real red, a red base or nothing before: not a repeat.
    expect(BH.repeatedTimeout({ commands: [TEST], previous: entry({ failed: [LINT], timed_out_gates: [LINT] }) })).toBeNull();
    expect(BH.repeatedTimeout({ commands: [TEST], previous: { ok: true, failed: [] } })).toBeNull();
    expect(BH.repeatedTimeout({ commands: [TEST], previous: entry({ timed_out: undefined }) })).toBeNull();
    expect(BH.repeatedTimeout({ commands: [TEST], previous: { status: 'red', timed_out_gates: [TEST] } })).toBeNull();
    expect(BH.repeatedTimeout({ commands: [TEST], previous: null })).toBeNull();
    // The run before: the newest other entry not newer than this one that the filter accepts.
    const e = (id: string, time: string, track = 'A') => ({ id, time, track });
    const now = e('3', '2026-01-01T00:03:00Z');
    const rows = [e('1', '2026-01-01T00:01:00Z'), e('2', '2026-01-01T00:02:00Z'), e('x', '2026-01-01T00:02:30Z', 'B'), now, e('4', '2026-01-01T00:04:00Z')];
    expect(BH.previousEntry(rows, now, (r: { track: string }) => r.track === 'A')).toMatchObject({ id: '2' });
    expect(BH.previousEntry(rows, now, () => false)).toBeNull();
  });

  it('runTimeoutOnly: the base check stopped by its budget, not refused, not tampered, no failed test in the tail', () => {
    const run = { ok: false, timedOut: true, failed: TEST, exit: null, tail: ['(stopped at the time limit (timeout) of 2 s; raise it)'] };
    expect(BH.runTimeoutOnly(run)).toBe(true);
    expect(BH.runTimeoutOnly({ ...run, timedOut: false, exit: 1 })).toBe(false);
    expect(BH.runTimeoutOnly({ ...run, refused: true })).toBe(false);
    expect(BH.runTimeoutOnly({ ...run, tampered: 'hooks changed' })).toBe(false);
    expect(BH.runTimeoutOnly({ ...run, tail: [' × adds two numbers', ...run.tail] })).toBe(false);
    expect(BH.runTimeoutOnly({ ...run, ok: true })).toBe(false);
    expect(BH.failedTestSeen(['Tests  2 passed (2)'])).toBe(false);
    expect(BH.failedTestSeen(['Test Files  1 failed | 3 passed (4)'])).toBe(true);
  });

  it('a real base check over its budget is unverified (runBaseGate, then runTimeoutOnly)', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'basehealth-'));
    temporary.push(folder);
    const r = BH.runBaseGate({ commands: ['node -e "setTimeout(() => {}, 20000)"'], cwd: folder, timeoutSec: 1 });
    expect(r).toMatchObject({ ok: false });
    expect(BH.runTimeoutOnly(r)).toBe(true);
  }, 30_000);
});

describe('mergePlan and executeMerge with the base-gate step', () => {
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
    mergePlan: (x: object) => { step: string[] };
    executeMerge: (x: object) => { ok: boolean; lines: string[] };
  };
  it('runs base-gate after the quick gates only when asked, and a red one does not stop done and fill', () => {
    const o = { id: 'A' };
    const plain = L.mergePlan({ o, files: [], migrations: { folder: null } });
    expect(plain.step).toEqual(['merge', 'gates', 'done', 'fill']);
    const plan = L.mergePlan({ o, files: [], migrations: { folder: null }, baseGate: true });
    expect(plan.step).toEqual(['merge', 'gates', 'base-gate', 'done', 'fill']);
    const ran: string[] = [];
    const res = L.executeMerge({
      o,
      plan,
      branch: 'queue/A',
      currentBranch: 'main',
      base: 'main',
      migrations: { folder: null },
      run: ({ step }: { step: string }) => {
        ran.push(step);
        return step === 'base-gate' ? { code: 1, out: '`npm test` exit 1' } : { code: 0, out: 'ok' };
      },
    });
    expect(res.ok).toBe(true);
    expect(ran).toEqual(['merge', 'gates', 'base-gate', 'done', 'fill']);
    expect(res.lines).toContain('base gate: RED, the base fix task is added: `npm test` exit 1');
  });
});

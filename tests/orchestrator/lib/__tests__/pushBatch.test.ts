// =============================================================
// pushBatch.test.ts: the batch push threshold (lib/pushBatch.js, config().push).
//
// Locks: merged tasks are counted from the queue merge commits on <remote>/<baseBranch>..<baseBranch> (distinct ids,
// not commits), each verdict (NOTHING, NOT YET, READY, LARGE, BLOCKED), the push guard's "ask" below
// the threshold and on a red base (never deny, minTasks 0 turns the count question off, tracks are not asked), the hook
// end to end, push-check's batch lines and JSON, and the workflow scan `ravenseat doctor` uses.
//
// The git parts run against TEMPORARY repos with a bare remote in os.tmpdir() (never the main repo, never git config:
// the identity is given with -c per command).
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';
import { assess } from '../../../../plugin/scripts/orchestrator/lib/pushGuard';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const G = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
/**
 * spawnSync's result, without blocking the worker (TEST-HEAVY-1): each test builds its own temporary repos, so the
 * describes run concurrently and their hook, push-check and gates children run side by side. `input` goes to stdin.
 */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input?: string; encoding?: string }) {
  const { input, encoding: _encoding, ...rest } = options;
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(cmd, args, { ...rest, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => resolve({ status: null, stdout, stderr: stderr + String(e) }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (input != null) child.stdin?.end(input);
  });
}
// The tests wait on child processes, not on this worker's CPU: more of them at once than vitest's default 5. Read when
// the run starts, after this file is collected; reset by vitest after the file. LOAD-3 (owner 11.12): 6, not 32 (see
// queueBaseGate.test.ts: 32 at once in the heavy files reached about 575 node processes and 1 GB free). TESTRAM-1
// (owner 17.12): 3, not 6: each test is a chain of node processes, and 6 at once took too much memory.
vi.setConfig({ maxConcurrency: 3 });

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* Windows can hold a file for a moment; os.tmpdir is cleaned up anyway */
    }
  }
});

const HOUR = 3_600_000;
const SETUP = PB.pushSetup({});

/** A repo with a bare remote: main pushed once (the "last push"), then work on top with fixed committer times. */
function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-push-batch-'));
  temporary.push(root);
  const bare = path.join(root, 'remote.git');
  const dir = path.join(root, 'work');
  fs.mkdirSync(dir);
  const g = (args: string[], env: Record<string, string> = {}, cwd = dir) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  let n = 0;
  // Times from a fixed start, one minute apart (the age tests pass `now` relative to them).
  const START = Date.parse('2026-09-01T10:00:00Z');
  const time = () => {
    n += 1;
    const d = new Date(START + n * 60_000).toISOString();
    return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d };
  };
  const commit = (file: string, message: string) => {
    fs.writeFileSync(path.join(dir, file), `${file} ${n}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', message], time());
    return g(['rev-parse', 'HEAD']);
  };
  /** A queue merge the way merge-track.mjs makes it: queue/<id> with `commits` commits, `merge --no-ff --no-edit`. */
  const queueMerge = (id: string, commits = 2) => {
    g(['checkout', '-q', '-B', `queue/${id}`]);
    for (let i = 0; i < commits; i++) commit(`${id}-${i}.txt`, `feat: ${id} part ${i}`);
    g(['checkout', '-q', 'main']);
    g(['merge', '-q', '--no-ff', '--no-edit', `queue/${id}`], time());
    return g(['rev-parse', 'HEAD']);
  };
  // Note: initial README.md commit uses a fixed timestamp matching START + 1 min via copyRepoWithOrigin?
  // Because makeRepo's age tests pass `now` relative to START + n*60s on subsequent commits, README.md only needs to exist on origin/main.
  copyRepoWithOrigin(dir, bare, { branch: 'main', files: { 'README.md': 'README.md 1\n' }, message: 'start' });
  n = 1;
  const read = () => PB.readBatch(G.makeGit(dir), { from: 'origin/main', to: 'main', prefix: 'queue/' });
  return { root, dir, g, commit, queueMerge, read, START };
}

// ---- Pure ---------------------------------------------------------------------------------------------------------
// rf1: a red full run with known failing files names them and the narrow next step, never a bare "run gates --full".
describe('fullGateText with failing test files (rf1)', { concurrent: true, timeout: 240_000 }, () => {
  it('names every file up to ten and the narrow next step; without files the old hint', async () => {
    const tip = 'c'.repeat(40);
    const t = PB.fullGateText('red', tip, null, ['lib/a.test.ts', 'lib/b.test.ts']);
    expect(t).toBe(
      'the full gate is red at ccccccc in 2 test file(s): lib/a.test.ts, lib/b.test.ts (fix them; a fix in tests or docs only is proven by ravenseat gates --delta on the new tip, any other change by ravenseat gates --full)',
    );
    const many = Array.from({ length: 12 }, (_, i) => `f${i}.test.ts`);
    expect(PB.fullGateText('red', tip, null, many)).toContain('f9.test.ts (+2 more)');
    expect(PB.fullGateText('red', tip)).toBe('the full gate is red at ccccccc (ravenseat gates --full in the main checkout, then fix it)');
    expect(PB.batchVerdict({ batch: { taskCount: 1, firstParent: 1, tip } as never, setup: SETUP, fullGate: 'red', failing: ['lib/a.test.ts'] }).reason).toContain(
      'in 1 test file(s): lib/a.test.ts',
    );
  });
});

describe('the setup', { concurrent: true, timeout: 240_000 }, () => {
  it('defaults: mode owner, minTasks 10, warnTasks 50, no age rule', async () => {
    expect(PB.pushSetup({})).toEqual({ mode: 'owner', minTasks: 10, warnTasks: 50 });
    // SETTINGS-CUT-B: warnTasks is fixed at 50 and maxAgeHours is gone; leftover values change nothing.
    expect(PB.pushSetup({ push: { mode: 'threshold', minTasks: 0, warnTasks: 5, maxAgeHours: 24 } })).toEqual({
      mode: 'threshold',
      minTasks: 0,
      warnTasks: 50,
    });
  });
  it('invalid values fall back to the defaults, and setupProblems names them', async () => {
    const bad = { mode: 'auto', minTasks: -1, warnTasks: 2.5, maxAgeHours: 0 };
    expect(PB.pushSetup({ push: bad })).toEqual(PB.DEFAULTS);
    expect(PB.setupProblems(bad)).toHaveLength(2);
    expect(PB.setupProblems({ mode: 'owner', minTasks: 0, maxAgeHours: null })).toEqual([]);
    expect(PB.setupProblems(undefined)).toEqual([]);
    expect(PB.setupProblems([1])).toEqual(['push must be an object']);
  });
  it('reads the merge id like logic/commits.js', async () => {
    for (const s of ["Merge branch 'queue/A-1' into main", "Merge branch 'hotfix/x' into main", 'feat: x', "Merge branch 'queue/B.2'"])
      expect(PB.queueIdFromMerge(s, 'queue/')).toBe(C.queueIdFromMerge(s, 'queue/'));
  });
  it('reads the Queue-Task trailer like logic/commits.js (GITFLOW-1)', async () => {
    const cases = [
      { subject: "Merge branch 'queue/A-1' into main", parents: ['p', 'q'] },
      { subject: "Merge branch 'queue/A-1' into main", parents: ['p'] },
      { subject: 'feat: x', parents: ['p'], trailer: 'B-2' },
      { subject: 'feat: x', parents: ['p'], trailer: 'B-2,C-3' },
      { subject: 'feat: x', parents: ['p'], trailer: '' },
      { subject: 'feat: x', parents: ['p'], trailer: "bad'id" },
      { subject: "Merge branch 'queue/A-1'", parents: ['p', 'q'], trailer: 'D-4' },
      { subject: 'feat: x', parents: ['p'], body: 'feat: x\n\nwhy\n\nSigned-off-by: a <a@b>\nQueue-Task: E-5' },
      { subject: 'Queue-Task: F-6', parents: ['p'], body: 'Queue-Task: F-6' },
      { subject: 'feat: x', parents: ['p'], body: 'feat: x\n\nQueue-Task: G-7\n\nmore text' },
      { subject: 'feat: x', parents: ['p'], body: 'feat: x\r\n\r\nqueue-task:  H-8  ' },
    ];
    const want = ['A-1', null, 'B-2', 'B-2', null, null, 'D-4', 'E-5', null, null, 'H-8'];
    cases.forEach((c, i) => {
      expect(PB.taskIdFromCommit(c, 'queue/')).toBe(want[i]);
      expect(C.taskIdFromCommit(c, 'queue/')).toBe(want[i]);
    });
  });
  it('counts a one-parent commit with the trailer as a task, and the old subject rule still counts (GITFLOW-1)', async () => {
    const rows = [
      { sha: 's', parents: ['p'], subject: 'feat: squash', trailer: 'S-1', time: 1 },
      { sha: 'h', parents: ['p'], subject: 'fix: by hand', trailer: '', time: 1 },
      { sha: 'm', parents: ['p', 'q'], subject: "Merge branch 'queue/M-1' into main", time: 1 },
    ];
    expect(PB.summarize(rows, { prefix: 'queue/' }).tasks).toEqual(['M-1', 'S-1']);
  });
});

/** A batch from n task merges (plus extra plain commits) without git. */
function fake(n: number, { extra = 0, oldestAt = '2026-09-01T10:00:00.000Z' } = {}) {
  const rows = [
    ...Array.from({ length: extra }, (_, i) => ({ sha: `c${i}`, parents: ['p'], subject: 'chore', time: Date.parse(oldestAt) })),
    ...Array.from({ length: n }, (_, i) => ({
      sha: `m${i}`,
      parents: ['p', 'q'],
      subject: `Merge branch 'queue/T-${i}' into main`,
      time: Date.parse(oldestAt),
    })),
  ];
  return PB.summarize(rows, { prefix: 'queue/' });
}

// FEEDBACK #68: the one next step after a verdict, or null.
describe('nextStep (#68)', { concurrent: true, timeout: 240_000 }, () => {
  const tip = 'c'.repeat(40);
  const batch = { taskCount: 1, firstParent: 1, tip } as never;
  const v = (x: object) => PB.batchVerdict({ batch, setup: SETUP, ...x });
  it('BLOCKED only by a missing full gate: the command that runs it, then push-check again', async () => {
    expect(PB.nextStep({ verdict: v({ fullGate: 'missing' }), batch, setup: SETUP, fullGate: 'missing' })).toBe(
      'Next: ravenseat gates --full in the main checkout (runs the full gate on the tip, pushes nothing), then ravenseat push-check again.',
    );
    expect(PB.nextStep({ verdict: v({ fullGate: 'missing', deltaBase: 'd'.repeat(40) }), batch, setup: SETUP, fullGate: 'missing', deltaBase: 'd'.repeat(40) })).toContain(
      'Next: ravenseat gates --delta in the main checkout',
    );
  });
  it('CIPROOF-PREPUSH-1: still one Next line when several things block (the proof step first, then the count); none when nothing blocks', async () => {
    expect(PB.nextStep({ verdict: v({ fullGate: 'missing', health: 'red' }), batch, setup: SETUP, fullGate: 'missing', health: 'red' })).toBe(
      'Next: ravenseat gates --full in the main checkout (runs the full gate on the tip, pushes nothing); also clear the 1 other block(s) the verdict names, then ravenseat push-check again.',
    );
    expect(PB.nextStep({ verdict: v({ fullGate: 'missing', blocked: ['x', 'y'] }), batch, setup: SETUP, fullGate: 'missing', blocked: ['x', 'y'] })).toContain('also clear the 2 other block(s)');
    expect(PB.nextStep({ verdict: v({ fullGate: 'red' }), batch, setup: SETUP, fullGate: 'red' })).toBe(
      'Next: clear the 1 block(s) the verdict names (it says how for each), then ravenseat push-check again.',
    );
    const one = { ...SETUP, minTasks: 1 };
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: one }), batch, setup: one })).toBeNull();
  });
  it('CIPROOF-PREPUSH-1: cheapest proof first: delta run, else the batch/ push for the CI proof (ciProof on), else the full run', async () => {
    const now = Date.parse('2026-12-16T20:00:00Z');
    const ci = (x: Record<string, unknown>) =>
      PB.nextStep({ verdict: v({ ...x, ciProof: true }), batch, setup: SETUP, ciProof: true, now, remote: 'up', base: 'trunk', pushWord: true, ...x } as never);
    expect(ci({ fullGate: 'missing', deltaBase: 'd'.repeat(40) })).toContain('Next: ravenseat gates --delta in the main checkout');
    const push = ci({ fullGate: 'missing' });
    expect(push).toBe(
      "Next: push the tip to a new batch/2026-12-16-<n> branch for the CI proof (git push up trunk:refs/heads/batch/2026-12-16-<n>; trunk itself is not pushed; it needs the owner's push word; the remote could not be read, so pick a free <n> first), wait for CI there, then ravenseat push-check again.",
    );
    // PUSH-PROOF-CMD-1: with the tip and the free name push-check read, one ready command and the CI watch on that tip.
    expect(ci({ fullGate: 'missing', tip, batchName: 'batch/2026-12-16-4' })).toBe(
      `Next: push the tip to a new batch/2026-12-16-4 branch for the CI proof (git push up ${tip}:refs/heads/batch/2026-12-16-4; trunk itself is not pushed; it needs the owner's push word), then watch CI there: ravenseat push-check --watch-ci ${tip} (run_in_background), then ravenseat push-check again.`,
    );
    // A red local full with the CI proof on: a green CI run on exactly the tip is the proof, so the same one step.
    expect(ci({ fullGate: 'red' })).toContain('Next: push the tip to a new batch/2026-12-16-<n> branch');
    // Already proven (full, delta or CI, all fullGate green): no proof step.
    expect(String(ci({ fullGate: 'green' }))).not.toMatch(/batch\/\d|gates --(full|delta)|prepush/);
    // The verdict's text names the CI proof too, never a local full run beside it.
    const r = PB.batchVerdict({ batch, setup: SETUP, fullGate: 'missing', ciProof: true }).reason;
    expect(r).toContain("the CI proof is a batch/ branch run, only on the owner's push word; no local full run needed");
    expect(r).not.toContain('gates --full');
    // The push guard's question says the same one step as push-check (ciProof threaded into guardQuestion).
    const q = PB.guardQuestion({ batch, setup: SETUP, fullGate: 'missing', ciProof: true } as never);
    expect(q).toContain("the CI proof is a batch/ branch run, only on the owner's push word; no local full run needed");
    expect(q).not.toContain('gates --full');
    expect(PB.guardQuestion({ batch, setup: SETUP, fullGate: 'missing' } as never)).toContain('run ravenseat gates --full');
    expect(PB.ciProofOn({ push: { ciProof: true, ciProofWorkflows: ['CI'] } })).toBe(true);
    expect(PB.ciProofOn({ push: { ciProof: true, ciProofWorkflows: [] } })).toBe(false);
    expect(PB.ciProofOn({})).toBe(false);
  });
  it('NOT YET: the owner word overrides the batch size, in both modes (printed only after the word, PUSH-WORD-ONLY-1)', async () => {
    expect(PB.nextStep({ verdict: v({}), batch, setup: SETUP })).toBeNull();
    expect(PB.nextStep({ verdict: v({}), batch, setup: SETUP, pushWord: true })).toBe(
      'Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (1 of 10): push now; the full gate proof above still applies.',
    );
    const th = { ...SETUP, mode: 'threshold' };
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: th }), batch, setup: th, pushWord: true })).toBe(
      'Next: the orchestrator does not push by itself below minTasks (1 of 10). When the owner has said "push", their word overrides it: push now (the push guard asks once); the full gate proof above still applies.',
    );
  });
});

// PUSH-PROOF-CMD-1: the CI proof push as one ready command, the next free batch/ name, and the push guard's view of it.
describe('the CI proof push command (PUSH-PROOF-CMD-1)', { concurrent: true, timeout: 240_000 }, () => {
  const tip = 'c'.repeat(40);
  const now = Date.parse('2026-12-17T09:00:00Z');
  const ls = (names: string[]) => names.map((n) => `${'a'.repeat(40)}\trefs/heads/${n}`).join('\n');
  it('the next free name is one above the highest <n> of that day; other days, other branches and odd names do not count', () => {
    expect(PB.parseRemoteHeads(`${ls(['batch/2026-12-17-1', 'main'])}\r\n\ngarbage line\n`)).toEqual(['batch/2026-12-17-1', 'main']);
    const next = (names: string[]) => PB.nextBatchName({ heads: PB.parseRemoteHeads(ls(names)), day: '2026-12-17' });
    expect(next([])).toBe('batch/2026-12-17-1');
    expect(next(['main', 'batch/2026-12-16-9'])).toBe('batch/2026-12-17-1');
    // A gap is never filled: the name after the highest, so a deleted branch's name is not reused.
    expect(next(['batch/2026-12-17-1', 'batch/2026-12-17-3', 'batch/2026-12-17-x', 'batch/2026-12-17-2-old'])).toBe('batch/2026-12-17-4');
    expect(next(['batch/2026-12-17-10', 'batch/2026-12-17-9'])).toBe('batch/2026-12-17-11');
  });
  it('acceptance 4: an unreadable remote gives the placeholder name, not a guess', () => {
    expect(PB.parseRemoteHeads(null)).toBeNull();
    expect(PB.nextBatchName({ heads: null, day: '2026-12-17' })).toBeNull();
    expect(PB.nextBatchName({ heads: [], day: 'not a day' })).toBeNull();
    const p = PB.proofPush({ now, tip, batchName: null });
    expect(p).toEqual({ branch: 'batch/2026-12-17-<n>', free: false, command: `git push origin ${tip}:refs/heads/batch/2026-12-17-<n>`, watch: `ravenseat push-check --watch-ci ${tip}` });
    const step = PB.proofStep({ fullGate: 'missing', ciProof: true, now, tip, batchName: null }) ?? '';
    expect(step).toContain('batch/2026-12-17-<n>');
    expect(step).toContain('the remote could not be read, so pick a free <n> first');
    expect(step).not.toMatch(/batch\/2026-12-17-\d/);
    // A name that is not a batch/ branch name is never printed as free.
    expect(PB.proofPush({ now, tip, batchName: 'main; rm -rf x' }).free).toBe(false);
  });
  it('fix round 1 L1: a remote git could read as an option is never passed to ls-remote (the placeholder instead); -- fences the rest', () => {
    expect(PB.lsRemoteArgs('origin')).toEqual(['--no-optional-locks', 'ls-remote', '--heads', '--', 'origin', 'refs/heads/batch/*']);
    for (const bad of ['--upload-pack=x', '-u', '', null]) expect(PB.lsRemoteArgs(bad as never)).toBeNull();
  });
  it('fix round 1 M1: every push-asking flag is recognised (with or without =value); other flags are not', () => {
    for (const flag of ['--push', '--run', '--execute', '--yes', '--go', '--push=1', '--YES']) expect(PB.asksToPush(['--json', flag])).toBe(true);
    for (const argv of [[], ['--json'], ['--from', 'origin/main'], ['--pushy'], ['push']]) expect(PB.asksToPush(argv)).toBe(false);
  });
  it('acceptance 1 and 2: one ready command to the free name, and it passes the push guard\'s assess with the CI proof on', () => {
    const batchName = PB.nextBatchName({ heads: PB.parseRemoteHeads(ls(['batch/2026-12-17-1', 'batch/2026-12-17-2'])), day: '2026-12-17' });
    const step = PB.proofStep({ fullGate: 'missing', ciProof: true, now, tip, batchName }) ?? '';
    const commands = step.match(/git push [^;]+/g) ?? [];
    expect(commands).toEqual([`git push origin ${tip}:refs/heads/batch/2026-12-17-3`]);
    expect(step).toContain(`then watch CI there: ravenseat push-check --watch-ci ${tip} (run_in_background)`);
    expect(step).not.toContain('<n>');
    // The guard as the hook calls it for the main session with push.ciProof on (proofBranches batch/*): no question.
    const seen: string[] = [];
    const ctx = { baseBranch: 'main', migrations: {}, branch: 'main', proofBranches: ['batch/*'], otherBranches: 'ask', trackingDeny: (n: string, s: string) => (seen.push(`${n} ${s}`), null) };
    expect(assess(commands[0], ctx)).toBeNull();
    // It sends the tip push-check judged to the batch/ branch, never the base itself.
    expect(seen).toEqual([`batch/2026-12-17-3 ${tip}`]);
    // A red local full with the CI proof on gets the same one command.
    expect(PB.proofStep({ fullGate: 'red', ciProof: true, now, tip, batchName })).toBe(step);
  });
  it('acceptance 3: the printed command is text only; an agent that runs it is denied by the guard', () => {
    const command = PB.proofPush({ now, tip, batchName: 'batch/2026-12-17-1' }).command;
    const ctx = { baseBranch: 'main', migrations: {}, branch: 'main', proofBranches: ['batch/*'] };
    expect(assess(command, { ...ctx, agentType: 'track' })?.decision).toBe('deny');
    expect(assess(command, ctx)).toBeNull();
  });
  it('cicd-RV47: the ls-remote read push-check runs: a refused remote never calls git, a failing call is null, the args are fenced', () => {
    const calls: unknown[][] = [];
    const ok = (...a: unknown[]) => (calls.push(a), ls(['batch/2026-12-17-1']));
    expect(PB.readRemoteHeads('origin', { exec: ok, cwd: 'C:/repo', env: {} })).toBe(ls(['batch/2026-12-17-1']));
    expect(calls[0][0]).toBe('git');
    expect(calls[0][1]).toEqual(PB.lsRemoteArgs('origin'));
    expect(calls[0][2]).toMatchObject({ cwd: 'C:/repo', timeout: 15_000, env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    calls.length = 0;
    for (const bad of ['--upload-pack=touch x', '-u', '']) expect(PB.readRemoteHeads(bad, { exec: ok })).toBeNull();
    expect(calls).toEqual([]);
    // A time-out, no network or a refused login: execFileSync throws; the placeholder name follows.
    const fail = () => { throw Object.assign(new Error('fatal: could not read from remote'), { code: 'ETIMEDOUT' }); };
    expect(PB.readRemoteHeads('origin', { exec: fail })).toBeNull();
    expect(PB.nextBatchName({ heads: PB.parseRemoteHeads(PB.readRemoteHeads('origin', { exec: fail })), day: '2026-12-17' })).toBeNull();
  });
  it('cicd-RV47: ciProofDue is the one rule for push-check and proofStep (missing or red, CI proof on, not only the delta missing)', () => {
    const cases: [object, boolean][] = [
      [{ fullGate: 'missing', ciProof: true }, true],
      [{ fullGate: 'red', ciProof: true }, true],
      [{ fullGate: 'red', ciProof: true, deltaBase: 'abc' }, true],
      [{ fullGate: 'missing', ciProof: true, deltaBase: 'abc' }, false],
      [{ fullGate: 'missing', ciProof: false }, false],
      [{ fullGate: 'green', ciProof: true }, false],
      [{ fullGate: 'off', ciProof: true }, false],
    ];
    for (const [facts, due] of cases) {
      expect(PB.ciProofDue(facts), JSON.stringify(facts)).toBe(due);
      expect(/batch\//.test(PB.proofStep({ ...facts, now, tip }) ?? ''), JSON.stringify(facts)).toBe(due);
    }
  });
  it('cicd-RV47 (security#2 L1): a remote or base git could read as an option is never printed in the push command', () => {
    expect(PB.proofPush({ now, tip, remote: '--receive-pack=x', batchName: 'batch/2026-12-17-1' }).command).toBe(`git push <remote> ${tip}:refs/heads/batch/2026-12-17-1`);
    expect(PB.proofPush({ now, remote: 'origin', base: '--exec=x', batchName: 'batch/2026-12-17-1' }).command).toBe('git push origin <base>:refs/heads/batch/2026-12-17-1');
    expect(PB.proofPush({ now, tip, remote: 'up stream', batchName: null }).command).toMatch(/^git push <remote> /);
    // Fix round 1 (L3): only ref-name characters; a shell character or '..' gives the placeholder.
    for (const bad of ['origin;rm', 'o$x', 'a..b', 'or`x`'])
      expect(PB.proofPush({ now, tip, remote: bad, batchName: 'batch/2026-12-17-1' }).command, bad).toMatch(/^git push <remote> /);
    expect(PB.proofPush({ now, remote: 'origin', base: 'ma$in', batchName: 'batch/2026-12-17-1' }).command).toBe('git push origin <base>:refs/heads/batch/2026-12-17-1');
    expect(PB.proofPush({ now, tip, remote: 'my-remote.2', batchName: 'batch/2026-12-17-1' }).command).toMatch(/^git push my-remote\.2 /);
    expect(PB.proofPush({ now, remote: 'origin', base: 'main', batchName: 'batch/2026-12-17-1' }).command).toBe('git push origin main:refs/heads/batch/2026-12-17-1');
  });
});

describe('the verdict', { concurrent: true, timeout: 240_000 }, () => {
  const now = Date.parse('2026-09-01T12:00:00Z');
  it('NOTHING, NOT YET, READY, LARGE', async () => {
    expect(PB.batchVerdict({ batch: fake(0), setup: SETUP, now }).verdict).toBe('NOTHING');
    expect(PB.batchVerdict({ batch: null, setup: SETUP, now }).verdict).toBe('NOTHING');
    const notYet = PB.batchVerdict({ batch: fake(4), setup: SETUP, now });
    expect(notYet).toMatchObject({ verdict: 'NOT_YET', reason: '4 of 10 merged tasks' });
    expect(PB.verdictWord(notYet.verdict)).toBe('NOT YET');
    expect(PB.batchVerdict({ batch: fake(10), setup: SETUP, now }).verdict).toBe('READY');
    expect(PB.batchVerdict({ batch: fake(50), setup: SETUP, now }).verdict).toBe('LARGE');
    // warnTasks 0 = no LARGE.
    expect(PB.batchVerdict({ batch: fake(80), setup: { ...SETUP, warnTasks: 0 }, now }).verdict).toBe('READY');
  });
  it('LARGE never comes below minTasks, so the push guard still asks (security review r2 M1)', async () => {
    const high = PB.pushSetup({ push: { minTasks: 100 } });
    expect(PB.batchVerdict({ batch: fake(60), setup: high, now }).verdict).toBe('NOT_YET');
    expect(PB.guardQuestion({ batch: fake(60), setup: high, fullGateAsk: false, now })).toMatch(/^60 of 100/);
    expect(PB.batchVerdict({ batch: fake(100), setup: high, now }).verdict).toBe('LARGE');
  });
  it('minTasks 0: any batch with something on it is READY, also without merged tasks', async () => {
    expect(PB.batchVerdict({ batch: fake(0, { extra: 1 }), setup: { ...SETUP, minTasks: 0 }, now }).verdict).toBe('READY');
  });
  it('BLOCKED on a red base or a failing push-check check, before LARGE', async () => {
    expect(PB.batchVerdict({ batch: fake(60), setup: SETUP, health: 'red', now })).toMatchObject({
      verdict: 'BLOCKED',
      reason: 'base is red at m0',
    });
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, blocked: ['1 external commit(s)'], now }).verdict).toBe('BLOCKED');
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, health: 'unknown', now }).verdict).toBe('READY');
  });
  it('BLOCKED without a green full gate on the tip when it is required (fullGate), never when it is off', async () => {
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'missing', now })).toMatchObject({
      verdict: 'BLOCKED',
      reason: 'no green full gate recorded on m0 (run ravenseat gates --full in the main checkout, on the tip, with no uncommitted changes)',
    });
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'red', now }).reason).toMatch(/^the full gate is red at m0/);
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'green', now }).verdict).toBe('READY');
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'off', now }).verdict).toBe('READY');
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, now }).verdict).toBe('READY');
  });
  it('the batch age never makes a batch READY (push.maxAgeHours is retired, SETTINGS-CUT-B)', async () => {
    const old = fake(2, { oldestAt: new Date(now - 30 * HOUR).toISOString() });
    expect(PB.batchVerdict({ batch: old, setup: { ...SETUP, maxAgeHours: 24 }, now }).verdict).toBe('NOT_YET');
  });
  it('PPM-1: push.mode per-merge is accepted; owner stays the default and owner and threshold read as before', () => {
    expect(PB.pushSetup({ push: { mode: 'per-merge' } })).toEqual({ mode: 'per-merge', minTasks: 10, warnTasks: 50, localGate: false });
    expect(PB.setupProblems({ mode: 'per-merge' })).toEqual([]);
    expect(PB.setupProblems({ mode: 'auto' })).toEqual(['push.mode is "auto", expected owner, threshold or per-merge']);
    expect(PB.pushSetup({}).mode).toBe('owner');
    expect(PB.pushSetup({ push: { mode: 'owner', prepush: 'npm t' } })).toEqual({ mode: 'owner', minTasks: 10, warnTasks: 50 });
    expect(PB.pushSetup({ push: { mode: 'threshold', prepush: 'npm t' } })).toEqual({ mode: 'threshold', minTasks: 10, warnTasks: 50 });
    // owner and threshold: a missing full gate still blocks, and minTasks still holds.
    for (const mode of ['owner', 'threshold']) {
      const s = PB.pushSetup({ push: { mode } });
      expect(PB.batchVerdict({ batch: fake(12), setup: s, fullGate: 'missing', now }).verdict, mode).toBe('BLOCKED');
      expect(PB.batchVerdict({ batch: fake(4), setup: s, now }).verdict, mode).toBe('NOT_YET');
    }
  });
  it('PPM-1: per-merge needs no local full gate (remote CI runs it) unless a pre-push run is required; red still blocks', () => {
    const pm = PB.pushSetup({ push: { mode: 'per-merge' } });
    expect(PB.batchVerdict({ batch: fake(1), setup: pm, fullGate: 'missing', now })).toMatchObject({ verdict: 'READY' });
    expect(PB.batchVerdict({ batch: fake(1), setup: pm, fullGate: 'red', now }).verdict).toBe('BLOCKED');
    expect(PB.batchVerdict({ batch: fake(1), setup: pm, health: 'red', now }).verdict).toBe('BLOCKED');
    expect(PB.batchVerdict({ batch: fake(0), setup: pm, now }).verdict).toBe('NOTHING');
    expect(PB.boardBatch({ batch: fake(2), setup: pm, now })?.text).toBe('2 tasks, READY');
    const local = PB.pushSetup({ push: { mode: 'per-merge', prepush: 'npm run prepush' } });
    expect(local.localGate).toBe(true);
    expect(PB.batchVerdict({ batch: fake(1), setup: local, fullGate: 'missing', now }).verdict).toBe('BLOCKED');
    expect(PB.pushSetup({ push: { mode: 'per-merge', prepush: 'npm run prepush', prepushRequired: false } }).localGate).toBe(false);
    // push.prepush must name a command: blank, not a text, or missing is no local gate, also with prepushRequired true.
    for (const prepush of ['   ', '', 42, ['npm t'], null, undefined])
      expect(PB.pushSetup({ push: { mode: 'per-merge', prepush, prepushRequired: true } }).localGate, String(prepush)).toBe(false);
    expect(PB.pushSetup({ push: { mode: 'per-merge', prepushRequired: true } }).localGate).toBe(false);
    // An external commit still stops it, as in threshold mode (the background push never takes one along unasked).
    expect(PB.blockedTexts({ external: 1, mode: 'per-merge' })).toHaveLength(1);
  });
  it('the board text', async () => {
    expect(PB.boardBatch({ batch: fake(4), setup: SETUP, now })?.text).toBe('4 of 10 tasks, NOT YET');
    expect(PB.boardBatch({ batch: fake(0), setup: SETUP, now })?.text).toBe('nothing to push');
    expect(PB.boardBatch({ batch: fake(3), setup: SETUP, health: 'red', now })?.verdict).toBe('BLOCKED');
    expect(PB.boardBatch({ batch: null, setup: SETUP, now })).toBeNull();
  });
});

describe('the guard question', { concurrent: true, timeout: 240_000 }, () => {
  const now = Date.parse('2026-09-01T12:00:00Z');
  it('asks below minTasks and on a red base, not at the threshold', async () => {
    expect(PB.guardQuestion({ batch: fake(4), setup: SETUP, now })).toMatch(/^4 of 10 merged tasks since the last push .*push anyway\?$/);
    expect(PB.guardQuestion({ batch: fake(10), setup: SETUP, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(60), setup: SETUP, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, health: 'red', now })).toBe('base is red at m0; push anyway?');
    expect(PB.guardQuestion({ batch: fake(0), setup: SETUP, now })).toBeNull();
  });
  it('asks without a green full gate on the tip, also above the threshold and with minTasks 0', async () => {
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'missing', now })).toMatch(/^no green full gate recorded on m0 .*push anyway\?$/);
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'missing', ciProof: true, now })).toMatch(/the CI proof is a batch\/ branch run, only on the owner's push word; no local full run needed\); push anyway\?$/);
    expect(PB.guardQuestion({ batch: fake(1), setup: { ...SETUP, minTasks: 0 }, fullGate: 'red', now })).toMatch(/^the full gate is red at m0/);
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'green', now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(0), setup: SETUP, fullGate: 'missing', now })).toBeNull();
  });
  it('DP-1: a question asked anyway names what a delta proof proved', async () => {
    const proofText = 'full GREEN at aaaaaaa, only tests/docs since (delta GREEN at bbbbbbb, 3 tests)';
    const q = PB.guardQuestion({ batch: fake(1), setup: SETUP, fullGate: 'green', proofText, now });
    expect(q).toContain(`; ${proofText}; push anyway?`);
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'green', proofText, now })).toBeNull();
  });
  it('dp1 r1 #9: when only the delta run is missing, BLOCKED and the question say gates --delta, not gates --full', async () => {
    const deltaBase = 'a'.repeat(40);
    const b = PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'missing', deltaBase, now });
    expect(b.verdict).toBe('BLOCKED');
    expect(b.reason).toMatch(/only tests and docs changed since the full run on aaaaaaa: run ravenseat gates --delta in the main checkout/);
    expect(b.reason).not.toMatch(/gates --full/);
    expect(PB.guardQuestion({ batch: fake(1), setup: SETUP, fullGate: 'missing', deltaBase, now })).toMatch(/gates --delta.*; push anyway\?$/);
    expect(PB.boardBatch({ batch: fake(12), setup: SETUP, fullGate: 'missing', deltaBase, now })?.text).toMatch(/gates --delta/);
    // Without a delta base: the full run, as before.
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'missing', now }).reason).toMatch(/gates --full/);
  });
  it('push.fullGateAsk false (off switch, owner request 02.12) drops the full gate question; on by default', async () => {
    expect(PB.fullGateAskOn({})).toBe(true);
    expect(PB.fullGateAskOn({ push: { fullGateAsk: false } })).toBe(false);
    expect(PB.fullGateAskOn({ push: { fullGateAsk: 'no' } })).toBe(true); // malformed reads as on, never weaker
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'missing', fullGateAsk: true, now })).toMatch(/^no green full gate/);
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'missing', fullGateAsk: false, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, fullGate: 'red', fullGateAsk: false, now })).toBeNull();
    // The red base and the count question stay.
    expect(PB.guardQuestion({ batch: fake(12), setup: SETUP, health: 'red', fullGateAsk: false, now })).toMatch(/^base is red/);
    expect(PB.guardQuestion({ batch: fake(4), setup: SETUP, fullGate: 'missing', fullGateAsk: false, now })).toMatch(/^4 of 10/);
  });
  it('minTasks 0 turns the count question off but keeps the red-base one', async () => {
    const zero = { ...SETUP, minTasks: 0 };
    expect(PB.guardQuestion({ batch: fake(1), setup: zero, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(1), setup: zero, health: 'red', now })).toMatch(/^base is red/);
  });
  it('assess: ask only for a plain push of baseBranch by the main session, never deny, stricter findings win', async () => {
    const ctx = { baseBranch: 'main', migrations: {}, batchQuestion: () => '4 of 10 merged tasks since the last push; push anyway?' };
    expect(assess('git push origin main', ctx)).toEqual({ decision: 'ask', rule: 'push-questions', reason: ctx.batchQuestion() });
    expect(assess('git push', { ...ctx, branch: 'main' })?.decision).toBe('ask');
    // A track (agent_type set) is never asked about the batch: it may not push at all (H1, denied with its own reason).
    expect(assess('git push origin main', { ...ctx, agentType: 'track', guardedTypes: new Set() })?.decision).toBe('deny');
    // Force and other branches are still denied with their own reason.
    expect(assess('git push --force origin main', ctx)?.decision).toBe('deny');
    expect(assess('git push origin queue/A-1', ctx)?.decision).toBe('deny');
    // No question: let through; and the question is not computed for other commands.
    let calls = 0;
    const counting = { ...ctx, batchQuestion: () => (calls++, null) };
    expect(assess('git push origin main', counting)).toBeNull();
    expect(assess('git status', counting)).toBeNull();
    expect(calls).toBe(1);
  });
});

// ---- Against temporary repos with a bare remote ----------------------------------------------------------------------
describe('counting against a temporary repo', { concurrent: true, timeout: 240_000 }, () => {
  it('counts merged tasks (distinct ids) since the remote tip, commits as the secondary figure', async () => {
    const r = makeRepo();
    expect(r.read()).toMatchObject({ taskCount: 0, commits: 0, firstParent: 0 });
    r.queueMerge('A-1', 2);
    r.queueMerge('A-2', 3);
    r.commit('note.txt', 'chore: orchestrator note');
    // A task merged again after a fix round counts once.
    r.queueMerge('A-1', 1);
    const b = r.read();
    expect(b).toMatchObject({ tasks: ['A-2', 'A-1'], taskCount: 2, commits: 2 + 1 + 3 + 1 + 1 + 1 + 1, firstParent: 4 });
    expect(b?.tip).toBe(r.g(['rev-parse', 'main']));
    expect(b?.oldestAt).toBe(new Date(r.START + 4 * 60_000).toISOString());
    // After the push the batch is empty again.
    r.g(['push', '-q', 'origin', 'main']);
    expect(r.read()).toMatchObject({ taskCount: 0, commits: 0 });
    r.queueMerge('B-1', 1);
    expect(r.read()).toMatchObject({ tasks: ['B-1'], taskCount: 1, commits: 2 });
    // About 20 git calls against a temporary repo: a loaded Windows CI runner took 73 s, so this one gets 180 s.
  }, 240_000);
  it('null when the remote ref does not exist (no push yet)', async () => {
    const r = makeRepo();
    expect(PB.readBatch(G.makeGit(r.dir), { from: 'origin/nothing', to: 'main', prefix: 'queue/' })).toBeNull();
  }, 240_000);
});

/** A queue project on a temporary repo: config, data folder (optionally base-health.json), env for the scripts. */
function project(push: object, { red = false, extra = {} as Record<string, unknown> } = {}) {
  const r = makeRepo();
  const data = path.join(r.root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(r.dir, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', push: { controlsWarning: false, ownerAsk: false, ...push }, ...extra }));
  const env = {
    ...process.env,
    QUEUE_ROOT: r.dir,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: r.dir,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
  };
  const markHealth = () => {
    const tip = r.g(['rev-parse', 'main']);
    fs.writeFileSync(
      path.join(data, 'base-health.json'),
      JSON.stringify({ current: { tip, branch: 'main', status: red ? 'red' : 'green', at: new Date().toISOString() }, history: [] }),
    );
  };
  const hook = async (command: string, extra: object = {}) => {
    const out = await spawnAsync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ tool_input: { command }, cwd: r.dir, ...extra }),
      encoding: 'utf8',
      env,
    });
    expect(out.status).toBe(0);
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput : null;
  };
  const pushCheck = async (...args: string[]) => {
    const out = await spawnAsync(process.execPath, [path.join(ORCH, 'push-check.mjs'), ...args], { env, cwd: r.dir });
    return { code: out.status, out: `${out.stdout}${out.stderr}` };
  };
  /** gates.mjs as the orchestrator runs it (the main checkout unless `cwd` says otherwise). */
  const gates = (args: string[], cwd = r.dir) =>
    spawnAsync(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args], { env, cwd });
  return { ...r, data, env, markHealth, hook, pushCheck, gates };
}

/**
 * PUSH-WORD-ONLY-1: the owner's "push" in a main session transcript push-check reads (QUEUE_TRANSCRIPTS, a temporary
 * folder of this project), so push-check prints its push steps.
 */
function ownerWord(p: { root: string; env: NodeJS.ProcessEnv }) {
  const dir = path.join(p.root, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-owner-push', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content: 'push' } };
  fs.writeFileSync(path.join(dir, 'session.jsonl'), `${JSON.stringify(row)}\n`);
  p.env.QUEUE_TRANSCRIPTS = dir;
}

describe('the push guard hook', { concurrent: true, timeout: 240_000 }, () => {
  it('asks below minTasks with the count, lets through at the threshold', async () => {
    const p = project({ minTasks: 2 });
    p.queueMerge('A-1');
    const h = (await p.hook('git push origin main'));
    expect(h).toMatchObject({ permissionDecision: 'ask' });
    expect(h.permissionDecisionReason).toMatch(/^push-guard: 1 of 2 merged tasks since the last push .*push anyway\?$/);
    p.queueMerge('A-2');
    expect((await p.hook('git push origin main'))).toBeNull();
    // A track is never asked about the batch: it may not push at all (H1), so the hook denies it.
    p.g(['reset', '-q', '--hard', 'HEAD~1']);
    expect((await p.hook('git push origin main', { agent_type: 'track' }))?.permissionDecision).toBe('deny');
  }, 240_000);
  // PUSH-CHAT-1: the owner's own "push" in the chat stands in for the owner-mode question, and only for it.
  it('push.chatWord: the owner\'s chat "push" skips the owner question with one line; a forced push, another branch, a newer owner line or off still ask or deny', async () => {
    const p = project({ minTasks: 0, ownerAsk: true });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const ownerRow = (text: string) =>
      JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: `u-${text}`, timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: text } });
    fs.writeFileSync(transcript, `${ownerRow('push')}\n`);
    const withWord = { transcript_path: transcript };
    // A forced push and another branch keep their own deny or ask, with the word in the chat.
    expect((await p.hook('git push --force origin main', withWord))?.permissionDecision).toBe('deny');
    expect(['ask', 'deny']).toContain((await p.hook('git push origin feat/x', withWord))?.permissionDecision);
    // Fix round 3 tests L4: a track with the owner's word in the transcript is still denied, and nothing is recorded.
    const track = await p.hook('git push origin main', { ...withWord, agent_type: 'track' });
    expect(track?.permissionDecision).toBe('deny');
    expect(track?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
    // The plain push of the base: no question, the line as context.
    const h = await p.hook('git push origin main', withWord);
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push" \(.+ UTC\) by default \(push\.chatWord on\)\. .* To change it: .*settings set push\.chatWord off \(every push asks again\)\.$/);
    // PUSH-CHAT-2 (review M2): the line tells the model that the owner's intent is its call.
    expect(h?.additionalContext).toContain('The code only checks that your newest owner line holds the word push; the model judges what you meant');
    expect(JSON.parse(fs.readFileSync(path.join(p.data, 'push-chat-word.json'), 'utf8')).active).toMatchObject({ key: 'uuid:u-push', wordOffset: 0 });
    // No transcript: the owner question as before.
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toMatch(/push\.mode is owner: .*Your chat "push" did not count: no chat transcript/);
    // Fix round 7: a newer owner line without push after it: asked.
    const q = project({ minTasks: 0, ownerAsk: true });
    q.queueMerge('A-1');
    fs.writeFileSync(transcript, `${ownerRow('push')}\n${ownerRow('wait')}\n`);
    expect((await q.hook('git push origin main', withWord))?.permissionDecisionReason).toMatch(/did not count: a newer message of yours came after it/);
    // push.chatWord off: every push asks again.
    const off = project({ minTasks: 0, ownerAsk: true, chatWord: false });
    off.queueMerge('A-1');
    fs.writeFileSync(transcript, `${ownerRow('push')}\n`);
    expect((await off.hook('git push origin main', withWord))?.permissionDecisionReason).toMatch(/^push-guard: push\.mode is owner: .*\(push\.ownerAsk\)\.$/);
  }, 240_000);
  it('push.chatWord fix round 1 M2: with another push question still asking, the word is not marked used', async () => {
    const p = project({ minTasks: 0, ownerAsk: true }, { red: true });
    p.queueMerge('A-1');
    p.markHealth();
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBe('ask');
    expect(h?.permissionDecisionReason).toMatch(/BLOCKED/);
    // Fix round 2 tests M1: the chat word did skip the owner question (it is not in the list, not even as "did not
    // count"); BLOCKED is the only question left, and still nothing is recorded.
    expect(h?.permissionDecisionReason).not.toMatch(/did not count/);
    expect(h?.permissionDecisionReason).not.toMatch(/push\.mode is owner/);
    expect(h?.permissionDecisionReason).not.toMatch(/ Also: /);
    expect(h?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'push-chat-word.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
  }, 240_000);
  it('push.chatWord fix round 2 L1 (HOOK-CHATWORD-1): a use whose read hint cannot be saved goes on with one printed line', async () => {
    const p = project({ minTasks: 0, ownerAsk: true });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    // The read hint's place is a folder, so the write of the use fails.
    fs.mkdirSync(path.join(p.data, 'push-chat-word.json'), { recursive: true });
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    // KS-S37 / HOOK-CHATWORD-1: the write is tried twice, then the push goes on (no dialog) and the one
    // CHAT_WORD_UNRECORDED line is printed after the chat word line.
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.permissionDecisionReason ?? '').not.toMatch(/push\.mode is owner/);
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push"/);
    expect(h?.additionalContext).toContain(PB.CHAT_WORD_UNRECORDED);
    expect((h?.additionalContext ?? '').split(PB.CHAT_WORD_UNRECORDED)).toHaveLength(2);
    // KS-S41 (review security L1): the marker alone is written, so the use is recorded and CI green spends the word.
    // OWNER-RECORD-PROTECT-1 r1: plus the store's log row for the word (the folder also holds `ledger`).
    expect(fs.readdirSync(path.join(p.data, 'owner-said-spent')).filter((n) => n.startsWith('push-chat-'))).toHaveLength(1);
    expect(fs.readdirSync(path.join(p.data, 'owner-said-spent'))).toContain('ledger');
  }, 240_000);
  // PUSH-FRICTION-1 fix round 1 (tests M2): the real batch question (no stub), with a batch under push.minTasks.
  it('PUSH-FRICTION-1 (P0-1): a chat push in owner mode under push.minTasks asks no count question; without the word the count asks', async () => {
    const p = project({ minTasks: 10, ownerAsk: true });
    p.queueMerge('A-1');
    p.queueMerge('A-2');
    p.queueMerge('A-3');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.permissionDecisionReason ?? '').not.toMatch(/merged tasks/);
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push"/);
    // The same batch without the owner mode question: the count still asks.
    const q = project({ minTasks: 10 });
    q.queueMerge('A-1');
    q.queueMerge('A-2');
    q.queueMerge('A-3');
    expect((await q.hook('git push origin main'))?.permissionDecisionReason).toMatch(/^push-guard: 3 of 10 merged tasks since the last push/);
  }, 240_000);
  // PUSH-FRICTION-1 fix round 1 (tests M1): the hook's own wiring (foldedDenies into decideShell), not a ctx stub. The
  // owner's "push" has no answer yet, so the owner-first check refuses the push; the word stays unused for the retry.
  it('PUSH-FRICTION-1 (P0-2): a chat push the owner-first check refuses does not spend the word; the answered retry uses it', async () => {
    const p = project({ minTasks: 0, ownerAsk: true });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const bash = { transcript_path: transcript, tool_name: 'Bash' };
    const refused = await p.hook('git push origin main', bash);
    expect(refused?.permissionDecision).toBe('deny');
    expect(refused?.permissionDecisionReason).toMatch(/OWNER FIRST/);
    expect(refused?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'push-chat-word.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
    // The owner is answered: the retry goes on the same word, and only now is it recorded as used.
    const answer = { type: 'assistant', timestamp: new Date(Date.now() - 4 * 60_000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Pushing main now.' }] } };
    fs.appendFileSync(transcript, `${JSON.stringify(answer)}\n`);
    const ok = await p.hook('git push origin main', bash);
    expect(ok?.permissionDecision).toBeUndefined();
    expect(ok?.additionalContext).toMatch(/I pushed on your chat word "push"/);
    expect(JSON.parse(fs.readFileSync(path.join(p.data, 'push-chat-word.json'), 'utf8')).active).toMatchObject({ key: 'uuid:u-push' });
  }, 240_000);
  it('push.chatWord fix round 6 (tests M1): a green ciWatch row in the time log on the pushed tip spends the word; the next push asks', async () => {
    const p = project({ minTasks: 0, ownerAsk: true });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    expect((await p.hook('git push origin main', { transcript_path: transcript }))?.permissionDecision).toBeUndefined();
    // PUSH-FRICTION-1 (P0-2): a green counts only at or after the word's first push.
    fs.writeFileSync(p.env.QUEUE_TIME_LOG, `${JSON.stringify({ event: 'ciWatch', sha: p.g(['rev-parse', 'main']), verdict: 'green', time: new Date(Date.now() + 1000).toISOString() })}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBe('ask');
    expect(h?.permissionDecisionReason).toMatch(/Your chat "push" did not count: your "push" is spent: CI is green/);
  }, 240_000);
  it('asks on a red base at the tip even above the threshold and with minTasks 0', async () => {
    const p = project({ minTasks: 0 }, { red: true });
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
    p.markHealth();
    const h = (await p.hook('git push origin main'));
    const at = p.g(['rev-parse', 'main']).slice(0, 7);
    expect(h.permissionDecision).toBe('ask');
    // PCV: push-check's verdict for the tip is BLOCKED, and its reason holds the red base (no second question).
    expect(h.permissionDecisionReason).toBe(
      `push-guard: push-check says BLOCKED for main at ${at}: base is red at ${at}. Run \`ravenseat push-check\` to see it; a push stays the owner's word. Say yes only if you mean to push past it.`,
    );
    // push.verdictAsk false: the batch question as before.
    const off = project({ minTasks: 0, verdictAsk: false }, { red: true });
    off.queueMerge('A-1');
    off.markHealth();
    expect((await off.hook('git push origin main')).permissionDecisionReason).toBe(`push-guard: base is red at ${off.g(['rev-parse', 'main']).slice(0, 7)}; push anyway?`);
  }, 240_000);
  it('asks when the tip has no green full gate from ravenseat; a forged time log row or another sha does not count', async () => {
    const FULL = 'node -e "process.exit(0)"';
    const p = project({ minTasks: 1 }, { extra: { gates: { full: [FULL] } } });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const ask = async () => (await p.hook('git push origin main'));
    // The forgeries: a green full row in the time log for the tip, and a green evidence entry for another commit.
    fs.writeFileSync(
      path.join(p.data, 'times.jsonl'),
      JSON.stringify({ time: 't', event: 'gate', kind: 'full', sha: tip, ok: true, exit: 0, clean: true, gates: [FULL] }) + '\n',
    );
    fs.writeFileSync(
      path.join(p.data, 'gate-evidence.json'),
      JSON.stringify({ version: 1, entries: [{ sha: p.g(['rev-parse', 'main~1']), kind: 'full', ok: true, exit: 0, clean: true, gates: [FULL] }] }),
    );
    const h = (await ask());
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toBe(
      `push-guard: push-check says BLOCKED for main at ${tip.slice(0, 7)}: no green full gate recorded on ${tip.slice(0, 7)} (run ravenseat gates --full in the main checkout, on the tip, with no uncommitted changes). Run \`ravenseat push-check\` to see it; a push stays the owner's word. Say yes only if you mean to push past it.`,
    );
    // The orchestrator's own full gate in the main checkout records the evidence: no question any more.
    expect((await p.gates(['--full'])).status).toBe(0);
    expect((await ask())).toBeNull();
    // A new commit moves the tip: asked again.
    p.queueMerge('A-2');
    expect((await ask())?.permissionDecision).toBe('ask');
  }, 240_000);
  it('denies a queue agent a command that could forge gate evidence; the orchestrator and plain gate runs are free', async () => {
    const p = project({ minTasks: 1 });
    const decision = async (command: string, agent_type?: string) =>
      (await p.hook(command, agent_type ? { agent_type } : {}))?.permissionDecision ?? null;
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --evidence', 'track')).toBe('deny');
    expect(await decision('node "C:/x/ravenseat.mjs" gates --full --cwd ../main', 'track')).toBe('deny');
    expect(await decision('echo {} > scripts/.queue/gate-evidence.json', 'track-d')).toBe('deny');
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --log x', 'track')).toBeNull();
    expect(await decision('git commit -m "gates: add --cwd note"', 'track')).toBeNull();
    // The orchestrator (no agent_type) may run the gates with --evidence.
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --evidence')).toBeNull();
  }, 240_000);
  it('PCV: asks when push-check says BLOCKED (the remote is ahead); an agent that reaches the push is denied', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.commit('x.txt', 'chore: x');
    p.g(['push', '-q', 'origin', 'main']);
    p.g(['reset', '-q', '--hard', 'HEAD~1']);
    p.queueMerge('A-1');
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (origin/main has 1 commit(s) not in main)');
    const h = (await p.hook('git push origin main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect(h.permissionDecisionReason).toContain('origin/main has 1 commit(s) not in main');
    // dontAsk: no one sees the question, so it is a deny with the way out.
    expect((await p.hook('git push origin main', { permission_mode: 'dontAsk' }))?.permissionDecision).toBe('deny');
    expect((await p.hook('git push origin main', { agent_type: 'general-purpose', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    // Merged in: READY, no question.
    p.g(['merge', '-q', '--no-edit', 'origin/main']);
    expect((await p.hook('git push origin main'))).toBeNull();
  }, 240_000);
  it('pcv fix round 1: another source, a ref moved earlier in the line, or an agent without the tracking ref get no verdict', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
    // M1: the verdict is for main; a push that sends another commit to main has none.
    p.g(['checkout', '-q', '-b', 'feat']);
    p.commit('z.txt', 'chore: z');
    for (const c of ['git push origin feat:main', 'git push origin HEAD:main', 'git push origin refs/heads/feat:refs/heads/main']) {
      const h = (await p.hook(c));
      expect(h?.permissionDecision, c).toBe('ask');
      expect(h.permissionDecisionReason, c).toContain('push-check has no verdict for main');
    }
    expect((await p.hook('git push origin feat:main', { agent_type: 'general-purpose', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    expect((await p.hook('git push origin main'))).toBeNull();
    p.g(['checkout', '-q', 'main']);
    // M2: a commit (or any ref move) earlier in the same line ships a tip push-check never read.
    const m = (await p.hook('git commit --allow-empty -m x && git push origin main'));
    expect(m?.permissionDecision).toBe('ask');
    expect(m.permissionDecisionReason).toContain('`git commit` earlier in the same line');
    expect((await p.hook('git status && git push origin main'))).toBeNull();
    // M3: the first-push skip is the main session's; an agent that removed the tracking ref is denied.
    p.g(['update-ref', '-d', 'refs/remotes/origin/main']);
    expect((await p.hook('git push origin main'))).toBeNull();
    const a = (await p.hook('git push origin main', { agent_type: 'general-purpose', agent_id: 'a1' }));
    expect(a?.permissionDecision).toBe('deny');
    expect(a.permissionDecisionReason).toContain('no origin/main tracking ref');
  }, 240_000);
  it('pcv fix round 2: a source is the base by name only; an agent pushes the base alone or after reads', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.queueMerge('A-1');
    const green = p.g(['rev-parse', 'main']).trim();
    // refs/x on main's tip, branch x on a commit push-check never read: git push sends refs/heads/x.
    p.g(['checkout', '-q', '-b', 'x']);
    p.commit('w.txt', 'chore: w');
    p.g(['checkout', '-q', 'main']);
    p.g(['update-ref', 'refs/x', green]);
    const h = (await p.hook('git push origin x:main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('the push sends x');
    expect((await p.hook('git push origin HEAD:main'))).toBeNull();
    expect((await p.hook('git push origin refs/heads/main'))).toBeNull();
    const agent = { agent_type: 'general-purpose', agent_id: 'a1' };
    expect((await p.hook('git push origin main', agent))).toBeNull();
    expect((await p.hook('git status && git push origin main', agent))).toBeNull();
    const r = (await p.hook('npm run release && git push origin main', agent));
    expect(r?.permissionDecision).toBe('deny');
    expect(r.permissionDecisionReason).toContain('`npm` runs earlier in the same line');
    // The main session keeps the ref rule only: a script before the push is the owner's call.
    expect((await p.hook('npm run release && git push origin main'))).toBeNull();
  }, 240_000);
  it('FR-19: a tag on a commit the remote base has asks; on an unpushed commit, or as a branch name too, it is denied', async () => {
    // Q-U2: push.otherBranches "deny" pins the branch deny (the default "ask" would ask for those two as branch pushes).
    const p = project({ minTasks: 0, tagAsk: true, otherBranches: 'deny' });
    p.g(['tag', 'v1']);
    const h = (await p.hook('git push origin v1'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('tag v1');
    expect((await p.hook('git push origin v1', { agent_type: 'track', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    p.commit('y.txt', 'chore: y');
    p.g(['tag', 'v2']);
    expect((await p.hook('git push origin v2'))?.permissionDecision).toBe('deny');
    p.g(['branch', 'v1']);
    expect((await p.hook('git push origin v1'))?.permissionDecision).toBe('deny');
  }, 240_000);
  // PUSH-WORD-ONLY-1: the main session's CI proof push to a batch/ branch is a push: without the owner's "push" one deny
  // line (never a dialog); with the word it goes on and the use is recorded as the chat word's.
  it('PUSH-WORD-ONLY-1: a batch/ proof push without the owner\'s word is one deny line; with the word it goes on', async () => {
    const p = project({ minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'] });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const proof = `git push origin ${tip}:refs/heads/batch/x`;
    const refused = await p.hook(proof);
    expect(refused?.permissionDecision).toBe('deny');
    expect(refused?.permissionDecisionReason).toMatch(/^push-guard: a push to a batch\/ branch is a push, and only the owner's "push" starts one \(no chat transcript to read\)\. Nothing was pushed\./);
    expect(refused?.permissionDecisionReason).not.toMatch(/\n/);
    // A newer owner line after the word: still refused.
    ownerWord(p);
    const transcript = path.join(p.root, 'transcripts', 'session.jsonl');
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: 'u-later', timestamp: new Date().toISOString(), message: { role: 'user', content: 'As recommend' } })}\n`);
    expect((await p.hook(proof, { transcript_path: transcript }))?.permissionDecisionReason).toMatch(/a newer message of yours came after it/);
    // The owner's "push" as the newest line: no deny, no question; the chat word line goes along.
    fs.writeFileSync(transcript, '');
    ownerWord(p);
    const ok = await p.hook(proof, { transcript_path: transcript });
    expect(ok?.permissionDecision ?? 'allow').toBe('allow');
    expect(ok?.additionalContext ?? '').toContain('I pushed on your chat word "push"');
    // A track never gets there: its push is denied as before, with or without the word.
    expect((await p.hook(proof, { transcript_path: transcript, agent_type: 'track' }))?.permissionDecision).toBe('deny');
  }, 240_000);
  it('PUSH-WORD-ONLY-1: CI proof off, a push of main and batch/ together, and a batch/ the owner allows (push.allowBranches)', async () => {
    // The CI proof off: no proof branches, so the batch/ push is another branch's question, as before.
    const off = project({ minTasks: 0 });
    off.queueMerge('A-1');
    const offTip = off.g(['rev-parse', 'main']);
    const plain = await off.hook(`git push origin ${offTip}:refs/heads/batch/x`);
    expect(plain?.permissionDecision).toBe('ask');
    expect(plain?.permissionDecisionReason).not.toMatch(/only the owner's "push" starts one/);
    // main and batch/ in one line without the word: the batch/ part denies the whole line.
    const p = project({ minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'] });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const mixed = await p.hook(`git push origin main ${tip}:refs/heads/batch/x`);
    expect(mixed?.permissionDecision).toBe('deny');
    expect(mixed?.permissionDecisionReason).toMatch(/only the owner's "push" starts one/);
    // push.allowBranches covers batch/*: the owner's own allowance, so no word check on it.
    const allowed = project({ minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'], allowBranches: ['batch/*'] });
    allowed.queueMerge('A-1');
    const allowedTip = allowed.g(['rev-parse', 'main']);
    expect((await allowed.hook(`git push origin ${allowedTip}:refs/heads/batch/x`))?.permissionDecisionReason ?? '').not.toMatch(/only the owner's "push" starts one/);
  }, 240_000);
  it('nothing to push, or no remote ref: no question (fails open)', async () => {
    const p = project({ minTasks: 5 });
    expect((await p.hook('git push origin main'))).toBeNull();
    p.g(['update-ref', '-d', 'refs/remotes/origin/main']);
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
  }, 240_000);
});

describe('push-check batch status', { concurrent: true, timeout: 240_000 }, () => {
  it('NOT YET and READY lines, and the batch in --json', async () => {
    // LARGE is at 50 merged tasks (fixed since SETTINGS-CUT-B); the unit test above covers it.
    const p = project({ mode: 'threshold', minTasks: 2 });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.code).toBe(0);
    expect(c.out).toMatch(/Batch: 1 merged task\(s\) \/ 3 commit\(s\) unpushed, oldest .* old; base not checked at this tip/);
    expect(c.out).toContain('Verdict: NOT YET (1 of 2 merged tasks).');
    expect(c.out).toContain('Push mode threshold: push when the verdict below is READY or LARGE, never BLOCKED.');
    p.queueMerge('A-2');
    expect((await p.pushCheck()).out).toContain('Verdict: READY (2 of 2 merged tasks).');
    const j = JSON.parse((await p.pushCheck('--json')).out);
    expect(j.batch).toMatchObject({ mode: 'threshold', task_count: 2, tasks: ['A-1', 'A-2'], verdict: 'READY', base_health: 'unknown' });
  }, 240_000);
  // FEEDBACK #68: BLOCKED only by a missing full gate names the one command that runs it (and pushes nothing); NOT YET
  // only by the batch size says the owner's word overrides it. Always on since SETTINGS-CUT-B (push.nextStep is retired).
  it('#68: the Next line after BLOCKED (missing full gate) and NOT YET (batch size), and in --json', async () => {
    const p = project({ minTasks: 2 }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).toContain('Next: ravenseat gates --full in the main checkout (runs the full gate on the tip, pushes nothing), then ravenseat push-check again.');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.next_step).toContain('ravenseat gates --full');
    expect((await p.gates(['--full'])).status).toBe(0);
    c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: NOT YET (1 of 2 merged tasks).');
    // PUSH-WORD-ONLY-1: no owner word in the chat, so no push step.
    expect(c.out).not.toMatch(/push now|git push/);
    ownerWord(p);
    expect((await p.pushCheck()).out).toContain(
      'Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (1 of 2): push now; the full gate proof above still applies.',
    );
  }, 240_000);
  it('BLOCKED without a green full gate from ravenseat on the tip, READY after ravenseat gates --full in the main checkout', async () => {
    const p = project({ mode: 'threshold', minTasks: 1 }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.out).toContain('full gate not run on this tip');
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // The track's own run in a linked worktree (where agent worktrees live) is not evidence.
    const wt = path.join(p.dir, '.claude', 'worktrees', 'wt');
    p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
    expect((await p.gates(['--full'], wt)).status).toBe(0);
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect((await p.gates(['--full'])).status).toBe(0);
    c = (await p.pushCheck());
    expect(c.out).toContain('full gate GREEN');
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.full_gate).toBe('green');
  }, 240_000);
  it('PUSH-PROOF-CMD-1: with the CI proof on and no proof, one ready push command to the next free batch/ name on the remote; push-check never pushes, and --push is refused', async () => {
    const p = project({ minTasks: 1, ciProof: true, ciProofWorkflows: ['CI'] }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    // gh stand-in: no CI runs at all, so the tip has no proof (never the real gh).
    const gh = path.join(p.root, 'gh-none.mjs');
    fs.writeFileSync(gh, "export default () => ({ code: 0, out: '[]' });\n");
    p.env.QUEUE_CI_GH = gh;
    // Batch branches already on the (local, bare) remote today: 1 and 3, so the next free one is 4.
    const day = new Date().toISOString().slice(0, 10);
    const bare = path.join(p.root, 'remote.git');
    for (const n of [1, 3]) p.g(['branch', `batch/${day}-${n}`, 'main'], {}, bare);
    const heads = () => p.g(['for-each-ref', '--format=%(refname)', 'refs/heads/'], {}, bare);
    const before = heads();
    // PUSH-WORD-ONLY-1: without the owner's word, the state only: no push command.
    const quiet = await p.pushCheck();
    expect(quiet.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(quiet.out).not.toMatch(/git push|Next: push/);
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.proof_push).toBeUndefined();
    ownerWord(p);
    const c = await p.pushCheck();
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    const pushes = c.out.match(/git push \S+ \S+:refs\/heads\/[^\s;]+/g) ?? [];
    expect(pushes).toEqual([`git push origin ${tip}:refs/heads/batch/${day}-4`]);
    expect(c.out).toContain(`ravenseat push-check --watch-ci ${tip} (run_in_background)`);
    const j = JSON.parse((await p.pushCheck('--json')).out);
    expect(j.batch.proof_push).toEqual({ branch: `batch/${day}-4`, free: true, command: pushes[0], watch: `ravenseat push-check --watch-ci ${tip}` });
    // Read only: the remote has the same branches after both runs, the new name included nowhere.
    expect(heads()).toBe(before);
    // Asked to push, push-check refuses and still pushes nothing.
    // Fix round 1 M1: each flag that asks for a push (and a --push=value) is refused the same way.
    for (const flag of ['--push', '--run', '--execute', '--yes', '--go', '--push=1']) {
      const asked = await p.pushCheck(flag);
      expect(asked.code, flag).toBe(1);
      expect(asked.out, flag).toContain('push-check: refused: push-check never pushes');
    }
    expect(heads()).toBe(before);
  }, 240_000);
  it('DP-5: a green CI run on exactly the tip is the full proof for push-check and the push guard; pending, another sha or off is not', async () => {
    const { p, tip, runs, calls, callList, agent } = ciProject();
    // PUSH-WORD-ONLY-1: the owner said "push", so push-check prints the proof push command below.
    ownerWord(p);

    // Pending: no proof, today's verdict, with one line saying why; the guard asks the main session and denies an agent.
    runs({ status: 'in_progress', conclusion: '' });
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // PUSH-PROOF-CMD-1 acceptance 4: the remote's heads could not be read (QUEUE_REMOTE_HEADS absent): the placeholder.
    expect(c.out).toContain(`git push origin ${tip}:refs/heads/batch/${new Date().toISOString().slice(0, 10)}-<n>;`);
    expect(c.out).toContain('the remote could not be read, so pick a free <n> first');
    expect(c.out).toContain(`CI proof: not counted (CI on ${tip.slice(0, 12)} is not done (in_progress)). It only counts runs that already finished on exactly ${tip.slice(0, 8)}`);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    // A green run, but for another commit: no proof either.
    runs({ headSha: p.g(['rev-parse', 'main~1']) });
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');

    // Green on exactly the tip: READY by the CI proof, and the guard reads the same verdict through pushProof.
    runs();
    c = (await p.pushCheck());
    expect(c.out).toContain(`full gate by CI proof: CI GREEN at ${tip.slice(0, 7)} (CI), a run that already finished on exactly this commit`);
    expect(c.out).toContain('push-check never waits for CI');
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch).toMatchObject({ full_gate: 'green', full_gate_proof: 'ci', ci_runs: [{ name: 'CI', id: 5 }] });
    expect((await p.hook('git push origin main'))).toBeNull();
    expect((await p.hook('git push origin main', agent))).toBeNull();
    // Fix round 1 L1: every call names the push remote's repo.
    expect(callList().every((a: string[]) => a.slice(-2).join(' ') === '--repo github.com/acme/app')).toBe(true);

    // Off (the default): gh is never asked, and the tip needs the local full gate again.
    const cfgFile = String(p.env.QUEUE_CONFIG);
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, push: { ...cfg.push, ciProof: false } }));
    const before = calls();
    c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).not.toContain('CI proof');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    expect(calls()).toBe(before);
  }, 240_000);
  /**
   * dp1 r2 #3: a stand-in quick gate that reads the test files under src/__tests__ (fixtures aside) and prints vitest's
   * per-file lines: FAIL for a file that still holds "stale", a check mark otherwise, then the summary (3 tests in all).
   */
  const RUN_TESTS = [
    "import fs from 'node:fs';",
    "const dir = 'src/__tests__';",
    "const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.test.ts')).map((f) => `${dir}/${f}`) : [];",
    "const bad = files.filter((f) => fs.readFileSync(f, 'utf8').includes('stale'));",
    "for (const f of files) console.log(bad.includes(f) ? ` \\u276f ${f} (1 test | 1 failed) 1ms\\n FAIL  ${f} > x` : ` \\u2713 ${f} (1 test) 1ms`);",
    "if (bad.length) { console.log(` Test Files  ${bad.length} failed | ${files.length - bad.length} passed (${files.length})`); process.exit(1); }",
    "console.log(` Test Files  ${files.length} passed (${files.length})`);",
    "console.log('      Tests  3 passed (3)');",
  ].join('\n') + '\n';
  /** A project whose quick gate is RUN_TESTS (or QUICK) and whose full gate is green; A = the full-green tip. */
  async function deltaProject(quick = 'node run-tests.mjs') {
    const p = project({ minTasks: 1 }, { extra: { gates: { quick: [quick], full: ['node -e "process.exit(0)"'] } } });
    fs.writeFileSync(path.join(p.dir, 'run-tests.mjs'), RUN_TESTS);
    p.g(['add', '--', 'run-tests.mjs']);
    p.g(['commit', '-q', '-m', 'the test runner']);
    p.queueMerge('A-1');
    expect((await p.gates(['--full'])).status).toBe(0);
    fs.mkdirSync(path.join(p.dir, 'src', '__tests__', 'fixtures'), { recursive: true });
    return { ...p, A: p.g(['rev-parse', 'main']) };
  }
  it('DP-1: only a test changed since a green full run: gates --delta proves the tip, push-check and the guard say what', async () => {
    const p = await deltaProject();
    const T = p.commit('src/__tests__/a.test.ts', 'test: a stale expectation');
    // dp1 r1 #9: only the delta run is missing, and both the push check and the guard say so.
    const before = (await p.pushCheck()).out;
    expect(before).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(before).toContain(`only tests and docs changed since the full run on ${p.A.slice(0, 7)}: run ravenseat gates --delta in the main checkout`);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toMatch(/ravenseat gates --delta/);
    const d = (await p.gates(['--delta']));
    expect(d.stdout).toContain(`DELTA: base ${p.A.slice(0, 12)} has a green full gate run (1 commit(s) back); since then 1 test file(s), 0 doc(s)`);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`);
    expect(d.status).toBe(0);
    const words = `full gate by delta proof: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`;
    const c = (await p.pushCheck());
    expect(c.out).toContain(words);
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch).toMatchObject({ full_gate: 'green', full_gate_proof: 'delta', delta_base: p.A, delta_tests: 3 });
    // The push guard reads the same verdict: no question about the full gate.
    expect((await p.hook('git push origin main'))).toBeNull();
    // A track's own run (a linked worktree, no --evidence) refuses: it would prove nothing.
    const wt = path.join(p.dir, '.claude', 'worktrees', 'wt');
    p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
    const own = (await p.gates(['--delta'], wt));
    expect(own.status).toBe(2);
    expect(own.stdout).toMatch(/main checkout/);
    // gates.deltaProof false: the push check needs a full run on the tip again.
    const cfgFile = String(p.env.QUEUE_CONFIG);
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, gates: { ...cfg.gates, deltaProof: false } }));
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  }, 240_000);
  it('DP-1: a fixture named like a test, a source change and a forged delta entry never count', async () => {
    const p = await deltaProject();
    // The faked class: a fixture under __tests__/fixtures named like a test.
    const T = p.commit('src/__tests__/fixtures/b.test.ts', 'test: looks like a test');
    const d = (await p.gates(['--delta']));
    expect(d.status).toBe(1);
    expect(d.stdout).toMatch(/DELTA NOT POSSIBLE: .*fixture/);
    // A forged green delta entry for the tip, as the orchestrator would write it: git's diff still decides.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const cfg = JSON.parse(fs.readFileSync(String(p.env.QUEUE_CONFIG), 'utf8'));
    const forged = GE.entry({ kind: 'delta', sha: T, base: p.A, clean: true, cleanAfter: true, exit: 0, gates: cfg.gates.quick, testsSeen: 3, setupHash: GE.setupHash(cfg.gates) });
    GE.append(GE.storeFile(p.data), forged);
    const c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).toMatch(/Delta proof: not counted \(more than tests and docs changed since .*fixture/);
    expect((await p.hook('git push origin main'))?.permissionDecision).toBe('ask');
    // A source change: refused the same way.
    p.commit('src/app.js', 'feat: code');
    expect((await p.gates(['--delta'])).stdout).toMatch(/DELTA NOT POSSIBLE: .*src\/app\.js: cannot place/);
  }, 240_000);
  it('DP-4: a full run says the median of the last green full runs and prints one "still running" line per minute', async () => {
    const SLOW = 'node -e "setTimeout(() => {}, 1600)"';
    // The silent 1.6 s command is 16 test "minutes": GATE-WD's no-progress watchdog (gates.noProgressMin, same minute)
    // would stop it as STALLED, so it is off here; this test is about the progress lines. SLEEPS-1: a 0.1 s minute and
    // a 1.6 s command (was 0.2 s and 2.6 s), the same 0.6 s past the 10-minute line.
    const p = project({ minTasks: 1 }, { extra: { gates: { quick: [SLOW], full: [SLOW], noProgressMin: 0 } } });
    const row = (kind: string, sec: number, exit = 0) => JSON.stringify({ time: 't', event: 'gate', kind, gates: [SLOW], failed: [], duration_s: sec, ok: exit === 0, exit });
    fs.writeFileSync(path.join(p.data, 'times.jsonl'), [row('full', 600), row('full', 1200), row('full', 1800), row('full', 30, 1), row('quick', 5)].join('\n') + '\n');
    // A "minute" of 0.1 s (QUEUE_GATE_MINUTE_MS, for tests only).
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnAsync(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args], { env: { ...p.env, QUEUE_GATE_MINUTE_MS: '100', ...env }, cwd: p.dir });
    const full = await run(['--full']);
    expect(full.status).toBe(0);
    expect(full.stdout).toContain('Last full runs: median 20 min (the last 3 green full run(s) in the time log).');
    // dp1 r1 #14: stdout is not a terminal here (as in an agent's transcript), so one line per 5 minutes, even in the
    // main checkout: 5 and 10, never 1.
    expect(full.stdout).toMatch(/still running, 5 min: node -e/);
    expect(full.stdout).toMatch(/still running, 10 min: node -e/);
    expect(full.stdout).not.toMatch(/still running, 1 min/);
    // A quick run: the progress lines, but no median line (that is for the full run).
    const quick = await run(['--quick']);
    expect(quick.stdout).toMatch(/still running, 5 min/);
    expect(quick.stdout).not.toContain('Last full runs');
    // gates.progress is retired (SETTINGS-CUT-B): the lines are always on, so there is no off case to run.
  }, 240_000);
  it('dp1 r1 #8: a red full run records its failing test files; a delta that changed exactly those proves the tip', async () => {
    const redProject = async () => {
      const p = project({ minTasks: 1 }, { extra: { gates: { quick: ['node run-tests.mjs'], full: ['npm test'] } } });
      fs.writeFileSync(path.join(p.dir, 'run-tests.mjs'), RUN_TESTS);
      // dp1 r2 #2: failing files are recorded only for a plain vitest run, here `npm test` -> `vitest run`, with a stand-in
      // vitest in node_modules/.bin (ignored by git) that runs full.mjs.
      fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test: 'vitest run' } }));
      fs.writeFileSync(path.join(p.dir, '.gitignore'), 'node_modules/\n');
      const bin = path.join(p.dir, 'node_modules', '.bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'vitest'), '#!/bin/sh\nexec node "$(dirname "$0")/../../full.mjs" "$@"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'vitest.cmd'), '@node "%~dp0\\..\\..\\full.mjs" %*\r\n');
      // The "full suite": red with a vitest-like FAIL line while a.test.ts holds a stale expectation.
      fs.writeFileSync(
        path.join(p.dir, 'full.mjs'),
        [
          "import fs from 'node:fs';",
          "const t = fs.readFileSync('src/__tests__/a.test.ts', 'utf8');",
          "if (t.includes('stale')) { console.log(' \\u276f src/__tests__/a.test.ts (2 tests | 1 failed) 3ms'); console.log(' FAIL  src/__tests__/a.test.ts > x > y'); console.log(' Test Files  1 failed | 1 passed (2)'); process.exit(1); }",
          "console.log(' Test Files  2 passed (2)');",
        ].join('\n') + '\n',
      );
      fs.mkdirSync(path.join(p.dir, 'src', '__tests__'), { recursive: true });
      fs.writeFileSync(path.join(p.dir, 'src', '__tests__', 'a.test.ts'), 'stale\n');
      p.g(['add', '--', 'run-tests.mjs', 'full.mjs', 'src/__tests__/a.test.ts', 'package.json', '.gitignore']);
      p.g(['commit', '-q', '-m', 'the runners and a stale test']);
      p.queueMerge('A-1');
      expect((await p.gates(['--full'])).status).toBe(1);
      const A = p.g(['rev-parse', 'main']);
      const store = JSON.parse(fs.readFileSync(path.join(p.data, 'gate-evidence.json'), 'utf8'));
      expect(store.entries.at(-1)).toMatchObject({ kind: 'full', ok: false, failing_files: ['src/__tests__/a.test.ts'] });
      return { ...p, A };
    };
    const p = await redProject();
    fs.writeFileSync(path.join(p.dir, 'src', '__tests__', 'a.test.ts'), 'fixed\n');
    p.g(['commit', '-q', '-am', 'test: the stale expectation']);
    const T = p.g(['rev-parse', 'HEAD']);
    const d = (await p.gates(['--delta']));
    expect(d.stdout).toContain(`DELTA: base ${p.A.slice(0, 12)} has a red full gate run (1 commit(s) back) whose 1 failing test file(s) all changed since`);
    const words = `full RED at ${p.A.slice(0, 7)} only in 1 test file(s) changed since, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`;
    expect(d.stdout).toContain(`DELTA GREEN: ${words}`);
    expect(d.status).toBe(0);
    expect((await p.pushCheck()).out).toContain(`full gate by delta proof: ${words}`);
    // dp1 r2 #3: the failing file changed but is still stale: the quick gate reads it and is red, so nothing is proven.
    const s = await redProject();
    fs.writeFileSync(path.join(s.dir, 'src', '__tests__', 'a.test.ts'), 'stale again\n');
    s.g(['commit', '-q', '-am', 'test: still stale']);
    const still = (await s.gates(['--delta']));
    expect(still.status).toBe(1);
    expect((await s.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // The failing file did not change (another test did): not possible, with the file named.
    const q = await redProject();
    q.commit('src/__tests__/b.test.ts', 'test: another one');
    const n = (await q.gates(['--delta']));
    expect(n.status).toBe(1);
    expect(n.stdout).toMatch(/DELTA NOT POSSIBLE: .*not every failing test file changed since \(src\/__tests__\/a\.test\.ts\)/);
  }, 240_000);
  it('dp1 item 15: only root docs changed since a green full run: READY with no delta run; gates --delta runs the quick gates', async () => {
    const p = await deltaProject();
    p.commit('README.md', 'docs: readme');
    const words = `full gate by delta proof: full GREEN at ${p.A.slice(0, 7)}, only docs since (no tests to run)`;
    const c = (await p.pushCheck());
    expect(c.out).toContain(words);
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect((await p.hook('git push origin main'))).toBeNull();
    // gates --delta still runs the quick gates (lint in a real project) and is green with no test to run.
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only docs since (no tests to run)`);
  }, 240_000);
  it('dp1 r1 #13: the quick gate of a delta run gets QUEUE_GATE_BASE = the proven base A', async () => {
    const seen = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gate-base-')), 'base.txt').replace(/\\/g, '/');
    const p = await deltaProject(`node -e "require('fs').writeFileSync('${seen}', process.env.QUEUE_GATE_BASE || 'none')" && node run-tests.mjs`);
    p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toBe(p.A);
  }, 240_000);
  it('base1: a targeted quick gate (`--changed {base}`) gets the proven base A in its text and proves the tip; 0 tests found is no proof', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-base1-')).replace(/\\/g, '/');
    const seen = `${dir}/args.txt`;
    fs.writeFileSync(`${dir}/args.cjs`, "require('node:fs').writeFileSync(process.argv[2], process.argv.slice(3).join(' '));");
    fs.writeFileSync(`${dir}/none.cjs`, "console.log('No test files found, exiting with code 0');");
    const p = await deltaProject(`node ${dir}/args.cjs ${seen} --changed {base} && node run-tests.mjs`);
    const T = p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toBe(`--changed ${p.A}`);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`);
    // vitest --changed with --passWithNoTests found nothing: green exit, but none of the changed tests ran.
    const none = await deltaProject(`node ${dir}/none.cjs --changed {base} --passWithNoTests`);
    none.commit('src/__tests__/a.test.ts', 'test: a');
    const r = (await none.gates(['--delta']));
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/DELTA NOT PROVEN: no tests ran \(the targeted quick gate found no test related to the change since \w{7}; --passWithNoTests/);
  }, 240_000);
  it('DP-1: a delta run that writes into the tree, or runs no tests, is not proven', async () => {
    const p = await deltaProject(`node -e "require('fs').writeFileSync('left-behind.txt','x'); console.log('Tests  3 passed (3)')"`);
    p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status).toBe(1);
    expect(d.stdout).toMatch(/DELTA NOT PROVEN: the run changed the working tree/);
    expect((await p.pushCheck()).out).toMatch(/Delta proof: not counted \(the delta run on \w+ is red\)/);
    const none = await deltaProject('node -e "process.exit(0)"');
    none.commit('src/__tests__/a.test.ts', 'test: a');
    const r = (await none.gates(['--delta']));
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/DELTA NOT PROVEN: no tests ran/);
    // dp1 r2 #3: a fixed count that never names the changed test proves nothing.
    const count = await deltaProject(`node -e "console.log(' Test Files  1 passed (1)'); console.log('      Tests  3 passed (3)')"`);
    count.commit('src/__tests__/a.test.ts', 'test: a');
    const c = (await count.gates(['--delta']));
    expect(c.status).toBe(1);
    expect(c.stdout).toMatch(/DELTA NOT PROVEN: the quick gate did not show that it ran src\/__tests__\/a\.test\.ts/);
    expect((await count.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  }, 240_000);
  it('BLOCKED on a red base and on external commits; owner mode keeps the owner rule', async () => {
    const p = project({ minTasks: 1 }, { red: true });
    p.queueMerge('A-1');
    p.markHealth();
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (base is red at');
    expect(c.out).toContain('Push only when the owner has said "push".');
    const q = project({ minTasks: 1 });
    q.queueMerge('A-1');
    q.commit('x.txt', 'docs: from another session');
    c = (await q.pushCheck());
    expect(c.code).toBe(0);
    expect(c.out).toContain('1 commit(s) outside the queue go along with the next push');
    expect(c.out).not.toContain('BLOCKED');
    const t = project({ minTasks: 1, mode: 'threshold' });
    t.queueMerge('A-1');
    t.commit('x.txt', 'docs: from another session');
    c = (await t.pushCheck());
    expect(c.code).toBe(2);
    expect(c.out).toContain('Verdict: BLOCKED (1 external commit(s): ask the owner first).');
  }, 240_000);
});

// IN-20 FL-4: after a merge and in the pulse, one quiet line on what is held, once per new base tip, never a question.
describe('the held-push line (IN-20 FL-4)', { concurrent: true, timeout: 240_000 }, () => {
  it('heldLine: the count and the base in owner mode; nothing for 0 commits or threshold mode', async () => {
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: {} })).toBe('3 commits held on main, not pushed');
    expect(PB.heldLine({ commits: 1, base: 'main', cfg: {} })).toBe('1 commit held on main, not pushed');
    expect(PB.heldLine({ commits: 0, base: 'main', cfg: {} })).toBeNull();
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: { push: { mode: 'threshold' } } })).toBeNull();
    // SETTINGS-CUT-B: push.heldLine is retired, so a leftover false changes nothing.
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: { push: { heldLine: false } } })).toContain('3 commits held');
  });

  it('orchestrator pulse prints it once per new tip, never as a question', async () => {
    const p = project({ minTasks: 5 });
    const pulse = async () =>
      (await spawnAsync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'orchestrator', 'pulse', '--session', 't'], {
        env: { ...p.env, DISABLE_UPDATES: '1' }, cwd: p.dir,
      })).stdout;
    p.queueMerge('A-1');
    const first = (await pulse());
    expect(first).toContain('3 commits held on main, not pushed');
    expect(first).not.toMatch(/when ready|git push/);
    expect(first).not.toMatch(/held on main.*\?/);
    // The same tip: said once, not again every round.
    expect((await pulse())).not.toContain('held on main');
    p.queueMerge('A-2');
    expect((await pulse())).toContain('6 commits held on main');
  }, 240_000);

  it('the settings: ownerQuestions.reminder ladder|full|off is a row and a docs table row; push.heldLine is retired', async () => {
    const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
    const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    expect(QC.STANDARD.ownerQuestions.reminder).toBe('ladder');
    expect('heldLine' in QC.STANDARD.push).toBe(false);
    expect(R.rowFor('ownerQuestions.reminder')?.choices).toEqual(['ladder', 'full', 'off']);
    expect(R.rowFor('push.heldLine')).toBeFalsy();
    expect(QC.RETIRED_SETTINGS['push.heldLine']).toBe('on');
    const doc = fs.readFileSync(path.resolve(ORCH, '..', '..', 'docs', 'queue', 'configuration.md'), 'utf8');
    expect(doc).toMatch(/^\| `ownerQuestions\.reminder` \| `ladder` \|/m);
    expect(doc).not.toMatch(/^\| `push\.heldLine` \|/m);
  });
});

describe('the workflow scan (ravenseat doctor ci-cost)', { concurrent: true, timeout: 240_000 }, () => {
  it('push trigger, concurrency, path filter', async () => {
    const full = [
      'name: ci',
      'on:',
      '  push:',
      '    branches: [main]',
      '    paths-ignore:',
      "      - 'docs/**'",
      'concurrency:',
      '  group: ci-${{ github.ref }}',
      '  cancel-in-progress: true',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
    ].join('\n');
    expect(PB.workflowCost(full)).toEqual({ push: true, concurrency: true, pathFilter: true });
    expect(PB.workflowCost('on: [push, pull_request]\njobs: {}\n')).toEqual({ push: true, concurrency: false, pathFilter: false });
    expect(PB.workflowCost('on: push\n')).toMatchObject({ push: true });
    expect(PB.workflowCost('on:\n  - push\n')).toMatchObject({ push: true });
    expect(PB.workflowCost('on:\r\n  push:\r\n    paths:\r\n      - src/**\r\n')).toMatchObject({ push: true, pathFilter: true });
    expect(PB.workflowCost('on:\n  pull_request:\n  workflow_dispatch:\njobs:\n  a:\n    steps:\n      - run: git push\n')).toMatchObject({ push: false });
    expect(PB.workflowCost('on: pull_request\n')).toMatchObject({ push: false });
    // An expression counts as set; false does not; a paths key under jobs is not a trigger filter.
    expect(PB.workflowCost('on: push\nconcurrency:\n  cancel-in-progress: ${{ github.ref != \'refs/heads/main\' }}\n').concurrency).toBe(true);
    expect(PB.workflowCost('on: push\nconcurrency:\n  cancel-in-progress: false\n').concurrency).toBe(false);
    expect(PB.workflowCost('on: push\njobs:\n  a:\n    paths:\n      - x\n').pathFilter).toBe(false);
  });
});

/**
 * DP-5: a project with push.ciProof on, one merged task, and a stand-in for gh (QUEUE_CI_GH): it logs each call and
 * answers with runs.json, as a module (push-check imports it) and as a script (the push guard runs it as a child
 * process with gh's 4 s limit); with hang.flag present the script never answers. Never the real gh. The remote's URL
 * is set to a GitHub one after the first push (gh gets --repo from it; nothing is pushed again here).
 */
function ciProject() {
  const p = project(
    { minTasks: 1, ciProof: true, ciProofWorkflows: ['CI'] },
    { extra: { gates: { full: ['node -e "process.exit(0)"'] }, agentGuard: { enabled: true, queueRules: false } } },
  );
  p.queueMerge('A-1');
  p.g(['remote', 'set-url', 'origin', 'https://github.com/acme/app.git']);
  const tip = p.g(['rev-parse', 'main']);
  const fake = path.join(p.root, 'fake-gh');
  fs.mkdirSync(fake);
  const runsFile = path.join(fake, 'runs.json');
  const callsFile = path.join(fake, 'calls.jsonl');
  const hangFile = path.join(fake, 'hang.flag');
  fs.writeFileSync(
    path.join(fake, 'gh.mjs'),
    [
      "import fs from 'node:fs';",
      `const answer = (args) => { fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n'); return { code: 0, out: fs.readFileSync(${JSON.stringify(runsFile)}, 'utf8') }; };`,
      'export default answer;',
      "if (String(process.argv[1] ?? '').endsWith('gh.mjs')) {",
      `  if (fs.existsSync(${JSON.stringify(hangFile)})) setInterval(() => {}, 1000);`,
      '  else { const r = answer(process.argv.slice(2)); process.stdout.write(r.out); process.exitCode = r.code; }',
      '}',
    ].join('\n'),
  );
  p.env.QUEUE_CI_GH = path.join(fake, 'gh.mjs');
  // PUSH-PROOF-CMD-1: the remote is a GitHub URL now, so push-check's ls-remote stands in with a file (absent: unread).
  p.env.QUEUE_REMOTE_HEADS = path.join(fake, 'heads.txt');
  const runs = (x: Record<string, unknown> = {}) =>
    fs.writeFileSync(
      runsFile,
      JSON.stringify([{ databaseId: 5, name: 'CI', workflowName: 'CI', workflowDatabaseId: 100, event: 'push', status: 'completed', conclusion: 'success', headSha: tip, ...x }]),
    );
  const callList = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const calls = () => callList().length;
  const hang = () => fs.writeFileSync(hangFile, '1');
  return { p, tip, runs, calls, callList, hang, agent: { agent_type: 'general-purpose', agent_id: 'a1' } };
}

// Not concurrent, so it runs after the concurrent describes above, on its own: it bounds the hook's wall time, which
// the tests running at the same time would stretch (TEST-HEAVY-1). ciProject is at the top level for it.
describe('push-check batch status: the gh time limit (alone)', { timeout: 240_000 }, () => {
  it('dp5 fix round 1 L3: a gh that hangs past the guard\'s 4 s limit is no proof: the main session is asked, an agent denied', async () => {
    const { p, runs, hang, agent } = ciProject();
    runs();
    hang();
    const started = Date.now();
    const h = (await p.hook('git push origin main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    // Each hook run waited for the limit, not for the stand-in (it never ends by itself), and stayed inside the 10 s.
    expect(Date.now() - started).toBeLessThan(2 * 10_000);
  }, 240_000);
});

// cicd-RV47 (QUOTEPATH-2 review light L1): the behaviour the GATE-23 source scan (tests/guards/gate-23.test.mjs) stands
// in for. A path with a non-ASCII letter comes back from a git path list as written through lib/queueGit.js makeGit (the
// runner readBatch uses, with core.quotepath=off), and C-quoted without it, so no path rule would match it.
describe('a non-ASCII file name in a git path list (GATE-23)', { timeout: 60_000 }, () => {
  it('makeGit lists it as written; git with core.quotepath on C-quotes it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-quotepath-'));
    temporary.push(dir);
    // No GIT_* variable of the outer run (a hook's GIT_DIR or GIT_INDEX_FILE would point git at another repo).
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_INDEX_FILE;
    delete env.GIT_WORK_TREE;
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'a\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const name = 'src/blåbær-ø.js';
    fs.writeFileSync(path.join(dir, name), 'b\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'two');
    const run = G.makeGit(dir);
    expect(String(run(['diff', '--name-only', 'HEAD~1', 'HEAD'])).split(/\r?\n/).filter(Boolean)).toEqual([name]);
    expect(String(run(['ls-files'])).split(/\r?\n/).filter(Boolean)).toContain(name);
    const quoted = git('-c', 'core.quotepath=on', 'diff', '--name-only', 'HEAD~1', 'HEAD').trim();
    expect(quoted).not.toBe(name);
    expect(quoted.startsWith('"')).toBe(true);
  });
});

// ---- GITFLOW-1: the Queue-Task trailer against a temporary repo -----------------------------------------------------
// (1) a queue merge made the way merge-track.mjs makes it carries the trailer and keeps its subject; (2) a one-parent
// commit with the trailer (a squash merge) is counted by the push batch and push-check's classification, found by undo
// (and reverted without -m 1) and named by bisect; (3) an old merge without the trailer is still found from its subject.
// The pure rules are in queueTaskTrailer.test.ts, undoMerge.test.ts and bisect.test.ts.
describe('the Queue-Task trailer in a temporary repo (GITFLOW-1)', { timeout: 240_000 }, () => {
  const UM = require('../../../../plugin/scripts/orchestrator/lib/undoMerge.js');
  const B = require('../../../../plugin/scripts/orchestrator/lib/bisect.js');
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  /** main pushed once, then: an old merge without the trailer (O-1), a merge-track merge (M-1), a squash commit (S-1). */
  function trailerRepo() {
    const r = makeRepo();
    const g = (args: string[]) => r.g(args);
    const write = (file: string) => {
      fs.writeFileSync(path.join(r.dir, file), `${file}\n`);
      g(['add', '--', file]);
    };
    const branchWork = (id: string) => {
      g(['checkout', '-q', '-B', `queue/${id}`, 'main']);
      write(`${id}.txt`);
      g(['commit', '-q', '-m', `feat: ${id}`]);
      g(['checkout', '-q', 'main']);
    };
    branchWork('O-1');
    g(['merge', '-q', '--no-ff', '--no-edit', 'queue/O-1']);
    branchWork('M-1');
    const message = PB.withTaskTrailer(BM.messageFor({ branch: 'queue/M-1' }, { into: 'main', config: {} }), 'M-1');
    g(['merge', '-q', '--no-ff', '-m', message, 'queue/M-1']);
    const merge = g(['rev-parse', 'HEAD']);
    write('S-1.txt');
    g(['commit', '-q', '-m', 'feat(api): the squashed work\n\nQueue-Task: S-1']);
    const squash = g(['rev-parse', 'HEAD']);
    return { ...r, merge, squash };
  }

  it('a queue merge carries the trailer with its subject unchanged; a squash commit and an old merge are found everywhere', async () => {
    const r = trailerRepo();

    // (1) The merge commit: subject unchanged, the trailer read by git's own trailer parser, two parents.
    expect(r.g(['log', '-1', '--format=%s', r.merge])).toBe("Merge branch 'queue/M-1'");
    expect(r.g(['log', '-1', `--format=${PB.TASK_TRAILER_FORMAT}`, r.merge])).toBe('M-1');
    expect(r.g(['rev-list', '--parents', '-n', '1', r.merge]).split(' ')).toHaveLength(3);

    // (2)+(3) The push batch counts all three tasks (the push guard and push-check read the same summarize).
    expect(r.read()?.tasks).toEqual(['O-1', 'M-1', 'S-1']);

    // push-check's classification (queueGit reads %B): the squash commit is queue work, not external.
    const git = G.makeGit(r.dir);
    const line = G.classify(git, G.readFirstParents(git, { from: 'origin/main', to: 'main' }), { from: 'origin/main' });
    const bySha = new Map(line.map((c: { sha: string }) => [c.sha, c]));
    expect(bySha.get(r.squash)).toMatchObject({ source: 'queue', queue_id: 'S-1' });
    expect(bySha.get(r.merge)).toMatchObject({ source: 'queue', queue_id: 'M-1' });
    expect(C.pushPlan(line).externalOnes).toEqual([]);

    // undo: the log in LOG_FORMAT finds all three; the squash commit is single and not refused.
    const rows = UM.parseLog(r.g(['log', '--first-parent', `--format=${UM.LOG_FORMAT}`, 'refs/heads/main']));
    const old = UM.findMerge({ id: 'O-1', rows, prefix: 'queue/' });
    expect(old).toMatchObject({ source: 'merge log', single: false });
    expect(rows[old.index].parents).toHaveLength(2);
    expect(UM.findMerge({ id: 'M-1', rows, prefix: 'queue/' })).toMatchObject({ sha: r.merge, single: false });
    const found = UM.findMerge({ id: 'S-1', rows, prefix: 'queue/' });
    expect(found).toMatchObject({ sha: r.squash, index: 0, single: true });
    const parents = rows[found.index].parents.length;
    expect(parents).toBe(1);
    const facts = {
      id: 'S-1', base: 'main', root: r.dir, head: 'main', dirty: [], inProgress: [], cutOff: false,
      status: 'done', found, inBase: true, parents, alreadyUndone: null,
    };
    expect(UM.refusal(facts)).toBeNull();
    // Without the trailer a one-parent commit is still refused (a fast-forward), as before.
    expect(UM.refusal({ ...facts, found: { ...found, single: false } })).toMatch(/not a merge commit/);

    // bisect names the task of each commit from the log line runBisect reads.
    const culprit = (sha: string) => {
      const f = r.g(['log', '-1', `--format=%H%x1f%P%x1f%s%x1f${PB.TASK_TRAILER_FORMAT}`, sha]).split('\x1f');
      return B.culpritOf({ sha, parents: f[1].trim().split(/\s+/).filter(Boolean), subject: f[2], trailer: f[3] ?? '' }, [], 'queue/')?.id ?? null;
    };
    expect(culprit(r.squash)).toBe('S-1');
    expect(culprit(r.merge)).toBe('M-1');
    expect(culprit(rows[old.index].sha)).toBe('O-1');

    // The revert of the squash commit: no -m 1 (git refuses -m on a non-merge), the file is gone afterwards.
    const args = UM.revertArgs(r.squash, parents);
    expect(args).not.toContain('-m');
    r.g(args);
    r.g(['commit', '-q', '-m', UM.commitMessage({ id: 'S-1', sha: r.squash, subject: 'feat(api): the squashed work', parents })]);
    expect(fs.existsSync(path.join(r.dir, 'S-1.txt'))).toBe(false);
    expect(fs.existsSync(path.join(r.dir, 'M-1.txt'))).toBe(true);
  });
});

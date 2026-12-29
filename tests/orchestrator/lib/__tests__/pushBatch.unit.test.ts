// =============================================================
// pushBatch.unit.test.ts: the batch push threshold (lib/pushBatch.js, config().push), the pure rules.
//
// Moved unchanged from pushBatch.test.ts (TEST-TOP-SLOW-1), so they run in the unit pool: no process, no git, no repo.
// Locks: the setup, each verdict (NOTHING, NOT YET, READY, LARGE, BLOCKED), the one next step, the CI proof push command,
// the push guard's "ask" below the threshold and on a red base (never deny, minTasks 0 turns the count question off,
// tracks are not asked), the held-push line, and the workflow scan `ravenseat doctor` uses.
// The parts against temporary repos, the hook and push-check end to end stay in pushBatch.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';
import { assess } from '../../../../plugin/scripts/orchestrator/lib/pushGuard';
import { pushVerdict, tracksData } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const HOUR = 3_600_000;
const SETUP = PB.pushSetup({});

// PUSH-DOCS-1: the owner's yes past a red check, read from the chat after the guard's own held line with the code.
describe('redYesCheck: the yes past a red check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-red-yes-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const TIP = 'abc1234'.padEnd(40, '0');
  const code = PB.redCode(TIP, 'base is red');
  const NOW = Date.parse('2026-12-28T12:00:00.000Z');
  const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  let n = 0;
  const says = (text: string, minutes: number) => ({ type: 'user', origin: { kind: 'human' }, uuid: `ry-${++n}`, timestamp: at(minutes), message: { role: 'user', content: text } });
  const asks = (text: string, minutes: number) => ({ type: 'assistant', uuid: `ry-${++n}`, timestamp: at(minutes), message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const hold = (minutes: number) => ({ type: 'user', uuid: `ry-${++n}`, timestamp: at(minutes), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: `PreToolUse:Bash hook error: Held (push-verdict): push-guard: push-check says BLOCKED for main. ${PB.redWay({ code, base: 'main', tip: TIP })}` }] } });
  const cfg = { baseBranch: 'main', remote: 'origin', push: { mode: 'owner' } };
  const check = (...rows: object[]) => {
    const file = path.join(dir, `${++n}.jsonl`);
    fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    return PB.redYesCheck({ cfg, transcript: file, code, tip: TIP, now: NOW });
  };
  const ASKED = 'The base check is red.\nPush main at abc1234 past the red check?';

  it('a plain yes to the question that names the push and the check counts, and so does a new order for the base', () => {
    for (const answer of ['yes', 'ja', 'push', 'yes, push']) expect(check(says('push', 20), hold(5), asks(ASKED, 4), says(answer, 3)), answer).toMatchObject({ ok: true, said: answer });
    for (const order of ['push', 'push main', 'ok, push main now', 'push main at abc1234', 'push main anyway'])
      expect(check(says('push', 20), hold(5), asks('The base check is red, so the push is held.', 4), says(order, 3)), order).toMatchObject({ ok: true });
  });
  it('a line about another branch or tag, a condition, or a yes to another question does not count', () => {
    for (const line of ['push side', 'push main and side', 'push tag v1.0.0', 'push the tag', 'push main when CI is green', 'do not push', 'push main at 7777777', 'no', 'later'])
      expect(check(says('push', 20), hold(5), asks(ASKED, 4), says(line, 3)), line).toEqual({ ok: false });
    for (const question of ['Shall I fix the red test?', 'The check is red.\nPush side at abc1234?', 'The check is red.\nPush main at 7777777?', 'Did you mean push of main at abc1234?', 'The check is red. Push main or fix it first?'])
      expect(check(says('push', 20), hold(5), asks(question, 4), says('yes', 3)), question).toEqual({ ok: false });
    expect(check(says('push', 20), hold(5), asks('The check is red.\nPush side at abc1234?', 4), says('push', 3))).toEqual({ ok: false });
  });
  it('too old, typed before the hold, a question back, no hold and no transcript do not count', () => {
    const day = 24 * 60;
    expect(check(hold(day + 10), asks(ASKED, day + 6), says('yes', day + 5))).toEqual({ ok: false });
    expect(check(hold(day), asks(ASKED, day - 4), says('yes', day - 5))).toMatchObject({ ok: true });
    expect(check(asks(ASKED, 7), says('yes', 6), hold(5))).toEqual({ ok: false });
    for (const back of ['yes?', 'push main?', 'what is red?']) expect(check(hold(5), asks(ASKED, 4), says(back, 3)), back).toEqual({ ok: false });
    expect(check(asks(ASKED, 4), says('yes', 3))).toEqual({ ok: false });
    for (const transcript of [null, '', path.join(dir, 'none.jsonl')]) expect(PB.redYesCheck({ cfg, transcript, code, tip: TIP, now: NOW })).toEqual({ ok: false });
  });
});

// PUSH-DOCS-1: what the owner's "push" line lets out to the base (null), or why not. Git is passed in.
describe('baseWordWhy: a word for the base', () => {
  const TIP = 'abc1234'.padEnd(40, '0');
  const git = (o: { heads?: string | null; at?: string | null; onBase?: boolean } = {}) => (args: string[]) =>
    args[0] === 'merge-base' ? (o.onBase === false ? null : '') : args.includes('--points-at') ? (o.at === undefined ? 'docs-fix' : o.at) : o.heads === undefined ? 'main\ndocs-fix' : o.heads;
  const why = (said: string, o: object = {}, src: string | null = null) => PB.baseWordWhy({ said, base: 'main', remote: 'origin', src, tip: TIP, git: git(o) });

  it('a bare word, a word that names the base, and one with other words count; one that names only another branch does not', () => {
    for (const said of ['push', 'ok, push it now', 'push main', 'push main and docs-fix', 'looks fine, push', 'push batch/ first']) expect(why(said), said).toBeNull();
    expect(why('push docs-fix')).toBe('that line names docs-fix, not main');
  });
  it('git that gives no answer holds: no list of branches, or no word that the commit is on the local base', () => {
    expect(why('push docs-fix', { heads: null })).toBe('git could not list the branches, and that line may name one');
    expect(why('push', { heads: null })).toBeNull(); // it names nothing
    expect(why('push', { onBase: false, at: null }, 'docs-fix')).toContain('abc1234 is not on the local main');
    for (const said of ['push docs-fix to main', 'push abc1234 to main']) expect(why(said, { onBase: false }, TIP), said).toBeNull();
  });
});

// rf1: a red full run with known failing files names them and the narrow next step, never a bare "run gates --full".
describe('fullGateText with failing test files (rf1)', () => {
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

describe('the setup', () => {
  it('defaults: mode owner, minTasks 10, warnTasks 50, no age rule', async () => {
    expect(PB.pushSetup({})).toEqual({ mode: 'owner', minTasks: 10, warnTasks: 50, localGate: false });
    // SETTINGS-CUT-B: warnTasks is fixed at 50 and maxAgeHours is gone; leftover values change nothing.
    expect(PB.pushSetup({ push: { mode: 'threshold', minTasks: 0, warnTasks: 5, maxAgeHours: 24 } })).toEqual({
      mode: 'threshold',
      minTasks: 0,
      warnTasks: 50,
      localGate: false,
    });
  });
  // PUSH-HOLDS-CUT-2: an old config with the retired switches loads, reports no problem and weakens nothing.
  it('push.ownerAsk, push.verdictAsk and push.fullGateAsk are retired: false in an old config is no problem and changes nothing', () => {
    const old = { ownerAsk: false, verdictAsk: false, fullGateAsk: false };
    expect(PB.setupProblems({ ...old, ownerAsk: 'yes' })).toEqual([]);
    for (const mode of ['owner', 'threshold', 'per-merge']) expect(PB.pushSetup({ push: { mode, ...old } }), mode).toEqual(PB.pushSetup({ push: { mode } }));
    const batch = fake(3);
    expect(PB.ownerQuestion({ cfg: { push: old }, batch, base: 'main' })).toBe(PB.ownerQuestion({ cfg: {}, batch, base: 'main' }));
    expect(PB.ownerQuestion({ cfg: { push: old }, batch, base: 'main' })).toMatch(/^push\.mode is owner: main at m0 goes to the remote only on your word/);
    expect(PB.ownerQuestion({ cfg: { push: { mode: 'threshold' } }, batch, base: 'main' })).toBeNull();
  });
  it('invalid values fall back to the defaults, and setupProblems names them', async () => {
    const bad = { mode: 'auto', minTasks: -1, warnTasks: 2.5, maxAgeHours: 0 };
    expect(PB.pushSetup({ push: bad })).toEqual({ ...PB.DEFAULTS, localGate: false });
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
describe('nextStep (#68)', () => {
  const tip = 'c'.repeat(40);
  const batch = { taskCount: 1, firstParent: 1, tip } as never;
  // A pre-push run is required here, so a missing full gate blocks (PUSH-HOLDS-CUT-2); not in mode owner (PUSH-DOCS-1).
  const SETUP = PB.pushSetup({ push: { mode: 'threshold', prepush: 'npm run prepush' } });
  const v = (x: object) => PB.batchVerdict({ batch, setup: SETUP, ...x });
  it('PUSH-HOLDS-CUT-2: a missing full gate that blocks nothing gives no gate step and no proof push, only the real blocks', () => {
    for (const mode of ['owner', 'threshold', 'per-merge']) {
      const setup = PB.pushSetup({ push: { mode } });
      const step = (x: object) => PB.nextStep({ verdict: PB.batchVerdict({ batch, setup, fullGate: 'missing', ...x }), batch, setup, fullGate: 'missing', pushWord: true, ...x } as never);
      for (const ciProof of [false, true]) {
        expect(String(step({ ciProof })), mode).not.toMatch(/gates --|batch\//);
        expect(step({ ciProof, health: 'red' }), mode).toBe('Next: clear the 1 block(s) the verdict names (it says how for each), then ravenseat push-check again.');
      }
    }
  });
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
    expect(PB.ciProofOn({ push: { ciProof: true, ciProofWorkflows: ['CI'] } })).toBe(true);
    expect(PB.ciProofOn({ push: { ciProof: true, ciProofWorkflows: [] } })).toBe(false);
    expect(PB.ciProofOn({})).toBe(false);
  });
  it('NOT YET: the owner word overrides the batch size, in both modes (printed only after the word, PUSH-WORD-ONLY-1)', async () => {
    expect(PB.nextStep({ verdict: v({}), batch, setup: SETUP })).toBeNull();
    const own = { ...SETUP, mode: 'owner' };
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: own }), batch, setup: own, pushWord: true })).toBe(
      'Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (1 of 10): push now.',
    );
    const th = SETUP;
    expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: th }), batch, setup: th, pushWord: true })).toBe(
      'Next: the orchestrator does not push by itself below minTasks (1 of 10). When the owner has said "push", their word overrides it: push now (the push guard lets it through on that word); the full gate proof above still applies.',
    );
    // With no required pre-push run a missing full gate blocks nothing, so neither line speaks of a gate proof.
    for (const mode of ['owner', 'threshold']) {
      const free = PB.pushSetup({ push: { mode } });
      expect(PB.nextStep({ verdict: PB.batchVerdict({ batch, setup: free }), batch, setup: free, pushWord: true }), mode).toMatch(/push now(?: \(the push guard lets it through on that word\))?\.$/);
    }
  });
});

// PUSH-PROOF-CMD-1: the CI proof push as one ready command, the next free batch/ name, and the push guard's view of it.
describe('the CI proof push command (PUSH-PROOF-CMD-1)', () => {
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

describe('the verdict', () => {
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
    const high = PB.pushSetup({ push: { mode: 'threshold', minTasks: 100 } });
    expect(PB.batchVerdict({ batch: fake(60), setup: high, now }).verdict).toBe('NOT_YET');
    expect(PB.guardQuestion({ batch: fake(60), setup: high, now })).toMatch(/^60 of 100/);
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
  it('BLOCKED on a red full gate; a missing one blocks only when a pre-push run is required (PUSH-HOLDS-CUT-2)', async () => {
    expect(PB.batchVerdict({ batch: fake(12), setup: SETUP, fullGate: 'missing', now }).verdict).toBe('READY');
    // PUSH-DOCS-1: in mode owner the owner's word decides, so it blocks nothing there.
    expect(PB.batchVerdict({ batch: fake(12), setup: PB.pushSetup({ push: { prepush: 'npm t' } }), fullGate: 'missing', now }).verdict).toBe('READY');
    expect(PB.batchVerdict({ batch: fake(12), setup: PB.pushSetup({ push: { mode: 'threshold', prepush: 'npm t' } }), fullGate: 'missing', now })).toMatchObject({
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
    // PUSH-HOLDS-CUT-2: a missing full gate blocks only with a required pre-push run, and never in mode owner (PUSH-DOCS-1).
    for (const mode of ['owner', 'threshold', 'per-merge']) {
      const s = PB.pushSetup({ push: { mode, prepush: 'npm t' } });
      expect(s, mode).toEqual({ mode, minTasks: 10, warnTasks: 50, localGate: true });
      expect(PB.batchVerdict({ batch: fake(12), setup: s, fullGate: 'missing', now }).verdict, mode).toBe(mode === 'owner' ? 'READY' : 'BLOCKED');
      expect(PB.batchVerdict({ batch: fake(12), setup: PB.pushSetup({ push: { mode, prepush: 'npm t', prepushRequired: false } }), fullGate: 'missing', now }).verdict, mode).toBe('READY');
    }
    // owner and threshold: the batch size still shows as NOT YET.
    for (const mode of ['owner', 'threshold']) expect(PB.batchVerdict({ batch: fake(4), setup: PB.pushSetup({ push: { mode } }), now }).verdict, mode).toBe('NOT_YET');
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
  it('FLOW-OWNWORDS-1: the threshold verdict calls your commit yours and names another author; the verdict is BLOCKED either way', () => {
    const setup = PB.pushSetup({ push: { mode: 'threshold' } });
    const verdict = (external: number, own?: object[]) => PB.batchVerdict({ batch: fake(12), setup, blocked: PB.blockedTexts({ external, own, mode: 'threshold' }), now });
    const [mine, kari, nobody] = [{ mine: true, author: 'Ola' }, { mine: false, author: 'Kari' }, { mine: false, author: null }].map((c, i) => ({ sha: `${i + 1}`.repeat(40), subject: 'fix', ...c }));
    const cases: [ReturnType<typeof verdict>, string][] = [
      [verdict(1, [mine]), 'Your commit waits, ask the owner first: 11111111 fix'],
      [verdict(1, [kari]), 'Commit by Kari, not from the queue, waits, ask the owner first: 22222222 fix'],
      [verdict(2, [mine, kari]), '2 commits not from the queue wait, ask the owner first: 11111111 fix (yours), 22222222 fix (by Kari)'],
      [verdict(1, [nobody]), 'Commit not from the queue waits, ask the owner first: 33333333 fix'],
      // The caller did not read who made them, or not for all of them.
      [verdict(1), '1 commit not from the queue waits, ask the owner first'],
      [verdict(2, [mine]), '2 commits not from the queue wait, ask the owner first'],
    ];
    for (const [got, reason] of cases) expect(got).toEqual({ verdict: 'BLOCKED', reason });
    // At most three are named.
    expect(verdict(5, Array(5).fill(mine)).reason).toMatch(/^Your 5 commits wait, .*: (?:11111111 fix, ){3}\.\.\. and 2 more/);
  });
  it('the board text', async () => {
    expect(PB.boardBatch({ batch: fake(4), setup: SETUP, now })?.text).toBe('4 of 10 tasks, NOT YET');
    expect(PB.boardBatch({ batch: fake(0), setup: SETUP, now })?.text).toBe('nothing to push');
    expect(PB.boardBatch({ batch: fake(3), setup: SETUP, health: 'red', now })?.verdict).toBe('BLOCKED');
    expect(PB.boardBatch({ batch: null, setup: SETUP, now })).toBeNull();
  });
});

describe('the guard question', () => {
  const now = Date.parse('2026-09-01T12:00:00Z');
  const THRESHOLD = PB.pushSetup({ push: { mode: 'threshold' } });
  it('mode threshold asks below minTasks, not at it', async () => {
    expect(PB.guardQuestion({ batch: fake(4), setup: THRESHOLD, now })).toMatch(/^4 of 10 merged tasks since the last push .*push anyway\?$/);
    expect(PB.guardQuestion({ batch: fake(10), setup: THRESHOLD, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(60), setup: THRESHOLD, now })).toBeNull();
    expect(PB.guardQuestion({ batch: fake(0), setup: THRESHOLD, now })).toBeNull();
    expect(PB.guardQuestion({ batch: null, setup: THRESHOLD, now })).toBeNull();
  });
  // PUSH-HOLDS-CUT-2: owner mode has the owner's word and per-merge has no batch size, so the count asks in neither.
  it('modes owner and per-merge never ask about the count; owner mode still asks for the word', () => {
    for (const mode of ['owner', 'per-merge']) expect(PB.guardQuestion({ batch: fake(4), setup: PB.pushSetup({ push: { mode } }), now }), mode).toBeNull();
    expect(PB.ownerQuestion({ cfg: {}, batch: fake(4), base: 'main' })).toMatch(/only on your word/);
  });
  it('DP-1: a question asked anyway names what a delta proof proved', async () => {
    const proofText = 'full GREEN at aaaaaaa, only tests/docs since (delta GREEN at bbbbbbb, 3 tests)';
    const q = PB.guardQuestion({ batch: fake(1), setup: THRESHOLD, proofText, now });
    expect(q).toContain(`; ${proofText}; push anyway?`);
    expect(PB.guardQuestion({ batch: fake(12), setup: THRESHOLD, proofText, now })).toBeNull();
  });
  it('dp1 r1 #9: when only the delta run is missing, BLOCKED says gates --delta, not gates --full', async () => {
    const setup = PB.pushSetup({ push: { mode: 'threshold', prepush: 'npm t' } });
    const deltaBase = 'a'.repeat(40);
    const b = PB.batchVerdict({ batch: fake(12), setup, fullGate: 'missing', deltaBase, now });
    expect(b.verdict).toBe('BLOCKED');
    expect(b.reason).toMatch(/only tests and docs changed since the full run on aaaaaaa: run ravenseat gates --delta in the main checkout/);
    expect(b.reason).not.toMatch(/gates --full/);
    expect(PB.boardBatch({ batch: fake(12), setup, fullGate: 'missing', deltaBase, now })?.text).toMatch(/gates --delta/);
    // Without a delta base: the full run, as before.
    expect(PB.batchVerdict({ batch: fake(12), setup, fullGate: 'missing', now }).reason).toMatch(/gates --full/);
  });
  it('PUSH-DOCS-1: only docs since a commit CI proved is READY in mode owner, and hides no red check and no big batch', () => {
    const docsBase = 'a'.repeat(40);
    const verdict = (mode: string, x: object = {}) => PB.batchVerdict({ batch: fake(1), setup: PB.pushSetup({ push: { mode } }), fullGate: 'green', docsBase, now, ...x });
    expect(verdict('owner')).toEqual({ verdict: 'READY', reason: 'only docs changed since aaaaaaa, which CI proved' });
    expect(verdict('threshold').verdict).toBe('NOT_YET');
    expect(verdict('owner', { health: 'red' }).verdict).toBe('BLOCKED');
    expect(verdict('owner', { batch: fake(60) }).verdict).toBe('LARGE');
  });
  it('a red base and a red full gate are BLOCKED in every mode, also with a retired switch off in the config', () => {
    for (const mode of ['owner', 'threshold', 'per-merge']) {
      const setup = PB.pushSetup({ push: { mode, minTasks: 0, fullGateAsk: false, verdictAsk: false } });
      const verdict = (x: object) => PB.batchVerdict({ batch: fake(12), setup, now, ...x });
      expect(verdict({ fullGate: 'red' }), mode).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringMatching(/^the full gate is red at m0/) });
      // A red base with the gate missing: the skip for the missing gate never hides it.
      expect(verdict({ health: 'red', fullGate: 'missing' }), mode).toEqual({ verdict: 'BLOCKED', reason: 'base is red at m0' });
    }
  });
  it('unreadState names the first broken check record; a record that is not there is fine', () => {
    const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const read = (files: Record<string, string | Error>, pause = () => {}, dir: string[] | Error = missing()) =>
      PB.unreadState(
        '/data',
        {
          readFileSync: (f: string) => {
            const v = files[path.basename(f)] ?? missing();
            if (v instanceof Error) throw v;
            return v;
          },
          readdirSync: () => {
            if (dir instanceof Error) throw dir;
            return dir;
          },
        } as never,
        pause,
      );
    const GOOD = { 'gate-evidence.json': '{"version":1,"entries":[]}', 'base-health.json': '{"current":null,"history":[]}', 'ci-health.json': '{}', 'sealed.json': '{}' };
    expect(read({})).toBeNull();
    expect(read(GOOD)).toBeNull();
    for (const name of Object.keys(GOOD))
      for (const bad of ['{ not json', '', '[]', 'null', Object.assign(new Error('EACCES'), { code: 'EACCES' })])
        expect(read({ ...GOOD, [name]: bad }), `${name} ${bad}`).toBe(name);
    // Valid JSON the gate reader finds no entries in.
    expect(read({ ...GOOD, 'gate-evidence.json': '{"version":1}' })).toBe('gate-evidence.json');
    // A run file the sealed list names: gone, unreadable, another text, or no object (its hash right).
    const run = '1-a.json';
    const text = '{"kind":"full","ok":false}';
    const hash = (t: string) => createHash('sha256').update(t).digest('hex');
    const sealed = (t: string, seal: unknown = { hash: hash(t), pid: 1 }) => ({ ...GOOD, 'sealed.json': JSON.stringify({ [run]: seal }) });
    expect(read({ ...sealed(text), [run]: text })).toBeNull();
    expect(read(sealed(text))).toBe(run);
    expect(read({ ...sealed(text), [run]: Object.assign(new Error('EACCES'), { code: 'EACCES' }) })).toBe(run);
    expect(read({ ...sealed(text), [run]: `${text} ` })).toBe(run);
    for (const bad of ['[]', 'null', '{ cut']) expect(read({ ...sealed(bad), [run]: bad }), bad).toBe(run);
    expect(read({ ...sealed(text, 'no hash'), [run]: text })).toBe(run);
    // Read once more: a gate run that ends removes the run files, then the list.
    const folding: Record<string, string | Error> = sealed(text);
    expect(read(folding, () => { folding['sealed.json'] = missing(); })).toBeNull();
    // PUSH-RED-1: run files with no list, as a gate run killed between the two writes leaves them. What is no run file is
    // fine, and so is a list that comes a moment later.
    const { 'sealed.json': _list, ...noList } = GOOD;
    expect(read({ ...noList, [run]: text }, undefined, [run])).toBe('sealed.json');
    expect(read(noList, undefined, ['windows', 'notes.json', '.tmp-1', `${run}.tmp`])).toBeNull();
    expect(read(noList, undefined, Object.assign(new Error('EACCES'), { code: 'EACCES' }))).toBe('sealed.json');
    const writing: Record<string, string | Error> = { ...noList, [run]: text };
    expect(read(writing, () => { writing['sealed.json'] = sealed(text)['sealed.json']; }, [run])).toBeNull();
  });
  it('PUSH-RED-1: the next board poll after a red run is recorded says BLOCKED, without the minute the git facts are kept', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'push-red-poll-'));
    const saved = process.env.QUEUE_CONFIG;
    try {
      const tip = 'b'.repeat(40);
      const [US, RS] = [0x1f, 0x1e].map((n) => String.fromCharCode(n));
      process.env.QUEUE_CONFIG = path.join(folder, 'queue.config.json');
      fs.writeFileSync(process.env.QUEUE_CONFIG, JSON.stringify({ push: { mode: 'per-merge' }, gates: { quick: ['npm run lint'] } }));
      const line = [[tip, 'p q', '1', "Merge branch 'queue/A-1' into main", '']];
      const gitReader = (args: string[]) => {
        if (args[0] === 'log') return line.map((c) => `${RS}${c.join(US)}`).join('\n');
        return args[0] === 'rev-list' ? (args.includes('--count') ? '0' : tip) : null;
      };
      const board = tracksData({
        CONFIG: {}, MAIN_TREE: folder, BASE: 'main', REMOTE: 'origin', REAL: { GIT_ROOT: folder }, TIME_LOG: path.join(folder, 'times.jsonl'), FOLDER: folder, demoOn: false, gitReader,
      } as never);
      expect(board.pushBatchNow()).toMatchObject({ verdict: 'READY' });
      const entry = GE.entry({ kind: 'quick', sha: tip, clean: true, exit: 1, gates: ['npm run lint'], failed: ['npm run lint'] });
      fs.writeFileSync(GE.storeFile(folder), JSON.stringify({ version: 1, entries: [entry] }));
      expect(board.pushBatchNow()).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringContaining('the quick gate run on bbbbbbb is red') });
      // PL-FINDING-480: an own commit holds a per-merge push only until a merge on top of it passed its gate, as push-check
      // and the background push read it (lib/autoPush.js heldExternal).
      fs.rmSync(GE.storeFile(folder));
      line.push(['p', 'o', '1', 'fix by hand', '']);
      expect(board.pushBatchNow()).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringContaining('Commit not from the queue waits') });
      fs.writeFileSync(path.join(folder, 'base-health.json'), JSON.stringify({ current: { tip, status: 'green' }, history: [] }));
      expect(board.pushBatchNow()).toMatchObject({ verdict: 'READY' });
    } finally {
      if (saved === undefined) delete process.env.QUEUE_CONFIG;
      else process.env.QUEUE_CONFIG = saved;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
  // PUSH-RED-1: the board's own verdict (queue-board/data/tracks.mjs) holds on what holds push-check and the worker.
  // PUSH-HOLDS-CUT-2: in every mode, since a missing full gate blocks in none of them.
  it.each(['owner', 'threshold', 'per-merge'])('mode %s: BLOCKED on a known red signal and on an unreadable record, and READY when no check ever ran', (mode) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'push-red-'));
    try {
      const tip = 'b'.repeat(40);
      const batch = { taskCount: 1, firstParent: 1, commits: 1, tip, tasks: ['A'], oldestAt: null };
      const missing = { verdict: 'missing', proof: null };
      const board = (proof: object = missing) => pushVerdict({ batch, cfg: { push: { mode, minTasks: 0 } }, folder, queue: null, proof } as never) as { verdict: string; reason: string };
      const put = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), typeof value === 'string' ? value : JSON.stringify(value));
      expect(board().verdict).toBe('READY');
      expect(board({ verdict: 'off', proof: null }).verdict).toBe('READY');
      for (const verdict of ['missing', 'off', 'green']) {
        const v = board({ verdict, redSignals: ['the delta run on bbbbbbb is red'] });
        expect(v, verdict).toMatchObject({ verdict: 'BLOCKED' });
        expect(v.reason, verdict).toContain(
          'the delta run on bbbbbbb is red (cleared by a green run of the same kind, or a green full or delta run, on the tip)',
        );
      }
      expect(board({ ...missing, unread: 'the gate evidence' })).toMatchObject({ verdict: 'BLOCKED', reason: expect.stringContaining('the gate evidence could not be read') });
      const files: [string, unknown, string][] = [
        ['gate-evidence.json', '{ broken', 'gate-evidence.json could not be read'],
        ['base-health.json', '{ broken', 'base-health.json could not be read'],
        ['base-health.json', { current: { tip: 'd'.repeat(40), status: 'red' } }, 'the newest base check was red, at ddddddd'],
      ];
      for (const [name, value, words] of files) {
        put(name, value);
        for (const proof of [missing, { verdict: 'green', proof: 'full' }]) {
          const v = board(proof);
          // A proven tip has its own green run: an older red base check at another commit holds only the background push.
          if (typeof value !== 'string' && proof !== missing && mode !== 'per-merge') {
            expect(v.verdict, words).toBe('READY');
            continue;
          }
          expect(v.verdict, words).toBe('BLOCKED');
          expect(v.reason).toContain(words);
        }
        fs.rmSync(path.join(folder, name));
      }
      expect(board().verdict).toBe('READY');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
  it('minTasks 0 turns the count question off', async () => {
    expect(PB.guardQuestion({ batch: fake(1), setup: { ...THRESHOLD, minTasks: 0 }, now })).toBeNull();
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

// IN-20 FL-4: after a merge and in the pulse, one quiet line on what is held, once per new base tip, never a question.
describe('the held-push line (IN-20 FL-4), the pure part', () => {
  it('heldLine: the count and the base in owner mode; nothing for 0 commits or threshold mode', async () => {
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: {} })).toBe('3 commits held on main, not pushed');
    expect(PB.heldLine({ commits: 1, base: 'main', cfg: {} })).toBe('1 commit held on main, not pushed');
    expect(PB.heldLine({ commits: 0, base: 'main', cfg: {} })).toBeNull();
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: { push: { mode: 'threshold' } } })).toBeNull();
    // SETTINGS-CUT-B: push.heldLine is retired, so a leftover false changes nothing.
    expect(PB.heldLine({ commits: 3, base: 'main', cfg: { push: { heldLine: false } } })).toContain('3 commits held');
  });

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

describe('OWNER-LINE-AGE-1: a mid-turn row that is word for word a scheduled prompt is never the push word', () => {
  const PROMPT = 'Check CI, then push if it is green';
  const J = (o: object) => JSON.stringify(o);
  const at = (min: number) => `2026-12-22T10:${String(min).padStart(2, '0')}:00.000Z`;
  const cron = J({ type: 'assistant', timestamp: at(1), message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: PROMPT } }] } });
  const turn = J({ type: 'user', isMeta: true, turnOrigin: 'scheduled', timestamp: at(1), message: { role: 'user', content: PROMPT } });
  const owner = (text: string, min: number) =>
    J({ type: 'user', uuid: `u-${min}`, origin: { kind: 'human' }, timestamp: at(min), message: { role: 'user', content: text } });
  const midTurn = (text: string, min: number) =>
    J({ type: 'attachment', uuid: `a-${min}`, timestamp: at(min), attachment: { type: 'queued_command', prompt: text, humanTurn: true, timestamp: at(min) } });
  const enqueue = (text: string, min: number) => J({ type: 'queue-operation', operation: 'enqueue', timestamp: at(min), content: text });
  const scan = (...rows: string[]) => PB.chatWordScan(rows.join('\n'), [], null, Date.parse(at(6)));

  it.each([
    ['its CronCreate call', cron],
    ['an earlier scheduled turn', turn],
  ])('known from %s: no word, and no newer line after the owner\'s own push', (_name, source) => {
    expect(scan(source, midTurn(PROMPT, 5))).toEqual({ word: null, newer: false });
    expect(scan(source, owner('push', 3), enqueue(PROMPT, 4), midTurn(` ${PROMPT}\n`, 5))).toMatchObject({ newer: false, word: { key: 'uuid:u-3' } });
  });

  it('an ordinary mid-turn owner message is still the word, or a newer line', () => {
    expect(scan(cron, midTurn(PROMPT, 4), midTurn('push', 5))).toMatchObject({ newer: false, word: { key: 'uuid:a-5', line: 'push' } });
    expect(scan(cron, midTurn('push', 4), midTurn('wait', 5))).toMatchObject({ newer: true, word: { key: 'uuid:a-4' } });
    // An owner message's enqueue row has no text: a blank scheduled prompt never matches it.
    const blank = J({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate', input: { prompt: ' ' } }] } });
    expect(scan(blank, owner('push', 3), J({ type: 'queue-operation', operation: 'enqueue', timestamp: at(4) })).newer).toBe(true);
  });

  describe('a scheduled prompt whose row lies before the part of the file that is read', () => {
    const NOW = Date.parse(at(30));
    const folders: string[] = [];
    afterAll(() => {
      for (const d of folders) fs.rmSync(d, { recursive: true, force: true });
    });
    /** chatWordCheck on a file with `before`, more than one tail of other output, then `after`. */
    const check = (before: string[], after: string[]) => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'push-before-tail-'));
      folders.push(folder);
      const transcript = path.join(folder, 'session.jsonl');
      const output = J({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(5 * 1024 * 1024) }] } });
      fs.writeFileSync(transcript, `${[...before, output, output, ...after].join('\n')}\n`);
      return PB.chatWordCheck({ cfg: {}, transcript, folder, now: NOW });
    };

    it.each([
      ['its CronCreate call', cron],
      ['an earlier scheduled turn', turn],
    ])('%s: the prompt is no word, and no newer line after the owner\'s own push', (_name, source) => {
      expect(check([source], [midTurn(PROMPT, 5)])).toMatchObject({ skip: false, why: expect.stringContaining('no line of yours with "push"') });
      expect(check([source], [owner('push', 3), midTurn(PROMPT, 5)]).skip).toBe(true);
    });

    // The part before the tail is read in steps of 8 MB (scheduledBefore): one row lies across the edge, cut at each place.
    it.each([
      ['its CronCreate call', cron, 'CronCreate'],
      ['an earlier scheduled turn', turn, '"scheduled"'],
    ])('%s across the edge of two read steps is still found (cicd-RV133)', (_name, source, mark) => {
      const STEP = 8 * 1024 * 1024;
      const pad = (bytes: number) => {
        const empty = J({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: '' }] } });
        return empty.replace('"content":""', `"content":"${'x'.repeat(bytes - empty.length)}"`);
      };
      // The edge falls inside the mark, then in the row before it.
      for (const cut of [source.indexOf(mark) + 4, 5]) {
        const before = pad(STEP - cut - 1);
        expect(before.length + 1 + cut).toBe(STEP);
        expect(check([before, source], [owner('push', 3), midTurn(PROMPT, 5)]).skip, String(cut)).toBe(true);
      }
    });

    it('an ordinary mid-turn push still counts, with and without another schedule before it', () => {
      expect(check([cron], [midTurn('push', 5)]).skip).toBe(true);
      expect(check([], [midTurn('push', 5)]).skip).toBe(true);
    });
  });

  it('failure path: with no scheduled prompt in the file nothing changes', () => {
    expect(scan(midTurn(PROMPT, 5))).toMatchObject({ newer: false, word: { key: 'uuid:a-5', line: PROMPT } });
    expect(scan(owner('push', 3), enqueue(PROMPT, 4))).toMatchObject({ newer: true, word: { key: 'uuid:u-3' } });
  });
});

describe('a queued message the owner took back (popAll, as Claude Code writes it) and the push word', () => {
  const NOW = Date.parse('2026-12-24T12:00:00.000Z');
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  const J = (o: object) => JSON.stringify(o);
  const owner = (text: string, min: number) =>
    J({ type: 'user', uuid: `u-${min}`, origin: { kind: 'human' }, timestamp: ago(min), message: { role: 'user', content: text } });
  const op = (operation: string, min: number, content?: string) => J({ type: 'queue-operation', operation, timestamp: ago(min), content });
  const midTurn = (text: string, min: number) =>
    J({ type: 'attachment', uuid: `a-${min}`, timestamp: ago(min), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, timestamp: ago(min) } });
  const decide = (...rows: string[]) => PB.chatWordDecision({ scan: PB.chatWordScan(rows.join('\n'), [], null, NOW), now: NOW });
  const HANDBACK = '<task-notification>done</task-notification>';

  it('does not hold a push word sent after it, mid-turn or at rest', () => {
    const back = [op('enqueue', 9, 'and the docs'), op('popAll', 8, 'and the docs')];
    // Mid-turn: queued, then taken by the session.
    expect(decide(...back, op('enqueue', 5, 'push'), op('remove', 4, 'push'), midTurn('push', 5))).toMatchObject({ skip: true, word: { key: 'uuid:a-5' } });
    expect(decide(...back, op('enqueue', 5, 'push'), op('dequeue', 4), owner('push', 4))).toMatchObject({ skip: true, word: { key: 'uuid:u-4' } });
    expect(decide(...back, owner('push', 4))).toMatchObject({ skip: true, word: { key: 'uuid:u-4' } });
  });

  it('is no push word itself: taken back it pushes nothing', () => {
    expect(decide(op('enqueue', 9, 'push'), op('popAll', 8, 'push'))).toMatchObject({ skip: false, why: expect.stringContaining('no line of yours with "push"') });
    expect(decide(op('enqueue', 9, 'push'), op('popAll', 8, 'push'), op('enqueue', 5, 'how far?'), op('remove', 4, 'how far?'), midTurn('how far?', 5)).skip).toBe(false);
  });

  it('taken back after the push word it holds while the owner may be rewriting it (10 minutes), then no more', () => {
    const back = (min: number) => decide(owner('push', 60), op('enqueue', min + 1, 'wait, not yet'), op('popAll', min, 'wait, not yet'));
    expect(back(2)).toMatchObject({ skip: false, waiting: true });
    expect(back(11)).toMatchObject({ skip: true });
    // Sent again as a stop, it is a newer line like any other.
    expect(decide(owner('push', 60), op('enqueue', 31, 'wait'), op('popAll', 30, 'wait'), owner('wait, not yet', 29))).toMatchObject({ skip: false, reading: 'wait not yet' });
  });

  it('a message sent before it was taken back, but that comes in after, does not end that wait', () => {
    const rows = [op('enqueue', 6, 'push'), op('remove', 5, 'push'), op('enqueue', 4, 'stop'), op('popAll', 3, 'stop'), midTurn('push', 6)];
    expect(decide(...rows)).toMatchObject({ skip: false, waiting: true });
  });

  it("takes only the owner's messages back: Claude Code's own stay in the queue, and a message queued later still holds", () => {
    const rows = [owner('push', 60), op('enqueue', 40, HANDBACK), op('enqueue', 39, 'x'), op('popAll', 38, 'x'), op('enqueue', 20, 'stop')];
    expect(decide(...rows)).toMatchObject({ skip: false, waiting: true });
    // This dequeue took the hand-back, the oldest entry: the stop is still unread.
    expect(decide(...rows, op('dequeue', 19))).toMatchObject({ skip: false, waiting: true });
  });
});

describe('the merged tasks by feature (FLOW-SHOW-1)', () => {
  const o = (id: string, status: string, feature?: string, project?: string) => ({ id, status, ...(feature ? { feature } : {}), ...(project ? { project } : {}) });

  it('groups by feature, else by project, else other; the largest first, other last', () => {
    const tasks = [o('A', 'done', 'board', 'app'), o('B', 'done', undefined, 'app'), o('C', 'done', 'board', 'app'), o('D', 'done')];
    expect(PB.groupMerged(['X', 'D', 'B', 'A', 'C'], tasks)).toEqual([
      { group: 'board', tasks: ['A', 'C'], open: [] },
      { group: 'app', tasks: ['B'], open: [] },
      { group: 'other', tasks: ['X', 'D'], open: [] },
    ]);
    expect(PB.groupMerged([], tasks)).toEqual([]);
    expect(PB.groupLines([])).toEqual([]);
  });

  it('open: approved tasks of the same feature that are not in this push and not closed; none for other', () => {
    const tasks = [
      o('A', 'review', 'board', 'app'), o('B', 'waiting', 'board', 'app'), o('C', 'proposed', 'board', 'app'), o('D', 'cancelled', 'board', 'app'),
      o('E', 'running', 'login', 'app'), o('F', 'review', 'board', 'app'), o('G', 'waiting'),
    ];
    expect(PB.groupMerged(['A', 'X'], tasks)).toEqual([
      { group: 'board', tasks: ['A'], open: ['B', 'F'] },
      { group: 'other', tasks: ['X'], open: [] },
    ]);
  });

  it('two projects with a feature of the same name are two groups, each with its project', () => {
    const tasks = [o('A', 'done', 'ui', 'app'), o('B', 'done', 'ui', 'site'), o('C', 'waiting', 'ui', 'site')];
    expect(PB.groupMerged(['A', 'B'], tasks)).toEqual([
      { group: 'ui (app)', tasks: ['A'], open: [] },
      { group: 'ui (site)', tasks: ['B'], open: ['C'] },
    ]);
  });

  it('prints at most eight groups and three open tasks, with the number left out', () => {
    const groups = Array.from({ length: 10 }, (_, i) => ({ group: `g${i}`, tasks: [`T${i}`], open: i ? [] : ['O1', 'O2', 'O3', 'O4', 'O5'] }));
    const lines = PB.groupLines(groups);
    expect(lines.slice(0, 4)).toEqual(['Merged tasks by feature:', '  g0: 1 task(s): T0', '    still open: O1, O2, O3 (+2 more)', '  g1: 1 task(s): T1']);
    expect(lines).toHaveLength(1 + 8 + 1 + 1);
    expect(lines.at(-1)).toBe('  +2 more');
  });
});

describe('the workflow scan (ravenseat doctor ci-cost)', () => {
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

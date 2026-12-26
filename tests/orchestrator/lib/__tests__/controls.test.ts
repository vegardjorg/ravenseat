// =============================================================
// controls.test.ts: what lib/controls.js answers, and that a missing control turns on the light review.
// The real flow (hook, receive, merge) is in __tests__/controlsFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const C = require('../../../../plugin/scripts/orchestrator/lib/controls.js');
const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const conf = (own: object = {}) => KK.merge(KK.STANDARD, own);
const made: string[] = [];
const emptyFolder = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-controls-'));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

describe('what is missing', () => {
  it('names both when there is neither CI nor gates', () => {
    expect(C.missing(conf(), emptyFolder())).toEqual(['no CI config', 'no gates']);
  });
  it('a gate in either list counts, a blank command does not', () => {
    expect(C.hasGates({ gates: { quick: ['npm test'], full: [] } })).toBe(true);
    expect(C.hasGates({ gates: { quick: [], full: ['npm test'] } })).toBe(true);
    expect(C.hasGates({ gates: { quick: ['  '], full: [] } })).toBe(false);
  });
  it('a workflow folder counts only with a yml file in it', () => {
    const root = emptyFolder();
    fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
    expect(C.ciHosts(root)).toEqual([]);
    fs.writeFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'on: push\n');
    expect(C.ciHosts(root)).toEqual(['GitHub Actions']);
    expect(C.missing(conf({ gates: { quick: ['npm test'] } }), root)).toEqual([]);
  });
});

// LR-1: the light review stays on until this delivery's quick gate ran real tests green. Config alone never turns it off.
describe('why the light review runs (lightReviewReasons)', () => {
  const withCi = () => {
    const root = emptyFolder();
    fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), '');
    return root;
  };
  const green = (testsSeen: number | null, more: object = {}) => ({ ok: true, kind: 'quick', tests_seen: testsSeen, ...more });
  const reasons = (gates: object, gateRecord: object | null, { root = withCi(), packageJson = null as string | null } = {}) =>
    C.lightReviewReasons({ config: conf({ gates }), root, gateRecord, packageJson });

  it('is off only with CI, a quick gate that checks something, and real tests green in this delivery', () => {
    expect(reasons({ quick: ['npm test'] }, green(12))).toEqual([]);
  });
  it('stays on with an empty workflow and a lint-only gate (no test count in its output)', () => {
    expect(reasons({ quick: ['npx eslint .'] }, green(null))).toEqual(['no test count in the quick gate output']);
  });
  it('stays on with a `true` gate, also through a package script', () => {
    expect(reasons({ quick: ['true'] }, green(null))).toEqual(['quick gates check nothing']);
    const pkg = JSON.stringify({ scripts: { test: 'echo ok' } });
    expect(reasons({ quick: ['npm test'] }, green(null), { packageJson: pkg })).toEqual(['quick gates check nothing']);
  });
  it('stays on with gates.full only: it does not run per delivery', () => {
    expect(reasons({ quick: [], full: ['npm test'] }, null)).toEqual(['no quick gates (gates.full does not run per delivery)']);
  });
  it('stays on with no gates and no CI, in the words the push guard uses', () => {
    expect(reasons({ quick: [], full: [] }, null, { root: emptyFolder() })).toEqual(['no CI config', 'no gates']);
  });
  it('stays on when the gate did not run, was NOT RUN, timed out or was red', () => {
    expect(reasons({ quick: ['npm test'] }, null)).toEqual(['the quick gate did not run on this delivery']);
    expect(reasons({ quick: ['npm test'] }, { ok: false, exit: 4 })).toEqual(['the quick gate was not green']);
    expect(reasons({ quick: ['npm test'] }, { ok: false, timed_out: true })).toEqual(['the quick gate was not green']);
    expect(reasons({ quick: ['npm test'] }, { ok: false, exit: 1 })).toEqual(['the quick gate was not green']);
  });
  it('stays on with 0 tests, a zero-test hit or a count it cannot read', () => {
    expect(reasons({ quick: ['npm test'] }, green(0))).toEqual(['no tests ran in the quick gate']);
    const zero = [{ gate: 'quick', command: 'npm test', runner: 'vitest', signal: 'No test files found' }];
    expect(reasons({ quick: ['npm test'] }, green(5, { zeroTests: zero }))).toEqual(['no tests ran in the quick gate']);
    expect(reasons({ quick: ['npm test'] }, { ok: true, kind: 'quick' })).toEqual(['no test count in the quick gate output']);
    expect(reasons({ quick: ['npm test'] }, green('3' as unknown as number))).toEqual(['no test count in the quick gate output']);
  });
  it('names CI and the gate together when both are missing', () => {
    expect(reasons({ quick: ['npm test'] }, green(3), { root: emptyFolder() })).toEqual(['no CI config']);
    expect(reasons({ quick: ['npm test'] }, null, { root: emptyFolder() })).toEqual([
      'no CI config',
      'the quick gate did not run on this delivery',
    ]);
  });
  it('says in one line why it was skipped', () => {
    expect(C.lightReviewSkippedLine('A', 12)).toBe(
      "No light review for A: a CI config, quick gates that check something and 12 test(s) green in this delivery's quick gate.",
    );
  });
  // lr1 fix round 1 #4: a reused full-gate entry is named as what it is.
  it('names a reused full gate run as such', () => {
    expect(C.lightReviewSkippedLine('A', 12, { kind: 'full', ran: false })).toBe(
      'No light review for A: a CI config, quick gates that check something and 12 test(s) green in an earlier full gate run on this commit (reused).',
    );
    expect(C.lightReviewSkippedLine('A', 12, { kind: 'quick', ran: false })).toBe(
      'No light review for A: a CI config, quick gates that check something and 12 test(s) green in an earlier quick gate run on this commit (reused).',
    );
  });
  // lr1 fix round 1 #2: the package.json at the delivered tip could not be read, so a script gate cannot be judged.
  it('stays on when the package.json at the tip could not be read', () => {
    expect(reasons({ quick: ['npm test'] }, green(12), { packageJson: undefined })).toEqual([]);
    expect(
      C.lightReviewReasons({ config: conf({ gates: { quick: ['npm test'] } }), root: withCi(), gateRecord: green(12), packageJsonUnreadable: true }),
    ).toEqual(["package.json at the delivered tip could not be read"]);
  });

  // lr2 #1: a track that changes what the quick gate runs keeps the light review on, whatever count its output shows.
  // The cases A-D of the lr1 re-review probe: none is a no-op shape noOpCommands knows, so only the diff gives them away.
  describe('a delivery that changed what the quick gate runs', () => {
    const CHANGED = 'the delivery changed what the quick gate runs';
    const pkg = (scripts: object, more: object = {}) => JSON.stringify({ name: 'x', scripts, ...more });
    const BASE = pkg({ lint: 'eslint .', test: 'vitest run' });
    const judge = (quick: string[], tip: string | null, more: object = {}) =>
      C.lightReviewReasons({
        config: conf({ gates: { quick } }),
        root: withCi(),
        gateRecord: green(5),
        packageJson: tip,
        packageJsonBase: BASE,
        changedPaths: ['package.json'],
        ...more,
      });

    it('A: a test script that prints a count with node -e or printf', () => {
      expect(judge(['npm run lint', 'npm test'], pkg({ lint: 'eslint .', test: `node -e "console.log('Tests  5 passed')"` }))).toEqual([CHANGED]);
      expect(judge(['npm test'], pkg({ lint: 'eslint .', test: 'printf "Tests 5 passed"' }))).toEqual([CHANGED]);
    });
    it('B: a linter and an echo in one script', () => {
      expect(judge(['npm test'], pkg({ lint: 'eslint .', test: 'eslint . && echo Tests 5 passed' }))).toEqual([CHANGED]);
    });
    it('C: a pretest script that echoes the count (any key counts)', () => {
      expect(judge(['npm test'], pkg({ lint: 'eslint .', pretest: 'echo Tests 5 passed', test: 'vitest run' }))).toEqual([CHANGED]);
    });
    it('D: an echo behind npm test -- --run, npm t or npm run test --silent', () => {
      const tip = pkg({ lint: 'eslint .', test: 'echo Tests 5 passed' });
      for (const q of ['npm test -- --run', 'npm t', 'npm run test --silent']) expect(judge([q], tip)).toEqual([CHANGED]);
    });
    it('a diff that changes only dependencies, or only the formatting and key order of scripts, changes nothing', () => {
      expect(judge(['npm test'], pkg({ lint: 'eslint .', test: 'vitest run' }, { dependencies: { left: '1.0.0' } }))).toEqual([]);
      expect(judge(['npm test'], JSON.stringify({ name: 'x', scripts: { test: 'vitest run', lint: 'eslint .' } }, null, 4))).toEqual([]);
    });
    it('the normal case: unchanged scripts and a real count leave it off', () => {
      expect(judge(['npm test'], BASE, { changedPaths: ['src/a.ts'] })).toEqual([]);
    });
    it('an unreadable package.json at either end counts as changed (fail closed)', () => {
      expect(judge(['npm test'], BASE, { packageJsonBaseUnreadable: true })).toEqual([CHANGED]);
      expect(judge(['npm test'], BASE, { packageJsonBase: '{ not json' })).toEqual([CHANGED]);
      expect(judge(['npm test'], '{ not json')).toContain(CHANGED);
    });
    it('a package.json the track adds with scripts is a change; none at both ends is not', () => {
      expect(judge(['npm test'], BASE, { packageJsonBase: null })).toEqual([CHANGED]);
      expect(judge(['node --test'], null, { packageJsonBase: null, changedPaths: [] })).toEqual([]);
    });
    it('a file a quick gate command names directly, also a shell script', () => {
      expect(judge(['node scripts/check.js'], BASE, { changedPaths: ['scripts/check.js'] })).toEqual([CHANGED]);
      expect(judge(['bash ./tools/test.sh'], BASE, { changedPaths: ['tools/test.sh'] })).toEqual([CHANGED]);
      expect(judge(['node "scripts\\check.js"'], BASE, { changedPaths: ['Scripts/Check.js'] })).toEqual([CHANGED]);
      expect(judge(['node scripts/check.js'], BASE, { changedPaths: ['scripts/other.js'] })).toEqual([]);
    });
  });
});

describe('the push question', () => {
  it('says how many commits go out with no gates, where to fix it and how to turn it off, and never names CI', () => {
    const q = C.question({ commits: 12 });
    expect(q).toContain('12 commit(s) with no gates');
    expect(q).toContain('/ravenseat:kickstart');
    expect(q).toContain('controlsWarning');
    expect(q).not.toMatch(/\bCI\b/);
  });
  it('is silent with nothing to push', () => {
    expect(C.question({ commits: 0 })).toBeNull();
  });
  it('offers one command that stops it for this project, and names the undo', () => {
    const q = C.question({ commits: 3 });
    expect(q).toContain('ravenseat controls dismiss');
    expect(q).not.toContain('something else');
    expect(q).toContain('ravenseat controls restore');
  });
});

describe('the dismissal (ravenseat controls dismiss)', () => {
  const at = '2026-11-18T10:00:00.000Z';
  it('is read from queue.json and keeps only a list of words', () => {
    expect(C.dismissalOf({ controlsDismissed: { missing: ['no CI config'], at } })).toEqual({ missing: ['no CI config'], at });
    expect(C.dismissalOf({})).toBeNull();
    expect(C.dismissalOf(null)).toBeNull();
    expect(C.dismissalOf({ controlsDismissed: { missing: 'no CI config' } })).toBeNull();
    expect(C.dismissalOf({ controlsDismissed: { missing: [] } })).toBeNull();
  });
  it('covers only what was missing when it was made: something new missing brings the question back', () => {
    const d = { missing: ['no CI config'], at };
    expect(C.covers(d, ['no CI config'])).toBe(true);
    expect(C.covers(d, ['no CI config', 'no gates'])).toBe(false);
    expect(C.covers(d, ['no gates'])).toBe(false);
    expect(C.covers(null, ['no CI config'])).toBe(false);
    expect(C.covers(d, [])).toBe(false);
    expect(C.covers({ missing: ['no CI config', 'no gates'], at }, ['no gates'])).toBe(true);
  });
  it('readDismissal reads the data folder, and an unreadable file is no dismissal', () => {
    const folder = emptyFolder();
    expect(C.readDismissal(folder)).toBeNull();
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ controlsDismissed: { missing: ['no gates'], at } }));
    expect(C.readDismissal(folder)).toEqual({ missing: ['no gates'], at });
    fs.writeFileSync(path.join(folder, 'queue.json'), '{ not json');
    expect(C.readDismissal(folder)).toBeNull();
  });
  it('the quiet line keeps the fact and names the undo', () => {
    expect(C.dismissedLine(['no CI config'])).toBe(
      'Controls: no CI config (dismissed for this project; undo: ravenseat controls restore).',
    );
  });
});

describe('verification', () => {
  it('a passed check is verified, and a review on top never lowers it', () => {
    expect(C.verification({ quickGates: true, doneCommand: false, reviewed: false }).status).toBe('verified');
    expect(C.verification({ quickGates: false, doneCommand: true, reviewed: true })).toEqual({
      status: 'verified',
      checks: ['done command', 'agent review'],
    });
  });
  it('a review alone is audited, never verified', () => {
    expect(C.verification({ quickGates: false, doneCommand: false, reviewed: true })).toEqual({
      status: 'audited',
      checks: ['agent review'],
    });
  });
  it('nothing is unverified, and the line says so', () => {
    const v = C.verification({ quickGates: false, doneCommand: false, reviewed: false });
    expect(v.status).toBe('unverified');
    expect(C.verificationLine(v)).toContain('MERGED, NOT VERIFIED');
  });
  it('quick gates without a verdict are never verified, whatever else passed, and the line says why', () => {
    const noVerdict = 'they stopped at the time budget (900 s)';
    const gone = (o: object) => C.verification({ quickGates: true, doneCommand: false, reviewed: false, noVerdict, ...o });
    expect(gone({})).toEqual({ status: 'unverified', checks: [], noVerdict });
    expect(gone({ doneCommand: true })).toMatchObject({ status: 'unverified', checks: ['done command'] });
    expect(gone({ reviewed: true })).toMatchObject({ status: 'audited', checks: ['agent review'] });
    for (const o of [{}, { doneCommand: true }, { reviewed: true }, { doneCommand: true, reviewed: true }])
      for (const quiet of [false, true]) {
        const line = C.verificationLine(gone(o), { quiet });
        expect(line).toMatch(/not verified/i);
        expect(line).toContain(`the quick gates gave no verdict: ${noVerdict}`);
        expect(line).not.toMatch(/Verified: your checks passed|\bRED\b|no check ran|no gates/);
      }
    expect(C.verificationLine(gone({ doneCommand: true }))).toContain('Passed: done command.');
    // A project without quick gates has no missing verdict.
    expect(C.verification({ quickGates: false, doneCommand: true, reviewed: false, noVerdict }).status).toBe('verified');
  });
});

describe('the light review as a helper', () => {
  const types = (o: object, x: object = {}, own: object = {}) =>
    H.reviewersForTask(o, { config: conf(own), ...x }).map((r: { type: string }) => r.type);

  it('runs on class K only when a control is missing', () => {
    expect(types({ class: 'K' })).toEqual([]);
    expect(types({ class: 'K' }, { missingControls: ['no gates'] })).toEqual(['reviewer-light']);
  });
  it('says why it runs', () => {
    const [r] = H.reviewersForTask({ class: 'K' }, { config: conf(), missingControls: ['no CI config', 'no gates'] });
    expect(r.reasons).toEqual(['no CI config, no gates']);
  });
  it('does not run on classes with reviewers of their own, or on an investigation', () => {
    expect(types({ class: 'D' }, { missingControls: ['no gates'] })).toEqual(['reviewer']);
    expect(types({ class: 'U' }, { missingControls: ['no gates'] })).toEqual(['reviewer-challenger']);
  });
  it('the switch turns it off, from the queue and from the config', () => {
    const queue = { helpers: { 'reviewer-light': { enabled: false } } };
    expect(types({ class: 'K' }, { missingControls: ['no gates'], queue })).toEqual([]);
    expect(types({ class: 'K' }, { missingControls: ['no gates'] }, { helpers: { 'reviewer-light': { enabled: false } } })).toEqual([]);
  });
  it('asks for a shorter review than the full reviewers', () => {
    const prompt = (type: string) => L.reviewerPrompt({ o: { id: 'A', class: 'K' }, type, folder: '/x' });
    expect(prompt('reviewer-light')).toContain('approx. 15 turns');
    expect(prompt('reviewer')).toContain('approx. 40 turns');
  });
});

// REVIEW-K-OPTION-1: review.classK off = a K delivery whose quick gate ran real tests green goes without a reviewer.
describe('class K without reviewers (review.classK off)', () => {
  const off = { review: { classK: false } };
  // Everything that would start a reviewer on K today: the class list, a label, a bug, a plan, criteria.
  const full = { ...off, reviewers: { K: ['reviewer', 'reviewer-security'] }, helpers: { 'reviewer-gap': { enabled: true } } };
  const task = { id: 'A', class: 'K', labels: ['bug', 'visual'], plan: 'PL-1', acceptance: ['One'] };
  const pick = (o: object, own: object, x: object = {}) => H.reviewersForTask(o, { config: conf(own), changedPaths: ['src/a.ts'], diff: '', tested: true, ...x });
  const types = (...a: Parameters<typeof pick>) => pick(...a).map((r: { type: string }) => r.type);
  const AUTH = ['diff --git a/src/Login.tsx b/src/Login.tsx', '--- a/src/Login.tsx', '+++ b/src/Login.tsx', '@@ -1,0 +1,1 @@', '+  await supabase.auth.signInWithPassword({ email, password });', ''].join('\n');

  it('a tested K delivery gets no reviewer, and the merge gate then waits for none', () => {
    expect(types(task, full)).toEqual([]);
    const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
    expect(RI.reviewGate({ required: types(task, full), since: null, reports: [] }).missing).toEqual([]);
  });
  it('on, or not set, is as before', () => {
    const { review: _off, ...asToday } = full;
    const before = types(task, asToday, { tested: false });
    expect(before).toEqual(['reviewer', 'reviewer-security', 'reviewer-challenger', 'reviewer-design', 'reviewer-gap']);
    expect(types(task, asToday)).toEqual(before);
    expect(types(task, { ...full, review: { classK: true } })).toEqual(before);
  });
  it('a delivery without a real test run keeps its reviewers, the light review too', () => {
    const missingControls = ['no tests ran in the quick gate'];
    expect(types(task, full, { tested: false, missingControls })).toEqual(['reviewer', 'reviewer-security', 'reviewer-challenger', 'reviewer-design', 'reviewer-gap', 'reviewer-light']);
    expect(types({ class: 'K' }, off, { tested: false, missingControls })).toEqual(['reviewer-light']);
    // The caller did not say, or the reasons contradict it: as if no tests ran.
    expect(types({ class: 'K' }, off, { tested: undefined, missingControls })).toEqual(['reviewer-light']);
    expect(types({ class: 'K' }, off, { missingControls })).toEqual(['reviewer-light']);
  });
  it('a security path, an audit fix or a review signal still starts reviewer-security, alone', () => {
    expect(types(task, full, { changedPaths: ['src/auth/session.ts'] })).toEqual(['reviewer-security']);
    expect(types({ ...task, labels: ['security'] }, off)).toEqual(['reviewer-security']);
    const [r, ...rest] = pick(task, full, { changedPaths: ['src/Login.tsx'], diff: AUTH });
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ type: 'reviewer-security', signal: true });
  });
  it('a large batch alone starts none', () => {
    const many = Array.from({ length: 9 }, (_, i) => `src/f${i}.ts`);
    expect(types({ id: 'P', class: 'K', merged_from: ['A', 'B'] }, off, { changedPaths: many })).toEqual([]);
  });
  it('without the diff the signals are unknown, and a signal whose reviewer cannot run leaves the others: as before', () => {
    expect(types({ class: 'K', labels: ['visual'] }, off, { diff: null })).toEqual(['reviewer-design']);
    const own = { review: { classK: false, signals: { auth: { reviewer: 'mine' } } }, helpers: { mine: { source: 'custom', path: 'mine.md' } } };
    expect(types({ class: 'K', labels: ['visual'] }, own, { changedPaths: ['src/Login.tsx'], diff: AUTH })).toEqual(['reviewer-design']);
  });
  it('a security path or an audit fix whose reviewer-security cannot run leaves the others: as before', () => {
    // An agent file of the project under that name, not approved, is never chosen.
    const own = { ...off, helpers: { 'reviewer-security': { source: 'custom', path: 'own.md' } } };
    const others = ['reviewer-design', 'reviewer'];
    expect(types({ class: 'K', labels: ['visual'] }, own, { changedPaths: ['src/auth/session.ts'] })).toEqual(others);
    expect(types({ class: 'K', labels: ['visual', 'security'] }, own)).toEqual(others);
  });
  it('the other classes are never touched', () => {
    for (const cls of ['U', 'D', 'D+']) expect(types({ class: cls }, off)).toEqual(types({ class: cls }, {}));
  });
  it('the line names the number of tests', () => {
    expect(H.noReviewerLine(12)).toBe('No reviewer: class K, lint and 12 tests passed (review.classK off).');
    expect(H.noReviewerLine(1)).toContain('lint and 1 test passed');
  });
});

// IN-12 #3: the light review line says what VERIFIED needs, what AUDITED holds back and how to get to VERIFIED.
describe('the light review line at receive', () => {
  it('names the reasons, what VERIFIED needs, what AUDITED holds back and the step to VERIFIED', () => {
    const line = C.lightReviewLine(['no CI config'], 'ravenseat');
    // lr1 fix round 1 #3: true for today's merge (afterMerge stamps VERIFIED for any passing quick gate, a follow-up).
    expect(line).toMatch(
      /^Light review: no CI config\. With no check that passed, the task becomes AUDITED, not VERIFIED; a quick gate or done command that passed still makes it VERIFIED, even one that checks nothing \(a known gap\)\./,
    );
    expect(line).not.toContain('never VERIFIED');
    expect(line).toMatch(/VERIFIED needs a check that ran and passed: the quick gates \(gates\.quick\) or the task's done command/);
    expect(line).toMatch(/AUDITED shows as "Audited" on the board, and the push guard asks before a push while the project has no gates; push-check names all that is missing/);
    expect(line).toMatch(/\/ravenseat:kickstart/);
    expect(line).toContain('ravenseat helpers off reviewer-light');
  });
});

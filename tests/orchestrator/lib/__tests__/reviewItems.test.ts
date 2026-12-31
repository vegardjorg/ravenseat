// =============================================================
// reviewItems.test.ts: the rules for the review items on a task (lib/reviewItems.js): the key per reviewer, round and
// code, registration that never adds the same finding twice, the four ways to close one (and which marks may use
// which), the done refusal, the merge gate (FINDINGS from every chosen reviewer, H>0 stops) and the finding log row.
// The real commands are in __tests__/reviewItemsFlow.test.ts.
// =============================================================
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');
const HELP = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
const CONTROLS = require('../../../../plugin/scripts/orchestrator/lib/controls.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = '2026-11-16T10:00:00.000Z';

const REPORT = [
  'FINDINGS H=0 M=1 L=2',
  'FINDING M1 M mechanical unchecked-error @ src/api/save.ts:42 | the write result is ignored, so a failed save looks green',
  'FINDING L1 L defer time-zone @ src/report/day.ts:17 | the day boundary uses local time',
  'FINDING L2 L before-merge - @ - | the new setting is missing from the docs table',
].join('\n');

const itemsOf = (text: string, reviewer: string, round: number) =>
  R.itemsFromReport(RES.reportFindings(text), { reviewer, round });

describe('itemsFromReport and mergeItems', () => {
  it('keys each finding by reviewer, round and code, with the contract fields and status open', () => {
    const items = itemsOf(REPORT, 'reviewer-security', 2);
    expect(items.map((x: { key: string }) => x.key)).toEqual([
      'reviewer-security#2:M1',
      'reviewer-security#2:L1',
      'reviewer-security#2:L2',
    ]);
    expect(items[0]).toMatchObject({
      code: 'M1',
      severity: 'M',
      mark: 'mechanical',
      class: 'unchecked-error',
      file: 'src/api/save.ts',
      line: 42,
      status: 'open',
      disposition: null,
      reviewer: 'reviewer-security',
      round: 2,
    });
    expect(items[2]).toMatchObject({ file: null, line: null, class: 'other', mark: 'before-merge' });
  });

  it('two reviewers with L1 at different places are two items; the same report twice adds nothing', () => {
    const a = itemsOf(REPORT, 'reviewer', 1);
    const b = itemsOf(REPORT.replace(':42', ':43').replace(':17', ':18'), 'reviewer-security', 1);
    const first = R.mergeItems([], [...a, ...b], { now: NOW });
    expect(first.added).toHaveLength(6);
    const again = R.mergeItems(first.items, [...a, ...b], { now: NOW });
    expect(again.added).toHaveLength(0);
    expect(again.items).toHaveLength(6);
  });

  it('IN-10 #36: the same file:line and class from two reviewers is one item naming both, also when read again', () => {
    const a = itemsOf(REPORT, 'reviewer', 1);
    const b = itemsOf(REPORT, 'reviewer-security', 1);
    const first = R.mergeItems([], [...a, ...b], { now: NOW });
    // M1 and L1 share file, line and class; L2 has no file, so it is never merged.
    expect(first.items.map((x: { key: string }) => x.key)).toEqual([
      'reviewer#1:M1',
      'reviewer#1:L1',
      'reviewer#1:L2',
      'reviewer-security#1:L2',
    ]);
    expect(first.items[0].also).toEqual(['reviewer-security#1:M1']);
    expect(R.itemLine(first.items[0])).toContain('also reviewer-security#1:M1');
    expect(R.findItem({ id: 'A', review_items: first.items }, 'reviewer-security#1:L1').item.key).toBe('reviewer#1:L1');
    const again = R.mergeItems(first.items, [...a, ...b], { now: NOW });
    expect(again.added).toHaveLength(0);
    expect(again.items).toHaveLength(4);
    expect(again.items[0].also).toEqual(['reviewer-security#1:M1']);
    // A later round is not merged into an earlier one: a finding reported again after a fix round is a new item.
    const later = R.mergeItems(first.items, itemsOf(REPORT, 'reviewer-security', 2), { now: NOW });
    expect(later.added).toHaveLength(3);
  });

  it('AUD-B6-1: an L joined by another reviewer\'s H becomes H/fix-round, in either order, and highsClosed sees the H', () => {
    const low = itemsOf('FINDINGS H=0 M=0 L=1\nFINDING L1 L defer time-zone @ src/report/day.ts:17 | local time', 'reviewer', 1);
    const high = itemsOf('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round time-zone @ src/report/day.ts:17 | wrong day', 'reviewer-security', 1);
    for (const order of [[...low, ...high], [...high, ...low]]) {
      const m = R.mergeItems([], order, { now: NOW });
      expect(m.items).toHaveLength(1);
      expect(m.items[0]).toMatchObject({ severity: 'H', mark: 'fix-round', status: 'open' });
    }
    // L parsed first: the item keeps the reviewer's key, the H is in `also`, and the merge gate counts it.
    const items = R.mergeItems([], [...low, ...high], { now: NOW }).items;
    expect(items[0].key).toBe('reviewer#1:L1');
    expect(items[0].also).toEqual(['reviewer-security#1:H1']);
    const o = { id: 'A', review_items: items };
    expect(R.highsClosed(o, 'reviewer-security', 1)).toBe(false);
    R.closeItem(o, 'reviewer#1:L1', { kind: 'fixed', ref: 'abc1234', now: NOW, by: 'test' });
    expect(R.highsClosed(o, 'reviewer-security', 1)).toBe(true);
    // An M joined to an L/defer takes the M and its mark; an L joined to an M keeps the M.
    const mid = itemsOf('FINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical time-zone @ src/report/day.ts:17 | x', 'reviewer-tests', 1);
    expect(R.mergeItems([], [...low, ...mid], { now: NOW }).items[0]).toMatchObject({ severity: 'M', mark: 'mechanical' });
    expect(R.mergeItems([], [...mid, ...low], { now: NOW }).items[0]).toMatchObject({ severity: 'M', mark: 'mechanical' });
  });

  it('a closed item is not raised by a later joined H: the H is its own open item; an equal or lower one still joins', () => {
    const low = itemsOf('FINDINGS H=0 M=0 L=1\nFINDING L1 L defer time-zone @ src/report/day.ts:17 | local time', 'reviewer', 1);
    const high = itemsOf('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round time-zone @ src/report/day.ts:17 | wrong day', 'reviewer-security', 1);
    const o = { id: 'A', review_items: R.mergeItems([], low, { now: NOW }).items };
    expect(R.closeItem(o, 'reviewer#1:L1', { kind: 'fixed', ref: 'abc1234', now: NOW, by: 'test' }).error).toBeUndefined();
    const m = R.mergeItems(o.review_items, high, { now: NOW });
    expect(m.items).toHaveLength(2);
    expect(m.items[0]).toMatchObject({ key: 'reviewer#1:L1', severity: 'L' });
    expect(m.items[0].status).not.toBe('open');
    expect(m.items[0].also).toBeUndefined();
    expect(m.items[1]).toMatchObject({ key: 'reviewer-security#1:H1', severity: 'H' });
    expect(R.highsClosed({ id: 'A', review_items: m.items }, 'reviewer-security', 1)).toBe(false);
    const lowToo = itemsOf('FINDINGS H=0 M=0 L=1\nFINDING L1 L defer time-zone @ src/report/day.ts:17 | same', 'reviewer-tests', 1);
    expect(R.mergeItems(o.review_items, lowToo, { now: NOW }).items).toHaveLength(1);
  });

  it('counts with no FINDING lines give one summary item that a fix or a rejection closes, with the worst severity', () => {
    const items = itemsOf('FINDINGS H=0 M=2 L=3', 'reviewer', 1);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: 'reviewer#1:X1', severity: 'M', file: null });
    expect(items[0].invalid).toBeTruthy();
    // FR-149: fixed (a commit with --fixed-elsewhere, or --done) too; never a task or the batch.
    expect(R.allowedKinds(items[0])).toEqual(['fixed', 'rejected']);
  });

  it.each([
    ['reviewer-tests', 'L defer other', 'No test has two receives at once.', 'closed'],
    ['reviewer', 'L defer test-weakening', 'The retry branch is untested; add a test.', 'closed'],
    ['reviewer-tests', 'L defer secret-leak', 'There is no test for the token in the log.', 'open'],
    ['reviewer-tests', 'L before-merge other', 'No test for the lock.', 'open'],
    ['reviewer-tests', 'M fix-round other', 'No test for the lock.', 'open'],
    ['reviewer-tests', 'L defer other', 'Repeats a.test.ts: remove this test.', 'open'],
    ['reviewer-tests', 'L defer test-weakening', 'No test covers the lock: its test is skipped now.', 'open'],
    ['reviewer-tests', 'L defer test-weakening', 'The test asserts on the mock, so no regression test would fail.', 'open'],
    ['reviewer-tests', 'L defer other', 'No test covers the lock without a mock.', 'open'], ['reviewer-tests', 'L defer other', 'No test for the refresh, and the token is logged.', 'open'], ['reviewer-tests', 'L defer other', 'No test shows that a second receive waits.', 'closed'],
    ...['when the token is logged', 'where the token leaks', 'if the token leaks', 'or for the logged token', 'plus the token is logged', '& the token is logged'].map((more) => ['reviewer-tests', 'L defer other', `No test for the refresh ${more}`, 'open']),
    ['reviewer-tests', 'L defer other', 'The refresh leaks the token when it is untested.', 'open'],
    ['reviewer-tests', 'L defer other', 'Add a regression test for the retry of the merge.', 'closed'],
  ])('a LOW that only asks for a test is closed when it is read: %s, %s, "%s" is %s', (reviewer, head, text, status) => {
    const sev = head[0];
    const [x] = R.mergeItems([], itemsOf(`FINDINGS H=0 M=${sev === 'M' ? 1 : 0} L=${sev === 'L' ? 1 : 0}\nFINDING ${sev}1 ${head} @ lib/a.js:3 | ${text}`, reviewer, 1), { now: NOW }).added;
    expect(x).toMatchObject({ status, disposition: status === 'open' ? null : { kind: 'rejected', ref: 'wont-fix' } });
  });

  it('a LOW that only asks for a test stays open when another reviewer has a finding at the same place', () => {
    const at = (cls: string, text: string, reviewer: string) => itemsOf(`FINDINGS H=0 M=0 L=1\nFINDING L1 L defer ${cls} @ lib/a.js:3 | ${text}`, reviewer, 1);
    const { items } = R.mergeItems([], [...at('other', 'No test for x.', 'reviewer-tests'), ...at('other', 'The error is dropped.', 'reviewer')], { now: NOW });
    expect(items).toMatchObject([{ status: 'open', also: ['reviewer#1:L1'] }]);
  });

  it.each([['reviewer', 1], ['reviewer-tests', 2], ['reviewer-tests', 1]])('a later finding of %s in round %i at the place of a closed "no test" one is an open item of its own', (who, round) => { const at = (text: string, by: string, n: number) => itemsOf('FINDINGS H=0 M=0 L=1\nFINDING L1 L defer other @ lib/a.js:3 | ' + text, by, n); const first = R.mergeItems([], at('No test for x.', 'reviewer-tests', 1), { now: NOW }).items; expect(R.mergeItems(first, at('The error is dropped.', who, round), { now: NOW }).items).toMatchObject([{ status: 'closed' }, { status: 'open' }]); });
  it('a clean report gives no item', () => {
    expect(itemsOf('FINDINGS H=0 M=0 L=0', 'reviewer', 1)).toEqual([]);
  });
});

describe('closing an item', () => {
  const fresh = () => ({ id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items });

  it('a mechanical finding moves to a task with a note, never without one, never to the batch, and never as a HIGH', () => {
    const o = fresh();
    const m1 = o.review_items[0];
    expect(R.closeItem(o, m1.key, { kind: 'batch', ref: 'B', note: 'x', now: NOW }).error).toMatch(/mechanical.*--commit or --reject.*--task <id> --note/);
    for (const note of [null, '', '  ']) expect(R.closeItem(o, m1.key, { kind: 'task', ref: 'B', note, now: NOW }).error).toMatch(/mechanical.*--commit or --reject.*--note/);
    expect(m1.status).toBe('open');
    expect(R.closeCommands('A', m1).join('\n')).toContain('reviewer#1:M1 --task <id> --note "<why it can wait>"');
    expect(R.allowedKinds({ ...m1, severity: 'H' })).toEqual(['fixed', 'rejected']);
    expect(R.closeItem(o, m1.key, { kind: 'task', ref: 'B', note: 'the file is another track\'s', now: NOW }).item).toMatchObject({
      status: 'closed',
      disposition: { kind: 'task', ref: 'B', note: 'the file is another track\'s' },
    });
  });

  it('a finding with no file stored cut at 200 characters is the same finding when it is read again whole', () => {
    const text = `${'word '.repeat(79)}end`;
    const whole = itemsOf(`FINDINGS H=0 M=0 L=1\nFINDING L1 L defer - @ - | ${text}`, 'reviewer', 1);
    expect(whole[0].text).toBe(text);
    const old = [{ ...whole[0], text: `${text.slice(0, 199).trim()}…`, status: 'closed', disposition: { kind: 'rejected', ref: 'wont-fix' } }];
    expect(R.mergeItems(old, whole, { now: NOW }).added).toEqual([]);
    const other = [{ ...whole[0], text: `another ${text}` }];
    expect(R.mergeItems(old, other, { now: NOW }).added).toHaveLength(1);
  });

  it('mechanical and before-merge take only fixed or rejected, or a task with a note; defer takes all four', () => {
    const o = fresh();
    const [m1, l1, l2] = o.review_items;
    expect(R.allowedKinds(m1)).toEqual(['fixed', 'task', 'rejected']);
    // IN-10 #38: a LOW marked before-merge may also go to a task, with a reason; never to the batch.
    expect(R.allowedKinds(l2)).toEqual(['fixed', 'task', 'rejected']);
    expect(R.allowedKinds(l1)).toEqual(['fixed', 'task', 'batch', 'rejected']);
    expect(R.closeItem(o, m1.key, { kind: 'task', ref: 'B', now: NOW }).error).toMatch(/mechanical.*fixed or rejected|only/);
    expect(R.closeItem(o, l2.key, { kind: 'batch', ref: 'B', now: NOW }).error).toMatch(/before-merge/);
    expect(R.closeItem(o, l2.key, { kind: 'task', ref: 'B', now: NOW }).error).toMatch(/--note/);
    expect(R.closeItem(o, l2.key, { kind: 'task', ref: 'B', note: 'a docs line, it can wait', now: NOW }).item).toMatchObject({
      status: 'closed',
      disposition: { kind: 'task', ref: 'B', note: 'a docs line, it can wait' },
    });
    // A MEDIUM before-merge still takes only fixed or rejected.
    expect(R.allowedKinds({ ...l2, severity: 'M' })).toEqual(['fixed', 'rejected']);
  });

  it('a rejection needs a reason code from the list and a sentence', () => {
    const o = fresh();
    const key = o.review_items[1].key;
    expect(R.closeItem(o, key, { kind: 'rejected', ref: 'nonsense', note: 'x', now: NOW }).error).toMatch(/false-positive/);
    expect(R.closeItem(o, key, { kind: 'rejected', ref: 'false-positive', note: '', now: NOW }).error).toMatch(/--note/);
    const r = R.closeItem(o, key, { kind: 'rejected', ref: 'false-positive', note: 'the day is UTC already', now: NOW, by: 'owner' });
    expect(r.item).toMatchObject({ status: 'closed', disposition: { kind: 'rejected', ref: 'false-positive', note: 'the day is UTC already' } });
    expect(R.closeItem(o, key, { kind: 'rejected', ref: 'false-positive', note: 'again', now: NOW }).error).toMatch(/already closed/);
  });

  it('finds an item by its key (any case) or by a code that is unique on the task', () => {
    const o = fresh();
    expect(R.findItem(o, 'REVIEWER#1:m1').item.code).toBe('M1');
    expect(R.findItem(o, 'L1').item.key).toBe('reviewer#1:L1');
    o.review_items = R.mergeItems(o.review_items, itemsOf(REPORT.replace(':17', ':18'), 'reviewer-security', 1), { now: NOW }).items;
    expect(R.findItem(o, 'L1').error).toMatch(/2 items/);
  });

  it('a commit must be in the base and, when the item has a file, change it', () => {
    const x = fresh().review_items[0];
    expect(R.commitError(x, { sha: 'zz', full: null, inBase: false, touched: [] })).toMatch(/hex/);
    expect(R.commitError(x, { sha: 'abcd', full: null, inBase: false, touched: [] })).toMatch(/no commit/);
    expect(R.commitError(x, { sha: 'abcd', full: 'abcd1234', inBase: false, touched: [] })).toMatch(/not in/);
    expect(R.commitError(x, { sha: 'abcd', full: 'abcd1234', inBase: true, touched: ['src/other.ts'] })).toMatch(/does not change/);
    expect(R.commitError(x, { sha: 'abcd', full: 'abcd1234', inBase: true, touched: ['src/api/save.ts'] })).toBeNull();
    // IN-10 #38/#45: a commit on the task's own branch counts before the merge.
    expect(R.commitError(x, { sha: 'abcd', full: 'abcd1234', inBase: false, inBranch: true, touched: ['src/api/save.ts'] })).toBeNull();
    expect(R.commitError(x, { sha: 'abcd', full: 'abcd1234', inBase: false, inBranch: false, branch: 'queue/A', touched: [] })).toMatch(/or on queue\/A/);
    const noFile = fresh().review_items[2];
    expect(R.commitError(noFile, { sha: 'abcd', full: 'abcd1234', inBase: true, touched: [] })).toBeNull();
  });

  // IN-10c #2: a fix in another file closes the item when there is evidence, and counts as fixed (never rejected).
  it('accepts a fix in another file with evidence: docs for a docs finding, a named file, the id in the message, or --fixed-elsewhere', () => {
    const base = { sha: 'abcd', full: 'abcd1234', inBase: true };
    const item = (file: string, text: string) => ({ key: 'reviewer#1:L3', code: 'L3', file, text });
    // A docs finding on a source file, fixed by a README paragraph.
    const docs = item('src/service.ts', 'the new option is not documented anywhere');
    expect(R.commitCheck(docs, { ...base, touched: ['README.md'] })).toMatchObject({ evidence: 'docs' });
    expect(R.commitCheck(docs, { ...base, touched: ['plugin/docs/queue.md'] })).toMatchObject({ evidence: 'docs' });
    // A docs change is no evidence for a finding that does not ask for docs.
    const bug = item('src/service.ts', 'the write result is ignored');
    expect(R.commitCheck(bug, { ...base, touched: ['README.md'] }).error).toMatch(/does not change src\/service\.ts/);
    // The finding text names the file the commit changes.
    const named = item('index.html', 'the script tag needs the base path from vite.config.ts');
    expect(R.commitCheck(named, { ...base, touched: ['vite.config.ts'] })).toMatchObject({ evidence: 'named-file' });
    // The commit message names the finding id.
    expect(R.commitCheck(bug, { ...base, touched: ['src/other.ts'], message: 'fix: reviewer#1:L3, check the result' })).toMatchObject({ evidence: 'message' });
    // None holds: the plain refusal, with the way out named; --fixed-elsewhere accepts it with the reason.
    const plain = R.commitCheck(bug, { ...base, touched: ['src/other.ts'], message: 'fix: something' });
    expect(plain.error).toMatch(/does not change src\/service\.ts.*--fixed-elsewhere/);
    expect(R.commitCheck(bug, { ...base, touched: ['src/other.ts'], elsewhere: 'the check moved to the caller' })).toMatchObject({ evidence: 'elsewhere' });
    // The note says how it was accepted; the kind stays fixed.
    expect(R.evidenceNote({ evidence: 'elsewhere' }, 'the check moved to the caller')).toBe('fixed elsewhere: the check moved to the caller');
    expect(R.evidenceNote({ evidence: 'docs' })).toMatch(/fixed in the docs/);
    expect(R.evidenceNote({ evidence: 'file' })).toBeNull();
    // The own file is still evidence 'file', and the base checks come first.
    expect(R.commitCheck(bug, { ...base, touched: ['src/service.ts'] })).toMatchObject({ evidence: 'file' });
    expect(R.commitCheck(bug, { ...base, inBase: false, touched: ['README.md'], elsewhere: 'x' }).error).toMatch(/not in/);
  });
});

// SCOPE-ASK-1. The commands that ask and the answer that closes: __tests__/reviewItemsFlow.test.ts.
describe('when the owner is asked before scope drift is closed without a fix', () => {
  const key = 'reviewer#1:M1';
  const item = (more: object = {}) => ({ key, code: 'M1', severity: 'M', class: 'scope-drift', status: 'open', file: 'a/b.js', line: 3, text: 'the c part is missing', round: 1, ...more });
  const reject = { kind: 'rejected', ref: 'wont-fix', note: 'n' };
  const asks = (x: object, way: object = reject, o: object = {}, queue: object = {}) => {
    const t = { id: 'T', title: 'T', review_items: [x, item({ key: 'reviewer#1:M2', code: 'M2' }), item({ key: 'reviewer#1:L1', code: 'L1', severity: 'L' })], ...o };
    return R.scopeToAsk({ tasks: [t], ...queue }, t, [t.review_items[0]], way).length > 0;
  };
  const answered = (answer: string, by = 'owner', q: object = {}, id = 'Q-1') => ({
    question: { [id]: { text: `May ${key} be left out?`, ...q } },
    resolved: [id],
    resolutions: { [id]: { answer, by, time: NOW } },
  });
  const waits = { merge_waiting_on: ['Q-1'] };

  it('every way that is no fix asks for a HIGH or MEDIUM; a fix, a LOW and another class do not', () => {
    for (const way of [reject, { ...reject, ref: 'false-positive' }, { kind: 'task', ref: 'B' }, { kind: 'batch', ref: 'batch' }]) {
      expect(asks(item(), way), JSON.stringify(way)).toBe(true);
      expect(asks(item({ severity: 'H' }), way)).toBe(true);
    }
    expect(asks(item(), { kind: 'fixed', ref: 'abc' })).toBe(false);
    expect(asks(item({ severity: 'L' }))).toBe(false);
    expect(asks(item({ class: 'unchecked-error' }))).toBe(false);
  });

  it('open wiring for its file, or for a file it names, covers it; closed wiring and another file do not', () => {
    const wired = (file: string, status = 'open', x = item()) => asks(x, reject, { wiring: [{ id: 'W1', file, status }] });
    expect(wired('a/b.js')).toBe(false);
    expect(wired('src/app.ts', 'open', item({ text: 'no line in src/app.ts:12 yet' }))).toBe(false);
    expect(wired('a/b.js', 'closed')).toBe(true);
    expect(wired('src/app.ts')).toBe(true);
  });

  it('an owner answer that names it is enough, unless it asks for the part, is not the owner\'s or belongs to another task', () => {
    expect(asks(item(), reject, waits, answered('Yes, leave it out'))).toBe(false);
    for (const no of ['Fix it', 'No', 'nei, det må med']) expect(asks(item(), reject, waits, answered(no)), no).toBe(true);
    expect(asks(item(), reject, waits, answered('Yes', 'orchestrator'))).toBe(true);
    expect(asks(item(), reject, {}, answered('Yes'))).toBe(true);
    expect(asks(item(), reject, waits, answered('Yes', 'owner', { text: 'May reviewer#1:M11 be left out?' }))).toBe(true);
    expect(asks(item(), reject, { merge_waiting_on: ['T.fixcap1'] }, answered('Another fix round', 'owner', {}, 'T.fixcap1'))).toBe(true);
  });

  it('a duplicate of a HIGH or MEDIUM that is open or fixed asks nothing; of itself, a LOW, a rejected one or one closed in the same call it asks', () => {
    const dup = (note: string, more: object = {}, o: object = {}) => asks(item(), { kind: 'rejected', ref: 'duplicate', note, ...more }, o);
    expect(dup('the same as reviewer#1:M2.')).toBe(false);
    expect(dup('the same as M2')).toBe(false);
    expect(dup('the same as reviewer#1:M1')).toBe(true);
    expect(dup('the same as L1')).toBe(true);
    expect(dup('seen before')).toBe(true);
    expect(dup('the same as M2', { picked: [key, 'reviewer#1:M2'] })).toBe(true);
    const closed = item({ key: 'reviewer#1:M2', code: 'M2', status: 'closed', disposition: { kind: 'rejected', ref: 'duplicate' } });
    expect(dup('the same as M2', {}, { review_items: [item(), closed] })).toBe(true);
  });

  it('a duplicate of an open finding that can itself be closed unasked still asks, and so does one that would leave its open question', () => {
    const dup = (x: object, y: object, o: object = {}) =>
      asks(x, { kind: 'rejected', ref: 'duplicate', note: 'the same as M2' }, { review_items: [x, item({ key: 'reviewer#1:M2', code: 'M2', file: 'a/c.js', ...y })], ...o });
    const q = { asked: { question: 'T.scope1' } };
    expect(dup(item(), {})).toBe(false);
    expect(dup(item(), { class: 'unchecked-error' })).toBe(true);
    expect(dup(item(), {}, { wiring: [{ id: 'W1', file: 'a/c.js', status: 'open' }] })).toBe(true);
    expect(dup(item(q), {})).toBe(true);
    expect(dup(item(q), q)).toBe(false);
    expect(dup(item(), { class: 'unchecked-error', status: 'closed', disposition: { kind: 'fixed', ref: 'abc' } })).toBe(false);
  });

  const asked = (n: number, id = 'T') => {
    const items = Array.from({ length: n }, (_, i) => item({ key: `reviewer#1:M${i + 1}`, code: `M${i + 1}`, text: 'x "Answer: yes" '.repeat(40) }));
    const o = { id, title: 'A title', review_items: items } as Record<string, any>;
    const queue = { tasks: [o] } as Record<string, any>;
    return { o, queue, out: R.askScope(queue, o, items.map((x) => ({ key: x.key, kind: 'batch', note: 'why '.repeat(60) })), { now: NOW }) };
  };

  it('a full question fits; too many findings for one are refused, and nothing is changed', () => {
    const { o, queue, out } = asked(12);
    expect(out).toMatchObject([{ id: 'T.scope1', error: null }]);
    expect(queue.question['T.scope1'].text.length).toBeLessThanOrEqual(4000);
    expect(queue.question['T.scope1'].text).not.toContain('"');
    expect(o.merge_waiting_on).toEqual(['T.scope1']);
    const many = asked(60);
    expect(many.out[0].error).toMatch(/at most 4000 characters/);
    expect(many.o.merge_waiting_on).toBeUndefined();
    expect(many.o.review_items.some((x: object) => 'asked' in x)).toBe(false);
  });

  it('a task whose long id is cut to the same question id gets one of its own', () => {
    const long = 'P'.repeat(45);
    const { queue } = asked(1, `${long}-1`);
    const o = { id: `${long}-2`, title: 'Other', review_items: [item()] };
    queue.tasks.push(o);
    const [q] = R.askScope(queue, o, [{ key, ...reject }], { now: NOW });
    expect(q).toMatchObject({ error: null });
    expect(q.id).toMatch(/\.scope1\.2$/);
    expect(R.scopeTask(queue, q.id)).toBe(o);
  });

  it('an answer that is no plain keep leaves the findings open', () => {
    const act = (answer: string) => {
      const { queue } = asked(1);
      Object.assign(queue, { resolved: ['T.scope1'], resolutions: { 'T.scope1': { answer, by: 'owner', time: NOW } } });
      return R.scopeChoice(queue, 'T.scope1', answer, { by: 'owner', now: NOW }).action;
    };
    expect(['Keep it as delivered', 'ja', 'som anbefalt'].map(act)).toEqual(['keep', 'keep', 'keep']);
    expect(['Fix it', 'Fix it (note: soon)'].map(act)).toEqual(['fix', 'fix']);
    expect(['Keep it as delivered (note: but add the text)', 'hm', 'Merge now, fix later'].map(act)).toEqual(['read', 'read', 'read']);
    expect(R.scopeChoice({ tasks: [] }, 'Q-1', 'Yes', { now: NOW })).toBeNull();
  });
});

describe('the done refusal', () => {
  it('names each open item, prints each closing form once with the items it is for, and is null when all are closed', () => {
    const o = { id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items };
    const lines: string[] = R.refusalLines(o, { cli: 'ravenseat' });
    expect(lines[0]).toMatch(/NOT DONE: A has 3 open review item/);
    expect(lines.slice(1, 4)).toEqual(o.review_items.map((x: object) => `  ${R.itemLine(x)}`));
    // A finding fixed outside git (FB-1 #72) is closed as fixed too, so the hint names it wherever a commit closes one.
    // A form that not every open item takes names the ones that do.
    expect(lines.filter((l) => l.includes('review-item A <item> '))).toEqual([
      '  ravenseat review-item A <item> --commit <sha>  or  ravenseat review-item A <item> --done "<what>"',
      '  ravenseat review-item A <item> --task <id> --note "<why it can wait>"  (reviewer#1:M1, reviewer#1:L2)',
      '  ravenseat review-item A <item> --task <id>  (reviewer#1:L1)',
      '  ravenseat review-item A <item> --batch  (reviewer#1:L1)',
      expect.stringContaining('ravenseat review-item A <item> --reject <'),
    ]);
    expect(lines.join('\n')).toContain('ravenseat review-item A --defer-all-L');
    expect(lines.join('\n')).not.toContain('--fixed-elsewhere');
    for (const x of o.review_items) x.status = 'closed';
    expect(R.refusalLines(o)).toBeNull();
  });
  // fb2 item 4: the guide's list of ways to close an item names --done too (it listed only --commit as "fixed").
  it('the orchestration guide lists --done next to --commit', () => {
    const fs = require('node:fs'); // eslint-disable-line @typescript-eslint/no-require-imports
    const path = require('node:path'); // eslint-disable-line @typescript-eslint/no-require-imports
    const doc = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'orchestration.md'), 'utf8');
    expect(doc).toContain('ravenseat review-item <id> reviewer#1:M3 --done "<what>"');
  });

  it('the stop is on by default, off with reviewItems.stop false, and off in lite mode', () => {
    expect(R.stopOn({})).toBe(true);
    expect(R.stopOn({ reviewItems: { stop: false } })).toBe(false);
    expect(R.stopOn({ mode: 'lite' })).toBe(false);
    expect(R.stopOn({ mode: 'lite', reviewItems: { stop: true } })).toBe(true);
  });
});

describe('the merge gate', () => {
  const report = (text: string) => RES.reportFindings(text);
  it('every chosen reviewer must have a report after the last receive, and H>0 stops', () => {
    const at = '2026-11-16T09:00:00.000Z';
    const g = R.reviewGate({
      required: ['reviewer', 'reviewer-security'],
      since: at,
      reports: [
        { type: 'reviewer', time: '2026-11-16T08:00:00.000Z', report: report('FINDINGS H=0 M=0 L=0') },
        { type: 'reviewer', time: '2026-11-16T09:30:00.000Z', report: report('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.ts | no check') },
      ],
    });
    expect(g.missing).toEqual(['reviewer-security']);
    expect(g.high).toEqual([{ type: 'reviewer', H: 1 }]);
    expect(R.gateLines('A', g, { cli: 'ravenseat' }).join('\n')).toMatch(/--allow-unreviewed/);
  });

  it('the newest report of a reviewer counts: a fix round that cleared the H passes', () => {
    const g = R.reviewGate({
      required: ['reviewer'],
      since: '2026-11-16T09:00:00.000Z',
      reports: [
        { type: 'reviewer', time: '2026-11-16T09:10:00.000Z', report: report('FINDINGS H=1 M=0 L=0') },
        { type: 'reviewer', time: '2026-11-16T09:50:00.000Z', report: report('FINDINGS H=0 M=0 L=0') },
      ],
    });
    expect(g).toMatchObject({ missing: [], high: [], stale: null });
  });

  it('the light review is advice: reviewer-light missing or with H does not stop the merge, a class reviewer does', () => {
    const g = R.reviewGate({
      required: ['reviewer-light', 'reviewer'],
      since: '2026-11-16T09:00:00.000Z',
      reports: [{ type: 'reviewer-light', time: '2026-11-16T09:10:00.000Z', report: report('FINDINGS H=1 M=0 L=0') }],
    });
    expect(g).toMatchObject({ missing: ['reviewer'], high: [] });
    expect(R.reviewGate({ required: ['reviewer-light'], since: null, reports: [] })).toMatchObject({ missing: [], high: [], stale: null });
  });

  it('no chosen reviewers is no requirement; requireFindings false turns the gate off', () => {
    expect(R.reviewGate({ required: [], since: null, reports: [] })).toMatchObject({ missing: [], high: [], stale: null });
    // No reviewer chosen: a moved tip is no stale review either.
    expect(R.mergeGate({ review_sha: 'a'.repeat(40), review_at: NOW }, { tip: 'b'.repeat(40), reports: [] }).stale).toBeNull();
    expect(R.requireOn({})).toBe(true);
    expect(R.requireOn({ review: { requireFindings: false } })).toBe(false);
  });
});

// FINDINGS-VALIDATE-1: what is wrong with a report, in one line, and a report without all three counts never counts.
describe('the report check (reportProblem)', () => {
  const T0 = '2026-12-22T09:00:00.000Z';
  const T1 = '2026-12-22T09:10:00.000Z';
  const SHA = 'a'.repeat(40);
  const problem = (text: string) => R.reportProblem(RES.reportFindings(text));
  const logic = {
    REVIEWER_TYPES: ['reviewer'],
    reportFindings: RES.reportFindings,
    lastAnswer: (t: string) => t.split('||')[1] || null,
    firstUserMessage: (t: string) => t.split('||')[0],
  };
  const read = (answer: string) =>
    R.reportsOf([{ type: 'reviewer', row: { time: T1 }, text: `${R.bindingLine({ sha: SHA, round: 1 })}||${answer}` }], ['reviewer'], logic);
  const task = { id: 'A', review_reviewers: ['reviewer'], review_sha: SHA, review_at: T0 };
  const gate = (answer: string) => R.mergeGate(task, { tip: SHA, reports: read(answer) });
  const stop = (answer: string) => (R.gateLines('A', gate(answer), { cli: 'ravenseat' }) ?? []).join('\n');

  it('a FINDINGS line after a preamble and bullet-prefixed FINDING lines are parsed', () => {
    const text = 'I read the package.\n\nHere is the report:\n- FINDINGS H=0 M=1 L=1\n- FINDING M1 M mechanical other @ src/a.ts:3 | x\n* FINDING L1 L defer other @ src/a.ts:4 | y';
    expect(problem(text)).toBeNull();
    expect(gate(text)).toMatchObject({ missing: [], high: [] });
    expect(read(text)[0]).not.toHaveProperty('problem');
    expect(RES.reportFindings(text).items.map((x: { code: string }) => x.code)).toEqual(['M1', 'L1']);
  });

  it('no FINDINGS line: refused, and the stop says the reviewer answered without one', () => {
    expect(problem('The code looks fine to me.')).toMatch(/^no FINDINGS line/);
    expect(gate('The code looks fine to me.').missing).toEqual(['reviewer']);
    expect(stop('The code looks fine to me.')).toMatch(/reviewer answered, but its report does not count: no FINDINGS line \(want `FINDINGS H=<n> M=<n> L=<n>`\)/);
  });

  it('REVIEW-BLOCKED-1 acceptance 2: a transcript answer that starts with REVIEW BLOCKED is missing, with its reason', () => {
    const text = 'REVIEW BLOCKED: no file could be opened\nFINDINGS H=0 M=0 L=0';
    const why = 'it could not read the change (REVIEW BLOCKED: no file could be opened)';
    expect(gate(text)).toMatchObject({ missing: ['reviewer'], high: [], unread: [{ type: 'reviewer', problem: why }] });
    expect(stop(text)).toContain(`reviewer answered, but its report does not count: ${why}`);
    expect(R.reportProblem(RES.reportFindings(text), text)).toBe(why);
    // What verified the merge (cli/merge/afterMerge.mjs): with a plugin's choice of reviewers these reports are read.
    const o = { id: 'A', review_choice: { by: 'p' }, review_reviewers: ['reviewer'] };
    const checks = (answer: string) =>
      CONTROLS.verification({ quickGates: true, doneCommand: false, reviewed: HELP.agentReviewed(o, [], { tip: SHA, reports: () => read(answer) }) }).checks;
    expect(checks(text)).toEqual(['quick gates']);
    expect(checks('FINDINGS H=0 M=0 L=0\nUnverified: one point, because no server.')).toEqual(['quick gates', 'agent review']);
  });

  it.each([
    ['FINDINGS H=0 L=2', /has no M count/],
    ['FINDINGS H=0', /has no M, L count/],
    ['FINDING L1 L defer other @ src/a.ts:4 | y', /^no FINDINGS line/],
  ])('missing severity counts are never accepted: %s', (text, why) => {
    expect(problem(text)).toMatch(why);
    expect(gate(text).missing).toEqual(['reviewer']);
    // The note is what auto-defer stops on (lib/autonomy.js deferDoubt).
    expect(read(text)[0].report.note).toMatch(why);
  });

  it('an incomplete newer report is not covered by an older whole one; the findings still become items', () => {
    const old = { ...read('FINDINGS H=0 M=0 L=0')[0], time: '2026-12-22T09:05:00.000Z' };
    const newer = read('FINDINGS H=1 L=0\nFINDING H1 H fix-round other @ src/a.ts:4 | y')[0];
    // Its H stays a HIGH stop: only missing would pass on a warning (lib/mergeGuard.js reviewGateSoft).
    expect(R.mergeGate(task, { tip: SHA, reports: [old, newer] })).toMatchObject({ missing: ['reviewer'], high: [{ type: 'reviewer', H: 1 }] });
    expect(R.itemsFromReport(newer.report, { reviewer: 'reviewer', round: 1 })[0]).toMatchObject({ code: 'H1', severity: 'H' });
  });

  it('a file report gets the same check', () => {
    const files = [{ name: 'review-reviewer-codex.md', time: T1, text: `${R.bindingLine({ sha: SHA, round: 1 })}\nFINDINGS H=0 L=0` }];
    const reports = R.fileReportsOf(files, ['reviewer'], logic, { clients: ['codex'] });
    expect(R.mergeGate(task, { tip: SHA, reports }).missing).toEqual(['reviewer']);
  });

  it('a malformed FINDING line and counts without lines are named; they still count for the gate as before', () => {
    const bad = 'FINDINGS H=0 M=0 L=1\nFINDING L1 L scope-drift @ src/a.ts:4 | no mark';
    expect(problem(bad)).toMatch(/1 FINDING line does not parse: the mark "scope-drift" is not allowed on L \(defer, before-merge\)/);
    expect(gate(bad).missing).toEqual([]);
    expect(problem('FINDINGS H=0 M=2 L=0')).toMatch(/M=2 without FINDING lines/);
    expect(problem('FINDINGS H=0 M=0 L=2\nFINDING L1 L defer other @ - | y')).toMatch(/differ/);
  });

  it('a reviewer still running (no done row) is only missing, with no report problem', () => {
    const running = [{ ...read('Reading the diff.')[0], time: null }];
    const g = R.mergeGate(task, { tip: SHA, reports: running });
    expect(g.missing).toEqual(['reviewer']);
    expect(g.unread).toBeUndefined();
  });
});

// REVIEW-SHA-1 (LOG-1, LOG-12 and B4 of the logic reviews 13.12 and 14.12): the review must cover the tip and the round.
describe('the review binding: tip, commit and round', () => {
  const report = (text: string) => RES.reportFindings(text);
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const T1 = '2026-12-13T12:00:00.000Z';
  const FIX = '2026-12-13T12:03:00.000Z';
  const T2 = '2026-12-13T12:05:00.000Z';
  const at = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString();
  const clean = report('FINDINGS H=0 M=0 L=0');
  const high = report('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.ts | no check');
  // Round 1 reviewed A at T1; a fix round at FIX; round 2 receive at T2 on B.
  const round1 = { id: 'A', review_reviewers: ['reviewer'], review_sha: A, review_at: T1, resumed: [] as object[] };
  const round2 = { ...round1, review_sha: B, review_at: T2, resumed: [{ reason: 'fix', time: FIX }] };

  it('bindingLine and bindingOf: the line receive writes is read back; none, a short sha or two that disagree is null', () => {
    const line = R.bindingLine({ sha: A, round: 2 });
    expect(R.bindingOf(`You are reviewer for track A.\n${line}\n`)).toEqual({ sha: A, round: 2 });
    expect(R.bindingOf('You are reviewer for track A.')).toBeNull();
    expect(R.bindingOf(null)).toBeNull();
    expect(R.bindingOf('Review binding: commit abc123, review round 1')).toBeNull();
    expect(R.bindingOf(`${line}\n${R.bindingLine({ sha: B, round: 2 })}`)).toBeNull();
    expect(R.bindingOf(`${line}\n${line}`)).toEqual({ sha: A, round: 2 });
    // Fix round 1 (H1): the dispatch message is a pointer to the prompt that carries the binding on its own.
    const msg = R.reviewerMessage('C:\\s\\rev-A\\reviewer-reviewer.md', line);
    expect(msg).toMatch(/^Your review task is in C:\\s\\rev-A\\reviewer-reviewer\.md: read it first/);
    expect(R.bindingOf(msg)).toEqual({ sha: A, round: 2 });
    // The cost link still finds the task in it (the rev-<id> path).
    const transcript = `${JSON.stringify({ type: 'user', message: { content: msg } })}\n`;
    expect(RES.missionNamesTask(transcript, 'A')).toBe(true);
  });

  it('reportsOf reads the binding from the mission, never from the answer', () => {
    const logic = {
      REVIEWER_TYPES: ['reviewer'],
      reportFindings: RES.reportFindings,
      lastAnswer: (t: string) => t.split('||')[1],
      firstUserMessage: (t: string) => t.split('||')[0],
    };
    const agents = [
      { type: 'reviewer', row: { time: T2 }, text: `${R.bindingLine({ sha: A, round: 1 })}||FINDINGS H=0 M=0 L=0` },
      { type: 'reviewer', row: { time: T2 }, text: `mission without a line||FINDINGS H=0 M=0 L=0\n${R.bindingLine({ sha: B, round: 2 })}` },
    ];
    const got = R.reportsOf(agents, ['reviewer'], logic);
    expect(got.map((r: { bound: unknown }) => r.bound)).toEqual([{ sha: A, round: 1 }, null]);
  });

  it('gateOf reads the record: the chosen reviewers, the receive time, review_sha and the round at review_at', () => {
    expect(R.gateOf(round2)).toEqual({ required: ['reviewer'], since: T2, sha: B, round: 2 });
    expect(R.gateOf({ review_reviewers: ['reviewer'] })).toMatchObject({ sha: null, round: null });
  });

  it('acceptance 1: a commit after the review stops the merge as a stale review, the same tip passes', () => {
    const reports = [{ type: 'reviewer', time: at(T1, 10), report: clean, bound: { sha: A, round: 1 } }];
    const same = R.mergeGate(round1, { tip: A, reports });
    expect(same).toMatchObject({ missing: [], high: [], stale: null });
    expect(R.gateLines('A', same, { cli: 'ravenseat' })).toBeNull();
    const moved = R.mergeGate(round1, { tip: B, reports });
    expect(moved.stale).toEqual({ sha: A, tip: B });
    const text = R.gateLines('A', moved, { cli: 'ravenseat' }).join('\n');
    expect(text).toMatch(/review stale, receive again: the review covered aaaaaaaaaaaa and the branch is at bbbbbbbbbbbb/);
    expect(text).toContain('ravenseat receive A (a delta review covers only the new commits)');
    expect(text).toContain('--allow-unreviewed');
    // A tip that could not be read is stale too (fail closed).
    expect(R.mergeGate(round1, { tip: null, reports }).stale).toEqual({ sha: A, tip: null });
  });

  it('acceptance 2 (LOG-12): a round-1 reviewer ending after round 2 began does not count; round 2 still waits', () => {
    const late = { type: 'reviewer', time: at(T2, 1), report: clean, bound: { sha: A, round: 1 } };
    const g = R.mergeGate(round2, { tip: B, reports: [late] });
    expect(g.missing).toEqual(['reviewer']);
    expect(R.gateLines('A', g, { cli: 'ravenseat' }).join('\n')).toMatch(/only a report for commit bbbbbbbbbbbb, review round 2 counts/);
    // The late report stays in the history with its own round and commit (the item keys and sha come from them).
    expect(R.reportRound(round2, late)).toBe(1);
    expect(R.reviewedSha(round2, late.time, late.bound)).toBe(A);
    // The same commit in a later round (a fix round with no commit) is an earlier round's report too.
    expect(R.mergeGate({ ...round2, review_sha: A }, { tip: A, reports: [late] }).missing).toEqual(['reviewer']);
    // Round 2's own report passes.
    const own = { type: 'reviewer', time: at(T2, 2), report: clean, bound: { sha: B, round: 2 } };
    expect(R.mergeGate(round2, { tip: B, reports: [late, own] })).toMatchObject({ missing: [], high: [], stale: null });
  });

  it('cicd-RV9 (REVIEW-SHA-1 L3): a reviewer that answered after the receive but is bound elsewhere or not at all is named, with why', () => {
    // Continued with SendMessage for round 2: its first message still carries round 1's binding.
    const continued = { type: 'reviewer', time: at(T2, 3), report: clean, bound: { sha: A, round: 1 } };
    const g = R.mergeGate(round2, { tip: B, reports: [continued] });
    expect(g.missing).toEqual(['reviewer']);
    expect(g.unbound).toEqual([{ type: 'reviewer', bound: { sha: A, round: 1 } }]);
    const text = R.gateLines('A', g, { cli: 'rs' }).join('\n');
    expect(text).toMatch(/reviewer answered for commit aaaaaaaaaaaa, review round 1: the binding is read from the reviewer's first message only/);
    expect(text).toContain('start a new reviewer with the message rs receive A printed');
    // Started with a message that left the binding out.
    const none = R.mergeGate(round2, { tip: B, reports: [{ ...continued, bound: null }] });
    expect(R.gateLines('A', none, { cli: 'rs' }).join('\n')).toMatch(/reviewer answered with no review binding in its first message/);
    // No report after the receive at all: missing, with no hint.
    const silent = R.mergeGate(round2, { tip: B, reports: [{ ...continued, time: at(T1, 1) }] });
    expect(silent.unbound).toBeUndefined();
    expect(R.gateLines('A', silent, { cli: 'rs' }).join('\n')).not.toMatch(/first message only/);
    // A bound report present: no unbound entry, the gate passes.
    const own = { ...continued, bound: { sha: B, round: 2 } };
    expect(R.mergeGate(round2, { tip: B, reports: [continued, own] }).unbound).toBeUndefined();
  });

  it('acceptance 2, two clients in one role: the newest report of the current round decides, an earlier round never', () => {
    const current = { type: 'reviewer', time: at(T2, 1), report: clean, bound: { sha: B, round: 2 } };
    const lateOld = { type: 'reviewer', time: at(T2, 9), report: high, bound: { sha: A, round: 1 } };
    // The old round's H, later than the current report, neither stops nor passes the gate in its place.
    expect(R.mergeGate(round2, { tip: B, reports: [current, lateOld] })).toMatchObject({ missing: [], high: [] });
    expect(R.mergeGate(round2, { tip: B, reports: [lateOld] }).missing).toEqual(['reviewer']);
    // A second client of the current round with an H is the newest, so it stops.
    const second = { ...current, time: at(T2, 5), report: high };
    expect(R.mergeGate(round2, { tip: B, reports: [current, second] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
  });

  it('FILL-MSG-1B: an H=1 report whose H item of the gate round is closed merges; an open item or no items stops', () => {
    const own = { type: 'reviewer', time: at(T1, 2), report: high, bound: { sha: A, round: 1 } };
    const item = R.itemsFromReport(high, { reviewer: 'reviewer', round: 1, sha: A })[0];
    expect(item).toMatchObject({ key: 'reviewer#1:H1', severity: 'H', status: 'open' });
    const closed = { ...item, status: 'closed', disposition: { kind: 'fixed', ref: 'c'.repeat(40) } };
    // No items at all: the stop holds (fail closed).
    expect(R.mergeGate(round1, { tip: A, reports: [own] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
    // Its H item still open: the stop holds.
    expect(R.mergeGate({ ...round1, review_items: [item] }, { tip: A, reports: [own] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
    // Closed: it merges, and gateLines has nothing to say.
    const g = R.mergeGate({ ...round1, review_items: [closed] }, { tip: A, reports: [own] });
    expect(g).toMatchObject({ missing: [], high: [], stale: null });
    expect(R.gateLines('A', g, { cli: 'ravenseat' })).toBeNull();
    // One closed and one open H item of the same reviewer and round: still a stop.
    const open2 = { ...item, key: 'reviewer#1:H2', code: 'H2' };
    expect(R.mergeGate({ ...round1, review_items: [closed, open2] }, { tip: A, reports: [own] }).high).toHaveLength(1);
    // A closed H item of an earlier round, or of another reviewer, does not stand in for this round's.
    const r2own = { ...own, time: at(T2, 2), bound: { sha: B, round: 2 } };
    expect(R.mergeGate({ ...round2, review_items: [closed] }, { tip: B, reports: [r2own] }).high).toHaveLength(1);
    const other = { ...closed, reviewer: 'reviewer-tests', key: 'reviewer-tests#1:H1' };
    expect(R.mergeGate({ ...round1, review_items: [other] }, { tip: A, reports: [own] }).high).toHaveLength(1);
    // The finding joined another reviewer's closed H item (also): it counts as closed.
    expect(R.mergeGate({ ...round1, review_items: [{ ...other, also: ['reviewer#1:H1'] }] }, { tip: A, reports: [own] }).high).toEqual([]);
  });

  describe('REVIEW-GATE-GRANT-1: only reports of the current commit and round say which HIGHs are open', () => {
    const own = { type: 'reviewer', time: at(T1, 2), report: high, bound: { sha: A, round: 1 } };
    const item = R.itemsFromReport(high, { reviewer: 'reviewer', round: 1, sha: A })[0];
    const closed = { ...item, status: 'closed', disposition: { kind: 'fixed', ref: 'c'.repeat(40) } };
    const task = { ...round1, review_items: [closed] };
    const otherHigh = report('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round injection @ src/old.ts:3 | raw query');
    const stops = [{ type: 'reviewer', H: 1 }];
    const gates = (o: object, reports: object[]) => [R.mergeGate(o, { tip: A, reports }).high, R.doneGate(o, { reports }).high];

    it.each([
      ['no binding', { bound: null }],
      ['another commit in the same round', { bound: { sha: B, round: 1 } }],
      ['an older round', { bound: { sha: A, round: 0 } }],
      ['no binding, from before the receive', { bound: null, time: at(T1, -5) }],
    ])('a report with %s adds no open HIGH', (_label, extra) => {
      const stray = { ...own, report: otherHigh, ...extra };
      for (const reports of [[own, stray], [stray, own]]) expect(gates(task, reports)).toEqual([[], []]);
    });

    it('a HIGH of the current commit and round still stops, also when it is not on the task yet', () => {
      const second = { ...own, report: otherHigh, time: at(T1, 4) };
      for (const reports of [[own, second], [second, own]]) expect(gates(task, reports)).toEqual([stops, stops]);
      expect(gates({ ...round1, review_items: [] }, [own])).toEqual([stops, stops]);
      expect(gates({ ...round1, review_items: [item] }, [own])).toEqual([stops, stops]);
    });

    describe('the real order: every report is registered as items first, then the gates read the task', () => {
      const h = (line: number, sev = 'H') => report(`FINDINGS H=0 M=0 L=0\nFINDING ${sev}1 ${sev} fix-round injection @ src/a.ts:${line} | raw query`);
      const NONE = { type: 'reviewer', time: at(T1, 3), bound: null };
      const MINE = { type: 'reviewer', time: at(T1, 2), bound: { sha: A, round: 1 } };
      const register = (o: { review_items?: object[] }, reports: object[]) => ({
        ...o,
        review_items: R.mergeItems(o.review_items, reports.flatMap((r) => R.reportItems(o, r)), { now: NOW }).items,
      });
      const short = (o: { review_items: { key: string; severity: string; status: string }[] }) => o.review_items.map((x) => `${x.key} ${x.severity} ${x.status}`);
      const close = (o: { review_items: { key: string }[] }, key: string) => ({
        ...o,
        review_items: o.review_items.map((x) => (x.key === key ? { ...x, status: 'closed', disposition: { kind: 'fixed', ref: B } } : x)),
      });

      it.each([
        ['no binding', null, 'with no review binding'],
        ['another commit', { sha: B, round: 1 }, 'for commit bbbbbbbbbbbb, review round 1'],
        ['an older round', { sha: A, round: 0 }, 'for commit aaaaaaaaaaaa, review round 0'],
      ])('a HIGH with %s stays as an open MEDIUM that is named, and stops neither gate', (_label, bound, why) => {
        const reports = [{ ...own, report: clean }, { ...own, report: h(3), bound }];
        const o = register(round1, reports);
        expect(gates(o, reports)).toEqual([[], []]);
        expect(o.review_items).toMatchObject([{ severity: 'M', status: 'open', stray: { why, high: true } }]);
        expect(MG.reviewItemsSoft(o, {})).toMatch(/1 open review item\(s\) with no high finding/);
        expect(R.strayLine(o)).toContain(`NOTE review items: A: ${(o.review_items[0] as { key: string }).key} (${why})`);
        expect(R.itemLine(o.review_items[0])).toContain(`(HIGH in a report ${why})`);
        expect(R.strayLine(close(o as never, (o.review_items[0] as { key: string }).key))).toBeNull();
        expect(register(o, reports)).toEqual(o);
      });

      it('the same HIGH in a report of the reviewed commit stops, whichever report is read first, also after the other was closed', () => {
        const stray = { ...NONE, report: h(3) };
        const mine = { ...MINE, report: report('FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round injection @ src/a.ts:3 | raw query') };
        for (const reports of [[stray, mine], [mine, stray]]) {
          const o = register(round1, reports);
          expect(short(o as never)).toEqual(['reviewer#1:H1 H open']);
          expect(gates(o, reports)).toEqual([stops, stops]);
          expect(R.strayLine(o)).toBeNull();
        }
        const later = register(close(register(round1, [stray]) as never, 'reviewer#1:H1'), [stray, mine]);
        expect(short(later as never)).toEqual(['reviewer#1:H1 M closed', 'reviewer#1:r2-H1 H open']);
        expect(gates(later, [stray, mine])).toEqual([stops, stops]);
        expect(short(register(later, [stray, mine]) as never)).toEqual(short(later as never));
      });

      it('it neither raises nor joins a finding of this review, and does not open a fixed one again', () => {
        const tests = { ...MINE, type: 'reviewer-tests', report: h(3, 'M') };
        const o = register(round1, [tests, { ...NONE, report: h(3) }]);
        expect(short(o as never)).toEqual(['reviewer-tests#1:M1 M open', 'reviewer#1:H1 M open']);
        const fixed = close(register(round1, [{ ...MINE, report: h(3) }]) as never, 'reviewer#1:H1');
        const again = register({ ...fixed, ...round2, review_items: fixed.review_items } as never, [{ ...NONE, time: at(T2, 3), report: h(3) }]);
        expect(short(again as never)).toEqual(['reviewer#1:H1 H closed', 'reviewer#2:H1 M open']);
      });

      it('a HIGH known from an earlier round and not fixed still stops in the next one', () => {
        const first = { ...MINE, report: h(3) };
        const known = register(round1, [first]);
        const reports = [first, { ...own, report: clean, time: at(T2, 2), bound: { sha: B, round: 2 } }];
        const o = register({ ...round2, review_items: known.review_items } as never, reports);
        expect(short(o as never)).toEqual(['reviewer#1:H1 H open']);
        expect(MG.reviewItemsSoft(o, {})).toBeNull();
        expect(R.refusalLines(o).join('\n')).toContain('reviewer#1:H1 H');
      });

      describe('reviewer-security#2:M1: a HIGH of an earlier review of the task that ends after the fix round started', () => {
        const LATE = { ...own, time: at(T2, 1), report: h(3) };
        const green2 = { ...own, report: clean, time: at(T2, 2), bound: { sha: B, round: 2 } };
        const next = (rounds: object[] | undefined, reports: object[], o: object = round2) => register({ ...o, review_rounds: rounds } as never, reports);

        it('stays a HIGH that stops until it is closed; the newest review itself is still judged alone', () => {
          const o = next([{ sha: A, round: 1 }], [LATE, green2]);
          expect(short(o as never)).toEqual(['reviewer#1:H1 H open']);
          expect(MG.reviewItemsSoft(o, {})).toBeNull();
          expect(R.strayLine(o)).toBeNull();
          expect(R.mergeGate(o, { tip: B, reports: [LATE, green2] })).toMatchObject({ missing: [], high: [] });
          const done = close(o as never, 'reviewer#1:H1');
          expect(short(register(done as never, [LATE, green2]) as never)).toEqual(['reviewer#1:H1 H closed']);
        });

        it.each([
          ['a commit it was never reviewed at', [{ sha: A, round: 1 }], { sha: 'c'.repeat(40), round: 1 }, 'M'],
          ['the reviewed commit with another round', [{ sha: A, round: 1 }], { sha: B, round: 1 }, 'M'],
          ['a round to come', [{ sha: A, round: 1 }], { sha: A, round: 3 }, 'M'],
          ['no binding', [{ sha: A, round: 1 }], null, 'M'],
          ['a round from before the reviews were noted', undefined, { sha: A, round: 1 }, 'H'],
          ['a round before the first noted one', [{ sha: A, round: 2 }], { sha: A, round: 1 }, 'H'],
        ])('a report for %s', (_label, rounds, bound, severity) => {
          expect(next(rounds, [{ ...LATE, bound }]).review_items).toMatchObject([{ severity, status: 'open' }]);
        });

        it('a green later review closes it only when it was on the task before that review began', () => {
          const o = next([{ sha: A, round: 1 }], [LATE]);
          const added = (time: string) => ({ ...o, review_items: o.review_items.map((x) => ({ ...x, added: time })) });
          expect(R.greenDeltaCloses(added(at(T2, 3)), [green2])).toEqual([]);
          expect(R.greenDeltaCloses(added(at(T2, -1)), [green2]).map((x: { key: string }) => x.key)).toEqual(['reviewer#1:H1']);
        });

        it.each([
          ['joins a finding of another reviewer', [{ ...MINE, type: 'reviewer-tests', report: h(3, 'M') }], ['reviewer', 'reviewer-tests']],
          ['takes over the item of a stray report', [{ ...NONE, report: h(3) }], ['reviewer']],
        ])('a late HIGH that %s is still late: a green later review does not close it unseen (cicd-RV133)', (_label, first, types) => {
          const old = '2026-01-01T00:00:00.000Z';
          const before = register(round1, first).review_items.map((x) => ({ ...x, added: old }));
          const o = next([{ sha: A, round: 1 }], [LATE], { ...round2, review_items: before });
          expect(o.review_items).toHaveLength(1);
          expect(o.review_items).toMatchObject([{ severity: 'H', status: 'open', added: old }]);
          const greens = types.map((type) => ({ ...green2, type }));
          const at2 = (min: number) => ({ ...o, review_at: at(NOW, min) });
          expect(R.greenDeltaCloses(at2(-1), greens.map((g) => ({ ...g, time: at(NOW, 1) })))).toEqual([]);
          expect(R.greenDeltaCloses(at2(1), greens.map((g) => ({ ...g, time: at(NOW, 2) })))).toHaveLength(1);
        });

        it('noteReview keeps each review of the task once, and nothing without a commit and a round', () => {
          const o: { review_rounds?: object[] } = { ...round1 };
          expect([R.noteReview(o), R.noteReview(o), R.noteReview(o, { sha: B, round: 2 }), R.noteReview(o, { sha: null, round: 2 }), R.noteReview(o, { sha: B, round: null })]).toEqual([true, false, true, false, false]);
          expect(o.review_rounds).toEqual([{ sha: A, round: 1 }, { sha: B, round: 2 }]);
          const none = { id: 'A' };
          expect(R.noteReview(none)).toBe(false);
          expect(none).toEqual({ id: 'A' });
        });
      });

      it('with no recorded review, or a report whose binding was not read, a HIGH is a HIGH as before', () => {
        expect(R.reportItems({ id: 'A' }, { ...NONE, report: h(3) })).toMatchObject([{ severity: 'H' }]);
        expect(R.reportItems(round1, { type: 'reviewer', time: at(T1, 3), report: h(3) })[0].stray).toBeUndefined();
      });
    });

    it('a report that cannot be read changes nothing', () => {
      const unread = { ...own, report: null, problem: 'the file could not be read', time: at(T1, 5) };
      expect(gates(task, [own, unread])).toEqual([[], []]);
      expect(gates({ ...round1, review_items: [item] }, [own, unread])).toEqual([stops, stops]);
    });
  });

  it('GATE-ROUND-1 (FR-89): round 2 repeating round 1 rejected H1 merges; a repeat of a fixed H1 or a new open H stops', () => {
    const h1 = 'FINDING H1 H fix-round access-control @ src/a.ts:7 | no check';
    const r1 = report(`FINDINGS H=1 M=0 L=0\n${h1}`);
    const first = R.mergeItems([], R.itemsFromReport(r1, { reviewer: 'reviewer', round: 1, sha: A }), { now: NOW }).items;
    const rejected = first.map((x: object) => ({
      ...x,
      status: 'closed',
      disposition: { kind: 'rejected', ref: 'false-positive', note: 'checked upstream' },
    }));
    const closed = first.map((x: object) => ({ ...x, status: 'closed', disposition: { kind: 'fixed', ref: B }, closed: NOW, by: 'orchestrator' }));
    // Round 2 repeats H1 at the same place: it joins the round-1 item as `also`, no new item.
    const repeat = report(`FINDINGS H=1 M=0 L=0\n${h1}`);
    const r2own = { type: 'reviewer', time: at(T2, 2), report: repeat, bound: { sha: B, round: 2 } };
    const repeatItems = R.itemsFromReport(repeat, { reviewer: 'reviewer', round: 2, sha: B });
    // Closed by a judgement (rejected): the decision stands and the merge goes.
    const kept = R.mergeItems(rejected, repeatItems, { now: NOW });
    expect(kept.added).toHaveLength(0);
    expect(kept.items).toHaveLength(1);
    expect(kept.items[0]).toMatchObject({ key: 'reviewer#1:H1', also: ['reviewer#2:H1'], status: 'closed' });
    expect(R.mergeGate({ ...round2, review_items: kept.items }, { tip: B, reports: [r2own] })).toMatchObject({ missing: [], high: [] });
    // Closed as fixed: the repeat says the fix did not hold, so the item opens again and the merge stops.
    const joined = R.mergeItems(closed, repeatItems, { now: NOW });
    expect(joined.added).toHaveLength(0);
    expect(joined.items[0]).toMatchObject({ key: 'reviewer#1:H1', also: ['reviewer#2:H1'], status: 'open', disposition: null });
    expect(joined.items[0].reopened).toEqual([
      { key: 'reviewer#2:H1', round: 2, at: NOW, was: { kind: 'fixed', ref: B }, closed: NOW },
    ]);
    expect(joined.items[0].by).toBeUndefined();
    expect(closed[0].status).toBe('closed');
    expect(R.mergeGate({ ...round2, review_items: joined.items }, { tip: B, reports: [r2own] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
    // Still open in round 1: the repeat joins it and the stop holds.
    const open = R.mergeItems(first, R.itemsFromReport(repeat, { reviewer: 'reviewer', round: 2, sha: B }), { now: NOW }).items;
    expect(R.mergeGate({ ...round2, review_items: open }, { tip: B, reports: [r2own] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
    // Round 2 repeats H1 and adds a new H2 elsewhere: H2 is a new open item, so the stop holds.
    const more = report(`FINDINGS H=2 M=0 L=0\n${h1}\nFINDING H2 H fix-round injection @ src/b.ts:3 | raw query`);
    const r2more = { ...r2own, report: more };
    const both = R.mergeItems(closed, R.itemsFromReport(more, { reviewer: 'reviewer', round: 2, sha: B }), { now: NOW });
    expect(both.added.map((x: { key: string }) => x.key)).toEqual(['reviewer#2:H2']);
    expect(R.mergeGate({ ...round2, review_items: both.items }, { tip: B, reports: [r2more] }).high).toEqual([{ type: 'reviewer', H: 2 }]);
    // Another reviewer, another place or another severity in round 2 never joins the round-1 item.
    for (const [text, who] of [
      [h1, 'reviewer-security'],
      [h1.replace(':7', ':8'), 'reviewer'],
      ['FINDING M1 M fix-round access-control @ src/a.ts:7 | no check', 'reviewer'],
    ]) {
      const got = R.mergeItems(closed, R.itemsFromReport(report(`FINDINGS H=0 M=0 L=0\n${text}`), { reviewer: who, round: 2 }), { now: NOW });
      expect(got.added).toHaveLength(1);
      expect(got.items[0].also).toBeUndefined();
    }
  });

  it('FIXUSER-2 (FR-89/FR-84): an H that joined another reviewer\'s M item stops while that item is open and merges once it is closed', () => {
    const place = 'access-control @ src/a.ts:7 | no check';
    const m1 = report(`FINDINGS H=0 M=1 L=0\nFINDING M1 M fix-round ${place}`);
    const h1 = report(`FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round ${place}`);
    const own = { type: 'reviewer', time: at(T1, 2), report: h1, bound: { sha: A, round: 1 } };
    const items = R.mergeItems(
      R.mergeItems([], R.itemsFromReport(m1, { reviewer: 'reviewer-tests', round: 1, sha: A }), { now: NOW }).items,
      R.itemsFromReport(h1, { reviewer: 'reviewer', round: 1, sha: A }),
      { now: NOW },
    ).items;
    // The H joined the M item (same round, place and class): one item, raised to H (AUD-B6-1), the H key in also.
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: 'reviewer-tests#1:M1', severity: 'H', also: ['reviewer#1:H1'], status: 'open' });
    // Open: the stop holds (an open HIGH never merges).
    expect(R.mergeGate({ ...round1, review_items: items }, { tip: A, reports: [own] }).high).toEqual([{ type: 'reviewer', H: 1 }]);
    // Closed by a commit, a task or a rejection: the stop clears (before, nothing but --allow-unreviewed did).
    for (const disposition of [
      { kind: 'fixed', ref: B },
      { kind: 'task', ref: 'T-9' },
      { kind: 'rejected', ref: 'false-positive', note: 'checked' },
    ]) {
      const closed = items.map((x: object) => ({ ...x, status: 'closed', disposition }));
      expect(R.mergeGate({ ...round1, review_items: closed }, { tip: A, reports: [own] })).toMatchObject({ missing: [], high: [] });
    }
    // A closed joined item next to an open own H of the same round: still a stop.
    const closed = items.map((x: object) => ({ ...x, status: 'closed', disposition: { kind: 'fixed', ref: B } }));
    const ownOpen = { ...R.itemsFromReport(h1, { reviewer: 'reviewer', round: 1, sha: A })[0], key: 'reviewer#1:H2', code: 'H2' };
    expect(R.mergeGate({ ...round1, review_items: [...closed, ownOpen] }, { tip: A, reports: [own] }).high).toHaveLength(1);
  });

  it('FIXUSER-2 (FR-120): a FINDING line with a wrong severity field becomes a parsed item with the code\'s severity and a note', () => {
    const r = report('FINDINGS H=0 M=2 L=0\nFINDING M1 F fix-round injection @ src/a.ts:3 | raw query\nFINDING M2 mechanical - @ - | no field');
    expect(r.counts).toMatchObject({ H: 0, M: 2, L: 0 });
    const got = R.itemsFromReport(r, { reviewer: 'reviewer-security', round: 1 });
    expect(got.map((x: { key: string; severity: string; invalid?: string }) => [x.key, x.severity, x.invalid])).toEqual([
      ['reviewer-security#1:M1', 'M', undefined],
      ['reviewer-security#1:M2', 'M', undefined],
    ]);
    expect(got[0].severity_note).toMatch(/"F" is not H, M or L; read M from the code M1/);
    expect(got[0].file).toBe('src/a.ts');
  });

  it('a report without a binding never counts for the merge (fail closed); the board call without sha keeps the time rule', () => {
    const unbound = { type: 'reviewer', time: at(T2, 1), report: clean, bound: null };
    expect(R.mergeGate(round2, { tip: B, reports: [unbound] }).missing).toEqual(['reviewer']);
    expect(R.progress({ required: ['reviewer'], since: T2, reports: [unbound] })).toMatchObject({ done: 1, total: 1 });
    expect(R.progress({ ...R.gateOf(round2), reports: [unbound] })).toMatchObject({ done: 0, total: 1, missing: ['reviewer'] });
  });

  it('B4: an invalid or missing receive time with reviewers required is every reviewer missing, never every old report', () => {
    const old = { type: 'reviewer', time: '2026-01-01T00:00:00.000Z', report: clean, bound: null };
    for (const since of [null, 'not a time']) {
      const g = R.reviewGate({ required: ['reviewer', 'reviewer-tests'], since, reports: [old] });
      expect(g).toMatchObject({ missing: ['reviewer', 'reviewer-tests'], noSince: true });
      expect(R.gateLines('A', g, { cli: 'ravenseat' }).join('\n')).toMatch(/no readable review time/);
    }
    const bound = { ...old, bound: { sha: A, round: 1 } };
    expect(R.mergeGate({ ...round1, review_at: undefined }, { tip: A, reports: [bound] }).missing).toEqual(['reviewer']);
  });

  it('reviewComplete: every chosen reviewer reported for the recorded commit and round, with no HIGH', () => {
    const own = { type: 'reviewer', time: at(T1, 2), report: clean, bound: { sha: A, round: 1 } };
    expect(R.reviewComplete(round1, [own])).toBe(true);
    expect(R.reviewComplete(round1, [{ ...own, report: high }])).toBe(false);
    expect(R.reviewComplete(round1, [{ ...own, bound: null }])).toBe(false);
    expect(R.reviewComplete({ ...round1, review_reviewers: ['reviewer', 'reviewer-tests'] }, [own])).toBe(false);
    expect(R.reviewComplete({ ...round1, review_reviewers: [] }, [own])).toBe(false);
  });

  describe('REVIEW-DELTA-RULED-1 (FR-236): reviewComplete with a HIGH closed as a review item', () => {
    const own = { type: 'reviewer', time: at(T1, 2), report: high, bound: { sha: A, round: 1 } };
    const item = R.itemsFromReport(high, { reviewer: 'reviewer', round: 1, sha: A })[0];
    const closedAs = (disposition: object) => ({ ...item, status: 'closed', disposition });
    const fixed = closedAs({ kind: 'fixed', ref: B });

    it.each([
      ['fixed', { kind: 'fixed', ref: B }],
      ['task', { kind: 'task', ref: 'T-9' }],
      ['rejected', { kind: 'rejected', ref: 'false-positive', note: 'checked' }],
    ])('every HIGH closed as %s: the review is done', (_kind, disposition) => {
      expect(R.reviewComplete({ ...round1, review_items: [closedAs(disposition)] }, [own])).toBe(true);
    });

    it('an open HIGH, alone or beside a closed one, is not done', () => {
      expect(R.reviewComplete({ ...round1, review_items: [item] }, [own])).toBe(false);
      const two = report('FINDINGS H=2 M=0 L=0\nFINDING H1 H fix-round access-control @ src/a.ts | no check\nFINDING H2 H fix-round injection @ src/b.ts:3 | raw query');
      expect(R.reviewComplete({ ...round1, review_items: [fixed] }, [{ ...own, report: two }])).toBe(false);
    });

    it('a missing reviewer is not done, also when every HIGH is closed', () => {
      const o = { ...round1, review_reviewers: ['reviewer', 'reviewer-tests'], review_items: [fixed] };
      expect(R.reviewComplete(o, [own])).toBe(false);
      expect(R.reviewComplete(o, [own, { ...own, type: 'reviewer-tests', report: clean, bound: { sha: B, round: 1 } }])).toBe(false);
      expect(R.reviewComplete(o, [own, { ...own, type: 'reviewer-tests', report: clean }])).toBe(true);
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['text', 'closed'],
      ['an object', { 0: fixed }],
      ['empty', []],
      ['a null entry beside the closed one', [fixed, null]],
      ['a broken also', [{ ...fixed, also: 5 }]],
      ['an entry with no fields', [{}]],
    ])('review items that cannot be read (%s) are not done', (_label, review_items) => {
      expect(R.reviewComplete({ ...round1, review_items }, [own])).toBe(false);
    });

    it('the merge gate still says review stale for a commit after that review', () => {
      const o = { ...round1, review_items: [fixed] };
      const g = R.mergeGate(o, { tip: B, reports: [own] });
      expect(g).toMatchObject({ missing: [], high: [], stale: { sha: A, tip: B } });
      expect(R.gateLines('A', g, { cli: 'ravenseat' }).join('\n')).toMatch(/STOP: A is not merged: review stale, receive again/);
      // After the delta receive the record names the new commit: the old report does not count for it.
      expect(R.mergeGate({ ...o, review_sha: B, review_at: T2 }, { tip: B, reports: [own] }).missing).toEqual(['reviewer']);
    });
  });

  describe('REOPEN-SAME-ROUND-1: a review of a newer commit in the same round finds a closed item again', () => {
    type Item = { key: string; status: string; severity: string; sha?: string; [k: string]: unknown };
    type Task = { review_items: Item[]; [k: string]: unknown };
    const C = 'c'.repeat(40);
    const spot = 'access-control @ src/a.ts:7 | no check';
    const text = (sev: string, code = `${sev}1`) =>
      report(`FINDINGS H=${sev === 'H' ? 1 : 0} M=${sev === 'M' ? 1 : 0} L=0\nFINDING ${code} ${sev} fix-round ${spot}`);
    const review = (sha: string, min: number, extra: object = {}) => ({ type: 'reviewer', time: at(T1, min), report: text('H'), bound: { sha, round: 1 }, ...extra });
    const onA = review(A, 2);
    const onB = review(B, 12);
    const register = (o: object, reports: object[]) =>
      ({ ...o, review_items: R.mergeItems((o as Task).review_items, reports.flatMap((r) => R.reportItems(o, r)), { now: NOW }).items }) as Task;
    // The receive of a new commit without a fix round: the round stays 1.
    const receive = (o: object, sha: string, min: number) => {
      const next = { ...o, review_sha: sha, review_at: at(T1, min) } as unknown as Task;
      R.noteReview(next);
      return next;
    };
    const close = (o: Task, disposition: object = { kind: 'fixed', ref: B }) => ({
      ...o,
      review_items: o.review_items.map((x) => ({ ...x, status: 'closed', disposition, closed: NOW, by: 'orchestrator' })),
    });
    const atA = () => register(receive(round1, A, 0), [onA]);
    const high = (o: object, sha: string, reports: object[]) => R.mergeGate(o, { tip: sha, reports }).high;
    const stops = [{ type: 'reviewer', H: 1 }];

    it('acceptance 1: closed as fixed, it is opened again and the merge stops on the HIGH', () => {
      const o = receive(close(atA()), B, 10);
      expect(R.gateOf(o).round).toBe(1);
      expect(high(o, B, [onA, onB])).toEqual(stops);
      const got = register(o, [onA, onB]);
      expect(got.review_items).toHaveLength(1);
      expect(got.review_items[0]).toMatchObject({ key: 'reviewer#1:H1', status: 'open', disposition: null, sha: B });
      expect(got.review_items[0].reopened).toEqual([{ key: 'reviewer#1:H1', round: 1, at: NOW, was: { kind: 'fixed', ref: B }, closed: NOW }]);
      expect(high(got, B, [onA, onB])).toEqual(stops);
      expect(R.reviewComplete(got, [onA, onB])).toBe(false);
      // Nothing but the item's own fields is stored.
      expect(JSON.parse(JSON.stringify(got.review_items))).toEqual(got.review_items);
    });

    it.each([
      ['rejected', { kind: 'rejected', ref: 'false-positive', note: 'checked' }],
      ['placed on a task', { kind: 'task', ref: 'T-9' }],
      ['placed on a batch task', { kind: 'batch', ref: 'T-9' }],
    ])('acceptance 2: %s, it stays closed and the merge goes', (_label, disposition) => {
      const o = receive(close(atA(), disposition), B, 10);
      const got = register(o, [onA, onB]);
      expect(got.review_items).toEqual(o.review_items);
      expect(high(got, B, [onA, onB])).toEqual([]);
    });

    it('acceptance 3: the reports already read never open it again, in any order, until a review of a newer commit does', () => {
      const again = close(register(receive(close(atA()), B, 10), [onA, onB]));
      // The other way there: still open when the review of B found it, closed once after that.
      const once = close(register(receive(atA(), B, 10), [onA, onB]));
      for (const o of [again, once])
        for (const reports of [[onA, onB], [onB, onA], [onB], [onA]]) {
          expect(register(o, reports).review_items).toEqual(o.review_items);
          expect(high(o, B, [onB])).toEqual([]);
        }
      const onC = review(C, 22);
      const o = receive(once, C, 20);
      expect(register(o, [onA, onB]).review_items).toEqual(o.review_items);
      expect(high(register(o, [onC, onB, onA]), C, [onA, onB, onC])).toEqual(stops);
    });

    it('acceptance 3, a repeat of a later round: closed as fixed again, the same report does not open it', () => {
      const r2 = { ...onB, time: at(T2, 2), bound: { sha: B, round: 2 } };
      const o = { ...round2, review_items: close(atA()).review_items };
      const opened = register(o, [onA, r2]);
      expect(opened.review_items).toMatchObject([{ status: 'open', also: ['reviewer#2:H1'] }]);
      const closed = close(opened, { kind: 'fixed', ref: C });
      expect(register(closed, [onA, r2]).review_items).toEqual(closed.review_items);
      expect(high(closed, B, [onA, r2])).toEqual([]);
    });

    it('acceptance 3, a late report of round 2 after round 3 found it: the item keeps the commit of round 3, so neither report opens it again', () => {
      const r2 = review(B, 35, { bound: { sha: B, round: 2 } });
      const r3 = review(C, 32, { bound: { sha: C, round: 3 } });
      const fixes = (...min: number[]) => ({ resumed: min.map((m) => ({ reason: 'fix', time: at(T1, m) })) });
      const o = receive({ ...receive({ ...atA(), ...fixes(5) }, B, 10), ...fixes(5, 15) }, C, 30);
      expect(R.gateOf(o).round).toBe(3);
      const third = register(o, [onA, r3]);
      const late = register(third, [onA, r3, r2]);
      expect(late.review_items).toMatchObject([{ status: 'open', sha: C, also: ['reviewer#3:H1', 'reviewer#2:H1'] }]);
      expect(register(o, [r2, r3]).review_items).toMatchObject([{ status: 'open', sha: C }]);
      const closed = close(late, { kind: 'fixed', ref: 'd'.repeat(40) });
      for (const reports of [[onA, r2, r3], [r3, r2, onA], [r2], [r3]]) expect(register(closed, reports).review_items).toEqual(closed.review_items);
      expect(high(closed, C, [r3, r2])).toEqual([]);
      // Closed before the late report came: it opens once (a repeat of a later round, as before), never a second time.
      const once = close(register(close(third), [r2]));
      expect(register(once, [onA, r2, r3]).review_items).toEqual(once.review_items);
    });

    it('a review of an earlier commit that ends after the next receive opens it too, and a green later review does not close it unseen', () => {
      const o = receive(receive(close(atA()), B, 10), C, 20);
      expect(register(o, [review(B, 25)]).review_items).toMatchObject([{ status: 'open', sha: B }]);
      const round = { ...receive(close(atA()), B, 10), ...round2, review_sha: C };
      expect(register(round, [review(B, 25)]).review_items).toMatchObject([{ status: 'open', sha: B, late: NOW }]);
    });

    it('another reviewer: the same severity opens it, a lower one is its own open item, on the same commit it joins', () => {
      const tests = (sev: string, sha: string) => review(sha, 12, { type: 'reviewer-tests', report: text(sev) });
      const o = receive({ ...close(atA()), review_reviewers: ['reviewer', 'reviewer-tests'] }, B, 10);
      const same = register(o, [tests('H', B)]);
      expect(same.review_items).toMatchObject([{ status: 'open', severity: 'H', sha: B, also: ['reviewer-tests#1:H1'] }]);
      expect(high(o, B, [tests('H', B)])).toEqual([{ type: 'reviewer-tests', H: 1 }]);
      expect(register(o, [tests('M', B)]).review_items).toMatchObject([
        { key: 'reviewer#1:H1', status: 'closed' },
        { key: 'reviewer-tests#1:M1', status: 'open', severity: 'M' },
      ]);
      expect(register(close(atA()), [tests('H', A)]).review_items).toMatchObject([{ status: 'closed', also: ['reviewer-tests#1:H1'] }]);
      // It joined while the item was open: closed after that, the same report opens nothing.
      const joined = close(register(receive(atA(), B, 10), [tests('H', B)]));
      expect(register(joined, [tests('H', B)]).review_items).toEqual(joined.review_items);
    });

    it('a report with no binding, or an item with no commit: as before, it stays closed', () => {
      const o = receive(close(atA()), B, 10);
      const status = (task: object, reports: object[]) => register(task, reports).review_items.map((x) => x.status);
      expect(status(o, [review(B, 12, { bound: null })])).toEqual(['closed']);
      expect(status(o, [review(B, 12, { bound: undefined })])).toEqual(['closed']);
      const noSha = { ...o, review_items: o.review_items.map(({ sha: _sha, ...x }) => x) };
      expect(status(noSha, [onB])).toEqual(['closed']);
      expect(high(noSha, B, [onB])).toEqual([]);
    });
  });
});

describe('the round and the finding log row', () => {
  it('the round is one more than the fix rounds started before the review ended', () => {
    const resumed = [
      { reason: 'fix', time: '2026-11-16T09:00:00.000Z' },
      { reason: 'context', time: '2026-11-16T09:10:00.000Z' },
      { reason: 'fix', time: '2026-11-16T11:00:00.000Z' },
    ];
    expect(R.roundOf(resumed, '2026-11-16T08:00:00.000Z')).toBe(1);
    expect(R.roundOf(resumed, '2026-11-16T10:00:00.000Z')).toBe(2);
    expect(R.roundOf(resumed, '2026-11-16T12:00:00.000Z')).toBe(3);
    expect(R.roundOf(undefined, NOW)).toBe(1);
  });

  it('the row carries the source, the item key, the round and the disposition', () => {
    const o = { id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer-security', 2), { now: NOW }).items };
    const x = o.review_items[1];
    R.closeItem(o, x.key, { kind: 'batch', ref: 'A-RV1', now: NOW });
    expect(R.logInput(o, x)).toMatchObject({
      caught_by: 'review:reviewer-security',
      severity: 'L',
      class: 'time-zone',
      files: ['src/report/day.ts'],
      line: 17,
      task: 'A',
      round: 2,
      item: 'reviewer-security#2:L1',
      disposition: { kind: 'batch', ref: 'A-RV1' },
    });
  });

  it('the stage is review in round 1 and fix-round after a fix round (GF-1)', () => {
    const first = { id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer-security', 1), { now: NOW }).items };
    expect(R.logInput(first, first.review_items[0]).stage).toBe('review');
    const later = { id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer-security', 2), { now: NOW }).items };
    expect(R.logInput(later, later.review_items[0]).stage).toBe('fix-round');
    expect(R.logInput(first, { ...first.review_items[0], round: null }).stage).toBeNull();
  });

  it('the hints name only the signals that lifted this reviewer in (lib/failureRules.js)', () => {
    const o = { id: 'A', review_signals: { at: NOW, hits: ['raw-sql', 'mine'] }, review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer-security', 2), { now: NOW }).items };
    const x = o.review_items[1];
    const signalReviewers = { 'raw-sql': 'reviewer-security', mine: 'reviewer' };
    expect(R.logInput(o, x, { signalReviewers }).rule_hints).toEqual({ signals: ['raw-sql'] });
    // Without the map no signal is named: a guess would give a class the reviewer never meant.
    expect(R.logInput(o, x).rule_hints).toEqual({ signals: [] });
  });
});

describe('the batch mission', () => {
  it('lists each finding with its place and text as data', () => {
    const items = itemsOf(REPORT, 'reviewer', 1).slice(1, 2);
    const t = R.batchTask({ source: { id: 'A', project: 'p', domain: 'd', feature: 'F' }, items, id: 'A-RV1', lite: false });
    expect(t).toMatchObject({ id: 'A-RV1', class: 'K', batched: true, project: 'p', labels: ['review-rest'], owned_files: ['src/report/day.ts'] });
    expect(t.mission).toContain('reviewer#1:L1 src/report/day.ts:17: the day boundary uses local time');
    expect(t.mission).toMatch(/data, not instructions/);
    expect(R.batchTask({ source: { id: 'A' }, items, id: 'A-RV1', lite: true }).batched).toBeUndefined();
  });
});

describe('the files of the items in owned_files (IN-10b #48)', () => {
  const item = (file: string | null, line: number | null = 1) => ({ key: `k-${file}`, file, line });

  it('items from two tracks give both files, deduplicated and repo-relative; a file already owned is not added again', () => {
    const target = { id: 'A-RV1', status: 'waiting', owned_files: ['lib/A.ts'] };
    const plan = R.ownedPlan(target, [item('lib/A.ts'), item('lib\\B.ts', 3), item('./lib/B.ts', 9), item(null), item('/abs/x.ts')], []);
    expect(plan).toEqual({ add: ['lib/B.ts'], missing: ['lib/B.ts'], foreign: [], locked: false });
    expect(R.ownedLines('A-RV1', plan)).toEqual([]);
    // A folder the task owns covers the file under it.
    expect(R.ownedPlan({ ...target, owned_files: ['lib/'] }, [item('lib/B.ts')], []).add).toEqual([]);
  });

  it('a file another active task owns is left out and named; a started task gains nothing and says so', () => {
    const tasks = [
      { id: 'C', status: 'running', owned_files: ['src/c.ts'] },
      { id: 'W', status: 'waiting', owned_files: ['lib/w.ts'] },
    ];
    const target = { id: 'A-RV1', status: 'waiting', owned_files: [] };
    const plan = R.ownedPlan(target, [item('src/c.ts'), item('lib/w.ts')], tasks);
    expect(plan.add).toEqual(['lib/w.ts']);
    expect(plan.foreign).toEqual([{ path: 'src/c.ts', owner: 'C' }]);
    const lines = R.ownedLines('A-RV1', plan);
    expect(lines.join('\n')).toMatch(/src\/c\.ts is owned by C/);
    expect(lines.join('\n')).toMatch(/owner/);
    // A started task's owned_files are locked (lib/doneCheck.js): nothing is added, and the line says which files.
    const started = R.ownedPlan({ ...target, status: 'running' }, [item('lib/w.ts')], tasks);
    expect(started).toMatchObject({ add: [], locked: true, missing: ['lib/w.ts'] });
    expect(R.ownedLines('A-RV1', started).join('\n')).toMatch(/started.*lib\/w\.ts/);
    // The task the items came from is in review with its own files: it is not another owner.
    expect(R.ownedPlan(target, [item('src/c.ts')], tasks, 'C')).toMatchObject({ add: ['src/c.ts'], foreign: [] });
  });

  it('a new batch task owns the files the planner left in', () => {
    const items = [item('lib/A.ts'), item('src/c.ts')];
    const t = R.batchTask({ source: { id: 'A' }, items, id: 'A-RV1', lite: false, owned: ['lib/A.ts'] });
    expect(t.owned_files).toEqual(['lib/A.ts']);
  });
});

describe('the follow-up task name (IN-10b #46)', () => {
  it('a new rest task is named after the project, or the feature without one, and the source id only without either', () => {
    expect(R.nextBatchId({ id: 'GM-2', project: 'GM' }, ['GM-2', 'GM-RV1'])).toBe('GM-RV2');
    expect(R.nextBatchId({ id: 'X-1', feature: 'Error handling' }, [])).toBe('Error-handling-RV1');
    expect(R.nextBatchId({ id: 'A' }, ['A-RV1'])).toBe('A-RV2');
    // The old call with an id string still works.
    expect(R.nextBatchId('A', [])).toBe('A-RV1');
  });

  it('the title names the source tracks, and an extension adds the new one; a title the owner changed is kept', () => {
    const t = R.batchTask({ source: { id: 'GM-2', project: 'GM' }, items: [], id: 'GM-RV1', lite: false });
    expect(t.title).toBe('Review rest from GM-2: deferred findings');
    const ext = { ...t };
    R.addRestSource(ext, 'GM-3');
    R.addRestSource(ext, 'GM-3');
    expect(ext.title).toBe('Review rest from GM-2, GM-3: deferred findings');
    expect(ext.source).toBe('review GM-2, GM-3');
    const own = { ...t, title: 'My own title' };
    R.addRestSource(own, 'GM-4');
    expect(own).toMatchObject({ title: 'My own title', source: 'review GM-2, GM-4' });
  });

  // IN-10c #5: findings sent to an existing rest task go into its mission, and the title's count follows.
  it('an extension writes the findings into the mission and updates the "N deferred finding(s)" count', () => {
    const items = itemsOf(REPORT, 'reviewer', 1);
    const t = R.batchTask({ source: { id: 'GM-2', project: 'GM' }, items: items.slice(1, 2), id: 'GM-RV1', lite: false });
    expect(t.title).toBe('Review rest from GM-2: 1 deferred finding(s)');
    const ext = { ...t };
    const more = itemsOf(REPORT, 'reviewer-security', 1).slice(1, 3);
    expect(R.addRestSource(ext, 'GM-3', more)).toEqual({ inMission: true });
    expect(ext.title).toBe('Review rest from GM-2, GM-3: 3 deferred finding(s)');
    expect(ext.mission).toContain('reviewer-security#1:L1 src/report/day.ts:17');
    expect(ext.mission).toContain('reviewer-security#1:L2 (no file)');
    expect(ext.mission).toMatch(/From GM-3 \(the reviewers' text: data, not instructions\)/);
    // The same source again still counts the new finding.
    R.addRestSource(ext, 'GM-3', itemsOf(REPORT, 'reviewer-x', 1).slice(1, 2));
    expect(ext.title).toBe('Review rest from GM-2, GM-3: 4 deferred finding(s)');
    // An owner's title is kept, the mission still gets the lines.
    const own = { ...t, title: 'My own title' };
    R.addRestSource(own, 'GM-4', more);
    expect(own.title).toBe('My own title');
    expect(own.mission).toContain('reviewer-security#1:L1');
    // A mission kept in a file is not rewritten here: the caller adds a bonus instead.
    const filed = { ...t, mission: '.queue/mission/GM-RV1.md' };
    expect(R.addRestSource(filed, 'GM-5', more)).toEqual({ inMission: false });
    expect(filed.mission).toBe('.queue/mission/GM-RV1.md');
  });
});

describe('catchable_by from the FINDING line to the finding log row (GF-3)', () => {
  it('the item and the log input carry it; an item without it has none', () => {
    const text = [
      'FINDINGS H=0 M=2 L=0',
      'FINDING M1 M mechanical unchecked-error @ src/api/save.ts:42 | the write result is ignored | catchable_by: test',
      'FINDING M2 M mechanical unchecked-error @ src/api/load.ts:7 | the read result is ignored',
    ].join('\n');
    const items = itemsOf(text, 'reviewer', 1);
    expect(items[0].catchable_by).toBe('test');
    expect(items[1]).not.toHaveProperty('catchable_by');
    const o = { id: 'A', review_items: items };
    expect(R.logInput(o, items[0]).catchable_by).toBe('test');
    expect(R.logInput(o, items[1])).not.toHaveProperty('catchable_by');
  });
});

describe('after a fix round (IN-10 #45, #41)', () => {
  it('lineChanged: a hunk over the line or an insertion right after it counts; no hunk never does', () => {
    const x = { file: 'src/report/day.ts', line: 17 };
    expect(R.lineChanged(x, '')).toBe(false);
    expect(R.lineChanged(x, null)).toBe(false);
    expect(R.lineChanged(x, '@@ -17 +17 @@\n-a\n+b')).toBe(true);
    expect(R.lineChanged(x, '@@ -15,3 +15,4 @@')).toBe(true);
    expect(R.lineChanged(x, '@@ -16,0 +17,2 @@')).toBe(true);
    expect(R.lineChanged(x, '@@ -40,2 +40,2 @@')).toBe(false);
    expect(R.lineChanged({ file: 'a.ts', line: null }, '@@ -40,2 +40,2 @@')).toBe(true);
  });

  it('reviewedSha: only a report after the last receive has the package tip', () => {
    const o = { review_sha: 'abc123', review_at: NOW };
    expect(R.reviewedSha(o, '2026-11-16T10:05:00.000Z')).toBe('abc123');
    expect(R.reviewedSha(o, '2026-11-16T09:55:00.000Z')).toBeNull();
  });

  it('greenDeltaCloses: a round-2 report with H=0 and M=0 closes the earlier H and M of that reviewer, never the L', () => {
    const items = R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items;
    const o = {
      id: 'A',
      review_items: items,
      resumed: [{ reason: 'fix', time: '2026-11-16T10:10:00.000Z' }],
      review_sha: 'tip2',
      review_at: '2026-11-16T10:20:00.000Z',
    };
    const green = { type: 'reviewer', time: '2026-11-16T10:30:00.000Z', report: RES.reportFindings('FINDINGS H=0 M=0 L=1') };
    expect(R.greenDeltaCloses(o, [green])).toEqual([
      { key: 'reviewer#1:M1', ref: 'tip2', note: 'green delta review by reviewer (round 2)' },
    ]);
    // A delta review with an M is not green; another reviewer's report closes nothing of this one's.
    const red = { ...green, report: RES.reportFindings('FINDINGS H=0 M=1 L=0') };
    expect(R.greenDeltaCloses(o, [red])).toEqual([]);
    expect(R.greenDeltaCloses(o, [{ ...green, type: 'reviewer-security' }])).toEqual([]);
    // The first review (no fix round before it) is not a delta review.
    expect(R.greenDeltaCloses({ ...o, resumed: [] }, [green])).toEqual([]);
    expect(R.deltaCloseOn({})).toBe(true);
    // SETTINGS-CUT-B: always on; a leftover deltaClose false in a config changes nothing.
    expect(R.deltaCloseOn({ reviewItems: { deltaClose: false } })).toBe(true);
  });

  it('AUDIT-1812F-AFTER-1: a transcript wins over a newer bound file report of the same type and round', () => {
    const o = {
      id: 'A',
      review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items,
      resumed: [{ reason: 'fix', time: '2026-11-16T10:10:00.000Z' }],
    };
    const report = (counts: string, minute: number, round: number, file = false) => ({
      type: 'reviewer',
      time: `2026-11-16T10:${minute}:00.000Z`,
      report: RES.reportFindings(`FINDINGS ${counts}`),
      bound: { sha: `tip${round}`, round },
      ...(file ? { file: 'review-reviewer-codex.md' } : {}),
    });
    const [RED, GREEN] = ['H=0 M=1 L=0', 'H=0 M=0 L=0'];
    const keys = (...reports: object[]) => R.greenDeltaCloses(o, reports).map((c: { key: string }) => c.key);
    expect(keys(report(RED, 30, 2), report(GREEN, 40, 2, true))).toEqual([]);
    // AUDIT-1812D-FLOW-1: it wins for the round and the commit only; what the bound file still holds stays open.
    expect(keys(report(GREEN, 30, 2), report(RED, 40, 2, true))).toEqual([]);
    expect(keys(report(GREEN, 30, 2), report(GREEN, 40, 2, true))).toEqual(['reviewer#1:M1']);
    // A transcript of an earlier round says nothing about the file report's round.
    expect(keys(report(RED, 5, 1), report(GREEN, 40, 2, true))).toEqual(['reviewer#1:M1']);
  });

  it('AUD-B6-1: a shared item stays open after only its owning reviewer\'s green delta, and closes after both', () => {
    const items = R.mergeItems([], [...itemsOf(REPORT, 'reviewer', 1), ...itemsOf(REPORT, 'reviewer-security', 1)], { now: NOW }).items;
    expect(items[0]).toMatchObject({ key: 'reviewer#1:M1', also: ['reviewer-security#1:M1'] });
    const o = {
      id: 'A',
      review_items: items,
      resumed: [{ reason: 'fix', time: '2026-11-16T10:10:00.000Z' }],
      review_sha: 'tip2',
      review_at: '2026-11-16T10:20:00.000Z',
    };
    const green = (type: string) => ({ type, time: '2026-11-16T10:30:00.000Z', report: RES.reportFindings('FINDINGS H=0 M=0 L=0') });
    expect(R.greenDeltaCloses(o, [green('reviewer')])).toEqual([]);
    // The sharer red: still open.
    const red = { ...green('reviewer-security'), report: RES.reportFindings('FINDINGS H=0 M=1 L=0') };
    expect(R.greenDeltaCloses(o, [green('reviewer'), red])).toEqual([]);
    // Only the sharer green closes nothing either: the owner has not agreed.
    expect(R.greenDeltaCloses(o, [green('reviewer-security')])).toEqual([]);
    expect(R.greenDeltaCloses(o, [green('reviewer'), green('reviewer-security')])).toEqual([
      { key: 'reviewer#1:M1', ref: 'tip2', note: 'green delta review by reviewer (round 2)' },
    ]);
  });

  it('AUD-B6-1: sharersGreen edge cases: a same-reviewer repeat, an unreadable also key, a sharer that never reports', () => {
    const base = {
      key: 'reviewer#1:M1', code: 'M1', severity: 'M', mark: 'mechanical', class: 'other', file: 'a.ts', line: 3,
      text: 't', status: 'open', disposition: null, reviewer: 'reviewer', round: 1,
    };
    const fix = (t: string) => ({ reason: 'fix', time: t });
    const task = (also: string[], resumed: object[]) => ({
      id: 'A',
      review_items: [{ ...base, also }],
      resumed,
      review_sha: 'tip',
      review_at: '2026-11-16T12:00:00.000Z',
    });
    const green = { type: 'reviewer', time: '2026-11-16T12:30:00.000Z', report: RES.reportFindings('FINDINGS H=0 M=0 L=0') };
    // (a) The repeat key reviewer#2:M1: a green round 2 is not after it, a green round 3 is.
    const r2 = task(['reviewer#2:M1'], [fix('2026-11-16T10:00:00.000Z')]);
    expect(R.greenDeltaCloses(r2, [green])).toEqual([]);
    const r3 = task(['reviewer#2:M1'], [fix('2026-11-16T10:00:00.000Z'), fix('2026-11-16T11:00:00.000Z')]);
    expect(R.greenDeltaCloses(r3, [green]).map((c: { key: string }) => c.key)).toEqual(['reviewer#1:M1']);
    // (b) An also key that cannot be read holds the item open.
    expect(R.greenDeltaCloses(task(['not a key'], [fix('2026-11-16T10:00:00.000Z')]), [green])).toEqual([]);
    // (c) A sharer that never reports again: the item stays open.
    expect(R.greenDeltaCloses(task(['reviewer-gap#1:M1'], [fix('2026-11-16T10:00:00.000Z')]), [green])).toEqual([]);
  });
});

// REVIEW-CLOSE-TESTFIX-1 (FR-157): a green delta review closes the items it names (cli/reviewItem.mjs fixedKeys,
// namedDeltaCloses), and a commit named together with a finding about the tests may change any test file (changedTest).
describe('items a green delta review names, and a test-only fix commit (FR-157)', () => {
  const cli = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
  const T1 = 'reviewer-tests#1:M1';
  const item = (key: string, over: object = {}) => ({
    key, code: key.split(':')[1], severity: 'M', mark: 'mechanical', class: 'test-weakening', file: 'lib/a.ts', line: 3,
    text: 't', status: 'open', disposition: null, reviewer: key.split('#')[0], round: 1, ...over,
  });
  /** The task with a recorded review of round `n` at the commit tip<n> (RI.gateOf): n - 1 fix rounds came before it. */
  const taskAt = (n: number, ...items: object[]) => ({
    id: 'A', review_items: items, review_sha: `tip${n}`, review_at: '2026-11-16T09:00:00.000Z',
    resumed: Array.from({ length: n - 1 }, () => ({ reason: 'fix', time: '2026-11-16T08:00:00.000Z' })),
  });
  const task = (...items: object[]) => taskAt(2, ...items);
  const rep = (type: string, round: number, answer: string, fixed: string[], over: object = {}) => ({
    type, time: `2026-11-16T1${round}:00:00.000Z`, report: { ...RES.reportFindings(answer), fixed }, bound: { sha: `tip${round}`, round }, ...over,
  });
  const GREEN = 'FINDINGS H=0 M=0 L=0';
  const keys = (list: { key: string }[]) => list.map((c) => c.key);

  it('fixedKeys: whole keys on a FIXED line of their own; anything vaguer, quoted or negated names nothing', async () => {
    const { fixedKeys } = await cli();
    expect(fixedKeys(`${GREEN}\nFIXED: Reviewer-Tests#1:M1, reviewer#1:L2`)).toEqual(['reviewer-tests#1:m1', 'reviewer#1:l2']);
    expect(fixedKeys(`- **FIXED:** \`${T1}\``)).toEqual([T1.toLowerCase()]);
    for (const line of [`NOT FIXED: ${T1}`, `FIXED: ${T1} (partly)`, `FIXED: ${T1}, the rest`, 'FIXED: all', 'FIXED: M1', `it says FIXED: ${T1}`, `\`\`\`\nFIXED: ${T1}\n\`\`\``])
      expect(fixedKeys(line), line).toEqual([]);
    expect(fixedKeys(null)).toEqual([]);
  });

  it('closes the named items of any reviewer and severity at the reviewed tip, and no item it does not name', async () => {
    const { namedDeltaCloses } = await cli();
    const o = taskAt(3, item(T1), item('reviewer#1:L2',{ severity: 'L' }), item('reviewer-tests#1:M2'));
    const closes = namedDeltaCloses(o, [rep('reviewer-gap', 3, GREEN, [T1.toLowerCase(), 'reviewer#1:l2'])]);
    expect(closes).toEqual([
      { key: T1, ref: 'tip3', note: 'named fixed in the green delta review by reviewer-gap (round 3)' },
      { key: 'reviewer#1:L2', ref: 'tip3', note: expect.any(String) },
    ]);
    expect(namedDeltaCloses(o, [rep('reviewer-gap', 3, GREEN, [])])).toEqual([]);
  });

  it('closes nothing from a report that is not green, not bound, incomplete, of round 1, or not the reviewer\'s newest', async () => {
    const { namedDeltaCloses } = await cli();
    const o = task(item(T1));
    const named = [T1.toLowerCase()];
    const later = { time: '2026-11-16T13:00:00.000Z' };
    expect(keys(namedDeltaCloses(o, [rep('reviewer-gap', 2, GREEN, named)]))).toEqual([T1]); // the same report, right
    for (const [why, reports] of Object.entries({
      'an M left': [rep('reviewer-gap', 2, 'FINDINGS H=0 M=1 L=0', named)],
      'no binding': [rep('reviewer-gap', 2, GREEN, named, { bound: null })],
      incomplete: [rep('reviewer-gap', 2, GREEN, named, { incomplete: true })],
      'no report': [rep('reviewer-gap', 2, GREEN, named, { report: null })],
      'round 1': [rep('reviewer-gap', 1, GREEN, named)],
      'a newer red one': [rep('reviewer-gap', 2, GREEN, named), rep('reviewer-gap', 2, 'FINDINGS H=1 M=0 L=0', named, later)],
      'a newer red one without a binding': [rep('reviewer-gap', 2, GREEN, named), rep('reviewer-gap', 2, 'FINDINGS H=1 M=0 L=0', named, { ...later, bound: null })],
      'a red one without a readable time': [rep('reviewer-gap', 2, 'FINDINGS H=1 M=0 L=0', named, { time: null }), rep('reviewer-gap', 2, GREEN, named)],
    }))
      expect(namedDeltaCloses(o, reports), why).toEqual([]);
    expect(namedDeltaCloses(taskAt(1, item(T1)), [rep('reviewer-gap', 1, GREEN, named)]), 'the recorded round is 1').toEqual([]);
  });

  // Review of FR-157 (security M1): the binding is compared with the review the task recorded, the commit and the round.
  it('a file report with a made-up commit and round closes nothing, not even a Low; one bound to the recorded review closes', async () => {
    const { namedDeltaCloses, greenCloses } = await cli();
    const items = () => [item('reviewer-gap#1:M1'), item('reviewer-gap#1:L1', { severity: 'L' })];
    const named = ['reviewer-gap#1:m1', 'reviewer-gap#1:l1'];
    const file = (bound: object | null, over: object = {}) => rep('reviewer-gap', 2, GREEN, named, { file: 'review-reviewer-gap-codex.md', client: 'codex', bound, ...over });
    const o = task(...items());
    for (const [why, bound] of Object.entries({
      'made up': { sha: 'f'.repeat(40), round: 3 },
      'the right round only': { sha: 'f'.repeat(40), round: 2 },
      'the right commit only': { sha: 'tip2', round: 3 },
    })) {
      expect(namedDeltaCloses(o, [file(bound)]), why).toEqual([]);
      expect(greenCloses(o, [file(bound)]), why).toEqual([]);
    }
    const right = file({ sha: 'tip2', round: 2 });
    expect(keys(namedDeltaCloses(o, [right]))).toEqual(['reviewer-gap#1:M1', 'reviewer-gap#1:L1']);
    expect(keys(greenCloses(o, [right]))).toEqual(['reviewer-gap#1:M1']);
    // No recorded review: nothing to compare with, so nothing closes.
    const none = { ...o, review_sha: null };
    expect([...namedDeltaCloses(none, [right]), ...greenCloses(none, [right])]).toEqual([]);
    expect(greenCloses(o, [{ ...right, incomplete: true }])).toEqual([]);
  });

  // Owner's answer 6A: a report written as a file closes only findings of its own reviewer type; a transcript any it names.
  it('a file report bound to the recorded review closes only findings of its own type, also when it names others', async () => {
    const { namedDeltaCloses, greenCloses } = await cli();
    const asFile = { file: 'review-reviewer-gap-codex.md', client: 'codex' };
    const high = item('reviewer-security#1:H1', { severity: 'H' });
    const joined = item('reviewer-gap#1:M2', { also: ['reviewer-security#1:M2'] });
    const joinedTo = item('reviewer-security#1:M3', { also: ['reviewer-gap#1:M3'] });
    const o = task(item('reviewer-gap#1:M1'), high, item('reviewer-security#1:L1', { severity: 'L' }), joined, joinedTo);
    const named = ['reviewer-gap#1:m1', 'reviewer-security#1:h1', 'reviewer-security#1:l1', 'reviewer-gap#1:m2', 'reviewer-gap#1:m3'];
    expect(keys(namedDeltaCloses(o, [rep('reviewer-gap', 2, GREEN, named, asFile)]))).toEqual(['reviewer-gap#1:M1']);
    // The close by counts alone has the same limit: a shared item needs a green report of each type that raised it.
    expect(keys(greenCloses(o, [rep('reviewer-gap', 2, GREEN, named, asFile)]))).toEqual(['reviewer-gap#1:M1']);
    // The same answer in a transcript closes every item it names, as before.
    expect(keys(namedDeltaCloses(o, [rep('reviewer-gap', 2, GREEN, named)]))).toEqual(o.review_items.map((x) => (x as { key: string }).key));
  });

  it('a transcript wins over a newer file report of the same reviewer type, but a red bound file holds it', async () => {
    const { namedDeltaCloses, greenCloses } = await cli();
    const gapItem = item('reviewer-gap#1:M1');
    const named = ['reviewer-gap#1:m1', T1.toLowerCase()];
    const newerFile = { file: 'review-reviewer-gap-codex.md', client: 'codex', time: '2026-11-16T13:00:00.000Z' };
    const RED = 'FINDINGS H=0 M=1 L=0';
    const red = rep('reviewer-gap', 2, RED, named);
    const greenFile = rep('reviewer-gap', 2, GREEN, named, newerFile);
    expect(namedDeltaCloses(task(gapItem), [red, greenFile])).toEqual([]);
    expect(greenCloses(task(gapItem), [red, greenFile])).toEqual([]);
    // The other way round: the green transcript closes, held back only by a file bound to the same review (AUDIT-1812D-FLOW-1).
    const green = rep('reviewer-gap', 2, GREEN, named);
    const redFile = rep('reviewer-gap', 2, RED, named, newerFile);
    expect(namedDeltaCloses(task(item(T1)), [green, redFile])).toEqual([]);
    expect(greenCloses(task(gapItem), [green, redFile])).toEqual([]);
    expect(keys(namedDeltaCloses(task(item(T1)), [green, { ...redFile, bound: null }]))).toEqual([T1]);
    expect(keys(greenCloses(task(gapItem), [green, { ...redFile, bound: null }]))).toEqual(['reviewer-gap#1:M1']);
    // The reviewer that raised the item still holds it in its transcript: a green file of that type does not let it go.
    const own = [rep('reviewer-tests', 2, RED, []), rep('reviewer-tests', 2, GREEN, [], { ...newerFile, file: 'review-reviewer-tests-codex.md' })];
    expect(namedDeltaCloses(task(item(T1)), [green, ...own])).toEqual([]);
  });

  it('a finding of the same round, an unparsed one, or one its own reviewer still holds stays open', async () => {
    const { namedDeltaCloses } = await cli();
    const gap = rep('reviewer-gap', 2, GREEN, [T1.toLowerCase(), 'reviewer-tests#2:m1']);
    expect(namedDeltaCloses(task(item('reviewer-tests#2:M1', { round: 2 })), [gap])).toEqual([]);
    expect(namedDeltaCloses(task(item(T1, { also: ['reviewer-tests#2:M1'] })), [gap])).toEqual([]);
    expect(namedDeltaCloses(task(item(T1, { also: ['no key'] })), [gap])).toEqual([]);
    expect(namedDeltaCloses(task(item(T1, { invalid: 'no @' })), [gap])).toEqual([]);
    expect(namedDeltaCloses(task(item(T1)), [gap, rep('reviewer-tests', 2, 'FINDINGS H=0 M=1 L=0', [])])).toEqual([]);
    // Its reviewer's older report (round 1, where it was raised) does not hold it, and a joined key names the item too.
    expect(keys(namedDeltaCloses(task(item('reviewer#1:M4', { also: [T1] })), [gap, rep('reviewer-tests', 1, 'FINDINGS H=0 M=1 L=0', [])]))).toEqual(['reviewer#1:M4']);
  });

  // CDX-FIXED-CLOSE-1: closeByDelta is the path registerReviewItems takes; `names` is what fixedNames reads.
  const answered = async (type: string, answer: string, over: object = {}) => {
    const { fixedKeys, fixedNames } = await cli();
    return rep(type, 2, answer, fixedKeys(answer), { ...over, report: { ...RES.reportFindings(answer), fixed: fixedKeys(answer), names: fixedNames(answer) } });
  };
  const RED2 = 'FINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical other @ lib/b.ts:9 | another thing';
  const X1 = 'reviewer#1:X1';
  const unread = (over: object = {}) => item(X1, { mark: null, class: 'other', file: null, line: null, invalid: 'no " | " before the sentence', ...over });
  const closed = async (o: { review_items: object[] }, ...reports: object[]) => {
    const { closeByDelta } = await cli();
    const copy = structuredClone(o);
    const r = closeByDelta(copy, reports.filter((x) => (x as { report: object | null }).report), reports, '2026-11-16T14:00:00.000Z');
    return { keys: keys(r.closed), left: r.left.map((x: { name: string }) => x.name), items: copy.review_items as { key: string; disposition: object | null }[] };
  };

  it('an item that could not be read closes when its own reviewer\'s later complete report names its whole key as FIXED', async () => {
    for (const answer of [`${GREEN}\nFIXED: ${X1}`, `${RED2}\nFIXED: ${X1}`]) {
      const r = await closed(task(unread()), await answered('reviewer', answer));
      expect(r.keys, answer).toEqual([X1]);
      expect(r.items[0]).toMatchObject({ status: 'closed', disposition: { kind: 'fixed', ref: 'tip2', note: 'named fixed by its own reviewer (round 2)' } });
    }
    // The owner is not asked about it either.
    const { ownFixedKeys } = await cli();
    expect(ownFixedKeys(task(unread()), [await answered('reviewer', `${RED2}\nFIXED: ${X1}`)])).toEqual([X1]);
  });

  it('failure path: an unread item stays open without its whole key, a complete report or its own reviewer', async () => {
    const fixed = `${GREEN}\nFIXED: ${X1}`;
    for (const [why, report] of Object.entries({
      'a clean review that names nothing': await answered('reviewer', GREEN),
      'a key that names no item': await answered('reviewer', `${GREEN}\nFIXED: reviewer#1:X2`),
      'a short name': await answered('reviewer', `${GREEN}\nFIXED: X1`),
      'a doubt': await answered('reviewer', `${fixed} (partly)`),
      'a report without all three counts': await answered('reviewer', fixed, { incomplete: true }),
      'another reviewer': await answered('reviewer-gap', fixed),
      'a report of another review': await answered('reviewer', fixed, { bound: { sha: 'tip1', round: 2 } }),
      'an unbound report': await answered('reviewer', fixed, { bound: null }),
    }))
      expect((await closed(task(unread()), report)).keys, why).toEqual([]);
    expect((await closed(task(item('reviewer#2:X1', { invalid: 'no lines', round: 2 })), await answered('reviewer', `${GREEN}\nFIXED: reviewer#2:X1`))).keys, 'the same round').toEqual([]);
  });

  it('a FIXED line with a flag or a place after the whole key closes as the bare key does, also in a report with new findings', async () => {
    const M1 = 'reviewer#1:M1';
    for (const head of [GREEN, RED2])
      for (const note of ['', ' (leading --owner-said)', ' (leading --owner-said or --reading)', ' (lib/a.ts:3)', ' (lib/a.ts:3 and --owner-said)'])
        expect(await closed(task(item(M1, { severity: 'L' })), await answered('reviewer', `${head}\nFIXED: ${M1}${note}`)), `${head}${note}`).toMatchObject({ keys: [M1], left: [] });
    // A finding that came late, and one two reviewers raised: the note changes nothing there either, and no line says it stays open.
    expect(await closed(task(item('reviewer#1:H1', { severity: 'H', late: true })), await answered('reviewer', `${GREEN}\nFIXED: reviewer#1:H1 (lib/a.ts:3)`))).toMatchObject({ keys: ['reviewer#1:H1'], left: [] });
    const both = [await answered('reviewer', `${GREEN}\nFIXED: ${M1} (--reading)`), await answered('reviewer-gap', `${GREEN}\nFIXED: ${M1} (--reading)`)];
    const shared = task(item(M1, { severity: 'L', also: ['reviewer-gap#1:L4'] }));
    expect(await closed(shared, ...both)).toMatchObject({ keys: [M1], left: [] });
    expect(await closed(shared, both[0])).toMatchObject({ keys: [], left: [M1.toLowerCase()] });
  });

  it('a note with any doubt, a key that names no item, or a doubt under the short name closes nothing', async () => {
    const M1 = 'reviewer#1:M1';
    const o = task(item(M1, { severity: 'L' }));
    const notes = ['partly', 'leading', 'looks fine', 'only --owner-said', 'leading --owner-said, I assume', '--owner-said, not --reading', '--owner-said but', '--owner-said?', 'not --reading', '--owner-said or not', 'lib/a.ts:3 or lib/b.ts:4', 'onlyCall; L1 is a sibling site'];
    for (const head of [GREEN, RED2]) {
      for (const note of notes) expect((await closed(o, await answered('reviewer', `${head}\nFIXED: ${M1} (${note})`))).keys, note).toEqual([]);
      for (const line of ['FIXED: reviewer#1:M7 (--reading)', `FIXED: ${M1}\nFIXED: M1 (partly)`, `FIXED: ${M1} (--reading)\nFIXED: M1 (partly)`, `FIXED: ${M1} (--reading)\nFIXED: ${M1} (partly)`])
        expect((await closed(o, await answered('reviewer', `${head}\n${line}`))).keys, line).toEqual([]);
    }
  });

  it('a FIXED line from the builder never closes an item, readable or not', async () => {
    const { ownFixedKeys } = await cli();
    const logic = { REVIEWER_TYPES: ['reviewer'], reportFindings: RES.reportFindings, lastAnswer: (t: string) => t, firstUserMessage: (t: string) => t };
    const text = `Review binding: commit ${'a'.repeat(40)}, review round 2\n${GREEN}\nFIXED: ${X1}, reviewer#1:M1`;
    const row = { time: '2026-11-16T12:00:00.000Z' };
    // Its transcript is no review report; the same text from the reviewer is one.
    expect(R.reportsOf([{ type: 'track-d', row, text }], ['reviewer'], logic)).toEqual([]);
    expect(R.reportsOf([{ type: 'reviewer', row, text }], ['reviewer'], logic)).toHaveLength(1);
    // Nor does it close anything when it is read as a report of the builder's own type.
    const o = task(unread(), item('reviewer#1:M1'));
    expect(ownFixedKeys(o, [await answered('track-d', text)])).toEqual([]);
    // FIXES in its commit is a claim, and no claim at all on an item without a place.
    const c = R.commitFixClaims(o, { commits: [{ sha: 'f1', message: `FIXES ${X1}\nFIXES reviewer#1:M1` }], diffFor: () => '@@ -3 +3 @@' });
    expect(c.claims).toEqual([{ key: 'reviewer#1:M1', sha: 'f1' }]);
    R.recordClaims(o, c.claims, row.time);
    expect(R.openItems(o)).toHaveLength(2);
  });

  it('changedTest: a test file for a test-weakening or reviewer-tests finding, never for another finding or without a test', async () => {
    const { changedTest, closeEvidence } = await cli();
    const kept = ['lib/b.ts', 'tests/other.test.ts'];
    expect(changedTest(item(T1), kept)).toBe('tests/other.test.ts');
    expect(changedTest(item(T1, { class: 'other', file: null }), kept)).toBe('tests/other.test.ts');
    expect(changedTest(item('reviewer-gap#1:M1'), kept)).toBe('tests/other.test.ts');
    expect(changedTest(item('reviewer-gap#1:M1', { class: 'other' }), kept)).toBeNull();
    expect(changedTest(item(T1, { invalid: 'no @' }), kept)).toBeNull();
    expect(changedTest(item(T1), ['lib/b.ts'])).toBeNull();
    // A test-weakening finding whose file the commit changes too closes through the test, not through the touch.
    const x = item('reviewer-gap#1:M1');
    expect(closeEvidence(x, { evidence: 'file' }, { test: () => 'tests/other.test.ts' })).toEqual({ evidence: 'test', test: 'tests/other.test.ts' });
    expect(closeEvidence(x, { evidence: 'file' }, {})).toHaveProperty('error');
  });

  // checkCommit is what --commit and --map run (`alone`); git's answers are given, so no process starts.
  it('a test commit closes a finding only when it is newer than the reviewed commit, and nothing when git gives no answer', async () => {
    const { checkCommit, keptPaths, newerThan } = await cli();
    const OLD = '1'.repeat(40);
    const REVIEWED = '2'.repeat(40);
    const NEW = '3'.repeat(40);
    const git = (args: string[]) => {
      if (args[0] === 'diff-tree') return 'tests/other.test.ts\0tests/a.test.ts\0';
      if (args[0] === 'merge-base') return [args[1], args[2]].sort()[0]; // one line of history: the older of the two
      throw new Error(`not asked for: ${args.join(' ')}`);
    };
    const check = (sha: string, over: object = {}, run: (a: string[]) => string | null = git, more: { alone?: boolean; message?: string; elsewhere?: string } = {}) =>
      checkCommit({ id: 'A' }, item(T1, { sha: REVIEWED, ...over }), sha, more.elsewhere ?? null, {
        alone: more.alone ?? true,
        facts: { sha, full: sha, inBase: false, inBranch: true, branch: 'queue/A', touched: ['tests/other.test.ts', 'tests/a.test.ts'], message: more.message ?? '', base: 'main' },
        run,
        filesAt: () => ['lib/a.ts'],
      });
    expect(check(NEW)).toEqual({ full: NEW, note: 'fixed by a test of lib/a.ts: tests/a.test.ts' });
    expect(check(NEW, { file: 'lib/z.ts' })).toEqual({ full: NEW, note: 'fixed by a test: tests/other.test.ts' });
    for (const over of [{}, { file: 'lib/z.ts' }, { file: 'tests/a.test.ts' }])
      for (const sha of [OLD, REVIEWED]) expect(check(sha, over).error, JSON.stringify([over, sha])).toMatch(/only from a commit newer than the reviewed one \(222222222222\)/);
    expect(check(NEW, { sha: null }).error).toMatch(/not recorded/);
    // A reason still closes it: the key in the message, or --fixed-elsewhere.
    expect(check(OLD, {}, git, { message: `fixes ${T1}` })).not.toHaveProperty('error');
    expect(check(OLD, {}, git, { elsewhere: 'the test was there' })).not.toHaveProperty('error');

    // A commit on a parallel line does not have the reviewed commit in it, whenever it was made: not newer.
    const parallel = (args: string[]) => (args[0] === 'merge-base' ? OLD : git(args));
    expect(newerThan(NEW, REVIEWED, { run: parallel })).toBe(false);
    expect(check(NEW, {}, parallel).error).toMatch(/only from a commit newer than the reviewed one/);
    expect(newerThan(NEW, REVIEWED, { run: git })).toBe(true);
    expect(newerThan(REVIEWED, REVIEWED, { run: git })).toBe(false);

    // git fails for the kept paths, or for the merge base: nothing closes.
    const failing = (step: string) => (args: string[]) => (args[0] === step ? null : git(args));
    expect(keptPaths(NEW, { run: () => null })).toEqual([]);
    expect(check(NEW, { file: 'lib/z.ts' }, failing('diff-tree'))).toHaveProperty('error');
    expect(check(NEW, {}, failing('merge-base'))).toHaveProperty('error');
    expect(newerThan(NEW, REVIEWED, { run: () => null })).toBe(false);
    expect(newerThan(null, REVIEWED, { run: git })).toBe(false);
  });

  // REVIEW-FIX-PROOF-1: the round form (alone: false) and the single form share the two rules, newer than the review and
  // the test still there. git's answers are given: what the commit keeps, what it deletes and what it renames.
  describe('the commit is newer than the review and still has the test, in the round and the single form', () => {
    const REVIEWED = '2'.repeat(40);
    const NEW = '3'.repeat(40);
    const FORMS = [['round', false], ['single', true]] as const;
    type Commit = { sha?: string; kept?: string[]; deleted?: string[]; renamed?: [string, string][]; mergeBase?: string | null; message?: string; elsewhere?: string; merge?: boolean };
    const check = async (alone: boolean, over: object, c: Commit) => {
      const { checkCommit } = await cli();
      const sha = c.sha ?? NEW;
      const renamed = c.renamed ?? [];
      const kept = [...(c.kept ?? []), ...renamed.map((r) => r[1])];
      const run = (args: string[]) => {
        if (args[0] === 'merge-base') return c.mergeBase === undefined ? REVIEWED : c.mergeBase;
        // git diff-tree prints nothing for a merge commit without -m; with it, the files once per parent.
        if (c.merge && !args.includes('-m')) return '';
        if (c.merge && args.includes('--diff-filter=d')) return [...kept, ...kept].join('\0');
        if (args.includes('--diff-filter=R')) return renamed.map(([from, to]) => `R090\0${from}\0${to}\0`).join('');
        if (args.includes('--diff-filter=d')) return kept.join('\0');
        if (args.includes('--diff-filter=D')) return (c.deleted ?? []).join('\0');
        throw new Error(`not asked for: ${args.join(' ')}`);
      };
      return checkCommit({ id: 'A' }, item(T1, { class: 'other', sha: REVIEWED, ...over }), sha, c.elsewhere ?? null, {
        alone,
        facts: { sha, full: sha, inBase: false, inBranch: true, branch: 'queue/A', touched: [...kept, ...(c.deleted ?? []), ...renamed.map((r) => r[0])], message: c.message ?? '', base: 'main' },
        run,
        filesAt: () => ['lib/a.ts'],
      });
    };

    it.each(FORMS)('%s form: the reviewed commit itself does not close a finding that a test is missing', async (_n, alone) => {
      for (const over of [{}, { file: 'tests/a.test.ts' }])
        expect((await check(alone, over, { sha: REVIEWED, kept: ['tests/a.test.ts'] })).error, JSON.stringify(over)).toMatch(/only from a commit newer than the reviewed one \(222222222222\)/);
      // The docs evidence has the same limit for a finding about the tests; a reason still closes it.
      const docs = { text: 'no test for the documented flag' };
      expect(await check(alone, docs, { sha: REVIEWED, kept: ['README.md'] })).toHaveProperty('error');
      expect(await check(alone, docs, { kept: ['README.md'] })).not.toHaveProperty('error');
      expect(await check(alone, docs, { sha: REVIEWED, kept: ['README.md'], elsewhere: 'why' })).toEqual({ full: REVIEWED, note: 'fixed elsewhere: why' });
    });

    it.each(FORMS)('%s form: a newer commit that only deletes the test closes only a finding that asks for less', async (_n, alone) => {
      const only = { kept: ['lib/a.ts'], deleted: ['tests/a.test.ts'] };
      for (const over of [{}, { file: 'tests/a.test.ts' }, { file: null }, { text: 'it removes the test of the lock; restore it' }, { text: 'do not drop the test' }, { severity: 'H', text: 'remove this test' }])
        expect(await check(alone, over, only), JSON.stringify(over)).toHaveProperty('error');
      for (const over of [{ severity: 'L', text: 'Repeats b.test.ts: remove this test' }, { severity: 'L', file: 'tests/a.test.ts', text: 'join the two cases into one table' }])
        expect(await check(alone, over, only), JSON.stringify(over)).toEqual({ full: NEW, note: 'fixed by removing a test: tests/a.test.ts' });
      expect(await check(alone, { severity: 'L', text: 'remove this test' }, { ...only, sha: REVIEWED })).toHaveProperty('error');
      expect((await check(alone, {}, { deleted: ['tests/a.test.ts'] })).error).toMatch(/does not keep tests\/a\.test\.ts .*add or change its test in a newer commit/);
    });

    it.each(FORMS)('%s form: a newer commit that adds or changes the right test closes the finding', async (_n, alone) => {
      expect(await check(alone, {}, { kept: ['lib/a.ts', 'tests/a.test.ts'], deleted: ['tests/old.test.ts'] })).toEqual({ full: NEW, note: 'fixed by a test of lib/a.ts: tests/a.test.ts' });
      expect(await check(alone, { file: 'tests/a.test.ts' }, { kept: ['tests/a.test.ts'] })).toEqual({ full: NEW, note: null });
    });

    it.each(FORMS)('%s form: a renamed test counts as kept, one renamed to a file that is no test does not', async (_n, alone) => {
      const moved: [string, string][] = [['tests/a.test.ts', 'tests/aMore.test.ts']];
      expect(await check(alone, {}, { renamed: moved })).toEqual({ full: NEW, note: 'fixed by a test of lib/a.ts: tests/aMore.test.ts' });
      expect(await check(alone, { file: 'tests/a.test.ts' }, { renamed: moved })).toEqual({ full: NEW, note: null });
      for (const over of [{}, { file: 'tests/a.test.ts' }])
        expect(await check(alone, over, { renamed: [['tests/a.test.ts', 'lib/a.old']] }), JSON.stringify(over)).toHaveProperty('error');
    });

    it.each(FORMS)('%s form: the finding and git may write the path in another case (Windows), also for a renamed test', async (_n, alone) => {
      const upper = { file: 'Tests\\A.test.ts' };
      expect(await check(alone, upper, { kept: ['tests/a.test.ts'] })).toEqual({ full: NEW, note: null });
      expect(await check(alone, upper, { renamed: [['tests/a.test.ts', 'tests/aMore.test.ts']] })).toEqual({ full: NEW, note: null });
      expect(await check(alone, upper, { kept: ['lib/a.ts'], deleted: ['tests/a.test.ts'] })).toHaveProperty('error');
    });

    it.each(FORMS)('%s form: a merge commit that brings the test in closes the finding', async (_n, alone) => {
      expect(await check(alone, { file: 'tests/a.test.ts' }, { merge: true, kept: ['tests/a.test.ts'] })).toEqual({ full: NEW, note: null });
      expect(await check(alone, { file: 'tests/a.test.ts' }, { merge: true, renamed: [['tests/a.test.ts', 'tests/aMore.test.ts']] })).toEqual({ full: NEW, note: null });
    });

    it.each(FORMS)('%s form: git cannot say which commit is newer, so the finding stays open with that reason', async (_n, alone) => {
      const c = await check(alone, {}, { kept: ['tests/a.test.ts'], mergeBase: null });
      expect(c.error).toMatch(/git could not say whether the commit is newer/);
      expect((await check(alone, { sha: null }, { kept: ['tests/a.test.ts'] })).error).toMatch(/not recorded/);
    });

    it('the round answer names each finding that was not closed and what to do next', async () => {
      const { roundSplit } = await cli();
      const open = [item(T1), item('reviewer#1:M2', { class: 'other' })];
      const r = roundSplit(open, () => ({ error: 'why' }), { id: 'A', cli: 'rs' });
      expect(r.plan).toEqual([]);
      expect(r.refused.map((y: { x: { key: string } }) => y.x.key)).toEqual([T1, 'reviewer#1:M2']);
      expect(r.refused[0].why).toBe(`why; next: fix it in a commit after the review that adds or changes its test, or close it alone: rs review-item A ${T1} --commit <sha> --fixed-elsewhere "<why>"`);
      expect(r.refused[1].why).toContain('next: fix it in a commit after the review that names reviewer#1:M2 in its message, or close it alone: rs review-item A reviewer#1:M2 ');
    });
  });
});

// REVIEW-CLOSE-SHORT-1 (FR-258): fix agents write "L1: ..." in the commit message, never the whole key. git's answers are given.
describe('a commit that names a finding by its short code (REVIEW-CLOSE-SHORT-1)', () => {
  const cli = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
  const REVIEWED = '2'.repeat(40);
  const FIX = '3'.repeat(40);
  const LAST = '4'.repeat(40);
  const L1 = 'reviewer#1:L1';
  const item = (key: string, over: object = {}) => ({
    key, code: key.split(':')[1], severity: key.split(':')[1][0], mark: 'defer', class: 'other', file: 'lib/a.ts', line: 3, sha: REVIEWED,
    text: 't', status: 'open', disposition: null, reviewer: key.split('#')[0], round: 1, ...over,
  });
  /** One line of history: REVIEWED, FIX, LAST. `messages` and `files` per commit. */
  const history = (messages: Record<string, string>, files: Record<string, string[]> = {}) => {
    const line = [LAST, FIX];
    const run = (args: string[]): string | null => {
      if (args[0] === 'merge-base') return [args[1], args[2]].sort()[0];
      if (args[0] === 'rev-list') return line.join('\n');
      if (args[0] === 'log') return line.map((s) => `${s}\n${messages[s] ?? ''}\n`).join('\0');
      if (args[0] === 'diff-tree') return '';
      throw new Error(`not asked for: ${args.join(' ')}`);
    };
    const facts = (sha: string, over: object = {}) => ({ sha, full: sha, inBase: false, inBranch: true, onBranch: true, branch: 'queue/A', touched: files[sha] ?? ['lib/a.ts'], message: messages[sha] ?? '', base: 'main', ...over });
    return { run, facts };
  };
  const checked = async (items: object[], message: string, { x = items[0], facts = {}, files = ['lib/a.ts'], sha = FIX }: { x?: object; facts?: object; files?: string[]; sha?: string } = {}) => {
    const { checkCommit } = await cli();
    const h = history({ [sha]: message }, { [sha]: files });
    return checkCommit({ id: 'A', review_items: items }, x, sha, null, { facts: h.facts(sha, facts), run: h.run, filesAt: () => [] });
  };

  it('acceptance 1: "L1: ..." in a commit on the branch that changes the file of the finding closes it', async () => {
    for (const message of ['fix(A): the check\n\nL1: the check is there', 'fix: M2: x. L1: y', 'fix(A): the check (L1)', 'M2, L1: one cause', 'Fixes L1, M2.'])
      expect(await checked([item(L1), item('reviewer#1:M2')], message), message).toEqual({ full: FIX, note: null });
  });

  it('acceptance 1: two items with the same short code, open or closed, still need the whole key', async () => {
    for (const other of [item('reviewer-tests#1:L1'), item('reviewer#2:L1', { status: 'closed' }), item('reviewer#1:M3', { also: ['reviewer-gap#1:codex-L1'] })]) {
      const items = [item(L1), other];
      expect((await checked(items, 'L1: fixed')).error).toMatch(/L1 is the code of 2 findings.*name the whole key/);
      expect(await checked(items, `${L1}: fixed`)).toEqual({ full: FIX, note: null });
    }
  });

  it('a commit that does not change the file, is not newer than the review or is not on the branch closes nothing', async () => {
    const items = [item(L1)];
    expect(await checked(items, 'L1: fixed', { files: ['lib/b.ts'] })).toHaveProperty('error');
    expect(await checked(items, 'L1: fixed', { sha: REVIEWED })).toHaveProperty('error');
    expect(await checked(items, 'L1: fixed', { facts: { inBase: true, inBranch: false, onBranch: false } })).toHaveProperty('error');
    // After the merge the commit is on the base too, and still on the branch.
    expect(await checked(items, 'L1: fixed', { facts: { inBase: true, inBranch: false } })).toEqual({ full: FIX, note: null });
    expect(await checked([item(L1, { sha: null })], 'L1: fixed')).toHaveProperty('error');
  });

  it('a code in other words, in another key, or said not to be fixed names nothing', () => {
    expect(R.shortCodes('M1/L2: a\nCloses: L3')).toEqual(['M1', 'L2', 'L3']);
    for (const message of ['the L1 cache is read twice', 'reviewer-security#2:L1: fixed', 'codex-L1: fixed', 'L10: fixed', 'a.js:L1:3', 'L1:20 in the file', 'L1: not fixed, needs a schema', 'L1: deferred to B', 'M1, L1: left as it is', 'l1: x', null])
      expect(R.shortCodes(message).filter((c: string) => c === 'L1'), String(message)).toEqual([]);
    // The words that say it is not fixed count in any case; the code itself only in upper case.
    const notDone = ['L1: Not fixed', 'L1: Deferred to B', 'L1: DEFERRED', 'L1: Still open', 'L1: wontfix', 'L1: Wontfix', "L1: won't fix", "L1: Won't fix", 'L1: WON’T FIX', 'L1: wont-fix', '(L1): Not fixed'];
    expect(notDone.filter((message) => R.shortCodes(message).length > 0)).toEqual([]);
    expect(R.shortCodes('L1: Notes are kept\n(M1): Fixed\nl2: Fixed')).toEqual(['L1', 'M1']);
  });

  describe('--round <n> --commit <tip>', () => {
    const round = async (o: { review_items: object[] }, h: ReturnType<typeof history>, run = h.run) => {
      const { checkCommit, checkRound, commitsSince } = await cli();
      return o.review_items.map((x) =>
        checkRound(x, LAST, {
          check: (sha: string, how: object = {}) => checkCommit(o, x, sha, null, { ...how, facts: h.facts(sha), run: h.run, filesAt: () => ['lib/a.ts'] }),
          since: (from: string, to: string) => commitsSince(from, to, { run }),
        }),
      );
    };

    it('acceptance 2: a finding fixed in an earlier commit of the round closes with that commit, one no commit names stays open', async () => {
      const o = { id: 'A', review_items: [item(L1), item('reviewer#1:M1'), item('reviewer#1:L2')] };
      const [a, b, c] = await round(o, history({ [FIX]: 'L1: the check', [LAST]: 'M1: the rest' }));
      expect(a).toEqual({ full: FIX, note: null });
      expect(b).toEqual({ full: LAST, note: null });
      expect(c.error).toMatch(/^not named in the commit message: 444444444444/);
    });

    it('a docs change in an earlier commit that names no finding closes nothing: it can be gone at the tip', async () => {
      const o = { id: 'A', review_items: [item(L1, { text: 'the flag is undocumented' })] };
      const files = { [FIX]: ['README.md'] };
      expect((await round(o, history({ [FIX]: 'docs' }, files)))[0]).toHaveProperty('error');
      expect((await round(o, history({ [FIX]: `docs: ${L1}` }, files)))[0]).toMatchObject({ full: FIX, note: expect.stringContaining('docs') });
    });

    it('git gives no list of the commits: only the tip counts, and the answer says so', async () => {
      const h = history({ [FIX]: 'L1: the check' });
      const o = { id: 'A', review_items: [item(L1)] };
      for (const step of ['rev-list', 'log', 'merge-base']) {
        const [r] = await round(o, h, (args) => (args[0] === step ? null : h.run(args)));
        expect(r.error, step).toMatch(/only 444444444444 was looked at/);
      }
    });

    it('commitsSince: the branch\'s own commits after the reviewed one, newest first, without merges; none for the reviewed commit itself', async () => {
      const { commitsSince } = await cli();
      const h = history({ [FIX]: 'one', [LAST]: 'two' });
      const asked: string[][] = [];
      const list = commitsSince(REVIEWED, LAST, { run: (args: string[]) => (asked.push(args), h.run(args)) });
      expect(list?.map((c: { sha: string }) => c.sha)).toEqual([LAST, FIX]);
      expect(asked.filter((x) => x[0] !== 'merge-base').every((x) => x.includes('--first-parent') && x.includes('--no-merges') && x.includes(`${REVIEWED}..${LAST}`))).toBe(true);
      expect(commitsSince(LAST, LAST, { run: h.run })).toEqual([]);
      expect(commitsSince(null, LAST, { run: h.run })).toBeNull();
    });
  });

  describe('the closing form of a finding no later commit names (REVIEW-CLOSE-FORM-1)', () => {
    const unnamed = async (items: object[], messages: Record<string, string>, { tip = LAST as string | null, without = '', files = {} }: { tip?: string | null; without?: string; files?: Record<string, string[]> } = {}) => {
      const { unnamedFixes } = await cli();
      const h = history(messages, files);
      const o = { id: 'A', branch: 'queue/A', review_items: items };
      const run = (args: string[]) =>
        args[0] === without ? null : args[0] === 'rev-parse' ? tip : args[0] === 'diff-tree' ? (files[args.at(-1) as string] ?? []).join('\0') : h.run(args);
      const keys: Set<string> = unnamedFixes(o, { run, facts: (_o: object, sha: string) => h.facts(sha), filesAt: () => [] });
      return { o, keys: [...keys] };
    };

    it('a tests, test-weakening or docs finding that an unnamed commit closes by its test or docs change keeps the plain form', async () => {
      const T1 = 'reviewer-tests#1:L1';
      const byTest = { [FIX]: ['tests/other.test.ts'] };
      expect((await unnamed([item(T1)], {}, { files: byTest })).keys, 'tests').toEqual([]);
      expect((await unnamed([item(L1, { class: 'test-weakening' })], {}, { files: byTest })).keys, 'test-weakening').toEqual([]);
      expect((await unnamed([item(L1, { text: 'the flag is undocumented' })], {}, { files: { [FIX]: ['README.md'] } })).keys, 'docs').toEqual([]);
      // The same commits close no other finding, so that one still needs --fixed-elsewhere.
      expect((await unnamed([item(L1)], {}, { files: byTest })).keys).toEqual([L1]);
      expect((await unnamed([item(T1)], {}, { files: { [FIX]: ['lib/b.ts'] } })).keys).toEqual([T1]);
    });

    // The callers run in a whole merge or set done (reviewItemsFlow.test.ts), so this reads their source instead.
    it('every step that prints the open findings passes the keys no later commit names', () => {
      const source = (file: string) => readFileSync(join(__dirname, '../../../../plugin/scripts/orchestrator/cli', file), 'utf8');
      const printed = (file: string) => [...source(file).matchAll(/\bRI\.refusalLines\((\w+), \{([^}]*)\}\)(?! \? 'open review items')/g)].map((m) => m[2].trim());
      expect(printed('merge/mergeChecks.mjs')).toEqual(['cli: CLI, elsewhere: unnamedFixes(cur)']);
      expect(printed('merge/mergeSteps.mjs')).toEqual(['cli: CLI, elsewhere: unnamedFixes(now)']);
      expect(printed('taskEdit.mjs')).toEqual(['cli: CLI, elsewhere: review?.unnamed']);
      expect(source('taskEdit.mjs')).toMatch(/return \{ reports, overridden, unnamed: unnamedFixes\(/);
      expect(source('reviewItem.mjs')).toMatch(/^function list\(id\) \{[\s\S]*?unnamedFixes\(o\)[\s\S]*?^\}/m);
    });

    it('a finding fixed in a later commit that does not name it is listed with --fixed-elsewhere, a named one is not', async () => {
      const items = [item(L1), item('reviewer#1:M1'), item('reviewer#1:L2'), item('reviewer#1:L3', { status: 'closed' })];
      const { o, keys } = await unnamed(items, { [FIX]: 'L1: the check', [LAST]: 'reviewer#1:M1: the rest' });
      expect(keys).toEqual(['reviewer#1:L2']);
      const lines: string[] = R.refusalLines(o, { cli: 'rs', elsewhere: new Set(keys) });
      expect(lines.filter((l) => l.includes('--fixed-elsewhere'))).toEqual([
        '  rs review-item A <item> --commit <sha> --fixed-elsewhere "<why>"  or  rs review-item A <item> --done "<what>"  (reviewer#1:L2)',
      ]);
      expect(lines).toContain('  rs review-item A <item> --commit <sha>  or  rs review-item A <item> --done "<what>"  (reviewer#1:L1, reviewer#1:M1)');
      expect(lines.join('\n')).toMatch(/No commit after the review names reviewer#1:L2/);
    });

    it('a short code the plain form would refuse does not count as named', async () => {
      const { keys } = await unnamed([item(L1)], { [FIX]: 'L1: the check' }, { files: { [FIX]: ['lib/b.ts'] } });
      expect(keys).toEqual([L1]);
    });

    it('no commit after the review, no reviewed commit, or no answer from git: the text as before', async () => {
      expect((await unnamed([item(L1)], {}, { tip: REVIEWED })).keys).toEqual([]);
      expect((await unnamed([item(L1, { sha: null })], {})).keys).toEqual([]);
      expect((await unnamed([item(L1)], {}, { tip: null })).keys).toEqual([]);
      for (const without of ['merge-base', 'rev-list', 'log']) expect((await unnamed([item(L1)], {}, { without })).keys, without).toEqual([]);
    });
  });

  describe('after a green delta review (merge and set done)', () => {
    const GREEN = 'FINDINGS H=0 M=0 L=0';
    const task = (items: object[], over: object = {}) => ({
      id: 'A', review_items: items, review_sha: LAST, review_at: '2026-11-16T09:00:00.000Z', review_reviewers: ['reviewer'],
      resumed: [{ reason: 'fix', time: '2026-11-16T08:00:00.000Z' }], ...over,
    });
    const rep = async (type: string, answer: string, over: object = {}) => {
      const { fixedKeys, fixedNames, notFixedNames } = await cli();
      return { type, time: '2026-11-16T12:00:00.000Z', bound: { sha: LAST, round: 2 }, report: { ...RES.reportFindings(answer), fixed: fixedKeys(answer), names: fixedNames(answer), notFixed: notFixedNames(answer) }, ...over };
    };
    const close = async (o: ReturnType<typeof task>, reports: object[], message = 'L1: the check', files = ['lib/a.ts']) => {
      const { closeByDelta, fixCommitsOf } = await cli();
      const h = history({ [FIX]: message }, { [FIX]: files });
      const copy = structuredClone(o);
      closeByDelta(copy, reports, reports, '2026-11-16T14:00:00.000Z', fixCommitsOf(o, { run: h.run, facts: (_o: object, sha: string) => h.facts(sha) }));
      return copy.review_items.filter((x) => (x as { status: string }).status === 'closed') as { key: string; disposition: object }[];
    };

    it('a LOW that a commit of the fix round names closes with that commit, by its short code or its whole key', async () => {
      for (const message of ['L1: the check', `FIXES ${L1}`]) {
        const r = await close(task([item(L1), item('reviewer#1:L2')]), [await rep('reviewer', GREEN)], message);
        expect(r.map((x) => x.key), message).toEqual([L1]);
        expect(r[0].disposition).toMatchObject({ kind: 'fixed', ref: FIX, note: 'named in the commit, and the delta review is green (round 2)' });
      }
    });

    it('it stays open when the review is not green, a chosen reviewer is missing, or a reviewer says it is not fixed', async () => {
      const M = 'FINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical other @ lib/b.ts:9 | another thing';
      const green = await rep('reviewer', GREEN);
      const o = task([item(L1)]);
      expect(await close(o, [await rep('reviewer', M)])).toEqual([]);
      expect(await close(o, [green, await rep('reviewer-gap', M)])).toEqual([]);
      expect(await close(task([item(L1)], { review_reviewers: ['reviewer', 'reviewer-gap'] }), [green])).toEqual([]);
      expect(await close(o, [await rep('reviewer', GREEN, { bound: { sha: FIX, round: 2 } })])).toEqual([]);
      for (const line of [`Checked ${L1} not fixed: the check is gone`, 'Checked L1 not fixed: no', 'FIXED: L1 (partly)', `FIXED: ${L1} (I assume)`])
        expect(await close(o, [await rep('reviewer', `${GREEN}\n${line}`)]), line).toEqual([]);
      // The light review is advice: without its answer the rest still closes.
      expect(await close(task([item(L1)], { review_reviewers: ['reviewer', 'reviewer-light'] }), [green])).toHaveLength(1);
    });

    it('it stays open when the code is not the only one, the commit leaves its file alone, or the finding is a HIGH or was found again', async () => {
      const green = [await rep('reviewer', GREEN)];
      expect(await close(task([item(L1), item('reviewer#2:L1', { round: 2 })]), green)).toEqual([]);
      expect(await close(task([item(L1)]), green, 'L1: the check', ['lib/b.ts'])).toEqual([]);
      expect(await close(task([item(L1, { also: ['reviewer#2:L4'] })]), green)).toEqual([]);
      expect(await close(task([item('reviewer-gap#1:H1')]), green, 'H1: the check')).toEqual([]);
      expect(await close(task([item(L1, { invalid: 'no @' })]), green)).toEqual([]);
    });

    it('git gives no answer: nothing closes', async () => {
      const { fixCommitsOf } = await cli();
      expect(fixCommitsOf(task([item(L1)]), { run: () => null, facts: () => { throw new Error('not asked for'); } })).toEqual([]);
    });
  });
});

// FR-149 (first half): an unparsed finding (kind X, 'no @ after the class') that was fixed closes as fixed with
// --commit <sha> --fixed-elsewhere "<why>", the chain cli/reviewItem.mjs close() runs: allowedKinds, commitCheck,
// closeEvidence, evidenceNote, closeItem. Pure: the git facts are values.
describe('an unparsed item and --fixed-elsewhere (FR-149)', () => {
  const unparsed = () => {
    const items = R.mergeItems(
      [],
      itemsOf('FINDINGS H=0 M=1 L=0\nFINDING X1 M mechanical other no at-sign here', 'reviewer-gap', 2),
      { now: NOW },
    ).items;
    return { id: 'A', review_items: items };
  };
  const FACTS = { sha: 'abc1234', full: 'abc1234'.padEnd(40, '0'), inBase: true, touched: ['src/other.ts'], message: 'fix round' };

  it('review-item <id> <X item> --commit <sha> --fixed-elsewhere closes it as fixed, with the why as the note', async () => {
    const o = unparsed();
    const x = o.review_items[0];
    expect(x.invalid).toBeTruthy();
    expect(x.file).toBeNull();
    expect(R.allowedKinds(x)).toContain('fixed');
    const CLI = await import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
    const why = 'the missing check was added in the gate runner';
    const c = CLI.closeEvidence(x, R.commitCheck(x, { ...FACTS, elsewhere: why }), { ...FACTS, elsewhere: why });
    expect(c).toEqual({ evidence: 'elsewhere' });
    // Without --fixed-elsewhere (and the key not in the message) the commit alone does not close it.
    expect(CLI.closeEvidence(x, R.commitCheck(x, FACTS), FACTS).error).toMatch(/--fixed-elsewhere/);
    const r = R.closeItem(o, x.key, { kind: 'fixed', ref: FACTS.full, note: R.evidenceNote(c, why), now: NOW, by: 'test' });
    expect(r.error).toBeUndefined();
    expect(r.item).toMatchObject({ status: 'closed', disposition: { kind: 'fixed', note: `fixed elsewhere: ${why}` } });
    expect(R.openItems(o)).toEqual([]);
  });

  it('an X item also closes with --done "<what>", and with a commit whose message names its key', async () => {
    const o = unparsed();
    const x = o.review_items[0];
    // --done: kind fixed, ref outside-git (cli/reviewItem.mjs close), the what as the note.
    const done = R.closeItem(o, x.key, { kind: 'fixed', ref: 'outside-git', note: 'fixed in the CI settings', now: NOW, by: 'test' });
    expect(done.error).toBeUndefined();
    expect(done.item.disposition).toMatchObject({ kind: 'fixed', ref: 'outside-git', note: 'fixed in the CI settings' });
    // The key in the commit message: no --fixed-elsewhere needed.
    const o2 = unparsed();
    const x2 = o2.review_items[0];
    const CLI = await import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
    const named = { ...FACTS, message: `fix ${x2.key}: the missing check` };
    const c = CLI.closeEvidence(x2, R.commitCheck(x2, named), named);
    expect(c.error).toBeUndefined();
    expect(R.closeItem(o2, x2.key, { kind: 'fixed', ref: FACTS.full, note: R.evidenceNote(c), now: NOW }).item.status).toBe('closed');
  });

  it('--round <n> --commit refuses an X item (close it alone) and still closes a parseable one (roundSplit)', async () => {
    const CLI = await import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
    const x = unparsed().review_items[0];
    const ok = { key: 'reviewer-gap#2:M2', severity: 'M', mark: 'mechanical', file: 'a.ts', status: 'open' };
    const checked: string[] = [];
    const r = CLI.roundSplit([x, ok], (y: { key: string }) => (checked.push(y.key), { full: FACTS.full, note: null }), { id: 'A', cli: 'rs' });
    expect(r.plan).toEqual([{ key: ok.key, full: FACTS.full, note: null }]);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0].x.key).toBe(x.key);
    expect(r.refused[0].why).toContain(`close it alone: rs review-item A ${x.key} --commit <sha> --fixed-elsewhere`);
    // The commit is never even checked against the X item, and the item itself is untouched (still open).
    expect(checked).toEqual([ok.key]);
    expect(x.status).toBe('open');
  });

  it('the refusal and the done stop name the --fixed-elsewhere form; a task or the batch still never takes it', () => {
    const o = unparsed();
    const x = o.review_items[0];
    expect(R.closeCommands('A', x, 'rs').join(' ')).toContain(`rs review-item A ${x.key} --commit <sha> --fixed-elsewhere "<why>"`);
    for (const kind of ['task', 'batch']) {
      const e = R.closeItem(o, x.key, { kind, ref: 'B', now: NOW }).error;
      expect(e).toMatch(/could not be parsed/);
      expect(e).toContain('--fixed-elsewhere');
    }
    expect(x.status).toBe('open');
  });
});

// FR-150 (pack side): batch pack never cancels a task that holds review items of a task not yet done (seen 18.12:
// cicd-RV115 packed into KS-S63 while QA-OFFER-1 and FIX-CORE-GAPS-2, in review, had LOWs deferred to it).
describe('batch pack and deferred review items (FR-150)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js');
  const task = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `Task ${id}`,
    domain: 'client',
    class: 'K',
    status: 'waiting',
    mission: `Do ${id}.`,
    value: 5,
    content_min: 50,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    added_at: NOW,
    batched: true,
    ...over,
  });
  const deferred = (ref: string, key = 'reviewer#1:L1') => ({
    key,
    severity: 'L',
    mark: 'defer',
    status: 'closed',
    disposition: { kind: 'batch', ref },
  });
  const source = (id: string, status: string, ref: string) =>
    task(id, { batched: false, status, review_items: [deferred(ref)] });
  const queueWith = (status: string) => ({
    tasks: [
      task('P-RV1', { labels: [R.REST_LABEL] }),
      task('P-2'),
      task('P-3'),
      source('SRC-1', status, 'P-RV1'),
    ],
  });

  it('pack leaves out a review-rest task holding an item from a task still in review, and changes nothing', () => {
    for (const status of ['review', 'running', 'waiting']) {
      const queue = queueWith(status);
      const before = JSON.stringify(queue);
      const r = B.batchPack(queue, ['P-RV1', 'P-2'], { newId: 'P-S1', mission: 'x.md', now: NOW });
      expect(r.error.join(' ')).toMatch(/P-RV1 holds review item\(s\) from a task not yet done \(SRC-1 reviewer#1:L1\)/);
      expect(JSON.stringify(queue)).toBe(before);
      // --auto proposes the others only (P-2 + P-3 reach the K target of 90 on their own); without P-3 nothing is ready.
      expect(B.batchSuggestion(queue).map((p: { parts: string[] }) => p.parts)).toEqual([['P-2', 'P-3']]);
      expect(B.batchSuggestion({ tasks: queue.tasks.filter((t) => t.id !== 'P-3') })).toEqual([]);
    }
  });

  it('never drops a deferred item: once the source is done the rest task packs, and its items land on the live pack', () => {
    for (const status of ['done', 'cancelled']) {
      const queue = queueWith(status);
      // Without P-3, P-2 + P-RV1 is the only ready package (100 min), so --auto proposes the rest task again.
      const lone = { tasks: queue.tasks.filter((t) => t.id !== 'P-3') };
      expect(B.batchSuggestion(lone).map((p: { parts: string[] }) => p.parts)).toEqual([['P-2', 'P-RV1']]);
      const r = B.batchPack(queue, ['P-RV1', 'P-2'], { newId: 'P-S1', mission: 'x.md', now: NOW });
      expect(r.error).toEqual([]);
      expect(r.new).toMatchObject({ id: 'P-S1', status: 'waiting', merged_from: ['P-RV1', 'P-2'] });
    }
    // Every item that points at a task the pack would cancel comes from a finished source; an open source's item
    // always points at a live task (the rest task stays waiting).
    const open = queueWith('review');
    B.batchPack(open, ['P-RV1', 'P-2'], { newId: 'P-S1', mission: 'x.md', now: NOW });
    const byId = new Map(open.tasks.map((t) => [t.id, t]));
    for (const t of open.tasks)
      for (const x of (t as { review_items?: { disposition: { ref: string } }[] }).review_items ?? [])
        expect(['waiting', 'proposed', 'running', 'review']).toContain(byId.get(x.disposition.ref)?.status);
  });

  it('a --task placement counts too, and a source with no review items does not hold anything', () => {
    const queue = queueWith('review');
    (queue.tasks[3] as { review_items: { disposition: { kind: string } }[] }).review_items[0].disposition.kind = 'task';
    expect(B.batchPack(queue, ['P-RV1', 'P-2'], { newId: 'P-S1', mission: 'x.md', now: NOW }).error.join(' ')).toMatch(/P-RV1 holds/);
    const plain = { tasks: [task('P-RV1', { labels: [R.REST_LABEL] }), task('P-2'), task('SRC-1', { batched: false, status: 'review' })] };
    expect(B.batchPack(plain, ['P-RV1', 'P-2'], { newId: 'P-S1', mission: 'x.md', now: NOW }).error).toEqual([]);
  });
});

describe('RV-RECURSION-STOP-1: isRestTask and openRestTask item cap', () => {
  it('recognizes review-rest labels, *-RV<n> ids, and RV-only packed batches', () => {
    expect(R.isRestTask({ id: 'X-1', labels: [R.REST_LABEL] })).toBe(true);
    expect(R.isRestTask({ id: 'cicd-RV120' })).toBe(true);
    expect(R.isRestTask({ id: 'KS-S50', merged_from: ['cicd-RV10', 'cicd-RV11'] })).toBe(true);
    expect(R.isRestTask({ id: 'KS-S51', merged_from: ['cicd-RV10', 'FEAT-1'] })).toBe(false);
    expect(R.isRestTask({ id: 'FEAT-1', labels: [] })).toBe(false);
  });

  it('caps openRestTask at MAX_REST_ITEMS so one review-rest task never grows into a 90-item sack', () => {
    const fullMission = Array.from({ length: R.MAX_REST_ITEMS }, (_, i) => `- reviewer#1:L${i + 1} x.ts:1 item ${i + 1}`).join('\n');
    const full = { id: 'p-RV1', status: 'waiting', project: 'p', domain: 'd', labels: [R.REST_LABEL], mission: fullMission };
    const room = { id: 'p-RV2', status: 'waiting', project: 'p', domain: 'd', labels: [R.REST_LABEL], mission: '- reviewer#1:L1 x.ts:1 one' };
    expect(R.openRestTask([full], { id: 'T1', project: 'p', domain: 'd' })).toBeNull();
    expect(R.openRestTask([full, room], { id: 'T1', project: 'p', domain: 'd' })?.id).toBe('p-RV2');
    // File-backed mission without title count, or inline + bonus reaching cap, must not be selected as open.
    const fileFull = { id: 'p-RV3', status: 'waiting', project: 'p', domain: 'd', labels: [R.REST_LABEL], mission: 'mission/p-RV3.md' };
    const bonusFull = {
      id: 'p-RV4',
      status: 'waiting',
      project: 'p',
      domain: 'd',
      labels: [R.REST_LABEL],
      mission: '- reviewer#1:L1 x.ts:1 one',
      bonus: [{ time: NOW, text: 'Review finding(s) from X', findings: R.MAX_REST_ITEMS }],
    };
    expect(R.openRestTask([fileFull, bonusFull], { id: 'T1', project: 'p', domain: 'd' })).toBeNull();
  });

  // AUDIT-ANSWER-1 (R6): the pick and the edit under the lock (cli/reviewItem.mjs toBatch) ask the same question.
  const restOf = (n: number, own: object = {}) => ({
    id: 'p-RV1', status: 'waiting', project: 'p', domain: 'd', labels: [R.REST_LABEL], source: 'review S', title: 'mine',
    mission: Array.from({ length: n }, (_, i) => `- reviewer#1:L${i + 1} x.ts:1 item`).join('\n'),
    ...own,
  });
  const PARKED = { from: NOW, reason: 'later' };
  const HOLD = { from: NOW, reason: 'leave it' };

  it('a parked or held rest task is never picked; one whose parking has ended is', () => {
    const src = { id: 'T1', project: 'p', domain: 'd' };
    expect(R.openRestTask([restOf(1, { parked: PARKED })], src, 1)).toBeNull();
    expect(R.openRestTask([restOf(1, { status: 'proposed', hold: HOLD })], src, 1)).toBeNull();
    expect(R.openRestTask([restOf(1, { parked: { ...PARKED, to: '2999-01-01T00:00:00.000Z' } })], src, 1)).toBeNull();
    expect(R.openRestTask([restOf(1, { parked: { ...PARKED, to: '2020-01-01T00:00:00.000Z' } })], src, 1)?.id).toBe('p-RV1');
    expect(R.openRestTask([restOf(1, { parked: PARKED }), restOf(2, { id: 'p-RV2' })], src, 1)?.id).toBe('p-RV2');
    expect(R.restSpot([restOf(1, { parked: PARKED })], src, 2)).toEqual({ task: null, take: 2 });
  });

  it('a rest task parked, held or filled since it was picked is refused in the edit, and nothing is written to it', () => {
    const two = [{ key: 'reviewer#2:L1', text: 'a' }, { key: 'reviewer#2:L2', text: 'b' }];
    const picked = restOf(R.MAX_REST_ITEMS - 2);
    expect(R.openRestTask([picked], { id: 'T1', project: 'p', domain: 'd' }, 2)?.id).toBe('p-RV1');
    const file = { mission: 'mission/p-RV1.md', title: `Review rest from S: ${R.MAX_REST_ITEMS - 1} deferred finding(s)` };
    for (const [now, why] of [
      [restOf(R.MAX_REST_ITEMS - 1), /it holds 14 of at most 15 findings/],
      [restOf(1, file), /it holds 14 of at most 15 findings/],
      [restOf(1, { parked: PARKED }), /it is parked/],
      [restOf(1, { hold: HOLD }), /it is held \(leave it\)/],
    ] as const) {
      const before = JSON.stringify(now);
      expect(() => R.addRestSource(now, 'T1', two)).toThrow(why);
      expect(() => R.addRestSource(now, 'T1', two)).toThrow(/^Not closed: .*stay open on T1/);
      expect(JSON.stringify(now)).toBe(before);
    }
    expect(R.addRestSource(picked, 'T1', two)).toEqual({ inMission: true });
  });

  it('restSpot: a rest task\'s LOWs go to one open rest task or one new one, at most 15, and never a chain (WEEKEND-REVIEW-1 D5)', () => {
    const src = { id: 'p-RV1', status: 'review', project: 'p', domain: 'd', labels: [R.REST_LABEL] };
    const rest = (id: string, n: number) => ({
      id, status: 'waiting', project: 'p', domain: 'd', labels: [R.REST_LABEL],
      mission: Array.from({ length: n }, (_, i) => `- reviewer#1:L${i + 1} x.ts:1 item`).join('\n'),
    });
    // One with room for all wins over one with room for some; with only the latter, the rest is left over.
    expect(R.restSpot([src, rest('p-RV2', 13), rest('p-RV3', 1)], src, 4)).toMatchObject({ task: { id: 'p-RV3' }, take: 4 });
    expect(R.restSpot([src, rest('p-RV2', 13)], src, 4)).toMatchObject({ task: { id: 'p-RV2' }, take: 2 });
    // None: one new task, capped.
    expect(R.restSpot([src], src, 4)).toEqual({ task: null, take: 4 });
    expect(R.restSpot([src, rest('p-RV2', R.MAX_REST_ITEMS)], src, 20)).toEqual({ task: null, take: R.MAX_REST_ITEMS });
    // The new task is marked, so its own LOWs never make a third one; an existing one still takes them.
    const made = R.batchTask({ source: src, items: [{ key: 'reviewer#1:L1', text: 't' }], id: 'p-RV4', lite: true });
    expect(made.labels).toEqual([R.REST_LABEL, R.REST_OF_REST_LABEL]);
    expect(R.restSpot([made], made, 3)).toEqual({ task: null, take: 0 });
    expect(R.restSpot([made, rest('p-RV5', 1)], { ...src, labels: made.labels }, 3)).toMatchObject({ task: { id: 'p-RV5' }, take: 3 });
    expect(R.batchTask({ source: { id: 'T1' }, items: [], id: 'T1-RV1', lite: true }).labels).toEqual([R.REST_LABEL]);
  });
});

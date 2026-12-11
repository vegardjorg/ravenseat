// =============================================================
// reviewItems.test.ts: the rules for the review items on a task (lib/reviewItems.js): the key per reviewer, round and
// code, registration that never adds the same finding twice, the four ways to close one (and which marks may use
// which), the done refusal, the merge gate (FINDINGS from every chosen reviewer, H>0 stops) and the finding log row.
// The real commands are in __tests__/reviewItemsFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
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

  it('counts with no FINDING lines give one summary item that only a rejection closes, with the worst severity', () => {
    const items = itemsOf('FINDINGS H=0 M=2 L=3', 'reviewer', 1);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: 'reviewer#1:X1', severity: 'M', file: null });
    expect(items[0].invalid).toBeTruthy();
    expect(R.allowedKinds(items[0])).toEqual(['rejected']);
  });

  it('a clean report gives no item', () => {
    expect(itemsOf('FINDINGS H=0 M=0 L=0', 'reviewer', 1)).toEqual([]);
  });
});

describe('closing an item', () => {
  const fresh = () => ({ id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items });

  it('mechanical and before-merge take only fixed or rejected; defer takes all four', () => {
    const o = fresh();
    const [m1, l1, l2] = o.review_items;
    expect(R.allowedKinds(m1)).toEqual(['fixed', 'rejected']);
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

describe('the done refusal', () => {
  it('names each open item with the commands that close it, and is null when all are closed', () => {
    const o = { id: 'A', review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items };
    const lines = R.refusalLines(o, { cli: 'ravenseat' });
    expect(lines[0]).toMatch(/NOT DONE: A has 3 open review item/);
    expect(lines.join('\n')).toContain('ravenseat review-item A reviewer#1:M1 --commit <sha>');
    // A finding fixed outside git (FB-1 #72) is closed as fixed too, so the hint names it wherever a commit closes one.
    expect(lines.join('\n')).toContain('ravenseat review-item A reviewer#1:M1 --done "<what>"');
    expect(lines.join('\n')).toContain('ravenseat review-item A --defer-all-L');
    expect(lines.join('\n')).not.toContain('reviewer#1:M1 --task');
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
    expect(g).toEqual({ missing: [], high: [] });
  });

  it('the light review is advice: reviewer-light missing or with H does not stop the merge, a class reviewer does', () => {
    const g = R.reviewGate({
      required: ['reviewer-light', 'reviewer'],
      since: '2026-11-16T09:00:00.000Z',
      reports: [{ type: 'reviewer-light', time: '2026-11-16T09:10:00.000Z', report: report('FINDINGS H=1 M=0 L=0') }],
    });
    expect(g).toEqual({ missing: ['reviewer'], high: [] });
    expect(R.reviewGate({ required: ['reviewer-light'], since: null, reports: [] })).toEqual({ missing: [], high: [] });
  });

  it('no chosen reviewers is no requirement; requireFindings false turns the gate off', () => {
    expect(R.reviewGate({ required: [], since: null, reports: [] })).toEqual({ missing: [], high: [] });
    expect(R.requireOn({})).toBe(true);
    expect(R.requireOn({ review: { requireFindings: false } })).toBe(false);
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
    expect(R.deltaCloseOn({ reviewItems: { deltaClose: false } })).toBe(false);
  });
});

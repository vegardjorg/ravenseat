// taskTypeReview.test.ts: the reviews and gates of a task's own type (TYPE-REVIEW-1). That nothing changes without a type is
// taskTypesGolden.test.ts.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';

const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TT = require(`${LIB}/taskTypes.js`) as any;
const GC = require(`${LIB}/gateClass.js`) as any;
const RI = require(`${LIB}/reviewItems.js`) as any;
const RS = require(`${LIB}/logic/results.js`) as any;
const AU = require(`${LIB}/autonomy.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;
const HELP = require(`${LIB}/queueHelpers.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const cfgOf = (type: object, more: object = {}) => QC.merge(QC.STANDARD, { taskTypes: { site: { base: 'D', ...type } }, ...more });

describe('the gates of a type', () => {
  const pick = (cls: string, files: string[] | null, gates: object, own: string[] = ['npm run site']) => {
    const cfg = cfgOf({ gates: own }, { gates });
    const task = { id: 'T-1', class: cls, type: 'site' };
    return GC.gatesForTask(task, files, { gates: cfg.gates, protectedPaths: cfg.protectedPaths, type: TT.typeOf(task, { cfg, queue: null }) });
  };
  const PLAIN = { quick: ['npm test'] };
  const BY_CLASS = { quick: ['npm test'], byClass: { D: ['npm run d'], 'D+': ['npm run strict'] } };

  it.each([
    ['replace the quick list', 'D', ['src/a.ts'], PLAIN, ['npm run site']],
    ['replace the list of the class', 'D', ['src/a.ts'], BY_CLASS, ['npm run site']],
    ['a raise by path gives the D+ list', 'D', ['.claude/settings.json'], BY_CLASS, ['npm run strict']],
    ['a raise by path works without gates.byClass', 'D', ['.claude/settings.json'], PLAIN, ['npm test']],
    ['a D+ task is raised too', 'D+', ['.claude/settings.json'], BY_CLASS, ['npm run strict']],
    ['files git could not name raise', 'D', null, BY_CLASS, ['npm run strict']],
  ])('%s', (_name, cls, files, gates, commands) => {
    expect(pick(cls, files, gates).commands).toEqual(commands);
  });

  it('go to the gate run by name, and a name nobody knows gives no list', () => {
    const cfg = cfgOf({ gates: ['npm run site'] }, { gates: PLAIN });
    expect(GC.classArg(pick('D', ['src/a.ts'], PLAIN), cfg.gates)).toBe('type:site');
    expect(GC.readArg('D,type:site', cfg)).toMatchObject({ cls: 'D', types: [{ commands: ['npm run site'] }] });
    for (const arg of ['type:other', 'D,K', 'X', '']) expect(GC.readArg(arg, cfg), arg).toBeNull();
  });
});

describe('a reviewer that does not block', () => {
  const TIP = 'a'.repeat(40);
  const steps = [{ round: 1, type: 'site', steps: [{ role: 'reviewer-docs', blocks: false }], quiet: ['reviewer-docs'] }];
  const task = (more: object = {}) => ({
    id: 'T-1', class: 'D', status: 'review', review_reviewers: ['reviewer', 'reviewer-docs'], review_at: '2026-12-15T10:00:00.000Z',
    review_sha: TIP, review_items: [], resumed: [], review_steps: steps, ...more,
  });
  const report = (type: string, text: string) => ({ type, time: '2026-12-15T10:05:00.000Z', report: RS.reportFindings(text), bound: { sha: TIP, round: 1 } });
  const HIGH = 'FINDINGS H=1 M=0 L=0\nFINDING H1 H before-merge other @ lib/a.ts:1 | the total is wrong';
  const CLEAN = 'FINDINGS H=0 M=0 L=0';
  const merged = (o: object, r: object, old: object[] = []) => RI.mergeItems(old, RI.reportItems(o, r), { now: '2026-12-15T10:06:00.000Z' }).items;

  it('has its finding on the task, shown and not open', () => {
    const items = merged(task(), report('reviewer-docs', HIGH));
    expect(items.map((x: { status: string }) => x.status)).toEqual(['noted']);
    const o = task({ review_items: items });
    expect(RI.openItems(o)).toEqual([]);
    expect(RI.quietLines(o, [report('reviewer-docs', HIGH)]).join('\n')).toContain('the total is wrong');
  });

  it('never hides the same finding from one that blocks', () => {
    const noted = merged(task(), report('reviewer-docs', HIGH));
    const both = merged(task(), report('reviewer', HIGH), noted);
    expect(both.filter((x: { status: string }) => x.status === 'open')).toHaveLength(1);
  });

  it('blocks again when no saved round says it does not', () => {
    expect(merged(task({ review_steps: undefined }), report('reviewer-docs', HIGH))[0].status).toBe('open');
  });

  it('is not waited for, but one that blocks is, and a missing report is said and never a yes', () => {
    expect(AU.reviewersDoubt(task(), [report('reviewer', CLEAN)])).toBeNull();
    expect(AU.reviewersDoubt(task(), [report('reviewer-docs', CLEAN)])).toMatch(/from reviewer$/);
    expect(RI.quietLines(task(), [report('reviewer', CLEAN)]).join('\n')).toContain('no readable report from reviewer-docs');
  });
});

describe('what the merge asks after a round with the reviews of a type', () => {
  const [TIP, LATER] = ['a'.repeat(40), 'b'.repeat(40)];
  type Row = { type: string; step?: boolean; blocks?: boolean };
  /** The task as receive leaves it: without a reviewer it saves no review (lib/deltaReview.js reviewRecord). */
  const received = (rows: Row[], typed: object = { type: 'site', steps: [] }) => {
    const review = { review_sha: TIP, review_at: '2026-12-15T10:00:00.000Z', review_reviewers: rows.map((x) => x.type) };
    const o: any = { id: 'T-1', class: 'D', status: 'review', resumed: [], review_items: [], ...(rows.length ? review : {}) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    RI.noteSteps(o, 1, typed, rows, { sha: TIP });
    return o;
  };
  const report = (type: string, sha = TIP) => ({ type, time: '2026-12-15T10:05:00.000Z', report: RS.reportFindings('FINDINGS H=0 M=0 L=0'), bound: { sha, round: 1 } });
  const DOCS = { type: 'reviewer-docs', step: true, blocks: false };
  const LIGHT = { type: 'reviewer-light', step: true };

  it.each([['nobody', []], ['only one that does not block', [DOCS]]])('commits after the receive stop it with %s', (_name, rows) => {
    const o = received(rows);
    expect(RI.mergeGate(o, { tip: TIP, reports: [] })).toMatchObject({ stale: null, missing: [] });
    expect(RI.mergeGate(o, { tip: LATER, reports: [] }).stale).toEqual({ sha: TIP, tip: LATER });
    expect(RI.mergeGate(o, { tip: null, reports: [] }).stale).toEqual({ sha: TIP, tip: null });
    // A fix round has started and is not received: its commits are just as unread.
    o.resumed = [{ round: 2, reason: 'fix', time: '2026-12-15T11:00:00.000Z' }];
    expect(RI.mergeGate(o, { tip: LATER, reports: [] }).stale).toEqual({ sha: TIP, tip: LATER });
    expect(RI.mergeGate(o, { tip: TIP, reports: [] }).stale).toBeNull();
    // Received again: only the newest receive counts, also when the task has no type any more.
    for (const typed of [{ type: 'site', steps: [] }, {}]) {
      const again = structuredClone(o);
      RI.noteSteps(again, 2, typed, [], { sha: LATER });
      expect(RI.mergeGate({ ...again, review_reviewers: [] }, { tip: LATER, reports: [] }).stale).toBeNull();
    }
  });

  it('no later round takes commits past the newest finished delivery', () => {
    const NEXT = 'c'.repeat(40);
    const stale = (o: object, tip: string) => RI.mergeGate(o, { tip, reports: [] }).stale;
    const typed = { type: 'site', steps: [] };
    const o = received([]);
    for (const reasons of [['context'], ['fix', 'fix'], ['fix', 'context']]) {
      o.resumed = reasons.map((reason, i) => ({ round: i + 2, reason, time: `2026-12-15T1${i + 1}:00:00.000Z` }));
      expect(stale(o, LATER), reasons.join()).toEqual({ sha: TIP, tip: LATER });
    }
    // A PARTIAL delivery is no review: after a finished one its commits stay unread, as for a class that has reviewers.
    RI.noteSteps(o, 3, typed, [], { sha: LATER, partial: true });
    expect(stale(o, LATER)).toEqual({ sha: TIP, tip: LATER });
    RI.noteSteps(o, 3, typed, [], { sha: LATER });
    expect(stale(o, LATER)).toBeNull();
    // With only PARTIAL ones, the newest counts.
    const p: any = { id: 'T-1', class: 'D', resumed: [], review_items: [] }; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const sha of [TIP, LATER]) RI.noteSteps(p, 1, typed, [], { sha, partial: true });
    expect(stale(p, LATER)).toBeNull();
    expect(stale(p, NEXT)).toEqual({ sha: LATER, tip: NEXT });
  });

  it('a task whose class has no reviewer is as before', () => {
    expect(RI.mergeGate(received([], {}), { tip: LATER, reports: [] }).stale).toBeNull();
  });

  it('a light review that is a step is waited for, but not one that does not block or that a helper asked for', () => {
    const o = received([LIGHT]);
    expect(RI.mergeGate(o, { tip: TIP, reports: [] }).missing).toEqual(['reviewer-light']);
    expect(RI.mergeGate(o, { tip: TIP, reports: [report('reviewer-light')] }).missing).toEqual([]);
    expect(RI.progress({ ...RI.gateOf(o), reports: [] })).toMatchObject({ done: 0, total: 1, missing: ['reviewer-light'] });
    for (const row of [{ ...LIGHT, blocks: false }, { type: 'reviewer-light' }]) expect(RI.mergeGate(received([row]), { tip: TIP, reports: [] }).missing).toEqual([]);
  });

  it('only a report on the merged commit from one that blocks makes it reviewed', () => {
    const reviewed = (rows: Row[], reports: object[]) => HELP.agentReviewed(received(rows), ['reviewer: FINDINGS H=0 M=0 L=0'], { tip: TIP, reports: () => reports });
    expect(reviewed([DOCS], [])).toBe(false);
    expect(reviewed([{ type: 'reviewer', step: true }], [report('reviewer', LATER)])).toBe(false);
    expect(reviewed([{ type: 'reviewer', step: true }], [report('reviewer')])).toBe(true);
  });
});

it('a type has no field that reaches a merge guard: each is left out and said', () => {
  const cfg = cfgOf({ gates: ['npm run site'], mergeGuard: { stopAll: false }, protectedPaths: [], testWeakening: { enabled: false } });
  const { types, problems } = TT.typesOf({ cfg, queue: null });
  expect(types.get('site').type).toEqual({ name: 'site', base: 'D', gates: ['npm run site'] });
  expect(problems).toHaveLength(3);
});

describe('the reviewers of a type', () => {
  type Row = { type: string; blocks?: boolean; client?: string; model?: string; effort?: string };
  const pick = (reviews: unknown, { files = ['src/a.ts'], task = {}, more = {}, ...c }: any = {}) => {
    const cfg = cfgOf({ reviews }, more);
    const typed: any = {};
    const notes: string[] = [];
    const o = { id: 'T-1', class: 'D', type: 'site', ...task };
    const rows: Row[] = HELP.reviewersForTask(o, { config: cfg, queue: {}, changedPaths: files, round: 1, typed, notes, ...c });
    return { rows, names: rows.map((x) => x.type), typed, notes, cfg };
  };
  const quiet = (rows: Row[]) => rows.filter((x) => x.blocks === false).map((x) => x.type);
  const DOCS = { role: 'reviewer-docs', client: 'codex', model: 'm-1', effort: 'high', blocks: false };

  it('replace those of the class, each with its own client, model and effort', () => {
    const { rows, typed } = pick([DOCS, { role: 'reviewer-tests', effort: 'low' }]);
    expect(rows).toMatchObject([{ type: 'reviewer-docs', client: 'codex', model: 'm-1', effort: 'high', blocks: false }, { type: 'reviewer-tests', effort: 'low' }]);
    expect(typed).toMatchObject({ type: 'site', steps: [{ role: 'reviewer-docs' }, { role: 'reviewer-tests' }] });
  });

  it('come with the acceptance reviewer, also when the main one does not block', () => {
    const task = { acceptance: ['the page loads'] };
    expect(pick([DOCS], { task }).names).toEqual(['reviewer-docs', 'reviewer-gap']);
    expect(pick([{ role: 'reviewer', blocks: false }], { task }).names).toEqual(['reviewer', 'reviewer-gap']);
    expect(pick([{ role: 'reviewer' }], { task }).names).toEqual(['reviewer']);
  });

  it.each([
    ['a label', { labels: ['ui'] }, { task: { labels: ['ui'] } }, {}],
    ['a path', { paths: ['web/**'] }, { files: ['web/a.ts', 'src/a.ts', 'src/b.ts'] }, {}],
    ['most paths', { mostlyPaths: ['web/**'] }, { files: ['web/a.ts'] }, { files: ['web/a.ts', 'src/a.ts'] }],
  ])('with a condition run only when it holds: %s', (_name, when, holds, not) => {
    expect(pick([{ role: 'reviewer-design', ...when }], holds).names).toEqual(['reviewer-design']);
    expect(pick([{ role: 'reviewer-design', ...when }], not).names).toEqual([]);
  });

  it.each(['K', 'U', 'D', 'D+'])('never leave a security path without the security reviewer, on class %s', (cls) => {
    // The last two have no step that can be used: a name nobody has, and one the config reader leaves out.
    for (const reviews of [[], [DOCS], [{ role: 'reviewer-security', blocks: false }], [{ role: 'reviewer-nobody' }], [{ client: 'codex' }]]) {
      const { rows, names } = pick(reviews, { files: ['db/migrations/001.sql'], task: { class: cls }, more: { review: { classK: false } }, tested: true, diff: '' });
      expect(names).toContain('reviewer-security');
      expect(quiet(rows)).not.toContain('reviewer-security');
    }
  });

  it.each([['the project lists', 'billing/a.ts'], ['of the core floor', 'CLAUDE.md']])('a protected path %s brings the security reviewer, and it blocks', (_name, file) => {
    const more = { protectedPaths: ['billing/'] };
    for (const reviews of [[], [DOCS], [{ role: 'reviewer-security', blocks: false }], [{ role: 'reviewer-nobody' }]]) {
      const { rows, names } = pick(reviews, { files: [file], more });
      expect(names).toContain('reviewer-security');
      expect(quiet(rows)).not.toContain('reviewer-security');
    }
    expect(pick([DOCS], { files: ['src/a.ts'], more }).names).toEqual(['reviewer-docs']);
    expect(pick(undefined, { files: [file], more }).names).toEqual(['reviewer']);
  });

  it('a signal in the diff makes its reviewer block', () => {
    const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -0,0 +1 @@', `+el.inner${'HTML'} = name;`, ''].join('\n');
    const { rows } = pick([{ role: 'reviewer-security', blocks: false }], { diff });
    expect(rows).toMatchObject([{ type: 'reviewer-security', signal: true }]);
    expect(quiet(rows)).toEqual([]);
  });

  it('a file granted without the owner makes the security reviewer block', async () => {
    const { reviewGrantReviewer } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const { rows } = pick([{ role: 'reviewer-security', blocks: false }]);
    expect(quiet(rows)).toEqual(['reviewer-security']);
    expect(reviewGrantReviewer(rows as any, () => [{ path: 'a.mjs', reason: 'review-grant: a hook' }])).toContain('a.mjs');
    expect(quiet(rows)).toEqual([]);
  });

  it('are left out one by one when wrong, and the class decides when none is left', () => {
    const some = pick([{ role: 'reviewer-nobody' }, { role: 'reviewer-docs' }, { role: 'reviewer-docs', client: 'codex' }]);
    expect(some.names).toEqual(['reviewer-docs']);
    expect(some.notes).toHaveLength(2);
    const none = pick([{ role: 'reviewer-nobody' }, { role: 'triage' }]);
    expect(none.names).toEqual(['reviewer']);
    expect(none.typed).toEqual({});
    expect(none.notes.at(-1)).toMatch(/class D/);
  });

  it('a helper of the project runs only as the owner approved it', () => {
    const more = { helpers: { ...QC.STANDARD.helpers, 'money-reviewer': { source: 'custom', path: '.claude/agents/money-reviewer.md' } } };
    const queue = { helpers: { 'money-reviewer': { approved_sha256: 'a'.repeat(64) } } };
    expect(pick([{ role: 'money-reviewer' }], { more, queue, hashes: { 'money-reviewer': 'a'.repeat(64) } }).rows).toMatchObject([{ type: 'money-reviewer', custom: true }]);
    expect(pick([{ role: 'money-reviewer' }], { more, queue, hashes: { 'money-reviewer': 'b'.repeat(64) } }).names).toEqual(['reviewer']);
  });

  it('nobody by choice is said, and is no review', () => {
    const { rows, typed } = pick([]);
    expect(rows).toEqual([]);
    const o: any = { id: 'T-1', class: 'D', resumed: [] };
    RI.noteSteps(o, 1, typed, rows);
    expect(RI.nobodyLine(o)).toMatch(/^Class D: no review \(.*nobody reviewed T-1\.$/);
    expect(HELP.agentReviewed(o, ['FINDINGS H=0 M=0 L=0'])).toBe(false);
    RI.noteSteps(o, 2, {}, [{ type: 'reviewer' }]);
    expect(RI.nobodyLine(o)).toBeNull();
  });

  it('run where the task says, then the step, then the setting', () => {
    const cfg = { clientRoutes: { review: { client: 'claude', model: 'opus' } } };
    const rows = [{ type: 'reviewer', client: 'codex', effort: 'high' }, { type: 'reviewer-docs', effort: 'low' }, { type: 'reviewer-gap' }];
    const routes = TT.reviewRoutes(rows, { routes: null, cfg, hostId: 'claude' });
    expect(routes).toEqual({ reviewer: { client: 'codex', effort: 'high' }, 'reviewer-docs': { client: 'claude', model: 'opus', effort: 'low' } });
    expect(TT.reviewRoutes(rows, { routes: { reviewer: 'claude' }, cfg, hostId: 'claude' }).reviewer).toBe('claude');
    expect(TT.reviewRoutes(rows, { routes: { review: 'claude' }, cfg, hostId: 'claude' })).toEqual({ review: 'claude' });
    expect(TT.reviewRoutes([{ type: 'reviewer' }], { routes: undefined, cfg, hostId: 'claude' })).toBeUndefined();
  });
});

describe('the steps of a round', () => {
  const cfg = cfgOf({ reviews: [{ role: 'reviewer', client: 'codex' }] });
  const task = { id: 'T-1', class: 'D', type: 'site' };

  it('are the type\'s, and a round that has started keeps its own', () => {
    expect(TT.reviewsOf(task, { cfg, queue: null, round: 1 })).toEqual({ type: 'site', steps: [{ role: 'reviewer', client: 'codex' }] });
    const old = { round: 1, type: 'site', steps: [{ role: 'reviewer-docs' }] };
    const lines: string[] = [];
    expect(TT.reviewsOf({ ...task, review_steps: [old] }, { cfg, queue: null, round: 1, lines }).steps).toEqual(old.steps);
    expect(lines).toHaveLength(1);
    expect(TT.reviewsOf({ ...task, review_steps: [old] }, { cfg, queue: null, round: 2 }).steps).toEqual([{ role: 'reviewer', client: 'codex' }]);
  });

  it('give nothing when all are wrong, so the class decides, and say it', () => {
    const lines: string[] = [];
    expect(TT.reviewsOf(task, { cfg: cfgOf({ reviews: [{ client: 'codex' }] }), queue: null, round: 1, lines })).toBeNull();
    expect(lines.length).toBeGreaterThan(0);
  });
});

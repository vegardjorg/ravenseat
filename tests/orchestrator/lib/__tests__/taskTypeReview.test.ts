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

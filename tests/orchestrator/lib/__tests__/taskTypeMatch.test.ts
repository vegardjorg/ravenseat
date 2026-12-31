// Unit tests for how a task gets a type nobody chose for it (lib/taskTypes.js matchNew, ciFixType; lib/githubIssues.js
// labelMapSetup). The commands run in queueTaskEdit.test.ts, queueIssues.test.ts and queueCiWatch.test.ts.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';

const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TT = require(`${LIB}/taskTypes.js`) as any;
const GI = require(`${LIB}/githubIssues.js`) as any;
const IA = require(`${LIB}/issueAssess.js`) as any;
const CW = require(`${LIB}/ciWatch.js`) as any;

const TYPES = {
  notes: { base: 'K', match: { labels: ['docs'], paths: ['docs/**'] } },
  payments: { base: 'D+', match: { labels: ['Billing'], paths: ['src/pay/**'] } },
  screens: { base: 'D', match: { paths: ['src/**'] } },
  study: { base: 'U', match: { labels: ['question'] } },
};

/** One task through the match: what it is after, and what was said. */
function match(task: object, { taskTypes = TYPES as unknown, override = undefined as unknown, byHand = [false] } = {}) {
  const one = { id: 'T-1', ...task } as any;
  const lines = TT.matchNew([one], { cfg: { taskTypes }, queue: { tasks: [], taskTypes: override }, byHand }) as string[];
  return { type: one.type, class: one.class, lines };
}

describe('the type of a new task', () => {
  it.each([
    ['a label, whatever its case', { labels: ['x', 'billing'] }, 'payments', 'D+', 'label Billing'],
    ['a file', { owned_files: ['src/pay/card.js'] }, 'payments', 'D+', 'file src/pay/card.js'],
    ['a file marked as new', { owned_files: ['docs/a.md (new)'] }, 'notes', 'K', 'file docs/a.md'],
    ['a label before a file of a type that is earlier', { labels: ['billing'], owned_files: ['docs/a.md'] }, 'payments', 'D+', 'label Billing'],
    ['the class it has', { class: 'K', owned_files: ['docs/a.md'] }, 'notes', 'K', 'file docs/a.md'],
  ])('is chosen by %s', (_what, task, type, klass, why) => {
    const r = match(task);
    expect(r).toMatchObject({ type, class: klass });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(`T-1: type ${type}, chosen by ${why}. Another: --type <name>, or none.`);
  });

  it('is the first in the file when several fit, and the others are named', () => {
    const r = match({ owned_files: ['src/pay/card.js'] });
    expect(r.type).toBe('payments');
    expect(r.lines[0]).toMatch(/Also fits: screens\.$/);
  });

  it('raises the class, and says from what', () => {
    const r = match({ class: 'K', labels: ['billing'] });
    expect(r).toMatchObject({ type: 'payments', class: 'D+' });
    expect(r.lines[0]).toContain('class D+ instead of K');
  });

  it.each([
    ['a lower class', { class: 'D', labels: ['docs'] }, 'it builds on K and the task is class D. To set it: ravenseat edit T-1 --type notes.'],
    ['a report where the task changes files', { class: 'K', labels: ['question'] }, 'it builds on U and the task is class K'],
    ['a change of files where the task is a report', { class: 'U', labels: ['billing'] }, 'it builds on D+ and the task is class U'],
    ['a class the batch queue refuses', { class: 'K', batched: true, labels: ['billing'] }, 'the batch queue, which takes no D+'],
  ])('is only a hint when it would give %s', (_what, task, why) => {
    const r = match(task);
    expect(r.type).toBeUndefined();
    expect(r.class).toBe(task.class);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(why);
  });

  it('is never touched when it was chosen by hand', () => {
    expect(match({ class: 'K', labels: ['billing'] }, { byHand: [true] })).toEqual({ type: undefined, class: 'K', lines: [] });
  });

  it('leaves the task as it is, with one line, when the match is invalid or there are no files to go by', () => {
    const invalid = match({ class: 'K', owned_files: ['src/a.js'] }, { taskTypes: { screens: { base: 'D', match: { paths: 'src/**' } } } });
    expect(invalid).toEqual({ type: undefined, class: 'K', lines: ['Task type screens: match.paths must be a list of texts, so it is left out.'] });
    const misspelled = match({ class: 'K', owned_files: ['src/a.js'] }, { taskTypes: { screens: { base: 'D', match: { path: ['src/**'] } } } });
    expect(misspelled).toEqual({ type: undefined, class: 'K', lines: ['Task type screens: the field match.path is unknown, so it is left out.'] });
    expect(match({ class: 'K' })).toEqual({ type: undefined, class: 'K', lines: ['T-1: no type chosen; it names no files to go by.'] });
    expect(match({ class: 'K', owned_files: ['README.md'] })).toEqual({ type: undefined, class: 'K', lines: [] });
  });

  it('skips a type that is turned off or cannot be used, and a class validate refuses stays', () => {
    expect(match({ owned_files: ['src/pay/card.js'] }, { override: { payments: { off: true } } }).type).toBe('screens');
    expect(match({ labels: ['x'] }, { taskTypes: { a: { base: 'Z', match: { labels: ['x'] } } } })).toEqual({ type: undefined, class: undefined, lines: [] });
    expect(match({ class: 'X', labels: ['billing'] })).toEqual({ type: undefined, class: 'X', lines: [] });
  });

  it('does nothing without types', () => {
    for (const taskTypes of [null, {}, [], 'x']) expect(match({ labels: ['billing'] }, { taskTypes })).toEqual({ type: undefined, class: undefined, lines: [] });
  });
});

describe('none', () => {
  it('means no type, and is no name for one', () => {
    const task = { type: ' None ', class: 'K' } as any;
    expect(TT.settleType(task, { cfg: { taskTypes: TYPES } })).toBeNull();
    expect(task).toEqual({ class: 'K' });
    expect(TT.setupLines({ cfg: { taskTypes: { none: { base: 'K' } } } })).toEqual(['Task type none: the name none means a task without a type, so its tasks run as their class.']);
  });
});

describe('an issue label that names a type', () => {
  const setup = (labelMap: object, override?: object) => GI.labelMapSetup({ taskTypes: TYPES, issues: { labelMap } }, { taskTypes: override });

  it('gives the task the type and its class, from the issue and from its check', () => {
    const route = GI.routeFor({ labels: ['bug'] }, setup({ bug: 'payments' }));
    expect(route).toEqual({ as: 'task', class: 'D+', type: 'payments', label: 'bug' });
    const issue = { number: 12, title: 'It fails' };
    expect(GI.taskFor(issue, { repo: 'acme/tool', id: 'GH-12', klass: route.class, type: route.type })).toMatchObject({ class: 'D+', type: 'payments' });
    expect(GI.taskFor(issue, { repo: 'acme/tool', id: 'GH-12' })).not.toHaveProperty('type');
    const checked = { source: 'github', key: '12', url: 'https://github.com/acme/tool/issues/12', title: 'It fails', check: { task: 'Fix it.', summary: '', places: [], status: 'real' } };
    expect(IA.proposalFor(checked, { klass: route.class, type: route.type })).toMatchObject({ class: 'D+', type: 'payments' });
  });

  it('is as an unmapped one when the type is gone or turned off, with one line that says so', () => {
    const gone = setup({ bug: 'deleted' });
    expect(GI.routeFor({ labels: ['bug'] }, gone)).toEqual({ as: 'plan', class: null, label: null });
    expect(gone.problems).toEqual(['issues.labelMap.bug is "deleted", expected task, plan, K, U, D or D+, or a type of your own (notes, payments, screens, study)']);
    const off = setup({ bug: 'payments' }, { payments: { off: true } });
    expect(off).toMatchObject({ on: false, problems: ['issues.labelMap.bug is "payments", a type that is turned off'] });
  });
});

describe('the fix task of a red CI run', () => {
  const fix = (ciFixType: unknown, override?: object) => {
    const cfg = { taskTypes: TYPES, push: { ciFixType } };
    const { type, klass, problem } = TT.ciFixType({ cfg, queue: { taskTypes: override } });
    return { task: CW.fixTask({ sha: 'a'.repeat(40), branch: 'main', runs: [], reportFile: 'r.md', type, klass }), problem, shown: TT.setupLines({ cfg, queue: { taskTypes: override } }) };
  };

  it.each([
    ['payments', 'payments', 'D+'],
    ['notes', 'notes', 'K'],
    ['study', 'study', 'K'],
  ])('with the type %s it has that type and the higher of K and the base', (name, type, klass) => {
    expect(fix(name)).toMatchObject({ task: { type, class: klass }, problem: null, shown: [] });
  });

  it('has no type and class K when none is named, and also when it is gone or turned off, then with one line', () => {
    for (const none of [undefined, null, '', 'none']) {
      const r = fix(none);
      expect(r.task.class).toBe('K');
      expect(r.task).not.toHaveProperty('type');
      expect(r.problem).toBeNull();
    }
    const gone = fix('deleted');
    expect(gone.task).toMatchObject({ class: 'K' });
    expect(gone.task).not.toHaveProperty('type');
    expect(gone.problem).toBe('push.ciFixType is "deleted", which is not in taskTypes, so a CI fix task has no type and is class K.');
    expect(gone.shown).toEqual([gone.problem]);
    expect(fix('payments', { payments: { off: true } }).problem).toContain('which is turned off');
  });
});

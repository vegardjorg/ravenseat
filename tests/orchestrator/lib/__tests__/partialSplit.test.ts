// =============================================================
// partialSplit.test.ts: merge.partialSplit, a green partial merge closes the task and splits the unfinished rest into
// <id>-REST (PARTIAL-SPLIT-1, lib/partialSplit.js). The pure rules: the setting, the rest id, the "Not done" part of the
// report, the owned files, the rest task's fields, the dependents and the focus. The merge itself (done + REST waiting,
// and off = today's state) is tested end to end in __tests__/queueMergeResume.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PS = require('../../../../plugin/scripts/orchestrator/lib/partialSplit.js');
const STANDARD = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD;
const RG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

type Task = Record<string, unknown> & { id: string; status: string };

const REPORT = [
  'RESULT status=PARTIAL branch=queue/A commits=2',
  '## Done',
  '- src/a.js: the parser',
  '## Not done',
  '- src/b.js: the writer is still missing; C needs it',
  '### Detail',
  'the writer needs the parser',
  '## Assumptions',
  'none',
].join('\n');

const A = (extra: Record<string, unknown> = {}): Task => ({
  id: 'A',
  title: 'Parser and writer',
  status: 'review',
  class: 'K',
  domain: 'core',
  project: 'P',
  feature: 'io',
  value: 7,
  content_min: 60,
  priority_bonus: 2,
  priority_reason: 'owner 15.12',
  mission: 'Build the parser and the writer.',
  owned_files: ['src/a.js', 'src/b.js', 'docs/'],
  depends_on: ['Z'],
  delivered_partial: true,
  ...extra,
});

describe('the setting', () => {
  it('is on by default in STANDARD and has a settings row that is no weakened guard', () => {
    expect(STANDARD.merge.partialSplit).toBe(true);
    expect(PS.on({})).toBe(true);
    expect(PS.on({ merge: { partialSplit: false } })).toBe(false);
    const row = RG.rowFor('merge.partialSplit');
    expect(row).toBeTruthy();
    expect(row.weakens).toBeFalsy();
  });
});

describe('restId', () => {
  it('<id>-REST, then -REST2 and on when taken', () => {
    expect(PS.restId('A', ['A'])).toBe('A-REST');
    expect(PS.restId('A', ['A', 'A-REST'])).toBe('A-REST2');
    expect(PS.restId('A', ['A-REST', 'A-REST2'])).toBe('A-REST3');
  });
});

describe('restSection and restText', () => {
  it('takes the Not done section with its subsections, up to the next heading of its level', () => {
    const s = PS.restSection(REPORT);
    expect(s).toContain('src/b.js: the writer is still missing');
    expect(s).toContain('the writer needs the parser');
    expect(s).not.toContain('Assumptions');
    expect(s).not.toContain('the parser\n## Done');
  });

  it('is empty without such a section; the handover is added after it', () => {
    expect(PS.restSection('## Done\nall')).toBe('');
    expect(PS.restText({ report: REPORT, handover: 'Next: write src/b.js' })).toMatch(/Not done[\s\S]*Next: write src\/b\.js/);
    expect(PS.restText({})).toBe('');
  });
});

describe('restOwned', () => {
  it('drops the merged files when the report names the rest; a merged file the rest names and a folder stay', () => {
    const text = PS.restSection(REPORT);
    expect(PS.restOwned(['src/a.js', 'src/b.js', 'docs/'], ['src/a.js', 'src/b.js'], text)).toEqual(['src/b.js', 'docs/']);
    expect(PS.restOwned(['src/a.js', 'src/b.js'], ['src/a.js'], text)).toEqual(['src/b.js']);
  });

  it('the original list when the report names no rest, or when nothing would be left', () => {
    expect(PS.restOwned(['src/a.js', 'src/b.js'], ['src/a.js'], '')).toEqual(['src/a.js', 'src/b.js']);
    expect(PS.restOwned(['src/a.js'], ['src/a.js'], 'more tests')).toEqual(['src/a.js']);
  });
});

describe('buildRest and applySplit', () => {
  const queue = () => ({
    tasks: [
      A(),
      { id: 'C', status: 'waiting', depends_on: ['A'] },
      { id: 'D', status: 'waiting', depends_on: ['A', 'Y'] },
      { id: 'E', status: 'done', depends_on: ['A'] },
    ] as Task[],
    focus: { order: ['project:Q', 'task:A', 'task:D'] },
    archived: {} as Record<string, unknown>,
  });
  const text = PS.restSection(REPORT);

  it('the rest task: waiting, "(rest)", split_from, the same placement and priority, no depends_on', () => {
    const r = PS.buildRest(A(), { id: 'A-REST', mission: 'm', owned_files: ['src/b.js'], now: 'T', sha: '0123456789abcdef' });
    expect(r).toMatchObject({
      id: 'A-REST', title: 'Parser and writer (rest)', status: 'waiting', split_from: 'A', mission: 'm',
      owned_files: ['src/b.js'], depends_on: [], waiting_on: [], class: 'K', domain: 'core', project: 'P', feature: 'io',
      value: 7, content_min: 60, priority_bonus: 2, priority_reason: 'owner 15.12', added_by: PS.ADDED_BY, added_at: 'T',
    });
    expect(r.delivered_partial).toBeUndefined();
    expect(r.remarks[0]).toMatch(/split from A after a partial merge at 0123456789ab/);
  });

  it('adds A-REST, moves only the dependent the rest names, puts it in the focus and clears delivered_partial', () => {
    const q = queue();
    const r = PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: ['src/b.js'], text, now: 'T', sha: 'abc', how: 'as partial-auto' });
    expect(r).toEqual({ rest: 'A-REST', moved: ['C'] });
    const find = (id: string) => q.tasks.find((t) => t.id === id) as Task;
    expect(find('A-REST')).toMatchObject({ status: 'waiting', split_from: 'A' });
    expect(find('C').depends_on).toEqual(['A-REST']);
    // D is not named in the rest: it waits on A, released by A's done.
    expect(find('D').depends_on).toEqual(['A', 'Y']);
    expect(find('E').depends_on).toEqual(['A']);
    expect(q.focus.order).toEqual(['project:Q', 'task:A', 'task:A-REST', 'task:D']);
    expect(find('A').delivered_partial).toBeUndefined();
    expect((find('A').remarks as string[]).join('\n')).toMatch(/the unfinished rest is A-REST.*depends_on moved to it: C/);
  });

  it('a taken rest id (queue or archive) gets the next free one', () => {
    const q = queue();
    q.archived['A-REST'] = {};
    expect(PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: '' })?.rest).toBe('A-REST2');
    expect(PS.applySplit({ tasks: [] }, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: '' })).toBeNull();
  });

  it('a word match only: A does not match A-2 or XA', () => {
    expect(PS.requiredFor('needed by C.', 'C')).toBe(true);
    expect(PS.requiredFor('needed by C-2 and XC', 'C')).toBe(false);
  });
});

describe('restMission and splitLine', () => {
  it('the original mission, then the rest and the report path', () => {
    const m = PS.restMission({ task: A(), mission: 'Build it.', rest: '## Not done\n- b', sha: 'abcdef0123456789', reportPath: '/s/A/track-result.md' });
    expect(m).toMatch(/^Build it\.\n\n## The rest of A/);
    expect(m).toContain('merged at abcdef012345');
    expect(m).toContain('/s/A/track-result.md');
    expect(m).toContain('- b');
    expect(PS.restMission({ task: A(), mission: 'x', rest: '' })).toMatch(/names no "Not done" part/);
  });

  it('the merge output line', () => {
    expect(PS.splitLine('A', 'A-REST')).toBe('SPLIT A: merged part done; rest is A-REST (waiting)');
    expect(PS.splitLine('A', 'A-REST', { done: false })).toMatch(/stays in review until its open items close/);
  });
});

// FIXUSER-6 (memory no-allow-partial-flag): --allow-partial is an override flag and asks the owner (lib/approvalAsk.js),
// so the stop leads with the way that needs no dialog and names the flag last, as the owner's choice only.
describe('partialStopText: the merge stop on a PARTIAL delivery', () => {
  const AS = require('../../../../plugin/scripts/orchestrator/lib/awayStops.js');
  const off = { merge: { autoAgreed: false } };

  it('leads with the resume to DONE, then receive and merge; --allow-partial comes last, as the owner\'s word', () => {
    const t = PS.partialStopText('A', { cli: 'rs', task: A({ status: 'review' }), config: off });
    expect(t).toMatch(/^STOP: A is not merged\. Its last receive was a PARTIAL delivery/);
    const next = t.indexOf('rs resume A --reason context');
    const flag = t.indexOf('--allow-partial');
    expect(next).toBeGreaterThan(0);
    expect(flag).toBeGreaterThan(next);
    expect(t).toContain('no owner dialog');
    expect(t).toContain('to DONE');
    expect(t).toContain('rs receive A and rs merge A');
    expect(t).toMatch(/On the owner's word only \(an override flag: it asks the owner\): rs merge A --allow-partial/);
    expect(t.trimEnd().endsWith('Nothing was done.')).toBe(true);
  });

  it('says why partial-auto does not take the finished part: merge.autoAgreed off, not agreed, or an open owner question', () => {
    expect(PS.partialStopText('A', { cli: 'rs', task: A({ status: 'review' }), config: off })).toContain('merge.autoAgreed is off');
    expect(PS.partialStopText('A', { cli: 'rs', task: A({ status: 'proposed' }), config: {} })).toContain('A is not agreed work (status proposed)');
    const asks = A({ status: 'review', blocks: [{ code: 'track-question', note: 'which name?' }] });
    const t = PS.partialStopText('A', { cli: 'rs', task: asks, config: {} });
    expect(t).toContain('rs resume A --reason context --answer "<text>"');
    expect(t).toContain('waits on the owner\'s answer');
  });

  it('the away item still reads it as the partial stop with its override (lib/awayStops.js parseStop)', () => {
    const t = PS.partialStopText('A-1', { cli: 'ravenseat', task: A({ id: 'A-1', status: 'review' }), config: off });
    expect(AS.parseStop({ text: t, exitCode: 1 })).toMatchObject({ task: 'A-1', kind: 'partial', override: 'ravenseat merge A-1 --allow-partial' });
  });
});

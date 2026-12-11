// =============================================================
// startChecks.test.ts: the checks before a task starts (PS-1..4, lib/startChecks.js).
//
// Locks: (1) PS-1 finds the repo paths a mission names that the task does not own, share or read, and only real paths
// (an extension or an existing tree entry; never URLs, prose, globs or absolute paths), at most 5 named plus "and N
// more"; (2) PS-2 warns on an empty owned_files for K, D and D+ only; (3) PS-3 says "size not set" for a D or D+ without
// content_min and marks the 30-minute fallback as a guess; (4) PS-4 notes a mismatch between ownerQuestions=<n> and the
// items under the report's owner question heading; (5) each check is off with its setting; (6) OWN-1 PS-5: the
// mission's ownership statement against owned_files, warn or refuse; (7) OWN-1 P3: on six real missions (fixtures/
// startChecks, copied from the queue on 06.12 with owned_files as they were then) PS-1 names at most 6 paths in all.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js');

const task = (extra: Record<string, unknown> = {}) => ({ id: 'T1', class: 'K', title: 'A task', mission: '', owned_files: [], ...extra });

describe('PS-1: paths the mission names outside the task files', () => {
  it('finds a path with an extension and a folder that exists, not one the task owns, reads or shares', () => {
    const t = task({
      mission: 'Change lib/a.js and lib/b.js, read `docs/guide.md`, and look in src/widgets/ for the rest. Update plugin/c.ts.',
      owned_files: ['lib/a.js'],
      reads: ['docs/'],
      shared_patch: ['plugin/c.ts'],
    });
    const exists = (p: string) => p === 'src/widgets';
    expect(SC.missionPaths(t, { exists })).toEqual(['lib/b.js', 'src/widgets/']);
  });

  it('ignores URLs, prose with slashes, globs, absolute paths and versions', () => {
    const t = task({
      mission:
        'See https://example.com/a/b.html and www.example.com/x.js. Use and/or, 1/2 of it, e.g. this, v1.2 and ' +
        'lib/**/*.js, /etc/hosts.conf, C:/tmp/x.txt, ~/notes.md, ../outside/x.js. Then src/real.ts.',
    });
    expect(SC.missionPaths(t, { exists: () => false })).toEqual(['src/real.ts']);
  });

  it('a bare file name counts only when it exists in the tree', () => {
    const t = task({ mission: 'Fix README.md and notes.txt in place.' });
    expect(SC.missionPaths(t, { exists: (p: string) => p === 'README.md' })).toEqual(['README.md']);
  });

  it('an owned folder covers a path under it, and an owned file under a named folder covers the folder', () => {
    const t = task({ mission: 'Work in lib/x/y.js and in docs/ only.', owned_files: ['lib/', 'docs/queue.md'] });
    expect(SC.missionPaths(t, { exists: (p: string) => p === 'docs' })).toEqual([]);
  });

  it('IN-10 #33/#49: paths under a "Read also" or "Do NOT touch" heading are skipped, in both languages and forms', () => {
    const t = task({
      mission: [
        'Change lib/a.js and lib/b.js.',
        '',
        '## Read also',
        'src/config/configKey.ts and tsconfig.json',
        '',
        '## Ikke rør',
        '- src/channels/meta/index.ts',
        '- src/config/',
        '',
        '## Steps',
        'Then src/later.ts.',
        '',
        'Do NOT touch: `lib/pluginInstall.js`, `lib/queueUpdate.js`,',
        'and `cli/update.mjs`.',
        '',
        '**Les også:** docs/x.md',
        '',
        'After that docs/y.md.',
      ].join('\n'),
      owned_files: ['lib/a.js'],
    });
    expect(SC.missionPaths(t, { exists: (p: string) => p === 'tsconfig.json' })).toEqual([
      'lib/b.js',
      'src/later.ts',
      'docs/y.md',
    ]);
  });

  it('one line lists at most 3 paths plus "and N more"', () => {
    const paths = ['a/1.js', 'a/2.js', 'a/3.js', 'a/4.js', 'a/5.js', 'a/6.js', 'a/7.js'];
    const t = task({ mission: paths.join(' '), owned_files: ['b/x.js'] });
    const line = SC.missionPathLine(t, SC.missionPaths(t, { exists: () => false }), { ravenseat: 'ravenseat' });
    expect(line).toMatch(/^WARNING: T1: /);
    expect(line).toContain('a/1.js, a/2.js, a/3.js and 4 more');
    expect(line).not.toContain('a/4.js');
    expect(line.split('\n')).toHaveLength(1);
  });

  it('skips the paths it is told to (the protected path that has its own line)', () => {
    const t = task({ mission: 'Change .claude/settings.json and lib/z.js', owned_files: ['lib/a.js'] });
    expect(SC.missionPaths(t, { exists: () => false, skip: ['.claude/settings.json'] })).toEqual(['lib/z.js']);
  });

  it('says the same path once', () => {
    const t = task({ mission: 'lib/z.js, then lib/z.js again (lib/z.js).', owned_files: ['lib/a.js'] });
    expect(SC.missionPaths(t, { exists: () => false })).toEqual(['lib/z.js']);
  });

  it('OWN-1: a short path owned by suffix, a gitignored path, a Source paragraph and an inline "Do NOT touch" are quiet', () => {
    const t = task({
      mission: [
        'Source (data, read it first): plans/a.md, chapters 1 and 2, and',
        'plans/b.md.',
        '',
        'Change lib/timeCost.js, statusline.mjs and lib/y.js in place, and write notes/z.md. Also scripts/.queue/q.json.',
        'Keep to that. Do NOT touch lib/other.js or the board UI (EFF-0b owns them). Then fix src/gap.ts.',
      ].join('\n'),
      owned_files: ['plugin/o/lib/timeCost.js', 'plugin/o/statusline.mjs', 'plugin/o/lib/'],
    });
    const ignored = (p: string) => /^(plans|scripts\/\.queue)(\/|$)/.test(p);
    expect(SC.missionPaths(t, { exists: (p: string) => p === 'statusline.mjs', ignored })).toEqual(['notes/z.md', 'src/gap.ts']);
    // Without `ignored` a gitignored path still counts: the caller decides what is ignored.
    expect(SC.missionPaths(t, { exists: () => false })).toContain('scripts/.queue/q.json');
  });
});

// The tasks as they were in the queue on 06.12 (owned_files before the owner questions widened them); the missions are
// the files in fixtures/startChecks, verbatim.
const O = 'plugin/scripts/orchestrator/';
const OWNED: Record<string, string[]> = {
  'EFF-0a': [`${O}lib/timeCost.js`, `${O}statusline.mjs`, `${O}lib/eventRows.js`, `${O}cli/doctor.mjs`],
  'EFF-0b': [`${O}lib/statisticsSections.js`, `${O}cli/cost.mjs`],
  'EFF-1': [`${O}lib/costMeasures.js`, `${O}lib/statisticsSections.js`, `${O}cli/cost.mjs`],
  'CIW-1': [`${O}cli/ciWatch.mjs`, `${O}__tests__/queueCiWatchGreen.test.ts`, 'CHANGELOG.md'],
  'OWN-1': [
    `${O}lib/startChecks.js`,
    `${O}lib/__tests__/startChecks.test.ts`,
    `${O}lib/queueConfig.js`,
    `${O}lib/settings/plans.js`,
    'plugin/docs/mission-template.md',
    'plugin/skills/add-to-queue/SKILL.md',
    'plugin/docs/queue.md',
  ],
  'OWN-2': [
    `${O}lib/mergeGuard.js`,
    `${O}lib/__tests__/mergeGuard.test.ts`,
    `${O}lib/queueConfig.js`,
    `${O}lib/settings/guards.js`,
    'plugin/docs/queue.md',
  ],
};
const FIXTURES = path.join(__dirname, 'fixtures', 'startChecks');
const fixture = (id: string) =>
  task({ id, title: id, mission: fs.readFileSync(path.join(FIXTURES, `${id}.md`), 'utf8'), owned_files: OWNED[id] });
// The tree: bare names and folders the missions name that exist at the repo root; plans/ and scripts/.queue/ are
// gitignored there.
const TREE = new Set(['CHANGELOG.md', 'README.md', 'plans', 'scripts', 'scripts/.queue']);
const exists = (p: string) => TREE.has(p);
const ignored = (p: string) => /^(plans|scripts\/\.queue)(\/|$)/.test(p);
const proseLines = (lines: string[]) => lines.filter((l) => l.includes("the mission's ownership text"));

describe('OWN-1 PS-5: the ownership statement against owned_files', () => {
  it('EFF-0a and EFF-0b: one ownership-prose line each, naming the unowned paths and phrases', () => {
    const a = proseLines(SC.warningLines(fixture('EFF-0a'), { config: {}, exists, ignored }));
    expect(a).toHaveLength(1);
    expect(a[0]).toMatch(/^WARNING: EFF-0a: /);
    for (const x of ['lib/costMeasures.js', 'hook-time*.mjs', 'cli/run.mjs', 'make-mission.mjs', '"their tests"'])
      expect(a[0]).toContain(x);
    for (const x of ['lib/timeCost.js', 'lib/eventRows.js', 'cli/doctor.mjs', 'one row']) expect(a[0]).not.toContain(x);
    expect(a[0]).toContain('ravenseat edit EFF-0a --files <files>');
    expect(a[0].split('\n')).toHaveLength(1);

    const b = proseLines(SC.warningLines(fixture('EFF-0b'), { config: {}, exists, ignored }));
    expect(b).toHaveLength(1);
    expect(SC.ownershipProse(fixture('EFF-0b'))).toEqual({
      paths: [],
      phrases: ['the board statistics UI files', 'new or existing lib statistics helpers', 'their tests'],
    });
    for (const x of ['lib/statisticsSections.js', 'cli/cost.mjs']) expect(b[0]).not.toContain(x);
  });

  it('quiet when the statement agrees with the fields (by suffix, a folder or a glob in the field), or there is none', () => {
    const t = task({
      mission: 'Do it.\n\nOwned files: lib/a.js, `docs/x.md` (one line), hook-*.mjs and src/ui/b.ts. Tests red first.',
      owned_files: ['plugin/lib/a.js', 'docs/x.md', 'plugin/hook-*.mjs'],
      shared_patch: ['src/ui/'],
    });
    expect(SC.ownershipProse(t)).toEqual({ paths: [], phrases: [] });
    expect(SC.ownershipProseLine(t)).toBeNull();
    expect(SC.ownershipProseLine(task({ mission: 'Change lib/a.js.' }))).toBeNull();
  });

  it('reads a heading section and an inline label, and the line names at most 8 items', () => {
    const heading = task({ mission: '## Ownership\n- lib/a.js\n- the helpers\n\n## Steps\nThen lib/b.js.', owned_files: ['lib/a.js'] });
    expect(SC.ownershipProse(heading)).toEqual({ paths: [], phrases: ['the helpers'] });
    // A mission file checked out with CRLF reads the same.
    const crlf = { ...heading, mission: heading.mission.replace(/\n/g, '\r\n') };
    expect(SC.ownershipProse(crlf)).toEqual({ paths: [], phrases: ['the helpers'] });
    expect(SC.missionPaths(crlf, { withoutOwnership: true })).toEqual(['lib/b.js']);
    const inline = task({ mission: 'Reuse x. Owns: lib/c.js, their tests. CHANGELOG one line.', owned_files: [] });
    expect(SC.ownershipProse(inline)).toEqual({ paths: ['lib/c.js'], phrases: ['their tests'] });
    const many = task({ mission: `Owned files: ${Array.from({ length: 10 }, (_, i) => `a/${i}.js`).join(', ')}.` });
    expect(SC.ownershipProseLine(many)).toContain('a/7.js and 2 more');
  });

  it('refuse mode stops add with the line; warn mode stores the task (a warning only); off and lite say nothing', () => {
    const t = fixture('EFF-0b');
    const refuse = { planChecks: { ownershipProse: 'refuse' } };
    const errors = SC.ownershipProseErrors(t, { config: refuse });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"the board statistics UI files"');
    expect(errors[0]).toContain('planChecks.ownershipProse is refuse');
    // warn (the default): add has no error, so the task is stored, and the same text is a WARNING line.
    expect(SC.ownershipProseErrors(t, { config: {} })).toEqual([]);
    expect(SC.ownershipProseErrors(t, { config: { planChecks: { ownershipProse: 'warn' } } })).toEqual([]);
    expect(proseLines(SC.warningLines(t, { config: {} }))[0]).toContain(errors[0].split(' (planChecks')[0]);
    // At start and fill the task is already stored: refuse mode warns there.
    expect(proseLines(SC.warningLines(t, { config: refuse }))).toHaveLength(1);
    expect(SC.ownershipProseErrors(t, { config: refuse, lite: true })).toEqual([]);
    expect(proseLines(SC.warningLines(t, { config: { planChecks: { ownershipProse: 'off' } } }))).toEqual([]);
    expect(proseLines(SC.warningLines(t, { config: {}, lite: true }))).toEqual([]);
    // An agreeing task is never refused.
    expect(SC.ownershipProseErrors(fixture('CIW-1'), { config: refuse })).toEqual([]);
  });
});

describe('OWN-1 P3: PS-1 on the six real missions', () => {
  it('names at most 6 paths in all, none of them owned by suffix', () => {
    const all: string[] = [];
    for (const id of Object.keys(OWNED)) {
      const t = fixture(id);
      const named = SC.missionPaths(t, { exists, ignored, withoutOwnership: true });
      for (const p of named) {
        const bare = p.replace(/\/$/, '').toLowerCase();
        expect(OWNED[id].some((o) => o.toLowerCase() === bare || o.toLowerCase().endsWith(`/${bare}`)), `${id} ${p}`).toBe(false);
      }
      all.push(...named.map((p: string) => `${id}:${p}`));
    }
    expect(all.length, all.join(', ')).toBeLessThanOrEqual(6);
    // The real gap PS-1 found on 06.12 is still named.
    expect(all).toContain('EFF-0a:lib/costMeasures.js');
  });
});

describe('PS-2: empty owned_files', () => {
  it('warns for K, D and D+, not for U', () => {
    for (const c of ['K', 'D', 'D+']) expect(SC.emptyOwnershipLine(task({ class: c }), {})).toMatch(/^WARNING: T1: /);
    expect(SC.emptyOwnershipLine(task({ class: 'U' }), {})).toBeNull();
    expect(SC.emptyOwnershipLine(task({ owned_files: ['a.js'] }), {})).toBeNull();
  });
});

describe('PS-3: D or D+ without content_min', () => {
  it('warns and marks the estimate as a guess', () => {
    expect(SC.sizeNotSet(task({ class: 'D' }))).toBe(true);
    expect(SC.sizeNotSet(task({ class: 'D+', content_min: null }))).toBe(true);
    expect(SC.sizeNotSet(task({ class: 'D', content_min: 60 }))).toBe(false);
    expect(SC.sizeNotSet(task({ class: 'K' }))).toBe(false);
    expect(SC.sizeNotSetLine(task({ class: 'D' }), {})).toMatch(/^WARNING: T1: .*size not set.*30/);
    expect(SC.estimateText(task({ class: 'D' }), 60)).toBe('60 min (size not set, a guess)');
    expect(SC.estimateText(task({ class: 'D', content_min: 40 }), 60)).toBe('60 min');
  });
});

describe('PS-6: a task over the maximum size', () => {
  it('warns over 180 minutes by default, suggests a split, and never at or under the limit', () => {
    expect(SC.tooBigLine(task({ content_min: 240 }), {})).toMatch(/^WARNING: T1: content_min 240 .*180.*split/);
    expect(SC.tooBigLine(task({ content_min: 180 }), {})).toBeNull();
    expect(SC.tooBigLine(task({ content_min: null }), {})).toBeNull();
  });
  it('follows planChecks.maxTaskMin, 0 is off, and lite mode says nothing', () => {
    const t = task({ content_min: 100, owned_files: ['a.js'] });
    expect(SC.warningLines(t, { config: { planChecks: { maxTaskMin: 90 } } })).toHaveLength(1);
    expect(SC.warningLines(t, { config: { planChecks: { maxTaskMin: 0 } } })).toEqual([]);
    expect(SC.warningLines(task({ content_min: 300 }), { config: {}, lite: true })).toEqual([]);
  });
});

describe('PS-7: D or D+ without success criteria', () => {
  const crit = (extra: Record<string, unknown> = {}) => task({ class: 'D', content_min: 60, owned_files: ['a.js'], ...extra });
  it('warns for a D or D+ with neither acceptance nor done_when, not for K by default', () => {
    expect(SC.noCriteriaLine(crit(), {})).toMatch(/^WARNING: T1: class D with no acceptance and no done_when.*--no-criteria-reason/);
    expect(SC.noCriteriaLine(crit({ class: 'D+', acceptance: [], done_when: '  ' }), {})).toMatch(/class D\+/);
    expect(SC.noCriteriaLine(crit({ class: 'K' }), {})).toBeNull();
  });
  it('is quiet with acceptance, a done command or a stated reason', () => {
    expect(SC.noCriteriaLine(crit({ acceptance: ['The list shows 3 rows'] }), {})).toBeNull();
    expect(SC.noCriteriaLine(crit({ done_when: 'npm test' }), {})).toBeNull();
    expect(SC.noCriteriaLine(crit({ no_criteria_reason: 'a spike, the report is the result' }), {})).toBeNull();
    expect(SC.noCriteriaLine(crit({ no_criteria_reason: ' ' }), {})).toMatch(/WARNING/);
  });
  it('follows planChecks.criteriaClasses: K when listed, [] is off', () => {
    expect(SC.warningLines(crit({ class: 'K' }), { config: { planChecks: { criteriaClasses: ['K', 'D', 'D+'] } } })).toHaveLength(1);
    expect(SC.warningLines(crit(), { config: { planChecks: { criteriaClasses: [] } } })).toEqual([]);
    expect(SC.warningLines(crit(), { config: {} })).toHaveLength(1);
  });
});

describe('PS-4: ownerQuestions against the report', () => {
  const report = (body: string) => `# Report\n\n## Owner questions\n\n${body}\n\n## Tests\n\n- ok`;
  it('notes a count that does not match the items', () => {
    const r = SC.ownerQuestionNote({ result: { ownerQuestions: 1 }, reportText: report('1. First?\n2. Second?') });
    expect(r).toMatch(/^NOTE: .*ownerQuestions=1.*2/);
    const zero = SC.ownerQuestionNote({ result: { ownerQuestions: 0 }, reportText: report('- Should X be Y?') });
    expect(zero).toMatch(/ownerQuestions=0/);
  });
  it('no note when they match, when the section says none, or without a count or a section', () => {
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: 2 }, reportText: report('- A?\n  - detail\n- B?') })).toBeNull();
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: 0 }, reportText: report('None.') })).toBeNull();
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: null }, reportText: report('- A?') })).toBeNull();
    expect(SC.ownerQuestionNote({ result: null, reportText: report('- A?') })).toBeNull();
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: 1 }, reportText: '# Report\n' })).toBeNull();
  });
  it('a section without list marks counts its paragraphs, and the reply is read when the report has none', () => {
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: 1 }, reportText: null, reply: report('Should X be Y?') })).toBeNull();
    expect(SC.ownerQuestionNote({ result: { ownerQuestions: 1 }, reportText: null, reply: report('One?\n\nTwo?') })).toMatch(/NOTE/);
  });
});

describe('the settings', () => {
  it('every check is on by default and off by its own key', () => {
    expect(SC.setup({})).toEqual({ missionPaths: true, emptyOwnership: true, sizeNotSet: true, ownerQuestionCount: true, maxTaskMin: 180, criteriaClasses: ['D', 'D+'], ownershipProse: 'warn' });
    const off = SC.setup({ planChecks: { missionPaths: false, emptyOwnership: false, sizeNotSet: false, ownerQuestionCount: false } });
    const { maxTaskMin, criteriaClasses, ownershipProse, ...flags } = off;
    expect(maxTaskMin).toBe(180);
    expect(criteriaClasses).toEqual(['D', 'D+']);
    expect(ownershipProse).toBe('warn');
    expect(SC.setup({ planChecks: { ownershipProse: 'refuse' } }).ownershipProse).toBe('refuse');
    expect(SC.setup({ planChecks: { ownershipProse: 'stop' } }).ownershipProse).toBe('warn');
    expect(Object.values(flags).every((v) => v === false)).toBe(true);
  });
  it('warningLines gives nothing for a check that is off', () => {
    const t = task({ class: 'D', mission: 'Change lib/z.js' });
    const on = SC.warningLines(t, { config: {}, exists: () => false, ravenseat: 'ravenseat' });
    expect(on).toHaveLength(4);
    const off = SC.warningLines(t, {
      config: { planChecks: { missionPaths: false, emptyOwnership: false, sizeNotSet: false, criteriaClasses: [] } },
      exists: () => false,
      ravenseat: 'ravenseat',
    });
    expect(off).toEqual([]);
  });
});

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
import { pinHardLocks } from './hardLocks';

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

  it('the warning names a file without an extension, and stays quiet on a folder or a word written without a slash', () => {
    const exists = () => true; // as on a disk that ignores case
    const lines = (mission: string) => SC.warningLines(task({ mission, owned_files: ['lib/a.js'] }), { exists }).join('\n');
    for (const name of ['Makefile', 'Dockerfile', 'Jenkinsfile', 'LICENSE']) expect(lines(`Change ${name} too.`), name).toContain(`share or read: ${name}.`);
    for (const word of ['Docs', 'tests', 'src', 'license', 'Profile', 'file']) expect(lines(`Change ${word} too.`), word).not.toContain('the mission names');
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

describe('ASK-LESS-1: a sentence that only describes something is no ban', () => {
  const X = 'plugin/usage/hooks.txt';
  const banned = (mission: string, o?: object) => SC.forbiddenPaths({ mission }, [X], o).length === 1;

  it('acceptance 2: "do not name|mention|show|print" is no ban', () => {
    expect(banned(`${X}:24, do not name the new refusal.`)).toBe(false);
    for (const v of ['name', 'mention', 'show', 'print']) for (const no of ['do not', "don't", 'Do not']) expect(banned(`${X}: ${no} ${v} the refusal.`), `${no} ${v}`).toBe(false);
  });

  it.each([
    'change', 'edit', 'touch', 'modify', 'own', 'add', 'delete', 'remove', 'rename', 'move', 'write', 'replace', 'rewrite', 'reformat', 'overwrite',
    'update', 'alter', 'patch', 'fix', 'create', 'refactor', 'revert', 'copy', 'tidy', 'loosen', 'commit', 'clean', 'extend',
  ])('acceptance 3: "%s" stays a ban, alone, in a list and later in the sentence', (v) => {
    for (const text of [
      `Do not ${v} ${X}.`, `Never ${v} ${X}.`, `Do not name or ${v} ${X}.`, `Do not name, show or ${v} ${X}.`, `Do not ${v} or name ${X}.`,
      `Do not print ${X} and ${v} nothing in it.`, `Do not mention ${X},\nor ${v} it.`,
    ])
      expect(banned(text), text).toBe(true);
  });

  it('a list after the word, "print to", another ban word, and a word that is not on the short list stay a ban', () => {
    for (const text of [
      `Do not name/touch ${X}.`, `Do not show, or in any way use, ${X}.`, `Do not print to ${X}.`, `Do not print anything into ${X}.`,
      `Do not name ${X}, and never go near it.`, `Do not name ${X}; leave ${X} alone.`, `Never name ${X}.`, `${X} must not show the key.`, `Do not run ${X}.`,
      `Do not names ${X}.`,
    ])
      expect(banned(text), text).toBe(true);
  });

  it('the next sentence, an empty line or a list item ends the search for a changing word', () => {
    for (const next of [' Change lib/a.js.', '\n\nChange lib/a.js.', '\n- Change lib/a.js.', '\n2. Change lib/a.js.'])
      expect(banned(`Do not name the refusal in ${X}${next.startsWith(' ') ? '.' : ''}${next}`), JSON.stringify(next)).toBe(false);
  });

  it('another clause after the word keeps the ban, whatever its verb is', () => {
    for (const more of [', and wipe it', ' and zap it', ' or tune it', ' nor break it', '; zap it', ', zap it', ': zap it', ' - zap it', ' (zap nothing)', ' but zap nothing', ',\nzap it', '\nand zap it'])
      expect(banned(`Do not name ${X}${more}.`), JSON.stringify(more)).toBe(true);
  });

  it('any joiner after the word keeps the ban, also one no list has', () => {
    for (const more of [' / zap it', ' | zap it', '|zap it', ' + zap it', ' so zap it', ' while you zap it', ' because we zap it', ' = zap it', ' zap it', '...', ' (or zap it)', '\nso zap it'])
      expect(banned(`Do not name ${X}${more}.`), JSON.stringify(more)).toBe(true);
    for (const text of [`${X}: do not name the refusal / zap it.`, `${X}: do not name the refusal/zap it.`, `${X}: do not name refusal/zap.`, `${X}: do not name the refusal while zapping it.`])
      expect(banned(text), text).toBe(true);
  });

  it('words before it that freeze the file keep the ban, also over a line break and above a list', () => {
    for (const text of [
      `Keep ${X} unchanged, do not name it.`, `Leave ${X} as it is, do not name it.`, `Freeze ${X}: do not name it.`, `Unchanged ${X}, do not name it.`, `${X} stays closed; do not name it.`,
      `Fix lib/a.js but keep ${X} unchanged, do not name it.`, `Fixed file: ${X}, do not name it.`, `Keep\n${X}, do not name it.`, `Hands off:\n${X}, do not name it.`,
      `Hands off:\n\n- lib/a.js\n- ${X}, do not name it.`, `Hands off:\n1. lib/a.js\n2. ${X}, do not name it.`, `Hands off:\n\n${X}, do not name it.`,
    ])
      expect(banned(text), text).toBe(true);
  });

  it('a heading or a bold line above keeps the ban, as a line that ends in ":" does', () => {
    for (const lead of ['## Do not touch', '## Frozen files', '## 2. Frozen files', '**Hands off**', '__Hands off__', 'Frozen files\n------------'])
      for (const text of [`${lead}\n\n- ${X}: do not name it.`, `${lead}\n- lib/a.js\n- ${X}, do not name it.`, `${lead}\n\n${X}, do not name it.`])
        expect(banned(text), text).toBe(true);
    // Bold words inside a sentence are no such line, and a paragraph of its own between them ends the heading's reach.
    expect(banned(`Say it in **bold** words.\n\n${X}, do not name it.`)).toBe(false);
    expect(banned(`## The text\n\nMake it shorter.\n\n${X}, do not name it.`)).toBe(false);
    // A rule line with no text right above it underlines nothing.
    for (const rule of ['---', '===']) {
      expect(banned(`Make it shorter.\n\n${rule}\n\n${X}, do not name it.`), rule).toBe(false);
      expect(banned(`Frozen files\n${rule}\n\n${X}, do not name it.`), rule).toBe(true);
    }
  });

  it('SMALL8-REST-1: a rule line between a freeze heading and the file does not end the reach of the heading', () => {
    for (const rule of ['---', '===', '***', '___', '- - -', '----------'])
      for (const lead of ['## Frozen files', 'Hands off:', '**Hands off**'])
        for (const text of [`${lead}\n\n${rule}\n\n${X}, do not name it.`, `${lead}\n\n${rule}\n\n- lib/a.js\n- ${X}, do not name it.`, `${lead}\n\n${rule}\n- ${X}, do not name it.`])
          expect(banned(text), text).toBe(true);
    // Plain text above the rule gives no ban, and text between a heading and the rule ends its reach as before.
    for (const rule of ['---', '===', '***', '___'])
      for (const text of [`Make it shorter.\n\n${rule}\n\n${X}, do not name it.`, `Make it shorter.\n\n${rule}\n\n- ${X}, do not name it.`, `## The text\n\nMake it shorter.\n\n${rule}\n\n${X}, do not name it.`])
        expect(banned(text), text).toBe(false);
  });

  it('SMALL8-REST-1: a sentence without a colon that freezes the list under it keeps the ban', () => {
    for (const lead of [
      'Do not touch these files', 'Do not touch these files.', 'Never edit the following.', 'Do not change', 'Leave these alone.', 'These files stay unchanged.', 'Frozen files', 'Hands off', 'The files below are read-only.',
      'Do not edit these files. They are shared.', 'The two files below are used elsewhere,\nso do not change them.',
    ])
      for (const text of [`${lead}\n- ${X}: do not name it.`, `${lead}\n\n- lib/a.js\n- ${X}, do not name it.`, `${lead}\n\n---\n\n1. ${X}, do not name it.`]) expect(banned(text), text).toBe(true);
  });

  it('SMALL8-REST-1: a sentence that only describes the list or something else gives no ban on the files under it', () => {
    for (const lead of [
      'Do not name these files in the log.', 'Do not show the refusal in these files.', 'These files print the refusal.', 'The refusal must not show the key.', 'The report says what the unchanged text of the refusal means here.', 'It ends here.', 'Fix the text of these files.', 'The text is unchanged.', 'Read-only mode works.',
      '- lib/a.js: leave these files alone.', '- lib/a.js: shorten it.\n  Do not touch these files',
    ])
      for (const text of [`${lead}\n- ${X}: do not name it.`, `${lead}\n\n- ${X}, do not name it.`]) expect(banned(text), text).toBe(false);
    // Such a sentence reaches a list, not a paragraph of its own.
    expect(banned(`Do not touch these files.\n\n${X}, do not name it.`)).toBe(false);
  });

  it('SMALL-2412-10: a sentence on what a command does not do to files gives no ban; an order, or a word for the list, does', () => {
    const texts = (lead: string) => [`${lead}\n- ${X}: do not name it.`, `${lead}\n\n- lib/a.js\n- ${X}, do not name it.`];
    for (const lead of [
      'The command does not write files.', "The command doesn't change the files.", 'The command cannot change files.', 'The command never writes files.', 'The command runs without changing files.',
      'The commands\ndo not write files.', 'The check reads the folder and does not edit them.', 'These commands do not write files.', 'The command does not write files below the root.',
      'The command leaves files unchanged.', 'The report lists unchanged files.', 'Kommandoen skriver ikke filer.',
    ])
      for (const text of texts(lead)) expect(banned(text), text).toBe(false);
    for (const lead of [
      'Do not write files.', 'Please do not touch the files.', 'You must not change the files', 'The files must not be changed.', 'Take care not to change the files.', 'The command does not write these files.', 'The command must not change the following',
      'Keep the files unchanged.', 'The two files stay unchanged.', 'These files do not change.', 'Do not touch anything here', 'Ikke rør disse filene', 'Ikke rør filene.', 'Ikke endre', 'Du må ikke endre følgende filer.', 'Vennligst ikke slett dem.',
    ])
      for (const text of texts(lead)) expect(banned(text), text).toBe(true);
  });

  it('general-RV39: what a command, a script or a skipped file does gives no ban; the reason before an order, and a plain "not to touch", does', () => {
    const texts = (lead: string) => [`${lead}\n- ${X}: do not name it.`, `${lead}\n\n- lib/a.js\n- ${X}, do not name it.`];
    for (const lead of ['The following commands do not write files.', 'Unchanged files are skipped.', 'All untouched files are left out.', 'The script reads these files and does not edit them.', 'The files are read first, so the report does not change them.', 'The commands are safe, so do not write files.'])
      for (const text of texts(lead)) expect(banned(text), text).toBe(false);
    for (const lead of [
      'The files are shared, so do not touch them.', 'They are shared, so do not touch them.', 'The files are shared; please do not touch them.', 'Files not to touch', 'The files cannot be changed.', "These files can't be changed", 'The files are not to be edited.',
      'The API team owns these files and does not share them.', 'The following modules cannot change in this track.', 'The refactor uses these files and does not edit them.',
      'The test team owns these files and does not share them.', 'The following tests cannot change in this track.',
      'The following files do not change.', 'Unchanged files are listed below.', 'Unchanged files stay unchanged.', 'These files are shared and do not touch them.',
    ])
      for (const text of texts(lead)) expect(banned(text), text).toBe(true);
  });

  it('SMALL11-REST-1: a rule about the listed tests or scripts, or about who owns the files, is a ban; what a program does with files is none', () => {
    const texts = (lead: string) => [`${lead}\n- ${X}: do not name it.`, `${lead}\n\n- lib/a.js\n- ${X}, do not name it.`];
    for (const lead of ['The test harness owns these files and does not share them.', 'The following tests cannot change without approval.', 'The following scripts cannot change before the release.'])
      for (const text of texts(lead)) expect(banned(text), text).toBe(true);
    for (const lead of ['The following commands do not write files.', 'These commands do not write files.', 'These scripts never change the output.', 'The script reads these files and does not edit them.', 'The tool scans these files and does not change them.', 'This test uses these files but does not edit them.'])
      for (const text of texts(lead)) expect(banned(text), text).toBe(false);
  });

  it('SMALL-2412-10: only an empty line with text after it ends the reach of a freeze heading, not a rule line', () => {
    for (const rule of ['***', '___', '- - -', '---'])
      for (const lead of ['## Frozen files', 'Hands off:', '**Hands off**']) {
        expect(banned(`${lead}\n${rule}\nThey are shared.\n- ${X}, do not name it.`), `${lead} ${rule}`).toBe(true);
        for (const text of [`${lead}\n\n${rule}\nThey are shared.\n- ${X}, do not name it.`, `${lead}\n${rule}\n\nThey are shared.\n- ${X}, do not name it.`])
          expect(banned(text), text).toBe(false);
      }
  });

  it('a plain sentence is still no ban: a path or one order to change something before it, and a place after it', () => {
    for (const text of [
      `Do not name the new refusal in \`${X}\`.`, `Do not show ${X}:24 in the log.`, `- Do not print secrets in ${X}`, `Fix ${X} and do not name the refusal.`, `Fix the refusal text in\n${X}:24, do not name the new refusal.`,
      `One paragraph:\n\nIt ends here.\n\n- Do not name the refusal in ${X}.`,
    ])
      expect(banned(text), text).toBe(false);
    // The title and the done command are no start of the mission's first sentence.
    expect(SC.forbiddenPaths({ title: 'Keep it short', done_when: 'npx vitest run a', mission: `${X}:24, do not name the new refusal.` }, [X])).toEqual([]);
  });

  it('a sentence that only describes the file lifts no ban from another sentence; a plain sentence still does', () => {
    for (const text of [`Never edit ${X}. Do not name the refusal in ${X}.`, `Do not show ${X}. Do not touch ${X}.`]) expect(banned(text), text).toBe(true);
    expect(banned(`Never edit ${X} on Fridays. Change ${X}. Do not name the refusal in ${X}.`)).toBe(false);
  });

  it('strict reads every "do not" as before, and the files question still recommends to leave such a file out', () => {
    expect(banned(`Do not print ${X}.`, { strict: true })).toBe(true);
    const q = SC.filesQuestion({ id: 'T1', mission: 'Do not print config/secrets.json.' }, ['config/secrets.json']);
    expect(q.question.recommendation).toBe(q.question.choices[1]);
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
  it('a leftover planChecks.maxTaskMin is ignored (SETTINGS-CUT-B2), and lite mode says nothing', () => {
    // AC-1: a K task over 60 minutes is asked for criteria too (PS-7 widened), so this one has a reason.
    const t = task({ content_min: 200, owned_files: ['a.js'], no_criteria_reason: 'only the size is under test' });
    expect(SC.warningLines(t, { config: { planChecks: { maxTaskMin: 0 } } })).toHaveLength(1);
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
  it('a leftover planChecks.criteriaClasses is ignored (SETTINGS-CUT-B2)', () => {
    expect(SC.warningLines(crit(), { config: { planChecks: { criteriaClasses: [] } } })).toHaveLength(1);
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
  // SETTINGS-CUT-B2: only addChecks and ownershipProse are settings; the six retired keys are fixed and ignored.
  it('the checks are fixed; addChecks and ownershipProse stay settings', () => {
    const all = { missionPaths: true, emptyOwnership: true, sizeNotSet: true, ownerQuestionCount: true, addChecks: true, maxTaskMin: 180, criteriaClasses: ['D', 'D+'], ownershipProse: 'warn' };
    expect(SC.setup({})).toEqual(all);
    const left = { missionPaths: false, emptyOwnership: false, sizeNotSet: false, ownerQuestionCount: false, maxTaskMin: 0, criteriaClasses: [] };
    expect(SC.setup({ planChecks: left })).toEqual(all);
    expect(SC.setup({ planChecks: { addChecks: false } }).addChecks).toBe(false);
    expect(SC.setup({ planChecks: { ownershipProse: 'refuse' } }).ownershipProse).toBe('refuse');
    expect(SC.setup({ planChecks: { ownershipProse: 'stop' } }).ownershipProse).toBe('warn');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const K = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
    expect(K.retiredSettings({ planChecks: left }).map((r: { key: string }) => r.key)).toEqual(Object.keys(left).map((k) => `planChecks.${k}`));
  });
  it('warningLines ignores leftover switches', () => {
    const t = task({ class: 'D', mission: 'Change lib/z.js' });
    const on = SC.warningLines(t, { config: {}, exists: () => false, ravenseat: 'ravenseat' });
    expect(on).toHaveLength(4);
    const left = SC.warningLines(t, {
      config: { planChecks: { missionPaths: false, emptyOwnership: false, sizeNotSet: false, criteriaClasses: [] } },
      exists: () => false,
      ravenseat: 'ravenseat',
    });
    expect(left).toEqual(on);
  });
});

// PLAN-1 (with AUDIT-1 and OWNED-PREFLIGHT-1): the zero-token checks at add. Red first: each block below failed before
// lib/startChecks.js had the PLAN-1 section (the functions were missing).
describe('PLAN-1: owned paths exist on the base branch or are marked new', () => {
  const base = [
    'plugin/scripts/orchestrator/lib/questions.js',
    'plugin/scripts/orchestrator/lib/logic/base.js',
    'eslint.config.js',
    'src/index.js',
    'lib/index.js',
    'README.md',
  ];

  it('refuses a missing path with a likely meant one, and says which (did you mean)', () => {
    const t = task({ owned_files: ['plugin/scripts/orchestrator/lib/logic/questions.js', 'eslint.config.mjs'] });
    const f = SC.ownedPathFindings(t, base);
    expect(f.missing.map((m: { path: string }) => m.path)).toEqual(['plugin/scripts/orchestrator/lib/logic/questions.js', 'eslint.config.mjs']);
    const errors = SC.ownedPathErrors(t, f);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('did you mean plugin/scripts/orchestrator/lib/questions.js?');
    expect(errors[1]).toContain('did you mean eslint.config.js?');
    expect(errors[1]).toContain('new_files');
  });

  it('a case-only difference is the existing file', () => {
    const f = SC.ownedPathFindings(task({ owned_files: ['readme.md'] }), base);
    expect(f.missing).toEqual([{ path: 'readme.md', near: 'README.md', strong: true }]);
  });

  it('a missing path with no likely meant one is a warning, never a refusal (it may be new)', () => {
    const t = task({ owned_files: ['plugin/scripts/orchestrator/lib/brandNew.js', 'src/a.js'] });
    const f = SC.ownedPathFindings(t, base);
    expect(SC.ownedPathErrors(t, f)).toEqual([]);
    const lines = SC.ownedPathLines(t, f, { ravenseat: 'ravenseat' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^WARNING: T1: owned path\(s\) not on the base branch and not in new_files: /);
    expect(lines[0]).toContain('plugin/scripts/orchestrator/lib/brandNew.js');
    expect(lines[0]).toContain('src/a.js');
  });

  it('a generic name (index.js) in a new folder is not taken for the one elsewhere', () => {
    const f = SC.ownedPathFindings(task({ owned_files: ['packages/new/index.js'] }), base);
    expect(f.missing).toHaveLength(1);
    expect(f.missing[0].strong).toBe(false);
  });

  it('a path in new_files or marked "(new)" in the mission is not checked; folders and globs are skipped', () => {
    const t = task({
      owned_files: ['lib/fresh.js', 'lib/other.js', 'docs/', 'lib/*.ts', 'src/index.js'],
      new_files: ['lib/fresh.js'],
      mission: 'Add lib/other.js (new) next to it.',
    });
    const f = SC.ownedPathFindings(t, base);
    expect(f).toEqual({ missing: [], newExists: [], newNotOwned: [] });
  });

  it('a new_files entry that already exists is a warning; one that is not owned is refused', () => {
    const t = task({ owned_files: ['src/index.js'], new_files: ['src/index.js', 'src/b.js'] });
    const f = SC.ownedPathFindings(t, base);
    expect(f.newExists).toEqual(['src/index.js']);
    expect(f.newNotOwned).toEqual(['src/b.js']);
    expect(SC.ownedPathErrors(t, f).join('\n')).toContain('new_files "src/b.js" is not in owned_files');
    expect(SC.ownedPathLines(t, f).join('\n')).toContain('new_files names src/index.js, which already exists on the base branch');
  });

  it('a folder written without its slash and a changelog fragment are no missing file', () => {
    const f = SC.ownedPathFindings(task({ owned_files: ['plugin/scripts', 'changelog.d/T1.md'] }), base);
    expect(f.missing).toEqual([]);
  });

  it('no base file list (git failed): no finding, no refusal on a guess', () => {
    expect(SC.ownedPathFindings(task({ owned_files: ['x/y.js'] }), null)).toEqual({ missing: [], newExists: [], newNotOwned: [] });
  });

  it('new_files must be a list of file paths', () => {
    expect(SC.newFilesErrors(task({ new_files: 'a.js' }))).toEqual(['new_files must be a list of repo-relative file paths']);
    expect(SC.newFilesErrors(task({ new_files: ['docs/', 'lib/*.js', 3] }))).toHaveLength(3);
    expect(SC.newFilesErrors(task({ new_files: ['lib/a.js'] }))).toEqual([]);
    expect(SC.newFilesErrors(task())).toEqual([]);
  });

  it('nearestPath: the same specific name elsewhere is strong, a near name in the same folder is a hint', () => {
    const files = ['lib/logic/questions.js', 'lib/taskChecks.js', 'src/index.js'];
    expect(SC.nearestPath('lib/questions.js', files)).toEqual({ path: 'lib/logic/questions.js', strong: true });
    expect(SC.nearestPath('lib/gone/questions.js', files)).toEqual({ path: 'lib/logic/questions.js', strong: true });
    expect(SC.nearestPath('lib/index.js', files)).toEqual({ path: 'src/index.js', strong: false });
    expect(SC.nearestPath('lib/taskCheck.js', files)).toEqual({ path: 'lib/taskChecks.js', strong: false });
    expect(SC.nearestPath('zzz/qqq.py', files)).toBeNull();
  });
});

describe('PLAN-1 / OWNED-PREFLIGHT-1: the test file of an owned source file', () => {
  it('names the test file on the base branch that the task does not own', () => {
    const base = ['lib/ranking.js', 'tests/lib/__tests__/ranking.test.ts', 'lib/other.js'];
    const line = SC.testFileLine(task({ owned_files: ['lib/ranking.js', 'lib/other.js'] }), base, { ravenseat: 'rs' });
    expect(line).toMatch(/^NOTE: T1: /);
    expect(line).toContain('lib/ranking.js -> tests/lib/__tests__/ranking.test.ts');
    expect(line).toContain('rs edit T1 --add-files tests/lib/__tests__/ranking.test.ts');
  });
  it('says nothing when the test is owned or there is none', () => {
    const base = ['lib/ranking.js', 'tests/ranking.test.ts'];
    expect(SC.testFileLine(task({ owned_files: ['lib/ranking.js', 'tests/ranking.test.ts'] }), base)).toBeNull();
    expect(SC.testFileLine(task({ owned_files: ['lib/other.js'] }), base)).toBeNull();
    expect(SC.testFileLine(task({ owned_files: ['lib/ranking.js'] }), null)).toBeNull();
  });
});

// PARALLEL-FREE-1: two tracks may change an ordinary (soft-locked) file at once, so sharing one is no reason to wait.
describe('the shared files warning and the lock type', () => {
  it('only files that may be shared: no advice to set depends_on, whatever the other task\'s status', () => {
    const t = task({ owned_files: ['lib/a.js', 'docs/guide.md'] });
    for (const status of ['running', 'review', 'waiting'])
      expect(SC.sharedOwnerLine(t, [{ id: 'R1', status, value: 9, owned_files: ['lib/', 'docs/guide.md'] }, t]), status).toBeNull();
  });

  it('a file that may not be shared: the advice comes, and names only that file and that task', () => {
    const t = task({ owned_files: ['lib/a.js', 'README.md'] });
    const line = SC.sharedOwnerLine(t, [{ id: 'R1', status: 'running', owned_files: ['lib/a.js', 'README.md'] }, { id: 'R2', status: 'running', owned_files: ['lib/a.js'] }, t], { ravenseat: 'rs' });
    expect(line).toContain('R1 (running: README.md) and no depends_on path');
    expect(line).toContain(`rs edit T1 --json '{"depends_on":["R1"]}'`);
  });
});

describe('PLAN-1: owned files shared with another task and no depends_on path', () => {
  pinHardLocks(); // the warning is for files that may not be shared
  const others = [
    { id: 'R1', status: 'running', owned_files: ['lib/a.js'] },
    { id: 'V1', status: 'review', owned_files: ['lib/'] },
    { id: 'W1', status: 'waiting', value: 8, owned_files: ['lib/c.js'] },
    { id: 'W2', status: 'waiting', value: 2, owned_files: ['lib/c.js'] },
    { id: 'D1', status: 'done', owned_files: ['lib/a.js'] },
  ];
  const rank = (t: { value?: number }) => t.value ?? 5;

  it('names the running, review and higher-ranked waiting tasks, with the --depends-on fix', () => {
    const t = task({ owned_files: ['lib/a.js', 'lib/c.js'] });
    const line = SC.sharedOwnerLine(t, [...others, t], { rank, ravenseat: 'rs' });
    expect(line).toContain('R1 (running: lib/a.js)');
    expect(line).toContain('V1 (review: lib/a.js, lib/c.js)');
    expect(line).toContain('W1 (waiting: lib/c.js)');
    expect(line).not.toContain('W2');
    expect(line).not.toContain('D1');
    expect(line).toContain(`rs edit T1 --json '{"depends_on":["R1","V1","W1"]}'`);
  });

  it('a depends_on path either way (also through another task) is no conflict', () => {
    const mid = { id: 'M1', status: 'waiting', depends_on: ['R1'], owned_files: [] };
    const t = task({ owned_files: ['lib/a.js'], depends_on: ['M1'] });
    const v = { ...others[1], depends_on: ['T1'] };
    expect(SC.sharedOwnerLine(t, [others[0], v, mid, t], { rank })).toBeNull();
  });
});

describe('PLAN-1: a mission naming a temporary path', () => {
  it('warns on %TEMP%, AppData\\Local\\Temp, a scratchpad folder and /tmp/', () => {
    for (const m of [
      'Spec in %TEMP%\\spec.md',
      'Read C:\\Users\\x\\AppData\\Local\\Temp\\claude\\notes.md first',
      'See C:/Users/x/AppData/Local/Temp/claude/s/1/scratchpad/plan.md',
      'the draft is in /tmp/plan.md',
    ]) {
      const line = SC.tempPathLine(task({ mission: m }));
      expect(line, m).toMatch(/^WARNING: T1: the mission names a temporary path/);
    }
  });
  it('says nothing for a repo path or the plain word scratchpad', () => {
    expect(SC.tempPathLine(task({ mission: 'Write it to plans/specs/x.md; note it in your scratchpad.' }))).toBeNull();
  });
});

describe('PLAN-1: an efficiency task carries its measurement', () => {
  it('flags an efficiency task without a before number, a script or a threshold', () => {
    const line = SC.efficiencyLine(task({ title: 'Make the gate faster', mission: 'Speed it up.' }));
    expect(line).toMatch(/^WARNING: T1: an efficiency task without its measurement/);
    expect(line).toContain('a before number');
    expect(line).toContain('the script');
    expect(line).toContain('a threshold');
  });
  it('is quiet when the mission has all three, or when it is no efficiency task', () => {
    const m = 'Before: 42 s for node scripts/test-phases.mjs. Build nothing if it is below 10 s. Report the after number.';
    expect(SC.efficiencyLine(task({ title: 'Faster gate', mission: m }))).toBeNull();
    expect(SC.efficiencyLine(task({ title: 'Fix the login bug', mission: 'It fails.' }))).toBeNull();
    expect(SC.efficiencyLine(task({ title: 'Gate tweak', labels: ['efficiency'], mission: 'x' }))).not.toBeNull();
  });
});

describe('PLAN-1: addCheckLines (add and the queue-wide task-checks)', () => {
  it('collects errors and lines, and is quiet in lite mode or with planChecks.addChecks false', () => {
    const t = task({ class: 'D', title: 'Faster gate', owned_files: ['lib/gone/questions.js'], mission: 'See %TEMP%\\x.md' });
    const o = { baseFiles: ['lib/logic/questions.js'], tasks: [t], ravenseat: 'rs' };
    const r = SC.addCheckLines(t, o);
    expect(r.errors).toHaveLength(1);
    expect(r.lines.some((l: string) => l.includes('temporary path'))).toBe(true);
    expect(r.lines.some((l: string) => l.includes('efficiency task'))).toBe(true);
    expect(SC.addCheckLines(t, { ...o, lite: true })).toEqual({ errors: [], lines: [] });
    expect(SC.addCheckLines(t, { ...o, config: { planChecks: { addChecks: false } } })).toEqual({ errors: [], lines: [] });
  });
});

describe('TASKQ-ADD-1: strict add for orchestrator-written tasks', () => {
  const base = ['lib/a.js', 'lib/__tests__/a.test.ts', 'lib/b.js'];
  // A clean orchestrator-written task: every strict check passes.
  const clean = (extra: Record<string, unknown> = {}) =>
    task({
      added_by: 'orchestrator-1512',
      owned_files: ['lib/a.js'],
      mission: 'Change lib/a.js.',
      acceptance: ['The answer is refused when empty (test)'],
      ...extra,
    });
  const strictOf = (t: object, o: Record<string, unknown> = {}) =>
    SC.addCheckLines(t, { baseFiles: base, ravenseat: 'rs', ...o }).errors.filter((e: string) => e.startsWith('strict add'));

  it('a clean orchestrator-written task passes', () => {
    expect(strictOf(clean())).toEqual([]);
    expect(SC.strictAdd(clean())).toBe(true);
    expect(SC.strictAdd(clean({ added_by: 'owner' }))).toBe(false);
    expect(SC.strictAdd(clean(), { lite: true })).toBe(false);
  });
  it('(a) no acceptance is refused with the field to add; a no_criteria_reason passes', () => {
    const e = strictOf(clean({ acceptance: [] }));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^strict add \(added_by orchestrator-1512\): no acceptance\. Fix: add "acceptance": \[/);
    expect(e[0].split('\n')).toHaveLength(1);
    expect(strictOf(clean({ acceptance: undefined, no_criteria_reason: 'a spike' }))).toEqual([]);
  });
  it('(b) a criterion naming no check method is refused, naming which one and the forms', () => {
    const e = strictOf(clean({ acceptance: ['Works on Windows', 'The line is shown (test)', 'npm run lint is green'] }));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/: A1, A3 name no check method\. Fix: end each with \(test\), .*\(cmd: <command>\) or \(review: /);
    expect(strictOf(clean({ acceptance: ['Lint is green (cmd: npm run lint)', 'Docs say it (review: docs/x.md)'] }))).toEqual([]);
  });
  it('(c) a test file the mission names and the task does not own is refused; owned or read is fine', () => {
    const t = clean({ mission: 'Change lib/a.js and add a case to lib/__tests__/a.test.ts.' });
    const e = strictOf(t);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/the mission names test file\(s\) the task does not own: lib\/__tests__\/a\.test\.ts\. Fix: add them to "owned_files"/);
    expect(strictOf({ ...t, owned_files: ['lib/a.js', 'lib/__tests__/a.test.ts'] })).toEqual([]);
    expect(strictOf({ ...t, reads: ['lib/__tests__/a.test.ts'] })).toEqual([]);
  });
  it('(d) a new file not in new_files is refused, from owned_files or a "(new)" mark; listed in new_files passes', () => {
    const owned = clean({ owned_files: ['lib/a.js', 'lib/fresh.js'] });
    const e = strictOf(owned);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/new file\(s\) not in new_files: lib\/fresh\.js\. Fix: add "new_files": \["lib\/fresh\.js"\]/);
    expect(strictOf({ ...owned, new_files: ['lib/fresh.js'] })).toEqual([]);
    const marked = clean({ mission: 'Change lib/a.js and write lib/other.js (new).' });
    expect(strictOf(marked)[0]).toMatch(/new file\(s\) not in new_files: lib\/other\.js/);
  });
  it('(e) TASKQ-HINTS-1: a guard task without a never / must not / fails closed criterion is added with a warning, never refused', () => {
    const g = clean({ title: 'Push guard for chat lines', acceptance: ['A push line is refused (test)'] });
    const r = SC.addCheckLines(g, { baseFiles: base, ravenseat: 'rs' });
    expect(r.errors).toEqual([]);
    const w = r.lines.filter((l: string) => l.startsWith('WARNING: T1: a guard task ('));
    expect(w).toEqual([
      'WARNING: T1: a guard task ("guard" in the title) has no acceptance criterion that says what must never happen. ' +
        'Add one with never, must not or fails closed (for example "a command it cannot read fails closed"), or an "invariant" field. Added anyway.',
    ]);
    expect(SC.guardWordLine({ ...g, acceptance: ['An unknown line is never allowed (test)'] })).toBeNull();
    expect(SC.guardWordLine({ ...g, acceptance: ['The guard fails closed on a parse error (test)'] })).toBeNull();
    expect(SC.guardWordLine({ ...g, invariant: 'no push without the owner' })).toBeNull();
    // Only for the strict (orchestrator-written) add; missionText.js mustNeverWarning covers the rest.
    expect(SC.guardWordLine({ ...g, added_by: 'owner' })).toBeNull();
    expect(SC.guardWordLine(g, { proposal: true })).toBeNull();
    expect(SC.guardReason(task({ class: 'D+' }))).toBe('class D+');
    expect(SC.guardReason(task({ labels: ['security'] }))).toBe('label security');
    expect(SC.guardReason(task())).toBeNull();
  });
  it('failure path: the same task written by the owner, or without added_by, only warns', () => {
    const bad = clean({ acceptance: ['Works on Windows'], owned_files: ['lib/a.js', 'lib/fresh.js'], title: 'Guard x' });
    // (b) and (d); (e) is a warning since TASKQ-HINTS-1.
    expect(strictOf(bad).length).toBeGreaterThanOrEqual(2);
    for (const by of ['owner', undefined, 'TASKQ-ADD-1']) {
      const r = SC.addCheckLines({ ...bad, added_by: by }, { baseFiles: base, ravenseat: 'rs' });
      expect(r.errors).toEqual([]);
      expect(r.lines.some((l: string) => l.includes('fail AC2') || l.includes('fails AC2'))).toBe(true);
    }
  });
  it('TASKQ-HINTS-1: a mechanical add (base gate, ci watch, review-item) or a track proposal gets no strict refusal and no new lines', () => {
    // Six content points and one side of a mirror pair: the split WARNING and the MIRROR HINT fire for a non-mechanical add.
    const mission = Array.from({ length: 6 }, (_, i) => `${i + 1}. Point ${i + 1}.`).join('\n');
    const bad = clean({
      acceptance: [],
      mission,
      owned_files: ['lib/a.js', 'lib/fresh.js', 'plugin/scripts/orchestrator/cli/tasks.mjs'],
      title: 'Guard x',
      class: 'K',
    });
    expect(strictOf(bad).length).toBeGreaterThanOrEqual(2);
    const control = SC.addCheckLines({ ...bad, added_by: 'owner' }, { baseFiles: base, ravenseat: 'rs' }).lines;
    expect(control.filter((l: string) => /^MIRROR HINT|a K task with/.test(l))).toHaveLength(2);
    // Every MECHANICAL_BY name, read from the regex itself, so a new machine writer is covered too.
    const OH = require('../../../../plugin/scripts/orchestrator/lib/ownershipHints.js');
    const names = String(OH.MECHANICAL_BY.source).replace(/^\^\(\?:/, '').replace(/\)\$$/, '').split('|');
    expect(names).toContain('base gate');
    expect(names.length).toBeGreaterThanOrEqual(7);
    for (const by of names) {
      const t = { ...bad, added_by: by };
      expect(OH.mechanicalAdd(t)).toBe(true);
      expect(SC.strictAdd(t)).toBe(false);
      const r = SC.addCheckLines(t, { baseFiles: base, ravenseat: 'rs' });
      expect(r.errors).toEqual([]);
      expect(r.lines.filter((l: string) => /^MIRROR HINT|a guard task \(|a K task with/.test(l))).toEqual([]);
    }
    expect(SC.strictAddErrors(bad, { baseFiles: base, proposal: true })).toEqual([]);
  });
  it('autonomi-RV15: every spelling of an orchestrator name is strict; no name, the owner and a track are not', () => {
    for (const by of ['orchestrator', 'orchestrator-1512', 'orchestrator_1512', 'orchestrator1512', 'The Orchestrator']) expect(SC.strictAdd({ added_by: by }), by).toBe(true);
    for (const by of [undefined, '', 'owner', 'track A-1']) expect(SC.strictAdd({ added_by: by }), String(by)).toBe(false);
  });
  it('autonomi-RV15: the guard warning reads guarded, guardrail and Norwegian words', () => {
    const warn = (over: object) => SC.guardWordLine(clean({ class: 'K', title: 'x', labels: [], acceptance: ['A bad line is refused (test)'], ...over }));
    for (const title of ['Add a guardrail', 'A guarded path', 'Bedre sikkerhet i add']) expect(warn({ title }), title).toMatch(/a guard task \(/);
    expect(warn({ labels: ['sikkerhet'] })).toMatch(/label sikkerhet/);
    expect(warn({ title: 'Guardian angel' })).toBeNull();
    for (const c of ['En nøkkel vises aldri (test)', 'En ukjent linje må ikke slippe gjennom (test)'])
      expect(warn({ title: 'Add a guardrail', acceptance: [c] }), c).toBeNull();
  });
  it('must not: a strict refusal never fires for a lite-mode add', () => {
    const bad = clean({ acceptance: [], owned_files: ['lib/a.js', 'lib/fresh.js'], title: 'Guard x' });
    expect(SC.addCheckLines(bad, { baseFiles: base, lite: true })).toEqual({ errors: [], lines: [] });
    expect(SC.strictAddErrors(bad, { baseFiles: base, lite: true })).toEqual([]);
  });
});

describe('TASKQ-HINTS-1: the split warning and the edit checks', () => {
  const points = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. Point ${i + 1}.`).join('\n');
  it('warns once for a K task over 5 numbered content points or with 7 owned files, never refuses', () => {
    const mission = `# X\n\n## Content\n${points(6)}\n   1. a sub point\n\n## Tests\n1. one\n2. two`;
    expect(SC.contentPoints(mission)).toBe(6);
    expect(SC.contentPoints(points(4))).toBe(4);
    const t = task({ id: 'S1', mission, owned_files: Array.from({ length: 9 }, (_, i) => `lib/f${i}.js`) });
    expect(SC.splitLine(t)).toBe(
      'WARNING: S1: a K task with 6 numbered content points (over 5) and 9 owned files (7 or more): large tasks take more fix ' +
        'rounds. Consider splitting it into two tasks with a depends_on. Added anyway.',
    );
    const r = SC.addCheckLines(t, { ravenseat: 'rs' });
    expect(r.errors).toEqual([]);
    expect(r.lines.filter((l: string) => l.includes('a K task with'))).toHaveLength(1);
  });
  it('autonomi-RV14: without a Content heading, numbered lines under Tests, Failure paths or Acceptance are no content points', () => {
    const mission = `Do this:\n${points(3)}\n\n## Tests\n${points(4)}\n### Unit\n1. deep\n\n## Failure paths\n${points(2)}\n\n## Part two\n1. more`;
    expect(SC.contentPoints(mission)).toBe(4);
    expect(SC.contentPoints(`## Testimony page\n${points(3)}`)).toBe(3);
  });
  it('stays quiet at the limits, for another class and for a mechanical add', () => {
    expect(SC.splitLine(task({ mission: points(5), owned_files: Array.from({ length: 6 }, (_, i) => `f${i}.js`) }))).toBeNull();
    expect(SC.splitLine(task({ owned_files: Array.from({ length: 7 }, (_, i) => `f${i}.js`) }))).toContain('7 owned files (7 or more)');
    expect(SC.splitLine(task({ class: 'D', mission: points(9) }))).toBeNull();
    expect(SC.splitLine(task({ mission: points(9), added_by: 'base gate' }))).toBeNull();
  });
  it('failurePathsWanted: add skips the "Failure paths" check in lite mode', () => {
    expect(SC.failurePathsWanted(task())).toBe(true);
    expect(SC.failurePathsWanted(task({ added_by: 'orchestrator' }))).toBe(true);
    expect(SC.failurePathsWanted(task(), { lite: true })).toBe(false);
  });
  it('failurePathsWanted: add skips the "Failure paths" check for a mechanical add', () => {
    for (const by of ['base gate', 'ci watch', 'ravenseat review-item', 'gate agent', 'checks agent', 'inspection agent', 'kickstart agent'])
      expect(SC.failurePathsWanted(task({ added_by: by }))).toBe(false);
    expect(SC.failurePathsWanted(task({ added_by: 'owner' }))).toBe(true);
  });
  it('editCheckLines says the strict refusals as warnings, so an edit is never refused', () => {
    const t = task({ id: 'E1', added_by: 'orchestrator', acceptance: [], title: 'Guard x', owned_files: ['lib/a.js'] });
    expect(SC.addCheckLines(t, { ravenseat: 'rs' }).errors.length).toBeGreaterThan(0);
    const lines = SC.editCheckLines(t, { ravenseat: 'rs' });
    expect(lines.some((l: string) => /^WARNING: E1: strict add .*no acceptance.*\(an edit is not refused on it\)$/.test(l))).toBe(true);
    expect(lines.some((l: string) => l.startsWith('WARNING: E1: a guard task ('))).toBe(true);
    expect(lines.every((l: string) => /^(WARNING|NOTE|MIRROR HINT)/.test(l))).toBe(true);
  });
});

describe('TASKQ-ADD-1: the caller-file hint', () => {
  const tree: Record<string, string> = {
    'lib/x.js': "'use strict';\nfunction buildPlan() {}\nfunction tiny() {}\nmodule.exports = { buildPlan, tiny };\n",
    'lib/y.mjs': 'export function renderRow(r) { return r; }\nexport const LIMIT = 3;\n',
    'cli/run.mjs': "const { buildPlan } = require('../lib/x.js');\nbuildPlan();\n",
    'cli/owned.mjs': "import { buildPlan } from '../lib/x';\nbuildPlan();\n",
    'cli/read.mjs': "const X = require('../lib/x.js');\nX.buildPlan();\n",
    'cli/other.mjs': 'function buildPlan() {}\n',
    'tests/x.test.ts': "const X = require('../lib/x.js');\nX.buildPlan();\n",
  };
  const readText = (p: string) => tree[p] ?? null;
  const filesWith = (w: string) => Object.keys(tree).filter((p) => new RegExp(`\\b${w}\\b`).test(tree[p]));
  const t = task({
    id: 'H1',
    owned_files: ['lib/x.js', 'lib/y.mjs', 'cli/owned.mjs'],
    reads: ['cli/read.mjs'],
    mission: 'Make buildPlan skip parked tasks. Leave tiny alone.',
  });

  it('lists an importer that is not owned, read or shared, and leaves out the owned and the read one', () => {
    const line = SC.callerHintLine(t, { readText, filesWith, ravenseat: 'rs' });
    expect(line).toBe(
      'NOTE: H1: files that import buildPlan (named in the mission) and the task does not own, read or share: ' +
        'cli/run.mjs, tests/x.test.ts. If the track must change a caller: rs edit H1 --add-files cli/run.mjs,tests/x.test.ts',
    );
  });
  it('is quiet when the mission names no export, or only a short one, and never refuses through addCheckLines', () => {
    expect(SC.callerHintLine({ ...t, mission: 'Make the plan faster; tiny too.' }, { readText, filesWith })).toBeNull();
    expect(SC.callerHintLine({ ...t, shared_patch: ['cli/run.mjs', 'tests/'] }, { readText, filesWith })).toBeNull();
    expect(SC.callerHintLine(t, {})).toBeNull();
  });
  it('reads the export forms: export function/const, export { a as b }, exports.x, module.exports = { ... }', () => {
    expect(SC.exportedNames(tree['lib/y.mjs']).sort()).toEqual(['LIMIT', 'renderRow']);
    expect(SC.exportedNames("export { a as alpha, beta };\nexports.gamma = 1;\nmodule.exports = { delta, eps: 2 };").sort()).toEqual(
      ['alpha', 'beta', 'delta', 'eps', 'gamma'],
    );
    expect(SC.importsStem("from '../lib/x'", 'x')).toBe(true);
    expect(SC.importsStem("require('../lib/xy.js')", 'x')).toBe(false);
  });
});

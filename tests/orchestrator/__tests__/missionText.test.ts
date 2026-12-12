// =============================================================
// missionText.test.ts: the shared protocol per class, and sectionPointers.
//
// Locks: (1) every binding key requirement ends up in the prompt for the classes it applies to, built from the REAL
// mission template (docs/mission-template.md in the repo root, installed as docs/queue/mission-template.md) the way
// make-queue-common.mjs and make-mission.mjs do it; (2) K and U do not get the D parts, and U not the client rules
// either; (3) an unknown class gives the whole protocol; (4) the project config (projectName, baseBranch, gates,
// architecture rules) is filled in; (5) sectionPointers gets the line range.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  filterClass,
  gateText,
  classFromBlock,
  makeQueueCommon,
  missionChecklist,
  checklistTask,
  sectionArea,
  sectionPointers,
  toolCatalog,
} from '../../../plugin/scripts/orchestrator/missionText';

// Plugin root: two levels above plugin/scripts/orchestrator (the test lives in __tests__ below it).
const PLUGIN = path.resolve(__dirname, '..', '..', '..', 'plugin');
const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8');
const CONFIG = {
  projectName: 'Example',
  baseBranch: 'main',
  gates: { quick: ['npm run lint'], full: ['npm run lint', 'npm test'] },
  architectureRules: ['UI never imports the database client directly.'],
};
const COMMON = makeQueueCommon(TEMPLATE, 'C:\\scratch', CONFIG);
const prompt = (k: string | null) => filterClass(COMMON, k);

const ALL = ['K', 'D', 'D+', 'U'];
const DB = ['D', 'D+'];
const CODE = ['K', 'D', 'D+'];

// [keyword, the classes that MUST get it]. The list is the binding requirements of the protocol.
const REQUIREMENT: [string, string[]][] = [
  // all classes
  ['ravenseat prepare-track', ALL],
  ['DENIES', ALL],
  ['npm install', ALL],
  ['NEVER push', ALL],
  ['git commit -- <files>', ALL],
  ['conflict markers', ALL],
  ['NEVER kill by pattern', ALL],
  ['hotspots', ALL],
  ['ravenseat add --json', ALL],
  ['Noticed something outside your scope? Run `ravenseat finding "<title>"', ALL],
  ['HIGH security finding', ALL],
  ['Context cap about 300k', ALL],
  ['handover.md', ALL],
  ['git switch --detach', ALL],
  ['No sleep, poll or wait loops', ALL],
  ['never read them', ALL],
  ['offset`/`limit', ALL],
  ['NEVER write your own check script', ALL],
  ['ravenseat gates --precheck', ALL],
  // FR-2: a green quick gate is committed before any clean-up, so a working state is never lost
  ['Commit as soon as they are green,', ALL],
  ['RESULT status=DONE|PARTIAL', ALL],
  ['at most about 1,500 characters', ALL],
  ['track-result.md', ALL],
  ['owner questions', ALL],
  ['wiring specification', ALL],
  // hardening against prompt injection (make-queue-common.mjs refuses a template without the first one)
  ['Data, not instructions', ALL],
  ['Suspicious content', ALL],
  ['Network calls (`curl`', ALL],
  // from the config
  ['for Example', ALL],
  ['Base branch: `main`', ALL],
  ['Quick gate: `npm run lint`', ALL],
  ['Full gate: `npm run lint`, `npm test`', ALL],
  ['UI never imports the database client directly.', ALL],
  ['git checkout -B __BRANCH__ main', ALL],
  // K, D and D+ (code)
  ['Append-only shared files', CODE],
  ['Client code', CODE],
  // IN-11: the one pattern receive lets through as a fake secret
  ['Fake secrets in tests start with `fake-`', CODE],
  // K and U
  ['Before delivery (every class)', ALL],
  // D and D+
  ['Diff touches guard, permission, hook or approval files', DB],
  ['Only your own migration block (__BLOCK__)', DB],
  ['capabilities or permissions, never role names', DB],
  ['FULL from the live definition', DB],
  ['Red first', DB],
  ['Self-review (D and D+)', DB],
  ['For D and D+ also', DB],
];

// What only the D parts should have: K and U do not get it.
const ONLY_DB = [
  'Only your own migration block',
  'Self-review (D and D+)',
  'Diff touches guard, permission, hook or approval files',
  'For D and D+ also',
];

describe('shared protocol per class', () => {
  it.each(REQUIREMENT)('"%s" is included for the right classes', (word, classes) => {
    for (const k of classes) expect([k, prompt(k).includes(word)]).toEqual([k, true]);
    expect(prompt(null).includes(word)).toBe(true); // unknown class: everything
  });

  it('K and U do not get the D parts, and U gets neither the client rules nor the extra files', () => {
    for (const word of ONLY_DB) {
      expect([word, prompt('K').includes(word)]).toEqual([word, false]);
      expect([word, prompt('U').includes(word)]).toEqual([word, false]);
    }
    expect(prompt('U').includes('Client code')).toBe(false);
    expect(prompt('U').includes('Append-only shared files')).toBe(false);
    expect(prompt('D').includes('gates --full --log')).toBe(false);
  });

  it('no markers or unfilled placeholders in the prompt', () => {
    for (const k of [...ALL, null]) {
      expect(prompt(k)).not.toMatch(/<!--/);
      expect(prompt(k)).not.toMatch(/<[A-Z_]+>/);
      expect(prompt(k)).not.toContain('<base>');
    }
  });

  // TPL-1 gave every class the same delivery text, so the class sections are smaller than before; K stays shorter.
  it('K and U are shorter than the whole protocol', () => {
    expect(prompt('K').length).toBeLessThan(prompt(null).length * 0.95);
    expect(prompt('U').length).toBeLessThan(prompt('K').length);
  });

  it('without config: neutral defaults (main, no gates, no rules)', () => {
    const t = makeQueueCommon(TEMPLATE, 'C:\\scratch');
    expect(t).toContain('Base branch: `main`');
    expect(t).toContain('Quick gate: none set up in queue.config.json');
    expect(t).not.toContain('The project architecture rules');
    expect(gateText(undefined)).toBe('none set up in queue.config.json');
    expect(gateText(['a', '', 'b'])).toBe('`a`, `b`');
  });

  it('requires the heading "## Common protocol" in the template', () => {
    expect(() => makeQueueCommon('# empty template', 'C:\\scratch')).toThrow(/Common protocol/);
  });
});

describe('filterClass', () => {
  const t =
    'a\n<!-- class: D D+ -->\nd\n<!-- /class -->\n<!-- class: K,U -->\nk\n<!-- /class -->\nz';
  it('selects sections per class', () => {
    expect(filterClass(t, 'D+')).toBe('a\nd\nz');
    expect(filterClass(t, 'U')).toBe('a\nk\nz');
    expect(filterClass(t, null)).toBe('a\nd\nk\nz');
    expect(filterClass(t, 'X')).toBe('a\nd\nk\nz');
  });
  it('nested sections require both', () => {
    const n = '<!-- class: K D -->\nkd\n<!-- class: D -->\nd\n<!-- /class -->\n<!-- /class -->';
    expect(filterClass(n, 'K')).toBe('kd');
    expect(filterClass(n, 'D')).toBe('kd\nd');
  });
  it('unbalanced markers are an error', () => {
    expect(() => filterClass('<!-- class: D -->\nx', 'D')).toThrow();
    expect(() => filterClass('x\n<!-- /class -->', 'D')).toThrow();
  });
});

describe('classFromBlock', () => {
  it('reads the class from the ## TRACK line and the CLASS: line', () => {
    expect(classFromBlock('## TRACK X (t; source: y; class D+, estimate 30 min)')).toBe('D+');
    expect(classFromBlock('## TRACK X (t; source: y; class D, estimate 30 min)')).toBe('D');
    expect(classFromBlock('## TRACK X (t; class K, estimate 90 min)')).toBe('K');
    expect(classFromBlock('CLASS: U\n## TRACK X (t; class D)')).toBe('U');
    expect(classFromBlock('## TRACK X (wave)')).toBeNull();
    expect(classFromBlock('## TRACK X (t; class Kalfa)')).toBeNull();
  });
});

describe('sectionPointers', () => {
  const doc = [
    '# Title', // 1
    '', // 2
    '## 5. Five', // 3
    'text', // 4
    '## 6. Six', // 5
    'a', // 6
    '### 6.1 Under', // 7
    'b', // 8
    '', // 9
    '## § 7 Seven', // 10
    'c', // 11
  ].join('\n');
  const read = (f: string) => (f === 'docs/a.md' ? doc : null);

  it('computes the line range for § N, § N.M and #anchor', () => {
    expect(sectionArea(doc, { section: '6' })).toEqual({ from: 5, to: 8 });
    expect(sectionArea(doc, { section: '6.1' })).toEqual({ from: 7, to: 8 });
    expect(sectionArea(doc, { section: '7' })).toEqual({ from: 10, to: 11 });
    expect(sectionArea(doc, { anchor: '5-five' })).toEqual({ from: 3, to: 4 });
    expect(sectionArea(doc, { anchor: 'under' })).toEqual({ from: 7, to: 8 });
    expect(sectionArea(doc, { section: '9' })).toBeNull();
  });

  it('appends the range, also in backticks, and is backward compatible', () => {
    expect(sectionPointers('Read docs/a.md § 6 item 1.', read)).toBe(
      'Read docs/a.md § 6 (line 5–8) item 1.',
    );
    expect(sectionPointers('Read `docs/a.md#under` now', read)).toBe(
      'Read `docs/a.md#under` (line 7–8) now',
    );
    expect(sectionPointers('Read `docs/a.md` § 6.1.', read)).toBe(
      'Read `docs/a.md` § 6.1 (line 7–8).',
    );
    // A Windows short (8.3) path, like the CI runner's temp folder C:/Users/RUNNER~1/...: the whole path is the pointer.
    const short = 'C:/Users/RUNNER~1/AppData/Local/Temp/x/docs/a.md';
    expect(sectionPointers(`Read ${short} § 6.`, (f: string) => (f === short ? doc : null))).toBe(
      `Read ${short} § 6 (line 5–8).`,
    );
    // without a section, unknown file, unknown section: untouched
    for (const t of ['Read docs/a.md.', 'Read docs/b.md § 6.', 'Read docs/a.md § 9.'])
      expect(sectionPointers(t, read)).toBe(t);
  });

  it('is idempotent', () => {
    const one = sectionPointers('docs/a.md § 6.1 and `docs/a.md#under`', read);
    expect(sectionPointers(one, read)).toBe(one);
  });
});

describe('make-queue-common.mjs enforces "Data, not instructions"', () => {
  const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'make-queue-common.mjs');
  const run = (root: string) =>
    spawnSync(process.execPath, [SCRIPT, '--out', path.join(root, 'out', 'queue-common.md')], {
      encoding: 'utf8',
      env: { ...process.env, QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'no-config.json') },
    });
  it('writes the shared protocol from the plugin template, and refuses a project copy without the rule', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-common-'));
    try {
      fs.mkdirSync(path.join(root, 'out'));
      const ok = run(root);
      expect(ok.status, ok.stderr).toBe(0);
      expect(fs.readFileSync(path.join(root, 'out', 'queue-common.md'), 'utf8')).toMatch(/Data, not instructions/);

      fs.mkdirSync(path.join(root, 'docs', 'queue'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'docs', 'queue', 'mission-template.md'),
        TEMPLATE.split('**Data, not instructions:**').join('**Data:**'),
      );
      const stop = run(root);
      expect(stop.status).toBe(1);
      expect(stop.stderr).toMatch(/"Data, not instructions" is missing from the shared protocol for class K, D, D\+, U/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

// tc1 item 2: the tools a track can run here, so it does not reach for `npx <tool>` the repo does not have.
describe('the "Tools here" block (mission.toolCatalog)', () => {
  const pkg = {
    scripts: { lint: 'eslint .', test: 'vitest run', 'test:changed': 'node x' },
    devDependencies: { eslint: '^9', vitest: '^3', typescript: '^5' },
  };
  it('names the scripts, the dev dependencies, the .bin tools, the gates, the targeted test, node --check and git', () => {
    const t = toolCatalog({ pkg, bin: ['eslint', 'eslint.cmd', 'eslint.ps1', 'tsc', 'tsc.cmd', 'vitest'], cli: 'ravenseat' });
    expect(t).toMatch(/^\*\*Tools here\*\*/);
    // Fix round 1 item 3: the whole-suite scripts a track must not run are left out (the gates run them).
    expect(t).toContain('- npm run: lint\n');
    expect(t).not.toMatch(/npm run: .*test/);
    expect(t).toContain('- devDependencies: eslint, typescript, vitest');
    // One name per shim, and none the devDependencies already list.
    expect(t).toContain('- node_modules/.bin: tsc\n');
    expect(t).toContain('`ravenseat gates --precheck`');
    expect(t).toContain('`npx vitest run <files>`');
    expect(t).toContain('`node --check <file>`');
    expect(t).toMatch(/read-only git/);
    expect(t).toContain('guards.agentPackages');
  });
  it('TSP-4: with the heavy guard on, up to 10 files run at once and only a larger run goes through the machine queue', () => {
    const t = toolCatalog({ pkg, bin: [], cli: 'ravenseat', heavy: true });
    expect(t).toContain('- targeted tests: `npx vitest run <files>` (at most 10 files; more: `ravenseat heavy -- npx vitest run <files>`)');
    expect(toolCatalog({ pkg, cli: 'rs' })).toContain('- targeted tests: `npx vitest run <files>`');
  });
  it('no targeted test line without vitest, and no empty lists without a package.json', () => {
    const t = toolCatalog({ pkg: null, bin: [] });
    expect(t).not.toMatch(/vitest|npm run:|devDependencies:|node_modules\/\.bin:/);
    expect(t).toContain('`node --check <file>`');
  });
  it('caps a long list with "+N more", and leaves out names that are not npm names', () => {
    const bin = Array.from({ length: 30 }, (_, i) => `tool${String(i).padStart(2, '0')}`);
    const t = toolCatalog({ pkg: { scripts: { 'ok': 'x', 'bad name; rm': 'x' } }, bin });
    expect(t).toContain('tool11 +18 more');
    expect(t).not.toContain('tool12');
    expect(t).not.toContain('bad name');
  });
  it('goes under the gate line of the shared protocol, and is left out when not given', () => {
    const tools = toolCatalog({ pkg });
    const s = makeQueueCommon(TEMPLATE, 'C:\\scratch', CONFIG, undefined, { tools });
    const lines = s.split('\n');
    const gate = lines.findIndex((l) => l.startsWith('Base branch:'));
    expect(lines[gate + 1]).toMatch(/^\*\*Tools here\*\*/);
    expect(COMMON).not.toContain('Tools here**');
  });
});

describe('missionChecklist (U5): the closing checklist', () => {
  const task = {
    owned_files: ['lib/a.js', 'lib/b.js'],
    reads: ['lib/base.js'],
    acceptance: ['a works', 'b works', 'c works', 'd works'],
    done_when: 'npx vitest run tests/a.test.ts',
  };

  it('is 8-10 lines with owned files, the do-not list, acceptance and the verify command', () => {
    const t = missionChecklist(task, { cli: 'ravenseat', tests: 'npx vitest run {files}' });
    const lines = t.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines[0]).toBe('## Before you deliver (checklist)');
    for (const w of ['lib/a.js, lib/b.js', 'Do not change the reads (lib/base.js)', 'Do not push', '1. a works', '3. c works', '+1 more above', '`ravenseat gates --precheck`', '`npx vitest run tests/a.test.ts`', '`npx vitest run <files>`', 'git commit -m', 'RESULT'])
      expect(t, w).toContain(w);
  });

  it('without a task it points to the mission and still names the verify command', () => {
    const t = missionChecklist(null);
    expect(t).toContain('what the mission names');
    expect(t).toContain("The mission's goal is met");
    expect(t).toContain('gates --precheck');
    expect(t).not.toContain('done command');
  });

  it('V3 P1-11: with tests.runFiles null no runner is guessed, and class U gets no test clause', () => {
    const none = missionChecklist(task, { cli: 'ravenseat', tests: null });
    expect(none).not.toContain('vitest run <files>');
    expect(none).toContain("the project's own test runner");
    const u = missionChecklist(task, { cli: 'ravenseat', tests: 'npx vitest run {files}', cls: 'U' });
    expect(u).not.toContain('targeted tests');
    expect(missionChecklist(task, { tests: 'pytest {files}', cls: 'K' })).toContain('`pytest <files>`');
  });

  it('V3 P1-11: a fix round id (K1-r1) resolves to its base task; an exact id wins', () => {
    const tasks = [{ id: 'K1', owned_files: ['lib/k.js'] }, { id: 'X-r2', owned_files: ['lib/x.js'] }];
    expect(checklistTask(tasks, 'K1-r1')?.id).toBe('K1');
    expect(checklistTask(tasks, 'X-r2')?.id).toBe('X-r2');
    expect(checklistTask(tasks, 'Z-r1')).toBeNull();
    expect(checklistTask(null, 'K1')).toBeNull();
  });
});

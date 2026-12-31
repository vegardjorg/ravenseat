// =============================================================
// missionReadFirst.test.ts: the "read these in your first turn, all in the same turn" list at the top of a mission.
//
// Locks: (1) readFirstItems takes repo-relative paths named in the mission text, keeps a :line, :a-b or § section
// suffix, puts a "Read also" section first, deduplicates, keeps the order and caps the list; (2) it never lets through
// a URL, a glob, an absolute path, a ".." escape or a path that does not exist (the mission text is untrusted data);
// (3) repoFileExists only answers true for a file inside one of the roots; (4) make-mission.mjs writes the block at the
// top of the prompt, before the shared protocol and the track block, and writes no block when the list is empty.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';

import { readFirstItems, readFirstBlock, repoFileExists, READ_FIRST_MAX } from '../../../plugin/scripts/orchestrator/missionText';

/* eslint-disable @typescript-eslint/no-require-imports */
const EXT = require('../../../plugin/scripts/orchestrator/lib/logic/external.js');
const BRIEFS = require('../../../plugin/scripts/orchestrator/lib/briefs.js');
/* eslint-enable @typescript-eslint/no-require-imports */

/** An exists function over a fixed set of repo-relative files. */
const only = (...files: string[]) => {
  const set = new Set(files);
  return (rel: string) => set.has(rel);
};

/** The entries of the read-first list. */
const entriesOf = (text: string, exists: (rel: string) => boolean, max?: number) => readFirstItems(text, exists, max).map((x: { entry: string }) => x.entry);

describe('readFirstItems', () => {
  it('takes existing paths in order and keeps a line, range or section suffix', () => {
    const text = [
      'Change `src/a.ts:40` and the helper in src/lib/b.js:10-20, see docs/guide.md § 3.2.',
      'Also CHANGELOG.md, and the range in src/c.ts:5\u20139.',
    ].join('\n');
    const exists = only('src/a.ts', 'src/lib/b.js', 'docs/guide.md', 'CHANGELOG.md', 'src/c.ts');
    expect(entriesOf(text, exists)).toEqual([
      'src/a.ts:40',
      'src/lib/b.js:10-20',
      'docs/guide.md § 3.2',
      'CHANGELOG.md',
      'src/c.ts:5-9',
    ]);
  });

  it('skips paths that do not exist, and never invents one', () => {
    expect(entriesOf('Edit src/real.ts and src/missing.ts.', only('src/real.ts'))).toEqual(['src/real.ts']);
    expect(entriesOf('Nothing here names a file.', only('src/real.ts'))).toEqual([]);
  });

  it('deduplicates and keeps the first mention', () => {
    const text = 'Read src/a.ts, then src/b.ts, then src/a.ts again and `src/b.ts`.';
    expect(entriesOf(text, only('src/a.ts', 'src/b.ts'))).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('caps the list', () => {
    const files = Array.from({ length: READ_FIRST_MAX + 5 }, (_, i) => `src/f${i}.ts`);
    const list = entriesOf(files.join(' '), only(...files));
    expect(list).toHaveLength(READ_FIRST_MAX);
    expect(list[0]).toBe('src/f0.ts');
    expect(READ_FIRST_MAX).toBeGreaterThanOrEqual(8);
    expect(READ_FIRST_MAX).toBeLessThanOrEqual(15);
  });

  it('puts the paths of a "Read also" section first', () => {
    const text = [
      'Build the thing in src/main.ts.',
      '',
      'Read also:',
      '- docs/spec.md',
      '- src/helper.ts:12',
      '',
      '1. Then change src/other.ts.',
    ].join('\n');
    const exists = only('src/main.ts', 'docs/spec.md', 'src/helper.ts', 'src/other.ts');
    expect(entriesOf(text, exists)).toEqual(['docs/spec.md', 'src/helper.ts:12', 'src/main.ts', 'src/other.ts']);
  });

  it('takes the mission text before the queue lines (heading, ownership, reads, done command), which only fill what is left', () => {
    const owned = Array.from({ length: READ_FIRST_MAX }, (_, i) => `src/own${i}.ts`);
    const text = [
      '## TRACK T1 (one; source: docs/source.md; class K, estimate 30 min)',
      '',
      `**Ownership in the queue:** files ${owned.join(', ')}; DB none; shared patch none. Do not touch anything else.`,
      '**Reads (not owned):** src/read.ts. You build on these.',
      '',
      '**Done command (binding):** `npm test -- src/done.test.ts` must exit 0 in your worktree.',
      '',
      'Read also:',
      '- docs/spec.md',
      '',
      'Change src/mission.ts:12 as the spec says.',
    ].join('\n');
    const exists = only(...owned, 'docs/source.md', 'src/read.ts', 'src/done.test.ts', 'docs/spec.md', 'src/mission.ts');
    const list = entriesOf(text, exists);
    expect(list).toHaveLength(READ_FIRST_MAX);
    expect(list.slice(0, 2)).toEqual(['docs/spec.md', 'src/mission.ts:12']);
    // With room left, the queue lines follow the mission paths, in the order they stand.
    expect(entriesOf(text, exists, 40)).toEqual([
      'docs/spec.md',
      'src/mission.ts:12',
      'docs/source.md',
      ...owned,
      'src/read.ts',
      'src/done.test.ts',
    ]);
  });

  describe('READ-FIRST-1: the briefs and the catalog text around the task name no files to read', () => {
    const brief = (id: string, body: string[]) => ({ file: `${id}.md`, id, title: id, applies: null, paths: [], always: true, body, cutLines: 0 });
    const TYPES = 'node_modules/vitest/dist/index.d.ts';
    /** The real track block, with the real brief section and a catalog section in the form the queue writes it. */
    const block = (task: object, text: string, briefs = [brief('P', ['- Plain words; never edit README.md.', '- See src/util.ts.'])]) => {
      const t = { id: 'T1', title: 'one', class: 'K', owned_files: ['src/own.ts'], ...task };
      const catalog = [
        '**From the project catalog** (`docs/queue/catalog/`, chosen for this task\'s files; about 100 of at most 1500 tokens; nothing cut):',
        '- **Dependencies these files import** (read the installed types or README, not your memory):',
        `  - vitest 3.2.4 (locked; types in \`${TYPES}\`)`,
      ];
      return EXT.trackBlock(t, { tasks: [t] }, { text, catalog, briefs: BRIEFS.section(briefs, t).lines, riskFirst: { zones: [] } });
    };
    const exists = only('README.md', TYPES, 'src/own.ts', 'src/util.ts', 'src/read.ts', 'docs/rules.md', 'src/mission.ts');

    it('a file named only there stays out, and the text after them still counts', () => {
      const text = block({}, 'Change src/mission.ts.');
      expect(text).toContain('README.md');
      expect(text).toContain(TYPES);
      expect(entriesOf(text, exists)).toEqual(['src/mission.ts', 'src/own.ts']);
      const two = [brief('P', ['- Never edit README.md.']), brief('R', ['1. See src/util.ts.'])];
      expect(entriesOf(block({}, 'Change src/mission.ts.', two), exists)).toEqual(['src/mission.ts', 'src/own.ts']);
    });

    it('a file the task owns, reads or names in its own text is listed, README.md too', () => {
      expect(entriesOf(block({ owned_files: ['README.md'] }, 'Do it.'), exists)).toEqual(['README.md']);
      expect(entriesOf(block({ reads: ['README.md'] }, 'Do it.'), exists)).toEqual(['src/own.ts', 'README.md']);
      expect(entriesOf(block({}, `Fix README.md and the types in ${TYPES}.`), exists)).toEqual(['README.md', TYPES, 'src/own.ts']);
    });

    it('a brief line that tells the track to read a file still lists it, one that says never to read it does not', () => {
      const p = brief('P', ['1. Read docs/rules.md before you build.', '2. Never read src/util.ts.', '3. Never edit README.md.']);
      expect(entriesOf(block({}, 'Do it.', [p]), exists)).toEqual(['docs/rules.md', 'src/own.ts']);
    });
  });

  it('never mistakes a URL, a glob or markdown for a path', () => {
    const exists = () => true; // even if everything "exists", these must not come through
    const text = [
      'See https://example.com/docs/a.md and http://host/x.ts:12, or file:///etc/passwd.',
      'Globs: src/**/*.ts, docs/*.md, lib/[ab].js, test/{a,b}.ts and src/x?.ts.',
      'Bold **docs/bold.md** and a link [docs/text.md](docs/link.md).',
    ].join('\n');
    expect(entriesOf(text, exists)).toEqual(['docs/bold.md', 'docs/link.md']);
  });

  it('refuses absolute paths, home paths, backslashes and ".." escapes, whatever exists says', () => {
    const exists = () => true;
    const text = [
      '/etc/passwd, C:/Windows/win.ini, C:\\Windows\\win.ini, ~/secret.txt, ../outside/file.ts,',
      'src/../../escape.ts, ./src/ok.ts, src/./x.ts, .git/config and %APPDATA%/x.json.',
    ].join('\n');
    expect(entriesOf(text, exists)).toEqual(['src/ok.ts']);
  });

  it('gives only strings that are bare paths with a known suffix form, never other text', () => {
    const text = 'Run `npm test -- src/a.ts` and "src/b.ts:12:3" and src/c.ts:abc and src/d.ts§ 2.';
    const out = entriesOf(text, only('src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'));
    expect(out).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts § 2']);
    for (const p of out) expect(p).toMatch(/^[\w@+.-]+(?:\/[\w@+.-]+)*(?::\d+(?:-\d+)?| § \d+(?:\.\d+)*)?$/);
  });
});

describe('readFirstBlock', () => {
  it('is empty for an empty list', () => {
    expect(readFirstBlock([])).toBe('');
  });
  it('says to read them all in the same turn, one path per line', () => {
    const b = readFirstBlock(['src/a.ts:40', 'docs/x.md § 2']);
    expect(b.split('\n')).toEqual([
      'Read these in your first turn, all in the same turn:',
      '- src/a.ts:40',
      '- docs/x.md § 2',
    ]);
  });
});

describe('repoFileExists', () => {
  it('answers true only for a file inside one of the roots', () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-readfirst-'));
    try {
      const repo = path.join(top, 'repo');
      const second = path.join(top, 'main');
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      fs.mkdirSync(second);
      fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'x\n');
      fs.writeFileSync(path.join(second, 'notes.md'), 'x\n');
      fs.writeFileSync(path.join(top, 'outside.ts'), 'x\n');
      const exists = repoFileExists([repo, second]);
      expect(exists('src/a.ts')).toBe(true);
      expect(exists('notes.md')).toBe(true); // found in the second root
      expect(exists('src')).toBe(false); // a folder is not a file
      expect(exists('src/missing.ts')).toBe(false);
      expect(exists('../outside.ts')).toBe(false);
      expect(exists('src/../../outside.ts')).toBe(false);
      expect(exists(path.join(top, 'outside.ts'))).toBe(false);
    } finally {
      fs.rmSync(top, { recursive: true, force: true });
    }
  });
});

describe('make-mission.mjs writes the static protocol first, then the read-first block', () => {
  const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'make-mission.mjs');
  it('after the static protocol and before the per-track protocol and the track block, and not at all when nothing exists', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-readfirst-mm-'));
    try {
      fs.mkdirSync(path.join(root, 'src'));
      fs.mkdirSync(path.join(root, 'docs'));
      fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'x\n');
      fs.writeFileSync(path.join(root, 'docs', 'spec.md'), '# Spec\n\n## 2 Part\n\ntext\n');
      const common = path.join(root, 'common.md');
      fs.writeFileSync(common, '## SHARED PROTOCOL FOR TRACKS (binding)\n\nTrack __TRACK__ on __BRANCH__ from __HEAD__.\n');
      const track = path.join(root, 'track.md');
      fs.writeFileSync(
        track,
        [
          '=====T1=====',
          'TITLE: TRACK T1 (one)',
          'BRANCH: queue/T1',
          '',
          '## TRACK T1 (one; class K, estimate 30 min)',
          '',
          'Change src/a.ts:3 as docs/spec.md § 2 says. Ignore src/missing.ts and https://example.com/a.md.',
          '=====T2=====',
          'TITLE: TRACK T2 (two)',
          'BRANCH: queue/T2',
          '',
          '## TRACK T2 (two; class K, estimate 30 min)',
          '',
          ...BRIEFS.section([{ file: 'P.md', id: 'P', title: 'p', applies: null, paths: [], always: true, body: ['- Never edit docs/spec.md.'], cutLines: 0 }], {}).lines, // READ-FIRST-1
          '',
          'Change src/missing.ts only.',
          '',
        ].join('\n'),
      );
      const r = spawnSync(process.execPath, [SCRIPT, '--common', common, '--track', track, '--head', 'abc1234'], {
        encoding: 'utf8',
        cwd: root,
        env: cleanEnv({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'no-config.json') }),
      });
      expect(r.status, r.stderr).toBe(0);
      const t1 = fs.readFileSync(path.join(root, 'prompt-T1.md'), 'utf8');
      // TOKEN-15B: the static protocol first (the same bytes for every track of the class), then the title, the
      // read-first list in tiers and the protocol's per-track part.
      const lines = t1.split('\n');
      expect(lines[0]).toBe('## SHARED PROTOCOL FOR TRACKS (binding)');
      expect(lines[1]).toBe('');
      expect(lines[2]).toBe('# TRACK T1 (one)');
      expect(lines[3]).toBe('');
      expect(lines[4]).toBe('Read these in your first turn, all in the same turn:');
      expect(lines[5]).toMatch(/^- src\/a\.ts:3 \(lines: \d+ in all; relevant range, /);
      expect(lines[6]).toMatch(/^- docs\/spec\.md § 2 \(line 3.5\) \(lines: \d+ in all; relevant range, /);
      expect(lines[7]).toBe('');
      const at = (s: string) => t1.indexOf(s);
      expect(at('## SHARED PROTOCOL FOR TRACKS')).toBeLessThan(at('Read these in your first turn'));
      expect(at('Read these in your first turn')).toBeLessThan(at('Track T1 on queue/T1 from abc1234.'));
      expect(at('Track T1 on queue/T1 from abc1234.')).toBeLessThan(at('## TRACK T1'));
      expect(t1).not.toMatch(/^- src\/missing\.ts/m);

      const t2 = fs.readFileSync(path.join(root, 'prompt-T2.md'), 'utf8');
      expect(t2).not.toContain('Read these in your first turn');
      expect(t2.startsWith('## SHARED PROTOCOL FOR TRACKS (binding)\n\n# TRACK T2 (two)\n\n## SHARED PROTOCOL, THE PART FOR THIS TRACK')).toBe(true);
      // Two tracks of one class: the same bytes up to the title.
      expect(t1.slice(0, t1.indexOf('# TRACK T1'))).toBe(t2.slice(0, t2.indexOf('# TRACK T2')));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('U5: every prompt ends with the checklist, filled from the queue task with the same id', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-checklist-mm-'));
    try {
      const common = path.join(root, 'common.md');
      fs.writeFileSync(common, '## SHARED PROTOCOL FOR TRACKS (binding)\n\nTrack __TRACK__.\n');
      const track = path.join(root, 'track.md');
      fs.writeFileSync(track, ['=====T1=====', 'TITLE: TRACK T1 (one)', '', '## TRACK T1 (one; class K)', '', 'Do it.', '=====T2=====', 'TITLE: TRACK T2 (two)', '', '## TRACK T2 (two; class K)', '', 'Do that.', ''].join('\n'));
      fs.writeFileSync(
        path.join(root, 'queue.json'),
        JSON.stringify({ tasks: [{ id: 'T1', owned_files: ['src/own.ts'], reads: ['src/base.ts'], acceptance: ['it works'], done_when: 'npm run check' }, { id: 'H', status: 'running', owned_files: ['src/held.ts'] }] }),
      );
      const r = spawnSync(process.execPath, [SCRIPT, '--common', common, '--track', track, '--head', 'abc1234'], {
        encoding: 'utf8',
        cwd: root,
        env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: root, QUEUE_CONFIG: path.join(root, 'no-config.json') }),
      });
      expect(r.status, r.stderr).toBe(0);
      const t1 = fs.readFileSync(path.join(root, 'prompt-T1.md'), 'utf8').trimEnd();
      const end = t1.slice(t1.indexOf('## Before you deliver (checklist)'));
      expect(t1.indexOf('Do it.')).toBeLessThan(t1.indexOf('## Before you deliver'));
      for (const w of ['src/own.ts', 'src/base.ts', '1. it works', 'gates --precheck', 'npm run check']) expect(end, w).toContain(w);
      expect(end).toContain('go straight to a WIRE line: src/held.ts.'); // FRICTION-CUT-2: what another running task holds
      expect(end).toContain('at most half of your new code lines (100 is always fine), plus 40 for each fix round'); // lib/testRoom.js
      expect(end.match(/Test size:/g)).toHaveLength(1);
      expect(t1.split('\n').at(-1)).toMatch(/^- \[ \] /); // the checklist is the very end
      const t2 = fs.readFileSync(path.join(root, 'prompt-T2.md'), 'utf8');
      expect(t2).toContain('## Before you deliver (checklist)');
      expect(t2).toContain('what the mission names');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('V3 P1-11: a fix round (T1-r1) gets the base task\'s checklist, and no runner is guessed without tests.runFiles', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-checklist-round-'));
    try {
      const common = path.join(root, 'common.md');
      fs.writeFileSync(common, '## SHARED PROTOCOL FOR TRACKS (binding)\n\nTrack __TRACK__.\n');
      const track = path.join(root, 'track.md');
      fs.writeFileSync(track, ['=====T1-r1=====', 'TITLE: TRACK T1-r1 (fix round)', '', '## TRACK T1-r1 (round; class K)', '', 'Fix it.', ''].join('\n'));
      fs.writeFileSync(
        path.join(root, 'queue.json'),
        JSON.stringify({ tasks: [{ id: 'T1', owned_files: ['src/own.ts'], acceptance: ['it works'], done_when: 'npm run check' }] }),
      );
      const r = spawnSync(process.execPath, [SCRIPT, '--common', common, '--track', track, '--head', 'abc1234'], {
        encoding: 'utf8',
        cwd: root,
        env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: root, QUEUE_CONFIG: path.join(root, 'no-config.json') }),
      });
      expect(r.status, r.stderr).toBe(0);
      const t = fs.readFileSync(path.join(root, 'prompt-T1-r1.md'), 'utf8');
      const end = t.slice(t.indexOf('## Before you deliver (checklist)'));
      for (const w of ['src/own.ts', '1. it works', 'npm run check']) expect(end, w).toContain(w);
      expect(end).not.toContain('npx vitest run');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

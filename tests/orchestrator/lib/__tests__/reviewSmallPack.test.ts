// =============================================================
// reviewSmallPack.test.ts: small faults of the outside review of 22.12 (REVIEW-SMALL-PACK-1) that have no test file of
// their own in the task:
//   H6   a guarded name with a trailing dot or space is the guarded file on Windows (writeGuard.js, approval/spend.js),
//   H7a  find's own options before its paths do not hide the paths (approval/shellWrites.js),
//   M4   the batch merge state is read once (cli/merge/mergeChecks.mjs batchCutOff),
//   M7   only worker(null) is meant, and (C?.host)() is a call (eslint-rules/client-for-host.mjs),
//   H11  "git(" in a comment or a string is no git call (scripts/lib/repoGuardScans.mjs usageFlags).
// The others are in queueBoardKey, controlCopy, shellWrites, queueClient (tests) and testChanged (scripts). No process.
// =============================================================
import os from 'node:os';
import path from 'node:path';
import { RuleTester } from 'eslint';
import { describe, expect, it } from 'vitest';

import rule from '../../../../eslint-rules/client-for-host.mjs';
import { usageFlags } from '../../../../scripts/lib/repoGuardScans.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const WG = require(`${LIB}/writeGuard.js`) as any;
const SP = require(`${LIB}/approval/spend.js`) as any;
const SW = require(`${LIB}/approval/shellWrites.js`) as any;

const DATA = path.resolve(os.tmpdir(), 'review-small-pack', 'q');

describe('H6: a trailing dot or space on Windows', () => {
  const write = (platform: string, ...parts: string[]) =>
    WG.assessWrite({ agentType: 'track', filePath: [DATA, ...parts].join('/'), folder: DATA, guardedTypes: new Set(), platform });

  it.each([
    ['statusline-run.mjs.'],
    ['statusline-run.mjs '],
    ['board.key.'],
    ['queue.json. .'],
    ['gate-evidence.d.', 'x.json'],
    ['issues ', 'poll.json'],
    ['sub', '..', 'queue.json.'],
    // an NTFS stream of the file, also of a folder part, and with a trailing dot before the colon
    ['queue.json::$DATA'],
    ['board.key:x'],
    ['queue.json. ::$DATA'],
    ['gate-evidence.d::$INDEX_ALLOCATION', 'x.json'],
  ])('the write guard reads %s as the guarded file', (...parts) => {
    expect(write('win32', ...parts)).not.toBeNull();
  });

  it('also when the dot is on the data folder itself', () => {
    expect(WG.assessWrite({ agentType: 'track', filePath: `${DATA}./queue.json`, folder: DATA, guardedTypes: new Set(), platform: 'win32' })).not.toBeNull();
  });

  it('ordinary paths pass, and on Linux such a name is another file', () => {
    for (const parts of [['A-1', 'track-result.md'], ['notes.json'], ['queue.json.bak'], ['.issues', 'x.md'], ['sub', 'board.key.md']])
      expect(write('win32', ...parts), parts.join('/')).toBeNull();
    expect(write('linux', 'queue.json.')).toBeNull();
  });

  it('a path that ends in a file extension is never changed, nor are . and .., a drive or a dot file', () => {
    for (const p of ['C:\\work\\app\\src\\a.test.ts', '/c/work/.env', '../x/./y.md', 'C:/a b/c.d/e f.json', '.', '..', '...', 'C:\\'])
      expect(WG.windowsNames(p, 'win32'), p).toBe(p);
    expect(WG.windowsNames('C:\\a. \\b.js .', 'win32')).toBe('C:\\a\\b.js');
    expect(WG.windowsNames('/a./b.js.', 'linux')).toBe('/a./b.js.');
    // only the drive keeps its colon
    for (const p of ['C:a.js', '\\\\?\\C:\\a\\b.js', 'c:/a/b.js']) expect(WG.windowsNames(p, 'win32'), p).toBe(p);
    expect(WG.windowsNames('C:\\a:s\\b.js:t:$DATA', 'win32')).toBe('C:\\a\\b.js');
    expect(WG.windowsNames('/a/b:c.js', 'linux')).toBe('/a/b:c.js');
  });

  // Review round 2 (H1): a part that is cut to nothing or to dots must not let a ".." climb out of the guarded folder.
  it.each([':x/..', '.:x/..', '..:x/..', 'a/:x/../..', ':x', '.:x', '..:x', '. :x', '.. :x/..'])('a part like %s does not climb out of a guarded folder', (climb) => {
    expect(write('win32', 'gate-evidence.d', climb, 'x.json')).not.toBeNull();
    const record = (platform: string) =>
      SP.ownerRecordWriteFinding({ filePath: `${DATA}/owner-said-spent/${climb}/x`, folderOf: () => DATA, platform });
    expect(record('win32')).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
    // the same shape in the data folder itself, before the guarded file
    if (climb.endsWith('/..')) expect(write('win32', climb, 'queue.json')).not.toBeNull();
  });

  it('a normal .. still leaves the folder, and ordinary paths pass on both callers', () => {
    for (const p of ['gate-evidence.d/../notes.json', 'owner-said-spent/../A-1/x.md', 'A-1/../A-2/track-result.md', 'A-1/./x.md']) {
      expect(write('win32', p), p).toBeNull();
      expect(SP.ownerRecordWriteFinding({ filePath: `${DATA}/${p}`, folderOf: () => DATA, platform: 'win32' }), p).toBeNull();
    }
    expect(write('win32', 'sub/../queue.json')).not.toBeNull();
  });

  it('the spent owner record asks for a write in it under such a name; a file beside it does not', () => {
    const at = (name: string, platform = 'win32') => SP.ownerRecordWriteFinding({ filePath: `${DATA}/${name}`, folderOf: () => DATA, platform });
    for (const n of ['owner-said-spent./x', 'owner-said-spent /x', 'owner-said-spent/x.', 'owner-said-spent::$INDEX_ALLOCATION/x']) expect(at(n), n).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
    for (const n of ['owner-said-spent-notes/x.md', 'A-1/track-result.md']) expect(at(n), n).toBeNull();
    expect(at('owner-said-spent./x', 'linux')).toBeNull();
  });
});

describe('H7a: find with its own options before the paths', () => {
  const data = path.resolve('/work/repo/scripts/.queue');
  const tmp = path.resolve('/tmp-fake');
  const finding = (command: string, cwd = path.resolve('/other/place')) =>
    SW.ownerRecordShellFinding(command, { transcript: null, folderOf: () => data, cwd, tmp, env: { TMP: tmp, TEMP: tmp } });
  const above = data.replace(/\\/g, '/');

  it.each(['', '-L ', '-H ', '-P ', '-O3 ', '-D tree ', '-L -D tree,exec -O2 ', '-- ', '-L -- '])('find %sasks when a path holds the record', (options) => {
    expect(finding(`find ${options}${above} -name 'x*' -delete`)).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
  });

  it.each(['-E ', '-x ', '-LE ', '-f ', '-xf ', '-E -f other -- ', '-Z ', '-D tree -E '])('BSD or unknown options too: find %sasks when a path holds the record', (options) => {
    expect(finding(`find ${options}${above} -name 'x*' -delete`)).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
  });

  it.each(['-f', '-xf', '-E -f'])('BSD find takes the path of -f attached too: find %s<path> asks when it holds the record (cicd-RV133)', (options) => {
    expect(finding(`find ${options}${above} -name 'x*' -delete`)).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
    expect(finding(`find ${options}${above}`)).toBeNull();
  });

  it.each(['-false -o', '-follow', '-fstype ntfs', '-fprint /other/x'])('a find without a path that starts with its own word %s still deletes in the current folder (cicd-RV133)', (words) => {
    expect(finding(`find ${words} -delete`, data)).toMatchObject({ decision: 'ask', rule: 'owner-record-write' });
  });

  it('paths read from a file cannot be checked, so a find that deletes them asks; one that only lists does not', () => {
    for (const c of ['find -files0-from list -delete', "find -files0-from list -name '*.tmp' -delete"]) expect(finding(c), c).toMatchObject({ decision: 'ask' });
    expect(finding('find -files0-from list -print')).toBeNull();
  });

  it('BSD options before another path pass', () => {
    for (const c of ["find -E src -name '*.tmp' -delete", "find -x -f src -name '*.tmp' -delete", "find -type f -name '*.tmp' -delete", 'find -empty -delete']) expect(finding(c), c).toBeNull();
  });

  it('a normal find passes, also in the repo when its path is another folder, and with no path at all elsewhere', () => {
    const repo = path.resolve('/work/repo');
    for (const c of ["find -L src -name '*.tmp' -delete", 'find -L src -name x -exec rm {} +', "find -L -- src -name '*.tmp' -delete","find -L . -name '*.js'"]) expect(finding(c, repo), c).toBeNull();
    for (const c of ["find -L -name '*.tmp' -delete", "find -H . -name '*.tmp' -delete"]) expect(finding(c), c).toBeNull();
    // no path is the current folder, which holds the record here
    expect(finding("find -L -name '*.tmp' -delete", repo)).toMatchObject({ decision: 'ask' });
  });
});

describe('M4: the batch merge state is read once', () => {
  it('a batch that ends just after the read is not cut off; one whose process is gone is; none is none', async () => {
    const { batchCutOff } = (await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs')) as any;
    // A pid on another host cannot be checked, so a fresh time alone says the merge still runs.
    const live = { lock_released: { pid: 1, host: 'fake-other-host', at: new Date().toISOString() } };
    let reads = 0;
    expect(batchCutOff(() => (reads++ === 0 ? live : null))).toBe(false);
    expect(reads).toBe(1);
    expect(batchCutOff(() => ({ ids: ['A'] }))).toBe(true);
    expect(batchCutOff(() => null)).toBe(false);
  });
});

describe('M7: null is an id only for worker, and an optional chain is looked through', () => {
  RuleTester.describe = describe as any;
  RuleTester.it = it as any;
  const filename = 'plugin/scripts/orchestrator/lib/x.js';
  const wrapper = (code: string) => ({ code, filename, errors: [{ messageId: 'wrapper' }] });
  new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } }).run('no-bare-client-for', rule as any, {
    valid: ['C.worker(null);', '(C?.worker)(null);', '(C?.host)(id);', 'C?.execution(id);', '(C?.clientFor)(id);', 'const h = C?.host;'].map((code) => ({ code, filename })),
    invalid: [
      ...['C.host(null);', 'C.execution(null);', '(C?.host)();', '(C?.host)(null);', '(C?.worker)();', 'C?.host();'].map(wrapper),
      { code: '(C?.clientFor)();', filename, errors: [{ messageId: 'bare' }] },
      { code: 'const f = C?.clientFor;', filename, errors: [{ messageId: 'bare' }] },
    ],
  });
});

describe('H11: "git(" in a comment or a string', () => {
  it('hides no flag after it', () => {
    const flags = (code: string) => [...usageFlags(code)].sort();
    expect(flags("run(); // as git( does\nflag('--mine');\nf('--more');")).toEqual(['--mine', '--more']);
    expect(flags("say('the git( call'); flag('--mine');")).toEqual(['--mine']);
    expect(flags("say(`the git( call`); flag('--mine');")).toEqual(['--mine']);
  });

  it('a real git call still keeps its own flags out, also in a template', () => {
    expect([...usageFlags("git('status', '--porcelain'); spawnSync('git', ['log', '--oneline']); flag('--mine');")]).toEqual(['--mine']);
    expect([...usageFlags("say(`${git('log', '--oneline')}`); flag('--mine');")]).toEqual(['--mine']);
  });
});

// =============================================================
// winNamesAll.test.ts: every write check reads a file name the way Windows opens it (WIN-NAMES-ALL-1, lib/pathKey.js
// asOpened): the away check (awayMode.js guardsFile), the control file check (controlFiles.js controlKind and the shell
// form), the shell check of the owner record (approval/shellWrites.js) and the write guard (writeGuard.js). And the run
// folder of a hand run in a shared temp folder (cli/run.mjs ownRunFolder). No process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PK = require(`${LIB}/pathKey.js`) as any;
const AW = require(`${LIB}/awayMode.js`) as any;
const CF = require(`${LIB}/controlFiles.js`) as any;
const WG = require(`${LIB}/writeGuard.js`) as any;
const SW = require(`${LIB}/approval/shellWrites.js`) as any;

const MAIN = path.resolve(os.tmpdir(), 'win-names-all', 'repo').replace(/\\/g, '/');
const DATA = `${MAIN}/scripts/.queue`;

const away = (p: string, platform: string) => AW.guardsFile(`${DATA}/${p}`, DATA, { platform });
const control = (p: string, platform: string) => CF.controlKind(`${MAIN}/${p}`, { mainTree: MAIN, platform });
const controlShell = (p: string, platform: string) => {
  // On a Linux host MAIN has no drive, and a shell word without one is not absolute on Windows.
  const main = platform === 'win32' && MAIN.startsWith('/') ? `C:${MAIN}` : MAIN;
  return CF.controlShellReason(`echo x > "${main}/${p}"`, { cwd: '/other', mainTree: main, platform })?.kind ?? null;
};
const shell = (p: string, platform: string) =>
  SW.ownerRecordShellFinding(`tee '${p}'`, { transcript: null, folderOf: () => DATA, cwd: DATA, tmp: null, platform, env: {} })?.reason ?? null;
const write = (p: string, platform: string) => WG.assessWrite({ agentType: 'track', filePath: `${DATA}/${p}`, folder: DATA, platform })?.reason?.split('\n')[1] ?? null;

type Check = (p: string, platform: string) => unknown;
const CHECKS: [string, Check, string][] = [
  ['the away check', away, 'away.json'],
  ['the away check, the key', away, 'away-bind.key'],
  ['the control file check', control, 'CLAUDE.md'],
  ['the control file check, the config', control, 'queue.config.json'],
  ['the control file check, a git hook', control, '.git/hooks/pre-push'],
  ['the control file check from the shell', controlShell, 'CLAUDE.md'],
  ['the shell check', shell, 'owner-said-spent'],
  ['the write guard', write, 'queue.json'],
];
const SUFFIXES = ['.', ' ', '. .', '::$DATA', ':x', '. ::$DATA'];

describe('a guarded name as Windows opens it', () => {
  it.each(CHECKS)('%s gives the same answer as for the plain name', (_label, check, name) => {
    const plain = check(name, 'win32');
    expect(plain).not.toBeNull();
    for (const s of SUFFIXES) expect(check(name + s, 'win32'), JSON.stringify(name + s)).toEqual(plain);
  });

  it.each([
    ['.claude./settings.json', '.claude/settings.json'],
    ['.git /hooks::$INDEX_ALLOCATION/pre-push', '.git/hooks/pre-push'],
  ])('a folder in the path too: %s', (odd, plain) => {
    expect(control(odd, 'win32')).toBe(control(plain, 'win32'));
    expect(control(plain, 'win32')).not.toBeNull();
  });

  it('a file in the spent record under such a folder name asks from the shell, with a glob too', () => {
    for (const p of ['owner-said-spent./a.json', 'owner-said-spent /a.json']) expect(shell(p, 'win32'), p).not.toBeNull();
    const glob = (p: string) => SW.ownerRecordShellFinding(`rm ${p}`, { transcript: null, folderOf: () => DATA, cwd: DATA, tmp: null, platform: 'win32', env: {} });
    expect(glob('owner-said-sp*.')).not.toBeNull();
    // A colon in a glob is no stream.
    expect(glob('[o:]wner-said-spent')).not.toBeNull();
    expect(glob('[x:]wner-said-spent')).toBeNull();
  });

  it('a last part of only spaces is no name, and a space before the drive leaves the path absolute', () => {
    for (const p of ['queue.json/ ', 'queue.json/. ', 'queue.json/ / ']) expect(write(p, 'win32'), p).not.toBeNull();
    expect(PK.asOpened(' C:/data/away.json', { platform: 'win32' })).toBe('C:/data/away.json');
    expect(AW.guardsFile(' C:/data/away.json', 'C:/data', { platform: 'win32' })).toBe('away.json');
  });

  it('a part like ..:x stays as written, so the path is another one (Windows opens no file by it)', () => {
    expect(PK.asOpened('C:/data/sub/..:x/queue.json', { platform: 'win32' })).toBe('C:/data/sub/..:x/queue.json');
    expect(write('sub/..:x/queue.json', 'win32')).toBeNull();
    // In a guarded folder it is still inside.
    expect(write('gate-evidence.d/..:x/a.json', 'win32')).not.toBeNull();
  });
});

// Fix round 2 (reviewer-security M1): Node opens "link." by its own name, so a link with such a name is still followed.
describe('a link whose own name ends in a dot or a space is followed to its target', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-win-links-'));
  afterAll(() => fs.rmSync(top, { recursive: true, force: true }));
  const main = path.join(top, 'repo');
  const data = path.join(main, 'scripts', '.queue');
  fs.mkdirSync(data, { recursive: true });
  for (const f of [path.join(main, 'CLAUDE.md'), path.join(data, 'away.json'), path.join(data, 'queue.json')]) fs.writeFileSync(f, 'x');
  fs.symlinkSync(main, path.join(main, 'scripts', 'again'), 'junction');
  const platform = process.platform;

  it.each(['to-repo.', 'to-repo '])('a folder link named "%s"', (name) => {
    const link = path.join(top, name);
    fs.symlinkSync(main, link, 'junction');
    const inData = (f: string) => `${link}/scripts/.queue/${f}`;
    expect.soft(CF.controlKind(`${link}/CLAUDE.md`, { mainTree: main, platform })).toBe('CLAUDE*.md');
    expect.soft(CF.controlKind(`${link}/scripts/a.mjs`, { mainTree: main, scriptsDir: path.join(main, 'scripts'), platform })).toBe("the plugin's scripts");
    expect.soft(AW.guardsFile(inData('away.json'), data, { platform })).toBe('away.json');
    expect.soft(WG.assessWrite({ agentType: 'track', filePath: inData('queue.json'), folder: data, platform })).not.toBeNull();
    // An ordinary file through the same link stays free.
    expect.soft(CF.controlKind(`${link}/src/a.ts`, { mainTree: main, platform })).toBeNull();
    expect.soft(AW.guardsFile(inData('notes.json'), data, { platform })).toBeNull();
    expect.soft(WG.assessWrite({ agentType: 'track', filePath: inData('notes.json'), folder: data, platform })).toBeNull();
  });

  // REVIEW-GATE-GRANT-1: Node opens the link by its odd name and Windows cuts the end of the file name, in one path.
  it.runIf(platform === 'win32')('Windows: a file name with a cut end behind such a link is the guarded file, an ordinary one is free', () => {
    const link = path.join(top, 'to-both.');
    fs.symlinkSync(main, link, 'junction');
    const where = { mainTree: main, configFile: path.join(main, 'queue.config.json'), scriptsDir: path.join(main, 'plugin'), platform };
    const kind = (f: string) => CF.controlKind(`${link}/${f}`, where);
    const awayFile = (f: string) => AW.guardsFile(`${link}/scripts/.queue/${f}`, data, { platform });
    const guard = (f: string) => WG.assessWrite({ agentType: 'track', filePath: `${link}/scripts/.queue/${f}`, folder: data, platform });
    for (const s of SUFFIXES) {
      expect.soft(kind(`CLAUDE.md${s}`), s).toBe('CLAUDE*.md');
      expect.soft(kind(`queue.config.json${s}`), s).toBe(kind('queue.config.json'));
      expect.soft(kind(`plugin${s}/a.mjs`), s).toBe("the plugin's scripts");
      expect.soft(awayFile(`away.json${s}`), s).toBe('away.json');
      expect.soft(guard(`queue.json${s}`), s).not.toBeNull();
      // A second link behind the cut name is followed too.
      expect.soft(kind(`scripts${s}/again/CLAUDE.md`), s).toBe('CLAUDE*.md');
    }
    for (const p of ['src/a.test.ts', '.env', 'a b/c.d/e f.json', 'my-away.json', 'away.json.bak', 'docs/CLAUDE.md.txt', '...', 'a/.../b', 'notes.md:x']) {
      expect.soft(kind(p), p).toBeNull();
      expect.soft(awayFile(p), p).toBeNull();
      expect.soft(guard(p), p).toBeNull();
    }
  });

  it('an ordinary path has the same forms as before, and on other systems so has an odd one', () => {
    const file = path.join(main, 'CLAUDE.md');
    expect(PK.keys(file, { platform })).toEqual([PK.key(file, { platform })]);
    expect(PK.keys('/no-such/a.md.', { platform: 'linux' })).toEqual([PK.key('/no-such/a.md.', { platform: 'linux' })]);
  });

  it('a shell line that goes into the main tree through such a link', () => {
    const link = path.join(top, 'cd-repo.');
    fs.symlinkSync(main, link, 'junction');
    const line = `cd ${link.replace(/\\/g, '/')} && echo x > CLAUDE.md`;
    expect(CF.controlShellReason(line, { cwd: top, mainTree: main, platform })?.kind).toBe('CLAUDE*.md');
  });
});

describe('ordinary paths', () => {
  const ORDINARY = ['src/a.test.ts', '.env', '.github/x.yml', 'a b/c.d/e f.json', 'my-away.json', 'away.json.bak', 'docs/CLAUDE.md.txt', 'owner-said-notes.md', '...', 'a/.../b'];

  it.each(['win32', 'linux', 'darwin'])('are never changed on %s, and no check stops them', (platform) => {
    const root = platform === 'win32' ? 'C:/work' : '/work';
    for (const p of ORDINARY) {
      if (platform !== 'win32' && process.platform === 'win32') expect(PK.windowsNames(`${root}/${p}`, platform)).toBe(`${root}/${p}`);
      else expect(PK.asOpened(`${root}/${p}`, { platform }), p).toBe(`${root}/${p}`);
      for (const [label, check] of CHECKS) expect(check(p, platform), `${label}: ${p}`).toBeNull();
    }
  });

  it('the drive keeps its colon, and a name of only dots is read as before', () => {
    for (const p of ['C:/a/b.js', 'c:/a', 'C:/a/...']) expect(PK.asOpened(p, { platform: 'win32' }), p).toBe(p);
    expect(PK.windowsNames('C:/ ', 'win32')).toBe('C:/ ');
  });

  it('on Linux a name with a trailing dot, space or colon is a file of its own', () => {
    for (const s of SUFFIXES) {
      expect(PK.windowsNames(`/a/x${s}`, 'linux')).toBe(`/a/x${s}`);
      expect(away(`away.json${s}`, 'linux'), s).toBeNull();
      expect(control(`queue.config.json${s}`, 'linux'), s).toBeNull();
    }
  });
});

describe('the run folder of a hand run in a shared temp folder', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-win-names-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const load = async () => ((await import('../../../../plugin/scripts/orchestrator/cli/run.mjs')) as any).ownRunFolder;
  const PARENT = path.join('/t', 'queue-track');
  const DIR = path.join(PARENT, 'app-1');
  const RANDOM = `${path.join('/t', 'queue-track-')}abc`;
  type Stat = { uid?: number; mode?: number; link?: boolean } | 'unreadable';
  /** A file system where the two folders are there already, each as given; one left out is made by the call. */
  const disk = (there: Record<string, Stat>) => {
    const made: Record<string, Stat> = { ...there };
    return {
      mkdirSync: (p: string, o: { mode: number }) => {
        if (made[p]) throw new Error('EEXIST');
        made[p] = { mode: o.mode };
      },
      lstatSync: (p: string) => {
        const s = made[p];
        if (!s || s === 'unreadable') throw new Error('EACCES');
        return { uid: s.uid ?? 7, mode: s.mode ?? 0o700, isDirectory: () => !s.link };
      },
      mkdtempSync: (prefix: string) => `${prefix}abc`,
    };
  };
  const pick = async (there: Record<string, Stat>, uid: number | null = 7) => (await load())('app-1', { tmpdir: '/t', uid, fsImpl: disk(there) });

  it('a new one, and one of this user\'s own that is closed, is used', async () => {
    expect(await pick({})).toBe(DIR);
    expect(await pick({ [PARENT]: { mode: 0o755 }, [DIR]: { mode: 0o700 } })).toBe(DIR);
  });

  it.each<[string, Record<string, Stat>]>([
    ['the folder is another user\'s', { [DIR]: { uid: 8 } }],
    ['the folder is open to others', { [DIR]: { mode: 0o755 } }],
    ['the folder is a link', { [DIR]: { link: true } }],
    ['the folder cannot be checked', { [DIR]: 'unreadable' }],
    ['the parent is another user\'s', { [PARENT]: { uid: 8 } }],
    ['the parent can be written by others', { [PARENT]: { mode: 0o777 } }],
  ])('a new folder with a random name is used when %s', async (_label, there) => {
    expect(await pick(there)).toBe(RANDOM);
  });

  it('on Windows (no user id) the folder is as before', async () => {
    expect(await pick({ [DIR]: { mode: 0o777 } }, null)).toBe(DIR);
  });

  it.runIf(process.platform === 'linux')('Linux: an existing folder with an open mode is not used, a closed one is, with the real file system', async () => {
    const own = await load();
    const first = own('app-1', { tmpdir: tmp });
    expect(first).toBe(path.join(tmp, 'queue-track', 'app-1'));
    expect(fs.statSync(first).mode & 0o777).toBe(0o700);
    expect(own('app-1', { tmpdir: tmp })).toBe(first);
    fs.chmodSync(first, 0o755);
    const other = own('app-1', { tmpdir: tmp });
    expect(other).not.toBe(first);
    expect(fs.statSync(other).mode & 0o777).toBe(0o700);
    // Another owner: this user's folder, asked for as another user.
    fs.chmodSync(first, 0o700);
    expect(own('app-1', { tmpdir: tmp, uid: process.getuid!() + 1 })).not.toBe(first);
  });
});

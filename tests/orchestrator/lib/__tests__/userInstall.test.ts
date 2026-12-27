// =============================================================
// userInstall.test.ts: `node scripts/install.mjs --user` (scripts/userInstall.mjs, SELF-SETUP-1) in an empty home folder: the
// stable plugin folder, the PATH, an older install, a PATH that cannot be changed, and an undo that takes away what the
// install wrote and nothing else. The saved Windows PATH is a string passed in: no process, and never this machine's own
// PATH. A new shell that finds the command is in __tests__/esmProject.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { editWindowsPath, placesOf, userInstall } from '../../../../scripts/userInstall.mjs';

let tmp: string;
let home: string;
let source: string;
/** The saved user PATH of the Windows cases. */
let saved: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'user-install-'));
  home = path.join(tmp, 'home');
  source = path.join(tmp, 'plugin-source');
  saved = 'C:\\tools;%USERPROFILE%\\bin;';
  fs.mkdirSync(home);
  plugin('1.0.0');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A small plugin to install, of one version. */
function plugin(version: string) {
  fs.rmSync(source, { recursive: true, force: true });
  for (const [rel, text] of Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'ravenseat', version }), 'bin/ravenseat': '#!/bin/sh\n', [`only-${version}.txt`]: version })) {
    fs.mkdirSync(path.dirname(path.join(source, rel)), { recursive: true });
    fs.writeFileSync(path.join(source, rel), text);
  }
}

/** The Windows PATH edit on `saved`, with the answers of the real one. */
function windowsPath(mode: 'add' | 'remove', entry: string) {
  const parts = saved.split(';');
  const there = parts.includes(entry);
  if (mode === 'add') {
    if (there) return 'there';
    saved = `${saved};${entry}`;
    return 'added';
  }
  if (!there) return 'absent';
  saved = parts.filter((p) => p !== entry).join(';');
  return 'removed';
}

function install(over: object = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = userInstall({ source, home, env: {}, platform: 'win32', windowsPath, out: (l: string) => lines.push(l), err: (l: string) => errors.push(l), ...over });
  return { code, text: lines.join('\n'), errors: errors.join('\n') };
}
const posix = (over: object = {}) => install({ platform: 'linux', windowsPath: () => expect.unreachable(), ...over });

/** Every file and folder in the home folder with its bytes. */
function files(): Record<string, string> {
  const names = (fs.readdirSync(home, { recursive: true }) as string[]).sort();
  return Object.fromEntries(names.map((n) => [n.split(path.sep).join('/'), fs.statSync(path.join(home, n)).isFile() ? fs.readFileSync(path.join(home, n), 'latin1') : '/']));
}
const put = (rel: string, text: string) => fs.writeFileSync(path.join(home, rel), text, 'latin1');

describe('install and undo in an empty home folder', () => {
  it('Windows: the plugin is in one stable folder with its bin on the saved PATH, and it says what it wrote and what is next', () => {
    const r = install();
    expect(r.code, r.errors).toBe(0);
    const p = placesOf(home);
    expect(p.bin).toBe(path.join(home, '.ravenseat', 'plugin', 'bin'));
    expect(fs.existsSync(path.join(p.bin, 'ravenseat'))).toBe(true);
    expect(saved).toBe(`C:\\tools;%USERPROFILE%\\bin;;${p.bin}`);
    expect(r.text).toContain(`install Ravenseat 1.0.0 in ${p.plugin}`);
    expect(r.text).toContain(`put ${p.bin} on PATH, in your user PATH`);
    expect(r.text).toMatch(/new terminal/);
    expect(r.text).toContain('ravenseat setup --client codex --apply');
    expect(r.text).toContain('node scripts/install.mjs --user --undo');
  });

  it('Windows: --undo leaves the home folder and the saved PATH as they were, byte for byte', () => {
    const before = saved;
    install();
    const r = install({ undo: true });
    expect(r.code, r.errors).toBe(0);
    expect(files()).toEqual({});
    expect(saved).toBe(before);
  });

  it('sh, bash and zsh: a marked block in the start files that are read, and --undo gives every byte back', () => {
    put('.bashrc', 'alias x=1'); // no line break at the end
    put('.zshrc', '# \xe6\n'); // bytes that are not UTF-8
    put('.profile', '');
    const before = files();
    const r = posix();
    expect(r.code, r.errors).toBe(0);
    const p = placesOf(home);
    for (const f of ['.profile', '.bashrc', '.zshenv']) expect(files()[f], f).toContain(`export PATH="$PATH":'${p.bin}'`);
    expect(files()['.bashrc'].startsWith('alias x=1\n# >>> ravenseat >>>\n')).toBe(true);
    expect(files()['.zshrc']).toBe(before['.zshrc']);
    expect(files()).not.toHaveProperty('.bash_profile');
    expect(posix({ undo: true }).code).toBe(0);
    expect(files()).toEqual(before); // the empty .profile of the user stays; .zshenv, which the install made, is gone
  });

  it('--undo keeps what you wrote after the install, in a start file and in ~/.ravenseat', () => {
    posix();
    fs.appendFileSync(path.join(home, '.profile'), 'mine=1\n');
    fs.writeFileSync(path.join(home, '.ravenseat', 'mine.txt'), 'mine');
    expect(posix({ undo: true }).code).toBe(0);
    expect(files()).toEqual({ '.profile': 'mine=1\n', '.ravenseat': '/', '.ravenseat/mine.txt': 'mine' });
  });

  it('--dry writes nothing, for the install and for the undo', () => {
    const r = install({ dry: true });
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/^\[DRY\] install Ravenseat 1\.0\.0/);
    expect(files()).toEqual({});
    install();
    const [now, path0] = [files(), saved];
    expect(install({ undo: true, dry: true }).text).toMatch(/^\[DRY\] remove /);
    expect([files(), saved]).toEqual([now, path0]);
  });

  it('--undo with no install changes nothing', () => {
    put('.profile', 'mine');
    const r = posix({ undo: true });
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/no Ravenseat install.*Nothing changed/);
    expect(files()).toEqual({ '.profile': 'mine' });
  });
});

describe('an older install is there', () => {
  it('a new run replaces it at the same path, adds the PATH once, and one --undo takes it all away', () => {
    const before = saved;
    install();
    const first = saved;
    plugin('2.0.0');
    const r = install();
    expect(r.code, r.errors).toBe(0);
    expect(r.text).toContain('replace Ravenseat 1.0.0 with 2.0.0');
    expect(fs.readdirSync(placesOf(home).plugin).sort()).toEqual(['.claude-plugin', 'bin', 'only-2.0.0.txt']);
    expect(fs.readdirSync(placesOf(home).root).sort()).toEqual(['install.json', 'plugin']);
    expect(saved).toBe(first);
    expect(install({ undo: true }).code).toBe(0);
    expect(saved).toBe(before);
    expect(files()).toEqual({});
  });

  it('a start file gets the block once, and --undo still removes a file the first run made', () => {
    posix();
    const first = files()['.profile'];
    posix();
    expect(files()['.profile']).toBe(first);
    posix({ undo: true });
    expect(files()).toEqual({});
  });

  it('a line you added after the block stays a line of its own, after a new run and after --undo', () => {
    put('.bashrc', 'alias x=1'); // no line break at the end
    posix();
    fs.appendFileSync(path.join(home, '.bashrc'), 'export A=1\n');
    posix();
    expect(files()['.bashrc']).toMatch(/^alias x=1\nexport A=1\n\n# >>> ravenseat >>>\n/);
    posix({ undo: true });
    expect(files()['.bashrc']).toBe('alias x=1\nexport A=1\n');
  });

  it('a new version that cannot be put in its place leaves the old one there, and the next run works', () => {
    install();
    plugin('2.0.0');
    const held = (from: string, to: string) => {
      if (from.endsWith('.new')) throw new Error('EPERM: the folder is in use');
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true });
    };
    const r = install({ rename: held });
    expect(r).toMatchObject({ code: 1, errors: expect.stringContaining('EPERM') });
    expect(fs.readdirSync(placesOf(home).plugin).sort()).toEqual(['.claude-plugin', 'bin', 'only-1.0.0.txt']);
    expect(install().text).toContain('replace Ravenseat 1.0.0 with 2.0.0');
    expect(fs.readdirSync(placesOf(home).root).sort()).toEqual(['install.json', 'plugin']);
  });

  it('another shell, such as fish, is told which folder to add', () => {
    expect(posix({ env: { SHELL: '/usr/bin/fish' } }).text).toContain(`Your shell (fish) does not read these files: add ${placesOf(home).bin} to its PATH yourself.`);
    for (const SHELL of ['/bin/bash', '/usr/bin/zsh', '/bin/sh', '']) expect(posix({ env: { SHELL } }).text).not.toContain('does not read these files');
  });

  it('a PATH entry that was there before the install stays after --undo', () => {
    saved = `C:\\tools;${placesOf(home).bin}`;
    install();
    expect(saved).toBe(`C:\\tools;${placesOf(home).bin}`);
    install({ undo: true });
    expect(saved).toBe(`C:\\tools;${placesOf(home).bin}`);
  });

  it('a plugin folder this install did not write is refused and kept', () => {
    const p = placesOf(home);
    fs.mkdirSync(p.plugin, { recursive: true });
    fs.writeFileSync(path.join(p.plugin, 'theirs.txt'), 'x');
    const before = files();
    const r = install();
    expect(r.code).toBe(1);
    expect(r.errors).toMatch(/not written by this install/);
    expect([files(), saved]).toEqual([before, 'C:\\tools;%USERPROFILE%\\bin;']);
  });

  it('a link in the way and a record that does not read are refused, with nothing changed', () => {
    const p = placesOf(home);
    fs.mkdirSync(path.join(tmp, 'elsewhere'));
    fs.symlinkSync(path.join(tmp, 'elsewhere'), p.root, 'junction');
    for (const undo of [false, true]) expect(install({ undo })).toMatchObject({ code: 1, errors: expect.stringMatching(/a link is in the way/) });
    expect(fs.readdirSync(path.join(tmp, 'elsewhere'))).toEqual([]);
    fs.unlinkSync(p.root);
    install();
    fs.writeFileSync(p.record, '{');
    const before = files();
    for (const undo of [false, true]) expect(install({ undo }).code).toBe(1);
    expect(files()).toEqual(before);
  });

  it('--undo names Codex hooks that run from the folder', () => {
    install();
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.codex', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: `"node" "${path.join(placesOf(home).plugin, 'bridge.cjs')}"` }] }] } }));
    expect(install({ undo: true, dry: true }).text).toMatch(/NOTE: your Codex hooks run from .*--undo <id> --apply/);
  });
});

describe('a PATH that cannot be changed', () => {
  const locked = () => {
    throw new Error('Access is denied.');
  };

  it('Windows: the install stays, and it says why and which folder to add yourself (exit code 1)', () => {
    const r = install({ windowsPath: locked });
    expect(r.code).toBe(1);
    expect(r.errors).toContain('Access is denied.');
    expect(r.errors).toContain(`Add this folder to your PATH yourself: ${placesOf(home).bin}`);
    expect(fs.existsSync(path.join(placesOf(home).bin, 'ravenseat'))).toBe(true);
    // Nothing was added, so an undo does not touch the PATH.
    expect(install({ undo: true, windowsPath: locked }).code).toBe(0);
    expect(files()).toEqual({});
  });

  it('Windows: an --undo that cannot change the PATH takes nothing away, so it can run again', () => {
    install();
    const before = files();
    const r = install({ undo: true, windowsPath: locked });
    expect(r.code).toBe(1);
    expect(r.errors).toContain('Access is denied.');
    expect(files()).toEqual(before);
    expect(install({ undo: true }).code).toBe(0);
    expect(files()).toEqual({});
  });

  it('a start file that cannot be written is named, and the others get the block', () => {
    fs.mkdirSync(path.join(home, '.bashrc'));
    const r = posix();
    expect(r.code).toBe(1);
    expect(r.errors).toContain('.bashrc');
    expect(files()['.profile']).toContain('# >>> ravenseat >>>');
    expect(posix({ undo: true }).code).toBe(0);
    expect(files()).toEqual({ '.bashrc': '/' });
  });

  it('the Windows edit gives PowerShell the folder by name, never in the script, and an error or no answer is an error', () => {
    const calls: { args: string[]; env: Record<string, string> }[] = [];
    const run = (answer: string) => (_file: string, args: string[], o: { env: Record<string, string> }) => (calls.push({ args, env: o.env }), answer);
    expect(editWindowsPath('add', 'C:\\Users\\J\u00f8rgen\\bin', { env: {}, run: run('added\r\n') as never })).toBe('added');
    expect(calls[0].args.join(' ')).not.toContain('J\u00f8rgen');
    expect(calls[0].env).toMatchObject({ RAVENSEAT_PATH_KEY: 'Environment', RAVENSEAT_PATH_ENTRY: 'C:\\Users\\J\u00f8rgen\\bin', RAVENSEAT_PATH_MODE: 'add' });
    expect(() => editWindowsPath('add', 'x', { env: {}, run: run('') as never })).toThrow('gave no answer');
    const denied = () => {
      throw Object.assign(new Error('Command failed'), { stderr: 'Requested registry access is not allowed.\r\nAt line:3\r\n' });
    };
    expect(() => editWindowsPath('add', 'x', { env: {}, run: denied as never })).toThrow(/^Requested registry access is not allowed\.$/);
  });
});

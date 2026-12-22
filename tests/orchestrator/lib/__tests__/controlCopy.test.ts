// =============================================================
// controlCopy.test.ts (CONTROL-FILE-DIFF-1): the copy of the gitignored control files at track start and the line diff
// receive prints. Temporary folders only, no process.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const CC = require('../../../../plugin/scripts/orchestrator/lib/controlCopy.js');
const CF = require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const json = (o: object) => `${JSON.stringify(o, null, 2)}\n`;
const SETTINGS = '.claude/settings.local.json';

describe('lib/controlCopy.js', () => {
  let top: string;
  let where: { mainTree: string; configFile: string };
  let data: string;
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(where.mainTree, name)), { recursive: true });
    fs.writeFileSync(path.join(where.mainTree, name), text);
  };
  const start = () => {
    const fp = CF.fingerprint(where);
    return { fp, kept: CC.saveCopies(fp, where, data) as string[] };
  };
  const receive = (fp: object, opts = {}) => CC.diffLines(CF.compare(fp, CF.fingerprint(where)), fp, where, data, opts) as string[];
  const copies = () => (fs.existsSync(path.join(data, 'control-copies')) ? fs.readdirSync(path.join(data, 'control-copies')) : []);

  beforeEach(() => {
    top = fs.mkdtempSync(path.join(os.tmpdir(), 'control-copy-'));
    where = { mainTree: path.join(top, 'tree'), configFile: path.join(top, 'tree', 'queue.config.json') };
    data = path.join(top, 'data');
    fs.mkdirSync(where.mainTree);
  });
  afterEach(() => fs.rmSync(top, { recursive: true, force: true }));

  it('shows the lines that changed in both files, and shares one copy per content between tracks', () => {
    put('queue.config.json', json({ baseBranch: 'main', maxConcurrent: 3 }));
    put(SETTINGS, json({ permissions: { allow: ['Bash(git status:*)'] } }));
    const { fp, kept } = start();
    expect(kept).toEqual(['queue.config.json', SETTINGS]);
    start();
    expect(copies()).toHaveLength(2);

    put('queue.config.json', json({ baseBranch: 'main', maxConcurrent: 9 }));
    put(SETTINGS, json({ permissions: { allow: ['Bash(git status:*)', 'Bash(git log:*)'] } }));
    const lines = receive(fp);
    expect(lines).toContain('  queue.config.json, lines changed since the track started:');
    expect(lines).toContain('    - 3:   "maxConcurrent": 3');
    expect(lines).toContain('    + 3:   "maxConcurrent": 9');
    expect(lines).toContain('    + 5:       "Bash(git log:*)"');
    expect(lines.join('\n')).not.toContain('baseBranch');
  });

  it('a file added or removed since the start is shown whole, capped', () => {
    put('queue.config.json', json({ a: 1 }));
    const { fp } = start();
    fs.rmSync(where.configFile);
    put('CLAUDE.local.md', Array.from({ length: 30 }, (_, i) => `rule ${i}`).join('\n'));
    const lines = receive(fp);
    expect(lines).toContain('    - 2:   "a": 1');
    expect(lines).toContain('    + 1: rule 0');
    expect(lines).toContain('    ... and 10 more');
  });

  it('never copies a file with a secret: a provider key, a secret-named value, a password in an approved command, broken JSON', () => {
    const key = ['gh', 'p_', 'a1'.repeat(18)].join('');
    const pass = 'fake-pw1';
    for (const [name, text] of [
      [SETTINGS, json({ note: key })],
      [SETTINGS, json({ env: { DB_PASSWORD: pass } })],
      [SETTINGS, json({ permissions: { allow: [`Bash(PGPASSWORD=${pass} psql:*)`] } })],
      [SETTINGS, '{ "env": '],
      ['CLAUDE.local.md', `the token is ${key}\n`],
      // REVIEW-SMALL-PACK-1 (M2): a command in a text file, alone on its line and in inline code
      ['CLAUDE.local.md', `Notes\r\nmytool --password ${pass}\r\n`],
      ['CLAUDE.local.md', `Run \`PGPASSWORD=${pass} psql\` first.\n`],
    ]) {
      put(name, text);
      expect(start().kept, text).toEqual([]);
      expect(copies()).toEqual([]);
      fs.rmSync(path.join(where.mainTree, name));
    }
  });

  it('a command continued over two lines with a backslash is read as one, so its password is found', () => {
    for (const nl of ['\n', '\r\n']) {
      put('CLAUDE.local.md', ['Run `mytool', ' --user a', ' --password', ' fake-pw1`'].join(` \\${nl}`));
      expect(start().kept, JSON.stringify(nl)).toEqual([]);
      put('CLAUDE.local.md', ['Run `mytool', ' --user a', ' --verbose`'].join(` \\${nl}`));
      expect(start().kept, JSON.stringify(nl)).toEqual(['CLAUDE.local.md']);
    }
  });

  it('a password on a line of its own is found also when the line before ends in a backslash', () => {
    for (const nl of ['\n', '\r\n']) {
      put('CLAUDE.local.md', `Run:\\${nl}PGPASSWORD=fake-pw1 psql${nl}`);
      expect(start().kept, JSON.stringify(nl)).toEqual([]);
    }
  });

  it('a text file with ordinary commands and words about secrets is still copied', () => {
    put('CLAUDE.local.md', "Don't print the token.\nRun `npm test -- --grep x` and `mytool --password-file ./pw.txt`.\nThe `--token` flag takes $TOKEN: mytool --token $TOKEN\n");
    expect(start().kept).toEqual(['CLAUDE.local.md']);
  });

  it('never prints a diff when the new text holds a secret, and says why', () => {
    put(SETTINGS, json({ env: { MODE: 'a' } }));
    const { fp } = start();
    put(SETTINGS, json({ env: { MODE: 'a', API_TOKEN: 'fake-tok1' } }));
    const text = receive(fp).join('\n');
    expect(text).toContain(`${SETTINGS}: no line diff (it holds a secret-like value`);
    expect(text).not.toContain('fake-tok1');
  });

  it('a missing or changed copy gives no diff, never a wrong one', () => {
    put('queue.config.json', json({ a: 1 }));
    const { fp } = start();
    put('queue.config.json', json({ a: 2 }));
    const copy = path.join(data, 'control-copies', copies()[0]);
    fs.writeFileSync(copy, json({ a: 2 }));
    expect(receive(fp)).toEqual([expect.stringContaining('queue.config.json: no line diff (no copy')]);
    fs.rmSync(copy);
    expect(receive(fp)).toEqual([expect.stringContaining('queue.config.json: no line diff (no copy')]);
  });

  it('failing reads and writes never throw: no copy at start, and a line that says so at receive', () => {
    put('queue.config.json', json({ a: 1 }));
    const boom = () => {
      throw new Error('EACCES');
    };
    const fp = CF.fingerprint(where);
    expect(CC.saveCopies(fp, where, data, { fs: { ...fs, writeFileSync: boom } })).toEqual([]);
    expect(CC.saveCopies(null, where, data)).toEqual([]);
    start();
    put('queue.config.json', json({ a: 2 }));
    const readFileSync = (f: string, ...rest: []) => (f === where.configFile ? boom() : fs.readFileSync(f, ...rest));
    expect(receive(fp, { fs: { ...fs, readFileSync } })).toEqual(['  queue.config.json: no line diff (the file could not be read).']);
  });

  it('prints control characters as spaces, cuts a long line, and names a change of order only', () => {
    put('CLAUDE.local.md', 'a\nb\n');
    const { fp } = start();
    put('CLAUDE.local.md', 'b\na\n');
    expect(receive(fp)[1]).toContain('only the line order');
    put('CLAUDE.local.md', `a\nb\nx\u001b[31m${'y'.repeat(300)}\n`);
    const added = receive(fp)[1];
    expect(added).not.toContain('\u001b');
    expect(added.length).toBeLessThan(180);
    expect(added.endsWith('...')).toBe(true);
  });

  it('keeps the newest copies only, and a file no copy is made for gets no line', () => {
    for (let i = 0; i < CC.KEEP + 3; i++) {
      put('CLAUDE.local.md', `version ${i}\n`);
      start();
    }
    expect(copies()).toHaveLength(CC.KEEP);
    expect(CC.diffLines([{ name: 'CLAUDE.md', change: 'changed' }], { files: {} }, where, data)).toEqual([]);
  });
});

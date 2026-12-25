// planCopy.test.ts: U-PLAN-PATH-1, a class U track's plan files from its scratchpad folder into the main tree's plans/
// (lib/planCopy.js), and the mission template line that sends them there. Temporary folders only, no process.
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const { receivePlans } = require('../../../../plugin/scripts/orchestrator/lib/planCopy.js');
const { filterClass } = require('../../../../plugin/scripts/orchestrator/missionText.js');

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

function setup({ mainPlans = true } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-copy-'));
  temporary.push(top);
  const dir = path.join(top, 'scratch', 'U-1');
  const root = path.join(top, 'main');
  fs.mkdirSync(path.join(dir, 'plans'), { recursive: true });
  fs.mkdirSync(mainPlans ? path.join(root, 'plans') : root, { recursive: true });
  const plan = (name: string, text: string) => fs.writeFileSync(path.join(dir, 'plans', name), text);
  const inMain = (name: string) => path.join(root, 'plans', name);
  const folder = path.join(top, 'data');
  const at = { id: 'U-1', folder, dir, root };
  const record = (id = 'U-1') => path.join(folder, 'plans-copied', `${id}.json`);
  return { dir, root, plan, inMain, folder, at, record };
}

describe('receivePlans', () => {
  it('copies the .md files of a class U track, and says nothing the second time', () => {
    const p = setup();
    p.plan('a.md', '# A\n');
    p.plan('notes.txt', 'x\n');
    expect(receivePlans({ cls: 'U', ...p.at })).toEqual([`PLAN: copied a.md to ${p.inMain('a.md')}.`]);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('# A\n');
    expect(fs.existsSync(p.inMain('notes.txt'))).toBe(false);
    expect(receivePlans({ cls: 'U', ...p.at })).toEqual([]);
  });

  it('never writes over a plan with other text: the line names the file that waits', () => {
    const p = setup();
    p.plan('a.md', 'new\n');
    fs.writeFileSync(p.inMain('a.md'), 'old\n');
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(lines).toEqual([`PLAN NOT COPIED: a.md (plans/a.md is there with other text). It is in ${path.join(p.dir, 'plans', 'a.md')}.`]);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('old\n');
  });

  it('a corrected report replaces this task\'s own unchanged copy, also from a later round\'s folder', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', ...p.at });
    p.plan('a.md', 'second\n');
    const [line, ...rest] = receivePlans({ cls: 'U', ...p.at });
    expect(rest).toEqual([]);
    expect(line.startsWith(`PLAN: replaced ${p.inMain('a.md')} with the corrected a.md (it was this task's own copy, unchanged; the earlier text is in `)).toBe(true);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('second\n');
    // The text a replace lets go is kept, in the file the line names.
    const kept = /the earlier text is in (.+?)\)\.$/.exec(line)![1];
    expect(path.dirname(kept)).toBe(path.join(p.dir, 'plans-replaced'));
    expect(fs.readFileSync(kept, 'utf8')).toBe('first\n');
    const round = `${p.dir}-r2`;
    fs.mkdirSync(path.join(round, 'plans'), { recursive: true });
    fs.writeFileSync(path.join(round, 'plans', 'a.md'), 'third\n');
    expect(receivePlans({ cls: 'U', ...p.at, dir: round })[0]).toMatch(/^PLAN: replaced /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('third\n');
    expect(fs.readdirSync(path.join(p.root, 'plans'))).toEqual(['a.md']); // no temporary file is left
  });

  it('a copy someone edited, another task\'s copy and a damaged record keep the file, with one PLAN NOT COPIED line', () => {
    const p = setup();
    const kept = (dir: string, text: string) => {
      const lines = receivePlans({ cls: 'U', ...p.at, id: path.basename(dir), dir });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md \(plans\/a\.md is there with other text\)/);
      expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe(text);
    };
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', ...p.at });
    p.plan('a.md', 'second\n');
    fs.writeFileSync(p.inMain('a.md'), 'first\nand a note by hand\n');
    kept(p.dir, 'first\nand a note by hand\n');
    // The first text again, so only the record decides: another task has none for it.
    fs.writeFileSync(p.inMain('a.md'), 'first\n');
    const other = path.join(path.dirname(p.dir), 'U-2');
    fs.mkdirSync(path.join(other, 'plans'), { recursive: true });
    fs.writeFileSync(path.join(other, 'plans', 'a.md'), 'from U-2\n');
    kept(other, 'first\n');
    for (const bad of ['{', 'null', '{"a.md":1}']) {
      fs.writeFileSync(p.record(), bad);
      kept(p.dir, 'first\n');
    }
  });

  it('a replace that fails keeps the earlier copy and leaves no temporary file', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', ...p.at });
    p.plan('a.md', 'second\n');
    const fsImpl = { ...fs, renameSync: () => { throw new Error('EIO'); } };
    expect(receivePlans({ cls: 'U', ...p.at, fsImpl })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(EIO\)/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
    expect(fs.readdirSync(path.join(p.root, 'plans'))).toEqual(['a.md']);
  });

  it('an earlier text that cannot be kept is not replaced', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', ...p.at });
    p.plan('a.md', 'second\n');
    fs.writeFileSync(path.join(p.dir, 'plans-replaced'), 'a file where the folder goes\n');
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
  });

  it('a plans-replaced that is a link is not followed: nothing is written behind it and the plan stays', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', ...p.at });
    p.plan('a.md', 'second\n');
    const elsewhere = path.join(path.dirname(p.root), 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(p.dir, 'plans-replaced'), 'junction'); // the type counts on Windows only
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md \(.*plans-replaced is not a plain folder/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
  });

  it('the same replace again uses the text kept before; a kept file with other text stops the replace', () => {
    const p = setup();
    const receive = (text: string) => {
      p.plan('a.md', text);
      return receivePlans({ cls: 'U', ...p.at })[0];
    };
    receive('first\n');
    const file = /the earlier text is in (.+?)\)\.$/.exec(receive('second\n'))![1];
    receive('first\n');
    expect(receive('second\n')).toContain(`the earlier text is in ${file})`);
    receive('first\n');
    fs.writeFileSync(file, 'something else\n');
    expect(receive('second\n')).toMatch(/^PLAN NOT COPIED: a\.md \(the earlier text could not be kept in /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('something else\n');
  });

  it('a record a track writes in its scratchpad never changes what receive believes it copied', () => {
    const p = setup();
    p.plan('a.md', 'new\n');
    fs.writeFileSync(p.inMain('a.md'), 'old\n');
    const forged = `${JSON.stringify({ 'a.md': createHash('sha256').update('old\n').digest('hex') })}\n`;
    const old = path.join(path.dirname(p.dir), 'plans-copied-U-1.json'); // the place before PLAN-COPY-1
    fs.writeFileSync(old, forged);
    fs.mkdirSync(path.join(p.dir, 'plans-copied'));
    fs.writeFileSync(path.join(p.dir, 'plans-copied', 'U-1.json'), forged);
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(lines).toEqual([`PLAN NOT COPIED: a.md (plans/a.md is there with other text). It is in ${path.join(p.dir, 'plans', 'a.md')}.`]);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('old\n');
    // The same text in the data folder's record does count, so the refusal above is about the place.
    fs.mkdirSync(path.dirname(p.record()), { recursive: true });
    fs.writeFileSync(p.record(), forged);
    expect(receivePlans({ cls: 'U', ...p.at })[0]).toMatch(/^PLAN: replaced /);
    expect(fs.readFileSync(old, 'utf8')).toBe(forged); // the old place is not written either
  });

  it('task x with its folder x-r2 and a task named x-r2 do not share a record', () => {
    const p = setup();
    const round = `${p.dir}-r2`; // the folder of round 2 of U-1, and of a task named U-1-r2
    fs.mkdirSync(path.join(round, 'plans'), { recursive: true });
    const inRound = (text: string) => fs.writeFileSync(path.join(round, 'plans', 'a.md'), text);
    inRound('first\n');
    expect(receivePlans({ cls: 'U', ...p.at, dir: round })[0]).toMatch(/^PLAN: copied /);
    inRound('second\n');
    expect(receivePlans({ cls: 'U', ...p.at, id: 'U-1-r2', dir: round })[0]).toMatch(/^PLAN NOT COPIED: a\.md /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
    expect(receivePlans({ cls: 'U', ...p.at, dir: round })[0]).toMatch(/^PLAN: replaced /);
    expect(fs.readdirSync(path.dirname(p.record()))).toEqual(['U-1.json']);
  });

  it('an id with a slash, dots or a space gives one record file in plans-copied, and nothing outside it', () => {
    for (const id of ['../../U-1', '..', 'a/b c']) {
      const p = setup();
      p.plan('a.md', 'first\n');
      expect(receivePlans({ cls: 'U', ...p.at, id }), id).toEqual([`PLAN: copied a.md to ${p.inMain('a.md')}.`]);
      expect(fs.readdirSync(p.folder), id).toEqual(['plans-copied']);
      const files = fs.readdirSync(path.dirname(p.record()), { withFileTypes: true });
      expect(files.map((f) => [f.name, f.isFile()]), id).toEqual([[`${encodeURIComponent(id)}.json`, true]]);
      expect(fs.readdirSync(path.dirname(p.root)).sort(), id).toEqual(['data', 'main', 'scratch']);
      p.plan('a.md', 'second\n');
      expect(receivePlans({ cls: 'U', ...p.at, id })[0], id).toMatch(/^PLAN: replaced /);
    }
  });

  // A file symlink needs a right on Windows that a test cannot count on; the fake lstat below covers it there.
  it.runIf(process.platform !== 'win32')('a real file symlink in the record\'s place is refused, and its target is unchanged', () => {
    const p = setup();
    const target = path.join(p.dir, 'forged.json');
    const forged = JSON.stringify({ 'a.md': createHash('sha256').update('old\n').digest('hex') });
    fs.writeFileSync(target, forged);
    fs.mkdirSync(path.dirname(p.record()), { recursive: true });
    fs.symlinkSync(target, p.record());
    p.plan('a.md', 'new\n');
    fs.writeFileSync(p.inMain('a.md'), 'old\n');
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(lines[0]).toMatch(/^PLAN RECORD REFUSED: .* is not a plain file/);
    expect(lines[1]).toMatch(/^PLAN NOT COPIED: a\.md /);
    expect(lines).toHaveLength(2);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('old\n');
    expect(fs.readFileSync(target, 'utf8')).toBe(forged);
    expect(fs.lstatSync(p.record()).isSymbolicLink()).toBe(true);
  });

  it('a link in the record\'s place, or as its folder, is refused with one line and its target is unchanged', () => {
    for (const asFolder of [false, true]) {
      const p = setup();
      const elsewhere = path.join(path.dirname(p.root), 'elsewhere');
      fs.mkdirSync(elsewhere);
      const link = asFolder ? path.dirname(p.record()) : p.record();
      fs.mkdirSync(path.dirname(link), { recursive: true });
      // A junction works without the symlink right on Windows; the lstat answer is the same as for a file link.
      fs.symlinkSync(elsewhere, link, 'junction');
      p.plan('a.md', 'first\n');
      const refused = `PLAN RECORD REFUSED: ${link} is not a plain ${asFolder ? 'folder' : 'file'}, so it is not read or written, and no earlier copy is replaced.`;
      expect(receivePlans({ cls: 'U', ...p.at })).toEqual([refused, `PLAN: copied a.md to ${p.inMain('a.md')}.`]);
      p.plan('a.md', 'second\n');
      const again = receivePlans({ cls: 'U', ...p.at });
      expect(again[0]).toBe(refused);
      expect(again[1]).toMatch(/^PLAN NOT COPIED: a\.md \(plans\/a\.md is there with other text\)/);
      expect(again).toHaveLength(2);
      expect(fs.readdirSync(elsewhere)).toEqual([]);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    }
  });

  it('a file link in the record\'s place is refused: the forged record behind it is not read, and it is not written', () => {
    const p = setup();
    const target = path.join(p.dir, 'forged.json');
    const forged = JSON.stringify({ 'a.md': createHash('sha256').update('old\n').digest('hex') });
    fs.writeFileSync(target, forged);
    fs.mkdirSync(path.dirname(p.record()), { recursive: true });
    // The link is told by lstat, so the test needs no symlink right: the record reads as the target, as a link does.
    fs.writeFileSync(p.record(), forged);
    const fsImpl = { ...fs, lstatSync: (f: string) => (f === p.record() ? { isFile: () => false, isDirectory: () => false } : fs.lstatSync(f)) };
    p.plan('a.md', 'new\n');
    p.plan('b.md', 'b\n');
    fs.writeFileSync(p.inMain('a.md'), 'old\n');
    const lines = receivePlans({ cls: 'U', ...p.at, fsImpl });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^PLAN RECORD REFUSED: /);
    expect(lines[1]).toMatch(/^PLAN NOT COPIED: a\.md /);
    expect(lines[2]).toMatch(/^PLAN: copied b\.md /);
    expect(fs.readFileSync(p.record(), 'utf8')).toBe(forged);
  });

  it('a record that cannot be looked at is refused, and one that cannot be written is said on the plan\'s line', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    fs.mkdirSync(path.dirname(p.record()), { recursive: true });
    const eperm =() => { throw Object.assign(new Error('EPERM: no'), { code: 'EPERM' }); };
    const noLook = { ...fs, lstatSync: (f: string) => (f === p.record() ? eperm() : fs.lstatSync(f)) };
    expect(receivePlans({ cls: 'U', ...p.at, fsImpl: noLook })[0]).toBe(
      `PLAN RECORD REFUSED: ${p.record()} could not be looked at (EPERM: no), so it is not read or written, and no earlier copy is replaced.`,
    );
    fs.rmSync(p.inMain('a.md'));
    const noWrite = { ...fs, renameSync: () => { throw new Error('EIO'); } };
    expect(receivePlans({ cls: 'U', ...p.at, fsImpl: noWrite })).toEqual([
      `PLAN: copied a.md to ${p.inMain('a.md')}. The copy could not be recorded (EIO), so a corrected version will not replace it.`,
    ]);
    expect(fs.readdirSync(path.dirname(p.record()))).toEqual([]); // no temporary file is left
  });

  it('another class, or no plans folder in the scratchpad: nothing', () => {
    const p = setup();
    p.plan('a.md', 'x\n');
    expect(receivePlans({ cls: 'K', ...p.at })).toEqual([]);
    expect(receivePlans({ cls: 'U', ...p.at, dir: path.join(p.dir, 'none') })).toEqual([]);
    expect(fs.existsSync(p.inMain('a.md'))).toBe(false);
  });

  it('a main tree without plans/ gets no new folder, and the line says where the plan is', () => {
    const p = setup({ mainPlans: false });
    p.plan('a.md', 'x\n');
    expect(receivePlans({ cls: 'U', ...p.at })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(the main tree has no plans\/ folder\)/);
    expect(fs.existsSync(path.join(p.root, 'plans'))).toBe(false);
  });

  it('a secret-looking value is redacted, and a folder named like a plan or a failed write is a line, never a throw', () => {
    const p = setup();
    const secret = 'fake-a1b2c3d4e5f6g7h8i9j0';
    p.plan('a.md', `const API_KEY = "${secret}";\n`);
    fs.mkdirSync(path.join(p.dir, 'plans', 'b.md'));
    const lines = receivePlans({ cls: 'U', ...p.at });
    expect(lines[0]).toMatch(/1 secret-looking value\(s\) redacted/);
    expect(lines[1]).toMatch(/^PLAN NOT COPIED: b\.md \(not a plain file\)/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).not.toContain(secret);
    fs.rmSync(p.inMain('a.md'));
    const fsImpl = { ...fs, writeFileSync: () => { throw new Error('ENOSPC'); } };
    expect(receivePlans({ cls: 'U', ...p.at, fsImpl })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(ENOSPC\)/);
  });
});

describe('the mission template', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/docs/mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
  it('sends a U track\'s plan files to its scratchpad folder, in the first round and in a fix round; no other class', () => {
    for (const fix of [false, true]) {
      expect(filterClass(template, 'U', { fix })).toContain('- Plan files: `<folder>/plans/<name>.md`, never `plans/` in the worktree');
      expect(filterClass(template, 'K', { fix })).not.toContain('- Plan files:');
    }
  });
});

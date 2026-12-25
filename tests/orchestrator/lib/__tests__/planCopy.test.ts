// planCopy.test.ts: U-PLAN-PATH-1, a class U track's plan files from its scratchpad folder into the main tree's plans/
// (lib/planCopy.js), and the mission template line that sends them there. Temporary folders only, no process.
import { afterAll, describe, expect, it } from 'vitest';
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
  return { dir, root, plan, inMain };
}

describe('receivePlans', () => {
  it('copies the .md files of a class U track, and says nothing the second time', () => {
    const p = setup();
    p.plan('a.md', '# A\n');
    p.plan('notes.txt', 'x\n');
    expect(receivePlans({ cls: 'U', dir: p.dir, root: p.root })).toEqual([`PLAN: copied a.md to ${p.inMain('a.md')}.`]);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('# A\n');
    expect(fs.existsSync(p.inMain('notes.txt'))).toBe(false);
    expect(receivePlans({ cls: 'U', dir: p.dir, root: p.root })).toEqual([]);
  });

  it('never writes over a plan with other text: the line names the file that waits', () => {
    const p = setup();
    p.plan('a.md', 'new\n');
    fs.writeFileSync(p.inMain('a.md'), 'old\n');
    const lines = receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    expect(lines).toEqual([`PLAN NOT COPIED: a.md (plans/a.md is there with other text). It is in ${path.join(p.dir, 'plans', 'a.md')}.`]);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('old\n');
  });

  it('a corrected report replaces this task\'s own unchanged copy, also from a later round\'s folder', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    p.plan('a.md', 'second\n');
    const [line, ...rest] = receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    expect(rest).toEqual([]);
    expect(line.startsWith(`PLAN: replaced ${p.inMain('a.md')} with the corrected a.md (it was this task's own copy, unchanged; the earlier text is in `)).toBe(true);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('second\n');
    // The record is in a folder the track can write, so the text it lets go is kept, in the file the line names.
    const kept = /the earlier text is in (.+?)\)\.$/.exec(line)![1];
    expect(path.dirname(kept)).toBe(path.join(p.dir, 'plans-replaced'));
    expect(fs.readFileSync(kept, 'utf8')).toBe('first\n');
    const round = `${p.dir}-r2`;
    fs.mkdirSync(path.join(round, 'plans'), { recursive: true });
    fs.writeFileSync(path.join(round, 'plans', 'a.md'), 'third\n');
    expect(receivePlans({ cls: 'U', dir: round, root: p.root })[0]).toMatch(/^PLAN: replaced /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('third\n');
    expect(fs.readdirSync(path.join(p.root, 'plans'))).toEqual(['a.md']); // no temporary file is left
  });

  it('a copy someone edited, another task\'s copy and a damaged record keep the file, with one PLAN NOT COPIED line', () => {
    const p = setup();
    const kept = (dir: string, text: string) => {
      const lines = receivePlans({ cls: 'U', dir, root: p.root });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md \(plans\/a\.md is there with other text\)/);
      expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe(text);
    };
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', dir: p.dir, root: p.root });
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
      fs.writeFileSync(path.join(path.dirname(p.dir), 'plans-copied-U-1.json'), bad);
      kept(p.dir, 'first\n');
    }
  });

  it('a replace that fails keeps the earlier copy and leaves no temporary file', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    p.plan('a.md', 'second\n');
    const fsImpl = { ...fs, renameSync: () => { throw new Error('EIO'); } };
    expect(receivePlans({ cls: 'U', dir: p.dir, root: p.root, fsImpl })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(EIO\)/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
    expect(fs.readdirSync(path.join(p.root, 'plans'))).toEqual(['a.md']);
  });

  it('an earlier text that cannot be kept is not replaced', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    p.plan('a.md', 'second\n');
    fs.writeFileSync(path.join(p.dir, 'plans-replaced'), 'a file where the folder goes\n');
    const lines = receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md /);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
  });

  it('a plans-replaced that is a link is not followed: nothing is written behind it and the plan stays', () => {
    const p = setup();
    p.plan('a.md', 'first\n');
    receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    p.plan('a.md', 'second\n');
    const elsewhere = path.join(path.dirname(p.root), 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(p.dir, 'plans-replaced'), 'junction'); // the type counts on Windows only
    const lines = receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^PLAN NOT COPIED: a\.md \(.*plans-replaced is not a plain folder/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).toBe('first\n');
  });

  it('the same replace again uses the text kept before; a kept file with other text stops the replace', () => {
    const p = setup();
    const receive = (text: string) => {
      p.plan('a.md', text);
      return receivePlans({ cls: 'U', dir: p.dir, root: p.root })[0];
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

  it('another class, or no plans folder in the scratchpad: nothing', () => {
    const p = setup();
    p.plan('a.md', 'x\n');
    expect(receivePlans({ cls: 'K', dir: p.dir, root: p.root })).toEqual([]);
    expect(receivePlans({ cls: 'U', dir: path.join(p.dir, 'none'), root: p.root })).toEqual([]);
    expect(fs.existsSync(p.inMain('a.md'))).toBe(false);
  });

  it('a main tree without plans/ gets no new folder, and the line says where the plan is', () => {
    const p = setup({ mainPlans: false });
    p.plan('a.md', 'x\n');
    expect(receivePlans({ cls: 'U', dir: p.dir, root: p.root })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(the main tree has no plans\/ folder\)/);
    expect(fs.existsSync(path.join(p.root, 'plans'))).toBe(false);
  });

  it('a secret-looking value is redacted, and a folder named like a plan or a failed write is a line, never a throw', () => {
    const p = setup();
    const secret = 'fake-a1b2c3d4e5f6g7h8i9j0';
    p.plan('a.md', `const API_KEY = "${secret}";\n`);
    fs.mkdirSync(path.join(p.dir, 'plans', 'b.md'));
    const lines = receivePlans({ cls: 'U', dir: p.dir, root: p.root });
    expect(lines[0]).toMatch(/1 secret-looking value\(s\) redacted/);
    expect(lines[1]).toMatch(/^PLAN NOT COPIED: b\.md \(not a plain file\)/);
    expect(fs.readFileSync(p.inMain('a.md'), 'utf8')).not.toContain(secret);
    fs.rmSync(p.inMain('a.md'));
    const fsImpl = { ...fs, writeFileSync: () => { throw new Error('ENOSPC'); } };
    expect(receivePlans({ cls: 'U', dir: p.dir, root: p.root, fsImpl })[0]).toMatch(/^PLAN NOT COPIED: a\.md \(ENOSPC\)/);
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

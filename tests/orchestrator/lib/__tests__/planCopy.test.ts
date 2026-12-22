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

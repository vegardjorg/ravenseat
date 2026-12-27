// =============================================================
// permissionSync.test.ts: the managed write of the permission rules into .claude/settings.local.json
// (lib/permissionSync.js, PERM-5).
//
// Locks: only .claude/settings.local.json and <dataFolder>/permissions-managed.json are written; only
// permissions.allow, permissions.ask and permissions.additionalDirectories change; what Ravenseat wrote is recorded and
// only that is ever removed (a missing record removes nothing); a second run writes nothing; a group switched off takes
// only its own rules; the owner's own rules, deny, ask and every other key keep their values and order; a file that does
// not parse, a list of the wrong shape, a broken record or a write error leave everything untouched (fail closed);
// the old `Bash(ravenseat <sub>:*)` hand rules are offered for adoption and taken only with adopt.
// Why: these rules decide what runs without the owner's yes. A tool that eats the owner's own rules, or leaves rules
// behind that no switch can take away, is worse than no tool.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { rulesFor } from '../../../../plugin/scripts/orchestrator/lib/permissionRules';
import * as PS from '../../../../plugin/scripts/orchestrator/lib/permissionSync';

const ON = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: false };
const rules = (sw: Record<string, boolean> = {}) => rulesFor({ switches: { ...ON, ...sw } });

const tmp: string[] = [];
const project = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'perm5-'));
  tmp.push(d);
  return { target: d, dataFolder: path.join(d, 'scripts', '.queue') };
};
afterAll(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

const local = (target: string) => path.join(target, '.claude', 'settings.local.json');
const record = (dataFolder: string) => path.join(dataFolder, 'permissions-managed.json');
const writeLocal = (target: string, value: unknown) => {
  fs.mkdirSync(path.join(target, '.claude'), { recursive: true });
  fs.writeFileSync(local(target), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const readLocal = (target: string) => JSON.parse(fs.readFileSync(local(target), 'utf8'));

/** The owner's file: own allow rules, a deny, an ask, a default mode and other keys. */
const OWNER = {
  permissions: {
    allow: ['Bash(make test)', 'Read(./docs/**)'],
    deny: ['Bash(rm -rf *)'],
    ask: ['Bash(git rebase *)'],
    defaultMode: 'acceptEdits',
  },
  statusLine: { type: 'command', command: 'my-status' },
  env: { FOO: 'bar' },
};

const HAND = [
  'Bash(ravenseat add:*)',
  'Bash(ravenseat edit:*)',
  'Bash(ravenseat resolve:*)',
  'Bash(ravenseat show:*)',
  'Bash(ravenseat receive:*)',
  'Bash(ravenseat fill:*)',
  'Bash(ravenseat merge:*)',
];

describe('permissionSync: the first write', () => {
  it('writes the rules into settings.local.json only and records them in permissions-managed.json', () => {
    const { target, dataFolder } = project();
    const r = rules();
    const out = PS.sync({ target, dataFolder, rules: r });
    expect(out.ok).toBe(true);
    expect(out.plan.file).toBe(local(target));
    expect(out.plan.first).toBe(true);
    const s = readLocal(target);
    expect(s.permissions.allow).toEqual(r.allow);
    expect(s.permissions.ask).toEqual(r.ask);
    expect(s.permissions.deny).toBeUndefined();
    expect(s.permissions.defaultMode).toBeUndefined();
    expect(Object.keys(s)).toEqual(['permissions']);
    // Nothing else: no shared settings.json, nothing beside the two files.
    expect(fs.readdirSync(path.join(target, '.claude'))).toEqual(['settings.local.json']);
    expect(fs.readdirSync(dataFolder)).toEqual(['permissions-managed.json']);
    // The record's layout is pinned: PERM-6 and the doctor row (PERM-8) read it.
    expect(JSON.parse(fs.readFileSync(record(dataFolder), 'utf8'))).toEqual({
      version: 1,
      file: '.claude/settings.local.json',
      allow: r.allow,
      ask: r.ask,
      additionalDirectories: [],
    });
    expect(fs.readFileSync(record(dataFolder), 'utf8').endsWith('}\n')).toBe(true);
  });

  it('a second run changes nothing and writes nothing', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    PS.sync({ target, dataFolder, rules: rules() });
    const before = fs.readFileSync(local(target), 'utf8');
    const beforeRecord = fs.readFileSync(record(dataFolder), 'utf8');
    const t0 = fs.statSync(local(target)).mtimeMs;
    const second = PS.sync({ target, dataFolder, rules: rules() });
    expect(second.ok).toBe(true);
    expect(second.plan.changed).toBe(false);
    expect(second.plan.first).toBe(false);
    expect(second.plan.add).toEqual({ allow: [], ask: [], additionalDirectories: [] });
    expect(second.plan.remove).toEqual({ allow: [], ask: [], additionalDirectories: [] });
    expect(second.wrote).toBe(false);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    expect(fs.readFileSync(record(dataFolder), 'utf8')).toBe(beforeRecord);
    expect(fs.statSync(local(target)).mtimeMs).toBe(t0);
  });

  it('keeps the owner entries first and in their order, and appends ours', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    PS.sync({ target, dataFolder, rules: rules() });
    const s = readLocal(target);
    expect(s.permissions.allow.slice(0, 2)).toEqual(OWNER.permissions.allow);
    expect(s.permissions.ask[0]).toBe('Bash(git rebase *)');
    expect(s.permissions.deny).toEqual(OWNER.permissions.deny);
    expect(s.permissions.defaultMode).toBe('acceptEdits');
    expect(s.statusLine).toEqual(OWNER.statusLine);
    expect(s.env).toEqual(OWNER.env);
    expect(Object.keys(s.permissions)).toEqual(['allow', 'deny', 'ask', 'defaultMode']);
  });

  it('keeps CRLF line endings when the file had them', () => {
    const { target, dataFolder } = project();
    writeLocal(target, `${JSON.stringify(OWNER, null, 2)}\n`.replace(/\n/g, '\r\n'));
    PS.sync({ target, dataFolder, rules: rules() });
    const text = fs.readFileSync(local(target), 'utf8');
    expect(text.includes('\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '').includes('\n')).toBe(false);
  });
});

// PERM-QUEUE-1: the upgrade (lib/upgradeFlow.js) runs this sync, so a setup from before gets the takeover commands' rules.
describe('permissionSync: a setup from before a rule was added', () => {
  const both = (body: string) => [`Bash(${body})`, `PowerShell(${body})`];
  const READ_NEW = [
    'ravenseat mode', 'ravenseat external', 'ravenseat external --all', 'ravenseat resolutions', 'ravenseat resolutions --unlogged',
    'ravenseat resolutions --unlogged *', 'ravenseat push-check', 'ravenseat push-check --json', 'ravenseat takeover', 'ravenseat takeover *', 'ravenseat projects', 'ravenseat projects *',
  ].flatMap(both);
  const WORK_NEW = ['ravenseat orchestrator pulse', 'ravenseat orchestrator pulse *', 'ravenseat resolutions *'].flatMap(both);

  it.each([
    [{}, [...READ_NEW, ...WORK_NEW]],
    [{ queueRead: false }, WORK_NEW],
    [{ queueWork: false }, READ_NEW],
    [{ queueRead: false, queueWork: false }, []],
  ])('with %j the sync adds exactly the new rules of the groups that are on, and removes nothing', (sw, added) => {
    const { target, dataFolder } = project();
    const now = rules(sw);
    const isNew = new Set([...READ_NEW, ...WORK_NEW]);
    writeLocal(target, OWNER);
    PS.sync({ target, dataFolder, rules: { ...now, allow: now.allow.filter((r) => !isNew.has(r)) } });
    const before = readLocal(target);
    const out = PS.sync({ target, dataFolder, rules: now });
    expect(out.ok).toBe(true);
    expect(out.plan.add.allow).toEqual([...added].sort());
    expect(out.plan.remove).toEqual({ allow: [], ask: [], additionalDirectories: [] });
    expect(readLocal(target).permissions).toEqual({ ...before.permissions, allow: [...before.permissions.allow, ...[...added].sort()] });
  });
});

describe('permissionSync: switching groups off', () => {
  it('a group off removes only its own rules; the owner rules, deny and ask stay as they were', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    PS.sync({ target, dataFolder, rules: rules() });
    const off = rules({ queueWork: false });
    const out = PS.sync({ target, dataFolder, rules: off });
    expect(out.ok).toBe(true);
    expect(out.plan.add.allow).toEqual([]);
    expect(out.plan.remove.allow).toContain('Bash(ravenseat add *)');
    expect(out.plan.remove.allow).not.toContain('Bash(ravenseat show *)');
    const s = readLocal(target);
    expect(s.permissions.allow).toEqual([...OWNER.permissions.allow, ...off.allow]);
    expect(s.permissions.ask).toEqual([...OWNER.permissions.ask, ...off.ask]);
    expect(s.permissions.deny).toEqual(OWNER.permissions.deny);
    expect(s.permissions.defaultMode).toBe('acceptEdits');
    expect(JSON.parse(fs.readFileSync(record(dataFolder), 'utf8')).allow).toEqual(off.allow);
  });

  it('the master switch off removes every rule Ravenseat wrote and nothing of the owner', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    PS.sync({ target, dataFolder, rules: rules() });
    PS.sync({ target, dataFolder, rules: rulesFor({ switches: { ...ON, enabled: false } }) });
    const s = readLocal(target);
    expect(s.permissions).toEqual(OWNER.permissions);
    expect(s.statusLine).toEqual(OWNER.statusLine);
    expect(JSON.parse(fs.readFileSync(record(dataFolder), 'utf8'))).toEqual({
      version: 1,
      file: '.claude/settings.local.json',
      allow: [],
      ask: [],
      additionalDirectories: [],
    });
  });

  it('an entry the owner wrote by hand is never recorded, so it stays when its group goes off', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: ['Bash(ravenseat show *)'], ask: ['Bash(git clean *)'] } });
    PS.sync({ target, dataFolder, rules: rules() });
    let s = readLocal(target);
    expect(s.permissions.allow.filter((x: string) => x === 'Bash(ravenseat show *)')).toHaveLength(1);
    expect(s.permissions.allow[0]).toBe('Bash(ravenseat show *)');
    const rec = JSON.parse(fs.readFileSync(record(dataFolder), 'utf8'));
    expect(rec.allow).not.toContain('Bash(ravenseat show *)');
    expect(rec.ask).not.toContain('Bash(git clean *)');
    PS.sync({ target, dataFolder, rules: rulesFor({ switches: { ...ON, enabled: false } }) });
    s = readLocal(target);
    expect(s.permissions).toEqual({ allow: ['Bash(ravenseat show *)'], ask: ['Bash(git clean *)'] });
  });

  it('no record file means nothing is removed', () => {
    const { target, dataFolder } = project();
    // Rules that look like ours, but no record says Ravenseat wrote them.
    writeLocal(target, { permissions: { allow: ['Bash(ravenseat add *)', 'Bash(make test)'], ask: ['Bash(git push --force*)'] } });
    const out = PS.sync({ target, dataFolder, rules: rulesFor({ switches: { enabled: false } }) });
    expect(out.ok).toBe(true);
    expect(out.plan.remove).toEqual({ allow: [], ask: [], additionalDirectories: [] });
    expect(readLocal(target).permissions).toEqual({ allow: ['Bash(ravenseat add *)', 'Bash(make test)'], ask: ['Bash(git push --force*)'] });
  });

  it('a forged record cannot take away an ask rule Ravenseat never writes', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: ['Bash(make test)'], ask: ['Bash(git push *)', 'Bash(git clean *)'] } });
    fs.mkdirSync(dataFolder, { recursive: true });
    fs.writeFileSync(
      record(dataFolder),
      JSON.stringify({ version: 1, file: '.claude/settings.local.json', allow: ['Bash(make test)'], ask: ['Bash(git push *)', 'Bash(git clean *)'], additionalDirectories: [] }),
    );
    const out = PS.sync({ target, dataFolder, rules: rulesFor({ switches: { enabled: false } }) });
    expect(out.ok).toBe(true);
    // git clean * is one of ours (checkpoints), so the record may take it; git push * never is, so it stays.
    expect(out.plan.remove.ask).toEqual(['Bash(git clean *)']);
    expect(readLocal(target).permissions.ask).toEqual(['Bash(git push *)']);
    // Taking an allow away only narrows: the safe direction.
    expect(out.plan.remove.allow).toEqual(['Bash(make test)']);
  });

  it('never writes deny, defaultMode or another key, even when the rules object carries them', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    const sneaky = { ...rules(), deny: ['Bash(make test)'], defaultMode: 'bypassPermissions', env: { X: '1' } };
    PS.sync({ target, dataFolder, rules: sneaky as never });
    const s = readLocal(target);
    expect(s.permissions.deny).toEqual(OWNER.permissions.deny);
    expect(s.permissions.defaultMode).toBe('acceptEdits');
    expect(s.env).toEqual(OWNER.env);
    expect(s.permissions.allow).toContain('Bash(make test)');
  });
});

describe('permissionSync: fail closed', () => {
  it('a settings file that does not parse is left untouched and nothing is recorded', () => {
    const { target, dataFolder } = project();
    const broken = '{ "permissions": { "allow": ["Bash(make test)"], }\n';
    writeLocal(target, broken);
    const out = PS.sync({ target, dataFolder, rules: rules() });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/does not parse/);
    expect(out.lines.join('\n')).toMatch(/not changed/);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(broken);
    expect(fs.existsSync(record(dataFolder))).toBe(false);
  });

  it('a permissions list of the wrong shape is left untouched', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: 'Bash(make test)' } });
    const before = fs.readFileSync(local(target), 'utf8');
    const out = PS.sync({ target, dataFolder, rules: rules() });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/permissions\.allow is not a list/);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    writeLocal(target, '[1, 2]\n');
    expect(PS.sync({ target, dataFolder, rules: rules() }).ok).toBe(false);
    expect(fs.readFileSync(local(target), 'utf8')).toBe('[1, 2]\n');
  });

  it('a record that does not parse stops the sync: Ravenseat no longer knows what it wrote', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    fs.mkdirSync(dataFolder, { recursive: true });
    fs.writeFileSync(record(dataFolder), '{ broken');
    const before = fs.readFileSync(local(target), 'utf8');
    const out = PS.sync({ target, dataFolder, rules: rules() });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/permissions-managed\.json/);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    expect(fs.readFileSync(record(dataFolder), 'utf8')).toBe('{ broken');
  });

  it('a write error on the settings file leaves it untouched, takes the record back and says why', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    const before = fs.readFileSync(local(target), 'utf8');
    const failing = {
      ...fs,
      writeFileSync: (p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (String(p).includes('settings.local.json')) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        return (fs.writeFileSync as (...a: unknown[]) => void)(p, ...rest);
      },
    };
    const out = PS.sync({ target, dataFolder, rules: rules(), fsImpl: failing });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/could not write .*settings\.local\.json.*no space left/);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    // The atomic write left no tmp file, and the record written first is taken back (there was none).
    expect(fs.readdirSync(path.join(target, '.claude'))).toEqual(['settings.local.json']);
    expect(fs.existsSync(record(dataFolder))).toBe(false);
  });

  it('a record that cannot be written stops the sync before the settings file is touched', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    const before = fs.readFileSync(local(target), 'utf8');
    // The data folder is a file, so the record can be neither read nor written.
    fs.mkdirSync(path.dirname(dataFolder), { recursive: true });
    fs.writeFileSync(dataFolder, 'not a folder');
    const out = PS.sync({ target, dataFolder, rules: rules() });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/could not (read|write)/);
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    expect(fs.readdirSync(path.join(target, '.claude'))).toEqual(['settings.local.json']);
  });

  it('dry writes nothing and still lists what it would add', () => {
    const { target, dataFolder } = project();
    writeLocal(target, OWNER);
    const before = fs.readFileSync(local(target), 'utf8');
    const out = PS.sync({ target, dataFolder, rules: rules(), dry: true });
    expect(out.ok).toBe(true);
    expect(out.wrote).toBe(false);
    expect(out.plan.add.allow).toContain('Bash(ravenseat show *)');
    expect(out.lines.join('\n')).toContain('would add');
    expect(out.lines.join('\n')).toContain('Bash(ravenseat show *)');
    expect(out.lines.join('\n')).toContain('ravenseat settings permissions');
    expect(fs.readFileSync(local(target), 'utf8')).toBe(before);
    expect(fs.existsSync(record(dataFolder))).toBe(false);
  });
});

describe('permissionSync: the old hand rules', () => {
  it('are offered for adoption and kept without adopt', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: [...HAND, 'Bash(make test)'] } });
    const out = PS.sync({ target, dataFolder, rules: rules() });
    expect(out.ok).toBe(true);
    expect(out.plan.adoptable).toEqual(HAND);
    expect(out.plan.adopted).toEqual([]);
    expect(out.lines.join('\n')).toContain('can be adopted');
    expect(out.lines.join('\n')).toContain('--adopt-permissions');
    const s = readLocal(target);
    expect(s.permissions.allow.slice(0, 8)).toEqual([...HAND, 'Bash(make test)']);
  });

  it('adopt takes them under the switches: the hand rule goes, the managed rules cover it', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: [...HAND, 'Bash(make test)'] } });
    const out = PS.sync({ target, dataFolder, rules: rules(), adopt: true });
    expect(out.plan.adopted).toEqual(HAND);
    const s = readLocal(target);
    for (const h of HAND) expect(s.permissions.allow).not.toContain(h);
    expect(s.permissions.allow[0]).toBe('Bash(make test)');
    expect(s.permissions.allow).toContain('Bash(ravenseat add *)');
    // Switching queue work off now takes add, edit ... away; show stays (queue read).
    PS.sync({ target, dataFolder, rules: rules({ queueWork: false }) });
    const after = readLocal(target).permissions.allow;
    expect(after).not.toContain('Bash(ravenseat add *)');
    expect(after).toContain('Bash(ravenseat show *)');
  });

  it('a hand rule no switched-on group covers is not adoptable and stays', () => {
    const { target, dataFolder } = project();
    writeLocal(target, { permissions: { allow: ['Bash(ravenseat add:*)', 'Bash(ravenseat show:*)', 'Bash(ravenseat tidy:*)'] } });
    const out = PS.sync({ target, dataFolder, rules: rules({ queueWork: false }), adopt: true });
    expect(out.plan.adopted).toEqual(['Bash(ravenseat show:*)']);
    const allow = readLocal(target).permissions.allow;
    expect(allow.slice(0, 2)).toEqual(['Bash(ravenseat add:*)', 'Bash(ravenseat tidy:*)']);
  });
});

describe('permissionSync: the switches', () => {
  it('queue.json wins over queue.config.json, field by field; only true turns a group on', () => {
    const cfg = { permissions: { enabled: true, queueRead: true, queueWork: true, tests: false } };
    expect(PS.switchesFor(cfg, { permissions: { queueWork: false } })).toEqual({ enabled: true, queueRead: true, queueWork: false, tests: false });
    expect(PS.switchesFor(cfg, null)).toEqual(cfg.permissions);
    expect(PS.switchesFor({}, { permissions: 'odd' })).toEqual({});
  });
});

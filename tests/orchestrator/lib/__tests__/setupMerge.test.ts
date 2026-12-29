// =============================================================
// setupMerge.test.ts: `ravenseat setup --update`, the three-way update of the project's copies (lib/setupMerge.js).
//
// Locks: a copy nobody edited follows the plugin, a copy with only the owner's edits stays, edits on both sides in
// different places merge, edits in the same place give a conflict that leaves the copy untouched and saves the merge
// with markers in the data folder, and a copy with no recorded base is never touched (it cannot be told apart).
// Why: before this the owner could only choose between losing their edits (--overwrite) and keeping an old mission
// template that every agent is briefed from.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLUGIN_ROOT, setupProject, syncPermissions } from '../../../../plugin/scripts/orchestrator/setup.mjs';

const require = createRequire(import.meta.url);
const SM = require('../../../../plugin/scripts/orchestrator/lib/setupMerge.js');

describe('the three-way decision', () => {
  const up = 'one\ntwo\nthree\nfour\nfive\n';
  it('the plain cases', () => {
    expect(SM.threeWay({ local: null, base: null, upstream: up }).action).toBe('copy');
    expect(SM.threeWay({ local: up.replace(/\n/g, '\r\n'), base: null, upstream: up }).action).toBe('same');
    expect(SM.threeWay({ local: 'x\n', base: null, upstream: up }).action).toBe('no-base');
    expect(SM.threeWay({ local: 'old\n', base: 'old\n', upstream: up })).toEqual({ action: 'update', text: up });
    expect(SM.threeWay({ local: 'mine\n', base: up, upstream: up }).action).toBe('own-edits');
  });

  it('edits in different places merge; edits in the same place conflict, with markers', () => {
    const base = 'ONE\ntwo\nthree\nfour\nfive\n';
    const local = 'ONE\ntwo\nthree\nfour\nfive\nmy own line\n';
    const merged = SM.threeWay({ local, base, upstream: up });
    expect(merged.action).toBe('merged');
    expect(merged.text).toBe('one\ntwo\nthree\nfour\nfive\nmy own line\n');
    const clash = SM.threeWay({ local: 'MINE\ntwo\nthree\nfour\nfive\n', base, upstream: up });
    expect(clash.action).toBe('conflict');
    expect(clash.text).toContain('<<<<<<< your copy');
    expect(clash.text).toContain('>>>>>>> plugin');
  });
});

describe('setup --update in a project', () => {
  let target: string;
  const saved = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-merge-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    fs.rmSync(target, { recursive: true, force: true });
    if (saved === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = saved;
  });
  const copy = () => path.join(target, 'CLAUDE.queue.md');
  const base = () => path.join(target, 'scripts', '.queue', 'setup-base', 'CLAUDE.queue.md');
  const plugin = () => fs.readFileSync(path.join(PLUGIN_ROOT, 'CLAUDE.queue.md'), 'utf8');

  // Owner decision 2026-11-12: the import stays (doctor shows Ravenseat's share of the instructions instead); once only.
  it('--claude-md adds the @CLAUDE.queue.md import once, after the text already there', () => {
    fs.writeFileSync(path.join(target, 'CLAUDE.md'), 'My rules');
    setupProject({ target, claudeMd: true });
    setupProject({ target, claudeMd: true });
    expect(fs.readFileSync(path.join(target, 'CLAUDE.md'), 'utf8')).toBe('My rules\n\n@CLAUDE.queue.md\n');
  });

  // TTM-1: Claude Code reads AGENTS.md only while no CLAUDE file exists, so the first CLAUDE file setup writes imports it.
  it('--claude-md in a project with only AGENTS.md also imports @AGENTS.md, so it keeps loading', () => {
    fs.writeFileSync(path.join(target, 'AGENTS.md'), 'Agent rules\n');
    const notes = setupProject({ target, claudeMd: true }).notes.join(' | ');
    expect(fs.readFileSync(path.join(target, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n@CLAUDE.queue.md\n');
    expect(notes).toContain('@AGENTS.md');
    setupProject({ target, claudeMd: true });
    expect(fs.readFileSync(path.join(target, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n@CLAUDE.queue.md\n');
  });

  it('--claude-md local with only AGENTS.md also imports @AGENTS.md; an existing CLAUDE.md is left as the owner chose', () => {
    fs.writeFileSync(path.join(target, 'AGENTS.md'), 'Agent rules\n');
    setupProject({ target, claudeMd: 'local' });
    expect(fs.readFileSync(path.join(target, 'CLAUDE.local.md'), 'utf8')).toBe('@AGENTS.md\n@CLAUDE.queue.md\n');
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-merge-'));
    try {
      fs.writeFileSync(path.join(other, 'AGENTS.md'), 'Agent rules\n');
      fs.writeFileSync(path.join(other, 'CLAUDE.md'), 'My rules');
      setupProject({ target: other, claudeMd: true });
      expect(fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8')).toBe('My rules\n\n@CLAUDE.queue.md\n');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('the first setup records the base of every copy', () => {
    setupProject({ target });
    expect(fs.readFileSync(base(), 'utf8')).toBe(plugin());
  });

  it('an unedited old copy follows the plugin, and an edited one keeps the edit', () => {
    setupProject({ target });
    // An older plugin version wrote this copy, and the owner never touched it.
    fs.writeFileSync(copy(), 'old text\n');
    fs.writeFileSync(base(), 'old text\n');
    let log = setupProject({ target, update: true });
    expect(log.updated).toContain('CLAUDE.queue.md');
    expect(fs.readFileSync(copy(), 'utf8')).toBe(plugin());
    // Now the owner adds a line at the end; the plugin is unchanged, so the copy stays as the owner left it.
    fs.appendFileSync(copy(), '\nOur own rule.\n');
    log = setupProject({ target, update: true });
    expect(log.ownEdits).toContain('CLAUDE.queue.md');
    expect(fs.readFileSync(copy(), 'utf8')).toContain('Our own rule.');
  });

  it('a conflict leaves the copy untouched and saves the merge with markers in the data folder', () => {
    setupProject({ target });
    const first = plugin().split('\n')[0];
    fs.writeFileSync(base(), plugin().replace(first, 'BASE TITLE'));
    fs.writeFileSync(copy(), plugin().replace(first, 'MY TITLE'));
    const before = fs.readFileSync(copy(), 'utf8');
    const log = setupProject({ target, update: true });
    expect(log.conflicts).toEqual(['CLAUDE.queue.md']);
    expect(fs.readFileSync(copy(), 'utf8')).toBe(before);
    const saved = fs.readFileSync(path.join(target, 'scripts', '.queue', 'setup-merge', 'CLAUDE.queue.md'), 'utf8');
    expect(saved).toContain('MY TITLE');
    expect(saved).toContain('<<<<<<< your copy');
    // The base is not moved on: the next --update meets the same conflict until the owner resolves it.
    expect(fs.readFileSync(base(), 'utf8')).toContain('BASE TITLE');
  });

  // SCAN-SETUP-1 (H2): the base stayed where it was after the owner had resolved a conflict, so it came back at every update.
  describe('a resolved conflict', () => {
    const lines = () => plugin().split('\n');
    const saved = () => path.join(target, 'scripts', '.queue', 'setup-merge', 'CLAUDE.queue.md');
    const mine = () => ['MY TITLE', ...lines().slice(1)].join('\n');
    const update = (o = {}) => setupProject({ target, update: true, ...o });
    beforeEach(() => {
      setupProject({ target });
      fs.writeFileSync(base(), ['BASE TITLE', ...lines().slice(1)].join('\n'));
      fs.writeFileSync(copy(), mine());
      expect(update().conflicts).toEqual(['CLAUDE.queue.md']);
    });

    it.each([
      ['both lines kept', () => `MY TITLE\n${plugin()}`],
      ['the own line kept, so the copy is as it was', () => mine()],
    ])('%s: it does not come back, and the text stays', (_name, resolve) => {
      const text = resolve();
      fs.writeFileSync(saved(), text);
      fs.copyFileSync(saved(), copy());
      expect(update({ dry: true }).conflicts).toEqual([]);
      expect(fs.readFileSync(base(), 'utf8')).toContain('BASE TITLE');
      for (let run = 0; run < 2; run++) expect(update()).toMatchObject({ conflicts: [], ownEdits: ['CLAUDE.queue.md'] });
      expect(fs.readFileSync(copy(), 'utf8')).toBe(text);
      expect(fs.readFileSync(base(), 'utf8')).toBe(plugin());
    });

    it('not resolved, or markers left in the copy: the base does not move, and the conflict is said again', () => {
      expect(update().conflicts).toEqual(['CLAUDE.queue.md']);
      fs.copyFileSync(saved(), copy());
      expect(update().conflicts).toEqual(['CLAUDE.queue.md']);
      expect(fs.readFileSync(base(), 'utf8')).toContain('BASE TITLE');
    });

    it('resolved, and the plugin has changed again since: that change is still merged in', () => {
      const now = plugin().replace(/\r\n/g, '\n'); // a merge is written with LF
      const older = now.replace(/\n[^\n]*\n$/, '\nan older last line\n');
      expect(older).not.toBe(now);
      SM.writeConflict(path.join(target, 'scripts', '.queue'),'CLAUDE.queue.md', { merge: 'x', local: mine(), upstream: older });
      const resolved = `MY TITLE\n${older}`;
      fs.writeFileSync(copy(), resolved);
      expect(update()).toMatchObject({ conflicts: [], merged: ['CLAUDE.queue.md'] });
      expect(fs.readFileSync(copy(), 'utf8')).toBe(`MY TITLE\n${now}`);
    });
  });

  it('queue.config.json is never merged and gets no base', () => {
    setupProject({ target });
    const cfg = path.join(target, 'queue.config.json');
    fs.writeFileSync(cfg, '{"baseBranch":"mine"}\n');
    setupProject({ target, update: true });
    expect(fs.readFileSync(cfg, 'utf8')).toBe('{"baseBranch":"mine"}\n');
    expect(fs.existsSync(path.join(target, 'scripts', '.queue', 'setup-base', 'queue.config.json'))).toBe(false);
  });

  it('the command line: --update says what it did, and refuses --overwrite with it', () => {
    setupProject({ target });
    fs.writeFileSync(copy(), 'old text\n');
    fs.writeFileSync(base(), 'old text\n');
    const SETUP = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'setup.mjs');
    const env = { ...process.env } as NodeJS.ProcessEnv;
    delete env.QUEUE_FOLDER;
    const r = spawnSync(process.execPath, [SETUP, '--update', '--target', target], { encoding: 'utf8', env });
    expect(r.stdout).toContain('updated (you had not edited them): CLAUDE.queue.md');
    const both = spawnSync(process.execPath, [SETUP, '--update', '--overwrite', '--target', target], { encoding: 'utf8', env });
    expect(both.status).toBe(2);
  });

  // IN-21 #1: a plain setup (--settings, the step after a plugin update) and --record bring an unedited copy up to the
  // plugin's text, so the always-loaded CLAUDE.queue.md does not keep old rules until the owner finds --update.
  it('plain setup updates an unedited old copy and says so; the base moves on', () => {
    setupProject({ target });
    fs.writeFileSync(copy(), 'old text\n');
    fs.writeFileSync(base(), 'old text\n');
    const log = setupProject({ target, settings: true });
    expect(log.refreshed).toEqual(['CLAUDE.queue.md']);
    expect(fs.readFileSync(copy(), 'utf8')).toBe(plugin());
    expect(fs.readFileSync(base(), 'utf8')).toBe(plugin());
  });

  it('plain setup never touches an edited copy, and names it', () => {
    setupProject({ target });
    fs.writeFileSync(base(), 'old text\n');
    fs.writeFileSync(copy(), 'old text\nOur own rule.\n');
    const log = setupProject({ target });
    expect(log.refreshed).toEqual([]);
    expect(log.edited).toEqual(['CLAUDE.queue.md']);
    expect(fs.readFileSync(copy(), 'utf8')).toBe('old text\nOur own rule.\n');
    expect(fs.readFileSync(base(), 'utf8')).toBe('old text\n');
  });

  it('plain setup treats a copy without a recorded base as edited', () => {
    setupProject({ target });
    fs.writeFileSync(copy(), 'from before bases were kept\n');
    fs.rmSync(base());
    const log = setupProject({ target });
    expect(log.edited).toEqual(['CLAUDE.queue.md']);
    expect(fs.readFileSync(copy(), 'utf8')).toBe('from before bases were kept\n');
    expect(fs.existsSync(base())).toBe(false);
  });

  it('plain setup --dry names the unedited copy and writes nothing', () => {
    setupProject({ target });
    fs.writeFileSync(copy(), 'old text\n');
    fs.writeFileSync(base(), 'old text\n');
    const log = setupProject({ target, dry: true });
    expect(log.refreshed).toEqual(['CLAUDE.queue.md']);
    expect(fs.readFileSync(copy(), 'utf8')).toBe('old text\n');
    expect(fs.readFileSync(base(), 'utf8')).toBe('old text\n');
  });

  it('the command line: plain setup and --record say one line per updated copy and name the edited ones', () => {
    setupProject({ target });
    const SETUP = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'setup.mjs');
    const env = { ...process.env } as NodeJS.ProcessEnv;
    delete env.QUEUE_FOLDER;
    // SETUP-SRC-2: the mission template is the one doc setup still copies; it stands in for the edited copy.
    const queueMd = path.join(target, 'docs', 'queue', 'mission-template.md');
    const queueBase = path.join(target, 'scripts', '.queue', 'setup-base', 'docs', 'queue', 'mission-template.md');
    for (const args of [['--dry'], ['--record']]) {
      fs.writeFileSync(copy(), 'old text\n');
      fs.writeFileSync(base(), 'old text\n');
      fs.writeFileSync(queueBase, 'old queue\n');
      fs.writeFileSync(queueMd, 'old queue\nmine\n');
      const r = spawnSync(process.execPath, [SETUP, ...args, '--target', target], { encoding: 'utf8', env });
      expect(r.stdout).toMatch(/updated CLAUDE\.queue\.md \(you had not edited it/);
      expect(r.stdout).toContain('docs/queue/mission-template.md');
      expect(r.stdout).toContain('ravenseat setup --update --dry');
      expect(fs.readFileSync(queueMd, 'utf8')).toBe('old queue\nmine\n');
    }
    // --record wrote the unedited copy; the dry run before it did not.
    expect(fs.readFileSync(copy(), 'utf8')).toBe(plugin());
  });

  it('a copy without a recorded base is never touched by --update, and --dry writes nothing', () => {
    setupProject({ target });
    fs.writeFileSync(copy(), 'from before bases were kept\n');
    fs.rmSync(base());
    let log = setupProject({ target, update: true, dry: true });
    expect(log.noBase).toContain('CLAUDE.queue.md');
    log = setupProject({ target, update: true });
    expect(fs.readFileSync(copy(), 'utf8')).toBe('from before bases were kept\n');
    // A dry run of an update that would apply writes nothing either.
    fs.writeFileSync(base(), 'from before bases were kept\n');
    log = setupProject({ target, update: true, dry: true });
    expect(log.updated).toContain('CLAUDE.queue.md');
    expect(fs.readFileSync(copy(), 'utf8')).toBe('from before bases were kept\n');
  });
});

// PERM-5: --settings (plain and local) also writes the managed permission rules into .claude/settings.local.json
// (lib/permissionSync.js), from the Permission prompts switches. --dry prints them and writes nothing; the old
// `Bash(ravenseat <sub>:*)` hand rules are offered for adoption and taken only with --adopt-permissions.
describe('setup --settings and the managed permission rules', () => {
  let target: string;
  const saved = process.env.QUEUE_FOLDER;
  beforeEach(() => {
    target = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-perm-'));
    delete process.env.QUEUE_FOLDER;
  });
  afterEach(() => {
    fs.rmSync(target, { recursive: true, force: true });
    if (saved === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = saved;
  });
  const SETUP = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'setup.mjs');
  const env = () => {
    const e = { ...process.env } as NodeJS.ProcessEnv;
    delete e.QUEUE_FOLDER;
    return e;
  };
  const local = () => path.join(target, '.claude', 'settings.local.json');
  const managed = () => path.join(target, 'scripts', '.queue', 'permissions-managed.json');
  const HAND = ['add', 'edit', 'resolve', 'show', 'receive', 'fill', 'merge'].map((s) => `Bash(ravenseat ${s}:*)`);
  const withHandRules = () => {
    fs.mkdirSync(path.join(target, '.claude'), { recursive: true });
    fs.writeFileSync(local(), `${JSON.stringify({ permissions: { allow: HAND } }, null, 2)}\n`);
    return fs.readFileSync(local(), 'utf8');
  };

  it('--settings local --dry prints the rules it would add and the hand rules it can adopt, and writes nothing', () => {
    setupProject({ target });
    const before = withHandRules();
    const log = setupProject({ target, settings: 'local', dry: true });
    const text = log.notes.join('\n');
    expect(text).toContain('would add');
    expect(text).toContain('Bash(ravenseat show *)');
    expect(text).toContain('PowerShell(git commit *)');
    expect(text).toContain('ravenseat settings permissions');
    expect(text).toContain('can be adopted');
    for (const h of HAND) expect(text).toContain(h);
    expect(fs.readFileSync(local(), 'utf8')).toBe(before);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('the command line: --settings local --dry prints the lists and writes nothing', () => {
    setupProject({ target });
    const before = withHandRules();
    const r = spawnSync(process.execPath, [SETUP, '--settings', 'local', '--dry', '--target', target], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('would add');
    expect(r.stdout).toContain('Bash(ravenseat show *)');
    expect(r.stdout).toContain('can be adopted');
    expect(r.stdout).toContain('Bash(ravenseat merge:*)');
    expect(fs.readFileSync(local(), 'utf8')).toBe(before);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('plain --settings writes the rules to settings.local.json, never to the shared settings.json', () => {
    setupProject({ target });
    const log = setupProject({ target, settings: true });
    expect(log.permissions.ok).toBe(true);
    const allow = JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow;
    expect(allow).toContain('Bash(ravenseat show *)');
    const shared = path.join(target, '.claude', 'settings.json');
    // HOOK-FAILCLOSED-1: the shared file carries only the shipped deny rules (settings.queue.json), never an allow rule.
    if (fs.existsSync(shared)) expect(Object.keys(JSON.parse(fs.readFileSync(shared, 'utf8')).permissions ?? {})).toEqual(['deny']);
    expect(JSON.parse(fs.readFileSync(managed(), 'utf8')).allow).toEqual(allow);
  });

  it('the switches in queue.json decide: the master off writes no rule', () => {
    setupProject({ target });
    fs.writeFileSync(path.join(target, 'scripts', '.queue', 'queue.json'), '{"tasks":[],"permissions":{"enabled":false}}\n');
    const log = setupProject({ target, settings: 'local' });
    expect(log.permissions.ok).toBe(true);
    const s = JSON.parse(fs.readFileSync(local(), 'utf8'));
    expect(s.permissions?.allow ?? []).toEqual([]);
  });

  it('--adopt-permissions takes the hand rules under the switches; without it they stay', () => {
    setupProject({ target });
    withHandRules();
    setupProject({ target, settings: 'local' });
    expect(JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow.slice(0, 7)).toEqual(HAND);
    const log = setupProject({ target, settings: 'local', adoptPermissions: true });
    expect(log.notes.join('\n')).toContain('adopted');
    const allow = JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow;
    for (const h of HAND) expect(allow).not.toContain(h);
    expect(allow).toContain('Bash(ravenseat merge *)');
  });

  it('the command line: a settings.local.json that does not parse is left untouched and setup exits 1 with the reason', () => {
    setupProject({ target });
    fs.mkdirSync(path.join(target, '.claude'), { recursive: true });
    const broken = '{ "permissions": { "allow": [ }\n';
    fs.writeFileSync(local(), broken);
    const r = spawnSync(process.execPath, [SETUP, '--settings', 'local', '--target', target], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toMatch(/settings\.local\.json.*does not parse/);
    expect(fs.readFileSync(local(), 'utf8')).toBe(broken);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('the command line: a queue.json that does not parse stops the sync: exit 1, settings.local.json untouched', () => {
    setupProject({ target });
    withHandRules();
    fs.writeFileSync(path.join(target, 'scripts', '.queue', 'queue.json'), '{"tasks":[,\n');
    const r = spawnSync(process.execPath, [SETUP, '--settings', 'local', '--target', target], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/permission rules not written: queue\.json .*could not be read/);
    // Step 6 may still add its keys (status line, the shipped deny rules); the allow rules stay exactly the owner's.
    expect(JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow).toEqual(HAND);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('a queue.config.json that does not parse fails closed: no rule from the default switches, exit 1 on the command line', () => {
    setupProject({ target });
    const cfg = path.join(target, 'queue.config.json');
    expect(fs.existsSync(cfg)).toBe(true);
    fs.writeFileSync(cfg, '{ "permissions": { "enabled": false, }\n');
    withHandRules();
    const log = setupProject({ target, settings: 'local' });
    expect(log.permissions.ok).toBe(false);
    expect(log.permissions.error).toMatch(/queue\.config\.json does not parse/);
    // The allow rules stay exactly the owner's (step 6 may add the shipped deny rules).
    expect(JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow).toEqual(HAND);
    expect(fs.existsSync(managed())).toBe(false);
    const r = spawnSync(process.execPath, [SETUP, '--settings', 'local', '--target', target], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/permission rules not written: .*queue\.config\.json does not parse/);
    expect(JSON.parse(fs.readFileSync(local(), 'utf8')).permissions.allow).toEqual(HAND);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('syncPermissions refuses a config that carries configError, also with a data folder laid over it', () => {
    const config = { permissions: {} };
    Object.defineProperty(config, 'configError', { value: { file: 'queue.config.json', message: 'Unexpected token', line: 3, column: 1 }, enumerable: false });
    const out = syncPermissions(target, { dataDir: path.join(target, 'scripts', '.queue'), config });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('queue.config.json does not parse at line 3 (Unexpected token)');
    expect(fs.existsSync(local())).toBe(false);
    expect(fs.existsSync(managed())).toBe(false);
  });

  it('the command line: --adopt-permissions without --settings is refused', () => {
    const r = spawnSync(process.execPath, [SETUP, '--adopt-permissions', '--target', target], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--settings');
  });
});

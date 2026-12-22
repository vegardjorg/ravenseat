// =============================================================
// codexSetupApply.test.ts: `ravenseat setup --client codex [--apply]` (lib/clients/codex/setupApply.js, CODEX-HOST-SETUP-1).
//
// The dry run (the default) prints the hook entries it would add and writes nothing; an apply needs --apply, merges into
// the user's hook file and keeps every entry the user wrote; it keeps a backup, and undo puts the old file back byte for
// byte. A file that does not parse, a link and a file changed since the apply are refused (fail closed, nothing written).
// Temp folders only: no process, no network, no real Codex.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const SA = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupApply.js');
const { buildHookPlan, PLAN_EVENTS } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const { HOOKS } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/facts.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const ID = '2026-12-19T12-00-00-000Z';
const POSIX_PLAN = () =>
  buildHookPlan({ node: '/usr/bin/node', bridge: '/opt/rs/bridge.cjs', policy: '/opt/rs/policy.js', platform: 'linux' });
const COMMAND = POSIX_PLAN().hooks.PreToolUse[0].hooks[0].command;

/** The project's data folder, relative to the project (as queueConfig dataFolder() gives it). */
const DATA = '.queue';
let tmp = '';
let home = '';
let project = '';
let backupRoot = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-setup-'));
  home = path.join(tmp, 'codex-home');
  project = path.join(tmp, 'project');
  backupRoot = SA.backupRootOf(path.join(project, DATA));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const hookFile = () => path.join(home, HOOKS.file);
const writeHooks = (value: unknown) => {
  fs.mkdirSync(home, { recursive: true });
  const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 4)}\n`;
  fs.writeFileSync(hookFile(), text);
  return fs.readFileSync(hookFile());
};
/** Every file under dir with its bytes (base64), for a before/after compare. */
function snapshot(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (e.isDirectory()) Object.assign(out, { [`${rel}/`]: '' }, snapshot(full, base));
    else out[rel] = fs.readFileSync(full).toString('base64');
  }
  return out;
}
/** The user's own entries: a PreToolUse hook of theirs, an event Ravenseat does not register, and a key of their own. */
const USER = {
  note: 'mine',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-lint --fast', timeout: 3 }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: 'my-log end' }] }],
  },
};

describe('the dry run (default)', () => {
  it('prints the hook entries it would add and writes nothing', () => {
    const before = writeHooks(USER);
    const snap = snapshot(tmp);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, now: NOW });
    expect(r.applied).toBe(false);
    expect(r.added.map((a: { event: string }) => a.event)).toEqual([...PLAN_EVENTS]);
    expect(r.added.every((a: { command: string }) => a.command === COMMAND)).toBe(true);
    expect(snapshot(tmp)).toEqual(snap);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
  });

  it('the cli without --apply lists every entry and writes nothing, also when no Codex folder exists yet', () => {
    const lines: string[] = [];
    const code = SA.cli({ args: ['--client', 'codex'], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`), now: NOW, plan: POSIX_PLAN(), policyReady: () => true });
    expect(code).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
    const text = lines.join('\n');
    expect(text).toMatch(/NOT VERIFIED/);
    for (const event of PLAN_EVENTS) expect(text).toContain(`  ${event}: ${COMMAND}`);
    expect(text).toMatch(/Nothing written\. Add --apply/);
  });
});

describe('an apply', () => {
  it('merges into an existing config and keeps the user entries', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.applied).toBe(true);
    const after = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    expect(after.note).toBe('mine');
    expect(after.hooks.SessionEnd).toEqual(USER.hooks.SessionEnd);
    expect(after.hooks.PreToolUse[0]).toEqual(USER.hooks.PreToolUse[0]);
    expect(after.hooks.PreToolUse).toHaveLength(2);
    for (const event of PLAN_EVENTS) expect(after.hooks[event].at(-1)).toEqual(POSIX_PLAN().hooks[event][0]);
  });

  it('a second apply adds nothing and writes nothing (no double entries)', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW + 1000 });
    expect(r.added).toEqual([]);
    expect(r.applied).toBe(false);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('keeps a backup, and undo restores the old file byte for byte', () => {
    const before = writeHooks(`﻿${JSON.stringify(USER)}\r\n`);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.id).toBe(ID);
    expect(fs.readFileSync(path.join(r.backup, 'previous')).equals(before)).toBe(true);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(false);
    const dry = SA.undoApply({ home, backupRoot, id: ID });
    expect(dry).toMatchObject({ applied: false, restores: true });
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(false);
    expect(SA.undoApply({ home, backupRoot, id: ID, apply: true }).applied).toBe(true);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/undone already/);
  });

  it('undo of an apply that made a new file removes it', () => {
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(fs.existsSync(hookFile())).toBe(true);
    expect(SA.undoApply({ home, backupRoot, id: ID, apply: true })).toMatchObject({ applied: true, removes: true });
    expect(fs.existsSync(hookFile())).toBe(false);
  });

  it('the cli applies only with --apply and prints the undo line', () => {
    writeHooks(USER);
    const lines: string[] = [];
    const o = { pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`), now: NOW, plan: POSIX_PLAN(), policyReady: () => true };
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--apply'] })).toBe(0);
    expect(lines.join('\n')).toContain(`Undo: ravenseat setup --client codex --undo ${ID} --apply`);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks.PreToolUse).toHaveLength(2);
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--undo', ID, '--apply'] })).toBe(0);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8'))).toEqual(USER);
  });
});

describe('never: a write without --apply, or an apply that removes a user entry', () => {
  it('--apply with --dry, and --undo without --apply, write nothing', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const o = { pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: () => {}, err: () => {}, now: NOW + 5000, plan: POSIX_PLAN(), policyReady: () => true };
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--apply', '--dry'] })).toBe(0);
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--undo', ID] })).toBe(0);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('the cli refuses --apply while the bridge cannot load the policy, and writes nothing', () => {
    writeHooks(USER);
    const snap = snapshot(tmp);
    const errs: string[] = [];
    const code = SA.cli({ args: ['--client', 'codex', '--apply'], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: () => {}, err: (l: string) => errs.push(l), now: NOW, plan: POSIX_PLAN() });
    expect(code).toBe(1);
    expect(errs.join('\n')).toMatch(/policy host/);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('the merge never drops or changes a user entry, also when the user already has a Ravenseat-like group', () => {
    const own = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine', timeout: 1 }, { type: 'command', command: COMMAND, timeout: 99 }] }] } };
    const { merged, added } = SA.mergeHooks(own, POSIX_PLAN().hooks);
    expect(merged.hooks.Stop).toEqual(own.hooks.Stop);
    expect(added.some((a: { event: string }) => a.event === 'Stop')).toBe(false);
    expect(added).toHaveLength(PLAN_EVENTS.length - 1);
  });

  it('a user group with the same command but a narrower matcher does not count as covered; one that matches all does', () => {
    const withMatcher = (matcher: string) => ({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command: COMMAND }] }] } });
    const adds = (config: object) => SA.mergeHooks(config, POSIX_PLAN().hooks).added.some((a: { event: string }) => a.event === 'PreToolUse');
    expect(adds(withMatcher('Bash'))).toBe(true);
    expect(adds(withMatcher('*'))).toBe(false);
    expect(adds(withMatcher(''))).toBe(false);
  });

  it('an apply with an id that has a backup already, and an undo with no record or no backup copy, change nothing', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    writeHooks({ note: 'changed' });
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/backup with this id exists already/);
    expect(() => SA.undoApply({ home, backupRoot, id: '2026-01-01T00-00-00-000Z', apply: true })).toThrow(/No apply record/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/changed since the apply/);
    writeHooks(USER);
    fs.rmSync(path.join(backupRoot, ID), { recursive: true });
    const again = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(again.backup).toBe(r.backup);
    const applied = fs.readFileSync(hookFile());
    fs.writeFileSync(path.join(again.backup, 'previous'), 'planted');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/does not match its record/);
    fs.rmSync(path.join(again.backup, 'previous'));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/backup copy is missing/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  /** A one-entry plan whose command runs `on(n)` the n-th time it is written as JSON: 1 is the hook file, 2 the record. */
  const planThat = (on: (n: number) => void) => {
    let n = 0;
    const command = { toJSON: () => (on(++n), 'rs-hook') };
    return { hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } };
  };

  it('a hook file that changes between the read and the write is left as it is', () => {
    writeHooks(USER);
    const plan = planThat((n) => {
      if (n === 1) writeHooks({ note: 'saved by the user meanwhile' });
    });
    expect(() => SA.applyHooks({ plan, home, backupRoot, apply: true, now: NOW })).toThrow(/changed while setup ran, so nothing was written/);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8'))).toEqual({ note: 'saved by the user meanwhile' });
    expect(fs.readdirSync(home)).toEqual([HOOKS.file]);
  });

  it.each([true, false])('a record that cannot be written puts the old hook file back (a file before: %s)', (existed) => {
    const before = existed ? writeHooks(USER) : null;
    let written = false;
    const plan = planThat((n) => {
      if (n !== 2) return;
      written = fs.readFileSync(hookFile(), 'utf8').includes('rs-hook');
      throw new Error('disk full');
    });
    expect(() => SA.applyHooks({ plan, home, backupRoot, apply: true, now: NOW })).toThrow(/the old hook file was put back: disk full/);
    expect(written).toBe(true);
    expect(fs.existsSync(hookFile())).toBe(existed);
    if (before) expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(fs.existsSync(path.join(backupRoot, ID, SA.RECORD_FILE))).toBe(false);
  });

  it.each(['previous', 'apply.json'])('undo refuses a link as %s inside the backup folder', (name) => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.rmSync(path.join(r.backup, name));
    junction(path.join(tmp, 'elsewhere-file'), path.join(r.backup, name));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(`no plain file as ${name}`);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it('the cli: --undo without an id or with a flag as the id is refused, the undo dry run says so, and a call without the project is refused', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const run = (args: string[], over: object = {}) => {
      const lines: string[] = [];
      const code = SA.cli({ args: ['--client', 'codex', ...args], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), now: NOW, plan: POSIX_PLAN(), policyReady: () => true, ...over });
      return { code, text: lines.join('\n') };
    };
    for (const args of [['--undo'], ['--undo', '--apply']]) expect(run(args)).toMatchObject({ code: 1, text: expect.stringContaining('An apply id') });
    const dry = run(['--undo', ID]);
    expect(dry.code).toBe(0);
    expect(dry.text).toMatch(/^\[DRY\] restore the earlier hook file: /);
    expect(dry.text).toContain('Nothing changed. Add --apply to undo.');
    for (const over of [{ projectRoot: undefined }, { dataFolder: undefined }]) expect(run([], over)).toMatchObject({ code: 1, text: expect.stringContaining('its data folder are required') });
    expect(snapshot(tmp)).toEqual(snap);
  });

  it.each([
    ['not JSON', '{ "hooks": '],
    ['JSON with comments', '// mine\n{ "hooks": {} }'],
    ['an array', '[]'],
    ['hooks that are a list', '{ "hooks": [] }'],
    ['an event that is no list', '{ "hooks": { "Stop": { "hooks": [] } } }'],
  ])('fails closed on a hook file that is %s: nothing written', (_name, text) => {
    writeHooks(text);
    const snap = snapshot(tmp);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/nothing was written/);
    expect(snapshot(tmp)).toEqual(snap);
  });

  // A junction (a folder link) needs no symlink right on Windows, and on Linux and macOS the 'junction' type makes a plain
  // folder symlink, so these never skip. lstat reports both as a link.
  const junction = (target: string, at: string) => {
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, 'junction');
  };

  it('refuses a hook file that is a link (the write would land elsewhere)', () => {
    const elsewhere = path.join(tmp, 'elsewhere');
    junction(elsewhere, hookFile());
    const snap = snapshot(elsewhere);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link/);
    expect(snapshot(elsewhere)).toEqual(snap);
    expect(fs.existsSync(backupRoot)).toBe(false);
  });

  it('refuses a Codex folder that is a junction: nothing written there or in the data folder', () => {
    const elsewhere = path.join(tmp, 'elsewhere-home');
    junction(elsewhere, home);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link or file is in the way/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(fs.existsSync(backupRoot)).toBe(false);
  });

  it.each([
    ['the backups folder', () => backupRoot],
    ['the codex folder of the data folder', () => path.dirname(backupRoot)],
  ])('refuses %s as a junction, for apply and for undo', (_name, at) => {
    writeHooks(USER);
    const elsewhere = path.join(tmp, 'elsewhere-backups');
    junction(elsewhere, at());
    const before = fs.readFileSync(hookFile());
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link or file is in the way/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/link or file is in the way/);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('undo refuses a backup that is a junction to a planted copy, even when that copy matches its record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    // The planted folder holds a valid record and previous copy, so only the link refusal stops the undo.
    const planted = path.join(tmp, 'planted-backup');
    fs.cpSync(r.backup, planted, { recursive: true });
    fs.rmSync(r.backup, { recursive: true });
    junction(planted, r.backup);
    const snap = snapshot(planted);
    expect(() => SA.undoApply({ home, backupRoot, id: ID })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
    expect(snapshot(planted)).toEqual(snap);
  });

  it('undo refuses a backup id that names a file, not a folder', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.rmSync(r.backup, { recursive: true });
    fs.writeFileSync(r.backup, '{}');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it('keeps the backup and the record in the data folder, never in the Codex folder', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.backup).toBe(path.join(project, DATA, 'codex', 'backups', ID));
    expect(fs.existsSync(path.join(r.backup, SA.RECORD_FILE))).toBe(true);
    expect(fs.readdirSync(home)).toEqual([HOOKS.file]);
  });

  it('undo refuses a file the user changed since the apply, and a backup that does not match its record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.appendFileSync(hookFile(), ' ');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/changed since the apply/);
    fs.writeFileSync(hookFile(), applied);
    fs.writeFileSync(path.join(r.backup, 'previous'), '{"hooks":{}}');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/does not match/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it('undo takes a plain id only and the hook file from the caller, never from the record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(() => SA.undoApply({ home, backupRoot, id: '../x', apply: true })).toThrow(/id/);
    const rec = path.join(r.backup, SA.RECORD_FILE);
    fs.writeFileSync(rec, JSON.stringify({ ...JSON.parse(fs.readFileSync(rec, 'utf8')), file: path.join(tmp, 'other.json') }));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/another file/);
  });

  it('the Codex folder: CODEX_HOME when set (absolute only), else .codex in the home folder', () => {
    expect(SA.codexHome({ env: { CODEX_HOME: home }, home: tmp })).toBe(path.resolve(home));
    expect(SA.codexHome({ env: { CODEX_HOME: '' }, home: tmp })).toBe(path.join(tmp, '.codex'));
    expect(() => SA.codexHome({ env: { CODEX_HOME: 'rel/x' }, home: tmp })).toThrow(/absolute/);
  });

  it('setup routes only a --client codex call here; another client or a missing value is not this one', () => {
    expect(SA.handles(['--client', 'codex', '--apply'])).toBe(true);
    expect(SA.handles(['--client', 'antigravity'])).toBe(false);
    expect(SA.handles(['--client'])).toBe(false);
    expect(SA.handles(['--apply'])).toBe(false);
    expect(SA.cli({ args: ['--client', 'antigravity'], pluginRoot: PLUGIN, out: () => {}, err: () => {} })).toBe(2);
    expect(SA.cli({ args: ['--client', 'codex', '--scope', 'global'], pluginRoot: PLUGIN, out: () => {}, err: () => {} })).toBe(2);
  });

  it('facts.js marks the hook file and format as not verified', () => {
    expect(HOOKS.verified).toBe(false);
    expect(SA.UNVERIFIED).toMatch(/NOT VERIFIED/);
  });
});

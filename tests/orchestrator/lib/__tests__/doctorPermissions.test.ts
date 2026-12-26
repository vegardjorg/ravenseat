// =============================================================
// doctorPermissions.test.ts: the `permissions` row of `ravenseat doctor` for Ravenseat's managed permission rules
// (cli/doctorRepo.mjs checkPermissionRules, PERM-8, plans/orchestrator-permissions-2026-12-07.md section 7 layer C).
//
// Locks: OK with the count when .claude/settings.local.json holds exactly what the switches want; INFO with the setup
// command when setup --settings never wrote the rules (no record); one WARN naming the rule for a managed rule removed
// or changed by hand, for a rule still there while its switch is off (written by Ravenseat or added by hand), and for a
// broken record or settings file; the row agrees with the broad-permissions check (lib/broadPermissions.js): no rule the
// switches want is broad, and a broad rule Ravenseat is recorded as owning gets the broad check's own words. Nothing is
// written. The permission-hook INFO keeps its exact text.
// Why: a managed rule changed or removed by hand (or by "Yes, and don't ask again" or /fewer-permission-prompts), or a
// switch that is off while its rule still allows, went unnoticed.
// Unit level: fixture files in a temporary folder, the check called in this process; no CLI run, no child process.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import * as D from '../../../../plugin/scripts/orchestrator/cli/doctorRepo.mjs';
import { findBroad } from '../../../../plugin/scripts/orchestrator/lib/broadPermissions';
import { rulesFor } from '../../../../plugin/scripts/orchestrator/lib/permissionRules';
import * as PS from '../../../../plugin/scripts/orchestrator/lib/permissionSync';

type Row = { status: 'OK' | 'INFO' | 'WARN' | 'FAIL'; name: string; message: string; fix: string | null };

const ON = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: false };
const GATES = { quick: ['npm run lint'], full: ['npm run lint'] };

const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

/**
 * A project folder with its data folder inside (so the folders group lists none). The queue's own switches (queue.json
 * permissions) are handed to the check as the parsed queue, so no queue file is written.
 */
function project(own: Record<string, unknown> | null = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perm8-'));
  tmp.push(root);
  const folder = path.join(root, 'data');
  fs.mkdirSync(folder, { recursive: true });
  let queue: Record<string, unknown> = { tasks: [], ...(own ? { permissions: own } : {}) };
  const cfg = { permissions: { ...ON }, gates: GATES };
  const local = path.join(root, '.claude', 'settings.local.json');
  const recordPath = path.join(folder, 'permissions-managed.json');
  const want = (sw: Record<string, unknown> = {}) =>
    rulesFor({ switches: { ...ON, ...(own ?? {}), ...sw }, projectRoot: root, worktreeRoots: [], dataFolder: folder, gates: GATES });
  /** What `setup --settings` does (setup.mjs syncPermissions): the rules for the switches, written by permissionSync. */
  const setup = (sw: Record<string, unknown> = {}) => {
    const out = PS.sync({ target: root, dataFolder: folder, rules: want(sw) });
    expect(out.ok).toBe(true);
  };
  const rows = (): Row[] => D.checkPermissionRules({ root, folder, cfg, queue }) as Row[];
  const readLocal = () => JSON.parse(fs.readFileSync(local, 'utf8'));
  const writeLocal = (v: unknown) => {
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.writeFileSync(local, typeof v === 'string' ? v : `${JSON.stringify(v, null, 2)}\n`);
  };
  const setSwitches = (sw: Record<string, unknown>) => {
    queue = { tasks: [], permissions: { ...(own ?? {}), ...sw } };
  };
  return { root, folder, cfg, local, recordPath, want, setup, rows, readLocal, writeLocal, setSwitches };
}

const total = (r: { allow: string[]; ask: string[]; additionalDirectories: string[] }) => r.allow.length + r.ask.length + r.additionalDirectories.length;

describe('doctor permissions row (PERM-8)', () => {
  it('INFO with the setup command when setup --settings has not written the rules yet', () => {
    const p = project();
    p.writeLocal({ permissions: { allow: ['Bash(npm test *)'] } });
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ status: 'INFO', name: 'permissions' });
    expect(r[0].message).toContain('setup --settings has not written permission rules yet');
    expect(r[0].fix).toContain('setup --settings');
    // Read only: no record and no settings change.
    expect(fs.existsSync(p.recordPath)).toBe(false);
    expect(p.readLocal()).toEqual({ permissions: { allow: ['Bash(npm test *)'] } });
  });

  it('OK with the count when settings.local.json matches the switches, the owner rules beside them', () => {
    const p = project();
    p.writeLocal({ permissions: { allow: ['Bash(npm test *)'], deny: ['Bash(rm *)'] } });
    p.setup();
    const before = fs.readFileSync(p.local, 'utf8');
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('OK');
    expect(r[0].message).toBe(`${total(p.want())} rules in .claude/settings.local.json match your switches`);
    expect(fs.readFileSync(p.local, 'utf8')).toBe(before);
  });

  it('OK after the owner turned a group off and setup took its rules out', () => {
    const p = project();
    p.setup();
    p.setSwitches({ gitLocal: false });
    p.setup({ gitLocal: false });
    const r = p.rows();
    expect(r.map((x) => x.status)).toEqual(['OK']);
    expect(r[0].message).toContain(`${total(p.want({ gitLocal: false }))} rules`);
  });

  it('WARN naming the rule when a managed rule was removed by hand', () => {
    const p = project();
    p.setup();
    const s = p.readLocal();
    s.permissions.allow = s.permissions.allow.filter((x: string) => x !== 'Bash(ravenseat show *)');
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ status: 'WARN', name: 'permissions' });
    expect(r[0].message).toContain('Bash(ravenseat show *)');
    expect(r[0].message).toContain('permissions.queueRead');
    expect(r[0].message).toMatch(/removed or changed by hand/);
    expect(r[0].fix).toContain('setup --settings');
  });

  it('WARN naming the rule when a managed rule was changed by hand', () => {
    const p = project();
    p.setup();
    const s = p.readLocal();
    s.permissions.allow = s.permissions.allow.map((x: string) => (x === 'Bash(git commit *)' ? 'Bash(git commit -m *)' : x));
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('Bash(git commit *)');
    expect(r[0].message).toContain('permissions.gitLocal');
  });

  it('WARN for a removed managed ask rule (a checkpoint that no longer asks)', () => {
    const p = project();
    p.setup();
    const s = p.readLocal();
    const gone = s.permissions.ask[0];
    s.permissions.ask = s.permissions.ask.slice(1);
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain(`ask rule ${gone}`);
  });

  it('WARN when a switch is off but the rule Ravenseat wrote for it is still there', () => {
    const p = project();
    p.setup();
    p.setSwitches({ gitLocal: false }); // turned off without a sync (queue.json edited by hand)
    const r = p.rows();
    const commit = r.find((x) => x.message.includes('Bash(git commit *)'));
    expect(commit?.status).toBe('WARN');
    expect(commit?.message).toContain('permissions.gitLocal is off');
    expect(commit?.fix).toContain('setup --settings');
    expect(r.every((x) => x.status === 'WARN')).toBe(true);
    expect(r.length).toBeLessThanOrEqual(9); // capped: at most 8 rows and one "more" row
  });

  it('WARN when the master switch is off but managed rules are still there', () => {
    const p = project();
    p.setup();
    p.setSwitches({ enabled: false });
    const r = p.rows();
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('permissions.enabled is off');
    expect(r.at(-1)?.message).toMatch(/and \d+ more/);
  });

  it('WARN when a rule for a switch that is off was added by hand; the fix says setup leaves it', () => {
    const p = project({ queueWork: false });
    p.setup();
    expect(p.rows()[0].status).toBe('OK');
    const s = p.readLocal();
    s.permissions.allow.push('Bash(ravenseat merge *)');
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('Bash(ravenseat merge *)');
    expect(r[0].message).toContain('permissions.queueWork is off');
    expect(r[0].fix).toMatch(/by hand/);
  });

  it('a hand-added group rule with the master and its group both off: the fix names both switches (EX-S18)', () => {
    const p = project({ queueWork: false });
    p.setup();
    p.setSwitches({ queueWork: false, enabled: false }); // master turned off, and setup took the rules out
    p.setup({ enabled: false });
    expect(p.rows()[0].status).toBe('OK');
    const s = p.readLocal();
    s.permissions = { ...(s.permissions ?? {}), allow: [...(s.permissions?.allow ?? []), 'Bash(ravenseat merge *)'] };
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].message).toContain('permissions.enabled is off');
    expect(r[0].fix).toContain('settings set permissions.enabled true');
    expect(r[0].fix).toContain('settings set permissions.queueWork true');
  });

  it('the groups come from the settings rows, without the master switch (EX-S18)', () => {
    expect(D.PERMISSION_GROUPS).toEqual(['queueRead', 'queueWork', 'gitLocal', 'folders', 'checkpoints', 'tests']);
    expect(D.SETTINGS_SCOPES).toEqual(['project local', 'project', 'user', 'managed']);
  });

  it('an owner rule outside Ravenseat groups and an owner ask rule give no WARN', () => {
    const p = project();
    p.writeLocal({ permissions: { allow: ['Bash(npm run build)'], ask: ['Bash(docker *)'] } });
    p.setup();
    expect(p.rows().map((x) => x.status)).toEqual(['OK']);
  });

  it('a managed rule the switches want but that was never written is a WARN', () => {
    const p = project({ checkpoints: false });
    p.setup();
    p.setSwitches({ checkpoints: true }); // turned on without a sync
    const r = p.rows();
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('permissions.checkpoints is on');
  });

  it('a record or a settings file that does not parse is a WARN, and nothing is written', () => {
    const p = project();
    p.setup();
    const good = fs.readFileSync(p.recordPath, 'utf8');
    fs.writeFileSync(p.recordPath, '{ broken');
    let r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('permissions-managed.json');
    expect(fs.readFileSync(p.recordPath, 'utf8')).toBe('{ broken');
    fs.writeFileSync(p.recordPath, good);
    p.writeLocal('{ not json');
    r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('settings.local.json');
    expect(fs.readFileSync(p.local, 'utf8')).toBe('{ not json');
  });

  it('agrees with the broad-permissions check: no wanted rule is broad, and a broad recorded rule gets its words', () => {
    const all = { ...ON, tests: true };
    const p = project({ tests: true });
    const want = p.want(all);
    expect(findBroad(JSON.stringify({ permissions: { allow: want.allow } }))).toEqual([]);
    p.setup(all);
    expect(p.rows()[0].status).toBe('OK');
    // A record that claims a broad rule (written by hand) while the file holds it: named with the broad check's words.
    const rec = JSON.parse(fs.readFileSync(p.recordPath, 'utf8'));
    rec.allow.push('Bash(*)');
    fs.writeFileSync(p.recordPath, JSON.stringify(rec));
    const s = p.readLocal();
    s.permissions.allow.push('Bash(*)');
    p.writeLocal(s);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toContain('Bash(*)');
    expect(r[0].message).toContain('any shell command without a question');
  });
});

describe('the permission-hook row is unchanged (PERM-8 acceptance 2)', () => {
  it('gives the same INFO text and fix for a broad PermissionRequest hook', () => {
    const p = project();
    const file = path.join(p.root, '.claude', 'settings.local.json');
    p.writeLocal({ hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'yes' }] }] } });
    const r = D.checkPermissionHooks({ root: p.root, files: [file] }) as Row[];
    expect(r).toEqual([
      {
        status: 'INFO',
        name: 'permission-hook',
        message: `a PermissionRequest hook in project local settings ${file} (matcher "Bash") can answer the guards' approval questions (approvals.ask, push.mode owner) without you`,
        fix: 'if it is not yours on purpose, narrow its matcher or remove it; nothing was changed',
      },
    ]);
  });
});

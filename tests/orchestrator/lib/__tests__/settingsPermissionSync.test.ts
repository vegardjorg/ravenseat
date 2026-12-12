// =============================================================
// settingsPermissionSync.test.ts: PERM-6, `ravenseat settings set permissions.*` syncs the managed rules in the same call
// (cli/settings.mjs, setup.mjs syncPermissions, lib/permissionSync.js), against a temporary queue.
//
// Why (plans/orchestrator-permissions-2026-12-07.md section 8): a switch that says off while its rule is still in
// .claude/settings.local.json is a lie on the board and in the CLI. So the set writes the rules at once; a sync that
// fails puts the switch back and exits 1 with the reason; before the owner ever ran `setup --settings` (no record of
// managed rules) the switch is saved and no file is written. The board's POST /api/setting runs this same command.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PRL = require('../../../../plugin/scripts/orchestrator/lib/permissionRules.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
let root = '';
let env: NodeJS.ProcessEnv = {};
const data = () => path.join(root, 'q');
const rulesFile = () => path.join(root, '.claude', 'settings.local.json');
const recordFile = () => path.join(data(), 'permissions-managed.json');
const queue = () => JSON.parse(fs.readFileSync(path.join(data(), 'queue.json'), 'utf8'));
const rules = () => JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).permissions;
/** The allow rules the switches give (the defaults with these on top). */
const allowFor = (over: Record<string, boolean>) =>
  PRL.rulesFor({ switches: { ...KK.STANDARD.permissions, ...over }, projectRoot: root, worktreeRoots: [], dataFolder: data() }).allow;

/** Runs queue.mjs async (spawnSync blocks the vitest worker on a loaded machine). */
const ravenseat = (args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [QUEUE, ...args], { cwd: root, env });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });

/** What `setup --settings` leaves behind: the record of managed rules (here: none yet). */
const setupRan = () =>
  fs.writeFileSync(recordFile(), JSON.stringify({ version: 1, file: '.claude/settings.local.json', allow: [], ask: [], additionalDirectories: [] }));

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-permsync-'));
  // Hermetic (cleanEnv: no QUEUE_* or RAVENSEAT_* of the calling run), and no GIT_*: a hook's GIT_DIR would point the
  // CLI's git at another repo.
  const outside = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  env = cleanEnv(
    {
      QUEUE_ROOT: root,
      QUEUE_FOLDER: data(),
      QUEUE_CONFIG: path.join(root, 'queue.config.json'),
      QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      QUEUE_GIT: root,
      DISABLE_UPDATES: '1',
    },
    outside,
  );
  fs.writeFileSync(path.join(root, 'queue.config.json'), '{\n  "mode": "full"\n}\n');
  expect((await ravenseat(['init'])).code).toBe(0);
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('settings set permissions.* syncs the rules in the same call', () => {
  it('on and off change .claude/settings.local.json at once, and the switch with it', async () => {
    setupRan();
    let r = await ravenseat(['settings', 'set', 'permissions.queueWork', 'on']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('permissions.queueWork = on');
    expect(r.out).toContain('permissions (.claude/settings.local.json)');
    expect(rules().allow).toEqual(allowFor({ queueWork: true }));

    r = await ravenseat(['settings', 'set', 'permissions.queueWork', 'off']);
    expect(r.code, r.err).toBe(0);
    expect(queue().permissions.queueWork).toBe(false);
    expect(rules().allow).toEqual(allowFor({ queueWork: false }));
    expect(rules().allow.length).toBeLessThan(allowFor({ queueWork: true }).length);

    r = await ravenseat(['settings', 'set', 'permissions.enabled', 'off']);
    expect(r.code, r.err).toBe(0);
    // Master off: every managed rule goes (an empty permissions block may go with them).
    expect(rules()?.allow ?? []).toEqual([]);
    expect(rules()?.ask ?? []).toEqual([]);

    r = await ravenseat(['settings', 'set', 'permissions.enabled', 'on']);
    expect(r.code, r.err).toBe(0);
    expect(rules().allow).toEqual(allowFor({ queueWork: false }));
  });

  it('a sync error puts the switch back, exits 1 and says so; the rules file is left as it was', async () => {
    setupRan();
    expect((await ravenseat(['settings', 'set', 'permissions.queueWork', 'on'])).code).toBe(0);
    fs.writeFileSync(rulesFile(), '{ not json');
    const r = await ravenseat(['settings', 'set', 'permissions.queueWork', 'off']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/permissions\.queueWork/);
    expect(r.err).toMatch(/put back|unchanged/);
    expect(r.err).toContain('does not parse');
    expect(queue().permissions.queueWork).toBe(true);
    expect(fs.readFileSync(rulesFile(), 'utf8')).toBe('{ not json');
  });

  it('a sync error on a switch queue.json never set leaves it unset (the default stays in force)', async () => {
    setupRan();
    fs.mkdirSync(path.dirname(rulesFile()), { recursive: true });
    fs.writeFileSync(rulesFile(), '[]');
    const r = await ravenseat(['settings', 'set', 'permissions.gitLocal', 'off']);
    expect(r.code).toBe(1);
    expect(queue().permissions?.gitLocal).toBeUndefined();
  });

  it('before setup --settings ever ran: the switch is saved, no file is written, and the line says to run setup once', async () => {
    const r = await ravenseat(['settings', 'set', 'permissions.queueWork', 'off']);
    expect(r.code, r.err).toBe(0);
    expect(queue().permissions.queueWork).toBe(false);
    expect(fs.existsSync(rulesFile())).toBe(false);
    expect(fs.existsSync(recordFile())).toBe(false);
    expect(r.out).toContain('setup --settings');
  });

  it('another setting writes no rules file', async () => {
    setupRan();
    const r = await ravenseat(['settings', 'set', 'push.minTasks', '5']);
    expect(r.code, r.err).toBe(0);
    expect(fs.existsSync(rulesFile())).toBe(false);
  });
});

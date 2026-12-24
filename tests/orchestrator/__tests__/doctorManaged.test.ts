// =============================================================
// doctorManaged.test.ts: `ravenseat doctor` names company settings that switch Ravenseat's hooks or permission rules off
// (cli/doctorRepo.mjs checkManagedSettings), and prints no key, token or gateway address.
//
// The managed file's place cannot be moved for a child process (Windows sets ProgramFiles itself), so the check gets its
// file as an argument in a child, all cases in one start; one real `doctor --json` shows what the command prints.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cleanEnv } from './helpers/runNode';

type Check = { status: string; name: string; message: string; fix: string | null };

const HERE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const SECRETS = { ANTHROPIC_API_KEY: 'fake-key-123', ANTHROPIC_AUTH_TOKEN: 'fake-token-123', ANTHROPIC_BASE_URL: 'https://fake-gateway.example.invalid/v1' };
const HOOKS = { allowManagedHooksOnly: true };
const RULES = { allowManagedPermissionRulesOnly: true };
const FILES: Record<string, string> = {
  hooks: JSON.stringify({ ...HOOKS, env: SECRETS }),
  rules: JSON.stringify({ ...RULES, env: SECRETS }),
  both: `﻿${JSON.stringify({ ...HOOKS, ...RULES })}`,
  forced: JSON.stringify({ ...HOOKS, ...RULES, enabledPlugins: { 'ravenseat@company': true } }),
  turnedOff: JSON.stringify({ ...HOOKS, enabledPlugins: { 'ravenseat@company': false, 'other@company': true, 'not-ravenseat@company': true } }),
  off: JSON.stringify({ allowManagedHooksOnly: false, allowManagedPermissionRulesOnly: 'true' }),
  broken: '{ "allowManagedHooksOnly": true, ',
  nothing: 'null',
};

let folder = '';
let rows: Record<string, Check[]> & { wired?: unknown };
let env: Record<string, string | undefined>;
beforeAll(() => {
  folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-managed-')));
  fs.mkdirSync(path.join(folder, 'data'));
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
  for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(folder, `${name}.json`), text);
  env = cleanEnv({ QUEUE_ROOT: folder, QUEUE_FOLDER: path.join(folder, 'data'), QUEUE_CONFIG: path.join(folder, 'queue.config.json'), HOME: folder, USERPROFILE: folder, ...SECRETS });
  const url = pathToFileURL(path.join(HERE, 'cli', 'doctorRepo.mjs')).href;
  const code =
    `const D = await import(${JSON.stringify(url)}); const out = { wired: D.REPO_CHECKS.includes(D.checkManagedSettings) };` +
    `for (const n of ${JSON.stringify([...Object.keys(FILES), 'missing'])}) out[n] = D.checkManagedSettings({ file: n + '.json' }); console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
  expect(r.status, r.stderr).toBe(0);
  rows = JSON.parse(r.stdout.trim().split('\n').pop() as string);
}, 60_000);
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

describe('doctor and the managed settings file', () => {
  it('warns about allowManagedHooksOnly and allowManagedPermissionRulesOnly, with what stops working and who can fix it', () => {
    expect(rows.wired).toBe(true);
    expect(rows.hooks).toHaveLength(1);
    expect(rows.hooks[0]).toMatchObject({ status: 'WARN', name: 'managed' });
    expect(rows.hooks[0].message).toMatch(/allowManagedHooksOnly is true in hooks\.json: .*every queue guard .* is off/);
    expect(rows.rules).toHaveLength(1);
    expect(rows.rules[0].message).toMatch(/allowManagedPermissionRulesOnly is true in rules\.json: .*rules Ravenseat writes .* have no effect/);
    for (const r of [...rows.hooks, ...rows.rules]) expect(r.fix).toMatch(/your company's IT.* enable the plugin centrally/);
    expect(rows.both).toHaveLength(2);
  });

  it('is quiet about hooks when the managed settings enable the plugin, and only then', () => {
    expect(rows.forced.map((r) => r.message)).toEqual([expect.stringContaining('allowManagedPermissionRulesOnly')]);
    expect(rows.turnedOff.map((r) => r.message)).toEqual([expect.stringContaining('allowManagedHooksOnly')]);
  });

  it('a file that is missing, broken, empty or has neither setting gives no row', () => {
    for (const name of ['missing', 'broken', 'nothing', 'off']) expect(rows[name], name).toEqual([]);
  });

  it('never prints a key, a token or the gateway address: not from the file, and not from the environment', () => {
    const r = spawnSync(process.execPath, [path.join(HERE, 'queue.mjs'), 'doctor', '--json'], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
    expect(JSON.parse(r.stdout).checks.length).toBeGreaterThan(5);
    for (const secret of ['fake-key-123', 'fake-token-123', 'fake-gateway']) expect(`${JSON.stringify(rows)}${r.stdout}${r.stderr}`).not.toContain(secret);
  }, 60_000);
});

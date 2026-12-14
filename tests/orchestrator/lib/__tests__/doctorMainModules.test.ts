// =============================================================
// doctorMainModules.test.ts: the node-modules row of `ravenseat doctor` (cli/doctorRepo.mjs checkMainNodeModules).
//
// Why (DOCTOR-NM, FR-18 and FR-51): twice a worktree removal on Windows went through a node_modules junction and emptied
// the main tree's node_modules. Nothing told the user afterwards. With dependencies in package.json, a missing or emptied
// folder must give one WARN with npm ci as the fix; an unreadable folder is INFO (fail open). Tested against temporary
// git repos and a temporary home folder, never the real project.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

type Check = { status: 'OK' | 'INFO' | 'WARN' | 'FAIL'; name: string; message: string; fix: string | null };

function project(
  pkg: object | null,
  { lock = true, check = 'checkMainNodeModules', row = 'node-modules', extra = {} as object } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-nm-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-nm-home-'));
  temporary.push(root, home);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe', env: childEnv() });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  g('add', 'README.md');
  g('commit', '-q', '-m', 'start');
  if (pkg) fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
  if (pkg && lock) fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', loadGuard: { minFreeMemoryPct: null }, ...extra }));
  const env = childEnv({
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_DOCTOR_CHECKS: check,
    HOME: home,
    USERPROFILE: home,
  });
  const rows = (): Check[] => {
    const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], { encoding: 'utf8', env, cwd: root });
    return (JSON.parse(r.stdout) as { checks: Check[] }).checks.filter((c) => c.name === row);
  };
  return { root, rows };
}

const DEPS = { name: 'x', devDependencies: { vitest: '^1.0.0', '@eslint/js': '^9.0.0' } };

describe('ravenseat doctor: the main checkout node_modules (FR-51)', () => {
  it('dependencies and no node_modules: one WARN with npm ci as the fix', () => {
    const p = project(DEPS);
    const r = p.rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('WARN');
    expect(r[0].message).toMatch(/node_modules is missing/);
    expect(r[0].fix).toMatch(/npm ci/);
  }, 60_000);

  it('an emptied node_modules (the junction case) is a WARN; without a lockfile the fix is npm install', () => {
    const p = project(DEPS, { lock: false });
    fs.mkdirSync(path.join(p.root, 'node_modules'));
    const [r] = p.rows();
    expect(r.status).toBe('WARN');
    expect(r.message).toMatch(/is empty/);
    expect(r.fix).toMatch(/npm install/);
  }, 60_000);

  it('node_modules with .bin is OK', () => {
    const p = project(DEPS);
    fs.mkdirSync(path.join(p.root, 'node_modules', '.bin'), { recursive: true });
    expect(p.rows()[0].status).toBe('OK');
  }, 60_000);

  it('no .bin: WARN when none of the packages is there, OK when one is (a scoped name too)', () => {
    const p = project(DEPS);
    fs.mkdirSync(path.join(p.root, 'node_modules', '.cache'), { recursive: true });
    const [w] = p.rows();
    expect(w.status).toBe('WARN');
    expect(w.message).toMatch(/no \.bin/);
    const scoped = path.join(p.root, 'node_modules', '@eslint', 'js');
    fs.mkdirSync(scoped, { recursive: true });
    fs.writeFileSync(path.join(scoped, 'package.json'), '{}');
    expect(p.rows()[0].status).toBe('OK');
  }, 60_000);

  it('fails open: node_modules that cannot be read as a folder is INFO, not WARN', () => {
    const p = project(DEPS);
    fs.writeFileSync(path.join(p.root, 'node_modules'), 'not a folder');
    const [r] = p.rows();
    expect(r.status).toBe('INFO');
    expect(r.message).toMatch(/could not read/);
  }, 60_000);

  it('no row without package.json or without dependencies', () => {
    expect(project(null).rows()).toEqual([]);
    expect(project({ name: 'x', scripts: { test: 'x' } }).rows()).toEqual([]);
  }, 60_000);
});

// COST-OPT (owner 10.12): doctor shows the cost guard setting (cli/doctorRepo.mjs checkCostGuard).
describe('ravenseat doctor: the cost-guard row', () => {
  const costRows = (extra: object) => project(null, { check: 'checkCostGuard', row: 'cost-guard', extra }).rows();

  it('default: INFO notify at 3x', () => {
    const [r] = costRows({});
    expect(r.status).toBe('INFO');
    expect(r.message).toMatch(/costGuard\.mode notify: .* 3x/);
  }, 60_000);

  it('a configured factor and off are shown as set', () => {
    expect(costRows({ costGuard: { factor: 4 } })[0].message).toMatch(/ 4x /);
    const [off] = costRows({ costGuard: { mode: 'off' } });
    expect(off.message).toMatch(/costGuard\.mode off/);
    expect(off.fix).toMatch(/settings set costGuard\.mode notify/);
  }, 60_000);
});

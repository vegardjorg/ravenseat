// =============================================================
// wiringApplyFlow.test.ts: `ravenseat wiring <task> --apply` through the real CLI (cli/wiring.mjs, WIRE-MAIN-1).
//
// Locks (two smoke tests): (1) an anchor that is not unique refuses the whole apply and writes nothing; (2) on the base branch the
// exact-text lines are made, committed with the orchestrator trailer and the items closed with that commit; (3) a list
// of items closes on one commit with --commit, one line for the closed ones. The rules themselves are in
// lib/__tests__/wiringApply.test.ts. Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Item = { id: string; file: string | null; text: string; status: string; commit?: string };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const REPORT = [
  'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-',
  'WIRE src/routes.ts | after `export const routes = [`: `{ path: "/a", view: A },`',
  'WIRE src/registry.ts | replace `const registry = [];` with `const registry = [A];`',
].join('\n');

function project(registry: string) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-wiring-apply-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
  const configFile = path.join(folder, 'queue.config.json');
  const env = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts') } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  // The CLI commits without -c flags: the identity and line endings live in the repo's own config.
  g(['config', 'user.name', 'queue-test']);
  g(['config', 'user.email', 'queue-test@example.invalid']);
  g(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'src', 'routes.ts'), 'export const routes = [\n];\n');
  fs.writeFileSync(path.join(repo, 'src', 'registry.ts'), registry);
  g(['add', '--', 'src/routes.ts', 'src/registry.ts']);
  g(['commit', '-q', '-m', 'start']);
  const wiring = WI.mergeItems([], WI.parseWiring(REPORT).items, { now: '2026-01-01T00:00:00.000Z' }).items;
  const task = { id: 'A', title: 'Task A', domain: 'd', class: 'K', status: 'review', mission: 'm', depends_on: [], waiting_on: [], owned_files: [], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', scratchpad: scratch, wiring };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }));
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
  fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), REPORT);
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const items = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: { wiring: Item[] }[] }).tasks[0].wiring;
  return { repo, g, run, items };
}

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const WI = require('../../../plugin/scripts/orchestrator/lib/wiringItems.js');

describe('wiring --apply on the base branch', () => {
  it('anchor twice refuses and writes nothing; then the apply commits with the trailer and closes the items', () => {
    const p = project('export const registry = [];\nexport const registry = [];\n');
    const before = p.g(['rev-parse', 'HEAD']);
    const twice = p.run(['wiring', 'A', '--apply']);
    expect(twice.code).toBe(1);
    expect(twice.all).toContain('Not applied: W2: the anchor `const registry = [];` is in src/registry.ts 2 times');
    expect(twice.all).toContain('Nothing written');
    expect(p.g(['rev-parse', 'HEAD'])).toBe(before);
    expect(fs.readFileSync(path.join(p.repo, 'src', 'routes.ts'), 'utf8')).toBe('export const routes = [\n];\n');

    fs.writeFileSync(path.join(p.repo, 'src', 'registry.ts'), 'export const registry = [];\n');
    p.g(['commit', '-q', '-am', 'one registry']);
    const ok = p.run(['wiring', 'A', '--apply']);
    expect(ok.all).toContain('Applied W1, W2 on develop');
    expect(ok.code).toBe(0);
    expect(fs.readFileSync(path.join(p.repo, 'src', 'routes.ts'), 'utf8')).toBe('export const routes = [\n{ path: "/a", view: A },\n];\n');
    expect(fs.readFileSync(path.join(p.repo, 'src', 'registry.ts'), 'utf8')).toBe('export const registry = [A];\n');
    expect(p.g(['log', '-1', '--format=%B'])).toMatch(/\n\nQueue: orchestrator$/);
    const head = p.g(['rev-parse', 'HEAD']);
    expect(p.items().map((x) => [x.id, x.status, x.commit])).toEqual([
      ['W1', 'done', head],
      ['W2', 'done', head],
    ]);
  });

  it('--commit closes a list of items on one commit, and names each failure', () => {
    const p = project('export const registry = [];\n');
    fs.writeFileSync(path.join(p.repo, 'src', 'routes.ts'), 'export const routes = [{ path: "/a" }];\n');
    p.g(['commit', '-q', '-am', 'wire routes by hand']);
    const sha = p.g(['rev-parse', 'HEAD']);
    const r = p.run(['wiring', 'A', 'W1,W2', '--commit', sha]);
    expect(r.code).toBe(1);
    expect(r.all).toContain(`A closed W1 (done in ${sha.slice(0, 12)})`);
    expect(r.all).toContain('Not closed: W2: commit');
    expect(r.all).toContain('does not change src/registry.ts');
    expect(p.items().map((x) => x.status)).toEqual(['done', 'open']);
  });
});

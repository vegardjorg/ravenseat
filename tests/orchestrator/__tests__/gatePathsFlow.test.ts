// =============================================================
// gatePathsFlow.test.ts: gate rows with paths (ECO-4, lib/gatePaths.js) through the real gates.mjs --quick.
//
// Locks: (1) a move out of a folder runs that folder's row (the changed list has no renames), and a bare folder entry
// without a trailing slash is a folder; (2) every row skipped: exit 0 and an evidence entry for the tip, green with no
// command, so merge does not read the run as not run; (3) a project root the gate folder does not sit at: no row is
// skipped. Runs against a temporary data folder (QUEUE_FOLDER) and git repo with a worktree, never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const GATES = path.join(ROOT, 'scripts', 'orchestrator', 'gates.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const WEB = { cmd: 'node gate.js web', paths: ['apps/web'] };
const API = { cmd: 'node gate.js api', paths: ['apps/api/'] };
/** The status line gates.mjs prints for a command that ran ("node gate.js web   GREEN 1 s"). */
const ran = (name: string) => new RegExp(`node gate\\.js ${name}\\s+GREEN`);

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** A repo on develop with apps/web and apps/api, a track worktree on queue/A, and `change` applied there and committed. */
function project(change: (wt: string, g: (a: string[]) => string) => void, { rootIsRepo = true } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gate-paths-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'apps', 'api'), { recursive: true });
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  fs.writeFileSync(path.join(repo, 'gate.js'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'b.ts'), 'export const b = 1;\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'start']);
  g(['branch', 'queue/A']);
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  change(worktree, (a) => g(a, worktree));
  g(['add', '-A'], worktree);
  g(['commit', '-q', '-m', 'change'], worktree);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', gates: { quick: [WEB, API], full: [WEB, API] } }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: rootIsRepo ? repo : folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const gates = (...args: string[]) => {
    const r = spawnSync(process.execPath, [GATES, ...args], { encoding: 'utf8', env, cwd: worktree });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  const head = () => g(['rev-parse', 'HEAD'], worktree);
  return { gates, evidence, head };
}

describe('gates --quick with paths rows', { timeout: 120_000 }, () => {
  it('a move out of apps/api runs the api row; the web row (bare folder entry) is skipped with its line', () => {
    const p = project((wt) => {
      fs.mkdirSync(path.join(wt, 'lib'));
      fs.renameSync(path.join(wt, 'apps', 'api', 'b.ts'), path.join(wt, 'lib', 'b.ts'));
    });
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(ran('api'));
    expect(r.out).not.toMatch(ran('web'));
    expect(r.out).toContain('GATE SKIPPED node gate.js web: skipped: no change under apps/web');
  });

  it('a change in apps/web (bare folder entry) runs the web row', () => {
    const p = project((wt) => fs.writeFileSync(path.join(wt, 'apps', 'web', 'a.ts'), 'export const a = 2;\n'));
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(ran('web'));
    expect(r.out).not.toMatch(ran('api'));
  });

  it('every row skipped: exit 0 and a green evidence entry for the tip with no command (review L1)', () => {
    const p = project((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'));
    const r = p.gates('--quick', '--evidence');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('GATES SKIPPED: all 2 gate row(s) --quick');
    expect(r.out).not.toMatch(ran('\\w+'));
    const last = p.evidence().at(-1);
    expect(last, r.out).toMatchObject({ kind: 'quick', sha: p.head(), ok: true, gates: [] });
  });

  it('--full runs every row whatever changed', () => {
    const p = project((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'));
    const r = p.gates('--full');
    expect(r.out).toMatch(ran('web'));
    expect(r.out).toMatch(ran('api'));
  });

  it('a project root the gate folder does not sit at: no row is skipped (review M1)', () => {
    const p = project((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'), { rootIsRepo: false });
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('GATE PATHS not applied');
    expect(r.out).toMatch(ran('web'));
    expect(r.out).toMatch(ran('api'));
  });
});

// =============================================================
// mainTreeReads.test.ts: the project's own catalog, failure classes and failure rules are read from the MAIN tree,
// also from a track's worktree (IN-5 item 3, IN-3 owner question 4).
//
// Why: IN-3 ran a project with docs/queue/ git-ignored. From a track worktree `ravenseat catalog check` said "No
// catalog in docs/queue/catalog/: nothing to check" (exit 0) while the main tree had one, and the project's own failure
// class was silently absent (core classes only). A track cannot change these files anyway (protected paths), so the
// main tree is the truth. Temporary git repos only, never the real project.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(ORCH, 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

/** A repo with docs/queue/ and the data folder git-ignored, a catalog and an own failure class in main, and a worktree. */
function project() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'main-tree-reads-'));
  temporary.push(parent);
  const main = path.join(parent, 'main');
  const tree = path.join(parent, 'wt');
  fs.mkdirSync(main);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: main, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, '.gitignore'), 'docs/queue/\ndata/\nqueue.config.json\n');
  fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'app' }));
  g('add', '.gitignore', 'package.json');
  g('commit', '-q', '-m', 'start');
  g('worktree', 'add', '-q', '-b', 'queue/T-1', tree);
  const data = path.join(main, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(main, 'queue.config.json'), JSON.stringify({ mode: 'lite', baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }));
  // The project's own class, only in the main tree (docs/queue/ is ignored, so the worktree never has it).
  fs.mkdirSync(path.join(main, 'docs', 'queue'), { recursive: true });
  fs.writeFileSync(
    path.join(main, 'docs', 'queue', 'failure-classes.json'),
    JSON.stringify({ classes: [{ id: 'own-class', title: 'The project own class' }] }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_ROOT: main,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: path.join(main, 'queue.config.json'),
    RAVENSEAT_CLAUDE_DIR: path.join(parent, 'no-claude'),
  };
  delete env.CLAUDE_PLUGIN_ROOT;
  const run = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd, timeout: 120_000 });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  return { main, tree, run, env };
}

describe('the catalog, failure classes and rules come from the main tree, also in a worktree', () => {
  let p: ReturnType<typeof project>;
  beforeAll(() => {
    p = project();
    const init = p.run(p.main, 'catalog', 'init');
    expect(init.code, init.err + init.out).toBe(0);
    expect(fs.existsSync(path.join(p.main, 'docs', 'queue', 'catalog'))).toBe(true);
    expect(fs.existsSync(path.join(p.tree, 'docs', 'queue', 'catalog'))).toBe(false);
  }, 180_000);

  it('catalog check from the worktree sees the main tree catalog', { timeout: 120_000 }, () => {
    const r = p.run(p.tree, 'catalog', 'check', '--json');
    expect(JSON.parse(r.out).exists).toBe(true);
    const text = p.run(p.tree, 'catalog', 'check');
    expect(text.out).not.toContain('No catalog');
  });

  it('catalog show from the worktree lists the main tree catalog', { timeout: 120_000 }, () => {
    const r = p.run(p.tree, 'catalog', 'show');
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).not.toMatch(/No catalog/);
  });

  it('the failure rules of a row without a root use the main tree classes (the own class is there)', { timeout: 120_000 }, () => {
    // A child process in the worktree, so roots() is resolved there as a track's hook or CLI would.
    const script = [
      "const FR = require(process.argv[1]);",
      "const r = FR.applyRules(null, { class: 'own-class', class_source: 'agent' });",
      "process.stdout.write(JSON.stringify((r.classes || []).map((c) => c.id)));",
    ].join('\n');
    const out = execFileSync(process.execPath, ['-e', script, path.join(ORCH, 'lib', 'failureRules.js')], {
      cwd: p.tree,
      env: p.env as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    expect(JSON.parse(out)).toContain('own-class');
  });
});

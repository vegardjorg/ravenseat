// =============================================================
// wiringApplyFlow.test.ts: `ravenseat wiring <task> --apply` through the real CLI (cli/wiring.mjs, WIRE-MAIN-1).
//
// Locks (two smoke tests): (1) an anchor that is not unique refuses the whole apply and writes nothing; (2) on the base branch the
// exact-text lines are made, committed with the orchestrator trailer and the items closed with that commit; (3) a list
// of items closes on one commit with --commit, one line for the closed ones. The rules themselves are in
// lib/__tests__/wiringApply.test.ts. Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT).
// (4) merge's done step (lib/wiringApply.js autoWireStep) on a real --no-ff merge: a dead path in guards.json is applied and
// closed by itself, one that still exists is left alone; the classifier's cases are in lib/__tests__/guardPathFix.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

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

function project(registry: string, { report = REPORT, files = {} }: { report?: string; files?: Record<string, string> } = {}) {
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
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, f), text);
  g(['add', '--', 'src/routes.ts', 'src/registry.ts', ...Object.keys(files)]);
  g(['commit', '-q', '-m', 'start']);
  const wiring = WI.mergeItems([], WI.parseWiring(report).items, { now: '2026-01-01T00:00:00.000Z' }).items;
  const task = { id: 'A', title: 'Task A', domain: 'd', class: 'K', status: 'review', mission: 'm', depends_on: [], waiting_on: [], owned_files: [], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', scratchpad: scratch, wiring };
  seedQueue(folder, { tasks: [task], projects: {}, now: task.started });
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
  fs.writeFileSync(path.join(scratch, 'A', 'track-result.md'), report);
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const items = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: { wiring: Item[] }[] }).tasks[0].wiring;
  return { folder, repo, g, run, items };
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
    expect(ok.all).not.toContain('Test files changed');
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

  it('FR-247: an applied line that changed a test file ends the output with the command for that file', () => {
    const p = project('export const registry = [];\n', { report: `${REPORT}\nWIRE src/routes.test.ts | after \`const n = 1;\`: \`const m = 2;\``, files: { 'src/routes.test.ts': 'const n = 1;\n' } });
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', tests: { runFiles: 'npx vitest run {files}' } }));
    const ok = p.run(['wiring', 'A', '--apply']);
    expect(ok.code, ok.all).toBe(0);
    expect(ok.all.trimEnd().split('\n').pop()).toBe('Test files changed: src/routes.test.ts. Run: npx vitest run src/routes.test.ts');
  });

  it('WIRING-LINT-1: a line that breaks lint is not committed and the files are unchanged; a clean one is committed as before', () => {
    const p = project('export const registry = [];\n');
    // The repo's real eslint, reached from the project's own node_modules.
    const put = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(p.repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, rel), text);
    };
    const real = path.resolve(ROOT, '..', 'node_modules', 'eslint', 'bin', 'eslint.js');
    put('node_modules/.bin/eslint', '');
    put('node_modules/eslint/bin/eslint.js', `require(${JSON.stringify(real)});\n`);
    const config = (globals: object) => put('eslint.config.js', `module.exports = [{ files: ['**/*.ts'], languageOptions: { globals: ${JSON.stringify(globals)} }, rules: { 'no-undef': 'error' } }];\n`);
    const before = p.g(['rev-parse', 'HEAD']);
    config({});
    const bad = p.run(['wiring', 'A', '--apply']);
    expect(bad.code).toBe(1);
    expect(bad.all).toContain('Nothing committed: lint is not clean with the wiring in; the files are back as they were.');
    expect(bad.all).toContain("W1: src/routes.ts:2:21 'A' is not defined. (no-undef)");
    expect(bad.all).toContain('W2: src/registry.ts:1:');
    expect(p.g(['rev-parse', 'HEAD'])).toBe(before);
    expect(p.g(['status', '--porcelain', '--', 'src'])).toBe('');
    expect(p.items().map((x) => x.status)).toEqual(['open', 'open']);

    // An eslint that could not run found no error in the line, so the refusal does not say lint is not clean.
    put('eslint.config.js', "throw new Error('no such plugin');\n");
    const broken = p.run(['wiring', 'A', '--apply']);
    expect(broken.code).toBe(1);
    expect(broken.all).toContain('Nothing committed: the lint check did not finish with the wiring in; the files are back as they were.');

    config({ A: 'readonly' });
    const ok = p.run(['wiring', 'A', '--apply']);
    expect(ok.code, ok.all).toBe(0);
    expect(p.g(['rev-parse', 'HEAD^'])).toBe(before);
    expect(p.items().map((x) => x.status)).toEqual(['done', 'done']);
  }, 60_000);

  it('FR-130: a red gates.precheck entry makes no commit, the output says what failed, and the files are put back', () => {
    const p = project('export const registry = [];\n');
    // Red while the wiring is in the file it is given.
    fs.writeFileSync(
      path.join(p.folder, 'guard.cjs'),
      "const fs = require('fs');\nfor (const f of process.argv.slice(2)) if (fs.readFileSync(f, 'utf8').includes('[A]')) { console.log(`${f}:1 error: A is not allowed`); process.exit(1); }\n",
    );
    const config = (precheck: unknown) => fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', gates: { precheck } }));
    config([{ name: 'guards', command: `node "${path.join(p.folder, 'guard.cjs').replace(/\\/g, '/')}" {changed}` }]);
    const before = p.g(['rev-parse', 'HEAD']);
    const bad = p.run(['wiring', 'A', '--apply']);
    expect(bad.code).toBe(1);
    expect(bad.all).toContain('Nothing committed: the precheck is not green with the wiring in; the files are back as they were.');
    expect(bad.all).toContain('W1,W2: precheck "guards" is red (exit 1):');
    expect(bad.all).toContain('src/registry.ts:1 error: A is not allowed');
    expect(p.g(['rev-parse', 'HEAD'])).toBe(before);
    expect(p.g(['status', '--porcelain', '--', 'src'])).toBe('');
    expect(p.items().map((x) => x.status)).toEqual(['open', 'open']);

    config([{ name: 'fine', command: 'node -e "0" {changed}' }]);
    const ok = p.run(['wiring', 'A', '--apply']);
    expect(ok.code, ok.all).toBe(0);
    expect(p.g(['rev-parse', 'HEAD^'])).toBe(before);
  }, 60_000);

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

const WA = require('../../../plugin/scripts/orchestrator/lib/wiringApply.js');
const REG = '.ravenseat/guards.json';
const OLD = 'tests/guards/insp-53.test.mjs';
const PARENT = 'tests/guards/insp-46.test.mjs';
const NEW = 'tests/guards/insp-60.test.mjs';

/**
 * A repo where track T-1 (deleting OLD or not, changing PARENT or not) is merged into main with --no-ff, main having
 * moved meanwhile. With `touches` false it is main that changes PARENT, not the track. `fresh` makes a new file the
 * swap's target: one the track adds, or OLD renamed.
 */
function mergedTrack({ deletes, touches = true, fresh }: { deletes: boolean; touches?: boolean; fresh?: 'added' | 'renamed' }) {
  const target = fresh ? NEW : PARENT;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-path-fix-'));
  temporary.push(folder);
  const root = path.join(folder, 'repo');
  fs.mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  const write = (f: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  };
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'queue-test'], ['user.email', 'queue-test@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
  write(OLD, 'old\n');
  write(PARENT, 'parent\n');
  write(REG, `${JSON.stringify({ version: 1, guards: [{ id: 'G-41', command: `node --test ${OLD}`, status: 'active' }] }, null, 2)}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'queue/T-1');
  if (fresh === 'renamed') git('mv', OLD, NEW);
  else if (deletes) git('rm', '-q', OLD);
  if (fresh === 'added') write(NEW, 'new test\n');
  write(touches ? PARENT : 'track.txt', 'parent and old\n');
  git('add', '.');
  git('commit', '-q', '-m', 'track');
  const trackTip = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  write(touches ? 'other.txt' : PARENT, 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main moved');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'queue/T-1');
  const full = `replace \`${OLD}\` with \`${target}\``;
  const queue = { tasks: [{ id: 'T-1', status: 'review', wiring: [{ id: 'W1', file: REG, text: full, full, status: 'open' }] as Record<string, unknown>[] }] };
  const lines: string[] = [];
  const copyDir = path.join(folder, 'copy');
  const ctx = {
    id: 'T-1', trackTip, root, base: 'main', config: { autonomy: { transitions: 'safe' } }, folder: path.join(folder, 'data'),
    copy: () => ({
      at: (sha: string) => {
        git('worktree', 'add', '-q', '--detach', copyDir, sha);
        return copyDir;
      },
      remove: () => git('worktree', 'remove', '--force', copyDir),
    }),
    read: () => queue,
    edit: (fn: (q: unknown) => unknown) => fn(queue),
    report: () => null,
    gate: () => ({ ok: true }),
    log: (l: string) => lines.push(l),
  };
  return { ctx, git, queue, lines, registry: () => fs.readFileSync(path.join(root, REG), 'utf8') };
}

describe('merge\'s done step on guards.json (GUARD-PATH-AUTO-1, only the quick gate faked)', () => {
  it('a deleted path is swapped for its merged parent, the item closed and the owner told, in mode safe', () => {
    const { ctx, git, queue, lines, registry } = mergedTrack({ deletes: true });
    expect(WA.autoWireStep(ctx)).toMatchObject({ kind: 'applied', applied: ['W1'], closed: ['W1'] });
    expect(registry()).toContain(`"command": "node --test ${PARENT}"`);
    expect(git('status', '--porcelain')).toBe('');
    expect(queue.tasks[0].wiring[0]).toMatchObject({ status: 'done', commit: git('rev-parse', 'HEAD') });
    expect(lines.join('\n')).toContain(`auto-applied: path fix T-1 W1 (${REG} G-41 command: ${OLD} -> ${PARENT})`);
    expect(git('log', '-1', '--format=%B')).toMatch(/path fix[\s\S]*Queue: orchestrator/);
  });

  it('GUARD-SWAP-1: a swap to a test only main changed is not made, and the item stays open with the reason', () => {
    const { ctx, git, queue, lines, registry } = mergedTrack({ deletes: true, touches: false });
    const before = git('rev-parse', 'HEAD');
    expect(WA.autoWireStep(ctx).kind).toBe('off');
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(registry()).toContain(OLD);
    expect(queue.tasks[0].wiring[0].status).toBe('open');
    expect(lines.join('\n')).toContain(`W1: waits for the owner's yes, no path fix (G-41 command: ${PARENT} is on the tip, but this merge did not add or change it)`);
  });

  it.each(['added', 'renamed'] as const)('GUARD-SWAP-1: a swap to a file the track %s is made', (fresh) => {
    const { ctx, registry } = mergedTrack({ deletes: true, touches: false, fresh });
    expect(WA.autoWireStep(ctx)).toMatchObject({ kind: 'applied', applied: ['W1'], closed: ['W1'] });
    expect(registry()).toContain(`"command": "node --test ${NEW}"`);
  });

  it('GUARD-SWAP-1: when git cannot say what the track changed, nothing is applied and the item stays open', () => {
    const { ctx, git, queue, lines } = mergedTrack({ deletes: true });
    const before = git('rev-parse', 'HEAD');
    const failing = (args: string[], o: { cwd: string }) => {
      if (args.includes('--diff-filter=AMT')) return { code: 128, out: '', err: 'fatal' };
      const r = spawnSync('git', args, { cwd: o.cwd, encoding: 'utf8', env: cleanEnv() });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr };
    };
    expect(WA.autoWireStep({ ...ctx, git: failing }).kind).toBe('off');
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(queue.tasks[0].wiring[0].status).toBe('open');
    expect(lines.join('\n')).toContain('what this merge deleted could not be read from git');
  });

  it('a path that still exists: the base and the item stay as they are, with the reason', () => {
    const { ctx, git, queue, lines, registry } = mergedTrack({ deletes: false });
    const before = git('rev-parse', 'HEAD');
    expect(WA.autoWireStep(ctx).kind).toBe('off');
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(registry()).toContain(OLD);
    expect(queue.tasks[0].wiring[0].status).toBe('open');
    // OWNER-YES-RUN-1: the same line holds the ready owner question and the command for after the yes.
    const line = lines.find((l: string) => /W1: waits for the owner's yes/.test(l));
    expect(line).toContain(`Ask the owner in chat: "May I make wiring guard change W1 of T-1 in ${REG} (`);
    expect(line).toContain(`After a yes, run: ravenseat wiring T-1 W1 --apply --by owner --owner-said "<the owner's line, word for word>"`);
  });
});

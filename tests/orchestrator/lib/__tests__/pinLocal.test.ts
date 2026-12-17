// =============================================================
// pinLocal.test.ts: `ravenseat pin-local` (cli/pinLocal.mjs, IN-4 item 3), a pinned copy of the plugin kept in the
// project (owner's test install findings #5, #6, #28).
//
// Locks: the copy leaves out the tests and fixtures (the project's own vitest, eslint and tsc would pick them up) and
// keeps scripts/orchestrator/package.json (the commonjs marker: hooks break without it in an ESM project); the
// marketplace gets a unique name `ravenseat-<folder>`, never `ravenseat` (it would collide with the user's own
// marketplace); nothing is written to .git/info/exclude without --yes; a second run needs --refresh, which replaces the
// copy. Temp git repos only; Claude Code itself is never run.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

/** A temp git repo with one commit, in a folder whose name has upper case and a space (the marketplace name is cleaned). */
function project(): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-local-'));
  temporary.push(parent);
  const root = path.join(parent, 'My App');
  fs.mkdirSync(root);
  const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', type: 'module' }));
  g('add', 'package.json');
  g('commit', '-q', '-m', 'start');
  return root;
}

function pin(root: string, ...args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, QUEUE_ROOT: root, QUEUE_GIT: root, RAVENSEAT_CLAUDE_DIR: path.join(root, 'no-claude') };
  delete env.CLAUDE_PLUGIN_ROOT;
  return spawnSync(process.execPath, [QUEUE, 'pin-local', ...args], { encoding: 'utf8', env, cwd: root, timeout: 120_000 });
}

/** Every path under `dir`, relative, with forward slashes. */
function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out.push(path.relative(base, p).split(path.sep).join('/'));
    if (e.isDirectory()) out.push(...walk(p, base));
  }
  return out;
}

const excludeFile = (root: string) => path.join(root, '.git', 'info', 'exclude');
const readExclude = (root: string) => (fs.existsSync(excludeFile(root)) ? fs.readFileSync(excludeFile(root), 'utf8') : '');

describe('ravenseat pin-local', () => {
  let root = '';
  let before = '';
  let copy = '';
  let r = { status: null as number | null, stdout: '', stderr: '' };
  beforeAll(() => {
    root = project();
    before = readExclude(root);
    r = pin(root);
    copy = path.join(root, '.ravenseat', 'plugin');
  }, 120_000);

  it('copies the plugin without the tests and fixtures', () => {
    expect(r.status, r.stderr).toBe(0);
    const files = walk(copy);
    expect(files).toContain('scripts/orchestrator/queue.mjs');
    expect(files).toContain('hooks/hooks.json');
    expect(files).toContain('.claude-plugin/plugin.json');
    expect(files.filter((f) => /(^|\/)(__tests__|__snapshots__|fixtures)(\/|$)/.test(f))).toEqual([]);
    expect(files.filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f))).toEqual([]);
  });

  it('keeps the commonjs marker', () => {
    expect(JSON.parse(fs.readFileSync(path.join(copy, 'scripts', 'orchestrator', 'package.json'), 'utf8'))).toEqual({ type: 'commonjs', private: true });
  });

  it('writes a marketplace with a unique name, never ravenseat', () => {
    const m = JSON.parse(fs.readFileSync(path.join(root, '.ravenseat', '.claude-plugin', 'marketplace.json'), 'utf8'));
    expect(m.name).toBe('ravenseat-my-app');
    expect(m.plugins).toEqual([expect.objectContaining({ name: 'ravenseat', source: './plugin' })]);
  });

  it('prints the commands with the unique name and the off line for a global copy', () => {
    expect(r.stdout).toContain('claude plugin marketplace add ./.ravenseat --scope local');
    expect(r.stdout).toContain('claude plugin install ravenseat@ravenseat-my-app --scope local');
    expect(r.stdout).toContain('"enabledPlugins": { "ravenseat@ravenseat": false }');
  });

  it('writes nothing to .git/info/exclude without --yes, and names the line and .gitignore', () => {
    expect(readExclude(root)).toBe(before);
    expect(r.stdout).toContain('/.ravenseat/plugin/');
    expect(r.stdout).toContain('.gitignore');
  });

  it('a second run needs --refresh, which replaces the copy; --yes adds the narrow exclude lines once', { timeout: 300_000 }, () => {
    const again = pin(root);
    expect(again.status).toBe(1);
    expect(again.stderr + again.stdout).toContain('--refresh');
    const stray = path.join(copy, 'my-edit.txt');
    fs.writeFileSync(stray, 'x');
    const refreshed = pin(root, '--refresh', '--yes');
    expect(refreshed.status, refreshed.stderr).toBe(0);
    expect(fs.existsSync(stray)).toBe(false);
    // B7-UPGRADE-HOOKS (audit 1.3): the refresh changes the folder, not Claude Code's cached copy, so the local-scope
    // update comes before /reload-plugins.
    const update = 'claude plugin update ravenseat@ravenseat-my-app --scope local';
    expect(refreshed.stdout).toContain(update);
    expect(refreshed.stdout.indexOf(update)).toBeLessThan(refreshed.stdout.indexOf('/reload-plugins'));
    // IN-5 item 2 (IN-3 owner question 3): only the copy, its marketplace and its record are excluded, never the
    // whole folder, so a tracked .ravenseat/guards.json stays in git.
    const lines = () => readExclude(root).split(/\r?\n/).map((l) => l.trim());
    expect(lines()).toEqual(expect.arrayContaining(['/.ravenseat/plugin/', '/.ravenseat/.claude-plugin/', '/.ravenseat/pin-local.json']));
    expect(lines()).not.toContain('/.ravenseat/');
    pin(root, '--refresh', '--yes');
    expect(lines().filter((l) => l === '/.ravenseat/plugin/')).toHaveLength(1);
    const guards = path.join(root, '.ravenseat', 'guards.json');
    fs.writeFileSync(guards, '{}\n');
    const check = spawnSync('git', ['-C', root, 'check-ignore', '-q', '.ravenseat/guards.json']);
    expect(check.status).toBe(1); // 1 = not ignored
  });

  it('an old /.ravenseat/ exclude line is named with the narrow lines, never rewritten', { timeout: 300_000 }, () => {
    const own = project();
    fs.mkdirSync(path.dirname(excludeFile(own)), { recursive: true });
    fs.writeFileSync(excludeFile(own), '# mine\n/.ravenseat/\n');
    const first = pin(own);
    expect(first.status, first.stderr).toBe(0);
    const r2 = pin(own, '--refresh', '--yes');
    expect(r2.status, r2.stderr).toBe(0);
    expect(readExclude(own)).toBe('# mine\n/.ravenseat/\n');
    expect(r2.stdout).toMatch(/\/\.ravenseat\/ in \.git\/info\/exclude also hides/);
    expect(r2.stdout).toContain('/.ravenseat/plugin/');
  });

  it('--dir takes another folder inside the project and refuses one outside it', { timeout: 120_000 }, () => {
    const other = pin(root, '--dir', 'vendor/rs');
    expect(other.status, other.stderr).toBe(0);
    expect(fs.existsSync(path.join(root, 'vendor', 'rs', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'))).toBe(true);
    expect(other.stdout).toContain('claude plugin marketplace add ./vendor/rs --scope local');
    const outside = pin(root, '--dir', '../elsewhere');
    expect(outside.status).toBe(1);
    expect(fs.existsSync(path.join(root, '..', 'elsewhere'))).toBe(false);
  });
});

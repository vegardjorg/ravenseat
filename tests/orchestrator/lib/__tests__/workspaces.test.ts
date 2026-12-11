// =============================================================
// workspaces.test.ts: reading a monorepo's workspace layout (lib/workspaces.js). Files come in as values.
//
// Locks: (1) pnpm-workspace.yaml, package.json `workspaces` as an array (npm, yarn) and as an object (yarn) are read;
// (2) Nx and Turborepo are told by nx.json and turbo.json; (3) globs are expanded from the listed folders, negations
// and node_modules left out; (4) at most 200 packages are read, the rest is a count; (5) a single package is null.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/workspaces.js');

const fsLike = (files: Record<string, string>) => ({
  exists: (f: string) => f in files || Object.keys(files).some((k) => k.startsWith(`${f}/`)),
  read: (f: string) => files[f] ?? null,
  list: (dir: string) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
});
const pkg = (name: string, scripts: object = {}, devDependencies: object = {}) => JSON.stringify({ name, scripts, devDependencies });
const dirs = (r: { packages: { dir: string }[] }) => r.packages.map((p) => p.dir);

describe('readWorkspaces', () => {
  it('a single package with no layout is null', () => {
    expect(W.readWorkspaces(fsLike({ 'package.json': pkg('one', { test: 'vitest run' }) }))).toBeNull();
    expect(W.readWorkspaces(fsLike({}))).toBeNull();
  });

  it('reads pnpm-workspace.yaml, block and flow lists, with negations', () => {
    const files = {
      'package.json': pkg('root'),
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - \"apps/web\"\n  - '!packages/skip'\ncatalog:\n  react: ^18\n",
      'packages/a/package.json': pkg('@x/a', { lint: 'eslint .', test: 'vitest run' }, { eslint: '^9' }),
      'packages/b/package.json': pkg('@x/b', { build: 'tsc' }),
      'packages/skip/package.json': pkg('skip'),
      'packages/notes/README.md': '# not a package',
      'apps/web/package.json': pkg('web'),
      'apps/other/package.json': pkg('other'),
    };
    const r = W.readWorkspaces(fsLike(files));
    expect(r.tools).toEqual(['pnpm']);
    expect(dirs(r)).toEqual(['apps/web', 'packages/a', 'packages/b']);
    expect(r.packages.find((p: { dir: string }) => p.dir === 'packages/a')).toMatchObject({
      name: '@x/a',
      scripts: { lint: 'eslint .', test: 'vitest run' },
      deps: ['eslint'],
    });
    expect(r).toMatchObject({ total: 3, more: 0 });
    const flow = W.readWorkspaces(fsLike({ ...files, 'pnpm-workspace.yaml': "packages: ['apps/*']\n" }));
    expect(dirs(flow)).toEqual(['apps/other', 'apps/web']);
  });

  it('reads package.json workspaces as an array (npm, or yarn by its lockfile)', () => {
    const files = {
      'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*', './tools/cli/'] }),
      'packages/a/package.json': pkg('a'),
      'packages/a/node_modules/dep/package.json': pkg('dep'),
      'packages/node_modules/x/package.json': pkg('x'),
      'tools/cli/package.json': pkg('cli'),
    };
    const npm = W.readWorkspaces(fsLike(files));
    expect(npm.tools).toEqual(['npm']);
    expect(dirs(npm)).toEqual(['packages/a', 'tools/cli']);
    expect(W.readWorkspaces(fsLike({ ...files, 'yarn.lock': '' })).tools).toEqual(['yarn']);
  });

  it('reads the yarn object form ({ packages: [...] }) and ** globs', () => {
    const files = {
      'package.json': JSON.stringify({ private: true, workspaces: { packages: ['libs/**'], nohoist: ['**/react'] } }),
      'yarn.lock': '',
      'libs/ui/package.json': pkg('ui'),
      'libs/group/deep/package.json': pkg('deep'),
    };
    const r = W.readWorkspaces(fsLike(files));
    expect(r.tools).toEqual(['yarn']);
    expect(dirs(r)).toEqual(['libs/group/deep', 'libs/ui']);
  });

  it('tells Nx and Turborepo by nx.json and turbo.json, also with no package globs', () => {
    const turbo = W.readWorkspaces(fsLike({ 'package.json': JSON.stringify({ workspaces: ['apps/*'] }), 'turbo.json': '{}', 'apps/a/package.json': pkg('a') }));
    expect(turbo.tools).toEqual(['npm', 'turbo']);
    expect(dirs(turbo)).toEqual(['apps/a']);
    const nx = W.readWorkspaces(
      fsLike({ 'package.json': pkg('root'), 'nx.json': '{}', 'apps/shop/project.json': '{}', 'libs/ui/package.json': pkg('ui'), 'tools/x/package.json': pkg('x') }),
    );
    expect(nx.tools).toEqual(['nx']);
    expect(dirs(nx)).toEqual(['apps/shop', 'libs/ui']);
    const layout = W.readWorkspaces(fsLike({ 'nx.json': JSON.stringify({ workspaceLayout: { appsDir: 'services' } }), 'services/api/project.json': '{}' }));
    expect(dirs(layout)).toEqual(['services/api']);
  });

  it('reads at most 200 packages and counts the rest', () => {
    const files: Record<string, string> = { 'package.json': JSON.stringify({ workspaces: ['packages/*'] }) };
    for (let i = 0; i < 230; i++) files[`packages/p${String(i).padStart(3, '0')}/package.json`] = pkg(`p${i}`);
    const r = W.readWorkspaces(fsLike(files));
    expect(r.packages).toHaveLength(200);
    expect(r).toMatchObject({ total: 230, more: 30 });
    expect(W.MAX_PACKAGES).toBe(200);
    expect(W.readWorkspaces({ ...fsLike(files), max: 5 }).packages).toHaveLength(5);
  });

  it('lockfiles notes a workspace root from the tracked layout files and package.json workspaces', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const LF = require('../../../../plugin/scripts/orchestrator/lib/lockfiles.js');
    expect(LF.workspaceRoot(['package.json', 'pnpm-workspace.yaml', 'turbo.json'])).toEqual(['pnpm-workspace.yaml', 'turbo.json']);
    expect(LF.workspaceRoot(new Set(['package.json']), JSON.stringify({ workspaces: { packages: ['a/*'] } }))).toEqual(['package.json']);
    expect(LF.workspaceRoot(['package.json'], '{ broken')).toEqual([]);
    expect(LF.workspaceRoot(['package.json'], JSON.stringify({ name: 'one' }))).toEqual([]);
  });

  it('survives broken files and a missing list function', () => {
    expect(W.readWorkspaces(fsLike({ 'package.json': '{ not json', 'pnpm-workspace.yaml': 'packages:\n  - ok/*\n' }))).toMatchObject({ tools: ['pnpm'] });
    const noList = { exists: (f: string) => f === 'package.json' || f === 'tools/a/package.json', read: (f: string) => (f === 'package.json' ? JSON.stringify({ workspaces: ['tools/a', 'packages/*'] }) : f === 'tools/a/package.json' ? pkg('a') : null) };
    expect(dirs(W.readWorkspaces(noList))).toEqual(['tools/a']);
  });
});

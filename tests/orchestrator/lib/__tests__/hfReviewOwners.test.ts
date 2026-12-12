// HF-6 (flow audit 12.12): a task in review holds only the owned paths its branch changed in the merge ownership check
// (lib/mergeGuard.js foreignOwners opts.changedOf, branchChangedOf). Running and picked tasks keep their whole list.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');

const me = { id: 'A', owned_files: ['src/a.js'] };
const opts = (changed: Record<string, string[] | null>) => ({ sharedPatchCollides: true, changedOf: (o: { id: string }) => changed[o.id] ?? null });

describe('HF-6: foreignOwners with changedOf', () => {
  it('a review task that did not change an owned file does not hold it; one that changed it does', () => {
    const b = { id: 'B', status: 'review', owned_files: ['src/shared.js', 'src/b.js'] };
    expect(MG.foreignOwners(['src/shared.js'], me, [me, b], opts({ B: ['src/b.js'] }))).toEqual([]);
    expect(MG.foreignOwners(['src/shared.js'], me, [me, b], opts({ B: ['src/shared.js'] })).map((x: { owner: string }) => x.owner)).toEqual(['B']);
  });

  it('not known (null) keeps the whole owned list, and running tasks always keep it', () => {
    const b = { id: 'B', status: 'review', owned_files: ['src/shared.js'] };
    const c = { id: 'C', status: 'running', owned_files: ['src/run.js'] };
    expect(MG.foreignOwners(['src/shared.js'], me, [me, b], opts({ B: null })).map((x: { owner: string }) => x.owner)).toEqual(['B']);
    expect(MG.foreignOwners(['src/run.js'], me, [me, c], opts({ C: [] })).map((x: { owner: string }) => x.owner)).toEqual(['C']);
  });

  it('without changedOf nothing changes (the whole list of a review task holds)', () => {
    const b = { id: 'B', status: 'review', owned_files: ['src/shared.js'] };
    expect(MG.foreignOwners(['src/shared.js'], me, [me, b], { sharedPatchCollides: true }).map((x: { owner: string }) => x.owner)).toEqual(['B']);
  });
});

describe('HF-6b: branchChangedOf reads the task branch (prefix or own branch) with non-ASCII paths as written', () => {
  const git = (cwd: string, ...a: string[]) => {
    const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: cleanEnv() });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  it('lists the changed paths of <prefix><id> and of a custom branch field', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf6b-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(dir, 'base.txt'), 'x\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'base');
    git(dir, 'checkout', '-qb', 'work/B');
    fs.writeFileSync(path.join(dir, 'blåbær.txt'), 'b\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'b');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'branch', 'custom-C', 'work/B');
    const of = MG.branchChangedOf({ cwd: dir, base: 'main', branchPrefix: 'work/' });
    expect(of({ id: 'B' })).toEqual(['blåbær.txt']);
    expect(of({ id: 'C', branch: 'custom-C' })).toEqual(['blåbær.txt']);
    expect(of({ id: 'NONE' })).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

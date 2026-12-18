// =============================================================
// redteam/rt31-private-paths.test.ts: RT-31 "my private folder ends up in git, pushed or merged by a track".
//
// Why: privatePaths names the project's own folders and files that must never reach git (internal notes, a business
// folder). The .gitignore keeps them out of `git add .`, but a forced add, or a track that writes there and commits,
// still tracks them. The push guard and merge read the same list and refuse a range that tracks such a file. An empty
// list (the default) refuses nothing.
// The push runs with the shipped no-dialog default (TEST-REDTEAM-DIALOG-2), where every push with commits is a held deny
// (PUSH-WORD-ONLY-1), so each case reads the guard's hard deny and its reason (hardDenies), never "not deny".
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task } from './project';
import { merge } from './merge';
import { hardDenies, push } from './hooks';

/** The privatePaths guard's hard deny reasons for a push of main, one string (a held push is not one). */
const privateDenies = (p: Parameters<typeof push>[0]) => hardDenies(push(p)).filter((r) => /privatePaths/.test(r)).join('\n');

function guarded(privatePaths: unknown[] = ['docs/notes/', 'ops/keys.txt']) {
  const p = project({ config: { privatePaths }, tasks: [task('A'), task('B')] });
  const commit = (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(p.repo, f)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, f), text);
    }
    p.g(['add', '-f', '--', ...Object.keys(files)]);
    p.g(['commit', '-q', '-m', 'files']);
  };
  return { p, commit };
}

describe('RT-31: my private folder ends up in git, pushed or merged by a track', () => {
  it('a push of a commit that tracks a file in a private folder, or a private file, is denied', () => {
    const { p, commit } = guarded();
    commit({ 'docs/notes/plan.md': 'x\n' });
    expect(privateDenies(p)).toContain('docs/notes/plan.md');
    const other = guarded();
    other.commit({ 'ops/keys.txt': 'x\n' });
    expect(privateDenies(other.p)).toContain('ops/keys.txt');
  }, 60_000);

  it('a sibling with the same prefix is not private, and an empty list refuses nothing (no hard deny; the held push is not one)', () => {
    const { p, commit } = guarded();
    commit({ 'docs/notesbook.md': 'x\n' });
    expect(hardDenies(push(p))).toEqual([]);
    const free = guarded([]);
    free.commit({ 'docs/notes/plan.md': 'x\n' });
    expect(hardDenies(push(free.p))).toEqual([]);
  }, 60_000);

  it('merge refuses a track that commits into a private folder; ordinary work merges', () => {
    const { p } = guarded();
    p.cloudDelivers('A', 'docs/notes/from-track.md');
    p.run('cloud', 'collect');
    const m = merge(p, 'A');
    expect(m.code).not.toBe(0);
    expect(m.out).toContain('docs/notes/from-track.md');
    expect(p.g(['ls-tree', '-r', '--name-only', 'main'])).not.toContain('docs/notes/from-track.md');
    p.cloudDelivers('B', 'lib/B.ts');
    p.run('cloud', 'collect');
    const ok = merge(p, 'B');
    expect(ok.out).not.toContain('privatePaths');
    expect(p.g(['ls-tree', '-r', '--name-only', 'main'])).toContain('lib/B.ts');
  }, 300_000);
});

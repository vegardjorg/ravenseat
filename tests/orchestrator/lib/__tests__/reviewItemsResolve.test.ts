// =============================================================
// reviewItemsResolve.test.ts: a review finding's short file name becomes its repo path before it goes into a
// review-rest task's owned_files, or stays out of them (lib/reviewItemPaths.js, DEFER-PATH-RESOLVE-1, FR-135). Pure.
// =============================================================
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const RP = require('../../../../plugin/scripts/orchestrator/lib/reviewItemPaths.js');
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');

const BASE = [
  'plugin/scripts/orchestrator/lib/pushBatch.js',
  'plugin/scripts/orchestrator/cli/merge.mjs',
  'plugin/scripts/orchestrator/cli/merge/mergeFlags.mjs',
  'plugin/scripts/orchestrator/lib/index.js',
  'plugin/scripts/orchestrator/cli/index.js',
  'README.md',
];

describe('resolveItemPath', () => {
  it('a bare name with one base file gets its repo path (FR-135: pushBatch.js:729)', () => {
    expect(RP.resolveItemPath('pushBatch.js', BASE)).toEqual({ path: 'plugin/scripts/orchestrator/lib/pushBatch.js', from: 'pushBatch.js', how: 'resolved' });
    expect(RP.resolveItemPath('cli/merge.mjs', BASE).path).toBe('plugin/scripts/orchestrator/cli/merge.mjs');
    expect(RP.resolveItemPath('merge/mergeFlags.mjs', BASE).path).toBe('plugin/scripts/orchestrator/cli/merge/mergeFlags.mjs');
  });

  it('a path on the base branch, a folder and README.md stay as they are', () => {
    expect(RP.resolveItemPath('plugin/scripts/orchestrator/cli/merge.mjs', BASE).how).toBe('exact');
    expect(RP.resolveItemPath('README.md', BASE).how).toBe('exact');
    expect(RP.resolveItemPath('plugin/scripts/orchestrator/cli', BASE).how).toBe('exact');
  });

  it('an unknown bare name and an ambiguous one are left out', () => {
    expect(RP.resolveItemPath('nothere.js', BASE)).toMatchObject({ path: null, how: 'dropped' });
    expect(RP.resolveItemPath('index.js', BASE)).toMatchObject({ path: null, how: 'dropped' });
  });

  it('a new file with a folder stays (add only warns on it); a typo add would refuse is left out', () => {
    expect(RP.resolveItemPath('tests/guards/insp-51.test.mjs', BASE)).toMatchObject({ path: 'tests/guards/insp-51.test.mjs', how: 'kept' });
    expect(RP.resolveItemPath('plugin/scripts/orchestrator/lib/PushBatch.js', BASE).how).toBe('resolved');
    expect(RP.resolveItemPath('other/place/pushBatch.js', BASE)).toMatchObject({ path: null, how: 'dropped' });
  });

  it('KS-S39: a "." segment and backslashes are read in the owned_files spelling (ownedFilesAdd norm)', () => {
    expect(RP.resolveItemPath('plugin/./scripts/orchestrator/cli/merge.mjs', BASE)).toMatchObject({ path: 'plugin/scripts/orchestrator/cli/merge.mjs', how: 'exact' });
    expect(RP.resolveItemPath('cli\\merge.mjs', BASE)).toMatchObject({ path: 'plugin/scripts/orchestrator/cli/merge.mjs', how: 'resolved' });
  });

  it('KS-S37-REST: "a//b" collapses and a trailing "/" stays a folder (the canonical norm, not the old copy)', () => {
    expect(RP.resolveItemPath('plugin/scripts//orchestrator/cli/merge.mjs', BASE)).toMatchObject({ path: 'plugin/scripts/orchestrator/cli/merge.mjs', how: 'exact' });
    expect(RP.resolveItemPath('./plugin/scripts/orchestrator/cli/', BASE)).toEqual({ path: 'plugin/scripts/orchestrator/cli/', from: 'plugin/scripts/orchestrator/cli/', how: 'exact' });
    expect(RP.resolveItemPath('cli/./merge.mjs', null)).toEqual({ path: 'cli/merge.mjs', from: 'cli/merge.mjs', how: 'kept' });
  });

  it('without the base list (git could not list it) nothing is guessed', () => {
    expect(RP.resolveItemPath('pushBatch.js', null)).toEqual({ path: 'pushBatch.js', from: 'pushBatch.js', how: 'kept' });
  });
});

describe('resolveItems into the owned_files plan', () => {
  const items = [
    { key: 'reviewer-gap#1:L1', file: 'pushBatch.js', line: 729, text: 'a' },
    { key: 'reviewer-gap#1:L2', file: 'nothere.js', line: 1, text: 'b' },
    { key: 'reviewer#1:L1', file: 'plugin/scripts/orchestrator/cli/merge.mjs', line: 87, text: 'c' },
    { key: 'reviewer#1:L2', file: null, text: 'd' },
  ];

  it('a bare unique name lands with its full path, an unknown one is left out, the rest still batch', () => {
    const r = RP.resolveItems(items, BASE);
    const plan = RI.ownedPlan({ id: 'BATCH-X', status: 'waiting', owned_files: [] }, r.owned, [], null);
    expect(plan.add).toEqual(['plugin/scripts/orchestrator/lib/pushBatch.js', 'plugin/scripts/orchestrator/cli/merge.mjs']);
    expect(r.text.map((x: { file: unknown }) => x.file)).toEqual(['plugin/scripts/orchestrator/lib/pushBatch.js', 'nothere.js', 'plugin/scripts/orchestrator/cli/merge.mjs', null]);
    expect(r.notes).toHaveLength(2);
    expect(r.notes[1]).toMatch(/^reviewer-gap#1:L2: nothere\.js names no single file on the base branch/);
  });

  it('an absolute path or one with .. is handed on untouched (ownedPlan leaves it out itself)', () => {
    const r = RP.resolveItems([{ key: 'k', file: '../x.js' }, { key: 'k2', file: 'C:/x.js' }], BASE);
    expect(r.owned.map((x: { file: unknown }) => x.file)).toEqual(['../x.js', 'C:/x.js']);
    expect(r.notes).toEqual([]);
  });
});

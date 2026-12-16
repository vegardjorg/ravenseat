// =============================================================
// autoOwnsNewTest.test.ts: the OWN-2 rule for an added test file (lib/mergeGuard.js autoOwnsNewTest) and its reuse in
// the review package's drift count (lib/scopeNotes.js driftFacts `added`, addedPaths), EX-S19 (OWN-2 review L2).
//
// Locks: the merge guard and driftFacts agree on an added __tests__ test file (owned when the task owns a non-test file,
// drift when it owns only tests); a changed test file still drifts in both; a file on the floor is never auto-owned.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const G = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js');
const SN = require('../../../../plugin/scripts/orchestrator/lib/scopeNotes.js');

const NEW = 'lib/__tests__/x.test.ts';

describe('autoOwnsNewTest', () => {
  it('a test file under __tests__ counts as owned when the task owns a non-test file', () => {
    expect(G.autoOwnsNewTest(NEW, ['lib/x.js'])).toBe(true);
    expect(G.autoOwnsNewTest('tests/far/away/__tests__/y.test.mjs', ['CHANGELOG.md'])).toBe(true);
  });

  it('no allowance for a task that owns only tests, owns nothing, or for a file that is no test', () => {
    expect(G.autoOwnsNewTest(NEW, ['tests/__tests__/a.test.ts'])).toBe(false);
    expect(G.autoOwnsNewTest(NEW, [])).toBe(false);
    expect(G.autoOwnsNewTest('lib/__tests__/helper.ts', ['lib/x.js'])).toBe(false);
    expect(G.autoOwnsNewTest(NEW, ['lib/x.js'], [])).toBe(false);
    expect(G.autoOwnsNewTest(NEW, ['lib/x.js'], [1])).toBe(false);
  });

  it('never a file on the floor', () => {
    expect(G.autoOwnsNewTest('.claude/__tests__/x.test.ts', ['lib/x.js'])).toBe(false);
  });

  it('assessGuard uses the same rule: autoOwned for an added file only', () => {
    const add = G.assessGuard({ changes: [{ status: 'A', paths: [NEW] }], ownedFiles: ['lib/x.js'], protectedPaths: [] });
    expect(add.autoOwned).toEqual([NEW]);
    const mod = G.assessGuard({ changes: [{ status: 'M', paths: [NEW] }], ownedFiles: ['lib/x.js'], protectedPaths: [] });
    expect(mod.autoOwned).toEqual([]);
    expect(mod.drift).toEqual([NEW]);
  });
});

describe('driftFacts agrees with the merge guard', () => {
  const task = { owned_files: ['lib/x.js'] };

  it('an added test file is no drift; the same file only changed still is', () => {
    expect(SN.driftFacts(['lib/x.js', NEW], task, { added: [NEW] }).outside).toBe(0);
    expect(SN.driftFacts(['lib/x.js', NEW], task).outside).toBe(1);
  });

  it('a task that owns only tests gets no allowance here either', () => {
    expect(SN.driftFacts([NEW], { owned_files: ['tests/__tests__/a.test.ts'] }, { added: [NEW] }).outside).toBe(1);
  });

  it('addedPaths reads the new files of a unified diff', () => {
    const diff = [
      `diff --git a/${NEW} b/${NEW}`,
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      `+++ b/${NEW}`,
      '@@ -0,0 +1 @@',
      '+x',
      'diff --git a/lib/x.js b/lib/x.js',
      'index 2222222..3333333 100644',
      '--- a/lib/x.js',
      '+++ b/lib/x.js',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n');
    expect(SN.addedPaths(diff)).toEqual([NEW]);
  });
});

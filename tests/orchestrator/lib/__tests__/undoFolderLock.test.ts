// =============================================================
// undoFolderLock.test.ts: cli/undo.mjs isFolderLock, EX-S19 (EX-S17 review L1).
//
// Locks: the merge lock folder of the data folder is the lock folder; an old merge.lock file is not; a file with the
// same base name in another folder is not (the whole resolved path counts, not the base name); no file is not.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ML = require('../../../../plugin/scripts/orchestrator/lib/mergeLock.js');

describe('isFolderLock', () => {
  // Only a path string: nothing is written there.
  const folder = path.resolve('fake-data-folder');

  it('the lock folder of this data folder, also as a relative spelling of the same path', async () => {
    const { isFolderLock } = await import('../../../../plugin/scripts/orchestrator/cli/undo.mjs');
    const lock = ML.lockFile(folder);
    expect(isFolderLock(lock, folder)).toBe(true);
    expect(isFolderLock(path.join(folder, 'x', '..', path.basename(lock)), folder)).toBe(true);
  });

  it('the same base name in another folder, an old merge.lock file and no file are not', async () => {
    const { isFolderLock } = await import('../../../../plugin/scripts/orchestrator/cli/undo.mjs');
    const lock = ML.lockFile(folder);
    expect(isFolderLock(path.join(folder, 'elsewhere', path.basename(lock)), folder)).toBe(false);
    expect(isFolderLock(path.join(folder, 'merge.lock'), folder)).toBe(false);
    expect(isFolderLock(null, folder)).toBe(false);
    expect(isFolderLock('', folder)).toBe(false);
  });
});

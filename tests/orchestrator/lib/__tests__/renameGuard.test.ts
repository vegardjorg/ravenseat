// =============================================================
// renameGuard.test.ts: no raw fs.renameSync in the plugin's source outside lib/stateFile.js and a short allow list.
//
// Why: on Windows a rename over a file another process holds open for a moment (the board reading it, an antivirus or
// indexer scan) fails with EPERM, EBUSY or EACCES. lib/stateFile.js renameWithRetry retries those with a short backoff.
// Every atomic write (temporary file, then a rename over the real one) goes through it, so a new raw rename fails this
// test. The allow list holds only renames where one attempt IS the meaning (taking over a stale lock), each with a reason.
// Tests (__tests__) and node_modules are not scanned.
// A new state file: register its family in lib/store/families.js and write it with lib/store/fileBackend.js (writeJson or
// writeText), which renames through renameWithRetry and removes its tmp file on a failure (ARCHITECTURE.md, the storage layer).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { rawRenameLines, readRenameAllowed } from '../../../../scripts/lib/repoGuardScans.mjs';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const ALLOWED: Record<string, { count: number; why: string }> = readRenameAllowed(REPO);
const ROOTS = ['plugin', 'scripts'].map((d) => path.join(REPO, d));
// The scan lives in scripts/lib/repoGuardScans.mjs, the allow list in redteam/renameAllowed.baseline.json, so `ravenseat gates --precheck` runs the same check
// on the changed files (PRECHECK-GUARDS-1). A new raw rename needs an entry in redteam/renameAllowed.baseline.json, with a reason.

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '__tests__' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(full, out);
    else if (/\.(c|m)?js$/.test(e.name)) out.push(full);
  }
  return out;
}

/** Raw renames per file, comment lines left out. */
function rawRenames(): Record<string, number[]> {
  const found: Record<string, number[]> = {};
  for (const root of ROOTS) {
    for (const file of sourceFiles(root)) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      const lines = rawRenameLines(fs.readFileSync(file, 'latin1'));
      if (lines.length) found[rel] = lines;
    }
  }
  return found;
}

describe('raw renames', () => {
  it('go through renameWithRetry everywhere except the allow list', () => {
    const found = rawRenames();
    const extra = Object.entries(found)
      .filter(([file, lines]) => lines.length > (ALLOWED[file]?.count ?? 0))
      .map(([file, lines]) => `${file}:${lines.join(',')}`);
    expect(extra).toEqual([]);
  });

  it('the allow list is not stale (each entry still has its renames)', () => {
    const found = rawRenames();
    for (const [file, { count }] of Object.entries(ALLOWED)) expect([file, found[file]?.length ?? 0]).toEqual([file, count]);
  });
});

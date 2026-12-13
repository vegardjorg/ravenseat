// WT-VITEST-1 (13.12): `npx vitest run <files>` from a lower-case drive (c:\...) in a track worktree whose node_modules
// is a junction failed every file with "Vitest failed to find the runner" (reproduced 13.12 in a fresh worktree with a
// junction: lower-case cwd red, upper-case cwd green). vitest.config.mjs gives the working folder the drive letter of
// vitest's real path before vitest starts its pools; a plain node_modules keeps the letter as it is.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('WT-VITEST-1: the config runs from a lower-case drive in a junction worktree', () => {
  it('vitest.config.mjs matches the working folder drive letter to the real path of node_modules/vitest', () => {
    const cfg = fs.readFileSync(path.join(ROOT, 'vitest.config.mjs'), 'utf8');
    expect(cfg).toMatch(/fs\.realpathSync\(path\.join\(cwd, 'node_modules', 'vitest'\)\)/);
    expect(cfg).toMatch(/process\.chdir\(real\[0\] \+ cwd\.slice\(1\)\)/);
  });
});

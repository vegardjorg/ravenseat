// =============================================================
// testPickScanCache.test.ts: the test-pick scan cache has one file per script version (SCAN-SALT-1).
//
// Why: the cache lives in the git common dir, shared by main and every worktree. With one file for all versions, a run
// from an older worktree (another test-changed.mjs, another salt) rewrote it, and the next run on main parsed every
// file again (scan_hits 0). Each salt now has its own file, and only the newest 2 are kept.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadScanCache,
  pruneScanCaches,
  SCAN_CACHE_GRACE_MS,
  saveScanCache,
  scanCacheFileIn,
} from '../../../../scripts/test-changed.mjs';

const dirs: string[] = [];
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-salt-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const SALT_A = 'aaaaaaaa1111111111111111111111111111111a';
const SALT_B = 'bbbbbbbb2222222222222222222222222222222b';
const SALT_C = 'cccccccc3333333333333333333333333333333c';
const FILES: Record<string, string> = {
  'src/a.ts': "import { b } from './b';\nexport const a = b + 'x';\n",
  'src/b.ts': "export const b = 'y';\n",
  'src/c.ts': "import fs from 'node:fs';\nexport const c = fs;\n",
};

/** One pick run of the script version `salt` in the git common dir `dir`: load, scan every file, save, prune. */
function run(dir: string, salt: string) {
  const file = scanCacheFileIn(dir, salt);
  const cache = loadScanCache(file, salt);
  for (const [p, text] of Object.entries(FILES)) cache.scan(p, text);
  saveScanCache(file, cache);
  pruneScanCaches(file);
  return { ...cache.stats };
}

const cacheFiles = (dir: string) => fs.readdirSync(path.join(dir, 'ravenseat')).filter((f) => f.startsWith('test-pick-scan'));

describe('scan cache per script version (SCAN-SALT-1)', () => {
  it('A1: two script versions alternate runs and both keep their scan hits', () => {
    const dir = tmpDir();
    expect(run(dir, SALT_A)).toEqual({ hits: 0, misses: 3 });
    expect(run(dir, SALT_B)).toEqual({ hits: 0, misses: 3 });
    // the older worktree's run (B) no longer wipes main's (A) cache, and the other way round
    expect(run(dir, SALT_A)).toEqual({ hits: 3, misses: 0 });
    expect(run(dir, SALT_B)).toEqual({ hits: 3, misses: 0 });
    expect(run(dir, SALT_A)).toEqual({ hits: 3, misses: 0 });
  });

  it('names the file by the first 8 characters of the salt', () => {
    const dir = tmpDir();
    expect(path.basename(scanCacheFileIn(dir, SALT_A))).toBe('test-pick-scan-aaaaaaaa.json');
    expect(path.dirname(scanCacheFileIn(dir, SALT_A))).toBe(path.join(dir, 'ravenseat'));
    // a salt with odd characters still gives a plain file name
    expect(path.basename(scanCacheFileIn(dir, 'un/re:ad-1'))).toMatch(/^test-pick-scan-[0-9a-z]{1,8}\.json$/);
  });

  it('A2: at most 2 scan cache files remain, the current one always among them', () => {
    const dir = tmpDir();
    run(dir, SALT_A);
    run(dir, SALT_B);
    // an older script's single unsalted file is removed too
    fs.writeFileSync(path.join(dir, 'ravenseat', 'test-pick-scan.json'), '{}');
    // make A clearly the oldest, then a third version runs
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(scanCacheFileIn(dir, SALT_A), old, old);
    run(dir, SALT_C);
    expect(cacheFiles(dir).sort()).toEqual(['test-pick-scan-bbbbbbbb.json', 'test-pick-scan-cccccccc.json']);
    // a run that only hits (nothing new to write) still counts as recent use, so it is kept
    const older = new Date(Date.now() - 7200_000);
    fs.utimesSync(scanCacheFileIn(dir, SALT_C), old, old);
    fs.utimesSync(scanCacheFileIn(dir, SALT_B), older, older);
    expect(run(dir, SALT_B)).toEqual({ hits: 3, misses: 0 });
    run(dir, SALT_A);
    expect(cacheFiles(dir).sort()).toEqual(['test-pick-scan-aaaaaaaa.json', 'test-pick-scan-bbbbbbbb.json']);
  });

  it('cicd-RV4: three versions in use at once keep all three caches within the grace time, and hit on every run', () => {
    const dir = tmpDir();
    for (const s of [SALT_A, SALT_B, SALT_C]) run(dir, s);
    expect(cacheFiles(dir)).toHaveLength(3);
    for (const s of [SALT_A, SALT_B, SALT_C]) expect(run(dir, s)).toEqual({ hits: 3, misses: 0 });
    // once a version has not been used for longer than the grace time, the prune drops it
    const old = new Date(Date.now() - SCAN_CACHE_GRACE_MS - 60_000);
    fs.utimesSync(scanCacheFileIn(dir, SALT_A), old, old);
    run(dir, SALT_C);
    expect(cacheFiles(dir).sort()).toEqual(['test-pick-scan-bbbbbbbb.json', 'test-pick-scan-cccccccc.json']);
  });

  it('cicd-RV4: an old leftover temp file of a failed save is removed; a fresh one (a save in flight) is not', () => {
    const dir = tmpDir();
    run(dir, SALT_A);
    const folder = path.join(dir, 'ravenseat');
    const oldTmp = path.join(folder, 'test-pick-scan-aaaaaaaa.json.123.1700000000000.tmp');
    const freshTmp = path.join(folder, 'test-pick-scan-bbbbbbbb.json.456.1700000000001.tmp');
    const unrelated = path.join(folder, 'other.json.1.2.tmp');
    for (const f of [oldTmp, freshTmp, unrelated]) fs.writeFileSync(f, '{}');
    const old = new Date(Date.now() - SCAN_CACHE_GRACE_MS - 60_000);
    fs.utimesSync(oldTmp, old, old);
    fs.utimesSync(unrelated, old, old);
    pruneScanCaches(scanCacheFileIn(dir, SALT_A));
    expect(fs.existsSync(oldTmp)).toBe(false);
    expect(fs.existsSync(freshTmp)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
  });

  it('pruning a missing folder or file never throws', () => {
    const dir = tmpDir();
    expect(() => pruneScanCaches(scanCacheFileIn(dir, SALT_A))).not.toThrow();
  });
});

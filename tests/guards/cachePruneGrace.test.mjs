// Gate GATE-20: a cache prune that keeps only the newest N files must also keep every file used within a grace time.
// Without the grace time, three or more script versions in use at once (main plus two older worktrees) each prune the
// others' cache on every run, so every run parses all files again, and a run can delete a file another run is reading
// or writing right now.
// Seen in KS-S17 / cicd-RV4 (scripts/test-changed.mjs pruneScanCaches before eb60d32d:
// `const drop = [...others.slice(Math.max(0, keep - 1)), ...]`, newest N only); the fix keeps a file whose mtime is
// within SCAN_CACHE_GRACE_MS and drops leftover temp files only once they are older than that.
//
// A behaviour check on temp folders (no network, no git, no child process, well under a second). The same property
// check (pruneViolations) runs on the real pruneScanCaches and on a minimal reproduction of the bug kept below
// (newestOnlyPrune), so the check is shown red on every run. The prune must still prune: files past both the keep
// count and the grace time are deleted, or a "fix" that never deletes would pass.
// Exceptions: none (one function is checked).
//
// Run: node --test tests/guards/cachePruneGrace.test.mjs
// GATE20_MODULE points the check at another copy of scripts/test-changed.mjs, only for the red-first run on the code
// before the fix (for example a `git archive eb60d32d^ scripts` export).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE = process.env.GATE20_MODULE
  ? path.resolve(process.env.GATE20_MODULE)
  : path.join(REPO, 'scripts', 'test-changed.mjs');
if (process.env.GATE20_MODULE) console.error(`cachePruneGrace: GATE20_MODULE is set, checking ${MODULE} instead of this tree`);
const mod = await import(pathToFileURL(MODULE).href);

// The module's own grace time (the code before the fix has none: 10 minutes, the value the fix chose).
const GRACE_MS = mod.SCAN_CACHE_GRACE_MS ?? 10 * 60_000;
const KEEP = 2;
const dirs = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function freshDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gate20-'));
  dirs.push(d);
  return d;
}

function put(dir, name, ageMs) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, '{}');
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(p, t, t);
  return p;
}

/**
 * The broken shape, kept as the reproduction: keeps the current file and the newest keep-1 others, deletes the rest
 * whatever their age (scripts/test-changed.mjs before eb60d32d).
 */
function newestOnlyPrune(file, keep = KEEP) {
  const dir = path.dirname(file);
  const own = path.basename(file);
  const others = fs
    .readdirSync(dir)
    .filter((n) => n !== own && /^test-pick-scan(-[0-9a-z]{1,8})?\.json$/.test(n))
    .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map((x) => x.n);
  for (const n of others.slice(Math.max(0, keep - 1))) fs.rmSync(path.join(dir, n), { force: true });
}

/** Runs the prune on three scenarios and gives one line per broken expectation (empty: the prune is right). */
function pruneViolations(prune) {
  const out = [];
  const gone = (p) => !fs.existsSync(p);

  // 1. Four versions in use within the grace time, keep 2: none may evict another.
  {
    const dir = freshDir();
    const own = put(dir, 'test-pick-scan-aaaaaaaa.json', 0);
    const others = [
      put(dir, 'test-pick-scan-bbbbbbbb.json', 60_000),
      put(dir, 'test-pick-scan-cccccccc.json', 2 * 60_000),
      put(dir, 'test-pick-scan-dddddddd.json', GRACE_MS - 60_000),
    ];
    prune(own, KEEP, { graceMs: GRACE_MS, now: Date.now() });
    if (gone(own)) out.push('the current cache file was deleted');
    for (const p of others) if (gone(p)) out.push(`${path.basename(p)}, used within the grace time, was deleted past keep=${KEEP}`);
  }

  // 2. Past both the keep count and the grace time: the prune still deletes, and keeps the newest other.
  {
    const dir = freshDir();
    const own = put(dir, 'test-pick-scan-aaaaaaaa.json', 0);
    const newest = put(dir, 'test-pick-scan-bbbbbbbb.json', GRACE_MS + 60_000);
    const stale = put(dir, 'test-pick-scan-cccccccc.json', GRACE_MS + 5 * 60_000);
    prune(own, KEEP, { graceMs: GRACE_MS, now: Date.now() });
    if (gone(own)) out.push('the current cache file was deleted (stale case)');
    if (gone(newest)) out.push('the newest other cache file was deleted although it is within keep');
    if (!gone(stale)) out.push('a cache file past keep and past the grace time was not deleted (the prune no longer prunes)');
  }

  // 3. A temp file of a save in flight is kept; an old leftover one is deleted.
  {
    const dir = freshDir();
    const own = put(dir, 'test-pick-scan-aaaaaaaa.json', 0);
    const fresh = put(dir, 'test-pick-scan-aaaaaaaa.json.111.222.tmp', 1_000);
    const old = put(dir, 'test-pick-scan-bbbbbbbb.json.333.444.tmp', GRACE_MS + 60_000);
    prune(own, KEEP, { graceMs: GRACE_MS, now: Date.now() });
    if (gone(fresh)) out.push('a fresh temp file (a save in flight) was deleted');
    if (!gone(old)) out.push('a leftover temp file older than the grace time was not deleted');
  }
  return out;
}

test('GATE-20 reproduction: the newest-N-only prune is caught (the check is red on the bug)', () => {
  const v = pruneViolations(newestOnlyPrune);
  assert.ok(v.some((l) => l.includes('within the grace time')), `the check missed the reproduction: ${JSON.stringify(v)}`);
});

test('GATE-20: pruneScanCaches keeps every cache and temp file used within the grace time, and still prunes the rest', () => {
  assert.equal(typeof mod.pruneScanCaches, 'function', `${MODULE} exports no pruneScanCaches`);
  assert.deepEqual(pruneViolations(mod.pruneScanCaches), []);
});

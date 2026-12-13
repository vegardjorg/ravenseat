// =============================================================
// tempSweep.test.ts (TSTL-7): the sweep at the start of a test run (redteam/project.ts sweepOldTempFolders, called by
// the run's globalSetup) removes only our test folders older than one day, on a fake temp root, never the real one:
//   - an old ravenseat-, rs- or queue- folder goes,
//   - a newer one with the same prefix stays, and so do other names, files with our prefix and links,
//   - a link inside an old folder is unlinked, never followed: the folder it points to keeps its files.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SWEEP_AGE_MS, sweepOldTempFolders } from './redteam/project';

const NOW = Date.now();
const OLD = (NOW - SWEEP_AGE_MS - 3_600_000) / 1000;
const NEW = (NOW - SWEEP_AGE_MS + 3_600_000) / 1000;

let fake = '';
afterEach(() => {
  if (fake) fs.rmSync(fake, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fake = '';
});

/** A folder in the fake root with one file, its time set after its content was written. */
function folder(name: string, secs: number) {
  const dir = path.join(fake, 'tmp', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'f.txt'), 'x');
  fs.utimesSync(dir, secs, secs);
  return dir;
}

describe('sweepOldTempFolders (TSTL-7)', () => {
  it('removes our prefixes older than a day; keeps newer ones, other names, files and links', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    folder('ravenseat-wait-abc123', OLD);
    folder('rs-recipes-xyz', OLD);
    folder('queue-ct-repo-1', OLD);
    folder('ravenseat-fresh-1', NEW);
    folder('other-tool-old', OLD);
    folder('ravenseatish-old', OLD);
    fs.writeFileSync(path.join(root, 'rs-rtrun-a.ledger'), 'x');
    fs.utimesSync(path.join(root, 'rs-rtrun-a.ledger'), OLD, OLD);
    const outside = folder('kept-target', OLD);
    fs.symlinkSync(outside, path.join(root, 'rs-link-old'), 'junction');

    const r = sweepOldTempFolders({ root, now: NOW });

    expect(r.removed.sort()).toEqual(['queue-ct-repo-1', 'ravenseat-wait-abc123', 'rs-recipes-xyz']);
    expect(r.failed).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(['kept-target', 'other-tool-old', 'ravenseat-fresh-1', 'ravenseatish-old', 'rs-link-old', 'rs-rtrun-a.ledger']);
  });

  it('a link inside an old folder is unlinked, never followed', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    const target = path.join(fake, 'main-node_modules');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.js'), 'x');
    const dir = folder('queue-wt-old', NEW);
    fs.symlinkSync(target, path.join(dir, 'node_modules'), 'junction');
    fs.utimesSync(dir, OLD, OLD);

    expect(sweepOldTempFolders({ root, now: NOW }).removed).toEqual(['queue-wt-old']);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readFileSync(path.join(target, 'keep.js'), 'utf8')).toBe('x');
  });

  it('a missing root is no error', () => {
    expect(sweepOldTempFolders({ root: path.join(os.tmpdir(), 'tstl7-none', 'gone'), now: NOW })).toEqual({ removed: [], failed: [] });
  });
});

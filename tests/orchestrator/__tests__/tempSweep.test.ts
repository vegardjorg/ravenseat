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
import { SWEEP_AGE_MS, sweepOldTempFolders, sweepTakes } from './redteam/project';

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
  fs.utimesSync(path.join(dir, 'f.txt'), secs, secs);
  fs.utimesSync(dir, secs, secs);
  return dir;
}

describe('sweepOldTempFolders (TSTL-7)', () => {
  it('removes our prefixes older than a day; keeps newer ones, other names, files and links', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    folder('ravenseat-wait-abc123', OLD);
    folder('rs-recipes-xyz789', OLD);
    folder('queue-ct-repo-Ab12Cd', OLD);
    folder('ravenseat-fresh-1', NEW);
    folder('other-tool-old', OLD);
    folder('ravenseatish-old', OLD);
    fs.writeFileSync(path.join(root, 'rs-rtrun-a.ledger'), 'x');
    fs.utimesSync(path.join(root, 'rs-rtrun-a.ledger'), OLD, OLD);
    const outside = folder('kept-target', OLD);
    fs.symlinkSync(outside, path.join(root, 'rs-link-old123'), 'junction');

    const r = sweepOldTempFolders({ root, now: NOW });

    expect(r.removed.sort()).toEqual(['queue-ct-repo-Ab12Cd', 'ravenseat-wait-abc123', 'rs-recipes-xyz789']);
    expect(r.failed).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(['kept-target', 'other-tool-old', 'ravenseat-fresh-1', 'ravenseatish-old', 'rs-link-old123', 'rs-rtrun-a.ledger']);
  });

  it('a link inside an old folder is unlinked, never followed', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    const target = path.join(fake, 'main-node_modules');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.js'), 'x');
    const dir = folder('queue-wt-old123', OLD);
    fs.symlinkSync(target, path.join(dir, 'node_modules'), 'junction');
    fs.utimesSync(dir, OLD, OLD);

    expect(sweepOldTempFolders({ root, now: NOW }).removed).toEqual(['queue-wt-old123']);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readFileSync(path.join(target, 'keep.js'), 'utf8')).toBe('x');
  });

  it('a missing root is no error', () => {
    expect(sweepOldTempFolders({ root: path.join(os.tmpdir(), 'tstl7-none', 'gone'), now: NOW })).toEqual({ removed: [], failed: [] });
  });

  // Review EX-S7 r1 M1: the product keeps long-lived state in os.tmpdir() under the same prefixes (track scratchpads,
  // hook state, the gate queue). Old as they may be, the sweep never takes them.
  it('the product state folders stay, however old', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    const product = [
      'queue-track', 'queue-track-end', 'queue-track-context-guard', 'queue-write-warn', 'queue-read-hint', 'queue-loop-hint',
      'queue-skill-hint', 'queue-read-first', 'ravenseat-heavy', 'ravenseat-gate-queue-vegard', 'ravenseat-gate-queue-abcdef',
      'ravenseat-owner-ack-a1b2c3', 'ravenseat-kickstart-Ab12Cd', 'ravenseat-issues-Ab12Cd', 'ravenseat-review-rest-Ab12Cd',
      'ravenseat-setup-merge-Ab12Cd', 'ravenseat-restore-Ab12Cd', 'ravenseat-antigravity-Ab12Cd', 'rs-away-Ab12Cd', 'rs-batch-Ab12Cd',
    ];
    for (const n of product) folder(n, OLD);
    expect(sweepOldTempFolders({ root, now: NOW }).removed).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual([...product].sort());
  });

  it('a folder whose content changed within the day stays, though the folder itself looks old', () => {
    fake = fs.mkdtempSync(path.join(os.tmpdir(), 'tstl7-'));
    const root = path.join(fake, 'tmp');
    const dir = folder('ravenseat-wait-Zz9Yy8', OLD);
    fs.utimesSync(path.join(dir, 'f.txt'), NEW, NEW);
    expect(sweepOldTempFolders({ root, now: NOW }).removed).toEqual([]);
  });

  // Guard for new product folders: every temp name literal in the product code with our prefixes, plain or as a
  // mkdtemp prefix with a random tail, is never taken. A new product folder that would be swept turns this red.
  // EX-S19 (EX-S7 review L2): a file counts when it reaches the temp folder any way the product does (os.tmpdir,
  // mkdtemp, a TMPDIR/TEMP/TMP variable), not only through the word tmpdir. A name built from a variable is still caught
  // when its prefix is a literal: `ravenseat-${x}` gives "ravenseat-", which the sweep would take. A prefix that is
  // itself in a variable is out of reach for a text scan; PRODUCT_TEMP's comment asks for every new name.
  it('no temp folder name in the product code can be swept', () => {
    const repo = path.resolve(__dirname, '..', '..', '..');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '__tests__' || e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(m?js|cjs)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ['plugin/scripts', 'scripts']) if (fs.existsSync(path.join(repo, d))) walk(path.join(repo, d));
    const names = new Set<string>();
    for (const f of files) {
      const t = fs.readFileSync(f, 'utf8');
      if (!/tmpdir|mkdtemp|\bTMPDIR\b|\benv\.TE?MP\b|\[['"]TE?MP['"]\]/.test(t)) continue;
      for (const m of t.matchAll(/['"`]((?:ravenseat|rs|queue)-[A-Za-z0-9_.-]*)/g)) names.add(m[1]);
    }
    expect(names.size).toBeGreaterThan(10);
    const taken = [...names].filter((n) => [n, `${n}Ab12Cd`, `${n}-Ab12Cd`].some((x) => sweepTakes(x)));
    expect(taken).toEqual([]);
  });
});

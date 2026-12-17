// =============================================================
// unlock.test.ts: the pure parts of `ravenseat unlock` (cli/unlock.mjs), B7-TIDY-SWEEP-SAFE.
//
// Locks: whether a lock token's holder runs here is the pid identity rule (lib/pidIdentity.js holderAlive: pid AND
// start), never a bare pid, so a token from before the last boot whose pid was reused reads as gone; and --force is
// refused from a queue branch and from ANY linked worktree (a detached HEAD or a worktree-agent-* branch too), while the
// main checkout and a folder outside git pass. No process is started: the worktrees are made of plain files, and git's
// branch answer comes through the branchOf seam. The spawned CLI flow is in queueLock.test.ts ("ravenseat unlock").
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { runsHere, trackPlaceOf } from '../../../../plugin/scripts/orchestrator/cli/unlock.mjs';

const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** A main checkout (.git folder) and a linked worktree of it (.git file -> main/.git/worktrees/wt), as plain files. */
function trees() {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'unlock-unit-')));
  made.push(top);
  const main = path.join(top, 'main');
  const admin = path.join(main, '.git', 'worktrees', 'wt');
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(admin, 'commondir'), '../..\n');
  const wt = path.join(top, 'wt');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${admin}\n`);
  const outside = path.join(top, 'plain');
  fs.mkdirSync(outside);
  return { main, wt, outside };
}

describe('runsHere: the pid identity rule, not a bare pid', () => {
  const token = (owner: object | null) => ({ owner });
  it('asks holderAlive with the token pid and start, on this host only', () => {
    const seen: unknown[] = [];
    const alive = (h: unknown) => {
      seen.push(h);
      return true;
    };
    expect(runsHere(token({ hostname: 'box', pid: 42, started: '2026-12-17T08:00:00.000Z' }), { hostname: 'box', alive })).toBe(true);
    expect(seen).toEqual([{ pid: 42, started: '2026-12-17T08:00:00.000Z' }]);
    expect(runsHere(token({ hostname: 'other', pid: 42 }), { hostname: 'box', alive })).toBe(false);
    expect(runsHere(token(null), { hostname: 'box', alive })).toBe(false);
  });

  it('a live pid whose token started before the last boot is gone (a reused pid); the same pid with its true start runs', () => {
    const host = os.hostname();
    const beforeBoot = new Date(Date.now() - (os.uptime() + 3600) * 1000).toISOString();
    expect(runsHere(token({ hostname: host, pid: process.pid, started: beforeBoot }))).toBe(false);
    const trueStart = new Date(Date.now() - process.uptime() * 1000).toISOString();
    expect(runsHere(token({ hostname: host, pid: process.pid, started: trueStart }))).toBe(true);
  });
});

describe('trackPlaceOf: --force is refused in a track place', () => {
  it('a queue branch is a track place wherever it is checked out', () => {
    const { main } = trees();
    expect(trackPlaceOf(main, { prefix: 'queue/', branchOf: () => 'queue/A-1' })).toBe('branch queue/A-1');
  });

  it('a linked worktree is refused with a detached HEAD or an agent branch too', () => {
    const { wt } = trees();
    expect(trackPlaceOf(wt, { prefix: 'queue/', branchOf: () => 'HEAD' })).toMatch(/^a linked worktree \(.*, detached\)$/);
    expect(trackPlaceOf(path.join(wt, 'src'), { prefix: 'queue/', branchOf: () => 'worktree-agent-abc' })).toMatch(
      /^a linked worktree \(.*, branch worktree-agent-abc\)$/,
    );
  });

  it('the main checkout and a folder outside git pass', () => {
    const { main, outside } = trees();
    expect(trackPlaceOf(main, { prefix: 'queue/', branchOf: () => 'main' })).toBeNull();
    expect(trackPlaceOf(outside, { prefix: 'queue/', branchOf: () => null })).toBeNull();
  });
});

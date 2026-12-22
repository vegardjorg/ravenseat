// PPM-1: the rules of push.mode per-merge (lib/autoPush.js), its storage families and the Settings warning. Pure: no
// process, no git. AUTOPUSH-SAFE-1: the worker (cli/autoPush.mjs runAutoPush) with its git, surface check and commit
// reading handed in, so the order of fetch and push is checked without git; it writes only push-async.json and its
// locks in a temporary data folder.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pulseAutoPush, readStatus, runAutoPush, SHARE, shareDetail, statusLineOf, surfaceStop } from '../../../../plugin/scripts/orchestrator/cli/autoPush.mjs';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const F = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/settings/push.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

const READY = { mode: 'per-merge', mergeHold: false, baseHealth: 'green', secretHits: 0, behind: 0, ahead: 2, external: 0, productionIsBase: false };

describe('shouldAutoPush', () => {
  it('pushes when every check passes, and says when the base is the production branch', () => {
    expect(AP.shouldAutoPush(READY)).toEqual({ push: true, reason: 'ready', text: 'ready to push', production: false });
    expect(AP.shouldAutoPush({ ...READY, productionIsBase: true })).toMatchObject({ push: true, production: true });
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'unknown' }).push).toBe(true);
    expect(AP.shouldAutoPush({ ...READY, secretHits: [] }).push).toBe(true);
  });
  it('says no with its own reason for each block', () => {
    const cases: [object, string][] = [
      [{ mode: 'owner' }, 'not-per-merge'],
      [{ mode: 'threshold' }, 'not-per-merge'],
      [{ mergeHold: true }, 'merge-hold'],
      [{ mergeHold: ['T-1.merge-hold-1'] }, 'merge-hold'],
      [{ baseHealth: 'red' }, 'base-red'],
      [{ secretHits: 1 }, 'secret-found'],
      [{ secretHits: [{ file: 'a.js' }] }, 'secret-found'],
      [{ behind: 3 }, 'remote-ahead'],
      [{ ahead: 0 }, 'nothing-to-push'],
    ];
    const seen = new Set();
    for (const [over, reason] of cases) {
      const r = AP.shouldAutoPush({ ...READY, ...over });
      expect(r, JSON.stringify(over)).toMatchObject({ push: false, reason });
      expect(r.text, reason).toBe(AP.TEXTS[reason]);
      seen.add(reason);
    }
    expect(seen.size).toBe(6);
  });
  it('fails closed on what it could not read', () => {
    expect(AP.shouldAutoPush({ ...READY, secretHits: null }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, secretHits: -1 }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, behind: null }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, behind: 1.5 }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, ahead: null }).reason).toBe('nothing-to-push');
    expect(AP.shouldAutoPush().reason).toBe('not-per-merge');
    // AUTOPUSH-SAFE-1 (H5): commits the queue did not merge that could not be counted hold the push.
    for (const external of [null, undefined, -1, 1.5, 'x'])
      expect(AP.shouldAutoPush({ ...READY, external }), String(external)).toMatchObject({ push: false, reason: 'external-unknown' });
  });
  it('AUTOPUSH-SAFE-1 (H5): one commit the queue did not merge holds the push with the one held line', () => {
    expect(AP.shouldAutoPush({ ...READY, external: 1 })).toEqual({ push: false, reason: 'external-commits', text: '1 commit not from the queue: push by hand' });
    expect(AP.shouldAutoPush({ ...READY, external: 3 }).text).toBe('3 commits not from the queue: push by hand');
    // Nothing ahead is nothing to push, whatever the count says; a remote ahead is still said first.
    expect(AP.shouldAutoPush({ ...READY, ahead: 0, external: 3 }).reason).toBe('nothing-to-push');
    expect(AP.shouldAutoPush({ ...READY, behind: 1, external: 3 }).reason).toBe('remote-ahead');
    expect(AP.statusLine({ status: 'blocked', reason: 'external-commits', error: '2 commits not from the queue: push by hand' })).toBe('Push: held: 2 commits not from the queue: push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'external-unknown' })).toBe(`Push: held: ${AP.TEXTS['external-unknown']}`);
    expect(AP.statusLine({ status: 'blocked', reason: 'git-surface' })).toMatch(/^Push: blocked: the git hooks or config differ/);
  });
  it('checks in a fixed order: the hold before a red base before the secret scan before the remote', () => {
    expect(AP.shouldAutoPush({ ...READY, mergeHold: true, baseHealth: 'red', secretHits: 2, behind: 1, ahead: 0 }).reason).toBe('merge-hold');
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'red', secretHits: 2, behind: 1 }).reason).toBe('base-red');
    expect(AP.shouldAutoPush({ ...READY, secretHits: 2, behind: 1 }).reason).toBe('secret-found');
    expect(AP.shouldAutoPush({ ...READY, behind: 1, ahead: 0 }).reason).toBe('remote-ahead');
  });
});

describe('coalescePlan', () => {
  it('before a round: the lock busy leaves the tip pending, else take the lock', () => {
    expect(AP.coalescePlan({ lockBusy: true, pendingTip: 'b' })).toMatchObject({ action: 'leave-pending', tip: 'b' });
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: 'b' })).toMatchObject({ action: 'take-lock' });
    expect(AP.coalescePlan()).toMatchObject({ action: 'take-lock', tip: null });
  });
  it('after a round: one more round per newer tip, at most three rounds in all', () => {
    expect(AP.coalescePlan({ pendingTip: 'a', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: null, pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: 'b', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'run-again', tip: 'b' });
    expect(AP.coalescePlan({ pendingTip: 'c', pushedSha: 'b', rounds: 2 })).toMatchObject({ action: 'run-again', tip: 'c' });
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 3 })).toMatchObject({ action: 'stop', tip: 'd' });
    // An unreadable round count is the limit, so a broken state file never loops.
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 'x' })).toMatchObject({ action: 'stop' });
    expect(AP.MAX_ROUNDS).toBe(3);
  });
  it('a whole run: three merges during pushes give three rounds, the fourth tip waits', () => {
    let rounds = 0;
    let pushed = null;
    const tips = ['t1', 't2', 't3', 't4'];
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: tips[0] }).action).toBe('take-lock');
    for (let i = 0; ; i++) {
      pushed = tips[i];
      rounds++;
      const plan = AP.coalescePlan({ pendingTip: tips[i + 1] ?? pushed, pushedSha: pushed, rounds });
      if (plan.action !== 'run-again') {
        expect(plan).toMatchObject({ action: 'stop', tip: 't4' });
        break;
      }
    }
    expect(rounds).toBe(3);
  });
});

describe('backoffDue', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  it('due without failures, after five minutes, and paused after three failures in a row', () => {
    expect(AP.backoffDue({ attempts: 0, now })).toEqual({ due: true, paused: false, waitMs: 0 });
    expect(AP.backoffDue({ attempts: 1, lastAt: now - 60_000, now })).toEqual({ due: false, paused: false, waitMs: 4 * 60_000 });
    expect(AP.backoffDue({ attempts: 2, lastAt: new Date(now - 5 * 60_000).toISOString(), now })).toMatchObject({ due: true });
    expect(AP.backoffDue({ attempts: 3, lastAt: now - 3_600_000, now })).toEqual({ due: false, paused: true, waitMs: 0 });
    expect(AP.backoffDue({ attempts: 1, lastAt: 'not a date', now }).due).toBe(true);
    expect(AP.BACKOFF_MS).toBe(300_000);
  });
});

describe('statusLine', () => {
  it('the lines push-check and the board show', () => {
    expect(AP.statusLine(null)).toBeNull();
    expect(AP.statusLine({ status: 'pushing' })).toBe('Push: pushing');
    expect(AP.statusLine({ status: 'ok', sha: 'abcdef1234' })).toBe('Push: pushed abcdef1');
    expect(AP.statusLine({ status: 'failed', attempts: 1 })).toBe('Push: failed, will retry');
    expect(AP.statusLine({ status: 'failed', attempts: 3 })).toBe('Push: paused: remote is ahead, pull and push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'remote-ahead' })).toBe('Push: paused: remote is ahead, pull and push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'secret-found' })).toBe('Push: blocked: secret found');
    expect(AP.statusLine({ status: 'blocked', reason: 'merge-hold' })).toMatch(/^Push: blocked: a merge hold/);
    expect(AP.statusLine({ status: 'odd' })).toBeNull();
  });
});

describe('the push argv', () => {
  it('is always push <remote> <base>, and refuses a name that is not plain', () => {
    expect(AP.pushArgs({ remote: 'origin', base: 'main' })).toEqual(['push', 'origin', 'main']);
    expect(AP.pushArgs({ base: 'release/1.x' })).toEqual(['push', 'origin', 'release/1.x']);
    for (const bad of ['--force', '-f', '+main', ':main', 'a..b', 'main:prod', 'a b', '', undefined])
      expect(() => AP.pushArgs({ remote: 'origin', base: bad }), String(bad)).toThrow(/not a plain name/);
    expect(() => AP.pushArgs({ remote: '--receive-pack=x', base: 'main' })).toThrow(/remote/);
  });
  it('verifyPushArgs fails closed without the push guard parser, and judges what the parser reads', () => {
    const argv = ['push', 'origin', 'main'];
    expect(AP.verifyPushArgs(argv, { base: 'main', template: null })).toMatchObject({ ok: false });
    const read = (t: object) => () => ({ force: false, all: false, tags: false, deletes: [], template: ['main'], sources: ['main'], ...t });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({}) })).toMatchObject({ ok: true });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ force: true }) }).reason).toBe('a forced push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ all: true }) }).reason).toBe('a push of all branches');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ tags: true }) }).reason).toBe('a tag push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ deletes: ['main'] }) }).reason).toBe('a delete');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ template: ['prod'] }) }).reason).toBe('a branch other than the base');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ sources: ['feat'] }) }).reason).toBe('another source than the base');
    expect(AP.verifyPushArgs(['fetch'], { base: 'main', template: read({}) }).reason).toBe('not a git push');
  });
});

describe('AUTOPUSH-SAFE-1: the worker checks the git surface and the commits before the network', () => {
  const HEAD = 'a'.repeat(40);
  const REMOTE = 'b'.repeat(40);
  const CFG = { baseBranch: 'main', remote: 'origin', push: { mode: 'per-merge' } };
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const folderOf = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autopush-safe-'));
    dirs.push(d);
    return d;
  };
  /** A git that answers like a main checkout with one commit ahead and records every call; heads(n) = the nth base read. */
  function fakeGit({ heads = (_n: number) => HEAD }: { heads?: (n: number) => string } = {}) {
    const calls: string[][] = [];
    let reads = 0;
    const ok = (out: string) => ({ ok: true, out, err: '', timedOut: false });
    const git = (_root: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'rev-parse' && args[1] === '--git-dir') return ok('.git\n.git');
      if (args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}')) return ok(heads(++reads));
      if (args[0] === 'rev-parse') return ok(REMOTE);
      if (args[0] === 'rev-list') return ok(String(args[2]).startsWith('refs/') ? '1' : '0');
      return ok('');
    };
    return { git, ran: (verb: string) => calls.some((c) => c[0] === verb), calls };
  }
  const open = () => ({ pre: { mode: 'per-merge', mergeHold: false, baseHealth: 'green' }, stop: null });
  const run = (io: Record<string, unknown>) =>
    runAutoPush({ root: '/repo', folder: folderOf(), cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { stops: open, external: () => 0, surface: () => null, ...io } });

  it('all clear: fetch, then exactly git push origin main', () => {
    const g = fakeGit();
    const r = run({ git: g.git });
    expect(r.last).toMatchObject({ status: 'ok', sha: HEAD });
    expect(g.ran('fetch')).toBe(true);
    expect(g.calls.filter((c) => c[0] === 'push')).toEqual([['push', 'origin', 'main']]);
  });

  it('acceptance 2: a git surface stop before the fetch runs no fetch and no push', () => {
    const g = fakeGit();
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git: g.git, stops: open, external: () => 0, surface: () => ({ reason: 'hook added: pre-push' }) },
    });
    expect(g.ran('fetch')).toBe(false);
    expect(g.ran('push')).toBe(false);
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'git-surface' });
    expect(readStatus(folder)?.error).toMatch(/hook added: pre-push/);
  });

  it('acceptance 2: a surface that changes during the fetch and the scan stops right before the push', () => {
    const g = fakeGit();
    let checks = 0;
    const r = run({ git: g.git, surface: () => (++checks > 1 ? { reason: 'config key added: core.sshCommand' } : null) });
    expect(checks).toBe(2);
    expect(g.ran('fetch')).toBe(true);
    expect(g.ran('push')).toBe(false);
    expect(r.last).toMatchObject({ status: 'blocked', reason: 'git-surface' });
  });

  it('a surface check that throws stops too (fail closed)', () => {
    const g = fakeGit();
    const r = run({ git: g.git, surface: () => { throw new Error('git config unreadable'); } });
    expect(g.ran('fetch')).toBe(false);
    expect(g.ran('push')).toBe(false);
    expect(r.last.error).toMatch(/surface check failed \(git config unreadable\)/);
    expect(surfaceStop({ folder: '/x', root: '/y', check: () => null })).toBeNull();
  });

  it('acceptance 1: a commit the queue did not merge is never pushed: held with the one line, never a throw', () => {
    const g = fakeGit();
    const seen: unknown[] = [];
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git: g.git, stops: open, surface: () => null, external: (x: unknown) => { seen.push(x); return 2; } },
    });
    expect(seen).toEqual([{ root: '/repo', from: REMOTE, to: HEAD }]);
    expect(g.ran('push')).toBe(false);
    expect(r).toMatchObject({ action: 'done', last: { status: 'blocked', reason: 'external-commits' } });
    expect(AP.statusLine(readStatus(folder))).toBe('Push: held: 2 commits not from the queue: push by hand');
  });

  it('acceptance 1: commits that could not be read, or a reader that throws, hold the push', () => {
    for (const external of [() => null, () => { throw new Error('bad range'); }]) {
      const g = fakeGit();
      const r = run({ git: g.git, external });
      expect(g.ran('push')).toBe(false);
      expect(r.last).toMatchObject({ status: 'blocked', reason: 'external-unknown' });
    }
  });

  it('acceptance 1: a base that moved after the checks is read again, never pushed unchecked', () => {
    const NEW = 'c'.repeat(40);
    // Reads: round start, the check before the push (moved), the second start, its check (same), the coalesce reads.
    const g = fakeGit({ heads: (n) => (n === 1 ? HEAD : NEW) });
    const ext: unknown[] = [];
    const r = run({ git: g.git, external: (x: { to: string }) => { ext.push(x.to); return 0; } });
    expect(ext).toEqual([HEAD, NEW]);
    expect(r.last).toMatchObject({ status: 'ok', sha: NEW });
    expect(g.calls.filter((c) => c[0] === 'push')).toHaveLength(1);
    // A base that never holds still: no push at all.
    let n = 0;
    const busy = fakeGit({ heads: () => `${(++n % 10)}`.repeat(40) });
    const b = run({ git: busy.git });
    expect(busy.ran('push')).toBe(false);
    expect(b.last).toMatchObject({ status: 'failed', reason: 'base-moved' });
  });

  it('review 18.12 M1: push-async.json is written only under the store lock (a held .storeLock leaves it unwritten)', () => {
    const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
    const folder = folderOf();
    const lockDir = path.join(folder, '.storeLock');
    const held = QL.acquire(lockDir, { waitMs: 0, meta: { command: 'test' } });
    expect(held.ok).toBe(true);
    const was = process.env.QUEUE_LOCK_WAIT_MS;
    process.env.QUEUE_LOCK_WAIT_MS = '0';
    try {
      const g = fakeGit();
      runAutoPush({ root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { git: g.git, stops: open, external: () => 0, surface: () => null } });
      // A write without the lock would have left a state; under the lock it waits (0 ms here) and writes nothing.
      expect(fs.existsSync(path.join(folder, AP.STATUS_FILE))).toBe(false);
    } finally {
      if (was === undefined) delete process.env.QUEUE_LOCK_WAIT_MS;
      else process.env.QUEUE_LOCK_WAIT_MS = was;
      QL.release(lockDir, held.me);
    }
    // The lock free again: the same run writes its state.
    runAutoPush({ root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false, io: { git: fakeGit().git, stops: open, external: () => 0, surface: () => null } });
    expect(readStatus(folder)).toMatchObject({ status: 'ok', sha: HEAD });
  });

  it('the pulse never retries a held or surface block on its own, even when localStops reads clear (lifted)', () => {
    for (const reason of ['external-commits', 'external-unknown', 'git-surface']) {
      const d = pulseAutoPush({ mode: 'per-merge', state: { status: 'blocked', reason, sha: 'a', error: 'x' }, lifted: true });
      expect(d.retry, reason).toBe(false);
      expect(d.line, reason).toBeTruthy();
    }
  });

  // Review 18.12 H4: merge and the push hook refuse a commit that tracks a queue data file or a private path
  // (lib/queueShare.js denyReason); the background push read no such rule, so an orchestrator commit went out.
  it('H4: a commit that tracks a queue data file is never pushed: held with the denyReason line', () => {
    const calls: string[][] = [];
    const base = fakeGit();
    const git = (root: string, args: string[]) => {
      calls.push(args);
      if (args.includes('log') && args.includes('--name-only'))
        return { ok: true, out: 'src/a.js\0\nscripts/.queue/queue.json\0', err: '', timedOut: false };
      return base.git(root, args);
    };
    const folder = folderOf();
    const r = runAutoPush({
      root: '/repo', folder, cfg: CFG, scan: () => ({ hits: [] }), ciWatch: () => false,
      io: { git, stops: open, external: () => 0, surface: () => null },
    });
    expect(calls.some((c) => c[0] === 'push')).toBe(false);
    const log = calls.find((c) => c.includes('log'));
    expect(log).toContain(`${REMOTE}..${HEAD}`);
    expect(r.last).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(r.last.error).toMatch(/scripts\/\.queue\/queue\.json/);
    const line = statusLineOf(readStatus(folder));
    expect(line).toMatch(/^Push: push per merge held: A commit tracks what must stay out of git/);
    expect(line).toMatch(/Nothing was pushed\.$/);
    // Not liftable: the pulse never retries it on its own.
    expect(pulseAutoPush({ mode: 'per-merge', state: readStatus(folder), lifted: true }).retry).toBe(false);
  });

  it('H4: a share check that cannot read the files, or throws, holds the push (fail closed)', () => {
    const unread = fakeGit();
    const git = (root: string, args: string[]) =>
      args.includes('log') ? { ok: false, out: '', err: 'fatal: bad range', timedOut: false } : unread.git(root, args);
    const a = run({ git });
    expect(a.last).toMatchObject({ status: 'blocked', reason: SHARE });
    expect(a.last.error).toMatch(/could not read the files/);
    const g = fakeGit();
    const b = run({ git: g.git, share: () => { throw new Error('boom'); } });
    expect(g.ran('push')).toBe(false);
    expect(b.last).toMatchObject({ status: 'blocked', reason: SHARE });
  });

  it('H4: with no remote branch, or nothing ahead, the share check is not asked and nothing is pushed', () => {
    const cases: [string, (args: string[]) => string | null, object][] = [
      ['no remote branch', (args) => (args[0] === 'rev-parse' && args.some((x) => x.startsWith('refs/remotes/')) ? '' : null), { status: 'blocked', reason: 'remote-unknown' }],
      ['nothing ahead', (args) => (args[0] === 'rev-list' ? '0' : null), { status: 'ok', reason: 'nothing-to-push' }],
    ];
    for (const [name, answer, last] of cases) {
      const g = fakeGit();
      const git = (root: string, args: string[]) => {
        const out = answer(args);
        return out == null ? g.git(root, args) : { ok: out !== '', out, err: '', timedOut: false };
      };
      let asked = 0;
      const r = run({ git, share: () => { asked += 1; return null; } });
      expect(asked, name).toBe(0);
      expect(g.ran('push'), name).toBe(false);
      expect(r.last, name).toMatchObject(last);
    }
  });

  // Fix round 1 (reviewer-tests M1): shareDetail with share on, a shared file in the range and the cached visibility.
  describe('shareDetail: share on, the cached visibility and private paths', () => {
    const SHARED = { ...CFG, share: { queueData: true, include: ['queue.json'] } };
    const logOf = (out: string) => {
      const seen: string[][] = [];
      const git = (_root: string, args: string[]) => (seen.push(args), { ok: true, out, err: '', timedOut: false });
      return { git, seen };
    };
    const withCache = (visibility: string | null) => {
      const folder = folderOf();
      if (visibility)
        fs.writeFileSync(path.join(folder, 'repo-visibility.json'), JSON.stringify({ visibility, checkedAt: '2026-01-01T00:00:00.000Z' }));
      return folder;
    };
    const detail = (folder: string, cfg: object, out: string) =>
      shareDetail({ root: '/r', folder, cfg, from: REMOTE, to: HEAD, git: logOf(out).git });

    it('a shared file and a public or unknown repo is refused; a private repo is not', () => {
      const shared = 'scripts/.queue/queue.json\0';
      expect(detail(withCache('public'), SHARED, shared)).toMatch(/share is on/);
      expect(detail(withCache(null), SHARED, shared)).toMatch(/visibility is not known/);
      expect(detail(withCache('private'), SHARED, shared)).toBeNull();
      // Without the shared file in the range the visibility is not asked.
      expect(detail(withCache('public'), SHARED, 'src/a.js\0')).toBeNull();
      // A data folder file that is not in share.include is refused even in a private repo.
      expect(detail(withCache('private'), SHARED, 'scripts/.queue/plans.json\0')).toMatch(/not in share\.include/);
    });

    it('a file under a private path is refused, with share off', () => {
      const cfg = { ...CFG, privatePaths: ['secret/'] };
      expect(detail(withCache('private'), cfg, 'secret/keys.txt\0')).toMatch(/a private path \(privatePaths: secret\/keys\.txt\)/);
      expect(detail(withCache('private'), cfg, 'public/a.txt\0')).toBeNull();
    });

    it('reads every commit with merge diffs against the first parent (fix round 1, L1)', () => {
      const g = logOf('');
      shareDetail({ root: '/r', folder: folderOf(), cfg: CFG, from: REMOTE, to: HEAD, git: g.git });
      expect(g.seen[0]).toContain('--diff-merges=first-parent');
      expect(g.seen[0]).toContain(`${REMOTE}..${HEAD}`);
      expect(g.seen[0]).toContain('--diff-filter=ACMR');
    });
  });

  it('H4: a range with only ordinary files is pushed as before (shareDetail reads null)', () => {
    const g = fakeGit();
    const seen: unknown[] = [];
    const r = run({ git: g.git, share: (x: unknown) => { seen.push(x); return null; } });
    expect(seen).toMatchObject([{ root: '/repo', from: REMOTE, to: HEAD }]);
    expect(r.last).toMatchObject({ status: 'ok', sha: HEAD });
    expect(shareDetail({ root: '/r', folder: folderOf(), cfg: CFG, from: REMOTE, to: HEAD, git: () => ({ ok: true, out: 'src/a.js\0', err: '' }) })).toBeNull();
  });
});

describe('the storage register', () => {
  it('push-async.json is a public cache that skips when corrupt, and .pushLock is a lock apart from .mergeLock', () => {
    expect(F.family('push-async')).toMatchObject({ trust: 'public', file: AP.STATUS_FILE, kind: 'cache', onCorrupt: 'skip' });
    expect(F.classify('push-async.json', false)?.name).toBe('push-async');
    expect(F.classify(AP.LOCK_NAME, false)?.name).toBe('locks');
    expect(AP.LOCK_NAME).not.toBe('.mergeLock');
  });
});

describe('Settings: push.mode per-merge', () => {
  const row = R.SETTINGS.find((r: { key: string }) => r.key === 'push.mode');
  it('offers per-merge with its label, owner stays the default', () => {
    expect(row.choices).toEqual(['owner', 'threshold', 'per-merge']);
    expect(row.choiceLabels['per-merge']).toBe('Automatically after each merge');
    expect(SV.standardOf(row, { config: {} })).toBe('owner');
  });
  it('choosing per-merge opens the weaken warning like threshold', () => {
    expect(SV.needsConfirm(row, 'per-merge', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'per-merge', { now: 'threshold', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'threshold', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'owner', { now: 'per-merge', standard: 'owner' })).toBe(false);
    // Back from per-merge to a stricter mode never asks.
    expect(SV.needsConfirm(row, 'threshold', { now: 'per-merge', standard: 'owner' })).toBe(false);
    expect(SV.needsConfirm(row, 'owner', { now: 'threshold', standard: 'owner' })).toBe(false);
    expect(row.protects && row.whyNot && row.changes).toBeTruthy();
  });
  it('the warning has the production line only when the production branch is the base branch', () => {
    expect(SP.pushModeChanges({ productionBranch: 'main', baseBranch: 'main' })).toBe(`${row.changes} ${SP.PRODUCTION_LINE}`);
    expect(SP.pushModeChanges({ productionBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    expect(SP.pushModeChanges({ productionBranch: 'prod', baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges({ productionBranch: null, baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges()).toBe(row.changes);
    expect(SP.PRODUCTION_LINE).toMatch(/every merge then goes straight to production/);
    expect(SP.changesFor(row, { productionBranch: 'main', baseBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    const other = R.SETTINGS.find((r: { key: string }) => r.key === 'push.ownerAsk');
    expect(SP.changesFor(other, { productionBranch: 'main', baseBranch: 'main' })).toBe(other.changes);
  });
});

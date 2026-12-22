// =============================================================
// gitSyncAuto.test.ts: GITFLOW-3, the pulse's own base sync (lib/gitSync.js autoSync, wired by cli/sync.mjs
// pulseAutoSync and `ravenseat sync --auto`).
//
// Locks: (1) the remote moved and the base has nothing unpushed: one fetch, one fast-forward with git's own
// `merge --ff-only` under the merge lock, one git-sync record, one SYNCED line; (2) unpushed commits, uncommitted files
// in the way, a merge running (the lock held), a git operation in progress, another branch checked out, a changed git
// surface, a rewritten remote: the base is not changed and there is one line that names `ravenseat sync`; (3) at most
// one fetch per 10 minutes, none without a remote; (4) never a rebase, a merge commit, a force or a push: the only
// commands are fetch (without "+"), rev-parse, rev-list and merge --ff-only.
// Unit level: a model of the repo (the base ref, the remote ref, the remote's tip, the counts) answers the git calls, so
// no process starts (the E2E ratchet, scripts/lib/e2eFiles.mjs). `ravenseat sync` against real temporary repos stays in
// tests/orchestrator/__tests__/queueSync.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GS = require('../../../../plugin/scripts/orchestrator/lib/gitSync.js') as any;

const OLD = '1'.repeat(40);
const NEW = '2'.repeat(40);
const MINE = '3'.repeat(40);

type Repo = {
  base: string;
  remoteRef: string | null;
  remoteTip: string;
  behind: number;
  ahead: number;
  fetch?: { status: number; stderr: string };
  ff?: { status: number; stderr: string };
};

/** A model repo: git(args) answers from it and records every call. */
function model(repo: Repo) {
  const calls: string[][] = [];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const git = (args: string[]) => {
    calls.push(args);
    const [cmd] = args;
    if (cmd === 'fetch') {
      if (repo.fetch) return { stdout: '', ...repo.fetch };
      repo.remoteRef = repo.remoteTip;
      return ok();
    }
    if (cmd === 'rev-parse') {
      const ref = args[args.length - 1].replace(/\^\{commit\}$/, '');
      const v = ref === 'refs/heads/main' ? repo.base : ref === 'refs/remotes/origin/main' ? repo.remoteRef : null;
      return v ? ok(`${v}\n`) : { status: 1, stdout: '', stderr: '' };
    }
    if (cmd === 'rev-list') {
      const range = args[args.length - 1];
      return ok(`${range.startsWith(repo.base) ? repo.behind : repo.ahead}\n`);
    }
    if (cmd === 'merge') {
      if (repo.ff) return { stdout: '', ...repo.ff };
      repo.base = args[args.length - 1];
      return ok();
    }
    return { status: 128, stdout: '', stderr: `unexpected git ${cmd}` };
  };
  return { git, calls };
}

function run(repo: Repo, o: any = {}) {
  const m = model(repo);
  const records: any[] = [];
  const locks = { taken: 0, released: 0 };
  const r = GS.autoSync({
    git: m.git,
    remote: 'origin',
    base: 'main',
    cli: 'ravenseat',
    hasRemote: true,
    checkout: () => ({ head: 'main', busy: [] }),
    takeLock: () => {
      locks.taken++;
      return { ok: true, release: () => locks.released++ };
    },
    record: (row: any) => records.push(row),
    now: Date.parse('2026-12-18T10:00:00Z'),
    lastFetchAt: null,
    ...o,
  });
  return { r, calls: m.calls, records, locks, repo };
}

const moved = (): Repo => ({ base: OLD, remoteRef: OLD, remoteTip: NEW, behind: 3, ahead: 0 });

describe('GITFLOW-3: the safe case is a fast-forward by itself', () => {
  it('remote moved, nothing unpushed: fetch, fast-forward under the lock, one git-sync record, one SYNCED line', () => {
    const { r, calls, records, locks, repo } = run(moved());
    expect(repo.base).toBe(NEW);
    expect(r.state).toBe('synced');
    expect(r.changed).toBe(true);
    expect(r.fetched).toBe(true);
    expect(r.line).toBe(`SYNCED (auto): main fast-forwarded ${OLD.slice(0, 12)} -> ${NEW.slice(0, 12)} (3 commit(s) from origin/main).`);
    expect(records).toEqual([{ from: OLD, to: NEW, behind: 3, ahead: 0, mode: 'fast-forward', remoteRef: 'origin/main' }]);
    expect(locks).toEqual({ taken: 1, released: 1 });
    expect(calls.filter((c) => c[0] === 'fetch')).toEqual([['fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main']]);
    expect(calls.find((c) => c[0] === 'merge')).toEqual(['merge', '--ff-only', '-q', NEW]);
  });

  it('never a rebase, a merge commit, a force or a push: only fetch, rev-parse, rev-list and merge --ff-only', () => {
    const { calls } = run(moved());
    expect([...new Set(calls.map((c) => c[0]))].sort()).toEqual(['fetch', 'merge', 'rev-list', 'rev-parse']);
    const flat = calls.flat().join(' ');
    expect(flat).not.toMatch(/rebase|--force|push|commit-tree|--no-ff|\+refs/);
    for (const c of calls.filter((x) => x[0] === 'merge')) expect(c).toContain('--ff-only');
  });

  it('nothing new on the remote: no line, nothing changed, no lock taken', () => {
    const { r, locks, repo } = run({ base: OLD, remoteRef: OLD, remoteTip: OLD, behind: 0, ahead: 2 });
    expect(r).toMatchObject({ state: 'up-to-date', changed: false, line: null, fetched: true });
    expect(locks.taken).toBe(0);
    expect(repo.base).toBe(OLD);
  });
});

describe('GITFLOW-3: every other case changes nothing and gives one line naming ravenseat sync', () => {
  /** `tried`: git was asked for the fast-forward and refused it (uncommitted files in the way). */
  const unchanged = (x: ReturnType<typeof run>, { tried = false } = {}) => {
    expect(x.repo.base).toBe(OLD);
    expect(x.r.changed).toBe(false);
    expect(x.records).toEqual([]);
    expect(x.r.line).toMatch(/ravenseat sync/);
    expect(x.r.line.split('\n')).toHaveLength(1);
    expect(x.calls.some((c) => c[0] === 'merge')).toBe(tried);
  };

  it('unpushed commits on the base', () => {
    const x = run({ ...moved(), ahead: 2 });
    unchanged(x);
    expect(x.r.state).toBe('hint');
    expect(x.r.line).toBe('SYNC: origin/main has 3 new commit(s); not brought in by itself: main has 2 unpushed commit(s), so it needs a merge. ravenseat sync brings them in.');
    expect(x.locks.taken).toBe(0);
  });

  it('uncommitted files in the way: git refuses the fast-forward, the base stays, the lock is released', () => {
    const ff = { status: 1, stderr: 'error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\nAborting' };
    const x = run({ ...moved(), ff });
    unchanged(x, { tried: true });
    expect(x.r.line).toMatch(/uncommitted files in the main checkout are in the way/);
    expect(x.locks).toEqual({ taken: 1, released: 1 });
  });

  it('a merge took the lock after the first look: skips quietly (owner 18.12: no line, the next pulse tries again)', () => {
    const x = run(moved(), { takeLock: () => ({ ok: false }) });
    expect(x.repo.base).toBe(OLD);
    expect(x.r).toMatchObject({ state: 'merge-busy', changed: false, line: null });
    expect(x.calls.some((c) => c[0] === 'merge')).toBe(false);
  });

  it('a git operation in progress, or another branch checked out', () => {
    const busy = run(moved(), { checkout: () => ({ head: 'main', busy: [{ kind: 'rebase' }] }) });
    unchanged(busy);
    expect(busy.r.line).toMatch(/a git rebase is in progress/);
    const other = run(moved(), { checkout: () => ({ head: 'feature', busy: [] }) });
    unchanged(other);
    expect(other.r.line).toMatch(/the main checkout is on feature, not main/);
  });

  it('the git hooks or config differ from the accepted baseline', () => {
    const x = run(moved(), { surfaceOk: () => false });
    unchanged(x);
    expect(x.r.line).toMatch(/git hooks or config/);
    // H6: checked before the fetch; the round still counts for the throttle (one line per interval, not per pulse).
    expect(x.calls).toEqual([]);
    expect(x.r).toMatchObject({ fetched: false, spent: true });
  });

  it('a rewritten remote: git refuses the fetch without "+", nothing is followed', () => {
    const fetch = { status: 1, stderr: ' ! [rejected]        main       -> origin/main  (non-fast-forward)' };
    const x = run(moved());
    expect(x.r.state).toBe('synced'); // the control: the same repo without the refusal syncs
    const y = run({ ...moved(), fetch });
    unchanged(y);
    expect(y.r.state).toBe('rewritten');
    expect(y.r.line).toMatch(/^SYNC: origin\/main was rewritten on origin/);
    expect(y.calls.map((c) => c[0])).toEqual(['fetch']);
  });

  it('a count git cannot give is never read as 0', () => {
    const repo = moved();
    const m = model(repo);
    const git = (args: string[]) => (args[0] === 'rev-list' ? { status: 128, stdout: '', stderr: 'bad' } : m.git(args));
    const r = GS.autoSync({ git, remote: 'origin', base: 'main', hasRemote: true, now: 0, takeLock: () => ({ ok: true, release() {} }) });
    expect(r.changed).toBe(false);
    expect(r.line).toMatch(/ravenseat sync/);
    expect(repo.base).toBe(OLD);
  });
});

describe('GITFLOW-3: at most one fetch per 10 minutes, none without a remote', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  it('a fetch 9 minutes ago: no fetch, no line', () => {
    const { r, calls } = run(moved(), { now, lastFetchAt: new Date(now - 9 * 60_000).toISOString() });
    expect(r).toMatchObject({ state: 'throttled', fetched: false, line: null, changed: false });
    expect(calls).toEqual([]);
  });
  it('10 minutes or more ago, never, or an unreadable or future time: due', () => {
    expect(GS.autoFetchDue(new Date(now - 10 * 60_000).toISOString(), now)).toBe(true);
    expect(GS.autoFetchDue(null, now)).toBe(true);
    expect(GS.autoFetchDue('not a time', now)).toBe(true);
    expect(GS.autoFetchDue(new Date(now + 60 * 60_000).toISOString(), now)).toBe(true);
    expect(GS.autoFetchDue(new Date(now - 60_000).toISOString(), now)).toBe(false);
    expect(GS.AUTO_FETCH_EVERY_MS).toBe(10 * 60_000);
  });
  it('no remote: no fetch, no line', () => {
    const { r, calls } = run(moved(), { hasRemote: false });
    expect(r).toMatchObject({ state: 'no-remote', fetched: false, line: null });
    expect(calls).toEqual([]);
  });
  it('a fetch that fails for another reason (offline): counted as a fetch, no line, nothing changed', () => {
    const { r, repo } = run({ ...moved(), fetch: { status: 128, stderr: 'fatal: unable to access' } });
    expect(r).toMatchObject({ state: 'fetch-failed', fetched: true, line: null, changed: false });
    expect(repo.base).toBe(OLD);
  });
  it('a remote or branch name that starts with "-" is never passed to git', () => {
    const { r, calls } = run(moved(), { remote: '-x' });
    expect(r.line).toBe(null);
    expect(calls).toEqual([]);
  });
});

describe('SYNC-BATCH-LOCK-1: never a fast-forward while a merge of any kind runs (review 18.12 H7)', () => {
  it('a batch gating (batch-run.lock) at the first look: no fetch, no lock, no line, no throttle time; the next pulse tries again', () => {
    const asked: any[] = [];
    const x = run(moved(), { mergeBusy: (o: any) => (asked.push(o), 'a batch merge is running (batch-run.lock)') });
    expect(x.repo.base).toBe(OLD);
    expect(x.r).toEqual({ state: 'merge-busy', fetched: false, changed: false, line: null });
    expect(x.calls).toEqual([]);
    expect(x.locks.taken).toBe(0);
    expect(asked).toEqual([{ ownLock: false }]);
  });

  it('a batch that starts between the first look and the lock: no fast-forward, the lock is released, no line', () => {
    let n = 0;
    const x = run(moved(), { mergeBusy: () => (n++ === 0 ? null : 'a batch merge is running (batch-run.lock)') });
    expect(n).toBe(2);
    expect(x.repo.base).toBe(OLD);
    expect(x.r).toMatchObject({ state: 'merge-busy', changed: false, line: null, fetched: true });
    expect(x.calls.some((c) => c[0] === 'merge')).toBe(false);
    expect(x.locks).toEqual({ taken: 1, released: 1 });
  });

  it('the control: nothing busy at either look syncs', () => {
    const x = run(moved(), { mergeBusy: () => null });
    expect(x.r.state).toBe('synced');
    expect(x.repo.base).toBe(NEW);
  });

  it('mergeBusyReason reads every member of the merge family from one place', () => {
    const R = GS.mergeBusyReason;
    expect(R({})).toBe(null);
    expect(R()).toBe(null);
    expect(R({ batchRun: { pid: 7, at: 'x' } })).toMatch(/batch merge is running \(batch-run\.lock\)/);
    expect(R({ autoBatch: { pid: 7, at: 'x' } })).toMatch(/auto-batch\.lock/);
    expect(R({ mergeLock: { pid: 9, command: 'merge', task: 'T-1' } })).toBe('a merge is running (the merge lock is held by merge T-1)');
    expect(R({ states: ['queue.json', 'merge-state---batch.json'] })).toMatch(/cut off .*merge-state---batch\.json/);
    expect(R({ states: ['merge-state-T-2.json'] })).toMatch(/merge-state-T-2\.json/);
    expect(R({ states: ['queue.json', 'merge-state.json.bak'] })).toBe(null);
  });

  it('the merge lock this process holds itself is not a merge in the way; a batch is, even then', () => {
    const R = GS.mergeBusyReason;
    expect(R({ mergeLock: { pid: 42, command: 'sync --auto' }, selfPid: 42 })).toBe(null);
    expect(R({ mergeLock: { pid: 43, command: 'merge' }, selfPid: 42 })).toMatch(/merge lock is held/);
    expect(R({ mergeLock: { pid: 42 }, selfPid: 42, batchRun: { pid: 1 } })).toMatch(/batch-run\.lock/);
  });
});

describe('SYNC-BATCH-LOCK-1: the checkout is checked again under the lock (review 18.12 M5)', () => {
  it('another branch checked out between the first look and the lock: no fast-forward', () => {
    let n = 0;
    const x = run(moved(), { checkout: () => ({ head: n++ === 0 ? 'main' : 'feature', busy: [] }) });
    expect(n).toBe(2);
    expect(x.repo.base).toBe(OLD);
    expect(x.r.line).toMatch(/the main checkout is on feature, not main/);
    expect(x.calls.some((c) => c[0] === 'merge')).toBe(false);
    expect(x.locks).toEqual({ taken: 1, released: 1 });
  });

  it('a git operation started between the first look and the lock: no fast-forward', () => {
    let n = 0;
    const x = run(moved(), { checkout: () => ({ head: 'main', busy: n++ === 0 ? [] : [{ kind: 'rebase' }] }) });
    expect(x.repo.base).toBe(OLD);
    expect(x.r.line).toMatch(/a git rebase is in progress/);
    expect(x.calls.some((c) => c[0] === 'merge')).toBe(false);
  });
});

describe('SYNC-BATCH-LOCK-1: background git never prompts (review 18.12 M4)', () => {
  it('quietGitEnv sets GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never over whatever the environment says', () => {
    const env = GS.quietGitEnv({ PATH: '/bin', GIT_TERMINAL_PROMPT: '1', GCM_INTERACTIVE: 'always' });
    expect(env).toEqual({ PATH: '/bin', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
    expect(GS.GIT_NO_PROMPT_ENV).toEqual({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
  });

  // That the real fetch gets this environment is in __tests__/queueSync.test.ts (7).
});

describe('SYNC-BATCH-LOCK-1: a manual sync waits for a running batch (cli/sync.mjs waitForBatch)', () => {
  const wait = async (answers: (string | null)[]) => {
    const { waitForBatch } = await import('../../../../plugin/scripts/orchestrator/cli/sync.mjs');
    const said: string[] = [];
    const slept: number[] = [];
    waitForBatch({ busy: () => answers.shift() ?? null, say: (l: string) => said.push(l), sleep: (ms: number) => slept.push(ms) });
    return { said, slept, left: answers.length };
  };

  it('says WAIT once with the reason, looks again until the lock is gone, then goes on', async () => {
    const r = await wait(['a batch merge is running (batch-run.lock)', 'a batch merge is running (batch-run.lock)', null]);
    expect(r.said).toHaveLength(1);
    expect(r.said[0]).toMatch(/^WAIT: a batch merge is running \(batch-run\.lock\); \S+ sync goes on when it is done/);
    expect(r.slept).toEqual([5_000, 5_000]);
    expect(r.left).toBe(0);
  });

  it('no batch: no line and no wait', async () => {
    expect(await wait([null])).toEqual({ said: [], slept: [], left: 0 });
  });
});

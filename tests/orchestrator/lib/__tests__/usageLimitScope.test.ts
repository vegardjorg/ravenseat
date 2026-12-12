// =============================================================
// usageLimitScope.test.ts: usage limits per account (UL-2, GitHub #5). A launcher names the account a track runs on;
// that account's limit is saved under it, pauses only it with usageLimit.scope "account", and reaches the launcher as
// paused_accounts. The default scope "queue" keeps the old rule: any limit pauses every start.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const UL = require('../../../../plugin/scripts/orchestrator/lib/usageLimit.js') as any;
const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js') as any;
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js') as any;
const G = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = Date.parse('2026-12-08T12:00:00.000Z');
const limit = (hours: number, type = 'seven_day') => ({
  until: new Date(NOW + hours * 3_600_000).toISOString(),
  at: new Date(NOW).toISOString(),
  type,
  source: 'transcript',
});

describe('the account id', () => {
  it('takes a short opaque id and drops anything else', () => {
    expect(UL.accountOf(' work-2 ')).toBe('work-2');
    expect(UL.accountOf('me@example.com')).toBe('me@example.com');
    expect(UL.accountOf('profile:local.llama_3')).toBe('profile:local.llama_3');
    expect(UL.accountOf('has space')).toBeNull();
    expect(UL.accountOf('x'.repeat(65))).toBeNull();
    expect(UL.accountOf('../etc')).toBeNull();
    expect(UL.accountOf(42)).toBeNull();
  });

  it('the scope is account only when set so', () => {
    expect(UL.scopeOf({ usageLimit: { scope: 'account' } })).toBe('account');
    expect(UL.scopeOf({ usageLimit: { scope: 'other' } })).toBe('queue');
    expect(UL.scopeOf({})).toBe('queue');
  });
});

describe('saving and reading per account', () => {
  it('a limit without an account is the queue-wide record and keeps the accounts; with one it goes under it', () => {
    const a = UL.recordFor(null, limit(30), 'work-2', NOW);
    expect(a.until).toBeUndefined();
    expect(a.accounts['work-2'].until).toBe(limit(30).until);
    const b = UL.recordFor(a, limit(2, 'five_hour'), null, NOW);
    expect(b.until).toBe(limit(2).until);
    expect(b.accounts['work-2'].until).toBe(limit(30).until);
    // A later reset on the same account wins; an earlier one does not shorten it.
    expect(UL.recordFor(b, limit(40), 'work-2', NOW).accounts['work-2'].until).toBe(limit(40).until);
    expect(UL.recordFor(b, limit(1), 'work-2', NOW).accounts['work-2'].until).toBe(limit(30).until);
  });

  it('scope queue pauses on any limit (the latest reset); scope account only on the queue-wide one', () => {
    const onlyAccount = UL.recordFor(null, limit(30), 'work-2', NOW);
    expect(UL.effective(onlyAccount, 'queue', NOW)?.until).toBe(limit(30).until);
    expect(UL.effective(onlyAccount, 'account', NOW)).toBeNull();
    const both = UL.recordFor(onlyAccount, limit(2), null, NOW);
    expect(UL.effective(both, 'account', NOW)?.until).toBe(limit(2).until);
    expect(UL.effective(both, 'queue', NOW)?.until).toBe(limit(30).until);
    // The start guard reads the same record: exit 12 under queue, nothing under account.
    expect(G.usageLimitGuard(NOW, UL.effective(onlyAccount, 'account', NOW))).toBeNull();
    expect(UL.guard(UL.effective(onlyAccount, 'queue', NOW), NOW)?.code).toBe(12);
  });

  it('lists the paused accounts, latest reset first, and leaves out the ones that have reset', () => {
    let rec = UL.recordFor(null, limit(30), 'work-2', NOW);
    rec = UL.recordFor(rec, limit(5), 'work-3', NOW);
    rec = UL.recordFor(rec, limit(-1), 'old', NOW - 7_200_000);
    expect(UL.pausedAccounts(rec, NOW).map((x: { account: string }) => x.account)).toEqual(['work-2', 'work-3']);
  });
});

describe('which account a session belongs to', () => {
  const tasks = [
    {
      id: 'A-1',
      status: 'running',
      attempts: [{ id: 'a1', state: 'running', session_id: 'ext-1', launched: { at: '2026-12-08T11:00:00Z', mode: 'local', role: 'track', account: 'work-2' } }],
    },
    { id: 'B-2', status: 'running', attempts: [{ id: 'b1', state: 'running', launched: { at: '2026-12-08T11:00:00Z', mode: 'local', role: 'track' } }] },
    { id: 'C-3', status: 'done', attempts: [{ id: 'c1', session_id: 'ext-3', launched: { account: 'work-9' } }] },
  ];

  it('finds it by the launched session id or by the queue worktree, and is null for the queue itself', () => {
    expect(UL.accountForSession({ session: 'ext-1', cwd: '/anywhere' }, tasks)).toBe('work-2');
    expect(UL.accountForSession({ session: 'other', cwd: 'C:\\p\\.claude\\worktrees\\queue-A-1\\src' }, tasks)).toBe('work-2');
    // A launcher that named no account: the queue's own.
    expect(UL.accountForSession({ session: 'x', cwd: '/p/.claude/worktrees/queue-B-2' }, tasks)).toBeNull();
    // A finished task never names one.
    expect(UL.accountForSession({ session: 'ext-3', cwd: '/p' }, tasks)).toBeNull();
    expect(UL.accountForSession({ session: 'orch', cwd: '/p' }, tasks)).toBeNull();
  });
});

describe('the launcher contract', () => {
  it('reads account from the launcher stdout and stores it on the attempt', () => {
    const out = TL.parseLaunchStdout('starting\n{"sessionId":"ext-1","pid":123,"account":"work-2"}\n');
    expect(out.account).toBe('work-2');
    expect(TL.parseLaunchStdout('{"sessionId":"s","account":"bad id"}').account).toBeNull();
    const reserved = [{ id: 'a1', state: 'reserved', round: 0 }];
    const running = AT.markLaunched(reserved, { attemptId: 'a1', now: '2026-12-08T11:00:00Z', sessionId: 'ext-1', account: out.account });
    expect(running[0].launched.account).toBe('work-2');
    expect(AT.markLaunched(reserved, { attemptId: 'a1', now: '2026-12-08T11:00:00Z' })[0].launched.account).toBeUndefined();
  });

  it('hands the paused accounts to the launcher in the launch file', () => {
    const p = TL.buildLaunchPayload({ task_id: 'A-1' }, { pausedAccounts: [{ account: 'work-2', until: limit(30).until, type: 'seven_day' }] });
    expect(p.paused_accounts).toEqual([{ account: 'work-2', until: limit(30).until }]);
    expect(TL.buildLaunchPayload({ task_id: 'A-1' }, {}).paused_accounts).toEqual([]);
  });
});

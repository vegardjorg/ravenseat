// =============================================================
// usageLimitScope.test.ts: usage limits per account (UL-2, GitHub #5). A launcher names the account a track runs on;
// that account's limit is saved under it, pauses only it with usageLimit.scope "account", and reaches the launcher as
// paused_accounts. The default scope "queue" keeps the old rule: any limit pauses every start.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const Q = require('../../../../plugin/scripts/orchestrator/lib/clientQuota.js') as any;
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

describe('a newer measurement below 100 % lifts the queue-wide pause (LIMIT-MARK-MEASURED-1)', () => {
  const MIN = 60_000;
  const LATER = NOW + 30 * MIN;
  /** The bound session's reading (rateLimits.js withBound), measured `min` minutes after the limit was hit. */
  const reading = (min: number, week: number | null, five: number | null = null) => {
    const measured = new Date(NOW + min * MIN).toISOString();
    return {
      session: 'orch-1',
      seen: new Date(LATER).toISOString(),
      five_hour: five === null ? null : { used_percentage: five, resets_at: null, measured },
      // The same reset as the pause: an early reset of the quota does not move it.
      seven_day: week === null ? null : { used_percentage: week, resets_at: Math.floor(NOW / 1000) + 30 * 3600, measured },
    };
  };
  const hitAgain = (min: number, type: string, hours: number) => ({ ...limit(hours, type), at: new Date(NOW + min * MIN).toISOString() });
  const stops = (rec: unknown, observed: unknown) =>
    G.startGuard({ tasks: [], limits: {} }, {}, { now: LATER, usageLimit: rec, observed })?.stop === 'usageLimit';

  it('a weekly pause with a later reading of the weekly window at 1 % stops no start', () => {
    expect(stops(limit(30), null)).toBe(true);
    expect(stops(limit(30), reading(10, 1))).toBe(false);
    expect(stops(limit(30), reading(10, 100))).toBe(true);
  });

  it('a reading older than the pause, or from the same moment, changes nothing', () => {
    expect(stops(limit(30), reading(-1, 1))).toBe(true);
    expect(stops(limit(30), reading(0, 1))).toBe(true);
  });

  it('no reading, an unreadable one or one without that window keeps the pause', () => {
    const week = reading(10, 1).seven_day;
    const bad = [null, 'text', {}, reading(10, null, 3), ...[{ measured: 'never' }, { measured: null }, { used_percentage: '1' }].map((x) => ({ ...reading(10, 1), seven_day: { ...week, ...x } }))];
    for (const x of bad) expect(stops(limit(30), x)).toBe(true);
    // A limit type the status line has no window for is never lifted by another window.
    expect(stops(limit(30, 'seven_day_opus'), reading(10, 1, 1))).toBe(true);
    // A record with no usable time cannot be compared.
    expect(stops({ ...limit(30), at: 'never' }, reading(10, 1))).toBe(true);
  });

  it('a pause of unknown type needs every measured window below 100 %, and at least one', () => {
    const unknown = { ...limit(1), type: null };
    expect(stops(unknown, reading(10, 1, 100))).toBe(true);
    expect(stops(unknown, reading(10, null, null))).toBe(true);
    expect(stops(unknown, reading(10, null, 5))).toBe(false);
    expect(stops(unknown, reading(10, 1, 5))).toBe(false);
  });

  it('the limit hit again after a low reading holds until a newer reading', () => {
    const again = UL.recordFor(limit(30), hitAgain(20, 'seven_day', 30), null, NOW + 20 * MIN);
    expect(again.at).toBe(limit(30).at);
    expect(stops(again, reading(10, 1))).toBe(true);
    expect(stops(again, reading(25, 1))).toBe(false);
    // The same when the new hit has the later reset and replaces the record.
    const longer = UL.recordFor(limit(30), hitAgain(20, 'seven_day', 40), null, NOW + 20 * MIN);
    expect(stops(longer, reading(10, 1))).toBe(true);
    expect(stops(longer, reading(25, 1))).toBe(false);
  });

  it('a 5-hour limit hit during a weekly pause must also be measured below 100 %', () => {
    const both = UL.recordFor(limit(30), hitAgain(5, 'five_hour', 3), null, NOW + 5 * MIN);
    expect(both.type).toBe('seven_day');
    expect(stops(both, reading(10, 1, 100))).toBe(true);
    expect(stops(both, reading(10, 1, 4))).toBe(false);
  });

  it('an account pause stays with a low reading; only the queue-wide record goes', () => {
    const onlyAccount = UL.recordFor(null, limit(30), 'work-2', NOW);
    expect(stops(onlyAccount, reading(10, 1, 1))).toBe(true);
    const both = UL.recordFor(onlyAccount, limit(40), null, NOW);
    expect(UL.effective(both, 'account', LATER, reading(10, 1))).toBeNull();
    expect(UL.effective(both, 'queue', LATER, reading(10, 1))?.until).toBe(limit(30).until);
  });

  it('the pulse text is one line that names the pause and the reading', () => {
    const text = UL.liftText(UL.liftedBy(limit(30), reading(10, 1), LATER));
    expect(text).not.toContain('\n');
    expect(text).toContain('weekly limit');
    expect(text).toContain('lifted');
    expect(text).toContain('weekly window at 1 %');
    expect(text).toContain(UL.whenText({ until: new Date(NOW + 10 * MIN).toISOString() }));
  });

  it('a time in the future, or a window whose reset has passed, is no reading', () => {
    expect(stops(limit(30), reading(31, 1))).toBe(true); // LATER is 30 minutes after the hit
    const passed = reading(10, 1);
    expect(stops(limit(30), { ...passed, seven_day: { ...passed.seven_day, resets_at: LATER / 1000 } })).toBe(true);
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

describe('QUOTA-PAUSE-REST-1: whose limit is saved', () => {
  const saves = (client: string, host: string, scope?: string, account?: string) => UL.savesLimit(client, { host, cfg: { usageLimit: { scope } }, account });

  it("only the leading client's limit pauses the queue", () => {
    expect(saves('claude', 'claude')).toBe(true);
    for (const host of ['codex', 'antigravity']) {
      expect(saves('claude', host)).toBe(false);
      expect(saves('claude', host, 'queue', 'work-2')).toBe(false);
      expect(saves('claude', host, 'account')).toBe(false);
    }
  });

  it("with scope account a named account's limit is still saved for the launcher, and pauses no start", () => {
    expect(saves('claude', 'codex', 'account', 'work-2')).toBe(true);
    expect(UL.effective(UL.recordFor(null, limit(3), 'work-2', NOW), 'account', NOW)).toBeNull();
  });
});

describe('the quota of an Antigravity run that ended at its limit', () => {
  /** pauseAfterRun with the real reader; `calls`: how often agy usage was started. It fails each time. */
  const ended = async (kept: object | null) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-agy-'));
    let calls = 0;
    const run = async () => {
      calls += 1;
      throw new Error('killed');
    };
    try {
      if (kept) fs.writeFileSync(path.join(folder, 'antigravity-quota.json'), JSON.stringify(kept));
      const quota = (client: string, o: object) => Q.quotaOf(client, { env: {}, run, ...o });
      const until = await UL.pauseAfterRun({ client: 'antigravity', text: null }, { folder, cfg: {}, host: 'antigravity', quota, now: NOW });
      return { calls, until };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  };

  it('a failing agy usage is started once', async () => {
    expect(await ended(null)).toEqual({ calls: 1, until: null });
  });

  it('the saved answer still counts when agy usage fails', async () => {
    const resetsAt = NOW + 3_600_000;
    expect(await ended({ measured: NOW - 60_000, windows: [{ minutes: 300, used: 100, resetsAt }] })).toEqual({ calls: 1, until: new Date(resetsAt).toISOString() });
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

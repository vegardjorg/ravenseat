// =============================================================
// receiveClaims.test.ts: the track's claims against the time log (RA-1) and the hard limits of a fix round (LN-2),
// lib/receiveClaims.js.
//
// Locks: (1) gates=OK with no green quick/full gate row on the tip (sha, or time after the tip commit when the row has
// no sha) is one warning, and a green row on the tip clears it; (2) probe=red->green with no red gate row in the log is
// one warning; (3) a commit that adds or changes a test with no gate row after it is one warning; (4) rows of other
// tracks, rows from evidence runs (the orchestrator's own) and rows from before the round do not count; (5) a fix round
// over the line limit, outside the owned files, on a protected path, or without green gates gives one line each; (6)
// the settings switch each part off; (7) the package section is empty without warnings.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RC = require('../../../../plugin/scripts/orchestrator/lib/receiveClaims.js');

const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const gate = (extra: Record<string, unknown>) => ({ event: 'gate', track: 'T1', branch: 'queue/T1', kind: 'quick', ok: true, ...extra });
const base = {
  id: 'T1',
  branch: 'queue/T1',
  tip: TIP,
  commits: [{ sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/a.js'] }],
  from: '2026-12-02T09:00:00Z',
};

describe('claimWarnings (RA-1)', () => {
  it('gates=OK with no gate run on the tip is one warning', () => {
    const w = RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [] });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/gates=OK/);
  });
  it('a green quick gate row on the tip clears it', () => {
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ sha: TIP, time: '2026-12-02T10:05:00Z' })] })).toEqual([]);
  });
  it('a row without sha counts when it is after the tip commit', () => {
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ time: '2026-12-02T10:05:00Z' })] })).toEqual([]);
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [gate({ time: '2026-12-02T09:55:00Z' })] })).toHaveLength(1);
  });
  it('a green row on an older sha, a red row, a precheck, another track and an evidence run do not count', () => {
    const rows = [
      gate({ sha: OLD, time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, ok: false, time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, kind: 'precheck', time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, track: 'T2', branch: 'queue/T2', time: '2026-12-02T10:05:00Z' }),
      gate({ sha: TIP, evidence: true, time: '2026-12-02T10:05:00Z' }),
    ];
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows })).toHaveLength(1);
  });
  it('probe red then green with no logged red run is one warning; a red row before the round does not count', () => {
    const result = { probe: 'red→green(4/4)' };
    const green = gate({ sha: TIP, time: '2026-12-02T10:05:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green] })).toEqual([expect.stringMatching(/red then green/)]);
    const early = gate({ ok: false, time: '2026-12-02T08:00:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green, early] })).toHaveLength(1);
    const red = gate({ kind: 'precheck', ok: false, time: '2026-12-02T09:30:00Z' });
    expect(RC.claimWarnings({ ...base, result, rows: [green, red] })).toEqual([]);
  });
  it('tests added with no gate run after them is one warning', () => {
    const commits = [
      { sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/a.js'] },
      { sha: OLD, time: '2026-12-02T09:30:00Z', files: ['src/__tests__/a.test.ts'] },
    ];
    const before = gate({ time: '2026-12-02T09:20:00Z', ok: false });
    expect(RC.claimWarnings({ ...base, commits, result: null, rows: [before] })).toEqual([expect.stringMatching(/tests/)]);
    const after = gate({ time: '2026-12-02T09:40:00Z', ok: false });
    expect(RC.claimWarnings({ ...base, commits, result: null, rows: [after] })).toEqual([]);
  });
  it('gates run, then a test commit: one line for the one cause', () => {
    const commits = [{ sha: TIP, time: '2026-12-02T10:00:00Z', files: ['src/__tests__/a.test.ts'] }];
    const w = RC.claimWarnings({ ...base, commits, result: { gates: 'OK' }, rows: [gate({ sha: OLD, time: '2026-12-02T09:50:00Z' })] });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/gates=OK/);
    expect(w[0]).toMatch(/tests/);
  });
  it('a PARTIAL delivery and the setting off give nothing', () => {
    expect(RC.claimWarnings({ ...base, result: { status: 'PARTIAL', gates: 'OK' }, rows: [] })).toEqual([]);
    expect(RC.claimWarnings({ ...base, result: { gates: 'OK' }, rows: [], config: { receiveChecks: { claims: false } } })).toEqual([]);
  });
});

describe('fixRoundWarnings (LN-2)', () => {
  const task = { id: 'T1', owned_files: ['src/'], resumed: [{ reason: 'fix', round: 1 }] };
  const ok = { task, gates: 'green', changes: [{ status: 'M', paths: ['src/a.js'] }], lines: 40, protectedPaths: ['.claude/'] };
  it('a small fix inside its files with green gates gives nothing', () => {
    expect(RC.fixRoundWarnings(ok)).toEqual([]);
  });
  it('no quick gates configured (off) gives no gate line', () => {
    expect(RC.fixRoundWarnings({ ...ok, gates: 'off' })).toEqual([]);
  });
  it('not a fix round gives nothing', () => {
    expect(RC.fixRoundWarnings({ ...ok, task: { ...task, resumed: [{ reason: 'context' }] }, lines: 900 })).toEqual([]);
  });
  it('each breach is one line', () => {
    const w = RC.fixRoundWarnings({
      ...ok,
      gates: 'red',
      lines: 250,
      changes: [{ status: 'M', paths: ['lib/b.js'] }, { status: 'M', paths: ['.claude/settings.json'] }],
    });
    expect(w).toHaveLength(4);
    expect(w.join('\n')).toMatch(/250 changed lines/);
    expect(w.join('\n')).toMatch(/lib\/b\.js/);
    expect(w.join('\n')).toMatch(/\.claude\/settings\.json/);
    expect(w.join('\n')).toMatch(/gates/);
  });
  it('RCV-1: a gate that only timed out or was deferred proved nothing either: the gate line names the state', () => {
    expect(RC.fixRoundWarnings({ ...ok, gates: 'timeout' })).toEqual([expect.stringMatching(/not green at receive \(timeout\)/)]);
    expect(RC.fixRoundWarnings({ ...ok, gates: 'deferred' })).toEqual([expect.stringMatching(/not green at receive \(deferred\)/)]);
  });
  it('with no clean delta only the gate part runs, and one NOTE says why', () => {
    const big = { ...ok, gates: 'red', lines: 900, changes: [{ status: 'M', paths: ['lib/b.js'] }], noDelta: 'the base was merged' };
    const w = RC.fixRoundWarnings(big);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^WARN fix round \(T1\): the gates/);
    expect(w[1]).toMatch(/^NOTE fix round \(T1\): .*the base was merged/);
  });
  it('the line limit is fixed at 200 (fixRoundMaxLines retired), and the switch turns it all off', () => {
    expect(RC.fixRoundWarnings({ ...ok, lines: 250, config: { receiveChecks: { fixRoundMaxLines: 300 } } })).toHaveLength(1);
    expect(RC.fixRoundWarnings({ ...ok, gates: 'off', config: { receiveChecks: { fixRoundLimits: false } } })).toEqual([]);
  });
});

// AUD-B6-5 (verify-B 3.4): the receive claim (cli/merge/receiveChecks.mjs claimFile, the loop of claimReceive). An
// unreadable claim may be one another receive has just created and not yet written, so it is read again, never deleted.
describe('claimFile: the receive claim (AUD-B6-5)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const claimPath = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rcv-claim-'));
    dirs.push(d);
    return path.join(d, 'theProject--A.json');
  };
  const mine = JSON.stringify({ pid: process.pid, id: 'A', at: 'now' });
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs');

  it('an unreadable claim is retried, never deleted, and the receive goes on unclaimed after the last try', async () => {
    const RC2 = await load();
    for (const junk of ['', '{"pid":', 'not json', '{"id":"A"}']) {
      const file = claimPath();
      fs.writeFileSync(file, junk);
      const reads: string[] = [];
      const waits: number[] = [];
      const out = RC2.claimFile(file, mine, {
        alive: () => false,
        read: (f: string) => {
          const t = fs.readFileSync(f, 'utf8');
          reads.push(t);
          return t;
        },
        wait: (ms: number) => waits.push(ms),
      });
      expect(out, junk).toBe('unclaimed');
      expect(fs.readFileSync(file, 'utf8'), junk).toBe(junk);
      expect(reads, junk).toHaveLength(RC2.CLAIM_TRIES);
      expect(waits, junk).toHaveLength(RC2.CLAIM_TRIES - 1);
    }
  });

  it('an unreadable claim older than UNREADABLE_STALE_MS (a receive killed before its write) is taken over', async () => {
    const RC2 = await load();
    for (const junk of ['', '{"pid":', '{"id":"A"}']) {
      const file = claimPath();
      fs.writeFileSync(file, junk);
      const out = RC2.claimFile(file, mine, { alive: () => false, age: () => RC2.UNREADABLE_STALE_MS + 1, wait: () => {} });
      expect(out, junk).toBe('claimed');
      expect(fs.readFileSync(file, 'utf8'), junk).toBe(mine);
    }
    // Exactly at the limit it is still young: retried, never deleted.
    const young = claimPath();
    fs.writeFileSync(young, '');
    expect(RC2.claimFile(young, mine, { alive: () => false, age: () => RC2.UNREADABLE_STALE_MS, wait: () => {} })).toBe('unclaimed');
    expect(fs.readFileSync(young, 'utf8')).toBe('');
    // Written by its receive between the read and the removal: kept (only the claim that was read is removed).
    const late = claimPath();
    fs.writeFileSync(late, '');
    const held = JSON.stringify({ pid: 999999, id: 'A', started: 'then' });
    let n = 0;
    const out = RC2.claimFile(late, mine, {
      alive: () => true,
      onLive: () => false,
      age: () => RC2.UNREADABLE_STALE_MS + 1,
      read: (f: string) => {
        const t = fs.readFileSync(f, 'utf8');
        if (n++ === 0) fs.writeFileSync(f, held);
        return t;
      },
      wait: () => {},
    });
    expect(out).toBe('unclaimed');
    expect(fs.readFileSync(late, 'utf8')).toBe(held);
    // autonomi-RV9: the takeover never moves the claim, and leaves no takeover lock behind.
    expect(fs.readdirSync(path.dirname(late))).toEqual([path.basename(late)]);
  });

  // autonomi-RV11 (review of RV9, tests M1/L1): a claim whose read throws (raw null) is judged again under the takeover
  // lock. The locked age recheck is the only guard against deleting a claim that turned fresh, and a locked read that
  // finds it gone (ENOENT) removes nothing.
  it('an unreadable claim is removed under the lock only when it is still unreadable and still old', async () => {
    const RC2 = await load();
    const denied = () => Object.assign(new Error('denied'), { code: 'EACCES' });
    const gone = () => Object.assign(new Error('gone'), { code: 'ENOENT' });
    const run = (file: string, reads: (() => Error)[], ages: number[]) => {
      let r = 0;
      const seen: number[] = [];
      const out = RC2.claimFile(file, mine, {
        alive: () => false,
        tries: 1,
        wait: () => {},
        read: () => {
          throw reads[Math.min(r++, reads.length - 1)]();
        },
        age: () => {
          const a = ages[Math.min(seen.length, ages.length - 1)];
          seen.push(a);
          return a;
        },
      });
      return { out, ages: seen.length };
    };
    const OLD = RC2.UNREADABLE_STALE_MS + 1;
    // Old when first read, young again under the lock (its receive has just touched it): kept.
    const fresh = claimPath();
    fs.writeFileSync(fresh, '');
    expect(run(fresh, [denied], [OLD, RC2.UNREADABLE_STALE_MS])).toEqual({ out: 'unclaimed', ages: 2 });
    expect(fs.readFileSync(fresh, 'utf8')).toBe('');
    // Old both times: removed (the discriminating twin of the case above).
    const stale = claimPath();
    fs.writeFileSync(stale, '');
    expect(run(stale, [denied], [OLD, OLD])).toEqual({ out: 'unclaimed', ages: 2 });
    expect(fs.existsSync(stale)).toBe(false);
    // The locked read says ENOENT: not unreadable, so the age is not read again and nothing is removed.
    const vanished = claimPath();
    fs.writeFileSync(vanished, '');
    expect(run(vanished, [denied, gone], [OLD])).toEqual({ out: 'unclaimed', ages: 1 });
    expect(fs.readFileSync(vanished, 'utf8')).toBe('');
    expect(fs.readdirSync(path.dirname(vanished))).toEqual([path.basename(vanished)]);
  });

  it('two takers of one stale claim: the takeover lock lets one in, the claim is never hidden (autonomi-RV8/RV9)', async () => {
    const RC2 = await load();
    const file = claimPath();
    fs.writeFileSync(file, '');
    let n = 0;
    let second: string | null = null;
    let seenDuring: string[] = [];
    let claimDuring: string | null = null;
    // While our takeover holds the lock and reads the claim again, a second taker tries to take the same stale claim: it
    // gets no lock, so it deletes nothing, and the claim stays in place (never moved aside, so never lost).
    const out = RC2.claimFile(file, mine, {
      alive: () => false,
      age: () => RC2.UNREADABLE_STALE_MS + 1,
      read: (f: string) => {
        const t = fs.readFileSync(f, 'utf8');
        if (n++ === 1) {
          seenDuring = fs.readdirSync(path.dirname(file)).sort();
          second = RC2.claimFile(file, JSON.stringify({ pid: 999998, id: 'A' }), {
            alive: () => false,
            age: () => RC2.UNREADABLE_STALE_MS + 1,
            lockAge: () => 0,
            tries: 1,
            wait: () => {},
          });
          claimDuring = fs.readFileSync(file, 'utf8');
        }
        return t;
      },
      wait: () => {},
    });
    expect(second).toBe('unclaimed');
    expect(claimDuring).toBe('');
    expect(seenDuring).toEqual([path.basename(file), `${path.basename(file)}.takeover`].sort());
    expect(out).toBe('claimed');
    expect(fs.readFileSync(file, 'utf8')).toBe(mine);
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  });

  it('a takeover lock left by a killed taker is removed once it is old, never while it is young (autonomi-RV9)', async () => {
    const RC2 = await load();
    const dead = JSON.stringify({ pid: 999999, id: 'A' });
    // Young lock: another taker may be inside it, so the dead claim stays and the receive goes on unclaimed.
    const young = claimPath();
    fs.writeFileSync(young, dead);
    fs.writeFileSync(`${young}.takeover`, '{}');
    const waits: number[] = [];
    const outYoung = RC2.claimFile(young, mine, {
      alive: () => false,
      lockAge: () => RC2.TAKEOVER_LOCK_STALE_MS,
      wait: (ms: number) => waits.push(ms),
    });
    expect(outYoung).toBe('unclaimed');
    expect(fs.readFileSync(young, 'utf8')).toBe(dead);
    expect(fs.existsSync(`${young}.takeover`)).toBe(true);
    expect(waits).toHaveLength(RC2.CLAIM_TRIES - 1);
    // Old lock: removed, and the dead claim is taken over on a later try.
    const old = claimPath();
    fs.writeFileSync(old, dead);
    fs.writeFileSync(`${old}.takeover`, '{}');
    const outOld = RC2.claimFile(old, mine, { alive: () => false, lockAge: () => RC2.TAKEOVER_LOCK_STALE_MS + 1, wait: () => {} });
    expect(outOld).toBe('claimed');
    expect(fs.readFileSync(old, 'utf8')).toBe(mine);
    expect(fs.readdirSync(path.dirname(old))).toEqual([path.basename(old)]);
  });

  it('a claim that changed since it was read is never deleted under the takeover lock (autonomi-RV9)', async () => {
    const RC2 = await load();
    const file = claimPath();
    const stale = JSON.stringify({ pid: 999999, id: 'A' });
    const fresh = JSON.stringify({ pid: 999998, id: 'A', at: 'fresh' });
    fs.writeFileSync(file, stale);
    let n = 0;
    const out = RC2.claimFile(file, mine, {
      alive: (h: { pid: number }) => h.pid === 999998,
      onLive: () => false,
      // The first read sees the dead holder's claim; a fresh receive replaces it before the locked re-read.
      read: (f: string) => {
        const t = fs.readFileSync(f, 'utf8');
        if (n++ === 0) fs.writeFileSync(f, fresh);
        return t;
      },
      wait: () => {},
    });
    expect(out).toBe('unclaimed');
    expect(fs.readFileSync(file, 'utf8')).toBe(fresh);
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  });

  it('a lock that cannot be written or whose age cannot be read deletes nothing and never throws (autonomi-RV9)', async () => {
    const RC2 = await load();
    const dead = JSON.stringify({ pid: 999999, id: 'A' });
    for (const code of ['EACCES', 'ENOENT']) {
      const file = claimPath();
      fs.writeFileSync(file, dead);
      const out = RC2.claimFile(file, mine, {
        alive: () => false,
        lockWrite: () => {
          throw Object.assign(new Error(code), { code });
        },
        wait: () => {},
      });
      expect(out, code).toBe('unclaimed');
      expect(fs.readFileSync(file, 'utf8'), code).toBe(dead);
    }
    // The lock vanished between the failed write and its stat: the age read throws.
    const file = claimPath();
    fs.writeFileSync(file, dead);
    fs.writeFileSync(`${file}.takeover`, '{}');
    const out = RC2.claimFile(file, mine, {
      alive: () => false,
      lockAge: () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
      wait: () => {},
    });
    expect(out).toBe('unclaimed');
    expect(fs.readFileSync(file, 'utf8')).toBe(dead);
  });

  it('a claim that cannot be read at all and is old is removed under the lock and taken over (autonomi-RV6/RV9)', async () => {
    const RC2 = await load();
    const file = claimPath();
    fs.writeFileSync(file, 'locked');
    let blocked = true;
    const out = RC2.claimFile(file, mine, {
      alive: () => false,
      age: () => RC2.UNREADABLE_STALE_MS + 1,
      read: (f: string) => {
        if (blocked) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return fs.readFileSync(f, 'utf8');
      },
      onClaimed: () => {
        blocked = false;
      },
      wait: () => {},
    });
    expect(out).toBe('claimed');
    expect(fs.readFileSync(file, 'utf8')).toBe(mine);
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
    // Young: kept.
    const young = claimPath();
    fs.writeFileSync(young, 'locked');
    const outYoung = RC2.claimFile(young, mine, {
      alive: () => false,
      age: () => RC2.UNREADABLE_STALE_MS,
      read: () => {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      },
      wait: () => {},
    });
    expect(outYoung).toBe('unclaimed');
    expect(fs.readFileSync(young, 'utf8')).toBe('locked');
  });

  it('a claim that becomes readable on a retry is judged then: its live holder refuses, a dead one is taken over', async () => {
    const RC2 = await load();
    const held = JSON.stringify({ pid: 999999, id: 'A', started: 'then', at: 'then' });
    for (const [live, want] of [
      [true, 'refused'],
      [false, 'claimed'],
    ] as const) {
      const file = claimPath();
      fs.writeFileSync(file, '');
      let n = 0;
      const out = (() => {
        try {
          return RC2.claimFile(file, mine, {
            alive: () => live,
            onLive: () => {
              throw new Error('refused');
            },
            // The other receive writes its claim between our first and second read.
            read: (f: string) => {
              if (n++ === 0) {
                const t = fs.readFileSync(f, 'utf8');
                fs.writeFileSync(f, held);
                return t;
              }
              return fs.readFileSync(f, 'utf8');
            },
            wait: () => {},
          });
        } catch (e) {
          return (e as Error).message;
        }
      })();
      expect(out).toBe(want);
      expect(fs.readFileSync(file, 'utf8')).toBe(live ? held : mine);
    }
  });

  it('a claim removed while it was read is taken on the next try; a live holder whose stale run stopped is taken over', async () => {
    const RC2 = await load();
    const gone = claimPath();
    fs.writeFileSync(gone, '');
    const out = RC2.claimFile(gone, mine, {
      alive: () => false,
      read: (f: string) => {
        fs.rmSync(f, { force: true });
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
      wait: () => {},
    });
    expect(out).toBe('claimed');
    expect(fs.readFileSync(gone, 'utf8')).toBe(mine);
    const stale = claimPath();
    fs.writeFileSync(stale, JSON.stringify({ pid: 999999, id: 'A', tip: 'old' }));
    expect(RC2.claimFile(stale, mine, { alive: () => true, onLive: () => true, wait: () => {} })).toBe('claimed');
    expect(fs.readFileSync(stale, 'utf8')).toBe(mine);
  });
});

describe('packageSection', () => {
  it('is empty without warnings and a section with them', () => {
    expect(RC.packageSection([])).toEqual([]);
    const s = RC.packageSection(['WARN one']);
    expect(s.join('\n')).toMatch(/## Claims and fix round limits/);
    expect(s).toContain('- WARN one');
  });
});

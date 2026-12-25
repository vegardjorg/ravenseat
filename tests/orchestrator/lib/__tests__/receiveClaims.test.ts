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

describe('fixRoundWarnings: the files the findings name (COVERAGE-LEDGER-1)', () => {
  const item = (extra: Record<string, unknown> = {}) => ({ key: 'reviewer#1:M1', code: 'M1', severity: 'M', file: 'src/b.js', line: 4, text: 'a wrong value', status: 'open', ...extra });
  const round = (items: unknown[], extra: Record<string, unknown> = {}) =>
    RC.fixRoundWarnings({
      task: { id: 'T1', owned_files: ['src/', 'docs/'], resumed: [{ reason: 'fix', round: 1 }], review_items: items },
      gates: 'green', changes: [{ status: 'M', paths: ['src/a.js'] }], lines: 4, protectedPaths: ['.claude/'], ...extra,
    });
  it('a fix round that touched none of the files its finding names gives one line', () => {
    const w = round([item()]);
    expect(w).toEqual([expect.stringMatching(/^WARN fix round \(T1\): .*reviewer#1:M1 \(src\/b\.js\)/)]);
  });
  it('touching one of the files, or any evidence commitCheck takes, gives none', () => {
    expect(round([item(), item({ key: 'reviewer#1:M2', file: 'src/a.js' })])).toEqual([]);
    expect(round([item({ text: 'the cause is in src/a.js' })])).toEqual([]);
    expect(round([item()], { message: 'fix reviewer#1:M1 in the caller' })).toEqual([]);
  });
  it('closed, deferred, unparsed and file-less items name no file, so they give none', () => {
    expect(round([item({ status: 'closed' }), item({ mark: 'defer' }), item({ invalid: 'x' }), item({ file: null })])).toEqual([]);
  });
  it('with no clean delta the check is skipped', () => {
    expect(round([item()], { noDelta: 'the base was merged' })).toEqual([expect.stringMatching(/^NOTE/)]);
  });
});

describe('coverageLines (COVERAGE-LEDGER-1)', () => {
  const task = {
    id: 'T1',
    acceptance: ['It reads the file', 'It refuses a bad file'],
    bonus: [
      { time: '2026-12-02T08:00:00Z', text: 'OWNER_ANSWER Q-1 (2026-12-02): yes' },
      { time: '2026-12-02T08:10:00Z', text: 'Also handle an empty file.' },
    ],
  };
  const lines = (judgement: unknown, extra: Record<string, unknown> = {}) =>
    RC.coverageLines({ task, judgement: typeof judgement === 'string' || judgement == null ? judgement : JSON.stringify(judgement), changed: ['src/x.js'], ...extra });

  it('an unanswered acceptance criterion or bonus line is one WARN line each', () => {
    const w = lines({ acceptance: ['MET: src/x.js:10', ''], bonus: ['-', 'TODO'] });
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^WARN coverage \(T1\): acceptance criterion 2 has no answer.*It refuses a bad file/);
    expect(w[1]).toMatch(/^WARN coverage \(T1\): bonus line 2 has no answer.*Also handle an empty file/);
  });
  it('everything answered gives nothing, also when only the work lines were answered', () => {
    const acceptance = ['MET: src/x.js:10', 'MET: src/x.js:12'];
    expect(lines({ acceptance, bonus: ['a note', 'MET: src/x.js:14'] })).toEqual([]);
    expect(lines({ acceptance, bonus: ['MET: src/x.js:14'] })).toEqual([]);
  });
  it('a fix round that answered only its new bonus line is read as that line', () => {
    const t = {
      id: 'T1', review_at: '2026-12-02T09:00:00Z', resumed: [{ reason: 'fix', time: '2026-12-02T09:30:00Z' }],
      bonus: [{ time: '2026-12-02T08:00:00Z', text: 'old work' }, { time: '2026-12-02T09:20:00Z', text: 'new work' }],
    };
    expect(lines({ bonus: ['MET: src/x.js:1'] }, { task: t })).toEqual([]);
    expect(lines({ bonus: ['MISSING'] }, { task: t })).toEqual([expect.stringMatching(/bonus line 2 says MISSING without a reason: "new work"/)]);
    expect(lines({ bonus: ['MET', ''] }, { task: t })).toEqual([expect.stringMatching(/bonus line 2 has no answer/)]);
  });
  it('MET on an existing test the branch did not change: a line with file:line, none when only the file is named', () => {
    const w = lines({ acceptance: ['MET: tests/old.test.ts:10', 'MET: tests/old.test.ts'], bonus: ['-', 'MET'] });
    expect(w).toEqual([expect.stringMatching(/criterion 1 says MET but cites tests\/old\.test\.ts/)]);
  });
  it('MET citing x.js:10 with x.js unchanged gives a line, with x.js changed none', () => {
    const j = { acceptance: ['MET: lib/x.js:10', 'MET (x.js:12)'], bonus: ['-', 'MET'] };
    expect(lines(j, { changed: ['lib/x.js'] })).toEqual([]);
    const w = lines(j, { changed: ['lib/y.js', 'lib/ax.js'] });
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/acceptance criterion 1 says MET but cites lib\/x\.js/);
    expect(w[1]).toMatch(/acceptance criterion 2 says MET but cites x\.js/);
  });
  it('a file cited by its absolute path, with \\ or another case is the changed file', () => {
    expect(lines({ acceptance: ['MET: C:\\wt\\Lib\\x.js:10', 'MET: ./lib/x.js:1'], bonus: ['-', 'MET'] }, { changed: ['lib/x.js'] })).toEqual([]);
  });
  it('PARTIAL or MISSING with a reason gives no line; without one it does', () => {
    expect(lines({ acceptance: ['PARTIAL: old.js:3 is owned by T2', 'MISSING: needs a grant'], bonus: ['-', 'NOT MET, the owner decides'] })).toEqual([]);
    expect(lines({ acceptance: ['PARTIAL', 'MISSING.'], bonus: ['-', 'NOT MET: '] })).toEqual([
      expect.stringMatching(/criterion 1 says PARTIAL without a reason/),
      expect.stringMatching(/criterion 2 says MISSING without a reason/),
      expect.stringMatching(/bonus line 2 says NOT MET without a reason/),
    ]);
  });
  it('a judgement without bonus (an older track) gives the lines, never an error', () => {
    expect(lines({ acceptance: ['MET', 'MET'] })).toEqual([expect.stringMatching(/bonus line 2 has no answer/)]);
    expect(lines({})).toHaveLength(3);
    expect(lines({ acceptance: { a: 1 }, bonus: 7 })).toHaveLength(3);
  });
  it('a broken or missing judgement file is one NOTE, never an error', () => {
    for (const j of ['{broken', '[]', null]) expect(lines(j)).toEqual([expect.stringMatching(/^NOTE coverage \(T1\): /)]);
  });
  it('a task without bonus lines or criteria gives no line', () => {
    expect(lines({ acceptance: ['MET', 'MET'] }, { task: { ...task, bonus: undefined } })).toEqual([]);
    expect(lines(null, { task: { id: 'T1' } })).toEqual([]);
  });
  it('only WARN and NOTE strings, none for a PARTIAL delivery or with the claims switch off', () => {
    for (const l of [...lines({}), ...lines(null)]) expect(l).toMatch(/^(WARN|NOTE) coverage \(T1\): [^\n]+$/);
    expect(lines({}, { result: { status: 'PARTIAL' } })).toEqual([]);
    expect(lines({}, { config: { receiveChecks: { claims: false } } })).toEqual([]);
  });
});

describe('bonusAsks: which bonus lines are work', () => {
  const at = '2026-12-02T08:00:00Z';
  it('leaves out owner answers, relays, triage and plan-review notes', () => {
    const notes = [
      'OWNER_ANSWER Q (2026-12-02): a', 'HOOK_ANSWER Q (h): a', "The owner's answer: yes", 'From the orchestrator: use the cache', 'OWNER_RELAY (2026-12-02, round 1): x',
      'TRIAGE adjust (2026-12-02): x', 'PLAN REVIEW notes (2026-12-02): x', 'The unfinished rest of A moved to B at the partial merge', 'CHANGELOG-FRAG-1: write it',
    ];
    const work = ['Review finding(s) from B placed here (x): r#1:L1 a.js:1: y', 'Owner 22.12: count both'];
    const bonus = [...notes, ...work].map((text) => ({ time: at, text }));
    expect(RC.bonusAsks({ id: 'T1', bonus }).map((x: { n: number }) => x.n)).toEqual([10, 11]);
  });
  it('a fix round asks only for the lines added since the last review', () => {
    const t = {
      id: 'T1', review_at: '2026-12-02T09:00:00Z', resumed: [{ reason: 'fix', time: '2026-12-02T09:30:00Z' }],
      bonus: [{ time: at, text: 'old work' }, { time: '2026-12-02T09:20:00Z', text: 'new work' }],
    };
    expect(RC.bonusAsks(t).map((x: { n: number }) => x.n)).toEqual([2]);
    expect(RC.bonusAsks({ ...t, resumed: [] })).toHaveLength(2);
    expect(RC.bonusAsks({ id: 'T1' })).toEqual([]);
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

  // A refused read (EBUSY, EPERM, EMFILE) says nothing about the claim: a receive that has run for minutes may hold it, so
  // its age is no reason to take it over. Half written text (above) is what an ended receive leaves.
  it('a claim the disk refuses to read is never deleted, however old it is', async () => {
    const RC2 = await load();
    const live = JSON.stringify({ pid: 999999, id: 'A' });
    for (const code of ['EBUSY', 'EPERM', 'EMFILE', 'EACCES']) {
      const file = claimPath();
      fs.writeFileSync(file, live);
      const waits: number[] = [];
      const refused: object[] = [];
      const out = RC2.claimFile(file, mine, {
        alive: () => true,
        age: () => RC2.UNREADABLE_STALE_MS + 1,
        read: () => {
          throw Object.assign(new Error('refused'), { code });
        },
        wait: (ms: number) => waits.push(ms),
        onRefused: (x: object) => refused.push(x),
      });
      expect(out, code).toBe('unclaimed');
      expect(fs.readFileSync(file, 'utf8'), code).toBe(live);
      // Longer than for a half written claim, but it ends: about a second in all.
      expect(waits, code).toHaveLength(RC2.REFUSED_TRIES - 1);
      expect(waits.reduce((a, b) => a + b, 0), code).toBe(1100);
      expect(refused, code).toEqual([{ file, code }]);
      expect(fs.readdirSync(path.dirname(file)), code).toEqual([path.basename(file)]);
    }
  });

  it('a claim that cannot be written, and one not taken after the last try, are named too', async () => {
    const RC2 = await load();
    const refused: object[] = [];
    const onRefused = (x: object) => refused.push(x);
    const noFolder = path.join(path.dirname(claimPath()), 'gone', 'theProject--A.json');
    expect(RC2.claimFile(noFolder, mine, { alive: () => false, onRefused })).toBe('unclaimed');
    const half = claimPath();
    fs.writeFileSync(half, '');
    expect(RC2.claimFile(half, mine, { alive: () => false, wait: () => {}, onRefused })).toBe('unclaimed');
    expect(refused).toEqual([{ file: noFolder, code: 'ENOENT', what: 'written' }, { file: half, code: `${RC2.CLAIM_TRIES} tries`, what: 'taken' }]);
    expect(RC2.unclaimedNote('A', { file: 'f', code: 'EPERM', what: 'written' })).toBe(
      "NOTE: A's receive claim could not be written (EPERM): f. This receive goes on without a claim, so another receive of A may be running at the same time.",
    );
    expect(RC2.unclaimedNote('A', { file: 'f', code: 'EBUSY' })).toContain('could not be read (EBUSY)');
  });

  it('a refused read that clears before the last try is judged then, with no NOTE', async () => {
    const RC2 = await load();
    for (const [live, want] of [[true, 'live holder'], [false, 'claimed']] as const) {
      const file = claimPath();
      fs.writeFileSync(file, JSON.stringify({ pid: 999999, id: 'A' }));
      const refused: object[] = [];
      let n = 0;
      const take = () =>
        RC2.claimFile(file, mine, {
          alive: () => live,
          onLive: () => {
            throw new Error('live holder');
          },
          read: (f: string) => {
            if (++n < RC2.REFUSED_TRIES) throw Object.assign(new Error('refused'), { code: 'EBUSY' });
            return fs.readFileSync(f, 'utf8');
          },
          wait: () => {},
          onRefused: (x: object) => refused.push(x),
        });
      if (live) expect(take).toThrow(want);
      else expect(take()).toBe(want);
      expect(refused).toEqual([]);
    }
  });

  it('a half written claim whose read is refused under the takeover lock is kept', async () => {
    const RC2 = await load();
    const file = claimPath();
    fs.writeFileSync(file, '');
    let n = 0;
    const out = RC2.claimFile(file, mine, {
      alive: () => false,
      tries: 1,
      age: () => RC2.UNREADABLE_STALE_MS + 1,
      read: (f: string) => {
        if (n++) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return fs.readFileSync(f, 'utf8');
      },
      wait: () => {},
    });
    expect(out).toBe('unclaimed');
    expect(fs.readFileSync(file, 'utf8')).toBe('');
  });

  it('recordCommits: the counted commits, and none kept from an earlier round when they are not known', async () => {
    const RC2 = (await load()) as unknown as { recordCommits: (o: object, gi: object | null) => void };
    const after = (gi: object | null) => {
      const o = { id: 'A', received_commits: 7 };
      RC2.recordCommits(o, gi);
      return o;
    };
    expect(after({ commits: 2 })).toEqual({ id: 'A', received_commits: 2 });
    expect(after({ commits: 0 })).toEqual({ id: 'A', received_commits: 0 });
    for (const gi of [{ commits: null }, { commits: NaN }, { commits: '2' }, {}, null]) expect(after(gi), JSON.stringify(gi)).toEqual({ id: 'A' });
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

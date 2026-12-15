// =============================================================
// autonomy.test.ts: lib/autonomy.js (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2) and the head= field of the RESULT line.
//
// Locks: (1) autonomy.transitions off (the default, or any unknown value) gives no action at all; (2) only a DONE
// delivery with gates TARGETED or OK, ownerQuestions=0 and head= equal to the branch tip is received by itself, every
// other case is a skip (fail closed); (3) the same key a second time is a NOOP; (4) one start per pulse, none while a
// receive runs; (5) results.js reads head= and still reads an old line without it; (6) the state file and its lock.
// Pure logic and a temp folder only: no process is started.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
const RS = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const TIP = '880cc399c4d1'.padEnd(40, 'a');
const line = (o: Record<string, string> = {}) => {
  const f = { status: 'DONE', branch: 'queue/T-1', head: TIP.slice(0, 12), commits: '2', migr: '-', gates: 'TARGETED', probe: '-', ownerQuestions: '0', edge: '-', ...o };
  return `RESULT ${Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v}`).join(' ')}`;
};
const queue = (status = 'running') => ({ tasks: [{ id: 'T-1', status, branch: 'queue/T-1' }, { id: 'T-2', status: 'running', branch: 'queue/T-2' }] });
const delivery = (o: Record<string, unknown> = {}) => ({ id: 'T-1', status: 'DONE', line: line(), branch: 'queue/T-1', tip: TIP, mtimeMs: 1, ...o });
const facts = (o: Record<string, unknown> = {}) => ({ mode: 'safe', deliveries: [delivery()], memory: [], receiving: [], ...o });

describe('the switch: autonomy.transitions', () => {
  it('defaults to off in STANDARD, and only off, safe and full are read; anything else is off', () => {
    expect(QC.STANDARD.autonomy.transitions).toBe('off');
    expect(AU.modeOf(QC.STANDARD)).toBe('off');
    expect(AU.modeOf({ autonomy: { transitions: 'safe' } })).toBe('safe');
    expect(AU.modeOf({ autonomy: { transitions: 'full' } })).toBe('full');
    for (const v of ['on', 'SAFE', true, 1, null, undefined]) expect(AU.modeOf({ autonomy: { transitions: v } }), String(v)).toBe('off');
    expect(AU.modeOf(null)).toBe('off');
  });

  it('off gives no action, also for a delivery that would qualify', () => {
    expect(AU.decide(queue(), facts({ mode: 'off' }))).toEqual([]);
    expect(AU.decide(queue(), facts({ mode: 'nonsense' }))).toEqual([]);
    expect(AU.decide(queue(), { deliveries: [delivery()] })).toEqual([]);
  });
});

describe('decide: transition #1, auto-receive', () => {
  it('a DONE delivery whose head= is the branch tip is received, under safe and full alike', () => {
    for (const mode of ['safe', 'full']) {
      expect(AU.decide(queue(), facts({ mode }))).toEqual([{ kind: 'receive', taskId: 'T-1', headSha: TIP, key: `receive:T-1:${TIP}` }]);
    }
    expect(AU.decide(queue('review'), facts())[0].kind).toBe('receive');
    expect(AU.decide(queue(), facts({ deliveries: [delivery({ line: line({ gates: 'OK', head: TIP }) })] }))[0].kind).toBe('receive');
  });

  const skips: [string, Record<string, unknown>, RegExp][] = [
    ['PARTIAL', { status: 'PARTIAL', line: line({ status: 'PARTIAL' }) }, /status=PARTIAL/],
    ['a DONE line the delivery check read otherwise', { status: 'PARTIAL' }, /delivery check/],
    ['RED gates', { line: line({ gates: 'RED' }) }, /gates=RED/],
    ['TODO gates', { line: line({ gates: 'TODO' }) }, /gates=TODO/],
    ['no gates', { line: line({ gates: '' }) }, /gates=missing/],
    ['owner questions', { line: line({ ownerQuestions: '1' }) }, /ownerQuestions=1/],
    ['no ownerQuestions', { line: line({ ownerQuestions: '' }) }, /ownerQuestions is missing/],
    ['ownerQuestions not a number', { line: line({ ownerQuestions: 'TODO' }) }, /ownerQuestions is missing/],
    ['an old line without head=', { line: line({ head: '' }) }, /no head=/],
    ['head= that is no sha', { line: line({ head: 'xyz' }) }, /no commit sha/],
    ['head= too short', { line: line({ head: '880cc' }) }, /no commit sha/],
    ['head mismatch (the branch moved)', { tip: 'b'.repeat(40) }, /not the branch tip/],
    ['an unread tip', { tip: null }, /tip could not be read/],
    ['another branch', { line: line({ branch: 'queue/OTHER' }) }, /branch=queue\/OTHER/],
    ['no RESULT line', { line: 'Status: DONE' }, /no RESULT line/],
  ];
  for (const [what, o, why] of skips) {
    it(`fails closed: ${what}`, () => {
      const [a] = AU.decide(queue(), facts({ deliveries: [delivery(o)] }));
      expect(a.kind).toBe('skip');
      expect(a.reason).toMatch(why);
    });
  }

  it('fails closed on a task that is not active or not in the queue', () => {
    expect(AU.decide(queue('done'), facts())[0]).toMatchObject({ kind: 'skip', reason: /is done/ });
    expect(AU.decide({ tasks: [] }, facts())[0]).toMatchObject({ kind: 'skip', reason: /not in the queue/ });
  });

  it('no automatic receive while a receive runs or is claimed for the task', () => {
    expect(AU.decide(queue(), facts({ receiving: ['T-1'] }))[0]).toMatchObject({ kind: 'skip', reason: /already/ });
    const ids = AU.receivingIds([{ running: true, command: 'receive', args: ['T-1', '--scratchpad', 'x'] }, { running: false, command: 'receive', track: 'T-2' }, { running: true, command: 'gates', track: 'T-3' }], ['T-4']);
    expect(ids.has('T-1') && ids.has('T-4')).toBe(true);
    expect(ids.has('T-2') || ids.has('T-3')).toBe(false);
  });

  it('one start per pulse: the second qualifying delivery waits for the next pulse', () => {
    const second = delivery({ id: 'T-2', branch: 'queue/T-2', line: line({ branch: 'queue/T-2' }) });
    const out = AU.decide(queue(), facts({ deliveries: [delivery(), second] }));
    expect(out.map((x: { kind: string }) => x.kind)).toEqual(['receive', 'skip']);
    expect(out[1].reason).toMatch(/one automatic receive per pulse/);
  });
});

describe('the idempotency key: the second wake-up is a NOOP', () => {
  it('the same (task, head, kind) a second time gives noop with the entry; live while its receive runs', () => {
    const [first] = AU.decide(queue(), facts());
    const entry = { ...AU.entryFor(first, { now: Date.parse('2026-12-15T10:00:00Z'), base: 'c'.repeat(40) }), run: 'r-1' };
    expect(entry).toMatchObject({ schema: AU.SCHEMA, idempotency_key: `receive:T-1:${TIP}`, kind: 'auto-receive', task_id: 'T-1', head_sha: TIP, status: 'started' });
    const memory = AU.withEntry([], entry);
    const [again] = AU.decide(queue(), facts({ memory, receiving: ['T-1'] }));
    expect(again).toMatchObject({ kind: 'noop', taskId: 'T-1', key: first.key, live: true });
    expect(again.entry.run).toBe('r-1');
    // The receive ended without receiving: still a NOOP (one attempt per key), not live, so the RECEIVE line comes back.
    expect(AU.decide(queue(), facts({ memory }))[0]).toMatchObject({ kind: 'noop', live: false });
    // A failed start is not tried again on that head either.
    expect(AU.decide(queue(), facts({ memory: AU.withEntry(memory, { ...entry, status: 'failed' }) }))[0].kind).toBe('noop');
  });

  it('a new head is a new key: a fix round on the same task is received again', () => {
    const memory = AU.withEntry([], AU.entryFor({ key: `receive:T-1:${'b'.repeat(40)}`, taskId: 'T-1', headSha: 'b'.repeat(40) }));
    expect(AU.decide(queue(), facts({ memory }))[0].kind).toBe('receive');
  });

  it('withEntry replaces the same key and keeps the newest KEEP entries', () => {
    let list: object[] = [];
    for (let i = 0; i < AU.KEEP + 5; i += 1) list = AU.withEntry(list, { idempotency_key: `k${i}` });
    expect(list).toHaveLength(AU.KEEP);
    expect(AU.withEntry(list, { idempotency_key: `k${AU.KEEP + 4}`, status: 'done' }).filter((e: { idempotency_key: string }) => e.idempotency_key === `k${AU.KEEP + 4}`)).toHaveLength(1);
  });
});

describe('results.js: head= on the RESULT line', () => {
  it('reads head= (lowercase) and keeps it out of extra', () => {
    const r = RS.parseResult('RESULT status=DONE branch=queue/X head=880CC399C4D1 commits=3 migr=- gates=OK probe=- ownerQuestions=0 edge=-');
    expect(r.head).toBe('880cc399c4d1');
    expect(r.extra).toEqual({});
  });
  it('an old line without head= still parses, with head null', () => {
    const r = RS.parseResult('RESULT status=DONE branch=queue/X commits=3 migr=- gates=OK probe=- ownerQuestions=0 edge=-');
    expect(r).toMatchObject({ status: 'DONE', branch: 'queue/X', head: null, ownerQuestions: 0 });
  });
});

// ---- Transition #3, auto-defer (GATE-AUTO-DEFER): decideDefer and deferDoubt ------------------------------------

const AT = '2026-12-15T10:00:00.000Z';
const LATER = '2026-12-15T10:05:00.000Z';
const TWO_L = ['FINDINGS H=0 M=0 L=2', 'FINDING L1 L defer other @ lib/a.ts:1 | the day boundary uses local time', 'FINDING L2 L defer other @ lib/a.ts:9 | a name could be clearer'].join('\n');
const rtask = (o: Record<string, unknown> = {}) => ({
  id: 'T-1', status: 'review', branch: 'queue/T-1', result: { status: 'DONE' }, review_reviewers: ['reviewer'],
  review_at: AT, review_sha: TIP, review_items: [], resumed: [], ...o,
});
const rep = (text: string, o: Record<string, unknown> = {}) => ({ type: 'reviewer', time: LATER, report: RS.reportFindings(text), bound: { sha: TIP, round: 1 }, ...o });
const review = (o: Record<string, unknown> = {}) => ({ id: 'T-1', tip: TIP, reports: [rep(TWO_L)], ...o });
const dfacts = (o: Record<string, unknown> = {}) => ({ mode: 'safe', reviews: [review()], memory: [], cfg: {}, ...o });

describe('decideDefer: transition #3, the deferrable LOWs into the batch task', () => {
  it('only valid defer LOWs open, every reviewer answered, a DONE delivery: one defer action with the keys', () => {
    for (const mode of ['safe', 'full']) {
      expect(AU.decideDefer({ tasks: [rtask()] }, dfacts({ mode }))).toEqual([
        { kind: 'defer', taskId: 'T-1', headSha: TIP, key: `defer:T-1:${TIP}`, keys: ['reviewer#1:L1', 'reviewer#1:L2'] },
      ]);
    }
    // Items registered already count the same (the preview adds nothing twice).
    const registered = AU.itemsAfterRegistration(rtask(), [rep(TWO_L)]);
    expect(AU.decideDefer({ tasks: [rtask({ review_items: registered })] }, dfacts())[0].kind).toBe('defer');
  });

  it('off gives no action at all', () => {
    expect(AU.decideDefer({ tasks: [rtask()] }, dfacts({ mode: 'off' }))).toEqual([]);
    expect(AU.decideDefer({ tasks: [rtask()] }, { reviews: [review()] })).toEqual([]);
  });

  const M1 = 'FINDING M1 M mechanical unchecked-error @ lib/a.ts:3 | the value is used without a check';
  const H1 = 'FINDING H1 H fix-round access-control @ lib/a.ts:4 | no check';
  const BM = 'FINDING L3 L before-merge other @ - | the docs table misses the setting';
  const skips: [string, Record<string, unknown>, Record<string, unknown>, RegExp][] = [
    ['an open M', {}, { reports: [rep(`FINDINGS H=0 M=1 L=2\n${M1}\n${TWO_L.split('\n').slice(1).join('\n')}`)] }, /open H or M/],
    ['an open H', {}, { reports: [rep(`FINDINGS H=1 M=0 L=0\n${H1}`)] }, /open H or M/],
    ['an open H already registered', { review_items: [{ key: 'reviewer#1:H9', severity: 'H', mark: 'fix-round', status: 'open', reviewer: 'reviewer', round: 1 }] }, {}, /open H or M/],
    ['a before-merge LOW', {}, { reports: [rep(`FINDINGS H=0 M=0 L=3\n${TWO_L.split('\n').slice(1).join('\n')}\n${BM}`)] }, /not marked defer.*before-merge/],
    ['a summary item without FINDING lines', {}, { reports: [rep('FINDINGS H=0 M=0 L=2')] }, /not parsed/],
    ['a FINDING line that does not parse', {}, { reports: [rep('FINDINGS H=0 M=0 L=1\nFINDING L1 L defer')] }, /not parse/],
    ['counts that differ from the lines', {}, { reports: [rep(`FINDINGS H=0 M=0 L=5\n${TWO_L.split('\n').slice(1).join('\n')}`)] }, /does not parse cleanly/],
    ['a reviewer not answered', { review_reviewers: ['reviewer', 'reviewer-security'] }, {}, /from reviewer-security/],
    ['reviewer-light not answered', { review_reviewers: ['reviewer', 'reviewer-light'] }, {}, /from reviewer-light/],
    ['a report before the receive', {}, { reports: [rep(TWO_L, { time: '2026-12-15T09:00:00.000Z' })] }, /no FINDINGS report/],
    ['a report of another commit', {}, { reports: [rep(TWO_L, { bound: { sha: 'b'.repeat(40), round: 1 } })] }, /no FINDINGS report/],
    ['a report of another round', {}, { reports: [rep(TWO_L, { bound: { sha: TIP, round: 2 } })] }, /no FINDINGS report/],
    ['a PARTIAL delivery', { delivered_partial: true }, {}, /PARTIAL/],
    ['a recorded PARTIAL result', { result: { status: 'PARTIAL' } }, {}, /PARTIAL, not DONE/],
    ['no recorded result', { result: undefined }, {}, /not read, not DONE/],
    ['a branch that moved after the review', {}, { tip: 'c'.repeat(40) }, /moved after the review/],
    ['an unread tip', {}, { tip: null }, /tip could not be read/],
    ['no review time', { review_at: undefined }, {}, /no readable review time/],
    ['no reviewed commit', { review_sha: undefined }, {}, /not recorded/],
    ['no chosen reviewer', { review_reviewers: [] }, {}, /chose no reviewer/],
    ['a task not in review', { status: 'running' }, {}, /is running/],
    ['nothing open', {}, { reports: [rep('FINDINGS H=0 M=0 L=0')] }, /no open review item/],
  ];
  for (const [what, t, rv, why] of skips) {
    it(`fails closed: ${what}`, () => {
      const [a] = AU.decideDefer({ tasks: [rtask(t)] }, dfacts({ reviews: [review(rv)] }));
      expect(a.kind).toBe('skip');
      expect(a.reason).toMatch(why);
    });
  }

  it('foldWire.restAllowed still holds: an open fix-round item with fold.auto on is never deferred', () => {
    // restAllowed stops on an open fix-round item; decideDefer stops on it earlier (not a defer LOW), and with fold.auto
    // on or off alike, while the clean case passes restAllowed with fold.auto on.
    const fix = { key: 'reviewer#1:X9', severity: 'L', mark: 'fix-round', status: 'open', reviewer: 'reviewer', round: 1 };
    for (const cfg of [{}, { fold: { auto: true } }]) expect(AU.deferDoubt(rtask({ review_items: [fix] }), review(), cfg)).toMatch(/not marked defer/);
    expect(AU.deferDoubt(rtask(), review(), { fold: { auto: true } })).toBeNull();
  });

  it('one attempt per (task, tip, defer): the same key is a NOOP before any check, a new tip is a new key', () => {
    const [first] = AU.decideDefer({ tasks: [rtask()] }, dfacts());
    const entry = { ...AU.entryFor(first, { now: Date.parse(LATER) }), status: 'done' };
    expect(entry).toMatchObject({ kind: 'auto-defer-l', idempotency_key: `defer:T-1:${TIP}`, task_id: 'T-1' });
    const memory = AU.withEntry([], entry);
    // After the defer the items are closed: still a NOOP, not a skip.
    expect(AU.decideDefer({ tasks: [rtask()] }, dfacts({ memory, reviews: [review({ reports: [] })] }))[0]).toMatchObject({ kind: 'noop', key: first.key });
    const moved = 'd'.repeat(40);
    expect(AU.decideDefer({ tasks: [rtask({ review_sha: moved })] }, dfacts({ memory, reviews: [review({ tip: moved, reports: [rep(TWO_L, { bound: { sha: moved, round: 1 } })] })] }))[0].kind).toBe('defer');
  });

  it('one defer per pulse: the second task waits for the next pulse', () => {
    const t2 = rtask({ id: 'T-2', branch: 'queue/T-2' });
    const out = AU.decideDefer({ tasks: [rtask(), t2] }, dfacts({ reviews: [review(), review({ id: 'T-2' })] }));
    expect(out.map((x: { kind: string }) => x.kind)).toEqual(['defer', 'skip']);
    expect(out[1].reason).toMatch(/one automatic defer per pulse/);
  });

  it('the receive entries keep their kind', () => {
    expect(AU.entryFor({ kind: 'receive', key: 'k', taskId: 'T-1', headSha: TIP }).kind).toBe('auto-receive');
  });
});

describe('the state file and its lock', () => {
  const dirs: string[] = [];
  const temp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('no file reads as no entries and writes nothing; a file that does not parse reads as null (stop)', () => {
    const d = temp();
    expect(AU.readState(d)).toEqual([]);
    expect(fs.existsSync(path.join(d, AU.STATE_FILE))).toBe(false);
    fs.writeFileSync(path.join(d, AU.STATE_FILE), '{broken');
    expect(AU.readState(d)).toBeNull();
    fs.writeFileSync(path.join(d, AU.STATE_FILE), JSON.stringify({ schema: 'other', entries: [] }));
    expect(AU.readState(d)).toBeNull();
  });

  it('writes and reads the entries back whole', () => {
    const d = temp();
    AU.writeState(d, [{ idempotency_key: 'receive:T-1:x', status: 'started' }]);
    expect(AU.readState(d)).toEqual([{ idempotency_key: 'receive:T-1:x', status: 'started' }]);
    expect(fs.readdirSync(d)).toEqual([AU.STATE_FILE]);
  });

  it('the lock is exclusive, given back, and taken over when stale', () => {
    const d = temp();
    const now = Date.now();
    expect(AU.takeLock(d, { now })).toBe(true);
    expect(AU.takeLock(d, { now })).toBe(false);
    expect(AU.takeLock(d, { now: now + 120_000 })).toBe(true);
    AU.releaseLock(d);
    expect(AU.takeLock(d, { now })).toBe(true);
    AU.releaseLock(d);
  });
});

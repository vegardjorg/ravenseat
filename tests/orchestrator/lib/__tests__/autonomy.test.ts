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

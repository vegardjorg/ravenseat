// =============================================================
// clientTask.test.ts: the task's `client` field (CX-0a, owner 06.12) and the rule that a task for another client is
// never started as one of the orchestrator's agents.
//
// Locks: (1) `client` and its alias `runner` are known task fields; clientOf reads either, trimmed and lowercase, and
// null when the task names none (the default client); (2) clientErrors refuses an unknown value with the registry's
// known list, a value that is not text, and client and runner that disagree; validate carries it, so add and edit
// refuse; (3) selectNext never selects a task for another client (or an unknown one), and the free slot goes to the
// next task; state() names it "waiting for <client>" with the pick command; (4) normalizeClient stores the alias as
// `client`; (5) the cloud never takes it (not suitable, and cloudStart refuses it even with force).
// Pure: no queue file, no git.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const F = require('../taskFields.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../clients/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../queueLogic');

type Task = Record<string, unknown> & { id: string };
const task = (id: string, extra: Record<string, unknown> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  ...extra,
});
const queueOf = (tasks: Task[], maxConcurrent = 4) => ({
  tasks,
  limits: { maxConcurrent, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
  resolved: [],
});
const DEFAULT = CL.clientIds()[0];
// A client id no adapter has: the filter treats it as another client (fail closed).
const OTHER = 'zz-other-client';

describe('the client task field (lib/taskFields.js)', () => {
  it('knows client and its alias runner, so add gives no unknown-field warning', () => {
    expect(F.KNOWN).toContain('client');
    expect(F.KNOWN).toContain('runner');
    expect(F.unknownFields({ id: 'A', client: DEFAULT })).toEqual([]);
    expect(F.unknownFields({ id: 'A', runner: DEFAULT })).toEqual([]);
  });

  it('clientOf reads client or runner, trimmed and lowercase; null when none is set', () => {
    expect(F.clientOf({ id: 'A' })).toBeNull();
    expect(F.clientOf({ id: 'A', client: '' })).toBeNull();
    expect(F.clientOf({ id: 'A', client: null })).toBeNull();
    expect(F.clientOf({ id: 'A', client: ` ${DEFAULT.toUpperCase()} ` })).toBe(DEFAULT);
    expect(F.clientOf({ id: 'A', runner: DEFAULT })).toBe(DEFAULT);
  });

  it('clientErrors refuses an unknown value with the known list from the registry', () => {
    expect(F.clientErrors({ id: 'A' })).toEqual([]);
    expect(F.clientErrors({ id: 'A', client: DEFAULT })).toEqual([]);
    const known = CL.clientIds().join(', ');
    expect(F.clientErrors({ id: 'A', client: 'nope' })).toEqual([`unknown client "nope" (known: ${known})`]);
    expect(F.clientErrors({ id: 'A', runner: 'nope' })).toEqual([`unknown client "nope" (known: ${known})`]);
    expect(F.clientErrors({ id: 'A', client: 7 })[0]).toMatch(/^client must be a text \(known: /);
    const second = CL.clientIds()[1];
    if (second) expect(F.clientErrors({ id: 'A', client: DEFAULT, runner: second })[0]).toMatch(/^client and runner disagree/);
    expect(F.clientErrors({ id: 'A', client: DEFAULT, runner: ` ${DEFAULT.toUpperCase()}` })).toEqual([]);
    // validate (add, edit, pick) carries the check.
    expect(L.validate(task('A', { client: 'nope' }))).toContain(`unknown client "nope" (known: ${known})`);
    expect(L.validate(task('A', { client: DEFAULT }))).toEqual([]);
  });

  it('normalizeClient stores the alias as client, and removes an empty one', () => {
    const a: Task = { id: 'A', runner: ` ${DEFAULT.toUpperCase()}` };
    F.normalizeClient(a);
    expect(a).toEqual({ id: 'A', client: DEFAULT });
    const b: Task = { id: 'B', client: null };
    F.normalizeClient(b);
    expect(b).toEqual({ id: 'B' });
    const c: Task = { id: 'C' };
    F.normalizeClient(c);
    expect(c).toEqual({ id: 'C' });
  });
});

describe('a task for another client is never started as an agent of the orchestrator', () => {
  it('selectNext skips it and gives its slot to the next task', () => {
    const q = queueOf([task('X1', { client: OTHER, value: 10 }), task('A'), task('B', { client: DEFAULT })], 2);
    expect(L.selectNext(q).map((v: { id: string }) => v.id)).toEqual(['A', 'B']);
  });

  it('the alias runner is filtered the same way', () => {
    const q = queueOf([task('X1', { runner: OTHER, value: 10 }), task('A')], 1);
    expect(L.selectNext(q).map((v: { id: string }) => v.id)).toEqual(['A']);
  });

  it('clientWait says why, with the pick command; null for the default client and a task without one', () => {
    expect(L.clientWait(task('A'))).toBeNull();
    expect(L.clientWait(task('A', { client: DEFAULT }))).toBeNull();
    expect(L.clientWait(task('X1', { client: OTHER }))).toMatch(/^unknown client "zz-other-client"/);
  });

  it('the cloud never takes it: not suitable, and cloudStart refuses it even with force', () => {
    const q = queueOf([task('X1', { client: OTHER }), task('A')]);
    const s = L.cloudSuitable(q, 'X1', { pushedHead: 'abc' });
    expect(s.suitable).toBe(false);
    expect(s.reasons.join(' ')).toMatch(/unknown client "zz-other-client"/);
    expect(L.cloudSuitable(q, 'A', { pushedHead: 'abc' }).suitable).toBe(true);
    expect(L.cloudStart(q, ['X1'], { force: true }).error).toMatch(/^X1 cannot go to the cloud: unknown client/);
  });

  it('state() lists it as blocked with that reason, and does not count it as startable', () => {
    const s = L.state(queueOf([task('X1', { client: OTHER }), task('A')]), 0);
    expect(s.canStart).toBe(1);
    const x = s.blocked.find((b: { id: string }) => b.id === 'X1');
    expect(x.blockers.join(' ')).toMatch(/unknown client "zz-other-client"/);
  });
});

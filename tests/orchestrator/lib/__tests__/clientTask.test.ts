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
const F = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic');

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

  it('the waiting reason says the owner picks and runs it (fix round 1, L3)', () => {
    const second = CL.clientIds()[1];
    expect(L.clientWait(task('X1', { client: second }))).toBe(
      `waiting for ${second}: not started as an agent here; the owner picks and runs it by hand (ravenseat pick X1 --by "<who>" prints the command)`,
    );
  });
});

// Fix round 1, H1: the batch queue never turns a task for another client into a default task.
describe('batch packing keeps the client (fix round 1, H1)', () => {
  const second = CL.clientIds()[1];
  const batched = (id: string, extra: Record<string, unknown> = {}) =>
    task(id, { batched: true, content_min: 50, domain: 'dom', ...extra });

  it('batchPack refuses tasks of different clients, also when only one names the default', () => {
    for (const mixed of [[batched('A'), batched('X', { client: second })], [batched('A', { client: DEFAULT }), batched('X', { client: second })]]) {
      const r = L.batchPack(queueOf(mixed), ['A', 'X'], { newId: 'P1', mission: 'm' });
      expect(r.error.join(' ')).toMatch(/different clients/);
    }
  });

  it('a pack of one other client carries that client, so fill never starts it as an agent', () => {
    const q = queueOf([batched('X', { client: second }), batched('Y', { runner: second })]);
    const r = L.batchPack(q, ['X', 'Y'], { newId: 'P1', mission: 'm' });
    expect(r.error).toEqual([]);
    expect(r.new.client).toBe(second);
    expect(r.new).not.toHaveProperty('runner');
    expect(L.selectNext(q).map((v: { id: string }) => v.id)).not.toContain('P1');
    // A pack of default tasks stays without the field, as before.
    const d = L.batchPack(queueOf([batched('A'), batched('B')]), ['A', 'B'], { newId: 'P2', mission: 'm' });
    expect(d.new).not.toHaveProperty('client');
  });

  it('batchGroups and the packing suggestion (pack --auto) never mix clients, and the group names its client', () => {
    const q = queueOf([batched('A'), batched('B'), batched('X', { client: second }), batched('Y', { client: second })]);
    const groups = L.batchGroups(q);
    expect(groups.map((g: { tasks: { id: string }[] }) => g.tasks.map((t) => t.id))).toEqual([['A', 'B'], ['X', 'Y']]);
    expect(groups[0]).not.toHaveProperty('client');
    expect(groups[1].client).toBe(second);
    for (const p of L.batchSuggestion(q)) {
      const clients = new Set(p.parts.map((id: string) => F.clientOf(q.tasks.find((t) => t.id === id))));
      expect(clients.size).toBe(1);
    }
    expect(L.batchSuggestion(q).length).toBe(2);
  });
});

// Fix round 1, L2: a fix round (resume) writes the common protocol in the task's client wording, as pick does.
describe('commonArgs and the resume wiring (fix round 1, L2)', () => {
  it('gives --client for another client, nothing for the default, a missing or an unknown one', () => {
    const second = CL.clientIds()[1];
    expect(CL.commonArgs(second)).toEqual(['--client', second]);
    expect(CL.commonArgs(DEFAULT)).toEqual([]);
    expect(CL.commonArgs(null)).toEqual([]);
    expect(CL.commonArgs(OTHER)).toEqual([]);
  });

  // The resume wiring itself runs for real in __tests__/queueClient.test.ts ("resume writes the common protocol per client").
  it('commonFileName names the protocol file per client; a missing or unknown id is the default client', () => {
    const second = CL.clientIds()[1];
    expect(CL.commonFileName(second)).toBe(`queue-common-${second}.md`);
    expect(CL.commonFileName(DEFAULT)).toBe(`queue-common-${DEFAULT}.md`);
    expect(CL.commonFileName(null)).toBe(`queue-common-${DEFAULT}.md`);
    expect(CL.commonFileName(OTHER)).toBe(`queue-common-${DEFAULT}.md`);
    expect(CL.commonFileName(second)).not.toBe(CL.commonFileName(DEFAULT));
  });
});

// Fix round 1, L4: a client that only runs read-only gets a warning for writing work. Since SELF-AGY-1 every client
// writes, so the warning itself is tested with the flag set on a real adapter (a spy would move this file to the E2E pool).
describe('clientWarning (fix round 1, L4)', () => {
  it('warns about no client: each of them takes writing work of any class and delivery', () => {
    for (const client of [DEFAULT, 'codex', 'antigravity']) {
      for (const cls of ['K', 'D', 'D+', 'U'])
        for (const delivery of [undefined, 'code', 'code-and-report', 'report'])
          expect(F.clientWarning({ id: 'A', class: cls, client, delivery }), `${client} ${cls} ${delivery}`).toBeNull();
      for (const delivery of ['code', 'report']) expect(CL.canDeliver(client, delivery), `${client} ${delivery}`).toBe(true);
    }
    expect(F.clientWarning({ id: 'A', class: 'K' })).toBeNull();
    expect(F.clientWarning({ id: 'A', class: 'K', client: 'nope' })).toBeNull();
  });

  it('is one line for writing work when the adapter says that the client only runs read-only', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const adapter = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/index.js'); // the registry's own is a read-only proxy of it
    const before = Object.getOwnPropertyDescriptor(adapter, 'readOnlyOnly');
    adapter.readOnlyOnly = true;
    try {
      const said = (extra: object) => F.clientWarning({ id: 'A', class: 'K', client: 'codex', ...extra });
      expect(said({})).toMatch(/^WARNING: A: client codex only runs read-only here, and class K is writing work; .+$/);
      expect(said({ delivery: 'code' })).toMatch(/^WARNING: A: .+ and its delivery is code, which is writing work; .+$/);
      expect(said({ delivery: 'report' })).toBeNull();
    } finally {
      if (before) Object.defineProperty(adapter, 'readOnlyOnly', before);
      else delete adapter.readOnlyOnly;
    }
    expect(F.clientWarning({ id: 'A', class: 'K', client: 'codex' })).toBeNull();
  });
});

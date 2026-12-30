// =============================================================
// clientLaunch.test.ts: per-client launch (CLIENT-LAUNCH-1). Unit only: an injected registry and adapter, no codex
// or agy run, no child process.
// =============================================================
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const CLN = require('../../../../plugin/scripts/orchestrator/lib/clientLaunch.js');
const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js');
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const BASE = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const CLOUD = require('../../../../plugin/scripts/orchestrator/lib/logic/cloud.js');
const MON = require('../../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Res = { ok: boolean; error?: string | null; pid?: number | null; externalId?: string | null };

/** A registry like lib/clients/index.js with injected adapters; launchThroughClient routes as index.js:280 does. */
function fakeRegistry(adapters: Array<Record<string, unknown>>) {
  const clientFor = (id: string | null | undefined) => {
    const want = id == null || id === '' ? 'claude' : String(id).toLowerCase();
    const a = adapters.find((x) => x.id === want);
    if (!a) throw new Error(`Unknown client "${id}"`);
    return a;
  };
  return {
    clientFor,
    runsAsAgent: (id: string) => id === 'claude',
    launchThroughClient: (payload: { client?: string }, cfg: object, opts: object) => {
      const a = clientFor(payload.client) as { launch?: (p: object, c: object, o: object) => Res };
      if (typeof a.launch === 'function') return a.launch(payload, cfg, opts);
      return { ok: false, error: 'tracks.launch is not configured' };
    },
  };
}

const claude = { id: 'claude' };
const codexAdapter = (launch: (p: object, c: object, o: object) => Res, extra: Record<string, unknown> = {}) => ({
  id: 'codex',
  readOnlyOnly: true,
  launch: vi.fn(launch),
  ...extra,
});

const descriptorOf = (task: { id: string; class: string; client?: string }, attemptId = 'a1') =>
  MD.missionDescriptor(task, { client: task.client ?? 'claude', promptFile: `/s/prompt-${task.id}.md`, baseSha: 'abc1234', attemptId });

const ON = { clients: { codex: { autoLaunch: true } } };

describe('lib/clientLaunch.js (CLIENT-LAUNCH-1)', () => {
  it('AC1: with clients.codex.autoLaunch on, a ready Codex U task launches through the adapter and the Claude task in the same fill keeps its Agent line', () => {
    const codex = codexAdapter(() => ({ ok: true, pid: 4242, externalId: 'cx-1' }));
    const reg = fakeRegistry([claude, codex]);
    const dCodex = descriptorOf({ id: 'CX-U', class: 'U', client: 'codex' });
    const dClaude = descriptorOf({ id: 'CL-K', class: 'K' });

    const p = CLN.plan([dClaude, dCodex], ON, { clients: reg });
    expect(p.launch.map((x: { d: { task_id: string } }) => x.d.task_id)).toEqual(['CX-U']);
    expect(p.agent.map((x: { task_id: string }) => x.task_id)).toEqual(['CL-K']);

    // The same descriptor as tracks.launch (trackLauncher.buildLaunchPayload), through the registry's launch route.
    const entry = p.launch[0];
    const payload = TL.buildLaunchPayload(entry.d, { root: '/r', scratchpad: '/s', worktree: '/r/wt', reason: 'fill' });
    const res = reg.launchThroughClient(payload, entry.cfg, { root: '/r', launchDir: '/s' });
    expect(res.ok).toBe(true);
    expect(codex.launch).toHaveBeenCalledTimes(1);
    expect(codex.launch.mock.calls[0][0]).toMatchObject({ schema: 'ravenseat.launch.v1', task_id: 'CX-U', client: 'codex', class: 'U', attempt_id: 'a1' });

    // The rest get the built-in same-turn Agent lines (the real registry): the Claude task only.
    const lines = CL.sameTurnLines(p.agent, []).join('\n');
    expect(lines).toContain('Start these in the SAME turn:');
    expect(lines).toContain('CL-K');
    expect(lines).not.toContain('CX-U');
  });

  it('AC2: a failed adapter launch puts the task back to waiting with the attempt closed as launch-failed', () => {
    const codex = codexAdapter(() => ({ ok: false, error: 'codex exited 1' }));
    const reg = fakeRegistry([claude, codex]);
    const task = {
      id: 'CX-U',
      class: 'U',
      client: 'codex',
      status: 'running',
      started: '2026-12-18T10:00:00.000Z',
      attempts: [{ id: 'a1', state: 'reserved', round: 0, reserved: '2026-12-18T10:00:00.000Z' }],
    };
    const p = CLN.plan([descriptorOf(task)], ON, { clients: reg });
    const entry = p.launch[0];
    const res = reg.launchThroughClient(TL.buildLaunchPayload(entry.d, { root: '/r', scratchpad: '/s' }), entry.cfg, {});
    expect(res.ok).toBe(false);

    CLN.applyLaunchFailed(task, { attemptId: entry.d.attempt_id, now: '2026-12-18T10:01:00.000Z', rollback: entry.d.new !== false });
    expect(task.status).toBe('waiting');
    expect('started' in task).toBe(false);
    expect(task.attempts[0]).toMatchObject({ id: 'a1', state: 'ended', outcome: 'launch-failed', ended: '2026-12-18T10:01:00.000Z' });
  });

  it('a failed fix-round launch (rollback off) closes the attempt but keeps the task running', () => {
    const task = { id: 'T', status: 'running', started: 'x', attempts: [{ id: 'a2', state: 'reserved' }] };
    CLN.applyLaunchFailed(task, { attemptId: 'a2', now: 'n', rollback: false });
    expect(task.status).toBe('running');
    expect(task.started).toBe('x');
    expect(task.attempts[0]).toMatchObject({ state: 'ended', outcome: 'launch-failed' });
  });

  describe('AC3: never launched', () => {
    const launch = () => ({ ok: true });
    const cases: Array<[string, { class: string; client: string }, object, Record<string, unknown>]> = [
      ['autoLaunch off (default)', { class: 'U', client: 'codex' }, {}, {}],
      ['autoLaunch not exactly true', { class: 'U', client: 'codex' }, { clients: { codex: { autoLaunch: 'true' } } }, {}],
      ['a write class (K) on read-only Codex', { class: 'K', client: 'codex' }, ON, {}],
      ['a write class (D) on read-only Codex', { class: 'D', client: 'codex' }, ON, {}],
      ['a write class (D+) on read-only Codex', { class: 'D+', client: 'codex' }, ON, {}],
      ['no class at all', { class: undefined as unknown as string, client: 'codex' }, ON, {}],
      ['readiness unknown (adapter does not say readOnlyOnly)', { class: 'U', client: 'codex' }, ON, { readOnlyOnly: undefined }],
      ['autoLaunch on for another client only', { class: 'U', client: 'codex' }, { clients: { antigravity: { autoLaunch: true } } }, {}],
    ];
    for (const [name, task, cfg, extra] of cases) {
      it(name, () => {
        const codex = codexAdapter(launch, extra);
        const reg = fakeRegistry([claude, codex]);
        const d = descriptorOf({ id: 'CX', ...task });
        expect(CLN.launchable(d, cfg, { clients: reg }).ok).toBe(false);
        const p = CLN.plan([d], cfg, { clients: reg });
        expect(p.launch).toEqual([]);
        expect(p.agent).toEqual([d]);
        expect(codex.launch).not.toHaveBeenCalled();
      });
    }

    // DELIVERY-KIND-1: launchable hands the task's delivery on to readyFor, for a queue task and for its descriptor.
    it.each([
      ['U', 'code', false],
      ['U', 'code-and-report', false],
      ['K', 'report', true],
    ])('read-only Codex, class %s with delivery %s: launchable %s', (cls, delivery, ok) => {
      const reg = fakeRegistry([claude, codexAdapter(launch)]);
      const t = { id: 'CX', class: cls, client: 'codex', delivery };
      for (const o of [t, descriptorOf(t)]) {
        const r = CLN.launchable(o, ON, { clients: reg });
        expect(r.ok, r.why).toBe(ok);
        if (!ok) expect(r.why).toContain(`class ${cls} with delivery ${delivery} writes`);
      }
      expect(CLN.plan([descriptorOf(t)], ON, { clients: reg }).launch).toHaveLength(ok ? 1 : 0);
    });

    it('ROUTE-BUILD-CLIENT-1: a client chosen for the kind of work needs no autoLaunch; a task cannot say so itself', () => {
      const reg = { ...fakeRegistry([claude, codexAdapter(launch)]), clientIds: () => ['claude', 'codex'], currentHost: () => 'claude', canDeliver: () => true };
      const chosen = { clientRoutes: { investigate: 'codex' } };
      expect(CLN.launchable({ id: 'CX', class: 'U' }, chosen, { clients: reg })).toMatchObject({ ok: true, client: 'codex' });
      // The task names Codex itself, so the choice says nothing about it: autoLaunch decides, whatever field it carries.
      expect(CLN.launchable({ id: 'CX', class: 'U', client: 'codex', routed: true }, chosen, { clients: reg })).toMatchObject({ ok: false, why: 'clients.codex.autoLaunch is off' });
      const d = descriptorOf({ id: 'CX', class: 'U', client: 'codex' });
      expect(CLN.plan([{ ...d, routed: true }], chosen, { clients: reg }).launch).toHaveLength(1);
      expect(CLN.plan([d], chosen, { clients: reg }).launch).toEqual([]);
      expect(descriptorOf({ id: 'CX', class: 'U', client: 'codex', routed: true } as { id: string; class: string }).routed).toBeUndefined();
    });

    it('an unknown client, and --no-launch', () => {
      const reg = fakeRegistry([claude, codexAdapter(launch)]);
      expect(CLN.launchable({ client: 'nope', class: 'U' }, ON, { clients: reg })).toMatchObject({ ok: false, why: 'unknown client' });
      const d = descriptorOf({ id: 'CX', class: 'U', client: 'codex' });
      // CLIENT-LAUNCH-FIX-2: the launchable Codex task is held (never an Agent line); a Claude task stays an agent.
      const dClaude = descriptorOf({ id: 'CL', class: 'K' });
      expect(CLN.plan([dClaude, d], ON, { clients: reg, noLaunch: true })).toEqual({ launch: [], agent: [dClaude], held: [d] });
    });

    it('CLIENT-LAUNCH-FIX-2: releaseHeld puts a held task this fill started back to waiting, attempt closed', () => {
      const d = descriptorOf({ id: 'CX', class: 'U', client: 'codex' }, 'a7');
      const queue = { tasks: [{ id: 'CX', status: 'running', started: 's', attempts: [{ id: 'a7', state: 'reserved' }] }] };
      const lines: string[] = [];
      const n = CLN.releaseHeld([d], (fn: (q: typeof queue) => unknown) => fn(queue), { now: 'n', log: (l: string) => lines.push(l) });
      expect(n).toBe(1);
      expect(queue.tasks[0]).toMatchObject({ status: 'waiting', attempts: [{ id: 'a7', state: 'ended', outcome: 'launch-failed' }] });
      expect('started' in queue.tasks[0]).toBe(false);
      expect(lines).toEqual([expect.stringContaining('NOT LAUNCHED CX')]);
      expect(CLN.releaseHeld(undefined, () => {
        throw new Error('not called');
      })).toBe(0);
    });

    it('CLIENT-LAUNCH-FIX-2: releaseHeld edges: a task this fill did not start stays running; a missing task changes nothing', () => {
      const d = { ...descriptorOf({ id: 'CX', class: 'U', client: 'codex' }, 'a8'), new: false };
      const queue = { tasks: [{ id: 'CX', status: 'running', started: 's', attempts: [{ id: 'a8', state: 'reserved' }] }] };
      const edit = (fn: (q: typeof queue) => unknown) => fn(queue);
      expect(CLN.releaseHeld([d], edit, { now: 'n', log: () => {} })).toBe(1);
      expect(queue.tasks[0]).toMatchObject({ status: 'running', started: 's', attempts: [{ state: 'ended', outcome: 'launch-failed' }] });
      const gone = descriptorOf({ id: 'GONE', class: 'U', client: 'codex' });
      const before = JSON.stringify(queue);
      const results: unknown[] = [];
      CLN.releaseHeld([gone], (fn: (q: typeof queue) => unknown) => results.push(fn(queue)), { now: 'n', log: () => {} });
      expect(results).toEqual([null]);
      expect(JSON.stringify(queue)).toBe(before);
    });

    it('CLIENT-LAUNCH-FIX-2: with --no-launch a client task with no launcher stays in agent, not held', () => {
      const reg = fakeRegistry([claude, { id: 'codex', readOnlyOnly: true }]);
      const d = descriptorOf({ id: 'CX', class: 'U', client: 'codex' });
      expect(CLN.plan([d], ON, { clients: reg, noLaunch: true })).toEqual({ launch: [], agent: [d], held: [] });
    });

    it('CLIENT-LAUNCH-FIX-2: tracks.launch for reviewers only launches no client task; the client\'s own launch is for tracks', () => {
      const codex = { id: 'codex', readOnlyOnly: true };
      const reg = fakeRegistry([claude, codex]);
      const reviewOnly = { ...ON, tracks: { launch: ['node', 'l.mjs'], launchRoles: ['reviewer'] } };
      expect(CLN.launchable({ client: 'codex', class: 'U' }, reviewOnly, { clients: reg })).toMatchObject({ ok: false, why: expect.stringContaining('no launcher') });
      const withTrack = { ...ON, tracks: { launch: ['node', 'l.mjs'], launchRoles: ['reviewer', 'track'] } };
      expect(CLN.launchable({ client: 'codex', class: 'U' }, withTrack, { clients: reg }).ok).toBe(true);
      const own = { clients: { codex: { autoLaunch: true, launch: ['node', 'c.mjs'] } }, tracks: { launchRoles: ['reviewer'] } };
      const r = CLN.launchable({ client: 'codex', class: 'U' }, own, { clients: reg });
      expect(r.ok).toBe(true);
      expect(TL.isEnabled(r.cfg, 'track')).toBe(true);
    });

    it('no launcher: the adapter has no launch() and neither clients.<id>.launch nor tracks.launch is set', () => {
      const codex = { id: 'codex', readOnlyOnly: true };
      const reg = fakeRegistry([claude, codex]);
      const r = CLN.launchable({ client: 'codex', class: 'U' }, ON, { clients: reg });
      expect(r).toMatchObject({ ok: false });
      expect(r.why).toContain('no launcher');
    });

    it('the real registry: Codex and Antigravity U tasks wait with autoLaunch off; Claude is never a client launch', () => {
      expect(CLN.launchable({ client: 'codex', class: 'U' }, {}, { hostId: 'claude' }).ok).toBe(false);
      expect(CLN.launchable({ client: 'antigravity', class: 'U' }, {}, { hostId: 'claude' }).ok).toBe(false);
      expect(CLN.launchable({ class: 'U' }, ON, { hostId: 'claude' })).toMatchObject({ ok: false, agent: true });
    });
  });

  it('the real registry: a Codex U task with its own clients.codex.launch argv launches with that argv as tracks.launch; Claude keeps the Agent path', () => {
    const cfg = { clients: { codex: { autoLaunch: true, launch: ['node', 'codex-launch.mjs'] } } };
    const r = CLN.launchable({ client: 'codex', class: 'U' }, cfg, { hostId: 'claude' });
    expect(r).toMatchObject({ ok: true, client: 'codex' });
    expect(r.cfg.tracks.launch).toEqual(['node', 'codex-launch.mjs']);
    expect(cfg).not.toHaveProperty('tracks'); // the queue config is not changed
    const p = CLN.plan([descriptorOf({ id: 'CL', class: 'K' }), descriptorOf({ id: 'CX', class: 'U', client: 'codex' })], cfg, { hostId: 'claude' });
    expect(p.launch.map((x: { d: { task_id: string } }) => x.d.task_id)).toEqual(['CX']);
    expect(p.agent.map((x: { task_id: string }) => x.task_id)).toEqual(['CL']);
  });

  it('tracks.launch on keeps launching every descriptor (the whole-queue launcher, as before)', () => {
    const reg = fakeRegistry([claude, codexAdapter(() => ({ ok: true }))]);
    const cfg = { tracks: { launch: ['node', 'all.mjs'] } };
    const d = descriptorOf({ id: 'CL', class: 'K' });
    const p = CLN.plan([d], cfg, { clients: reg });
    expect(p.launch).toEqual([{ d, cfg, client: 'claude' }]);
    expect(p.agent).toEqual([]);
  });

  describe('CLIENT-AUDIT-FIX-1: tracks.launch on never launches a task launchable() refused (resume, fill --only-rounds)', () => {
    const all = { launch: ['node', 'all.mjs'] };
    const cases: Array<[string, string, object]> = [
      ['autoLaunch off', 'U', { tracks: all }],
      ['autoLaunch false', 'U', { tracks: all, clients: { codex: { autoLaunch: false } } }],
      ['a writing class K', 'K', { tracks: all, ...ON }],
      ['a writing class D', 'D', { tracks: all, ...ON }],
      ['a writing class D+', 'D+', { tracks: all, ...ON }],
      ['a shell-string clients.codex.launch', 'U', { tracks: all, clients: { codex: { autoLaunch: true, launch: 'codex exec' } } }],
    ];
    for (const [name, cls, cfg] of cases) {
      it(name, () => {
        const reg = fakeRegistry([claude, codexAdapter(() => ({ ok: true }))]);
        const d = descriptorOf({ id: 'CX', class: cls, client: 'codex' });
        const dClaude = descriptorOf({ id: 'CL', class: 'K' });
        const p = CLN.plan([d, dClaude], cfg, { clients: reg });
        expect(p.launch.map((x: { d: { task_id: string } }) => x.d.task_id)).toEqual(['CL']);
        expect(p.agent).toEqual([d]);
      });
    }

    it('an unknown client is not launched either', () => {
      const d = descriptorOf({ id: 'X', class: 'U', client: 'nope' });
      expect(CLN.plan([d], { tracks: all }, { clients: fakeRegistry([claude]) })).toEqual({ launch: [], agent: [d], held: [] });
    });
  });

  describe('CLIENT-AUDIT-FIX-1: roundDescriptor (cli/run.mjs), the descriptor of resume and fill --only-rounds', () => {
    const report = '/s/CX/a2/track-result.md';
    const round = async (artifacts: object | null) => {
      const { roundDescriptor } = await import('../../../../plugin/scripts/orchestrator/cli/run.mjs');
      return roundDescriptor({ id: 'CX', class: 'U', client: 'codex' }, {
        client: 'codex', trackId: 'CX-r1', branch: 'queue/CX', promptFile: '/s/prompt-CX-r1.md', baseSha: 'abc', attempt: { id: 'a2', artifacts }, route: { model: 'm', effort: 'high' },
      });
    };

    it('the launch payload names the attempt\'s own report', async () => {
      const d = await round({ report });
      expect(d).toMatchObject({ attempt_id: 'a2', track_id: 'CX-r1', model: 'm', effort: 'high' });
      expect(TL.buildLaunchPayload(d, { scratchpad: '/s' }).report_file).toBe(report);
      expect(await round(null)).not.toHaveProperty('report_file');
    });

    // Review round 1, M2: the descriptors fill --only-rounds launches, from the queue task and its prepared attempt.
    it('fill --only-rounds: a prepared round is launched with its own attempt\'s report path; one without a prompt file is not', async () => {
      const { preparedRoundDescriptors } = await import('../../../../plugin/scripts/orchestrator/cli/run.mjs');
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'only-rounds-'));
      const lines: string[] = [];
      try {
        const prompt = path.join(scratch, 'prompt-CX-r1.md');
        fs.writeFileSync(prompt, 'round 1\n');
        const own = path.join(scratch, 'CX', 'a2', 'track-result.md');
        const attempts = [{ id: 'a1', state: 'ended' }, { id: 'a2', state: 'reserved', base_sha: 'abc1234', artifacts: { report: own } }];
        const queue = { tasks: [{ id: 'CX', class: 'U', client: 'codex', status: 'running', attempts }, { id: 'NO', class: 'U', client: 'codex', status: 'running', attempts }] };
        const round = { prepared: true, round: 1, reason: 'context', age_ms: 60_000 };
        const list = preparedRoundDescriptors(queue, [{ ...round, id: 'CX', branch: 'queue/CX' }, { ...round, id: 'NO', branch: 'queue/NO' }], scratch, (l: string) => lines.push(l));
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ task_id: 'CX', track_id: 'CX-r1', attempt_id: 'a2', base_sha: 'abc1234', prompt_file: prompt, new: false });
        const { launch } = CLN.plan(list, ON, { clients: fakeRegistry([claude, codexAdapter(() => ({ ok: true }))]) });
        expect(launch).toHaveLength(1);
        expect(TL.buildLaunchPayload(launch[0].d, { scratchpad: scratch, reason: 'fill:rounds' }).report_file).toBe(own);
        expect(lines.join('\n')).toContain('NO-r1: no prompt file');
        // AGY-FOREGROUND-1: its command was run and nothing came of it; that attempt is never handed out again, so no command.
        const taken = { tasks: [{ ...queue.tasks[0], attempts: [{ ...attempts[1], prepared: { at: 'x', taken: 'y' } }] }] };
        lines.length = 0;
        expect(preparedRoundDescriptors(taken, [{ ...round, id: 'CX', branch: 'queue/CX' }], scratch, (l: string) => lines.push(l))).toEqual([]);
        expect(lines).toEqual([expect.stringMatching(/^CX-r1: its command was run .* make the round again: \S.* resume CX --reason context --scratchpad /)]);
      } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    });

    it('a held round (--no-launch) stays running: only its attempt is closed, and the line says how to start it', async () => {
      const queue = { tasks: [{ id: 'CX', status: 'running', started: 's', attempts: [{ id: 'a2', state: 'reserved' }] }] };
      const lines: string[] = [];
      CLN.releaseHeld([await round({ report })], (fn: (q: typeof queue) => unknown) => fn(queue), { now: 'n', log: (l: string) => lines.push(l) });
      expect(queue.tasks[0]).toMatchObject({ status: 'running', started: 's', attempts: [{ state: 'ended', outcome: 'launch-failed' }] });
      expect(lines[0]).toContain('resume CX');
      expect(lines[0]).not.toContain('next fill');
    });
  });

  it('a shell-string clients.<id>.launch is refused, never launched, and setupProblems names it', () => {
    const cfg = { clients: { codex: { autoLaunch: true, launch: 'codex exec' } } };
    const r = CLN.launchable({ client: 'codex', class: 'U' }, cfg, { hostId: 'claude' });
    expect(r.ok).toBe(false);
    expect(r.why).toContain('argv list');
    expect(CLN.setupProblems(cfg.clients)).toEqual([expect.stringContaining('clients.codex.launch')]);
    expect(CLN.setupProblems({ codex: { autoLaunch: 'yes' } })).toEqual(['clients.codex.autoLaunch must be true or false']);
    expect(CLN.setupProblems({ codex: { autoLaunch: false, launch: null } })).toEqual([]);
    expect(CLN.setupProblems({ hostSetup: true, codex: { autoLaunch: false } })).toEqual([]);
    for (const old of [false, 'true', 1]) expect(CLN.setupProblems({ hostSetup: old })).toEqual([]); // no longer used: ignored
    expect(CLN.setupProblems(null)).toEqual([]);
    expect(CLN.setupProblems([])).toEqual(['clients must be an object']);
  });

  it('fillWait (fix round 1, M1): only the fill sites skip the wait for a launchable task; clientWait itself is unchanged', () => {
    const reg = fakeRegistry([claude, codexAdapter(() => ({ ok: true }))]);
    const wait = (o: { client?: string }) => (o.client === 'codex' ? 'waiting for codex' : null);
    const u = { id: 'CX', class: 'U', client: 'codex' };
    const k = { id: 'CK', class: 'K', client: 'codex' };
    expect(CLN.fillWait(u, ON, wait, { clients: reg })).toBeNull();
    expect(CLN.fillWait(k, ON, wait, { clients: reg })).toBe('waiting for codex');
    expect(CLN.fillWait(u, {}, wait, { clients: reg })).toBe('waiting for codex');
    expect(CLN.fillWait({ id: 'CL', class: 'K' }, ON, wait, { clients: reg })).toBeNull();
    // The real select.js clientWait (cloud routing, pick, resume) still says the task waits for its client.
    const cfg = { clients: { codex: { autoLaunch: true, launch: ['node', 'x.mjs'] } } };
    expect(CLN.launchable(u, cfg, { hostId: 'claude' }).ok).toBe(true);
    const prev = process.env.RAVENSEAT_HOST;
    process.env.RAVENSEAT_HOST = 'claude';
    try {
      expect(SEL.clientWait(u)).toContain('waiting for codex');
    } finally {
      if (prev === undefined) delete process.env.RAVENSEAT_HOST;
      else process.env.RAVENSEAT_HOST = prev;
    }
  });

  // CLIENT-LAUNCH-WIRE-TEST-1: the real select.js and cloud.js with autoLaunch on. The run.mjs sites (clientWaitLines,
  // refuseOtherClient, pick, resume) go through the CLI in __tests__/clientLaunchFlow.test.ts.
  describe('CLIENT-LAUNCH-WIRE-TEST-1: the fill sites of select.js with clients.codex.autoLaunch on', () => {
    const cfgOn = { clients: { codex: { autoLaunch: true, launch: ['node', 'x.mjs'] } } };
    const task = (id: string, cls: string, client?: string) => ({
      id, title: id, class: cls, status: 'waiting', domain: `dom-${id}`, value: 6, content_min: 30, mission: 'm', ...(client ? { client } : {}),
    });
    const queue = { projects: {}, tasks: [task('CX-U', 'U', 'codex'), task('CX-K', 'K', 'codex'), task('CL-K', 'K')] };
    const ids = (list: Array<{ id: string }>) => list.map((x) => x.id).sort();

    /** Runs fn on a Claude host with `cfg` as the config file queueConfig reads (state and cloud take no config). */
    const withConfig = (cfg: object, fn: () => void) => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'client-launch-'));
      const file = path.join(folder, 'queue.config.json');
      fs.writeFileSync(file, JSON.stringify(cfg));
      const prev = { RAVENSEAT_HOST: process.env.RAVENSEAT_HOST, QUEUE_CONFIG: process.env.QUEUE_CONFIG };
      process.env.RAVENSEAT_HOST = 'claude';
      process.env.QUEUE_CONFIG = file;
      BASE.resetConfig();
      try {
        fn();
      } finally {
        for (const [k, v] of Object.entries(prev)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        BASE.resetConfig();
        fs.rmSync(folder, { recursive: true, force: true });
      }
    };

    it('selectNext picks both Codex tasks, the writing one too; with autoLaunch off both are left out', () => {
      withConfig({}, () => {
        const pick = (config: object) => ids(SEL.selectNext(queue, Date.now(), { host: 'claude', config }));
        expect(pick(cfgOn)).toEqual(['CL-K', 'CX-K', 'CX-U']);
        expect(pick({})).toEqual(['CL-K']);
      });
    });

    it('state: the blocked list is empty when fill launches both Codex tasks, and names both with autoLaunch off', () => {
      withConfig(cfgOn, () => {
        const s = SEL.state(queue, null);
        expect(s.canStart).toBe(3);
        expect(s.blocked).toEqual([]);
      });
      withConfig({}, () => expect(ids(SEL.state(queue, null).blocked)).toEqual(['CX-K', 'CX-U']));
    });

    it('state: a launchable task held back by a full limit gets no client reason', () => {
      withConfig(cfgOn, () => {
        const full = { ...queue, tasks: [{ ...task('RUN', 'K'), status: 'running', domain: 'dom-CX-U' }, ...queue.tasks], limits: { maxPerDomain: 1 } };
        const row = SEL.state(full, null).blocked.find((x: { id: string }) => x.id === 'CX-U');
        expect(row).toEqual({ id: 'CX-U', blockers: [] });
      });
    });

    it('cloud routing still keeps a launchable Codex task out (the plain clientWait)', () => {
      withConfig(cfgOn, () => {
        expect(CLOUD.cloudSuitable(queue, 'CX-U', {}).reasons).toContainEqual(expect.stringContaining('waiting for codex'));
        expect(CLOUD.cloudSuitable(queue, 'CL-K', {}).reasons.join('\n')).not.toContain('waiting for');
      });
    });
  });

  describe('HOST-WORK-1: Claude Code as a builder for an orchestrator that is not Claude Code', () => {
    /** A registry where codex can host too (as HN-9 will make it) and claude is an agent on a claude host only. */
    const hosts = (ids: string[], current = 'codex') => {
      const reg = fakeRegistry([{ id: 'claude', builder: { envPass: ['CLAUDE_CONFIG_DIR'] } }, { id: 'codex' }]);
      return {
        ...reg,
        currentHost: () => current,
        host: (id: string) => {
          if (!ids.includes(id)) throw new Error('cannot host');
          return reg.clientFor(id);
        },
        runsAsAgent: (id: string, h: string | null) => id === 'claude' && (h ?? current) === 'claude',
      };
    };
    const d = descriptorOf({ id: 'CL', class: 'D+' });

    it('a task for it is launched through the built-in runner, with no setting', () => {
      const cfg = { tracks: { launchTimeoutSec: 1, launchRoles: ['reviewer'], launchEnvPass: ['MINE'] } };
      const p = CLN.plan([d], cfg, { clients: hosts(['claude', 'codex']) });
      expect(p.agent).toEqual([]);
      expect(p.launch).toHaveLength(1);
      const t = p.launch[0].cfg.tracks;
      expect(t.launch).toEqual([process.execPath, expect.stringMatching(/client-runner\.mjs$/)]);
      expect(fs.existsSync(t.launch[1])).toBe(true);
      expect(t).toMatchObject({ launchRoles: ['track'], launchTimeoutSec: 60, launchEnvPass: ['MINE', 'CLAUDE_CONFIG_DIR'] });
      expect(cfg.tracks).not.toHaveProperty('launch');
    });

    it('a Claude Code orchestrator keeps its start path: agent lines, no launch', () => {
      const p = CLN.plan([d], {}, { clients: hosts(['claude', 'codex'], 'claude') });
      expect(p).toEqual({ launch: [], agent: [d], held: [] });
      expect(CLN.plan([d], {}, { hostId: 'claude' })).toEqual({ launch: [], agent: [d], held: [] });
    });

    it('the user\'s own launcher comes first', () => {
      const reg = hosts(['claude', 'codex']);
      const argvOf = (cfg: object) => CLN.plan([d], cfg, { clients: reg }).launch[0].cfg.tracks.launch;
      expect(argvOf({ tracks: { launch: ['node', 'all.mjs'] } })).toEqual(['node', 'all.mjs']);
      expect(argvOf({ clients: { claude: { launch: ['node', 'mine.mjs'] } } })).toEqual(['node', 'mine.mjs']);
    });

    it.each<[string, object, object, string[]]>([
      ['a host that cannot host', {}, {}, ['claude']],
      ['clients.claude.autoLaunch false', {}, { clients: { claude: { autoLaunch: false } } }, ['claude', 'codex']],
      ['a reviewer (builders only)', { role: 'reviewer' }, {}, ['claude', 'codex']],
      ['a tracks.launch that is a shell string', {}, { tracks: { launch: 'node all.mjs' } }, ['claude', 'codex']],
    ])('not launched: %s', (_name, extra, cfg, can) => {
      expect(CLN.launchable({ ...d, ...extra }, cfg, { clients: hosts(can) }).ok).toBe(false);
    });
  });

  describe.each(['codex', 'antigravity'])('SELF-CORE-1: %s starts its own client as the builder', (id) => {
    const both = [{ id: 'claude', builder: { envPass: [] } }, { id: 'codex', builder: { envPass: ['CODEX_HOME'] } }, { id: 'antigravity', builder: {} }];
    /** The three clients, all able to build and to host; only Claude Code has agents of its own. */
    const on = (host: string) => {
      const reg = fakeRegistry(both);
      return { ...reg, currentHost: () => host, host: (x: string) => reg.clientFor(x), runsAsAgent: (x: string, h: string | null) => x === 'claude' && (h || host) === 'claude' };
    };
    /** The config as it is read: the defaults say autoLaunch false for both, which is no choice of the user. */
    const cfg = { clients: { codex: { autoLaunch: false, launch: null }, antigravity: { autoLaunch: false, launch: null } } };

    it.each(['K', 'D', 'D+', 'U'])('a class %s task without a client, and one that names it', (cls) => {
      for (const client of [undefined, id]) {
        const r = CLN.launchable({ id: 'T', class: cls, client }, cfg, { clients: on(id) });
        expect(r, r.why).toMatchObject({ ok: true, client: id });
        expect(r.cfg.tracks.launch).toEqual([process.execPath, expect.stringMatching(/client-runner\.mjs$/)]);
      }
      expect(CLN.fillWait({ id: 'T', class: cls }, cfg, () => 'waits', { clients: on(id) })).toBeNull();
    });

    it('a task that names Claude Code keeps it', () => {
      expect(CLN.launchable({ id: 'T', class: 'D', client: 'claude' }, cfg, { clients: on(id) })).toMatchObject({ ok: true, client: 'claude' });
    });

    it('with a Claude Code host its tasks still wait for autoLaunch, and a task without a client is Claude Code\'s own agent', () => {
      const clients = on('claude');
      expect(CLN.launchable({ id: 'T', class: 'K', client: id }, cfg, { clients })).toMatchObject({ ok: false, why: `clients.${id}.autoLaunch is off` });
      expect(CLN.launchable({ id: 'T', class: 'K', client: id }, {}, { clients }).ok).toBe(false);
      expect(CLN.launchable({ id: 'T', class: 'K', client: id }, { clients: { [id]: { autoLaunch: true } } }, { clients }).ok).toBe(true);
      expect(CLN.launchable({ id: 'T', class: 'K' }, cfg, { clients })).toMatchObject({ ok: false, agent: true });
    });
  });

  describe('AGY-FOREGROUND-1: a host that ends all a command started when the command ends', () => {
    const RUNNER = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/client-runner.mjs');
    const lead = (id: string, fact?: boolean) => {
      const adapters = ['claude', 'codex', 'antigravity'].map((x) => ({ id: x, builder: { envPass: [] }, ...(x === id && fact !== undefined ? { runsEndWithCommand: fact } : {}) }));
      const reg = fakeRegistry(adapters);
      return { ...reg, currentHost: () => id, host: () => reg.clientFor(id), runsAsAgent: (x: string) => id === 'claude' && x === 'claude' };
    };
    const inCommand = (clients: object, task: { id: string; class: string; client?: string }, cfg: object = {}) =>
      CLN.plan([descriptorOf(task)], cfg, { clients }).launch.map((x: { inCommand?: true }) => x.inCommand === true);

    it('every builder of such a host runs in its own command; without the fact each is started as before', () => {
      for (const client of ['antigravity', 'codex', 'claude']) expect(inCommand(lead('antigravity', true), { id: 'T1', class: 'K', client })).toEqual([true]);
      expect(inCommand(lead('codex'), { id: 'T1', class: 'K', client: 'codex' })).toEqual([false]);
      expect(inCommand(lead('antigravity', false), { id: 'T1', class: 'K', client: 'antigravity' })).toEqual([false]);
      const claudeLeads = lead('claude');
      expect(CLN.plan([descriptorOf({ id: 'T1', class: 'K', client: 'claude' })], {}, { clients: claudeLeads })).toMatchObject({ launch: [], agent: [{ task_id: 'T1' }] });
      expect(inCommand(claudeLeads, { id: 'T1', class: 'K', client: 'codex' }, ON)).toEqual([false]);
    });

    it('a launcher of the user\'s own is started as before, and Ravenseat\'s own named by the user is not', () => {
      const run = (launch: string[]) => inCommand(lead('antigravity', true), { id: 'T1', class: 'K', client: 'antigravity' }, { tracks: { launch } });
      expect(run(['node', 'tools/mine.mjs'])).toEqual([false]);
      expect(run(['node', RUNNER])).toEqual([true]);
    });

    it('the shipped Antigravity adapter says it, and the other two do not', () => {
      expect(['claude', 'codex', 'antigravity'].map((id) => CL.clientFor(id).runsEndWithCommand === true)).toEqual([false, false, true]);
    });

    const at = '2026-12-27T10:00:00.000Z';
    const task = (status = 'running') => {
      const d = descriptorOf({ id: 'T1', class: 'K', client: 'antigravity' });
      const attempts = CLN.markPrepared([{ id: 'a1', state: 'reserved', round: 0, reserved: at }], { d, now: at, reason: 'fill', rollback: true });
      return { id: 'T1', status, attempts };
    };

    it('acceptance 3: the prepared attempt is handed out once, with the descriptor it was printed for', () => {
      const t = task();
      expect(CLN.takePrepared(t, 'a1', { now: at })).toMatchObject({ prepared: { d: { task_id: 'T1', attempt_id: 'a1' }, reason: 'fill', rollback: true } });
      expect(t.attempts[0].state).toBe('reserved');
      expect(CLN.takePrepared(t, 'a1', { now: at })).toEqual({ said: `T1 a1 was started before (${at}). Nothing new was started.` });
    });

    it('prepared again before its command was run it is handed out as before; once its command was run it is not', () => {
      const again = (t: { attempts: object[] }) => CLN.markPrepared(t.attempts, { d: { task_id: 'T1', attempt_id: 'a1', track_id: 'T1-r1' }, now: '2026-12-27T10:20:00.000Z', reason: 'fill:rounds', rollback: false });
      const free = task();
      free.attempts = again(free);
      expect(CLN.takePrepared(free, 'a1', { now: at })).toEqual({ prepared: { d: { task_id: 'T1', attempt_id: 'a1', track_id: 'T1-r1' }, reason: 'fill:rounds', rollback: false } });
      // Taken and not launched yet: still `reserved`, and a second command must not start it as well.
      const t = task();
      CLN.takePrepared(t, 'a1', { now: at });
      t.attempts = again(t);
      expect(t.attempts[0].state).toBe('reserved');
      expect(CLN.takePrepared(t, 'a1', { now: '2026-12-27T10:21:00.000Z' })).toEqual({ said: `T1 a1 was started before (${at}). Nothing new was started.` });
    });

    it('a slow command says again that it is starting, right before the launch; one whose attempt was given up starts nothing', () => {
      const t = task();
      CLN.takePrepared(t, 'a1', { now: at });
      const later = '2026-12-27T10:00:50.000Z';
      expect(CLN.keepTaken(t, 'a1', { now: later })).toBe(true);
      expect(t.attempts[0].prepared).toEqual({ at, taken: later });
      // resume or fill gave the attempt up meanwhile and reserved a new one.
      t.attempts = [{ ...t.attempts[0], state: 'ended', outcome: 'launch-failed' }, { id: 'a2', state: 'reserved', round: 0, reserved: later }];
      const before = structuredClone(t);
      expect(CLN.keepTaken(t, 'a1', { now: later })).toBe(false);
      // Its failed launch does not touch the task, which is the new attempt's.
      CLN.applyLaunchFailed(t, { attemptId: 'a1', now: later, rollback: true, ran: false });
      expect(t).toEqual(before);
    });

    it('one that was printed and never started is named by the pulse, with no start row to go by; one that runs is not', () => {
      const named = (t: object, now: string) => MON.reservedWithoutAgent({ tasks: [{ branch: 'queue/T1', ...t }] }, { now: Date.parse(now) });
      const t = task();
      expect(named(t, '2026-12-27T10:14:00.000Z')).toEqual([]);
      expect(named(t, '2026-12-27T10:16:00.000Z')).toMatchObject([{ id: 'T1', age_ms: 16 * 60_000 }]);
      const round = { ...t, status: 'review', attempts: [{ ...t.attempts[0], round: 1 }] };
      expect(named(round, '2026-12-27T10:16:00.000Z')).toMatchObject([{ id: 'T1', prepared: true, round: 1 }]);
      // Its command has just been run: the runner gets the same minutes to come up.
      CLN.takePrepared(t, 'a1', { now: '2026-12-27T10:16:00.000Z' });
      expect(named(t, '2026-12-27T10:17:00.000Z')).toEqual([]);
      expect(named(t, '2026-12-27T10:32:00.000Z')).toHaveLength(1);
      expect(named({ ...t, attempts: [{ ...t.attempts[0], state: 'running', launched: { at } }] }, '2026-12-27T10:32:00.000Z')).toEqual([]);
    });

    it('one that was launched, has ended, was put back or was never prepared starts nothing', () => {
      const t = task();
      const with_ = (more: object, status = 'running') => CLN.takePrepared({ ...t, status, attempts: [{ ...t.attempts[0], ...more }] }, 'a1', { now: at });
      expect(with_({ state: 'running', launched: { at } }).said).toContain('was started before');
      expect(with_({ state: 'ended', outcome: 'delivered' }).said).toBe('T1 a1 has ended (delivered). Nothing new was started.');
      expect(with_({}, 'waiting').said).toBe('T1 is waiting, so a1 is not started.');
      expect(with_({ prepared: undefined }).error).toContain('is not prepared');
      expect(CLN.takePrepared(t, 'a9', { now: at }).error).toBe('T1 has no attempt a9');
    });
  });

  it('ACP-CLIENT-1: a read-only client gets no writing work, also when it has a builder and the user chose it', () => {
    const only = { id: 'codex', builder: CL.clientFor('codex').builder, readOnlyOnly: true };
    const clients = { ...CL, currentHost: () => 'claude', clientFor: (id: string) => (id === 'codex' ? only : CL.clientFor(id)) };
    const can = (o: object) => CLN.launchable({ client: 'codex', ...o }, {}, { clients, asked: true });
    expect(can({ class: 'K' })).toMatchObject({ ok: false, why: expect.stringContaining('only') });
    expect(can({ class: 'U' }).ok).toBe(true);
    expect(can({ class: 'U', delivery: 'code' }).ok).toBe(false);
  });

  it('readyFor: read-only takes U only; unknown readiness is refused', () => {
    expect(CLN.readyFor({ id: 'codex', readOnlyOnly: true }, 'U')).toEqual({ ok: true, why: null });
    expect(CLN.readyFor({ id: 'codex', readOnlyOnly: true }, 'K').ok).toBe(false);
    // DELIVERY-KIND-1: the delivery decides when the task names one, whatever the class.
    expect(CLN.readyFor({ id: 'codex', readOnlyOnly: true }, 'K', 'report')).toEqual({ ok: true, why: null });
    expect(CLN.readyFor({ id: 'codex', readOnlyOnly: true }, 'U', 'code').ok).toBe(false);
    expect(CLN.readyFor({ id: 'codex', readOnlyOnly: true }, 'U', 'code-and-report').why).toContain('delivery code-and-report');
    expect(CLN.readyFor({ id: 'x' }, 'U').ok).toBe(false);
    expect(CLN.readyFor(null, 'U').ok).toBe(false);
  });
});

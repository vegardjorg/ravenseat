// =============================================================
// queueCloudAutoSend.test.ts: opt-in automatic cloud dispatch (cloud.send: "auto", GitHub #8).
//
// Fast in-process unit tests covering:
//   - all gating preconditions (cloud.send off, features.cloud off, start !== routine, invalid fireUrl, missing token,
//     --local-only, usageLimit pause, unpushed commits, maxSessions reached),
//   - class filtering (cloud.sendClasses subset, never D or D+),
//   - safe reservation before fire, execution recording on success,
//   - clean HTTP refusal (created === false) cancels reservation, logs fallback, stops loop,
//   - unclear response (created !== false) KEEPS reservation (never falls back locally), logs unclear, stops loop,
//   - package size cap skip,
//   - cloudSetupRows doctor warnings and settingsRegistry weakened-guard registration.
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CAS = require('../../../../plugin/scripts/orchestrator/lib/cloudAutoSend.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/logic/cloud.js') as any;
const { spaceUse } = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
const { rankingContext, ranking, score } = require('../../../../plugin/scripts/orchestrator/lib/logic/ranking.js');
const { clientWait } = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const { isBatched } = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const { uncommittedCollision } = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');
const CS = require('../../../../plugin/scripts/orchestrator/lib/cloudSetup.js') as any;
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
const CF = require('../../../../plugin/scripts/orchestrator/lib/cloudFire.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

// The members autoCloudSend and pickAutoCloudCandidates read on their L, from their own lib/logic modules.
const LM = {
  spaceUse,
  rankingContext,
  ranking,
  score,
  clientWait,
  isBatched,
  uncommittedCollision,
  cloudMax: CL.cloudMax,
  cloudSessions: CL.cloudSessions,
  cloudPackage: CL.cloudPackage,
  cloudStart: CL.cloudStart,
  cloudCancel: CL.cloudCancel,
};

const FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01TEST/fire';
const NOW = Date.parse('2026-12-08T12:00:00.000Z');

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'app',
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  value: 5,
  content_min: 30,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  owner_db: [],
  shared_patch: [],
  project: 'app',
  ...extra,
});

function harness(tasks: ReturnType<typeof task>[], over: Record<string, unknown> = {}) {
  const queue = { tasks, resolved: [], projects: {} };
  const logs: [string, string, string][] = [];
  const cfg = {
    features: { cloud: true },
    cloud: { maxSessions: 2, start: 'routine', fireUrl: FIRE_URL, send: 'auto', sendClasses: ['K', 'U'] },
    ...(over.cfg as object | undefined),
  };
  const assess = (q: typeof queue, o: ReturnType<typeof task>) => ({
    text: String(o.mission ?? ''),
    ownPath: null,
    suitability: CL.cloudSuitable(q, o.id, { pushedHead: 'abc1234', changed: [], missionText: String(o.mission ?? '') }),
  });
  return {
    queue,
    logs,
    run: (extra: Record<string, unknown> = {}) =>
      CAS.autoCloudSend({
        cfg,
        env: { [CF.TOKEN_ENV]: 'sk-ant-oat01-TEST' },
        cli: 'ravenseat',
        featureOn: true,
        L: LM,
        readQueue: () => queue,
        editQueue: (fn: (q: typeof queue) => unknown) => fn(queue),
        assess,
        logTime: (id: string, ev: string, note: string) => logs.push([id, ev, note]),
        unpushed: 0,
        usagePaused: false,
        localOnly: false,
        now: NOW,
        ...over,
        ...extra,
      }),
  };
}

describe('cloudAutoSend gating preconditions', () => {
  it('does nothing when cloud.send is off, features.cloud is off, start is terminal, fireUrl/token missing, localOnly, paused, or unpushed', async () => {
    let fired = 0;
    const fireRoutine = async () => {
      fired += 1;
      return { ok: true, sessionId: 's1' };
    };
    const cases: [string, Record<string, unknown>, string][] = [
      ['send off', { cfg: { cloud: { start: 'routine', fireUrl: FIRE_URL, send: 'off' } } }, 'send-off'],
      ['feature off', { featureOn: false }, 'cloud-off'],
      ['start terminal', { cfg: { cloud: { start: 'terminal', fireUrl: FIRE_URL, send: 'auto' } } }, 'start-not-routine'],
      ['bad url', { cfg: { cloud: { start: 'routine', fireUrl: 'https://evil.test/fire', send: 'auto' } } }, 'invalid-fire-url'],
      ['no token', { env: {} }, 'missing-token'],
      ['localOnly', { localOnly: true }, 'local-only'],
      ['usagePaused', { usagePaused: true }, 'usage-limit'],
      ['unpushed', { unpushed: 2 }, 'unpushed'],
    ];
    for (const [label, extra, expectedReason] of cases) {
      const h = harness([task('A')], { fireRoutine });
      const r = await h.run(extra);
      expect(r.skippedReason, label).toBe(expectedReason);
      expect(r.sent, label).toEqual([]);
    }
    expect(fired).toBe(0);
  });

  it('respects cloud.sendClasses and never dispatches D/D+ even if listed', async () => {
    const firedIds: string[] = [];
    const h = harness(
      [
        task('K1', { class: 'K', value: 8 }),
        task('U1', { class: 'U', value: 9 }),
        task('D1', { class: 'D', value: 10 }),
      ],
      {
        cfg: {
          features: { cloud: true },
          cloud: { maxSessions: 3, start: 'routine', fireUrl: FIRE_URL, send: 'auto', sendClasses: ['K', 'D'] },
        },
        fireRoutine: async ({ text }: { text: string }) => {
          const m = /# CLOUD TRACK (\S+)/.exec(text);
          if (m) firedIds.push(m[1]);
          return { ok: true, sessionId: 'sess_1', sessionUrl: 'https://claude.ai/code/sess_1' };
        },
      },
    );
    const r = await h.run();
    expect(firedIds).toEqual(['K1']);
    expect(r.sent.map((x: { id: string }) => x.id)).toEqual(['K1']);
    expect(h.queue.tasks.find((t) => t.id === 'K1')?.status).toBe('picked');
    expect(h.queue.tasks.find((t) => t.id === 'U1')?.status).toBe('waiting');
    expect(h.queue.tasks.find((t) => t.id === 'D1')?.status).toBe('waiting');
  });
});

describe('cloudAutoSend dispatch, refusal fallback and unclear safety', () => {
  it('fills up to free cloud slots (cloudMax - activeSessions) and records session execution', async () => {
    const existing = task('OLD', {
      status: 'picked',
      picked_by: 'cloud',
      cloud: { started: '2026-12-08T11:00:00.000Z', execution: 'sess_old' },
    });
    const h = harness([existing, task('A', { value: 9 }), task('B', { value: 5 })], {
      fireRoutine: async () => ({ ok: true, sessionId: 'sess_new', sessionUrl: 'https://claude.ai/code/sess_new' }),
      cfg: { features: { cloud: true }, cloud: { maxSessions: 3, start: 'routine', fireUrl: FIRE_URL, send: 'auto', sendClasses: ['K', 'U'] } },
    });
    // cloud.maxSessions 3 in the injected cfg; with 1 active cloud session, 2 slots are free -> sends A and B.
    const r = await h.run();
    expect(r.sent.map((x: { id: string }) => x.id)).toEqual(['A', 'B']);
    expect((h.queue.tasks.find((t) => t.id === 'A') as any).cloud.execution).toBe('sess_new');
    expect(h.logs.filter(([, ev]) => ev === 'cloud-start')).toHaveLength(2);
  });

  it('on clean refusal (created === false), cancels cloud reservation so task falls back locally and stops loop', async () => {
    let calls = 0;
    const h = harness([task('A', { value: 9 }), task('B', { value: 5 })], {
      fireRoutine: async () => {
        calls += 1;
        return { ok: false, created: false, status: 429, message: 'rate limited' };
      },
    });
    const r = await h.run();
    expect(calls).toBe(1);
    expect(r.sent).toEqual([]);
    expect(r.fallback).toHaveLength(1);
    expect(r.fallback[0].id).toBe('A');
    // Both tasks are waiting so local fill can pick them up immediately!
    expect(h.queue.tasks.find((t) => t.id === 'A')?.status).toBe('waiting');
    expect(h.queue.tasks.find((t) => t.id === 'B')?.status).toBe('waiting');
    expect(h.logs.some(([id, ev]) => id === 'A' && ev === 'cloud-send-fallback')).toBe(true);
  });

  it('on unclear response (created !== false), NEVER cancels cloud reservation or falls back locally and stops loop', async () => {
    let calls = 0;
    const h = harness([task('A', { value: 9 }), task('B', { value: 5 })], {
      fireRoutine: async () => {
        calls += 1;
        return { ok: false, created: null, status: 503, message: 'service unavailable' };
      },
    });
    const r = await h.run();
    expect(calls).toBe(1);
    expect(r.sent).toEqual([]);
    expect(r.fallback).toEqual([]);
    expect(r.unclear).toHaveLength(1);
    expect(r.unclear[0].id).toBe('A');
    // A stays picked by cloud so local fill NEVER double-starts it; B stays waiting for local fill.
    expect(h.queue.tasks.find((t) => t.id === 'A')?.status).toBe('picked');
    expect((h.queue.tasks.find((t) => t.id === 'A') as any).picked_by).toBe('cloud');
    expect(h.queue.tasks.find((t) => t.id === 'B')?.status).toBe('waiting');
    expect(h.logs.some(([id, ev]) => id === 'A' && ev === 'cloud-send-unclear')).toBe(true);
  });

  it('skips a task whose package exceeds FIRE_TEXT_MAX without calling fireRoutine', async () => {
    let calls = 0;
    const huge = task('BIG', { mission: 'x'.repeat(CF.FIRE_TEXT_MAX + 500) });
    const h = harness([huge], {
      fireRoutine: async () => {
        calls += 1;
        return { ok: true, sessionId: 's' };
      },
    });
    const r = await h.run();
    expect(calls).toBe(0);
    expect(r.sent).toEqual([]);
    expect(h.queue.tasks[0].status).toBe('waiting');
    expect(r.lines.join(' ')).toMatch(/over/);
  });
});

describe('cloud.send setup rows and weakened-guard registration', () => {
  const baseFacts = {
    remote: 'origin',
    base: 'main',
    remoteUrl: 'git@github.com:me/repo.git',
    pushed: true,
    unpushed: 0,
    start: 'routine',
    send: 'auto',
    fireUrlValid: true,
    tokenSet: true,
    maxSessions: 3,
    paused: null,
    ravenseat: 'ravenseat',
  };

  it('cloudSetupRows warns when cloud.send is auto without routine start or fireUrl/token', () => {
    const warnTerminal = CS.cloudSetupRows({ ...baseFacts, start: 'terminal' }).find((r: { name: string }) => r.name === 'send');
    expect(warnTerminal?.status).toBe('WARN');
    const warnMissing = CS.cloudSetupRows({ ...baseFacts, tokenSet: false }).find((r: { name: string }) => r.name === 'send');
    expect(warnMissing?.status).toBe('WARN');
    const okRow = CS.cloudSetupRows(baseFacts).find((r: { name: string }) => r.name === 'send');
    expect(okRow?.status).toBe('OK');
  });

  it('cloud.send is registered as a weakened guard when set to auto', () => {
    const row = R.SETTINGS.find((x: { key: string }) => x.key === 'cloud.send');
    expect(row).toBeTruthy();
    expect(row.weakens('auto', 'off')).toBe(true);
    expect(row.weakens('off', 'off')).toBe(false);
    expect(row.protects).toBeTruthy();
    expect(row.whyNot).toBeTruthy();
    expect(row.changes).toBeTruthy();
  });
});

// Salvaged from ghIssuesReviewFixes.test.ts (TC-1c, #8 review): auto-send holds back what a local start holds back.
describe('auto-send leaves out parked tasks, paused projects and everything while review is full', () => {
  const NOW = Date.parse('2026-12-08T12:00:00.000Z');
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Task ${id}`, domain: 'app', class: 'K', status: 'waiting', mission: `Mission for ${id}.`, value: 5,
    content_min: 30, depends_on: [], waiting_on: [], owned_files: [`lib/${id}.ts`], project: 'app', ...extra,
  });
  const assess = (q: { tasks: unknown[] }, o: { id: string; mission: string }) => ({
    suitability: CL.cloudSuitable(q, o.id, { pushedHead: 'abc1234', changed: [], missionText: o.mission }),
  });
  const pick = (queue: object) =>
    CAS.pickAutoCloudCandidates(queue, { cfg: { cloud: { sendClasses: ['K', 'U'] } }, L: LM, assess, now: NOW, max: 5 }).map((c: { o: { id: string } }) => c.o.id);

  it('parked and paused are held back; a full review column sends nothing', () => {
    expect(pick({ tasks: [task('A'), task('B', { parked: { reason: 'later' } })], resolved: [], projects: {} })).toEqual(['A']);
    expect(pick({ tasks: [task('A')], resolved: [], projects: { app: { pause: true } } })).toEqual([]);
    const review = Array.from({ length: 12 }, (_, i) => task(`R${i}`, { status: 'review', owned_files: [`r/${i}.ts`] }));
    const full = { tasks: [...review, task('A')], resolved: [], projects: {}, limits: { maxReview: 2 } };
    expect(spaceUse(full).reviewFull).toBeTruthy();
    expect(pick(full)).toEqual([]);
  });
});

// =============================================================
// ghIssuesReviewFixes.test.ts: the review fixes on the GitHub issue work (08.12): approval waits per call and
// prompts credited to the right session (#6), the tool-trouble spread card (#10), launched-track usage limits (#5),
// and cloud auto-send holding back what a local start holds back (#8).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const AW = require('../../../../plugin/scripts/orchestrator/lib/approvalWait.js') as any;
const TT = require('../../../../plugin/scripts/orchestrator/lib/toolTrouble.js') as any;
const UL = require('../../../../plugin/scripts/orchestrator/lib/usageLimit.js') as any;
const CAS = require('../../../../plugin/scripts/orchestrator/lib/cloudAutoSend.js') as any;
const CL = require('../../../../plugin/scripts/orchestrator/lib/logic/cloud.js') as any;
const { spaceUse } = require('../../../../plugin/scripts/orchestrator/lib/logic/guards.js');
const { rankingContext, ranking, score } = require('../../../../plugin/scripts/orchestrator/lib/logic/ranking.js');
const { clientWait } = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const { isBatched } = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const { uncommittedCollision } = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');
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

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

describe('approval waits (#6 review)', () => {
  const now = Date.parse('2026-12-08T12:00:00.000Z');

  it('a new call on the same tool is a new wait with a new time; the same open call keeps its time', () => {
    const first = AW.merge({}, [{ agent_id: 'a1', tool: 'Bash', call: 'toolu_1' }], now);
    expect(first.a1).toEqual({ at: new Date(now).toISOString(), tool: 'Bash', call: 'toolu_1' });
    const repeat = AW.merge(first, [{ agent_id: 'a1', tool: 'Bash', call: 'toolu_1' }], now + 60_000);
    expect(repeat.a1.at).toBe(new Date(now).toISOString());
    const next = AW.merge(repeat, [{ agent_id: 'a1', tool: 'Bash', call: 'toolu_2' }], now + 40 * 60_000);
    expect(next.a1).toEqual({ at: new Date(now + 40 * 60_000).toISOString(), tool: 'Bash', call: 'toolu_2' });
    // The board shows the second wait: the transcript was written at the prompt, not after it.
    const rows = AW.waitingTasks(next, {
      agentTask: new Map([['a1', 'T1']]),
      mtimeOf: () => now + 40 * 60_000,
      now: now + 41 * 60_000,
    });
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['T1']);
  });

  it('a prompt is credited to a subagent call written after the main session call, and an open Agent call never hides it', () => {
    const found = [
      { agent_id: 'old', tool: 'Bash', call: 'c1', ms: 1_000 },
      { agent_id: 'new', tool: 'Write', call: 'c2', ms: 5_000 },
    ];
    expect(AW.promptWaits(found, null)).toEqual(found);
    expect(AW.promptWaits(found, { tool: 'Bash', id: 'm1', ms: 3_000 }).map((f: { agent_id: string }) => f.agent_id)).toEqual(['new']);
    expect(AW.promptWaits(found, { tool: 'Bash', id: 'm1', ms: 9_000 })).toEqual([]);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-main-'));
    temporary.push(dir);
    const transcript = path.join(dir, 'main.jsonl');
    const openCall = (name: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { id: 'msg1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_main', name, input: {} }] },
      });
    fs.writeFileSync(transcript, `${openCall('Agent')}\n`);
    expect(AW.mainSessionPending(transcript)).toBeNull();
    fs.writeFileSync(transcript, `${openCall('Bash')}\n`);
    expect(AW.mainSessionPending(transcript)).toMatchObject({ tool: 'Bash', id: 'toolu_main' });
  });
});

describe('tool trouble spread card (#10 review)', () => {
  const t0 = Date.parse('2026-12-08T12:00:00.000Z');
  const failed = (agent: string) => ({
    hook_event_name: 'PostToolUseFailure',
    agent_id: agent,
    agent_type: 'track',
    tool_name: 'Bash',
    tool_input: { command: 'some command' },
    error: 'failed',
  });
  const agentTask = new Map([['ag', 'RUN']]);
  const sig = (i: number) => i.toString(16).padStart(12, '0');

  it('many different failures outside the gate commands make a card; the same count of gate failures does not', () => {
    let spread = {};
    let gate = {};
    for (let i = 0; i < TT.SPREAD_CARD; i++) {
      spread = TT.record(spread, failed('ag'), t0 + i * 1000, null, { sig: sig(i + 1), edits: i, gate: false });
      gate = TT.record(gate, failed('ag'), t0 + i * 1000, null, { sig: sig(i + 1), edits: i, gate: true });
    }
    const rows = TT.troubleTasks(spread, { agentTask, now: t0 + 60_000 });
    expect(rows[0]?.failing).toMatchObject({ count: TT.SPREAD_CARD, tool: 'Bash' });
    expect(TT.troubleTasks(gate, { agentTask, now: t0 + 60_000 })).toEqual([]);
    // One fewer stays quiet.
    let few = {};
    for (let i = 0; i < TT.SPREAD_CARD - 1; i++) few = TT.record(few, failed('ag'), t0 + i * 1000, null, { sig: sig(i + 1), edits: i, gate: false });
    expect(TT.troubleTasks(few, { agentTask, now: t0 + 60_000 })).toEqual([]);
  });
});

describe('usage limit from a launched track (#5 review)', () => {
  it('a session in a running task\'s queue worktree belongs to the queue; another session does not', () => {
    const cursor = { session_id: 'orch-1', updated: new Date().toISOString() };
    expect(UL.belongsToQueue({ session: 'track-9', cwd: 'C:\\p\\.claude\\worktrees\\queue-A-1' }, { cursor, runningIds: ['A-1'] })).toBe(true);
    expect(UL.belongsToQueue({ session: 'track-9', cwd: '/p/.claude/worktrees/queue-A-1/src' }, { cursor: null, runningIds: ['A-1'] })).toBe(true);
    expect(UL.belongsToQueue({ session: 'track-9', cwd: '/p/.claude/worktrees/queue-A-1' }, { cursor, runningIds: ['B-2'] })).toBe(false);
    expect(UL.belongsToQueue({ session: 'other', cwd: '/p' }, { cursor, runningIds: ['A-1'] })).toBe(false);
    expect(UL.belongsToQueue({ session: 'orch-1', cwd: '/p' }, { cursor, runningIds: [] })).toBe(true);
  });
});

describe('cloud auto-send holds back what a local start holds back (#8 review)', () => {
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
    depends_on: [],
    waiting_on: [],
    owned_files: [`lib/${id}.ts`],
    project: 'app',
    ...extra,
  });
  const cfg = { cloud: { sendClasses: ['K', 'U'] } };
  const assess = (q: { tasks: unknown[] }, o: { id: string; mission: string }) => ({
    suitability: CL.cloudSuitable(q, o.id, { pushedHead: 'abc1234', changed: [], missionText: o.mission }),
  });
  const pick = (queue: object) =>
    CAS.pickAutoCloudCandidates(queue, { cfg, L: LM, assess, now: NOW, max: 5 }).map((c: { o: { id: string } }) => c.o.id);

  it('leaves out parked tasks and paused projects', () => {
    expect(pick({ tasks: [task('A'), task('B', { parked: { reason: 'later' } })], resolved: [], projects: {} })).toEqual(['A']);
    expect(pick({ tasks: [task('A')], resolved: [], projects: { app: { pause: true } } })).toEqual([]);
  });

  it('sends nothing while the review column is full', () => {
    const review = Array.from({ length: 12 }, (_, i) => task(`R${i}`, { status: 'review', owned_files: [`r/${i}.ts`] }));
    const queue = { tasks: [...review, task('A')], resolved: [], projects: {}, limits: { maxReview: 2 } };
    expect(spaceUse(queue).reviewFull).toBeTruthy();
    expect(pick(queue)).toEqual([]);
    // The same queue with room in review sends A.
    expect(pick({ ...queue, tasks: [task('A')] })).toEqual(['A']);
  });

  it('takes cloud.maxSessions from the injected cfg and fill\'s cap', async () => {
    const queue = { tasks: [task('A', { value: 9 }), task('B', { value: 7 }), task('C', { value: 5 })], resolved: [], projects: {} };
    const run = (over: Record<string, unknown>) =>
      CAS.autoCloudSend({
        cfg: { cloud: { maxSessions: 2, start: 'routine', send: 'auto', sendClasses: ['K', 'U'], fireUrl: 'https://api.anthropic.com/v1/claude_code/routines/trig_01TEST/fire' } },
        env: { RAVENSEAT_CLOUD_TOKEN: 'sk-ant-oat01-TEST' },
        featureOn: true,
        L: LM,
        readQueue: () => queue,
        editQueue: (fn: (q: typeof queue) => unknown) => fn(queue),
        assess,
        fireRoutine: async () => ({ ok: true, sessionId: 's', sessionUrl: 'https://claude.ai/code/s' }),
        now: NOW,
        ...over,
      });
    const capped = await run({ cap: 1 });
    expect(capped.sent.map((x: { id: string }) => x.id)).toEqual(['A']);
    const r = await run({});
    expect(r.sent.map((x: { id: string }) => x.id)).toEqual(['B']); // 2 sessions max, A already active
  });
});

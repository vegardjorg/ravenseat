// =============================================================
// extraWindows.test.ts: what a second chat window on the same queue is told (cli/context.mjs, owner.mjs, run.mjs, merge/receive.mjs).
//
// Locks: one line when a chat takes a live marker from another chat, only the newest answer in a mission, and when the
// reviewers or the agent count as printed before. The commands themselves run in receiveDedup.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const KEYS = ['QUEUE_FOLDER', 'QUEUE_SESSION', 'QUEUE_TICK', 'RAVENSEAT_HOST'];
const saved = KEYS.map((k) => [k, process.env[k]] as const);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extra-windows-'));
const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const ago = (min: number, from = NOW) => new Date(from - min * 60_000).toISOString();
let C: any, O: any, R: any, V: any;

beforeAll(async () => {
  for (const k of KEYS) delete process.env[k];
  process.env.QUEUE_FOLDER = dir; // context.mjs keeps its paths from its import
  C = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
  O = await import('../../../../plugin/scripts/orchestrator/cli/owner.mjs');
  R = await import('../../../../plugin/scripts/orchestrator/cli/run.mjs');
  V = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
}, 60_000);
afterAll(() => {
  for (const [k, v] of saved)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a chat that takes the orchestrator marker', () => {
  /** The lines pulseCursor says for `session` when the marker was left by "chat one" `min` minutes ago. */
  const pulses = (min: number, ...sessions: (string | null)[]) => {
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify({ session: 'chat one', updated: ago(min, Date.now()), host: 'claude' }));
    return sessions.map((s) => {
      if (s === null) delete process.env.QUEUE_SESSION;
      else process.env.QUEUE_SESSION = s;
      const said: string[] = [];
      C.pulseCursor('fill', { above: () => ({ clients: ['claude'], complete: true }), say: (l: string) => said.push(l) });
      return said;
    });
  };

  it('one line that names the other chat and how long ago; the same chat again gets none', () => {
    const [first, again] = pulses(2, 'chat two', 'chat two');
    expect(first).toEqual([expect.stringMatching(/^NOTE: another chat, "chat one", ran the queue 2 min ago; this chat \("chat two"\) has it now\./)]);
    expect(again).toEqual([]);
  });

  it.each([
    ['keeps its own mark', 2, 'chat one'],
    ['gives no name', 2, null],
    ['takes an expired mark', 121, 'chat two'],
  ])('a chat that %s: no line', (_what, min, session) => {
    expect(pulses(min, session)).toEqual([[]]);
  });
});

describe('a second answer to one question', () => {
  const said = (text: string) => ({ time: ago(5), text });
  const texts = (o: any) => o.bonus.map((b: any) => b.text);

  it('the line shows the first answer, and says nothing for no answer before or the same one', () => {
    const line = O.answeredBeforeLine('Q-1', { answer: 'one\nmore', by: 'owner', time: ago(3) }, 'two', NOW);
    expect(line).toMatch(/^ALREADY ANSWERED: Q-1 had another answer, by owner 3 min ago: "one more"\. The new answer replaces it/);
    for (const was of [null, { time: ago(3), answer: null }, { answer: 'two ', by: 'owner', time: ago(3) }]) expect(O.answeredBeforeLine('Q-1', was, 'two', NOW)).toBeNull();
  });

  it('only the newest answer stays, in the first one\'s place; other questions and other lines are left alone', () => {
    const o = { id: 'A', status: 'running', bonus: ['OWNER_ANSWER Q-1 (2026-12-30): one', 'Also do X', 'OWNER_ANSWER Q-10 (2026-12-30): one', 'HOOK_ANSWER Q-1 (hook:bot): three', 'OWNER_ANSWER Q-1 (2026-12-31, chat): two lines'].map(said) };
    O.keepNewestAnswer({ tasks: [o] }, 'Q-1', 'two\nlines');
    expect(texts(o)).toEqual(['OWNER_ANSWER Q-1 (2026-12-31, chat): two lines', 'Also do X', 'OWNER_ANSWER Q-10 (2026-12-30): one']);
  });

  it('a mission that did not get the new answer keeps the one it has, and a finished task is history', () => {
    const tasks = [
      { id: 'A', status: 'waiting', bonus: [said('OWNER_ANSWER Q-1 (2026-12-30): one')] },
      { id: 'B', status: 'done', bonus: ['one', 'two'].map((x) => said(`OWNER_ANSWER Q-1 (2026-12-30): ${x}`)) },
    ];
    const before = JSON.stringify(tasks);
    O.keepNewestAnswer({ tasks }, 'Q-1', 'two');
    expect(JSON.stringify(tasks)).toBe(before);
  });
});

describe('printed before', () => {
  const o = { id: 'A', review_sha: 'abc', review_at: ago(7), review_reviewers: ['reviewer'] };
  const same = { tip: 'abc', mergeBase: 'base', reviewers: ['reviewer'], now: NOW };

  it('the same commit, round and reviewers: how long ago, and the summary keeps the line', () => {
    const line = V.alreadyPrintedLine(o, same);
    expect(line).toMatch(/^ALREADY PRINTED A: the reviewers of this commit and round were printed 7 min ago/);
    expect(V.summaryKeeps(line)).toBe(true);
  });

  it.each([
    ['a first receive', { id: 'A' }, {}],
    ['another commit', o, { tip: 'def' }],
    ['other reviewers', o, { reviewers: ['reviewer', 'reviewer-gap'] }],
    ['a fix round since', { ...o, resumed: [{ reason: 'fix', time: ago(3) }] }, {}],
    ['no reviewer', o, { reviewers: [] }],
  ])('%s: no line', (_what, task, over) => {
    expect(V.alreadyPrintedLine(task, { ...same, ...over })).toBeNull();
  });

  it('a running task: the time of its newest start, a later round too', () => {
    expect(R.alreadyRunningLine({ id: 'A', started: ago(30) }, NOW)).toMatch(/^ALREADY RUNNING A: its start line was printed 30 min ago/);
    expect(R.alreadyRunningLine({ id: 'A', started: ago(30), resumed: [{ reason: 'fix', time: ago(4) }] }, NOW)).toContain('printed 4 min ago');
    expect(R.alreadyRunningLine({ id: 'A' }, NOW)).toContain('printed before, maybe');
  });
});

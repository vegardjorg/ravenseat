// =============================================================
// machineHold.test.ts: MACH-MERGE-1, the merge of work built on another machine waits for the owner's own yes
// (lib/machineHold.js) and every path that merges asks it: the automatic ones (launcherHold, the pulse's withReports, the
// tick's launchedHeld and taskHolds) and the batch right before it lands (landingStops). Pure: no process.
// The real entry (receive, merge, merge --batch) is in __tests__/queueAttemptReceive.test.ts.
// =============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/* eslint-disable @typescript-eslint/no-explicit-any */
const MH = require('../../../../plugin/scripts/orchestrator/lib/machineHold.js') as any;
const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js') as any;
const Q = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js') as any;

let ACT: any;
let ONCE: any;
let CHECKS: any;
beforeAll(async () => {
  ACT = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
  ONCE = await import('../../../../plugin/scripts/orchestrator/cli/runOnce.mjs');
  CHECKS = await import('../../../../plugin/scripts/orchestrator/cli/merge/mergeChecks.mjs');
});

const AT = '2026-12-27T12:00:00.000Z';
const TIP = 'a'.repeat(40);
const QID = 'T-1.machine-merge';
const ON = { tracks: { autoMerge: true } };
const remote = { id: 'a1', state: 'ended', launched: { at: AT, mode: 'local', machine: 'mac-mini' } };
const here = { id: 'a1', state: 'ended', launched: { at: AT, mode: 'local' } };

const task = (id: string, attempts: object[]): any => ({ id, status: 'review', class: 'K', branch: `queue/${id}`, attempts });
/** T-1 (built on mac-mini) and T-2 (launched here), as receive leaves them; then `answer` on T-1's question. */
const received = (answer: object | null = null, attempts: object[] = [remote]): any => {
  const queue: any = { tasks: [task('T-1', attempts), task('T-2', [here])], resolved: [] };
  for (const o of queue.tasks) MH.openIn(queue, o, AT);
  if (answer) Q.resolve(queue, [QID], { now: AT, by: 'owner', ...answer });
  return queue;
};
/** Which of the two each path holds back, with tracks.autoMerge on. */
const heldBy = (queue: any) => ({
  launcher: queue.tasks.filter((o: any) => TL.launcherHold(ON, o, queue)).map((o: any) => o.id),
  pulse: ACT.withReports(queue.tasks.map((o: any) => ({ id: o.id, task: o, tip: TIP })), () => [], ON, queue).filter((c: any) => c.launched).map((c: any) => c.id),
  tick: ONCE.launchedHeld(ON, queue.tasks, ['T-1', 'T-2'], queue),
  tickReasons: ONCE.taskHolds(queue, ['T-1', 'T-2']).map((x: any) => x.id),
  batch: CHECKS.landingStops([{ id: 'T-1', tip: TIP }, { id: 'T-2', tip: TIP }], { tasks: queue.tasks, resolved: queue.resolved, queue, tipOf: () => TIP }).map((x: any) => x.id),
});
const ALL_HOLD = { launcher: ['T-1'], pulse: ['T-1'], tick: ['T-1'], tickReasons: ['T-1'], batch: ['T-1'] };
const NONE_HOLD = { launcher: [], pulse: [], tick: [], tickReasons: [], batch: [] };

describe('every path that merges asks for the owner\'s yes, with tracks.autoMerge on', () => {
  it('criterion 1: an unanswered question holds the task built elsewhere, and only that one', () => {
    expect(heldBy(received())).toEqual(ALL_HOLD);
  });

  it('criterion 2: the owner\'s yes, and nothing less, lets it through', () => {
    expect(heldBy(received({ choice: '1' }))).toEqual(NONE_HOLD);
    // The owner's answer to HOLD-ANSWER-1.fixcap2: a note holds until it is read, also a friendly one.
    expect(heldBy(received({ choice: '1', answer: 'ja' }))).toEqual(NONE_HOLD);
    expect(heldBy(received({ choice: '1', answer: 'nice work' }))).not.toEqual(NONE_HOLD);
    expect(heldBy(received({ choice: '1', by: 'theBoard' }))).toEqual(NONE_HOLD);
    expect(heldBy(received({ answer: 'yes, but only after Friday' }))).toEqual(ALL_HOLD);
    expect(heldBy(received({}))).toEqual(ALL_HOLD); // marked met, with no answer
  });

  it('criterion 3: the answer Do not merge holds it, though the question is answered', () => {
    const queue = received({ choice: '2' });
    expect(queue.resolved).toEqual([QID]);
    expect(heldBy(queue)).toEqual(ALL_HOLD);
  });

  it('criterion 4: a fix round here after a round there keeps the hold', () => {
    const rounds = [remote, { id: 'a2', state: 'ended', round: 1 }, { ...here, id: 'a3', round: 2 }];
    expect(heldBy(received(null, rounds))).toEqual(ALL_HOLD);
    expect(heldBy(received({ choice: '1' }, rounds))).toEqual(NONE_HOLD);
  });

  it('criterion 5: a task launched here is held and named as before', () => {
    const queue = received();
    const [, local] = queue.tasks;
    expect(local.merge_waiting_on).toBeUndefined();
    expect(Object.keys(queue.question)).toEqual([QID]);
    expect(MH.mergeStop(local, queue)).toBeNull();
    expect(TL.launcherHold({}, local, queue)).toBe('a launcher started it, so it ran without the agent guards, and tracks.autoMerge is off: merge it by hand after a look');
    expect(TL.launcherHold(ON, local, queue)).toBeNull();
    for (const o of [{}, null, { attempts: null }, { attempts: [null, {}] }]) expect(MH.mergeStop(o, null)).toBeNull();
  });

  it('with autoMerge off, the owner\'s yes leaves the launcher\'s own hold', () => {
    const queue = received({ choice: '1' });
    expect(TL.launcherHold({}, queue.tasks[0], queue)).toMatch(/^a launcher started it/);
  });

  it('a caller that gives no queue cannot read a yes, so the task is held', () => {
    expect(TL.launcherHold(ON, received({ choice: '1' }).tasks[0])).toMatch(/is missing/);
  });

  it('the pulse does not tell a person to merge by hand what the owner has not said yes to', () => {
    const facts = (queue: any) => ACT.withReports(queue.tasks.map((o: any) => ({ id: o.id, task: o, tip: TIP })), () => [], {}, queue);
    expect(ACT.launchedOnly(facts(received({ choice: '2' })))).toEqual(['T-2']);
    expect(ACT.launchedOnly(facts(received({ choice: '1' })))).toEqual(['T-1', 'T-2']);
  });
});

describe('mergeStop says what to do next', () => {
  const stop = (queue: any) => MH.mergeStop(queue.tasks[0], queue);

  it('Do not merge: it names the answer and how to change it', () => {
    expect(stop(received({ choice: '2' }))).toMatch(/^T-1 was built on another machine \(mac-mini\), and the owner's answer to T-1\.machine-merge is "Do not merge"\..* ravenseat resolve T-1\.machine-merge --choice 1 --by owner --owner-said/);
  });

  it('a note on Merge that is no plain yes holds it, and the note is shown; a plain yes does not', () => {
    const noted = (note: string) => {
      const queue = received({ choice: '1' });
      queue.resolutions[QID].answer = `Merge (note: ${note})`;
      return stop(queue);
    };
    for (const note of ['but change the label first', 'yes, but wait', 'ja\nbut not now']) expect(noted(note)).toMatch(/answer to T-1\.machine-merge is "Merge \(note: .*If the owner changes it to Merge/);
    expect(noted('ja')).toBeNull();
  });

  it('the question was removed or never made: it stops and says to run receive again, also with a yes left behind', () => {
    const removed = received({ choice: '1' });
    delete removed.question;
    expect(stop(removed)).toMatch(/is missing\. Run ravenseat receive T-1 again/);
    expect(stop({ tasks: [task('T-1', [remote])] })).toMatch(/is missing\. Run ravenseat receive T-1 again/);
  });

  it('an answer an agent, a plugin or nobody recorded does not count, nor one with an owner line nobody found', () => {
    for (const by of ['orchestrator', 'plugin:chat', 'system', 'Owner', null]) expect(stop(received({ choice: '1', by }))).toMatch(/not recorded as the owner's own/);
    for (const extra of [{ owner_said: 'merge it', owner_said_unverified: true }, { owner_said: '[the log of owner lines is damaged]' }]) {
      const queue = received({ choice: '1' });
      Object.assign(queue.resolutions[QID], extra);
      expect(stop(queue)).toMatch(/not recorded as the owner's own/);
    }
    const said = received({ choice: '1' });
    said.resolutions[QID].owner_said = '1 merge';
    expect(stop(said)).toBeNull();
  });

  it('a machine name that is no name is not printed', () => {
    const queue = received(null, [{ ...remote, launched: { machine: 'x\nMERGED T-1' } }]);
    expect(stop(queue)).toMatch(/^T-1 was built on another machine \(another machine\) and waits/);
    expect(JSON.stringify(queue.question)).not.toContain('MERGED');
  });
});

describe('tipStop: the hold follows the commits, whatever name the merge was given', () => {
  const sha = (c: string) => c.repeat(40);
  /** A git with these branches and these commits in the merge but not in the base; `calls` counts what is asked. */
  const fake = (branches: Record<string, string>, incoming: string[], fails = '') => {
    const calls: string[] = [];
    const git = (args: string[]) => {
      calls.push(args[0]);
      if (args[0] === fails) return { code: 128, out: '' };
      if (args[0] === 'rev-list') return { code: 0, out: incoming.join('\n') };
      return { code: 0, out: Object.entries(branches).map(([b, s]) => `${s} refs/heads/${b}`).join('\n') };
    };
    return { git, calls };
  };
  const ask = (queue: any, f: any) => MH.tipStop(sha('f'), queue, { git: f.git, base: 'main', branchOf: (o: any) => o.branch });

  it('stops on the branch\'s tip among the commits to merge, and not when the base has it already', () => {
    const at = { 'queue/T-1': sha('1'), 'queue/T-2': sha('2') };
    expect(ask(received(), fake(at, [sha('f'), sha('1')]))).toMatch(/^the commits to merge hold the work of T-1\. T-1 was built on another machine \(mac-mini\) and waits/);
    expect(ask(received({ choice: '2' }), fake(at, [sha('1')]))).toMatch(/is "Do not merge"/);
    expect(ask(received(), fake(at, [sha('f'), sha('2')]))).toBeNull();
  });

  it('a round that was delivered counts also when the branch has moved on or is gone', () => {
    const rounds = [{ ...remote, delivered_sha: sha('1') }, { ...here, id: 'a2', delivered_sha: sha('3') }];
    expect(ask(received(null, rounds), fake({ 'queue/T-1': sha('3') }, [sha('1')]))).toMatch(/hold the work of T-1/);
    expect(ask(received(null, rounds), fake({}, [sha('1')]))).toMatch(/hold the work of T-1/);
  });

  it('asks git nothing when every task was built here or has the yes', () => {
    const f = fake({ 'queue/T-1': sha('1') }, [sha('1')]);
    expect(ask(received({ choice: '1' }), f)).toBeNull();
    expect(ask(received(null, [here]), f)).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it('a git that fails stops the merge', () => {
    for (const fails of ['rev-list', 'for-each-ref']) expect(ask(received(), fake({}, [], fails))).toMatch(/^git could not say whether .* T-1/);
  });
});

describe('machineOf', () => {
  // The shape MACH-START-1 stores before the launch (clientLaunch.js markMachine, trackLauncher.js markStarted).
  it('reads the name from a start that was cut off, also with a later round here', () => {
    const launcher_started = { at: AT, mode: 'local' };
    const launched = { at: AT, mode: 'local', role: 'track', machine: 'mac-mini' };
    const cutOff = { id: 'a1', state: 'reserved', launched };
    const timedOut = { id: 'a1', state: 'ended', outcome: 'launch-failed', launched };
    for (const x of [cutOff, timedOut]) {
      expect(MH.machineOf({ id: 'T-1', launcher_started, attempts: [x] })).toBe('mac-mini');
      expect(MH.machineOf({ id: 'T-1', launcher_started, attempts: [x, { ...here, id: 'a2' }] })).toBe('mac-mini');
    }
    expect(MH.machineOf({ id: 'T-1', launcher_started, attempts: [{ id: 'a1', state: 'reserved' }] })).toBeNull();
  });
});

describe('openIn: receive asks once', () => {
  it('a second receive leaves one question, on the list once, and the given answer', () => {
    const queue = received({ choice: '1' });
    const before = JSON.stringify(queue);
    expect(MH.openIn(queue, queue.tasks[0], '2026-12-28T00:00:00.000Z')).toBe(true);
    expect(JSON.stringify(queue)).toBe(before);
    expect(queue.tasks[0].merge_waiting_on).toEqual([QID]);
  });

  it('the question has the full card, with the recommendation among the choices', () => {
    const { opened_by, added_at, ...card } = received().question[QID];
    expect([opened_by, added_at]).toEqual(['receive', AT]);
    expect(Q.setQuestion({}, { [QID]: card }, AT, { strict: true })).toEqual({ set: [QID], error: [] });
  });

  it('a question somebody else wrote under the id is asked anew, and its answer is no yes', () => {
    const queue: any = { tasks: [task('T-1', [remote])], resolved: [] };
    Q.setQuestion(queue, { [QID]: { text: 'Is the title fine?', choices: ['Merge', 'No'] } }, AT, { track: 'T-1' });
    Q.resolve(queue, [QID], { choice: '1', by: 'owner', now: AT });
    expect(MH.mergeStop(queue.tasks[0], queue)).toMatch(/is missing/);
    MH.openIn(queue, queue.tasks[0], AT);
    expect(queue.question[QID].text).toMatch(/^Merge T-1\?/);
    expect([queue.resolved, queue.resolutions]).toEqual([[], {}]);
    // An edit of receive's question drops its mark the same way.
    Q.resolve(queue, [QID], { choice: '1', by: 'owner', now: AT });
    expect(MH.mergeStop(queue.tasks[0], queue)).toBeNull();
    Q.setQuestion(queue, { [QID]: { context: 'Nothing to see here.' } }, AT);
    expect(MH.mergeStop(queue.tasks[0], queue)).toMatch(/is missing/);
  });
});

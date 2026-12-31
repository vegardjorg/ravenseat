// =============================================================
// runOnce.test.ts: stateless ravenseat run --once supervisor rules, exit codes and lock (HL-0 & SEAM-5), and the
// tracks.autoMerge on/off for --auto-merge with tracks.launch (AM-1), a plugin picked as the launcher and the tasks a
// launcher started before (PLUGIN-DECIDE-2).
// =============================================================
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const SUP = require('../../../../plugin/scripts/orchestrator/lib/supervisor.js');
const REV = require('../../../../plugin/scripts/orchestrator/lib/reviewerStart.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const GIT_ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe('lib/supervisor.js (ravenseat run --once, SEAM-5)', () => {
  it('findReadyToMerge excludes partial deliveries, open blockers, and unresolved waiting_on/merge_waiting_on', () => {
    const queue = {
      resolved: ['Q-DONE'],
      tasks: [
        { id: 'OK', status: 'review', waiting_on: ['Q-DONE'], merge_waiting_on: [] },
        { id: 'PARTIAL', status: 'review', delivered_partial: true },
        { id: 'BLOCKED', status: 'review', blocks: [{ code: 'merge-hold', from: '2026-12-08T10:00:00Z' }] },
        { id: 'HOLD', status: 'review', merge_waiting_on: ['Q-OPEN'] },
        { id: 'FORCE-WAIT', status: 'review', waiting_on: ['Q-OPEN'] },
        { id: 'RUN', status: 'running' },
      ],
    };
    expect(SUP.findReadyToMerge(queue)).toEqual(['OK']);
  });

  it('decideTickExit returns 0 (work), 3 (idle), 14 (waiting on owner) and 1 (error)', () => {
    expect(SUP.EXIT_WORK_LEFT).toBe(0);
    expect(SUP.EXIT_IDLE).toBe(3);
    expect(SUP.EXIT_WAITING_OWNER).toBe(14);
    expect(SUP.EXIT_ERROR).toBe(1);

    expect(SUP.decideTickExit({ queue: { tasks: [{ id: 'A', status: 'done' }], resolved: [] } })).toBe(3);
    expect(SUP.decideTickExit({ queue: { tasks: [{ id: 'A', status: 'running' }], resolved: [] } })).toBe(0);
    expect(
      SUP.decideTickExit({
        queue: { tasks: [{ id: 'A', status: 'waiting', waiting_on: ['Q1'] }], question: { Q1: { text: 'Need call' } }, resolved: [] },
      }),
    ).toBe(14);
    expect(
      SUP.decideTickExit({
        queue: { tasks: [{ id: 'A', status: 'review', merge_waiting_on: ['Q1'] }], question: { Q1: { text: 'Hold' } }, resolved: [] },
      }),
    ).toBe(14);
    // HOLD-ANSWER-1: "Change it" leaves a fix round to run, so it is work left, also beside another task's open question.
    const changed = {
      tasks: [{ id: 'A', status: 'review', merge_waiting_on: ['Q1'] }],
      question: { Q1: { text: 'Merge?', choices: ['Merge it', 'Change it'] }, Q2: { text: 'Which?' } },
      resolved: ['Q1'],
      resolutions: { Q1: { time: '2026-12-29T10:00:00.000Z', answer: 'Change it', by: 'owner', tips: { A: 'a'.repeat(40) } } },
    };
    expect(SUP.decideTickExit({ queue: changed })).toBe(0);
    expect(SUP.decideTickExit({ queue: { ...changed, resolved: [] } })).toBe(14);
    expect(SUP.decideTickExit({ queue: { tasks: [] }, advanced: 0, errors: 1 })).toBe(1);
  });

  it('FAULT-PLAN-1: a hidden checkpoint is no owner wait (never 14 on its own); an open question beside it still is', () => {
    const queue = (stage: string, more: object = {}) => ({
      tasks: [{ id: 'S', status: stage }, { id: 'R', status: 'waiting', waiting_on: ['CP-S'], merge_waiting_on: ['CP-S'] }],
      question: { 'CP-S': { text: 'Continue?', after: ['S'] }, ...more },
      resolved: [],
    });
    expect(SUP.decideTickExit({ queue: queue('waiting') })).toBe(0);
    expect(SUP.decideTickExit({ queue: { ...queue('waiting'), tasks: [{ id: 'S', status: 'proposed' }], question: { 'CP-S': { after: ['S'] } } } })).toBe(14); // the proposal
    expect(SUP.decideTickExit({ queue: queue('done') })).toBe(14);
    expect(SUP.findOwnerWaiting(queue('waiting', { Q1: { text: 'Which?' } }))).toEqual(['Q1']);
    expect(SUP.decideTickExit({ queue: queue('waiting', { Q1: { text: 'Which?' } }) })).toBe(14);
  });

  it('acquireTickLock blocks a live concurrent tick and takes over a stale lock from a dead process', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runlock-')));
    temps.push(dir);
    const first = SUP.acquireTickLock(dir, { pid: process.pid });
    expect(first.ok).toBe(true);
    const second = SUP.acquireTickLock(dir, { pid: process.pid + 1, isAlive: () => true });
    expect(second.ok).toBe(false);
    expect(second.reason).toContain('another ravenseat run --once is active');

    // Simulate dead holder -> cleanly taken over
    const takeover = SUP.acquireTickLock(dir, { pid: process.pid + 2, isAlive: () => false });
    expect(takeover.ok).toBe(true);
    takeover.release();
  });
});

// Another runOnce: the function in lib/reviewerStart.js that starts a reviewer's client. No process: a fake transport takes the environment.
describe('runOnce of lib/reviewerStart.js: the environment of an Antigravity reviewer (COMPACT-CLIENTS-1)', () => {
  const NAME = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';

  // With a fallback the run drops the names only the other client may have (`without`); its own must stay.
  it.each([
    ['300000 by default', undefined, {}, '300000'],
    ["the user's own value", '80%', {}, '80%'],
    ['300000 by default, with a second client to fall back on', undefined, { fallback: { client: 'codex' } }, '300000'],
    ["the user's own value, with a second client to fall back on", '80%', { fallback: { client: 'codex' } }, '80%'],
  ])('it gets %s', async (_name, value, more, expected) => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-reviewer-env-')));
    temps.push(dir);
    const at = (name: string) => path.join(dir, name);
    const file = at('reviewer-reviewer.run.json');
    fs.writeFileSync(file, JSON.stringify({ schema: 'ravenseat.helper.v1', run: 'r1', role: 'reviewer', root: dir, client: 'antigravity', review: true, instructions: 'Review.', input: 'T1', prompt_file: at('reviewer-reviewer.md'), report_file: at('review-reviewer-antigravity.md'), state_file: at('reviewer-reviewer.state.json'), ...more }));
    const envs: Record<string, string>[] = [];
    const transport = (t: { env: Record<string, string>; onEvent: (e: object) => void }) => {
      envs.push(t.env);
      return {
        start: async () => {
          t.onEvent({ event: 'init', conversation_id: 'c-1', init: {} });
          t.onEvent({ event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: 'FINDINGS H=0 M=0 L=0' } });
        },
        stop: () => {},
        finish: async () => ({ code: 0 }),
      };
    };
    const old = process.env[NAME];
    if (value === undefined) delete process.env[NAME];
    else process.env[NAME] = value;
    try {
      expect((await REV.runHelper(file, { transport, program: { command: 'fake', pre: [] }, pollMs: 5 })).outcome).toBe('done');
    } finally {
      if (old === undefined) delete process.env[NAME];
      else process.env[NAME] = old;
    }
    expect(envs.map((e) => e[NAME])).toEqual([expected]);
  });
});

describe('run --once runs no pulse-check step (HF2-PULSE, B2d)', () => {
  it('its output was never read, so its auto receive, auto batch and RUN notices are not run or spent by a tick', () => {
    const src = fs.readFileSync(path.join(path.dirname(QUEUE_MJS), 'cli', 'runOnce.mjs'), 'utf8');
    expect(src).not.toMatch(/runStep\(\s*\[\s*'pulse-check'/);
    expect(src).toMatch(/runStep\(\s*\[\s*'deliveries', '--json'\]/);
  });
});

describe('run --once --auto-merge with tracks.launch (AM-1, owner decision 08.12)', () => {
  const launch = { launch: ['node', 'launch.mjs'], launchRoles: ['track'] };
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/runOnce.mjs');

  it('off (default): refused while tracks.launch is on, as before, and the STOP text names the setting', async () => {
    const { autoMergeRefusal } = await load();
    for (const tracks of [launch, { ...launch, autoMerge: false }, { ...launch, autoMerge: 'on' }]) {
      const stop = autoMergeRefusal({ tracks }, true);
      expect(stop, JSON.stringify(tracks)).toMatch(/^STOP: .* run --once --auto-merge is refused while tracks\.launch is on/);
      expect(stop).toMatch(/settings set tracks\.autoMerge on --i-understand --by owner/);
    }
  });

  it('nothing to refuse without --auto-merge or without a launcher', async () => {
    const { autoMergeRefusal } = await load();
    expect(autoMergeRefusal({ tracks: launch }, false)).toBeNull();
    expect(autoMergeRefusal({ tracks: { launch: null } }, true)).toBeNull();
    expect(autoMergeRefusal({ tracks: { ...launch, launchRoles: ['reviewer'] } }, true)).toBeNull();
  });

  it('on: not refused, and the tick merges a launched task like an in-chat one, with no class limit', async () => {
    const { autoMergeRefusal } = await load();
    expect(autoMergeRefusal({ tracks: { ...launch, autoMerge: true } }, true)).toBeNull();
    const queue = {
      resolved: [],
      tasks: [
        { id: 'LAUNCHED-DPLUS', status: 'review', class: 'D+', attempts: [{ id: 'a1', launched: { mode: 'local' } }] },
        { id: 'IN-CHAT-K', status: 'review', class: 'K' },
      ],
    };
    expect(SUP.findReadyToMerge(queue)).toEqual(['LAUNCHED-DPLUS', 'IN-CHAT-K']);
  });

  // PLUGIN-DECIDE-2: the tracks a plugin started are still there when it cannot start more.
  it.each(['on', 'off', 'paused', 'without the decide power', 'gone'])('a plugin picked as the launcher that is %s: refused, and the STOP text names it', async (state) => {
    const { autoMergeRefusal } = await load();
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runonce-plugin-')));
    temps.push(root);
    const dir = path.join(root, '.ravenseat', 'hooks', 'mine');
    if (state !== 'gone') {
      fs.mkdirSync(dir, { recursive: true });
      const needs = state === 'without the decide power' ? [] : ['decide'];
      fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'], needs }));
      fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
    }
    if (state === 'paused') {
      fs.mkdirSync(path.join(root, 'plugin-events'));
      fs.writeFileSync(path.join(root, 'plugin-events', 'mine.paused'), JSON.stringify({ at: '2026-12-23T12:00:00.000Z', reason: 'too slow' }));
    }
    const config = { root, hooks: state === 'off' ? {} : { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/mine/index.mjs'] }] }, pluginDecides: { launch: 'mine' } };
    const stop = autoMergeRefusal(config, true);
    expect(stop).toMatch(/^STOP: .* run --once --auto-merge is refused while the plugin mine is picked to start tracks \(pluginDecides\.launch\)/);
    expect(stop).toMatch(/settings set tracks\.autoMerge on --i-understand --by owner/);
    expect(autoMergeRefusal(config, false)).toBeNull();
    expect(autoMergeRefusal({ ...config, tracks: { autoMerge: true } }, true)).toBeNull();
    expect(autoMergeRefusal({ ...config, pluginDecides: {} }, true)).toBeNull(); // unpicked: launchedHeld holds its tasks
  });

  it('MERGE-HOLD-TASK-1: taskHolds names the held ready tasks, and a hold set while the tick merges is read before each merge', async () => {
    const { taskHolds, mergeEach } = await load();
    const tasks = ['A', 'B', 'C'].map((id) => ({ id, status: 'review' }));
    const hold = (id: string) => ({ tasks, merge_hold: { tasks: { [id]: { since: '2026-12-24T10:00:00.000Z', reason: 'asked in chat' } } } });
    expect(taskHolds(hold('A'), ['A', 'B'])).toEqual([{ id: 'A', reason: expect.stringMatching(/asked in chat/) }]);
    expect(taskHolds(hold('A'), ['B'])).toEqual([]); // not ready
    expect(taskHolds({ tasks }, ['A', 'B'])).toEqual([]);
    // The hold on B comes while A is merged.
    let queue: object = { tasks };
    const ran: string[] = [];
    const merge = (id: string) => {
      ran.push(id);
      queue = hold('B');
      return { code: id === 'C' ? 1 : 0 };
    };
    const r = mergeEach(['A', 'B', 'C'], { readQueue: () => queue, merge });
    expect(ran).toEqual(['A', 'C']);
    expect(r).toEqual({ merged: [{ id: 'A', ok: true }], held: [expect.stringMatching(/^HELD B: held back from automatic merge .*asked in chat/)], errors: ['merge C exited 1'] });
  });

  it('MERGE-BUSY-REST-1: a run in the task\'s work folder is asked for before each merge, and holds that task only', async () => {
    const { mergeEach } = await load();
    const tasks = ['A', 'B', 'C'].map((id) => ({ id, status: 'review' }));
    const ran: string[] = [];
    // The run in B's folder starts while A is merged.
    const busy = (_queue: object, id: string) => (id === 'B' && ran.includes('A') ? { id, reason: 'run heavy-x1 still uses its worktree' } : null);
    const r = mergeEach(['A', 'B', 'C'], { readQueue: () => ({ tasks }), merge: (id: string) => ({ code: ran.push(id) && 0 }), busy });
    expect(ran).toEqual(['A', 'C']);
    expect(r).toEqual({ merged: [{ id: 'A', ok: true }, { id: 'C', ok: true }], held: ['HELD B: run heavy-x1 still uses its worktree'], errors: [] });
  });

  it('FAULT-HOLD-1: a task the owner holds is never a merge candidate, and a hold or park set while the tick merges is read before each merge', async () => {
    const { mergeEach } = await load();
    const free = { id: 'A', status: 'review' };
    const hold = { reason: 'wait for the owner', from: '2026-12-24T10:00:00.000Z' };
    const parked = { by: 'auto-unblock', at: '2026-12-24T11:00:00.000Z', reason: 'waits: gate-red' };
    expect(SUP.findReadyToMerge({ tasks: [free, { id: 'B', status: 'review', hold }] })).toEqual(['A']);
    // The hold on B and the park on C come while A is merged.
    let queue: object = { tasks: [free, { id: 'B', status: 'review' }, { id: 'C', status: 'review' }] };
    expect(SUP.findReadyToMerge(queue)).toEqual(['A', 'B', 'C']);
    const ran: string[] = [];
    const merge = (id: string) => {
      ran.push(id);
      queue = { tasks: [free, { id: 'B', status: 'review', hold }, { id: 'C', status: 'review', parked }] };
      return { code: 0 };
    };
    const r = mergeEach(['A', 'B', 'C'], { readQueue: () => queue, merge });
    expect(ran).toEqual(['A']);
    expect(r.held).toEqual([
      expect.stringMatching(/^HELD B: held by the owner since 2026-12-24 10:00 UTC: wait for the owner; skipped by auto-merge until .* pulse-check --unhold B$/),
      expect.stringMatching(/^HELD C: held in review by auto-unblock since 2026-12-24 11:00 UTC: waits: gate-red; skipped by auto-merge until .* continue C$/),
    ]);
  });

  it('red first: every review task that is no merge candidate has a reason, also a partial, a blocked and an asked one', async () => {
    const { taskHolds, mergeEach } = await load();
    const queue = {
      question: { 'Q-DONE': { text: 'Ship it?', track: 'OK' }, 'Q-TRACK': { text: 'Which one?', track: 'TRACK-ASK' } },
      resolved: ['Q-DONE'],
      tasks: [
        { id: 'OK', status: 'review', waiting_on: ['Q-DONE'], merge_waiting_on: ['Q-DONE'], blocks: [{ code: 'gate-red', from: 'x', to: 'y' }] },
        { id: 'PARTIAL', status: 'review', delivered_partial: true },
        { id: 'BLOCKED', status: 'review', blocks: [{ code: 'gate-red', from: '2026-12-08T10:00:00Z', note: 'lint is red' }] },
        { id: 'MERGE-ASK', status: 'review', merge_waiting_on: ['Q-OPEN'] },
        { id: 'ASK', status: 'review', waiting_on: ['Q-OPEN', 'Q-DONE'], merge_waiting_on: ['Q-OPEN'] },
        { id: 'HOLD', status: 'review', hold: { reason: 'wait' }, delivered_partial: true },
        { id: 'TRACK-ASK', status: 'review' },
      ],
    };
    const ids = queue.tasks.map((o) => o.id);
    const held = taskHolds(queue, ids);
    expect(held).toEqual([
      { id: 'PARTIAL', reason: expect.stringMatching(/^delivered PARTIAL; skipped by auto-merge until .* resume PARTIAL /) },
      { id: 'BLOCKED', reason: expect.stringMatching(/^open blocker gate-red \(lint is red\); .* unblock BLOCKED$/) },
      { id: 'MERGE-ASK', reason: expect.stringMatching(/^waits for the owner's answer to Q-OPEN; .* resolve Q-OPEN --answer/) },
      { id: 'ASK', reason: expect.stringMatching(/^waits for the owner's answer to Q-OPEN; /) },
      { id: 'HOLD', reason: expect.stringMatching(/^held by the owner: wait/) },
      { id: 'TRACK-ASK', reason: expect.stringMatching(/^waits for the owner's answer to Q-TRACK; .* resolve Q-TRACK --answer/) },
    ]);
    expect(ids.filter((id) => !held.some((h: { id: string }) => h.id === id))).toEqual(SUP.findReadyToMerge(queue));
    // A blocker that comes while the tick merges is seen before the merge too.
    const r = mergeEach(['BLOCKED'], { readQueue: () => queue, merge: () => ({ code: 0 }) });
    expect(r).toEqual({ merged: [], held: [expect.stringMatching(/^HELD BLOCKED: open blocker gate-red/)], errors: [] });
  });

  it('the HELD line of a blocker names its own step: the answer for an owner block, a fix round for a secret, unblock for the rest', async () => {
    const { taskHolds } = await load();
    const from = '2026-12-24T10:00:00.000Z';
    const at = (id: string, block: object, more: object = {}) => ({ id, status: 'review', blocks: [{ from, ...block }], ...more });
    const tasks = [
      at('BOTH', { code: 'owner-question' }, { waiting_on: ['Q-OLD', 'Q1'] }),
      at('TRACK', { code: 'track-question', registered: ['Q-OLD', 'Q2'] }),
      at('FREE', { code: 'track-question', registered: ['Q-OLD'], unfilled: 1 }),
      at('HAND', { code: 'owner-question' }), // set by hand, no question: resume would leave it open
      at('SECRET', { code: 'secret-found', note: 'lib/a.ts:3' }, { waiting_on: ['Q1'] }),
      at('RED', { code: 'gate-red' }, { waiting_on: ['Q1'] }),
    ];
    const steps = taskHolds({ resolved: ['Q-OLD'], tasks }, tasks.map((o) => o.id)).map((h: { reason: string }) => h.reason);
    expect(steps).toEqual([
      expect.stringMatching(/^open blocker owner-question; .* resolve Q1 --answer "\.\.\."$/),
      expect.stringMatching(/^open blocker track-question; .* resolve Q2 --answer "\.\.\."$/),
      expect.stringMatching(/^open blocker track-question; .* resume FREE --reason context --answer "\.\.\."$/),
      expect.stringMatching(/^open blocker owner-question; .* unblock HAND$/),
      expect.stringMatching(/^open blocker secret-found \(lib\/a\.ts:3\); .* resume SECRET --reason fix$/),
      expect.stringMatching(/^open blocker gate-red; .* unblock RED$/),
    ]);
  });

  it('a task any launcher started is held, whatever the config says now, and only tracks.autoMerge lets it through', async () => {
    const { launchedHeld } = await load();
    const at = '2026-12-23T12:00:00.000Z';
    const tasks = [
      { id: 'OWN-PROGRAM', attempts: [{ launched: { at, mode: 'local' } }] },
      { id: 'EARLIER-ROUND', attempts: [{ launched: { at, mode: 'local' } }, { state: 'ended' }] }, // the last round ran in chat
      { id: 'IN-CHAT', attempts: [{ state: 'ended' }] },
      { id: 'NO-ATTEMPT' },
      { id: 'NOT-READY', attempts: [{ launched: { at, mode: 'local' } }] },
      // cloud send makes no attempt, and a launcher that timed out leaves only launch-failed: the task has the mark.
      { id: 'CLOUD', launcher_started: { at, mode: 'cloud' } },
      { id: 'TIMED-OUT', attempts: [{ state: 'ended', outcome: 'launch-failed' }], launcher_started: { at, mode: 'local' } },
      { id: 'NEVER-RAN', attempts: [{ state: 'ended', outcome: 'launch-failed' }] },
    ];
    const ids = ['OWN-PROGRAM', 'EARLIER-ROUND', 'IN-CHAT', 'NO-ATTEMPT', 'CLOUD', 'TIMED-OUT', 'NEVER-RAN'];
    for (const config of [{}, { tracks: { autoMerge: 'on' } }, { pluginDecides: { order: 'mine' } }]) expect(launchedHeld(config, tasks, ids)).toEqual(['OWN-PROGRAM', 'EARLIER-ROUND', 'CLOUD', 'TIMED-OUT']);
    expect(launchedHeld({ tracks: { autoMerge: true } }, tasks, ids)).toEqual([]);
  });
});

/**
 * AM-1b: the CLI itself, not only autoMergeRefusal: `run --once --auto-merge --dry-run` against a temporary queue and repo
 * with tracks.launch set. Proves the die(refusal, 1) wiring in cmdRunOnce (cli/runOnce.mjs, `if (refusal) die(...)`).
 * Not covered (AM-1 review L2): the `launcher.command` setting and `supervise --auto-merge` on the parked
 * feat/extension-seams branch; autoMergeRefusal reads only tracks.launch, so that branch needs its own refusal.
 */
function tick(
  tracks: object,
  { args: argsFor = null, drain = null, more = [], extra = {}, scratch = true, branch = null, busyTree = false }: { args?: string[] | null; drain?: object | null; more?: object[]; extra?: object; scratch?: boolean; branch?: string | null; busyTree?: boolean } = {},
) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runonce-am-')));
  temps.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const gitEnv = cleanEnvNoGit();
  const git = (args: string[]) => execFileSync('git', ['-C', repo, ...GIT_ID, ...args], { env: gitEnv, stdio: 'ignore', timeout: 30_000 });
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
  git(['add', 'README.md']);
  git(['commit', '-q', '-m', 'init']);
  if (branch) {
    // A delivered branch: one commit with a.txt.
    git(['switch', '-q', '-c', branch]);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(['add', 'a.txt']);
    git(['commit', '-q', '-m', 'feat: a']);
    git(['switch', '-q', 'main']);
  }
  if (branch && busyTree) {
    // The branch's worktree, and a live run (this test's own process) that was started in it.
    const tree = path.join(folder, 'tree');
    git(['worktree', 'add', '-q', tree, branch]);
    fs.mkdirSync(path.join(folder, 'runs'));
    fs.writeFileSync(path.join(folder, 'runs', 'heavy-x1.json'), JSON.stringify({ id: 'heavy-x1', command: 'heavy', args: ['--now', '--', 'npx vitest run'], keyCwd: tree, cwd: tree, startedAt: new Date().toISOString(), hardSec: 600 }));
    fs.writeFileSync(path.join(folder, 'runs', 'heavy-x1.pid'), String(process.pid));
  }
  const queue = {
    tasks: [{ id: 'LAUNCHED-K', title: 'Launched', domain: 'core', class: 'K', status: 'review', branch: 'queue/LAUNCHED-K', waiting_on: [], attempts: [{ id: 'a1', launched: { mode: 'local' } }] }, ...more],
    question: {},
    resolved: [],
    resolutions: {},
    limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 },
    ...(drain ? { drain } : {}),
    ...extra,
  };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify(queue, null, 2));
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off', tracks }));
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    TZ: 'UTC',
  });
  const args = [QUEUE_MJS, 'run', '--once', ...(argsFor ?? ['--auto-merge', '--dry-run', '--json']), ...(scratch ? ['--scratchpad', path.join(folder, 'scratch')] : [])];
  return new Promise<{ code: number | null; out: string; folder: string }>((resolve) => {
    execFile(process.execPath, args, { cwd: repo, env, timeout: 90_000, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      resolve({ code, out: `${stdout ?? ''}\n${stderr ?? ''}`, folder });
    });
  });
}

describe('the counts of the pulse and the status bar', () => {
  // cli/context.mjs reads its folders at import, so the status bar's file and the pulse run in one child process.
  it('FAULT-PLAN-1: the status bar, the FOR THE OWNER line and the stall counter leave a hidden checkpoint out, and have it once its stage is done', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-checkpoint-'));
    try {
      const stage = (id: string, more: object = {}) => ({ id, title: id, domain: 'other', class: 'K', status: 'waiting', mission: 'text', ...more });
      seedQueue(root, {
        tasks: [stage('EX-1'), stage('EX-2'), stage('EX-3', { waiting_on: ['CP-EX'] })],
        extra: { question: { 'CP-EX': { type: 'condition', text: 'Continue?', after: ['EX-1', 'EX-2'] } } },
      });
      const cli = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/cli');
      const from = (f: string) => JSON.stringify(pathToFileURL(path.join(cli, f)).href);
      const child = `
        const fs = await import('node:fs');
        const path = await import('node:path');
        const C = await import(${from('context.mjs')});
        const { ownerLine } = await import(${from('pulse/format.mjs')});
        const { stallItems } = await import(${from('pulse/act.mjs')});
        const stall = (q) => {
          stallItems(q, [], { startState: { slotsFree: 0, startIds: [] }, found: [], keep: [], goneList: [], waitingIds: new Set(), entries: [] });
          return JSON.parse(fs.readFileSync(path.join(C.FOLDER, 'stall-fingerprint.json'), 'utf8')).fp;
        };
        const look = (change) => {
          C.edit((q) => { change(q); });
          const q = C.read();
          return { bar: JSON.parse(fs.readFileSync(C.COUNTS_FILE, 'utf8')).owner, line: ownerLine(q, []), fp: stall(q), none: stall({ ...q, question: {} }) };
        };
        const hidden = look((q) => { q.note = 'x'; });
        const open = look((q) => { for (const o of q.tasks) if (['EX-1', 'EX-2'].includes(o.id)) o.status = 'done'; });
        console.log(JSON.stringify({ hidden, open }));
      `;
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', child], {
        cwd: root,
        env: cleanEnvNoGit({ QUEUE_ROOT: root, QUEUE_FOLDER: root, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl') }),
        encoding: 'utf8',
        timeout: 60_000,
        windowsHide: true,
      });
      const { hidden, open } = JSON.parse(out.trim().split('\n').pop() as string);
      expect(hidden).toMatchObject({ bar: 0, line: null });
      expect(hidden.fp).toBe(hidden.none);
      expect(open.bar).toBe(1);
      expect(open.line).toMatch(/^FOR THE OWNER: 1 open question\(s\)/);
      expect(open.fp).not.toBe(open.none);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 90_000);
});

describe('run --once --auto-merge --dry-run through the CLI (AM-1b)', { concurrent: true, timeout: 120_000 }, () => {
  const launch = { launch: [process.execPath, '-e', '0'], launchRoles: ['track'] };

  it('tracks.autoMerge off (default, false or not exactly true): exit 1 with the STOP line, and no tick ran', async () => {
    for (const tracks of [launch, { ...launch, autoMerge: false }]) {
      const r = await tick(tracks);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(/STOP: .* run --once --auto-merge is refused while tracks\.launch is on/);
      expect(r.out).not.toContain('"schema": "ravenseat.runOnce.v1"');
      expect(fs.existsSync(path.join(r.folder, SUP.LOCK_FILE))).toBe(false);
    }
  });

  it('tracks.autoMerge on: no STOP; the dry-run tick lists the launched review task as a merge and exits with a tick code', async () => {
    const r = await tick({ ...launch, autoMerge: true });
    expect(r.out).not.toContain('STOP:');
    expect([0, 3, 14], r.out).toContain(r.code);
    const summary = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
    expect(summary.schema).toBe('ravenseat.runOnce.v1');
    expect(summary.merged).toEqual([{ id: 'LAUNCHED-K', dryRun: true }]);
    expect(fs.existsSync(path.join(r.folder, SUP.LOCK_FILE))).toBe(false);
  });

  it('no launcher any more: the task one started is held with a line, and the in-chat one is merged (PLUGIN-DECIDE-2)', async () => {
    const inChat = (id: string) => ({ id, title: id, domain: 'other', class: 'K', status: 'review', branch: `queue/${id}`, waiting_on: [], attempts: [{ id: 'a1' }] });
    // MERGE-HOLD-TASK-1: a hold on one task (pause --merges --task) holds that one only.
    const extra = { merge_hold: { tasks: { 'ASKED-K': { since: '2026-12-24T10:00:00.000Z', reason: 'asked in chat' } } } };
    const r = await tick({}, { more: [inChat('IN-CHAT-K'), inChat('ASKED-K')], extra });
    const summary = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
    expect(summary.merged).toEqual([{ id: 'IN-CHAT-K', dryRun: true }]);
    expect(summary.held).toEqual([expect.stringMatching(/^HELD ASKED-K: held back from automatic merge .*asked in chat/), expect.stringMatching(/^HELD LAUNCHED-K: a launcher started it, .*tracks\.autoMerge/)]);
  });

  it('MERGE-BUSY-REST-1: while a test runs in the task\'s work folder the tick does not merge it, also without --dry-run, and says why', async () => {
    const review = (id: string) => ({ id, title: id, domain: 'other', class: 'K', status: 'review', branch: `queue/${id}`, waiting_on: [], attempts: [{ id: 'a1' }] });
    for (const dry of [['--dry-run'], []]) {
      const more = dry.length ? [review('BUSY-K'), review('FREE-K')] : [review('BUSY-K')];
      const r = await tick({}, { args: ['--auto-merge', '--no-launch', '--json', ...dry], more, branch: 'queue/BUSY-K', busyTree: true });
      const summary = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
      expect(summary.merged, r.out).toEqual(dry.length ? [{ id: 'FREE-K', dryRun: true }] : []);
      expect(summary.errors).toEqual([]);
      expect(summary.held).toContain('HELD BUSY-K: run heavy-x1 still uses its worktree; merged by a later tick after the run has ended');
      expect(fs.existsSync(path.join(r.folder, 'tree', 'a.txt'))).toBe(true);
    }
  });

  it('FAULT-HOLD-1: a held or parked review task is not merged, and each gets exactly one HELD line with its reason', async () => {
    const at = '2026-12-24T10:00:00.000Z';
    const review = (id: string, more: object = {}) => ({ id, title: id, domain: 'other', class: 'K', status: 'review', branch: `queue/${id}`, waiting_on: [], attempts: [{ id: 'a1' }], ...more });
    const more = [
      review('FREE-K'),
      review('HOLD-K', { hold: { reason: 'the owner looks first', from: at } }),
      review('AUTO-K', { parked: { by: 'auto-unblock', at, reason: 'waits: gate-red' } }),
      review('PARK-K', { parked: { by: 'owner', at, reason: 'low value' } }),
      // Held twice, and started by a launcher: still one line.
      review('BOTH-K', { hold: { reason: 'the owner looks first', from: at }, attempts: [{ id: 'a1', launched: { mode: 'local' } }] }),
      review('PARTIAL-K', { delivered_partial: true }),
      // HOLD-ANSWER-1: the owner answered "Change it" and "Merge it".
      review('CHANGE-K', { merge_waiting_on: ['Q-CHANGE'], attempts: [{ id: 'a1', delivered_sha: 'a'.repeat(40) }] }),
      review('YES-K', { merge_waiting_on: ['Q-YES'] }),
    ];
    const card = { type: 'question', text: 'Merge it?', choices: ['Merge it', 'Change it'] };
    const extra = {
      merge_hold: { tasks: { 'BOTH-K': { since: at, reason: 'asked in chat' } } },
      question: { 'Q-CHANGE': card, 'Q-YES': card },
      resolved: ['Q-CHANGE', 'Q-YES'],
      resolutions: { 'Q-CHANGE': { time: at, answer: 'Change it', by: 'owner', tips: { 'CHANGE-K': 'a'.repeat(40) } }, 'Q-YES': { time: at, answer: 'Merge it', by: 'owner' } },
    };
    const r = await tick({}, { more, extra });
    const summary = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
    expect(summary.merged).toEqual([{ id: 'FREE-K', dryRun: true }, { id: 'YES-K', dryRun: true }]);
    expect(summary.held).toEqual([
      expect.stringMatching(/^HELD HOLD-K: held by the owner .*the owner looks first/),
      expect.stringMatching(/^HELD AUTO-K: held in review by auto-unblock .*waits: gate-red/),
      expect.stringMatching(/^HELD PARK-K: held in review by owner .*low value; skipped by auto-merge until .* continue PARK-K$/),
      expect.stringMatching(/^HELD BOTH-K: held by the owner /),
      expect.stringMatching(/^HELD PARTIAL-K: delivered PARTIAL; /),
      expect.stringMatching(/^HELD CHANGE-K: .*"Change it".*fix round/),
      expect.stringMatching(/^HELD LAUNCHED-K: a launcher started it/),
    ]);
  });

  it('FAULT-PLAN-1: only a hidden checkpoint left: the tick does not exit 14, and it does once the stage is done', async () => {
    const waiting = (id: string, more: object) => ({ id, title: id, domain: 'other', class: 'K', status: 'waiting', waiting_on: [], ...more });
    const hold = { reason: 'the owner looks first', from: '2026-12-24T10:00:00.000Z' };
    const extra = (stage: string) => ({
      tasks: [waiting('STAGE-K', { hold, status: stage }), waiting('REST-K', { waiting_on: ['CP-STAGE-K'] })],
      question: { 'CP-STAGE-K': { type: 'condition', text: 'Continue?', after: ['STAGE-K'] } },
    });
    const run = async (stage: string) => {
      const r = await tick({}, { args: ['--no-launch', '--json'], extra: extra(stage) });
      return { code: r.code, waits: JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)).waiting_on_owner };
    };
    expect(await run('waiting')).toEqual({ code: 0, waits: [] });
    expect(await run('done')).toEqual({ code: 14, waits: ['CP-STAGE-K'] });
  });

  it('RUNONCE-FOLDER-1: without --scratchpad fill gets none, so a restarted task keeps its saved folder; a named one is passed on', async () => {
    const own = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runonce-own-')));
    temps.push(own);
    const task = { id: 'AGAIN-K', title: 'Again', domain: 'other', class: 'K', status: 'waiting', mission: 'Text.', value: 5, waiting_on: [], depends_on: [], owned_files: ['a.txt'], scratchpad: own };
    const run = async (scratch: boolean) => {
      const r = await tick({}, { args: ['--no-launch', '--json'], extra: { tasks: [task] }, scratch });
      const queue = JSON.parse(fs.readFileSync(path.join(r.folder, 'queue.json'), 'utf8'));
      const again = queue.tasks.find((o: { id: string }) => o.id === 'AGAIN-K');
      expect(again.status, r.out).toBe('running');
      return { r, saved: path.resolve(again.scratchpad) };
    };
    const plain = await run(false);
    expect(plain.saved).toBe(own);
    expect(fs.existsSync(path.join(own, 'prompt-AGAIN-K.md'))).toBe(true);
    expect(fs.existsSync(path.join(plain.r.folder, 'run-once'))).toBe(false);
    const named = await run(true);
    expect(named.saved).toBe(path.join(named.r.folder, 'scratch'));
    expect(fs.existsSync(path.join(named.r.folder, 'scratch', 'prompt-AGAIN-K.md'))).toBe(true);
  });

  it('RUNONCE-FOLDER-1: without --scratchpad receive gets none, so the review package goes in the task\'s saved folder', async () => {
    const own = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runonce-own-')));
    temps.push(own);
    fs.mkdirSync(path.join(own, 'DONE-K'));
    fs.writeFileSync(path.join(own, 'DONE-K', 'track-result.md'), 'RESULT status=DONE branch=queue/DONE-K head=abc1234 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\n');
    const task = { id: 'DONE-K', title: 'Done', domain: 'other', class: 'K', status: 'running', mission: 'Text.', value: 5, waiting_on: [], depends_on: [], owned_files: ['a.txt'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/DONE-K', scratchpad: own };
    const r = await tick({}, { args: ['--no-launch', '--json'], extra: { tasks: [task] }, scratch: false, branch: 'queue/DONE-K' });
    const summary = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1));
    expect(summary.received, r.out).toEqual([{ id: 'DONE-K', ok: true }]);
    const queue = JSON.parse(fs.readFileSync(path.join(r.folder, 'queue.json'), 'utf8'));
    expect(path.resolve(queue.tasks[0].scratchpad)).toBe(own);
    expect(fs.existsSync(path.join(own, 'rev-DONE-K'))).toBe(true);
    expect(fs.existsSync(path.join(r.folder, 'run-once'))).toBe(false);
  });

  // KS-S7-REST-1 (STALL-1 review L1): run --once itself on a drained queue, not stopped earlier by the stale path.
  it('a drained queue: the tick runs, fills nothing and prints the drain line', async () => {
    const drain = { since: '2026-12-16T10:00:00.000Z', reason: 'owner away' };
    const r = await tick({}, { args: ['--no-launch'], drain });
    expect(r.out).toMatch(/RUN --once: received 0, merged 0, filled 0/);
    expect(r.out).toContain('Queue drained since 2026-12-16 10:00 UTC (owner away)');
    expect(r.out).toContain('No fill this tick.');
    expect(r.out).not.toMatch(/FILLED \d+ track/);
    const json = await tick({}, { args: ['--no-launch', '--json'], drain });
    const summary = JSON.parse(json.out.slice(json.out.indexOf('{'), json.out.lastIndexOf('}') + 1));
    expect(summary).toMatchObject({ drained: true, filled: 0 });
    // Without the drain the same tick reaches fill (the step the drain skips).
    const open = await tick({}, { args: ['--no-launch', '--json'] });
    const free = JSON.parse(open.out.slice(open.out.indexOf('{'), open.out.lastIndexOf('}') + 1));
    expect(free.drained).toBe(false);
  });
});

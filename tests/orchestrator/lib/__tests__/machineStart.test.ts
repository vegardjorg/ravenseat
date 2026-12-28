// =============================================================
// machineStart.test.ts: `ravenseat start <id> --machine <name>` (MACH-START-1): one task goes to another machine through the
// plugin `machines`, and every other start stays as it was.
//
// The rules: which start goes where (plan), the launch file, the marks on the attempt, the task field and the mission text.
// What the real start, fill and resume leave in the queue is in __tests__/queueAttempt-compat.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
type Row = Record<string, unknown>;
type Planned = { d: Row; cfg: Row };
const CLN = require('../../../../plugin/scripts/orchestrator/lib/clientLaunch.js') as {
  plan: (d: Row[], cfg: Row, o?: Row) => { launch: Planned[]; agent: Row[]; held: Row[] };
  applyLaunchFailed: (t: Row, o: Row) => Row;
  markMachine: (attempts: Row[], o: Row) => Row[];
  launchFacts: (payload: Row, res: Row) => Row;
};
const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js') as { buildLaunchPayload: (d: Row, o?: Row) => Row };
const CLOUD = require('../../../../plugin/scripts/orchestrator/lib/logic/cloud.js') as {
  machinePackage: (o: Row, queue: Row, v: Row) => string;
  cloudPackage: (o: Row, queue: Row, v: Row) => string;
};
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js') as { dropQueueOwned: (t: Row) => string[]; queueOwned: (rule: string) => string[]; KNOWN: string[] };

const NOW = '2026-12-27T10:00:00.000Z';
const descriptor = (id: string, over: Row = {}): Row => ({ task_id: id, track_id: id, attempt_id: 'a1', client: 'claude', class: 'K', ...over });

describe('which start goes to the other machine', () => {
  it('in one launch with two tasks, the one with machine goes to the plugin and the other keeps its agent line', () => {
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], { tracks: { launch: null } }, { hostId: 'claude' });
    expect(got.launch.map((x) => x.d.task_id)).toEqual(['A']);
    expect(got.agent.map((d) => d.task_id)).toEqual(['B']);
    expect(got.launch[0]!.cfg).toMatchObject({ pluginDecides: { launch: 'machines' }, tracks: { launch: null, launchRoles: ['track'] } });
  });

  it("a launcher of the user's own keeps the other task and never gets the one with machine", () => {
    const cfg = { tracks: { launch: ['node', 'own.js'], launchRoles: ['track'] }, pluginDecides: { order: 'mine' } };
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], cfg, { hostId: 'claude' });
    expect(got.launch.map((x) => (x.cfg.tracks as Row).launch)).toEqual([null, ['node', 'own.js']]);
    expect(got.launch[0]!.cfg.pluginDecides).toEqual({ order: 'mine', launch: 'machines' });
    expect(got.launch[1]!.cfg).toBe(cfg);
  });

  it('--no-launch holds the task with machine and gives it no agent line', () => {
    const got = CLN.plan([descriptor('A', { machine: 'mac-mini' }), descriptor('B')], {}, { noLaunch: true, hostId: 'claude' });
    expect(got.held.map((d) => d.task_id)).toEqual(['A']);
    expect(got.agent.map((d) => d.task_id)).toEqual(['B']);
  });

  it('the launch file and the launch record name the machine, and have no such field without one', () => {
    const away = TL.buildLaunchPayload(descriptor('A', { machine: 'mac-mini' }));
    const here = TL.buildLaunchPayload(descriptor('A'));
    expect(away).toMatchObject({ machine: 'mac-mini' });
    expect(here).not.toHaveProperty('machine');
    expect(CLN.launchFacts(away, {})).toMatchObject({ machine: 'mac-mini' });
    expect(CLN.launchFacts(here, {})).not.toHaveProperty('machine');
  });
});

describe('many tasks for another machine (MACH-MANY-3)', () => {
  it('50 tasks of one domain can all be sent with maxPerDomain 1, and local starts in that domain go on', () => {
    const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js') as { selectNext: (q: Row, now: number, o?: Row) => Row[] };
    const waiting = (id: string, over: Row = {}): Row => ({ id, title: id, domain: 'core', class: 'K', status: 'waiting', mission: 'm', value: 5, owned_files: [`src/${id}.js`], ...over });
    const sent = Array.from({ length: 50 }, (_x, i) => waiting(`M${i}`, { machine: 'box1' }));
    const next = (tasks: Row[]) => SEL.selectNext({ tasks, limits: { maxConcurrent: 2, maxPerDomain: 1, maxDPlus: 1, maxDb: 1, maxReview: 5 }, resolved: [] }, Date.parse(NOW)).map((x) => x.id);
    expect(next([...sent, waiting('L1'), waiting('L2')]).sort()).toEqual([...sent.map((x) => x.id), 'L1'].sort());
    const running = sent.map((x) => ({ ...x, status: 'running', started: NOW }));
    expect(next([...running, waiting('L1'), waiting('L2')])).toEqual(['L1']);
  });
});

describe('the marks on the task', () => {
  it('the name goes on its own attempt before the launch, and comes off again', () => {
    const attempts = [{ id: 'a1', state: 'ended' }, { id: 'a2', state: 'reserved' }];
    const marked = CLN.markMachine(attempts, { attemptId: 'a2', machine: 'mac-mini', now: NOW });
    expect(marked).toEqual([attempts[0], { id: 'a2', state: 'reserved', launched: { at: NOW, mode: 'local', role: 'track', machine: 'mac-mini' } }]);
    expect(CLN.markMachine(marked, { attemptId: 'a2' })).toEqual(attempts);
  });

  it('a start that failed takes machine off the task, and leaves the name of a launch nobody knows the end of on its attempt', () => {
    const launched = { at: NOW, machine: 'mac-mini' };
    const t = { id: 'A', status: 'running', started: 'x', machine: 'mac-mini', attempts: [{ id: 'a1', state: 'reserved', launched }] };
    expect(CLN.applyLaunchFailed(t, { attemptId: 'a1', now: NOW })).toEqual({ id: 'A', status: 'waiting', attempts: [{ id: 'a1', state: 'ended', ended: NOW, outcome: 'launch-failed', launched }] });
  });

  it('add drops the task field, and edit leaves it out', () => {
    expect(TF.KNOWN).toContain('machine');
    expect(TF.dropQueueOwned({ id: 'A', machine: 'mac-mini' })).toEqual(['machine']);
    expect(TF.queueOwned('command')).toContain('machine');
  });
});

describe('the mission for the other machine', () => {
  const root = 'C:\\work\\shop';
  const base: Row = { id: 'A', title: 'Task A', class: 'K', status: 'running', owned_files: ['src/A.ts'] };
  const o: Row = { ...base, acceptance: ['The page loads'], done_when: 'npx vitest run a.test.ts', bonus: [{ time: 't', text: 'Keep the name.' }], waiting_on: ['Q-1'] };
  const part: Row = { ...base, id: 'P', title: 'Task P', status: 'cancelled', folded_into: 'A', fold: { into: 'A', part: 'A.2' }, mission: 'The part text.' };
  const queue: Row = { tasks: [o, part], resolved: ['Q-1'], question: {}, resolutions: { 'Q-1': { answer: 'Yes', by: 'owner', time: NOW } } };
  const text = `Read ${root}\\docs\\a.md and C:/work/shop/src/b.ts first, in ${root}.`;

  it('has no path on main, no push line and no ravenseat command', () => {
    const got = CLOUD.machinePackage(o, queue, { text, roots: [root] });
    expect(got).not.toMatch(/C:[\\/]+work/i);
    expect(got).toContain('Read docs\\a.md and src/b.ts first, in the project folder.');
    expect(got).not.toMatch(/\bravenseat [a-z]/);
    expect(got).not.toMatch(/git push|git fetch|git checkout|CLOUD-|before push|push (only|it|that|the)|track-result/i);
    expect(got).toContain('Nothing is pushed');
    expect(got).toContain('RVS_REPORT_FILE');
    expect(got).toMatch(/RESULT status=DONE\|PARTIAL/);
    for (const kept of ['The page loads', 'npx vitest run a.test.ts', 'Keep the name.', '"Yes"']) expect(got).toContain(kept);
  });

  it('takes a folded part along, with no ravenseat command in its lines', () => {
    const got = CLOUD.machinePackage(o, queue, { text, roots: [root] });
    expect(got).toContain('The part text.');
    expect(got).toContain('becomes a waiting task');
  });

  it('a path that only looks like the project folder stays', () => {
    const got = CLOUD.machinePackage(base, queue, { text: 'See /srv/app/a.ts, /srv/app-old/b.ts and src/srv/app/c.ts.', roots: ['/srv/app'] });
    expect(got).toContain('See a.ts, /srv/app-old/b.ts and src/srv/app/c.ts.');
  });

  it('leaves the cloud package as it was', () => {
    const got = CLOUD.cloudPackage(o, queue, { text });
    for (const line of ['Push only branch queue/A to origin', 'and at the end, before push, whatever checks the project has. Ravenseat is not installed in this session', 'stop with CLOUD-STOP and say what is needed', 'CLOUD-DONE A', '`ravenseat edit` refuses'])
      expect(got).toContain(line);
  });
});

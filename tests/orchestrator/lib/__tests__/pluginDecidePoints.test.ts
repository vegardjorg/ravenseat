// =============================================================
// pluginDecidePoints.test.ts: a plugin chooses model, effort and reviewers, and starts the tracks (PLUGIN-DECIDE-2).
//
// Locks: (1) the model a plugin chose is stored on the task, so the start and a fix round use it; what the user set on the
// task stays; (2) reviewers are added and removed after the standard list, an unknown or unapproved one gives the whole
// standard list, and a delivery without reviewers never counts as reviewed; (3) a plugin is the tracks.launch command, and a
// launcher that fails puts the task back; (4) a plugin that is off, paused, not picked or without the decide power changes
// none of the four. Unit level: temp folders and a stubbed run. The real commands: __tests__/queueAttempt.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const PD = require(path.join(LIB, 'pluginDecide.js'));
const PA = require(path.join(LIB, 'pluginActions.js'));
const MR = require(path.join(LIB, 'modelRouting.js'));
const TL = require(path.join(LIB, 'trackLauncher.js'));
const CLN = require(path.join(LIB, 'clientLaunch.js'));
const HELP = require(path.join(LIB, 'queueHelpers.js'));
const CONTROLS = require(path.join(LIB, 'controls.js'));
const TF = require(path.join(LIB, 'taskFields.js'));
const { infoView } = require(path.join(LIB, 'logic', 'monitor.js'));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const AT = '2026-12-23T12:00:00.000Z';
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const task = (id: string, over: Any = {}) => ({ id, title: `Task ${id}`, domain: 'd', class: 'D', status: 'running', value: 5, content_min: 30, depends_on: [], owned_files: [`src/${id}.ts`], ...over });
const PICKED = { model: 'mine', reviewers: 'mine', launch: 'mine' };

/** A project with the plugin mine, on and picked for the three points; `config` and `manifest` change that. */
function project({ config = {}, manifest = {} }: Any = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-points-')));
  temps.push(root);
  const dir = path.join(root, '.ravenseat', 'hooks', 'mine');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs', '--own'], events: ['after.merge'], needs: ['decide'], ...manifest }));
  fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
  const folder = path.join(root, 'q');
  const runs: Any[] = [];
  const cfg = {
    root,
    hooks: { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/mine/index.mjs'] }] },
    reviewers: { D: ['reviewer', 'reviewer-security'], K: [] },
    pluginDecides: PICKED,
    ...config,
  };
  /** What every call takes; `answer` is what the script prints, or a whole result. */
  const o = (answer: Any = {}, more: Any = {}) => ({
    config: cfg,
    root,
    folder,
    env: {},
    now: () => NOW,
    run: (x: Any) => (runs.push(x), { exit: 0, timedOut: false, durationSec: 1, tail: [], stdout: typeof answer === 'string' ? answer : JSON.stringify(answer), ...more }),
  });
  const pause = () => {
    fs.mkdirSync(path.join(folder, 'plugin-events'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'plugin-events', 'mine.paused'), JSON.stringify({ at: AT, reason: 'too slow' }));
  };
  return { root, folder, cfg, runs, o, pause };
}
const SCRIPT = (root: string) => path.join(root, '.ravenseat', 'hooks', 'mine', 'index.mjs');

/** One start: asked for the tasks that started, then stored under the lock. */
function start(p: Any, tasks: Any[], answer: Any, more: Any = {}) {
  const queue = { tasks, projects: {} };
  const got = PD.chooseModels(queue, tasks.map((t) => t.id), { ...p.o(answer), ...more });
  if (got) PD.storeModels(queue, got, NOW);
  return got;
}
const FOR_A = (choice: Any) => ({ tasks: { A: choice } });

describe('the model and the effort', () => {
  it('a plugin chose are used at the start and in a fix round', () => {
    const p = project();
    const a = task('A');
    const got = start(p, [a], FOR_A({ model: 'haiku', effort: 'low' }));
    expect(got.lines).toEqual(['Model and effort from the plugin mine: A haiku, effort low.']);
    // Every round routes from the task itself: also after the plugin is turned off.
    expect(MR.resolveTaskRouting(a, { byClass: { D: 'opus' } })).toEqual({ model: 'haiku', effort: 'low', explicitEffort: 'low' });
    expect(a).toMatchObject({ plugin_model: { by: 'mine', at: AT, model: 'haiku', effort: 'low' } });
    expect(infoView(a).join('\n')).toContain('model and effort: chosen by the plugin mine (haiku, effort low)');
  });

  it('gets the tasks with the standard choice, and nothing of the queue lock or the environment', () => {
    const p = project({ config: { models: { byClass: { D: 'opus' } } } });
    start(p, [task('A'), task('B', { class: 'K' })], { tasks: {} });
    expect(p.runs).toHaveLength(1);
    expect(p.runs[0]).toMatchObject({ argv: ['node', SCRIPT(p.root), '--own'], cwd: p.root, timeoutSec: 10, env: { RAVENSEAT_HOOK_EVENT: 'decide', RAVENSEAT_PLUGIN: 'mine' } });
    const asked = JSON.parse(p.runs[0].input);
    expect(asked).toMatchObject({ schema: 'ravenseat.decide.v1', point: 'model', efforts: ['low', 'medium', 'high', 'max'] });
    expect(asked.tasks[0]).toMatchObject({ id: 'A', title: 'Task A', class: 'D', client: 'claude', model: 'opus', effort: 'high', models: ['opus', 'sonnet', 'haiku', 'fable'] });
    expect(asked.tasks[1]).toMatchObject({ id: 'B', class: 'K', model: null, effort: 'medium' });
  });

  it('that is unknown gives the standard one and a line, and the other tasks keep theirs', () => {
    const p = project();
    for (const [choice, why] of [
      [{ model: 'gpt-5', effort: 'max' }, 'model "gpt-5" is not one this client takes (opus, sonnet, haiku, fable)'],
      [{ model: 'opus', effort: 'huge' }, 'effort "huge" is not one of low, medium, high, max'],
      [{ model: 'opus --x' }, 'model "opus --x" is not one this client takes (opus, sonnet, haiku, fable)'],
      [{ model: 7 }, 'model "7" is not one this client takes (opus, sonnet, haiku, fable)'],
    ] as const) {
      const [a, b] = [task('A'), task('B')];
      const got = start(p, [a, b], { tasks: { A: choice, B: { model: 'sonnet' } } });
      expect(got.lines[0]).toBe(`Ravenseat's own choice of model and effort is used for A. The plugin mine: ${why}.`);
      expect([a.model, a.effort, a.plugin_model]).toEqual([undefined, undefined, undefined]);
      expect(b).toMatchObject({ model: 'sonnet', plugin_model: { by: 'mine' } });
    }
  });

  it('can be another name when the tracks start in another tool, but never one with spaces', () => {
    const p = project();
    const [a, b] = [task('A'), task('B')];
    const got = start(p, [a, b], { tasks: { A: { model: 'gpt-5' }, B: { model: 'gpt 5' } } }, { launched: true });
    expect(a.model).toBe('gpt-5');
    expect(b.model).toBeUndefined();
    expect(got.lines[0]).toContain('model "gpt 5" is not a model name');
  });

  it('never replaces what the user set on the task', () => {
    const p = project();
    const [a, b] = [task('A', { model: 'opus' }), task('B', { model: 'opus', effort: 'high' })];
    const got = start(p, [a, b], { tasks: { A: { model: 'haiku', effort: 'low' }, B: { model: 'haiku' } } });
    expect(a).toMatchObject({ model: 'opus', effort: 'low', plugin_model: { effort: 'low' } });
    expect(a.plugin_model).not.toHaveProperty('model');
    expect(JSON.parse(p.runs[0].input).tasks.map((t: Any) => t.id)).toEqual(['A']); // B has both already
    expect(b).not.toHaveProperty('plugin_model');
    expect(got.lines.join(' ')).toContain('A effort low');
  });

  it('are in info only while they are still the task\'s: what the user changed since is the user\'s own', () => {
    const p = project();
    const a = task('A');
    start(p, [a], FOR_A({ model: 'haiku', effort: 'low' }));
    const shown = () => PD.choiceLines(a);
    expect(shown()).toEqual(['model and effort: chosen by the plugin mine (haiku, effort low)']);
    a.model = 'opus';
    expect(shown()).toEqual(['model and effort: chosen by the plugin mine (effort low)']);
    delete a.effort;
    expect(shown()).toEqual([]);
  });

  it('of an earlier start are taken out at the next one, also when no plugin is picked any more', () => {
    const p = project();
    const a = task('A');
    start(p, [a], FOR_A({ model: 'haiku', effort: 'low' }));
    p.cfg.pluginDecides = {};
    a.effort = 'max'; // the user changed this one since
    start(p, [a], {});
    expect(p.runs).toHaveLength(1);
    expect(a).not.toHaveProperty('model');
    expect(a).not.toHaveProperty('plugin_model');
    expect(a.effort).toBe('max');
    expect(PD.chooseModels({ tasks: [task('B')] }, ['B'], p.o())).toBeNull(); // no pick and nothing stored: no write
  });

  it('are the standard ones when the plugin is slow, crashes or answers in another shape', () => {
    const p = project();
    for (const [answer, more, why] of [
      ['', { exit: null, timedOut: true }, 'no answer within 10 s'],
      ['', { exit: 3 }, 'it ended with exit 3'],
      ['[]', {}, 'its answer is not one JSON object'],
      [{ model: 'opus' }, {}, 'its answer needs "tasks"'],
      [{ tasks: { A: 'opus' } }, {}, 'its answer needs "tasks"'],
    ] as Any[]) {
      const a = task('A');
      const got = start(p, [a], '', p.o(answer, more));
      expect(got.lines).toEqual([expect.stringContaining(`Ravenseat's own choice of model and effort is used. The plugin mine: ${why}`)]);
      expect(a).not.toHaveProperty('model');
    }
  });

  it('are not asked for inside an answer of a plugin, so a script that runs fill never asks itself', () => {
    const p = project();
    const got = start(p, [task('A')], FOR_A({ model: 'haiku' }), { env: { RAVENSEAT_HOOK_EVENT: 'decide' } });
    expect(p.runs).toEqual([]);
    expect(got.lines[0]).toContain('runs inside an answer of a plugin');
  });
});

const STANDARD = () => [
  { type: 'reviewer', fixed: true, reasons: ['class D'] },
  { type: 'reviewer-security', fixed: true, reasons: ['class D'] },
];
const review = (p: Any, answer: Any, more: Any = {}, list = STANDARD()) => PD.chooseReviewers(task('A'), list, { ...p.o(answer), queue: { tasks: [] }, files: ['src/a.ts'], hashes: null, ...more });
const types = (r: Any) => r.list.map((x: Any) => x.type);
/** The findings of an earlier round, and a report (tracks.mjs reviewReportsFor) on the commit that is merged. */
const EARLIER = ['FINDINGS H=0 M=1 L=0 deferrable=-'];
const TIP = 'a'.repeat(40);
const report = (type: string, over: Any = {}) => ({ type, time: AT, report: { h: 0, m: 0, l: 0 }, bound: { sha: TIP, round: 0 }, ...over });

describe('the reviewers', () => {
  const helpers = { 'reviewer-docs': { enabled: false } };

  it('a plugin adds and removes after the standard list, and the task shows who chose', () => {
    const p = project({ config: { helpers } });
    const r = review(p, { add: ['reviewer-docs'], remove: ['reviewer'] });
    expect(types(r)).toEqual(['reviewer-security', 'reviewer-docs']);
    expect(r.choice).toEqual({ by: 'mine', at: AT, added: ['reviewer-docs'], removed: ['reviewer'] });
    expect(r.lines).toEqual(['Reviewers from the plugin mine: added reviewer-docs; removed reviewer.']);
    expect(JSON.parse(p.runs[0].input)).toMatchObject({ point: 'reviewers', task: { id: 'A', class: 'D' }, reviewers: ['reviewer', 'reviewer-security'], files: ['src/a.ts'], known: ['reviewer', 'reviewer-security', 'reviewer-docs'] });
    expect(infoView(task('A', { review_choice: r.choice })).join('\n')).toContain('reviewers: changed by the plugin mine (added reviewer-docs; removed reviewer)');
  });

  it('a name in both lists stays, and removing one that is not on the list changes nothing', () => {
    const p = project({ config: { helpers } });
    const both = review(p, { add: ['reviewer'], remove: ['reviewer', 'reviewer-security'] });
    expect(types(both)).toEqual(['reviewer']);
    expect(both.choice).toMatchObject({ added: [], removed: ['reviewer-security'] });
    const absent = review(p, { remove: ['reviewer-docs'] });
    expect(types(absent)).toEqual(['reviewer', 'reviewer-security']);
    expect(absent.choice).toBeNull();
  });

  it('a helper that works before the delivery is no reviewer, and the whole answer is dropped', () => {
    const r = review(project({ config: { helpers: { triage: { enabled: true, phase: 'intake' } } } }), { add: ['triage'], remove: ['reviewer'] });
    expect(types(r)).toEqual(['reviewer', 'reviewer-security']);
    expect(r.choice).toBeNull();
    expect(r.lines[0]).toContain('"triage" does not review deliveries');
  });

  it('that is unknown gives the whole standard list and a line, so a wrong name never means less review', () => {
    const p = project({ config: { helpers } });
    for (const answer of [{ add: ['nobody'], remove: ['reviewer'] }, { remove: ['reviewer', 'nobody'] }]) {
      const r = review(p, answer);
      expect(types(r)).toEqual(['reviewer', 'reviewer-security']);
      expect(r.choice).toBeNull();
      expect(r.lines).toEqual(['Ravenseat\'s own choice of reviewers is used. The plugin mine: "nobody" is not a reviewer here.']);
    }
  });

  it('a project agent the user has not approved is never added', () => {
    const p = project({ config: { helpers: { 'my-agent': { source: 'custom', enabled: true, path: '.claude/agents/my-agent.md' } } } });
    const r = review(p, { add: ['my-agent'] });
    expect(types(r)).toEqual(['reviewer', 'reviewer-security']);
    expect(r.lines[0]).toContain('"my-agent" is not approved');
  });

  it('stay the standard ones when the plugin fails, and an answer that changes nothing is no choice', () => {
    const p = project();
    for (const answer of ['junk', {}, { add: 'reviewer' }, { remove: [1] }]) {
      const r = review(p, answer);
      expect(types(r)).toEqual(['reviewer', 'reviewer-security']);
      expect([r.choice, r.lines.length]).toEqual([null, 1]);
    }
    expect(review(p, { add: ['reviewer'], remove: [] })).toMatchObject({ choice: null, lines: [] });
  });

  it('all removed: the task is shown as not reviewed, also when an earlier round had findings', () => {
    const p = project();
    const r = review(p, { remove: ['reviewer', 'reviewer-security'] });
    expect(r.list).toEqual([]);
    const o: Any = task('A', { status: 'review' });
    PD.recordReviewers(o, PD.settleChoice(r.choice, types(r)));
    expect(o.review_choice).toMatchObject({ by: 'mine', none: true });
    expect(o.review_choice).not.toHaveProperty('left');
    expect(infoView(o).join('\n')).toContain('NOT REVIEWED: the plugin mine removed every reviewer: reviewer, reviewer-security');
    expect(PD.noReviewLine(o)).toBe('Class D: no review (the plugin mine removed every reviewer: reviewer, reviewer-security; the task is shown as not reviewed).');
    expect(PD.choiceRemark(o.review_choice)).toBe('plugin mine: removed reviewer, reviewer-security; not reviewed');
    expect(HELP.agentReviewed(o, EARLIER, { tip: TIP, reports: () => [report('reviewer')] })).toBe(false);
    expect(CONTROLS.verification({ quickGates: false, doneCommand: false, reviewed: HELP.agentReviewed(o, EARLIER, { tip: TIP }) })).toEqual({ status: 'unverified', checks: [] });
    // The next delivery without a plugin's choice takes the record away, and the task counts as it did before plugins.
    PD.recordReviewers(o, null);
    expect(o).not.toHaveProperty('review_choice');
    expect(HELP.agentReviewed(o, EARLIER)).toBe(true);
    expect(HELP.agentReviewed(o, [])).toBe(false);
    expect(PD.noReviewLine(o)).toBeNull();
  });

  it('only reviewer-light left: the merge gate waits for nobody, so the task is shown as not reviewed', () => {
    const p = project({ config: { helpers: { 'reviewer-light': { enabled: false } } } });
    const r = review(p, { add: ['reviewer-light'], remove: ['reviewer', 'reviewer-security'] });
    expect(types(r)).toEqual(['reviewer-light']);
    const o: Any = task('A', { status: 'review', review_choice: PD.settleChoice(r.choice, types(r)) });
    expect(o.review_choice).toMatchObject({ none: true, left: ['reviewer-light'] });
    expect(infoView(o).join('\n')).toContain('NOT REVIEWED: the plugin mine left only reviewer-light, which is not a full review');
    // autonomy.js reads "no review (" as "no reviewer to start", and this one is started.
    expect(PD.noReviewLine(o)).toBe('Class D: not reviewed (the plugin mine left only reviewer-light, which is not a full review; the task is shown as not reviewed).');
    expect(HELP.agentReviewed(o, EARLIER, { tip: TIP, reports: () => [report('reviewer-light')] })).toBe(false);
  });

  it('a changed list counts as reviewed only with a whole report on the merged commit from a reviewer the gate waits for', () => {
    const p = project();
    const r = review(p, { remove: ['reviewer'] });
    const o: Any = task('A', { review_choice: PD.settleChoice(r.choice, types(r)) });
    expect(o.review_choice).not.toHaveProperty('none');
    const says = (...reports: Any[]) => HELP.agentReviewed(o, EARLIER, { tip: TIP, reports: () => reports });
    expect(says(report('reviewer-security'))).toBe(true);
    expect(says()).toBe(false);
    expect(says(report('reviewer-security', { bound: { sha: 'b'.repeat(40), round: 0 } }))).toBe(false); // an earlier commit
    expect(says(report('reviewer-security', { bound: null }))).toBe(false);
    expect(says(report('reviewer-security', { incomplete: true }))).toBe(false);
    expect(says(report('reviewer-security', { report: null }))).toBe(false);
    expect(says(report('reviewer-light'))).toBe(false);
    expect(HELP.agentReviewed(o, EARLIER)).toBe(false); // no commit known
  });

  it('a PARTIAL delivery records the choice too, so the findings of an earlier round never count as its review', () => {
    const p = project();
    const o: Any = task('A', { status: 'review' });
    const r = review(p, { remove: ['reviewer', 'reviewer-security'] });
    PD.recordReviewers(o, PD.settleChoice(r.choice, types(r)), { partial: true });
    expect(o.review_choice).toMatchObject({ none: true });
    expect(HELP.agentReviewed(o, EARLIER, { tip: TIP, reports: () => [report('reviewer', { bound: { sha: 'b'.repeat(40), round: 0 } })] })).toBe(false);
    // One without a choice is no review either, so it keeps what is there; a DONE one takes it away.
    PD.recordReviewers(o, null, { partial: true });
    expect(o.review_choice).toMatchObject({ none: true });
    PD.recordReviewers(o, null);
    expect(o).not.toHaveProperty('review_choice');
  });

  it('a reviewer Ravenseat puts back is not shown as removed', () => {
    const p = project();
    const r = review(p, { remove: ['reviewer', 'reviewer-security'] });
    expect(PD.settleChoice(r.choice, ['reviewer-security'])).toEqual({ by: 'mine', at: AT, added: [], removed: ['reviewer'] });
    expect(PD.putBackLine(r.choice, ['reviewer-security'])).toMatch(/^Not removed: reviewer-security\. .*the plugin mine says\.$/);
    expect(PD.putBackLine(r.choice, [])).toBeNull();
    // All back: the plugin changed nothing in the end.
    expect(PD.settleChoice(r.choice, ['reviewer', 'reviewer-security'])).toBeNull();
    expect([PD.settleChoice(null, []), PD.putBackLine(null, ['reviewer'])]).toEqual([null, null]);
  });

  it('a name in both lists stays, and removing one that is not on the list changes nothing', () => {
    const p = project({ config: { helpers } });
    expect(review(p, { add: ['reviewer'], remove: ['reviewer'] })).toMatchObject({ choice: null, lines: [] });
    const r = review(p, { remove: ['reviewer-docs'] });
    expect([types(r), r.choice, r.lines]).toEqual([['reviewer', 'reviewer-security'], null, []]);
  });

  it('is told only names it can use: no agent the user has not approved, and none that works at intake', () => {
    const p = project({
      config: { helpers: { ...helpers, 'my-agent': { source: 'custom', enabled: true, path: '.claude/agents/my-agent.md' }, 'my-intake': { source: 'custom', enabled: true, phase: 'intake', path: '.claude/agents/my-intake.md' } } },
    });
    const r = review(p, { add: ['my-intake'] });
    const { known } = JSON.parse(p.runs[0].input);
    expect(known).toEqual(expect.arrayContaining(['reviewer', 'reviewer-security', 'reviewer-docs']));
    expect(known).not.toContain('my-agent');
    expect(known).not.toContain('my-intake');
    expect(r.choice).toBeNull();
    expect(r.lines[0]).toContain('"my-intake"');
  });
});

describe('the launcher', () => {
  const launcher = (p: Any, over: Any = {}) => TL.launchConfig({ ...p.cfg, ...over }, { folder: p.folder, env: {} });

  it('is the plugin the user picked, instead of tracks.launch', () => {
    const p = project({ config: { tracks: { launch: ['other-tool'] } } });
    expect(launcher(p)).toMatchObject({ argv: ['node', SCRIPT(p.root), '--own'], plugin: 'mine', roles: ['track'], error: null });
    expect(TL.isEnabled(p.cfg)).toBe(true);
    expect(TL.isEnabled({ ...p.cfg, tracks: { launchRoles: ['reviewer'] } }, 'track')).toBe(false);
  });

  it('gets the names of the plugin, and no other variable tracks.launch does not get', () => {
    const p = project();
    const env = TL.buildLaunchEnv({ task_id: 'A' }, 'f.json', p.cfg, { from: { PATH: 'x', SOME_KEY: 'fake-key', RAVENSEAT_TRACK: 'A' } });
    expect(env).toMatchObject({ PATH: 'x', RAVENSEAT_PLUGIN: 'mine', RAVENSEAT_HOOK_EVENT: 'launch', RAVENSEAT_LAUNCH_FILE: 'f.json' });
    expect(env).not.toHaveProperty('SOME_KEY');
    expect(env).not.toHaveProperty('RAVENSEAT_TRACK');
  });

  it('of one client (clients.<id>.launch) still wins for that client', () => {
    const p = project({ config: { clients: { codex: { autoLaunch: true, launch: ['codex-run'] } } } });
    const own = CLN.launchable({ client: 'codex', class: 'U' }, p.cfg);
    expect(own.ok, own.why).toBe(true);
    expect(TL.launchConfig(own.cfg).argv).toEqual(['codex-run']);
  });

  it('that fails puts the task back to waiting, in a later round too', () => {
    const p = project();
    const attempts = () => [{ id: 'a1', state: 'reserved', reserved: AT }];
    const first = CLN.applyLaunchFailed(task('A', { started: AT, attempts: attempts() }), { attemptId: 'a1', now: AT, rollback: CLN.rollsBack(p.cfg, { isNew: true, wanted: true }) });
    expect(first).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });
    const round = CLN.applyLaunchFailed(task('A', { attempts: attempts() }), { attemptId: 'a1', now: AT, rollback: CLN.rollsBack(p.cfg, { isNew: false, wanted: false }) });
    expect(round.status).toBe('waiting');
    // A task in review keeps its status: no agent was said to run on it. Without a plugin a round is as before.
    expect(CLN.applyLaunchFailed(task('A', { status: 'review', attempts: attempts() }), { attemptId: 'a1', now: AT, rollback: true }).status).toBe('review');
    expect(CLN.rollsBack({ ...p.cfg, pluginDecides: {} }, { isNew: false, wanted: false })).toBe(false);
    expect(CLN.rollsBack({ ...p.cfg, pluginDecides: {} }, { isNew: true, wanted: true })).toBe(true);
  });

  it('that ran and then failed leaves a mark on the task, since its agent may run; one that never ran leaves none', () => {
    const failed = (more: object) => CLN.applyLaunchFailed(task('A', { attempts: [{ id: 'a1', state: 'reserved', reserved: AT }] }), { attemptId: 'a1', now: AT, ...more });
    expect(failed({ ran: true })).toMatchObject({ status: 'waiting', launcher_started: { at: AT, mode: 'local' } });
    for (const more of [{ ran: false }, {}]) expect(failed(more)).not.toHaveProperty('launcher_started');
  });

  it('that cannot start or ends with an error is a failed launch that names the plugin', () => {
    const p = project({ manifest: { run: ['no-such-program-here', 'index.mjs'] } });
    const res = TL.launchTrack({ task_id: 'A', track_id: 'A' }, p.cfg, { root: p.root, launchDir: p.folder });
    expect(res).toMatchObject({ ok: false, timedOut: false });
    expect(res.error).toContain('no-such-program-here');
  });
});

describe('who is refused', () => {
  const REFUSED: [string, Any, (p: Any) => void, string][] = [
    ['off', { config: { hooks: {} } }, () => {}, 'it is off'],
    ['paused', {}, (p) => p.pause(), 'it is paused, too slow'],
    ['without the decide power', { manifest: { needs: [] } }, () => {}, 'it does not say it can decide'],
    ['not installed', {}, (p) => fs.rmSync(path.join(p.root, '.ravenseat'), { recursive: true }), 'it is not installed'],
  ];
  it.each(REFUSED)('a plugin that is %s never changes the model, the effort, the reviewers or the launcher', (_name, setup, change, why) => {
    const p = project({ ...setup, config: { tracks: { launch: ['other-tool'] }, ...setup.config } });
    change(p);
    const a = task('A');
    const m = start(p, [a], FOR_A({ model: 'haiku', effort: 'low' }));
    expect(m.lines).toEqual([expect.stringContaining(why)]);
    expect([a.model, a.effort, a.plugin_model]).toEqual([undefined, undefined, undefined]);
    const r = review(p, { remove: ['reviewer', 'reviewer-security'] });
    expect([types(r), r.choice]).toEqual([['reviewer', 'reviewer-security'], null]);
    expect(r.lines).toEqual([expect.stringContaining(why)]);
    const l = TL.launchConfig(p.cfg, { folder: p.folder, env: {} });
    expect(l).toMatchObject({ argv: ['other-tool'], plugin: null });
    expect(l.line).toContain("Ravenseat's own way to start tracks is used. The plugin mine:");
    expect(l.line).toContain(why);
    expect(p.runs).toEqual([]);
  });

  it('a plugin the user did not pick is not asked and changes nothing, and everything is as without plugins', () => {
    for (const pluginDecides of [{}, undefined, { order: 'mine', slots: 'mine' }]) {
      const p = project({ config: { pluginDecides } });
      expect(PD.chooseModels({ tasks: [task('A')] }, ['A'], p.o(FOR_A({ model: 'haiku' })))).toBeNull();
      const list = STANDARD();
      expect(review(p, { remove: ['reviewer'] }, {}, list)).toEqual({ list, choice: null, lines: [] });
      expect(TL.launchConfig(p.cfg)).toEqual(TL.launchConfig({}));
      expect(TL.launchConfig({})).not.toHaveProperty('plugin');
      expect(p.runs).toEqual([]);
    }
  });

  it('a point on a task never turns the soft file lock into a hard one', () => {
    expect(PD.decidesOrder({ tasks: [], plugin_decisions: { model: { by: 'mine' }, launch: { by: 'mine' } } })).toBe(false);
  });

  it('three time-outs in a row pause the plugin on these points too', () => {
    const p = project();
    const slow = () => start(p, [task('A')], '', p.o('', { exit: null, timedOut: true })).lines[0];
    slow();
    slow();
    expect(slow()).toContain('3 times in a row, so it is paused');
    expect(review(p, { remove: ['reviewer'] }).lines[0]).toContain('it is paused');
    PA.clearPause(p.folder, 'mine');
    expect(types(review(p, { remove: ['reviewer'] }))).toEqual(['reviewer-security']);
  });
});

describe('the fields on the task', () => {
  it('are the queue\'s: known, dropped from a new task, and never set with edit', () => {
    const t: Any = { id: 'A', plugin_model: { by: 'x' }, review_choice: { by: 'x' } };
    expect(TF.unknownFields(t)).toEqual([]);
    expect(TF.queueOwned('command')).toEqual(expect.arrayContaining(['plugin_model', 'review_choice']));
    expect(TF.dropQueueOwned(t).sort()).toEqual(['plugin_model', 'review_choice']);
  });
});

// =============================================================
// routeEffort.test.ts (ROUTE-EFFORT-1): the effort of a route, { client, model, effort }, from the setting to the command of the
// real adapters: a builder (lib/routeTable.js modelFor) and a reviewer (lib/reviewerStart.js). No process is started.
// What is refused when one is written: clientRoutes.test.ts and routeCommand.test.ts. The tab: boardRouting.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CL = require(`${LIB}/clients/index.js`) as any;
const RT = require(`${LIB}/routeTable.js`) as any;
const RS = require(`${LIB}/reviewerStart.js`) as any;
const TE = require(`${LIB}/queueTaskEdit.js`) as any;
const TF = require(`${LIB}/taskFields.js`) as any;
const TT = require(`${LIB}/taskTypes.js`) as any;
const TL = require(`${LIB}/trackLauncher.js`) as any;
const { missionDescriptor } = require(`${LIB}/logic/missionDescriptor.js`) as any;

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'route-effort-')));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
const promptFile = path.join(dir, 'prompt-T1.md');
fs.writeFileSync(promptFile, 'Do it.\n');

const hostId = 'claude';
const cfgOf = (clientRoutes: object, models: object = {}) => ({ clientRoutes, models });
const waiting = (more: object = {}): any => ({ id: 'T1', class: 'D', status: 'waiting', ...more });

/** The task as a start leaves it: its attempt has what the choice gave (cli/tracks.mjs reserveAttempt). */
function started(task: any, cfg: object, out?: object) {
  const choice = TF.clientChoice(task, { cfg, hostId, out });
  return { ...task, status: 'running', started: 'x', attempts: [{ id: 'a1', client: choice.client ?? hostId, ...(choice.typed ? { typed: choice.typed } : {}), ...(choice.by === 'route' || choice.by === 'start' ? { routed: RT.routedOf(task, choice, { cfg }) } : {}) }] };
}
const descriptor = (task: any, cfg: object) => {
  const { model, effort, explicitEffort } = RT.modelFor(task, { cfg, hostId });
  return missionDescriptor(task, { client: task.attempts[0].client, promptFile, baseSha: 'abc1234', attemptId: 'a1', model, effort, explicitEffort });
};
/** The arguments the builder's program is started with. */
function builderArgs(routes: object, { task = {}, models = {}, taskTypes = {} }: { task?: object; models?: object; taskTypes?: object } = {}): string[] {
  const cfg = { ...cfgOf(routes, models), taskTypes };
  const d = descriptor(started(waiting(task), cfg), cfg);
  return CL.clientFor(d.client).builder.command(TL.buildLaunchPayload(d, { root: dir, scratchpad: dir, worktree: dir })).args;
}
/** The value after a flag; for Codex the effort is a config value. */
const effortIn = (args: string[]) => args.find((a) => a.startsWith('model_reasoning_effort='))?.split('=')[1] ?? (args.includes('--effort') ? args[args.indexOf('--effort') + 1] : null);

/** What receive prints and starts for one reviewer, with the real adapters. */
function review(route: unknown, { host = 'claude', installed = () => true, inTask = false }: { host?: string; installed?: (p: string) => boolean; inTask?: boolean } = {}) {
  const prompt = path.join(fs.mkdtempSync(path.join(dir, 'r-')), 'reviewer-reviewer.md');
  fs.writeFileSync(prompt, 'Review it.\n');
  const runs: any[] = [];
  const spawnRunner = (file: string) => {
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    runs.push(run);
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
    return { pid: 0 };
  };
  const deps = { clients: { ...CL, currentHost: () => host }, spawnRunner, findProgram: (p: string) => (installed(p) ? { command: 'fake', pre: [] } : null), readyMs: 200, probe: { platform: 'linux' } };
  const lines: string[] | null = RS.reviewerLines([{ role: 'reviewer', prompt, ...(inTask ? { routes: { review: route } } : {}) }], { id: 'T1', root: dir, cfg: { clientRoutes: route && !inTask ? { review: route } : {} } }, deps);
  const args = (run: any): string[] => CL.clientFor(run.client).helper.command(run).args;
  return { lines, runs, args };
}
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

describe('acceptance 1: a builder and a reviewer on another client get the effort of their route', () => {
  it.each(['codex', 'antigravity'])('%s, as a builder and as a reviewer', (client) => {
    for (const kind of ['build', 'investigate']) expect(effortIn(builderArgs({ [kind]: { client, effort: 'low' } }, { task: { class: kind === 'build' ? 'D' : 'U' } })), kind).toBe('low');
    for (const inTask of [false, true]) {
      const r = review({ client, effort: 'low' }, { inTask });
      expect(r.runs).toMatchObject([{ client, effort: 'low' }]);
      expect(effortIn(r.args(r.runs[0]))).toBe('low');
    }
  });

  it.each(['codex', 'antigravity'])('%s: the effort of the task comes first, then its type, then the route, then the task class, as for the model', (client) => {
    const models = { effortByClass: { D: 'low' } };
    const route = { build: { client, effort: 'medium' } };
    const taskTypes = { payments: { base: 'D', build: { effort: 'max' } } };
    const at = (task: object, routes: object = route) => effortIn(builderArgs(routes, { task, models, taskTypes }));
    expect(at({ effort: 'high', type: 'payments' })).toBe('high');
    const max = client === 'codex' ? 'xhigh' : 'max'; // Codex's own word for it
    expect(at({ type: 'payments' })).toBe(max);
    expect(at({ type: 'payments' }, { build: client })).toBe(max);
    expect(at({})).toBe('medium');
    // Antigravity never got the one of a class.
    expect(at({}, { build: client })).toBe(client === 'codex' ? 'low' : null);
  });

  it('a type that names the client keeps the effort of the route only when that is for the same client', () => {
    const taskTypes = { payments: { base: 'D', build: { client: 'codex' } } };
    const at = (client: string, effort: string) => effortIn(builderArgs({ build: { client, effort } }, { task: { type: 'payments' }, taskTypes }));
    expect(at('codex', 'low')).toBe('low');
    expect(at('antigravity', 'low')).toBe('high');
  });

  it('the card and the list of types say where the effort comes from', () => {
    const cfg = cfgOf({ build: { client: 'codex', effort: 'low' } });
    const chosen = RT.modelFor(waiting(), { cfg, hostId });
    expect(TE.runsWith(waiting(), cfg.models, null, chosen)).toContain('effort low (Routing)');
    expect(TT.listLines({ cfg, hostId })).toContain('    effort: low (clientRoutes.build)');
  });

  it('the attempt keeps it for restarts and rounds, whatever the setting says later; also from the spare', () => {
    const route = { build: { client: 'codex', model: 'gpt-5', effort: 'low' } };
    const task = started(waiting(), cfgOf(route));
    expect(task.attempts[0]).toEqual({ id: 'a1', client: 'codex', routed: { model: 'gpt-5', effort: 'low' } });
    for (const later of [{}, { build: { client: 'codex', effort: 'max' } }]) expect(descriptor(task, cfgOf(later))).toMatchObject({ effort: 'low', explicit_effort: 'low' });
    // A new round takes it from the attempt before it, and one that started without an effort gets none later.
    expect(started(task, cfgOf({})).attempts[0].routed).toEqual({ model: 'gpt-5', effort: 'low' });
    const plain = started(waiting(), cfgOf({ build: 'codex' }));
    expect(plain.attempts[0].routed).toEqual({ model: null });
    expect(descriptor(plain, cfgOf(route)).explicit_effort).toBeUndefined();
    const spare = started(waiting(), cfgOf({ spare: { client: 'codex', effort: 'low' } }), { claude: { spare: { client: 'codex', model: null } } });
    expect(spare.attempts[0]).toMatchObject({ client: 'codex', routed: { effort: 'low' } });
  });
});

describe('acceptance 2: a route without effort gives the same commands as before', () => {
  it('a builder: Codex gets the effort of the class, and Antigravity none, also with one set for the class or the task', () => {
    const codex = ['exec', '--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy=never', '-C', dir, '-c', 'model_reasoning_effort=high', '-'];
    const parts = (args: string[]) => args.map((a) => a.replace(/["']/g, ''));
    for (const route of ['codex', { client: 'codex' }]) expect(effortIn(builderArgs({ build: route }))).toBe('high');
    expect(parts(builderArgs({ build: 'codex' }))).toHaveLength(codex.length);
    const agy = builderArgs({ build: 'antigravity' });
    expect(agy).not.toContain('--effort');
    expect(builderArgs({ build: 'antigravity' }, { models: { effortByClass: { D: 'low' } } })).toEqual(agy);
    expect(builderArgs({ build: 'antigravity' }, { task: { effort: 'low' } })).toEqual(agy);
  });

  it('a reviewer: the effort of its agent file for Codex, none for Antigravity, and the host starts its own as before', () => {
    const codex = review('codex');
    expect(effortIn(codex.args(codex.runs[0]))).toBe('high');
    const agy = review({ client: 'antigravity', model: 'm-1' });
    expect(agy.args(agy.runs[0])).not.toContain('--effort');
    expect(review(null).lines).toBeNull();
    expect(review('claude').lines).toBeNull();
  });
});

describe('a route with only an effort on the client that leads', () => {
  it('a reviewer: its own agent is started with it, also when the model of the route is not one it knows', () => {
    const only = review({ client: 'claude', effort: 'low' });
    expect(only.runs).toEqual([]);
    expect(only.lines?.at(-1)).toContain('effort=low');
    const odd = review({ client: 'claude', model: 'm-9', effort: 'low' }).lines;
    expect(odd?.[0]).toContain('with its usual model.');
    expect(odd?.at(-1)).toContain('effort=low');
  });

  it('a builder: the agent line has it (that of a plain start: queueClient.test.ts)', () => {
    const cfg = cfgOf({ build: { client: 'claude', effort: 'low' } }, { byClass: { D: 'opus' } });
    const task = started(waiting(), cfg);
    expect(CL.clientFor('claude').agentLabel(descriptor(task, cfg))).toMatch(/model=opus {2}effort=low$/);
  });
});

describe('when the route cannot be followed', () => {
  it('a review that goes to another client leaves the effort behind with the model', () => {
    // Before the start: the client is not there. During it: the run file has what the host is started with.
    const route = { client: 'codex', model: 'gpt-5', effort: 'low' };
    const gone = review(route, { installed: () => false });
    expect(gone.lines?.join('\n')).toContain('codex is not installed');
    expect(gone.lines?.join('\n')).not.toMatch(/effort=|gpt-5/);
    const { runs } = review({ client: 'claude', model: 'opus', effort: 'low' }, { host: 'codex' });
    expect(runs).toMatchObject([{ client: 'claude', effort: 'low', fallback: { client: 'codex', model: null, effort: 'high' } }]);
  });

  it('a wrong effort keeps the client, with its usual effort and one line', () => {
    const why = 'clientRoutes.review: effort must be one of low, medium, high, max';
    const r = review({ client: 'codex', model: 'gpt-5', effort: 'huge' });
    expect(r.runs).toMatchObject([{ client: 'codex', model: 'gpt-5', effort: 'high' }]);
    expect(r.lines?.filter((l) => l.includes('usual effort'))).toEqual([`ROUTE reviewer: ${why}, so it runs on codex with its usual effort.`]);
    // An automatic receive shows the line with the block below it.
    expect(RS.routedBlock(r.lines)).toEqual(r.lines);
    expect(review({ client: 'claude', effort: 7 }).lines?.[0]).toBe(`ROUTE reviewer: ${why}, so it runs on claude with its usual effort.`);
    const routes = { build: { client: 'codex', effort: 'huge' } };
    expect(effortIn(builderArgs(routes))).toBe('high');
    const line = (task: object = {}, more: object = {}, out?: object) => RT.standInLine('T1', TF.clientChoice(waiting(task), { cfg: { ...cfgOf(routes), ...more }, hostId, out }), hostId);
    expect(line()).toBe('T1: The effort chosen for Codex is wrong, so it uses its usual one: clientRoutes.build: effort must be one of low, medium, high, max.');
    // Not said when it would not have counted, nor of the spare that takes the task.
    expect(line({ effort: 'low' })).toBeNull();
    expect(line({ type: 'payments' }, { taskTypes: { payments: { base: 'D', build: { effort: 'low' } } } })).toBeNull();
    expect(line({}, {}, { codex: { spare: { client: 'claude', model: null } } })).toBeNull();
  });
});

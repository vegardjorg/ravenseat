// taskTypeBuild.test.ts: what a start takes from a task's own type (TYPE-BUILD-1): client, model, effort and mission text.
// That nothing changes without a type is taskTypesGolden.test.ts; a real fill and a later round are in queueClient.test.ts.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const LIB = '../../../../plugin/scripts/orchestrator/lib';
const TT = require(`${LIB}/taskTypes.js`) as any;
const RT = require(`${LIB}/routeTable.js`) as any;
const F = require(`${LIB}/taskFields.js`) as any;
const TE = require(`${LIB}/queueTaskEdit.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const hostId = 'claude';
type Build = { client?: string; model?: string; effort?: string };
const cfgOf = (build: Build, more: object = {}) => QC.merge(QC.STANDARD, { taskTypes: { payments: { base: 'D+', build } }, ...more });
const task = (more: object = {}) => ({ id: 'T-1', class: 'D', type: 'payments', status: 'waiting', ...more });
const start = (build: Build, o: object = {}, more: object = {}) => {
  const cfg = cfgOf(build, more);
  const { client, by } = F.clientChoice(task(o), { cfg, hostId });
  const { model, effort, from } = RT.modelFor(task(o), { cfg, hostId });
  return { client, by, model, effort, from };
};
const line = (build: Build, o: object = {}, more: object = {}) => RT.typeLine(task(o), { cfg: cfgOf(build, more), hostId }) as string | null;

const folders: string[] = [];
afterAll(() => folders.forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));
const folder = (name: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  folders.push(dir);
  return dir;
};

describe('the order: the task, its type, then the settings', () => {
  const FULL = { client: 'codex', model: 'gpt-5', effort: 'low' };
  const settings = { clientRoutes: { build: { client: 'antigravity', model: 'gemini-x' } }, models: { byClass: { D: { model: 'opus', effort: 'max' } } } };

  it('acceptance 1: the type comes before the settings, as a chosen client', () => {
    expect(start(FULL, {}, settings)).toEqual({ client: 'codex', by: 'route', model: 'gpt-5', effort: 'low', from: 'your type payments' });
    expect(line(FULL, {}, settings)).toBe('T-1: from your type payments: client Codex, model gpt-5, effort low.');
  });

  it('acceptance 1: what the task says itself wins, value by value', () => {
    expect(start(FULL, { model: 'gpt-7' })).toMatchObject({ client: 'codex', model: 'gpt-7', effort: 'low', from: 'task' });
    expect(start(FULL, { effort: 'high' })).toMatchObject({ model: 'gpt-5', effort: 'high' });
    expect(start(FULL, { client: 'claude', model: 'opus', effort: 'high' })).toEqual({ client: 'claude', by: 'task', model: 'opus', effort: 'high', from: 'task' });
    expect(line(FULL, { client: 'claude', model: 'opus', effort: 'high' })).toBeNull();
  });

  it('what the type leaves out comes from the settings, and the leader as client is a choice too', () => {
    expect(start({ effort: 'low' }, {}, settings)).toMatchObject({ client: 'antigravity', model: 'gemini-x', from: 'Routing' });
    expect(start({ client: 'codex' }, {}, { clientRoutes: { build: { client: 'codex', model: 'gpt-6' } } })).toMatchObject({ client: 'codex', model: 'gpt-6', from: 'Routing' });
    expect(start({ client: 'claude' }, {}, settings)).toMatchObject({ client: 'claude', model: 'opus', effort: 'max', from: 'task type' });
    expect(start(FULL, { type: 'gone' })).toMatchObject({ client: null, by: null, model: null });
  });

  it('a task that names the leading client keeps that name when a type names another', () => {
    const CR = require(`${LIB}/clientRoutes.js`); // eslint-disable-line @typescript-eslint/no-require-imports
    expect(CR.choosesTasks(cfgOf({ client: 'codex' }))).toBe(true);
    expect(CR.choosesTasks(cfgOf({ model: 'opus' }))).toBe(false);
  });
});

describe('acceptance 3: a value that cannot be used is left out in one line that names the type', () => {
  it('a client that cannot be used: the leader does it, without the model written for the other', () => {
    const build = { client: 'codex', model: 'gpt-5' };
    const choice = (o: object, more: object = {}) => F.clientChoice(task(), { cfg: cfgOf(build, more), hostId, ...o });
    const away = choice({ out: { codex: 'it is not installed' } });
    expect(away).toMatchObject({ client: null, by: null, away: 'codex' });
    expect(RT.standInLine('T-1', away, hostId)).toBe('T-1: Codex, the client of your type payments, cannot do this now: it is not installed. Claude does it.');
    const wrong = { clients: { codex: { launch: 'codex exec' } } };
    expect(RT.standInLine('T-1', choice({}, wrong), hostId)).toMatch(/^T-1: the client of your type payments cannot be used, so Claude does it: codex cannot be started here: /);
    expect(start(build, {}, wrong)).toMatchObject({ client: null, model: null, from: 'default' });
  });

  it('a model the client does not know, and an effort it cannot take', () => {
    expect(start({ model: 'gpt-5' }).model).toBeNull();
    expect(line({ model: 'gpt-5' })).toBe('T-1: from your type payments: Claude does not take its model gpt-5, so that is not used.');
    expect(line({ client: 'claude', model: 'gpt-5', effort: 'low' })).toBe('T-1: from your type payments: client Claude, effort low; Claude does not take its model gpt-5, so that is not used.');
    expect(line({ model: 'opus' }, { client: 'codex' })).toBe('T-1: from your type payments: Codex does not take its model opus, so that is not used.');
    expect(start({ client: 'antigravity', effort: 'low' })).toMatchObject({ client: 'antigravity', effort: 'high' });
    expect(line({ client: 'antigravity', effort: 'low' })).toBe('T-1: from your type payments: client Antigravity; Antigravity is started without an effort, so its effort low is not used.');
  });

  it('a launch command of the project\'s own gets any model name, as it does without a type', () => {
    expect(start({ model: 'gpt-5' }, {}, { tracks: { launch: ['my-launcher'], launchRoles: ['track'] } }).model).toBe('gpt-5');
  });
});

describe('a task that has started', () => {
  const started = (attempt: object) => task({ status: 'running', started: 'x', attempts: [{ id: 'a1', client: 'codex', routed: { model: null }, ...attempt }] });
  const typed = { type: 'payments', client: 'codex', model: 'gpt-5', effort: 'low' };

  it('reads what the type gave from its attempt, whatever the type says now', () => {
    for (const now of [{ client: 'claude', model: 'opus', effort: 'max' }, {}]) {
      const cfg = cfgOf(now);
      expect(F.clientChoice(started({ typed }), { cfg, hostId })).toMatchObject({ client: 'codex', by: 'start', typed });
      expect(RT.modelFor(started({ typed }), { cfg, hostId })).toMatchObject({ model: 'gpt-5', effort: 'low', explicitEffort: 'low', from: 'your type payments' });
    }
  });

  it('an attempt from before the types gave anything goes on as it was', () => {
    const cfg = cfgOf({ client: 'claude', model: 'opus', effort: 'low' });
    expect(F.clientChoice(started({}), { cfg, hostId })).toEqual({ client: 'codex', by: 'start', model: null, problem: null, away: null });
    expect(RT.modelFor(started({}), { cfg, hostId })).toEqual({ model: null, effort: 'high', explicitEffort: null, from: 'default' });
  });
});

describe('the override in queue.json', () => {
  it('counts for a caller that has only the task, and a change is seen at once', () => {
    const root = folder('ravenseat-type-build-');
    const file = path.join(root, 'queue.json');
    const cfg = { ...cfgOf({ client: 'codex', model: 'gpt-5' }), root, dataFolder: '' };
    const write = (taskTypes: unknown) => fs.writeFileSync(file, JSON.stringify({ tasks: [], taskTypes }));
    const model = () => RT.modelFor(task(), { cfg, hostId }).model;
    const was = process.env.QUEUE_FOLDER;
    try {
      delete process.env.QUEUE_FOLDER;
      expect(model()).toBe('gpt-5'); // no file yet
      write({ payments: { model: 'gpt-55' } });
      expect(model()).toBe('gpt-55');
      write({ payments: { off: true } });
      expect(F.clientChoice(task(), { cfg, hostId })).toEqual({ client: null, by: null, model: null, problem: null, away: null });
      expect(TT.namesClient(cfg)).toBe(false);
      fs.writeFileSync(file, '{ broken');
      expect(model()).toBe('gpt-5');
    } finally {
      if (was !== undefined) process.env.QUEUE_FOLDER = was;
    }
  });
});

describe('what the texts say', () => {
  it('info names each value from the type, and a type that was turned off after the start', () => {
    const cfg = cfgOf({ model: 'opus', effort: 'low' });
    expect(TT.infoLine(task(), { cfg, hostId })).toBe('type: payments (base D+); from it: model opus, effort low');
    expect(TT.infoLine(task({ effort: 'high' }), { cfg, hostId })).toBe('type: payments (base D+); from it: model opus');
    const running = task({ status: 'running', attempts: [{ id: 'a1', client: 'claude', typed: { type: 'payments', effort: 'low' } }] });
    expect(TT.infoLine(running, { cfg, queue: { taskTypes: { payments: { off: true } } }, hostId })).toBe('type: payments (is turned off, but this task started with it); from it: effort low');
  });

  it('the card says "your type", since "task type" is the class', () => {
    const says = (build: Build, o: object = {}) => {
      const cfg = cfgOf(build, { models: { byClass: { D: 'sonnet' } } });
      return TE.runsWith(task(o), cfg.models, null, RT.modelFor(task(o), { cfg, hostId }));
    };
    expect(says({ model: 'opus', effort: 'low' })).toBe('Model opus (your type payments), effort low (your type payments).');
    expect(says({ effort: 'low' }, { effort: 'max' })).toBe('Model sonnet (task type), effort max (task).');
    expect(says({ model: 'gpt-5' })).toBe('Model sonnet (task type), effort high (default). From your type payments: Claude does not take its model gpt-5, so that is not used.');
  });

  it('acceptance 1: the text of the type is in every track block under its own heading, also the short one of a fix round', () => {
    const root = folder('ravenseat-type-text-');
    const env = { QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_ROOT: root, QUEUE_FOLDER: root };
    const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    fs.writeFileSync(env.QUEUE_CONFIG, JSON.stringify({ taskTypes: { payments: { base: 'D+', mission: 'Never log card data.' } } }));
    const o = { ...task({ status: 'running' }), title: 'Pay', content_min: 30, owned_files: ['a.js'] };
    const block = (text: string, more: object = {}, x: object = o) => L.trackBlock(x, { tasks: [] }, { text, catalog: null, ...more }) as string;
    try {
      Object.assign(process.env, env);
      const heading = '**For every task of the type payments:**\nNever log card data.\n';
      expect(block('Build it.')).toContain(`${heading}\nBuild it.`);
      expect(block('')).toContain(heading);
      expect(block('Build it.', { cloud: true })).toContain(heading);
      expect(block('Build it.', {}, { ...o, type: undefined })).not.toContain('For every task of the type');
      fs.writeFileSync(path.join(root, 'queue.json'), JSON.stringify({ tasks: [], taskTypes: { payments: { off: true } } }));
      expect(block('Build it.')).not.toContain('Never log');
      expect(block('', {}, { ...o, attempts: [{ id: 'a1', typed: { type: 'payments' } }] })).toContain(heading);
    } finally {
      for (const [k, v] of Object.entries(was)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

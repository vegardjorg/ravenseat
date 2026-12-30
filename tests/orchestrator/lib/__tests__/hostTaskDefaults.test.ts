// =============================================================
// hostTaskDefaults.test.ts: a stored task without a client belongs to the client that hosts the orchestrator, and
// Claude Code named on another host is a choice that is kept (SELF-REST-1). The edit form, the packs, the board, the
// plugin's model question and the cost figures all ask lib/clients/index.js for the host.
// The owner's push under Codex is in agentPushBlock.test.ts. Pure logic: no process is started.
// =============================================================
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { runView } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const TE = require('../../../../plugin/scripts/orchestrator/lib/queueTaskEdit.js') as any;
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/batch.js') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures.js') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/clientPresence.js') as any;
const PD = require('../../../../plugin/scripts/orchestrator/lib/pluginDecide.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'host-neutral-'));
const cursor = path.join(home, 'orchestrator.json');
const before = { RAVENSEAT_HOST: process.env.RAVENSEAT_HOST, QUEUE_FOLDER: process.env.QUEUE_FOLDER };

/** The recorded host, as the takeover writes it; null: none. */
const hostIs = (host: string | null) => (host ? fs.writeFileSync(cursor, JSON.stringify({ host })) : fs.rmSync(cursor, { force: true }));
beforeEach(() => {
  delete process.env.RAVENSEAT_HOST;
  process.env.QUEUE_FOLDER = home;
  hostIs(null);
});
afterEach(() => {
  for (const [k, v] of Object.entries(before)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const task = (id: string, x: object = {}) => ({
  id, title: id, class: 'K', domain: 'ci', status: 'waiting', source: 'test', mission: 'm.md', value: 5, content_min: 30, batched: true, depends_on: [], waiting_on: [], owned_files: [`src/${id}.js`], ...x,
});
const queueOf = (...tasks: object[]) => ({ projects: {}, tasks, resolved: [], limits: {} });
const pack = (...tasks: { id: string }[]) => B.batchPack(queueOf(...tasks), tasks.map((t) => t.id), { newId: 'P-1', mission: 'm' });

/** The options the board's client choice draws, with a stand-in for the page and for the server's answer. */
async function options(clients: object, now = ''): Promise<string[][]> {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/clients.js'), 'utf8');
  const made: any[] = [];
  const el = (tag: string, attrs: any) => {
    const x = { tag, ...attrs, kids: [] as any[], replaceChildren: (...kids: any[]) => (x.kids = kids), addEventListener: () => undefined };
    made.push(x);
    return x;
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const page = new Function('el', 'api', `${src}\n;return { clientField, readClients };`)(el, async () => ({ clients })) as any;
  await page.readClients(Date.now());
  page.clientField({ id: 'c', now, klass: () => 'K', changed: () => undefined });
  return made.find((x) => x.tag === 'select').kids.map((o: any) => [o.value, o.text]);
}

describe('criterion 1: on a Codex host a task the user sets to Claude Code keeps that choice', () => {
  beforeEach(() => hostIs('codex'));

  it('the form stores Claude Code, and the host\'s own client as none', () => {
    expect(TE.clientValue('claude')).toEqual({ error: [], value: 'claude' });
    for (const raw of ['codex', '', null]) expect(TE.clientValue(raw)).toEqual({ error: [], value: null });
  });

  it('an edit from none to Claude Code is a change, and back again too', () => {
    const queue = queueOf(task('A'), task('B', { client: 'claude' }), task('C', { client: 'codex' }));
    expect(TE.editPlan(queue, 'A', { client: 'claude' })).toEqual({ error: [], field: { client: 'claude' } });
    expect(TE.editPlan(queue, 'B', { client: '' })).toEqual({ error: [], field: { client: null } });
    expect(TE.editPlan(queue, 'B', { client: 'claude' }).error).toEqual(['nothing changed']);
    expect(TE.editPlan(queue, 'C', { client: '' }).error).toEqual(['nothing changed']);
  });

  it('a pack of Claude Code tasks stays with Claude Code, and is never mixed with the host\'s tasks', () => {
    const r = pack(task('A', { client: 'claude' }), task('B', { client: 'claude' }));
    expect(r.error).toEqual([]);
    expect(r.new.client).toBe('claude');
    expect(pack(task('A', { client: 'claude' }), task('B')).error.join()).toContain('A: claude, B: codex');
  });

  it('the board sends the choice to the form, with Claude Code\'s model names', () => {
    const run = runView(task('A', { client: 'claude' }));
    expect(run.client).toBe('claude');
    expect(run.models.length).toBeGreaterThan(0);
  });

  it('the form names Codex as the default and Claude Code as a choice of its own', async () => {
    const list = [{ id: 'codex', name: 'Codex', state: 'installed' }, { id: 'antigravity', name: 'Antigravity', state: 'missing' }];
    expect(await options({ list, host: 'codex' }, 'claude')).toEqual([['', 'Codex (default)'], ['claude', 'Claude Code']]);
    expect(await options({ list })).toEqual([['', 'Claude Code (default)'], ['codex', 'Codex']]);
  });
});

describe('criterion 2: on a Codex host the board shows and packs a task with no client as a Codex task', () => {
  beforeEach(() => hostIs('codex'));

  it('the open card has the host as its client: no Claude Code model names, and none is the form\'s default', () => {
    expect(runView(task('A'))).toMatchObject({ client: null, models: [] });
    expect(runView(task('A', { client: 'codex' }))).toMatchObject({ client: null, models: [] });
  });

  it('a task without a client packs with a Codex task, in one group', () => {
    const tasks = [task('A'), task('B', { client: 'codex' })];
    const groups = B.batchGroups(queueOf(...tasks));
    expect(groups.map((g: any) => g.count)).toEqual([2]);
    expect(groups[0]).not.toHaveProperty('client');
    const r = pack(...tasks);
    expect(r.error).toEqual([]);
    expect(r.new).not.toHaveProperty('client');
  });

  it('Settings counts it as one of Codex\'s tasks and says who the host is', async () => {
    const FILE = path.join(home, 'queue.json');
    fs.writeFileSync(FILE, JSON.stringify(queueOf(task('A'), task('B', { client: 'claude' }))));
    const ctx = { FILE, CONFIG: {}, MAIN_TREE: home, setup: () => ({ rules: [] }), clientStates: async () => ({ codex: { state: 'installed', dir: null }, antigravity: { state: 'missing', dir: null } }), json: (_r: unknown, status: number, body: any) => ({ status, body }) };
    const a = await settingRoutes(ctx).getSettings({}, {}, new URL('http://localhost/api/settings?part=clients'));
    expect(a.body.clients.host).toBe('codex');
    expect(a.body.clients.list.map((r: any) => [r.id, r.openTasks])).toEqual([['codex', 1], ['antigravity', 0], ['opencode', 0], ['grok', 0]]);
  });

  it('the plugin that picks a model is told the client is Codex', () => {
    const asked: any[] = [];
    const dir = path.join(home, '.ravenseat', 'hooks', 'mine');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['decide'] }));
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// plugin\n');
    PD.chooseModels(queueOf(task('A')), ['A'], {
      config: { root: home, hooks: { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/mine/index.mjs'] }] }, pluginDecides: { model: 'mine' } },
      root: home,
      folder: path.join(home, 'q'),
      env: {},
      now: () => Date.parse('2026-12-27T12:00:00.000Z'),
      run: (x: any) => (asked.push(x), { exit: 0, timedOut: false, durationSec: 1, tail: [], stdout: '{}' }),
    });
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked[0])).toMatch(/\\?"client\\?":\\?"codex\\?"/);
  });

  it('the cost: a task that never started is Codex\'s, a finished one belongs to the client that ran it', () => {
    expect(C.usageNotMeasured(task('A'))).toBe('codex');
    const ran = { status: 'done', started: '2026-12-20T10:00:00Z', done: '2026-12-20T11:00:00Z' };
    expect(C.usageNotMeasured(task('A', ran))).toBeNull(); // before the attempts: Claude Code's history
    expect(C.usageNotMeasured(task('A', { ...ran, attempts: [{ id: 'a1', client: 'claude' }] }))).toBeNull();
    expect(C.usageNotMeasured(task('A', { ...ran, attempts: [{ id: 'a1', client: 'codex' }] }))).toBe('codex');
  });
});

describe('ROUTE-BUILD-CLIENT-1: with a client chosen for tasks the form can keep a task with the client that leads', () => {
  const file = path.join(home, 'queue.config.json');
  const was = process.env.QUEUE_CONFIG;
  beforeEach(() => {
    process.env.QUEUE_CONFIG = file;
    fs.writeFileSync(file, JSON.stringify({ clientRoutes: { build: 'codex' } }));
  });
  afterEach(() => {
    if (was === undefined) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = was;
  });

  it('the name is stored, shown again, and taken away again', () => {
    const queue = queueOf(task('A'), task('B', { client: 'claude' }));
    expect(TE.editPlan(queue, 'A', { client: 'claude' })).toEqual({ error: [], field: { client: 'claude' } });
    expect(TE.editPlan(queue, 'A', { client: '' }).error).toEqual(['nothing changed']);
    expect(runView(task('A')).client).toBeNull();
    expect(runView(task('B', { client: 'claude' })).client).toBe('claude');
    expect(TE.editPlan(queue, 'B', { client: '' })).toEqual({ error: [], field: { client: null } });
    // A choice for the reviews alone is none for tasks.
    fs.writeFileSync(file, JSON.stringify({ clientRoutes: { review: 'codex' } }));
    expect(TE.clientValue('claude').value).toBeNull();
  });

  it('the form names the choice as the default and the leading client as one of its own', async () => {
    const FILE = path.join(home, 'queue.json');
    fs.writeFileSync(FILE, JSON.stringify(queueOf(task('A'))));
    const ctx = { FILE, CONFIG: {}, MAIN_TREE: home, setup: () => ({ rules: [] }), clientStates: async () => ({}), json: (_r: unknown, _s: number, body: any) => body };
    const answer = await settingRoutes(ctx).getSettings({}, {}, new URL('http://localhost/api/settings?part=clients'));
    expect(answer.clients.routed).toBe(true);
    const list = [{ id: 'codex', name: 'Codex', state: 'installed' }];
    const standard = ['', 'The choice on the Routing tab (default)'];
    expect(await options({ list, routed: true })).toEqual([standard, ['claude', 'Claude Code'], ['codex', 'Codex']]);
    expect(await options({ list, host: 'codex', routed: true })).toEqual([standard, ['codex', 'Codex'], ['claude', 'Claude Code']]);
  });
});

describe('criterion 4: with Claude Code as the host nothing changes', () => {
  it.each([
    ['no host recorded', () => hostIs(null)],
    ['Claude Code recorded', () => hostIs('claude')],
    ['a cursor that cannot be read', () => fs.writeFileSync(cursor, '{ broken')],
  ])('%s: a task without a client is Claude Code\'s', (_what, set) => {
    set();
    for (const raw of ['claude', '', null]) expect(TE.clientValue(raw).value).toBeNull();
    expect(TE.clientValue('codex').value).toBe('codex');
    expect(pack(task('A'), task('B', { client: 'claude' })).new).not.toHaveProperty('client');
    expect(pack(task('A', { client: 'codex' }), task('B', { client: 'codex' })).new.client).toBe('codex');
    expect(pack(task('A'), task('B', { client: 'codex' })).error.join()).toContain('A: claude, B: codex');
    const run = runView(task('A'));
    expect(run.client).toBeNull();
    expect(run.models.length).toBeGreaterThan(0);
    expect(C.usageNotMeasured(task('A'))).toBeNull();
    expect(CP.clientsInUse([task('A')], {})).toEqual([]);
  });
});

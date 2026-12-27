// =============================================================
// boardClients.test.ts: the server's side of the other coding clients on the board (CLIENTS-UI-1): the rows of Settings >
// Other clients (GET /api/settings?part=clients, lib/clientPresence.js) and the client of a new task. What the board
// draws from them needs the whole board in jsdom, so it is in queueBoardDecideRefresh.test.ts ("The other coding
// clients"): a new jsdom file would be one more E2E file (the e2eFiles baseline).
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { planToTaskCall } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';
// @ts-expect-error: a plain .mjs module without types
import { runView } from '../../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const PB = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/packageBuild.js') as any;
const { PLUGIN_LAYOUT } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js') as any;
const CP = require('../../../../plugin/scripts/orchestrator/lib/clientPresence.js') as any;
const DEMO = require('../../../../plugin/scripts/orchestrator/lib/demoMode.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-clients-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const task = (id: string, own: object = {}) => ({ id, title: `Task ${id}`, class: 'K', status: 'waiting', ...own });
const queueWith = (tasks: object[]) => ({ limits: {}, tasks, projects: {} });
const states = (codex: string, antigravity: string) => ({ codex: { state: codex, dir: null }, antigravity: { state: antigravity, dir: null } });

/** The parts of board/clients.js that keep the list, with a stand-in for the server and for a Settings page that is closed. */
function keeper(api: () => Promise<unknown>) {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/clients.js'), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('api', 'panel', `${src}\n;return { readClients, clientsLanded, known: () => clientsKnown };`)(api, { querySelector: () => null }) as {
    readClients: (now: number) => Promise<void>;
    clientsLanded: (d: { clients: object }, clients: unknown) => void;
    known: () => object[];
  };
}

describe('the list the board keeps', () => {
  const LIST = [{ id: 'codex', state: 'installed' }];
  // What the server sends when the rows cannot be made (api/settings.mjs clientsView).
  const FAILED = { list: [], error: 'Could not read the other clients (EACCES).' };

  it('the forms share one ask for a minute, and then ask again', async () => {
    let asks = 0;
    const k = keeper(async () => ((asks += 1), { clients: { list: LIST } }));
    for (const now of [1000, 1000, 60_999]) await k.readClients(now);
    expect(asks).toBe(1);
    await k.readClients(61_000);
    expect(asks).toBe(2);
  });

  it.each([
    ['an empty list with an error', async () => ({ clients: FAILED })],
    ['no list', async () => ({})],
    ['no answer', async () => Promise.reject(new Error('down'))],
  ])('%s keeps the last list for the forms, and the next form asks again', async (_what, fails) => {
    const answers = [async () => ({ clients: { list: LIST } }), fails, async () => ({ clients: { list: [] } })];
    const k = keeper(() => answers.shift()!());
    await k.readClients(0);
    await k.readClients(60_000);
    expect(k.known()).toEqual(LIST);
    await k.readClients(60_001);
    expect(k.known()).toEqual([]);
  });

  it('a saved client setting: the next form asks again, and an older answer on its way is dropped', async () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/clients.js'), 'utf8');
    const waiting: ((list: object[]) => void)[] = [];
    const page = {
      api: () => new Promise((r) => waiting.push((list) => r({ clients: { list } }))),
      registryRow: () => ({ key: 'clients.codex.autoLaunch', title: 'Start by itself' }),
      registryControl: () => ({}),
      demoOn: () => false,
      el: () => ({}),
      // settings.js: `saved` runs when the server has taken the value.
      settingSender: (_r: unknown, _id: string, _error: unknown, saved?: () => void) => ((k.saved = saved ?? (() => undefined)), async () => undefined),
    };
    const k: { saved: () => void } = { saved: () => undefined };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const c = new Function(...Object.keys(page), `${src}\n;return { readClients, clientSwitch, known: () => clientsKnown };`)(...Object.values(page));
    c.clientSwitch({ id: 'codex' }, {});
    const before = c.readClients(1000);
    k.saved();
    const after = c.readClients(1001);
    expect(waiting).toHaveLength(2);
    const now = [{ id: 'codex', state: 'installed', refuses: {} }];
    waiting[1](now);
    waiting[0](LIST);
    await Promise.all([before, after]);
    expect(c.known()).toEqual(now);
  });

  it('an empty list with an error keeps the rows of Settings, with the error', () => {
    const d = { clients: { pending: true, list: LIST } };
    keeper(async () => ({})).clientsLanded(d, FAILED);
    expect(d.clients).toEqual({ list: LIST, error: FAILED.error });
  });
});

describe('GET /api/settings and its part clients', () => {
  const FILE = path.join(home, 'queue.json');
  fs.writeFileSync(FILE, JSON.stringify(queueWith([task('EX-1', { client: 'codex' })])));
  /** GET /api/settings with a context: the common fields are put into `ctx` itself, so a getter in it stays one. */
  const getIn = (ctx: object, query: string) =>
    settingRoutes(
      Object.assign(ctx, { FILE, CONFIG: {}, MAIN_TREE: home, setup: () => ({ rules: [] }), json: (_r: unknown, status: number, body: any) => ({ status, body }) }),
    ).getSettings({}, {}, new URL(`http://localhost/api/settings${query}`));
  const get = (clientStates: () => Promise<unknown>, over: object = {}, query = '?part=clients') => getIn({ clientStates, ...over }, query);
  const neverAsked = () => Promise.reject(new Error('looked for the programs'));

  it('the whole answer sends the rows without a state, marked pending, and does not look for the programs', async () => {
    const looked = vi.fn(neverAsked);
    const a = await get(looked, {}, '');
    expect(a.status).toBe(200);
    expect(a.body.clients.pending).toBe(true);
    expect(a.body.clients).not.toHaveProperty('error');
    expect(a.body.clients.list.map((r: any) => [r.id, r.state, r.openTasks])).toEqual([['codex', null, 1], ['antigravity', null, 0]]);
    expect(looked).not.toHaveBeenCalled();
  });

  it('rows that cannot be made are the error of this section alone: the rest of the answer is still sent', async () => {
    // Only the rows ask for the demo folder, so a context that cannot give it fails them and nothing else.
    const broken = {
      demoOn: true,
      get DEMO_PATHS() {
        throw Object.assign(new Error('x'), { code: 'EACCES' });
      },
    };
    const error = 'Could not read the other clients (EACCES).';
    const whole = await getIn(broken, '');
    expect(whole).toMatchObject({ status: 200, body: { ok: true, clients: { list: [], error, pending: true } } });
    expect(whole.body.field.length).toBeGreaterThan(0);
    expect(await getIn(broken, '?part=clients')).toMatchObject({ status: 200, body: { ok: true, clients: { list: [], error } } });
  });

  it('demo mode: fixed states and the demo config file, and nothing of this machine is looked at', async () => {
    // The real project has Ravenseat's Antigravity plugin: seen outside the demo, not in it.
    const file = path.join(PB.installBases({ projectRoot: home, home }).workspace, 'ravenseat', PLUGIN_LAYOUT.hooks);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
    const real = await get(async () => states('missing', 'installed'));
    expect(real.body.clients.list[1].hooks).toBe(true);

    const looked = vi.fn(neverAsked);
    const demo = { demoOn: true, DEMO_PATHS: DEMO.paths(home) };
    const part = await get(looked, demo);
    expect(part.status).toBe(200);
    expect(part.body.clients.list.map((r: any) => [r.id, r.state, r.dir, r.hooks])).toEqual([['codex', 'installed', null, false], ['antigravity', 'missing', null, false]]);
    const whole = await get(looked, demo, '');
    for (const r of [...part.body.clients.list, ...whole.body.clients.list]) expect(r.configFile).toBe(demo.DEMO_PATHS.config);
    expect(looked).not.toHaveBeenCalled();
  });

  it('sends the rows with their state, and a failed look is a 503 with its reason', async () => {
    const a = await get(async () => states('installed', 'unknown'));
    expect(a.status).toBe(200);
    expect(a.body.clients.list.map((r: any) => [r.id, r.state, r.openTasks])).toEqual([['codex', 'installed', 1], ['antigravity', 'unknown', 0]]);
    expect(await get(() => Promise.reject(new Error('no reg')))).toMatchObject({ status: 503, body: { ok: false } });
  });
});

describe('the setup steps of a client (clients.hostSetup)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/scripts/orchestrator/queue-board/board/clients.js'), 'utf8');
  /** The text clientSteps draws for a row, with a stand-in for el() that joins the texts and marks each command. */
  const steps = (row: object): string => {
    const el = (_tag: string, attrs: { text?: string } | null, ...kids: unknown[]) => [attrs?.text ?? '', ...kids.flat().map((k) => k ?? '')].join('');
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function('el', 'cliChip', `${src}\n;return clientSteps;`)(el, (c: string) => `[${c}]`)(row);
  };
  const rows = (hostSetup: unknown, projectRoot: string): any[] =>
    CP.clientRows({ tasks: [], config: { clients: { hostSetup } }, projectRoot, cli: 'ravenseat', configFile: 'c.json', env: { CODEX_HOME: path.join(home, 'no-codex') }, home: path.join(home, 'no-home') });
  const bare = path.join(home, 'bare');
  const withHooks = path.join(home, 'with-hooks');
  const hookFile = path.join(PB.installBases({ projectRoot: withHooks, home }).workspace, 'ravenseat', PLUGIN_LAYOUT.hooks);
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, '{}');

  it.each([undefined, false, 'true', 1])('off (%s): for Antigravity one line says it is not ready, and no setup command is sent or shown', (v) => {
    const r = rows(v, bare)[1];
    expect(r).toMatchObject({ id: 'antigravity', hooks: false });
    expect(Object.keys(r.commands)).toEqual(['undo']);
    expect(steps(r)).toContain('not ready yet');
    expect(steps(r)).not.toMatch(/setup --client|--apply/);
  });

  it.each([undefined, false, 'true', 1, true])('Codex shows its three steps with the setting at %s', (v) => {
    const r = rows(v, bare)[0];
    const c = 'ravenseat setup --client codex';
    expect(steps(r).match(/\[.*?\]/g)).toEqual([`[${c}]`, `[${c} --apply]`, `[${c} --undo <id> --apply]`]);
    expect(steps(r)).not.toContain('not ready yet');
  });

  it('off with a setup still there: the undo command is shown, and no other', () => {
    const r = rows(false, withHooks)[1];
    expect(r).toMatchObject({ hooks: true, setupLeft: true });
    const text = steps(r);
    expect(text).toContain('not ready yet');
    expect(text.match(/\[.*?\]/g)).toEqual(['[ravenseat setup --client antigravity --undo <id> --apply]']);
  });

  it('a link to the setting goes to the section, since the board has no switch for it', () => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const idOf = new Function(`${src}\n;return clientControlId;`)();
    expect(idOf('clients.hostSetup')).toBe('setting-clients');
    expect(idOf('clients.codex.launch')).toBe('clients-codex-autoLaunch');
  });

  it('on: the three steps as before', () => {
    for (const r of rows(true, bare)) {
      const c = `ravenseat setup --client ${r.id}`;
      expect(steps(r).match(/\[.*?\]/g)).toEqual([`[${c}]`, `[${c} --apply]`, `[${c} --undo <id> --apply]`]);
      expect(steps(r)).not.toContain('not ready yet');
    }
  });
});

describe('the client and delivery GET /api/task sends for the Edit form (runView)', () => {
  it('a task without a client, or with the default one, sends null; another client is sent by its id, also from the alias runner', () => {
    expect(runView(task('EX-1'))).toMatchObject({ client: null, delivery: null });
    expect(runView(task('EX-1', { client: 'claude' }))).toMatchObject({ client: null });
    expect(runView(task('EX-1', { client: 'codex', delivery: 'report' }))).toMatchObject({ client: 'codex', delivery: 'report' });
    expect(runView(task('EX-1', { runner: ' Codex ' }))).toMatchObject({ client: 'codex' });
  });
});

describe('the client of a new task from the board', () => {
  it('the server takes the client for a new task, leaves the default out and refuses an unknown one', () => {
    const call = (client?: string) =>
      planToTaskCall({ dry: true, plan: null, form: { id: 'EX-9', title: 'Read', class: 'U', domain: 'general', mission: 'Read it.', files: '', client } });
    expect(call('codex').task.client).toBe('codex');
    for (const c of [undefined, '', 'claude']) expect(call(c).task).not.toHaveProperty('client');
    expect(call('nobody').error.join()).toContain('client');
  });
});

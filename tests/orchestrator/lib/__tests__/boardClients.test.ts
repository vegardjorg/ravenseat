/**
 * @vitest-environment jsdom
 */
// =============================================================
/* e2e-ok: the section and the two forms are drawn by the real board scripts in jsdom, which only a mounted page shows; no process starts */
// boardClients.test.ts: the other coding clients on the board (CLIENTS-UI-1, board/clients.js): the section Other
// clients in Settings and the client choice in Add task and the Edit form. The rows are the server's own
// (lib/clientPresence.js clientRows, with an empty home folder); only whether a client is installed is made up.
// =============================================================
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountBoard, resetBoardWindow } from './boardClient';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { planToTaskCall } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const lib = (f: string) => require(`../../../../plugin/scripts/orchestrator/lib/${f}`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */
const [T, KK, SV, R, PR, CP] = ['queueBoard.js', 'queueConfig.js', 'settingsView.js', 'settingsRegistry.js', 'queueProposals.js', 'clientPresence.js'].map(lib);

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-clients-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const iso = new Date(Date.now() - 86_400_000).toISOString();
const task = (id: string, own: object = {}) => ({
  id, title: `Task ${id}`, domain: 'ui', class: 'K', value: 5, content_min: 90, status: 'waiting', depends_on: [], waiting_on: [],
  owned_files: [], owner_db: [], shared_patch: [], mission: `m/${id}.md`, added_by: 'test', added_at: iso, ...own,
});
const queueWith = (tasks: object[]) => ({ created: iso, limits: {}, tasks, projects: {}, areas: {}, question: [], resolutions: [], changelog: [] });
const config = KK.merge(KK.STANDARD, { mode: 'full' });
const rowsFor = (tasks: object[], states: Record<string, object> | null, over: object = {}) =>
  CP.clientRows({ tasks, config, projectRoot: home, cli: 'ravenseat', configFile: 'C:\\p\\queue.config.json', states, env: {}, home }).map((r: object) => ({ ...r, ...over }));
const states = (codex: string, antigravity: string) => ({ codex: { state: codex, dir: 'C:\\bin' }, antigravity: { state: antigravity, dir: 'C:\\bin' } });

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};
const $ = (id: string) => document.getElementById(id) as any;
const block = (id: string) => document.querySelector(`[data-client="${id}"]`) as HTMLElement;
const badge = (id: string) => block(id).querySelector('[data-state]')!.textContent;
const pick = (el: any, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};

let posts: { path: string; body: any }[] = [];
type Setup = { tasks?: any[]; states?: Record<string, object>; part?: () => Promise<any>; demo?: boolean; over?: object; run?: object };

/** The whole board with a server that answers Settings, the clients part, one task and the writes. */
async function board(o: Setup = {}) {
  posts = [];
  const tasks = o.tasks ?? [task('EX-1')];
  const queue = queueWith(tasks);
  const data = { ...T.board(queue), gitError: null, logo: false, features: KK.features(KK.STANDARD), ...(o.demo ? { demo: { on: true } } : {}) };
  const settings = {
    ok: true, mode: 'full', field: T.settings(queue, { migrations: false, mode: 'full' }),
    registry: {
      ...SV.settingsView({ config, queue, migrations: false, publicOnly: true }),
      internal: SV.settingsView({ config, queue, migrations: false, rows: R.SETTINGS.filter((r: any) => !R.isPublic(r.key)) }).categories.flatMap((c: any) => c.rows),
    },
    guidance: 'guided', checksPanel: true, usageToday: 0, night: { active: false }, setup: { rules: [], rulesSource: 'x' }, helpers: [],
    autoAccept: PR.boardData(config.proposals?.autoAccept, queue),
    clients: { pending: true, list: rowsFor(tasks, null, o.over) },
  };
  const part = o.part ?? (async () => ({ ok: true, clients: { list: rowsFor(tasks, o.states ?? states('installed', 'missing'), o.over) } }));
  const reply = async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') {
      posts.push({ path: url, body: JSON.parse(init.body ?? '{}') });
      return { ok: true, message: 'ok', info: [], version: 'v1' };
    }
    if (url.startsWith('/api/settings?part=clients')) return part();
    if (url.startsWith('/api/settings')) return structuredClone(settings);
    if (url.startsWith('/api/state')) return url.includes('version=v1') ? { version: 'v1', unchanged: true } : { version: 'v1', data };
    if (url.startsWith('/api/task?'))
      return { mission: { text: 'Do it.' }, description: null, run: { model: null, effort: null, client: null, delivery: null, models: [], efforts: [], text: '', ...o.run } };
    return {};
  };
  resetBoardWindow();
  mountBoard({
    before: () => {
      (window as any).fetch = async (url: string, init?: object) => ({ ok: true, status: 200, json: () => reply(url, init) });
    },
  });
  await flush();
}
async function openSettings(o: Setup = {}) {
  await board(o);
  $('settings').click();
  await flush();
}

describe('Settings > Other clients', () => {
  it.each([
    ['installed', 'Installed'],
    ['restart', 'Installed, restart needed'],
    ['missing', 'Not installed'],
  ])('Settings shows each client as installed, restart needed or not installed: %s', async (state, text) => {
    await openSettings({ tasks: [task('EX-1', { client: 'codex', class: 'U' })], states: states(state, 'missing') });
    expect(badge('codex')).toBe(text);
    expect(badge('antigravity')).toBe('Not installed');
    expect(block('codex').textContent).toContain('Ravenseat hooks: not set up · Used by 1 open task');
    expect(block('codex').textContent).toContain('sent to its provider, OpenAI.');
    expect(block('antigravity').textContent).toContain('sent to its provider, Google.');
  });

  it('the read-only line comes from the adapter and is visible without a hover', async () => {
    await openSettings();
    const line = block('codex').querySelector('[data-client-status]') as HTMLElement;
    expect(line.textContent).toBe('Read-only, not tested in a real session');
    expect(line.closest('details, [hidden]:not([role=tabpanel]), [role=tooltip]')).toBeNull();
    expect(block('codex').textContent).toContain('No fix rounds');
    expect(block('codex').textContent).toContain('No cost figures');
    // Another adapter answer, another text: nothing is fixed on the board.
    await openSettings({ over: { facts: { status: null, limits: [] } } });
    expect(block('codex').querySelector('[data-client-status]')).toBeNull();
    expect(block('codex').textContent).not.toMatch(/read-only|fix rounds|cost figures/i);
  });

  it('the board never runs setup for a client, it only shows the commands', async () => {
    await openSettings();
    const commands = [...block('codex').querySelectorAll('ol code')].map((c) => c.textContent);
    expect(commands).toEqual(['ravenseat setup --client codex', 'ravenseat setup --client codex --apply', 'ravenseat setup --client codex --undo <id> --apply']);
    for (const b of block('codex').querySelectorAll('summary, button')) (b as HTMLElement).click();
    await flush();
    expect(posts).toEqual([]);
  });

  it('the switch writes clients.<id>.autoLaunch, says why a launch cannot work yet, and the launcher names its file', async () => {
    await openSettings();
    const box = $('clients-codex-autoLaunch');
    expect(document.querySelectorAll('[id="clients-codex-autoLaunch"]')).toHaveLength(1);
    expect(box.disabled).toBe(false);
    expect($('clients-codex-autoLaunch-help').textContent).toContain('no launcher for codex tasks');
    expect(block('codex').textContent).toContain('Launcher command: not set. Change it in C:\\p\\queue.config.json, key clients.codex.launch.');
    box.click();
    await flush();
    expect(posts).toEqual([{ path: '/api/setting', body: { key: 'clients.codex.autoLaunch', value: 'on' } }]);
  });

  it('a presence check that fails: the status is unknown and the page still opens', async () => {
    await openSettings({ part: () => Promise.reject(new Error('reg.exe timed out')) });
    expect(badge('codex')).toBe('Status unknown');
    expect($('g-maxConcurrent')).not.toBeNull();
  });

  it('a slow presence check: the page is open while it looks, then the state is filled in', async () => {
    let answer = (_: unknown) => {};
    await openSettings({ part: () => new Promise((r) => (answer = r)) });
    expect(badge('codex')).toBe('Checking …');
    expect($('g-maxConcurrent')).not.toBeNull();
    $('clients-codex-autoLaunch').focus();
    answer({ ok: true, clients: { list: rowsFor([], states('restart', 'missing')) } });
    await flush();
    expect(badge('codex')).toBe('Installed, restart needed');
    expect(document.activeElement!.id).toBe('clients-codex-autoLaunch');
  });

  it('no other client installed: a short start text and no error', async () => {
    await openSettings({ states: states('missing', 'missing') });
    expect($('setting-clients').textContent).toContain('No other coding client is installed, so Claude Code runs every task.');
    expect($('setting-clients').querySelector('.setting-error:not([hidden])')).toBeNull();
  });

  it('demo mode: the switches are off with the reason', async () => {
    await openSettings({ demo: true });
    for (const id of ['codex', 'antigravity']) {
      expect($(`clients-${id}-autoLaunch`).disabled).toBe(true);
      expect($(`clients-${id}-autoLaunch-help`).textContent).toContain('demo');
    }
  });
});

describe('GET /api/settings?part=clients', () => {
  const FILE = path.join(home, 'queue.json');
  fs.writeFileSync(FILE, JSON.stringify(queueWith([task('EX-1', { client: 'codex' })])));
  const get = (clientStates: () => Promise<unknown>) =>
    settingRoutes({ FILE, CONFIG: {}, MAIN_TREE: home, clientStates, json: (_r: unknown, status: number, body: any) => ({ status, body }) }).getSettings(
      {}, {}, new URL('http://localhost/api/settings?part=clients'),
    );

  it('sends the rows with their state, and a failed look is a 503 with its reason', async () => {
    const a = await get(async () => states('installed', 'unknown'));
    expect(a.status).toBe(200);
    expect(a.body.clients.list.map((r: any) => [r.id, r.state, r.openTasks])).toEqual([['codex', 'installed', 1], ['antigravity', 'unknown', 0]]);
    expect(await get(() => Promise.reject(new Error('no reg')))).toMatchObject({ status: 503, body: { ok: false } });
  });
});

describe('the client choice on a task', () => {
  const REASON = /Codex is read-only here, so it cannot take class K/;

  it('Add task: a task can be given a client, and a class it cannot take shows the reason', async () => {
    await board();
    $('add-task-button').click();
    await flush();
    const client = $('add-task-client');
    expect([...client.options].map((x: any) => x.value)).toEqual(['', 'codex']);
    expect(client.value).toBe('');
    expect($('add-task-class').closest('.field').hidden).toBe(true);
    pick(client, 'codex');
    expect($('add-task-class').closest('.field').hidden).toBe(false);
    expect($('add-task-client-why').textContent).toMatch(REASON);
    pick($('add-task-class'), 'U');
    expect($('add-task-client-why').textContent).toBe('');
    $('add-task-title').value = 'Read the logs';
    $('add-task-title').dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.add-task-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(posts[0]).toMatchObject({ path: '/api/plan-to-task', body: { form: { client: 'codex', class: 'U' } } });
  });

  it('Add task: with no other client installed or used the form is as before', async () => {
    await board({ states: states('missing', 'unknown') });
    $('add-task-button').click();
    await flush();
    expect($('add-task-client').closest('.field').hidden).toBe(true);
    $('add-task-title').value = 'Plain';
    $('add-task-title').dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.add-task-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(posts[0].body.form.class).toBe('K');
    expect(posts[0].body.form).not.toHaveProperty('client');
  });

  const openEdit = async (o: Setup) => {
    await board(o);
    (document.querySelector('.summary[data-id="EX-1"] .summary-button') as HTMLElement).click();
    await flush();
    ([...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit') as HTMLButtonElement).click();
    await flush();
  };
  const save = async () => {
    document.querySelector('form.task-edit')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    return posts.find((p) => p.path === '/api/task-edit')!.body.form;
  };

  it('the edit form: a task can be given a client, and a class it cannot take shows the reason', async () => {
    await openEdit({});
    pick($('edit-client'), 'codex');
    expect($('edit-client-why').textContent).toMatch(REASON);
    pick($('edit-class'), 'U');
    expect($('edit-client-why').textContent).toBe('');
    expect(await save()).toMatchObject({ client: 'codex', class: 'U' });
  });

  it("the edit form keeps the task's own client when the list cannot be read, and sends nothing for it untouched", async () => {
    await openEdit({ run: { client: 'codex' }, part: () => Promise.reject(new Error('down')) });
    expect($('edit-client').closest('.field').hidden).toBe(false);
    expect($('edit-client').value).toBe('codex');
    expect(await save()).not.toHaveProperty('client');
  });

  it("a task's own delivery decides before its class", async () => {
    await openEdit({ run: { client: 'codex', delivery: 'report' } });
    expect($('edit-client-why').textContent).toBe('');
  });

  it('the server takes the client for a new task, leaves the default out and refuses an unknown one', () => {
    const call = (client?: string) =>
      planToTaskCall({ dry: true, plan: null, form: { id: 'EX-9', title: 'Read', class: 'U', domain: 'general', mission: 'Read it.', files: '', client } });
    expect(call('codex').task.client).toBe('codex');
    for (const c of [undefined, '', 'claude']) expect(call(c).task).not.toHaveProperty('client');
    expect(call('nobody').error.join()).toContain('client');
  });
});

beforeEach(() => {
  posts = [];
});

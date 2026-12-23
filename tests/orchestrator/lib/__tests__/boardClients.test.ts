// =============================================================
// boardClients.test.ts: the server's side of the other coding clients on the board (CLIENTS-UI-1): the rows of Settings >
// Other clients (GET /api/settings?part=clients, lib/clientPresence.js) and the client of a new task. What the board
// draws from them needs the whole board in jsdom, so it is in queueBoardDecideRefresh.test.ts ("The other coding
// clients"): a new jsdom file would be one more E2E file (the e2eFiles baseline).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { planToTaskCall } from '../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-clients-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const task = (id: string, own: object = {}) => ({ id, title: `Task ${id}`, class: 'K', status: 'waiting', ...own });
const queueWith = (tasks: object[]) => ({ limits: {}, tasks, projects: {} });
const states = (codex: string, antigravity: string) => ({ codex: { state: codex, dir: null }, antigravity: { state: antigravity, dir: null } });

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

describe('the client of a new task from the board', () => {
  it('the server takes the client for a new task, leaves the default out and refuses an unknown one', () => {
    const call = (client?: string) =>
      planToTaskCall({ dry: true, plan: null, form: { id: 'EX-9', title: 'Read', class: 'U', domain: 'general', mission: 'Read it.', files: '', client } });
    expect(call('codex').task.client).toBe('codex');
    for (const c of [undefined, '', 'claude']) expect(call(c).task).not.toHaveProperty('client');
    expect(call('nobody').error.join()).toContain('client');
  });
});

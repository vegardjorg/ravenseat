// =============================================================
// boardRouting.test.ts (ROUTE-BOARD-1): the server's side of the Routing tab: what it runs (api/actions.mjs), what it says of the
// clients (data/routing.mjs), and the line about another client on an approve card. What the page draws needs the whole board in
// a DOM, so it is in boardPlugins.test.ts ("the Routing tab"). The rows and the refusals: routeCommand.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { routingLooks } from '../../../../plugin/scripts/orchestrator/queue-board/data/routing.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const B = require(`${LIB}/queueBoard.js`) as any;
const D = require(`${LIB}/queueDecisions.js`) as any;
const DEMO = require(`${LIB}/demoMode.js`) as any;

/** The server's own way from the post to the command. */
async function action(body: any) {
  const ran: string[][] = [];
  const c = { no: (message: string) => ({ status: 400, message }), queueNow: () => ({ tasks: [] }), run: async (args: string[]) => void ran.push(args) };
  const r: any = await actionRoutes({}).action(body, c);
  return { ran, no: r?.message ?? null };
}

describe('the server of the Routing tab', () => {
  it('runs the chat command, and never passes on a word that could be a flag', async () => {
    expect((await action({ type: 'route-set', kind: 'review', client: 'codex', model: 'gpt-5' })).ran).toEqual([['route', 'review', 'codex', 'gpt-5']]);
    expect((await action({ type: 'route-set', kind: 'adversarial', client: 'claude,codex' })).ran).toEqual([['route', 'adversarial', 'claude,codex']]);
    expect((await action({ type: 'route-reset' })).ran).toEqual([['route', 'reset']]);
    for (const bad of [{ kind: 'review' }, { kind: 'review', client: '--by' }, { kind: 'review', client: 'codex', model: 'a b' }, { kind: ['review'], client: 'codex' }])
      expect(await action({ type: 'route-set', ...bad }), JSON.stringify(bad)).toMatchObject({ ran: [], no: expect.stringContaining('invalid choice') });
  });

  it('GET /api/routing says why a client cannot be chosen', async () => {
    const deps = { host: 'claude', states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'missing' } }), find: () => ({ command: 'codex', pre: [] }), signedIn: async () => false };
    let sent: any;
    await actionRoutes({ routingDeps: deps, json: (_res: unknown, status: number, body: object) => (sent = { status, ...body }) }).getRouting({}, {});
    expect(sent).toMatchObject({ status: 200, ok: true, refusals: { review: { codex: 'it is not signed in' } }, out: ['codex'] });
    const signedIn = await routingLooks({ ...deps, signedIn: async () => true });
    expect(signedIn.refusals.review.codex).toBeUndefined();
    expect(signedIn.out).toEqual([]);
  });

  it('demo mode refuses both changes as settings', () => {
    for (const type of ['route-set', 'route-reset']) expect(DEMO.refusal('POST', '/api/action', { type })).toMatchObject({ status: 409, answer: { refused: 'settings' } });
  });
});

it('L1: a proposal that names another client says so in Decisions, and one that names none has no such line', () => {
  const task = { id: 'EX-1', title: 'A task', class: 'K', status: 'proposed' };
  const linesOf = (own: object) => D.decisions(B.board({ tasks: [{ ...task, ...own }] }).inbox).find((x: any) => x.id === 'EX-1').context.join('\n');
  expect(linesOf({ client_routes: { review: 'codex' } })).toContain('EX-1 client_routes: review runs on codex.');
  expect(linesOf({})).not.toContain('client_routes');
});

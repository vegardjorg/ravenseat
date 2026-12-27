// @vitest-environment jsdom
/* e2e-ok: mounts the whole board page in jsdom to prove what the owner sees and what is saved; no process is started */
// =============================================================
// boardRouting.test.ts (ROUTE-BOARD-1): the Routing tab (queue-board/board/routing.js) in the real page, what the server says of
// it (data/routing.mjs) and what it runs (api/actions.mjs). fetch is a stand-in: the server's rows and the change are the real
// lib/routeTable.js on a config text kept here, so "the same setting" is tested and not only named.
// The rows and the refusals: routeCommand.test.ts. The command in a real process: __tests__/routeFlow.test.ts.
// =============================================================
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { actionRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/actions.mjs';
// @ts-expect-error: a plain .mjs module without types
import { routingLooks, routingNow } from '../../../../plugin/scripts/orchestrator/queue-board/data/routing.mjs';
import { mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const B = require(`${LIB}/queueBoard.js`) as any;
const D = require(`${LIB}/queueDecisions.js`) as any;
const RT = require(`${LIB}/routeTable.js`) as any;
const DEMO = require(`${LIB}/demoMode.js`) as any;
const QC = require(`${LIB}/queueConfig.js`) as any;

const $ = (id: string) => document.getElementById(id) as any;
const text = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
const row = (kind: string) => $('board').querySelector(`tr[data-kind="${kind}"]`) as HTMLElement;
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

const host = 'claude';
const READY = { claude: { why: null, models: ['opus', 'sonnet'] }, codex: { why: null, models: [] }, antigravity: { why: 'it is not installed', models: [] } };
let file: string; // queue.config.json, as text
let looks: any;
let refuse: string | null;
let demo: boolean;
let posts: any[];
let asks: string[];
let version = 0;
let tasks: object[];

const config = () => QC.merge(QC.STANDARD, JSON.parse(file));
const state = () => ({
  version: `v${version}`,
  data: { ...B.board({ settings: { projects: [{ id: 'ex', name: 'Example' }] }, tasks }), gitError: null, logo: false, features: { ...QC.FEATURES }, checksPanel: false, routing: routingNow(config(), { host }), ...(demo ? { demo: { on: true } } : {}) },
});
/** What `ravenseat route` does with these words: the real change on the real text. */
function route(words: string[]) {
  const [kind, client, model] = words;
  const r = kind === 'reset' ? { text: RT.resetText(file) } : RT.changeText(file, { kind, client, model }, { cfg: config(), host, refusals: RT.refusalsOf(looks, { host }) });
  if (r.error) return { status: 409, body: { ok: false, message: r.error } };
  file = r.text;
  version += 1;
  return { status: 200, body: { ok: true, message: '' } };
}
/** The server's own way from the post to the command. */
async function action(body: any) {
  const ran: string[][] = [];
  const c = { no: (message: string) => ({ status: 400, message }), queueNow: () => ({ tasks: [] }), run: async (args: string[]) => void ran.push(args) };
  const r: any = await actionRoutes({}).action(body, c);
  return { ran, no: r?.message ?? null };
}
async function answer(url: string, body: any) {
  asks.push(url);
  if (url.startsWith('/api/state')) return { status: 200, body: state() };
  if (url === '/api/routing') return { status: 200, body: { ok: true, refusals: RT.refusalsOf(looks, { host }), models: Object.fromEntries(Object.entries(looks).map(([k, v]: any) => [k, v.models])) } };
  if (url === '/api/action') {
    posts.push(body);
    if (refuse) return { status: 409, body: { ok: false, message: refuse } };
    const { ran } = await action(body);
    return route(ran[0].slice(1));
  }
  if (url === '/api/setting') posts.push(body);
  return { status: 200, body: { ok: true } };
}
async function board(hash = '#view=routing') {
  resetBoardWindow();
  posts = [];
  asks = [];
  version += 1;
  history.replaceState(null, '', `/${hash}`);
  mountBoard({
    before: () => {
      (window as any).fetch = async (url: string, init?: { body?: string }) => {
        const { status, body } = await answer(url, init?.body ? JSON.parse(init.body) : null);
        return { ok: status < 400, status, json: async () => body };
      };
    },
  });
  await settle();
  await settle();
}
async function choose(id: string, value: string) {
  const c = $(id);
  c.focus();
  c.value = value;
  c.dispatchEvent(new Event('change', { bubbles: true }));
  for (let i = 0; i < 4; i++) await settle();
}
/** The board's own poll. */
const poll = async () => {
  window.dispatchEvent(new Event('focus'));
  await settle();
  await settle();
};
const options = (id: string) => [...$(id).options].map((o: any) => [o.textContent, o.disabled]);

beforeEach(() => {
  file = '{\n  "baseBranch": "main"\n}\n';
  looks = structuredClone(READY);
  refuse = null;
  demo = false;
  tasks = [];
});
afterAll(() => resetBoardWindow());

describe('the Routing tab', () => {
  it('acceptance 1: shows one row per kind of work with the client and model that does it now', async () => {
    file = JSON.stringify({ clientRoutes: { 'reviewer-security': { client: 'codex', model: 'gpt-5' } } });
    await board('');
    $('show-routing').click();
    await settle();
    expect($('show-routing').getAttribute('aria-selected')).toBe('true');
    expect([...$('board').querySelectorAll('tbody tr')].map((r) => (r as HTMLElement).dataset.kind)).toEqual(['build', 'investigate', 'review', 'security', 'plan', 'adversarial', 'findings']);
    expect(text($('routing-client-review').selectedOptions[0])).toBe('Same as the leader (Claude)');
    expect(text(row('security').lastElementChild)).toBe('OpenAI');
    expect($('routing-client-security').value).toBe('codex');
    expect($('routing-model-security').value).toBe('gpt-5');
    expect(text($('board'))).toContain('Claude to Anthropic, Codex to OpenAI, Antigravity to Google');
  });

  it('acceptance 2: a change on the tab saves what the chat command saves, and a change in the chat shows on the tab', async () => {
    await board();
    await choose('routing-client-security', 'codex');
    expect(posts).toEqual([{ type: 'route-set', kind: 'security', client: 'codex' }]);
    const byTab = JSON.parse(file);
    expect(byTab).toEqual({ baseBranch: 'main', clientRoutes: { 'reviewer-security': 'codex' } });
    expect(text(row('security').lastElementChild)).toBe('OpenAI');
    expect(document.activeElement?.id).toBe('routing-client-security');
    // The same from the chat: the same file, and the tab shows it on its next poll.
    file = '{\n  "baseBranch": "main"\n}\n';
    route(['security', 'codex']);
    expect(JSON.parse(file)).toEqual(byTab);
    route(['review', 'codex', 'gpt-5']);
    await poll();
    expect($('routing-client-review').value).toBe('codex');
    expect($('routing-model-review').value).toBe('gpt-5');
  });

  it('acceptance 3: a client that is not installed or signed in is shown with the reason and cannot be chosen', async () => {
    looks.codex.why = 'it is not signed in';
    file = JSON.stringify({ clientRoutes: { review: 'codex' } });
    await board();
    expect(options('routing-client-security')).toContainEqual(['Codex: it is not signed in', true]);
    expect(options('routing-client-security').find(([name]) => String(name).startsWith('Antigravity'))?.[1]).toBe(true);
    // The one that stands there stays, and the row says who does it meanwhile.
    expect($('routing-client-review').value).toBe('codex');
    expect(text(row('review'))).toContain('Codex cannot do this now: it is not signed in. Claude does it until then.');
  });

  it('a save that fails keeps the old value and says why', async () => {
    refuse = 'could not write queue.config.json (EACCES)';
    await board();
    await choose('routing-client-review', 'codex');
    expect($('routing-client-review').value).toBe('standard');
    expect(text(row('review').querySelector('[role="alert"]'))).toBe('Not saved: could not write queue.config.json (EACCES)');
    expect(JSON.parse(file)).toEqual({ baseBranch: 'main' });
  });

  it('build and investigate take a model; two agents can do the adversarial review; one button sets everything back', async () => {
    await board();
    expect($('routing-client-build')).toBeNull();
    expect($('routing-reset').disabled).toBe(true);
    await choose('routing-model-build', 'opus');
    await choose('routing-client-adversarial', 'claude,codex');
    expect(JSON.parse(file)).toMatchObject({ models: { byClass: { K: 'opus', D: 'opus', 'D+': 'opus' } }, adversarialReview: { agents: ['claude', 'codex'] } });
    expect(text(row('adversarial').lastElementChild)).toBe('Anthropic and OpenAI');
    await choose('routing-model-build', '');
    expect(posts.at(-1)).toEqual({ type: 'route-set', kind: 'build', client: 'standard' });
    $('routing-reset').click();
    for (let i = 0; i < 4; i++) await settle();
    expect(JSON.parse(file)).toEqual({ baseBranch: 'main' });
  });

  it('the start of the adversarial review is set with the settings there are', async () => {
    await board();
    expect($('routing-adv-every').disabled).toBe(true); // off: the number does nothing
    $('routing-adv-on').click();
    for (let i = 0; i < 4; i++) await settle();
    expect(posts).toEqual([{ key: 'adversarialReview.enabled', value: 'on' }]);
  });

  it('a poll without a change leaves the control with the focus, and every control has a name', async () => {
    await board();
    const c = $('routing-client-review');
    c.focus();
    version += 1;
    await poll();
    expect(document.activeElement).toBe(c);
    for (const x of $('board').querySelectorAll('select, input')) expect(x.getAttribute('aria-label') ?? text($('board').querySelector(`label[for="${x.id}"]`)), x.id).toBeTruthy();
  });

  it('demo mode shows the rows, changes nothing and asks no client', async () => {
    demo = true;
    await board();
    expect([...$('board').querySelectorAll('select, input, #routing-reset')].every((x: any) => x.disabled)).toBe(true);
    expect(asks).not.toContain('/api/routing');
    for (const type of ['route-set', 'route-reset']) expect(DEMO.refusal('POST', '/api/action', { type })).toMatchObject({ status: 409, answer: { refused: 'settings' } });
  });
});

describe('the server', () => {
  it('runs the chat command, and never passes on a word that could be a flag', async () => {
    expect((await action({ type: 'route-set', kind: 'review', client: 'codex', model: 'gpt-5' })).ran).toEqual([['route', 'review', 'codex', 'gpt-5']]);
    expect((await action({ type: 'route-reset' })).ran).toEqual([['route', 'reset']]);
    for (const bad of [{ kind: 'review' }, { kind: 'review', client: '--by' }, { kind: 'review', client: 'codex', model: 'a b' }, { kind: ['review'], client: 'codex' }])
      expect(await action({ type: 'route-set', ...bad }), JSON.stringify(bad)).toMatchObject({ ran: [], no: expect.stringContaining('invalid choice') });
  });

  it('GET /api/routing says why a client cannot be chosen', async () => {
    const deps = { host, states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'missing' } }), find: () => ({ command: 'codex', pre: [] }), signedIn: async () => false };
    let sent: any;
    await actionRoutes({ routingDeps: deps, json: (_res: unknown, status: number, body: object) => (sent = { status, ...body }) }).getRouting({}, {});
    expect(sent).toMatchObject({ status: 200, ok: true, refusals: { review: { codex: 'it is not signed in' } } });
    expect((await routingLooks({ ...deps, signedIn: async () => true })).refusals.review.codex).toBeUndefined();
  });
});

describe('the approve card (L1)', () => {
  it('says which client gets the code before the owner approves, on the card and in Decisions', async () => {
    const proposal = { id: 'EX-1', title: 'A task', project: 'ex', class: 'K', status: 'proposed', priority: 100, deps: [], owned_files: [], client_routes: { review: 'codex' }, created_at: '2026-12-20T08:00:00Z' };
    tasks = [proposal];
    const line = 'EX-1 client_routes: review runs on codex.';
    const [item] = D.decisions(B.board({ tasks }).inbox).filter((x: any) => x.id === 'EX-1');
    expect(item.context).toContain(line);
    await board('#view=flat&task=EX-1');
    expect(text($('panel').querySelector('[data-routes]'))).toBe(line);
  });
});

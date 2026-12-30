// @vitest-environment jsdom
/* e2e-ok: mounts the whole board page in jsdom to prove what the owner sees and what is never sent; no process is started */
// =============================================================
// boardPlugins.test.ts (PLUGIN-TAB-1): the Plugins tab (queue-board/board/hooks.js) in the real page, and the route that
// takes one power away (queue-board/api/pluginPowers.mjs). No server and no child process: fetch is a stand-in that keeps
// every call, so a test can say what was NOT sent.
//
// Locks: the tab is in the main menu by default and features.plugins hides it; the old #hooks link opens it; a link is
// never fetched before the yes in the dialog; a plugin's own texts are text, never HTML; the empty list, a failed fetch
// and demo mode each say what they are. The panels of plugins (queue-board/board/pluginPanels.js, PLUGIN-PANELS-1): one shows
// in the place and the order the user picked, and markup in its data is text; what the server does is in pluginPanels.test.ts.
// Their own pages (queue-board/board/pluginPages.js, PLUGIN-PAGES-1): a frame with allow-scripts and nothing more, a channel
// that answers four questions with copies, and the menu the user makes. jsdom enforces no sandbox: a hostile page is tried
// in a real browser in __tests__/pluginRoutes.test.ts, and the server is in pluginPages.test.ts.
// =============================================================
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const B = require(`${LIB}/queueBoard.js`) as { board: (queue: unknown) => any };
const UH = require(`${LIB}/userHooks.js`) as { EVENTS: readonly string[] };
const PE = require(`${LIB}/pluginEvents.js`) as { isWatch: (e: string) => boolean };
const QC = require(`${LIB}/queueConfig.js`) as { FEATURES: Record<string, boolean>; STANDARD: object; merge: (a: object, b: object) => any };
const RT = require(`${LIB}/routeTable.js`) as any;

const COMMIT = 'a'.repeat(40);
const LINK = 'https://github.com/example/ping';
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const main = () => $('board');
const text = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (label: string, inside: Element = document.body) =>
  [...inside.querySelectorAll('button')].find((b) => text(b).startsWith(label) || b.getAttribute('aria-label') === label) as HTMLButtonElement;
/** From here the timers go only when a test says so. After board(), which puts the window's own timers back. */
const stopClock = () => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = async () => {
  if (vi.isFakeTimers()) return void (await pass(0));
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

type Call = { path: string; body: any };
type Reply = { status?: number; body: any };
let calls: Call[] = [];
let demo = false;
let features: Record<string, boolean>;
let version = 0;
/** What the server has and answers; a test changes it. */
let installed: any[];
let catalog: any[];
let onPlugin: (b: any) => Reply;
let onPower: () => Reply;
/** The rows of GET /api/plugins?panels=1. */
let panelRows: any[];
/** The rows of GET /api/plugins?pages=1, or the words of a failed answer. */
let pageRows: any[] | string;
let tasks: object[];
let focus: object | undefined;
/** Set: POST /api/plugin answers only when the test calls the function that is put here. */
let holding: (() => void)[] | null = null;

const plugin = (over: object = {}) => ({
  name: 'ping', version: '1.2.0', title: 'Ping a room', description: 'Says when a task is merged', author: null, homepage: null, category: 'notify',
  events: ['after.merge'], laterEvents: [], canBlock: false, wants: [], timeoutSec: 30, run: 'node ping.mjs', commands: [], env: [],
  source: 'folder', on: ['after.merge'], may: [], stored: [], paused: null, from: LINK, commit: COMMIT, notices: [], last: null, ...over,
});
const sample = (over: object = {}) => ({
  name: 'jira-sync', event: 'task.added', events: ['task.added'], onEvents: [], purpose: 'creates a Jira issue per task', blockable: false, on: false,
  blocking: false, script: '.ravenseat/hooks/jira-sync.mjs', shipped: true, copy: 'none', env: [], last: null, title: 'Jira issue per task', category: 'issues', ...over,
});
const look = (over: object = {}) => ({
  ok: true, ...plugin(), source: LINK, commit: COMMIT, seen: 'fake-seen', mayBeFork: false, cannotTurnOn: null, text: [],
  env: [{ name: 'PING_URL', required: true, help: 'the room', set: false }],
  powers: [
    { power: 'push-force', why: null, what: 'force pushes', known: true },
    { power: 'approve', why: 'small tasks', what: 'passes the review hold', known: true },
  ],
  ...over,
});

const task = { id: 'EX-1', title: 'A task', project: 'ex', class: 'K', status: 'queued', priority: 100, deps: [], owned_files: [], created_at: '2026-12-20T08:00:00Z' };
const state = () => ({
  version: `v${version}`,
  data: { ...B.board({ settings: { projects: [{ id: 'ex', name: 'Example' }] }, tasks, focus }), gitError: null, logo: false, features: { ...features }, checksPanel: false, ...(demo ? { demo: { on: true } } : {}) },
});
/** A new state from the server, fetched as the board does when its window gets the focus. */
const newState = async () => {
  version += 1;
  window.dispatchEvent(new Event('focus'));
  await settle();
};

function answer(filePath: string, body: any): Reply {
  if (filePath.startsWith('/api/state')) return { body: state() };
  if (demo && /plugin|hooks/.test(filePath)) return { status: 409, body: { ok: false, message: 'Not in demo mode' } };
  if (filePath.startsWith('/api/plugins?panels=1')) {
    const q = new URL(filePath, 'http://x').searchParams;
    const [only, not] = ['only', 'not'].map((k) => q.get(k)?.split(','));
    return { body: { ok: true, panels: panelRows.filter((r) => (!only || only.includes(r.id)) && !not?.includes(r.id)) } };
  }
  if (filePath === '/api/plugins?pages=1') return typeof pageRows === 'string' ? { status: 500, body: { ok: false, message: pageRows } } : { body: { ok: true, pages: pageRows } };
  if (filePath === '/api/plugins') return { body: { ok: true, installed, problems: [], catalog, configError: null } };
  if (filePath === '/api/hooks') return { body: { ok: true, samples: catalog, own: [{ event: 'after.merge', name: 'mine.mjs', cmd: 'node mine.mjs', required: false, last: null }], configError: null } };
  if (filePath === '/api/plugin') return onPlugin(body);
  if (filePath === '/api/plugin-power') return onPower();
  return { body: { ok: true } };
}

/** Mounts the board. kept, pages: what the browser has kept of where the panels stand, and of the own pages in the menu. */
async function board(o: { hash?: string; open?: boolean; kept?: string | null; pages?: string | null } = {}) {
  resetBoardWindow();
  calls = [];
  version += 1;
  history.replaceState(null, '', `/${o.hash ?? ''}`);
  mountBoard({
    before: () => {
      if (o.kept) localStorage.setItem('queue-board-plugin-panels', o.kept);
      if (o.pages) localStorage.setItem('queue-board-plugin-pages', o.pages);
      (window as any).fetch = async (filePath: string, init?: { body?: string }) => {
        const body = init?.body ? JSON.parse(init.body) : null;
        calls.push({ path: filePath, body });
        const { status = 200, body: out } = answer(filePath, body);
        if (holding && filePath === '/api/plugin') await new Promise<void>((r) => holding!.push(r));
        return { ok: status < 400, status, json: async () => out };
      };
    },
  });
  await settle();
  if (o.open !== false) {
    $('show-plugins').click();
    await settle();
  }
}
const sent = (what: string) => calls.filter((c) => c.path === '/api/plugin' && c.body?.do === what);
const dialog = () => $('plugin-dialog');
async function lookUp(link = LINK) {
  const field = $('plugin-link') as HTMLInputElement;
  field.value = link;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  button('Look up', main()).click();
  await settle();
}

beforeEach(() => {
  demo = false;
  holding = null;
  features = { ...QC.FEATURES };
  panelRows = [];
  pageRows = [];
  tasks = [task];
  focus = undefined;
  installed = [plugin()];
  onPower = () => ({ body: { ok: true } });
  catalog = [sample(), sample({ name: 'commitlint', title: 'Commit message check', purpose: 'reads commit subjects', category: 'checks' })];
  onPlugin = (b) => (b.do === 'look' ? { body: look() } : { body: { ok: true, name: 'ping', on: true, may: [], leftOut: [] } });
});
afterEach(() => void vi.useRealTimers());
afterAll(() => resetBoardWindow());

// The Routing tab (queue-board/board/routing.js, ROUTE-BOARD-1). It is here because it needs the whole page, and a new jsdom file
// would be one more E2E file (the e2eFiles baseline). The rows and the change behind the stand-in fetch are the real
// lib/routeTable.js on a config text kept here, so "the same setting" is tested and not only named. The rules: routeCommand.test.ts;
// the server: boardRouting.test.ts; the command in a real process: __tests__/settingsCli.test.ts.
describe('the Routing tab', () => {
  const host = 'claude';
  const NONE = '{\n  "baseBranch": "main"\n}\n';
  let file: string; // queue.config.json, as text
  let looks: any;
  let refuse: string | null;
  let posts: any[];
  let asks: string[];
  let routingNow: any;
  const it$ = (id: string) => document.getElementById(id) as any;
  const row = (kind: string) => main().querySelector(`tr[data-kind="${kind}"]`) as HTMLElement;
  const config = () => QC.merge(QC.STANDARD, JSON.parse(file));
  /** What `ravenseat route` does with these words. */
  const route = ([kind, client, model]: string[]): Reply => {
    const r = kind === 'reset' ? { text: RT.resetText(file) } : RT.changeText(file, { kind, client, model }, { cfg: config(), host, refusals: RT.refusalsOf(looks, { host }) });
    if (r.error) return { status: 409, body: { ok: false, message: r.error } };
    file = r.text;
    version += 1;
    return { body: { ok: true, message: '' } };
  };
  const reply = (url: string, body: any): Reply => {
    asks.push(url);
    if (url.startsWith('/api/state')) return { body: { version: `v${version}`, data: { ...state().data, routing: routingNow(config(), { host }) } } };
    if (url === '/api/routing') return { body: { ok: true, refusals: RT.refusalsOf(looks, { host }), out: RT.outOf(looks), models: Object.fromEntries(Object.entries<any>(looks).map(([k, v]) => [k, v.models])) } };
    if (url.startsWith('/api/action') || url === '/api/setting') posts.push(body);
    if (url !== '/api/action') return { body: { ok: true } };
    if (refuse) return { status: 409, body: { ok: false, message: refuse } };
    return route(body.type === 'route-reset' ? ['reset'] : [body.kind, body.client, body.model]);
  };
  const wait = async () => {
    for (let i = 0; i < 4; i++) await settle();
  };
  async function open(hash = '#view=routing') {
    resetBoardWindow();
    posts = [];
    asks = [];
    version += 1;
    history.replaceState(null, '', `/${hash}`);
    mountBoard({
      before: () => {
        (window as any).fetch = async (url: string, init?: { body?: string }) => {
          const { status = 200, body } = reply(url, init?.body ? JSON.parse(init.body) : null);
          return { ok: status < 400, status, json: async () => body };
        };
      },
    });
    await wait();
  }
  async function choose(id: string, value: string) {
    const c = it$(id);
    c.focus();
    c.value = value;
    c.dispatchEvent(new Event('change', { bubbles: true }));
    await wait();
  }
  const options = (id: string) => [...it$(id).options].map((o: any) => [o.textContent, o.disabled]);

  beforeEach(async () => {
    // @ts-expect-error: a plain .mjs module without types
    ({ routingNow } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/routing.mjs'));
    file = NONE;
    looks = { claude: { why: null, models: ['opus', 'sonnet'] }, codex: { why: null, models: [] }, antigravity: { why: 'it is not installed', out: true, models: [] }, opencode: { why: 'it is not installed', out: true, models: [] }, grok: { why: 'it is not installed', out: true, models: [] } };
    refuse = null;
  });

  it('acceptance 1: shows one row per kind of work with the client and model that does it now', async () => {
    file = JSON.stringify({ clientRoutes: { 'reviewer-security': { client: 'codex', model: 'gpt-5' } } });
    await open('');
    it$('show-routing').click();
    await wait();
    expect(it$('show-routing').getAttribute('aria-selected')).toBe('true');
    expect([...main().querySelectorAll<HTMLElement>('tbody tr')].map((r) => r.dataset.kind)).toEqual(['build', 'investigate', 'spare', 'review', 'security', 'plan', 'adversarial', 'findings', 'issues']);
    expect(text(it$('routing-client-review').selectedOptions[0])).toBe('Standard (Claude)');
    expect(options('routing-client-adversarial').map(([name]) => name).slice(0, 2)).toEqual(['Standard (another provider than the builder)', 'Claude']);
    // No spare until one is named (SPARE-CLIENT-1); the client that leads can be the spare of another one.
    expect(options('routing-client-spare').map(([name]) => name).slice(0, 3)).toEqual(['None', 'Claude', 'Codex']);
    expect(text(row('spare').lastElementChild)).toBe('No other company');
    expect(text(main())).not.toMatch(/null|leader/i);
    // What a reviewer of each other client can read, and that a client chosen for tasks runs by itself, stand once, above the table, and under no row.
    const notes = [...main().querySelectorAll('.routing-note')].filter((p) => /^(A Codex reviewer|When (?:Antigravity|OpenCode|Grok) reviews|A client chosen for Build)/.test(text(p)));
    expect(notes.map(text)).toEqual(RT.notesOf());
    expect(notes[0].compareDocumentPosition(main().querySelector('table')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main().querySelectorAll('th .routing-info')).toHaveLength(0);
    expect(text(row('security').lastElementChild)).toBe('OpenAI');
    expect(it$('routing-client-security').value).toBe('codex');
    expect(it$('routing-model-security').value).toBe('gpt-5');
    expect(text(main())).toContain('Claude to Anthropic, Codex to OpenAI, Antigravity to Google');
  });

  it('acceptance 2: a change on the tab saves what the chat command saves, and a change in the chat shows on the tab', async () => {
    await open();
    await choose('routing-client-security', 'codex');
    expect(posts).toEqual([{ type: 'route-set', kind: 'security', client: 'codex' }]);
    const byTab = JSON.parse(file);
    expect(byTab).toEqual({ baseBranch: 'main', clientRoutes: { 'reviewer-security': 'codex' } });
    expect(text(row('security').lastElementChild)).toBe('OpenAI');
    expect(document.activeElement?.id).toBe('routing-client-security');
    // The same from the chat: the same file, and the tab shows it on its next poll.
    file = NONE;
    route(['security', 'codex']);
    expect(JSON.parse(file)).toEqual(byTab);
    route(['review', 'codex', 'gpt-5']);
    await newState();
    await wait();
    expect(it$('routing-client-review').value).toBe('codex');
    expect(it$('routing-model-review').value).toBe('gpt-5');
  });

  it('acceptance 3: a client that is not installed or signed in is shown with the reason and cannot be chosen', async () => {
    Object.assign(looks.codex, { why: 'it is not signed in', out: true });
    file = JSON.stringify({ clientRoutes: { review: 'codex', 'reviewer-tests': 'codex' } });
    await open();
    expect(text(main())).toContain('Also set by hand in queue.config.json: reviewer-tests is set to Codex.');
    expect(text(main())).not.toContain('runs on Codex');
    expect(options('routing-client-security')).toContainEqual(['Codex: it is not signed in', true]);
    expect(options('routing-client-security').find(([name]) => String(name).startsWith('Antigravity'))?.[1]).toBe(true);
    // The one that stands there stays, and the row says who does it meanwhile.
    expect(it$('routing-client-review').value).toBe('codex');
    expect(text(row('review'))).toContain('Codex cannot do this now: it is not signed in. Claude does it until then.');
    // The code goes to the one that does it now. An adversarial agent has no stand-in.
    expect(text(row('review').lastElementChild)).toBe('Anthropic: Claude does it now');
    file = JSON.stringify({ adversarialReview: { agents: ['codex'] } });
    await open();
    expect(text(row('adversarial').lastElementChild)).toBe('No company: nobody does it now');
  });

  it('M1: a client that is refused but may still run keeps its own company, in the same words as the command', async () => {
    delete looks.antigravity.out; // installed: refused only for this reason, which the runner does not ask about
    looks.antigravity.why = 'it is not tried yet';
    file = JSON.stringify({ clientRoutes: { review: 'antigravity' } });
    await open();
    expect(text(row('review').lastElementChild)).toBe('Google');
    const said = text(row('review').querySelector('.routing-warn'));
    expect(said).toMatch(/^Antigravity cannot be chosen now: it is not tried yet\. It is still set, so the code can still go to Google\.$/);
    const now = RT.rowsOf({ cfg: config(), host }).find((r: any) => r.kind === 'review');
    expect(said).toBe(RT.waitingWhy(now, RT.refusalsOf(looks, { host }), host, RT.outOf(looks)));
  });

  it('a model that cannot be chosen says why as text, and different models per task type are listed under the choice', async () => {
    file = JSON.stringify({ models: { byClass: { K: 'sonnet', D: 'opus' } } });
    await open();
    const described = (id: string) => text(it$(it$(id).getAttribute('aria-describedby')));
    expect(it$('routing-model-review').disabled).toBe(true);
    expect(described('routing-model-review')).toBe('Choose a client first.');
    expect(text(it$('routing-model-build').selectedOptions[0])).toBe('Mixed');
    expect(described('routing-model-build')).toBe('Small task: sonnet, Normal task: opus, Critical task: its usual model');
  });

  it('Set everything back asks first and names what goes; Cancel keeps it, and afterwards the heading has the focus', async () => {
    file = JSON.stringify({ baseBranch: 'main', clientRoutes: { review: { client: 'codex', model: 'gpt-5' }, 'reviewer-tests': 'codex' }, models: { byClass: { K: 'sonnet', U: 'opus' } } });
    const before = file;
    await open();
    const answer = async (name: string) => {
      it$('routing-reset').focus();
      it$('routing-reset').click();
      await wait();
      expect([...it$('plugin-dialog').querySelectorAll('li')].map(text)).toEqual(['Build: Claude (Small task: sonnet, Normal task: its usual model, Critical task: its usual model)', 'Investigate: Claude, model opus', 'Review: Codex, model gpt-5', 'reviewer-tests (set by hand): Codex']);
      expect(posts).toEqual([]);
      [...it$('plugin-dialog').querySelectorAll('button')].find((b: any) => text(b) === name).click();
      await wait();
    };
    await answer('Cancel');
    expect(file).toBe(before);
    expect(document.activeElement?.id).toBe('routing-reset');
    await answer('Set everything back');
    expect(JSON.parse(file)).toEqual({ baseBranch: 'main' });
    expect(document.activeElement?.id).toBe('routing-title');
  });

  it('a save that fails keeps the old value and says why', async () => {
    refuse = 'could not write queue.config.json (EACCES)';
    await open();
    await choose('routing-client-review', 'codex');
    expect(it$('routing-client-review').value).toBe('standard');
    expect(text(row('review').querySelector('[role="alert"]'))).toBe('Not saved: could not write queue.config.json (EACCES)');
    expect(file).toBe(NONE);
  });

  it('ROUTE-BUILD-CLIENT-1: Build and Investigate show, set and take back a client, with the company named', async () => {
    looks.claude.models = ['opus', 'sonnet'];
    await open();
    for (const kind of ['build', 'investigate']) {
      // The client that leads is the standard, so it is there once.
      expect(options(`routing-client-${kind}`)).toEqual([['Standard (Claude)', false], ['Codex', false], ['Antigravity: it is not installed', true], ['OpenCode: it is not installed', true], ['Grok: it is not installed', true]]);
      await choose(`routing-client-${kind}`, 'codex');
      expect(posts.at(-1)).toEqual({ type: 'route-set', kind, client: 'codex' });
      expect(it$(`routing-client-${kind}`).value).toBe('codex');
      expect(text(row(kind).lastElementChild)).toBe('OpenAI');
      await choose(`routing-model-${kind}`, 'gpt-5');
      expect(posts.at(-1)).toEqual({ type: 'route-set', kind, client: 'codex', model: 'gpt-5' });
      expect(it$(`routing-model-${kind}`).value).toBe('gpt-5');
      await choose(`routing-model-${kind}`, '');
      expect(JSON.parse(file).clientRoutes[kind]).toBe('codex');
      await choose(`routing-client-${kind}`, 'standard');
      expect(text(row(kind).lastElementChild)).toBe('Anthropic');
      expect(JSON.parse(file)).toEqual({ baseBranch: 'main' });
    }
  });

  it('ROUTE-BUILD-CLIENT-1: Standard takes a chosen client away and keeps the models set for each task type', async () => {
    const models = { byClass: { K: 'sonnet', D: 'opus' } };
    file = JSON.stringify({ baseBranch: 'main', models });
    await open();
    await choose('routing-client-build', 'codex');
    await choose('routing-client-build', 'standard');
    expect(JSON.parse(file)).toEqual({ baseBranch: 'main', models });
    expect(text(it$('routing-model-build').selectedOptions[0])).toBe('Mixed');
  });

  it('ROUTE-BUILD-CLIENT-1: a chosen client that cannot run has its name alone in the closed list, and the row says why', async () => {
    Object.assign(looks.codex, { why: 'it is not signed in', out: true });
    file = JSON.stringify({ clientRoutes: { build: 'codex' } });
    await open();
    expect(text(it$('routing-client-build').selectedOptions[0])).toBe('Codex');
    expect(options('routing-client-investigate')).toContainEqual(['Codex: it is not signed in', true]);
    expect(text(row('build'))).toContain('Codex cannot do this now: it is not signed in. Claude does it until then.');
    expect(text(row('build').lastElementChild)).toBe('Anthropic: Claude does it now');
  });

  it('a model alone is no choice of client for build; two agents can do the adversarial review', async () => {
    await open();
    expect(it$('routing-reset').disabled).toBe(true);
    await choose('routing-model-build', 'opus');
    expect(it$('routing-client-build').value).toBe('standard');
    await choose('routing-client-adversarial', 'claude,codex');
    expect(JSON.parse(file)).toMatchObject({ models: { byClass: { K: 'opus', D: 'opus', 'D+': 'opus' } }, adversarialReview: { agents: ['claude', 'codex'] } });
    expect(text(row('adversarial').lastElementChild)).toBe('Anthropic and OpenAI');
    await choose('routing-model-build', '');
    expect(posts.at(-1)).toEqual({ type: 'route-set', kind: 'build', client: 'standard' });
    expect(it$('routing-reset').disabled).toBe(false);
  });

  it('the start of the adversarial review is set with the settings there are', async () => {
    await open();
    expect(it$('routing-adv-every').disabled).toBe(true); // off: the number does nothing
    it$('routing-adv-on').click();
    await wait();
    expect(posts).toEqual([{ key: 'adversarialReview.enabled', value: 'on' }]);
  });

  it('a poll without a change leaves the control with the focus, and every control has a name', async () => {
    await open();
    const c = it$('routing-client-review');
    c.focus();
    await newState();
    expect(document.activeElement).toBe(c);
    for (const x of main().querySelectorAll('select, input')) expect(x.getAttribute('aria-label') ?? text(main().querySelector(`label[for="${x.id}"]`)), x.id).toBeTruthy();
  });

  it('demo mode shows the rows, changes nothing and asks no client', async () => {
    demo = true;
    await open();
    expect(row('review')).not.toBeNull();
    expect([...main().querySelectorAll('select, input, #routing-reset')].every((x: any) => x.disabled)).toBe(true);
    expect(asks).not.toContain('/api/routing');
  });

  it('the approve card says which client gets the code before the owner approves', async () => {
    tasks = [{ ...task, status: 'proposed', client_routes: { review: 'codex' } }];
    await open('#view=flat&task=EX-1');
    expect(text(it$('panel').querySelector('[data-routes]'))).toBe('EX-1 client_routes: review runs on codex.');
  });
});

describe('the panels of plugins', () => {
  const row = (over: object = {}) => ({ id: 'ping/merges', plugin: 'ping', pluginTitle: 'Ping a room', name: 'merges', title: 'Merges today', data: { kind: 'number', value: '12' }, ageSec: 0, error: null, running: false, ...over });
  const MERGES = { name: 'merges', title: 'Merges today', run: 'node panel.mjs' };
  const TIME = { name: 'time', title: 'Time used', run: 'node time.mjs' };
  const open = async (id: string) => {
    $(id).click();
    await settle();
  };
  const shownIn = (place: string) => [...main().querySelectorAll(`.plugin-panels[data-place="${place}"]:not([hidden]) .plugin-panel h3`)].map(text);
  const place = async (panel: string, to: string) => {
    const select = main().querySelector(`[data-focus="panel-place:${panel}"]`) as HTMLSelectElement;
    select.value = to;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const panelAsks = () => calls.filter((c) => c.path.includes('panels='));
  const pluginRow = () => text(main().querySelector('[data-plugin="ping"]'));
  beforeEach(() => {
    panelRows = [row()];
    installed = [plugin({ panels: [MERGES] })];
  });

  it('a panel shows in the place the user picked', async () => {
    await board({ open: false });
    expect(shownIn('flat')).toEqual([]);
    expect(panelAsks()).toEqual([]); // nothing is on Flat, so Flat asks for nothing
    await open('show-statistics');
    expect(shownIn('statistics')).toEqual(['Merges today']);

    await open('show-plugins');
    await place('ping/merges', 'flat');
    await open('room-queue');
    await open('show-flat');
    expect(shownIn('flat')).toEqual(['Merges today']);
    expect(main().firstElementChild!.className).toContain('plugin-panels');
    await open('show-statistics');
    expect(shownIn('statistics')).toEqual([]);

    // Kept: the same after a reload. Then not shown at all.
    await board({ open: false, kept: localStorage.getItem('queue-board-plugin-panels') });
    expect(shownIn('flat')).toEqual(['Merges today']);
    await open('show-plugins');
    await place('ping/merges', 'off');
    for (const view of ['show-flat', 'show-statistics']) {
      await open('room-queue');
      await open(view);
      expect([...shownIn('flat'), ...shownIn('statistics')], view).toEqual([]);
    }
  });

  it('the order is the one the user picked', async () => {
    panelRows = [row(), row({ id: 'ping/time', name: 'time', title: 'Time used' })];
    installed = [plugin({ panels: [MERGES, TIME] })];
    await board({ open: false });
    await open('show-statistics');
    expect(shownIn('statistics')).toEqual(['Merges today', 'Time used']);
    await open('show-plugins');
    (main().querySelector('[data-focus="panel-up:ping/time"]') as HTMLElement).click();
    await settle();
    await open('room-queue');
    await open('show-statistics');
    expect(shownIn('statistics')).toEqual(['Time used', 'Merges today']);
  });

  it('markup in panel data is shown as text, in every kind', async () => {
    const tag = ['im', 'g'].join('');
    const markup = `<${tag} src=x><b>bold</b>`;
    const kinds = [
      { kind: 'number', value: markup, unit: markup, note: markup },
      { kind: 'list', items: [markup] },
      { kind: 'table', columns: [markup], rows: [[markup]] },
      { kind: 'chart', points: [{ label: markup, value: 2 }] },
    ];
    panelRows = kinds.map((data, i) => row({ id: `ping/p${i}`, title: markup, pluginTitle: markup, data, error: markup }));
    await board({ open: false });
    await open('show-statistics');
    const cards = [...main().querySelectorAll('.plugin-panel')];
    expect(cards).toHaveLength(4);
    for (const card of cards) {
      expect(card.querySelector(`${tag}, b, script, iframe`)).toBeNull();
      expect(card.querySelector('.plugin-panel-body')!.textContent).toContain(markup);
      expect(card.querySelector('h3')!.textContent).toBe(markup);
    }
  });

  it('a failed run shows the last answer with its age, or one plain line; the Plugins tab says why', async () => {
    panelRows = [row({ ageSec: 300, error: 'it did not answer in 20 seconds' }), row({ id: 'ping/time', title: 'Time used', data: null, ageSec: null, error: 'the answer is over 16 KB' })];
    installed = [plugin({ panels: [MERGES, TIME] })];
    await board({ open: false });
    await open('show-statistics');
    const [old, none] = [...main().querySelectorAll('.plugin-panel')].map(text);
    expect(old).toContain('12');
    expect(old).toContain('Could not be updated: it did not answer in 20 seconds. This is from 5 min ago.');
    expect(none).toContain('Nothing to show: the answer is over 16 KB.');
    await open('show-plugins');
    expect(pluginRow()).toContain('Time used: the answer is over 16 KB.');
    expect(pluginRow()).toContain('Merges today: it did not answer in 20 seconds.');
  });

  it('a plugin that is turned off takes its panel off the page, and the tab says how to get it back', async () => {
    await board({ open: false });
    await open('show-statistics');
    expect(shownIn('statistics')).toHaveLength(1);
    panelRows = [];
    installed = [plugin({ on: [], panels: [MERGES] })];
    await open('show-plugins');
    expect(pluginRow()).toContain('Panels for the board: Merges today. Turn the plugin on to show them.');
    expect(main().querySelector('[data-focus="panel-place:ping/merges"]')).toBeNull();
    await open('room-queue');
    await open('show-statistics');
    expect(shownIn('statistics')).toEqual([]);
  });

  it('a plugin whose file does not say that it needs panels has no place to pick, and its row says why', async () => {
    panelRows = [];
    installed = [plugin({ panels: [MERGES], panelsRun: false })];
    await board();
    expect(pluginRow()).toContain('Panels that are not run: Merges today. The plugin\'s file must have "needs": ["panels"].');
    expect(main().querySelector('[data-focus="panel-place:ping/merges"]')).toBeNull();
  });

  it('a panel at work is asked for again in 2 seconds, and one that is hidden meanwhile is not', async () => {
    panelRows = [row({ running: true })];
    await board({ open: false });
    const waits: number[] = [];
    const real = window.setTimeout;
    (window as any).setTimeout = (fn: () => void, ms?: number, ...a: any[]) => ((ms ?? 0) >= 2000 && waits.push(ms!), real(fn, ms, ...a));
    await open('show-plugins');
    expect(waits.filter((ms) => ms === 2000 || ms === 30_000).at(-1)).toBe(2000);
    await place('ping/merges', 'off');
    expect(waits.filter((ms) => ms === 2000 || ms === 30_000).at(-1)).toBe(30_000);
  });

  it('demo mode asks for no panel', async () => {
    demo = true;
    await board({ open: false });
    await open('show-statistics');
    expect(panelAsks()).toEqual([]);
    expect(shownIn('statistics')).toEqual([]);
  });

  it('the dialog before a fetch says which panels the plugin has and what each one runs', async () => {
    onPlugin = () => ({ body: look({ panels: [MERGES] }) });
    await board();
    await lookUp();
    expect(text(dialog())).toContain('Merges today node panel.mjs');
  });
});

describe('the own pages of plugins', () => {
  const row = (over: object = {}) => ({ id: 'ping/week', plugin: 'ping', pluginTitle: 'Ping a room', title: 'My week', error: null, ...over });
  const TEAM = row({ id: 'ping/team', title: 'The team' });
  const WEEK_ON = '["ping/week"]';
  const withPages = (over: object = {}) => plugin({ pages: [{ name: 'week', title: 'My week' }, { name: 'team', title: 'The team' }], pagesProblem: null, ...over });
  const kept = () => localStorage.getItem('queue-board-plugin-pages');
  const click = async (e: Element | null | undefined) => {
    (e as HTMLElement).click();
    await settle();
  };
  const tabs = () => [...$('room-option').querySelectorAll<HTMLElement>('.plugin-page-tab')];
  const menu = () => tabs().map((x) => text(x.querySelector('.tab-label')));
  const frame = () => main().querySelector('iframe');
  const pick = (focus: string) => click(main().querySelector(`[data-focus="${focus}"]`));
  const asks = () => calls.filter((c) => c.path.includes('pages='));
  /** Opens the first own page. got: what the board sends the page; say: a message to the board. */
  const openPage = async () => {
    await board({ open: false, pages: WEEK_ON });
    await click(tabs()[0]);
    const own = frame()!.contentWindow as any;
    const got: any[] = [];
    own.postMessage = (data: unknown) => got.push(structuredClone(data));
    return { got, say: (data: unknown, source: any = own) => window.dispatchEvent(new MessageEvent('message', { data, source })) };
  };
  beforeEach(() => {
    installed = [withPages()];
    pageRows = [row(), TEAM];
  });

  it('a page can be placed, moved and hidden in the menu', async () => {
    await board();
    expect(menu()).toEqual([]); // off until the user turns it on
    expect(asks()).toEqual([]);
    await pick('page-on:ping/week');
    await pick('page-on:ping/team');
    expect(menu()).toEqual(['My week', 'The team']);
    expect(tabs()[0].previousElementSibling!.id).toBe('show-plugins'); // after the built-in tabs
    expect(text(main())).toContain('1 of 2');

    await pick('page-left:ping/team');
    expect(menu()).toEqual(['The team', 'My week']);
    await pick('page-left:ping/team'); // already first
    expect(menu()).toEqual(['The team', 'My week']);
    await pick('page-right:ping/team');
    expect(menu()).toEqual(['My week', 'The team']);
    await pick('page-right:ping/team'); // already last
    expect(menu()).toEqual(['My week', 'The team']);
    await pick('page-right:ping/week');
    expect(menu()).toEqual(['The team', 'My week']);

    await board({ pages: kept() }); // the same after a reload
    expect(menu()).toEqual(['The team', 'My week']);
    await pick('page-on:ping/team');
    expect(menu()).toEqual(['My week']);
    expect(kept()).toBe(WEEK_ON);
  });

  it('opens in a frame with allow-scripts and nothing more, and a new state does not draw it again', async () => {
    await board({ open: false, pages: '["ping/week","ping/team"]' });
    await click(tabs()[0]);
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('src')).toBe('/plugin-page/ping/week');
    expect(text(main())).toContain('From the plugin Ping a room');
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    expect($('room-queue').getAttribute('aria-selected')).toBe('false');
    await newState();
    expect(frame()).toBe(f);

    await click(tabs()[1]);
    expect(frame()!.getAttribute('src')).toBe('/plugin-page/ping/team');
    await click($('room-queue'));
    expect(frame()).toBeNull();
    expect($('room-queue').getAttribute('aria-selected')).toBe('true');
  });

  it('has an address of its own, which opens only a page the user turned on', async () => {
    await board({ open: false, pages: WEEK_ON, hash: '#view=page&page=ping/week' });
    expect(frame()!.getAttribute('src')).toBe('/plugin-page/ping/week');
    expect(location.hash).toBe('#view=page&page=ping/week');
    for (const hash of ['#view=page&page=ping/team', '#view=page', '#view=page&page=../x']) {
      await board({ open: false, pages: WEEK_ON, hash });
      expect(frame(), hash).toBeNull();
      expect($('room-queue').getAttribute('aria-selected'), hash).toBe('true');
    }
  });

  it('the message channel gives read-only data', async () => {
    tasks = [{ ...task, status: 'waiting', content_min: 40, owned_files: ['src/hidden.ts'], notes: 'only for the board' }, { ...task, id: 'EX-2', status: 'waiting', content_min: 20, depends_on: ['EX-1'] }];
    focus = { order: ['task:EX-1', 'task:EX-2'], now_count: 1, set_by: 'only for the board' };
    const { got, say } = await openPage();
    const before = calls.length;
    say({ get: 'tasks', id: 1 });
    say({ get: 'focus', id: 'b' });
    say({ get: 'figures', id: { not: 'an id' } });
    expect(got.map((x) => [x.ravenseat, x.get, x.id])).toEqual([[1, 'tasks', 1], [1, 'focus', 'b'], [1, 'figures', null]]);
    const card = { id: 'EX-1', title: 'A task', status: 'waiting', column: 'queue', project: 'ex', feature: null, class: 'K', ready: true };
    expect(got[0].data).toEqual([card, { ...card, id: 'EX-2', ready: false }]);
    expect(got[1].data).toEqual([
      { title: expect.stringContaining('EX-1'), now: true, waiting: 1, ready: 1, minutesLeft: 40 },
      { title: expect.stringContaining('EX-2'), now: false, waiting: 1, ready: 0, minutesLeft: 20 },
    ]);
    // The columns docs/board.md names.
    expect(got[2].data).toEqual({ queue: 2, proposed: 0, batch: 0, inProgress: 0, review: 0, built: 0, openTasks: 2, waitingOnYou: 0 });

    say({ get: 'tasks', id: 2 }, window); // not from the frame
    expect(got).toHaveLength(3);
    expect(calls).toHaveLength(before); // nothing a page says reaches the server
  });

  describe('get "panels" (MACH-BOARD-2)', () => {
    const panel = (id: string, over: object = {}) => ({ id, plugin: id.split('/')[0], pluginTitle: 'x', name: id.split('/')[1], title: 'A panel', data: { kind: 'number', value: '1' }, ageSec: 5, error: null, running: false, ...over });
    const asked = () => calls.filter((c) => c.path.includes('panels=')).map((c) => c.path);
    beforeEach(() => {
      installed = [withPages({ panels: [{ name: 'a', title: 'A' }, { name: 'b', title: 'B' }] }), withPages({ name: 'pong', panels: [{ name: 'secret', title: 'S' }] })];
      panelRows = [panel('ping/a'), panel('ping/b', { data: null, ageSec: null, running: true }), panel('pong/secret')];
    });

    it('acceptance 2: a page gets only the panel answers of its own plugin', async () => {
      const { got, say } = await openPage();
      say({ get: 'panels', id: 1, only: 'pong/secret', plugin: 'pong' }); // what else it says is not looked at
      await settle();
      const row = { name: 'a', title: 'A panel', data: { kind: 'number', value: '1' }, ageSec: 5, error: null, running: false };
      expect(got).toEqual([{ ravenseat: 1, get: 'panels', id: 1, data: [row, { ...row, name: 'b', data: null, ageSec: null, running: true }] }]);
      expect(asked()).toEqual(['/api/plugins?panels=1&only=ping%2Fa%2Cping%2Fb']); // so no other plugin is run for it
    });

    it('a server that answers with more than was asked for gives the page no more', async () => {
      const { got, say } = await openPage();
      const real = (window as any).fetch;
      (window as any).fetch = async (p: string, init?: object) => (p.includes('panels=') ? { ok: true, status: 200, json: async () => ({ ok: true, panels: panelRows }) } : real(p, init));
      say({ get: 'panels', id: 1 });
      await settle();
      expect(got[0].data.map((r: any) => r.name)).toEqual(['a', 'b']);
    });

    it('a plugin with no panels gets an empty list and runs nothing; no answer from the server is null', async () => {
      installed = [withPages()];
      const a = await openPage();
      a.say({ get: 'panels', id: 1 });
      await settle();
      expect([a.got[0].data, asked()]).toEqual([[], []]);

      const b = await openPage(); // a new board, so nothing is held
      (window as any).fetch = async () => ({ ok: false, status: 500, json: async () => ({ ok: false, message: 'no' }) });
      b.say({ get: 'panels', id: 2 });
      await settle();
      expect(b.got).toEqual([{ ravenseat: 1, get: 'panels', id: 2, data: null }]);
    });

    it('after a refused key a page that goes on asking gets null, and the server is not asked again', async () => {
      const { got, say } = await openPage();
      stopClock();
      (window as any).fetch = async (p: string) => (calls.push({ path: p, body: null }), { ok: false, status: 401, json: async () => ({ ok: false, message: 'wrong key' }) });
      say({ get: 'panels', id: 1 });
      await settle();
      const before = calls.length;
      await pass(2000);
      say({ get: 'panels', id: 2 });
      await settle();
      expect(got.map((x) => [x.id, x.data])).toEqual([[1, null], [2, null]]);
      expect(calls.slice(before).map((c) => c.path)).toEqual([]);
    });

    it('questions without end ask the server once in 2 seconds, and the newest gets the answer', async () => {
      const { got, say } = await openPage();
      stopClock();
      for (let i = 1; i <= 30; i++) say({ get: 'panels', id: i });
      await settle();
      expect([got.map((x) => x.id), asked().length]).toEqual([[1], 1]);
      await pass(1999);
      expect([got.map((x) => x.id), asked().length]).toEqual([[1], 1]);
      await pass(1);
      expect([got.map((x) => x.id), asked().length]).toEqual([[1, 30], 2]);
    });

    it.each([
      ['held: the server is not asked for it', 1999, 1],
      ['at the server: its answer goes nowhere', 2000, 2],
    ])('a page that is left gets no answer, with a question %s', async (_, wait, asks) => {
      const { got, say } = await openPage();
      stopClock();
      say({ get: 'panels', id: 1 });
      await settle();
      await pass(wait); // the hold is 2000
      say({ get: 'panels', id: 2 });
      $('room-queue').click(); // before the server has answered
      await pass(5000);
      expect([got.map((x) => x.id), asked().length]).toEqual([[1], asks]);
    });
  });

  it('a page that asks without end is answered a few times a second, and the newest question wins', async () => {
    const { got, say } = await openPage();
    const ids = () => got.map((x) => `${x.get} ${x.id}`);
    const pause = () => pass(300); // one hold
    stopClock();
    for (let i = 1; i <= 50; i++) say({ get: 'tasks', id: i });
    say({ get: 'focus', id: 'x' }); // another kind does not wait for it
    expect(ids()).toEqual(['tasks 1', 'focus x']);
    await pause();
    expect(ids()).toEqual(['tasks 1', 'focus x', 'tasks 50']);
    for (const id of [51, 52]) say({ get: 'tasks', id });
    await click($('room-queue')); // the page is left before the turn of the last one comes
    await pause();
    expect(ids()).not.toContain('tasks 52');
  });

  it('the open tab is scrolled into sight when its page opens, not at every new state', async () => {
    await board({ open: false, pages: '["ping/week","ping/team"]' });
    const box = $('room-option');
    Object.defineProperty(box, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(box, 'clientWidth', { value: 300, configurable: true });
    box.getBoundingClientRect = () => ({ left: 0, right: 300 }) as DOMRect;
    for (const x of tabs()) x.getBoundingClientRect = () => ({ left: 400, right: 500 }) as DOMRect;
    await click(tabs()[0]);
    expect(box.scrollLeft).toBeGreaterThan(0);
    box.scrollLeft = 0; // the user scrolls back
    await newState();
    expect(box.scrollLeft).toBe(0);
    await click(tabs()[1]);
    expect(box.scrollLeft).toBeGreaterThan(0);
  });

  it('a message the channel does not know is ignored and logged once', async () => {
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      const { got, say } = await openPage();
      const before = calls.length;
      for (const data of [{ get: 'key' }, { get: 'constructor' }, { get: '__proto__' }, { set: 'limit', value: 9 }, 'tasks', null, undefined, 7, ['tasks'], { get: ['tasks'] }]) say(data);
      expect(got).toEqual([]);
      expect(calls).toHaveLength(before);
      expect(lines.filter((l) => l.includes('plugin page'))).toEqual(['The plugin page ping/week sent a message the board does not know. It can ask for: tasks, focus, figures, panels.']);
    } finally {
      console.warn = warn;
    }
  });

  it('a page that does not load gives one plain line and a link to the Plugins tab', async () => {
    for (const bad of [[row({ error: 'the file week.html is missing' })], 'The plugins could not be read.']) {
      pageRows = [row()];
      await board({ open: false, pages: WEEK_ON });
      pageRows = bad;
      await click(tabs()[0]);
      expect(frame()).toBeNull();
      const lines = main().querySelectorAll('p');
      expect(lines).toHaveLength(1);
      expect(text(lines[0])).toMatch(/^This page did not load: .*(missing|could not be read).* Open Plugins$/);
      await click(lines[0].querySelector('a'));
      expect($('show-plugins').getAttribute('aria-selected')).toBe('true');
    }
    pageRows = [row({ error: 'the file week.html is missing' })];
    await click($('show-plugins'));
    expect(text(main().querySelector('[data-page-line="ping/week"]'))).toBe('My week does not load: the file week.html is missing.');
  });

  it('a plugin that is removed while its page is open leads back to the queue', async () => {
    await openPage();
    pageRows = [];
    await newState();
    expect(frame()).toBeNull();
    expect(menu()).toEqual([]);
    expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    expect(text($('message'))).toBe('My week is not on the board any more: its plugin is removed or off.');
  });

  it('demo mode and a Plugins tab that is off show no page, also an open one', async () => {
    for (const off of [() => (demo = true), () => (features = { ...features, plugins: false })]) {
      demo = false;
      await openPage();
      off();
      const before = asks().length;
      await newState();
      expect(frame()).toBeNull();
      expect(menu()).toEqual([]);
      expect(asks()).toHaveLength(before);
    }
  });

  it('the row on the Plugins tab says why a page is not shown, and names in it are text', async () => {
    const markup = `<${['im', 'g'].join('')} src=x>`;
    installed = [withPages({ pagesProblem: 'the plugin\'s file must have "needs": ["pages"]' }), withPages({ name: 'pong', title: 'Pong', on: [], pages: [{ name: 'x', title: markup }] })];
    await board();
    expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('Pages that are not shown: My week, The team. Why: the plugin\'s file must have "needs": ["pages"].');
    expect(text(main().querySelector('[data-plugin="pong"]'))).toContain(`Pages for the board: ${markup}. Turn the plugin on to show them.`);
    expect(main().querySelector('[data-focus^="page-on:"]')).toBeNull();
    pageRows = [row({ title: markup, pluginTitle: markup })];
    await openPage();
    expect(menu()).toEqual([markup]);
    expect(text(main())).toContain(`From the plugin ${markup}`);
    expect(document.querySelector('[src="x"]')).toBeNull();
  });

  it('broken storage gives an empty menu', async () => {
    for (const pages of ['{', '{"a":1}', '["../x", 5, null]']) {
      await board({ open: false, pages });
      expect(menu(), pages).toEqual([]);
      expect(asks(), pages).toEqual([]);
    }
  });
});

// It is here because it needs a page to draw on, and a new jsdom file would be one more E2E file. What the panels answer is in
// machinesPanel.test.ts.
describe('the page Machines of the plugin machines (MACH-BOARD-2)', () => {
  const HTML = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/hooks-examples/machines/machines.html'), 'utf8');
  const MACHINES = ['Machine', 'Online', 'Works on', 'For', 'Load', 'Free'];
  const GOING = ['Task', 'Machine', 'Client', 'Last sign of life', 'Commits', 'Last step'];
  const DETAILS = ['Machine', 'Clients', 'Checked', 'Last steps', 'Last runs'];
  const table = (name: string, columns: string[], rows: string[][], over: object = {}) => ({ name, title: name, data: { kind: 'table', columns, rows }, ageSec: 0, error: null, running: false, ...over });
  const MINI = ['mac-mini', 'yes', 'T-1', '10 min', '1.2 on 8 cores', 'memory 12 of 16 GB, disk 200 of 500 GB'];
  const BOX = ['box', 'no, last answered 3 h 0 min ago', 'nothing from here', '', '', ''];
  const answers = () => [
    table('machines', MACHINES, [BOX, MINI]),
    table('going-on', GOING, [['T-1', 'mac-mini', 'Codex', '4 s ago', '2', 'runs a command']]),
    table('details', DETAILS, [['box', '', '', '', ''], ['mac-mini', 'Claude Code: not found; Codex: signed in, test task passed', '2 h 0 min ago', 'runs a command; thinks', 'T-0: delivered, 3 h 0 min ago; T-9: failed, 5 h 0 min ago']]),
  ];
  const windows: { close: () => void }[] = [];
  afterAll(() => windows.forEach((x) => x.close()));

  /** The page in a window of its own, with what it asked the board for. give: an answer from the board. It has the test's stopped clock. */
  function page({ hidden = false } = {}) {
    const asked: any[] = [];
    const clock = vi.isFakeTimers() ? { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: any) => clearTimeout(id) } : {};
    const { window: win } = new JSDOM(HTML, { runScripts: 'dangerously', pretendToBeVisual: !hidden, beforeParse: (x: any) => void Object.assign(x, { postMessage: (m: any) => asked.push(m), scrollTo: () => {}, ...clock }) }) as any;
    windows.push(win);
    const doc = win.document as Document;
    const turn = (to: 'hidden' | 'shown') => {
      Object.defineProperty(doc, 'hidden', { value: to === 'hidden', configurable: true });
      doc.dispatchEvent(new win.Event('visibilitychange'));
    };
    const message = (data: unknown, source: unknown = win) => win.dispatchEvent(new win.MessageEvent('message', { data, source }));
    const give = (data: unknown) => message({ ravenseat: 1, get: 'panels', id: null, data });
    const card = (name: string) => doc.querySelector(`.card[data-machine="${name}"]`) as HTMLElement;
    const part = (title: string) => [...doc.querySelectorAll('section')].find((x) => text(x.querySelector('h2')) === title)!;
    const items = (title: string) => [...part(title).querySelectorAll('li')].map(text);
    return { win, doc, asked, turn, message, give, card, part, items, shown: () => text(doc.querySelector('main')), state: () => text(doc.getElementById('state')) };
  }

  it('acceptance 1: a click on a machine shows its figures, run now, last steps, clients and last runs', () => {
    const p = page();
    expect(p.asked).toEqual([{ get: 'panels' }]);
    expect(page({ hidden: true }).asked).toEqual([]); // in the background it asks for nothing
    p.give(answers());
    expect(text(p.card('mac-mini'))).toContain('Online');
    expect(text(p.card('box'))).toContain('Not online');
    expect(p.card('mac-mini').tagName).toBe('BUTTON'); // so Enter and Space are a click, by the browser itself
    p.card('mac-mini').click();
    expect(text(p.doc.activeElement)).toBe('mac-mini');
    expect(text(p.part('Figures'))).toContain('1.2 on 8 cores');
    expect(text(p.part('Figures'))).toContain('disk 200 of 500 GB');
    expect([...p.part('Run now').querySelectorAll('dd')].map(text)).toEqual(['T-1', '10 min', 'Codex', '4 s ago', '2', 'runs a command']);
    expect(p.items('Last steps')).toEqual(['runs a command', 'thinks']);
    expect(p.items('Clients')).toEqual(['Claude Code: not found', 'Codex: signed in, test task passed']);
    expect(text(p.part('Clients'))).toContain('From the setup check, 2 h 0 min ago.');
    expect(p.items('Last runs')).toEqual(['T-0: delivered, 3 h 0 min ago', 'T-9: failed, 5 h 0 min ago']);
  });

  it('goes back with the button or Escape to the card it came from, and a new answer leaves the focus', () => {
    const p = page();
    p.give(answers());
    for (const back of [() => p.doc.getElementById('back')!.click(), () => p.win.dispatchEvent(new p.win.KeyboardEvent('keydown', { key: 'Escape' }))]) {
      p.card('mac-mini').click();
      back();
      expect((p.doc.activeElement as HTMLElement).dataset.machine).toBe('mac-mini');
    }
    p.give([table('machines', MACHINES, [BOX, [...MINI.slice(0, 4), '7.0 on 8 cores', '']])]);
    expect(p.doc.activeElement).toBe(p.card('mac-mini'));
    expect(p.shown()).toContain('7.0 on 8 cores');
  });

  it('acceptance 3: text from a machine that holds HTML is shown as text', () => {
    const tag = ['im', 'g'].join('');
    const markup = `<${tag} src=x><b>bold</b>`;
    const cells = (n: number) => Array.from({ length: n }, () => markup);
    const p = page();
    p.give([
      table('machines', MACHINES, [], { title: markup, error: markup, data: { kind: 'table', columns: MACHINES, rows: [['m', ...cells(5)]], note: markup } }),
      table('going-on', GOING, [[markup, 'm', ...cells(4)]]),
      table('details', DETAILS, [['m', ...cells(4)]]),
    ]);
    const clean = () => expect(p.doc.body.querySelector(`${tag}, b`)).toBeNull();
    expect(p.shown()).toContain(markup);
    clean();
    p.card('m').click();
    for (const title of ['Figures', 'Run now', 'Last steps', 'Clients', 'Last runs']) expect(text(p.part(title)), title).toContain(markup);
    expect(p.state()).toContain(markup);
    clean();
  });

  it('no answer yet, no machine, no panels and a failed panel each say what they are', () => {
    const p = page();
    expect(p.shown()).toBe('Waiting for the first answer …');
    p.give(null);
    expect(p.state()).toBe('The board has no answer now. This page asks again by itself.');
    p.give([table('machines', [], [], { data: null, ageSec: null, running: true })]);
    expect([p.shown(), p.state()]).toEqual(['Waiting for the first answer …', '']);
    p.give([table('machines', [], [], { data: null, ageSec: null, error: 'it did not answer' })]);
    expect([p.shown(), p.state()]).toEqual(['', 'machines could not be updated: it did not answer.']);
    p.give([table('machines', [], [], { data: { kind: 'list', items: ['No machine is added.'] } })]);
    expect(p.shown()).toBe('No machine is added.');
    p.give([]);
    expect(p.shown()).toContain('the plugin is off');
  });

  it('a machine that goes away while it is open is said, and old figures say how old they are', () => {
    const p = page();
    p.give(answers());
    p.card('mac-mini').click();
    p.give(null); // keeps what it has
    expect(text(p.part('Figures'))).toContain('1.2 on 8 cores');
    p.give([table('machines', MACHINES, [BOX], { ageSec: 600 })]);
    expect(p.shown()).toContain('mac-mini is not among your machines any more');
    expect(p.state()).toBe('machines: from 10 min ago.');
    p.doc.getElementById('back')!.click();
    expect(p.doc.activeElement).toBe(p.card('box'));
  });

  it('asks again 30 s after an answer, and after 3 s with none or while a panel is at work', async () => {
    stopClock();
    const p = page();
    /** It asks after ms, and not before. */
    const asksAfter = async (ms: number) => {
      const before = p.asked.length;
      await pass(ms - 1);
      expect(p.asked.length - before, `before ${ms}`).toBe(0);
      await pass(1);
      expect(p.asked.length - before, `at ${ms}`).toBe(1);
    };
    expect(p.asked).toHaveLength(1);
    await asksAfter(3000); // the board said nothing
    p.give(answers());
    await asksAfter(30_000);
    p.give([...answers().slice(0, 2), table('details', DETAILS, [], { running: true })]);
    await asksAfter(3000);
    p.give(null);
    await asksAfter(3000);
    expect(p.asked.every((m) => m.get === 'panels')).toBe(true);
  });

  it('asks nothing while it is hidden, and at once when it is shown again', async () => {
    stopClock();
    const p = page();
    p.give(answers());
    p.turn('hidden');
    await pass(60_000);
    expect(p.asked).toHaveLength(1);
    p.turn('shown');
    expect(p.asked).toHaveLength(2);
    p.give(answers());
    await pass(29_999); // the time from before it was shown is gone
    expect(p.asked).toHaveLength(2);
    await pass(1);
    expect(p.asked).toHaveLength(3);
  });

  it('a message that is not from the board is not looked at', () => {
    const p = page();
    p.message({ ravenseat: 1, get: 'panels', data: answers() }, null);
    p.message({ get: 'panels', data: answers() });
    expect(p.shown()).toBe('Waiting for the first answer …');
  });
});

// The states and the commands of this page are in teamPage.test.ts, on a stand-in page. Here is what only a real one can show.
describe('the page Team of the plugin team (TEAM-2)', () => {
  it('markup from a colleague is text, a new picture keeps the focus, and a command that cannot be copied is selected', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../../../plugin/docs/queue/hooks-examples/team/team.html'), 'utf8');
    const { window: win } = new JSDOM(html, { runScripts: 'dangerously', beforeParse: (x: any) => void Object.assign(x, { postMessage: () => {} }) }) as any;
    try {
      const doc = win.document as Document;
      const tag = ['im', 'g'].join('');
      const markup = `<${tag} src=x><b>bold</b>`;
      const give = (title: string) => {
        const rows = [['team', '', 'ola', 'joined: yes | rows: 5', markup, ''], ['waits t-aaaaaaaa', markup, markup, '', '', ''], ['person', '', 'ola', 'me: yes', '', ''], ['person', '', 'kari', '', '', ''], ['task t-aaaaaaaa', title, '', 'status: open', markup, `file: ${markup}`]];
        const data = [{ name: 'team', title: 'Team', data: { kind: 'table', columns: ['', '', '', '', '', ''], rows }, ageSec: 0, error: null, running: false }];
        win.dispatchEvent(new win.MessageEvent('message', { source: win, data: { ravenseat: 1, get: 'panels', id: null, data } }));
      };
      give(markup);
      expect(text(doc.getElementById('view'))).toContain(`${markup} waits for ${markup}.`);
      expect(text(doc.getElementById('state'))).toContain(markup);
      expect(doc.body.querySelector(`${tag}, b`)).toBeNull();
      const who = doc.getElementById('t-aaaaaaaa-who') as HTMLSelectElement;
      who.value = 'kari';
      who.dispatchEvent(new win.Event('change'));
      who.focus();
      give('Another title');
      expect(text(doc.getElementById('view'))).toContain('Another title');
      expect(doc.activeElement).not.toBe(who);
      expect(doc.activeElement).toBe(doc.getElementById('t-aaaaaaaa-who'));
      (doc.getElementById('t-aaaaaaaa-assign-copy') as HTMLElement).click(); // this page has no execCommand
      const field = doc.activeElement as HTMLInputElement;
      expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe('ravenseat team assign t-aaaaaaaa kari');
      expect(text(doc.getElementById('said'))).toContain('Not copied');
    } finally {
      win.close();
    }
  });
});

describe('the tab in the main menu', () => {
  it('is there by default and opens the page, which says these are not Claude Code plugins', async () => {
    expect(QC.FEATURES.plugins).toBe(true);
    await board();
    expect($('show-plugins').hidden).toBe(false);
    expect($('room-option').contains($('show-plugins'))).toBe(true);
    expect($('show-plugins').getAttribute('aria-selected')).toBe('true');
    expect($('room-queue').getAttribute('aria-selected')).toBe('false');
    expect(text(main().querySelector('h2'))).toBe('Ravenseat Plugins');
    expect(text(main())).toContain('not Claude Code plugins');
    expect(location.hash).toBe('#view=plugins');
  });

  it('features.plugins off hides it, a link to it stays on the queue, and an open page is left', async () => {
    features.plugins = false;
    await board({ hash: '#hooks', open: false });
    expect($('show-plugins').hidden).toBe(true);
    expect(main().className).not.toContain('plugins');
    expect(calls.some((c) => c.path === '/api/plugins')).toBe(false);

    features.plugins = true;
    await board();
    expect(main().className).toContain('plugins');
    features.plugins = false;
    await newState();
    expect(main().className).not.toContain('plugins');
  });

  it('the old #hooks link opens it', async () => {
    await board({ hash: '#hooks', open: false });
    expect(main().className).toContain('plugins');
    expect(text(main().querySelector('h2'))).toBe('Ravenseat Plugins');
    location.hash = '#view=flat';
    await vi.waitFor(() => expect(main().className).toContain('flat'));
    location.hash = '#hooks';
    await vi.waitFor(() => expect(main().className).toContain('plugins'));
  });

  it('Queue leaves it, and a new state does not take what is typed', async () => {
    await board();
    const field = $('plugin-link') as HTMLInputElement;
    field.value = 'https://github.com/exa';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    await newState();
    expect($('plugin-link')).toBe(field);
    expect(document.activeElement).toBe(field);
    $('room-queue').click();
    expect(main().className).toContain('flat');
  });
});

it('a list that comes back after the tab was left is not drawn over the queue, and an older one never over a newer', async () => {
  await board({ open: false });
  const real = (window as any).fetch;
  const waiting: (() => void)[] = [];
  (window as any).fetch = async (filePath: string, init?: object) => {
    const out = await real(filePath, init);
    if (filePath === '/api/plugins') await new Promise<void>((r) => waiting.push(r));
    return out;
  };
  $('show-plugins').click();
  await settle();
  $('room-queue').click();
  installed = [plugin({ title: 'The new title' })];
  waiting.shift()!();
  await settle();
  expect(main().className).toContain('flat');
  expect(main().querySelector('.plugins-view')).toBeNull();

  $('show-plugins').click();
  await settle();
  $('room-queue').click();
  installed = [plugin({ title: 'The newest title' })];
  $('show-plugins').click();
  await settle();
  waiting.pop()!();
  await settle();
  waiting.pop()!();
  await settle();
  expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('The newest title');
});

describe('add from link', () => {
  it('never sends the fetch before the dialog is answered yes, and not at all after Cancel or Escape', async () => {
    await board();
    await lookUp();
    expect(sent('look')).toHaveLength(1);
    expect(dialog().parentElement!.hidden).toBe(false);
    expect(sent('fetch')).toHaveLength(0);
    button('Cancel', dialog()).click();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(sent('fetch')).toHaveLength(0);

    await lookUp();
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(sent('fetch')).toHaveLength(0);
  });

  it('shows source, commit, event, environment name and the powers, all ticked but push-force, and sends the ticked ones', async () => {
    await board();
    await lookUp();
    const d = dialog();
    for (const part of [LINK, COMMIT, 'after a task is merged', 'PING_URL', 'small tasks']) expect(text(d).toLowerCase()).toContain(part.toLowerCase());
    const boxes = [...d.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([['approve', true], ['push-force', false]]);
    expect(boxes[1].closest('ul')).not.toBe(boxes[0].closest('ul'));
    button('Add and turn on', d).click();
    await settle();
    expect(sent('fetch').map((c) => c.body)).toEqual([{ do: 'fetch', source: LINK, commit: COMMIT, seen: 'fake-seen', on: true, may: ['approve'] }]);
    expect(($('plugin-link') as HTMLInputElement).value).toBe('');
  });

  it('shows what a type changes and what an agent file can do, and only then says with the yes that it did', async () => {
    await board();
    const brings = {
      types: [{ name: 'payments', base: 'D+', changes: ['builds with client codex (the code goes to OpenAI)'] }],
      reviewers: [{ name: 'sums', file: 'agents/sums.md', tools: 'Read, Bash', level: 'yellow', notes: ['yellow, line 4: unrestricted Bash'] }],
    };
    onPlugin = () => ({ body: look({ powers: [], brings }) });
    await lookUp();
    for (const part of ['payments', 'the code goes to OpenAI', 'agents/sums.md', 'tools: Read, Bash', 'line 4: unrestricted Bash', 'also approves these agent files']) expect(text(dialog())).toContain(part);
    button('Add and turn on', dialog()).click();
    await settle();
    expect(sent('fetch')[0].body).toMatchObject({ on: true, agents: true });
  });

  it('shows owner-answer unticked, with a line that says so', async () => {
    await board();
    onPlugin = () => ({ body: look({ powers: [{ power: 'owner-answer', why: null, what: 'takes messages as yours', known: true }, { power: 'approve', why: null, what: 'x', known: true }] }) });
    await lookUp();
    expect([...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((b) => [b.value, b.checked])).toEqual([['approve', true], ['owner-answer', false]]);
    expect(text(dialog())).toContain('owner-answer is not ticked');
  });

  it('gives push-force when the user ticks it in the same dialog', async () => {
    await board();
    await lookUp();
    dialog().querySelector<HTMLInputElement>('input[value="push-force"]')!.click();
    button('Add and turn on', dialog()).click();
    await settle();
    expect(sent('fetch')[0].body.may).toEqual(['approve', 'push-force']);
  });

  /** The value of a fact in the dialog, by its label. */
  const fact = (label: string) => text([...dialog().querySelectorAll('dt')].find((x) => text(x) === label)?.nextElementSibling);

  it('shows the real name, the author, the number of files, and marks an event this version does not send', async () => {
    onPlugin = () => ({ body: look({ author: 'Example Person', fileCount: 7, laterEvents: ['task.renamed'] }) });
    await board();
    await lookUp();
    expect(fact('Name')).toBe('ping');
    expect(fact('Author')).toBe('Example Person');
    expect(fact('Files')).toBe('7');
    expect(fact('When')).toBe('After a task is merged after.merge, task.renamed (needs a newer Ravenseat)');
  });

  it('says unknown when the server sends no number of files, and not named when there is no author', async () => {
    await board();
    await lookUp();
    expect(fact('Files')).toBe('unknown');
    expect(fact('Author')).toBe('not named');
  });

  it.each([
    ['Queue', () => $('room-queue').click()],
    // plans/plans.js is not on this page: this is what it does to the board (selectRoom), which stays under it.
    ['Plans', () => void document.body.classList.add('room-plans')],
  ])('a look-up that is done after the user went to %s opens no dialog there, and says so', async (_room, go) => {
    await board();
    holding = [];
    await lookUp();
    go();
    await settle();
    holding.shift()!();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(text($('message'))).toContain('Ping a room is ready to review');
    expect(sent('fetch')).toHaveLength(0);
    // The link is still there, so the way back is one press.
    holding = null;
    document.body.classList.remove('room-plans');
    $('show-plugins').click();
    await settle();
    expect(($('plugin-link') as HTMLInputElement).value).toBe(LINK);
  });

  it.each([
    ['the command palette', 'palette-background', () => (window as any).QueuePalette],
    ['the shortcut overview', 'keys-background', () => (window as any).QueueKeys],
  ])('a look-up that is done while %s is open opens no dialog over it, and says so', async (_what, id, overlay) => {
    await board();
    holding = [];
    await lookUp();
    overlay().open();
    expect($(id).hidden).toBe(false);
    holding.shift()!();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect($(id).hidden).toBe(false);
    expect(text($('message'))).toContain('Ping a room is ready to review');
    expect(sent('fetch')).toHaveLength(0);
    // Closed again, the same press opens the dialog.
    holding = null;
    overlay().close();
    await lookUp();
    expect(dialog().parentElement!.hidden).toBe(false);
  });

  it('a look-up that is done while another plugin dialog is open leaves that dialog, and says so', async () => {
    await board();
    holding = [];
    await lookUp();
    button('Remove', main()).click();
    await settle();
    holding.shift()!();
    holding = null;
    await settle();
    expect(text(dialog().querySelector('h2'))).toBe('Remove Ping a room?');
    expect(text($('message'))).toContain('Ping a room is ready to review');
    // The open dialog still gets its answer.
    button('Remove', dialog()).click();
    await settle();
    expect(sent('remove').map((c) => c.body)).toEqual([{ do: 'remove', name: 'ping' }]);
  });

  it.each(['guard-background', 'bulk-background', 'tl-drop-background'])('a look-up that is done while %s is open opens no dialog over it', async (id) => {
    await board();
    holding = [];
    await lookUp();
    $(id).hidden = false;
    holding.shift()!();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(text($('message'))).toContain('Ping a room is ready to review');
  });

  it('says that a plugin that watches gets whole time log rows, and says it of no other', async () => {
    const line = 'It gets whole rows of the time log';
    await board();
    await lookUp();
    expect(text(dialog())).not.toContain(line);
    button('Cancel', dialog()).click();
    await settle();
    // setting.changed and log.* have no words of their own on the page: any event that is not one of the seven points is watched.
    for (const event of ['gate.finished', '*', 'setting.changed', 'log.*']) {
      expect(PE.isWatch(event), event).toBe(true);
      onPlugin = () => ({ body: look({ events: ['after.merge', event] }) });
      await lookUp();
      expect(text(dialog()), event).toContain(line);
      button('Cancel', dialog()).click();
      await settle();
    }
  });

  it('a second press while something runs sends nothing more, and says what to wait for', async () => {
    await board();
    holding = [];
    await lookUp();
    button('Look up', main()).click();
    await settle();
    expect(sent('look')).toHaveLength(1);
    expect(text($('message'))).toContain('Wait for this to finish: Reading the description of the plugin');
  });

  it('an empty link sends nothing, and the field says what to do', async () => {
    await board();
    await lookUp('  ');
    expect(sent('look')).toHaveLength(0);
    expect(text($('plugin-link-error'))).toContain('Paste a link to a plugin on GitHub first');
    expect($('plugin-link').getAttribute('aria-invalid')).toBe('true');
  });

  it('a fetch that fails after the user left the tab says so where the user is', async () => {
    onPlugin = (b) => (b.do === 'fetch' ? { status: 409, body: { ok: false, message: 'GitHub did not answer.' } } : { body: look() });
    await board();
    await lookUp();
    holding = [];
    button('Add and turn on', dialog()).click();
    await settle();
    $('room-queue').click();
    holding.shift()!();
    await settle();
    expect(text($('message'))).toContain('GitHub did not answer.');
    expect($('message').getAttribute('role')).toBe('alert');
  });

  it('the keys of the board do nothing while the dialog is open, and Escape closes it', async () => {
    await board();
    await lookUp();
    const press = (key: string, more: object = {}) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
    expect(dialog().contains(document.activeElement)).toBe(true);
    press('/');
    press('g');
    press('q');
    press('?');
    press('k', { ctrlKey: true });
    await settle();
    expect(main().className).toContain('plugins');
    expect($('keys-background').hidden).toBe(true);
    expect($('palette-background').hidden).toBe(true);
    expect(dialog().parentElement!.hidden).toBe(false);
    press('Escape');
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    // The same keys work again.
    (document.activeElement as HTMLElement).blur();
    press('g');
    press('q');
    expect(main().className).toContain('flat');
  });

  it('Add only leaves it off with no powers; a plugin this version cannot turn on has only that button', async () => {
    onPlugin = (b) => (b.do === 'look' ? { body: look({ cannotTurnOn: 'it needs a newer Ravenseat' }) } : { body: { ok: true, name: 'ping' } });
    await board();
    await lookUp();
    expect(button('Add and turn on', dialog())).toBeUndefined();
    expect(text(dialog())).toContain('it needs a newer Ravenseat');
    button('Add only', dialog()).click();
    await settle();
    expect(sent('fetch')[0].body).toMatchObject({ on: false, may: [] });
  });

  it.each(['look', 'fetch'])('a failed %s shows the line of the server and keeps the link in the field', async (failing) => {
    const line = 'GitHub did not answer. Nothing was fetched.';
    onPlugin = (b) => (b.do === failing ? { status: 409, body: { ok: false, message: line } } : { body: look() });
    await board();
    await lookUp();
    if (failing === 'fetch') {
      button('Add and turn on', dialog()).click();
      await settle();
    }
    expect(text(main().querySelector('#plugin-link-error'))).toBe(line);
    expect(($('plugin-link') as HTMLInputElement).value).toBe(LINK);
  });
});

describe('installed plugins', () => {
  it('markup in the texts of a plugin is shown as text, in the list and in the dialog', async () => {
    const markup = (id: string) => ['<', `b id="${id}"`, '>', 'bold', '<', '/b', '>'].join('');
    const over = {
      title: markup('p1'), description: markup('p2'), notices: [markup('p3'), `Paused, gets no events: ${markup('p4')}`], paused: markup('p4'), last: { time: null, result: 'ok', exit: 0, note: markup('p5') },
      env: [{ name: 'PING_URL', required: true, help: markup('p6'), set: false }],
    };
    installed = [plugin(over)];
    onPlugin = () => ({ body: look({ ...over, powers: [{ power: 'approve', why: markup('p7'), what: 'x', known: true }] }) });
    await board();
    await lookUp();
    for (const n of [1, 2, 3, 4, 5, 6]) expect(main().textContent, `p${n}`).toContain(markup(`p${n}`));
    for (const n of [1, 2, 6, 7]) expect(dialog().textContent, `p${n}`).toContain(markup(`p${n}`));
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(document.getElementById(`p${n}`)).toBeNull();
  });

  it('says what is missing and how the last run went, and turns off with the switch', async () => {
    installed = [plugin({ env: [{ name: 'PING_URL', required: true, help: 'the room', set: false }], last: { time: '2026-12-20T09:00:00Z', result: 'crashed', exit: 1, note: null } })];
    await board();
    const row = main().querySelector('[data-plugin="ping"]')!;
    expect(text(row)).toContain('Missing: PING_URL (the room)');
    expect(text(row)).toContain('crashed (exit 1)');
    (row.querySelector('[role="switch"]') as HTMLElement).click();
    await settle();
    expect(sent('off')[0].body).toEqual({ do: 'off', name: 'ping' });
  });

  it('shows each power it has and takes one away', async () => {
    installed = [plugin({ may: ['approve', 'push'] })];
    await board();
    button('Take away approve from Ping a room').click();
    await settle();
    expect(calls.filter((c) => c.path === '/api/plugin-power').map((c) => c.body)).toEqual([{ name: 'ping', power: 'approve' }]);
  });

  it('a test says that it is a real run first, and runs only after the yes', async () => {
    onPlugin = (b) => ({ body: b.run ? { ok: true, ran: true, text: ['ping on after.merge: ok in 1 s'] } : { ok: true, ran: false, name: 'ping', event: 'after.merge', limitSec: 30, warning: ['This runs it for real'] } });
    await board();
    button('Test', main()).click();
    await settle();
    expect(text(dialog())).toContain('This runs it for real');
    expect(sent('test').filter((c) => c.body.run)).toHaveLength(0);
    button('Run it', dialog()).click();
    await settle();
    expect(sent('test').at(-1)!.body).toEqual({ do: 'test', name: 'ping', event: 'after.merge', run: true });
    expect(text(main())).toContain('ping on after.merge: ok in 1 s');
  });

  it('an update asks about new powers only, and names the version that was shown', async () => {
    onPlugin = (b) =>
      b.do === 'update-look'
        ? { body: { ok: true, name: 'ping', upToDate: false, version: '1.3.0', from: { version: '1.2.0', commit: COMMIT }, commit: 'b'.repeat(40), digest: 'fake-digest', mayBeFork: false, changes: [{ rel: 'ping.mjs', change: 'changed', diff: ['+ x'] }], given: ['approve'], fresh: [{ power: 'push', why: null, what: 'pushes', known: true }, { power: 'push-force', why: null, what: 'force pushes', known: true }], later: [], leftOut: [], edited: false, on: true } }
        : { body: { ok: true, name: 'ping' } };
    await board();
    button('Update', main()).click();
    await settle();
    expect(sent('update')).toHaveLength(0);
    expect([...dialog().querySelectorAll<HTMLInputElement>('input')].map((b) => [b.value, b.checked])).toEqual([['push', true], ['push-force', false]]);
    button('Update', dialog()).click();
    await settle();
    expect(sent('update')[0].body).toEqual({ do: 'update', name: 'ping', commit: 'b'.repeat(40), digest: 'fake-digest', may: ['push'], discardEdits: false });
  });

  it.each([
    ['a watched event it did not have', ['after.merge', 'gate.*'], ['tokens.used'], ['gate.*', 'tokens.used'], true],
    ['a plain event it did not have', ['after.merge', 'before.merge'], [], ['before.merge'], false],
    ['the same events', ['after.merge'], [], [], false],
  ])('an update that asks for %s says so before the yes', async (_what, events, laterEvents, shown, warned) => {
    onPlugin = () => ({ body: { ok: true, name: 'ping', upToDate: false, version: '1.3.0', from: { version: '1.2.0' }, commit: COMMIT, digest: 'fake-digest', changes: [], given: [], fresh: [], later: [], leftOut: [], edited: false, events, laterEvents } });
    await board();
    button('Update', main()).click();
    await settle();
    const fact = [...dialog().querySelectorAll('dt')].find((d) => text(d) === 'New: also runs when');
    expect([...(fact?.nextElementSibling?.querySelectorAll('code') ?? [])].map(text)).toEqual(shown);
    expect(text(dialog()).includes('whole rows of the time log')).toBe(warned);
  });

  it.each([[{ run: 'node issues.mjs', every: '3h' }, 'node issues.mjs by itself every 3h while it is on'], [null, undefined]])('an update that starts to fetch issues says so before the yes (%j)', async (issues, said) => {
    onPlugin = () => ({ body: { ok: true, name: 'ping', upToDate: false, version: '1.3.0', from: { version: '1.2.0' }, commit: COMMIT, digest: 'fake-digest', changes: [], given: [], fresh: [], later: [], leftOut: [], edited: false, events: [], laterEvents: [], issues } });
    await board();
    button('Update', main()).click();
    await settle();
    const fact = [...dialog().querySelectorAll('dt')].find((d) => text(d) === 'New: also fetches issues');
    expect(fact && text(fact.nextElementSibling)).toBe(said);
  });

  it('a power kept for a plugin that is off is shown as coming back, and can be taken away', async () => {
    installed = [plugin({ on: [], may: [], stored: ['approve'] })];
    await board();
    expect(text(main().querySelector('[data-plugin="ping"] .plugin-powers'))).toContain('Has the power approve again when you turn it on');
    button('Take away approve from Ping a room').click();
    await settle();
    expect(calls.filter((c) => c.path === '/api/plugin-power').map((c) => c.body)).toEqual([{ name: 'ping', power: 'approve' }]);
  });

  it('a power that could not be taken away: the row says why, and still shows the power', async () => {
    installed = [plugin({ may: ['approve'] })];
    onPower = () => ({ status: 409, body: { ok: false, message: 'queue.config.json could not be read. Nothing was changed.' } });
    await board();
    button('Take away approve from Ping a room').click();
    await settle();
    const row = main().querySelector('[data-plugin="ping"]')!;
    expect(text(row.querySelector('[role="alert"]'))).toContain('Nothing was changed.');
    expect(text(row.querySelector('.plugin-powers'))).toContain('Has the power approve');
  });

  it.each([
    ['Test', { ok: true, ran: false, name: 'ping', event: 'after.merge', limitSec: 30, warning: [] }],
    ['Update', { ok: true, name: 'ping', upToDate: false, version: '1.3.0', from: { version: '1.2.0' }, commit: COMMIT, digest: 'fake-digest', changes: [], given: [], fresh: [], later: [], leftOut: [], edited: false }],
  ])('%s opens no dialog when the user left the tab while it was getting ready', async (label, body) => {
    onPlugin = () => ({ body });
    await board();
    holding = [];
    button(label, main()).click();
    await settle();
    $('room-queue').click();
    holding.shift()!();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(text($('message'))).toContain(`press ${label} again`);
  });

  it('pressing the Plugins tab again reads the list again, and keeps what is typed', async () => {
    await board();
    const field = $('plugin-link') as HTMLInputElement;
    field.value = 'https://github.com/exa';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    installed = [plugin({ title: 'Changed in the terminal' })];
    $('show-plugins').click();
    await settle();
    expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('Changed in the terminal');
    expect(($('plugin-link') as HTMLInputElement).value).toBe('https://github.com/exa');
    expect(calls.filter((c) => c.path === '/api/plugins')).toHaveLength(2);
  });

  it('a new key in the banner reads the list and the panels again', async () => {
    await board();
    installed = [plugin({ title: 'Changed while the key was old' })];
    calls = [];
    ($('key-link') as HTMLInputElement).value = 'http://localhost:2077/#key=fake-new-key';
    $('key-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(calls.map((c) => c.path)).toContain('/api/plugins');
    expect(calls.map((c) => c.path)).toContain('/api/plugins?panels=1');
    expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('Changed while the key was old');
  });

  it('a ticked box keeps the focus through the redraw, and gives no error', async () => {
    installed = [plugin({ canBlock: true, blocking: false })];
    await board();
    const errors: unknown[] = [];
    const failed = (e: ErrorEvent) => errors.push(e.error ?? e.message);
    const rejected = (e: unknown) => errors.push(e);
    window.addEventListener('error', failed);
    process.on('uncaughtException', rejected);
    try {
      const tick = main().querySelector<HTMLInputElement>('[data-focus="block:ping"]')!;
      tick.focus();
      tick.click();
      await settle();
      await settle();
      expect((document.activeElement as HTMLElement).dataset.focus).toBe('block:ping');
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', failed);
      process.off('uncaughtException', rejected);
    }
  });

  it('a remove asks first, and asks about changed files before they are deleted', async () => {
    onPlugin = (b) => (b.discardEdits === undefined ? { status: 409, body: { ok: false, ask: 'discardEdits', message: 'The files of ping are not as they were added.' } } : { body: { ok: true, name: 'ping', kept: true, stuck: false } });
    await board();
    button('Remove', main()).click();
    await settle();
    expect(sent('remove')).toHaveLength(0);
    button('Remove', dialog()).click();
    await settle();
    button('Remove, keep the files', dialog()).click();
    await settle();
    expect(sent('remove').map((c) => c.body)).toEqual([{ do: 'remove', name: 'ping' }, { do: 'remove', name: 'ping', discardEdits: false }]);
  });

  it('the question about changed files does not open over the command palette; the refusal stands in the row', async () => {
    onPlugin = () => ({ status: 409, body: { ok: false, ask: 'discardEdits', message: 'The files of ping are not as they were added.' } });
    await board();
    button('Remove', main()).click();
    await settle();
    holding = [];
    button('Remove', dialog()).click();
    await settle();
    (window as any).QueuePalette.open();
    holding.shift()!();
    await settle();
    expect(dialog().parentElement!.hidden).toBe(true);
    expect(sent('remove')).toHaveLength(1);
    expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('The files of ping are not as they were added.');
  });

  describe('stop the step instead of only a note', () => {
    const NAME = 'commitlint';
    const row = () => main().querySelector(`[data-plugin="${NAME}"]`)!;
    const box = () => row().querySelector<HTMLInputElement>('.plugin-block input');
    const has = (on: string[], blocking = false, canBlock = true) => {
      installed = [plugin({ name: NAME, title: 'Commit message check', source: 'sample', canBlock, on, from: null, commit: null })];
      catalog = [sample({ name: NAME, title: 'Commit message check', category: 'checks', blockable: canBlock, copy: 'same', on: on.length > 0, blocking })];
    };

    it('while it is off a tick sends nothing, and turning it on sends the tick', async () => {
      has([]);
      await board();
      box()!.click();
      await settle();
      expect(calls.filter((c) => c.body?.do)).toEqual([]);
      row().querySelector<HTMLElement>('[role="switch"]')!.click();
      await settle();
      expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME, block: true }]);
    });

    it('turned on without the tick, it sends no block', async () => {
      has([]);
      await board();
      row().querySelector<HTMLElement>('[role="switch"]')!.click();
      await settle();
      expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME }]);
    });

    it('while it is on, a tick and an untick are sent at once', async () => {
      has(['before.merge']);
      await board();
      box()!.click();
      await settle();
      expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME, block: true }]);
      has(['before.merge'], true);
      await board();
      expect(box()!.checked).toBe(true);
      box()!.click();
      await settle();
      expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME }]);
    });

    it('is not offered for one that cannot block', async () => {
      has(['after.merge'], false, false);
      await board();
      expect(row()).not.toBeNull();
      expect(box()).toBeNull();
    });

    describe('a plugin of the user\'s own, a folder', () => {
      const own = (over: object = {}) => {
        installed = [plugin({ name: NAME, canBlock: true, on: ['before.merge'], blocking: false, ...over })];
        catalog = [];
      };
      const flip = async () => {
        row().querySelector<HTMLElement>('[role="switch"]')!.click();
        await settle();
      };

      it('has the same choice, and a tick is sent at once', async () => {
        own();
        await board();
        expect(box()!.checked).toBe(false);
        box()!.click();
        await settle();
        expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME, block: true }]);
      });

      it('has no checkbox when it cannot block', async () => {
        own({ canBlock: false });
        await board();
        expect(row()).not.toBeNull();
        expect(box()).toBeNull();
      });

      it.each([['its own', () => own({ blocking: true })], ['one that ships', () => has(['before.merge'], true)]])('turned off and on again it keeps the choice (%s)', async (_what, start) => {
        start();
        // The server as it is: turning a plugin off takes --block away with its entries.
        onPlugin = (b) => {
          const [on, blocking] = [b.do === 'on', b.do === 'on' && b.block === true];
          installed = [{ ...installed[0], on: on ? ['before.merge'] : [], ...('blocking' in installed[0] ? { blocking } : {}) }];
          catalog = catalog.map((s) => ({ ...s, on, blocking }));
          return { body: { ok: true } };
        };
        await board();
        expect(box()!.checked).toBe(true);
        await flip();
        expect(box()!.checked).toBe(true);
        await flip();
        expect(sent('on').map((c) => c.body)).toEqual([{ do: 'on', name: NAME, block: true }]);
        expect(box()!.checked).toBe(true);
        // Unticked while it is off: that is kept too.
        await flip();
        box()!.click();
        $('show-plugins').click();
        await settle();
        expect(box()!.checked).toBe(false);
        await flip();
        expect(sent('on').at(-1)!.body).toEqual({ do: 'on', name: NAME });
      });

      it('a server that does not say if it blocks: no checkbox that could show the wrong state', async () => {
        own({ blocking: undefined });
        await board();
        expect(box()).toBeNull();
      });
    });
  });

  it('own hooks from the config are listed, read only', async () => {
    await board();
    expect(text(main().querySelector('[data-own="mine.mjs"]'))).toContain('node mine.mjs');
    expect(main().querySelector('[data-own="mine.mjs"] button, [data-own="mine.mjs"] input')).toBeNull();
  });
});

describe('catalog, create and guide', () => {
  it('with nothing installed: a short start text and the catalog, by category, with a search', async () => {
    installed = [];
    await board();
    expect(text(main().querySelector('#plugins-installed'))).toContain('No plugins yet');
    const cat = () => main().querySelector('#plugins-catalog') as HTMLElement;
    expect(text(cat())).toContain('Issue trackers');
    expect(text(cat())).toContain('Jira issue per task');
    const search = $('plugins-search') as HTMLInputElement;
    search.value = 'commit';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(text(cat())).not.toContain('Jira issue per task');
    expect(text(cat())).toContain('Commit message check');
    expect($('plugins-search')).toBe(search);
    button('Turn on Commit message check').click();
    await settle();
    expect(sent('on')[0].body).toEqual({ do: 'on', name: 'commitlint' });
  });

  it('a sample that is there says if it is on, and only one that is not has a Turn on button', async () => {
    installed = [];
    catalog = [sample({ on: true, copy: 'same' }), sample({ name: 'commitlint', title: 'Commit message check', copy: 'same' }), sample({ name: 'slack', title: 'Slack note' })];
    await board();
    const shown = ['jira-sync', 'commitlint', 'slack'].map((name) => {
      const row = main().querySelector(`[data-sample="${name}"]`)!;
      return [text(row.querySelector('.badge')), [...row.querySelectorAll('button')].filter((b) => text(b) === 'Turn on').length];
    });
    expect(shown).toEqual([['On', 0], ['Installed, off', 0], ['', 1]]);
  });

  it('create gives the folder and the text for Claude; every event offered is one the server takes', async () => {
    onPlugin = () => ({ body: { ok: true, name: 'my-ping', event: 'after.merge', folder: 'C:/p/.ravenseat/hooks/my-ping', files: ['ravenseat-plugin.json'], claude: 'Write the plugin my-ping' } });
    await board();
    const events = [...($('plugin-new-event') as HTMLSelectElement).options].map((o) => o.value);
    expect(events.filter((e) => !PE.isWatch(e))).toEqual([...UH.EVENTS].sort((a, b) => events.indexOf(a) - events.indexOf(b)));
    expect(events.filter((e) => !UH.EVENTS.includes(e) && !PE.isWatch(e))).toEqual([]);
    const name = $('plugin-new-name') as HTMLInputElement;
    name.value = 'my-ping';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    button('Make the folder', main()).click();
    await settle();
    expect(sent('create')[0].body).toMatchObject({ name: 'my-ping' });
    expect(text(main())).toContain('C:/p/.ravenseat/hooks/my-ping');
    expect(button('Copy the text for Claude', main())).toBeDefined();
  });

  it('a create that is refused says why, and keeps what is typed', async () => {
    onPlugin = () => ({ status: 409, body: { ok: false, message: 'There is a plugin with that name already.' } });
    await board();
    const name = $('plugin-new-name') as HTMLInputElement;
    name.value = 'ping';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    button('Make the folder', main()).click();
    await settle();
    expect(text(main().querySelector('#plugins-create [role="alert"]'))).toBe('There is a plugin with that name already.');
    expect(($('plugin-new-name') as HTMLInputElement).value).toBe('ping');
    expect(button('Copy the path', main())).toBeUndefined();
  });

  it('the guide names the seven points in plain words and links to the docs', async () => {
    await board();
    const guide = main().querySelector('#plugins-guide')!;
    expect(guide.querySelectorAll('li')).toHaveLength(7);
    expect(guide.querySelector('a')!.getAttribute('href')).toMatch(/docs\/queue\/plugins\.md$/);
  });
});

it('demo mode: the page says why it is off, and asks the server for nothing', async () => {
  demo = true;
  await board();
  expect(text(main())).toMatch(/Not in demo mode: plugins are part of your project/);
  expect($('plugin-link')).toBeNull();
  expect(calls.filter((c) => /plugin|hooks/.test(c.path))).toEqual([]);
});

describe('POST /api/plugin-power', () => {
  const temps: string[] = [];
  afterAll(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const entry = (may: string[], script = '.ravenseat/hooks/ping/ping.mjs') => ({ cmd: ['node', script], required: false, may });
  /** config: the file's text, instead of the one with the plugin ping. */
  async function take(body: unknown, { demoOn = false, config = '' } = {}) {
    // Loaded here, so a missing file fails these tests only.
    const { powerRoutes } = (await import('../../../../plugin/scripts/orchestrator/queue-board/api/pluginPowers.mjs')) as any;
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pluginpower-')));
    temps.push(root);
    const configFile = path.join(root, 'queue.config.json');
    const before = {
      hooks: { 'after.merge': [entry(['approve', 'push']), entry(['approve'], 'mine.mjs')], 'before.merge': [entry(['approve'])] },
      plugins: { ping: { on: true, may: ['approve', 'push'], asked: ['approve', 'push'], source: LINK, commit: COMMIT, digest: 'fake' } },
    };
    fs.writeFileSync(configFile, config || JSON.stringify(before, null, 2));
    const r = powerRoutes({ demoOn, MAIN_TREE: root }, { configFile: () => configFile }).pluginPower(body);
    const file = fs.readFileSync(configFile, 'utf8');
    return { r, before, file, now: config ? null : JSON.parse(file) };
  }

  it('takes the power from a sample, whose script is a file and not a folder', async () => {
    const mine = entry(['approve'], '.ravenseat/hooks/jira-sync/mine.mjs');
    const config = JSON.stringify({ hooks: { 'task.added': [entry(['approve', 'push'], '.ravenseat/hooks/jira-sync.mjs'), mine] } });
    const { r, file } = await take({ name: 'jira-sync', power: 'approve' }, { config });
    expect(r.status).toBe(200);
    expect(JSON.parse(file).hooks['task.added']).toEqual([entry(['push'], '.ravenseat/hooks/jira-sync.mjs'), mine]);
  });

  it('refuses when queue.config.json cannot be read, and leaves the file as it is', async () => {
    const config = '{ "hooks": ';
    const { r, file } = await take({ name: 'ping', power: 'approve' }, { config });
    expect(r.status).toBe(409);
    expect(r.answer.message).toMatch(/could not be read .*Nothing was changed/);
    expect(file).toBe(config);
  });

  it('takes the power from every entry of the plugin and from its record, and from nothing else', async () => {
    const { r, now, before } = await take({ name: 'ping', power: 'approve' });
    expect(r.status).toBe(200);
    expect(now.hooks['after.merge']).toEqual([entry(['push']), before.hooks['after.merge'][1]]);
    expect(now.hooks['before.merge']).toEqual([{ cmd: ['node', '.ravenseat/hooks/ping/ping.mjs'], required: false }]);
    expect(now.plugins.ping).toEqual({ ...before.plugins.ping, may: ['push'] });
  });

  it('a plugin that is off has the power in its record only, and it goes from there', async () => {
    const record = { on: false, may: ['approve', 'push'], asked: ['approve', 'push'] };
    const { r, file } = await take({ name: 'ping', power: 'approve' }, { config: JSON.stringify({ plugins: { ping: record } }) });
    expect(r).toEqual({ status: 200, answer: { ok: true, message: 'ping no longer has approve' } });
    expect(JSON.parse(file)).toEqual({ plugins: { ping: { ...record, may: ['push'] } } });
  });

  it.each([
    ['queue', 'approve', ['approve', 'queue']],
    ['all', 'push', ['push', 'all']],
  ])('a power that %s still gives is not said to be gone', async (by, power, may) => {
    const { r, file } = await take({ name: 'ping', power }, { config: JSON.stringify({ hooks: { 'after.merge': [entry(may)] } }) });
    expect(r.status).toBe(200);
    expect(r.answer.message).toBe(`${power} is taken away from ping, but ${by} still gives it. Take away ${by} too to stop it.`);
    expect(JSON.parse(file).hooks['after.merge']).toEqual([entry([by])]);
  });

  it('all does not give push-force, so that one is gone', async () => {
    const { r } = await take({ name: 'ping', power: 'push-force' }, { config: JSON.stringify({ hooks: { 'after.merge': [entry(['push-force', 'all'])] } }) });
    expect(r.answer.message).toBe('ping no longer has push-force');
  });

  it.each([
    ['a power it does not have', { name: 'ping', power: 'answer' }, 409, false],
    ['a name that leads out of the folder', { name: '../ping', power: 'approve' }, 400, false],
    ['no power', { name: 'ping' }, 400, false],
    ['demo mode', { name: 'ping', power: 'approve' }, 409, true],
  ])('refuses %s and writes nothing', async (_what, body, status, demoOn) => {
    const { r, now, before } = await take(body, { demoOn });
    expect(r.status).toBe(status);
    expect(r.answer.ok).toBe(false);
    expect(now).toEqual(before);
  });
});

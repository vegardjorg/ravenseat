// @vitest-environment jsdom
/* e2e-ok: mounts the whole board page in jsdom to prove what the owner sees and what a plugin's page gets; no process is started */
// =============================================================
// pluginPages.test.ts (PLUGIN-PAGES-1): a plugin's own page on the board: the manifest (lib/pluginManifest.js), the server
// (queue-board/api/pluginPages.mjs) and the page (queue-board/board/pluginPages.js) in the real board, with a stand-in for fetch.
//
// Locks: the frame has allow-scripts and nothing more, and the answer says so too; the channel answers three questions with
// copies and nothing else; a page shows only when its plugin is on and may; a page that is gone goes back to the queue.
// jsdom does not enforce a sandbox: what a hostile page can reach is tried in a real browser in __tests__/pluginRoutes.test.ts.
// =============================================================
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PAGE_CSP, pageAnswer, pageRows } from '../../../../plugin/scripts/orchestrator/queue-board/api/pluginPages.mjs';
import { pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';
import { mountBoard, resetBoardWindow } from './boardClient';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const B = require(`${LIB}/queueBoard.js`) as { board: (queue: unknown) => any };
const PM = require(`${LIB}/pluginManifest.js`) as { checkManifest: (m: unknown) => any };
const QC = require(`${LIB}/queueConfig.js`) as { FEATURES: Record<string, boolean> };

const WEEK = { name: 'week', title: 'My week', file: 'week.html' };
const manifest = (over: object = {}) => ({ format: 1, name: 'ping', version: '1.0.0', title: 'Ping a room', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['pages'], board: { pages: [WEEK] }, ...over });

const temps: string[] = [];
afterAll(() => {
  resetBoardWindow();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
/** A project with the plugin ping. html: what is in week.html, or null for no such file. */
function project({ on = true, plugin = manifest(), html = '<h1>Week</h1>' as string | null } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pages-')));
  temps.push(root);
  const dir = path.join(root, '.ravenseat', 'hooks', 'ping');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(plugin));
  fs.writeFileSync(path.join(dir, 'index.mjs'), '');
  if (html !== null) fs.writeFileSync(path.join(dir, 'week.html'), html);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify(on ? { hooks: { 'after.merge': [{ plugin: 'ping', cmd: ['node', '.ravenseat/hooks/ping/index.mjs'], required: false }] } } : {}));
  return { root, configFile, dir };
}

describe("the pages in a plugin's file", () => {
  const check = (over: object) => PM.checkManifest(manifest(over));
  const error = (...pages: object[]) => check({ board: { pages } }).error;

  it('are read with their name, title and file', () => {
    expect(check({}).error).toBeNull();
    expect(check({}).plugin).toMatchObject({ boardParts: false, unknownNeeds: [], pages: [WEEK], panels: [] });
    expect(check({ board: undefined }).plugin.pages).toEqual([]);
    expect(check({ board: { pages: [{ title: 'No name' }] } }).plugin).toMatchObject({ boardParts: true, pages: [] });
  });

  it('a file outside the folder or of another kind, a name used twice, no title and too many pages are refused', () => {
    for (const file of ['../week.html', '/week.html', 'C:/week.html', 'a\\week.html', './week.html', 'week.js', '', undefined]) expect(error({ ...WEEK, file }), String(file)).toMatch(/page week: file must be an \.html file/);
    expect(error(WEEK, WEEK)).toMatch(/names week twice/);
    expect(error({ ...WEEK, title: ' ' })).toMatch(/page week: it needs a title/);
    expect(error({ ...WEEK, name: '../x' })).toMatch(/name of a page/);
    expect(error(...Array.from({ length: 11 }, (_, i) => ({ ...WEEK, name: `p${i}` })))).toMatch(/at most 10 pages/);
  });
});

describe('the server', () => {
  const URL_ = '/plugin-page/ping/week';

  it('gives the page with a sandbox of its own and no way out', () => {
    const p = project();
    expect(pageRows(p)).toEqual([{ id: 'ping/week', plugin: 'ping', pluginTitle: 'Ping a room', title: 'My week', error: null }]);
    const r = pageAnswer(URL_, p);
    expect([r.status, r.type, String(r.body)]).toEqual([200, 'text/html; charset=utf-8', '<h1>Week</h1>']);
    expect(r.headers).toMatchObject({ 'Content-Security-Policy': PAGE_CSP, 'Cache-Control': 'no-store' });
    const csp = PAGE_CSP.split('; ');
    expect(csp).toEqual(expect.arrayContaining(['sandbox allow-scripts', "default-src 'none'", "form-action 'none'", "frame-ancestors 'self'"]));
    expect(PAGE_CSP).not.toMatch(/allow-same-origin|connect-src|'self' |https?:/);
  });

  it('a page shows only when the plugin is on, has pages in needs and no word this version does not know; its row says why', () => {
    const why = (p: ReturnType<typeof project>) => (pluginsList({ ...p, folder: p.root, env: {} }) as any).installed[0].pagesProblem;
    expect(why(project())).toBeNull();
    const cases: [ReturnType<typeof project>, RegExp | null][] = [
      [project({ on: false }), null],
      [project({ plugin: manifest({ needs: [] }) }), /"needs": \["pages"\]/],
      [project({ plugin: manifest({ needs: ['pages', 'from-a-later-version'] }) }), /needs a newer Ravenseat \(from-a-later-version\)/],
    ];
    for (const [p, reason] of cases) {
      expect(pageRows(p)).toEqual([]);
      expect(pageAnswer(URL_, p).status).toBe(404);
      if (reason) expect(why(p)).toMatch(reason);
    }
    expect(pageAnswer(URL_, null).status).toBe(404); // demo mode
  });

  it('only a page in the list is served, never a path in the address', () => {
    const p = project();
    for (const a of ['/plugin-page/ping/index.mjs', '/plugin-page/ping/week.html', '/plugin-page/ping/../ping/week', '/plugin-page/ping/ravenseat-plugin.json', '/plugin-page/', '/plugin-page/ping/week/']) expect(pageAnswer(a, p).status, a).toBe(404);
  });

  it('a file that is missing, too large, private or a link out of the project gives its reason and no content', () => {
    const outside = project();
    const linked = project({ html: null, plugin: manifest({ board: { pages: [{ ...WEEK, file: 'site/week.html' }] } }) });
    fs.symlinkSync(outside.dir, path.join(linked.dir, 'site'), 'junction');
    const cases: [ReturnType<typeof project>, RegExp][] = [
      [project({ html: null }), /week\.html is missing/],
      [project({ html: 'x'.repeat(1024 * 1024 + 1) }), /is over 1024 KB/],
      [project({ plugin: manifest({ board: { pages: [{ ...WEEK, file: '.env/week.html' }] } }) }), /secrets|missing/],
      [linked, /missing|not inside/],
    ];
    for (const [p, reason] of cases) {
      expect(pageRows(p)[0].error).toMatch(reason);
      const r = pageAnswer(URL_, p);
      expect(r.status).toBe(404);
      expect(String(r.body)).toMatch(reason);
      expect(r.headers['Content-Security-Policy']).toBe(PAGE_CSP);
    }
  });
});

// ---- The board ----

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const main = () => $('board');
const text = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const plugin = (over: object = {}) => ({
  name: 'ping', version: '1.0.0', title: 'Ping a room', description: '', author: null, homepage: null, category: 'notify', events: ['after.merge'], laterEvents: [], canBlock: false, wants: [],
  timeoutSec: 30, run: 'node index.mjs', commands: [], env: [], source: 'folder', on: ['after.merge'], may: [], stored: [], paused: null, from: null, commit: null, notices: [], last: null,
  pages: [{ name: 'week', title: 'My week' }, { name: 'team', title: 'The team' }], pagesProblem: null, ...over,
});
const row = (over: object = {}) => ({ id: 'ping/week', plugin: 'ping', pluginTitle: 'Ping a room', title: 'My week', error: null, ...over });
const TEAM = row({ id: 'ping/team', title: 'The team' });
const STORE = 'queue-board-plugin-pages';

let calls: string[] = [];
let version = 0;
let demo = false;
let features: Record<string, boolean>;
let installed: any[];
/** The rows of GET /api/plugins?pages=1, or the words of a failed answer. */
let rows: any[] | string;
const task = { id: 'EX-1', title: 'A task', project: 'ex', class: 'K', status: 'waiting', priority: 100, deps: [], owned_files: ['src/hidden.ts'], notes: 'only for the board', created_at: '2026-12-20T08:00:00Z' };
const state = () => ({
  version: `v${version}`,
  data: { ...B.board({ settings: { projects: [{ id: 'ex', name: 'Example' }] }, tasks: [task] }), gitError: null, logo: false, features, checksPanel: false, ...(demo ? { demo: { on: true } } : {}) },
});
function answer(filePath: string): { status?: number; body: any } {
  if (filePath.startsWith('/api/state')) return { body: state() };
  if (filePath === '/api/plugins?pages=1') return typeof rows === 'string' ? { status: 500, body: { ok: false, message: rows } } : { body: { ok: true, pages: rows } };
  if (filePath === '/api/plugins') return { body: { ok: true, installed, problems: [], catalog: [], configError: null } };
  return { body: { ok: true, samples: [], own: [], panels: [] } };
}
/** Mounts the board with the pages the browser has kept in its menu. */
async function board({ kept = [] as unknown, hash = '' } = {}) {
  resetBoardWindow();
  calls = [];
  version += 1;
  history.replaceState(null, '', `/${hash}`);
  mountBoard({
    before: () => {
      localStorage.setItem(STORE, typeof kept === 'string' ? kept : JSON.stringify(kept));
      (window as any).fetch = async (filePath: string) => {
        calls.push(filePath);
        const { status = 200, body } = answer(filePath);
        return { ok: status < 400, status, json: async () => body };
      };
    },
  });
  await settle();
}
const newState = async () => {
  version += 1;
  window.dispatchEvent(new Event('focus'));
  await settle();
};
const click = async (e: Element | null | undefined) => {
  (e as HTMLElement).click();
  await settle();
};
const tabs = () => [...$('room-option').querySelectorAll<HTMLElement>('.plugin-page-tab')];
const menu = () => tabs().map((x) => text(x.querySelector('.tab-label')));
const frame = () => main().querySelector('iframe');
const picked = (focus: string) => main().querySelector(`[data-focus="${focus}"]`);
const asks = () => calls.filter((c) => c.includes('pages='));

describe('the board', () => {
  beforeEach(() => {
    demo = false;
    features = { ...QC.FEATURES };
    installed = [plugin()];
    rows = [row(), TEAM];
  });

  it('a page can be placed, moved and hidden in the menu', async () => {
    await board();
    expect(menu()).toEqual([]); // off until the user turns it on
    expect(asks()).toEqual([]);

    await click($('show-plugins'));
    await click(picked('page-on:ping/week'));
    await click(picked('page-on:ping/team'));
    expect(menu()).toEqual(['My week', 'The team']);
    expect(tabs()[0].previousElementSibling!.id).toBe('show-plugins'); // after the built-in tabs
    expect(text(main())).toContain('1 of 2');

    await click(picked('page-left:ping/team'));
    expect(menu()).toEqual(['The team', 'My week']);
    await click(picked('page-left:ping/team')); // already first
    expect(menu()).toEqual(['The team', 'My week']);

    await board({ kept: localStorage.getItem(STORE) }); // the same after a reload
    expect(menu()).toEqual(['The team', 'My week']);
    await click($('show-plugins'));
    await click(picked('page-on:ping/team'));
    expect(menu()).toEqual(['My week']);
    expect(JSON.parse(localStorage.getItem(STORE)!)).toEqual(['ping/week']);
  });

  it('opens in a frame with allow-scripts and nothing more, and a new state does not draw it again', async () => {
    await board({ kept: ['ping/week', 'ping/team'] });
    await click(tabs()[0]);
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('src')).toBe('/plugin-page/ping/week');
    expect(f.getAttribute('src')).not.toContain('key');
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
    await board({ kept: ['ping/week'], hash: '#view=page&page=ping/week' });
    expect(frame()!.getAttribute('src')).toBe('/plugin-page/ping/week');
    expect(location.hash).toBe('#view=page&page=ping/week');
    for (const hash of ['#view=page&page=ping/team', '#view=page', '#view=page&page=../x']) {
      await board({ kept: ['ping/week'], hash });
      expect(frame(), hash).toBeNull();
      expect($('room-queue').getAttribute('aria-selected'), hash).toBe('true');
    }
  });

  it('the message channel gives read-only data', async () => {
    await board({ kept: ['ping/week'] });
    await click(tabs()[0]);
    const own = frame()!.contentWindow as any;
    const got: any[] = [];
    own.postMessage = (data: unknown) => got.push(structuredClone(data));
    const say = (data: unknown, source = own) => window.dispatchEvent(new MessageEvent('message', { data, source }));
    const before = calls.length;

    say({ get: 'tasks', id: 1 });
    say({ get: 'focus', id: 'b' });
    say({ get: 'figures', id: { not: 'an id' } });
    expect(got.map((x) => [x.ravenseat, x.get, x.id])).toEqual([[1, 'tasks', 1], [1, 'focus', 'b'], [1, 'figures', null]]);
    expect(got[0].data).toEqual([{ id: 'EX-1', title: 'A task', status: 'waiting', column: 'queue', project: 'ex', feature: null, class: 'K', ready: true }]);
    expect(JSON.stringify(got[0])).not.toMatch(/hidden\.ts|only for the board/);
    expect(got[1].data).toEqual([]);
    expect(got[2].data).toMatchObject({ queue: 1, waitingOnYou: 0 });

    say({ get: 'tasks', id: 2 }, window); // not from the frame
    expect(got).toHaveLength(3);
    expect(calls).toHaveLength(before); // nothing a page says reaches the server
  });

  it('a message the channel does not know is ignored and logged once', async () => {
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      await board({ kept: ['ping/week'] });
      await click(tabs()[0]);
      const own = frame()!.contentWindow as any;
      const got: unknown[] = [];
      own.postMessage = (x: unknown) => got.push(x);
      const before = calls.length;
      for (const data of [{ get: 'key' }, { get: 'constructor' }, { get: '__proto__' }, { set: 'limit', value: 9 }, 'tasks', null, undefined, 7, ['tasks'], { get: ['tasks'] }]) window.dispatchEvent(new MessageEvent('message', { data, source: own }));
      expect(got).toEqual([]);
      expect(calls).toHaveLength(before);
      expect(lines.filter((l) => l.includes('plugin page'))).toEqual(['The plugin page ping/week sent a message the board does not know. It can ask for: tasks, focus, figures.']);
    } finally {
      console.warn = warn;
    }
  });

  it('a page that does not load gives one plain line and a link to the Plugins tab', async () => {
    for (const bad of [[row({ error: 'the file week.html is missing, or is not a plain file' })], 'The plugins could not be read.']) {
      rows = [row()];
      await board({ kept: ['ping/week'] });
      rows = bad;
      await click(tabs()[0]);
      expect(frame()).toBeNull();
      const lines = main().querySelectorAll('p');
      expect(lines).toHaveLength(1);
      expect(text(lines[0])).toMatch(/^This page did not load: .*(missing|could not be read).* Open Plugins$/);
      await click(lines[0].querySelector('a'));
      expect($('show-plugins').getAttribute('aria-selected')).toBe('true');
    }
    rows = [row({ error: 'the file week.html is missing' })];
    await click($('show-plugins'));
    expect(text(main().querySelector('[data-page-line="ping/week"]'))).toBe('My week does not load: the file week.html is missing.');
  });

  it('a plugin that is removed while its page is open leads back to the queue', async () => {
    await board({ kept: ['ping/week'] });
    await click(tabs()[0]);
    expect(frame()).not.toBeNull();
    rows = [];
    await newState();
    expect(frame()).toBeNull();
    expect(menu()).toEqual([]);
    expect($('show-flat').getAttribute('aria-selected')).toBe('true');
    expect(text($('message'))).toBe('My week is not on the board any more: its plugin is removed or off.');
  });

  it('demo mode and a Plugins tab that is off show no page, also an open one', async () => {
    for (const off of [() => (demo = true), () => (features = { ...features, plugins: false })]) {
      demo = false;
      features = { ...QC.FEATURES };
      await board({ kept: ['ping/week'] });
      await click(tabs()[0]);
      expect(frame()).not.toBeNull();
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
    installed = [plugin({ pagesProblem: 'the plugin\'s file must have "needs": ["pages"]' }), plugin({ name: 'pong', title: 'Pong', on: [], pages: [{ name: 'x', title: markup }] })];
    await board();
    await click($('show-plugins'));
    expect(text(main().querySelector('[data-plugin="ping"]'))).toContain('Pages that are not shown: My week, The team. Why: the plugin\'s file must have "needs": ["pages"].');
    expect(text(main().querySelector('[data-plugin="pong"]'))).toContain(`Pages for the board: ${markup}. Turn the plugin on to show them.`);
    expect(main().querySelector('[data-focus^="page-on:"]')).toBeNull();
    rows = [row({ title: markup, pluginTitle: markup })];
    installed = [plugin()];
    await board({ kept: ['ping/week'] });
    expect(menu()).toEqual([markup]);
    await click(tabs()[0]);
    expect(text(main())).toContain(`From the plugin ${markup}`);
    expect(document.querySelector('[src="x"]')).toBeNull();
  });

  it('broken storage gives an empty menu', async () => {
    for (const kept of ['{', '{"a":1}', '["../x", 5, null]']) {
      await board({ kept });
      expect(menu(), kept).toEqual([]);
      expect(asks(), kept).toEqual([]);
    }
  });
});

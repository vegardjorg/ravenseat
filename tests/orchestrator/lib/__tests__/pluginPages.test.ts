// =============================================================
// pluginPages.test.ts (PLUGIN-PAGES-1): a plugin's own page on the server: the manifest (lib/pluginManifest.js), and the page
// and the list (queue-board/api/pluginPages.mjs).
//
// Locks: the answer carries a sandbox of its own and no way out; a page is given only when its plugin is on and may show
// pages; the address is never a path; a file that cannot be read gives its reason and no content. The menu, the frame and the
// message channel are in boardPlugins.test.ts, and what a hostile page can reach is tried in a real browser in
// __tests__/pluginRoutes.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PAGE_CSP, pageAnswer, pageRows } from '../../../../plugin/scripts/orchestrator/queue-board/api/pluginPages.mjs';
import { pluginAction, pluginLog, pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

const lib = (file: string) => createRequire(import.meta.url)(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', file));
const PM = lib('pluginManifest.js');
const PUMP = lib('pluginPump.js');

const WEEK = { name: 'week', title: 'My week', file: 'week.html' };
const manifest = (over: object = {}) => ({ format: 1, name: 'ping', version: '1.0.0', title: 'Ping a room', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['pages'], board: { pages: [WEEK] }, ...over });

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
type Project = { root: string; configFile: string; dir: string };
/** A project with the plugin ping. html: what is in the page's file, or null for no such file. */
function project({ on = true, plugin = manifest(), html = '<h1>Week</h1>' as string | null, file = 'week.html' } = {}): Project {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-pages-')));
  temps.push(root);
  const dir = path.join(root, '.ravenseat', 'hooks', 'ping');
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(plugin));
  fs.writeFileSync(path.join(dir, 'index.mjs'), '');
  if (html !== null) fs.writeFileSync(path.join(dir, file), html);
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

describe('the log of an updated plugin (queue-board/api/hooks.mjs logMask)', () => {
  it('a row from before its manifest was last written hides every env value, a later one only those it names', () => {
    const p = project();
    const written = fs.statSync(path.join(p.dir, 'ravenseat-plugin.json')).mtimeMs;
    const value = 'fake-place-of-the-old-version';
    // The manifest names no OLD_PLACE any more.
    const row = (time: string | undefined) => JSON.stringify({ time, event: 'after.merge', hook: 'ping', result: 'ok', exit: 0, note: `to ${value}` });
    const at = (ms: number) => new Date(written + ms).toISOString();
    fs.writeFileSync(path.join(p.root, 'hooks.log'), `${[row(at(-60_000)), row(undefined), row(at(60_000))].join('\n')}\n`);
    const { rows } = pluginLog({ root: p.root, configFile: p.configFile, folder: p.root, env: { OLD_PLACE: value } });
    expect(rows.map((r: { note: string }) => r.note)).toEqual([`to ${value}`, 'to [the value of OLD_PLACE]', 'to [the value of OLD_PLACE]']);
  });
});

describe('why a plugin is paused, after an update of it (pluginsList)', () => {
  it('a reason from before its manifest was last written hides every env value, a later one only those it names', () => {
    const p = project();
    const written = fs.statSync(path.join(p.dir, 'ravenseat-plugin.json')).mtimeMs;
    const value = 'fake-place-of-the-old-version';
    const was = process.env.QUEUE_FOLDER;
    process.env.QUEUE_FOLDER = p.root;
    try {
      const file = path.join(p.root, PUMP.STATE_DIR, 'ping.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const row = (at: unknown) => {
        fs.writeFileSync(file, JSON.stringify({ from: 0, pos: { head: null, offset: 0, len: 0, at: 0 }, fails: 3, skipped: 0, paused: { at, reason: `exit 1, to ${value}` } }));
        return (pluginsList({ ...p, folder: p.root, env: { OLD_PLACE: value } }) as { installed: { paused: string; notices: string[] }[] }).installed[0];
      };
      const hidden = 'exit 1, to [the value of OLD_PLACE]';
      for (const at of [new Date(written - 60_000).toISOString(), 'x', undefined]) {
        expect(row(at).paused, String(at)).toBe(hidden);
        expect(JSON.stringify(row(at)), String(at)).not.toContain(value);
      }
      expect(row(new Date(written + 60_000).toISOString()).paused).toBe(`exit 1, to ${value}`);
    } finally {
      if (was === undefined) delete process.env.QUEUE_FOLDER;
      else process.env.QUEUE_FOLDER = was;
    }
  });
});

describe("the Plugins tab's blocking choice on the server (pluginAction, pluginsList)", () => {
  it('on with block turns it on with --block and the list says so; on without it, or off, takes it away', async () => {
    const p = project({ on: false, plugin: manifest({ events: ['before.merge'], canBlock: true }) });
    const o = { ...p, folder: p.root, env: {} };
    const press = async (b: object) => {
      const r = (await pluginAction({ name: 'ping', ...b }, o as never)) as { status: number };
      const [x] = (pluginsList(o) as { installed: { on: string[]; blocking: boolean }[] }).installed;
      return [r.status, x.on, x.blocking];
    };
    expect(await press({ do: 'on', block: true })).toEqual([200, ['before.merge'], true]);
    expect(await press({ do: 'on', block: false })).toEqual([200, ['before.merge'], false]);
    expect(await press({ do: 'on', block: 'yes' })).toEqual([400, ['before.merge'], false]);
    expect(await press({ do: 'on', block: true })).toEqual([200, ['before.merge'], true]);
    expect(await press({ do: 'off' })).toEqual([200, [], false]);
  });
});

describe('the page and the list', () => {
  const ADDRESS = '/plugin-page/ping/week';

  it('a page is given with a sandbox of its own and no way out', () => {
    const p = project();
    expect(pageRows(p)).toEqual([{ id: 'ping/week', plugin: 'ping', pluginTitle: 'Ping a room', title: 'My week', error: null }]);
    const r = pageAnswer(ADDRESS, p);
    expect([r.status, r.type, String(r.body)]).toEqual([200, 'text/html; charset=utf-8', '<h1>Week</h1>']);
    expect(r.headers).toMatchObject({ 'Content-Security-Policy': PAGE_CSP, 'X-DNS-Prefetch-Control': 'off', 'Cache-Control': 'no-store' });
    expect(PAGE_CSP.split('; ')).toEqual(expect.arrayContaining(['sandbox allow-scripts', "default-src 'none'", "form-action 'none'", "frame-ancestors 'self'", "webrtc 'block'"]));
    expect(PAGE_CSP).not.toMatch(/allow-same-origin|connect-src|'self' |https?:/);
  });

  it('a page shows only when the plugin is on, has pages in needs and no word this version does not know; its row says why', () => {
    const why = (p: Project) => (pluginsList({ ...p, folder: p.root, env: {} }) as { installed: { pagesProblem: string | null }[] }).installed[0].pagesProblem;
    expect(why(project())).toBeNull();
    const cases: [Project, RegExp | null][] = [
      [project({ on: false }), null],
      [project({ plugin: manifest({ needs: [] }) }), /"needs": \["pages"\]/],
      [project({ plugin: manifest({ needs: ['pages', 'from-a-later-version'] }) }), /needs a newer Ravenseat \(from-a-later-version\)/],
    ];
    for (const [p, reason] of cases) {
      expect(pageRows(p)).toEqual([]);
      expect(pageAnswer(ADDRESS, p).status).toBe(404);
      if (reason) expect(why(p)).toMatch(reason);
      else expect(why(p)).toBeNull();
    }
    expect(pageAnswer(ADDRESS, null).status).toBe(404); // demo mode
  });

  it('only a page in the list is given, never a path in the address', () => {
    const p = project();
    for (const a of ['/plugin-page/ping/index.mjs', '/plugin-page/ping/week.html', '/plugin-page/ping/../ping/week', '/plugin-page/ping/ravenseat-plugin.json', '/plugin-page/', '/plugin-page/ping/week/']) expect(pageAnswer(a, p).status, a).toBe(404);
  });

  it('a file that is missing, too large, private or behind a link gives its reason and no content', () => {
    const at = (file: string) => manifest({ board: { pages: [{ ...WEEK, file }] } });
    const outside = project();
    const linked = project({ html: null, plugin: at('site/week.html') });
    fs.symlinkSync(outside.dir, path.join(linked.dir, 'site'), 'junction');
    const cases: [string, Project, RegExp][] = [
      ['missing', project({ html: null }), /week\.html is missing/],
      ['large', project({ html: 'x'.repeat(1024 * 1024 + 1) }), /is over 1024 KB/],
      ['private', project({ file: '.env/week.html', plugin: at('.env/week.html') }), /often holds secrets/],
      ['link', linked, /is missing, or is not a plain file/],
    ];
    for (const [what, p, reason] of cases) {
      expect(pageRows(p)[0].error, what).toMatch(reason);
      const r = pageAnswer(ADDRESS, p);
      expect(r.status, what).toBe(404);
      expect(String(r.body), what).toMatch(reason);
      expect(r.headers['Content-Security-Policy']).toBe(PAGE_CSP);
    }
  });

  it('a config that cannot be read gives no page, and the reason only behind the key', () => {
    const p = project();
    fs.writeFileSync(p.configFile, '{ broken');
    const r = pageAnswer(ADDRESS, p);
    expect([r.status, String(r.body)]).toEqual([404, 'The plugins could not be read.']);
    expect(() => pageRows(p)).toThrow();
  });
});

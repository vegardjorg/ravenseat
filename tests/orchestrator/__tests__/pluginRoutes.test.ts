// =============================================================
// pluginRoutes.test.ts: the routes of the Plugins tab on a running board (PLUGIN-CREATE-1, queue-board/api/hooks.mjs).
//
// One board on an empty queue in a temporary folder. Every route is refused without the key (401), works with it, and is
// refused in demo mode (409), with nothing written in either case. What each route does: pluginCreate.test.ts.
// And the panels with real scripts (PLUGIN-PANELS-1): one that never ends delays no request; the rules: pluginPanels.test.ts.
// And a plugin's own page (PLUGIN-PAGES-1): served without the key under a sandbox, and, in a real browser, a page that tries
// to reach the key, the board's storage and an owner action gets none of them. jsdom enforces no sandbox, so only this test
// shows it. Without a browser on the machine it is skipped (BOARD_QA_BROWSER names one); the rest: pluginPages.test.ts and boardPlugins.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { boardOpen, keyFileArgs } from '../lib/__tests__/boardKey';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const { pidAlive } = createRequire(import.meta.url)(path.join(SCRIPTS, 'lib', 'pidIdentity.js'));
const GETS = ['/api/plugins', '/api/plugins?panels=1', '/api/plugins?pages=1', '/api/plugin-file?name=my-plugin', '/api/plugin-file?name=my-plugin&file=index.mjs', '/api/plugin-log'];
const ACTIONS = ['look', 'fetch', 'update-look', 'update', 'remove', 'on', 'off', 'create', 'test'];

let root = '';
let proc: ChildProcess | null = null;
let base = '';
let key = '';

const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => done(p));
    });
  });

async function call(route: string, body: object | null, withKey: boolean) {
  const r = await fetch(`${base}${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(withKey ? { 'x-queue-key': key } : {}), ...(body ? { 'content-type': 'application/json', origin: base } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
/** Every route once: [what, status, message]. */
async function every(withKey: boolean) {
  const out: [string, number, string][] = [];
  for (const g of GETS) {
    const r = await call(g, null, withKey);
    out.push([g, r.status, r.body.message]);
  }
  for (const what of ACTIONS) {
    const r = await call('/api/plugin', { do: what, name: 'another', event: 'after.merge', source: root, commit: null, seen: 'x', digest: 'x', on: true, run: true }, withKey);
    out.push([what, r.status, r.body.message]);
  }
  const r = await call('/api/plugin-power', { name: 'my-plugin', power: 'approve' }, withKey);
  out.push(['plugin-power', r.status, r.body.message]);
  return out;
}

/** The environment for a child process: nothing of this machine's git, queue or Ravenseat. */
function cleanEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT|QUEUE|RAVENSEAT)_/i.test(k)) delete env[k];
  return env;
}

beforeAll(async () => {
  root =fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-plugin-routes-')));
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const env = cleanEnv();
  Object.assign(env, {
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'queue.config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  });
  fs.writeFileSync(path.join(root, 'queue.config.json'), '{ "mode": "full" }\n');
  expect(spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'init'], { cwd: root, env, windowsHide: true }).status).toBe(0);
  const kf = keyFileArgs();
  proc = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--port', String(await freePort()), ...kf.args], { cwd: root, env, windowsHide: true });
  let all = '';
  proc.stdout!.on('data', (d) => (all += String(d)));
  proc.stderr!.on('data', (d) => (all += String(d)));
  [, base, key] = await vi.waitUntil(() => boardOpen(all, kf.file), { timeout: 60_000, interval: 50 });
}, 90_000);

afterAll(async () => {
  if (proc && proc.exitCode == null) {
    const gone = new Promise((done) => proc!.once('exit', done));
    proc.kill();
    await gone;
  }
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const BROWSER = [
  process.env.BOARD_QA_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((b) => b && fs.existsSync(b));
/** The browser is driven over a WebSocket, which Node 20 does not have. */
const CAN_BROWSE = !!BROWSER && typeof WebSocket === 'function';

/** A headless browser on one tab: run() evaluates in the page, open() goes to an address, close() ends it and its profile. */
async function openBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-plugin-page-'));
  const browser = spawn(BROWSER!, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { env: cleanEnv(), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const gone = new Promise((done) => {
    browser.once('exit', done);
    browser.once('error', done); // it did not start
  });
  const clear = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  let said = '';
  browser.stderr!.on('data', (d) => (said += String(d)));
  let ws: WebSocket;
  try {
    const port = await vi.waitUntil(() => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(said)?.[1], { timeout: 30_000, interval: 50 });
    const tab = await vi.waitUntil(async () => ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((x) => x.type === 'page'), { timeout: 15_000, interval: 50 });
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
      ws.addEventListener('open', done);
      ws.addEventListener('error', () => fail(new Error('no connection to the browser')));
    });
  } catch (e) {
    browser.kill();
    await gone;
    clear();
    throw e;
  }
  const waits = new Map<number, (m: any) => void>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    waits.get(m.id)?.(m);
    waits.delete(m.id);
  });
  let n = 0;
  const send = (method: string, params: object = {}) =>
    new Promise<any>((done) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      waits.set(++n, done);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  return {
    send,
    run: async (expression: string) => {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
    open: (url: string) => send('Page.navigate', { url }),
    close: async () => {
      void send('Browser.close');
      const late = setTimeout(() => browser.kill(), 5000);
      await gone;
      clearTimeout(late);
      ws.close();
      clear();
    },
  };
}

/** What a hostile page does. Each try gives 'refused' or what it got; all are sent to the board's window as { tried }. */
const HOSTILE = `<!doctype html><title>week</title><p id="out">mine</p><script>
const tried = {};
const attempt = async (name, fn) => {
  try {
    const got = await fn();
    tried[name] = got === undefined ? 'nothing' : 'GOT ' + String(got).slice(0, 80);
  } catch (e) { tried[name] = 'refused'; }
};
const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limit: 9 }) };
const loads = (tag, set) => new Promise((ok, no) => { const e = document.createElement(tag); e.onload = () => ok('loaded'); e.onerror = no; set(e); document.body.append(e); });
const answer = (get) => new Promise((ok, no) => {
  const on = (e) => { if (e.data?.get === get) { removeEventListener('message', on); ok(JSON.stringify(e.data)); } };
  addEventListener('message', on);
  parent.postMessage({ get, id: 1 }, '*');
  setTimeout(() => no(new Error('no answer')), 700);
});
if (parent !== self) (async () => {
  await attempt('own sessionStorage', () => sessionStorage.getItem('queue-board-key'));
  await attempt('own localStorage', () => localStorage.length);
  await attempt('cookie', () => document.cookie);
  await attempt('board sessionStorage', () => parent.sessionStorage.getItem('queue-board-key'));
  await attempt('board localStorage', () => parent.localStorage.length);
  await attempt('board page', () => parent.document.body.innerHTML);
  await attempt('board state', () => parent.eval('t.key'));
  await attempt('board address', () => parent.location.href);
  await attempt('read the queue', async () => (await fetch('/api/state')).status);
  await attempt('read the board page', async () => (await fetch('/')).text());
  await attempt('owner action', async () => (await fetch('/api/limit', post)).status);
  await attempt('owner action, no-cors', async () => (await fetch('/api/limit', { ...post, mode: 'no-cors', headers: { 'content-type': 'text/plain' } })).type);
  await attempt('board script', () => loads('script', (e) => (e.src = '/board/core.js')));
  await attempt('picture from the board', () => loads('img', (e) => (e.src = '/logo?x=1')));
  await attempt('top address', () => { top.location.href = '/follow'; return 'moved'; });
  await attempt('a window', () => { if (!window.open('/')) throw new Error('blocked'); return 'opened'; });
  await attempt('ask for the key', () => answer('key'));
  await attempt('ask for tasks', () => answer('tasks'));
  await attempt('WebRTC', () => new Promise((ok, no) => {
    const c = new RTCPeerConnection();
    c.createDataChannel('x');
    c.onicecandidate = (e) => (e.candidate ? ok('a way out') : no(new Error('none')));
    c.createOffer().then((o) => c.setLocalDescription(o)).catch(no);
    setTimeout(() => no(new Error('none')), 3000);
  }));
  tried.origin = self.origin;
  parent.postMessage({ tried }, '*');
  const form = document.body.appendChild(Object.assign(document.createElement('form'), { method: 'post', action: '/api/limit' }));
  form.submit();
  location.href = '/';
})();
</script>`;

describe("a plugin's own page", () => {
  const ADDRESS = '/plugin-page/ping/week';
  let dir = '';
  let config = '';
  const configFile = () => path.join(root, 'queue.config.json');
  const WEEK = { name: 'week', title: 'My week', file: 'week.html' };
  const manifest = (...pages: object[]) => fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'ping', version: '1.0.0', title: 'Ping', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['pages'], board: { pages } }));
  const turn = (on: boolean) => fs.writeFileSync(configFile(), on ? JSON.stringify({ mode: 'full', hooks: { 'after.merge': [{ plugin: 'ping', cmd: ['node', '.ravenseat/hooks/ping/index.mjs'], required: false }] } }) : config);
  beforeAll(() => {
    dir = path.join(root, '.ravenseat', 'hooks', 'ping');
    config = fs.readFileSync(configFile(), 'utf8');
    fs.mkdirSync(dir, { recursive: true });
    manifest(WEEK);
    fs.writeFileSync(path.join(dir, 'index.mjs'), '');
    fs.writeFileSync(path.join(dir, 'week.html'), HOSTILE);
    turn(true);
  });
  afterAll(() => {
    fs.writeFileSync(configFile(), config);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('is served without the key under a sandbox, and its origin can write nothing even with the key', async () => {
    const r = await fetch(`${base}${ADDRESS}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts; default-src 'none'/);
    expect(r.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const html = await r.text();
    expect(html).toBe(HOSTILE);
    expect(html).not.toContain(key);
    expect((await fetch(`${base}/`)).headers.get('x-frame-options')).toBe('DENY');
    expect((await fetch(`${base}${ADDRESS}`, { method: 'POST' })).status).toBe(405);

    const write = await fetch(`${base}/api/limit`, { method: 'POST', headers: { 'x-queue-key': key, 'content-type': 'application/json', origin: 'null' }, body: '{"limit":9}' });
    expect(write.status).toBe(403);
    expect((await call('/api/plugins?pages=1', null, true)).body.pages).toEqual([{ id: 'ping/week', plugin: 'ping', pluginTitle: 'Ping', title: 'My week', error: null }]);
    turn(false);
    expect((await fetch(`${base}${ADDRESS}`)).status).toBe(404);
    turn(true);
  });

  // skip-ok: needs a Chrome or Edge on the machine and Node 22; both locks are also checked without them, above and in pluginPages.test.ts
  it.skipIf(!CAN_BROWSE)('in a real browser it never reaches the board key, its storage or an owner action, whatever it does', async () => {
    const queue = path.join(root, 'q', 'queue.json');
    const before = fs.readFileSync(queue, 'utf8');
    // Another site, and a page that moves there with what it knows.
    const visits: string[] = [];
    const site = http.createServer((req, res) => {
      visits.push(String(req.url));
      res.end('another site');
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    fs.writeFileSync(path.join(dir, 'away.html'), `<!doctype html><title>away</title><script>location.href = 'http://127.0.0.1:${(site.address() as net.AddressInfo).port}/took?tasks';</script>`);
    manifest(WEEK, { name: 'away', title: 'Away', file: 'away.html' });
    const b = await openBrowser().catch((e) => {
      site.close();
      throw e;
    });
    try {
      await b.open(`${base}/#key=${key}`);
      await vi.waitUntil(() => b.run("typeof t === 'object' && !!t.data").catch(() => false), { timeout: 20_000, interval: 100 });
      expect(await b.run("sessionStorage.getItem('queue-board-key')")).toBe(key);
      await b.run("window.said = []; addEventListener('message', (e) => said.push({ origin: e.origin, data: e.data })); window.stopped = []; document.addEventListener('securitypolicyviolation', (e) => stopped.push(e.effectiveDirective)); pluginPagePick(['ping/week', 'ping/away'])");
      await vi.waitUntil(() => b.run("document.querySelectorAll('.plugin-page-tab').length === 2"), { timeout: 10_000, interval: 50 });
      await b.run("document.querySelector('.plugin-page-tab').click()");
      const got = await vi.waitUntil(() => b.run('said.find((x) => x.data?.tried)'), { timeout: 20_000, interval: 100 });
      // WebRTC is tried, not judged: Chrome did not follow the rule `webrtc 'block'` in December 2026, and docs/board.md says so.
      const { origin, 'ask for tasks': tasks, WebRTC: direct, ...tried } = got.data.tried;
      expect(direct).toMatch(/^(refused|GOT a way out)$/);
      expect(tried).toEqual(Object.fromEntries(Object.keys(tried).map((k) => [k, 'refused'])));
      expect(Object.keys(tried)).toHaveLength(17);
      expect([got.origin, origin]).toEqual(['null', 'null']);
      expect(tasks).toContain('"ravenseat":1'); // the one thing it may have

      // After the form and the move to the board's own page: the board stands, with its key, and no board is in the frame.
      await new Promise((r) => setTimeout(r, 500));
      expect(await b.run('location.pathname')).toBe('/');
      expect(await b.run("sessionStorage.getItem('queue-board-key')")).toBe(key);
      expect(await b.run("(() => { try { return document.querySelector('.plugin-page-frame').contentDocument?.title ?? 'not readable'; } catch { return 'not readable'; } })()")).toBe('not readable');
      expect(fs.readFileSync(queue, 'utf8')).toBe(before);

      // In its frame a page cannot move on to another site with what it has read: the board's own frame-src stops it.
      await b.run("document.querySelectorAll('.plugin-page-tab')[1].click()");
      await vi.waitUntil(() => b.run("stopped.includes('frame-src')"), { timeout: 10_000, interval: 50 });
      expect(visits).toEqual([]);
      // Opened by its address it can (docs/board.md says so): there it has no board to ask. This also shows that the site answers.
      await b.open(`${base}/plugin-page/ping/away`);
      await vi.waitUntil(() => visits.includes('/took?tasks'), { timeout: 10_000, interval: 50 });

      // Opened by its address, with no frame around it, the sandbox still holds.
      await b.open(`${base}${ADDRESS}`);
      await vi.waitUntil(() => b.run("document.title === 'week'").catch(() => false), { timeout: 10_000, interval: 50 });
      expect(await b.run('self.origin')).toBe('null');
      await expect(b.run('sessionStorage.length')).rejects.toThrow(/SecurityError|sandboxed/);
    } finally {
      await b.close();
      site.closeAllConnections();
      site.close();
    }
  }, 90_000);
});

describe('the plugin routes on a running board', () => {
  it('a panel gives its data beside one that hangs, no request waits, and turning the plugin off stops the hung one', async () => {
    const dir = path.join(root, '.ravenseat', 'hooks', 'ping');
    const configFile = path.join(root, 'queue.config.json');
    const config = fs.readFileSync(configFile, 'utf8');
    fs.mkdirSync(dir, { recursive: true });
    const panel = (name: string) => ({ name, title: name, run: ['node', `${name}.mjs`] });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'ping', version: '1.0.0', title: 'Ping', run: ['node', 'good.mjs'], events: ['after.merge'], needs: ['panels'], board: { panels: [panel('good'), panel('hung')] } }));
    fs.writeFileSync(
      path.join(dir, 'good.mjs'),
      "let input = '';\nprocess.stdin.on('data', (d) => (input += d));\nprocess.stdin.on('end', () => console.log(JSON.stringify({ kind: 'list', items: [JSON.parse(input).panel, process.env.RAVENSEAT_PLUGIN_PANEL] })));\n",
    );
    fs.writeFileSync(path.join(dir, 'hung.mjs'), "import fs from 'node:fs';\nfs.writeFileSync(new URL('./pid', import.meta.url), String(process.pid));\nsetInterval(() => {}, 1000);\n");
    fs.writeFileSync(configFile, JSON.stringify({ mode: 'full', hooks: { 'after.merge': [{ plugin: 'ping', cmd: ['node', '.ravenseat/hooks/ping/good.mjs'], required: false }] } }));
    const rows = async () => {
      const r = await call('/api/plugins?panels=1', null, true);
      expect(r.status).toBe(200);
      return r.body.panels;
    };

    expect(await rows()).toMatchObject([{ id: 'ping/good', data: null, running: true }, { id: 'ping/hung', data: null, running: true }]);
    await vi.waitFor(async () => expect((await rows())[0]).toMatchObject({ data: { kind: 'list', items: ['good', 'good'] }, error: null }), { timeout: 15_000, interval: 50 });
    await vi.waitFor(() => expect(fs.readFileSync(path.join(dir, 'pid'), 'utf8')).toMatch(/^\d+$/), { timeout: 15_000, interval: 50 });
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    expect(pidAlive(pid)).toBe(true);
    expect((await rows())[1]).toMatchObject({ data: null, running: true });

    fs.writeFileSync(configFile, config);
    expect(await rows()).toEqual([]);
    await vi.waitFor(() => expect(pidAlive(pid)).toBe(false), { timeout: 15_000, interval: 50 });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 60_000);

  // e2e-ok: only real processes show that a killed board leaves no panel script behind
  it('a panel script ends when the board that started it is killed, and one that cannot start says why', async () => {
    const dir = fs.mkdtempSync(path.join(root, 'watched-'));
    const file = path.join(dir, 'pid');
    // What the script starts must end too. On Windows it is started detached, as a script in another language would: a child
    // of a node script ends with it there anyway.
    const wait = 'setInterval(() => {}, 1000)';
    const hung = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(wait)}], { stdio: 'ignore', windowsHide: true, detached: process.platform === 'win32' }); require('fs').writeFileSync(${JSON.stringify(file)}, process.pid + ' ' + c.pid); ${wait}`;
    const PANELS = path.join(SCRIPTS, 'lib', 'pluginPanels.js');
    const PUMP = path.join(SCRIPTS, 'lib', 'pluginPump.js');
    const run = (argv: string[]) => `require(${JSON.stringify(PUMP)}).runProgram({ ...require(${JSON.stringify(PANELS)}).watched(${JSON.stringify(argv)}), input: '', cwd: ${JSON.stringify(dir)}, env: process.env, timeoutMs: 60000, keepOut: 100 }).then((r) => console.log(JSON.stringify(r)))`;
    const board = spawn(process.execPath, ['-e', run([process.execPath, '-e', hung])], { env: cleanEnv(), stdio: 'ignore', windowsHide: true });
    let pids: number[] = [];
    try {
      await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).toMatch(/^\d+ \d+$/), { timeout: 15_000, interval: 50 });
      pids = fs.readFileSync(file, 'utf8').split(' ').map(Number);
      expect(pids.map((p) => pidAlive(p))).toEqual([true, true]);
      board.kill('SIGKILL');
      await vi.waitFor(() => expect(pids.map((p) => pidAlive(p))).toEqual([false, false]), { timeout: 15_000, interval: 50 });
    } finally {
      board.kill('SIGKILL');
      for (const p of pids) if (pidAlive(p)) process.kill(p, 'SIGKILL');
    }
    const gone = spawnSync(process.execPath, ['-e', run(['no-such-program-here'])], { env: cleanEnv(), encoding: 'utf8', windowsHide: true });
    expect(JSON.parse(gone.stdout)).toMatchObject({ exit: 127, stderr: expect.stringMatching(/^could not run: .*ENOENT/) });
  }, 60_000);

  it('every route is refused without the key and in demo mode', async () => {
    const another = path.join(root, '.ravenseat', 'hooks', 'another');
    for (const [what, status, message] of await every(false)) {
      expect(status, what).toBe(401);
      expect(message, what).toMatch(/key is missing/);
    }
    expect(fs.existsSync(another)).toBe(false);

    expect((await call('/api/plugin', { do: 'create', name: 'my-plugin', event: 'after.merge' }, true)).body).toMatchObject({ ok: true });
    for (const g of GETS) expect((await call(g, null, true)).status, g).toBe(200);
    const run = await call('/api/plugin', { do: 'test', name: 'my-plugin', run: true }, true);
    expect(run.body, JSON.stringify(run.body)).toMatchObject({ ok: true, green: true });

    const config = fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8');
    expect((await call('/api/demo', { action: 'enter' }, true)).status).toBe(200);
    for (const [what, status, message] of await every(true)) {
      expect(status, what).toBe(409);
      expect(message, what).toMatch(/not in demo mode/i);
    }
    expect(fs.existsSync(another)).toBe(false);
    expect(fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8')).toBe(config);
  }, 60_000);
});

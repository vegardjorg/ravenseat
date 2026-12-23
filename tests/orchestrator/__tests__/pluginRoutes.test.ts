// =============================================================
// pluginRoutes.test.ts: the routes of the Plugins tab on a running board (PLUGIN-CREATE-1, queue-board/api/hooks.mjs).
//
// One board on an empty queue in a temporary folder. Every route is refused without the key (401), works with it, and is
// refused in demo mode (409), with nothing written in either case. What each route does: pluginCreate.test.ts.
// And the panels with real scripts (PLUGIN-PANELS-1): one that never ends delays no request; the rules: pluginPanels.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { boardOpen, keyFileArgs } from '../lib/__tests__/boardKey';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const { pidAlive } = createRequire(import.meta.url)(path.join(SCRIPTS, 'lib', 'pidIdentity.js'));
const GETS = ['/api/plugins', '/api/plugins?panels=1','/api/plugin-file?name=my-plugin', '/api/plugin-file?name=my-plugin&file=index.mjs', '/api/plugin-log'];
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

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-plugin-routes-')));
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT|QUEUE|RAVENSEAT)_/i.test(k)) delete env[k];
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

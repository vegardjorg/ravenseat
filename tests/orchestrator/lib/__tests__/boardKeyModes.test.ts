// =============================================================
// boardKeyModes.test.ts: board.key through the real board process (BOARD-KEY-1). The unit side is queueBoardKey.test.ts.
// persistent: the key survives a restart. off: the page and the API work without a key, and the Host and Origin checks
// still refuse. The key is never put into an assertion message.
// =============================================================
/* e2e-ok: the restart and the Host and Origin checks only exist in the real board process; the unit side is queueBoardKey.test.ts */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { boardOpen, keyFileArgs } from './boardKey';

const BOARD = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board.mjs');

let root = '';
let env: NodeJS.ProcessEnv = {};
const roots: string[] = [];
const running: ChildProcess[] = [];

const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => done(p));
    });
  });

/** Starts the board and waits until read(output) gives a value. */
async function start<T>(args: string[], read: (out: string) => T | null): Promise<T> {
  const p = spawn(process.execPath, [BOARD, '--port', String(await freePort()), ...args], { cwd: os.tmpdir(), env });
  running.push(p);
  let out = '';
  p.stdout.on('data', (d) => (out += String(d)));
  p.stderr.on('data', (d) => (out += String(d)));
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    const r = read(out);
    if (r) return r;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the board printed no start line');
}

async function stopAll() {
  for (const p of running.splice(0)) {
    if (p.exitCode != null) continue;
    const gone = new Promise((done) => p.once('exit', done));
    p.kill();
    await gone;
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-key-modes-'));
  roots.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ version: 1, tasks: [] }));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'queue.config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
});
afterEach(stopAll);
// Last, with retries: on Windows a folder stays locked for a moment after the board that had it as cwd is gone.
afterAll(() => {
  for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

it('persistent (default): a restarted board takes the key an open tab already has', async () => {
  fs.writeFileSync(env.QUEUE_CONFIG!, '{}\n');
  const first = keyFileArgs();
  const key = (await start(first.args, (out) => boardOpen(out, first.file)))[2];
  await stopAll();
  const second = keyFileArgs();
  const base = (await start(second.args, (out) => boardOpen(out, second.file)))[1];
  const state = await fetch(`${base}/api/state`, { headers: { 'x-queue-key': key } });
  expect(state.status).toBe(200);
  expect((await fetch(`${base}/api/state`)).status).toBe(401);
  expect(await (await fetch(`${base}/`)).text()).not.toContain('data-board-key');
}, 120_000);

it('off: the page and the API need no key, and a wrong Host or Origin is still refused', async () => {
  fs.writeFileSync(env.QUEUE_CONFIG!, JSON.stringify({ board: { key: 'off' } }));
  const base = await start([], (out) => /Open: (http:\/\/[^/\s]+)\//.exec(out)?.[1] ?? null);
  const page = await (await fetch(`${base}/`)).text();
  expect(page.includes('<html data-board-key="off" '), 'the page is marked').toBe(true);
  expect((await fetch(`${base}/api/state`)).status).toBe(200);
  const write = (origin?: string) =>
    fetch(`${base}/api/guidance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify({ mode: 'quiet' }),
    });
  expect((await write('http://evil.example')).status).toBe(403);
  expect((await write()).status).toBe(403);
  const wrongHost = await new Promise<number | undefined>((done, fail) => {
    http
      .get(`${base}/api/state`, { headers: { host: 'evil.example' } }, (r) => {
        r.resume();
        done(r.statusCode);
      })
      .on('error', fail);
  });
  expect(wrongHost).toBe(421);
}, 120_000);

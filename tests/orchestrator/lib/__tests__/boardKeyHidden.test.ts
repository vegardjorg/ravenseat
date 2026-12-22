// =============================================================
// boardKeyHidden.test.ts: the board key never reaches the output Claude reads (0l bolk 5, board.hideKey).
//
// The key gives every owner action on the board. Claude starts the board in the background and reads its stdout and
// stderr, so neither may carry it: the board opens the browser itself (never under a test runner) and prints the link
// without the key. `board open` asks the running board to open it again, without a key. A write without the board's
// Origin is refused. The key file (--key-file) is how a test knows the key; with board.hideKey false the start line
// carries the key again, which also proves this test would see a key that is printed.
// The key is never put into an assertion message or a log line here: a failing check says only that it was found.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { boardOpen, keyFileArgs } from './boardKey';

const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
/** The board's gap between two opens here (QUEUE_BOARD_OPEN_GAP_MS; 2000 by default). */
const OPEN_GAP_MS = 200;

const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => done(p));
    });
  });

/** Runs a script to its end; resolves with the exit code and everything it wrote. */
const run = (env: NodeJS.ProcessEnv, cwd: string, script: string, ...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, env });
    let out = '';
    p.stdout.on('data', (d) => (out += String(d)));
    p.stderr.on('data', (d) => (out += String(d)));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out }));
  });

type Board = { proc: ChildProcess; port: number; base: string; key: string | null; output: () => string; keyFile: string | null };

/** Starts the board and waits for the start line; with a key file also for the key. */
async function startBoard(env: NodeJS.ProcessEnv, cwd: string, { keyFile = true } = {}): Promise<Board> {
  const port = await freePort();
  const kf = keyFile ? keyFileArgs() : null;
  const proc = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--port', String(port), ...(kf?.args ?? [])], { cwd, env });
  let all = '';
  proc.stdout!.on('data', (d) => (all += String(d)));
  proc.stderr!.on('data', (d) => (all += String(d)));
  const found = await new Promise<{ base: string; key: string | null }>((done, fail) => {
    const t = setTimeout(() => fail(new Error('the board printed no start line')), 60_000);
    const check = () => {
      if (kf) {
        const m = boardOpen(all, kf.file);
        if (m) return (clearTimeout(t), done({ base: m[1], key: m[2] }));
      } else {
        const m = /Open: (http:\/\/[^/\s]+)\//.exec(all);
        if (m && /Queue: /.test(all)) return (clearTimeout(t), done({ base: m[1], key: null }));
      }
      setTimeout(check, 50);
    };
    check();
  });
  return { proc, port, ...found, output: () => all, keyFile: kf?.file ?? null };
}

async function stop(b: Board | null) {
  if (!b || b.proc.exitCode != null) return;
  const gone = new Promise((done) => b.proc.once('exit', done));
  b.proc.kill();
  await gone;
}

let root = '';
let env: NodeJS.ProcessEnv = {};
const configFile = () => path.join(root, 'queue.config.json');

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-board-key-'));
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
    // One board open per 0.2 s instead of 2 s (SLEEPS-1); the waits below follow it.
    QUEUE_BOARD_OPEN_GAP_MS: String(OPEN_GAP_MS),
  };
  fs.writeFileSync(configFile(), '{}\n');
  const init = await run(env, root, 'queue.mjs', 'init');
  expect(init.code).toBe(0);
}, 60_000);

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('board.hideKey on (the default)', () => {
  let b: Board | null = null;
  beforeAll(async () => {
    b = await startBoard(env, root);
  }, 90_000);
  afterAll(() => stop(b));

  it('the start line has the link without the key; the key is only in the key file', () => {
    const out = b!.output();
    expect(out).toMatch(/Open: http:\/\/127\.0\.0\.1:\d+\/ \(/);
    expect(out).not.toMatch(/#key=/);
    expect(out.includes(b!.key!), 'the key was printed by the board').toBe(false);
    expect(fs.readFileSync(b!.keyFile!, 'utf8')).toContain(`#key=${b!.key}`);
  });

  it('the key works for a read, and a write without the Origin of the board is refused (403)', async () => {
    const state = await fetch(`${b!.base}/api/state`, { headers: { 'x-queue-key': b!.key! } });
    expect(state.status).toBe(200);
    const write = await fetch(`${b!.base}/api/guidance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-queue-key': b!.key! },
      body: JSON.stringify({ mode: 'quiet' }),
    });
    expect(write.status).toBe(403);
    const own = await fetch(`${b!.base}/api/guidance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: b!.base, 'x-queue-key': b!.key! },
      body: JSON.stringify({ mode: 'quiet' }),
    });
    expect(own.status).toBe(200);
  });

  it('board open needs no key and prints none; the key file is written again', async () => {
    fs.rmSync(b!.keyFile!);
    const r = await run(env, root, 'queue-board.mjs', 'open', '--port', String(b!.port));
    expect(r.code).toBe(0);
    expect(r.out.includes(b!.key!), 'board open printed the key').toBe(false);
    expect(r.out).not.toMatch(/#key=/);
    expect(fs.readFileSync(b!.keyFile!, 'utf8')).toContain(`#key=${b!.key}`);
    // Through the CLI name too (ravenseat board open).
    await new Promise((done) => setTimeout(done, OPEN_GAP_MS + 100)); // one open per OPEN_GAP_MS
    const cli = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--port', String(b!.port));
    expect(cli.code).toBe(0);
    expect(cli.out.includes(b!.key!), 'ravenseat board open printed the key').toBe(false);
  }, 30_000);

  it('a web page cannot use /open (a request with Origin is refused), and nothing on the board side printed the key', async () => {
    const page = await fetch(`${b!.base}/open`, { method: 'POST', headers: { origin: 'http://evil.example' } });
    expect(page.status).toBe(403);
    const body = await page.text();
    expect(body.includes(b!.key!)).toBe(false);
    // An error answer must not carry the key either.
    const bad = await fetch(`${b!.base}/api/state`, { headers: { 'x-queue-key': 'wrong' } });
    expect((await bad.text()).includes(b!.key!)).toBe(false);
    expect(b!.output().includes(b!.key!), 'the board printed the key later').toBe(false);
  });

  it('board open with no board on the port says so, and exits 1', async () => {
    const r = await run(env, root, 'queue-board.mjs', 'open', '--port', String(await freePort()));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/No board answers on port/);
  }, 30_000);
});

// J14 follow-up: `ravenseat board open --task <id>` opens the board on that card (the J2 deep link #view=flat&task=ID).
// The key rides only in the link the board itself hands the browser or the key file (the page takes it out of the
// address at once, board/api.js); what the command prints never carries it.
describe('board open --task <id> (the J2 deep link)', () => {
  let b: Board | null = null;
  const wait = () => new Promise((done) => setTimeout(done, OPEN_GAP_MS + 100)); // one open per OPEN_GAP_MS
  beforeAll(async () => {
    const file = path.join(root, 'q', 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks = [{ id: 'EX-1', title: 'A task', class: 'K', value: 5, content_min: 60, status: 'waiting', depends_on: [], waiting_on: [], owned_files: [] }];
    fs.writeFileSync(file, JSON.stringify(q, null, 2));
    b = await startBoard(env, root);
  }, 90_000);
  afterAll(() => stop(b));

  it('opens the card: the key file gets the deep link after the key, and nothing printed carries the key', async () => {
    fs.rmSync(b!.keyFile!);
    const r = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--task', 'EX-1', '--port', String(b!.port));
    expect(r.code, r.out).toBe(0);
    expect(r.out.includes(b!.key!), 'board open --task printed the key').toBe(false);
    expect(r.out).not.toMatch(/key=/);
    const link = fs.readFileSync(b!.keyFile!, 'utf8');
    expect(link.includes(`#key=${b!.key}&view=flat&task=EX-1`), 'the key file has no deep link after the key').toBe(true);
  }, 30_000);

  it('--no-open prints the deep link without the key and opens nothing', async () => {
    await wait();
    fs.rmSync(b!.keyFile!);
    const r = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--task', 'EX-1', '--no-open', '--port', String(b!.port));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`http://127.0.0.1:${b!.port}/#view=flat&task=EX-1`);
    expect(r.out.includes(b!.key!), 'the printed link carried the key').toBe(false);
    expect(fs.existsSync(b!.keyFile!), 'the key file was written although --no-open').toBe(false);
  }, 30_000);

  it('a task that is not in the queue is refused by the board, and a malformed id before any call', async () => {
    await wait();
    const unknown = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--task', 'NOPE-9', '--port', String(b!.port));
    expect(unknown.code).toBe(1);
    expect(unknown.out).toMatch(/no task NOPE-9 in the queue/);
    const bad = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--task', 'a b', '--port', String(await freePort()));
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/not a task id/);
    expect(bad.out).not.toMatch(/No board answers/);
  }, 30_000);
});

describe('without --key-file (the way Claude starts it)', () => {
  it('prints no key at all, and says the board opens in the browser (no browser under the test runner)', async () => {
    const b = await startBoard(env, root, { keyFile: false });
    try {
      const out = b.output();
      expect(out).not.toMatch(/key=/);
      expect(out).toMatch(/it opens in your browser; .* board open opens it again/);
    } finally {
      await stop(b);
    }
  }, 90_000);
});

describe('a taken board.port (U4, audit P1-2)', () => {
  it('another program on the configured port: the board takes the next free port and prints it', async () => {
    const held = net.createServer();
    const heldPort = await new Promise<number>((done) => held.listen(0, '127.0.0.1', () => done((held.address() as net.AddressInfo).port)));
    fs.writeFileSync(configFile(), JSON.stringify({ board: { port: heldPort } }));
    const proc = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--no-open'], { cwd: root, env });
    let all = '';
    proc.stdout!.on('data', (d) => (all += String(d)));
    proc.stderr!.on('data', (d) => (all += String(d)));
    try {
      await new Promise<void>((done, fail) => {
        const t = setTimeout(() => fail(new Error(`no start line: ${all}`)), 60_000);
        const check = () => (/Queue: /.test(all) || proc.exitCode != null ? (clearTimeout(t), done()) : setTimeout(check, 50));
        check();
      });
      const m = /Open: http:\/\/127\.0\.0\.1:(\d+)\//.exec(all);
      expect(m, all).not.toBeNull();
      const used = Number(m![1]);
      expect(used).not.toBe(heldPort);
      expect(all).toContain(`Port ${heldPort} was in use, so the board runs on port ${used}.`);
      expect(all).toContain(`board open --port ${used} opens it again`);
      expect((await fetch(`http://127.0.0.1:${used}/mascot`)).status).toBe(200);
    } finally {
      if (proc.exitCode == null) {
        const gone = new Promise((done) => proc.once('exit', done));
        proc.kill();
        await gone;
      }
      held.close();
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);

  it('a board already on the configured port: no second board, the old answer', async () => {
    const b = await startBoard(env, root, { keyFile: false });
    try {
      fs.writeFileSync(configFile(), JSON.stringify({ board: { port: b.port } }));
      const r = await run(env, root, 'queue-board.mjs', '--no-open');
      expect(r.code).toBe(1);
      expect(r.out).toContain(`Port ${b.port} is in use. If a board already runs there`);
    } finally {
      await stop(b);
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);

  it('V4 (P1-7): another program on the configured port and a board of this queue on the next: reuse it, no second board', async () => {
    // A held port X with this queue's board on X+1 (retried until X+1 is free too).
    let held: net.Server | null = null;
    let b: Board | null = null;
    for (let i = 0; i < 10 && !b; i++) {
      const h = net.createServer();
      const x = await new Promise<number>((done) => h.listen(0, '127.0.0.1', () => done((h.address() as net.AddressInfo).port)));
      const free = await new Promise<boolean>((done) => {
        const t = net.createServer().once('error', () => done(false));
        t.listen(x + 1, '127.0.0.1', () => t.close(() => done(true)));
      });
      if (!free || x + 1 > 65535) {
        h.close();
        continue;
      }
      held = h;
      const proc = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--port', String(x + 1), '--no-open'], { cwd: root, env });
      let all = '';
      proc.stdout!.on('data', (d) => (all += String(d)));
      proc.stderr!.on('data', (d) => (all += String(d)));
      await new Promise<void>((done) => {
        const check = () => (/Queue: /.test(all) || proc.exitCode != null ? done() : setTimeout(check, 50));
        check();
      });
      b = { proc, port: x + 1, base: '', key: null, output: () => all, keyFile: null };
    }
    expect(b, 'found no two free ports in a row').not.toBeNull();
    try {
      fs.writeFileSync(configFile(), JSON.stringify({ board: { port: b!.port - 1 } }));
      const r = await run(env, root, 'queue-board.mjs', '--no-open');
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(`A board for this queue already runs on port ${b!.port}.`);
      expect(r.out).not.toMatch(/Kanban board for the work queue is running/);
    } finally {
      await stop(b);
      held?.close();
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);

  it('V4 (P1-7): a taken port 65535 ends with a message, never a RangeError past the last port', async () => {
    const h = net.createServer().once('error', () => {});
    await new Promise<void>((done) => {
      h.once('error', () => done()); // already taken by something else: just as good
      h.listen(65535, '127.0.0.1', () => done());
    });
    try {
      fs.writeFileSync(configFile(), JSON.stringify({ board: { port: 65535 } }));
      const r = await run(env, root, 'queue-board.mjs', '--no-open');
      expect(r.code, r.out).toBe(1);
      expect(r.out).not.toMatch(/RangeError/);
      expect(r.out).toMatch(/Port 65535 is in use/);
    } finally {
      h.close();
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);
});

// BOARD-KEY-1: board.key through the real board; the unit side is queueBoardKey.test.ts.
describe('board.key', () => {
  it('persistent (default): a restarted board takes the key an open tab already has', async () => {
    const first = await startBoard(env, root);
    await stop(first);
    const b = await startBoard(env, root);
    try {
      const state = await fetch(`${b.base}/api/state`, { headers: { 'x-queue-key': first.key! } });
      expect(state.status).toBe(200);
      expect((await fetch(`${b.base}/api/state`)).status).toBe(401);
      expect((await (await fetch(`${b.base}/`)).text()).includes('data-board-key'), 'the page is marked').toBe(false);
    } finally {
      await stop(b);
    }
  }, 120_000);

  it('off: the page and the API need no key, and a wrong Host or Origin is still refused', async () => {
    fs.writeFileSync(configFile(), JSON.stringify({ board: { key: 'off' } }));
    const b = await startBoard(env, root, { keyFile: false });
    try {
      const page = await (await fetch(`${b.base}/`)).text();
      expect(page.includes('<html data-board-key="off" '), 'the page is marked').toBe(true);
      expect((await fetch(`${b.base}/api/state`)).status).toBe(200);
      const write = (origin: Record<string, string>) =>
        fetch(`${b.base}/api/guidance`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...origin },
          body: JSON.stringify({ mode: 'quiet' }),
        });
      expect((await write({ origin: 'http://evil.example' })).status).toBe(403);
      expect((await write({})).status).toBe(403);
      const wrongHost = await new Promise<number | undefined>((done, fail) => {
        http
          .get(`${b.base}/api/state`, { headers: { host: 'evil.example' } }, (r) => {
            r.resume();
            done(r.statusCode);
          })
          .on('error', fail);
      });
      expect(wrongHost).toBe(421);
    } finally {
      await stop(b);
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);
});

// Review reviewer-tests#4 M1: keyLink and writeKeyFile leave the key part out when there is no key.
describe('board.key off: board open --task', () => {
  it('doctor gives one WARN for it, and none with the default (the check entry in cli/doctor.mjs)', async () => {
    const rows = async (config: object) => {
      fs.writeFileSync(configFile(), JSON.stringify(config));
      const r = await run(env, root, 'queue.mjs', 'doctor', '--json', '--all');
      const { checks } = JSON.parse(r.out.slice(r.out.indexOf('{'))) as { checks: { name: string; status: string; message: string }[] };
      return checks.filter((c) => c.name === 'board key' && c.status === 'WARN'); // the weakened guards row is another one
    };
    try {
      const off = await rows({ board: { key: 'off' } });
      expect(off).toHaveLength(1);
      expect(off[0].message).toContain('act as the owner');
      expect(await rows({})).toEqual([]);
    } finally {
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 120_000);

  it('the link in the key file is the deep link alone, with no key part', async () => {
    const file = path.join(root, 'q', 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks = [{ id: 'EX-1', title: 'A task', class: 'K', value: 5, content_min: 60, status: 'waiting', depends_on: [], waiting_on: [], owned_files: [] }];
    fs.writeFileSync(file, JSON.stringify(q, null, 2));
    fs.writeFileSync(configFile(), JSON.stringify({ board: { key: 'off' } }));
    const kf = keyFileArgs();
    const port = await freePort();
    const proc = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--port', String(port), ...kf.args], { cwd: root, env });
    try {
      await new Promise<void>((done, fail) => {
        const t = setTimeout(() => fail(new Error('the board wrote no key file')), 60_000);
        const check = () => (fs.existsSync(kf.file) && fs.readFileSync(kf.file, 'utf8').trim() ? (clearTimeout(t), done()) : setTimeout(check, 50));
        check();
      });
      expect(fs.readFileSync(kf.file, 'utf8').trim()).toBe(`http://127.0.0.1:${port}/`);
      const r = await run(env, root, 'ravenseat.mjs', 'board', 'open', '--task', 'EX-1', '--port', String(port));
      expect(r.code, r.out).toBe(0);
      const link = fs.readFileSync(kf.file, 'utf8');
      expect(link).toContain('#view=flat&task=EX-1');
      expect(link).not.toContain('key=');
    } finally {
      if (proc.exitCode == null) {
        const gone = new Promise((done) => proc.once('exit', done));
        proc.kill();
        await gone;
      }
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);
});

describe('board.hideKey false (a weakened guard): the old start line', () => {
  it('prints the link with the key, so this test would see a printed key', async () => {
    fs.writeFileSync(configFile(), JSON.stringify({ board: { hideKey: false } }));
    const b = await startBoard(env, root);
    try {
      expect(b.output().includes(`#key=${b.key}`), 'the key is not in the start line').toBe(true);
    } finally {
      await stop(b);
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);

  // Review reviewer-security#5 L3: with no key either, the Origin is the only check left on a write.
  it('with board.key off too, a write without the Origin of the board is still refused (403)', async () => {
    fs.writeFileSync(configFile(), JSON.stringify({ board: { hideKey: false, key: 'off' } }));
    const b = await startBoard(env, root, { keyFile: false });
    try {
      const write = (origin: Record<string, string>) =>
        fetch(`${b.base}/api/guidance`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...origin },
          body: JSON.stringify({ mode: 'quiet' }),
        });
      expect((await write({})).status).toBe(403);
      expect((await write({ origin: b.base })).status).toBe(200);
    } finally {
      await stop(b);
      fs.writeFileSync(configFile(), '{}\n');
    }
  }, 90_000);
});

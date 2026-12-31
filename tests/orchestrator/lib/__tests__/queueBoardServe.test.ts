// =============================================================
// queueBoardServe.test.ts: the board server serves the board's client scripts (queue-board/board/, see docs/board.md).
//
// The board's own client is classic scripts in queue-board/board/ that index.html loads in order. This test starts
// queue-board.mjs on a temporary queue and proves that:
//   - every script and stylesheet index.html points to is served (200) with the right content type and the file's
//     bytes, so a module that is missing from the server's allow list shows up here and not as a blank board,
//   - the board's scripts in index.html are exactly the files in queue-board/board/ (none left out, none extra),
//   - the Content-Security-Policy and the other security headers are the same strict ones as before the split,
//   - only allow-listed paths are served: the old /board.js and an unknown file under /board/ give 404, and no file in
//     the server-only queue-board/api/ and queue-board/data/ is ever served (with or without the key),
//   - an answer from a choice button (POST /api/action { type: 'resolve', choice }) goes through queue.mjs resolve --choice,
//   - GET /api/settings sends the registry by category, and POST /api/setting refuses a weakening value without
//     confirm: 'weaken' (422 with the warning texts, nothing written), then writes and logs it with that confirm.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLIENT, boardScripts, boardSource } from './boardClient';
import { startBoard } from './helpers/startBoard';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// The policy is written out in full on purpose: a change to it must be a change to this test too.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let root = '';
let env: NodeJS.ProcessEnv = {};
let base = '';
let key = '';
let stop = async () => {};

/** Runs queue.mjs async (spawnSync blocks the test worker; see helperCustom.test.ts). */
const ravenseat = (env: NodeJS.ProcessEnv, ...args: string[]) =>
  new Promise<number | null>((resolve, reject) => {
    const p = spawn(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs'), ...args], { cwd: root, env });
    p.on('error', reject);
    p.on('close', resolve);
  });

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-board-serve-'));
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'no-config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  expect(await ravenseat(env, 'init')).toBe(0);
  ({ base, key, stop } = await startBoard(root, env));
}, 120_000);

afterAll(async () => {
  await stop();
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

it('startBoard fails at once with the output, the key hidden, when the board ends before its start line', async () => {
  const early = path.join(root, 'early.cjs');
  fs.writeFileSync(early, "require('node:fs').writeSync(2, 'no luck http://x/#key=fake-board-key end\\n'); process.exit(3);\n");
  // The helper's own limit (60 s) is longer than this test's, so a helper that waits for it fails here.
  const e: Error = await startBoard(root, { ...env, NODE_OPTIONS: `--require "${early.replace(/\\/g, '/')}"` }).then(() => new Error('it started'), (x) => x);
  expect(e.message.includes('fake-board-key'), 'the error text carries the key').toBe(false);
  expect(e.message).toMatch(/^the board ended \(exit code 3\) before its start line: no luck http:\/\/x\/#key=\.\.\. end/);
}, 30_000);

describe('the board server and the client scripts', () => {
  it('index.html loads every file in queue-board/board/, and nothing else from there', () => {
    const onDisk = fs
      .readdirSync(path.join(CLIENT, 'board'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => `board/${f}`)
      .sort();
    const loaded = boardScripts();
    expect(loaded.length).toBeGreaterThan(10);
    expect([...loaded].sort()).toEqual(onDisk);
    expect(new Set(loaded).size).toBe(loaded.length);
    expect(loaded[0]).toBe('board/core.js');
    expect(loaded.at(-1)).toBe('board/start.js');
  });

  it('serves the page and every script and stylesheet it points to, with the right type and the strict CSP', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toBe(CSP);
    const html = await page.text();
    const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
    const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
    for (const f of boardScripts()) expect(scripts).toContain(`/${f}`);
    for (const [list, type] of [
      [scripts, 'text/javascript; charset=utf-8'],
      [styles, 'text/css; charset=utf-8'],
    ] as const) {
      for (const src of list) {
        const r = await fetch(`${base}${src}`);
        expect(r.status, src).toBe(200);
        expect(r.headers.get('content-type'), src).toBe(type);
        expect(r.headers.get('content-security-policy'), src).toBe(CSP);
        expect(r.headers.get('x-content-type-options'), src).toBe('nosniff');
        expect(r.headers.get('cross-origin-resource-policy'), src).toBe('same-origin');
        expect(r.headers.get('cache-control'), src).toBe('no-cache');
        const body = Buffer.from(await r.arrayBuffer());
        if (src.startsWith('/board/')) expect(body.equals(fs.readFileSync(path.join(CLIENT, src.slice(1)))), src).toBe(true);
      }
    }
  }, 60_000);

  it('serves only the allow-listed files: the old /board.js and an unknown file under /board/ give 404', async () => {
    for (const p of ['/board.js', '/board/unknown.js', '/board/', '/board']) {
      const r = await fetch(`${base}${p}`);
      expect(r.status, p).toBe(404);
      await r.arrayBuffer();
    }
  }, 30_000);

  it('never serves the server-only modules in queue-board/api/ and queue-board/data/, with or without the key', async () => {
    // SPLIT-1: the route handlers (api/) and the data builders (data/) sit next to the browser files in queue-board/, but
    // they run only on the server. STATIC is an allow list, so no path reaches them; this proves it for every file.
    for (const dir of ['api', 'data']) {
      const files = fs.readdirSync(path.join(CLIENT, dir)).filter((f) => f.endsWith('.mjs'));
      expect(files.length, dir).toBeGreaterThan(0);
      for (const f of files) {
        const source = fs.readFileSync(path.join(CLIENT, dir, f));
        for (const p of [`/${dir}/${f}`, `/queue-board/${dir}/${f}`]) {
          for (const headers of [{}, { 'x-queue-key': key }]) {
            const r = await fetch(`${base}${p}`, { headers });
            const body = Buffer.from(await r.arrayBuffer());
            expect(r.ok, `${p} ${Object.keys(headers).length ? 'with' : 'without'} the key`).toBe(false);
            expect(body.equals(source), p).toBe(false);
          }
        }
      }
    }
  }, 30_000);
});

describe('the board server: an owner question answered with a choice button', () => {
  it('POST /api/action { type: resolve, choice } stores the choice text with the note; an unknown choice gives 400', async () => {
    // The same environment as the server (beforeAll), so the question lands in the queue the board reads.
    const env = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_FOLDER: path.join(root, 'q'),
      QUEUE_CONFIG: path.join(root, 'no-config.json'),
      QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      QUEUE_GIT: root,
      DISABLE_UPDATES: '1',
    };
    expect(
      await ravenseat(
        env, 'question', 'PICK-1', '--text', 'Which vendor?', '--choice', 'Vendor A', '--choice', 'Vendor B',
        // A new plain question carries the card fields.
        '--recommendation', 'Vendor A', '--category', 'product', '--context', 'Two vendors offer it.',
        '--if-yes', 'We sign with A.', '--if-no', 'We sign with B.',
      ),
    ).toBe(0);
    const post = async (body: object) => {
      const r = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: (await r.json()) as { ok: boolean; message?: string; questionChanged?: boolean } };
    };
    const unknown = await post({ type: 'resolve', sp: 'PICK-1', choice: 3 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toBe('unknown choice');
    const queueFile = path.join(root, 'q', 'queue.json');
    expect(JSON.parse(fs.readFileSync(queueFile, 'utf8')).resolutions?.['PICK-1']).toBeUndefined();

    // The card was drawn with the choices the other way round (the clicked text is now number 2), or with one that is gone.
    for (const [choice, choiceText] of [[1, 'Vendor B'], [2, 'Vendor C'], [3, 'Vendor D']]) {
      const stale = await post({ type: 'resolve', sp: 'PICK-1', choice, choiceText });
      expect(stale.status, `${choice} ${choiceText}`).toBe(409);
      expect(stale.body.questionChanged).toBe(true);
      expect(stale.body.message).toContain('look again');
    }
    expect(JSON.parse(fs.readFileSync(queueFile, 'utf8')).resolutions?.['PICK-1']).toBeUndefined();

    // An answer without the text (an older page) is stored as before: queueBoardDemo.test.ts sends one.
    const ok = await post({ type: 'resolve', sp: 'PICK-1', choice: 2, choiceText: 'Vendor B', answer: 'from March' });
    expect(ok.status, ok.body.message).toBe(200);
    const queue = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    expect(queue.resolved).toContain('PICK-1');
    expect(queue.resolutions['PICK-1']).toMatchObject({ answer: 'Vendor B (note: from March)', by: 'owner' });
  }, 60_000);
});

describe('the board server: the backup', () => {
  it('Turn on explains first and changes nothing, then takes the first backup; with only the board open the next due one starts', async () => {
    const own = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-board-backup-')));
    const folder = path.join(own, 'project', 'q');
    const to = path.join(own, 'copy', 'backup.git').replace(/\\/g, '/');
    fs.mkdirSync(folder, { recursive: true });
    const project = path.join(own, 'project');
    const e: NodeJS.ProcessEnv = { ...env, QUEUE_ROOT: project, QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(project, 'no-config.json'), QUEUE_TIME_LOG: path.join(own, 'times.jsonl'), QUEUE_GIT: project };
    for (const k of ['RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN', 'RAVENSEAT_HOST', 'QUEUE_HOOK', 'QUEUE_TICK']) delete e[k];
    const file = (name: string) => path.join(folder, name);
    const read = (name: string) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
    seedQueue(folder, { tasks: [] } as never);
    let board = await startBoard(project, e);
    const post = async (body: object) => {
      const r = await fetch(`${board.base}/api/action`, { method: 'POST', headers: { 'content-type': 'application/json', origin: board.base, 'x-queue-key': board.key }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as { message?: string; explain?: string } };
    };
    try {
      const ask = await post({ type: 'backup-on', address: to });
      expect(ask.status, ask.body.message).toBe(200);
      expect(ask.body.explain).toContain(`data to ${to} (a new repo, made there), every 6 hours`);
      expect(ask.body.explain).not.toContain('--yes');
      expect(fs.existsSync(to)).toBe(false);
      const on = await post({ type: 'backup-on', address: to, yes: true });
      expect(on.status, on.body.message).toBe(200);
      const state = (await (await fetch(`${board.base}/api/state`, { headers: { 'x-queue-key': board.key } })).json()) as { data: { backup: object } };
      expect(state.data.backup).toMatchObject({ on: true, remote: to, result: 'saved', error: null });

      await board.stop();
      const old = new Date(Date.now() - 7 * 3_600_000).toISOString();
      fs.writeFileSync(file('backup-state.json'), JSON.stringify({ ...read('backup-state.json'), lastTry: old, lastSuccess: old }));
      fs.writeFileSync(file('queue.json'), JSON.stringify({ ...read('queue.json'), limits: { maxConcurrent: 2 } }));
      board = await startBoard(project, e);
      for (let i = 0; i < 300 && (read('backup-state.json').lastSuccess === old || fs.existsSync(file('backup.lock'))); i += 1) await new Promise((r) => setTimeout(r, 100));
      expect(Date.parse(read('backup-state.json').lastSuccess)).toBeGreaterThan(Date.parse(old));
      expect(read('backup-state.json')).toMatchObject({ result: 'saved', failures: 0 });
    } finally {
      await board.stop();
      fs.rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 120_000);
});

describe('the board server: a QA deviation records the owner', () => {
  it('POST /api/action { type: qa-deviation } runs qa deviation --by owner: the decision row says owner', async () => {
    const queueFile = path.join(root, 'q', 'queue.json');
    const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    q.tasks.push({ id: 'T-QA', title: 'Login form', status: 'done', class: 'K', value: 2, domain: 'general', mission: 'm', qa_status: 'waiting' });
    fs.writeFileSync(queueFile, JSON.stringify(q, null, 2));
    const r = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
      body: JSON.stringify({ type: 'qa-deviation', id: 'T-QA', text: 'The button is gone' }),
    });
    const body = (await r.json()) as { ok: boolean; message?: string };
    expect(r.status, body.message).toBe(200);
    const rows = fs
      .readFileSync(path.join(root, 'times.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((x) => x.event === 'decision' && x.key === 'check:T-QA');
    expect(rows).toEqual([expect.objectContaining({ chosen: 'Deviation', by: 'owner', surface: 'board' })]);
  }, 60_000);
});

describe('the board server: moving a card is an owner edit', () => {
  it('POST /api/move (alone, and with its dependencies) runs with --by theBoard, so the moved tasks get edited_at', async () => {
    const queueFile = path.join(root, 'q', 'queue.json');
    const t = (id: string, extra: object = {}) => ({
      id, title: `Task ${id}`, status: 'waiting', class: 'K', value: 5, content_min: 30, domain: 'general', mission: 'm', depends_on: [], waiting_on: [], ...extra,
    });
    const q = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    q.tasks.push(t('MV-1'), t('MV-2'), t('MV-3', { depends_on: ['MV-2'] }));
    fs.writeFileSync(queueFile, JSON.stringify(q, null, 2));
    const move = async (body: object) => {
      const r = await fetch(`${base}/api/move`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
        body: JSON.stringify(body),
      });
      const answer = (await r.json()) as { ok: boolean; message?: string };
      expect(r.status, answer.message).toBe(200);
    };
    const task = (id: string) => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks.find((o: { id: string }) => o.id === id);
    const before = Date.now();
    await move({ id: 'MV-1', over: null, under: null, top: true });
    expect(Date.parse(String(task('MV-1').edited_at))).toBeGreaterThanOrEqual(before - 1000);
    expect(task('MV-2').edited_at).toBeUndefined();
    // The dependency warning is confirmed, as the board's dialog does (confirm: true).
    await move({ id: 'MV-3', over: null, under: null, top: true, boost: true, confirm: true });
    expect(typeof task('MV-3').edited_at).toBe('string');
    expect(typeof task('MV-2').edited_at).toBe('string');
  }, 60_000);
});

describe('the board server: Add task takes the mission length it promises', () => {
  it('20,000 characters are accepted, one more is refused in words, and a text over the body cap gets an answer too', async () => {
    const add = async (mission: string) => {
      const r = await fetch(`${base}/api/plan-to-task`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
        body: JSON.stringify({ plan: null, dry: true, form: { id: 'LONG-1', title: 'Long', class: 'K', domain: 'general', mission, files: 'src/long.ts' } }),
      });
      return { status: r.status, body: (await r.json()) as { can?: boolean; message?: string; error?: string[] } };
    };
    for (const letter of ['a', '\u00e5', '\u6f22']) {
      const ok = await add(letter.repeat(20_000));
      expect(ok.status, ok.body.message).toBe(200);
      expect(ok.body, letter).toMatchObject({ can: true, error: [] });
    }
    const over = await add('a'.repeat(20_001));
    expect(over).toMatchObject({ status: 400, body: { message: 'Mission is over 20000 characters' } });
    const huge = await add('a'.repeat(300_000));
    expect(huge).toMatchObject({ status: 413, body: { message: 'The text is too long to send from the board. Make it shorter and try again.' } });
  }, 60_000);
});

describe('the board server: no board switches (SETTINGS-CUT-A)', () => {
  const post = async (body: object) => {
    const r = await fetch(`${base}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { ok: boolean; message?: string } };
  };
  const getState = async () => {
    const r = await fetch(`${base}/api/state`, { headers: { 'x-queue-key': key } });
    return ((await r.json()) as { data: any }).data;
  };
  const queueFile = () => path.join(root, 'q', 'queue.json');

  // SETTINGS-CUT-A: board.blockedColumn and board.showCloud are gone, and the gear's board-switch action with them.
  it('has no board switches: no boardSwitches in the state, no Blocked column, and board-switch writes nothing', async () => {
    const r = await post({ type: 'board-switch', name: 'blockedColumn', on: true });
    expect(r.status).not.toBe(200);
    expect(JSON.parse(fs.readFileSync(queueFile(), 'utf8')).board?.blockedColumn).toBeUndefined();
    const state = await getState();
    expect(state.boardSwitches).toBeUndefined();
    expect(state.columns.blocked).toBeUndefined();
  }, 60_000);
});

describe('the board server: the settings registry and the weakening rule (plans/innstillinger-vurdering-2026-11-12.md 6b)', () => {
  const post = async (url: string, body: object) => {
    const r = await fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const configFile = () => path.join(root, 'no-config.json');
  const timeRows = () =>
    fs.existsSync(path.join(root, 'times.jsonl'))
      ? fs
          .readFileSync(path.join(root, 'times.jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((r) => r.event === 'setting-weakened')
      : [];

  it('GET /api/settings sends the mode and the registry rows by category', async () => {
    const r = await fetch(`${base}/api/settings`, { headers: { 'x-queue-key': key } });
    const body = (await r.json()) as Record<string, any>;
    expect(r.status).toBe(200);
    // `init` wrote { "mode": "lite" } to the config file.
    expect(body.mode).toBe('lite');
    expect(body.registry.mode).toBe('lite');
    expect(body.registry.categories[0]).toMatchObject({ id: 'project', title: 'Project and git' });
    const guards = body.registry.categories.find((c: any) => c.id === 'guards');
    expect(guards.rows.find((x: any) => x.key === 'secretScan.enabled')).toMatchObject({ value: true, weakened: false });
  }, 60_000);

  it('(a) a weakening value without confirm: weaken is refused with 422 and the warning texts; nothing is written', async () => {
    const before = fs.readFileSync(configFile(), 'utf8');
    const r = await post('/api/setting', { key: 'secretScan.enabled', value: 'off' });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ ok: false, weaken: true, key: 'secretScan.enabled' });
    for (const f of ['protects', 'whyNot', 'changes']) expect(String(r.body[f]).length, f).toBeGreaterThan(10);
    // SU-1 fix round 1: the answer carries the dialog's from -> to and the undo command (display only; the rule is the same).
    expect(r.body).toMatchObject({ fromText: 'on', toText: 'off', undoCommand: 'ravenseat settings set secretScan.enabled on' });
    // confirm: true (the guard rules' warning yes) is not the weakening yes.
    expect((await post('/api/setting', { key: 'secretScan.enabled', value: 'off', confirm: true })).status).toBe(422);
    expect(fs.readFileSync(configFile(), 'utf8')).toBe(before);
    expect(timeRows()).toEqual([]);
    // Switching auto-accept on from off is a weakening too.
    const auto = await post('/api/proposals', { enabled: true, classes: ['U'], maxEstimateMin: 30, maxValue: null });
    expect(auto.status).toBe(422);
    expect(auto.body.weaken).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8')).proposals?.autoAccept?.enabled).not.toBe(true);
  }, 60_000);

  it('with confirm: weaken it is written and logged; going back to the stronger value needs no confirm', async () => {
    const ok = await post('/api/setting', { key: 'secretScan.enabled', value: 'off', confirm: 'weaken' });
    expect(ok.status, ok.body.message).toBe(200);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ mode: 'lite', secretScan: { enabled: false } });
    expect(timeRows()).toEqual([expect.objectContaining({ key: 'secretScan.enabled', from: true, to: false, by: 'owner' })]);
    const settings = (await (await fetch(`${base}/api/settings`, { headers: { 'x-queue-key': key } })).json()) as any;
    expect(settings.registry.weakened.map((w: any) => w.key)).toEqual(['secretScan.enabled']);

    const back = await post('/api/setting', { key: 'secretScan.enabled', value: 'on' });
    expect(back.status, back.body.message).toBe(200);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).secretScan.enabled).toBe(true);
    expect(timeRows()).toHaveLength(1);
  }, 60_000);

  it('push.mode (PUSH-AUTO-SETUP-1): the completed warning slide is the owner line an automatic mode needs, and the row says where it came from', async () => {
    const saved = fs.readFileSync(configFile(), 'utf8');
    try {
      expect((await post('/api/setting', { key: 'push.mode', value: 'per-merge' })).status).toBe(422);
      const ok = await post('/api/setting', { key: 'push.mode', value: 'per-merge', confirm: 'weaken' });
      expect(ok.status, ok.body.message).toBe(200);
      expect(JSON.parse(fs.readFileSync(configFile(), 'utf8')).push.mode).toBe('per-merge');
      expect(timeRows().at(-1)).toMatchObject({ key: 'push.mode', to: 'per-merge', said: "chose per-merge in the board's Settings" });
      const back = await post('/api/setting', { key: 'push.mode', value: 'owner' });
      expect(back.status, back.body.message).toBe(200);
    } finally {
      fs.writeFileSync(configFile(), saved);
    }
  }, 60_000);

  it('refuses an unknown key, a row that is not set from the board and a value that does not parse', async () => {
    expect((await post('/api/setting', { key: 'nope', value: 'on' })).status).toBe(400);
    expect((await post('/api/setting', { key: 'protectedPaths', value: 'x' })).status).toBe(400);
    expect((await post('/api/setting', { key: 'secretScan.enabled', value: 'maybe' })).status).toBe(400);
    // A limit goes the /api/limit way (its guard rules apply) and lands in queue.json.
    const lim = await post('/api/setting', { key: 'limits.maxConcurrent', value: '2' });
    expect(lim.status, lim.body.message).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8')).limits.maxConcurrent).toBe(2);
  }, 60_000);

  it('models.<agent> (STATS-THINKING-BOX-1): Try it writes one role, none puts it back; other names and models are refused', async () => {
    const saved = fs.readFileSync(configFile(), 'utf8');
    const before = timeRows().length;
    const models = () => JSON.parse(fs.readFileSync(configFile(), 'utf8')).models;
    fs.writeFileSync(configFile(), `${JSON.stringify({ mode: 'lite', models: { triage: 'opus', byClass: { K: 'sonnet' } } })}\n`);
    try {
      const set = await post('/api/setting', { key: 'models.track', value: 'sonnet' });
      expect(set.status, set.body.message).toBe(200);
      expect(models()).toEqual({ triage: 'opus', byClass: { K: 'sonnet' }, track: 'sonnet' });
      const written = fs.readFileSync(configFile(), 'utf8');
      for (const [key, value] of [['models.track', 'gpt'], ['models.byClass', 'opus'], ['models.effortByClass', 'opus'], ['models', 'opus']])
        expect((await post('/api/setting', { key, value })).status, `${key}=${value}`).toBe(400);
      expect(fs.readFileSync(configFile(), 'utf8')).toBe(written);
      const back = await post('/api/setting', { key: 'models.track', value: 'none' });
      expect(back.status, back.body.message).toBe(200);
      expect(models().track).toBe('none');
      // The same key typed in the CLI: `ravenseat settings set models.<agent>`.
      expect(await ravenseat(env, 'settings', 'set', 'models.track', 'haiku')).toBe(0);
      expect(models()).toEqual({ triage: 'opus', byClass: { K: 'sonnet' }, track: 'haiku' });
      expect(await ravenseat(env, 'settings', 'set', 'models.byClass', 'opus')).toBe(1);
      expect(await ravenseat(env, 'settings', 'set', 'models.track', 'gpt')).toBe(1);
      expect(models()).toEqual({ triage: 'opus', byClass: { K: 'sonnet' }, track: 'haiku' });
      // No guard is weakened, so nothing is logged as one.
      expect(timeRows()).toHaveLength(before);
    } finally {
      fs.writeFileSync(configFile(), saved);
    }
  }, 60_000);

  it('models.byClass.<class> and models.effortByClass.<class> (MODEL-CLASS-SET-1): the board and the CLI set, warn, refuse and remove', async () => {
    const saved = fs.readFileSync(configFile(), 'utf8');
    const models = () => JSON.parse(fs.readFileSync(configFile(), 'utf8')).models;
    fs.writeFileSync(configFile(), `${JSON.stringify({ mode: 'lite', models: { track: 'opus', byClass: { D: { model: 'opus', effort: 'high' } } } })}\n`);
    try {
      const set = await post('/api/setting', { key: 'models.byClass.D+', value: 'gpt-5' });
      expect(set.status, set.body.message).toBe(200);
      expect(set.body.message).toContain('class D+ runs on the default model for Claude');
      expect((await post('/api/setting', { key: 'models.effortByClass.D+', value: 'max' })).status).toBe(200);
      expect(await ravenseat(env, 'settings', 'set', 'models.byClass.D', 'sonnet')).toBe(0);
      expect(models()).toEqual({ track: 'opus', byClass: { D: { model: 'sonnet', effort: 'high' }, 'D+': 'gpt-5' }, effortByClass: { 'D+': 'max' } });
      const written = fs.readFileSync(configFile(), 'utf8');
      const bad = await post('/api/setting', { key: 'models.byClass.X', value: 'opus' });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('models.byClass.D+');
      expect((await post('/api/setting', { key: 'models.effortByClass.K', value: 'ultra' })).body.message).toContain('low, medium, high, max or none');
      expect(await ravenseat(env, 'settings', 'set', 'models.byClass.K', 'two words')).toBe(1);
      expect(fs.readFileSync(configFile(), 'utf8')).toBe(written);
      expect((await post('/api/setting', { key: 'models.byClass.D+', value: 'none' })).status).toBe(200);
      expect(await ravenseat(env, 'settings', 'set', 'models.effortByClass.D+', 'none')).toBe(0);
      expect(models()).toEqual({ track: 'opus', byClass: { D: { model: 'sonnet', effort: 'high' } } });
    } finally {
      fs.writeFileSync(configFile(), saved);
    }
  }, 60_000);

  it('auto-accept with confirm: weaken passes the owner flags to proposals auto on, which writes and logs it', async () => {
    const before = timeRows().length;
    const ok = await post('/api/proposals', { enabled: true, classes: ['K'], maxEstimateMin: 30, maxValue: null, confirm: 'weaken' });
    expect(ok.status, ok.body.message).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8')).proposals.autoAccept.enabled).toBe(true);
    expect(timeRows().slice(before)).toEqual([
      expect.objectContaining({ key: 'proposals.autoAccept.enabled', from: false, to: true, by: 'owner' }),
    ]);
    // Off again needs no confirm and logs nothing.
    const off = await post('/api/proposals', { enabled: false, classes: ['K'], maxEstimateMin: 30, maxValue: null });
    expect(off.status, off.body.message).toBe(200);
    expect(timeRows()).toHaveLength(before + 1);
  }, 60_000);

  it('owner decision 2026-11-12: mode lite from full and cloud collect auto need confirm: weaken too', async () => {
    const saved = fs.readFileSync(configFile(), 'utf8');
    fs.writeFileSync(configFile(), `${JSON.stringify({ mode: 'full' })}\n`);
    const before = timeRows().length;
    const m = await post('/api/setting', { key: 'mode', value: 'lite' });
    expect(m.status).toBe(422);
    expect(m.body).toMatchObject({ ok: false, weaken: true, key: 'mode' });
    const c = await post('/api/action', { type: 'cloud-setting', key: 'collect', value: 'auto' });
    expect(c.status).toBe(422);
    expect(c.body).toMatchObject({ ok: false, weaken: true, key: 'cloud.collect' });
    for (const f of ['protects', 'whyNot', 'changes']) expect(String(c.body[f]).length, f).toBeGreaterThan(10);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ mode: 'full' });
    expect(timeRows()).toHaveLength(before);
    // With the dialog's yes the CLI gets the owner flags, writes and logs.
    const okC = await post('/api/action', { type: 'cloud-setting', key: 'collect', value: 'auto', confirm: 'weaken' });
    expect(okC.status, okC.body.message).toBe(200);
    const okM = await post('/api/setting', { key: 'mode', value: 'lite', confirm: 'weaken' });
    expect(okM.status, okM.body.message).toBe(200);
    expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toMatchObject({ mode: 'lite', cloud: { collect: 'auto' } });
    expect(timeRows().slice(before)).toEqual([
      expect.objectContaining({ key: 'cloud.collect', from: 'ask', to: 'auto', by: 'owner' }),
      expect.objectContaining({ key: 'mode', from: 'full', to: 'lite', by: 'owner' }),
    ]);
    // Weaker to stronger needs nothing.
    expect((await post('/api/action', { type: 'cloud-setting', key: 'collect', value: 'ask' })).status).toBe(200);
    fs.writeFileSync(configFile(), saved);
  }, 60_000);
});

describe('the board server: Build as gate on the Checks tab (0i step 7)', () => {
  const post = async (body: object, withKey = true) => {
    const r = await fetch(`${base}/api/checks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, ...(withKey ? { 'x-queue-key': key } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { ok: boolean; message?: string } };
  };
  const tasks = () => (JSON.parse(fs.readFileSync(path.join(root, 'q', 'queue.json'), 'utf8')).tasks ?? []) as { id: string }[];

  it('refuses a missing or malformed item before anything runs, needs the key, and passes a valid one to checks build-gate', async () => {
    for (const item of [undefined, '', '--json', 'a@b\nc', 'Upper@src']) {
      const r = await post({ action: 'build-gate', item });
      expect(r.status, String(item)).toBe(400);
      expect(r.body.message).toBe('invalid item');
    }
    expect((await post({ action: 'build-gate', item: 'unchecked-error@src/api' }, false)).status).toBe(401);
    // Valid, but nothing is due in this queue: the command refuses it, and no task is added.
    const r = await post({ action: 'build-gate', item: 'unchecked-error@src/api' });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/not due/i);
    expect(tasks().filter((t) => t.id.startsWith('GATE-'))).toEqual([]);
  }, 60_000);

  // "Add to gates.quick" on the card quick-gate-add (0i step 9b): only a guard id passes, never a command.
  const configFile = () => path.join(root, 'no-config.json'); // the server's QUEUE_CONFIG (as in the settings block)
  it('quick-add refuses anything but a guard id before anything runs, needs the key, and passes a valid one to checks quick-add', async () => {
    const saved = fs.existsSync(configFile()) ? fs.readFileSync(configFile(), 'utf8') : null;
    for (const item of [undefined, '', '--json', 'G-1\nG-2', 'npm run lint', 'g-1']) {
      const r = await post({ action: 'quick-add', item });
      expect(r.status, String(item)).toBe(400);
      expect(r.body.message).toBe('invalid item');
    }
    expect((await post({ action: 'quick-add', item: 'G-1' }, false)).status).toBe(401);
    // Valid, but this project has no guard G-1: the command refuses it, and the config is not changed.
    const r = await post({ action: 'quick-add', item: 'G-1' });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/no guard G-1/);
    expect(fs.existsSync(configFile()) ? fs.readFileSync(configFile(), 'utf8') : null).toBe(saved);
  }, 60_000);
});

describe('the board server: the Timeline (T-A) is read only', () => {
  it('GET /api/schedule needs the key, sends the schedule, answers unchanged for its version and writes nothing', async () => {
    const queueFile = path.join(root, 'q', 'queue.json');
    const before = fs.readFileSync(queueFile);
    const stamp = fs.statSync(queueFile).mtimeMs;
    expect((await fetch(`${base}/api/schedule`)).status).toBe(401);
    // This project is in lite mode, where the tab is off: nothing is played then.
    const off = (await (await fetch(`${base}/api/schedule`, { headers: { 'x-queue-key': key } })).json()) as any;
    expect(off.data).toMatchObject({ enabled: false, version: 'off' });
    expect(off.data.schedule).toBeUndefined();
    const env = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_FOLDER: path.join(root, 'q'),
      QUEUE_CONFIG: path.join(root, 'no-config.json'),
      QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
      QUEUE_GIT: root,
      DISABLE_UPDATES: '1',
    };
    expect(await ravenseat(env, 'settings', 'set', 'board.timeline', 'on')).toBe(0);
    const r = await fetch(`${base}/api/schedule`, { headers: { 'x-queue-key': key } });
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.data.enabled).toBe(true);
    expect(body.data.settings).toEqual({ on: true });
    // T-C: the band and the backtest ride along (read only, the same write check below covers them).
    expect(typeof body.data.uncertainty.enough).toBe('boolean');
    expect(typeof body.data.backtest.text).toBe('string');
    expect(body.data.schedule.rough).toBe(true);
    expect(Array.isArray(body.data.schedule.tasks)).toBe(true);
    expect(Array.isArray(body.data.ran)).toBe(true);
    const again = (await (await fetch(`${base}/api/schedule?version=${encodeURIComponent(body.version)}`, { headers: { 'x-queue-key': key } })).json()) as any;
    expect(again).toEqual({ version: body.version, unchanged: true });
    // No write path: a POST is no route, and the queue file is the same bytes and time as before.
    const post = await fetch(`${base}/api/schedule`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-queue-key': key },
      body: '{}',
    });
    expect(post.status).toBeGreaterThanOrEqual(400);
    await post.arrayBuffer();
    expect(fs.readFileSync(queueFile).equals(before)).toBe(true);
    expect(fs.statSync(queueFile).mtimeMs).toBe(stamp);
  }, 60_000);

  // TIMELINE-HISTORY-1: the backtest is counted in a worker. On the server's own thread it held every request for as long
  // as it took (about 30 s on a queue this size with its archive). The test above has turned the Timeline on.
  it('answers /api/state while the backtest of a 1,000 task queue is counted', async () => {
    const folder = path.join(root, 'q');
    const queueFile = path.join(folder, 'queue.json');
    const archive = path.join(folder, 'queue-archive.json');
    const before = fs.readFileSync(queueFile);
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const row = (id: string, i: number, extra: object) => ({
      id, title: id, class: ['K', 'D', 'U'][i % 3], domain: `d${i % 7}`, mission: 'Work.', content_min: 20 + (i % 4) * 20, value: 5, owned_files: [`f${i % 30}.js`], ...extra,
    });
    const done = Array.from({ length: 960 }, (_, i) => {
      const end = now - 3_600_000 - Math.floor((i / 960) * 13.5 * 86_400_000);
      const start = end - (15 + ((i * 37) % 90)) * 60_000;
      return row(`H-${i}`, i, { status: 'done', added_at: iso(start - ((i * 13) % 20) * 3_600_000), started: iso(start), done: iso(end) });
    });
    const open = Array.from({ length: 40 }, (_, i) => row(`W-${i}`, i, { status: 'waiting', added_at: iso(now - 3_600_000) }));
    const get = async (p: string) => (await (await fetch(`${base}${p}`, { headers: { 'x-queue-key': key } })).json()) as any;
    try {
      seedQueue(folder, { limits: { maxConcurrent: 3 }, projects: {}, tasks: [...done.slice(0, 100), ...open] } as any);
      fs.writeFileSync(archive, JSON.stringify({ version: 1, tasks: done.slice(100) }));
      await get('/api/state');
      expect((await get('/api/schedule?part=bars')).data.enabled).toBe(true);
      let counted = false;
      const backtest = get('/api/schedule?part=backtest').finally(() => (counted = true));
      for (let i = 0; i < 3; i += 1) {
        expect((await get('/api/state')).version).toBeTruthy();
        expect(counted, `state answer ${i + 1} came before the backtest`).toBe(false);
      }
      expect((await backtest).data.backtest.checked).toBeGreaterThan(5);
    } finally {
      fs.writeFileSync(queueFile, before);
      fs.rmSync(archive, { force: true });
    }
  }, 180_000);
});

// ---- Kept from the cut board UI tests (TC-1a): the key, the text-only client and the plan write routes ----
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
describe('the key, the text-only client and the plan write routes (from the cut board UI tests)', () => {
  it('the key is read only from the # part of a link, never from the query', () => {
    const U = require('../../../../plugin/scripts/orchestrator/queue-board/a11y.js') as any;
    expect(U.keyFromLink('http://127.0.0.1:4310/#key=abc_DEF-123')).toBe('abc_DEF-123');
    expect(U.keyFromLink('  http://127.0.0.1:4310/?x=1#a=1&key=xyz  ')).toBe('xyz');
    expect(U.keyFromLink('http://127.0.0.1:4310/?key=abc')).toBeNull();
    expect(U.keyFromLink('')).toBeNull();
    expect(U.keyFromLink('http://127.0.0.1:4310/#other=1')).toBeNull();
    expect(U.keyFromLink('A1b2C3d4E5f6G7h8')).toBe('A1b2C3d4E5f6G7h8');
    expect(U.keyFromLink('summary')).toBeNull();
  });

  it('the board client never turns queue text into HTML (no innerHTML, outerHTML, insertAdjacentHTML or eval)', () => {
    const code = boardSource().replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|\beval\(/);
    // mascot.js is outside board/, so boardSource() does not hold it. Off on the server is off for every viewer.
    const mascot = fs.readFileSync(path.join(CLIENT, 'mascot.js'), 'utf8');
    expect(mascot).not.toMatch(/\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|\beval\(/);
    expect(mascot).toMatch(/if \(locked\(\) \|\| gone\) return 'off';/);
  });

  it('POST /api/plan-proposal: boardCall builds the owner call and refuses a bad body (no flag as an id)', () => {
    const R = require('../../../../plugin/scripts/orchestrator/lib/planProposal.js') as any;
    const changed = '2026-11-20T08:30:00.000Z';
    const ok = R.boardCall({ action: 'accept', id: 'PL-DARK-MODE-1', edits: { size: 'L' }, expect: changed });
    expect(ok.error).toEqual([]);
    expect(ok.args('/tmp/x.json')).toEqual([
      'plan', 'accept', 'PL-DARK-MODE-1', '--file', '/tmp/x.json', '--set-by', 'owner', '--by', 'theBoard', '--json',
      '--expect-changed', changed,
    ]);
    for (const bad of [
      { action: 'apply', id: 'PL-A' },
      { action: 'accept', id: '--all' },
      { action: 'accept', id: 'PL-A', edits: 'x' },
      { action: 'accept', id: 'PL-A', edits: { title: 'x' } },
      { action: 'merge', id: 'PL-A' },
      { action: 'merge', id: 'PL-A', to: 'PL-A' },
      { action: 'decline', id: 'PL-A', reason: 7 },
      { action: 'accept', id: 'PL-A', expect: 'yesterday' },
    ])
      expect(R.boardCall(bad).error.length).toBeGreaterThan(0);
  });

  describe('POST /api/plan-keep (api/plans.mjs)', () => {
    const api = async (): Promise<any> => await import('../../../../plugin/scripts/orchestrator/queue-board/api/plans.mjs');
    const fakeQueue = (answer: (args: string[]) => any) => {
      const calls: string[][] = [];
      return { calls, queueJson: async (args: string[]) => (calls.push(args), answer(args)) };
    };

    it('keepCall: bad, duplicate, flag-shaped or too many ids are refused', async () => {
      const A = await api();
      const { error, call } = A.keepCall(['PL-A', 'PL-B']);
      expect(error).toEqual([]);
      expect(call).toEqual([['plan', 'verify', 'PL-A', 'PL-B', '--findings', A.KEEP_FINDINGS, '--set-by', 'owner', '--by', 'theBoard', '--json']]);
      expect(A.keepCall([]).error[0]).toMatch(/no entries/);
      expect(A.keepCall(['PL-A', 'PL-A']).error[0]).toMatch(/duplicate/);
      expect(A.keepCall(['--dry']).error[0]).toMatch(/invalid/);
      expect(A.keepCall(Array.from({ length: 101 }, (_, i) => `PL-K${i}`)).error[0]).toMatch(/too many/);
    });

    it('one call for all the ids: its changelog number is the log Undo reads, and an outdated register gives 409', async () => {
      const A = await api();
      const body = { ids: ['PL-A', 'PL-B'], expect: '2026-12-11T00:00:00Z' };
      const good = fakeQueue(() => ({ ok: true, data: { ok: true, changed: 'v2', log: 21 } }));
      expect(await A.planKeep(good, body)).toMatchObject({ status: 200, answer: { ok: true, log: [21] } });
      expect(good.calls).toHaveLength(1);
      expect(good.calls[0].slice(-2)).toEqual(['--expect-changed', '2026-12-11T00:00:00Z']);
      const old = fakeQueue(() => ({ ok: false, code: 6, data: { ok: false, outdated: true } }));
      const r = await A.planKeep(old, body);
      expect(r.status).toBe(409);
      expect(r.answer.outdated).toBe(true);
      expect(old.calls).toHaveLength(1); // nothing was saved, so nothing is undone
    });

    it('an invalid expect is refused before anything runs', async () => {
      const A = await api();
      const q = fakeQueue(() => ({ ok: true, data: { ok: true } }));
      const r = await A.planKeep(q, { ids: ['PL-A'], expect: 'not a date' });
      expect(r.status).toBe(400);
      expect(q.calls).toHaveLength(0);
    });
  });
});
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

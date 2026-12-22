// LIM-BELOW (PL-FINDING-19): a slot limit below what is in use now is refused by the CLI (LIM-1, cli/cost.mjs) unless
// --below-use says it is on purpose. Before, the board showed the refusal with a CLI command to copy and had no way to
// set it anyway. Now /api/limit marks that refusal (belowUse: true), the field keeps the refusal in sight with one
// "Set it anyway" button, and only that button's call passes --below-use to `ravenseat limit`.
//
// This file is the server side; the same field and rows drawn on the board (jsdom) are in queueBoardDecideRefresh.test.ts.
//
// BOARD-SETTINGS-UX-1 (owner 19.12: "Way too much text in settings on board. Should be tooltips or accordion dropdown.
// Also settings load slow"), the blocks at the end: a Settings row shows its name, its control and at most one short
// line; the rest of its help (what it protects against, what off costs, what it needs, the default and where it is
// saved) folds open under its "?" button, which works by keyboard (a native button; Escape closes it and gives focus
// back). No text and no key is lost. The slow part, the tidy count (git status in every worktree), no longer holds the
// rows: GET /api/settings says pending, and the tidy row fills in from /api/settings?part=tidy after the rows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
// @ts-expect-error: a plain .mjs module without types
import { settingRoutes, belowUseRefusal } from '../../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';
// @ts-expect-error: a plain .mjs module without types
import { setupData, tidyCount, tidyInWorker } from '../../../../plugin/scripts/orchestrator/queue-board/data/setup.mjs';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

/** The /api/limit handler with the guard rules passing and `run` recording its arguments (or doing `answer`). */
function limitWith(answer: (args: string[]) => any) {
  const calls: string[][] = [];
  const ctx = { guard: () => ({ info: [] }), statistics: () => ({ data: { keyFigures: { usageToday: 0 } } }) };
  const c = {
    info: [] as string[],
    queueNow: () => ({ tasks: [], limits: {} }),
    no: (message: string) => ({ status: 400, answer: { ok: false, message } }),
    run: async (args: string[]) => {
      calls.push(args);
      return answer(args);
    },
  };
  const route = settingRoutes(ctx).limit;
  return { calls, send: (b: object) => route(b, c) };
}

describe('/api/limit and the below-use refusal (server)', () => {
  let folder: string;
  /** `ravenseat limit ...` for real, in a temporary queue, answered the way queue-board.mjs run() answers. */
  const realRun = (args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], {
      env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl'), QUEUE_LOAD: 'free=50' }),
      encoding: 'utf8',
    });
    return r.status === 0
      ? { status: 200, answer: { ok: true, message: r.stdout, info: [] } }
      : { status: 409, answer: { ok: false, message: r.stderr || r.stdout || 'ravenseat failed' } };
  };
  const limits = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')).limits;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-limit-below-'));
    const task = (id: string, status: string) => ({ id, title: id, domain: 'client', class: 'K', status, mission: 'x' });
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [task('A', 'waiting'), task('R1', 'running'), task('R2', 'running'), task('R3', 'running')],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('the real refusal comes back marked belowUse, with the numbers and without the CLI hint; nothing is written', async () => {
    const { calls, send } = limitWith(realRun);
    const r = await send({ name: 'maxConcurrent', val: '2' });
    expect(calls).toEqual([['limit', 'maxConcurrent', '2']]);
    expect(r.status).toBe(409);
    expect(r.answer).toMatchObject({ ok: false, belowUse: true, guardConfirmed: false });
    expect(r.answer.message).toContain('maxConcurrent 2 is below what is in use now: 3 running');
    expect(r.answer.message).not.toContain('--below-use');
    expect(limits().maxConcurrent).toBe(5);
  }, 30_000);

  it('belowUse: true passes --below-use to the CLI, which sets it', async () => {
    const { calls, send } = limitWith(realRun);
    const r = await send({ name: 'maxConcurrent', val: '2', belowUse: true });
    expect(calls).toEqual([['limit', 'maxConcurrent', '2', '--below-use']]);
    expect(r.status, r.answer.message).toBe(200);
    expect(limits().maxConcurrent).toBe(2);
  }, 30_000);

  it('only a strict true sends the flag; a guard confirm already given is echoed back', async () => {
    const { calls, send } = limitWith(() => ({
      status: 409,
      answer: { ok: false, message: 'maxConcurrent 0 is below what is in use now: 3 running.\nTo set it anyway: ravenseat limit maxConcurrent 0 --below-use' },
    }));
    const r = await send({ name: 'maxConcurrent', val: '0', belowUse: 'yes', confirm: true });
    expect(calls).toEqual([['limit', 'maxConcurrent', '0']]);
    expect(r.answer).toMatchObject({ belowUse: true, guardConfirmed: true });
  });

  it('other refusals and successes are returned unchanged', () => {
    const other = { status: 409, answer: { ok: false, message: 'maxDPlus must be at most maxConcurrent' } };
    expect(belowUseRefusal(other, {})).toBe(other);
    const ok = { status: 200, answer: { ok: true, message: 'maxConcurrent: 5 -> 6' } };
    expect(belowUseRefusal(ok, {})).toBe(ok);
  });
});

// ---- BOARD-SETTINGS-UX-1: less text on the Settings page, and the rows before the slow tidy count ----

describe('BOARD-SETTINGS-UX-1 GET /api/settings: the rows first, the tidy count after, never a stale value (server)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'settings-ux-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function routes() {
    let tidyCalls = 0;
    const ctx = {
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: () => ({ rules: [] }),
      statistics: () => ({ data: { keyFigures: { usageToday: 0 }, models: {} } }),
      tidySummary: () => {
        tidyCalls += 1;
        return { worktrees: 1, branches: 0, size: '1 MB', command: 'ravenseat tidy' };
      },
    };
    const r = settingRoutes(ctx);
    return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), tidyCalls: () => tidyCalls };
  }

  it('the full answer does not run the tidy count; ?part=tidy runs it and sends it alone', async () => {
    seedQueue(folder);
    const r = routes();
    const full = r.get();
    expect(full.status).toBe(200);
    expect(full.body.tidy).toMatchObject({ pending: true });
    expect(full.body.tidy.command).toMatch(/ tidy$/);
    expect(full.body.registry.categories.length).toBeGreaterThan(0);
    expect(r.tidyCalls()).toBe(0);
    expect(await r.get('?part=tidy')).toEqual({ status: 200, body: { ok: true, tidy: { worktrees: 1, branches: 0, size: '1 MB', command: 'ravenseat tidy' } } });
    expect(r.tidyCalls()).toBe(1);
  });

  // autonomi-RV16: the count held the server's thread (git in every worktree); it runs in a worker thread now.
  it('the tidy count runs in a worker thread: the same figures, while this thread keeps running', async () => {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: folder, env: cleanEnvNoGit({}), encoding: 'utf8' });
    git('init', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-m', 'one');
    git('branch', 'queue/OLD-1');
    const input = { tasks: [], terminalSince: {}, config: KK.merge(KK.STANDARD, { tidy: { minAgeHours: 0 } }), gitRoot: folder, folder, command: 'ravenseat tidy' };
    let ticks = 0;
    const beat = setInterval(() => (ticks += 1), 5);
    const value = await tidyInWorker(input);
    clearInterval(beat);
    expect(ticks).toBeGreaterThan(0);
    const { at, ...same } = tidyCount(input);
    expect(at).toBeTruthy();
    expect(same.error).toBeUndefined();
    expect(value).toMatchObject(same);
  }, 30_000);

  it('a worker that cannot start, fails or stops gives an error value, never a hang or a throw', async () => {
    const input = { command: 'ravenseat tidy' };
    const stub = (event: string, arg: unknown) => () => {
      const on: Record<string, (x: unknown) => void> = {};
      setImmediate(() => on[event](arg));
      return { on: (name: string, fn: (x: unknown) => void) => (on[name] = fn), unref() {} };
    };
    const noStart = () => {
      throw new Error('no threads left');
    };
    expect(await tidyInWorker(input, noStart)).toEqual({ error: 'no threads left', command: 'ravenseat tidy' });
    expect(await tidyInWorker(input, stub('error', new Error('git broke\nmore')))).toEqual({ error: 'git broke', command: 'ravenseat tidy' });
    expect(await tidyInWorker(input, stub('exit', 1))).toEqual({ error: 'the tidy count stopped (exit 1)', command: 'ravenseat tidy' });
  });

  it('two requests share one count, the next one uses the kept value, and a reset drops a count under way', async () => {
    const done: ((v: object) => void)[] = [];
    const s = setupData({
      CONFIG: {}, MAIN_TREE: folder, BASE: 'main', HERE: folder, GIT_ROOT: folder, FOLDER: folder,
      REAL: { FOLDER: folder, GIT_ROOT: folder },
      tidyRun: () => new Promise((resolve) => done.push(resolve)),
    });
    const [a, b] = [s.tidySummary({}, {}), s.tidySummary({}, {})];
    expect(done).toHaveLength(1);
    done[0]({ n: 1 });
    expect([await a, await b, await s.tidySummary({}, {})]).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
    s.resetSetup();
    const old = s.tidySummary({}, {});
    s.resetSetup();
    const now = s.tidySummary({}, {});
    expect(done).toHaveLength(3);
    done[2]({ n: 3 });
    expect(await now).toEqual({ n: 3 });
    done[1]({ n: 2 });
    expect(await old).toEqual({ n: 2 });
    expect(await s.tidySummary({}, {})).toEqual({ n: 3 });
  });

  /** setupData whose tidy counts give `answers` in order; `runs()` is how many counts were started. */
  function tidyWith(...answers: (() => Promise<object>)[]) {
    let runs = 0;
    const s = setupData({
      CONFIG: {}, MAIN_TREE: folder, BASE: 'main', HERE: folder, GIT_ROOT: folder, FOLDER: folder,
      REAL: { FOLDER: folder, GIT_ROOT: folder },
      tidyRun: () => answers[runs++](),
    });
    return { s, runs: () => runs };
  }

  // Fix round 1 (reviewer-tests M1): a failed count stood in Settings for five minutes.
  it('a count that ends in an error is not kept: the next call counts again', async () => {
    const { s, runs } = tidyWith(async () => ({ error: 'no threads left', command: 'ravenseat tidy' }), async () => ({ n: 2 }));
    expect(await s.tidySummary({}, {})).toEqual({ error: 'no threads left', command: 'ravenseat tidy' });
    expect(await s.tidySummary({}, {})).toEqual({ n: 2 });
    expect(await s.tidySummary({}, {})).toEqual({ n: 2 }); // the good value is kept
    expect(runs()).toBe(2);
  });

  it('a count that rejects gives a 503 with the reason, and the next request counts again', async () => {
    seedQueue(folder);
    const { s, runs } = tidyWith(() => Promise.reject(new Error('the count broke')), async () => ({ n: 2 }));
    const r = settingRoutes({
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: () => ({ rules: [] }),
      tidySummary: s.tidySummary,
    });
    const get = () => r.getSettings({}, {}, new URL('http://localhost/api/settings?part=tidy'));
    expect(await get()).toEqual({ status: 503, body: { ok: false, message: 'Could not count what tidy would remove (the count broke).' } });
    expect(await get()).toEqual({ status: 200, body: { ok: true, tidy: { n: 2 } } });
    expect(runs()).toBe(2);
  });

  it('a value changed in the queue file between two loads shows on the next load', () => {
    const r = routes();
    seedQueue(folder, { extra: { checksPanel: { mode: 'off' } } });
    expect(r.get().body.checksPanel).toBe(false);
    seedQueue(folder, { extra: { checksPanel: { mode: 'on' } } });
    expect(r.get().body.checksPanel).toBe(true);
  });

  it('an unreadable queue file gives the error answer (503 with a message), never an empty list', () => {
    const r = routes();
    expect(r.get()).toEqual({ status: 503, body: { ok: false, message: 'Could not read the settings (ENOENT).' } });
    expect(r.get('?part=tidy').status).toBe(503);
  });
});

// ---- BOARD-SETTINGS-SPEED-2: the statistics (4.5 s cold on this repo) after the rows too ----
// The ?part=stats route alone is in queueBoardSettingsSpeed.test.ts (a unit file); these need a queue file.

describe('BOARD-SETTINGS-SPEED-2 GET /api/settings builds no statistics for the first answer (server)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'settings-speed-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function routes(statistics: () => any) {
    const setupStats: unknown[] = [];
    const r = settingRoutes({
      FILE: join(folder, 'queue.json'),
      CONFIG: KK.merge(KK.STANDARD, {}),
      MAIN_TREE: folder,
      json: (_res: unknown, status: number, body: any) => ({ status, body }),
      setup: (_q: unknown, stat: unknown) => {
        setupStats.push(stat);
        return { rules: [] };
      },
      statistics,
      tidySummary: () => ({}),
    });
    return { get: (query = '') => r.getSettings({}, {}, new URL(`http://localhost/api/settings${query}`)), setupStats };
  }

  it('the first answer says stats pending, usageToday null, and Setup gets no models', () => {
    seedQueue(folder);
    const r = routes(() => {
      throw new Error('the first answer must not build the statistics');
    });
    const full = r.get();
    expect(full.status).toBe(200);
    expect(full.body.stats).toEqual({ pending: true });
    expect(full.body.usageToday).toBeNull();
    expect(full.body.registry.categories.length).toBeGreaterThan(0);
    expect(r.setupStats).toEqual([{}]);
  });

  it('a setting saved while the stats part is pending shows on the next load', async () => {
    const r = routes(() => ({ data: { keyFigures: { usageToday: 1 }, models: [] } }));
    seedQueue(folder, { extra: { checksPanel: { mode: 'off' } } });
    expect(r.get().body.checksPanel).toBe(false);
    seedQueue(folder, { extra: { checksPanel: { mode: 'on' } } }); // saved while ?part=stats runs
    expect((await r.get('?part=stats')).status).toBe(200);
    expect(r.get().body.checksPanel).toBe(true);
  });
});

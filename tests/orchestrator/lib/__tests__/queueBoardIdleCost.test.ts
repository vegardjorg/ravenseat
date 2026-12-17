// =============================================================
// queueBoardIdleCost.test.ts: an idle board does not rebuild its state and plan view every minute (AUD-B4-4).
// - queue-board/data/state.mjs: the state cache keys on what git status found, not when it was read;
// - queue-board/data/plans.mjs: no minute in the key, and one planDecisionReader for the process;
// - queue-board/api/settings.mjs: /api/limit accepts the LIMIT_EXTRA names (maxReview, reviewTakesSlot, ...);
// - queue-board/data/statistics.mjs: a time log that only grew is read from where the last read stopped.
// Unit level: the modules are built on a fake ctx (ctx.now is the clock), no server, no process and no spy.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const requireCjs = createRequire(__filename);

let root = '';
let file = '';
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-idle-cost-'));
  file = path.join(root, 'queue.json');
  fs.writeFileSync(file, JSON.stringify({ tasks: [] }));
  fs.writeFileSync(path.join(root, 'queue.config.json'), '{}\n');
  for (const k of ['QUEUE_CONFIG', 'QUEUE_ROOT']) saved[k] = process.env[k];
  process.env.QUEUE_CONFIG = path.join(root, 'queue.config.json');
  process.env.QUEUE_ROOT = root;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** A state ctx with cheap stand-ins; git status answers with a new read time on every call, as after each minute. */
function stateCtx(live: { silent: unknown[]; dirty: string[]; now: number }) {
  const known: Record<string, unknown> = {
    CONFIG: {},
    FEATURES: {},
    MAIN_TREE: root,
    ROOT: root,
    BASE: 'main',
    TITLE: 'test',
    MASCOT_MODE: 'off',
    MASCOT_FILE: path.join(root, 'none.json'),
    FILE: file,
    FOLDER: root,
    demoOn: true,
    BRANCH_PREFIX: 'queue/',
    now: () => live.now,
    uncommitted: () => ({ time: live.now, uncommitted: live.dirty, sincePush: [], pushedHead: null, error: false }),
    findLogo: () => null,
    isFile: () => false,
    updateNotice: () => null,
    baseHealthNow: () => null,
    pushBatchNow: () => null,
    timeLogRows: () => ({ events: [], gates: [] }),
    usage: () => [],
    branchFor: (o: { id: string }) => `queue/${o.id}`,
    silentNow: () => live.silent,
    spinningNow: () => [],
    reviewsNow: () => [],
    withoutAgentNow: () => [],
    approvalNow: () => [],
    toolTroubleNow: () => [],
    boardForecast: () => null,
    queueMjs: () => Promise.resolve({ ok: false, out: '' }),
  };
  return new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) });
}

describe('the board state on an idle queue (AUD-B4-4)', () => {
  it('a new git status read with the same answer keeps the cached state; a change rebuilds it', async () => {
    const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
    // The start of a 10-minute step, so the minutes below stay inside it.
    const start = Math.floor(Date.now() / 600_000) * 600_000;
    const live = { silent: [] as unknown[], dirty: [] as string[], now: start };
    const s = stateData(stateCtx(live));
    const first = s.state();
    // Five minutes later, git status read again (a new time) with the same answer: the same state, nothing rebuilt.
    live.now = start + 5 * 60_000;
    expect(s.state()).toBe(first);
    // A changed file in the tree: rebuilt.
    live.dirty = ['src/a.js'];
    const second = s.state();
    expect(second).not.toBe(first);
    // A track goes silent with no queue write: rebuilt, so the badge still shows within the minute.
    live.silent = [{ id: 'T-1', minutes: 40 }];
    const third = s.state();
    expect(third).not.toBe(second);
    expect(s.state()).toBe(third);
    // The clock-only parts (aging, deadlines) follow a 10-minute step.
    live.now = start + 11 * 60_000;
    expect(s.state()).not.toBe(third);
  });
});

describe('the plan view on an idle queue (AUD-B4-4)', () => {
  it('is not rebuilt each minute, and one decision reader serves every rebuild', async () => {
    const T = requireCjs(path.join(ORCH, 'lib', 'queueBoard.js'));
    const original = T.planDecisionReader;
    let made = 0;
    T.planDecisionReader = (...args: unknown[]) => {
      made += 1;
      return original(...args);
    };
    try {
      const { plansData } = await import(path.join(ORCH, 'queue-board', 'data', 'plans.mjs'));
      const planFile = path.join(root, 'plans.json');
      fs.writeFileSync(planFile, JSON.stringify({ entries: [] }));
      const start = Math.floor(Date.now() / 600_000) * 600_000;
      let now = start;
      const ctx = {
        FEATURES: { plans: true },
        SOURCE_ROOT: root,
        PLAN_FILE: planFile,
        FILE: file,
        FOLDER: root,
        demoOn: true,
        archiveMtime: () => 0,
        now: () => now,
      };
      const p = plansData(ctx);
      const first = p.plans();
      now = start + 3 * 60_000;
      expect(p.plans()).toBe(first); // the minute is no longer in the key
      // A write to the register rebuilds, with the same reader.
      fs.writeFileSync(planFile, JSON.stringify({ entries: [], note: 'changed' }));
      expect(p.plans()).not.toBe(first);
      expect(made).toBe(1);
      // Demo mode switched the source root: the reader is made again, once.
      p.remakePlanReaders();
      expect(made).toBe(2);
    } finally {
      T.planDecisionReader = original;
    }
  });
});

describe('POST /api/limit (AUD-B4-4)', () => {
  it('takes a LIMIT_EXTRA name such as maxReview to the CLI, and still refuses an unknown one', async () => {
    const { settingRoutes } = await import(path.join(ORCH, 'queue-board', 'api', 'settings.mjs'));
    const ran: string[][] = [];
    const ctx = {
      guard: () => ({ stop: null, info: [] }),
      statistics: () => ({ data: { keyFigures: { usageToday: 0 } } }),
    };
    const c = () => ({
      no: (m: string) => ({ status: 400, answer: { ok: false, message: m } }),
      queueNow: () => ({ tasks: [] }),
      run: (args: string[]) => {
        ran.push(args);
        return Promise.resolve({ status: 200, answer: { ok: true, message: 'ok' } });
      },
    });
    const routes = settingRoutes(ctx);
    const ok = await routes.limit({ name: 'maxReview', val: '3' }, c());
    expect(ok.status).toBe(200);
    expect(ran).toEqual([['limit', 'maxReview', '3']]);
    const bad = await routes.limit({ name: 'noSuchLimit', val: '3' }, c());
    expect(bad.status).toBe(400);
    expect(ran).toHaveLength(1);
  });
});

describe('the time log rows (AUD-B4-4)', () => {
  it('a grown log is read from where the last read stopped and gives the same rows as a whole read', async () => {
    const { statisticsData } = await import(path.join(ORCH, 'queue-board', 'data', 'statistics.mjs'));
    const dir = fs.mkdtempSync(path.join(root, 'log-'));
    const log = path.join(dir, 'times.jsonl');
    const archive = path.join(dir, 'times-2026-11.jsonl');
    const row = (o: object) => `${JSON.stringify(o)}\n`;
    fs.writeFileSync(archive, row({ event: 'done', time: '2026-11-02T10:00:00Z', task: 'OLD' }));
    fs.writeFileSync(log, row({ event: 'done', time: '2026-12-01T10:00:00Z', task: 'A' }) + '{"event":"done","ti');
    const ctx = { ROOT: root, REAL: { FOLDER: dir }, TIME_LOG: log, FOLDER: dir };
    const st = statisticsData(ctx);
    const first = st.timeLogRows();
    expect(first.rows.map((r: { task: string }) => r.task)).toEqual(['OLD', 'A']);

    // A marker that the archive is not read again: the same name and size, another task id. A whole read would see it.
    fs.writeFileSync(archive, row({ event: 'done', time: '2026-11-02T10:00:00Z', task: 'NEW' }));
    // The half line is finished and two more rows land: only the current file's new bytes are read.
    fs.appendFileSync(
      log,
      'me":"2026-12-01T11:00:00Z","task":"B"}\n' +
        row({ event: 'gate', time: '2026-12-01T12:00:00Z', track: 'B', ok: false, failed: ['lint'] }),
    );
    const grown = st.timeLogRows();
    expect(grown.rows.map((r: { task: string }) => r.task)).toEqual(['OLD', 'A', 'B']);
    expect(grown.redGates.map((r: { track: string }) => r.track)).toEqual(['B']);
    expect(grown.trackGates).toHaveLength(1);

    // A fresh whole read gives the same rows from the current file.
    const whole = statisticsData(ctx).timeLogRows();
    expect(whole.rows.map((r: { task: string }) => r.task)).toEqual(['NEW', 'A', 'B']);
    expect(grown.trackGates).toEqual(whole.trackGates);

    // A rewritten (shorter) file is read whole again.
    fs.writeFileSync(log, row({ event: 'done', time: '2026-12-02T10:00:00Z', task: 'C' }));
    expect(st.timeLogRows().rows.map((r: { task: string }) => r.task)).toEqual(['NEW', 'C']);
  });
});

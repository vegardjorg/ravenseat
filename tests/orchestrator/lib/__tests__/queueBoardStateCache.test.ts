// =============================================================
// queueBoardStateCache.test.ts: the board's state poll is cheap when nothing changed (U4, audit P1-2).
// - queue-board/data/state.mjs: a poll that hits the state cache parses queue.json no more (checksPanelNow and
//   limitHintNow used to read it twice before the cache check, every 15 s);
// - `kickstart --json` runs again only when its inputs moved (or after 10 minutes), not every minute.
// =============================================================
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

let root = '';
let file = '';
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-state-cache-'));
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
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A ctx with the paths and cheap stand-ins; every other builder answers null. */
function fakeCtx(calls: string[][]) {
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
    demoOn: false,
    BRANCH_PREFIX: 'queue/',
    uncommitted: () => ({ time: 1, uncommitted: [], sincePush: [], pushedHead: null, error: false }),
    findLogo: () => null,
    isFile: () => false,
    updateNotice: () => null,
    baseHealthNow: () => null,
    pushBatchNow: () => null,
    timeLogRows: () => ({ events: [], gates: [] }),
    usage: () => [],
    branchFor: (o: { id: string }) => `queue/${o.id}`,
    silentNow: () => [],
    spinningNow: () => [],
    reviewsNow: () => [],
    withoutAgentNow: () => [],
    approvalNow: () => [],
    toolTroubleNow: () => [],
    boardForecast: () => null,
    queueMjs: (args: string[]) => {
      calls.push(args);
      return Promise.resolve({ ok: false, out: '' });
    },
  };
  return new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) });
}

describe('the state poll (U4)', () => {
  it('a cache hit parses queue.json no more, and kickstart waits for its inputs to move', async () => {
    const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
    const calls: string[][] = [];
    const s = stateData(fakeCtx(calls));
    const first = s.state();
    expect(first.data).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    const kickstarts = () => calls.filter((c) => c[0] === 'kickstart').length;
    expect(kickstarts()).toBe(1);

    const reads = vi.spyOn(fs, 'readFileSync');
    const queueReads = () => reads.mock.calls.filter((c) => path.resolve(String(c[0])) === path.resolve(file)).length;
    const again = s.state();
    expect(again).toBe(first); // the state cache hit
    expect(queueReads()).toBe(0);

    // Over a minute later with nothing changed: no new kickstart run (it used to spawn every minute).
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 90_000);
    s.state();
    await new Promise((r) => setTimeout(r, 20));
    expect(kickstarts()).toBe(1);
    // After 10 minutes it runs again even so.
    clock.mockReturnValue(now + 11 * 60_000);
    s.state();
    await new Promise((r) => setTimeout(r, 20));
    expect(kickstarts()).toBe(2);
    clock.mockRestore();
    reads.mockRestore();
  });

  // BOARD-POLL (load review 10.12): in a busy queue queue.json and the uncommitted list move all the time, so a key on the
  // file time and every uncommitted path still ran kickstart every minute. The key is now what kickstart reads.
  it('a busy queue does not run kickstart every minute; a kickstart input does', async () => {
    const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
    const calls: string[][] = [];
    let dirty: string[] = [];
    const ctx = fakeCtx(calls) as Record<string, unknown>;
    ctx.uncommitted = () => ({ time: Date.now(), uncommitted: dirty, sincePush: [], pushedHead: null, error: false });
    const s = stateData(ctx);
    fs.writeFileSync(file, JSON.stringify({ tasks: [] }));
    const kickstarts = () => calls.filter((c) => c[0] === 'kickstart').length;
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    s.state();
    await settle();
    expect(kickstarts()).toBe(1);

    // Nine minutes of work: every 90 s a task moves in queue.json and another source file is changed.
    for (let i = 1; i <= 6; i++) {
      clock.mockReturnValue(now + i * 90_000);
      fs.writeFileSync(file, JSON.stringify({ tasks: [{ id: `T-${i}`, status: i % 2 ? 'picked' : 'review' }] }));
      fs.utimesSync(file, new Date(now + i * 90_000), new Date(now + i * 90_000));
      dirty = [...dirty, `src/part${i}.js`];
      s.state();
      await settle();
    }
    expect(kickstarts()).toBe(1);

    // A kickstart task changes state: the overview is read again.
    clock.mockReturnValue(now + 9 * 60_000 + 30_000);
    fs.writeFileSync(file, JSON.stringify({ tasks: [{ id: 'KS-SECRETS', status: 'done' }] }));
    fs.utimesSync(file, new Date(now + 600_000), new Date(now + 600_000));
    s.state();
    await settle();
    expect(kickstarts()).toBe(2);

    // A changed package.json (what the checks are found from): read again.
    clock.mockReturnValue(now + 11 * 60_000);
    dirty = [...dirty, 'package.json'];
    s.state();
    await settle();
    expect(kickstarts()).toBe(3);
    clock.mockRestore();
  });
});

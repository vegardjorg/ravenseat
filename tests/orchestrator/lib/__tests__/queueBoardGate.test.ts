// =============================================================
// queueBoardGate.test.ts: UXD-2B (G-10). The board row carries the live gate activity for the card's status slot:
// k.gate = { kind, state: 'running'|'queued', elapsedSec } from the machine queue's lanes (lib/pulseRuns.js
// gateLanes(), passed in as the `gateLanes` option), only on the row a gate runs or waits for.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard') as {
  board: (q: unknown, o?: Record<string, unknown>) => { columns: Record<string, Array<Record<string, unknown>>> };
};

const NOW = Date.parse('2026-12-18T12:00:00Z');
const started = '2026-12-18T11:00:00Z';

const queue = {
  tasks: [
    { id: 'G-1', title: 'one', status: 'running', class: 'K', started, owned_files: ['a.js'] },
    { id: 'G-2', title: 'two', status: 'running', class: 'K', started, owned_files: ['b.js'] },
    { id: 'G-3', title: 'three', status: 'review', class: 'K', started, delivered: started, owned_files: ['c.js'] },
  ],
};

const rows = (gateLanes: unknown) => {
  const t = T.board(queue, { now: NOW, gateLanes });
  return Object.fromEntries(Object.values(t.columns).flat().map((k) => [k.id as string, k]));
};

describe('board row gate activity (UXD-2B)', () => {
  it('a running quick gate on one task: gate.kind quick and a whole elapsedSec on that row only', () => {
    const r = rows({
      enabled: true,
      lanes: [{ name: 'gates', slots: 1, holders: [{ slot: 1, kind: 'quick', track: 'G-1', ageSec: 100.4, ageMin: 2 }], waiters: [] }],
    });
    expect(r['G-1'].gate).toEqual({ kind: 'quick', state: 'running', elapsedSec: 100 });
    expect(Number.isInteger((r['G-1'].gate as { elapsedSec: number }).elapsedSec)).toBe(true);
    expect('gate' in r['G-2']).toBe(false);
    expect('gate' in r['G-3']).toBe(false);
  });

  it('a waiting gate is state queued (the card text "waits for a quick gate slot"); running wins over waiting', () => {
    const r = rows({
      enabled: true,
      lanes: [
        { name: 'gates', slots: 1, holders: [{ kind: 'full', track: 'G-3', ageSec: 30 }], waiters: [{ position: 1, kind: 'quick', track: 'G-2', waitSec: 42 }] },
        { name: 'receive', slots: 1, holders: [], waiters: [{ position: 1, kind: 'quick', track: 'G-3', waitSec: 5 }] },
      ],
    });
    expect(r['G-2'].gate).toEqual({ kind: 'quick', state: 'queued', elapsedSec: 42 });
    expect(r['G-3'].gate).toEqual({ kind: 'full', state: 'running', elapsedSec: 30 });
    expect('gate' in r['G-1']).toBe(false);
  });

  it('no field without lanes, with the queue off, or for a heavy run', () => {
    for (const gl of [null, { enabled: false, lanes: [] }, { enabled: true, lanes: [{ name: 'gates', holders: [{ kind: 'heavy', track: 'G-1', ageSec: 9 }], waiters: [] }] }]) {
      const r = rows(gl);
      for (const id of ['G-1', 'G-2', 'G-3']) expect('gate' in r[id]).toBe(false);
    }
  });
});

// BOARD-GATE-LANES-2 (review 18.12 #2 H2): the server's state cache (queue-board/data/state.mjs) read the lanes only on a
// full build, after the cache check, so a gate that started or ended showed up to 10 minutes late. The lanes are now read
// on every poll and part of the cache key (who runs or waits, and the whole minute), and never in demo mode.
describe('board state: live gate lanes (BOARD-GATE-LANES-2)', () => {
  let root = '';
  let file = '';
  const saved: Record<string, string | undefined> = {};
  const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-gate-lanes-'));
    file = path.join(root, 'queue.json');
    fs.writeFileSync(file, JSON.stringify(queue));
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

  /** A ctx with the paths and cheap stand-ins (every other builder answers null); gateLanesNow is the machine queue. */
  function fakeCtx(lanes: () => unknown, demoOn = false) {
    const known: Record<string, unknown> = {
      CONFIG: {}, FEATURES: {}, MAIN_TREE: root, ROOT: root, BASE: 'main', TITLE: 'test', MASCOT_MODE: 'off',
      MASCOT_FILE: path.join(root, 'none.json'), FILE: file, FOLDER: root, demoOn, BRANCH_PREFIX: 'queue/',
      now: () => NOW,
      uncommitted: () => ({ time: 1, uncommitted: [], sincePush: [], pushedHead: null, error: false }),
      findLogo: () => null, isFile: () => false, updateNotice: () => null, baseHealthNow: () => null, pushBatchNow: () => null,
      timeLogRows: () => ({ events: [], gates: [] }), usage: () => [], branchFor: (o: { id: string }) => `queue/${o.id}`,
      silentNow: () => [], spinningNow: () => [], reviewsNow: () => [], withoutAgentNow: () => [], approvalNow: () => [],
      toolTroubleNow: () => [], boardForecast: () => null,
      queueMjs: () => Promise.resolve({ ok: false, out: '' }),
      gateLanesNow: lanes,
    };
    return new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) });
  }
  const gateOf = (st: { data: { columns: Record<string, Array<Record<string, unknown>>> } }, id: string) =>
    Object.values(st.data.columns).flat().find((k) => k.id === id)?.gate;
  const running = (track: string, ageSec: number) => ({
    enabled: true,
    lanes: [{ name: 'gates', slots: 1, holders: [{ slot: 1, kind: 'quick', track, ageSec }], waiters: [] }],
  });

  it('a gate that starts, moves to another task or ends shows on the next poll, not after the 10-minute step', async () => {
    const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
    let gl: unknown = { enabled: true, lanes: [] };
    const s = stateData(fakeCtx(() => gl));
    expect(gateOf(s.state(), 'G-1')).toBeUndefined();
    gl = running('G-1', 30);
    expect(gateOf(s.state(), 'G-1')).toEqual({ kind: 'quick', state: 'running', elapsedSec: 30 });
    gl = running('G-2', 5);
    const moved = s.state();
    expect(gateOf(moved, 'G-1')).toBeUndefined();
    expect(gateOf(moved, 'G-2')).toEqual({ kind: 'quick', state: 'running', elapsedSec: 5 });
    // Seconds within the same minute keep the cache (a gate does not rebuild the board on every poll); a new minute does not.
    gl = running('G-2', 40);
    expect(s.state()).toBe(moved);
    gl = running('G-2', 65);
    expect(gateOf(s.state(), 'G-2')).toEqual({ kind: 'quick', state: 'running', elapsedSec: 65 });
    gl = { enabled: true, lanes: [] };
    expect(gateOf(s.state(), 'G-2')).toBeUndefined();
  });

  // TEST-PROD-BUGS-1 (audit 18.12 2A.3): the real gateLanes (state.mjs calls it on every poll) reads the config fresh, so
  // `gateQueue.enabled` set while the board runs takes effect on the next poll, not after a restart.
  it('pulseRuns.gateLanes follows a gateQueue.enabled change in queue.config.json on the next read', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const PR = require(path.join(ORCH, 'lib', 'pulseRuns.js'));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const QC = require(path.join(ORCH, 'lib', 'queueConfig.js'));
    const cfgFile = path.join(root, 'queue.config.json');
    const env = process.env.QUEUE_GATE_QUEUE;
    delete process.env.QUEUE_GATE_QUEUE; // the env switch wins over the file; this case is about the file
    try {
      fs.writeFileSync(cfgFile, '{"gateQueue":{"enabled":true}}\n');
      expect(QC.config({ fresh: true }).gateQueue?.enabled).toBe(true); // the cached config a running board holds
      fs.writeFileSync(cfgFile, '{"gateQueue":{"enabled":false}}\n');
      expect(PR.gateLanes()).toEqual({ enabled: false, lanes: [], lock: null });
      fs.writeFileSync(cfgFile, '{"gateQueue":{"enabled":true}}\n');
      expect(PR.gateLanes().enabled).toBe(true);
    } finally {
      if (env == null) delete process.env.QUEUE_GATE_QUEUE;
      else process.env.QUEUE_GATE_QUEUE = env;
      fs.writeFileSync(cfgFile, '{}\n');
      QC.config({ fresh: true });
    }
  });

  it('demo mode never reads the machine queue and shows no gate', async () => {
    const { stateData } = await import(path.join(ORCH, 'queue-board', 'data', 'state.mjs'));
    let reads = 0;
    const s = stateData(fakeCtx(() => {
      reads += 1;
      return running('G-1', 30);
    }, true));
    expect(gateOf(s.state(), 'G-1')).toBeUndefined();
    expect(reads).toBe(0);
  });
});

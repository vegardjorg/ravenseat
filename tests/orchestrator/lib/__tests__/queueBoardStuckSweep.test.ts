// =============================================================
// queueBoardStuckSweep.test.ts: the stuck sweep's surfaces outside the sweep itself (JAM-9c):
// - the board's status line shows the pulse watchdog (lib/stuckPiggyback.js boardLine through
//   queue-board/data/state.mjs stuckPulse and board/api.js stuckPulseText) for a started rescue or away loop, and nothing
//   while the pulse runs or when no loop was started;
// - the line reads the real <dataFolder>/stuck-sweep.json and the loops' files, cheaply (well under 200 ms).
// That `orchestrator pulse` runs the full sweep is tested through the command: __tests__/pulseSelf.e2e.test.ts.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PB = require('../../../../plugin/scripts/orchestrator/lib/stuckPiggyback.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const RP = require('../../../../plugin/scripts/orchestrator/lib/rescuePulse.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const OW = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const apiJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'api.js'), 'utf8');
const stateMjs = fs.readFileSync(path.join(ORCH, 'queue-board', 'data', 'state.mjs'), 'utf8');

/** One top-level function of a browser script, as a callable (the board scripts have no exports). */
function fnOf(src: string, name: string): (...args: unknown[]) => unknown {
  const m = src.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'));
  if (!m) throw new Error(`${name} not found`);
  return new Function(`${m[0]}\nreturn ${name};`)() as (...args: unknown[]) => unknown;
}

const NOW = Date.parse('2026-12-10T12:00:00Z');
const HOUR = 3_600_000;

describe('the board status line: pulse watchdog', () => {
  let folder = '';
  beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-board-'));
  });
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

  const heartbeat = (ms: number) =>
    fs.writeFileSync(path.join(folder, 'stuck-sweep.json'), JSON.stringify({ heartbeat: new Date(NOW - ms).toISOString() }));

  const STOPPED = 'Pulse stopped: the pulse has not run for 3 h; the next ravenseat orchestrator pulse does the check itself';
  const rescueOn = () => RP.markOn(folder, { until: new Date(NOW + 4 * HOUR).toISOString(), everyMin: 5, now: NOW - 6 * HOUR });

  it('no loop was started: a stale heartbeat on disk gives no line (PULSE-SELF-1)', () => {
    heartbeat(3 * HOUR);
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
  });

  it('criterion 3: a started rescue loop that stopped is reported, and not once it is turned off', () => {
    heartbeat(3 * HOUR);
    rescueOn();
    expect(PB.boardLine(folder, { now: NOW })).toBe(STOPPED);
    RP.markOff(folder, { now: NOW });
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
  });

  it('a started away loop that stopped is reported, and not once it has ended; the next tests keep a rescue loop on', () => {
    heartbeat(3 * HOUR);
    const { state } = OW.awayLoopTick(null, { until: NOW + 2 * HOUR, now: NOW - 6 * HOUR });
    OW.writeAwayLoop(folder, state);
    expect(PB.boardLine(folder, { now: NOW })).toBe(STOPPED);
    OW.writeAwayLoop(folder, { ...state, ended: { at: new Date(NOW).toISOString(), why: 'the owner is back' } });
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
    rescueOn();
    expect(PB.boardLine(folder, { now: NOW })).toBe(STOPPED);
  });

  it('a fresh heartbeat or no folder: no line; a broken heartbeat file counts from the start of the loop', () => {
    heartbeat(5 * 60_000);
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
    fs.writeFileSync(path.join(folder, 'stuck-sweep.json'), '{not json');
    expect(PB.boardLine(folder, { now: NOW })).toMatch(/has not run for 6 h/);
    expect(PB.boardLine(path.join(folder, 'missing'), { now: NOW })).toBe(null);
  });

  it('follows stuck.pulseEveryMin from the config', () => {
    heartbeat(50 * 60_000);
    expect(PB.boardLine(folder, { now: NOW })).toBe(null); // default: stale after 2 x 30 min
    expect(PB.boardLine(folder, { now: NOW, cfg: { stuck: { pulseEveryMin: 10 } } })).toMatch(/^Pulse stopped: the pulse has not run for 50 min/);
  });

  it('is cheap: three small file reads, well under 200 ms', () => {
    heartbeat(3 * HOUR);
    const t = performance.now();
    for (let i = 0; i < 20; i++) PB.boardLine(folder, { now: NOW });
    expect((performance.now() - t) / 20).toBeLessThan(200);
  });

  it('the status line appends it after the other parts, and nothing while the pulse runs', () => {
    const text = fnOf(apiJs, 'stuckPulseText');
    expect(text('Pulse stopped: the pulse has not run for 3 h; x')).toBe(' · Pulse stopped: the pulse has not run for 3 h; x');
    expect(text(null)).toBe('');
    expect(text(undefined)).toBe('');
    expect(text('')).toBe('');
    expect(apiJs).toMatch(/limitHintText\(t\.data\?\.limitHint\) \+\s*stuckPulseText\(t\.data\?\.stuckPulse\);/);
  });

  it('the server state carries it, and it is part of the cache key so the line follows the clock', () => {
    expect(stateMjs).toMatch(/const stuckPulse = PB\.boardLine\(ctx\.FOLDER, \{ cfg: fresh \}\);/);
    expect(stateMjs).toMatch(/const baseKey = JSON\.stringify\(\[[^\]]*\bstuckPulse\]\)/);
    expect(stateMjs).toMatch(/^\s+stuckPulse,$/m);
  });
});


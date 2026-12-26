// =============================================================
// queueBoardStuckSweep.test.ts: the stuck sweep's surfaces outside the sweep itself (JAM-9c):
// - the board's status line shows a started rescue or away loop that stopped (lib/stuckPiggyback.js boardLine through
//   queue-board/data/state.mjs stuckPulse and board/api.js stuckPulseText), and nothing while it runs or when no loop was
//   started. The loop is judged by its own last tick, not by the heartbeat every orchestrator pulse writes;
// - the line reads the real <dataFolder>/stuck-sweep.json and the loops' files, cheaply (well under 200 ms).
// That `orchestrator pulse` runs the full sweep is tested through the command: __tests__/pulseHungFlow.test.ts.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('the board status line: a started loop that stopped', () => {
  let folder = '';
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-board-'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  const heartbeat = (ms: number) =>
    fs.writeFileSync(path.join(folder, 'stuck-sweep.json'), JSON.stringify({ heartbeat: new Date(NOW - ms).toISOString() }));
  const END = NOW + 4 * HOUR;
  const rescueOn = (until = END) => RP.markOn(folder, { until: new Date(until).toISOString(), everyMin: 5, now: NOW - 6 * HOUR });
  /** One tick of a loop with this end, as `pulse-check --until` records it. */
  const tick = (ms: number, until = END) => {
    const { state } = OW.awayLoopTick(OW.readAwayLoop(folder), { until, now: NOW - ms });
    OW.writeAwayLoop(folder, state);
    return state;
  };
  const line = (more: object = {}) => PB.boardLine(folder, { now: NOW, ...more });

  const RESCUE = 'Pulse stopped: the rescue loop has not run for 3 h; ravenseat orchestrator pulse does its check, and ravenseat rescue off clears this line';
  const AWAY = 'Pulse stopped: the away loop has not run for 3 h; ravenseat orchestrator pulse does its check, and your next chat message clears this line';

  it('no loop was started: a stale heartbeat on disk gives no line (PULSE-SELF-1)', () => {
    heartbeat(3 * HOUR);
    expect(line()).toBe(null);
  });

  it('criterion 3: a rescue loop that stopped is reported while the orchestrator pulse keeps the heartbeat fresh', () => {
    rescueOn();
    tick(3 * HOUR);
    heartbeat(MIN);
    expect(line()).toBe(RESCUE);
    // A pulse after the loop's end time does not hide it either.
    expect(line({ now: END + HOUR })).toMatch(/^Pulse stopped: the rescue loop has not run for 8 h/);
    tick(5 * MIN);
    expect(line()).toBe(null);
  });

  it('a rescue loop that never ticked counts from its start; turned off, no line', () => {
    rescueOn();
    heartbeat(MIN);
    expect(line()).toMatch(/^Pulse stopped: the rescue loop has not run for 6 h/);
    RP.markOff(folder, { now: NOW });
    expect(line()).toBe(null);
  });

  it('a rescue loop its own tick ended is no stopped loop, though its marker was never turned off', () => {
    rescueOn(NOW - HOUR);
    tick(5 * HOUR, NOW - HOUR);
    heartbeat(3 * HOUR);
    expect(line()).toMatch(/^Pulse stopped: the rescue loop/);
    // The tick after the end time ends the loop (LOOP END); only the away state says so.
    expect(tick(30 * MIN, NOW - HOUR).ended).toBeTruthy();
    expect(RP.readMemory(folder).loop.off_at).toBeUndefined();
    expect(line()).toBe(null);
  });

  it('a rescue loop that ended is no stopped loop after an away loop with another end took over the tick file', () => {
    rescueOn(NOW - 2 * HOUR);
    tick(3 * HOUR, NOW - 2 * HOUR);
    expect(tick(HOUR, NOW - 2 * HOUR).ended).toBeTruthy();
    expect(tick(5 * MIN).ended).toBeFalsy();
    heartbeat(MIN);
    expect(line()).toBe(null);
  });

  // The two loops share one tick file, so the rescue loop's own ticks are lost while the away loop writes it.
  it('both loops running with different ends: the rescue loop counts from its start, and only until its end', () => {
    rescueOn();
    tick(2 * MIN);
    tick(MIN, END + HOUR);
    heartbeat(MIN);
    expect(line()).toMatch(/^Pulse stopped: the rescue loop has not run for 6 h/);
    tick(NOW - END, END + HOUR);
    heartbeat(NOW - END);
    expect(line({ now: END + MIN })).toBe(null);
  });

  it('an away loop that stopped is reported with a fresh heartbeat, and not once it has ended', () => {
    const state = tick(3 * HOUR);
    heartbeat(MIN);
    expect(line()).toBe(AWAY);
    OW.writeAwayLoop(folder, { ...state, ended: { at: new Date(NOW).toISOString(), why: 'the owner is back' } });
    expect(line()).toBe(null);
  });

  it('a loop that ticks while its sweep keeps failing is reported by the last sweep that succeeded', () => {
    rescueOn();
    tick(MIN);
    heartbeat(3 * HOUR);
    expect(line()).toBe('Pulse stopped: the full sweep of the rescue loop has not succeeded for 3 h; ravenseat orchestrator pulse prints why');
    heartbeat(MIN);
    expect(line()).toBe(null);
  });

  it('a broken heartbeat file or no folder never throws', () => {
    rescueOn();
    tick(3 * HOUR);
    fs.writeFileSync(path.join(folder, 'stuck-sweep.json'), '{not json');
    expect(line()).toBe(RESCUE);
    expect(PB.boardLine(path.join(folder, 'missing'), { now: NOW })).toBe(null);
  });

  it('follows stuck.pulseEveryMin from the config', () => {
    rescueOn();
    tick(50 * MIN);
    heartbeat(MIN);
    expect(line()).toBe(null); // default: stale after 2 x 30 min
    expect(line({ cfg: { stuck: { pulseEveryMin: 10 } } })).toMatch(/^Pulse stopped: the rescue loop has not run for 50 min/);
  });

  it('is cheap: three small file reads, well under 200 ms', () => {
    rescueOn();
    heartbeat(3 * HOUR);
    const t = performance.now();
    for (let i = 0; i < 20; i++) line();
    expect((performance.now() - t) / 20).toBeLessThan(200);
  });

  it('the status line appends it after the other parts, and nothing while the pulse runs', () => {
    const text = fnOf(apiJs, 'stuckPulseText');
    expect(text('Pulse stopped: x')).toBe(' · Pulse stopped: x');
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

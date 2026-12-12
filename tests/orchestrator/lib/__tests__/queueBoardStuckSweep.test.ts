// =============================================================
// queueBoardStuckSweep.test.ts: the stuck sweep's surfaces outside the sweep itself (JAM-9c):
// - the board's status line shows the pulse watchdog (lib/stuckPiggyback.js boardLine through
//   queue-board/data/state.mjs stuckPulse and board/api.js stuckPulseText), and nothing while the pulse runs;
// - the line reads the real <dataFolder>/stuck-sweep.json, cheaply (one small file read, well under 200 ms);
// - the orchestrator pulse (cli/orchestrator.mjs) runs the throttled piggyback.
// =============================================================
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PB = require('../../../../plugin/scripts/orchestrator/lib/stuckPiggyback.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const apiJs = fs.readFileSync(path.join(ORCH, 'queue-board', 'board', 'api.js'), 'utf8');
const stateMjs = fs.readFileSync(path.join(ORCH, 'queue-board', 'data', 'state.mjs'), 'utf8');
const orchestratorMjs = fs.readFileSync(path.join(ORCH, 'cli', 'orchestrator.mjs'), 'utf8');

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

  it('a stale heartbeat on disk gives the line with the command that starts the pulse again', () => {
    heartbeat(3 * HOUR);
    expect(PB.boardLine(folder, { now: NOW })).toBe(
      'Pulse stopped: the pulse has not run for 3 h; start the recurring check again (ravenseat pulse-check)',
    );
  });

  it('a fresh heartbeat, no file, or a broken file: no line', () => {
    heartbeat(5 * 60_000);
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
    fs.writeFileSync(path.join(folder, 'stuck-sweep.json'), '{not json');
    expect(PB.boardLine(folder, { now: NOW })).toBe(null);
    expect(PB.boardLine(path.join(folder, 'missing'), { now: NOW })).toBe(null);
  });

  it('follows stuck.pulseEveryMin from the config', () => {
    heartbeat(50 * 60_000);
    expect(PB.boardLine(folder, { now: NOW })).toBe(null); // default: stale after 2 x 30 min
    expect(PB.boardLine(folder, { now: NOW, cfg: { stuck: { pulseEveryMin: 10 } } })).toMatch(/^Pulse stopped: the pulse has not run for 50 min/);
  });

  it('is cheap: one small file read, well under 200 ms', () => {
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

describe('the orchestrator pulse runs the throttled piggyback', () => {
  it('imports and calls stuckPiggyback in the pulse branch', () => {
    expect(orchestratorMjs).toMatch(/import \{ stuckPiggyback \} from '\.\/pulseCheck\.mjs';/);
    const pulse = orchestratorMjs.slice(orchestratorMjs.indexOf("if (under === 'pulse')"), orchestratorMjs.indexOf("} else if (under === 'stop')"));
    expect(pulse).toMatch(/^\s+stuckPiggyback\(\);$/m);
  });
});

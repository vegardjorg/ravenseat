// =============================================================
// sleepGap.test.ts: a stretch where nothing wrote is named as sleep (SLEEP-GAP-1, lib/sleepGap.js): the line, the
// heartbeat that went on, the time left out of the stuck and silent limits, and the battery warning with injected
// readings. No process is started and no real power reading is made.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
type Any = any;
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const SG = require(`${LIB}/sleepGap.js`) as Any;
const GQ = require(`${LIB}/gateQueue.js`) as Any;
const PB = require(`${LIB}/stuckPiggyback.js`) as Any;
const L = require(`${LIB}/queueLogic.js`) as Any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const MIN = 60_000;
// The measured night: nothing wrote from 05:32:13 to 07:14:26.
const START = Date.parse('2026-12-22T05:32:13Z');
const END = Date.parse('2026-12-22T07:14:26Z');
const NOW = END + 20_000;
const iso = (t: number) => new Date(t).toISOString();
const GAP = { start: iso(START), end: iso(END) };
const HOUR = 60 * MIN;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-gap-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const night = (more: Any = {}) => ({ memory: { sleep_seen_at: iso(START - 10 * MIN) }, now: NOW, marks: [START - MIN, START, END], quietMs: HOUR, ...more });

describe('criterion 1: nothing at all wrote', () => {
  it('gives one line with the start, the end and the length, and says it once', () => {
    const r = SG.check(night());
    expect(r.line).toMatch(/^SLEEP: nothing wrote from \d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d \(1 h 42 min\): the machine was probably asleep, not stuck\./);
    expect(r.line).toContain('plugin/docs/faq.md');
    expect(r.memory.sleep_gaps).toEqual([{ ...GAP, said: true }]);
    expect(SG.check(night({ memory: r.memory, now: NOW + 6 * MIN })).line).toBe(null);
  });

  it('a stretch that is still open ends at the command that finds it', () => {
    expect(SG.check(night({ marks: [START], now: END })).memory.sleep_gaps).toMatchObject([GAP]);
  });

  it('a late timer alone is enough, also for a stretch under the quiet limit', () => {
    const late = [{ start: iso(END - 20 * MIN), end: iso(END) }];
    const r = SG.check(night({ marks: [END - 20 * MIN, END], late }));
    expect(r.line).toMatch(/\(20 min\)/);
    // Under 15 min: no line, but the time is still no silence.
    const nap = SG.check(night({ quietMs: 3 * HOUR, marks: [END - 8 * MIN, END], late: [{ start: iso(END - 8 * MIN), end: iso(END) }] }));
    expect(nap.line).toBe(null);
    expect(SG.sleptIn(nap.memory, START, NOW)).toBe(8 * MIN);
  });

  it('say false notes the stretch and the next check says it', () => {
    const quiet = SG.check(night({ say: false }));
    expect(quiet.line).toBe(null);
    expect(SG.check(night({ memory: quiet.memory, now: NOW + MIN })).line).toMatch(/^SLEEP:/);
  });

  it('the real files: the data folder, the time log and the ledger, through the piggyback run', () => {
    const at = (name: string, t: number, text = '{}') => {
      fs.writeFileSync(path.join(dir, name), text);
      fs.utimesSync(path.join(dir, name), t / 1000, t / 1000);
    };
    at('queue.json', START);
    at('times.jsonl', END, `{"time":"${iso(START - 5 * MIN)}","event":"start"}\n{"time":"${iso(END)}","event":"stop"}\n`);
    const store: Any = { memory: { heartbeat: iso(START - 5 * MIN), piggyback_at: iso(START - 6 * MIN), sleep_seen_at: iso(START - 6 * MIN) } };
    const run = (now: number) =>
      PB.run({
        folder: dir,
        env: { QUEUE_GATE_QUEUE_DIR: path.join(dir, 'gate') },
        now,
        lock: null,
        read: () => store.memory,
        write: (_f: string, m: Any) => (store.memory = m),
        gather: () => ({ tasks: [{ id: 'A', status: 'running' }] }),
      });
    const lines = run(NOW).lines;
    // The pulse is no longer called stopped: it slept with the machine.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^SLEEP: .*\(1 h 42 min\)/);
    expect(run(NOW + 6 * MIN).lines).toEqual([]);
  });
});

describe('criterion 2: a heartbeat went on', () => {
  it('a mark inside the stretch, a heartbeat, a run or a transcript row, is no sleep', () => {
    expect(SG.check(night({ marks: [START, START + 50 * MIN, END] })).line).toBe(null);
    expect(SG.check(night({ more: () => [START + 50 * MIN] })).line).toBe(null);
    expect(SG.check(night({ late: [GAP], more: () => [START + 50 * MIN] })).line).toBe(null);
  });

  it('a live heartbeat that shows only its last beat went on, unless its own timer was late', () => {
    const beats = [{ started: START - HOUR, beat: END + 10_000 }];
    expect(SG.check(night({ beats })).line).toBe(null);
    expect(SG.check(night({ beats, late: [GAP] })).line).toMatch(/^SLEEP:/);
    // Not yet back after the sleep: its last beat is from before.
    expect(SG.check(night({ beats: [{ started: START - HOUR, beat: START }] })).line).toMatch(/^SLEEP:/);
  });

  it('no task was active, or no check before this one: silence is no sign of sleep', () => {
    expect(SG.check(night({ idle: true })).line).toBe(null);
    expect(SG.check(night({ memory: {} })).line).toBe(null);
  });

  it('the stuck line stays as it was', () => {
    const holder = { pid: 7, started: iso(START), stuckSec: 1200 };
    const today = 'STUCK: pid 7 is alive but has had no output and no child CPU for 102 min';
    expect(GQ.stuckReason(holder, null, { now: END })).toBe(today);
    expect(GQ.stuckReason(holder, { slept: [] }, { now: END })).toBe(today);
  });
});

describe('criterion 3: the time asleep does not count', () => {
  it('towards the no-progress limit of a run', () => {
    const holder = { pid: 7, started: iso(START - MIN), stuckSec: 1200 };
    expect(GQ.stuckReason(holder, { slept: [GAP] }, { now: END + 18 * MIN })).toBe(null);
    expect(GQ.stuckReason(holder, { slept: [GAP] }, { now: END + 24 * MIN })).toMatch(/no child CPU for 25 min/);
  });

  it('a slot holder notes its own late timer in progress.json and in the ledger', async () => {
    let now = START;
    const got = GQ.tryAcquire({ root: dir, slots: 1, who: { stuckSec: 1200 }, now });
    const p = GQ.startProgress(got.slot, { timer: false, now: () => now, cpuOf: async () => null });
    const b = GQ.startBeat(got.slot, { timer: false, watch: SG.watcher({ now: () => now, onGap: (g: Any) => SG.record(g, dir) }) });
    now += 30_000;
    await p.tick();
    b.tick();
    expect(SG.ledger(dir)).toEqual([]);
    now = END;
    await p.tick();
    b.tick();
    const slept = [{ start: iso(START + 30_000), end: iso(END) }];
    expect(GQ.readProgress(got.slot.dir).slept).toEqual(slept);
    expect(SG.ledger(dir)).toEqual(slept);
    GQ.release(got.slot);
  });

  it('towards the silent limit of a track', () => {
    const queue = { tasks: [{ id: 'A', status: 'running', branch: 'queue/A', started: iso(START - 5 * MIN) }] };
    const memory = { sleep_gaps: [GAP] };
    const silent = (now: number, more = {}) =>
      L.silentTracks(queue, { worktreeBranches: new Set(['queue/A']), limitMin: 20, now, sleptMs: (from: number, to: number) => SG.sleptIn(memory, from, to), ...more });
    expect(silent(END + 14 * MIN)).toEqual([]);
    expect(silent(END + 14 * MIN, { sleptMs: undefined })).toHaveLength(1);
    expect(silent(END + 16 * MIN)).toMatchObject([{ id: 'A', silent_ms: 21 * MIN }]);
  });

  it('overlapping stretches count once', () => {
    expect(SG.overlapMs([{ start: 0, end: 10 }, { start: 5, end: 20 }], 2, 15)).toBe(13);
  });
});

describe('failure path: the clock jumps backwards', () => {
  it('no stretch is reported', () => {
    expect(SG.check(night({ marks: [START, NOW + HOUR] })).line).toBe(null);
    expect(SG.check(night({ memory: { sleep_seen_at: iso(NOW + HOUR) } })).line).toBe(null);
    const seen: Any[] = [];
    let now = END;
    const watch = SG.watcher({ now: () => now, onGap: (g: Any) => seen.push(g) });
    now = START;
    expect(watch()).toBe(null);
    now = START + 30_000;
    expect(watch()).toBe(null);
    expect(seen).toEqual([]);
  });
});

describe('criterion 4: the battery warning', () => {
  const warn = (reading: Any, session = 's1', platform = 'win32') => SG.powerWarning({ session, dir, platform, read: () => reading });

  it('on battery with a sleep timer: one warning per session, with the fix', () => {
    const line = warn({ onBattery: true, sleepMin: 10 });
    expect(line).toMatch(/^WARNING: this laptop is on battery and goes to sleep after 10 min without use/);
    expect(line).toContain('Plug it in, or turn on PowerToys Awake');
    expect(warn({ onBattery: true, sleepMin: 10 })).toBe(null);
    expect(warn({ onBattery: true, sleepMin: 10 }, 's2')).toMatch(/^WARNING/);
    expect(warn({ onBattery: true, sleepMin: 10 })).toBe(null);
  });

  it('plugged in, no timer or unknown: none', () => {
    [{ onBattery: false, sleepMin: 10 }, { onBattery: true, sleepMin: 0 }, { onBattery: null, sleepMin: null }, { onBattery: true, sleepMin: null }, { onBattery: true, sleepMin: NaN }].forEach((r, i) =>
      expect(warn(r, `n${i}`)).toBe(null),
    );
  });

  it('failure path: a reading that fails or times out gives no warning and never throws', () => {
    const exec = () => {
      throw new Error('ETIMEDOUT');
    };
    for (const platform of ['win32', 'darwin', 'linux', 'sunos'])
      expect(SG.readPower({ platform, exec, readDir: exec, readFile: exec })).toEqual({ onBattery: null, sleepMin: null });
    expect(SG.powerWarning({ session: 'x', dir, read: exec })).toBe(null);
  });
});

describe('criterion 5: the power settings are only read', () => {
  const POWERCFG = [
    '      Maximum Possible Setting: 0xffffffff',
    '      Possible Settings units: sekunder',
    '    Current AC Power Setting Index: 0x00000000',
    '    Current DC Power Setting Index: 0x00000258',
  ].join('\r\n');
  const calls: string[][] = [];
  const fake = (answers: Record<string, string>) => (file: string, args: string[]) => {
    calls.push([file, ...args]);
    const key = Object.keys(answers).find((k) => [file, ...args].join(' ').includes(k));
    if (!key) throw new Error(`no answer for ${file} ${args.join(' ')}`);
    return answers[key];
  };

  it('Windows, macOS and Linux readings, each with a command that only reads', () => {
    const win = (status: string) => SG.readPower({ platform: 'win32', exec: fake({ '/query': POWERCFG, Win32_Battery: status }) });
    expect(win('1\r\n')).toEqual({ onBattery: true, sleepMin: 10 });
    expect(win('2\r\n')).toEqual({ onBattery: false, sleepMin: 10 });
    expect(win('')).toEqual({ onBattery: false, sleepMin: 10 });
    const mac = { custom: 'Battery Power:\n sleep                1\nAC Power:\n sleep                0\n', batt: "Now drawing from 'Battery Power'\n" };
    expect(SG.readPower({ platform: 'darwin', exec: fake(mac) })).toEqual({ onBattery: true, sleepMin: 1 });
    const linux = (status: string) =>
      SG.readPower({
        platform: 'linux',
        exec: fake({ 'battery-type': "'suspend'", 'battery-timeout': '900' }),
        readDir: () => ['AC', 'BAT0'],
        readFile: (f: string) => (f.endsWith('type') ? (f.includes('BAT0') ? 'Battery\n' : 'Mains\n') : `${status}\n`),
      });
    expect(linux('Discharging')).toEqual({ onBattery: true, sleepMin: 15 });
    expect(linux('Charging')).toEqual({ onBattery: false, sleepMin: null });
    for (const c of calls) expect(c.join(' ')).toMatch(/^(powercfg \/query |powershell\.exe .*Get-CimInstance |pmset -g |gsettings get )/);
  });
});

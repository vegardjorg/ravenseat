// =============================================================
// sleepGap.test.ts: a stretch the machine slept through is named as sleep, only with proof (SLEEP-GAP-1,
// lib/sleepGap.js): the line, the heartbeat that went on, the time left out of the stuck and silent limits, the system's
// record of sleep and the battery warning with injected readings. No process is started and no real reading is made.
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
const PR = require(`${LIB}/pulseRuns.js`) as Any;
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
// What the system's record says: it was awake, it slept, or nothing can be read.
const AWAKE = () => [];
const ASLEEP = () => [GAP];
const UNKNOWN = () => null;
/** A late timer of process 2 over the whole night, as the ledger holds it. */
const LATE = { ...GAP, pid: 2 };

/** The Windows event log as wevtutil prints it: seven decimals in the seconds, and the fields of the exit event. */
const event = (id: number, time: number, data: Record<string, unknown> = {}) =>
  `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='P'/><EventID>${id}</EventID>` +
  `<TimeCreated SystemTime='${iso(time).replace('Z', '1234Z')}'/></System><EventData>` +
  `${Object.entries(data).map(([k, v]) => `<Data Name='${k}'>${v}</Data>`).join('')}</EventData></Event>`;
const windows = (...events: string[]) => (from = START) => SG.osSleeps({ from, platform: 'win32', exec: () => events.join('\r\n') });

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-gap-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const night = (more: Any = {}) => ({ memory: { sleep_seen_at: iso(START - 10 * MIN) }, now: NOW, marks: [START - MIN, START, END], recorded: ASLEEP, ...more });

/** Piggyback runs on the real files of `dir`, with the memory kept here and the system's record injected. */
const at = (name: string, t: number, text = '{}') => {
  fs.writeFileSync(path.join(dir, name), text);
  fs.utimesSync(path.join(dir, name), t / 1000, t / 1000);
};
const piggyback = (memory: Any, sleep: Any, status = 'running') => {
  const store: Any = { memory };
  const run = (now: number): string[] =>
    PB.run({
      folder: dir,
      env: { QUEUE_GATE_QUEUE_DIR: path.join(dir, 'gate') },
      now,
      lock: null,
      read: () => store.memory,
      write: (_f: string, m: Any) => (store.memory = m),
      gather: () => ({ tasks: [{ id: 'A', status }] }),
      sleep,
    }).lines;
  /** The board's line for a rescue loop whose last tick is the memory's heartbeat (PULSE-SELF-1). */
  const stopped = (now: number): string | null =>
    PB.boardLine(dir, { now, read: () => store.memory, loops: () => [{ name: 'rescue', started: iso(0), ticked: store.memory.heartbeat, until: null, everyMin: 5 }] });
  return { store, run, stopped };
};
const withRecord = (recorded: Any) => (x: Any) => SG.checkFiles({ ...x, recorded });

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

  it('a recorded sleep starts at the last write of its first 5 min, and one that ends after now does not count', () => {
    const recorded = () => [{ start: START - 5 * MIN, end: START + 40 * MIN }, { start: END + MIN, end: NOW + HOUR }];
    const r = SG.check(night({ recorded }));
    expect(r.line).toMatch(/\(40 min\)/);
    expect(r.memory.sleep_gaps).toEqual([{ start: iso(START), end: iso(START + 40 * MIN), said: true }]);
  });

  it('no record that can be read: one line as information while a task is active, and nothing is taken off', () => {
    const quiet = (minutes: number, status?: string) => {
      const memory = { sleep_seen_at: iso(NOW - (minutes + 1) * MIN) };
      at('queue.json', NOW - minutes * MIN);
      const p = piggyback(memory, withRecord(UNKNOWN), status);
      const lines = p.run(NOW);
      expect(p.store.memory.sleep_gaps).toBeUndefined();
      expect(p.run(NOW + 6 * MIN)).toEqual([]);
      return lines;
    };
    expect(quiet(102)).toEqual([expect.stringMatching(/^QUIET: the queue wrote nothing from .* \(1 h 42 min\): the machine may have slept\./)]);
    // Nothing active, or not longer than the pulse interval (30 min): silence is normal.
    expect(quiet(102, 'waiting')).toEqual([]);
    expect(quiet(29)).toEqual([]);
    // The pulse says the same line (noteSleep, on the real stuck-sweep.json).
    at('stuck-sweep.json', NOW - 103 * MIN, JSON.stringify({ sleep_seen_at: iso(NOW - 103 * MIN) }));
    at('queue.json', NOW - 102 * MIN);
    const env = { QUEUE_GATE_QUEUE_DIR: path.join(dir, 'gate') };
    const line = PB.noteSleep({ folder: dir, env, now: NOW, lock: null, tasks: [{ id: 'A', status: 'running' }], checkFiles: withRecord(UNKNOWN) });
    expect(line).toMatch(/^QUIET: .* \(1 h 42 min\)/);
  });

  it('with no record a late timer is enough, also for a stretch under the quiet limit', () => {
    const late = [{ start: iso(END - 20 * MIN), end: iso(END), pid: 2 }];
    const r = SG.check(night({ marks: [END - 20 * MIN, END], late, recorded: UNKNOWN }));
    expect(r.line).toMatch(/\(20 min\)/);
    // Under 15 min: no line, but the time is still no silence.
    const nap = SG.check(night({ recorded: UNKNOWN, marks: [END - 8 * MIN, END], late: [{ start: iso(END - 8 * MIN), end: iso(END), pid: 2 }] }));
    expect(nap.line).toBe(null);
    expect(SG.sleptIn(nap.memory, START, NOW)).toBe(8 * MIN);
  });

  it('say false notes the stretch and the next check says it', () => {
    const quiet = SG.check(night({ say: false }));
    expect(quiet.line).toBe(null);
    expect(SG.check(night({ memory: quiet.memory, now: NOW + MIN })).line).toMatch(/^SLEEP:/);
  });

  it('the real files: the data folder, the time log and the ledger, through the piggyback run', () => {
    at('queue.json', START);
    at('times.jsonl', END, `{"time":"${iso(START - 5 * MIN)}","event":"start"}\n{"time":"${iso(END)}","event":"stop"}\n`);
    const memory = { heartbeat: iso(START - 5 * MIN), piggyback_at: iso(START - 6 * MIN), sleep_seen_at: iso(START - 6 * MIN) };
    const { run, stopped } = piggyback(memory, withRecord(ASLEEP));
    expect(stopped(NOW)).toMatch(/^Pulse stopped/);
    const lines = run(NOW);
    // The pulse is no longer called stopped: it slept with the machine.
    expect(stopped(NOW)).toBe(null);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^SLEEP: .*\(1 h 42 min\)/);
    expect(run(NOW + 6 * MIN)).toEqual([]);
    // With no record to read the ledger is the proof.
    SG.record({ start: START, end: END }, path.join(dir, 'gate'));
    fs.utimesSync(path.join(dir, 'gate'), END / 1000, END / 1000); // the real clock is another day
    expect(piggyback(memory, withRecord(UNKNOWN)).run(NOW)).toEqual(lines);
  });

  it('a standby that is not over in the log yet is judged at the next check, not as awake', () => {
    const waking = SG.check(night({ now: END, late: [LATE], recorded: windows(event(506, START)) }));
    expect(waking.memory.sleep_gaps).toBeUndefined();
    const next = SG.check(night({ memory: waking.memory, late: [LATE], recorded: windows(event(507, END, { SleepEntered: true }), event(506, START)) }));
    expect(next.memory.sleep_gaps).toMatchObject([GAP]);
    // A standby that never got an end (a crash) and writes after it: judged, and no proof.
    const crash = SG.check(night({ marks: [START, START + 50 * MIN, END], recorded: windows(event(506, START)) }));
    expect(crash.memory).toEqual({ sleep_seen_at: iso(NOW) });
  });
});

describe('criterion 2: a heartbeat went on', () => {
  it('silence on a machine that was awake is no sleep, with or without a mark inside', () => {
    expect(SG.check(night({ recorded: AWAKE })).line).toBe(null);
    expect(SG.check(night({ recorded: AWAKE, marks: [START, START + 50 * MIN, END] })).line).toBe(null);
    // A late timer while another process wrote was only a busy process.
    expect(SG.check(night({ recorded: UNKNOWN, late: [LATE], marks: [START, START + 50 * MIN, END] })).memory.sleep_gaps).toBeUndefined();
  });

  it('the system record alone decides when it can be read: a late timer adds nothing', () => {
    expect(SG.check(night({ recorded: AWAKE, late: [LATE] })).memory.sleep_gaps).toBeUndefined();
  });

  it('standby with writes 3 h in: the machine ran, so none of it is sleep', () => {
    const exit = event(507, START + 10 * HOUR, { SleepEntered: true, SleepDurationInUs: 9 * HOUR * 1000 });
    const standby = (marks: number[]) => SG.check(night({ now: START + 10 * HOUR + MIN, marks, recorded: windows(exit, event(506, START)) })).memory.sleep_gaps;
    expect(standby([START, START + 3 * HOUR])).toBeUndefined();
    // A write in the first 5 min is the machine on its way to sleep, and never more than the recorded duration.
    expect(standby([START + 4 * MIN])).toMatchObject([{ start: iso(START + 4 * MIN), end: iso(START + 9 * HOUR + 4 * MIN) }]);
  });

  it('screen off and awake (SleepEntered=false) with a hung track: the limits come as without the sleep check', () => {
    at('queue.json', START);
    const memory = { heartbeat: iso(START - MIN), sleep_seen_at: iso(START - MIN) };
    const plain = piggyback(memory, (x: Any) => ({ memory: x.memory, line: null }));
    const without = plain.run(NOW);
    expect(plain.stopped(NOW)).toMatch(/^Pulse stopped/);
    for (const data of [{ SleepEntered: false, AudioPlaying: true }, {}, { SleepEntered: true, SleepDurationInUs: '' }]) {
      const p = piggyback(memory, withRecord(windows(event(507, END, data), event(506, START))));
      expect(p.run(NOW)).toEqual(without);
      expect(p.stopped(NOW)).toBe(plain.stopped(NOW));
      expect(p.store.memory.sleep_gaps).toBeUndefined();
    }
  });

  it('one paused gate process while `ravenseat wait` beats on: no sleep', () => {
    const wait = { pid: 1, started: START - HOUR, beat: END + 10_000 };
    const gate = { pid: 2, started: START - HOUR, beat: END };
    const gaps = (late: Any[], beats: Any[] = [wait, gate]) => SG.check(night({ recorded: UNKNOWN, beats, late })).memory.sleep_gaps;
    expect(gaps([LATE])).toBeUndefined();
    expect(gaps([LATE, { ...GAP, pid: 1 }])).toMatchObject([GAP]);
    // Another process that started inside the stretch, and a row that does not say whose it is.
    expect(gaps([LATE], [gate, { pid: 3, started: START + 50 * MIN, beat: END }])).toBeUndefined();
    expect(gaps([GAP], [])).toBeUndefined();
    // Its own slot is as stuck as without the sleep check: the note of a late timer in the slot is no proof.
    const holder = { pid: 2, started: iso(START), stuckSec: 1200 };
    expect(GQ.stuckReason(holder, { slept: [GAP] }, { now: END, slept: () => [] })).toMatch(/for 102 min/);
  });

  it('a hung track and a dead pulse on a machine that is awake: Pulse stopped and SILENT come as without the sleep check', () => {
    const t0 = Date.parse('2026-12-22T12:00:00Z');
    const queue = { tasks: [{ id: 'A', status: 'running', branch: 'queue/A', started: iso(t0 - 5 * MIN) }] };
    const silent = (now: number, more = {}) => L.silentTracks(queue, { worktreeBranches: new Set(['queue/A']), limitMin: 20, now, ...more });
    for (const recorded of [AWAKE, UNKNOWN]) {
      at('queue.json', t0 - 5 * MIN);
      const memory = { heartbeat: iso(t0 - 50 * MIN), sleep_seen_at: iso(t0 - 5 * MIN) };
      const now = piggyback(memory, withRecord(recorded));
      const without = piggyback(memory, (x: Any) => ({ memory: x.memory, line: null }));
      for (const h of [0, 2, 4]) {
        const t = t0 + h * HOUR;
        const lines = without.run(t);
        expect(now.run(t).filter((l) => !l.startsWith('QUIET: '))).toEqual(lines);
        expect(!!without.stopped(t)).toBe(h > 0);
        expect(now.stopped(t)).toBe(without.stopped(t));
        expect(silent(t, { sleptMs: (from: number, to: number) => SG.sleptIn(now.store.memory, from, to) })).toEqual(silent(t));
      }
    }
  });

  it('a stretch that was judged is not judged again, and the system is asked once per stretch', () => {
    let asked = 0;
    const recorded = () => (asked++, null);
    const first = SG.check(night({ recorded, late: [LATE], marks: [START, START + 50 * MIN, END] }));
    expect(asked).toBe(1);
    // The mark that spoke against it is gone (written over): still no sleep, and no new question.
    const again = SG.check(night({ recorded, late: [LATE], marks: [START, END], memory: first.memory, now: NOW + 6 * MIN }));
    expect(again.memory.sleep_gaps).toBeUndefined();
    expect(asked).toBe(1);
  });

  it('a live heartbeat that shows only its last beat went on, unless its own timer was late', () => {
    const beats = [{ pid: 2, started: START - HOUR, beat: END + 10_000 }];
    expect(SG.check(night({ beats })).line).toBe(null);
    expect(SG.check(night({ beats, late: [LATE] })).line).toMatch(/^SLEEP:/);
    // Not yet back after the sleep: its last beat is from before.
    expect(SG.check(night({ beats: [{ pid: 2, started: START - HOUR, beat: START }] })).line).toMatch(/^SLEEP:/);
  });

  it('no check before this one: the file times do not show a quiet stretch', () => {
    expect(SG.check(night({ memory: {} })).line).toBe(null);
  });

  it('the stuck line stays as it was', () => {
    const holder = { pid: 7, started: iso(START), stuckSec: 1200 };
    const today = 'STUCK: pid 7 is alive but has had no output and no child CPU for 102 min';
    expect(GQ.stuckReason(holder, null, { now: END })).toBe(today);
    expect(GQ.stuckReason(holder, null, { now: END, slept: () => [] })).toBe(today);
  });
});

describe('criterion 3: the time asleep does not count', () => {
  it('towards the no-progress limit of a run', () => {
    const holder = { pid: 7, started: iso(START - MIN), stuckSec: 1200 };
    const slept = () => [GAP];
    expect(GQ.stuckReason(holder, null, { now: END + 18 * MIN, slept })).toBe(null);
    expect(GQ.stuckReason(holder, null, { now: END + 24 * MIN, slept })).toMatch(/no child CPU for 25 min/);
  });

  it('towards the no-output limit of a wait-mode run, already in the piggyback run that finds the sleep', () => {
    const now = Date.now();
    const slept = { start: now - 103 * MIN, end: now - MIN };
    fs.mkdirSync(path.join(dir, 'runs'));
    // Running: this process's own pid and start time (lib/pidIdentity.js holderAlive).
    const startedAt = iso(now - process.uptime() * 1000);
    at('runs/receive-aaa111.json', slept.start, JSON.stringify({ id: 'receive-aaa111', command: 'receive', args: ['A-1'], what: 'ravenseat receive A-1', startedAt }));
    at('runs/receive-aaa111.pid', slept.start, String(process.pid));
    const run = (recorded: Any) => {
      at('stuck-sweep.json', slept.start, JSON.stringify({ sleep_seen_at: iso(slept.start - MIN) }));
      return PB.run({
        folder: dir,
        env: { QUEUE_GATE_QUEUE_DIR: path.join(dir, 'gate') },
        now,
        lock: null,
        gather: () => ({ runs: PR.runFacts(dir, now) }),
        sleep: withRecord(recorded),
      }).lines;
    };
    expect(run(AWAKE)).toEqual([expect.stringMatching(/^STUCK SWEEP: 1 stuck state/)]);
    expect(run(() => [slept])).toEqual([expect.stringMatching(/^SLEEP: .*\(1 h 42 min\)/)]);
    expect(PR.runFacts(dir, now)).toMatchObject([{ id: 'receive-aaa111', quietMs: MIN }]);
  });

  it('towards GONE only for a launched track: a session that ended or was replaced is gone at once', () => {
    const o = { now: NOW, quietMs: 20 * MIN, sleptMs: (from: number, to: number) => SG.sleptIn({ sleep_gaps: [GAP] }, from, to) };
    const quietMs = NOW - START;
    expect(SG.goneAwake({ sign: 'launched-dead', quietMs }, o)).toBe(false);
    expect(SG.goneAwake({ sign: 'launched-dead', quietMs: quietMs + 20 * MIN }, o)).toBe(true);
    for (const sign of ['session-ended', 'new-session']) expect(SG.goneAwake({ sign, quietMs }, o)).toBe(true);
  });

  it('a slot holder notes its own late timer in the ledger, with its pid', () => {
    let now = START;
    const got = GQ.tryAcquire({ root: dir, slots: 1, who: { stuckSec: 1200 }, now });
    const b = GQ.startBeat(got.slot, { timer: false, watch: SG.watcher({ now: () => now, onGap: (g: Any) => SG.record(g, dir) }) });
    now += 30_000;
    b.tick();
    expect(SG.ledger(dir)).toEqual([]);
    now = END;
    b.tick();
    expect(SG.ledger(dir)).toEqual([{ start: iso(START + 30_000), end: iso(END), pid: process.pid }]);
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

describe('the looks after a late beat', () => {
  it('three looks a beat apart; the pulse right after the beat looks too, and uses none of them up', () => {
    let now = START;
    let late = false;
    let looks = 0;
    const note = SG.lookAfter({ watch: () => (late ? {} : null), look: () => looks++, everyMs: 30_000, now: () => now });
    note();
    expect(looks).toBe(0);
    late = true;
    note();
    late = false;
    note(); // the pulse, back to back with the beat
    expect(looks).toBe(2);
    for (let i = 0; i < 5; i++) {
      now += 30_000;
      note();
    }
    expect(looks).toBe(4); // two more, at the next two beats
  });
});

// On POSIX the machine folder has a fixed name under the shared temp folder. The user id and the owner are stand-ins.
describe('the gate queue folder of another user', () => {
  const ME = 1000;
  const as = (over: object) => ({ uid: ME, fsImpl: { ...fs, lstatSync: (p: string) => Object.assign(fs.lstatSync(p), { uid: ME, mode: 0o40700 }, over) } });
  const low = { session: 's1', platform: 'linux', read: () => ({ onBattery: true, sleepMin: 10 }) };

  it.each([['owned by another user', { uid: 1001 }], ['a link', { isSymbolicLink: () => true }]])('%s: nothing is written there or read from it', (_n, over) => {
    fs.writeFileSync(path.join(dir, 'sleep-gaps'), `${JSON.stringify(LATE)}\n`);
    SG.record({ start: START, end: END }, dir, as(over));
    expect(SG.ledger(dir, as(over))).toEqual([]);
    expect(SG.powerWarning({ ...low, dir, ...as(over) })).toBe(null);
    expect(fs.readdirSync(dir)).toEqual(['sleep-gaps']);
    expect(fs.readFileSync(path.join(dir, 'sleep-gaps'), 'utf8')).toBe(`${JSON.stringify(LATE)}\n`);
  });

  it("this user's own folder works, also when it is not there yet", () => {
    const own = path.join(dir, 'gate');
    SG.record({ start: START, end: END }, own, as({}));
    expect(SG.ledger(own, as({}))).toHaveLength(1);
    expect(SG.powerWarning({ ...low, dir: own, ...as({}) })).toMatch(/^WARNING/);
  });
});

describe('the two files in the gate queue folder stay small', () => {
  it('both are cut to their newest rows, and the newest row is still read', () => {
    const big = (row: (i: number) => string) => Array.from({ length: 6000 }, (_, i) => row(i)).join('\n') + '\n';
    fs.writeFileSync(path.join(dir, 'sleep-gaps'), big((i) => JSON.stringify({ start: iso(START), end: iso(END), pid: i })));
    fs.writeFileSync(path.join(dir, 'sleep-power-sessions'), big((i) => `session-${i}-${'x'.repeat(50)}`));
    SG.record({ start: START, end: END }, dir);
    SG.powerWarning({ session: 'newest', dir, read: () => ({ onBattery: false, sleepMin: null }) });
    for (const f of ['sleep-gaps', 'sleep-power-sessions']) expect(fs.statSync(path.join(dir, f)).size, f).toBeLessThan(140 * 1024);
    expect(SG.ledger(dir).at(-1)).toEqual({ start: iso(START), end: iso(END), pid: process.pid });
    expect(SG.ledger(dir)[0].pid).toBeGreaterThan(1000);
    expect(SG.powerWarning({ session: 'newest', dir, read: () => ({ onBattery: true, sleepMin: 10 }) })).toBe(null);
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
  const READ_ONLY = /^(powercfg \/query |powershell\.exe .*Get-CimInstance |wevtutil qe System |pmset -g |gsettings get )/;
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
    for (const c of calls) expect(c.join(' ')).toMatch(READ_ONLY);
  });

  it('the record of sleep: modern standby and classic sleep on Windows, the log on macOS, unknown elsewhere', () => {
    calls.length = 0;
    const classic = { SleepTime: iso(START - 5 * HOUR), WakeTime: iso(START - 4 * HOUR) };
    const exit = { SleepEntered: true, SleepDurationInUs: HOUR * 1000 };
    // Newest first. An enter with no exit before it is a crash; the newest one may not be over yet.
    const log = [event(506, NOW), event(507, END, exit), event(506, START), event(506, START - HOUR), event(1, START - 4 * HOUR, classic)].join('\r\n');
    expect(log).toContain("SystemTime='2026-12-22T07:14:26.0001234Z'");
    const read = (platform: string, exec: Any) => SG.osSleeps({ from: START, platform, exec });
    expect(read('win32', fake({ 'qe System': log }))).toEqual([
      { start: START, end: END, maxMs: HOUR },
      { start: NOW, open: true },
      { start: START - 5 * HOUR, end: START - 4 * HOUR },
    ]);
    expect(read('win32', fake({ 'qe System': '' }))).toEqual([]);
    const mac = [
      '2026-12-22 06:32:13 +0100 Sleep               \tEntering Sleep state due to \'Clamshell Sleep\'',
      '2026-12-22 06:32:14 +0100 Wake Requests       \t[process=powerd request=SleepService]',
      '2026-12-22 08:14:26 +0100 DarkWake            \tDarkWake from Deep Idle',
    ].join('\n');
    expect(read('darwin', fake({ '-g log': mac }))).toEqual([{ start: START, end: END }]);
    // Rows of a form that is not known: unknown, not awake.
    expect(read('darwin', fake({ '-g log': '22.12.2026 06:32 Sleep\n' }))).toBe(null);
    expect(read('linux', fake({}))).toBe(null);
    // failure path: a command that fails or is too slow is unknown, not awake
    for (const platform of ['win32', 'darwin']) expect(read(platform, fake({}))).toBe(null);
    for (const c of calls) expect(c.join(' ')).toMatch(READ_ONLY);
  });
});

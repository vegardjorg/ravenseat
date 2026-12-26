// =============================================================
// queueCapacity.test.ts: the weekly quota model in the work queue (scripts/orchestrator/lib/queueCapacity.js).
//
// Proves: the reset follows the default (tuesday at 19.00 Europe/Oslo) also across the switch to standard time, and
// day, time of day, time zone and planName can be set in the config; usage is computed from the time log's cumulative rows
// (growth per agent, timeCost.usageEvents); percent and "empty" time follow the constant; the calibration corrects
// the constant from the percentage Claude shows; and the quota cap in fill is soft (notice changes nothing, cap limits, off turns
// it off). Plus the calibrated wall time and cost model in queueLogic.
// =============================================================
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import os from 'node:os';
import path from 'node:path';

// No config file: the default values apply, whatever is in the project root. Given back after the file (test audit
// 11.12: it leaked into later files once they share a worker). Set in beforeAll, never at the top of the file
// (TEST-HYGIENE-BUGS-1, audit 18.12 1.3): a top-level write runs at collect time, also when -t filters out every test,
// and then no afterAll runs to give it back, so the shared unit thread kept the value.
const PREV_QUEUE_CONFIG = process.env.QUEUE_CONFIG;
beforeAll(() => {
  process.env.QUEUE_CONFIG = path.join(os.tmpdir(), 'queue-capacity-test-does-not-exist.json');
});
afterAll(() => {
  if (PREV_QUEUE_CONFIG === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = PREV_QUEUE_CONFIG;
});

type Reset = { weekday: number; time: number; minute: number; tz: string; planName: string | null };

type Event = { agent: string; time: string; usd: number; tokens?: Record<string, number> };
type Forecast = {
  from: number;
  to: number;
  now: number;
  usd: number;
  pct: number;
  paceAverage: number;
  emptyAverage: number | null;
  holds: boolean;
  trackHours: number;
  parallelAverage: number;
  suggestionTrack: number | null;
  mode: string;
  tokens: Record<string, number>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CH = require('../../../../plugin/scripts/orchestrator/lib/queueCapacity') as {
  lastReset: (now: number, n?: Reset) => number;
  nextReset: (now: number, n?: Reset) => number;
  resetFrom: (ch?: object) => Reset;
  reset: () => Reset;
  forecast: (input: {
    queue: object;
    events: Event[];
    now?: number;
    reset?: Reset;
    observed?: object | null;
  }) => Forecast & {
    pctSource: string;
    estimatePct: number;
    resetSource: string;
    observedAgeMin: number | null;
    tempo24: number;
  };
  calibrate: (
    queue: object,
    input: { percent: unknown; events: Event[]; now?: number },
  ) => {
    error?: string;
    previous?: number;
    capacity?: { usd_per_100: number; calibrations: unknown[] };
  };
  quotaCap: (p: Forecast, activeOnes: number) => { limit: number | null; message: string | null };
  lines: (p: Forecast) => string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TK = require('../../../../plugin/scripts/orchestrator/lib/timeCost') as {
  usageEvents: (r: object[]) => Event[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  estimate: (o: object) => number;
  estimateWall: (o: object) => number;
  estimateCost: (o: object) => number;
};

const iso = (s: string) => new Date(s).toISOString();
const ms = (s: string) => Date.parse(s);

describe('the reset (default: tuesday at 19.00 Europe/Oslo)', () => {
  it('without config the default applies, without planName, and is marked as not set by the owner', () => {
    expect(CH.reset()).toEqual({
      weekday: 2,
      hour: 19,
      minute: 0,
      tz: 'Europe/Oslo',
      planName: null,
      configured: false,
    });
  });
  it('finds the previous tuesday 19.00 in summer time (17.00 UTC)', () => {
    expect(iso(new Date(CH.lastReset(ms('2026-10-23T08:35:00Z'))).toISOString())).toBe(
      '2026-10-20T17:00:00.000Z',
    );
  });
  it('the next reset after the switch to standard time is 19.00 CET (18.00 UTC)', () => {
    expect(new Date(CH.nextReset(ms('2026-10-23T08:35:00Z'))).toISOString()).toBe(
      '2026-10-27T18:00:00.000Z',
    );
  });
  it('exactly at the reset the new week has started; one minute before, the previous one applies', () => {
    expect(CH.lastReset(ms('2026-10-20T17:00:00Z'))).toBe(ms('2026-10-20T17:00:00Z'));
    expect(CH.lastReset(ms('2026-10-20T16:59:00Z'))).toBe(ms('2026-10-13T17:00:00Z'));
  });
});

// Two agents with cumulative rows: a1 has $4 before the reset and $204 after, a2 $400 after.
const rows = [
  {
    event: 'done',
    agent_id: 'a1',
    time: '2026-10-20T16:00:00Z',
    tokens: { output: 0, cache_read: 20_000_000 },
  },
  {
    event: 'done',
    agent_id: 'a1',
    time: '2026-10-21T10:00:00Z',
    tokens: { output: 0, cache_read: 1_020_000_000 },
  },
  {
    event: 'done',
    agent_id: 'a2',
    time: '2026-10-22T10:00:00Z',
    tokens: { output: 20_000_000, cache_read: 0 },
  },
];
const NOW = ms('2026-10-23T05:00:00Z'); // 60 h after the reset
const queue = (extra: object = {}) => ({
  capacity: { usd_per_100: 1000, ...extra },
  tasks: [
    // 30 track hours in the week: 20 h done (the part before the reset is not counted) + 10 h running now.
    {
      id: 'A',
      class: 'K',
      status: 'done',
      started: '2026-10-20T07:00:00Z',
      delivered: '2026-10-21T13:00:00Z',
    },
    { id: 'B', class: 'D', status: 'running', started: '2026-10-22T19:00:00Z', content_min: 40 },
    {
      id: 'S',
      class: 'K',
      status: 'done',
      cloud: true,
      started: '2026-10-21T00:00:00Z',
      delivered: '2026-10-22T00:00:00Z',
    },
  ],
});

describe('the reset from the config', () => {
  it('day, time of day, time zone and planName can be set; invalid values give the default', () => {
    expect(
      CH.resetFrom({
        resetDay: 1,
        resetClock: '08:30',
        timeZone: 'UTC',
        planName: 'Example plan',
      }),
    ).toEqual({ weekday: 1, hour: 8, minute: 30, tz: 'UTC', planName: 'Example plan', configured: true });
    expect(
      CH.resetFrom({ resetDay: 9, resetClock: '25:00', timeZone: 'None/Zone' }),
    ).toEqual(CH.resetFrom({}));
  });
  it('monday 08.30 UTC: last and next reset', () => {
    const n = CH.resetFrom({ resetDay: 1, resetClock: '08:30', timeZone: 'UTC' });
    // Friday 23.10.2026: the last monday was 19.10, the next 26.10.
    expect(new Date(CH.lastReset(ms('2026-10-23T08:35:00Z'), n)).toISOString()).toBe(
      '2026-10-19T08:30:00.000Z',
    );
    expect(new Date(CH.nextReset(ms('2026-10-23T08:35:00Z'), n)).toISOString()).toBe(
      '2026-10-26T08:30:00.000Z',
    );
  });
});

describe('forecast', () => {
  const h = TK.usageEvents(rows);
  it('counts only the growth after the reset and computes percent from the constant', () => {
    const p = CH.forecast({ queue: queue(), events: h, now: NOW });
    expect(p.usd).toBeCloseTo(600, 5); // a1: (1 020M − 20M) × $0.2/M = 200; a2: 20M output × $20/M = 400
    expect(p.pct).toBeCloseTo(60, 5);
    expect(p.tokens.cache_read).toBe(1_000_000_000);
  });
  it('the pace is the average since the reset, and the quota is empty when the rest is used at that pace', () => {
    const p = CH.forecast({ queue: queue(), events: h, now: NOW });
    expect(p.paceAverage).toBeCloseTo(1, 5); // 60 % in 60 h
    expect(p.emptyAverage).toBe(NOW + 40 * 3_600_000);
    expect(p.holds).toBe(false);
  });
  it('track hours: overlap with the week, without cloud tracks; running ones count until now', () => {
    const p = CH.forecast({ queue: queue(), events: h, now: NOW });
    expect(p.trackHours).toBeCloseTo(20 + 10, 5);
    expect(p.parallelAverage).toBeCloseTo(0.5, 5);
    // 2 % per track hour; the remaining 40 % over (to − now) hours.
    const left = (p.to - NOW) / 3_600_000;
    expect(p.suggestionTrack).toBe(Math.floor(40 / left / 2));
  });
});

describe('calibration', () => {
  const h = TK.usageEvents(rows);
  it('sets usd_per_100 from the percentage Claude shows, and saves the point', () => {
    const r = CH.calibrate(queue(), { percent: 30, events: h, now: NOW });
    expect(r.previous).toBe(1000);
    expect(r.capacity?.usd_per_100).toBe(2000);
    expect(r.capacity?.calibrations).toHaveLength(1);
  });
  it('rejects an invalid percentage', () => {
    expect(CH.calibrate(queue(), { percent: 'x', events: h, now: NOW }).error).toBeTruthy();
    expect(CH.calibrate(queue(), { percent: 0, events: h, now: NOW }).error).toBeTruthy();
  });
});

describe('the quota cap in fill is soft', () => {
  const h = TK.usageEvents(rows);
  it('notice (default): message, no limit', () => {
    const p = CH.forecast({ queue: queue(), events: h, now: NOW });
    const t = CH.quotaCap(p, 5);
    expect(t.limit).toBeNull();
    expect(t.message).toMatch(/Notice only/);
  });
  it('cap: at most the suggestion minus those running, but at least 1 when nothing is running', () => {
    const p = CH.forecast({ queue: queue({ mode: 'cap' }), events: h, now: NOW });
    expect(CH.quotaCap(p, 5).limit).toBe(Math.max(0, (p.suggestionTrack ?? 0) - 5));
    expect(CH.quotaCap(p, 0).limit).toBeGreaterThanOrEqual(1);
  });
  // IN-12 #7: the owner's numbers: 1 % used, empty months away, 1 running, but "At most 0 concurrent tracks". The
  // track hours were 3 minutes, so the cost per track hour was mostly the orchestrator's: noise, not a limit.
  it('never says "at most 0" while the pace so far lasts until the reset', () => {
    const q = {
      capacity: { usd_per_100: 60_000 },
      tasks: [{ id: 'B', class: 'D', status: 'running', started: '2026-10-23T04:57:00Z', content_min: 40 }],
    };
    const p = CH.forecast({ queue: q, events: h, now: NOW });
    expect(p.pct).toBeCloseTo(1, 5);
    expect(p.holds).toBe(true);
    expect(p.suggestionTrack).toBeGreaterThanOrEqual(1);
    expect(CH.quotaCap(p, 1)).toEqual({ limit: null, message: null });
    expect(CH.quotaCap(p, 3).message ?? '').not.toMatch(/At most 0 /);
  });
  // FILL-MSG-1 (owner 12.12): "empty friday 18.12 at this pace (resets tuesday 15.12)" next to "at most 2 concurrent
  // tracks last until the reset; 7 running now" said two opposite things. Both sides of the empty-vs-reset line.
  it('empty after the reset: no cap and no "at most N ... last until the reset", in cap mode too; empty before it: the cap', () => {
    const base = CH.forecast({ queue: queue({ mode: 'cap' }), events: h, now: NOW });
    const after = { ...base, holds: true, emptyAverage: base.to + 3 * 86_400_000, suggestionTrack: 2 };
    const a = CH.quotaCap(after as Forecast, 7);
    expect(a.limit).toBeNull();
    expect(a.message).toMatch(/lasts past the reset/);
    expect(a.message).not.toMatch(/last until the reset/);
    expect(a.message).not.toMatch(/Quota cap/);
    expect(CH.quotaCap(after as Forecast, 2)).toEqual({ limit: null, message: null });
    const before = { ...base, holds: false, emptyAverage: base.to - 86_400_000, suggestionTrack: 2 };
    const b = CH.quotaCap(before as Forecast, 7);
    expect(b.limit).toBe(0);
    expect(b.message).toMatch(/At most 2 concurrent tracks last until the reset; 7 running now/);
  });
  // PARALLEL-LOCK-1 (FR-206): "3 running now (suggested 1); no cap while the pace lasts" read as a limit of one track.
  it('no suggested number when no cap applies (the pace lasts, or notice mode); a cap still gives it', () => {
    const base = CH.forecast({ queue: queue(), events: h, now: NOW });
    const holds = { ...base, holds: true, emptyAverage: base.to + 86_400_000, suggestionTrack: 2 } as Forecast;
    const short = { ...base, holds: false, emptyAverage: base.to - 86_400_000, suggestionTrack: 2 } as Forecast;
    const pace = CH.quotaCap(holds, 7);
    expect(pace.limit).toBeNull();
    expect(pace.message).toMatch(/7 running now; no cap while the pace lasts/);
    expect(pace.message).not.toMatch(/suggested|At most/);
    const notice = CH.quotaCap(short, 7);
    expect(notice.limit).toBeNull();
    expect(notice.message).toMatch(/7 running now; no cap applies\. \(Notice only/);
    expect(notice.message).not.toMatch(/suggested|At most/);
    const cap = CH.quotaCap({ ...short, mode: 'cap' } as Forecast, 1);
    expect(cap.limit).toBe(1);
    expect(cap.message).toMatch(/At most 2 concurrent tracks last until the reset; 1 running now\. Quota cap: starts at most 1 new ones/);
  });
  it('off: nothing', () => {
    const p = CH.forecast({ queue: queue({ mode: 'off' }), events: h, now: NOW });
    expect(CH.quotaCap(p, 5)).toEqual({ limit: null, message: null });
  });
  it('the lines mention percent, empty time and the suggestion', () => {
    const p = CH.forecast({
      queue: queue({ cloudCredit: { left_usd: 47, total_usd: 250 } }),
      events: h,
      now: NOW,
    });
    const t = CH.lines(p).join('\n');
    expect(t).toMatch(/Used: 60 %/);
    expect(t).toMatch(/Empty \(100 %\)/);
    expect(t).toMatch(/Cloud credit.*47 of 250/);
    // Generic text: "Weekly quota" without planName. No reading and no config: the reset day is not claimed.
    expect(t).toMatch(/^Weekly quota: reset/);
    expect(t).not.toMatch(/resets every/);
  });
  it('planName and a different reset day are shown in the text', () => {
    const n = CH.resetFrom({ resetDay: 4, planName: 'Example plan' });
    const p = CH.forecast({ queue: queue(), events: h, now: NOW, reset: n });
    const t = CH.lines(p).join('\n');
    expect(t).toMatch(/^Weekly quota \(Example plan\): reset thursday/);
    expect(t).toMatch(/resets every thursday/);
    expect(t).not.toMatch(/tuesday/);
  });
});

// QUOTA-REAL-1 (owner 13.12): Claude showed 71 % while `capacity` said 52.6 % estimated, and users reset on
// different days. The status line's 7-day reading (rate-limits.json) is the real number and the real reset; the time
// log estimate only stands in without one, and the shipped tuesday default is never claimed as the user's reset.
describe('a reading from Claude beats the estimate (QUOTA-REAL-1)', () => {
  const h = TK.usageEvents(rows);
  const SUNDAY_RESET = ms('2026-10-25T13:00:00Z'); // sunday 25.10, 14.00 in Oslo
  const reading = (minutesAgo: number, pct = 71, resetsAt = SUNDAY_RESET) => ({
    time: new Date(NOW - minutesAgo * 60_000).toISOString(),
    five_hour: null,
    seven_day: { used_percentage: pct, resets_at: resetsAt / 1000 },
  });
  // usd_per_100 1154: the time log estimate is 600 / 1154 ≈ 52 %.
  const q52 = () => queue({ usd_per_100: 1154 });

  it('a fresh 71 % reading is the percent, not the 52 % estimate, and the text says measured with its age', () => {
    const p = CH.forecast({ queue: q52(), events: h, now: NOW, observed: reading(10) });
    expect(p.pct).toBe(71);
    expect(p.pctSource).toBe('measured');
    expect(p.estimatePct).toBeCloseTo(52, 0);
    expect(p.observedAgeMin).toBe(10);
    const t = CH.lines(p).join('\n');
    expect(t).toMatch(/Used: 71 % measured/);
    expect(t).toMatch(/10 min old/);
    expect(t).toMatch(/estimate.*52/);
    expect(CH.quotaCap(p, 5).message ?? '').toMatch(/Quota: 71 % used/);
  });

  it('the reading\'s resets_at on a sunday gives a sunday reset, and the pace comes from the measured percent', () => {
    const p = CH.forecast({ queue: q52(), events: h, now: NOW, observed: reading(10) });
    expect(p.resetSource).toBe('reading');
    expect(p.to).toBe(SUNDAY_RESET);
    expect(p.from).toBe(SUNDAY_RESET - 7 * 86_400_000);
    expect(p.paceAverage).toBeCloseTo(71 / ((NOW - p.from) / 3_600_000), 6);
    const t = CH.lines(p).join('\n');
    expect(t).toMatch(/resets every sunday/);
    expect(t).not.toMatch(/tuesday/);
  });

  it('a stale reading still gives the reset (rolled forward a week), but the percent falls back to the estimate', () => {
    const p = CH.forecast({
      queue: q52(),
      events: h,
      now: NOW,
      observed: reading(9 * 24 * 60, 40, SUNDAY_RESET - 7 * 86_400_000),
    });
    expect(p.pctSource).toBe('estimated');
    expect(p.pct).toBeCloseTo(52, 0);
    expect(p.to).toBe(SUNDAY_RESET);
    // The sunday week also counts a1's $4 row (tuesday 20.10): 604 / 1154 ≈ 52.3 %.
    expect(CH.lines(p).join('\n')).toMatch(/Used: 52(\.\d)? % estimated/);
  });

  it('a reset day the owner set in the config wins over resets_at', () => {
    const n = CH.resetFrom({ resetDay: 4, resetClock: '10:00' });
    const p = CH.forecast({ queue: q52(), events: h, now: NOW, reset: n, observed: reading(10) });
    expect(p.resetSource).toBe('config');
    expect(p.pct).toBe(71);
    expect(CH.lines(p).join('\n')).toMatch(/resets every thursday/);
  });

  it('no reading and no config: no fixed tuesday claim, and the text says how to set the reset', () => {
    const p = CH.forecast({ queue: q52(), events: h, now: NOW, observed: null });
    expect(p.resetSource).toBe('default');
    expect(p.pctSource).toBe('estimated');
    const t = CH.lines(p).join('\n');
    expect(t).not.toMatch(/resets every/);
    expect(t).toMatch(/reset day unknown/i);
    expect(t).toMatch(/capacity\.resetDay/);
    expect(t).toMatch(/status line/);
    const m = CH.quotaCap(CH.forecast({ queue: queue({ usd_per_100: 600 }), events: h, now: NOW }), 5).message ?? '';
    expect(m).toMatch(/Notice only/);
    expect(m).not.toMatch(/tuesday/);
  });
});

// QUOTA-READ-1 (owner 14.12): "Kvote er 75%. Regnestykket fungerer aldri." rate-limits.json had seven_day 74 %, 15 min
// old, resets_at in the future, yet fill printed the estimate. The fresh reading is the percent everywhere, labelled with
// its age; the five-hour window is shown when present; usd_per_100 is calibrated from each fresh reading.
describe('the fresh reading is the percent, with its age, the 5-hour window and auto-calibration (QUOTA-READ-1)', () => {
  const h = TK.usageEvents(rows);
  const IN_TWO_DAYS = NOW + 2 * 86_400_000;
  const reading = (minutesAgo: number, five: object | null = null) => ({
    time: new Date(NOW - minutesAgo * 60_000).toISOString(),
    five_hour: five,
    seven_day: { used_percentage: 74, resets_at: IN_TWO_DAYS / 1000 },
  });
  type Full = ReturnType<typeof CH.forecast> & {
    pctLabel: string;
    fiveHour: { percent: number; age_min: number; resets_at: number | null } | null;
    usdPer100Measured: number | null;
    queue: { pct: number; usd: number };
  };
  const q56 = () => queue({ usd_per_100: 1075 }); // 600 / 1075 ≈ 55.8 % estimated, as the owner saw

  it("the owner's case: 74 % 15 min old beats the 55.8 % estimate, and fill says (measured, 15 min old)", () => {
    const p = CH.forecast({ queue: q56(), events: h, now: NOW, observed: reading(15) }) as Full;
    expect(p.pct).toBe(74);
    expect(p.pctSource).toBe('measured');
    expect(p.estimatePct).toBeCloseTo((p.usd / 1075) * 100, 6);
    expect(p.estimatePct).toBeLessThan(60);
    expect(p.pctLabel).toBe('measured, 15 min old');
    expect(CH.quotaCap(p, 5).message ?? '').toMatch(/Quota: 74 % used \(measured, 15 min old\)/);
  });

  it('without a fresh reading the label is estimated, in fill and in the lines', () => {
    const p = CH.forecast({ queue: q56(), events: h, now: NOW, observed: reading(7 * 60) }) as Full;
    expect(p.pctSource).toBe('estimated');
    expect(p.pctLabel).toBe('estimated');
    expect(CH.quotaCap(p, 5).message ?? '').toMatch(/% used \(estimated\)/);
    expect(CH.lines(p).join('\n')).toMatch(/Used: [\d.]+ % estimated/);
  });

  it('the five-hour window is shown when the reading has a fresh one, and left out when it has reset', () => {
    const five = { used_percentage: 31, resets_at: (NOW + 2 * 3_600_000) / 1000 };
    const p = CH.forecast({ queue: q56(), events: h, now: NOW, observed: reading(15, five) }) as Full;
    expect(p.fiveHour).toEqual({ percent: 31, age_min: 15, resets_at: five.resets_at });
    expect(CH.lines(p).join('\n')).toMatch(/5-hour window: 31 % used/);
    expect(CH.quotaCap(p, 5).message ?? '').toMatch(/5-hour window 31 %/);
    const old = { used_percentage: 90, resets_at: (NOW - 3_600_000) / 1000 };
    const q = CH.forecast({ queue: q56(), events: h, now: NOW, observed: reading(15, old) }) as Full;
    expect(q.fiveHour).toBeNull();
    expect(CH.lines(q).join('\n')).not.toMatch(/5-hour/);
  });

  it('usd_per_100 is calibrated from the fresh reading, and the queue share uses it', () => {
    const p = CH.forecast({ queue: q56(), events: h, now: NOW, observed: reading(15) }) as Full;
    expect(p.usdPer100Measured).toBe(Math.round((p.usd / 74) * 100));
    expect(p.queue.pct).toBeCloseTo((p.queue.usd / (p.usdPer100Measured as number)) * 100, 6);
    expect(CH.lines(p).join('\n')).toMatch(new RegExp(`Auto-calibrated from the reading: ${p.usdPer100Measured} USD per 100 %`));
    const e = CH.forecast({ queue: q56(), events: h, now: NOW, observed: null }) as Full;
    expect(e.usdPer100Measured).toBeNull();
    expect(e.queue.pct).toBeCloseTo((e.queue.usd / 1075) * 100, 6);
  });
});

describe('calibrated wall time and cost (queueLogic)', () => {
  it('estimate (the priority) is unchanged', () => {
    expect(L.estimate({ class: 'K', content_min: 30 })).toBe(30);
    expect(L.estimate({ class: 'D+', content_min: 30 })).toBe(54);
  });
  it('wall time: K is shorter than the estimate, D and D+ longer', () => {
    expect(L.estimateWall({ class: 'K', content_min: 120 })).toBe(33);
    expect(L.estimateWall({ class: 'D', content_min: 40 })).toBe(72);
    expect(L.estimateWall({ class: 'D+', content_min: 30 })).toBe(98);
    expect(L.estimateCost({ class: 'D', content_min: 40 })).toBe(5.2);
  });
});

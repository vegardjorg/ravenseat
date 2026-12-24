// =============================================================
// timeCost.test.ts: correct measurement of agent usage (lib/timeCost.js). Cumulative
// "done" rows must not be double counted, usage is split by local day, cache writes are priced by type, track ids
// with hyphens are recognized, and cache expiry is counted from the transcript.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { statisticsData } from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';

type Tokens = {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_written?: number;
  cache_written_5m?: number;
  cache_written_1h?: number;
};
type Row = {
  time: string;
  event: string;
  track?: string;
  agent_id?: string | null;
  agent_type?: string | null;
  tokens?: Tokens;
  model?: string;
  modelTurns?: number;
  cache_expiry?: number;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost') as {
  costUsd: (t: Tokens, model?: string) => number;
  priceFor: (model: string) => { price: Record<string, number>; family: string; known: boolean };
  setPriceOverrides: (o: Record<string, object> | null | undefined) => void;
  trackFromText: (t: string) => string | null;
  analyzeTranscript: (t: string) => {
    tokens: Required<Tokens>;
    modelTurns: number;
    toolCall: number;
    model: string | null;
    cache_expiry: number;
    cost_usd: number;
    track: string | null;
    first_change_s: number | null;
  };
  dayFor: (iso: string, tz?: string) => string | null;
  readRows: (t: string) => Row[];
  usageEvents: (r: Row[]) => { agent: string; day: string; usd: number }[];
  dailyUsage: (r: Row[], day: string) => number;
  summarizeCost: (
    r: Row[],
    v?: { day?: string | null; classFor?: (s: string) => string | null },
  ) => {
    total: number;
    assumed: boolean;
    perType: { type: string; usd: number; agents: number; share: number }[];
    perTrack: { track: string; usd: number }[];
    perClass: { class: string; usd: number }[];
  };
  deduplicateDone: (r: Row[]) => Row[];
  taskIdFor: (track: string, exists: (x: string) => boolean) => string | null;
};

const MILL = 1_000_000;

describe('price (API-equivalent, list prices from the investigation)', () => {
  it('Opus 5.5: input 4, output 20, cache read 0.20, write 5 min 5 and 1 h 8 USD per MTok', () => {
    expect(T.costUsd({ input: MILL })).toBeCloseTo(4);
    expect(T.costUsd({ output: MILL })).toBeCloseTo(20);
    expect(T.costUsd({ cache_read: MILL })).toBeCloseTo(0.2);
    expect(
      T.costUsd({ cache_written: MILL, cache_written_5m: MILL, cache_written_1h: 0 }),
    ).toBeCloseTo(5);
    expect(
      T.costUsd({ cache_written: MILL, cache_written_5m: 0, cache_written_1h: MILL }),
    ).toBeCloseTo(8);
  });

  it('older rows with only the sum are priced as 5 min (subagents have a 5 minute cache)', () => {
    expect(T.costUsd({ cache_written: 2 * MILL })).toBeCloseTo(10);
  });
});

describe('price rows per version (COST-OPUS56-1)', () => {
  beforeEach(() => T.setPriceOverrides(null));
  afterAll(() => T.setPriceOverrides(undefined));

  it.each([
    ['claude-opus-5-6', 'opus-5-6', { input: 4, output: 20, cache_read: 0.2, cache_5m: 5, cache_1h: 8 }],
    ['claude-sonnet-5-6', 'sonnet-5-6', { input: 2, output: 10, cache_read: 0.1, cache_5m: 2.5, cache_1h: 4 }],
  ])('%s has its own row with the list prices', (id, family, price) => {
    for (const x of [id, `${id}-20261201`, `${id}[1m]`, `us.anthropic.${id}-v1:0`]) {
      const p = T.priceFor(x);
      expect(p, x).toMatchObject({ family, known: true });
      for (const [k, v] of Object.entries(price)) expect(p.price[k], `${x} ${k}`).toBeCloseTo(v);
    }
  });

  it('a version written with a dot gets the same row as with a dash, in the id and in a `prices` key', () => {
    for (const [dot, dash] of [
      ['claude-opus-5.6', 'claude-opus-5-6'],
      ['anthropic/claude-opus-5.6[1m]', 'claude-opus-5-6'],
      ['claude-sonnet-5.5', 'claude-sonnet-5-5'],
      ['claude-opus-4.1', 'claude-opus-4-1'],
      ['claude-opus-5.7', 'claude-opus-5-7'],
    ])
      expect(T.priceFor(dot), dot).toEqual(T.priceFor(dash));
    expect(T.priceFor('claude-opus-5.6')).toMatchObject({ family: 'opus-5-6', known: true });
    T.setPriceOverrides({ 'opus-5.7': { input: 3, output: 15, cache_read: 0.1 } });
    for (const id of ['claude-opus-5.7', 'claude-opus-5-7']) expect(T.priceFor(id), id).toMatchObject({ family: 'opus-5.7', known: true });
  });

  // Every model on the price page of 2026-12-22: input, output, 5 min write, 1 h write, cache read (Haiku 5.5: up to 100K).
  it.each([
    ['claude-fable-5-2', 8, 40, 10, 16, 0.2],
    ['claude-mythos-5-2', 8, 40, 10, 16, 0.2],
    ['claude-fable-5-1', 10, 50, 12.5, 20, 0.25],
    ['claude-mythos-5-1', 10, 50, 12.5, 20, 0.25],
    ['claude-fable-5', 10, 50, 12.5, 20, 1],
    ['claude-mythos-5', 10, 50, 12.5, 20, 1],
    ['claude-opus-5-6', 4, 20, 5, 8, 0.2],
    ['claude-opus-5-5', 4, 20, 5, 8, 0.2],
    ['claude-opus-5', 5, 25, 6.25, 10, 0.5],
    ['claude-opus-4-8', 5, 25, 6.25, 10, 0.5],
    ['claude-opus-4-7', 5, 25, 6.25, 10, 0.5],
    ['claude-opus-4-6', 5, 25, 6.25, 10, 0.5],
    ['claude-opus-4-5', 5, 25, 6.25, 10, 0.5],
    ['claude-opus-4-1', 15, 75, 18.75, 30, 1.5],
    ['claude-opus-4', 15, 75, 18.75, 30, 1.5],
    ['claude-sonnet-5-6', 2, 10, 2.5, 4, 0.1],
    ['claude-sonnet-5-5', 2, 10, 2.5, 4, 0.1],
    ['claude-sonnet-5', 2, 10, 2.5, 4, 0.2],
    ['claude-sonnet-4-6', 3, 15, 3.75, 6, 0.3],
    ['claude-sonnet-4-5', 3, 15, 3.75, 6, 0.3],
    ['claude-sonnet-4', 3, 15, 3.75, 6, 0.3],
    ['claude-haiku-5-5', 0.1, 0.5, 0.125, 0.2, 0.01],
    ['claude-haiku-4-5', 1, 5, 1.25, 2, 0.1],
  ])('%s has the five prices of the price page, also with a date', (id, input, output, cache_5m, cache_1h, cache_read) => {
    for (const x of [id, `${id}-20250805`]) {
      const p = T.priceFor(x);
      expect(p.known, x).toBe(true);
      for (const [k, v] of Object.entries({ input, output, cache_5m, cache_1h, cache_read }))
        expect(p.price[k], `${x} ${k}`).toBeCloseTo(v, 6);
    }
  });

  it('the Opus 4.1 and 4 row takes no other 4.x version', () => {
    for (const id of ['claude-opus-4-2', 'claude-opus-4-10', 'claude-opus-4-19'])
      expect(T.priceFor(id), id).toMatchObject({ family: 'opus', known: false });
  });

  it('a version with no row of its own in a known family gives known: false, at the family price', () => {
    for (const [id, family] of [
      ['claude-opus-5-7', 'opus'],
      ['claude-opus-6', 'opus'],
      ['claude-opus-5-7-20270101', 'opus'],
      ['claude-opus-5-50', 'opus'],
      ['claude-sonnet-5-7', 'sonnet-5'],
      ['claude-sonnet-6', 'sonnet'],
      ['claude-haiku-5-9', 'haiku-5'],
      ['claude-fable-5-3', 'fable'],
    ])
      expect(T.priceFor(id), id).toMatchObject({ family, known: false });
  });

  it('the versions a row lists stay known, with a date or a suffix too', () => {
    for (const id of [
      'claude-opus-5', 'claude-opus-5-20260301', 'claude-opus-4-8', 'claude-opus-4-5-20251101', 'claude-opus-5-5[1m]',
      'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001',
      'claude-fable-5', 'claude-fable-5-1', 'claude-mythos-5-2',
    ])
      expect(T.priceFor(id).known, id).toBe(true);
  });

  it('a done row and the cost summary with such a version say assumed; Opus 5.6 does not', () => {
    const row = (model: string): Row[] => [
      { time: '2026-12-22T00:00:00Z', event: 'done', agent_id: 'a', tokens: { input: MILL }, model },
    ];
    expect(T.summarizeCost(row('claude-opus-5-7')).assumed).toBe(true);
    expect(T.summarizeCost(row('claude-opus-5-6'))).toMatchObject({ assumed: false, total: 4 });
  });

  it('a `prices` override makes such a version known', () => {
    T.setPriceOverrides({ 'opus-5-7': { input: 3, output: 15, cache_read: 0.1 } });
    expect(T.priceFor('claude-opus-5-7')).toMatchObject({ family: 'opus-5-7', known: true });
  });
});

describe('the prices in the settings while the board runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prices-'));
  const config = path.join(dir, 'queue.config.json');
  const was = process.env.QUEUE_CONFIG;
  let saves = 0;
  /** Saves the config file as a new version, also on a disk with a coarse clock. */
  const save = (own: object) => {
    fs.writeFileSync(config, JSON.stringify(own));
    const at = new Date(Date.now() + (saves += 1) * 5000);
    fs.utimesSync(config, at, at);
  };
  afterAll(() => {
    if (was === undefined) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = was;
    T.setPriceOverrides(undefined);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('new prices show in the next statistics without a restart, and the built-in ones come back when they are removed', () => {
    process.env.QUEUE_CONFIG = config;
    save({});
    const file = path.join(dir, 'queue.json');
    fs.writeFileSync(file, JSON.stringify({ tasks: [] }));
    const row = { time: new Date(Date.now() - 60_000).toISOString(), event: 'done', track: 'A-1', agent_id: 'a', agent_type: 'track', model: 'claude-opus-5-5', tokens: { output: MILL } };
    fs.writeFileSync(path.join(dir, 'times.jsonl'), `${JSON.stringify(row)}\n`);
    const board = statisticsData({
      ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: file, PLAN_FILE: path.join(dir, 'plans.json'), TIME_LOG: path.join(dir, 'times.jsonl'),
      revertedNow: () => new Set(), STAT_WORKER: false,
    });
    const shown = () => {
      const days = board.statistics(14).data.costPerDay as { usd: number }[];
      return [days.reduce((sum, d) => sum + d.usd, 0), board.usage()[0].usd];
    };
    expect(shown()).toEqual([20, 20]);
    save({ prices: { 'opus-5-5': { input: 1, output: 7, cache_read: 0.1 } } });
    expect(shown()).toEqual([7, 7]);
    save({});
    expect(shown()).toEqual([20, 20]);
  });
});

describe('track id from the mission', () => {
  it('prompt file with hyphen and a letter first (the old regex only took [A-Za-z0-9]+)', () => {
    expect(
      T.trackFromText('The mission is in C:\\x\\scratchpad\\prompt-A-1b.md and is binding'),
    ).toBe('A-1b');
    expect(T.trackFromText('prompt-B4-r2.md')).toBe('B4-r2');
  });

  it('"track <ID>" and "TRACK <ID>", but not ordinary words after "track"', () => {
    expect(T.trackFromText('You are track D-2b in the continuous queue.')).toBe('D-2b');
    expect(T.trackFromText('## TRACK C-E3a (title)')).toBe('C-E3a');
    expect(T.trackFromText('You are one track in a parallel wave')).toBeNull();
  });

  it('fix rounds belong to the task in the queue', () => {
    const queue = new Set(['B4', 'A-1b']);
    expect(T.taskIdFor('B4-r2', (x) => queue.has(x))).toBe('B4');
    expect(T.taskIdFor('A-1b', (x) => queue.has(x))).toBe('A-1b');
    expect(T.taskIdFor('unknown-r1', (x) => queue.has(x))).toBeNull();
  });
});

describe('transcriptAnalysis', () => {
  const line = (o: object) => JSON.stringify(o);
  const turn = (id: string, ts: string, usage: object, content: object[] = []) =>
    line({
      type: 'assistant',
      timestamp: ts,
      message: { id, model: 'claude-opus-5-5', usage, content: content },
    });
  const transcript = [
    line({
      type: 'user',
      timestamp: '2026-09-30T10:00:00Z',
      message: { content: 'You are track A-1b. The mission is in prompt-A-1b.md' },
    }),
    turn(
      'm1',
      '2026-09-30T10:00:05Z',
      {
        input_tokens: 10,
        output_tokens: 100,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 50_000,
        cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 0 },
      },
      [{ type: 'tool_use', id: 't1', name: 'Read' }],
    ),
    // Same message streamed over two lines: counted once.
    turn('m1', '2026-09-30T10:00:06Z', {
      input_tokens: 10,
      output_tokens: 120,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 50_000,
      cache_creation: { ephemeral_5m_input_tokens: 50_000, ephemeral_1h_input_tokens: 0 },
    }),
    turn(
      'm2',
      '2026-09-30T10:01:00Z',
      {
        input_tokens: 5,
        output_tokens: 50,
        cache_read_input_tokens: 50_000,
        cache_creation_input_tokens: 1_000,
      },
      [{ type: 'tool_use', id: 't2', name: 'Edit' }],
    ),
    // 8 minute pause: the cache (5 min) expired, the whole context written again.
    turn('m3', '2026-09-30T10:09:00Z', {
      input_tokens: 5,
      output_tokens: 50,
      cache_read_input_tokens: 20_000,
      cache_creation_input_tokens: 31_000,
      cache_creation: { ephemeral_5m_input_tokens: 31_000, ephemeral_1h_input_tokens: 0 },
    }),
  ].join('\n');

  it('tokens per type, turns deduplicated per message.id, track from the mission', () => {
    const a = T.analyzeTranscript(transcript);
    expect(a.modelTurns).toBe(3);
    expect(a.tokens.output).toBe(120 + 50 + 50);
    expect(a.tokens.cache_written).toBe(82_000);
    expect(a.tokens.cache_written_5m).toBe(82_000); // m2 without a split counts as 5 min
    expect(a.tokens.cache_written_1h).toBe(0);
    expect(a.track).toBe('A-1b');
    expect(a.model).toBe('claude-opus-5-5');
    expect(a.toolCall).toBe(2);
    expect(a.first_change_s).toBe(60);
  });

  it('cache expiry: pause over 5 min before a turn that writes more than it reads', () => {
    expect(T.analyzeTranscript(transcript).cache_expiry).toBe(1);
  });

  it('PC-5: cache_expiry_usd is the EXTRA cost of the expired turn: the write minus the read it replaced (m3: 31,000 written, 5 min)', () => {
    const a = T.analyzeTranscript(transcript) as unknown as { cache_expiry_usd: number };
    // 31,000 x ($5 write - $0.20 read) per MTok = $0.1488. Before PC-5 the whole write ($0.155) was counted.
    expect(a.cache_expiry_usd).toBeCloseTo(0.1488, 4);
    const whole = T.costUsd({ cache_written: 31_000, cache_written_5m: 31_000, cache_written_1h: 0 }, 'claude-opus-5-5');
    expect(a.cache_expiry_usd).toBeLessThan(whole);
  });

  it('cost_usd matches the prices', () => {
    const a = T.analyzeTranscript(transcript);
    expect(a.cost_usd).toBeCloseTo(Math.round(T.costUsd(a.tokens, 'claude-opus-5-5') * 100) / 100);
  });

  it('TIMECOST-FIRST-TS-1: ignores pre-start and stale non-message timestamps while keeping progress heartbeats', () => {
    const sample = [
      // Pre-start non-message rows with timestamps 7+ hours earlier (Claude Code 2.1.347+ parent snapshot/queue ops).
      line({ type: 'file-history-snapshot', timestamp: '2026-09-30T02:30:00Z' }),
      line({ type: 'queue-operation', timestamp: '2026-09-30T03:00:00Z' }),
      // First real message anchors `first` at 10:00:00Z.
      line({
        type: 'user',
        timestamp: '2026-09-30T10:00:00Z',
        message: { content: 'You are track T-1. The mission is in prompt-T-1.md' },
      }),
      // In-session progress heartbeats every 3 minutes during an 8-minute test run keep active_s clean (0 idle gaps).
      line({ type: 'progress', timestamp: '2026-09-30T10:03:00Z' }),
      line({ type: 'progress', timestamp: '2026-09-30T10:06:00Z' }),
      // Mid-stream stale non-message row from hours earlier must not pull `last` or `previousEntry` backwards.
      line({ type: 'file-history-snapshot', timestamp: '2026-09-30T04:00:00Z' }),
      turn(
        'm1',
        '2026-09-30T10:08:00Z',
        { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        [{ type: 'tool_use', id: 't1', name: 'Edit' }],
      ),
    ].join('\n');
    const a = T.analyzeTranscript(sample) as unknown as {
      duration_s: number;
      active_s: number;
      idle_gaps: number;
      first_change_s: number;
    };
    expect(a.duration_s).toBe(480);
    expect(a.active_s).toBe(480);
    expect(a.idle_gaps).toBe(0);
    expect(a.first_change_s).toBe(480);
  });
});

describe('deduplicated usage rows', () => {
  // Agent A stopped twice (cumulative rows), past midnight Norwegian time; agent B once.
  const rows: Row[] = [
    { time: '2026-09-29T21:00:00Z', event: 'start', track: 'A1', agent_id: 'a' },
    {
      time: '2026-09-29T21:30:00Z',
      event: 'done',
      track: 'A1',
      agent_id: 'a',
      agent_type: 'track',
      tokens: { output: MILL }, // 20 USD cumulative
    },
    {
      time: '2026-09-29T23:00:00Z', // 01:00 Norwegian time 30.09
      event: 'done',
      track: 'A1',
      agent_id: 'a',
      agent_type: 'track',
      tokens: { output: 1.5 * MILL }, // 30 USD cumulative: 10 USD new today
    },
    {
      time: '2026-09-30T10:00:00Z',
      event: 'done',
      track: 'A1',
      agent_id: 'r',
      agent_type: 'reviewer',
      tokens: { input: MILL }, // 4 USD
    },
    { time: '2026-09-30T11:00:00Z', event: 'gate', track: 'A1' },
  ];

  it('the sum is the last row per agent, never the sum of cumulative rows', () => {
    const o = T.summarizeCost(rows);
    expect(o.total).toBeCloseTo(34);
    expect(o.perType.find((t) => t.type === 'track')).toMatchObject({ usd: 30, agents: 1 });
    expect(o.perType.find((t) => t.type === 'reviewer')).toMatchObject({ usd: 4, agents: 1 });
  });

  it('usage is split by local day (the growth lands on the day it happened)', () => {
    expect(T.dayFor('2026-09-29T23:00:00Z')).toBe('2026-09-30');
    expect(T.dailyUsage(rows, '2026-09-29')).toBeCloseTo(20);
    expect(T.dailyUsage(rows, '2026-09-30')).toBeCloseTo(14);
    expect(T.summarizeCost(rows, { day: '2026-09-30' }).total).toBeCloseTo(14);
  });

  it('per class and per track (the review is counted on the track it was for)', () => {
    const o = T.summarizeCost(rows, { classFor: (s) => (s === 'A1' ? 'D' : null) });
    expect(o.perClass).toEqual([{ class: 'D', usd: 34 }]);
    expect(o.perTrack[0]).toMatchObject({ track: 'A1', usd: 34 });
  });

  it('--show shows only the last "done" row per agent, everything else unchanged', () => {
    const shown = T.deduplicateDone(rows);
    expect(shown.filter((r) => r.event === 'done' && r.agent_id === 'a')).toHaveLength(1);
    expect(shown.find((r) => r.agent_id === 'a' && r.event === 'done')?.time).toBe(
      '2026-09-29T23:00:00Z',
    );
    expect(shown).toHaveLength(rows.length - 1);
  });

  it('broken lines (concurrent writers) are skipped', () => {
    expect(T.readRows('{"a":1}\n{"half\n\n{"b":2}\n')).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe('PC-1: usageEvents carries the cache write split and the per-model growth', () => {
  // One agent, two cumulative rows, two models, 1 h writes. The second row adds 1M 1 h writes on Opus only.
  const by = (o1h: number, s1h: number) => ({
    'claude-opus-5-5': { turns: 1, tokens: { output: MILL, cache_written: o1h, cache_written_5m: 0, cache_written_1h: o1h } },
    'claude-sonnet-5-5': { turns: 1, tokens: { cache_written: s1h, cache_written_5m: 0, cache_written_1h: s1h } },
  });
  const rows = [
    { time: '2026-09-30T10:00:00Z', event: 'done', agent_id: 'a', agent_type: 'track', model: 'claude-opus-5-5', tokens: { output: MILL, cache_written: 1.5 * MILL, cache_written_5m: 0, cache_written_1h: 1.5 * MILL }, byModel: by(MILL, 0.5 * MILL) },
    { time: '2026-09-30T11:00:00Z', event: 'done', agent_id: 'a', agent_type: 'track', model: 'claude-opus-5-5', tokens: { output: MILL, cache_written: 2.5 * MILL, cache_written_5m: 0, cache_written_1h: 2.5 * MILL }, byModel: by(2 * MILL, 0.5 * MILL) },
  ];
  type Ev = { tokens: Tokens; byModel?: Record<string, { tokens: Tokens }> };
  const ev = T.usageEvents(rows as unknown as Row[]) as unknown as Ev[];

  it('the growth keeps cache_written_5m and cache_written_1h', () => {
    expect(ev[0].tokens).toMatchObject({ cache_written: 1.5 * MILL, cache_written_5m: 0, cache_written_1h: 1.5 * MILL });
    expect(ev[1].tokens).toMatchObject({ cache_written: MILL, cache_written_5m: 0, cache_written_1h: MILL });
  });

  it('the growth per model: the second event grew on Opus only', () => {
    expect(ev[0].byModel?.['claude-sonnet-5-5'].tokens.cache_written_1h).toBe(0.5 * MILL);
    expect(ev[1].byModel?.['claude-opus-5-5'].tokens).toMatchObject({ output: 0, cache_written_1h: MILL });
    expect(ev[1].byModel?.['claude-sonnet-5-5'].tokens.cache_written_1h ?? 0).toBe(0);
  });
});

describe('dayFor (pinned output, and one formatter per time zone)', () => {
  // The day is the local calendar date. Pinned across the Oslo DST changes (last Sunday of March and of October at
  // 01:00 UTC), month and year ends, and in other zones, so caching the formatter (review 2026-11-11, cost speed) cannot
  // move a row to another day.
  const CASES: [string, string, string][] = [
    ['2026-03-29T00:59:59Z', 'Europe/Oslo', '2026-03-29'], // 01:59:59 CET, just before the spring change
    ['2026-03-29T01:00:00Z', 'Europe/Oslo', '2026-03-29'], // 03:00 CEST
    ['2026-03-28T22:59:59Z', 'Europe/Oslo', '2026-03-28'], // 23:59:59 CET
    ['2026-03-28T23:00:00Z', 'Europe/Oslo', '2026-03-29'], // midnight CET
    ['2026-10-24T21:59:59Z', 'Europe/Oslo', '2026-10-24'], // 23:59:59 CEST
    ['2026-10-24T22:00:00Z', 'Europe/Oslo', '2026-10-25'], // midnight CEST, the night of the autumn change
    ['2026-10-25T00:30:00Z', 'Europe/Oslo', '2026-10-25'], // 02:30 CEST, the first of the two 02:30s
    ['2026-10-25T01:30:00Z', 'Europe/Oslo', '2026-10-25'], // 02:30 CET, the second
    ['2026-10-25T22:59:59Z', 'Europe/Oslo', '2026-10-25'], // 23:59:59 CET
    ['2026-10-25T23:00:00Z', 'Europe/Oslo', '2026-10-26'], // midnight CET
    ['2026-10-31T22:59:59Z', 'Europe/Oslo', '2026-10-31'], // month end
    ['2026-10-31T23:00:00Z', 'Europe/Oslo', '2026-11-01'],
    ['2026-12-31T23:00:00Z', 'Europe/Oslo', '2027-01-01'], // year end
    ['2026-03-01T04:59:59Z', 'America/New_York', '2026-02-28'], // Feb end, UTC-5
    ['2026-03-01T05:00:00Z', 'America/New_York', '2026-03-01'],
    ['2026-03-08T06:59:59Z', 'America/New_York', '2026-03-08'], // the US spring change (07:00 UTC)
    ['2026-11-01T03:59:59Z', 'America/New_York', '2026-10-31'], // EDT, before the US autumn change
    ['2026-11-01T04:00:00Z', 'America/New_York', '2026-11-01'],
    ['2026-10-31T23:59:59Z', 'UTC', '2026-10-31'],
    ['2026-11-01T00:00:00Z', 'UTC', '2026-11-01'],
    ['2026-04-04T13:00:00Z', 'Pacific/Kiritimati', '2026-04-05'], // UTC+14
    ['2026-10-31T23:00:00+01:00', 'Europe/Oslo', '2026-10-31'], // an offset in the input
  ];

  it('gives the pinned local date in every case, also when the zones are mixed call by call', () => {
    for (const [iso, tz, day] of CASES) expect(T.dayFor(iso, tz), `${iso} ${tz}`).toBe(day);
    // Interleaved (a cached formatter per zone must not leak into another zone).
    for (const [iso, tz, day] of [...CASES].reverse()) expect(T.dayFor(iso, tz), `${iso} ${tz}`).toBe(day);
  });

  it('the default zone is the machine zone (TZ, Europe/Oslo in the tests), invalid input is null, an unknown zone throws', () => {
    expect(T.dayFor('2026-10-24T22:00:00Z')).toBe('2026-10-25');
    expect(T.dayFor('not a date')).toBeNull();
    expect(T.dayFor('not a date', 'No/Such_Zone')).toBeNull(); // the date is checked first, as before
    expect(() => T.dayFor('2026-10-24T22:00:00Z', 'No/Such_Zone')).toThrow(RangeError);
    // A failed zone is not remembered as good: the next call throws again.
    expect(() => T.dayFor('2026-10-24T22:00:00Z', 'No/Such_Zone')).toThrow(RangeError);
  });

  it('builds one Intl.DateTimeFormat per zone, not one per call (it was 12 s of a 21 s `ravenseat cost`)', () => {
    const Real = Intl.DateTimeFormat;
    let made = 0;
    const Counting = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      made++;
      return new Real(...args);
    } as unknown as typeof Intl.DateTimeFormat;
    Object.assign(Counting, Real);
    Intl.DateTimeFormat = Counting;
    try {
      for (let i = 0; i < 1000; i++) T.dayFor(new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(), 'Asia/Tokyo');
      for (let i = 0; i < 1000; i++) T.dayFor(new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(), 'Australia/Sydney');
    } finally {
      Intl.DateTimeFormat = Real;
    }
    expect(made).toBeLessThanOrEqual(2);
  });
});

// =============================================================
// transcriptMetrics.test.ts: the transcript metrics in the done rows and their readers.
//   - per-model split and pricing (lib/timeCost.js PRICE_TABLE, priceFor, the `prices` override, byModel, costOf)
//   - tool calls and errors per tool name, API error entries (rate limit, overloaded, other)
//   - active time (gaps longer than the idle threshold left out)
//   - killed agents: a done row with killed: true from the transcript (lib/timeLogRows.js and `ravenseat cost measure`),
//     never counted twice when a real done row arrives later
//   - older rows without the new fields still work (lib/transcriptMetrics.js metricsSummary)
//   - TM-3 guard: a ratchet on the whole-file transcript reads in plugin/scripts (no new one, a removed one stays out)
//   - TM-1 streaming: readLines (chunk edges, multibyte, offset), analyzeTranscript over lines = over the text,
//     transcriptDigest gives the text readers the same answers, and hook-time.mjs streams the file
// =============================================================
import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

type Tokens = Record<string, number>;
type Row = Record<string, unknown>;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost') as {
  costUsd: (t: Tokens, model?: string) => number;
  costOf: (r: Row) => number;
  priceFor: (m: string) => { price: Record<string, number>; family: string; known: boolean };
  setPriceOverrides: (o: unknown) => void;
  transcriptDigest: (l: Iterable<string>) => { stat: Row; text: string; lines: number };
  analyzeTranscript: (t: string | Iterable<string>, o?: { idleGapMin?: number }) => {
    tokens: Tokens;
    modelTurns: number;
    toolCall: number;
    model: string | null;
    byModel: Record<string, { turns: number; tokens: Tokens; cost_usd: number }>;
    tools: Record<string, { calls: number; errors: number }>;
    api_errors: { rate_limit: number; overloaded: number; other: number };
    duration_s: number | null;
    active_s: number | null;
    idle_gaps: number;
    cost_usd: number;
    track: string | null;
  };
  usageEvents: (r: Row[]) => { agent: string; usd: number; assumed: boolean }[];
  summarizeCost: (r: Row[]) => { total: number; assumed: boolean };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/timeLogRows') as {
  agentsWithoutDone: (rows: Row[], o?: { from?: string | null }) => Row[];
  killedDoneRow: (a: { start: Row; stat: Row; time?: string }) => Row;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const M = require('../../../../plugin/scripts/orchestrator/lib/transcriptMetrics') as {
  metricsSummary: (
    rows: Row[],
    o?: { day?: string | null; from?: number | null; to?: number | null },
  ) => {
    perModel: { model: string; known: boolean; usd: number; turns: number; share: number }[];
    tools: { name: string; calls: number; errors: number; errorRate: number | null }[];
    toolTotal: { calls: number; errors: number; errorRate: number | null };
    apiErrors: { rate_limit: number; overloaded: number; other: number };
    time: { active_s: number; duration_s: number; idle_gaps: number; rowsWithActive: number };
    agents: number;
    killed: number;
    total_usd: number;
    assumed: boolean;
  };
  metricsLines: (m: unknown) => string[];
};

const MILL = 1_000_000;
const T0 = Date.parse('2026-10-20T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

/** A transcript line: an assistant turn with usage (and optional tool calls). */
const turn = (id: string, s: number, model: string, usage: Tokens, tools: { id: string; name: string }[] = []) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(s),
    message: {
      id,
      model,
      usage,
      content: tools.map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: {} })),
    },
  });
/** A user entry with tool results (is_error per id). */
const results = (s: number, list: { id: string; error?: boolean }[]) =>
  JSON.stringify({
    type: 'user',
    timestamp: at(s),
    message: {
      role: 'user',
      content: list.map((r) => ({ type: 'tool_result', tool_use_id: r.id, is_error: r.error ?? false, content: 'x' })),
    },
  });
const mission = (s: number, text: string) =>
  JSON.stringify({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } });
/** An API error entry as Claude Code writes it (model <synthetic>, isApiErrorMessage, apiErrorStatus, error). */
const apiError = (s: number, fields: Row, text: string) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(s),
    ...fields,
    message: {
      id: `err-${s}`,
      model: '<synthetic>',
      usage: { input_tokens: 0, output_tokens: 0 },
      content: [{ type: 'text', text }],
    },
  });

afterEach(() => T.setPriceOverrides(null));

describe('prices per model family', () => {
  it('has its own price per family; the specific version wins over the family', () => {
    T.setPriceOverrides(null);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-opus-5-5')).toBeCloseTo(24);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-opus-4-8')).toBeCloseTo(30);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-sonnet-5-5')).toBeCloseTo(12);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-sonnet-4-6')).toBeCloseTo(18);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-haiku-5-5')).toBeCloseTo(0.6);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-haiku-4-5')).toBeCloseTo(6);
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-fable-5-1')).toBeCloseTo(60);
    // Cache reads per model; cache writes 1.25x (5 min) and 2x (1 h) the input price.
    expect(T.costUsd({ cache_read: MILL }, 'claude-fable-5-1')).toBeCloseTo(0.25);
    expect(T.costUsd({ cache_read: MILL }, 'claude-fable-5')).toBeCloseTo(1);
    expect(T.costUsd({ cache_written: MILL, cache_written_5m: MILL, cache_written_1h: 0 }, 'claude-sonnet-5')).toBeCloseTo(2.5);
    expect(T.costUsd({ cache_written: MILL, cache_written_5m: 0, cache_written_1h: MILL }, 'claude-sonnet-5')).toBeCloseTo(4);
    // A suffix or a provider prefix still hits the family.
    expect(T.priceFor('claude-opus-5-5[1m]').family).toBe('opus-5-5');
    expect(T.priceFor('us.anthropic.claude-sonnet-5-5').family).toBe('sonnet-5-5');
  });

  it('F3: Fable 5.2, Mythos 5.2 and Sonnet 5.5 have their own rows (cache reads below the family rate)', () => {
    T.setPriceOverrides(null);
    // Fable 5.2 and Mythos 5.2: $8 / $40, cache reads $0.20 (0.025x), not Fable 5's $10 / $50 and $1.
    for (const id of ['claude-fable-5-2', 'claude-mythos-5-2']) {
      expect(T.priceFor(id).family, id).toBe('fable-5-2');
      expect(T.costUsd({ input: MILL, output: MILL }, id), id).toBeCloseTo(48);
      expect(T.costUsd({ cache_read: MILL }, id), id).toBeCloseTo(0.2);
      expect(T.costUsd({ cache_written: MILL, cache_written_5m: MILL, cache_written_1h: 0 }, id), id).toBeCloseTo(10);
      expect(T.costUsd({ cache_written: MILL, cache_written_5m: 0, cache_written_1h: MILL }, id), id).toBeCloseTo(16);
    }
    // Sonnet 5.5: the same $2 / $10 as Sonnet 5, cache reads $0.10 (0.05x) instead of $0.20.
    expect(T.priceFor('claude-sonnet-5-5').family).toBe('sonnet-5-5');
    expect(T.costUsd({ cache_read: MILL }, 'claude-sonnet-5-5')).toBeCloseTo(0.1);
    expect(T.costUsd({ cache_read: MILL }, 'claude-sonnet-5')).toBeCloseTo(0.2);
    // The rows that were right stay: Fable 5.1 / Mythos 5.1 $0.25, Fable 5 / Mythos 5 $1.
    expect(T.costUsd({ cache_read: MILL }, 'claude-mythos-5-1')).toBeCloseTo(0.25);
    expect(T.costUsd({ cache_read: MILL }, 'claude-mythos-5')).toBeCloseTo(1);
  });

  it('prices an unknown model as Opus 5.5 and marks it assumed', () => {
    T.setPriceOverrides(null);
    expect(T.priceFor('some-other-model').known).toBe(false);
    expect(T.costUsd({ input: MILL }, 'some-other-model')).toBeCloseTo(4);
    const rows = [{ time: at(0), event: 'done', agent_id: 'a', tokens: { input: MILL }, model: 'some-other-model' }];
    expect(T.summarizeCost(rows).assumed).toBe(true);
  });

  it('the per model lines name the row an assumed price came from', () => {
    T.setPriceOverrides(null);
    const row = (agent_id: string, model: string) => ({ time: at(0), event: 'done', agent_id, tokens: { input: MILL }, model });
    const rows = [row('a', 'claude-opus-5-7'), row('b', 'claude-opus-5-6')];
    const lines = M.metricsLines(M.metricsSummary(rows));
    expect(lines.find((l) => l.includes('claude-opus-5-7'))).toContain('(no own price: assumed, priced as opus)');
    expect(lines.find((l) => l.includes('claude-opus-5-6'))).not.toContain('assumed');
  });

  it('the `prices` override wins (exact id or a part of it); cache writes follow its input price', () => {
    T.setPriceOverrides({ 'opus-4-1': { input: 15, output: 75, cache_read: 1.5 } });
    expect(T.costUsd({ input: MILL, output: MILL }, 'claude-opus-4-1')).toBeCloseTo(90);
    expect(T.costUsd({ cache_written: MILL, cache_written_5m: MILL, cache_written_1h: 0 }, 'claude-opus-4-1')).toBeCloseTo(18.75);
    // Other models keep the table.
    expect(T.costUsd({ input: MILL }, 'claude-opus-5-5')).toBeCloseTo(4);
  });
});

describe('analyzeTranscript: per model, tools, API errors and active time', () => {
  const text = [
    mission(0, 'Read prompt-A-1.md and build it'),
    turn('m1', 10, 'claude-opus-5-5', { input_tokens: MILL, output_tokens: 0 }, [
      { id: 't1', name: 'Bash' },
      { id: 't2', name: 'Read' },
    ]),
    results(20, [{ id: 't1', error: true }, { id: 't2' }]),
    // The same streamed message again (same id): counted once.
    turn('m1', 21, 'claude-opus-5-5', { input_tokens: MILL, output_tokens: 0 }),
    turn('m2', 30, 'claude-sonnet-5-5', { input_tokens: 0, output_tokens: MILL }, [{ id: 't3', name: 'Bash' }]),
    results(40, [{ id: 't3', error: true }]),
    apiError(50, { isApiErrorMessage: true, apiErrorStatus: 529, error: 'server_error' }, 'API Error: 529 Overloaded.'),
    apiError(60, { isApiErrorMessage: true, apiErrorStatus: 429, error: 'rate_limit' }, 'API Error: Request rejected (429)'),
    // Older or other versions: only the text tells the kind.
    apiError(70, { isApiErrorMessage: true }, 'API Error: rate limit reached'),
    apiError(80, { isApiErrorMessage: true, apiErrorStatus: 500 }, 'API Error: 500 Internal server error'),
    // A 20 minute pause (idle), then one more Opus turn.
    turn('m3', 80 + 20 * 60, 'claude-opus-5-5', { input_tokens: MILL, output_tokens: 0 }),
  ].join('\n');

  it('splits tokens and cost per model; cost_usd is the sum; model is the most used one', () => {
    const t = T.analyzeTranscript(text);
    expect(Object.keys(t.byModel).sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(t.byModel['claude-opus-5-5'].turns).toBe(2);
    expect(t.byModel['claude-opus-5-5'].tokens.input).toBe(2 * MILL);
    expect(t.byModel['claude-opus-5-5'].cost_usd).toBeCloseTo(8);
    expect(t.byModel['claude-sonnet-5-5'].cost_usd).toBeCloseTo(10);
    expect(t.cost_usd).toBeCloseTo(18);
    expect(t.model).toBe('claude-opus-5-5');
    // The API error entries are not model turns and not a model.
    expect(t.modelTurns).toBe(3);
    expect(t.byModel['<synthetic>']).toBeUndefined();
    // The row's cost is the per-model sum, not all tokens at the most used model's price.
    expect(T.costOf({ tokens: t.tokens, model: t.model, byModel: t.byModel })).toBeCloseTo(18);
    expect(T.costOf({ tokens: t.tokens, model: t.model })).toBeCloseTo(28);
  });

  it('counts tool calls and errors per tool name and the API errors by kind', () => {
    const t = T.analyzeTranscript(text);
    expect(t.tools).toEqual({ Bash: { calls: 2, errors: 2 }, Read: { calls: 1, errors: 0 } });
    expect(t.toolCall).toBe(3);
    expect(t.api_errors).toEqual({ rate_limit: 2, overloaded: 1, other: 1 });
  });

  it('F1: the 2.1.317+ form of an API error (a system api_error row) is counted too, by status, code or text', () => {
    // Invented rows in the new form: { type: 'system', subtype: 'api_error', error, retryInMs, retryAttempt, maxRetries }.
    // What error holds is not confirmed (W3 fixtures), so a code, a status object and a nested error type are tried.
    const sys = (s: number, error: unknown) =>
      JSON.stringify({ type: 'system', subtype: 'api_error', timestamp: at(s), error, retryInMs: 1000, retryAttempt: 1, maxRetries: 10 });
    const t = T.analyzeTranscript(
      [
        sys(1, 'rate_limit'),
        sys(2, { status: 429 }),
        sys(3, { status: 529, error: { type: 'overloaded_error', message: 'Overloaded' } }),
        sys(4, 'overloaded'),
        sys(5, { status: 500 }),
        // Other system rows and unknown row types are not API errors.
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: at(6) }),
        JSON.stringify({ type: 'api-request', timestamp: at(7) }),
        apiError(8, { isApiErrorMessage: true, apiErrorStatus: 429, error: 'rate_limit' }, 'API Error: 429'),
      ].join('\n'),
    );
    expect(t.api_errors).toEqual({ rate_limit: 3, overloaded: 2, other: 1 });
    expect(t.modelTurns).toBe(0);
    expect(T.apiErrorKind({ type: 'system', subtype: 'api_error', error: 'rate_limit' })).toBe('rate_limit');
    expect(T.apiErrorKind({ type: 'system', subtype: 'compact_boundary' })).toBeNull();
  });

  it('active time leaves out gaps longer than the idle threshold; duration_s stays the wall time', () => {
    const t = T.analyzeTranscript(text);
    expect(t.duration_s).toBe(80 + 20 * 60);
    expect(t.idle_gaps).toBe(1);
    expect(t.active_s).toBe(80);
    // A threshold above the gap: everything is active.
    const wide = T.analyzeTranscript(text, { idleGapMin: 30 });
    expect(wide.idle_gaps).toBe(0);
    expect(wide.active_s).toBe(80 + 20 * 60);
  });
});

describe('killed agents (lib/timeLogRows.js)', () => {
  const start = (agent: string, s: number) => ({
    time: at(s),
    wave: 'w1',
    track: agent.slice(0, 12),
    event: 'start',
    agent_id: agent,
    agent_type: 'track',
  });

  it('finds the agents with a start row and no done row, from the given time', () => {
    const rows = [
      start('a', 0),
      start('b', 10),
      { time: at(20), event: 'done', agent_id: 'b', tokens: {} },
      start('c', 100),
    ];
    expect(R.agentsWithoutDone(rows).map((r) => r.agent_id)).toEqual(['a', 'c']);
    expect(R.agentsWithoutDone(rows, { from: at(50) }).map((r) => r.agent_id)).toEqual(['c']);
  });

  it('the killed done row has the analysis, killed: true and the start row ids; a later real done row is not double counted', () => {
    const stat = T.analyzeTranscript(
      [mission(0, 'TRACK B-2 go'), turn('m1', 5, 'claude-opus-5-5', { input_tokens: 0, output_tokens: MILL })].join('\n'),
    );
    const killed = R.killedDoneRow({ start: start('k', 0), stat, time: at(600) });
    expect(killed).toMatchObject({
      event: 'done',
      killed: true,
      cumulative: true,
      agent_id: 'k',
      agent_type: 'track',
      wave: 'w1',
      track: 'B-2',
      cost_usd: 20,
    });
    // The agent was alive after all: a real done row arrives later with the whole transcript (cumulative).
    const later = {
      ...killed,
      time: at(900),
      killed: undefined,
      tokens: { ...stat.tokens, output: 2 * MILL },
      byModel: { 'claude-opus-5-5': { turns: 2, tokens: { ...stat.tokens, output: 2 * MILL }, cost_usd: 40 } },
    };
    const rows = [start('k', 0), killed, later];
    const total = T.usageEvents(rows).reduce((s, h) => s + h.usd, 0);
    expect(total).toBeCloseTo(40);
    const m = M.metricsSummary(rows);
    expect(m.total_usd).toBeCloseTo(40);
    // Not killed after all: the last row decides.
    expect(m.killed).toBe(0);
    expect(M.metricsSummary([start('k', 0), killed]).killed).toBe(1);
  });
});

describe('metricsSummary: growth per agent and older rows', () => {
  it('sums the growth per agent (cumulative rows), per model, tools, API errors and active time', () => {
    const rows = [
      // Agent a: two cumulative rows.
      {
        time: at(100),
        event: 'done',
        agent_id: 'a',
        tokens: { input: MILL },
        byModel: { 'claude-opus-5-5': { turns: 1, tokens: { input: MILL } } },
        tools: { Bash: { calls: 4, errors: 1 } },
        api_errors: { rate_limit: 1, overloaded: 0, other: 0 },
        duration_s: 100,
        active_s: 60,
        idle_gaps: 1,
      },
      {
        time: at(200),
        event: 'done',
        agent_id: 'a',
        tokens: { input: MILL, output: MILL },
        byModel: {
          'claude-opus-5-5': { turns: 1, tokens: { input: MILL } },
          'claude-haiku-5-5': { turns: 3, tokens: { output: MILL } },
        },
        tools: { Bash: { calls: 6, errors: 1 }, Edit: { calls: 2, errors: 1 } },
        api_errors: { rate_limit: 1, overloaded: 2, other: 0 },
        duration_s: 200,
        active_s: 120,
        idle_gaps: 1,
      },
      // An older row: no byModel, tools or active time. Priced by its one model.
      { time: at(300), event: 'done', agent_id: 'old', tokens: { output: MILL }, model: 'claude-sonnet-5', modelTurns: 2 },
    ];
    const m = M.metricsSummary(rows);
    expect(m.agents).toBe(2);
    const byName = Object.fromEntries(m.perModel.map((x) => [x.model, x]));
    expect(byName['claude-opus-5-5'].usd).toBeCloseTo(4);
    expect(byName['claude-opus-5-5'].turns).toBe(1);
    expect(byName['claude-haiku-5-5'].usd).toBeCloseTo(0.5);
    expect(byName['claude-sonnet-5'].usd).toBeCloseTo(10);
    expect(byName['claude-sonnet-5'].turns).toBe(2);
    expect(m.total_usd).toBeCloseTo(14.5);
    // The same total as the budget guard's numbers (usageEvents).
    expect(T.usageEvents(rows).reduce((s, h) => s + h.usd, 0)).toBeCloseTo(14.5);
    expect(m.tools).toEqual([
      { name: 'Bash', calls: 6, errors: 1, errorRate: 16.7 },
      { name: 'Edit', calls: 2, errors: 1, errorRate: 50 },
    ]);
    expect(m.toolTotal).toEqual({ calls: 8, errors: 2, errorRate: 25 });
    expect(m.apiErrors).toEqual({ rate_limit: 1, overloaded: 2, other: 0 });
    // Only rows with an active time count in the time part (the old row adds no wall time).
    expect(m.time).toEqual({ active_s: 120, duration_s: 200, idle_gaps: 1, rowsWithActive: 2 });
    // A window gets only the growth in it.
    const late = M.metricsSummary(rows, { from: T0 + 150_000 });
    expect(late.tools.find((x) => x.name === 'Bash')?.calls).toBe(2);
    expect(late.time.active_s).toBe(60);
    const lines = M.metricsLines(m).join('\n');
    expect(lines).toMatch(/Per model:/);
    expect(lines).toMatch(/Bash\s+6 calls\s+1 errors\s+16\.7 %/);
    expect(lines).toMatch(/API errors: 1 rate limit \(429\), 2 overloaded \(529\), 0 other/);
    expect(lines).toMatch(/Active time: 2 min of 3 min wall time/);
  });

  it('older logs with only model and tokens still give a summary and the same cost as before', () => {
    const rows = [{ time: at(0), event: 'done', agent_id: 'x', tokens: { output: MILL }, model: 'claude-opus-5-5' }];
    const m = M.metricsSummary(rows);
    expect(m.perModel).toMatchObject([{ model: 'claude-opus-5-5', usd: 20 }]);
    expect(m.tools).toEqual([]);
    expect(m.time.rowsWithActive).toBe(0);
    expect(T.usageEvents(rows)[0].usd).toBeCloseTo(20);
    expect(M.metricsSummary([]).agents).toBe(0);
    expect(M.metricsLines(M.metricsSummary([]))).toEqual([]);
  });
});

// ---- Process: `ravenseat cost measure` against a temporary queue writes the killed agent's row once ----
describe('queue.mjs cost measure: a killed agent is measured from its transcript', () => {
  const ORCHESTRATOR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const temporary: string[] = [];
  afterEach(() => {
    for (const f of temporary.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  it('writes one killed done row, counts its cost and does not write it again', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-killed-'));
    temporary.push(folder);
    const now = Date.now();
    const iso = (min: number) => new Date(now - min * 60_000).toISOString();
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        resolved: [],
        projects: {},
        tasks: [
          { id: 'X-1', title: 'x', domain: 'a', class: 'K', status: 'running', started: iso(120), mission: 'm' },
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const log = path.join(folder, 'times.jsonl');
    const startRow = (agent: string, min: number) =>
      JSON.stringify({ time: iso(min), wave: 'w', track: agent, event: 'start', agent_id: agent, agent_type: 'track' });
    fs.writeFileSync(log, [startRow('killed1', 100), startRow('fresh1', 90), startRow('other1', 80)].join('\n') + '\n');
    const transcripts = path.join(folder, 'transcripts');
    const write = (agent: string, text: string, oldMin: number | null) => {
      const dir = path.join(transcripts, 'session-1', 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `agent-${agent}.jsonl`);
      fs.writeFileSync(file, text);
      if (oldMin != null) {
        const t = new Date(now - oldMin * 60_000);
        fs.utimesSync(file, t, t);
      }
    };
    const usage = { input_tokens: 0, output_tokens: MILL };
    // The killed agent: its mission names the task; quiet for an hour.
    write('killed1', [mission(0, 'Read prompt-X-1.md'), turn('m1', 5, 'claude-opus-5-5', usage)].join('\n'), 60);
    // Written just now: may be alive, left for the next measurement.
    write('fresh1', [mission(0, 'Read prompt-X-1.md'), turn('m1', 5, 'claude-opus-5-5', usage)].join('\n'), null);
    // Another task's agent: never part of X-1.
    write('other1', [mission(0, 'Read prompt-Y-9.md'), turn('m1', 5, 'claude-opus-5-5', usage)].join('\n'), 60);
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: log,
      QUEUE_TRANSCRIPTS: transcripts,
    });
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ORCHESTRATOR, 'queue.mjs'), ...args], { encoding: 'utf8', env });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const killedRows = () =>
      fs
        .readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((r) => r.event === 'done' && r.killed);

    const first = run('cost', 'measure', 'X-1');
    expect(first.code, first.error).toBe(0);
    expect(first.out).toMatch(/Cost X-1: \$20 \(1 agent\(s\)/);
    expect(killedRows().map((r) => [r.agent_id, r.track, r.cost_usd])).toEqual([['killed1', 'X-1', 20]]);
    expect(killedRows()[0].byModel['claude-opus-5-5'].turns).toBe(1);

    // Again: the done row exists now, so nothing new is written and the cost is the same.
    const second = run('cost', 'measure', 'X-1');
    expect(second.out).toMatch(/Cost X-1: \$20 \(1 agent\(s\)/);
    expect(killedRows()).toHaveLength(1);
  });
});

// ---- TM-3 guard: no new whole-file read of a transcript (review 2026-12-10 section 6.2) ----
// Subagent transcripts are 0.5 MB median and up to 25 MB; a whole-file read on every SubagentStop is the memory spike.
// A transcript is read as a stream, from a saved offset or as a tail (lib/clients/claude/transcript.js readSlice and
// readTail, or readLines, the streaming reader from TM-1). The sites below are the whole reads left after TM-1 (in
// files TM-STREAM did not own; follow-up tasks replace them). The guard is a ratchet:
//   - a file with MORE whole reads than its count here, or a file not listed, fails (a new whole read came in);
//   - a file with FEWER fails too, so the count here is lowered in the same change and the read cannot come back.
// Detection: a `readFileSync(` call (or `fs.readFile(` / `fsp.readFile(`) whose own line or the 4 lines above it say "transcript",
// and that is not the read of a .json file (JSON.parse on the line). Plain heuristics, on purpose: a site the guard
// cannot see is a gap to close here, never a reason to make the reader cleverer.
const WHOLE_TRANSCRIPT_READS: Record<string, number> = {
  // TM-1 (streamed, now 0): hook-time.mjs (SubagentStop and --analyser), cli/tracks.mjs readTranscript, the board's
  // readSmallTranscript (queue-board/data/tracks.mjs).
  // TM-STREAM-2 (streamed, now 0): cli/cost.mjs "Turns and tools" and --reads (TR.readLines), the retired
  // hook-context.mjs cost notice (gone since GUARD-RETIRE-B5b); readAgentTranscript has no product caller left.
};

/** The whole-file transcript reads in one source text: the 1-based line numbers. */
function wholeTranscriptReads(text: string): number[] {
  const lines = text.split('\n');
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (!/\breadFileSync\s*\(|\b(fs|fsp|promises)\.readFile\s*\(/.test(line)) return;
    if (/JSON\.parse|\.json['"`]/.test(line)) return;
    const window = lines.slice(Math.max(0, i - 4), i + 1).join('\n');
    if (/transcript/i.test(window)) out.push(i + 1);
  });
  return out;
}

/** The product sources under plugin/scripts (no tests, no node_modules, no dot folders). */
function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '__tests__' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
}

describe('TM-3 guard: whole-file transcript reads', () => {
  it('the detector sees a whole read near a transcript and leaves tails, slices and .json reads alone', () => {
    const hookLike = [
      'const tp = input.agent.transcript;',
      'if (tp && fs.statSync(tp).size <= MAX) {',
      "  stat = analyser(fs.readFileSync(tp, 'utf8'));",
      '}',
    ].join('\n');
    expect(wholeTranscriptReads(hookLike)).toEqual([3]);
    const ok = [
      '// the transcript tail',
      'const tail = TR.readTail(transcriptPath, 64 * 1024);',
      'const head = readSlice(transcriptPath, 0, 4096);',
      'return file ? C.canary.readFile(file) : null; // the transcript tail summary',
      "const meta = JSON.parse(fs.readFileSync(transcriptMeta, 'utf8'));",
      '',
      '',
      '',
      '',
      '',
      "const log = fs.readFileSync('test-runs.jsonl', 'utf8');",
    ].join('\n');
    expect(wholeTranscriptReads(ok)).toEqual([]);
  });

  it('no file has more (or fewer) whole transcript reads than the ratchet allows', () => {
    const root = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts');
    const found: Record<string, number[]> = {};
    for (const file of sourceFiles(root)) {
      const at = wholeTranscriptReads(fs.readFileSync(file, 'utf8'));
      if (at.length) found[path.relative(root, file).split(path.sep).join('/')] = at;
    }
    const problems: string[] = [];
    for (const [file, at] of Object.entries(found)) {
      const allowed = WHOLE_TRANSCRIPT_READS[file] ?? 0;
      if (at.length > allowed)
        problems.push(
          `${file}:${at.join(',')} reads a transcript whole (${at.length}, allowed ${allowed}): ` +
            'read it as a stream, from a saved offset or as a tail (lib/clients/claude/transcript.js readSlice/readTail)',
        );
    }
    for (const [file, allowed] of Object.entries(WHOLE_TRANSCRIPT_READS)) {
      const n = found[file]?.length ?? 0;
      if (n < allowed)
        problems.push(
          `${file}: ${n} whole transcript read(s), the ratchet says ${allowed}: lower WHOLE_TRANSCRIPT_READS in ` +
            'transcriptMetrics.test.ts so the read cannot come back',
        );
    }
    expect(problems).toEqual([]);
  });
});

// ---- TM-1: the streaming reader (lib/clients/claude/transcript.js readLines) and its readers ----
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TRS = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js') as {
  readLines: (f: string, o?: { start?: number; chunkBytes?: number; strict?: boolean }) => Generator<string>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js') as {
  lastAnswer: (t: string) => string | null;
  firstUserMessage: (t: string) => string | null;
};

// TEST-BRITTLE-1: every transcript read in a cost path goes through the safe reader with strict: true. Returns the
// offending snippets: a TR.readLines call without `{ strict: true }`, or a direct fs read of the transcript path
// (`file` or `f.file`; the `.meta.json` sibling read through `.replace(` is not a transcript read).
function unsafeTranscriptReads(src: string): string[] {
  const bad: string[] = [];
  // cicd-RV52: the arguments up to the matching parenthesis, so a call whose argument holds parentheses
  // (TR.readLines(path.join(d, f))) is checked too; an unclosed call is unsafe.
  for (const m of src.matchAll(/TR\.readLines\(/g)) {
    const from = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let k = from;
    for (; k < src.length && depth > 0; k++) {
      if (src[k] === '(') depth++;
      else if (src[k] === ')') depth--;
    }
    const args = depth === 0 ? src.slice(from, k - 1) : null;
    // COST-BIGFILE-1: the options object may hold more keys (a `start` offset, or one with an object of its own), as long
    // as it holds strict: true itself, not in the nested object.
    if (args == null || !/,\s*\{(?:[^{}]|\{[^{}]*\})*\bstrict:\s*true\b(?:[^{}]|\{[^{}]*\})*\}\s*$/.test(args)) bad.push(src.slice(m.index, k));
  }
  for (const m of src.matchAll(/fs\.(?:readFileSync|createReadStream|openSync|readSync)\(\s*(?:f\.)?file\b(?!\.replace\()[^)]*\)/g)) {
    bad.push(m[0]);
  }
  return bad;
}

describe('TM-1: transcripts are streamed, never read whole', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmpFile = (text: string) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-stream-'));
    dirs.push(d);
    const f = path.join(d, 'agent-x.jsonl');
    fs.writeFileSync(f, text, 'utf8');
    return f;
  };
  const answer = (s: number, text: string) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: at(s),
      message: {
        id: `a${s}`,
        model: 'claude-opus-5-5',
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: 'text', text }],
      },
    });
  const transcript = [
    mission(0, 'track TM-9: do the thing (æøå 漢字)'),
    turn('m1', 10, 'claude-opus-5-5', { input_tokens: 100, output_tokens: 50 }, [{ id: 't1', name: 'Edit' }]),
    results(20, [{ id: 't1', error: true }]),
    answer(30, 'first answer ✓'),
    results(40, [{ id: 'none' }]),
    answer(50, 'RESULT status=DONE ünïcödé'),
    '{"type":"assistant","half',
  ].join('\n');

  it('readLines gives the same lines at every chunk size, multibyte characters kept whole', () => {
    const f = tmpFile(transcript);
    const want = transcript.split('\n');
    for (const chunkBytes of [1, 2, 3, 7, 64, 1 << 16]) expect([...TRS.readLines(f, { chunkBytes })]).toEqual(want);
  });

  it('readLines searches each character once, also in a line far longer than a chunk', () => {
    const long = 'x'.repeat(64_000);
    const f = tmpFile(`a\n${long}\nb\n`);
    const real = String.prototype.split;
    let searched = 0;
    let got: string[];
    String.prototype.split = function (this: string, ...a: unknown[]) {
      if (a[0] === '\n') searched += this.length;
      return (real as (...x: unknown[]) => string[]).apply(this, a);
    } as typeof real;
    try {
      got = [...TRS.readLines(f, { chunkBytes: 64 })];
    } finally {
      String.prototype.split = real;
    }
    expect(got).toEqual(['a', long, 'b']);
    expect(searched).toBe(fs.statSync(f).size);
  });

  it('readLines starts at a saved byte offset and gives nothing for a missing file', () => {
    const f = tmpFile('a\nbb\nccc\n');
    expect([...TRS.readLines(f, { start: 2 })]).toEqual(['bb', 'ccc']);
    expect([...TRS.readLines(f + '.missing')]).toEqual([]);
  });

  it('OPT-11: a read error part way gives the lines so far, or with strict: true an error, so a cost path never counts a partial read as whole', () => {
    const f = tmpFile('a\nbb\nccc\ndddd\n');
    const real = fs.readSync;
    let calls = 0;
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(((...a: Parameters<typeof fs.readSync>) => {
      if (++calls === 2) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
      return (real as (...x: unknown[]) => number)(...a);
    }) as typeof fs.readSync);
    try {
      expect([...TRS.readLines(f, { chunkBytes: 4 })]).toEqual(['a', 'bb']);
      calls = 0;
      expect(() => [...TRS.readLines(f, { chunkBytes: 4, strict: true })]).toThrow(/partial read.*EIO/);
    } finally {
      spy.mockRestore();
    }
    // strict: a missing file is an error too (the default gives no lines, as before)
    expect(() => [...TRS.readLines(f + '.missing', { strict: true })]).toThrow();
    expect([...TRS.readLines(f, { strict: true })]).toEqual(['a', 'bb', 'ccc', 'dddd']);
    // the cost paths that need complete data ask for strict reads (a partial transcript is skipped, never counted)
    const orch = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
    const cost = fs.readFileSync(path.join(orch, 'cli', 'cost.mjs'), 'utf8');
    // TEST-BRITTLE-1: a guard on the rule, not a count of calls. Adding or moving a strict read passes; a read that
    // skips strict, or reads the transcript file whole, fails. The self-check below proves the guard still bites.
    expect(cost).toMatch(/TR\.readLines\(/);
    expect(unsafeTranscriptReads(cost)).toEqual([]);
    expect(unsafeTranscriptReads('x(TR.readLines(f.file, { strict: true }));\ny(TR.readLines(file, { strict: true }));')).toEqual([]);
    expect(unsafeTranscriptReads('const m = fs.readFileSync(f.file.replace(/\\.jsonl$/, ".meta.json"), "utf8");')).toEqual([]);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file));')).toHaveLength(1);
    expect(unsafeTranscriptReads('a(TR.readLines(file, { start: 0 }));')).toHaveLength(1);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { strict: false }));')).toHaveLength(1);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { start, strict: false }));')).toHaveLength(1);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { strict: true, start: f.start ?? 0 }));')).toEqual([]);
    // general-RV6 L2: an option with a nested object is fine; strict: true only inside the nested object is not
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { start: { at: 0 }, strict: true }));')).toEqual([]);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { strict: true, start: { at: 0 } }));')).toEqual([]);
    expect(unsafeTranscriptReads('a(TR.readLines(f.file, { start: { strict: true } }));')).toHaveLength(1);
    // cicd-RV52: an argument with parentheses was skipped by the old pattern; it is checked like any other call
    expect(unsafeTranscriptReads('a(TR.readLines(path.join(d, name(x))));')).toHaveLength(1);
    expect(unsafeTranscriptReads('a(TR.readLines(path.join(d, name(x)), { strict: true }));')).toEqual([]);
    expect(unsafeTranscriptReads('a(TR.readLines(path.join(d, x)')).toHaveLength(1);
    expect(unsafeTranscriptReads('const t = fs.readFileSync(f.file, "utf8");')).toHaveLength(1);
    expect(unsafeTranscriptReads('const s = fs.createReadStream(file);')).toHaveLength(1);
    // GUARD-RETIRE-B5b: hook-context.mjs read agent transcripts only for the retired cost guard; it reads none now.
    expect(fs.readFileSync(path.join(orch, 'hook-context.mjs'), 'utf8')).not.toMatch(/readLines\(|findAgentTranscript/);
  });

  it('readLines closes the file when the loop breaks early (the file can be removed at once)', () => {
    const f = tmpFile(transcript);
    for (const l of TRS.readLines(f, { chunkBytes: 4 })) if (l) break;
    expect(() => fs.rmSync(f)).not.toThrow();
  });

  it('analyzeTranscript over the streamed lines equals the analysis of the whole text', () => {
    const f = tmpFile(transcript);
    expect(T.analyzeTranscript(TRS.readLines(f, { chunkBytes: 5 }))).toEqual(T.analyzeTranscript(transcript));
  });

  it('transcriptDigest: the same stat, and the text readers give the same answers on its small text', () => {
    const f = tmpFile(transcript);
    const d = T.transcriptDigest(TRS.readLines(f));
    expect(d.stat).toEqual(T.analyzeTranscript(transcript));
    expect(d.lines).toBe(6);
    expect(d.text.split('\n')).toHaveLength(2);
    expect(RES.firstUserMessage(d.text)).toBe(RES.firstUserMessage(transcript));
    expect(RES.lastAnswer(d.text)).toBe('RESULT status=DONE ünïcödé');
    expect(RES.lastAnswer(d.text)).toBe(RES.lastAnswer(transcript));
    expect(T.transcriptDigest(TRS.readLines(f + '.missing')).lines).toBe(0);
  });

  it('hook-time.mjs --analyser streams the file and gives the same numbers as the whole text', () => {
    const f = tmpFile(transcript);
    const hook = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-time.mjs');
    const r = spawnSync(process.execPath, [hook, '--analyser', f], {
      encoding: 'utf8',
      env: cleanEnvNoGit({ QUEUE_TRANSCRIPTS: path.dirname(f) }),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(JSON.parse(JSON.stringify(T.analyzeTranscript(transcript))));
  });

  it('hook-time.mjs gives the SubagentStop analyser the lines, not the whole text', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-time.mjs'), 'utf8');
    expect(src).toMatch(/stat = analyser\(linesOf\(tp\)\)/);
    expect(src).toMatch(/\.transcripts\.readLines\(file\)/);
  });
});

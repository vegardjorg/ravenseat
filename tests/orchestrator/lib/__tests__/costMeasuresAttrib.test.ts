// =============================================================
// costMeasuresAttrib.test.ts (STATS-ROLES-ATTRIB-1): the Roles & models card attributes a model, an effort and an
// agent type to (almost) every agent instead of 'unrecorded' / 'unknown' (lib/costMeasures.js):
//   model   the row's own model, else byModel's dominant model by output tokens;
//   effort  the row's own effort, else the effort the agent type's definition (plugin agents/*.md) declares;
//   type    the event's agent_type, else the task's cost.agents type for that agent id.
// A value from a fallback is marked with its source ('row' | 'dominant' | 'definition'); a row's own value always wins.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');

const T0 = Date.parse('2026-12-01T12:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const opus = 'claude-opus-5-5';
const sonnet = 'claude-sonnet-5';
const isReviewer = (t: string) => String(t).startsWith('reviewer');
const tok = (output: number) => ({ tokens: { input: 1, output, cache_read: 0, cache_written: 0 } });
const task = (id: string, agent: string, type: string, extra: object = {}) => ({
  id,
  class: 'K',
  status: 'done',
  started: at(0),
  cost: { usd: 1, agents: [{ agent, type, usd: 1, ...extra }] },
});

describe('model: the row first, then the dominant model by output tokens', () => {
  it('byModel with two models: the one with most output tokens wins, marked dominant', () => {
    const rows = [{ event: 'done', time: at(1), agent_id: 'a1', track: 'A', byModel: { [opus]: tok(10), [sonnet]: tok(900) } }];
    expect(C.agentSettings(rows, 'model').get('a1')).toMatchObject({ value: sonnet, source: 'dominant' });
    const s = C.splitBy({ queue: { tasks: [task('A', 'a1', 'track')] }, rows, isReviewer });
    expect(s.groups).toEqual([expect.objectContaining({ value: sonnet, tasks: 1, inferred: 1 })]);
  });

  it("a row's own model always beats the dominant model, also from a later row", () => {
    const rows = [
      { event: 'done', time: at(1), agent_id: 'a1', track: 'A', model: opus, byModel: { [opus]: tok(1), [sonnet]: tok(900) } },
      { event: 'done', time: at(2), agent_id: 'a1', track: 'A', byModel: { [opus]: tok(1), [sonnet]: tok(950) } },
    ];
    expect(C.agentSettings(rows, 'model').get('a1')).toMatchObject({ value: opus, source: 'row' });
    const s = C.splitBy({ queue: { tasks: [task('A', 'a1', 'track')] }, rows, isReviewer });
    expect(s.groups).toEqual([expect.objectContaining({ value: opus, inferred: 0 })]);
  });

  it("a row's own model that comes after a dominant one replaces it; of two own models the later stands", () => {
    const value = (...own: string[]) =>
      C.agentSettings(
        [
          { event: 'done', time: at(1), agent_id: 'a1', track: 'A', byModel: { [opus]: tok(1), [sonnet]: tok(900) } },
          ...own.map((model, i) => ({ event: 'done', time: at(2 + i), agent_id: 'a1', track: 'A', model })),
        ],
        'model',
      ).get('a1');
    expect(value()).toMatchObject({ value: sonnet, source: 'dominant' });
    expect(value(opus)).toMatchObject({ value: opus, source: 'row' });
    expect(value(opus, 'claude-haiku-5')).toMatchObject({ value: 'claude-haiku-5', source: 'row' });
  });

  it('equal output tokens: the model with most tokens in all is dominant; equal there too, the first name', () => {
    const dominant = (byModel: object) => C.agentSettings([{ event: 'done', time: at(1), agent_id: 'a1', track: 'A', byModel }], 'model').get('a1').value;
    const t = (output: number, input: number) => ({ tokens: { output, input } });
    expect(dominant({ 'm-a': t(10, 5), 'm-b': t(10, 900) })).toBe('m-b');
    expect(dominant({ 'm-b': t(10, 5), 'm-a': t(10, 5) })).toBe('m-a');
  });
});

describe('effort: the row first, then the agent definition', () => {
  const rows = [
    { event: 'done', time: at(1), agent_id: 'a1', agent_type: 'track', track: 'A', model: opus },
    { event: 'done', time: at(1), agent_id: 'b1', agent_type: 'track', track: 'B', model: opus, effort: 'low' },
    { event: 'done', time: at(1), agent_id: 'c1', agent_type: 'general-purpose', track: 'C', model: opus },
  ];
  const queue = { tasks: [task('A', 'a1', 'ravenseat:track'), task('B', 'b1', 'track'), task('C', 'c1', 'general-purpose')] };
  const definitions = { track: 'medium' };

  it('an agent without effort gets its type definition effort, marked inferred; the row value wins', () => {
    const s = C.splitBy({ queue, rows, isReviewer, key: 'effort', definitions });
    const by = (v: string) => s.groups.find((g: { value: string }) => g.value === v);
    expect(by('medium')).toMatchObject({ tasks: 1, inferred: 1 });
    expect(by('low')).toMatchObject({ tasks: 1, inferred: 0 });
  });

  it('agent type with no definition file: effort stays unrecorded, no throw', () => {
    const s = C.splitBy({ queue, rows, isReviewer, key: 'effort', definitions });
    expect(s.groups.find((g: { value: string }) => g.value === 'unrecorded')).toMatchObject({ tasks: 1, inferred: 0 });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attrib-'));
    try {
      expect(C.agentDefinitionEfforts(path.join(dir, 'missing'))).toEqual({});
      fs.writeFileSync(path.join(dir, 'track.md'), '---\nname: track\neffort: high\n---\nbody\n');
      fs.writeFileSync(path.join(dir, 'odd.md'), 'no frontmatter here\n');
      expect(C.agentDefinitionEfforts(dir)).toEqual({ track: 'high' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fix-round and reviewer agents without effort take their definition effort and count as inferred', () => {
    const r = [
      { event: 'done', time: at(1), agent_id: 'b1', agent_type: 'track', track: 'F', model: opus, effort: 'low' },
      { event: 'done', time: at(2), agent_id: 'f1', agent_type: 'track', track: 'F-r1', model: opus },
      { event: 'done', time: at(3), agent_id: 'rv1', agent_type: 'reviewer-gap', track: 'F', model: opus },
    ];
    const q = {
      tasks: [
        {
          id: 'F', class: 'K', status: 'done', started: at(0),
          cost: { usd: 3, agents: [
            { agent: 'b1', type: 'track', usd: 2, phase: 'build' },
            { agent: 'f1', type: 'track', usd: 0.5, phase: 'fix' },
            { agent: 'rv1', type: 'reviewer-gap', usd: 0.5, phase: 'review' },
          ] },
        },
      ],
    };
    const s = C.splitBy({ queue: q, rows: r, isReviewer, key: 'effort', definitions: { 'reviewer-gap': 'high', track: 'high' } });
    expect(s.groups).toEqual([expect.objectContaining({ value: 'low', inferred: 0 })]);
    expect(s.fixRounds[0]).toMatchObject({ value: 'high', rounds: 1, inferred: 1 });
    expect(s.reviewers[0]).toMatchObject({ type: 'reviewer-gap', value: 'high', runs: 1, inferred: 1 });
  });

  it("the real entry reads the plugin's own agent definitions (track-d declares a level)", () => {
    const declared = C.agentDefinitionEfforts()['track-d'];
    expect(['low', 'medium', 'high', 'xhigh', 'max']).toContain(declared);
    const r = [{ event: 'done', time: at(1), agent_id: 'd1', agent_type: 'track-d', track: 'D', model: opus }];
    const s = C.splitBy({ queue: { tasks: [task('D', 'd1', 'track-d')] }, rows: r, isReviewer, key: 'effort' });
    expect(s.groups).toEqual([expect.objectContaining({ value: declared, inferred: 1 })]);
  });
});

describe('STATS-MEASURE-1: orchestratorSplit and dips in the cumulative USD', () => {
  const row = (min: number, usd: number) => ({
    event: 'session', session_id: 'S', orchestrator: true, time: at(min), usage_at: at(min), usd: 999,
    own_usd: usd, cost_by_kind: { input: 0, output: usd, cache_read: 0, cache_write: 0 },
  });
  const split = (...usd: number[]) => C.orchestratorSplit({ rows: usd.map((x, i) => row(i + 1, x)), from: T0, to: T0 + 86_400_000 });

  it('a small dip adds nothing to the total or its kinds; a fall to near 0 counts the new run', () => {
    expect(split(395.51, 395.1, 400)).toMatchObject({ usd: 400, by_kind: { output: 400 } });
    expect(split(100, 0.5, 5)).toMatchObject({ usd: 105, by_kind: { output: 105 } });
  });
});

describe("agent type: the event's type, else the task's cost.agents type", () => {
  const events = [
    { time: at(1), agent: 'a1', type: 'unknown', usd: 2, tokens: { output: 5 } },
    { time: at(2), agent: 'b1', type: 'reviewer-gap', usd: 1, tokens: { output: 5 } },
  ];
  it('an event without a type takes the queue type for that agent id; a recorded type is kept', () => {
    const queue = { tasks: [task('A', 'a1', 'track'), task('B', 'b1', 'track')] };
    const types = C.agentTypesFromQueue(queue);
    expect(types.get('a1')).toBe('track');
    const list = C.agentTypeCost(events, { types });
    expect(list.map((p: { type: string }) => p.type).sort()).toEqual(['reviewer-gap', 'track']);
    expect(C.agentTypeCost(events).map((p: { type: string }) => p.type).sort()).toEqual(['reviewer-gap', 'unknown']);
  });

  it('agentTurnStats: a row without agent_type takes the types map; a recorded agent_type wins', () => {
    const r = [
      { event: 'done', time: at(1), agent_id: 'a1', modelTurns: 4, tokens: { output: 400 } },
      { event: 'done', time: at(2), agent_id: 'b1', agent_type: 'reviewer-gap', modelTurns: 2, tokens: { output: 100 } },
    ];
    const types = new Map([['a1', 'track'], ['b1', 'track']]);
    const typeOf = (list: { agent: string; type: string }[], id: string) => list.find((x) => x.agent === id)?.type;
    const withTypes = C.agentTurnStats(r, { types });
    expect(typeOf(withTypes, 'a1')).toBe('track');
    expect(typeOf(withTypes, 'b1')).toBe('reviewer-gap');
    expect(typeOf(C.agentTurnStats(r), 'a1')).toBe('unknown');
  });
});

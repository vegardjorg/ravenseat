// =============================================================
// costOrch.test.ts: COST-ORCH-1, the orchestrator's own cost (lib/timeCost.js, lib/eventRows.js, lib/costMeasures.js):
//   1. the output split per turn (thinking, text, tool arguments; an estimate by characters) and its growth per event,
//   2. the main session's usage read in steps (same totals as one pass, a message split over two steps counted once,
//      pulse turns and OK-only pulse turns with their USD, cache expiry, active time),
//   3. the session rows' usage columns (added, never renamed) and the step reader with its offset and lock,
//   4. the orchestrator split in ravenseat cost (by kind, per merged task, per active hour, the 30 % warning) and the
//      cost per agent type with cache write and the output split.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ER = require('../../../../plugin/scripts/orchestrator/lib/eventRows');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');

const T0 = Date.parse('2026-12-12T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

/** An assistant row: one message id, usage, and content blocks. */
const asst = (id: string, min: number, usage: object, content: object[] = []) =>
  JSON.stringify({ type: 'assistant', timestamp: at(min), message: { id, model: 'claude-opus-5-5', usage, content } });
/** A user prompt row (text), optionally a system reminder (isMeta). */
const user = (min: number, text: string, meta = false) =>
  JSON.stringify({ type: 'user', timestamp: at(min), ...(meta ? { isMeta: true } : {}), message: { role: 'user', content: text } });
/** A user row with only a tool result. */
const result = (min: number, id: string) =>
  JSON.stringify({
    type: 'user',
    timestamp: at(min),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });
const text = (t: string) => ({ type: 'text', text: t });
const tool = (id: string, input: object) => ({ type: 'tool_use', id, name: 'Bash', input });
const u = (o: Record<string, unknown>) => ({ input_tokens: 0, output_tokens: 0, ...o });
/** The option hook-time.mjs passes. */
const SPLIT = { outputSplit: true };

describe('1. output split', () => {
  it('splits output minus thinking by the characters of text and tool arguments', () => {
    const args = { command: 'x'.repeat(86) }; // JSON is 100 characters
    const lines = [
      asst('m1', 0, u({ output_tokens: 300, output_tokens_details: { thinking_tokens: 100 } }), [text('y'.repeat(100))]),
      asst('m1', 0, u({ output_tokens: 300, output_tokens_details: { thinking_tokens: 100 } }), [tool('t1', args)]),
      // The same text block repeated on a later row of the message counts once.
      asst('m1', 0, u({ output_tokens: 300, output_tokens_details: { thinking_tokens: 100 } }), [text('y'.repeat(100))]),
    ];
    expect(JSON.stringify(args).length).toBe(100);
    const s = T.analyzeTranscript(lines.join('\n'), SPLIT);
    expect(s.output_split).toEqual({ thinking: 100, text: 100, tool_args: 100 });
    // Only on request: every other reader's result keeps its fields.
    expect(T.analyzeTranscript(lines.join('\n'))).not.toHaveProperty('output_split');
  });

  it('without a thinking figure the whole output is split, and no content at all counts as text', () => {
    const s = T.analyzeTranscript([asst('a', 0, u({ output_tokens: 40 }), [text('abc')]), asst('b', 1, u({ output_tokens: 7 }))].join('\n'), SPLIT);
    expect(s.output_split).toEqual({ thinking: null, text: 47, tool_args: 0 });
    expect(T.analyzeTranscript('', SPLIT).output_split).toBeNull();
  });

  it('usageEvents carries the growth of the split', () => {
    const row = (time: string, split: object, output: number, late: number) => ({
      event: 'done',
      agent_id: 'A',
      agent_type: 'track',
      time,
      model: 'claude-opus-5-5',
      tokens: { input: 0, output, cache_read: 0, cache_written: 0 },
      output_split: split,
      cache_read_after_5m: late,
    });
    const ev = T.usageEvents([
      row(at(0), { thinking: 10, text: 20, tool_args: 30 }, 60, 100),
      row(at(5), { thinking: 15, text: 40, tool_args: 30 }, 85, 400),
    ]);
    expect(ev.map((h: { output_split: object }) => h.output_split)).toEqual([
      { thinking: 10, text: 20, tool_args: 30 },
      { thinking: 5, text: 20, tool_args: 0 },
    ]);
    expect(ev.map((h: { cache_read_after_5m: number }) => h.cache_read_after_5m)).toEqual([100, 300]);
  });
});

/** A small orchestrator transcript: a normal prompt, an OK-only pulse, a pulse with work, a reminder, a pulse at the end. */
const session = () => [
  user(0, 'Start the queue'),
  asst('o1', 0, u({ input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 500 } }), [tool('x1', { a: 1 })]),
  result(1, 'x1'),
  asst('o2', 1, u({ output_tokens: 50, cache_read_input_tokens: 1500 }), [text('Started.')]),
  user(3, '<system-reminder>Queue pulse (owner 09.12): run the checklist</system-reminder>'),
  asst('p1', 3, u({ output_tokens: 20, cache_read_input_tokens: 2000 }), [text('Pulse 10:03: OK')]),
  user(4, 'a reminder only', true),
  user(10, 'Queue pulse: again'),
  asst('p2', 10, u({ output_tokens: 30, cache_read_input_tokens: 2000 }), [text('Pulse 10:10: OK'), tool('x2', { b: 2 })]),
  result(10, 'x2'),
  // The LAST answer text decides: this pulse found something.
  asst('p3', 10, u({ output_tokens: 5, cache_read_input_tokens: 2100 }), [text('FOUND: 1 waiting on you')]),
  // After 2 hours (past the 1 h cache): the whole context written again = a cache expiry.
  user(130, 'Rescue pulse: go through the checklist'),
  asst('p4', 130, u({ output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 3000 } }), [text('OK')]),
  user(131, 'Thanks'),
];

describe('2. main session usage in steps', () => {
  it('counts tokens like analyzeTranscript, and pulse turns with their USD', () => {
    const lines = session();
    const f = T.sessionUsageFields(T.sessionUsageStep(null, lines));
    const one = T.analyzeTranscript(lines.join('\n'));
    expect(f.tokens).toEqual(one.tokens);
    expect(f.own_usd).toBeCloseTo(T.costUsd(one.tokens, 'claude-opus-5-5'), 3);
    const k = f.cost_by_kind;
    expect(k.input + k.output + k.cache_read + k.cache_write).toBeCloseTo(f.own_usd, 3);
    expect(f.model_turns).toBe(6);
    expect(f.cache_expiry).toBe(one.cache_expiry);
    expect(f.cache_expiry).toBe(1);
    expect(f.cache_expiry_usd).toBeCloseTo(one.cache_expiry_usd, 4);
    // Three pulses; the first and the third answered only OK (the third closed by "Thanks"), the second did work.
    const usd = (o: object) => T.costUsd({ ...T.emptyTokens(), ...o }, 'claude-opus-5-5');
    const p1 = usd({ output: 20, cache_read: 2000 });
    const p2 = usd({ output: 30, cache_read: 2000 }) + usd({ output: 5, cache_read: 2100 });
    const p4 = usd({ output: 3, cache_written: 3000, cache_written_1h: 3000 });
    expect(f.pulse.turns).toBe(3);
    expect(f.pulse.ok_turns).toBe(2);
    expect(f.pulse.usd).toBeCloseTo(p1 + p2 + p4, 4);
    expect(f.pulse.ok_usd).toBeCloseTo(p1 + p4, 4);
    // Active time: the 120 min gap is idle (over 5 min), the rest counts.
    expect(f.active_s).toBe(one.active_s);
    // F-CACHE-TTL-1: p2 came 7 min after p1 and read 2000 (p4 after 2 h read nothing).
    expect(f.cache_read_after_5m).toBe(2000);
    expect(T.analyzeTranscript(lines.join('\n'), SPLIT).cache_read_after_5m).toBe(2000);
    expect(one).not.toHaveProperty('cache_read_after_5m');
  });

  it('gives the same result in any number of steps, with a streamed message split over two steps counted once', () => {
    const lines = session();
    // A streamed message: the first row has a partial usage, the last one the final usage.
    lines.splice(2, 0, asst('o1', 0, u({ input_tokens: 10, output_tokens: 140, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 500 } }), [text('more')]));
    const whole = T.sessionUsageFields(T.sessionUsageStep(null, lines));
    for (const cut of [1, 2, 3, 7, 11]) {
      const first = T.sessionUsageStep(null, lines.slice(0, cut));
      const second = T.sessionUsageStep(first, lines.slice(cut));
      expect(T.sessionUsageFields(second)).toEqual(whole);
    }
    expect(whole.tokens.output).toBe(140 + 50 + 20 + 30 + 5 + 3);
  });

  it('never changes the state it was given', () => {
    const s = T.sessionUsageStep(null, session().slice(0, 4));
    const copy = JSON.parse(JSON.stringify(s));
    T.sessionUsageStep(s, session().slice(4));
    T.sessionUsageFields(s);
    expect(s).toEqual(copy);
    expect(T.sessionUsageFields(null)).toBeNull();
  });

  it('knows the pulse prompts and the OK answers', () => {
    expect(T.PULSE_PROMPT.test('Queue pulse (owner 09.12): ...')).toBe(true);
    expect(T.PULSE_PROMPT.test('<system-reminder>\nRescue pulse: go')).toBe(true);
    expect(T.PULSE_PROMPT.test('Explain the queue pulse')).toBe(false);
    expect(T.PULSE_OK.test('Pulse 09:05: OK')).toBe(true);
    expect(T.PULSE_OK.test('OK.')).toBe(true);
    expect(T.PULSE_OK.test('Pulse 09:05: 1 FOUND')).toBe(false);
  });
});

describe('3. session rows and the step reader', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cost-orch-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const reading = { session_id: 'S1', usd: 12.5, duration_s: 60, api_duration_s: 30, context_tokens: 1000, model: 'claude-opus-5-5', time: at(0) };
  const OLD = ['schema_v', 'time', 'event', 'session_id', 'usd', 'duration_s', 'api_duration_s', 'context_tokens', 'model', 'five_hour_pct', 'seven_day_pct', 'orchestrator', 'trigger'];

  it('a row without usage keeps exactly the old columns; with usage they are added after them', () => {
    const plain = ER.sessionRow({ reading, trigger: 'statusline' });
    expect(Object.keys(plain)).toEqual(OLD);
    const usage = { usage: T.sessionUsageStep(null, session()), time: at(200) };
    const row = ER.sessionRow({ reading, orchestrator: true, trigger: 'end', usage });
    expect(Object.keys(row).slice(0, OLD.length)).toEqual(OLD);
    expect(row).toMatchObject({ usd: 12.5, orchestrator: true, trigger: 'end', usage_at: at(200), model_turns: 6 });
    expect(row.tokens).toMatchObject({ output: 208 });
    expect(row.pulse).toMatchObject({ turns: 3, ok_turns: 2 });
  });

  it('reads the transcript in steps from the saved offset, leaving a half line for the next step', () => {
    const file = path.join(dir, 'S1.jsonl');
    const lines = session();
    fs.writeFileSync(file, lines.slice(0, 5).join('\n') + '\n' + lines[5].slice(0, 20));
    const first = ER.updateSessionUsage(dir, { session: 'S1', transcript: file });
    expect(first.offset).toBe(Buffer.byteLength(lines.slice(0, 5).join('\n') + '\n'));
    // Nothing new and complete: nothing done.
    expect(ER.updateSessionUsage(dir, { session: 'S1', transcript: file })).toBeNull();
    fs.writeFileSync(file, lines.join('\n') + '\n');
    // A small step size: several calls, each ending on a whole line.
    let n = 0;
    while (ER.updateSessionUsage(dir, { session: 'S1', transcript: file, maxBytes: 400 }) && n < 50) n++;
    expect(n).toBeGreaterThan(1);
    const saved = ER.readSessionUsage(path.join(dir, ER.SESSION_USAGE_FILE)).sessions.S1;
    expect(saved.offset).toBe(fs.statSync(file).size);
    expect(T.sessionUsageFields(saved.usage)).toEqual(T.sessionUsageFields(T.sessionUsageStep(null, lines)));
    expect(fs.existsSync(path.join(dir, ER.SESSION_USAGE_LOCK))).toBe(false);
  });

  it('skips the step while another holds the lock, and the compact and end rows get the columns', () => {
    const file = path.join(dir, 'S1.jsonl');
    fs.writeFileSync(file, session().join('\n') + '\n');
    fs.writeFileSync(path.join(dir, ER.SESSION_USAGE_LOCK), '');
    expect(ER.updateSessionUsage(dir, { session: 'S1', transcript: file })).toBeNull();
    fs.unlinkSync(path.join(dir, ER.SESSION_USAGE_LOCK));
    expect(ER.updateSessionUsage(dir, { session: 'S1', transcript: file })).not.toBeNull();
    const costFile = path.join(dir, ER.SESSION_FILE);
    fs.writeFileSync(costFile, JSON.stringify({ sessions: { S1: reading } }));
    const state = ER.readSessionState(costFile);
    const row = ER.sessionRowFromState(state, 'S1', { trigger: 'compact', orchestrator: true });
    expect(row).toMatchObject({ trigger: 'compact', model_turns: 6, pulse: { turns: 3 } });
    // The status line's state write never copies the usage into session-cost.json.
    expect(Object.keys(ER.withSession(state, { ...reading, usd: 13 }))).toEqual(['sessions']);
    expect(ER.readSessionState(costFile, { usage: false })).not.toHaveProperty('usage');
  });
});

describe('3b. a copied (forked) session: COST-FORK-DEDUP-1', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cost-fork-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A line as Claude Code writes it in session `sid`: a copy keeps the id of the session that wrote it. */
  const by = (sid: string, line: string) => JSON.stringify({ ...JSON.parse(line), sessionId: sid });
  // 1M output = 20 USD.
  const turn = (sid: string, id: string, min: number) => by(sid, asst(id, min, u({ output_tokens: 1_000_000 }), [text('x')]));
  const ask = (sid: string, min: number) => by(sid, user(min, 'Queue pulse: go'));
  const write = (sid: string, lines: string[]) => {
    const file = path.join(dir, `${sid}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  };
  /** Reads the transcript to its end and gives the session's row, marked orchestrator. */
  const rowOf = (sid: string, file: string, min: number, maxBytes?: number) => {
    let n = 0;
    while (ER.updateSessionUsage(dir, { session: sid, transcript: file, now: Date.parse(at(min)), maxBytes }) && n < 50) n++;
    const usage = ER.readSessionUsage(path.join(dir, ER.SESSION_USAGE_FILE)).sessions[sid];
    expect(usage.offset).toBe(fs.statSync(file).size);
    return ER.sessionRow({ reading: { session_id: sid, usd: 0, time: at(min) }, orchestrator: true, trigger: 'compact', usage });
  };
  const split = (rows: object[]) => C.orchestratorSplit({ rows, from: T0, to: T0 + 86_400_000 });
  const old = [ask('A', 0), turn('A', 'm1', 1), ask('A', 2), turn('A', 'm2', 3)];

  it('the copied turns and pulses count once, in one step or in many', () => {
    const a = rowOf('A', write('A', old), 5);
    const file = write('B', [...old, ask('B', 6), turn('B', 'm3', 7)]);
    const o = split([a, rowOf('B', file, 10)]);
    expect(o.usd).toBe(60);
    expect(o.turns).toBe(3);
    expect(o.pulse.turns).toBe(3);
    fs.rmSync(path.join(dir, ER.SESSION_USAGE_FILE));
    expect(split([a, rowOf('B', file, 10, 200)]).usd).toBe(60);
  });

  it('a copy with no new turn costs nothing, and both sessions can go on', () => {
    const a = write('A', old);
    const b = write('B', old);
    const rows = [rowOf('A', a, 5), rowOf('B', b, 5)];
    expect(split(rows).usd).toBe(40);
    write('A', [...old, turn('A', 'm4', 8)]);
    write('B', [...old, turn('B', 'm3', 7)]);
    expect(split([...rows, rowOf('A', a, 10), rowOf('B', b, 10)]).usd).toBe(80);
  });

  it('a session that is only continued keeps its cost, also when the hook names it by another id than its rows', () => {
    const file = write('A', old);
    const first = rowOf('A', file, 5);
    write('A', [...old, turn('A', 'm3', 7)]);
    expect(split([first, rowOf('A', file, 10)]).usd).toBe(60);
    // The transcript's own name counts as the session too: nothing in it is a copy.
    expect(split([rowOf('OTHER', file, 10)]).usd).toBe(60);
  });
});

describe('4. ravenseat cost: orchestrator split and cost per agent type', () => {
  /** A session row with usage columns, as the hooks write it (cumulative). */
  const srow = (min: number, o: { usd: number; read: number; write: number; expiry: number; out: number; active: number; pulse?: object }, orch = true) => ({
    event: 'session',
    session_id: 'S1',
    time: at(min),
    usd: 999,
    orchestrator: orch,
    trigger: 'compact',
    own_usd: o.usd,
    cost_by_kind: { input: 0, output: o.out, cache_read: o.read, cache_write: o.write },
    cache_expiry_usd: o.expiry,
    active_s: o.active,
    model_turns: 10,
    pulse: { turns: 0, ok_turns: 0, usd: 0, ok_usd: 0, ...(o.pulse ?? {}) },
    usage_at: at(min),
  });

  it('splits the growth in the window by kind, per merged task and per active hour, and warns over 30 %', () => {
    const rows = [
      srow(-60, { usd: 10, read: 6, write: 2, expiry: 0.5, out: 2, active: 3600 }), // before the window
      srow(30, { usd: 30, read: 16, write: 8, expiry: 2.5, out: 6, active: 3 * 3600, pulse: { turns: 4, ok_turns: 3, usd: 2, ok_usd: 1.2 } }),
      { event: 'session', session_id: 'S1', time: at(40), usd: 1000, orchestrator: false, trigger: 'statusline' }, // no usage columns
    ];
    const events = [{ time: at(10), usd: 30, type: 'track', agent: 'a1' }];
    const o = C.orchestratorSplit({ rows, events, from: T0, to: T0 + 86_400_000, merged: 4 });
    expect(o.sessions).toBe(1);
    expect(o.usd).toBe(20);
    expect(o.by_kind).toEqual({ cache_read: 10, cache_write: 4, cache_expiry: 2, output: 4, input: 0 });
    expect(o.usd_per_merged).toBe(5);
    expect(o.active_h).toBe(2);
    expect(o.usd_per_active_hour).toBe(10);
    expect(o.share_pct).toBe(40);
    expect(o.warn).toBe(true);
    expect(o.pulse).toEqual({ turns: 4, ok_turns: 3, usd: 2, ok_usd: 1.2, usd_per_turn: 0.5 });
    const lines = C.orchestratorSplitLines(o, 'last 14 days').join('\n');
    expect(lines).toMatch(/\$20\.00 .*\$5\.00 per merged task.*\$10\.00 per active hour/);
    expect(lines).toMatch(/cache read \$10\.00 \(50 %\).*cache expiry \$2\.00/);
    expect(lines).toMatch(/pulse turns: 4 .*3 answered only OK for \$1\.20/);
    expect(lines).toMatch(/WARN: the orchestrator is 40 %/);
  });

  it('orders by the read time, counts a drop as a new count, and leaves out sessions that are not the orchestrator', () => {
    const rows = [
      // Written later but from an older read: ordered by usage_at, so no false drop.
      { ...srow(20, { usd: 8, read: 8, write: 0, expiry: 0, out: 0, active: 0 }), time: at(50) },
      srow(30, { usd: 12, read: 12, write: 0, expiry: 0, out: 0, active: 0 }),
      srow(40, { usd: 3, read: 3, write: 0, expiry: 0, out: 0, active: 0 }), // started over
      { ...srow(30, { usd: 50, read: 50, write: 0, expiry: 0, out: 0, active: 0 }, false), session_id: 'OTHER' },
    ];
    const o = C.orchestratorSplit({ rows, from: T0, to: T0 + 86_400_000 });
    expect(o.usd).toBe(15);
    expect(o.share_pct).toBe(100);
    expect(o.usd_per_merged).toBeNull();
    expect(C.orchestratorSplit({ rows: [], from: T0, to: T0 + 1 }).sessions).toBe(0);
    expect(C.orchestratorSplitLines(C.orchestratorSplit({ rows: [], from: T0, to: T0 + 1 }), 'x')[0]).toMatch(/no token columns/);
  });

  it('gives cache write, output and the output split per agent type', () => {
    const ev = (agent: string, type: string, tokens: object, split?: object) => ({
      agent,
      type,
      time: at(5),
      model: 'claude-opus-5-5',
      tokens: { ...T.emptyTokens(), ...tokens },
      usd: T.costUsd({ ...T.emptyTokens(), ...tokens }, 'claude-opus-5-5'),
      ...(split ? { output_split: split } : {}),
    });
    const list = C.agentTypeCost(
      [
        ev('a', 'track', { output: 1_000_000, cache_written: 1_000_000, cache_written_5m: 1_000_000 }, { thinking: 500_000, text: 300_000, tool_args: 200_000 }),
        ev('b', 'reviewer', { output: 100_000 }),
        { ...ev('c', 'track', { output: 1 }), time: at(-10_000) }, // outside the window
      ],
      { from: T0, to: T0 + 86_400_000 },
    );
    expect(list.map((p: { type: string }) => p.type)).toEqual(['track', 'reviewer']);
    expect(list[0]).toMatchObject({ agents: 1, usd: 25, cache_write_usd: 5, output_usd: 20, output_tokens: 1_000_000 });
    expect(list[0].split).toEqual({ thinking: 500_000, text: 300_000, tool_args: 200_000, tokens: 1_000_000 });
    expect(list[1].split).toBeNull();
    const lines = C.agentTypeLines(list, 'last 14 days').join('\n');
    expect(lines).toMatch(/track .*cache write \$5\.00 \(20 %\), output \$20\.00 \(80 %.*split 50 % \/ 30 % \/ 20 %/);
    expect(lines).toMatch(/reviewer .*split not recorded yet/);
    expect(lines).toMatch(/after 5 min not recorded yet\), cache write 5m 1\.0M \/ 1h 0 \$5\.00/);
  });

  it('F-CACHE-TTL-1: tokens and USD of input, cache read and cache write by TTL per type, the orchestrator as a type', () => {
    const ev = {
      agent: 'a',
      type: 'reviewer-security',
      time: at(5),
      model: 'claude-opus-5-5',
      tokens: { ...T.emptyTokens(), input: 1_000_000, cache_read: 2_000_000, cache_written: 3_000_000, cache_written_5m: 1_000_000, cache_written_1h: 2_000_000 },
      cache_read_after_5m: 500_000,
      usd: 0,
    };
    ev.usd = T.costUsd(ev.tokens, 'claude-opus-5-5');
    const orchestrator = C.orchestratorSplit({
      rows: [
        {
          event: 'session',
          session_id: 'S1',
          time: at(30),
          usd: 50,
          orchestrator: true,
          own_usd: 40,
          cost_by_kind: { input: 1, output: 9, cache_read: 20, cache_write: 10 },
          cache_expiry_usd: 3,
          tokens: { input: 10, output: 20, cache_read: 30, cache_written_5m: 0, cache_written_1h: 40 },
          cache_read_after_5m: 7,
          usage_at: at(30),
        },
      ],
      from: T0,
      to: T0 + 86_400_000,
    });
    expect(orchestrator.tokens).toEqual({ input: 10, output: 20, cache_read: 30, cache_written_5m: 0, cache_written_1h: 40, cache_read_after_5m: 7 });
    const list = C.agentTypeCost([ev], { from: T0, to: T0 + 86_400_000, orchestrator });
    expect(list.map((p: { type: string }) => p.type)).toEqual(['orchestrator', 'reviewer-security']);
    // 1M input x $4, 2M read x $0.2, 1M x $5 (5 min) + 2M x $8 (1 h).
    expect(list[1]).toMatchObject({
      input_usd: 4,
      cache_read_usd: 0.4,
      cache_write_usd: 21,
      tokens: { input: 1_000_000, cache_read: 2_000_000, cache_written_5m: 1_000_000, cache_written_1h: 2_000_000, cache_read_after_5m: 500_000 },
    });
    expect(list[0]).toMatchObject({ agents: 1, usd: 40, input_usd: 1, cache_read_usd: 20, cache_write_usd: 10, output_usd: 9 });
    expect(list[0].tokens).toEqual({ input: 10, cache_read: 30, cache_written_5m: 0, cache_written_1h: 40, cache_read_after_5m: 7 });
    const lines = C.agentTypeLines(list, 'x').join('\n');
    expect(lines).toMatch(/input 1\.0M \$4\.00, cache read 2\.0M \$0\.40 \(after 5 min 0\.5M \(25 %\)\), cache write 5m 1\.0M \/ 1h 2\.0M \$21\.00/);
  });
});

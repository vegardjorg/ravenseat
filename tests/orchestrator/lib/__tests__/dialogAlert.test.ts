// =============================================================
// dialogAlert.test.ts: one alert when a dialog has waited past notify.afterMin (AUTO-3).
//
// Locks: (1) red first: a permission_prompt event and a clock past the limit give exactly ONE alert, also when the
// waiter keeps ticking; (2) a dialog answered before the limit gives no alert; (3) every wait that ends is one
// `dialog-wait` time log row with start, end and minutes, and never a path, a tool argument or prompt text; (4) the
// alert text names no task, path or project; (5) two dialogs past the limit at once are one alert; (6) the settings
// (notify.enabled, afterMin, command) are read safely, with a bad value falling back to the default; (7) only the
// dialog notifications start a wait, and a second prompt on the same transcript keeps the first start.
// (8) FRICTION-FLOW-1: only the asking calls' results or the end of their turn end a wait, never another row.
// Pure: the waiter runs against an in-memory store and a fake clock. Never the real data folder or time log.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DA = require('../../../../plugin/scripts/orchestrator/lib/dialogAlert.js');
const client = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor('claude');

const MIN = 60_000;
const T0 = Date.parse('2026-12-09T01:00:00.000Z');

/** Transcript rows in Claude Code's form, one JSON line each. */
const row = (at: number, x: object) => ({ at, line: JSON.stringify({ timestamp: new Date(at).toISOString(), ...x }) });
const call = (at: number, id: string, message = 'm1') =>
  row(at, { type: 'assistant', message: { id: message, content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
const result = (at: number, id: string) => row(at, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
/** What a background message leaves in the main session's log while a dialog is open (seen 22.12). */
const queued = (at: number) => row(at, { type: 'queue-operation', operation: 'enqueue', content: 'a track is done' });
const turnEnd = (at: number) => row(at, { type: 'system', subtype: 'turn_duration' });
/** The dialog's open call, as hook-dialog-alert.mjs reads it from the transcript (openCalls). */
const ASKED = { calls: ['c1'], message: 'm1', from: 0 };

/** An in-memory store, a fake clock and a recorder for alerts and rows. `endAt`: the call c1 gets its result then. */
function world({ endAt = null as number | null, watch = 'C:/fake/session.jsonl', log = [] as { at: number; line: string }[], unreadable = false } = {}) {
  let now = T0;
  const all = [...log, ...(endAt === null ? [] : [result(endAt, 'c1')])];
  const written = () => all.filter((r) => r.at <= now);
  const waits = new Map<string, Record<string, unknown>>();
  const ends = new Map<string, number>();
  const alerts: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const io = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    list: () => [...waits.entries()].map(([key, wait]) => ({ key, wait })),
    create: (key: string, wait: Record<string, unknown>) => {
      if (waits.has(key)) return false;
      waits.set(key, wait);
      return true;
    },
    markAlerted: (key: string, at: number) => {
      const w = waits.get(key);
      if (w) waits.set(key, { ...w, alertedAt: at });
    },
    remove: (key: string) => {
      waits.delete(key);
      ends.delete(key);
    },
    // The watched transcript has not been written since before the prompt, until its first row after it.
    mtimeOf: () => (unreadable ? null : Math.max(T0 - 10_000, ...written().map((r) => r.at))),
    client,
    readFrom: () => (unreadable ? null : written().map((r) => r.line).join('\n')),
    endOf: (key: string) => ends.get(key) ?? null,
    appendRow: (row: Record<string, unknown>) => rows.push(row),
    send: (text: string) => alerts.push(text),
  };
  return { io, waits, ends, alerts, rows, watch, setNow: (t: number) => (now = t), getNow: () => now };
}

const prompt = { notification: 'permission_prompt', session: 'fake-session' };

describe('red first: a prompt event and a clock past the limit give exactly one alert', () => {
  it('one alert after 5 minutes, none again while the dialog stays open, one row when it closes', async () => {
    const w = world({ endAt: T0 + 9 * MIN });
    expect(DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' })).toBe(true);
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 24 * 60 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ event: 'dialog-wait', kind: 'permission_prompt', who: 'main', alerted: true, minutes: 9 });
    expect(w.rows[0].start).toBe(new Date(T0).toISOString());
    expect(w.rows[0].end).toBe(new Date(T0 + 9 * MIN).toISOString());
    expect(w.waits.size).toBe(0);
  });

  it('the alert is sent once the clock is past the limit, not before', async () => {
    const w = world();
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    const before = DA.tick(
      w.io.list().map((x: { key: string; wait: unknown }) => x),
      { now: T0 + 5 * MIN - 1, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, readFrom: w.io.readFrom, client,endOf: w.io.endOf },
    );
    expect(before.alert).toEqual([]);
    const after = DA.tick(w.io.list(), { now: T0 + 5 * MIN, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, readFrom: w.io.readFrom, client,endOf: w.io.endOf });
    expect(after.alert).toHaveLength(1);
  });
});

describe('no alert for a dialog answered in time', () => {
  it('answered after 2 minutes: no alert, one row with alerted false', async () => {
    const w = world({ endAt: T0 + 2 * MIN });
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'agent' });
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toEqual([]);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ event: 'dialog-wait', who: 'agent', alerted: false, minutes: 2 });
  });

  it('a session that ends (the end marker) closes the wait at that time', async () => {
    const w = world();
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    w.ends.set(w.io.list()[0].key, T0 + 3 * MIN);
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toEqual([]);
    expect(w.rows[0]).toMatchObject({ minutes: 3, alerted: false });
  });

  it('an end marker exactly at the start of the wait closes it', () => {
    const w = world();
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    const [{ key }] = w.io.list();
    const at = (marker: number) =>
      DA.tick(w.io.list(), { now: T0 + 5 * MIN, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, readFrom: w.io.readFrom, client,endOf: () => marker });
    expect(at(T0)).toMatchObject({ end: [{ key, endMs: T0, capped: false }], alert: [] });
    expect(at(T0 - 1)).toMatchObject({ end: [], alert: [{ key }] });
  });

  it('an end marker older than the wait (left by an earlier one) does not close it: the alert still comes', async () => {
    const w = world({ endAt: T0 + 9 * MIN });
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    w.ends.set(w.io.list()[0].key, T0 - MIN);
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 9, alerted: true });
  });

  it('a wait nobody closes is capped at maxMs, with one alert and a capped row', async () => {
    const w = world();
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 60_000, maxMs: 30 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 30, capped: true, alerted: true });
  });
});

describe('FRICTION-FLOW-1: a wait ends at the answer, not at any write in the session log', () => {
  const o = { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN };
  const run = async (w: ReturnType<typeof world>, where: object = ASKED) => {
    DA.startWait(w.io, prompt, { ...where, watch: w.watch, who: 'main' });
    await DA.runWaiter(w.io, o);
  };

  it('an open dialog keeps its wait and alerts after the set time, also when another message is written to the session log meanwhile', async () => {
    const w = world({ endAt: T0 + 19 * MIN, log: [queued(T0 + 7_000), queued(T0 + 8 * MIN)] });
    await run(w);
    expect(w.alerts).toHaveLength(1);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 19, alerted: true });
  });

  it('an answered dialog ends its wait at the answer, whatever is written after it, and gives no alert', async () => {
    const w = world({ endAt: T0 + 2 * MIN, log: [queued(T0 + MIN), queued(T0 + 2 * MIN + 5_000)] });
    await run(w);
    expect(w.alerts).toEqual([]);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ end: new Date(T0 + 2 * MIN).toISOString(), alerted: false });
  });

  it('several calls were open: the result of one is not the answer, the last one is', async () => {
    const w = world({ endAt: T0 + 9 * MIN, log: [result(T0 + 10_000, 'c2')] });
    await run(w, { calls: ['c1', 'c2'], message: 'm1', from: 0 });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 9 });
  });

  it('a call that never gets a result: the end of its turn, or a later model turn, ends the wait', async () => {
    for (const over of [turnEnd(T0 + 2 * MIN), call(T0 + 2 * MIN, 'c9', 'm2')]) {
      const w = world({ log: [call(T0 + 5_000, 'c3', 'm1'), over] });
      await run(w);
      expect(w.alerts).toEqual([]);
      expect(w.rows[0]).toMatchObject({ minutes: 2, alerted: false });
    }
  });

  it('failure path: a session log that is missing or cannot be read keeps the wait open, with the one alert', async () => {
    for (const where of [ASKED, {}]) {
      const w = world({ endAt: T0 + MIN, unreadable: true });
      await run(w, where);
      expect(w.alerts).toHaveLength(1);
      expect(w.rows[0]).toMatchObject({ minutes: 60, capped: true, alerted: true });
    }
  });

  it('no open call known: one alert whatever is written before it, then the next write ends the wait', async () => {
    const w = world({ log: [queued(T0 + MIN), queued(T0 + 8 * MIN)] });
    await run(w, {});
    expect(w.alerts).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 8, alerted: true });
    expect(w.rows[0]).not.toHaveProperty('capped');
  });

  it('a new dialog that opens before the waiter saw the last answer gets its own wait and alert', async () => {
    const w = world({ endAt: T0 + 3_000 });
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    w.setNow(T0 + 9_000);
    expect(DA.startWait(w.io, prompt, { calls: ['c5'], message: 'm2', from: 0, watch: w.watch, who: 'main' })).toBe(true);
    expect(DA.startWait(w.io, prompt, { calls: ['c5'], message: 'm2', from: 0, watch: w.watch, who: 'main' })).toBe(false);
    await DA.runWaiter(w.io, o);
    expect(w.alerts).toHaveLength(1);
    expect(w.rows.map((r) => r.alerted)).toEqual([false, true]);
  });

  it('the end marker of a finished subagent ends a second wait on its transcript too', () => {
    const w = world();
    for (const id of ['c1', 'c5']) DA.startWait(w.io, prompt, { calls: [id], message: id, from: 0, watch: w.watch, who: 'agent' });
    const waits = w.io.list();
    expect(waits).toHaveLength(2);
    const endOf = (key: string) => (key === DA.waitKey(w.watch) ? T0 + MIN : null);
    const r = DA.tick(waits, { now: T0 + 2 * MIN, afterMs: o.afterMs, maxMs: o.maxMs, mtimeOf: w.io.mtimeOf, readFrom: w.io.readFrom, client,endOf });
    expect(r.end.map((e: { endMs: number }) => e.endMs)).toEqual([T0 + MIN, T0 + MIN]);
  });

  it('openCalls: the calls of the last model turn with no result; an older, interrupted call is left out', () => {
    const text = (...rows: { line: string }[]) => ['{"cut":', ...rows.map((r) => r.line)].join('\n');
    const open = (t: string | null, c: object = client) => DA.openCalls(t, { client: c });
    const NONE = { calls: [], message: null };
    expect(open(text(call(1, 'old', 'm0'), call(2, 'a'), call(3, 'b'), result(4, 'a'), queued(5)))).toEqual({ calls: ['b'], message: 'm1' });
    expect(open(text(call(2, 'a'), result(4, 'a')))).toEqual(NONE);
    expect(open(text(call(2, 'a'), turnEnd(3)))).toEqual(NONE);
    expect(open(null)).toEqual(NONE);
    expect(open(text(call(2, 'a')), {})).toEqual(NONE);
  });
});

describe('answeredAt', () => {
  const at = (lines: { line: string }[] | null, wait: object = ASKED) => DA.answeredAt(lines && lines.map((r) => r.line).join('\n'), wait, { client, now: T0 });

  it('is the time of the result, or of the first row that shows the turn is over; else null', () => {
    expect(at([queued(T0 + MIN), result(T0 + 2 * MIN, 'c1'), turnEnd(T0 + 3 * MIN)])).toBe(T0 + 2 * MIN);
    expect(at([turnEnd(T0 + MIN)])).toBe(T0 + MIN);
    expect(at([call(T0 + MIN, 'c2', 'm2')])).toBe(T0 + MIN);
    // Another call's result, more of the same turn, no text at all and a wait with no known call say nothing.
    expect(at([result(T0 + MIN, 'c9'), call(T0 + MIN, 'c2')])).toBeNull();
    expect(at(null)).toBeNull();
    expect(at([result(T0 + MIN, 'c1')], { calls: [] })).toBeNull();
  });

  it('a row without a time counts as now', () => {
    const line = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }] } });
    expect(at([{ line }])).toBe(T0);
  });
});

describe('the row and the text carry no content', () => {
  it('the row has only the fixed fields: no path, no session, no prompt text', async () => {
    const w = world({ endAt: T0 + 6 * MIN, watch: 'C:/Users/fake-user/secret-project/agent-abc.jsonl' });
    DA.startWait(w.io, { ...prompt, message: 'Claude needs your permission to use Bash rm -rf secret' }, { ...ASKED, watch: w.watch, who: 'main' });
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(Object.keys(w.rows[0]).sort()).toEqual(['alerted', 'end', 'event', 'kind', 'minutes', 'start', 'time', 'who']);
    const text = JSON.stringify(w.rows[0]) + w.alerts.join(' ');
    for (const bad of ['secret', 'fake-user', 'agent-abc', 'rm -rf', 'fake-session']) expect(text).not.toContain(bad);
  });

  it('the alert text is fixed words and minutes', () => {
    expect(DA.alertText([7])).toBe('Ravenseat: a dialog in Claude Code has waited 7 min for you.');
    expect(DA.alertText([6, 12])).toBe('Ravenseat: 2 dialogs in Claude Code are waiting for you, the oldest for 12 min.');
  });

  it('two dialogs past the limit at the same tick are one alert', async () => {
    const w = world({ endAt: T0 + 7 * MIN });
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    DA.startWait(w.io, prompt, { ...ASKED, watch: 'C:/fake/agent-2.jsonl', who: 'agent' });
    // The world has one log, so the second transcript closes with the first.
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.alerts[0]).toMatch(/^Ravenseat: 2 dialogs/);
    expect(w.rows).toHaveLength(2);
  });
});

describe('starting a wait', () => {
  it('only the dialog notifications start one', () => {
    const w = world();
    expect(DA.startWait(w.io, { notification: 'auth_success' }, { ...ASKED, watch: w.watch, who: 'main' })).toBe(false);
    expect(DA.startWait(w.io, { notification: 'idle_prompt' }, { ...ASKED, watch: w.watch, who: 'main' })).toBe(false);
    expect(DA.startWait(w.io, { notification: 'permission_prompt' }, { ...ASKED, watch: w.watch, who: 'main' })).toBe(true);
    expect(w.io.list()[0].wait).toMatchObject({ kind: 'permission_prompt', start: T0 });
  });

  it('a second prompt on the same transcript keeps the first start', () => {
    const w = world();
    DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' });
    w.setNow(T0 + MIN);
    expect(DA.startWait(w.io, prompt, { ...ASKED, watch: w.watch, who: 'main' })).toBe(false);
    expect(w.io.list()).toHaveLength(1);
    expect(w.io.list()[0].wait.start).toBe(T0);
  });

  it('no transcript to watch: no wait', () => {
    const w = world();
    expect(DA.startWait(w.io, prompt, { watch: '', who: 'main' })).toBe(false);
  });
});

describe('settings', () => {
  it('defaults: on, 5 minutes, no command', () => {
    expect(DA.settings({})).toEqual({ enabled: true, afterMs: 5 * MIN, command: null });
    expect(DA.settings({ notify: { enabled: false, afterMin: 10, command: ['fake-notify', '--quiet'] } })).toEqual({
      enabled: false,
      afterMs: 10 * MIN,
      command: ['fake-notify', '--quiet'],
    });
  });

  it('a bad value falls back to the default', () => {
    expect(DA.settings({ notify: { afterMin: 'soon', command: 'fake-notify --quiet' } })).toEqual({ enabled: true, afterMs: 5 * MIN, command: null });
    expect(DA.settings({ notify: { afterMin: 0 } }).afterMs).toBe(5 * MIN);
    expect(DA.settings({ notify: { afterMin: 99999 } }).afterMs).toBe(1440 * MIN);
    expect(DA.settings({ notify: { command: [] } }).command).toBe(null);
  });

  it('the wait key is a short hash, the same for the same file', () => {
    expect(DA.waitKey('C:/a.jsonl')).toMatch(/^[0-9a-f]{16}$/);
    expect(DA.waitKey('C:/a.jsonl')).toBe(DA.waitKey('C:/a.jsonl'));
    expect(DA.waitKey('C:/a.jsonl')).not.toBe(DA.waitKey('C:/b.jsonl'));
  });
});

describe('endSubagentWait (RESILIENCE-CLEANUP-1)', () => {
  it('writes <key>.end only when <key>.json exists for that subagent transcript', () => {
    const files = new Map<string, string>();
    const fsMod = {
      existsSync: (p: string) => files.has(p),
      writeFileSync: (p: string, data: string) => void files.set(p, String(data)),
    };
    const pathMod = { join: (...parts: string[]) => parts.join('/') };
    const tp = '/proj/subagents/agent-1.jsonl';
    const key = DA.waitKey(tp);
    // No open wait: returns false and writes nothing.
    expect(DA.endSubagentWait('/waits', tp, { now: 12345, fsMod, pathMod })).toBe(false);
    expect(files.size).toBe(0);
    // Open wait exists: writes <key>.end with timestamp and returns true.
    files.set(`/waits/${key}.json`, '{}');
    expect(DA.endSubagentWait('/waits', tp, { now: 12345, fsMod, pathMod })).toBe(true);
    expect(files.get(`/waits/${key}.end`)).toBe('12345');
    // Missing args: safe false.
    expect(DA.endSubagentWait('', tp, { fsMod, pathMod })).toBe(false);
    expect(DA.endSubagentWait('/waits', '', { fsMod, pathMod })).toBe(false);
  });

  it('BOLK4-REVIEW-1: matches saved wait.watch across Windows slash and drive-casing differences', () => {
    const winWatch = 'C:\\Users\\vegar\\proj\\subagents\\agent-2.jsonl';
    const key = DA.waitKey(winWatch);
    const files = new Map<string, string>([[`/waits/${key}.json`, JSON.stringify({ watch: winWatch, start: 1000 })]]);
    const fsMod = {
      existsSync: (p: string) => files.has(p),
      writeFileSync: (p: string, data: string) => void files.set(p, String(data)),
      readdirSync: () => [`${key}.json`],
      readFileSync: (p: string) => files.get(p) ?? '',
    };
    const pathMod = { join: (...parts: string[]) => parts.join('/'), normalize: (p: string) => p };
    expect(DA.endSubagentWait('/waits', 'c:/Users/vegar/proj/subagents/agent-2.jsonl', { now: 9999, fsMod, pathMod, platform: 'win32' })).toBe(true);
    expect(files.get(`/waits/${key}.end`)).toBe('9999');
  });
});

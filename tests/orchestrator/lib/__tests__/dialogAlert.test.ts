// =============================================================
// dialogAlert.test.ts: one alert when a dialog has waited past notify.afterMin (AUTO-3).
//
// Locks: (1) red first: a permission_prompt event and a clock past the limit give exactly ONE alert, also when the
// waiter keeps ticking; (2) a dialog answered before the limit gives no alert; (3) every wait that ends is one
// `dialog-wait` time log row with start, end and minutes, and never a path, a tool argument or prompt text; (4) the
// alert text names no task, path or project; (5) two dialogs past the limit at once are one alert; (6) the settings
// (notify.enabled, afterMin, command) are read safely, with a bad value falling back to the default; (7) only the
// dialog notifications start a wait, and a second prompt on the same transcript keeps the first start.
// Pure: the waiter runs against an in-memory store and a fake clock. Never the real data folder or time log.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DA = require('../../../../plugin/scripts/orchestrator/lib/dialogAlert.js');

const MIN = 60_000;
const T0 = Date.parse('2026-12-09T01:00:00.000Z');

/** An in-memory store, a fake clock and a recorder for alerts and rows. */
function world({ endAt = null as number | null, watch = 'C:/fake/session.jsonl' } = {}) {
  let now = T0;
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
    // The watched transcript has not been written since before the prompt, until endAt.
    mtimeOf: (file: string) => (file === watch && endAt !== null && now >= endAt ? endAt : T0 - 10_000),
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
    expect(DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' })).toBe(true);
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
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    const before = DA.tick(
      w.io.list().map((x: { key: string; wait: unknown }) => x),
      { now: T0 + 5 * MIN - 1, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, endOf: w.io.endOf },
    );
    expect(before.alert).toEqual([]);
    const after = DA.tick(w.io.list(), { now: T0 + 5 * MIN, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, endOf: w.io.endOf });
    expect(after.alert).toHaveLength(1);
  });
});

describe('no alert for a dialog answered in time', () => {
  it('answered after 2 minutes: no alert, one row with alerted false', async () => {
    const w = world({ endAt: T0 + 2 * MIN });
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'agent' });
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toEqual([]);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ event: 'dialog-wait', who: 'agent', alerted: false, minutes: 2 });
  });

  it('a session that ends (the end marker) closes the wait at that time', async () => {
    const w = world();
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    w.ends.set(w.io.list()[0].key, T0 + 3 * MIN);
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toEqual([]);
    expect(w.rows[0]).toMatchObject({ minutes: 3, alerted: false });
  });

  it('an end marker exactly at the start of the wait closes it', () => {
    const w = world();
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    const [{ key }] = w.io.list();
    const at = (marker: number) =>
      DA.tick(w.io.list(), { now: T0 + 5 * MIN, afterMs: 5 * MIN, maxMs: 60 * MIN, mtimeOf: w.io.mtimeOf, endOf: () => marker });
    expect(at(T0)).toMatchObject({ end: [{ key, endMs: T0, capped: false }], alert: [] });
    expect(at(T0 - 1)).toMatchObject({ end: [], alert: [{ key }] });
  });

  it('an end marker older than the wait (left by an earlier one) does not close it: the alert still comes', async () => {
    const w = world({ endAt: T0 + 9 * MIN });
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    w.ends.set(w.io.list()[0].key, T0 - MIN);
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 9, alerted: true });
  });

  it('a wait nobody closes is capped at maxMs, with one alert and a capped row', async () => {
    const w = world();
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 60_000, maxMs: 30 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ minutes: 30, capped: true, alerted: true });
  });
});

describe('the row and the text carry no content', () => {
  it('the row has only the fixed fields: no path, no session, no prompt text', async () => {
    const w = world({ endAt: T0 + 6 * MIN, watch: 'C:/Users/fake-user/secret-project/agent-abc.jsonl' });
    DA.startWait(w.io, { ...prompt, message: 'Claude needs your permission to use Bash rm -rf secret' }, { watch: w.watch, who: 'main' });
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
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    DA.startWait(w.io, prompt, { watch: 'C:/fake/agent-2.jsonl', who: 'agent' });
    // The second transcript closes with the first.
    const mtime = w.io.mtimeOf;
    w.io.mtimeOf = (f: string) => (f === 'C:/fake/agent-2.jsonl' ? mtime(w.watch) : mtime(f));
    await DA.runWaiter(w.io, { afterMs: 5 * MIN, pollMs: 15_000, maxMs: 60 * MIN });
    expect(w.alerts).toHaveLength(1);
    expect(w.alerts[0]).toMatch(/^Ravenseat: 2 dialogs/);
    expect(w.rows).toHaveLength(2);
  });
});

describe('starting a wait', () => {
  it('only the dialog notifications start one', () => {
    const w = world();
    expect(DA.startWait(w.io, { notification: 'auth_success' }, { watch: w.watch, who: 'main' })).toBe(false);
    expect(DA.startWait(w.io, { notification: 'idle_prompt' }, { watch: w.watch, who: 'main' })).toBe(false);
    expect(DA.startWait(w.io, { notification: 'permission_prompt' }, { watch: w.watch, who: 'main' })).toBe(true);
    expect(w.io.list()[0].wait).toMatchObject({ kind: 'permission_prompt', start: T0 });
  });

  it('a second prompt on the same transcript keeps the first start', () => {
    const w = world();
    DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' });
    w.setNow(T0 + MIN);
    expect(DA.startWait(w.io, prompt, { watch: w.watch, who: 'main' })).toBe(false);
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

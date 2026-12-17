// =============================================================
// stallWatch.test.ts: the stall watch's pure rules (STALL-1, lib/stallWatch.js): the stale decision of
// `pulse-check --stale <min>`, the "another orchestrator is active" refusal of `run --once`, the stale tick (one alert
// per stale period, one run --once without --auto-merge, nothing while the queue is drained) and the printed
// scheduled-task lines. No process is started here; the CLI smoke is stallWatch.e2e.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const SW = require('../../../../plugin/scripts/orchestrator/lib/stallWatch.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-14T12:00:00Z');
const minAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const cursor = (m: number, extra: Record<string, unknown> = {}) => ({ session: 'orch', updated: minAgo(m), event: 'pulse-check', ...extra });
const FORBIDDEN = ['--auto-merge', '--force', '--by', 'owner', '--allow-partial'];

describe('exit codes (public, STALL-1)', () => {
  it('stale is 17 and another-orchestrator is 18: neither 13 (ACTION) nor 15 (drain) nor another taken code', () => {
    expect(SW.EXIT_STALE).toBe(17);
    expect(SW.EXIT_OTHER_ORCHESTRATOR).toBe(18);
    for (const taken of [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 75]) {
      expect(SW.EXIT_STALE).not.toBe(taken);
      expect(SW.EXIT_OTHER_ORCHESTRATOR).not.toBe(taken);
    }
  });
});

describe('parseMinutes', () => {
  it('takes a positive number of minutes up to a week and refuses the rest', () => {
    expect(SW.parseMinutes('30')).toBe(30);
    expect(SW.parseMinutes('2.5')).toBe(2.5);
    for (const bad of [undefined, null, '', '0', '-5', 'abc', '30m', '10081']) expect(SW.parseMinutes(bad), String(bad)).toBeNull();
  });
});

describe('staleState (criterion 1: pulse older than N minutes)', () => {
  it('fresh within N, stale over N, none without a readable marker', () => {
    expect(SW.staleState(cursor(10), { now: NOW, staleMin: 30 })).toMatchObject({ state: 'fresh', stale: false, session: 'orch' });
    expect(SW.staleState(cursor(30), { now: NOW, staleMin: 30 }).stale).toBe(false);
    expect(SW.staleState(cursor(31), { now: NOW, staleMin: 30 })).toMatchObject({ state: 'stale', stale: true });
    expect(SW.staleState(null, { now: NOW, staleMin: 30 })).toMatchObject({ state: 'none', stale: false });
    expect(SW.staleState({ session: 'x', updated: 'not a time' }, { now: NOW, staleMin: 30 }).state).toBe('none');
  });

  it('the line names the state and the minutes, and the exit code is 17 only when stale', () => {
    const stale = SW.staleState(cursor(45), { now: NOW, staleMin: 30 });
    expect(SW.staleLine(stale, 30)).toMatch(/^STALE: the orchestrator's last pulse was 45 min ago .*over the 30 min limit/);
    expect(SW.staleExit(stale)).toBe(17);
    const fresh = SW.staleState(cursor(5), { now: NOW, staleMin: 30 });
    expect(SW.staleLine(fresh, 30)).toMatch(/^FRESH: /);
    expect(SW.staleExit(fresh)).toBe(0);
    const none = SW.staleState(null, { now: NOW, staleMin: 30 });
    expect(SW.staleLine(none, 30)).toMatch(/^NO PULSE: /);
    expect(SW.staleExit(none)).toBe(0);
  });
});

describe('liveOrchestrator and the run --once refusal (criterion 3)', () => {
  it('live = a bound session (session_id) that pulsed within N minutes', () => {
    const bound = cursor(5, { session_id: 'fake-session' });
    expect(SW.liveOrchestrator(bound, { now: NOW, liveMin: 30 })).toMatchObject({ session: 'orch' });
    expect(SW.liveOrchestrator(cursor(5), { now: NOW, liveMin: 30 })).toBeNull(); // not bound
    expect(SW.liveOrchestrator(cursor(31, { session_id: 'fake-session' }), { now: NOW, liveMin: 30 })).toBeNull(); // too old
    expect(SW.liveOrchestrator(null, { now: NOW, liveMin: 30 })).toBeNull();
    // A clock skew (a marker from the future) is still a live session.
    expect(SW.liveOrchestrator(cursor(-2, { session_id: 'fake-session' }), { now: NOW, liveMin: 30 })).not.toBeNull();
  });

  it('the refusal text says another orchestrator is active and names the window', () => {
    const live = SW.liveOrchestrator(cursor(4, { session_id: 'fake-session' }), { now: NOW, liveMin: 30 });
    const text = SW.refusalText(live, { cli: 'ravenseat', liveMin: 30 });
    expect(text).toMatch(/^STOP: another orchestrator is active/);
    expect(text).toContain('4 min ago');
    expect(text).toContain('30 min');
  });
});

describe('tickArgs (criterion 2: the stale path never passes --auto-merge, --force or --by owner)', () => {
  it('is exactly run --once with the live window, and nothing owner-only', () => {
    const args = SW.tickArgs(30);
    expect(args).toEqual(['run', '--once', '--live-min', '30']);
    for (const f of FORBIDDEN) expect(args).not.toContain(f);
  });

  it('assertSafeArgs refuses every owner-only flag', () => {
    for (const f of ['--auto-merge', '--force', '--allow-partial', '--by']) {
      expect(() => SW.assertSafeArgs(['run', '--once', f]), f).toThrow(/never/);
    }
    expect(() => SW.assertSafeArgs(['run', '--once', '--by=owner'])).toThrow(/never/);
    expect(() => SW.assertSafeArgs(['run', '--once', '--live-min', '30'])).not.toThrow();
  });
});

describe('staleTick (criteria 2 and 4: one alert per stale period, one run --once, nothing while drained)', () => {
  function fakeIo() {
    const calls = { notify: [] as string[], run: [] as string[][], saved: [] as unknown[] };
    const io = {
      notify: (text: string) => calls.notify.push(text),
      runOnce: (args: string[]) => {
        calls.run.push(args);
        return { code: 3, out: 'RUN --once: received 0, merged 0, filled 0, waiting_on_owner 0, exit 3.' };
      },
      saveWatch: (w: unknown) => calls.saved.push(w),
    };
    return { io, calls };
  }
  const queue = { tasks: [] };

  it('a fresh pulse does nothing', () => {
    const { io, calls } = fakeIo();
    const r = SW.staleTick({ cursor: cursor(5), queue, watch: null, now: NOW, staleMin: 30 }, io);
    expect(r.exit).toBe(0);
    expect(calls).toEqual({ notify: [], run: [], saved: [] });
  });

  it('stale: one alert, then one run --once without auto-merge; the same period alerts no more but ticks again', () => {
    const c = cursor(45);
    const first = fakeIo();
    const r1 = SW.staleTick({ cursor: c, queue, watch: null, now: NOW, staleMin: 30 }, first.io);
    expect(r1.exit).toBe(17);
    expect(first.calls.notify).toHaveLength(1);
    expect(first.calls.notify[0]).toMatch(/^Ravenseat: the orchestrator has not pulsed for 45 min/);
    expect(first.calls.run).toEqual([['run', '--once', '--live-min', '30']]);
    expect(first.calls.saved).toEqual([{ period: c.updated, alertedAt: new Date(NOW).toISOString() }]);

    const second = fakeIo();
    const r2 = SW.staleTick({ cursor: c, queue, watch: first.calls.saved[0], now: NOW + 600_000, staleMin: 30 }, second.io);
    expect(r2.exit).toBe(17);
    expect(second.calls.notify).toHaveLength(0);
    expect(second.calls.run).toHaveLength(1);
    expect(r2.lines.join('\n')).toMatch(/already sent/);

    // A new pulse, then stale again: a new period, a new alert.
    const third = fakeIo();
    SW.staleTick({ cursor: cursor(40), queue, watch: first.calls.saved[0], now: NOW, staleMin: 30 }, third.io);
    expect(third.calls.notify).toHaveLength(1);
    for (const args of [...first.calls.run, ...second.calls.run, ...third.calls.run]) for (const f of FORBIDDEN) expect(args).not.toContain(f);
  });

  it('a drained queue (pause --drain) stays stopped: no alert, no tick, no state written', () => {
    const { io, calls } = fakeIo();
    const drained = { tasks: [], drain: { since: '2026-12-14T08:00:00Z', reason: 'night' } };
    const r = SW.staleTick({ cursor: cursor(90), queue: drained, watch: null, now: NOW, staleMin: 30 }, io);
    expect(r.exit).toBe(17);
    expect(calls).toEqual({ notify: [], run: [], saved: [] });
    expect(r.lines.join('\n')).toMatch(/drained/);
  });

  it('no marker: nothing to watch, nothing runs', () => {
    const { io, calls } = fakeIo();
    const r = SW.staleTick({ cursor: null, queue, watch: null, now: NOW, staleMin: 30 }, io);
    expect(r.exit).toBe(0);
    expect(calls).toEqual({ notify: [], run: [], saved: [] });
  });
});

describe('scheduleLines (criterion 5: printed, never installed)', () => {
  it('gives a Task Scheduler line and a cron line that run the stale tick without --auto-merge', () => {
    const lines = SW.scheduleLines({ cli: 'ravenseat', root: 'C:/work/repo', staleMin: 30, everyMin: 10 });
    const text = lines.join('\n');
    expect(text).toMatch(/schtasks \/Create \/SC MINUTE \/MO 10 \/TN "Ravenseat stall watch"/);
    expect(text).toContain('cd /d \\"C:\\work\\repo\\"');
    expect(text).toMatch(/^\s*\*\/10 \* \* \* \* cd 'C:\/work\/repo' && ravenseat pulse-check --stale 30 --tick$/m);
    expect(text).toMatch(/installs nothing/);
    for (const f of ['--auto-merge', '--force', '--by']) expect(text).not.toContain(f);
  });

  it('quotes a single quote in the cron path', () => {
    const text = SW.scheduleLines({ cli: 'ravenseat', root: "/home/o'neil/repo", staleMin: 20, everyMin: 5 }).join('\n');
    expect(text).toContain("cd '/home/o'\\''neil/repo'");
  });
});

// KS-S7 security review L3: the tick runs as one shell line under lib/treeRun.js runBounded (the whole tree ends at the
// budget), so the line must hold only the quoted paths and plain words.
describe('tickCommand: the shell line of one tick', () => {
  it('quotes node and queue.mjs and keeps the rules\' arguments as plain words', () => {
    const line = SW.tickCommand('C:\\Program Files\\nodejs\\node.exe', 'C:\\x y\\queue.mjs', SW.tickArgs(30));
    expect(line).toBe('"C:\\Program Files\\nodejs\\node.exe" "C:\\x y\\queue.mjs" run --once --live-min 30');
  });

  it('refuses an owner-only flag, an argument a shell would read, and a path it cannot quote', () => {
    expect(() => SW.tickCommand('node', 'q.mjs', ['run', '--force'])).toThrow(/never passes --force/);
    for (const bad of ['a b', 'x&y', '$(id)', '"q"', 'a;b', '%PATH%'])
      expect(() => SW.tickCommand('node', 'q.mjs', ['run', bad])).toThrow(/not a plain word/);
    expect(() => SW.tickCommand('no"de', 'q.mjs', ['run'])).toThrow(/cannot quote/);
    expect(() => SW.tickCommand('node', 'C:\\%TEMP%\\q.mjs', ['run'])).toThrow(/cannot quote/);
    // cicd-RV49: a POSIX shell expands $ and backticks inside double quotes.
    for (const bad of ['/home/$USER/q.mjs', '/tmp/`id`/q.mjs', '/x/$(id)/q.mjs'])
      expect(() => SW.tickCommand('node', bad, ['run'])).toThrow(/cannot quote/);
    expect(() => SW.tickCommand('/opt/$HOME/node', 'q.mjs', ['run'])).toThrow(/cannot quote/);
  });
});

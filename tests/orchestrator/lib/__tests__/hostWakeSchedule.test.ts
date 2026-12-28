// =============================================================
// hostWakeSchedule.test.ts: HN-5 (plans/host-neutral-2026-12.md section 3): the wakeup after `ravenseat wait` and the
// rescue pulse schedule are host adapter text (wakeLines, scheduleLines).
//
// Locks:
//   - each adapter (claude, codex, antigravity) has wakeLines and scheduleLines, checked by the commands and tool names in
//     them, not by their sentences;
//   - Codex claims no wake method and no schedule tool (unknown until a real run); Antigravity says that a finished background
//     command wakes the conversation (seen in a run, SELF-AGY-1), with a timer from its schedule tool as a safety net;
//   - no readiness flag turned true with this text (a flag flips only with a recorded real run).
// Pure: no process, no CLI. The CLI wiring (cli/wait.mjs, cli/rescuePulse.mjs) is in __tests__/waitModeFlow.test.ts (HN-5 block).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const REG = require(`${LIB}/clients/index.js`) as any;
const R = require(`${LIB}/rescuePulse.js`) as any;

const loop = R.loopLines({ everyMin: 5, hours: 2, now: Date.parse('2026-12-19T10:00:00Z'), cli: 'ravenseat', checklist: 'docs/pulse-checklist.md' });
const ctx = { cli: 'ravenseat', command: 'ravenseat wait --pulse' };

describe('HN-5: wakeLines and scheduleLines per host adapter', () => {
  it('every adapter in the registry has wakeLines and scheduleLines, with lines of text', () => {
    for (const id of ['claude', 'codex', 'antigravity']) {
      const a = REG.clientFor(id);
      expect(typeof a.wakeLines).toBe('function');
      expect(typeof a.scheduleLines).toBe('function');
      const w = a.wakeLines(ctx);
      expect(w.length).toBeGreaterThan(0);
      for (const l of w) expect(typeof l).toBe('string');
      const s = a.scheduleLines(loop);
      expect(s.start.length).toBeGreaterThan(0);
      expect(s.start.join('\n')).toContain(loop.prompt);
      expect(typeof s.stop).toBe('string');
    }
  });

  it('claude: the /loop line and the CronCreate job with its schedule, how to end it, and the wait in the background', () => {
    const s = REG.clientFor('claude').scheduleLines(loop);
    const start = s.start.join('\n');
    for (const part of [loop.loop, 'CronCreate', loop.cron]) expect(start).toContain(part);
    expect(s.stop).toContain('CronDelete');
    const w = REG.clientFor('claude').wakeLines(ctx).join(' ');
    for (const part of [ctx.command, 'run_in_background']) expect(w).toContain(part);
  });

  it('codex: the session keeps the turn open, no wake-up and no schedule tool is claimed', () => {
    const c = REG.clientFor('codex');
    const w = c.wakeLines(ctx).join(' ');
    // CDX-HOST-1: the turn stays open.
    for (const part of ['turn open', ctx.command, 'ravenseat pulse-check']) expect(w).toContain(part);
    const s = c.scheduleLines(loop);
    // The prompt is lib/rescuePulse.js's (its LOOP END sentence still names CronDelete and /loop: a follow-up there).
    const all = `${w} ${s.start.join(' ').replace(loop.prompt, '')} ${s.stop}`;
    for (const claimed of ['run_in_background', 'CronCreate', '/loop', 'run_command', 'schedule tool']) expect(all).not.toContain(claimed);
  });

  it('codex: with the wake message the turn ends; without it the text says why and keeps the turn open (CDX-WAKE-1)', () => {
    const c = REG.clientFor('codex');
    const on = c.wakeLines({ ...ctx, wake: { ok: true, why: null } }).join(' ');
    for (const part of ['end the turn', ctx.command, 'ravenseat pulse-check']) expect(on).toContain(part);
    expect(on).not.toContain('turn open');
    const why = 'this session was not started with ravenseat open-codex';
    const off = c.wakeLines({ ...ctx, wake: { ok: false, why } }).join(' ');
    expect(off).toContain(c.wakeLines(ctx).join(' '));
    expect(off).toContain(why);
    // The other hosts have no wake of their own, so `ravenseat wait` ends as before for them.
    for (const id of ['claude', 'antigravity']) expect(REG.clientFor(id).wake).toBeUndefined();
  });

  it('antigravity: a finished background command wakes the conversation, and a timer is the safety net', () => {
    const g = REG.clientFor('antigravity');
    const w = g.wakeLines(ctx).join(' ');
    for (const part of [ctx.command, 'run_command', 'WaitMsBeforeAsync', 'end the turn', 'schedule tool', 'ravenseat pulse-check'])
      expect(w).toContain(part);
    const s = g.scheduleLines(loop);
    expect(s.start.join(' ')).toContain('schedule tool');
    expect(`${s.start.join(' ').replace(loop.prompt, '')} ${s.stop}`).not.toMatch(/CronCreate|CronDelete|\/loop/);
  });

  it('every readiness flag that no recorded real run or flags check turned true is false:the wake and schedule text flips nothing without a recorded real run', () => {
    // Codex: seen in a session of open-codex only, and with true `ravenseat wait` would print no wake lines for the other sessions.
    expect(REG.clientFor('codex').readiness.automaticWakeupVerified).toBe(false);
    expect(REG.clientFor('antigravity').readiness.automaticWakeupVerified).toBe(false);
    // CXW-2: codex execEventsVerified was turned true by a recorded real run; AGW-2: agy's flags by its own --help;
    // SELF-LIVE-AGY: the other two of agy's by its live round.
    const done = ['codex execEventsVerified', 'antigravity cliFlagsCheckedAgainstHelp', 'antigravity subagentHookInheritanceVerified', 'antigravity writingWorkerVerified'];
    for (const id of ['codex', 'antigravity']) {
      for (const [flag, value] of Object.entries(REG.clientFor(id).readiness))
        expect([id, flag, value]).toEqual([id, flag, done.includes(`${id} ${flag}`)]);
    }
  });
});

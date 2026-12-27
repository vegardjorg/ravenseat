// =============================================================
// hostWakeSchedule.test.ts: HN-5 (plans/host-neutral-2026-12.md section 3): the wakeup after `ravenseat wait` and the
// rescue pulse schedule are host adapter text (wakeLines, scheduleLines).
//
// Locks:
//   - each adapter (claude, codex, antigravity) has wakeLines and scheduleLines; the Claude schedule lines are the
//     /loop and CronCreate lines `rescue on` printed before the split, byte for byte;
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

  it('claude: the /loop and CronCreate lines rescue on printed before HN-5, byte for byte', () => {
    const s = REG.clientFor('claude').scheduleLines(loop);
    expect(s.start).toEqual([
      "Start it in the orchestrator session with Claude Code's /loop:",
      `  ${loop.loop}`,
      `Without /loop: CronCreate, cron "${loop.cron}", recurring, with this prompt:`,
      `  ${loop.prompt}`,
    ]);
    expect(s.stop).toBe('CronDelete the job (CronList shows its id), or end the /loop');
    expect(REG.clientFor('claude').wakeLines(ctx).join(' ')).toContain('run ravenseat wait --pulse with run_in_background');
  });

  it('codex: the session waits in short steps, no wake-up and no schedule tool is claimed', () => {
    const c = REG.clientFor('codex');
    const w = c.wakeLines(ctx).join(' ');
    // CDX-HOST-1: the turn stays open, and a resume by hand proves nothing.
    expect(w).toContain('Codex promises none when a command ends');
    expect(w).toContain('keep the turn open, run ravenseat wait --pulse, and wait on it with empty polls of at most five minutes each');
    expect(w).toContain('run ravenseat pulse-check');
    expect(w).toMatch(/codex queue --resume: .*its exit code proves nothing/);
    expect(w).toContain('not tried in a real run');
    const s = c.scheduleLines(loop);
    // The prompt is lib/rescuePulse.js's (its LOOP END sentence still names CronDelete and /loop: a follow-up there).
    const all = `${w} ${s.start.join(' ').replace(loop.prompt, '')} ${s.stop}`;
    for (const claimed of ['run_in_background', 'CronCreate', '/loop', 'run_command', 'schedule tool']) expect(all).not.toContain(claimed);
  });

  it('codex: with the wake message the turn ends; without it one line says why and keeps the short steps (CDX-WAKE-1)', () => {
    const c = REG.clientFor('codex');
    const on = c.wakeLines({ ...ctx, wake: { ok: true, why: null } });
    expect(on).toHaveLength(1);
    expect(on[0]).toContain('leave ravenseat wait --pulse running and end the turn');
    expect(on[0]).toContain('run ravenseat pulse-check then, do what it lists and start ravenseat wait --pulse again');
    // SELF-LIVE-CODEX: what the live round showed, and no more.
    expect(on[0]).toContain('It woke an idle terminal twice on 27 December 2026, with codex-cli 0.179.0 on Windows.');
    expect(on[0]).not.toMatch(/not tried/i);
    const off = c.wakeLines({ ...ctx, wake: { ok: false, why: 'this session was not started with ravenseat open-codex' } });
    expect(off).toEqual([`${c.wakeLines(ctx)[0]} No wake message here: this session was not started with ravenseat open-codex.`]);
    // The other hosts have no wake of their own, so `ravenseat wait` ends as before for them.
    for (const id of ['claude', 'antigravity']) expect(REG.clientFor(id).wake).toBeUndefined();
  });

  it('antigravity: a finished background command wakes the conversation, and a timer is the safety net', () => {
    const g = REG.clientFor('antigravity');
    const w = g.wakeLines(ctx).join(' ');
    expect(w).toContain('start ravenseat wait --pulse with run_command and WaitMsBeforeAsync 500');
    expect(w).toContain('end the turn: a finished background command wakes this conversation');
    expect(w).toContain('set a one-time timer with the schedule tool, with the instruction to run ravenseat pulse-check');
    expect(w).not.toMatch(/not tried|do not say/);
    const s = g.scheduleLines(loop);
    expect(s.start[0]).toContain('schedule tool');
    expect(s.start[0]).toContain('not tried in a real run');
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

// =============================================================
// contextGuard.test.ts: the wind-down step and compaction in the context guard.
//
// The rules are enforced in lib/contextGuard.js (hook-context.mjs) and queueLogic.windDownGuard/startGuard (queue.mjs).
// The tests prove them there: the pure functions, the hook run as a process with a fake transcript, and queue.mjs against a
// copy of the queue in a temporary folder (QUEUE_FOLDER), never the real one.
//   - Not orchestrator: notice from 250k, stop at 400k.
//   - Orchestrator: wind-down at 350k (flag in the cursor), stop only at 550k.
//   - <task-notification> and <agent-message> are never stopped (otherwise the queue freezes).
//   - `start`/`next`/`fill` refuse during wind-down (exit 6); a new session (new --session name or new binding) resets.
//   - Compaction is the default. COMPACT at 280k after each compaction (no fixed
//     limit that triggers rotation), WIND_DOWN asks for compaction, not rotation, and the mode (manual or automatic
//     compaction, `queue.mjs compact auto|manual`) appears in the hook messages and on the board.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { NO_BANG_LINE } = await import('../../../../plugin/scripts/orchestrator/hook-owner-first.mjs');
/** The context hook's answer when it has nothing of its own to say: the standing line only, and nothing to the owner. */
const ONLY_NO_BANG = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: NO_BANG_LINE } };

type Cursor = {
  session: string;
  updated: string;
  event?: string | null;
  session_id?: string;
  session_id_time?: number;
  reset_from?: number;
  replaced?: { session_id: string; at: number }[];
  windDown?: { from: string; context: number | null; session_id: string };
  filled?: string;
};
type Decision = { action: string; setWindDown: boolean; limit?: number };
type G = {
  notice: number;
  stop: number;
  windDown: number;
  stopOrchestrator: number;
  compact: number;
};
type Mode = 'auto' | 'manual';
type Question = { sp: string; text?: string | null; recommendation?: string | null };

/* eslint-disable @typescript-eslint/no-require-imports */
const KV = require('../../../../plugin/scripts/orchestrator/lib/contextGuard') as {
  STANDARD: G;
  limits: (env?: Record<string, string | undefined>) => G;
  isSystemMessage: (p: string) => boolean;
  lastOrchestratorCall: (text: string) => number | null;
  orchestratorBinding: (input: {
    cursor: Cursor | null;
    sessionId: string | null;
    lastCall: number | null;
    now?: number;
  }) => { orchestrator: boolean; cursor: Cursor | null; changed: boolean };
  inWindDown: (m: Cursor | null, s: string) => boolean;
  assess: (input: {
    n: number | null;
    prompt: string;
    orchestrator: boolean;
    inWindDown?: boolean;
    compactions?: number;
    g?: G;
  }) => Decision;
  COMPACT_COMMAND: string;
  compactMode: (queue: unknown) => Mode;
  COMPACT_FOCUS: string;
  compactFocus: (input: { customInstructions: unknown; on: boolean }) => string;
  countCompactions: (text: string) => number;
  afterCompactBound: (input: { cursor: Cursor | null; sessionId: string | null }) => boolean;
  afterCompactBinding: (input: {
    cursor: Cursor | null;
    sessionId: string | null;
    agentId?: string | null;
    isTrack?: () => boolean;
    readTail: () => string;
    now?: number;
  }) => { bound: boolean; cursor: Cursor | null; changed: boolean };
  withoutWindDown: (m: Cursor | null, s: string) => { cursor: Cursor | null; changed: boolean };
  afterCompactText: (input: {
    show: string;
    question: Question[];
    unpushed: number | null;
    compactions: number;
    windDownRevoked?: boolean;
    mode?: Mode;
    g?: G;
    maxDraw?: number;
    now?: string | null;
    rules?: string | null;
    ownerQuestions?: { mode?: string; format?: string };
    restore?: string;
    base?: string;
    clear?: boolean;
    focusOrder?: string[];
    skill?: string;
  }) => string;
  SKILL_NOTICE_FILE: string;
  largeForeignSkills: (text: string) => { name: string; chars: number }[];
  foreignSkillNotice: (input: { transcript?: string | null; sessionId?: string | null; folder: string }) => { text: string; save: () => void };
  rebindAfterClear: (
    cursor: Cursor | null,
    input: { from?: string | null; to?: string | null; now?: number },
  ) => { cursor: Cursor | null; changed: boolean };
  applyClearRebind: (input: {
    cursor: Cursor | null;
    bound: boolean;
    from?: string | null;
    to?: string | null;
    now?: number;
    write: (c: Cursor) => unknown;
  }) => { cursor: Cursor | null; rebound: boolean };
  orchestratorRules: (text: string) => string | null;
  readOrchestratorRules: (files: string[]) => string | null;
  withWindDown: (m: Cursor, input: { sessionId: string; n: number; now?: number }) => Cursor;
  hookOutput: (
    b: Decision,
    input: {
      n: number;
      orchestrator: boolean;
      g?: G;
      now?: number;
      compactions?: number;
      mode?: Mode;
    },
  ) => Record<string, unknown> | null;
};
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  windDownGuard: (m: Cursor | null, now?: number) => { active: boolean; stop: boolean };
  startGuard: (
    queue: unknown,
    usage?: number,
    option?: { now?: number; force?: boolean; cursor?: Cursor | null },
  ) => { code: number; stop: string } | null;
  state: (
    queue: unknown,
    usage?: number,
    option?: { now?: number; cursor?: Cursor | null },
  ) => { canStart: number; stop?: string };
  newCursor: (
    previous: Cursor | null,
    option: { session?: string; event?: string; now?: string },
  ) => Cursor;
  LIMIT_NAME: string[];
  parseLimit: (name: string, raw: string) => { val?: unknown; error?: string };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-10-07T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const cursor = (field: Partial<Cursor> = {}): Cursor => ({
  session: 'queue A',
  updated: iso(NOW - 5 * MIN),
  event: 'pulse',
  ...field,
});
const g = KV.STANDARD;
// The block of other chats at 400k is opt-in (contextGuard.blockOtherChats); the tests of the block turn it on.
const gB = { ...KV.STANDARD, blockOthers: true };

describe('assess: the thresholds', () => {
  const v = (n: number, orchestrator: boolean, prompt = 'hello', inWindDown = false) =>
    KV.assess({ n, prompt, orchestrator, inWindDown, g });

  it('not orchestrator: nothing under 250k, notice from 250k, stop at 400k only when blockOthers is on', () => {
    expect(v(249_999, false).action).toBe('none');
    expect(v(250_000, false).action).toBe('notice');
    expect(v(399_999, false).action).toBe('notice');
    // Default (blockOthers off): still only a notice, also far above 400k.
    expect(v(400_000, false).action).toBe('notice');
    expect(v(900_000, false).action).toBe('notice');
    const on = (n: number) => KV.assess({ n, prompt: 'hello', orchestrator: false, g: gB });
    expect(on(399_999).action).toBe('notice');
    expect(on(400_000)).toMatchObject({ action: 'stop', limit: 400_000 });
    expect(v(600_000, false).setWindDown).toBe(false);
  });

  it('blockOthers: CONTEXT_BLOCK_OTHERS=1/0 overrides, default off without a config', () => {
    expect(KV.limits({}).blockOthers).toBe(false);
    expect(KV.limits({ CONTEXT_BLOCK_OTHERS: '1' }).blockOthers).toBe(true);
    expect(KV.limits({ CONTEXT_BLOCK_OTHERS: '0' }).blockOthers).toBe(false);
    // The orchestrator's own stop does not depend on it.
    expect(v(550_000, true, 'hello', true)).toMatchObject({ action: 'stop', limit: 550_000 });
  });

  it('orchestrator: notice from 250k, wind-down (flag set once) at 350k, stop only at 550k', () => {
    expect(v(279_999, true).action).toBe('notice');
    expect(v(300_000, true).action).toBe('compact');
    expect(v(350_000, true)).toEqual({ action: 'windDown', setWindDown: true });
    expect(v(450_000, true, 'hello', true)).toEqual({ action: 'windDown', setWindDown: false });
    expect(v(549_999, true, 'hello', true).action).toBe('windDown');
    expect(v(550_000, true, 'hello', true)).toMatchObject({ action: 'stop', limit: 550_000 });
    // If the context jumps straight past 550k, the flag is set anyway.
    expect(v(560_000, true).setWindDown).toBe(true);
  });

  it('task-notification and agent-message are never stopped, not even above the hard limit', () => {
    const tn = '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>';
    const am = '<agent-message from="a28a2efcb1203133e"> [Subagent hand-back] …';
    expect(KV.isSystemMessage(tn)).toBe(true);
    expect(KV.isSystemMessage(am)).toBe(true);
    expect(KV.isSystemMessage('hello <task-notification>')).toBe(false);
    expect(v(900_000, false, tn).action).toBe('notice');
    expect(v(900_000, false, am).action).toBe('notice');
    expect(v(900_000, true, tn, true).action).toBe('windDown');
    expect(v(900_000, true, am).setWindDown).toBe(true);
  });

  it('"continue:" gets through', () => {
    expect(v(450_000, false, 'continue: write the note').action).toBe('notice');
    expect(v(600_000, true, '  Continue: note').action).toBe('windDown');
  });

  it('the limits can be overridden with environment variables; invalid gives the default', () => {
    expect(
      KV.limits({
        CONTEXT_WIND_DOWN: '300000',
        CONTEXT_STOP_ORCHESTRATOR: '500000',
        CONTEXT_STOP: 'x',
      }),
    ).toEqual({
      notice: 250_000,
      stop: 400_000,
      windDown: 300_000,
      stopOrchestrator: 500_000,
      compact: 280_000,
      blockOthers: false,
    });
    expect(KV.limits({ CONTEXT_COMPACT: '260000' })).toMatchObject({ compact: 260_000 });
    // No fixed limit on the number of compactions any more.
    expect(KV.limits({ CONTEXT_MAX_COMPACT: '0' })).not.toHaveProperty('maxCompact');
  });

  // contextGuard.stopOrchestratorK and contextGuard.windDownK (off switches, owner request 02.12): thousand tokens,
  // 0 = off (never reached); the CONTEXT_* variables win over the setting.
  it('stopOrchestratorK and windDownK: 0 switches the stop and the wind-down off, the env vars win', () => {
    const L = (env: object, cfg: object) => (KV.limits as unknown as (e: object, c: object) => Record<string, number>)(env, cfg);
    const off = L({}, { contextGuard: { stopOrchestratorK: 0, windDownK: 0 } });
    expect(off.stopOrchestrator).toBe(Infinity);
    expect(off.windDown).toBe(Infinity);
    expect(L({}, { contextGuard: { stopOrchestratorK: 600, windDownK: 400 } })).toMatchObject({ stopOrchestrator: 600_000, windDown: 400_000 });
    expect(L({}, {})).toMatchObject({ stopOrchestrator: 550_000, windDown: 350_000 });
    expect(L({ CONTEXT_WIND_DOWN: '300000', CONTEXT_STOP_ORCHESTRATOR: '500000' }, { contextGuard: { stopOrchestratorK: 0, windDownK: 0 } }))
      .toMatchObject({ stopOrchestrator: 500_000, windDown: 300_000 });
    // With both off the orchestrator only gets the compact advice, never wind-down or a block.
    const a = KV.assess({ n: 900_000, prompt: 'hello', orchestrator: true, g: off });
    expect(a).toEqual({ action: 'compact', setWindDown: false });
    const text = JSON.stringify(KV.hookOutput(a, { n: 900_000, orchestrator: true, g: off }));
    expect(text).not.toMatch(/Infinity/);
  });

  it('hookOutput: block only at stop; wind-down says to save owner rules in handover.json, never the old note', () => {
    expect(
      KV.hookOutput({ action: 'none', setWindDown: false }, { n: 1, orchestrator: false }),
    ).toBeNull();
    const stop = KV.hookOutput(KV.assess({ n: 400_000, prompt: 'hello', orchestrator: false, g: gB }), {
      n: 400_000,
      orchestrator: false,
      g: gB,
    });
    expect(stop).toMatchObject({ decision: 'block' });
    const by = KV.hookOutput(v(360_000, true), { n: 360_000, orchestrator: true, g, now: NOW });
    expect(by).not.toHaveProperty('decision');
    const ctx = (by as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput
      .additionalContext;
    expect(ctx).toContain('handover.json');
    expect(ctx).toMatch(/handover rule "<text>"/);
    expect(ctx).not.toContain('handover-ongoing');
    expect(KV).not.toHaveProperty('HANDOVER_NOTE');
    expect(ctx).toMatch(/start NO new tasks/);
  });
});

describe('COMPACT: /compact with focus before wind-down', () => {
  const limit = JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'x' });
  const v = (n: number, compactions: number, prompt = 'hello', inWindDown = false) =>
    KV.assess({ n, prompt, orchestrator: true, inWindDown, compactions, g });

  it('countCompactions counts only real compact_boundary rows', () => {
    expect(KV.countCompactions('')).toBe(0);
    const quote = JSON.stringify({
      type: 'user',
      message: { content: 'count "subtype":"compact_boundary" rows' },
    });
    const compactSpaced = '{"type": "system", "subtype": "compact_boundary"}';
    const text = [
      '{"type":"user"}',
      limit,
      quote,
      'broken {"subtype":"compact_boundary"',
      limit,
    ];
    expect(KV.countCompactions(text.join('\n'))).toBe(2);
    expect(KV.countCompactions(`${limit}\n${compactSpaced}\n`)).toBe(2);
  });

  it('orchestrator: compact from 280k after each compaction, wind-down only at 350k', () => {
    expect(v(279_999, 0).action).toBe('notice');
    expect(v(280_000, 0)).toEqual({ action: 'compact', setWindDown: false });
    expect(v(349_999, 1)).toEqual({ action: 'compact', setWindDown: false });
    // No fixed limit on the number of compactions: the cycle starts again each time.
    expect(v(280_000, 2)).toEqual({ action: 'compact', setWindDown: false });
    expect(v(300_000, 7)).toEqual({ action: 'compact', setWindDown: false });
    // The emergency brake: the owner has not compacted, so the wind-down comes at 350k regardless of count.
    expect(v(350_000, 1)).toEqual({ action: 'windDown', setWindDown: true });
    expect(v(350_000, 5)).toEqual({ action: 'windDown', setWindDown: true });
    expect(v(360_000, 3, 'hello', true)).toEqual({ action: 'windDown', setWindDown: false });
    expect(v(550_000, 0, 'hello', true)).toMatchObject({ action: 'stop', limit: 550_000 });
  });

  it('not orchestrator is unaffected by compactions', () => {
    const w = (n: number, k: number) =>
      KV.assess({ n, prompt: 'hello', orchestrator: false, compactions: k, g: gB }).action;
    expect(w(300_000, 0)).toBe('notice');
    expect(w(300_000, 5)).toBe('notice');
    expect(w(400_000, 0)).toBe('stop');
  });

  it('system messages are never stopped, not even in the COMPACT step', () => {
    const tn = '<task-notification><task-id>a1</task-id>';
    const am = '<agent-message from="a1"> [Subagent hand-back]';
    expect(v(300_000, 0, tn).action).toBe('compact');
    expect(v(300_000, 2, am).action).toBe('compact');
    expect(v(900_000, 0, am).action).toBe('windDown');
    expect(v(900_000, 2, tn, true).action).toBe('windDown');
  });

  type HookOut = {
    systemMessage: string;
    reason?: string;
    hookSpecificOutput: { additionalContext: string };
  };
  const out = (n: number, compactions: number, mode: 'auto' | 'manual' = 'manual') =>
    KV.hookOutput(v(n, compactions), {
      n,
      orchestrator: true,
      g,
      now: NOW,
      compactions,
      mode,
    }) as HookOut;

  it('hookOutput for compact (manual): ready /compact line, the note, no rotation, no block', () => {
    const u = out(300_000, 1);
    expect(u).not.toHaveProperty('decision');
    // Plain /compact: the PreCompact hook adds the focus (COMPACT_FOCUS), and a typed focus would replace it.
    expect(KV.COMPACT_COMMAND).toBe('/compact');
    expect(u.systemMessage).toContain(KV.COMPACT_COMMAND);
    expect(u.systemMessage).toMatch(/compaction no\. 2/);
    expect(u.systemMessage).toMatch(/manual/);
    expect(u.systemMessage).not.toMatch(/rotate|new window/i);
    expect(u.systemMessage).not.toContain('—');
    const ctx = u.hookSpecificOutput.additionalContext;
    expect(ctx).toMatch(/finish/i);
    expect(ctx).toMatch(/cannot run \/compact yourself/);
    expect(ctx).toContain('handover.json');
    expect(ctx).not.toContain('handover-ongoing');
    // After many compactions: the same message, never rotation.
    expect(out(300_000, 6).systemMessage).toContain(KV.COMPACT_COMMAND);
  });

  it('hookOutput for compact (auto): the compaction comes by itself, the line is a fallback', () => {
    const u = out(300_000, 0, 'auto');
    expect(u.systemMessage).toMatch(/automatic/i);
    expect(u.systemMessage).toContain(KV.COMPACT_COMMAND);
    expect(u.hookSpecificOutput.additionalContext).toContain('handover.json');
    expect(u.hookSpecificOutput.additionalContext).toMatch(/automatic/i);
  });

  it('hookOutput for wind-down: "compact now" with a ready line; a new session only as a last resort', () => {
    for (const k of [0, 2, 5]) {
      const u = out(360_000, k);
      expect(u.systemMessage).toContain(KV.COMPACT_COMMAND);
      expect(u.systemMessage).toMatch(/compact now/i);
      expect(u.systemMessage).toMatch(/last resort/);
      expect(u.systemMessage).not.toMatch(/Rotate the session/);
      expect(u.hookSpecificOutput.additionalContext).toMatch(/lifted/);
    }
    expect(out(360_000, 0, 'auto').systemMessage).toMatch(/automatic/i);
  });

  it('hookOutput for stop: every session is asked to compact, never to start a new session', () => {
    const orch = KV.hookOutput(v(560_000, 0), { n: 560_000, orchestrator: true, g }) as HookOut;
    expect(orch.reason).toContain(KV.COMPACT_COMMAND);
    expect(orch.reason).toMatch(/last resort/);
    const others = KV.hookOutput(KV.assess({ n: 410_000, prompt: 'hello', orchestrator: false, g: gB }), {
      n: 410_000,
      orchestrator: false,
      g: gB,
    }) as HookOut;
    expect(others.reason).toContain(KV.COMPACT_COMMAND);
    expect(others.reason).not.toMatch(/new session/i);
  });

  // 04.12 (owner): a Ravenseat session is compacted, never rotated. The project state lives outside the chat (the
  // queue, the handover note) and the compaction focus keeps open work, so no session, orchestrator or not, is told
  // to suggest a handover note and a new session.
  // FR-14 (owner 05.12): the notice level shows the owner nothing in any session; only a short silent model hint.
  it('hookOutput for notice in a session that is not the orchestrator: no owner text, never a new session', () => {
    for (const mode of ['auto', 'manual'] as const) {
      const u = KV.hookOutput({ action: 'notice', setWindDown: false }, { n: 254_000, orchestrator: false, g, mode }) as Record<string, any>;
      expect(u.systemMessage).toBeUndefined();
      const ctx = u.hookSpecificOutput.additionalContext;
      expect(ctx).not.toMatch(/suggest a handover note|a new session when/i);
      expect(ctx).toMatch(/do not suggest a new session/i);
      expect(ctx).toMatch(/compact/i);
    }
  });

  it('compactMode: limits.autocompact in the queue file, default auto', () => {
    expect(KV.compactMode(null)).toBe('auto');
    expect(KV.compactMode({})).toBe('auto');
    expect(KV.compactMode({ limits: { autocompact: false } })).toBe('manual');
    expect(KV.compactMode({ limits: { autocompact: true } })).toBe('auto');
    expect(L.LIMIT_NAME).toContain('autocompact');
    expect(L.parseLimit('autocompact', 'on')).toEqual({ val: true });
    expect(L.parseLimit('autocompact', 'auto')).toEqual({ val: true });
    expect(L.parseLimit('autocompact', 'manual')).toEqual({ val: false });
    expect(L.parseLimit('autocompact', 'maybe')).toHaveProperty('error');
  });

  it('COMPACT_FOCUS: one short general text for every session, without orchestrator words', () => {
    const t = KV.COMPACT_FOCUS;
    expect(t.length).toBeLessThanOrEqual(1_500);
    for (const w of ['own words', 'sha', 'not pushed', 'permission prompt']) expect(t, w).toContain(w);
    expect(t).not.toMatch(/orchestrator/i);
    expect(t).not.toContain('handover-ongoing');
    expect(t).not.toContain('—');
  });

  it('COMPACT_FOCUS: at most about 25,000 characters, old user messages one line each, decisions, questions and running work kept', () => {
    const t = KV.COMPACT_FOCUS;
    expect(t).toContain('at most about 25,000 characters');
    expect(t).toMatch(/old user messages to one line each \(the newest stay verbatim\)/);
    expect(t).toMatch(/finished tasks/);
    expect(t).toMatch(/error lessons already in memory or a file/);
    // What the length target may never cost, named as such and still in the numbered list.
    expect(t).toContain('Never drop a decision in force, a standing instruction, a rejection, an open question or running work to meet the length.');
    expect(t).toMatch(/^1\. .*decisions and rejections/m);
    expect(t).toMatch(/^2\. Work still running or waiting/m);
    expect(t).toMatch(/^5\. .*any open question/m);
    // It fits a session that is not the orchestrator: the PreCompact hook cannot tell them apart.
    expect(t).not.toMatch(/orchestrator|ravenseat|\btrack\b/i);
  });

  it('compactFocus: the text unless the user typed a focus or the setting is off', () => {
    expect(KV.compactFocus({ customInstructions: undefined, on: true })).toBe(KV.COMPACT_FOCUS);
    expect(KV.compactFocus({ customInstructions: '  ', on: true })).toBe(KV.COMPACT_FOCUS);
    expect(KV.compactFocus({ customInstructions: 'keep X', on: true })).toBe('');
    expect(KV.compactFocus({ customInstructions: undefined, on: false })).toBe('');
  });

  it('afterCompactBound: only the session the cursor is bound to', () => {
    expect(KV.afterCompactBound({ cursor: cursor({ session_id: 's1' }), sessionId: 's1' })).toBe(true);
    expect(KV.afterCompactBound({ cursor: cursor({ session_id: 's1' }), sessionId: 's2' })).toBe(
      false,
    );
    expect(KV.afterCompactBound({ cursor: cursor(), sessionId: 's1' })).toBe(false);
    expect(KV.afterCompactBound({ cursor: null, sessionId: 's1' })).toBe(false);
    expect(KV.afterCompactBound({ cursor: cursor({ session_id: 's1' }), sessionId: null })).toBe(
      false,
    );
  });

  it('COMPACT_FOCUS: the summary does not restate the queue loop, since the resume text adds it', () => {
    expect(KV.COMPACT_FOCUS).toContain('Do not restate the queue loop or its commands: the resume text after the compaction adds them.');
  });

  // BIND-KEEP-1: the compaction binds the session that runs the queue, from its own transcript, before the text is chosen.
  describe('afterCompactBinding', () => {
    const HOUR = 60 * MIN;
    const call = (ms: number, command = 'ravenseat fill') =>
      JSON.stringify({ type: 'assistant', timestamp: iso(ms), message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
    const bind = (c: Cursor | null, sessionId: string | null, tail: string | (() => string), over: object = {}) =>
      KV.afterCompactBinding({ cursor: c, sessionId, readTail: typeof tail === 'function' ? tail : () => tail, now: NOW, ...over });
    // 26.12: s1 bound, idle for 3 h, then a queue command 1 min before the compaction.
    const idle = cursor({ updated: iso(NOW - 3 * HOUR), session_id: 's1', session_id_time: NOW - 3 * HOUR });
    const revived = L.newCursor(idle, { event: 'fill A-1', now: iso(NOW - MIN) });
    const oldCall = call(NOW - 3 * HOUR - 1000);
    const newCall = call(NOW - MIN - 1000);

    it('a marker that expired and was updated by this session binds it again', () => {
      expect(revived.session_id).toBeUndefined();
      const r = bind(revived, 's1', `${oldCall}\n${newCall}`);
      expect(r).toMatchObject({ bound: true, changed: true });
      expect(r.cursor).toMatchObject({ session_id: 's1', session_id_time: NOW - MIN - 1000 });
      // A later command of the same loop keeps what the check needs.
      const later = L.newCursor(revived, { event: 'set A-1 done', now: iso(NOW - MIN / 2) });
      expect(bind(later, 's1', newCall).bound).toBe(true);
    });

    it('another session updated the expired marker: the idle session is not bound', () => {
      expect(bind(revived, 's1', oldCall)).toEqual({ bound: false, cursor: revived, changed: false });
    });

    it('another session took a live marker, under a new name or by a newer call: the replaced session is not bound', () => {
      const live = cursor({ session_id: 's1', session_id_time: NOW - 20 * MIN });
      const renamed = L.newCursor(live, { session: 'queue B', event: 'pulse', now: iso(NOW - MIN) });
      const mine = call(NOW - 6 * MIN); // fresh, but from before the other session took over
      expect(bind(renamed, 's1', mine)).toEqual({ bound: false, cursor: renamed, changed: false });
      const again = L.newCursor(renamed, { event: 'fill A-1', now: iso(NOW - MIN / 2) });
      expect(bind(again, 's1', mine).bound).toBe(false);
      expect(bind(again, 's2', newCall).bound).toBe(true);
      const taken = cursor({ session_id: 's2', session_id_time: NOW - 2 * MIN });
      expect(bind(taken, 's1', mine).bound).toBe(false);
    });

    // UPGRADE-FIX-1: s1 held the role, and s2 took it over with a new name 1 min ago.
    describe('a session replaced by an explicit takeover', () => {
      const live = cursor({ session_id: 's1', session_id_time: NOW - 20 * MIN });
      const T = NOW - MIN;
      const taken = L.newCursor(live, { session: 'queue B', event: 'pulse', now: iso(T) });
      const message = (c: Cursor | null, sessionId: string, tail: string, now = NOW) =>
        KV.orchestratorBinding({ cursor: c, sessionId, lastCall: KV.lastOrchestratorCall(tail), now });
      // Matches an orchestrator call and is newer than the marker's last update, but it moved nothing (a refused start).
      const late = call(NOW - 2 * MIN, 'ravenseat start A-1');

      it('acceptance 3: neither a compaction nor a plain message gives it the role back, and the new session keeps it', () => {
        expect(taken.replaced).toEqual([{ session_id: 's1', at: T }]);
        expect(bind(taken, 's1', late)).toEqual({ bound: false, cursor: taken, changed: false });
        expect(message(taken, 's1', late)).toEqual({ orchestrator: false, cursor: taken, changed: false });
        // The new session's own pulse is stamped just before the takeover is written, and still binds.
        const mine = message(taken, 's2', newCall);
        expect(mine).toMatchObject({ orchestrator: true, changed: true });
        expect(bind(taken, 's2', newCall).bound).toBe(true);
        for (const c of [mine.cursor, L.newCursor(mine.cursor, { event: 'fill A-1', now: iso(NOW) })]) {
          expect(c).toMatchObject({ session_id: 's2', replaced: taken.replaced });
          expect(message(c, 's1', late).orchestrator).toBe(false);
          expect(bind(c, 's1', late).bound).toBe(false);
        }
      });

      it('it stays refused when the new session pauses over 2 hours, and after a second takeover', () => {
        const b = message(taken, 's2', newCall).cursor;
        const later = NOW + 3 * HOUR;
        const paused = L.newCursor(b, { event: 'fill A-1', now: iso(later) });
        expect(paused.session_id).toBeUndefined();
        expect(paused.replaced).toEqual(taken.replaced);
        expect(message(paused, 's2', call(later - 1000), later).orchestrator).toBe(true);
        const third = L.newCursor(b, { session: 'queue C', event: 'pulse', now: iso(NOW) });
        expect(third.replaced).toEqual([{ session_id: 's1', at: T }, { session_id: 's2', at: NOW }]);
        for (const [id, tail] of [['s1', late], ['s2', newCall]] as const) {
          expect(message(third, id, tail).orchestrator, id).toBe(false);
          expect(bind(third, id, tail).bound, id).toBe(false);
        }
        expect(message(third, 's3', call(NOW - 1000)).orchestrator).toBe(true);
      });

      it('its own later orchestrator call is a real takeover, also under a new name', () => {
        const back = message(L.newCursor(taken, { event: 'fill A-1', now: iso(NOW - 1000) }), 's1', call(NOW - 2000));
        expect(back).toMatchObject({ orchestrator: true, changed: true });
        expect(back.cursor).toMatchObject({ session_id: 's1' });
        expect(back.cursor).not.toHaveProperty('replaced');
        const b = message(taken, 's2', newCall).cursor;
        const named = L.newCursor(b, { session: 'queue A2', event: 'pulse', now: iso(NOW - 1000) });
        expect(bind(named, 's1', call(NOW - 2000)).bound).toBe(true);
        expect(message(named, 's2', newCall).orchestrator).toBe(false);
      });

      it('a session that renames itself is refused until its next orchestrator call', () => {
        expect(message(taken, 's1', newCall).orchestrator).toBe(false);
        expect(message(taken, 's1', call(NOW - MIN / 2)).orchestrator).toBe(true);
      });

      it('acceptance 4: a pause over 2 hours records no replaced session, and a marker without the field works as before', () => {
        expect(revived).not.toHaveProperty('replaced');
        expect(message(revived, 's1', newCall).orchestrator).toBe(true);
        expect(bind(revived, 's1', newCall).bound).toBe(true);
        expect(message({ ...taken, replaced: undefined }, 's1', late).orchestrator).toBe(true);
      });

      it('keeps the last five replaced sessions', () => {
        let c: Cursor = live;
        for (let i = 2; i <= 8; i++) c = { ...L.newCursor(c, { session: `queue ${i}`, event: 'pulse', now: iso(NOW) }), session_id: `s${i}` };
        expect(c.replaced?.map((r) => r.session_id)).toEqual(['s3', 's4', 's5', 's6', 's7']);
      });
    });

    it('an expired marker with no command before the compaction: its own session is bound, a replaced one is not', () => {
      expect(bind(idle, 's1', oldCall)).toEqual({ bound: true, cursor: idle, changed: false });
      expect(bind({ ...idle, session_id: 's2' }, 's1', oldCall).bound).toBe(false);
      expect(bind({ ...idle, session_id: undefined }, 's1', newCall).bound).toBe(false);
    });

    it('a subagent or a track session is never bound by its transcript', () => {
      expect(bind(revived, 's1', newCall, { agentId: 'a1' }).bound).toBe(false);
      expect(bind({ ...revived, session_id: 's1' }, 's1', newCall, { agentId: 'a1' }).bound).toBe(false);
      expect(bind(revived, 's1', newCall, { isTrack: () => true }).bound).toBe(false);
    });

    it('a transcript or a marker that cannot be read: unbound, no error', () => {
      const broken = () => {
        throw new Error('ENOENT');
      };
      expect(bind(revived, 's1', broken)).toEqual({ bound: false, cursor: revived, changed: false });
      expect(bind(revived, 's1', '').bound).toBe(false);
      expect(bind(null, 's1', newCall)).toEqual({ bound: false, cursor: null, changed: false });
      expect(bind(revived, null, newCall).bound).toBe(false);
      // A marker an older version reset has no reset_from: only a call after the reset binds.
      const { reset_from: _gone, ...older } = revived;
      expect(bind(older, 's1', newCall).bound).toBe(false);
      expect(bind(older, 's1', call(NOW - MIN / 2)).bound).toBe(true);
    });
  });

  it('withoutWindDown: removes only the session\'s own wind-down', () => {
    const by = { from: iso(NOW), context: 360_000, session_id: 's1' };
    const m = cursor({ session_id: 's1', windDown: by });
    expect(KV.withoutWindDown(m, 's1')).toEqual({ cursor: cursor({ session_id: 's1' }), changed: true });
    expect(KV.withoutWindDown(m, 's2')).toEqual({ cursor: m, changed: false });
    expect(KV.withoutWindDown(cursor({ session_id: 's1' }), 's1').changed).toBe(false);
  });

  // CLEAR-WINDOW-2 (H3): /clear of the bound orchestrator hands the cursor to the fresh session at once.
  it('rebindAfterClear: the cursor that held the pushing session names the fresh one, without the old wind-down', () => {
    const by = { from: iso(NOW), context: 360_000, session_id: 's-old' };
    const m = cursor({ session_id: 's-old', session_id_time: NOW - MIN, windDown: by });
    expect(KV.rebindAfterClear(m, { from: 's-old', to: 's-new', now: NOW })).toEqual({
      cursor: cursor({ session_id: 's-new', session_id_time: NOW }),
      changed: true,
    });
    // Another session holds the cursor, the same id, or a missing id or cursor: unchanged.
    const other = cursor({ session_id: 'x' });
    expect(KV.rebindAfterClear(other, { from: 's-old', to: 's-new', now: NOW })).toEqual({ cursor: other, changed: false });
    expect(KV.rebindAfterClear(m, { from: 's-old', to: 's-old', now: NOW }).changed).toBe(false);
    expect(KV.rebindAfterClear(m, { from: 's-old', to: null, now: NOW }).changed).toBe(false);
    expect(KV.rebindAfterClear(null, { from: 's-old', to: 's-new', now: NOW })).toEqual({ cursor: null, changed: false });
  });

  // CLEAR-WINDOW-2 r1: the hook step around the rebind: the write, a write that fails, and an unbound clear.
  it('applyClearRebind: writes the re-bound cursor; a failed write or an unbound clear keeps the old cursor', () => {
    const m = cursor({ session_id: 's-old' });
    const written: unknown[] = [];
    const ok = KV.applyClearRebind({ cursor: m, bound: true, from: 's-old', to: 's-new', now: NOW, write: (c: unknown) => written.push(c) });
    expect(ok).toEqual({ cursor: cursor({ session_id: 's-new', session_id_time: NOW }), rebound: true });
    expect(written).toEqual([ok.cursor]);
    // The write throws (an unwritable orchestrator.json): no throw, the old cursor stays and nothing counts as re-bound.
    const failed = KV.applyClearRebind({
      cursor: m,
      bound: true,
      from: 's-old',
      to: 's-new',
      now: NOW,
      write: () => {
        throw new Error('EPERM');
      },
    });
    expect(failed).toEqual({ cursor: m, rebound: false });
    // An unbound clear (the cursor held another session): no rebind, no write.
    const calls: unknown[] = [];
    expect(KV.applyClearRebind({ cursor: m, bound: false, from: 's-old', to: 's-new', now: NOW, write: (c: unknown) => calls.push(c) })).toEqual({ cursor: m, rebound: false });
    expect(calls).toEqual([]);
  });

  // CLEAR-WINDOW-2 (M2): a clear is no compaction: its own text, no "compacted" and no "continues by itself".
  it('afterCompactText with clear: clear-specific heading and resume line, the given current state, no compaction text', () => {
    for (const mode of ['auto', 'manual'] as Mode[]) {
      const t = KV.afterCompactText({ show: 'Q', question: [], unpushed: 0, compactions: 0, mode, g, clear: true, base: 'main', restore: 'State at the clear, branch main:' });
      expect(t).toMatch(/^\[hook-after-compact\] The owner cleared the context with \/clear in the clear window after a push of main/);
      expect(t).not.toMatch(/has been compacted|continues by itself|time for a new compaction|before the compaction/);
      expect(t).toContain('After /clear no turn starts by itself');
      expect(t).toContain('owner message from before the clear');
      expect(t).toContain('State at the clear, branch main:');
    }
    // WEEKEND-REVIEW-1: an idle clear had no push: the text says idle.
    const idle = KV.afterCompactText({ show: 'Q', question: [], unpushed: 0, compactions: 0, mode: 'auto', g, clear: true, idle: true, base: 'main' });
    expect(idle).toMatch(/^\[hook-after-compact\] The owner cleared the context with \/clear while the queue was idle; /);
    expect(idle).not.toContain('after a push');
    // Without clear the compaction text is unchanged.
    expect(KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, mode: 'auto', g })).toMatch(/has been compacted/);
  });

  it('afterCompactText: queue state, open questions and unpushed commits, within the cap', () => {
    const t = KV.afterCompactText({
      show: 'ACTIVE (1):\n  X  running  queue/X',
      question: [{ sp: 'Q1', text: 'Should we?', recommendation: 'yes' }],
      unpushed: 4,
      base: 'main',
      compactions: 1,
      windDownRevoked: true,
      g,
    });
    expect(t).toMatch(/^\[hook-after-compact\]/);
    expect(t).toContain('ACTIVE (1):');
    expect(t).toContain('Q1: Should we? (recommendation: yes)');
    expect(t).toContain('Unpushed commits on main: 4');
    expect(t).toMatch(/compaction no\. 1/);
    expect(t).toMatch(/wind-down.*revoked/i);
    expect(t).toMatch(/manual/);
    // The resume instruction: handover.json, pulse, receive, fill, without waiting for the owner; never the old note.
    expect(t).toMatch(/RESUME/);
    expect(t).toContain('handover.json');
    expect(t).toContain('ravenseat handover show');
    expect(t).not.toMatch(/handover-ongoing|handover (now|archive|write)|Keep the note updated/);
    expect(t).toContain('ravenseat orchestrator pulse');
    expect(t).toContain('ravenseat receive');
    expect(t).toContain('ravenseat fill');
    // REVIEW-PILE 11.12: the owner's unanswered message comes first, and a stopped queue stays stopped.
    expect(t).toMatch(/first answer any owner message/);
    expect(t).toMatch(/stopped stays stopped/);
    const lang = KV.afterCompactText({
      show: 'x'.repeat(50_000),
      question: [],
      unpushed: null,
      compactions: 5,
      mode: 'auto',
      g,
    });
    expect(lang.length).toBeLessThanOrEqual(12_000);
    expect(lang).toContain('Unpushed commits on baseBranch: unknown');
    // No fixed limit: not even after 5 compactions is rotation the next step.
    expect(lang).not.toMatch(/rotate|new window/i);
    expect(lang).toMatch(/automatic/i);
    expect(lang).toMatch(/RESUME/);
    expect(lang).toContain('No open owner questions');
  });

  // IN-20 FL-7: in compact mode auto the compaction is silent: the orchestrator never tells the owner about context
  // size, the handover note or a new session, and nothing it is given suggests it.
  describe('compaction is silent in auto mode (IN-20 FL-7)', () => {
    const OWNER_TALK = /tell the owner|ask the owner|start a new session|time for a new compaction/i;
    const SILENT = /say nothing to the owner about (it|context size)/i;

    it('the after-compact text in auto mode suggests nothing for the owner, and says so; manual keeps the cycle line', () => {
      const auto = KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 2, mode: 'auto', g });
      expect(auto).not.toMatch(OWNER_TALK);
      expect(auto).toMatch(SILENT);
      const manual = KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 2, mode: 'manual', g });
      expect(manual).toContain('it is time for a new compaction');
      expect(manual).not.toMatch(SILENT);
    });

    it('the orchestrator notice in auto mode shows the owner nothing and tells the model to stay silent', () => {
      const n = KV.hookOutput({ action: 'notice', setWindDown: false }, { n: 200_000, orchestrator: true, g, mode: 'auto' }) as Record<string, any>;
      expect(n.systemMessage).toBeUndefined();
      expect(n.hookSpecificOutput.additionalContext).toMatch(SILENT);
      const compact = KV.hookOutput({ action: 'compact', setWindDown: false }, { n: 300_000, orchestrator: true, g, mode: 'auto' }) as Record<string, any>;
      expect(compact.hookSpecificOutput.additionalContext).toMatch(SILENT);
      // FR-14: manual mode and other sessions show the owner nothing at the notice level either.
      expect((KV.hookOutput({ action: 'notice', setWindDown: false }, { n: 200_000, orchestrator: true, g, mode: 'manual' }) as any).systemMessage).toBeUndefined();
      expect((KV.hookOutput({ action: 'notice', setWindDown: false }, { n: 200_000, orchestrator: false, g, mode: 'auto' }) as any).systemMessage).toBeUndefined();
    });

    it('CLEAR-WINDOW-2: the silence exempts the owner-asked clear window offer, without owner talk', () => {
      const auto = KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 2, mode: 'auto', g });
      expect(auto).toContain('The one exception is the "Clear window:" line after a push');
      expect(auto).not.toMatch(OWNER_TALK);
    });

    it('the rule block carries the rule in one line', () => {
      const md = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'CLAUDE.queue.md'), 'utf8');
      const line = (KV.orchestratorRules(md) as string).split('\n').filter((l: string) => l.includes('**Compaction is silent'));
      expect(line.length).toBe(1);
      expect(line[0]).toMatch(/auto/);
      expect(line[0]).toMatch(/context size/);
      expect(line[0]).toMatch(/new session/);
    });
  });

  // IN-17: the orchestrator rules come back after compaction from their one source, the "## Orchestrator rules"
  // section of CLAUDE.queue.md, read at run time (the skills that carry them are summarized away).
  describe('the orchestrator rules after compaction (IN-17)', () => {
    const PLUGIN_QUEUE_MD = join(__dirname, '..', '..', '..', '..', 'plugin', 'CLAUDE.queue.md');
    const realBlock = () => KV.orchestratorRules(readFileSync(PLUGIN_QUEUE_MD, 'utf8')) as string;

    it('orchestratorRules takes the section from its heading to the next one; null without it', () => {
      const md = '# T\n\n## Orchestrator rules\n- one\n- two\n\n## Next\n- not this\n';
      expect(KV.orchestratorRules(md)).toBe('## Orchestrator rules\n- one\n- two');
      expect(KV.orchestratorRules('# T\n## Other\n- x\n')).toBeNull();
      expect(KV.orchestratorRules('## Orchestrator rules\r\n- last\r\n')).toBe('## Orchestrator rules\n- last');
    });

    it('the block of the real CLAUDE.queue.md is in the after-compact text, whole', () => {
      const block = realBlock();
      expect(block).toContain('**Owner questions never block:**');
      const t = KV.afterCompactText({ show: 'ACTIVE (0)', question: [], unpushed: 0, compactions: 1, g, rules: block });
      expect(t).toContain(block);
    });

    it('editing the source changes both: readOrchestratorRules reads the file at run time, first file that exists', () => {
      const dir = mkdtempSync(join(tmpdir(), 'in17-rules-'));
      try {
        const own = join(dir, 'CLAUDE.queue.md');
        const edited = readFileSync(PLUGIN_QUEUE_MD, 'utf8').replace('**One yes is enough:**', '**One yes is enough (edited):**');
        writeFileSync(own, edited);
        const rules = KV.readOrchestratorRules([join(dir, 'missing.md'), own, PLUGIN_QUEUE_MD]) as string;
        expect(rules).toContain('(edited)');
        expect(KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, g, rules })).toContain('**One yes is enough (edited):**');
        expect(KV.readOrchestratorRules([join(dir, 'missing.md')])).toBeNull();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('stays inside the existing cap (12,000 chars) with many questions and a long queue; the block is never cut', () => {
      const block = realBlock();
      const many = Array.from({ length: 40 }, (_, i) => ({ sp: `Q-${i}`, text: 'q'.repeat(120), recommendation: 'yes' }));
      const t = KV.afterCompactText({ show: 'x'.repeat(50_000), question: many, unpushed: 3, compactions: 2, g, rules: block });
      expect(t.length).toBeLessThanOrEqual(12_000);
      expect(t).toContain(block);
      // The block comes before the questions, so a cut at the cap never reaches it.
      expect(t.indexOf(block)).toBeLessThan(t.indexOf('Q-0'));
      // HANDOVER-LOG-RETIRE-1: a stray `now` input (the retired note's "Now" part) is ignored.
      const stray = KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, g, now: 'OLD-NOW-PART' } as never);
      expect(stray).not.toContain('OLD-NOW-PART');
      expect(stray).not.toContain('"Now" part');
    });

    it('no rules given (no file): no block, as before', () => {
      const t = KV.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, g });
      expect(t).not.toContain('## Orchestrator rules');
    });
  });

  // IN-17 #3: ownerQuestions.mode, remind (default) or dialog; the after-compact text names the active mode in one line.
  describe('ownerQuestions.mode (IN-17)', () => {
    const base = { show: '', question: [], unpushed: 0, compactions: 1, g };

    it('remind is the default and says: one chat line, never a blocking dialog while anything can run', () => {
      for (const t of [KV.afterCompactText(base), KV.afterCompactText({ ...base, ownerQuestions: { mode: 'remind' } })]) {
        const line = t.split('\n').find((l) => l.startsWith('Owner questions (ownerQuestions.mode):')) ?? '';
        expect(line).toContain('remind');
        expect(line).toMatch(/never a blocking dialog/);
      }
    });

    it('dialog names the dialog; an unknown value falls back to remind', () => {
      const d = KV.afterCompactText({ ...base, ownerQuestions: { mode: 'dialog' } });
      expect(d).toMatch(/^Owner questions \(ownerQuestions\.mode\): dialog\b.*\/ravenseat:decide/m);
      const u = KV.afterCompactText({ ...base, ownerQuestions: { mode: 'shout' } });
      expect(u).toMatch(/^Owner questions \(ownerQuestions\.mode\): remind\b/m);
    });

    it('the setting: STANDARD remind, a choice row remind|dialog, and the rule block names it', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { STANDARD } = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
      expect(STANDARD.ownerQuestions.mode).toBe('remind');
      const r = R.rowFor('ownerQuestions.mode');
      expect(r?.type).toBe('choice');
      expect(r?.choices).toEqual(['remind', 'dialog']);
      const md = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'CLAUDE.queue.md'), 'utf8');
      expect(KV.orchestratorRules(md)).toContain('ownerQuestions.mode');
    });
  });
});

/** A transcript row for a loaded skill, as Claude Code writes it. */
const skillRow = (name: string, from: string, chars: number) =>
  JSON.stringify({ type: 'user', isMeta: true, invokedSkill: { name, path: from }, message: { role: 'user', content: [{ type: 'text', text: 's'.repeat(chars) }] } });

describe('OUTPUT-REPEAT-1: the text after a compaction', () => {
  const view = (n: number) =>
    `ACTIVE (0)\nFOCUS "Dec: two": ${Array.from({ length: n }, (_, i) => `${i + 1} T-${i + 1} Title ${i + 1}`).join(' → ')} · rest fills free slots · until 24.12\n  1 ready in focus`;
  const order = (n: number) => Array.from({ length: n }, (_, i) => `task:T-${i + 1}`);
  const base = { question: [], unpushed: 0, compactions: 1, g };

  it('the FOCUS line gives the first five ids and a count', () => {
    const t = KV.afterCompactText({ ...base, show: view(12), focusOrder: order(12) });
    expect(t).toContain('\nFOCUS "Dec: two": T-1 → T-2 → T-3 → T-4 → T-5 (+7 more, 12 in all) · rest fills free slots · until 24.12\n  1 ready in focus');
    expect(KV.afterCompactText({ ...base, show: view(2), focusOrder: order(2) })).toContain('"Dec: two": T-1 → T-2 (2 in all) · rest');
    expect(KV.afterCompactText({ ...base, show: view(12) })).toContain('12 T-12 Title 12 · rest');
  });

  it('largeForeignSkills: only over 20,000 characters, never a Ravenseat skill; the attachment cut at 20,000 counts', () => {
    const attachment = JSON.stringify({ type: 'attachment', attachment: { type: 'invoked_skills', skills: [
      { name: 'cut-skill', path: 'bundled:cut-skill', content: 'x'.repeat(20_000) },
      { name: 'small', path: 'bundled:small', content: 'x'.repeat(19_999) },
      { name: 'ravenseat:board', path: 'plugin:ravenseat:board', content: 'x'.repeat(20_000) },
    ] } });
    const text = [skillRow('claude-api', 'bundled:claude-api', 137_430), skillRow('edge', 'bundled:edge', 20_000), skillRow('ravenseat:queue', 'plugin:ravenseat:queue', 50_000), attachment, '{"invokedSkill": half'].join('\n');
    expect(KV.largeForeignSkills(text)).toEqual([{ name: 'claude-api', chars: 137_430 }, { name: 'cut-skill', chars: 20_000 }]);
  });

  it('a transcript that cannot be read gives no notice and no error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skill-notice-'));
    try {
      for (const transcript of [join(dir, 'missing.jsonl'), join(dir, 'no-folder', 'x.jsonl'), null]) {
        const n = KV.foreignSkillNotice({ transcript, sessionId: 's1', folder: dir });
        expect(n.text).toBe('');
        expect(() => n.save()).not.toThrow();
      }
      expect(existsSync(join(dir, KV.SKILL_NOTICE_FILE))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the skill notice is per session, reads on from where it stopped, and keeps the 20 newest sessions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skill-notice-'));
    try {
      // The name is listed in lib/store/families.js, so a rename here must be made there too.
      expect(KV.SKILL_NOTICE_FILE).toBe('skill-notice.json');
      const file = join(dir, 't.jsonl');
      writeFileSync(file, `${skillRow('claude-api', 'bundled:claude-api', 30_000)}\n`);
      const notice = (sessionId: string) => {
        const n = KV.foreignSkillNotice({ transcript: file, sessionId, folder: dir });
        n.save();
        return n.text;
      };
      const record = () => JSON.parse(readFileSync(join(dir, KV.SKILL_NOTICE_FILE), 'utf8')) as Record<string, { pos: number; said: string[] }>;
      expect(notice('s1')).toContain('claude-api');
      expect(notice('s1')).toBe('');
      // Another session has not been told, and telling it does not make the first one new again.
      expect(notice('s2')).toContain('claude-api');
      expect(notice('s1')).toBe('');
      expect(record().s1).toEqual({ pos: readFileSync(file).length, said: ['claude-api'] });
      // Only the part after pos is read: a large skill before it is not found.
      writeFileSync(join(dir, KV.SKILL_NOTICE_FILE), JSON.stringify({ s3: { pos: readFileSync(file).length, said: [] } }));
      expect(notice('s3')).toBe('');
      for (let i = 0; i < 20; i++) notice(`n${i}`);
      expect(Object.keys(record())).toEqual(Array.from({ length: 20 }, (_, i) => `n${i}`));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('orchestratorBinding: who is the orchestrator', () => {
  it('no cursor, expired cursor or no session_id: not the orchestrator', () => {
    expect(
      KV.orchestratorBinding({ cursor: null, sessionId: 's1', lastCall: NOW, now: NOW })
        .orchestrator,
    ).toBe(false);
    const expired = cursor({ updated: iso(NOW - 3 * 60 * MIN) });
    expect(
      KV.orchestratorBinding({ cursor: expired, sessionId: 's1', lastCall: NOW, now: NOW })
        .orchestrator,
    ).toBe(false);
    expect(
      KV.orchestratorBinding({ cursor: cursor(), sessionId: null, lastCall: NOW, now: NOW })
        .orchestrator,
    ).toBe(false);
  });

  it('a session without orchestrator calls does not become the orchestrator', () => {
    const r = KV.orchestratorBinding({
      cursor: cursor(),
      sessionId: 's1',
      lastCall: null,
      now: NOW,
    });
    expect(r).toMatchObject({ orchestrator: false, changed: false });
  });

  it('the first session with a fresh call binds the cursor', () => {
    const r = KV.orchestratorBinding({
      cursor: cursor(),
      sessionId: 's1',
      lastCall: NOW - MIN,
      now: NOW,
    });
    expect(r).toMatchObject({ orchestrator: true, changed: true });
    expect(r.cursor).toMatchObject({ session_id: 's1', session_id_time: NOW - MIN });
  });

  it('the bound session stays orchestrator; an older session with an older call does not take it', () => {
    const m = cursor({ session_id: 's2', session_id_time: NOW - 2 * MIN });
    expect(
      KV.orchestratorBinding({ cursor: m, sessionId: 's2', lastCall: null, now: NOW }).orchestrator,
    ).toBe(true);
    expect(
      KV.orchestratorBinding({ cursor: m, sessionId: 's1', lastCall: NOW - 30 * MIN, now: NOW })
        .orchestrator,
    ).toBe(false);
  });

  it('a new session with a newer call takes over and resets the previous session\'s wind-down', () => {
    const m = KV.withWindDown(cursor({ session_id: 's1', session_id_time: NOW - 30 * MIN }), {
      sessionId: 's1',
      n: 360_000,
      now: NOW - 20 * MIN,
    });
    expect(L.windDownGuard(m, NOW).stop).toBe(true);
    const r = KV.orchestratorBinding({ cursor: m, sessionId: 's2', lastCall: NOW - MIN, now: NOW });
    expect(r).toMatchObject({ orchestrator: true, changed: true });
    expect(r.cursor?.session_id).toBe('s2');
    expect(r.cursor?.windDown).toBeUndefined();
    expect(L.windDownGuard(r.cursor, NOW).stop).toBe(false);
    expect(KV.inWindDown(m, 's1')).toBe(true);
    expect(KV.inWindDown(m, 's2')).toBe(false);
  });

  it('lastOrchestratorCall: finds the last pulse/start/fill in the transcript, not set or cloud start', () => {
    const line = (ts: string, cmd: string) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] },
      });
    const t = [
      'cut {"type":"assist',
      line('2026-10-07T10:00:00Z', 'node scripts/orchestrator/queue.mjs orchestrator pulse --session "x"'),
      line('2026-10-07T10:05:00Z', 'node scripts/orchestrator/queue.mjs fill --scratchpad s'),
      line('2026-10-07T10:10:00Z', 'node scripts/orchestrator/queue.mjs set A done'),
      line('2026-10-07T10:11:00Z', 'node scripts/orchestrator/queue.mjs cloud start B'),
    ].join('\n');
    expect(KV.lastOrchestratorCall(t)).toBe(Date.parse('2026-10-07T10:05:00Z'));
    expect(KV.lastOrchestratorCall(line('2026-10-07T10:00:00Z', 'queue.mjs show'))).toBeNull();
  });

  it('recognises the ravenseat forms too (plugin `ravenseat fill`, `ravenseat queue fill`, vendored `node .../ravenseat.mjs fill`)', () => {
    const at = '2026-10-07T10:05:00Z';
    const line = (ts: string, cmd: string) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] },
      });
    for (const cmd of [
      'ravenseat fill --scratchpad s',
      'cd x && ravenseat queue orchestrator pulse',
      'node scripts/orchestrator/ravenseat.mjs start A',
    ])
      expect(KV.lastOrchestratorCall(line(at, cmd)), cmd).toBe(Date.parse(at));
    // UPGRADE-FIX-1: fill --only-rounds and pulse-check --stale never pulse the marker, so they are no takeover.
    for (const cmd of ['ravenseat show', 'ravenseat cloud start B', 'echo acq fill', 'ravenseat fill --scratchpad s --only-rounds', 'ravenseat pulse-check --stale'])
      expect(KV.lastOrchestratorCall(line(at, cmd)), cmd).toBeNull();
    expect(KV.lastOrchestratorCall(line(at, 'ravenseat fill --only-rounds; ravenseat fill --scratchpad s'))).toBe(Date.parse(at));
  });

  // HANDOVER-PRUNE-1 (verify-A item 1): these four pulse the cursor, so they bind the session too.
  it('pulse-check, receive, resume and triage count as orchestrator calls and bind the session', () => {
    const at = '2026-10-07T10:05:00Z';
    const line = (cmd: string) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: at,
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] },
      });
    for (const cmd of [
      'ravenseat pulse-check',
      'ravenseat receive T-1',
      'node scripts/orchestrator/queue.mjs resume T-2',
      'ravenseat triage T-3 --verdict ready',
      'ravenseat triage T-3 --plan ok',
      'ravenseat triage --auto --execute',
    ]) {
      const call = KV.lastOrchestratorCall(line(cmd));
      expect(call, cmd).toBe(Date.parse(at));
      const r = KV.orchestratorBinding({ cursor: cursor({ updated: at }), sessionId: 's9', lastCall: call, now: Date.parse(at) + MIN });
      expect(r, cmd).toMatchObject({ orchestrator: true, changed: true });
      expect(r.cursor?.session_id, cmd).toBe('s9');
    }
    // The triage forms that never pulse the marker are no takeover.
    const readOnly = ['ravenseat triage', 'ravenseat triage --auto', 'ravenseat triage T-3 --prompt --scratchpad s', 'ravenseat triage T-3 --compare'];
    for (const cmd of ['ravenseat receives', 'ravenseat show triage', ...readOnly]) expect(KV.lastOrchestratorCall(line(cmd)), cmd).toBeNull();
  });

  it('a cursor with no bound session binds on any fresh call, even one older than session_id_time', () => {
    const reset = cursor({ session_id_time: NOW });
    const r = KV.orchestratorBinding({ cursor: reset, sessionId: 's3', lastCall: NOW - 2 * MIN, now: NOW });
    expect(r).toMatchObject({ orchestrator: true, changed: true });
    expect(r.cursor).toMatchObject({ session_id: 's3', session_id_time: NOW - 2 * MIN });
    // A stale call (over the expiry) still does not bind.
    expect(KV.orchestratorBinding({ cursor: reset, sessionId: 's3', lastCall: NOW - 3 * 60 * MIN, now: NOW }).orchestrator).toBe(false);
  });
});

describe('queueLogic: wind-down guard and cursor', () => {
  const queue = {
    tasks: [
      { id: 'A', title: 'A', domain: 'client', class: 'K', status: 'waiting', mission: 'x' },
    ],
  };
  const inWindDown = KV.withWindDown(cursor({ session_id: 's1' }), { sessionId: 's1', n: 360_000, now: NOW });

  // PHONE-PATH-WINDDOWN-1: the wind-down is a note on start/next/fill, never exit 6; the other stops still refuse.
  it('wind-down: startGuard gives no stop (no code 6), windDownGuard gives the note text; an expired cursor does not count', () => {
    expect(L.startGuard(queue, 0, { now: NOW, cursor: inWindDown })).toBeNull();
    expect(L.startGuard(queue, 0, { now: NOW, cursor: inWindDown, force: true })).toBeNull();
    expect(L.startGuard(queue, 0, { now: NOW + 3 * 60 * MIN, cursor: inWindDown })).toBeNull();
    expect(L.startGuard(queue, 0, { now: NOW, cursor: cursor() })).toBeNull();
    const note = L.windDownGuard(inWindDown, NOW) as { stop: boolean; message?: string };
    expect(note.stop).toBe(true);
    expect(note.message).toMatch(/WIND_DOWN/);
    expect(note.message).toMatch(/still go on \(a note, not a stop\)/);
    expect(L.windDownGuard(inWindDown, NOW + 3 * 60 * MIN).stop).toBe(false);
    const t = L.state(queue, 0, { now: NOW, cursor: inWindDown });
    expect(t).toMatchObject({ canStart: 1 });
    expect(t).not.toHaveProperty('stop', 'windDown');
    // A real stop next to the wind-down still refuses: the day budget (exit 4) comes through unchanged.
    const spent = { ...queue, limits: { dailyBudget: 1 } };
    expect(L.startGuard(spent, 5, { now: NOW, cursor: inWindDown })).toMatchObject({ code: 4, stop: 'dailyBudget' });
  });

  it('newCursor: the same session keeps binding and wind-down; a new name (new session) resets', () => {
    const now = iso(NOW + MIN);
    const same = L.newCursor(inWindDown, { event: 'set A done', now });
    expect(same.windDown).toEqual(inWindDown.windDown);
    expect(same.session_id).toBe('s1');
    const fresh = L.newCursor(inWindDown, { session: 'queue B', event: 'pulse', now });
    expect(fresh.windDown).toBeUndefined();
    expect(fresh.session_id).toBeUndefined();
    expect(fresh.session_id_time).toBe(NOW + MIN);
    // HANDOVER-PRUNE-1 (verify-A 1b): the reset cursor has no session, so a fresh call binds it even when it is older
    // than the reset; a session with a newer call then takes it over. Not the replaced s1 (UPGRADE-FIX-1).
    expect(KV.orchestratorBinding({ cursor: fresh, sessionId: 's1', lastCall: NOW - MIN, now: NOW + 2 * MIN }).orchestrator).toBe(false);
    const bound = KV.orchestratorBinding({ cursor: fresh, sessionId: 's3', lastCall: NOW - MIN, now: NOW + 2 * MIN });
    expect(bound).toMatchObject({ orchestrator: true, changed: true });
    expect(
      KV.orchestratorBinding({ cursor: bound.cursor, sessionId: 's2', lastCall: NOW + MIN, now: NOW + 2 * MIN }).cursor?.session_id,
    ).toBe('s2');
  });

  it('newCursor: the first fill of a loop is recorded and kept; a new session starts without it (finding #34)', () => {
    const now = iso(NOW + MIN);
    const start = L.newCursor(null, { session: 'queue A', event: 'pulse', now });
    expect(start.filled).toBeUndefined();
    const filled = L.newCursor(start, { event: 'fill A-1 A-2', now });
    expect(filled.filled).toBe(now);
    const later = L.newCursor(filled, { event: 'pulse', now: iso(NOW + 2 * MIN) });
    expect(later.filled).toBe(now);
    const fresh = L.newCursor(later, { session: 'queue B', event: 'pulse', now: iso(NOW + 3 * MIN) });
    expect(fresh.filled).toBeUndefined();
  });
});

// ---- Processes: the hook and queue.mjs against a temporary queue (never the real one) ----
describe('hook-context.mjs and queue.mjs: the wind-down step end to end', () => {
  const ORCHESTRATOR = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  let folder: string;

  let extraEnv: Record<string, string> = {};
  const env = () => ({
    ...process.env,
    CONTEXT_BLOCK_OTHERS: '',
    // The instruction notice measures only the temporary folder, never the user's own ~/.claude or the folders above.
    RAVENSEAT_CLAUDE_DIR: join(folder, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: folder,
    // TOKEN-2: the receipt reminder follows the test's config, never the caller's environment.
    RAVENSEAT_OWNER_ACK: '',
    RAVENSEAT_OWNER_FIRST: '',
    ...extraEnv,
    QUEUE_FOLDER: folder,
    QUEUE_GIT: folder,
    QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
    CONTEXT_WARNING: '',
    CONTEXT_STOP: '',
    CONTEXT_WIND_DOWN: '',
    CONTEXT_STOP_ORCHESTRATOR: '',
    CONTEXT_COMPACT: '',
    COST_GUARD_BY: '1',
  });
  function run(file: string, args: string[], input?: string) {
    try {
      const out = execFileSync(process.execPath, [join(ORCHESTRATOR, file), ...args], {
        env: env(),
        encoding: 'utf8',
        input,
        stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  /** Transcript: an orchestrator call now and a usage count of `n` tokens. */
  function transcript(n: number, withCall = true, compactions = 0) {
    const now = new Date().toISOString();
    const lines = [
      ...Array.from({ length: compactions }, () =>
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: now }),
      ),
      withCall
        ? JSON.stringify({
            type: 'assistant',
            timestamp: now,
            message: {
              content: [
                {
                  type: 'tool_use',
                  name: 'Bash',
                  input: { command: 'node scripts/orchestrator/queue.mjs orchestrator pulse' },
                },
              ],
            },
          })
        : '{}',
      JSON.stringify({
        type: 'assistant',
        timestamp: now,
        message: {
          content: [{ type: 'text', text: 'ok' }],
          usage: { input_tokens: 1, cache_read_input_tokens: n - 1 },
        },
      }),
    ];
    const filePath = join(folder, `t-${n}-${withCall}-${compactions}.jsonl`);
    writeFileSync(filePath, lines.join('\n') + '\n');
    return filePath;
  }
  const hook = (
    sessionId: string,
    n: number,
    prompt: string,
    withCall = true,
    compactions = 0,
  ) => {
    const r = run(
      'hook-context.mjs',
      [],
      JSON.stringify({
        session_id: sessionId,
        transcript_path: transcript(n, withCall, compactions),
        prompt,
        cwd: folder, // else the hook takes the test's own folder, and a linked worktree reads as a track
      }),
    );
    return r.out ? JSON.parse(r.out) : null;
  };
  const readCursor = (): Cursor => JSON.parse(readFileSync(join(folder, 'orchestrator.json'), 'utf8'));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-wind-down-'));
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { id: 'A', title: 'A', domain: 'client', class: 'K', status: 'waiting', mission: 'x' },
        ],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
  });
  afterEach(() => {
    extraEnv = {};
    rmSync(folder, { recursive: true, force: true });
  });

  it('not orchestrator: only a notice at 400k by default', () => {
    const out = hook('s9', 410_000, 'hello', false);
    expect(out).not.toHaveProperty('decision');
    expect(out.systemMessage).toBeUndefined();
    expect(out.hookSpecificOutput.additionalContext).toMatch(/Keep answers short/);
  });

  it('not orchestrator is stopped at 400k with the opt-in; task-notification gets through', () => {
    extraEnv = { CONTEXT_BLOCK_OTHERS: '1' };
    expect(hook('s9', 410_000, 'hello', false)).toMatchObject({ decision: 'block' });
    expect(
      hook('s9', 410_000, '<task-notification><task-id>x</task-id>', false),
    ).not.toHaveProperty('decision');
    expect(existsSync(join(folder, 'orchestrator.json'))).toBe(false);
  });

  // PHONE-PATH-WINDDOWN-1 (review M1): start in the wind-down gives the NOTE and starts; start --force prints no note.
  it('start in the wind-down: NOTE line and exit 0; start --force: no NOTE', () => {
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { id: 'A', title: 'A', domain: 'client', class: 'K', status: 'waiting', mission: 'x' },
          { id: 'B', title: 'B', domain: 'client', class: 'K', status: 'waiting', mission: 'y' },
        ],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 360_000, 'hello');
    expect(readCursor().windDown).toBeDefined();
    const start = run('queue.mjs', ['start', 'A']);
    expect(start.code, start.out + start.error).toBe(0);
    expect(start.out).toMatch(/NOTE: WIND_DOWN/);
    const forced = run('queue.mjs', ['start', 'B', '--force']);
    expect(forced.code, forced.out + forced.error).toBe(0);
    expect(forced.out).not.toMatch(/NOTE: WIND_DOWN/);
  });

  it('orchestrator: 360k sets wind-down, next/fill give a NOTE (not exit 6), 560k is the hard stop, a new session resets', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    // Below the limit: no output, but the cursor is bound to the session.
    expect(hook('s1', 100_000, 'hello')).toEqual(ONLY_NO_BANG);
    expect(readCursor().session_id).toBe('s1');
    const out = hook('s1', 360_000, 'hello');
    expect(out).not.toHaveProperty('decision');
    expect(out.hookSpecificOutput.additionalContext).toMatch(/WIND_DOWN/);
    expect(readCursor().windDown).toMatchObject({ session_id: 's1', context: 360_000 });
    // 450k: the orchestrator is not stopped before 550k (U3: and the wind-down message is not repeated).
    expect(hook('s1', 450_000, 'hello')).toEqual(ONLY_NO_BANG);
    expect(hook('s1', 560_000, 'hello')).toMatchObject({ decision: 'block' });

    // PHONE-PATH-WINDDOWN-1: next and fill go on with a NOTE line; the hard stop above (560k, block) still refuses.
    const next = run('queue.mjs', ['next']);
    expect(next.code).not.toBe(6);
    expect(next.out).toMatch(/NOTE: WIND_DOWN/);
    const fill = run('queue.mjs', ['fill', '--scratchpad', join(folder, 's')]);
    expect(fill.code).not.toBe(6);
    expect(fill.out).toMatch(/NOTE: WIND_DOWN/);
    // set is not affected, and the same session keeps the wind-down (pulse without a new name).
    expect(run('queue.mjs', ['orchestrator', 'pulse']).code).toBe(0);
    expect(readCursor().windDown).toBeDefined();

    // A new session takes the cursor with a new name: the wind-down is gone, and start works.
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue B']).code).toBe(0);
    expect(readCursor().windDown).toBeUndefined();
    expect(run('queue.mjs', ['next']).code).toBe(0);
  });

  // contextGuard.windDownK 0 (off switch, owner request 02.12): no wind-down at 360k, and a wind-down set before the
  // switch was turned off no longer gives the NOTE line on next (PHONE-PATH-WINDDOWN-1: a note, never exit 6).
  it('contextGuard.windDownK 0: no wind-down, and an old one no longer gives the note', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 360_000, 'hello');
    expect(readCursor().windDown).toBeDefined();
    expect(run('queue.mjs', ['next']).out).toMatch(/NOTE: WIND_DOWN/);
    const configFile = join(folder, 'queue.config.json');
    writeFileSync(configFile, JSON.stringify({ contextGuard: { windDownK: 0 } }));
    extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
    const off = run('queue.mjs', ['next']);
    expect(off.code).toBe(0);
    expect(off.out).not.toMatch(/NOTE: WIND_DOWN/);
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue B']).code).toBe(0);
    expect(run('queue.mjs', ['next']).out).not.toMatch(/NOTE: WIND_DOWN/);
    const out = hook('s2', 400_000, 'hello');
    expect(JSON.stringify(out ?? {})).not.toMatch(/WIND_DOWN/);
    expect(readCursor().windDown).toBeUndefined();
  });

  it('COMPACT: 300k gives a /compact suggestion without wind-down, also after many compactions', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    const out = hook('s1', 300_000, 'hello');
    expect(out).not.toHaveProperty('decision');
    expect(out.systemMessage).toMatch(/paste:\n\/compact$/);
    expect(readCursor().windDown).toBeUndefined();
    expect(run('queue.mjs', ['next']).code).toBe(0);
    // Not orchestrator at 300k: only a notice, never a compact suggestion.
    expect(hook('s9', 300_000, 'hello', false).systemMessage).toBeUndefined();
    // The same session after three compactions: still only a compact suggestion, no wind-down.
    const left = hook('s1', 300_000, 'hello', true, 3);
    expect(left.systemMessage).toMatch(/paste:\n\/compact$/);
    expect(left.hookSpecificOutput.additionalContext).not.toMatch(/WIND_DOWN/);
    expect(readCursor().windDown).toBeUndefined();
    expect(run('queue.mjs', ['next']).code).toBe(0);
  });

  it('queue.mjs compact auto|manual: the mode is saved in the queue file and shown in the hook message', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    const show = run('queue.mjs', ['compact']);
    expect(show.code).toBe(0);
    expect(show.out).toMatch(/auto/);
    const auto = run('queue.mjs', ['compact', 'auto']);
    expect(auto.code).toBe(0);
    expect(auto.out).toContain('autoCompactEnabled=true');
    const readQueue = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    expect(readQueue().limits.autocompact).toBe(true);
    expect(hook('s1', 300_000, 'hello').systemMessage).toMatch(/automatic/i);
    expect(run('queue.mjs', ['compact', 'manual']).code).toBe(0);
    expect(readQueue().limits.autocompact).toBe(false);
    expect(hook('s1', 300_000, 'hello').systemMessage).toMatch(/manual/);
    expect(run('queue.mjs', ['compact', 'maybe']).code).toBe(1);
  });

  it('hook-after-compact: queue state only for the bound session, lifts the wind-down', () => {
    const after = (sessionId: string, source = 'compact', compactions = 1, extra: Record<string, unknown> = {}) => {
      const r = run(
        'hook-after-compact.mjs',
        [],
        JSON.stringify({
          session_id: sessionId,
          source,
          // BIND-KEEP-1: a session whose own transcript has the newest pulse takes the role, so only s1 has run one.
          transcript_path: transcript(120_000, sessionId === 's1', compactions),
          cwd: folder, // as in hook() above: else a linked worktree reads as a track and is never bound
          ...extra,
        }),
      );
      expect(r.code).toBe(0);
      return r.out ? JSON.parse(r.out) : null;
    };
    expect(after('s1')).toBeNull(); // no cursor
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 360_000, 'hello');
    expect(readCursor().windDown).toBeDefined();
    expect(after('s2')).toBeNull(); // another session
    expect(after('s1', 'startup')).toBeNull(); // not a compaction
    // HANDOVER-LOG-RETIRE-1: an old handover-ongoing.md on disk is never read, also without handover.json.
    writeFileSync(join(folder, 'handover-ongoing.md'), '# Note\n\n## Now\n- OLD-NOTE-NO-JSON\n');
    const out = after('s1');
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    const ctx = out.hookSpecificOutput.additionalContext as string;
    expect(ctx).toMatch(/^\[hook-after-compact\]/);
    expect(ctx).toContain('ACTIVE');
    // HANDOVER-PRUNE-1: the unpushed count is in the handover block's last round now.
    expect(ctx).toMatch(/Last round \(from queue\.json\):[\s\S]*Unpushed: unknown/);
    expect(ctx).toMatch(/RESUME/);
    expect(ctx.length).toBeLessThanOrEqual(12_000);
    expect(ctx).not.toContain('OLD-NOTE-NO-JSON');
    expect(ctx).not.toContain('handover-ongoing');
    expect(readFileSync(join(folder, 'handover-ongoing.md'), 'utf8')).toContain('OLD-NOTE-NO-JSON');
    expect(readCursor().windDown).toBeUndefined();
    expect(run('queue.mjs', ['next']).code).toBe(0);

    // HANDOVER-PRUNE-1: with handover.json the block shows for the bound session and the old note's "Now" is not read;
    // an unbound main session gets the rules and notes; a subagent (agent_id) gets nothing.
    writeFileSync(join(folder, 'handover-ongoing.md'), '# Note\n\n## Now\n- OLD-NOW-TEXT\n');
    writeFileSync(
      join(folder, 'handover.json'),
      JSON.stringify({ version: 1, rules: [{ date: '2026-12-17', text: 'push only on «push»' }], notes: [{ date: '2026-12-17', text: 'scratchpad C:/s' }] }),
    );
    const bound = after('s1').hookSpecificOutput.additionalContext as string;
    expect(bound).toMatch(/Handover \(handover\.json, updated /);
    expect(bound).toContain('1. [rule 2026-12-17] push only on «push»');
    expect(bound).toContain('Last round (from queue.json):');
    expect(bound).not.toContain('OLD-NOW-TEXT');
    const unbound = after('s2').hookSpecificOutput.additionalContext as string;
    expect(unbound).toMatch(/^\[hook-after-compact\] Not the bound orchestrator/);
    expect(unbound).toContain('push only on «push»');
    expect(unbound).toContain('scratchpad C:/s');
    expect(unbound).not.toContain('Last round');
    expect(after('s2', 'compact', 1, { agent_id: 'agent-1', agent_type: 'general-purpose' })).toBeNull();
  });

  // OUTPUT-REPEAT-1 (acceptance 4).
  it('a foreign skill over 20,000 characters is named once after a compaction, a Ravenseat skill never', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 100_000, 'hello');
    const file = join(folder, 'skills.jsonl');
    const rows = [skillRow('claude-api', 'bundled:claude-api', 137_430), skillRow('ravenseat:queue', 'plugin:ravenseat:queue', 60_000)];
    const after = () => {
      writeFileSync(file, `${rows.join('\n')}\n`);
      const r = run('hook-after-compact.mjs', [], JSON.stringify({ session_id: 's1', source: 'compact', transcript_path: file }));
      expect(r.code).toBe(0);
      return JSON.parse(r.out).hookSpecificOutput.additionalContext as string;
    };
    const first = after();
    expect(first).toContain('Large skill in the context, not from Ravenseat: claude-api (about 137,000 characters).');
    expect(first).toContain('helper agent');
    expect(first).not.toContain('ravenseat:queue (');
    expect(after()).not.toContain('Large skill');
    // Loaded again: still once per session. Another large one is new.
    rows.push(skillRow('claude-api', 'bundled:claude-api', 137_430), skillRow('other', 'user:other', 30_000));
    const third = after();
    expect(third).toContain('Ravenseat: other (about 30,000 characters).');
    expect(third).not.toContain('claude-api');
  });

  it('no skill notice after /clear, and nothing is recorded for the fresh session', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 100_000, 'hello');
    const file = join(folder, 'skills.jsonl');
    writeFileSync(file, `${skillRow('claude-api', 'bundled:claude-api', 137_430)}\n`);
    const start = (payload: object) => {
      const r = run('hook-after-compact.mjs', [], JSON.stringify({ cwd: folder, transcript_path: file, ...payload }));
      expect(r.code).toBe(0);
      return r.out;
    };
    // The orchestrator's own /clear on an idle queue: the fresh session gets the queue text.
    start({ hook_event_name: 'SessionEnd', session_id: 's1', reason: 'clear' });
    const out = start({ hook_event_name: 'SessionStart', session_id: 's2', source: 'clear' });
    const text = JSON.parse(out).hookSpecificOutput.additionalContext as string;
    expect(text).toContain('ACTIVE');
    expect(text).not.toContain('Large skill');
    expect(existsSync(join(folder, KV.SKILL_NOTICE_FILE))).toBe(false);
  });

  it('hook-after-compact as PreCompact: the focus for every session, nothing after a typed focus, retired switch ignored', () => {
    const forCompact = (extra: Record<string, unknown> = {}) => {
      const r = run(
        'hook-after-compact.mjs',
        [],
        JSON.stringify({ session_id: 's7', hook_event_name: 'PreCompact', trigger: 'auto', ...extra }),
      );
      expect(r.code).toBe(0);
      return r.out;
    };
    // No cursor at all: an unbound session still gets the focus.
    expect(forCompact()).toBe(KV.COMPACT_FOCUS);
    expect(forCompact({ trigger: 'manual', custom_instructions: '' })).toBe(KV.COMPACT_FOCUS);
    // The user's own /compact <focus> wins: nothing is added.
    expect(forCompact({ trigger: 'manual', custom_instructions: 'keep X' })).toBe('');
    // compact.focus is retired (SETTINGS-CUT-A2): a config that still sets it false is ignored, the focus stays.
    const configFile = join(folder, 'queue.config.json');
    writeFileSync(configFile, JSON.stringify({ compact: { focus: false } }));
    extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
    expect(forCompact()).toBe(KV.COMPACT_FOCUS);
  });

  it('orchestrator stop removes the cursor and with it the wind-down', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    hook('s1', 360_000, 'hello');
    // PHONE-PATH-WINDDOWN-1: the wind-down is a NOTE line, so the check is the note, not exit 6.
    expect(run('queue.mjs', ['next']).out).toMatch(/NOTE: WIND_DOWN/);
    expect(run('queue.mjs', ['orchestrator', 'stop']).code).toBe(0);
    const after = run('queue.mjs', ['next']);
    expect(after.out).not.toMatch(/NOTE: WIND_DOWN/);
    expect(run('queue.mjs', ['start', 'A']).code).toBe(0);
  });

  it('pause advice: for the orchestrator over 150k, never block, not for "pauseButton"', () => {
    expect(run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']).code).toBe(0);
    // The compact mode is auto by default: never a word to the owner about context size or compaction (FL-7), so no
    // tip, and the notice above its limit shows the owner nothing either; the model's part of it is there.
    expect(hook('s1', 200_000, 'I have to go, back later')).toEqual(ONLY_NO_BANG);
    const v = hook('s1', 260_000, 'taking a break');
    expect(v.systemMessage ?? '').not.toMatch(/Context about/);
    expect(v.systemMessage ?? '').not.toContain('/compact before the break');
    expect(v.hookSpecificOutput.additionalContext).toMatch(/about 260k tokens/);
    // Manual mode keeps the tip.
    expect(run('queue.mjs', ['limit', 'autocompact', 'manual']).code).toBe(0);
    const out = hook('s1', 200_000, 'I have to go, back later');
    expect(out).not.toHaveProperty('decision');
    expect(out.systemMessage).toContain('/compact before the break');
    expect(hook('s1', 200_000, 'Add a pauseButton to the board')).toEqual(ONLY_NO_BANG);
    expect(hook('s1', 120_000, 'pause now')).toEqual(ONLY_NO_BANG); // below 150k
    // Not the orchestrator: no advice.
    expect(hook('s9', 200_000, 'pause', false)).toEqual(ONLY_NO_BANG);
  });

  // The instruction notice (lib/instructionNotice.js): once over instructionSize.maxChars, for the owner only.
  it('instruction notice: shown the first time over the limit, as systemMessage only', () => {
    // The project is the temporary folder (QUEUE_ROOT), so its CLAUDE.md is the one measured.
    extraEnv = { QUEUE_ROOT: folder };
    writeFileSync(join(folder, 'CLAUDE.md'), 'x'.repeat(40_001));
    const out = hook('s9', 1_000, 'hello', false);
    expect(out.systemMessage).toContain("Claude's instructions in this project are about 10,000 tokens");
    expect(out.hookSpecificOutput?.additionalContext ?? '').not.toContain('instructions');
    expect(out).not.toHaveProperty('decision');
  });

  it('instruction notice: not shown again under 10 % growth, and it never goes into additionalContext', () => {
    // The project is the temporary folder (QUEUE_ROOT), so its CLAUDE.md is the one measured.
    extraEnv = { QUEUE_ROOT: folder };
    writeFileSync(join(folder, 'CLAUDE.md'), 'x'.repeat(40_001));
    expect(hook('s9', 1_000, 'hello', false).systemMessage).toContain("Claude's instructions");
    expect(hook('s9', 1_000, 'hello', false)).toEqual(ONLY_NO_BANG);
    // Above the notice limit of the context guard the two are merged; the instruction text stays out of the context.
    writeFileSync(join(folder, 'CLAUDE.md'), 'x'.repeat(50_000));
    const v = hook('s9', 410_000, 'hello', false);
    // FR-14: the context notice adds no owner text, so the owner sees only the instruction notice.
    expect(v.systemMessage).not.toMatch(/Context about/);
    expect(v.systemMessage).toContain('about 12,500 tokens');
    expect(v.hookSpecificOutput.additionalContext).toMatch(/Keep answers short/);
    expect(v.hookSpecificOutput.additionalContext).not.toContain("Claude's instructions");
  });

  it('instruction notice: not shown in quiet, nor with instructionSize.mode off', () => {
    // The project is the temporary folder (QUEUE_ROOT), so its CLAUDE.md is the one measured.
    extraEnv = { QUEUE_ROOT: folder };
    writeFileSync(join(folder, 'CLAUDE.md'), 'x'.repeat(40_001));
    const configFile = join(folder, 'queue.config.json');
    writeFileSync(configFile, JSON.stringify({ instructionSize: { mode: 'off' } }));
    extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
    expect(hook('s9', 1_000, 'hello', false)).toEqual(ONLY_NO_BANG);
    // Off reads nothing: not even the cache is written.
    expect(existsSync(join(folder, 'instruction-size.json'))).toBe(false);
    extraEnv = { QUEUE_ROOT: folder };
    const q = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    writeFileSync(join(folder, 'queue.json'), JSON.stringify({ ...q, guidance: 'quiet' }));
    expect(hook('s9', 1_000, 'hello', false)).toEqual(ONLY_NO_BANG);
  });

  // REMIND-HOOK (plans/reports/owner-flow-vs-hms-2026-12-09.md 5.4): the "N waiting on you" line comes from the queue
  // itself in every main-session turn, so filtered pulse output or a skipped pulse cannot hide it.
  describe('owner reminder: "N waiting on you" from the queue in every main-session turn', () => {
    /** Adds open owner questions (with a waiting task each) to the test queue. */
    function withQuestions(n: number, recommendation: string | null = 'Option A, because it is simpler') {
      const q = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
      const question: Record<string, unknown> = {};
      for (let i = 1; i <= n; i++) {
        question[`Q-${i}`] = {
          text: `Pick ${i}?`,
          ...(recommendation ? { recommendation } : {}),
          added_at: iso(NOW + i * MIN),
        };
        q.tasks.push({ id: `T${i}`, title: `T${i}`, domain: 'client', class: 'K', status: 'waiting', mission: 'x', waiting_on: [`Q-${i}`] });
      }
      writeFileSync(join(folder, 'queue.json'), JSON.stringify({ ...q, question }));
    }
    /** A hook run with the input's own cwd and agent fields (the track checks read them). */
    const hookWith = (extra: Record<string, unknown>, prompt = 'hello', n = 1_000) => {
      const r = run(
        'hook-context.mjs',
        [],
        JSON.stringify({ session_id: 's9', transcript_path: transcript(n, false), prompt, cwd: folder, ...extra }),
      );
      const out = r.out ? JSON.parse(r.out) : null;
      // OWNER-YES-RUN-1: every owner message carries the no-"!" rule line. It must be there, and it is taken off here so
      // the tests below see the other lines alone. A track, a given cwd and a system message are returned as they are.
      if (extra.agent_id || extra.cwd || prompt.startsWith('<')) return out;
      const lines: string[] = (out?.hookSpecificOutput?.additionalContext ?? '').split('\n');
      expect(lines).toContain(NO_BANG_LINE);
      const rest = lines.filter((l) => l !== NO_BANG_LINE).join('\n');
      if (!rest && !out.systemMessage && !out.decision) return null;
      return { ...out, hookSpecificOutput: { ...out.hookSpecificOutput, additionalContext: rest } };
    };
    const context = (out: { hookSpecificOutput?: { additionalContext?: string } } | null) =>
      out?.hookSpecificOutput?.additionalContext ?? '';

    it('an open owner question gives the line with the id and the recommendation', () => {
      withQuestions(1);
      const out = hookWith({});
      expect(context(out)).toBe('1 waiting on you: Q-1, I recommend "as recommended", or answer by id\n  - Q-1: Recommend: Option A, because it is simpler');
      // Only the model gets it (it repeats it in the chat); no owner dialog text.
      expect(out.systemMessage).toBeFalsy();
    });

    it('also on a background notification, and next to the context notice above the notice limit', () => {
      withQuestions(1);
      expect(context(hookWith({ session_id: 's-bg' }, '<task-notification><task-id>x</task-id>'))).toMatch(/^1 waiting on you: Q-1/);
      const big = hookWith({ session_id: 's-big' }, 'hello', 410_000);
      expect(big.hookSpecificOutput.additionalContext).toMatch(/Keep answers short/);
      expect(big.hookSpecificOutput.additionalContext).toMatch(/1 waiting on you: Q-1/);
    });

    // U3 (audit 12.12 section 4.1): OQ-QUIET, the line only when the set of waiting ids changes in the session, and the
    // context notice once per threshold.
    it('U3: the same set and the same threshold are not repeated on the next turn; a changed set comes again', () => {
      withQuestions(1);
      expect(context(hookWith({}, 'hello', 410_000))).toMatch(/Keep answers short[\s\S]*1 waiting on you: Q-1/);
      expect(hookWith({}, 'hello', 410_000)).toBeNull();
      withQuestions(2);
      expect(context(hookWith({}, 'hello', 410_000))).toMatch(/^\d waiting on you: /);
      // ownerQuestions.reminder full: every turn.
      const configFile = join(folder, 'queue.config.json');
      writeFileSync(configFile, JSON.stringify({ ownerQuestions: { reminder: 'full' } }));
      extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
      expect(context(hookWith({}))).toMatch(/waiting on you/);
      expect(context(hookWith({}))).toMatch(/waiting on you/);
    });

    it('nothing waits: no line (the hook stays silent)', () => {
      expect(hookWith({})).toBeNull();
    });

    it('never in a track: a subagent, or a session in a linked git worktree', () => {
      withQuestions(1);
      expect(hookWith({ agent_id: 'a1', agent_type: 'track' })).toBeNull();
      // A linked worktree: its .git file points through commondir to the main tree's .git folder.
      const main = join(folder, 'main');
      const meta = join(main, '.git', 'worktrees', 'wt');
      mkdirSync(meta, { recursive: true });
      writeFileSync(join(meta, 'commondir'), '../..\n');
      const wt = join(folder, 'wt');
      mkdirSync(wt);
      writeFileSync(join(wt, '.git'), `gitdir: ${meta}\n`);
      expect(hookWith({ cwd: wt })).toBeNull();
      // The main tree itself is the main session.
      expect(context(hookWith({ cwd: main }))).toMatch(/^1 waiting on you: Q-1/);
    });

    it('kept short: at most 5 ids, then +k more', () => {
      withQuestions(7);
      const line = context(hookWith({}));
      expect(line).toMatch(/^7 waiting on you: (Q-\d, ){4}Q-\d \+2 more, answer by id\n/);
      expect(line.split('\n')).toHaveLength(6);
    });

    it('no recommendation: the item says so', () => {
      withQuestions(1, null);
      expect(context(hookWith({}))).toBe('1 waiting on you: Q-1, answer by id\n  - Q-1: no recommendation');
    });

    it('ownerQuestions.reminder off: no line', () => {
      withQuestions(1);
      const configFile = join(folder, 'queue.config.json');
      writeFileSync(configFile, JSON.stringify({ ownerQuestions: { reminder: 'off' } }));
      extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
      expect(hookWith({})).toBeNull();
    });

    // TOKEN-2: ownerQuestions.ack remind puts the receipt reminder into the owner message's context (no deny anywhere).
    it('TOKEN-2: ack remind gives the receipt reminder for an owner message, never for a system message or a track', () => {
      const configFile = join(folder, 'queue.config.json');
      writeFileSync(configFile, JSON.stringify({ ownerQuestions: { ack: 'remind' } }));
      extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
      const out = hookWith({}, 'Hvorfor stoppet køen?');
      expect(context(out)).toMatch(/^OWNER ACK \(remind\): .*the answer itself is the receipt/i);
      expect(out.decision).toBeUndefined();
      expect(out.systemMessage).toBeFalsy();
      expect(hookWith({ session_id: 's-tn' }, '<task-notification><task-id>x</task-id>')).toBeNull();
      expect(hookWith({ agent_id: 'a1', agent_type: 'track' }, 'hello')).toBeNull();
      // Next to the "waiting on you" line, both in the context.
      withQuestions(1);
      expect(context(hookWith({ session_id: 's-both' }))).toMatch(/1 waiting on you: Q-1[\s\S]*OWNER ACK \(remind\)/);
    });

    it('TOKEN-2: ack off, strict and old true give no reminder line; RAVENSEAT_OWNER_ACK=remind turns it on', () => {
      const configFile = join(folder, 'queue.config.json');
      for (const ack of ['off', 'strict', true, false]) {
        writeFileSync(configFile, JSON.stringify({ ownerQuestions: { ack } }));
        extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile };
        expect(hookWith({}), String(ack)).toBeNull();
      }
      extraEnv = { QUEUE_ROOT: folder, QUEUE_CONFIG: configFile, RAVENSEAT_OWNER_ACK: 'remind' };
      expect(context(hookWith({}))).toMatch(/^OWNER ACK \(remind\)/);
    });
  });
});

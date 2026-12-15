// =============================================================
// awayLoop.test.ts: the away loop has an end (FL-5).
//
// Why: an orchestrator may set up its own recurring check (CronCreate or /loop) while the owner is away. Nothing stopped
// that loop when the owner came back, so it kept firing, and costing tokens, next to the owner's own conversation.
//
// Locks, where each rule is enforced (lib/ownerWait.js, the pure rules):
//   - parseUntil: HH:MM is the next such local time (today, or tomorrow when it has passed), an ISO time is itself, and
//     anything else is null;
//   - awayLoopTick: a new loop starts at tick 1; the same loop counts on; the end comes when the time has passed or
//     after max ticks (the tick after the last allowed one); a loop the hook ended stays ended; an HH:MM end parsed
//     again each tick (rolled to tomorrow once passed) still ends the loop by time (UNTIL-1);
//   - isLoopPrompt: the loop's own scheduled prompt (it names pulse-check --until) is not the owner.
// The pulse-check flow is in __tests__/pulseCheckFlow.test.ts, the hook in the hook section below.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const W = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const at = (h: number, m = 0) => {
  const d = new Date(2026, 11, 4, h, m, 0, 0);
  return d.getTime();
};

describe('parseUntil', () => {
  it('HH:MM later today is today; one that has passed is tomorrow', () => {
    const now = at(22, 0);
    expect(W.parseUntil('23:30', now)).toBe(at(23, 30));
    expect(W.parseUntil('07:00', now)).toBe(at(7, 0) + 24 * 3600_000);
    expect(W.parseUntil('7:05', now)).toBe(at(7, 5) + 24 * 3600_000);
  });

  it('an ISO time is itself; anything else is null', () => {
    expect(W.parseUntil('2026-12-05T06:00:00.000Z', at(22))).toBe(Date.parse('2026-12-05T06:00:00.000Z'));
    for (const bad of ['', 'soon', '25:00', '7', '12:61', null]) expect(W.parseUntil(bad, at(22)), String(bad)).toBeNull();
  });
});

describe('awayLoopTick', () => {
  const until = at(23, 0);

  it('a new loop starts at tick 1 and goes on before the time', () => {
    const r = W.awayLoopTick(null, { until, maxTicks: null, now: at(22, 0) });
    expect(r.end).toBeNull();
    expect(r.state).toMatchObject({ until: new Date(until).toISOString(), ticks: 1, max_ticks: null });
    const r2 = W.awayLoopTick(r.state, { until, maxTicks: null, now: at(22, 30) });
    expect(r2.end).toBeNull();
    expect(r2.state.ticks).toBe(2);
    expect(r2.state.started).toBe(r.state.started);
  });

  it('ends when the time has passed, and records why', () => {
    const r = W.awayLoopTick(null, { until, maxTicks: null, now: at(22, 0) });
    const end = W.awayLoopTick(r.state, { until, maxTicks: null, now: at(23, 0) });
    expect(end.end).toMatch(/23:00 has passed/);
    expect(end.state.ended).toMatchObject({ why: end.end });
    expect(W.loopEndLine(end.end)).toBe(`LOOP END: ${end.end}. Stop the recurring check.`);
  });

  it('ends on the tick after max ticks', () => {
    let s = null;
    for (let i = 1; i <= 3; i += 1) {
      const r = W.awayLoopTick(s, { until, maxTicks: 3, now: at(22, i) });
      expect(r.end, `tick ${i}`).toBeNull();
      s = r.state;
    }
    const end = W.awayLoopTick(s, { until, maxTicks: 3, now: at(22, 4) });
    expect(end.end).toMatch(/3 ticks/);
  });

  // UNTIL-1: pulse-check parses --until HH:MM again on every tick, and parseUntil rolls a passed HH:MM to tomorrow, so
  // the loop used to start over with tomorrow's end and never ended by time.
  it('--until HH:MM as pulse-check passes it (parsed again each tick) ends once the time has passed', () => {
    const tick = (state: unknown, now: number) => W.awayLoopTick(state, { until: W.parseUntil('23:00', now), maxTicks: null, now });
    const r1 = tick(null, at(22, 0));
    expect(r1.end).toBeNull();
    const r2 = tick(r1.state, at(22, 50));
    expect(r2.end).toBeNull();
    expect(r2.state.ticks).toBe(2);
    const r3 = tick(r2.state, at(23, 5));
    expect(r3.end).toMatch(/23:00 has passed/);
    expect(r3.state.until).toBe(new Date(at(23, 0)).toISOString());
    expect(r3.state.started).toBe(r1.state.started);
    // and it stays ended on the next tick, which re-parses to tomorrow again
    expect(tick(r3.state, at(23, 20)).end).toMatch(/23:00 has passed/);
  });

  it('a recorded loop with another clock time, or one not yet due, is not taken for a rolled HH:MM', () => {
    const r = W.awayLoopTick(null, { until: at(23, 0), maxTicks: null, now: at(22, 0) });
    // another end time: a new loop at tick 1
    const other = W.awayLoopTick(r.state, { until: at(23, 30), maxTicks: null, now: at(22, 10) });
    expect(other.state.ticks).toBe(1);
    expect(other.end).toBeNull();
    // a loop that already ended stays ended, as before
    const ended = { ...r.state, ended: { at: 'x', why: 'the owner is back' } };
    expect(W.awayLoopTick(ended, { until: at(23, 0) + 24 * 3600_000, maxTicks: null, now: at(23, 10) }).state.ticks).toBe(1);
  });

  it('another --until is a new loop; an ended loop stays ended', () => {
    const r = W.awayLoopTick({ until: new Date(at(20)).toISOString(), ticks: 9, max_ticks: null, ended: { at: 'x', why: 'old' } }, { until, maxTicks: null, now: at(22) });
    expect(r.end).toBeNull();
    expect(r.state.ticks).toBe(1);
    const ended = W.awayLoopTick({ ...r.state, ended: { at: 'x', why: 'the owner is back' } }, { until, maxTicks: null, now: at(22, 5) });
    expect(ended.end).toBe('the owner is back');
    expect(W.awayLoopRunning(ended.state)).toBe(false);
    expect(W.awayLoopRunning(r.state)).toBe(true);
    expect(W.awayLoopRunning(null)).toBe(false);
  });
});

describe('isLoopPrompt', () => {
  it('the scheduled prompt names pulse-check --until; the owner\'s words do not', () => {
    expect(W.isLoopPrompt('Run `ravenseat pulse-check --until 07:00` and act on it.')).toBe(true);
    expect(W.isLoopPrompt('node scripts/orchestrator/queue.mjs pulse-check --scratchpad x --until 2026-12-05T06:00:00Z')).toBe(true);
    expect(W.isLoopPrompt('I am back, what happened?')).toBe(false);
    expect(W.isLoopPrompt('run pulse-check')).toBe(false);
  });
});

// ---- The hook (hook-context.mjs) run as a process against a temporary data folder, never the real one ----
const ORCHESTRATOR = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const BACK = /The owner is back: stop the away loop now \(CronDelete \/ end the \/loop\), then answer them\./;
const OFFER = /pulse-check --agent --until/;

describe('hook-context.mjs: the owner is back (FL-5 item 2) and the offer (item 3)', () => {
  let folder: string;
  let config: object;
  const env = () => {
    const configFile = join(folder, 'queue.config.json');
    writeFileSync(configFile, JSON.stringify(config));
    return {
      ...process.env,
      RAVENSEAT_CLAUDE_DIR: join(folder, 'claude'),
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_INSTRUCTIONS_TOP: folder,
      QUEUE_FOLDER: folder,
      QUEUE_ROOT: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
      CONTEXT_PAUSE: '',
      COST_GUARD_BY: '1',
    };
  };
  const run = (file: string, args: string[], input?: string) =>
    execFileSync(process.execPath, [join(ORCHESTRATOR, file), ...args], {
      env: env(),
      encoding: 'utf8',
      input,
      stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
  /** A transcript with an orchestrator call now (binds the session) and a small context. */
  const transcript = (withCall: boolean) => {
    const now = new Date().toISOString();
    const call = { type: 'assistant', timestamp: now, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node scripts/orchestrator/queue.mjs orchestrator pulse' } }] } };
    const usage = { type: 'assistant', timestamp: now, message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 50_000 } } };
    const p = join(folder, `t-${withCall}.jsonl`);
    writeFileSync(p, [withCall ? JSON.stringify(call) : '{}', JSON.stringify(usage)].join('\n') + '\n');
    return p;
  };
  const hook = (prompt: string, orchestrator = true) => {
    const out = run('hook-context.mjs', [], JSON.stringify({ session_id: 's1', transcript_path: transcript(orchestrator), prompt }));
    return out ? JSON.parse(out) : null;
  };
  const ctx = (out: any) => String(out?.hookSpecificOutput?.additionalContext ?? '');
  const loop = () => JSON.parse(readFileSync(join(folder, 'away-loop.json'), 'utf8'));
  const startLoop = () => writeFileSync(join(folder, 'away-loop.json'), JSON.stringify({ started: new Date().toISOString(), until: new Date(Date.now() + 3600_000).toISOString(), max_ticks: null, ticks: 2 }));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-away-loop-'));
    config = {};
    seedQueue(folder, { extra: { next_migr: 100 } });
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('a loop running and a message from the owner: one line to stop it, and the loop is recorded as ended', () => {
    startLoop();
    const out = hook('I am back, what happened?');
    expect(out).not.toHaveProperty('decision');
    expect(ctx(out)).toMatch(BACK);
    expect(loop().ended).toMatchObject({ why: 'the owner is back' });
    // Said once: the loop is ended now, so the next message gets no line.
    expect(ctx(hook('and the push?'))).not.toMatch(BACK);
  });

  it('no loop: no line, and no state file is written', () => {
    expect(ctx(hook('I am back'))).not.toMatch(BACK);
    expect(existsSync(join(folder, 'away-loop.json'))).toBe(false);
  });

  it("the loop's own scheduled prompt and a system message are not the owner", () => {
    startLoop();
    expect(ctx(hook('Run `ravenseat pulse-check --until 07:00` and act on it.'))).not.toMatch(BACK);
    expect(ctx(hook('<task-notification><task-id>x</task-id>'))).not.toMatch(BACK);
    expect(loop().ended).toBeUndefined();
  });

  it('not the orchestrator session: nothing', () => {
    startLoop();
    expect(ctx(hook('I am back', false))).not.toMatch(BACK);
    expect(loop().ended).toBeUndefined();
  });

  it('the offer is off by default: a leaving phrase gives no loop line', () => {
    expect(ctx(hook('good night'))).not.toMatch(OFFER);
  });

  it('the offer on: a leaving phrase gives one question with pulse-check --until now + 10 h; other words nothing', () => {
    // A leftover awayLoop.maxHours (retired, SETTINGS-CUT-B1R) changes nothing: the loop ends after the fixed 10 hours.
    config = { awayLoop: { offer: true, maxHours: 2 } };
    const hhmm = (ms: number) => {
      const d = new Date(ms + 10 * 3600_000);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    const before = hhmm(Date.now());
    const text = ctx(hook('good night'));
    const after = hhmm(Date.now());
    expect(text).toMatch(OFFER);
    expect(text).toMatch(/ONE question/);
    expect([before, after]).toContain(/--until (\d{2}:\d{2})/.exec(text)?.[1]);
    expect(text).toContain('(10 h,');
    expect(ctx(hook('what is next?'))).not.toMatch(OFFER);
    // A loop already running: no new offer.
    startLoop();
    expect(ctx(hook('good night'))).not.toMatch(OFFER);
  });
});

describe('the away loop settings (FL-5 item 3)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  it('offer is off (it costs tokens) with a registry row and a queue.md row; maxHours is retired (fixed at 10)', () => {
    expect(KK.STANDARD.awayLoop).toEqual({ offer: false });
    expect(R.rowFor('awayLoop.offer')?.type).toBe('onoff');
    expect(R.rowFor('awayLoop.maxHours')).toBeFalsy();
    expect(KK.RETIRED_SETTINGS['awayLoop.maxHours']).toBe('10');
    const md = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'configuration.md'), 'utf8');
    expect(md).toContain('| `awayLoop.offer` | `false` |');
    expect(md).not.toContain('| `awayLoop.maxHours` |');
  });
});

// Item 6: one line in the rule block for both (CLAUDE.queue.md, "## Orchestrator rules"), inside its budget.
describe('the rule block names the away loop and the digest in one line (FL-5, FL-3)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const KV = require('../../../../plugin/scripts/orchestrator/lib/contextGuard.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  it('one line with pulse-check --until and ravenseat since', () => {
    const md = readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'CLAUDE.queue.md'), 'utf8');
    const lines = (KV.orchestratorRules(md) as string).split('\n').filter((l: string) => l.includes('--until'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/owner's next message/);
    expect(lines[0]).toMatch(/ravenseat since/);
  });
});

// =============================================================
// hookFailMode.test.ts: a blocking guard never fails open on a timer (ARK-1 T1, architecture review B).
//
// (1) Guard test (renameGuard.test.ts pattern): every hook script that hooks.json or settings.queue.json marks
//     `"onFailure": "block"` must not hold a timer that exits 0. Such a timer turned "too slow to decide" into "allow"
//     before Claude Code's own 10 s limit could block the call.
// (2) Behaviour: the write guard on a slow path (stdin never closes) answers with a deny that says what happened and how
//     to retry. With guards.onHookFailure "allow" it gives no answer, as the owner chose.
// (3) HOOK-TIMEOUT: the blocking guards get 30 s in both hook files (10 s timed out while gates loaded the machine, and
//     each timeout blocked a harmless call), still `"onFailure": "block"`; each guard's own budget stays at least 3 s
//     under that; the notice hooks keep 10 s and fail open. The guard rows carry the run time (`ms`), and a write guard
//     run that decides nothing but is slow writes one guard-slow row.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports */
const HF = require('../../../../plugin/scripts/orchestrator/lib/hookFailure.js');
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PLUGIN = path.resolve(ORCH, '..', '..');

/** The scripts a hook file marks onFailure "block". */
function blockingScripts(file: string): string[] {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, file), 'utf8')).hooks ?? {};
  const out = new Set<string>();
  for (const groups of Object.values(hooks) as any[])
    for (const g of groups ?? [])
      for (const h of g.hooks ?? []) {
        const s = HF.scriptOf(h);
        if (s && h.onFailure === 'block') out.add(s);
      }
  return [...out];
}

// A timer whose callback exits with code 0 (or no code): `setTimeout(() => process.exit(0), n)` and its variants.
const EXIT0_TIMER = /setTimeout\(\s*(?:\(\)|function\s*\(\))\s*(?:=>)?\s*\{?\s*process\.exit\(\s*0?\s*\)/;

describe('guard test: a blocking hook has no timer that exits 0', () => {
  it.each(['hooks/hooks.json', 'settings.queue.json'])('%s', (file) => {
    const scripts = blockingScripts(file);
    // The two guards are marked block (hookFailure.test.ts locks that); an empty list would make this test pass on nothing.
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
      const text = fs.readFileSync(path.join(ORCH, s), 'utf8');
      expect(EXIT0_TIMER.test(text), `${s} has a timer that exits 0 although it is marked onFailure block`).toBe(false);
    }
  });

  it('the pattern catches the old form', () => {
    expect(EXIT0_TIMER.test('const guard = setTimeout(() => process.exit(0), 5000);')).toBe(true);
    expect(EXIT0_TIMER.test('setTimeout(function () { process.exit(); }, 10)')).toBe(true);
    expect(EXIT0_TIMER.test('setTimeout(() => process.exit(1), 5000)')).toBe(false);
  });
});

/** Every hook entry of a hook file, with its event. */
function allHooks(file: string): { event: string; hook: any }[] {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN, file), 'utf8')).hooks ?? {};
  const out: { event: string; hook: any }[] = [];
  for (const [event, groups] of Object.entries(hooks) as [string, any[]][])
    for (const g of groups ?? []) for (const h of g.hooks ?? []) out.push({ event, hook: h });
  return out;
}

// The hooks that only tell or record (a notice, a row, a line of context): a short limit, and they fail open.
const NOTICE_EVENTS = new Set(['PostToolUse', 'UserPromptSubmit', 'Notification', 'PermissionDenied', 'PostToolUseFailure', 'StopFailure', 'SessionEnd']);

describe('hook timeouts (HOOK-TIMEOUT)', () => {
  it.each(['hooks/hooks.json', 'settings.queue.json'])('%s: the guards 30 s and block, the notice hooks 10 s and open', (file) => {
    const all = allHooks(file);
    const blocking = all.filter((x) => x.hook.onFailure === 'block');
    // HOOK-FAILCLOSED-1 (c): the read guard (its privatePaths deny) is a blocking guard too.
    expect(blocking.map((x) => HF.scriptOf(x.hook)).sort()).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs', 'hook-write-guard.mjs']);
    for (const { event, hook } of blocking) {
      expect(event).toBe('PreToolUse');
      expect(hook.timeout, HF.scriptOf(hook)).toBe(30);
    }
    const notices = all.filter((x) => NOTICE_EVENTS.has(x.event));
    expect(notices.length).toBeGreaterThan(5);
    for (const { event, hook } of notices) {
      expect(hook.timeout, `${event} ${HF.scriptOf(hook)}`).toBe(10);
      expect(hook.onFailure, `${event} ${HF.scriptOf(hook)}`).toBeUndefined();
    }
  });

  it("each blocking guard's own budget ends at least 3 s before its hook timeout", () => {
    for (const file of ['hooks/hooks.json', 'settings.queue.json'])
      for (const { hook } of allHooks(file).filter((x) => x.hook.onFailure === 'block')) {
        const s = HF.scriptOf(hook);
        const text = fs.readFileSync(path.join(ORCH, s), 'utf8');
        const m = /const BUDGET(?:_CAP)?_MS = ([\d_]+);/.exec(text);
        expect(m, `${s} declares its budget`).not.toBeNull();
        const budget = Number(m![1].replace(/_/g, ''));
        expect(budget, s).toBeGreaterThanOrEqual(20_000);
        expect(budget + 3000, s).toBeLessThanOrEqual(hook.timeout * 1000);
      }
  });
});

const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

/** Runs the write guard with stdin left open (a slow path), and resolves with its exit code and stdout. */
function slowWriteGuard(config: object | null, timeLog?: string, head?: string): Promise<{ code: number | null; out: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-slow-'));
  temporary.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  seedQueue(folder);
  const configFile = path.join(root, 'queue.config.json');
  if (config) fs.writeFileSync(configFile, JSON.stringify(config));
  const env = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, WRITE_GUARD_BUDGET_MS: '300' } as Record<string, string | undefined>;
  if (timeLog) env.QUEUE_TIME_LOG = timeLog;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ORCH, 'hook-write-guard.mjs')], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    // Half a payload and no end: the guard waits for the rest, as on a stalled pipe or a machine under load.
    child.stdin.write(head ?? '{"agent_type":"track","tool_name":"Write",');
    const stop = setTimeout(() => child.kill(), 20000);
    child.on('exit', (code) => {
      clearTimeout(stop);
      resolve({ code, out });
    });
  });
}

/** SEC-EASE-3 (owner 17.12): the shipped default is allow, so the fail-closed cases pin block. */
const BLOCK = { guards: { onHookFailure: 'block' } };

describe('the write guard on a slow path', () => {
  it('denies with the reason and how to retry (guards.onHookFailure block)', async () => {
    const r = await slowWriteGuard(BLOCK);
    expect(r.code).toBe(0);
    const answer = JSON.parse(r.out).hookSpecificOutput;
    expect(answer.permissionDecision).toBe('deny');
    expect(answer.permissionDecisionReason).toMatch(/did not finish/);
    expect(answer.permissionDecisionReason).toMatch(/again/);
  }, 30000);

  it('the time-out deny writes one guard log row (rule timeout), never the path or the content', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-log-'));
    temporary.push(dir);
    const log = path.join(dir, 'time-log.jsonl');
    // A fake secret built at run time, in the half payload: it must never reach the row.
    const secret = ['tok', 'en', '-', 'x'.repeat(6), '9'].join('');
    const head = `{"agent_type":"track","tool_name":"Write","tool_input":{"file_path":"/x/${secret}.env","content":"${secret}"},`;
    const r = await slowWriteGuard(BLOCK, log, head);
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe('deny');
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ wave: 'guard', event: 'guard-deny', guard: 'write', rule: 'timeout' });
    // HOOK-TIMEOUT: the row carries the hook's run time, at least the 300 ms budget it waited.
    expect(Number.isInteger(rows[0].ms)).toBe(true);
    expect(rows[0].ms).toBeGreaterThanOrEqual(300);
    expect(JSON.stringify(rows)).not.toContain(secret);
  }, 30000);

  it('still denies when the guard log row cannot be written', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-log-'));
    temporary.push(dir);
    // The log path is a folder: the append fails, the block must stand.
    const r = await slowWriteGuard(BLOCK, dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe('deny');
  }, 30000);

  it('gives no answer with guards.onHookFailure allow', async () => {
    const r = await slowWriteGuard({ guards: { onHookFailure: 'allow' } });
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
  }, 30000);
});

/** Runs the write guard on a whole payload (stdin closed) with extra env, and resolves with its exit code and stdout. */
function writeGuard(payload: object, timeLog: string, more: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-run-'));
  temporary.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  seedQueue(folder);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({}));
  const env = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_TIME_LOG: timeLog } as Record<string, string | undefined>;
  delete env.QUEUE_GUARD_SLOW_MS; // only the test's own threshold below
  Object.assign(env, more);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ORCH, 'hook-write-guard.mjs')], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stdin.end(JSON.stringify({ ...payload, cwd: root }));
    const stop = setTimeout(() => child.kill(), 20000);
    child.on('exit', (code) => {
      clearTimeout(stop);
      resolve({ code, out });
    });
  });
}

// The guard log's side (lib/guardLog.js). Here and not in guardLog.test.ts: that file is outside this task's ownership.
describe('the guard log counts slow runs (HOOK-TIMEOUT)', () => {
  const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');

  it('row keeps ms as whole milliseconds, only a number from 0 up', () => {
    const now = new Date('2026-12-11T09:00:00Z');
    expect(GL.row({ guard: 'push', rule: 'x', decision: 'deny', ms: 1234.6, now }).ms).toBe(1235);
    expect(GL.row({ guard: 'push', rule: 'x', decision: 'deny', now })).not.toHaveProperty('ms');
    expect(GL.row({ guard: 'push', rule: 'x', decision: 'deny', ms: -1, now })).not.toHaveProperty('ms');
    expect(GL.row({ guard: 'push', rule: 'x', decision: 'deny', ms: '9000', now })).not.toHaveProperty('ms');
    expect(GL.row({ guard: 'write', rule: 'pass', decision: 'slow', ms: 6000, now }).event).toBe('guard-slow');
  });

  it('slowMs: 5 s by default, the env can set it, off under vitest without it', () => {
    expect(GL.slowMs({})).toBe(5000);
    expect(GL.slowMs({ QUEUE_GUARD_SLOW_MS: '250' })).toBe(250);
    expect(GL.slowMs({ QUEUE_GUARD_SLOW_MS: 'x' })).toBe(5000);
    expect(GL.slowMs({ VITEST: 'true' })).toBeNull();
    expect(GL.slowMs({ VITEST: 'true', QUEUE_GUARD_SLOW_MS: '1' })).toBe(1);
  });

  it('counts: slow rows and slow decisions, never a fast one; deny and ask totals unchanged', () => {
    const t = '2026-12-10T09:00:00Z';
    const rows = [
      { time: t, event: 'guard-slow', guard: 'push', rule: 'pass', ms: 12_400 },
      { time: t, event: 'guard-deny', guard: 'write', rule: 'state-file', track: 'A', ms: 6000 },
      { time: t, event: 'guard-ask', guard: 'push', rule: 'push-batch', ms: 300 },
      { time: t, event: 'guard-deny', guard: 'push', rule: 'network-call', track: 'A' },
      { time: '2026-11-01T09:00:00Z', event: 'guard-slow', guard: 'push', rule: 'pass', ms: 29_000 },
    ];
    const c = GL.counts(rows, { from: Date.parse('2026-12-04T00:00:00Z') });
    expect(c.total).toEqual({ deny: 2, ask: 1 });
    expect(c.slow).toEqual({ count: 2, maxMs: 12_400, thresholdMs: 5000, byGuard: { push: 1, write: 1 } });
    expect(c.byTrack.map((x: any) => x.track)).toEqual(['A', 'main']);
    expect(GL.slowText(c)).toBe('2 slow guard runs (5 s or more; push 1, write 1), the slowest 12.4 s');
    expect(GL.doctorText(c, 7)).toMatch(/^2 denied and 1 asked in the last 7 days: A 2, main 1; 2 slow guard runs/);
    // Only slow rows: the doctor line still names them.
    const only = GL.counts([rows[0]], {});
    expect(GL.doctorText(only, 7)).toBe('no guard decisions logged in the last 7 days; 1 slow guard run (5 s or more; push 1), the slowest 12.4 s');
    expect(GL.slowText(GL.counts([], {}))).toBe('');
  });

  it('recordSlow writes nothing below the threshold and one row at or above it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-gl-slow-'));
    temporary.push(dir);
    const log = path.join(dir, 'time-log.jsonl');
    const o = { log, cfg: {}, env: { QUEUE_GUARD_SLOW_MS: '1000' } };
    expect(GL.recordSlow({ guard: 'push', ms: 999 }, o)).toBe(false);
    expect(fs.existsSync(log)).toBe(false);
    expect(GL.recordSlow({ guard: 'push', ms: 1000 }, o)).toBe(true);
    expect(GL.recordSlow({ guard: 'push', ms: 9000 }, { ...o, env: { VITEST: 'true' } })).toBe(false);
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'guard-slow', guard: 'push', rule: 'pass', ms: 1000, agent_type: 'main' });
  });
});

describe('the write guard logs a slow run (HOOK-TIMEOUT)', () => {
  const plain = { tool_name: 'Write', tool_input: { file_path: 'notes.txt', content: 'fake-content' } };
  const rowsOf = (log: string) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

  it('a pass that decides nothing writes one guard-slow row past the threshold, none below it or by default', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-slow-log-'));
    temporary.push(dir);
    const log = path.join(dir, 'time-log.jsonl');
    // Under vitest with no QUEUE_GUARD_SLOW_MS: off, nothing written.
    expect((await writeGuard(plain, log)).out).toBe('');
    expect(rowsOf(log)).toEqual([]);
    // A threshold far above the run: still nothing.
    expect((await writeGuard(plain, log, { QUEUE_GUARD_SLOW_MS: '600000' })).out).toBe('');
    expect(rowsOf(log)).toEqual([]);
    // 1 ms: the run is slow. No answer (the write is allowed), one row with the run time, never the path or content.
    const r = await writeGuard(plain, log, { QUEUE_GUARD_SLOW_MS: '1' });
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    const rows = rowsOf(log);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ wave: 'guard', event: 'guard-slow', guard: 'write', rule: 'pass', agent_type: 'main' });
    expect(Number.isInteger(rows[0].ms)).toBe(true);
    expect(JSON.stringify(rows[0])).not.toMatch(/notes|fake-content/);
  }, 60000);

  it('a deny has its own row with the run time and no extra slow row', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wg-deny-log-'));
    temporary.push(dir);
    const log = path.join(dir, 'time-log.jsonl');
    const denied = { agent_type: 'track', agent_id: 'a1', tool_name: 'Write', tool_input: { file_path: 'gate-evidence.json', content: '{}' } };
    const r = await writeGuard(denied, log, { QUEUE_GUARD_SLOW_MS: '1' });
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecision).toBe('deny');
    const rows = rowsOf(log);
    expect(rows.map((x) => x.event)).toEqual(['guard-deny']);
    expect(Number.isInteger(rows[0].ms)).toBe(true);
  }, 60000);
});
